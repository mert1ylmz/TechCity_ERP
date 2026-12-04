import { countReminderPhase } from './count-phase';

describe('countReminderPhase', () => {
  const start = new Date('2026-12-10T09:00:00+03:00');
  const end = new Date('2026-12-11T18:00:00+03:00');

  it('2+ gün öncesi UPCOMING', () => {
    expect(countReminderPhase(start, end, new Date('2026-12-08T10:00:00+03:00'))).toBe('UPCOMING');
  });
  it('1 gün önce TOMORROW', () => {
    expect(countReminderPhase(start, end, new Date('2026-12-09T00:30:00+03:00'))).toBe('TOMORROW');
  });
  it('başlangıç günü TODAY (başlangıç saatinden önce de)', () => {
    expect(countReminderPhase(start, end, new Date('2026-12-10T07:00:00+03:00'))).toBe('TODAY');
  });
  it('çok günlü aralıkta ACTIVE', () => {
    expect(countReminderPhase(start, end, new Date('2026-12-11T10:00:00+03:00'))).toBe('ACTIVE');
  });
  it('bitişten sonra OVERDUE', () => {
    expect(countReminderPhase(start, end, new Date('2026-12-12T10:00:00+03:00'))).toBe('OVERDUE');
  });
  it('gece yarısı Türkiye saatine göre hesaplanır', () => {
    // 2026-12-08T21:30Z = 09 Aralık 00:30 TR
    expect(countReminderPhase(start, end, new Date('2026-12-08T21:30:00Z'))).toBe('TOMORROW');
  });
});
