import { NotFoundException } from '@nestjs/common';
import { QcAnalyticsService } from './qc-analytics.service';

describe('QcAnalyticsService', () => {
  const ctx = { userId: 'u-mgr' };

  function makePrismaMock() {
    return {
      category: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      qcInspection: {
        findMany: jest.fn(),
      },
      unit: {
        findMany: jest.fn(),
      },
      user: {
        findMany: jest.fn(),
      },
    };
  }

  it('computes category and staff averages excluding correction rows and resolves SLA thresholds cleanly', async () => {
    const prisma = makePrismaMock();
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new QcAnalyticsService(prisma as any, audit as any);

    const now = Date.now();
    const minAgo = (m: number) => new Date(now - m * 60_000);

    // Kategori hiyerarşisi: Elektronik (hedefsiz) -> Oyun Konsolları (45 dk hedef) -> El Konsolları (miras 45 dk)
    // ve Robot Süpürgeler (hedefsiz; 3 tamamlanan kayıt var -> ort x 1.5 kullanılacak)
    // ve Akıllı Saatler (hedefsiz, <3 kayıt -> varsayılan 120 dk kullanılacak)
    prisma.category.findMany.mockResolvedValue([
      { id: 'cat-root', name: 'Elektronik', parentId: null, qcTargetMinutes: null },
      { id: 'cat-console', name: 'Oyun Konsolları', parentId: 'cat-root', qcTargetMinutes: 45 },
      { id: 'cat-handheld', name: 'El Konsolları', parentId: 'cat-console', qcTargetMinutes: null },
      { id: 'cat-robot', name: 'Robot Süpürgeler', parentId: 'cat-root', qcTargetMinutes: null },
      { id: 'cat-watch', name: 'Akıllı Saatler', parentId: 'cat-root', qcTargetMinutes: null },
    ]);

    // Tamamlanan muayeneler (isCorrection: false DB where koşulu ile filtrelenir; burada servis katmanı davranışı test edilir)
    prisma.qcInspection.findMany.mockResolvedValue([
      // El Konsolları: Ali (1800s = 30 dk), Veli (3600s = 60 dk)
      {
        id: 'insp-1',
        inspectorId: 'u-ali',
        startedAt: minAgo(120),
        completedAt: minAgo(90),
        durationSeconds: 1800,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p-1', name: 'Steam Deck', categoryId: 'cat-handheld' } },
          qcTransferItems: [{ transfer: { acceptedAt: minAgo(150) } }],
        },
      },
      {
        id: 'insp-2',
        inspectorId: 'u-veli',
        startedAt: minAgo(140),
        completedAt: minAgo(80),
        durationSeconds: 3600,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p-2', name: 'ASUS ROG Ally', categoryId: 'cat-handheld' } },
          qcTransferItems: [{ transfer: { acceptedAt: minAgo(170) } }],
        },
      },
      // Robot Süpürgeler: Ali 3 adet kayıt (600s, 1200s, 1800s => ort 1200s = 20 dk => 1.5x = 1800s = 30 dk)
      {
        id: 'insp-3',
        inspectorId: 'u-ali',
        startedAt: minAgo(200),
        completedAt: minAgo(190),
        durationSeconds: 600,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p-3', name: 'Roborock S8', categoryId: 'cat-robot' } },
          qcTransferItems: [],
        },
      },
      {
        id: 'insp-4',
        inspectorId: 'u-ali',
        startedAt: minAgo(220),
        completedAt: minAgo(200),
        durationSeconds: 1200,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p-3', name: 'Roborock S8', categoryId: 'cat-robot' } },
          qcTransferItems: [],
        },
      },
      {
        id: 'insp-5',
        inspectorId: 'u-ali',
        startedAt: minAgo(250),
        completedAt: minAgo(220),
        durationSeconds: 1800,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p-3', name: 'Roborock S8', categoryId: 'cat-robot' } },
          qcTransferItems: [],
        },
      },
    ]);

    // Aktif eldeki cihazlar:
    // 1) El Konsolları (miras hedef 45 dk = 2700s): Ali'nin elinde 60 dk -> OVERDUE (CATEGORY_TARGET)
    // 2) Robot Süpürgeler (kat ort 20 dk * 1.5 = 30 dk = 1800s): Veli'nin elinde 25 dk -> WARNING (25/30 = 83% -> CATEGORY_AVG_1_5X)
    // 3) Akıllı Saatler (<3 kayıt -> varsayılan 120 dk = 7200s): Veli'nin elinde 15 dk -> NORMAL (DEFAULT)
    prisma.unit.findMany.mockResolvedValue([
      {
        id: 'u-act-1',
        erpSerial: '100001',
        qcStartedAt: minAgo(60),
        qcStartedById: 'u-ali',
        updatedAt: minAgo(60),
        variant: { product: { id: 'p-1', name: 'Steam Deck', categoryId: 'cat-handheld' } },
        inspections: [{ inspectorId: 'u-ali', startedAt: minAgo(60) }],
        qcTransferItems: [{ transfer: { transferNo: 'KKG-001', acceptedAt: minAgo(90) } }],
      },
      {
        id: 'u-act-2',
        erpSerial: '100002',
        qcStartedAt: minAgo(25),
        qcStartedById: 'u-veli',
        updatedAt: minAgo(25),
        variant: { product: { id: 'p-3', name: 'Roborock S8', categoryId: 'cat-robot' } },
        inspections: [{ inspectorId: 'u-veli', startedAt: minAgo(25) }],
        qcTransferItems: [],
      },
      {
        id: 'u-act-3',
        erpSerial: '100003',
        qcStartedAt: minAgo(15),
        qcStartedById: 'u-veli',
        updatedAt: minAgo(15),
        variant: { product: { id: 'p-4', name: 'Apple Watch', categoryId: 'cat-watch' } },
        inspections: [{ inspectorId: 'u-veli', startedAt: minAgo(15) }],
        qcTransferItems: [],
      },
    ]);

    prisma.user.findMany.mockResolvedValue([
      { id: 'u-ali', fullName: 'Ali Yılmaz' },
      { id: 'u-veli', fullName: 'Veli Demir' },
    ]);

    const res = await svc.getPerformanceDashboard({ days: 30 });

    // Prisma query'sinin düzeltme kayıtlarını hariç tuttuğunu doğrula
    expect(prisma.qcInspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isCorrection: false }),
      }),
    );

    expect(res.summary.completedCount).toBe(5);
    expect(res.summary.inProgressCount).toBe(3);
    expect(res.summary.overdueCount).toBe(1);
    expect(res.summary.warningCount).toBe(1);

    // Kategori miras hedefi & istatistikleri
    const handheldCat = res.categories.find((c) => c.categoryId === 'cat-handheld');
    expect(handheldCat).toBeDefined();
    expect(handheldCat!.completedCount).toBe(2);
    expect(handheldCat!.avgDurationSeconds).toBe(2700); // (1800 + 3600)/2
    expect(handheldCat!.targetMinutes).toBeNull();
    expect(handheldCat!.effectiveTargetMinutes).toBe(45);
    expect(handheldCat!.overdueCount).toBe(1);
    expect(handheldCat!.avgQcExitSeconds).toBe(4500); // (3600 + 5400)/2 = 4500s

    // Aktif eldeki ürünlerin SLA kaynağı ve alarm seviyesi
    const active1 = res.activeUnits.find((a) => a.unitId === 'u-act-1')!;
    const active2 = res.activeUnits.find((a) => a.unitId === 'u-act-2')!;
    const active3 = res.activeUnits.find((a) => a.unitId === 'u-act-3')!;

    expect(active1.thresholdSource).toBe('CATEGORY_TARGET');
    expect(active1.thresholdSeconds).toBe(2700);
    expect(active1.alertLevel).toBe('OVERDUE');

    expect(active2.thresholdSource).toBe('CATEGORY_AVG_1_5X');
    expect(active2.thresholdSeconds).toBe(1800);
    expect(active2.alertLevel).toBe('WARNING');

    expect(active3.thresholdSource).toBe('DEFAULT');
    expect(active3.thresholdSeconds).toBe(7200);
    expect(active3.alertLevel).toBe('NORMAL');

    // Personel özeti ve kategori kırılımı
    const ali = res.staff.find((s) => s.inspectorId === 'u-ali')!;
    expect(ali.completedCount).toBe(4);
    expect(ali.avgDurationSeconds).toBe(1350); // (1800 + 600 + 1200 + 1800)/4
    expect(ali.overdueCount).toBe(1);
    const aliHandheld = ali.byCategory.find((b) => b.categoryId === 'cat-handheld')!;
    expect(aliHandheld.avgDurationSeconds).toBe(1800);
    expect(aliHandheld.categoryAvgDurationSeconds).toBe(2700);
    expect(aliHandheld.deltaPct).toBeCloseTo(-33.3, 1);

    // Filtre seçeneklerinde yalnızca KK'dan geçmiş veya aktif KK'daki kategoriler yer almalı
    const filterCatIds = res.filterOptions.categories.map((c) => c.id);
    expect(filterCatIds).toEqual(expect.arrayContaining(['cat-handheld', 'cat-robot', 'cat-watch']));
    expect(filterCatIds).not.toContain('cat-root');
    expect(filterCatIds).not.toContain('cat-console');
  });

  it('filters inspections and active units hierarchically by parent categoryId', async () => {
    const prisma = makePrismaMock();
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new QcAnalyticsService(prisma as any, audit as any);

    const now = Date.now();
    const minAgo = (m: number) => new Date(now - m * 60_000);

    prisma.category.findMany.mockResolvedValue([
      { id: 'cat-console', name: 'Oyun Konsolları', parentId: null, qcTargetMinutes: 45 },
      { id: 'cat-handheld', name: 'El Konsolları', parentId: 'cat-console', qcTargetMinutes: null },
      { id: 'cat-phone', name: 'Cep Telefonları', parentId: null, qcTargetMinutes: 30 },
    ]);

    prisma.qcInspection.findMany.mockResolvedValue([
      {
        id: 'i1',
        inspectorId: 'u-1',
        startedAt: minAgo(50),
        completedAt: minAgo(10),
        durationSeconds: 2400,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p1', name: 'PS5', categoryId: 'cat-handheld' } },
          qcTransferItems: [],
        },
      },
      {
        id: 'i2',
        inspectorId: 'u-1',
        startedAt: minAgo(30),
        completedAt: minAgo(10),
        durationSeconds: 1200,
        isCorrection: false,
        unit: {
          variant: { product: { id: 'p2', name: 'iPhone', categoryId: 'cat-phone' } },
          qcTransferItems: [],
        },
      },
    ]);

    prisma.unit.findMany.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([{ id: 'u-1', fullName: 'Ali' }]);

    const res = await svc.getPerformanceDashboard({ categoryId: 'cat-console', days: 0 });
    expect(res.summary.completedCount).toBe(1);
    expect(res.categories).toHaveLength(1);
    expect(res.categories[0].categoryId).toBe('cat-handheld');
  });

  it('updates category target minutes and logs audit entry', async () => {
    const prisma = makePrismaMock();
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new QcAnalyticsService(prisma as any, audit as any);

    prisma.category.findUnique.mockResolvedValue({
      id: 'cat-1',
      name: 'Oyun Konsolları',
      qcTargetMinutes: null,
    });
    prisma.category.update.mockResolvedValue({
      id: 'cat-1',
      name: 'Oyun Konsolları',
      qcTargetMinutes: 40,
    });

    const out = await svc.updateCategoryTarget(ctx as any, 'cat-1', 40);
    expect(out.qcTargetMinutes).toBe(40);
    expect(audit.log).toHaveBeenCalledWith(
      ctx,
      'QC_CATEGORY_TARGET_UPDATE',
      'Category',
      'cat-1',
      { qcTargetMinutes: null },
      { qcTargetMinutes: 40 },
    );

    prisma.category.findUnique.mockResolvedValue(null);
    await expect(svc.updateCategoryTarget(ctx as any, 'missing', 40)).rejects.toThrow(
      NotFoundException,
    );
  });
});
