import {
  computeInspectorTimeline,
  DEFAULT_QC_WEEK,
  localDayKey,
  normalizeWeekDef,
  QcShiftCalendar,
} from './qc-worktime';

/** İstanbul yerel saatini UTC ms'ye çevirir (UTC+3). */
const tr = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+03:00`);
const TUE = '2026-12-01';
const WED = '2026-12-02';
const SAT = '2026-12-05';
const SUN = '2026-12-06';

describe('qc-worktime', () => {
  const cal = new QcShiftCalendar();

  it('builds weekday windows from the default schedule (09:00–18:05, 4 molalar)', () => {
    const w = cal.day(TUE)!;
    expect(w.shiftStart).toBe(tr(TUE, '09:00'));
    expect(w.shiftEnd).toBe(tr(TUE, '18:05'));
    expect(w.breaks).toHaveLength(4);
    const workMinutes = w.work.reduce((s, i) => s + (i.end - i.start), 0) / 60_000;
    expect(workMinutes).toBe(545 - 60); // 9 sa 5 dk − (10+30+10+10)
    expect(cal.day(SAT)!.shiftEnd).toBe(tr(SAT, '14:00'));
    expect(cal.day(SUN)).toBeNull();
    expect(localDayKey(tr(TUE, '00:30'))).toBe(TUE);
  });

  it('counts break and after-hours work as active but reports it separately', () => {
    const now = tr(WED, '10:00');
    const { items } = computeInspectorTimeline(
      [
        { id: 'lunch', start: tr(TUE, '12:20'), end: tr(TUE, '13:10') }, // 10 dk iş + 30 dk mola + 10 dk iş
        { id: 'late', start: tr(TUE, '17:55'), end: tr(TUE, '18:25') }, // 10 dk iş + 20 dk mesai dışı
      ],
      cal,
      now,
    );
    expect(items.get('lunch')).toMatchObject({ activeSeconds: 50 * 60, inShiftSeconds: 20 * 60, inBreakSeconds: 30 * 60, overnight: false });
    expect(items.get('late')).toMatchObject({ activeSeconds: 30 * 60, inShiftSeconds: 10 * 60, offShiftSeconds: 20 * 60 });
  });

  it('only counts in-shift time for overnight units and flags them', () => {
    const now = tr(WED, '18:00');
    const { items } = computeInspectorTimeline(
      [{ id: 'night', start: tr(TUE, '18:00'), end: tr(WED, '09:30') }],
      cal,
      now,
    );
    const bd = items.get('night')!;
    expect(computeInspectorTimeline([{ id: 'night', start: tr(TUE, '18:10'), end: tr(WED, '09:30') }], cal, now).days.map((d) => d.date)).toEqual([WED]);
    expect(bd.overnight).toBe(true);
    expect(bd.activeSeconds).toBe(5 * 60 + 30 * 60); // Salı 18:00–18:05 + Çarşamba 09:00–09:30
    expect(bd.excludedSeconds).toBe((15 * 60 - 5) * 60); // 18:05 → 09:00
  });

  it('splits overlapping inspections equally so staff time is not double counted', () => {
    const { items, days } = computeInspectorTimeline(
      [
        { id: 'a', start: tr(TUE, '09:00'), end: tr(TUE, '09:40') },
        { id: 'b', start: tr(TUE, '09:20'), end: tr(TUE, '10:00') },
      ],
      cal,
      tr(TUE, '10:00'),
    );
    expect(items.get('a')!.activeSeconds).toBe(30 * 60); // 20 dk tek + 20 dk / 2
    expect(items.get('b')!.activeSeconds).toBe(30 * 60);
    expect(days[0].activeWorkSeconds).toBe(60 * 60);
  });

  it('computes day start / between / day end idle time excluding breaks', () => {
    const { days } = computeInspectorTimeline(
      [
        { id: '1', start: tr(TUE, '09:15'), end: tr(TUE, '10:00') },
        { id: '2', start: tr(TUE, '10:50'), end: tr(TUE, '12:20') }, // 10:00–10:50 boşta (50 dk)
        { id: '3', start: tr(TUE, '13:20'), end: tr(TUE, '17:00') }, // 12:20–13:20: 10 dk + 20 dk boşta, öğle molası düşülür
      ],
      cal,
      tr(WED, '08:00'),
    );
    expect(days).toHaveLength(1);
    const d = days[0];
    expect(d.idleDayStartSeconds).toBe(15 * 60);
    expect(d.idleBetweenSeconds).toBe((50 + 30) * 60);
    // 17:00–18:05 → 65 dk − 16:45–16:55 molası (zaten 17:00'den önce) = 65 dk
    expect(d.idleDayEndSeconds).toBe(65 * 60);
    expect(d.idleSeconds).toBe(d.scheduledWorkSeconds - d.activeWorkSeconds);
    // 11:00, 15:00 ve 16:45 çay molaları muayene sırasında geçti: molada çalışma
    expect(d.workedInBreakSeconds).toBe(30 * 60);
    expect(d.idleGaps.map((g) => g.kind)).toEqual(['DAY_START', 'BETWEEN', 'BETWEEN', 'DAY_END']);
    const tenOClock = d.hourly[10];
    expect(tenOClock.idle).toBe(50 * 60);
    expect(tenOClock.active).toBe(10 * 60);
    const noon = d.hourly[12];
    expect(noon.breakTime).toBe(30 * 60);
  });

  it('measures today only up to now and skips days without activity', () => {
    const { days } = computeInspectorTimeline(
      [{ id: 'x', start: tr(WED, '09:00'), end: tr(WED, '09:30') }],
      cal,
      tr(WED, '10:00'),
    );
    expect(days.map((d) => d.date)).toEqual([WED]);
    expect(days[0].scheduledWorkSeconds).toBe(60 * 60);
    expect(days[0].idleSeconds).toBe(30 * 60);
    expect(days[0].idleDayEndSeconds).toBe(0); // gün henüz bitmedi
  });

  it('applies schedule versions by date', () => {
    const shortFriday = new QcShiftCalendar([
      {
        effectiveFrom: new Date(tr(WED, '00:00')),
        week: { ...DEFAULT_QC_WEEK, '3': { start: '10:00', end: '12:00', breaks: [] } },
      },
    ]);
    expect(shortFriday.day(TUE)!.shiftStart).toBe(tr(TUE, '09:00'));
    expect(shortFriday.day(WED)!.shiftStart).toBe(tr(WED, '10:00'));
  });

  it('validates week definitions with Turkish errors', () => {
    expect(() => normalizeWeekDef({ '1': { start: '18:00', end: '09:00', breaks: [] } })).toThrow(/paydos/);
    expect(() =>
      normalizeWeekDef({ '1': { start: '09:00', end: '18:00', breaks: [{ start: '08:00', end: '08:10' }] } }),
    ).toThrow(/mesai saatleri içinde/);
    const ok = normalizeWeekDef(DEFAULT_QC_WEEK);
    expect(ok['0']).toBeNull();
    expect(ok['1']!.breaks).toHaveLength(4);
  });
});
