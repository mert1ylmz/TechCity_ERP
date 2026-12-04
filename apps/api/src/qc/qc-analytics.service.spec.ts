import { BadRequestException, NotFoundException } from '@nestjs/common';
import { calcDurationStats, QcAnalyticsService, sampleLevel } from './qc-analytics.service';

/** İstanbul yerel saati (UTC+3). */
const tr = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+03:00`);
const MON = '2026-11-30';
const TUE = '2026-12-01';

describe('QcAnalyticsService', () => {
  const ctx = { userId: 'u-mgr' };
  const mgr = { id: 'u-mgr', fullName: 'KK Yöneticisi' } as any;

  function makePrismaMock() {
    const prisma: any = {
      category: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
      qcCategoryTargetHistory: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn(), create: jest.fn() },
      qcShiftSchedule: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
      qcInspection: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
      unit: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      unitPartDeficiency: { findMany: jest.fn().mockResolvedValue([]) },
      qcRework: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$transaction = jest.fn((fn: (tx: any) => unknown) => fn(prisma));
    return prisma;
  }

  function inspection(
    id: string,
    inspectorId: string,
    categoryId: string,
    start: Date,
    end: Date | null,
    extra: Record<string, unknown> = {},
  ) {
    return {
      id,
      unitId: `unit-${id}`,
      inspectorId,
      categoryId,
      startedAt: start,
      completedAt: end,
      cancelledAt: null,
      grade: 'A',
      isCorrection: false,
      unit: {
        id: `unit-${id}`,
        erpSerial: `SN-${id}`,
        status: end ? 'QC_DONE' : 'QC_IN_PROGRESS',
        variant: { product: { name: `Ürün ${id}`, categoryId } },
        qcTransferItems: [],
      },
      ...extra,
    };
  }

  const categories = [
    { id: 'cat-root', name: 'Elektronik', parentId: null, qcTargetMinutes: null },
    { id: 'cat-console', name: 'Oyun Konsolları', parentId: 'cat-root', qcTargetMinutes: 45 },
    { id: 'cat-handheld', name: 'El Konsolları', parentId: 'cat-console', qcTargetMinutes: null },
    { id: 'cat-robot', name: 'Robot Süpürgeler', parentId: 'cat-root', qcTargetMinutes: null },
  ];

  beforeEach(() => {
    jest.useFakeTimers({ now: tr(TUE, '15:30'), doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterEach(() => jest.useRealTimers());

  it('computes product-weighted active-time stats, P75, sample levels and category reference deltas', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue(categories);
    prisma.user.findMany.mockResolvedValue([
      { id: 'u-ali', fullName: 'Ali Yılmaz' },
      { id: 'u-veli', fullName: 'Veli Demir' },
    ]);
    prisma.qcInspection.findMany.mockResolvedValue([
      // El konsolları: Ali 4 × 20 dk, Veli 1 × 60 dk  → kategori ort. (80+60)/5 = 28 dk (ürün ağırlıklı)
      inspection('a1', 'u-ali', 'cat-handheld', tr(MON, '09:10'), tr(MON, '09:30')),
      inspection('a2', 'u-ali', 'cat-handheld', tr(MON, '09:40'), tr(MON, '10:00')),
      inspection('a3', 'u-ali', 'cat-handheld', tr(MON, '10:10'), tr(MON, '10:30')),
      inspection('a4', 'u-ali', 'cat-handheld', tr(MON, '13:10'), tr(MON, '13:30')),
      inspection('v1', 'u-veli', 'cat-handheld', tr(MON, '09:00'), tr(MON, '10:00')),
      // Öğle molasını kapsayan muayene: 12:20–13:10 = 50 dk (30 dk'sı molada çalışma)
      inspection('v2', 'u-veli', 'cat-robot', tr(MON, '12:20'), tr(MON, '13:10')),
    ]);

    const res = await svc.getPerformanceDashboard({ days: 30 });

    expect(prisma.qcInspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isCorrection: false }) }),
    );
    expect(res.summary.completedCount).toBe(6);
    const handheld = res.categories.find((c) => c.categoryId === 'cat-handheld')!;
    expect(handheld.count).toBe(5);
    expect(handheld.avgSeconds).toBe(28 * 60);
    expect(handheld.medianSeconds).toBe(20 * 60);
    expect(handheld.p75Seconds).toBe(20 * 60);
    expect(handheld.sampleLevel).toBe('PRELIMINARY');
    expect(handheld.effectiveTargetMinutes).toBe(45); // üst kategoriden miras
    expect(handheld.withinTargetPct).toBe(80); // 60 dk > 45 dk hedef
    expect(handheld.staff.map((s) => s.inspectorId)).toEqual(['u-ali', 'u-veli']);

    const ali = res.staff.find((s) => s.inspectorId === 'u-ali')!;
    expect(ali.count).toBe(4);
    expect(ali.sampleLevel).toBe('INSUFFICIENT');
    expect(ali.byCategory[0].deltaPct).toBeCloseTo(-28.6, 1); // (20 − 28) / 28

    const veli = res.staff.find((s) => s.inspectorId === 'u-veli')!;
    const robot = res.inspections.find((i) => i.inspectionId === 'v2')!;
    expect(robot.activeSeconds).toBe(50 * 60);
    expect(robot.inBreakSeconds).toBe(30 * 60);
    expect(veli.idle.workedInBreakSeconds).toBe(30 * 60);

    // Tekrar işlem kaydı hiç yoksa oranlar %0 değil "Veri yok" (null)
    expect(res.summary.quality.available).toBe(false);
    expect(res.summary.quality.reworkRate).toBeNull();
  });

  it('keeps the category reference independent of the staff filter', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue(categories);
    prisma.qcInspection.findMany.mockResolvedValue([
      inspection('a1', 'u-ali', 'cat-robot', tr(MON, '09:10'), tr(MON, '09:30')),
      inspection('v1', 'u-veli', 'cat-robot', tr(MON, '09:00'), tr(MON, '10:00')),
    ]);
    const res = await svc.getPerformanceDashboard({ days: 30, inspectorId: 'u-ali' });
    expect(res.summary.completedCount).toBe(1);
    expect(res.staff.map((s) => s.inspectorId)).toEqual(['u-ali']);
    const aliRobot = res.staff[0].byCategory[0];
    expect(aliRobot.categoryAvgSeconds).toBe(40 * 60);
    expect(aliRobot.deltaPct).toBe(-50);
  });

  it('counts only in-shift time for overnight units and reports a data quality issue', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue(categories);
    prisma.qcInspection.findMany.mockResolvedValue([
      inspection('n1', 'u-ali', 'cat-robot', tr(MON, '18:00'), tr(TUE, '09:30')),
      inspection('s1', 'u-ali', 'cat-robot', tr(TUE, '10:00'), tr(TUE, '10:00')),
    ]);
    const res = await svc.getPerformanceDashboard({ days: 30 });
    const n1 = res.inspections.find((i) => i.inspectionId === 'n1')!;
    expect(n1.overnight).toBe(true);
    expect(n1.activeSeconds).toBe(35 * 60); // 18:00–18:05 + 09:00–09:30
    expect(n1.wallSeconds).toBe(15.5 * 3600);
    expect(res.dataQuality.overnightCount).toBe(1);
    expect(res.dataQuality.invalidCount).toBe(1); // s1: başlangıç = bitiş
  });

  it('measures open units by active time, flags overnight holdings and counts workload', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue(categories);
    prisma.qcInspection.findMany.mockResolvedValue([
      inspection('o1', 'u-ali', 'cat-handheld', tr(TUE, '14:00'), null),
      inspection('o2', 'u-ali', 'cat-robot', tr(MON, '17:00'), null),
    ]);
    prisma.unit.findMany.mockImplementation(({ where }: any) => {
      if (where.status === 'QC_IN_PROGRESS') {
        return Promise.resolve([
          {
            id: 'unit-o1',
            erpSerial: 'SN-o1',
            variant: { product: { id: 'p', name: 'Switch', categoryId: 'cat-handheld' } },
            inspections: [{ id: 'o1', inspectorId: 'u-ali', startedAt: tr(TUE, '14:00') }],
            qcTransferItems: [],
          },
          {
            id: 'unit-o2',
            erpSerial: 'SN-o2',
            variant: { product: { id: 'p', name: 'Roborock', categoryId: 'cat-robot' } },
            inspections: [{ id: 'o2', inspectorId: 'u-ali', startedAt: tr(MON, '17:00') }],
            qcTransferItems: [],
          },
        ]);
      }
      return Promise.resolve([
        {
          id: 'unit-p1',
          variant: { product: { categoryId: 'cat-robot' } },
          qcTransferItems: [{ transfer: { handedOverToId: 'u-ali' } }],
        },
      ]);
    });
    prisma.unitPartDeficiency.findMany.mockResolvedValue([{ unitId: 'unit-o1' }]);

    const res = await svc.getPerformanceDashboard({ days: 7 });
    const o1 = res.activeUnits.find((u) => u.unitId === 'unit-o1')!;
    // 14:00–15:30 = 90 dk; 15:00–15:10 molası da açık muayenede → aktif (molada çalışma) sayılır
    expect(o1.activeSeconds).toBe(90 * 60);
    expect(o1.thresholdSource).toBe('CATEGORY_TARGET');
    expect(o1.alertLevel).toBe('OVERDUE'); // 90 dk > 45 dk
    expect(o1.partWaiting).toBe(true);
    const o2 = res.activeUnits.find((u) => u.unitId === 'unit-o2')!;
    expect(o2.overnight).toBe(true);
    expect(o2.delayReasons).toContain('Gün sonu iade edilmedi');
    expect(res.summary.overnightOpenCount).toBe(1);

    const ali = res.staff.find((s) => s.inspectorId === 'u-ali')!;
    expect(ali.workload).toMatchObject({ inProgress: 2, assignedNotStarted: 1, partWaiting: 1, overnightOpen: 1 });
  });

  it('filters hierarchically by parent category', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue(categories);
    prisma.qcInspection.findMany.mockResolvedValue([
      inspection('i1', 'u-1', 'cat-handheld', tr(MON, '09:10'), tr(MON, '09:30')),
      inspection('i2', 'u-1', 'cat-robot', tr(MON, '10:10'), tr(MON, '10:30')),
    ]);
    const res = await svc.getPerformanceDashboard({ categoryId: 'cat-console', days: 0 });
    expect(res.summary.completedCount).toBe(1);
    expect(res.categories.map((c) => c.categoryId)).toEqual(['cat-handheld']);
  });

  it('computes rework rates and counts staff errors only when verified', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue(categories);
    prisma.qcInspection.findMany.mockResolvedValue([
      inspection('a1', 'u-ali', 'cat-robot', tr(MON, '09:10'), tr(MON, '09:30')),
      inspection('a2', 'u-ali', 'cat-robot', tr(MON, '09:40'), tr(MON, '10:00')),
      inspection('a3', 'u-ali', 'cat-robot', tr(MON, '10:10'), tr(MON, '10:30')),
      inspection('a4', 'u-ali', 'cat-robot', tr(MON, '13:10'), tr(MON, '13:30')),
    ]);
    prisma.qcRework.count.mockResolvedValue(2);
    prisma.qcRework.findMany.mockResolvedValue([
      { id: 'r1', inspectionId: 'a1', reason: 'UNREPORTED_DEFECT', source: 'MARKETPLACE_RETURN', responsibilityType: 'STAFF', responsibleUserId: 'u-ali', verification: 'VERIFIED' },
      { id: 'r2', inspectionId: 'a2', reason: 'WRONG_GRADE', source: 'CORRECTION', responsibilityType: 'STAFF', responsibleUserId: 'u-ali', verification: 'PENDING' },
    ]);
    const res = await svc.getPerformanceDashboard({ days: 30 });
    expect(res.summary.quality).toMatchObject({
      available: true,
      reworkCount: 2,
      reworkRate: 50,
      firstPassRate: 50,
      staffErrorCount: 1,
      staffErrorRate: 25,
      pendingVerificationCount: 1,
    });
    expect(res.quality.reasons.map((r) => r.reason).sort()).toEqual(['UNREPORTED_DEFECT', 'WRONG_GRADE']);
  });

  it('evaluates completed inspections against the target valid at completion time', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.category.findMany.mockResolvedValue([
      { id: 'cat-robot', name: 'Robot Süpürgeler', parentId: null, qcTargetMinutes: 60 },
    ]);
    prisma.qcCategoryTargetHistory.findMany.mockResolvedValue([
      { id: 'h1', categoryId: 'cat-robot', targetMinutes: 15, effectiveFrom: tr(MON, '00:00'), effectiveTo: tr(TUE, '08:00'), updatedById: null, createdAt: tr(MON, '00:00') },
      { id: 'h2', categoryId: 'cat-robot', targetMinutes: 60, effectiveFrom: tr(TUE, '08:00'), effectiveTo: null, updatedById: 'u-mgr', createdAt: tr(TUE, '08:00') },
    ]);
    prisma.qcInspection.findMany.mockResolvedValue([
      inspection('old', 'u-ali', 'cat-robot', tr(MON, '09:10'), tr(MON, '09:40')), // 30 dk > 15 dk (o günkü hedef)
      inspection('new', 'u-ali', 'cat-robot', tr(TUE, '09:10'), tr(TUE, '09:40')), // 30 dk < 60 dk
    ]);
    const res = await svc.getPerformanceDashboard({ days: 30 });
    expect(res.inspections.find((i) => i.inspectionId === 'old')!.overTarget).toBe(true);
    expect(res.inspections.find((i) => i.inspectionId === 'new')!.overTarget).toBe(false);
    expect(res.categories[0].withinTargetPct).toBe(50);
    expect(res.categories[0].effectiveTargetMinutes).toBe(60);
  });

  it('versions category target changes and logs an audit entry', async () => {
    const prisma = makePrismaMock();
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new QcAnalyticsService(prisma, audit as any);
    prisma.category.findUnique.mockResolvedValue({ id: 'cat-1', name: 'Oyun Konsolları', qcTargetMinutes: null });
    prisma.category.update.mockResolvedValue({ id: 'cat-1', name: 'Oyun Konsolları', qcTargetMinutes: 40 });

    const out = await svc.updateCategoryTarget(ctx as any, 'cat-1', 40);
    expect(out.qcTargetMinutes).toBe(40);
    expect(prisma.qcCategoryTargetHistory.updateMany).toHaveBeenCalledWith({
      where: { categoryId: 'cat-1', effectiveTo: null },
      data: { effectiveTo: expect.any(Date) },
    });
    expect(prisma.qcCategoryTargetHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ categoryId: 'cat-1', targetMinutes: 40, durationType: 'ACTIVE', updatedById: 'u-mgr' }),
    });
    expect(audit.log).toHaveBeenCalledWith(ctx, 'QC_CATEGORY_TARGET_UPDATE', 'Category', 'cat-1', { qcTargetMinutes: null }, { qcTargetMinutes: 40 });

    prisma.category.findUnique.mockResolvedValue(null);
    await expect(svc.updateCategoryTarget(ctx as any, 'missing', 40)).rejects.toThrow(NotFoundException);
  });

  it('rejects invalid or past-dated shift schedules', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    const week = { '1': { start: '09:00', end: '18:05', breaks: [{ start: '12:30', end: '13:00' }] } };
    await expect(svc.updateShiftSchedule(mgr, ctx, { week, effectiveFrom: MON })).rejects.toThrow(BadRequestException);
    await expect(
      svc.updateShiftSchedule(mgr, ctx, { week: { '1': { start: '18:00', end: '09:00', breaks: [] } } }),
    ).rejects.toThrow(/paydos/);
    prisma.qcShiftSchedule.create.mockResolvedValue({ id: 's1' });
    await svc.updateShiftSchedule(mgr, ctx, { week });
    expect(prisma.qcShiftSchedule.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ effectiveFrom: tr(TUE, '00:00'), createdById: 'u-mgr' }),
    });
  });

  it('requires a responsible user before verifying a staff error and resets verification on responsibility change', async () => {
    const prisma = makePrismaMock();
    const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
    prisma.qcRework.findUnique.mockResolvedValue({
      id: 'r1', reason: 'OTHER', responsibilityType: 'UNDETERMINED', verification: 'PENDING', responsibleUserId: null,
    });
    await expect(
      svc.updateRework(mgr, ctx, 'r1', { responsibilityType: 'STAFF', verification: 'VERIFIED' }),
    ).rejects.toThrow(BadRequestException);

    prisma.qcRework.findUnique.mockResolvedValue({
      id: 'r1', reason: 'OTHER', responsibilityType: 'STAFF', verification: 'VERIFIED', responsibleUserId: 'u-ali',
    });
    prisma.qcRework.update.mockResolvedValue({ id: 'r1' });
    await svc.updateRework(mgr, ctx, 'r1', { responsibilityType: 'CUSTOMER' });
    expect(prisma.qcRework.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: expect.objectContaining({ responsibilityType: 'CUSTOMER', verification: 'PENDING', verifiedById: null }),
    });
  });

  describe('getMyPerformance (KK masaüstü)', () => {
    /** Ali (oturum) + 3 diğer personel; robotta diğerleri ürün ağırlıklı: (4×10 + 1×60 + 5×20)/10 = 20 dk */
    function seed(prisma: any, othersInRobot: Array<[string, number, number]>) {
      prisma.category.findMany.mockResolvedValue(categories);
      prisma.user.findMany.mockResolvedValue([
        { id: 'u-ali', fullName: 'Ali' },
        { id: 'u-b', fullName: 'Burak' },
        { id: 'u-c', fullName: 'Cem' },
        { id: 'u-d', fullName: 'Deniz' },
      ]);
      const rows: any[] = [
        inspection('me1', 'u-ali', 'cat-robot', tr(MON, '09:10'), tr(MON, '09:40')),
        inspection('me2', 'u-ali', 'cat-robot', tr(MON, '09:50'), tr(MON, '10:00')),
      ];
      let n = 0;
      for (const [who, count, minutes] of othersInRobot) {
        for (let k = 0; k < count; k++) {
          const start = new Date(tr(MON, '13:10').getTime() + n * 61 * 60_000);
          rows.push(inspection(`o${n}`, who, 'cat-robot', start, new Date(start.getTime() + minutes * 60_000)));
          n++;
        }
      }
      prisma.qcInspection.findMany.mockResolvedValue(rows);
    }

    it('excludes the signed-in user from the product-weighted anonymous average and leaks no names', async () => {
      const prisma = makePrismaMock();
      const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
      // Mesai 13:10'dan sonra başlar; her ürün ayrı saatte → çakışma yok. Mesai dışına taşanlar da aktif sayılır (aynı gün).
      seed(prisma, [['u-b', 4, 5], ['u-c', 1, 30], ['u-d', 5, 5]]);
      const res = await svc.getMyPerformance('u-ali', 30);
      expect(res.summary.completedCount).toBe(2);
      expect(res.summary.averageActiveSeconds).toBe(20 * 60);
      const robot = res.categories[0];
      expect(robot.myCompletedCount).toBe(2);
      expect(robot.comparisonStatus).toBe('SUFFICIENT');
      expect(robot.othersAverageActiveSeconds).toBe(Math.round(((9 * 5 + 30) * 60) / 10));
      expect(robot.differencePercent).toBeCloseTo(((1200 - 450) / 450) * 100, 0);
      const json = JSON.stringify(res);
      for (const name of ['Burak', 'Cem', 'Deniz', 'u-b', 'u-c', 'u-d']) expect(json).not.toContain(name);
    });

    it('hides the comparison with fewer than 3 other staff or 10 other products', async () => {
      const prisma = makePrismaMock();
      const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
      seed(prisma, [['u-b', 8, 5], ['u-c', 4, 5]]);
      let res = await svc.getMyPerformance('u-ali', 30);
      expect(res.categories[0]).toMatchObject({ comparisonStatus: 'INSUFFICIENT_STAFF', othersAverageActiveSeconds: null, differencePercent: null });

      seed(prisma, [['u-b', 3, 5], ['u-c', 3, 5], ['u-d', 3, 5]]);
      res = await svc.getMyPerformance('u-ali', 30);
      expect(res.categories[0]).toMatchObject({ comparisonStatus: 'INSUFFICIENT_PRODUCTS', othersAverageActiveSeconds: null });
    });

    it('only allows preset periods, returns "no data" quality and null trend points for empty weeks', async () => {
      const prisma = makePrismaMock();
      const svc = new QcAnalyticsService(prisma, { log: jest.fn() } as any);
      seed(prisma, []);
      const res = await svc.getMyPerformance('u-ali', 3);
      expect(res.period.days).toBe(30);
      expect(res.summary.quality.available).toBe(false);
      expect(res.summary.quality.reworkRate).toBeNull();
      expect(res.weeklyTrend).toHaveLength(12);
      const thisWeek = res.weeklyTrend[res.weeklyTrend.length - 1];
      expect(thisWeek).toMatchObject({ weekStart: MON, completedCount: 2 });
      expect(res.weeklyTrend[0].avgActiveSeconds).toBeNull();
    });
  });

  it('calculates percentiles like percentile_cont and labels samples', () => {
    const s = calcDurationStats([10, 20, 30, 40]);
    expect(s).toMatchObject({ count: 4, avgSeconds: 25, medianSeconds: 25, p75Seconds: 33, minSeconds: 10, maxSeconds: 40 });
    expect(calcDurationStats([]).avgSeconds).toBeNull();
    expect(sampleLevel(4)).toBe('INSUFFICIENT');
    expect(sampleLevel(5)).toBe('PRELIMINARY');
    expect(sampleLevel(20)).toBe('RELIABLE');
  });
});
