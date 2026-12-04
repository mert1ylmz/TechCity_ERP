export type CountReminderPhase = 'TOMORROW' | 'TODAY' | 'ACTIVE' | 'OVERDUE' | 'UPCOMING';

const istDay = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

const dayIndex = (d: Date) => {
  const [y, m, day] = istDay(d).split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, day) / 86_400_000);
};

/**
 * Sayım hatırlatma evresi (Türkiye gününe göre): sayımdan 1 gün önce TOMORROW,
 * başlangıç gününde TODAY, aralık sürerken ACTIVE, bitişten sonra OVERDUE.
 * Daha uzaktaki sayımlar UPCOMING (görev olarak gösterilmez).
 */
export function countReminderPhase(startsAt: Date, endsAt: Date, now: Date = new Date()): CountReminderPhase {
  if (now.getTime() > endsAt.getTime()) return 'OVERDUE';
  const diff = dayIndex(startsAt) - dayIndex(now);
  if (diff > 1) return 'UPCOMING';
  if (diff === 1) return 'TOMORROW';
  if (diff === 0) return 'TODAY';
  return 'ACTIVE';
}
