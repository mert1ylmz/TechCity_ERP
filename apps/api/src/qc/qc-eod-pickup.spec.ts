import { QcAnalyticsService } from './qc-analytics.service';

/** İstanbul yerel saati (UTC+3). */
const tr = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+03:00`).getTime();
const TUE = '2026-12-01';
const SUN = '2026-12-06';

function makeService(units: unknown[] = [], schedules: unknown[] = []) {
  const prisma: any = {
    qcShiftSchedule: { findMany: jest.fn().mockResolvedValue(schedules) },
    unit: { findMany: jest.fn().mockResolvedValue(units) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'k1', fullName: 'Ayşe KK' }, { id: 'k2', fullName: 'Mehmet KK' }]) },
  };
  return { svc: new QcAnalyticsService(prisma, {} as any), prisma };
}

const held = (erpSerial: string, inspectorId: string | null, qcStartedById: string | null = null) => ({
  erpSerial,
  qcStartedById,
  variant: { product: { name: `Ürün ${erpSerial}` } },
  inspections: inspectorId ? [{ inspectorId }] : [],
});

describe('QcAnalyticsService.getEodPickupAlert', () => {
  it('is silent until 10 minutes before shift end', async () => {
    const { svc, prisma } = makeService([held('100', 'k1')]);
    const probe = await svc.getEodPickupAlert(tr(TUE, '12:00'));
    const end = new Date(probe.shiftEnd!).getTime();

    const early = await svc.getEodPickupAlert(end - 10 * 60_000 - 1000);
    expect(early.active).toBe(false);
    expect(early.staff).toEqual([]);
    expect(prisma.unit.findMany).not.toHaveBeenCalled();
  });

  it('lists staff still holding units from T-10 min, grouped per person', async () => {
    const { svc } = makeService([held('100', 'k1'), held('101', 'k1'), held('102', null, 'k2')]);
    const end = new Date((await svc.getEodPickupAlert(tr(TUE, '12:00'))).shiftEnd!).getTime();

    const res = await svc.getEodPickupAlert(end - 10 * 60_000);
    expect(res.active).toBe(true);
    expect(res.minutesLeft).toBe(10);
    expect(res.staff.map((s) => [s.fullName, s.units.length])).toEqual([
      ['Ayşe KK', 2],
      ['Mehmet KK', 1],
    ]);
  });

  it('stays active after shift end while units remain, then closes after the grace period', async () => {
    const { svc } = makeService([held('100', 'k1')]);
    const end = new Date((await svc.getEodPickupAlert(tr(TUE, '12:00'))).shiftEnd!).getTime();

    const late = await svc.getEodPickupAlert(end + 30 * 60_000);
    expect(late.active).toBe(true);
    expect(late.minutesLeft).toBe(0);
    expect((await svc.getEodPickupAlert(end + 121 * 60_000)).active).toBe(false);
  });

  it('is inactive when nobody holds units or on a day without a shift', async () => {
    const { svc: empty } = makeService([]);
    const end = new Date((await empty.getEodPickupAlert(tr(TUE, '12:00'))).shiftEnd!).getTime();
    expect((await empty.getEodPickupAlert(end - 5 * 60_000)).active).toBe(false);

    const { svc: sunday } = makeService([held('100', 'k1')]);
    const res = await sunday.getEodPickupAlert(tr(SUN, '17:55'));
    expect(res.active).toBe(false);
    expect(res.shiftEnd).toBeNull();
  });
});
