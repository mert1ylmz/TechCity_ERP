/**
 * KK mesai / mola zaman motoru.
 *
 * Kurallar (docs/Kalite Kontrol Planları/KK_Performans_Metrik_Sozlugu.md):
 * - Muayenenin açık olduğu süre aktif sayılır; mesai içi, molada ve mesai dışı kısımlar ayrı tutulur.
 * - Gece personelde kalan muayenelerde (başlangıç ve bitiş farklı günlerde) yalnızca mesai içi kısım sayılır.
 * - Aynı anda açık birden fazla muayene varsa çakışan süre aralarında eşit bölünür; gece kalan ürünler
 *   aynı gün açılmış ürünlerle süre paylaşmaz.
 * - Boşta kalma = mesai içi (molalar hariç) elinde açık muayene olmadan geçen süre; yalnızca hareket olan günlerde.
 */

/** Europe/Istanbul — 2016'dan beri sabit UTC+3 (yaz saati yok). */
export const QC_TZ_OFFSET_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;

export interface QcBreakDef {
  start: string; // "HH:MM"
  end: string;
  label?: string;
}

export interface QcDayDef {
  start: string;
  end: string;
  breaks: QcBreakDef[];
}

/** "0".."6" (0 = Pazar) → gün tanımı veya null (çalışılmayan gün). */
export type QcWeekDef = Record<string, QcDayDef | null>;

export interface QcShiftVersion {
  effectiveFrom: Date;
  week: QcWeekDef;
}

const WEEKDAY_DEF: QcDayDef = {
  start: '09:00',
  end: '18:05',
  breaks: [
    { start: '11:00', end: '11:10', label: 'Çay molası' },
    { start: '12:30', end: '13:00', label: 'Öğle yemeği' },
    { start: '15:00', end: '15:10', label: 'Çay molası' },
    { start: '16:45', end: '16:55', label: 'Çay molası' },
  ],
};

export const DEFAULT_QC_WEEK: QcWeekDef = {
  '0': null,
  '1': WEEKDAY_DEF,
  '2': WEEKDAY_DEF,
  '3': WEEKDAY_DEF,
  '4': WEEKDAY_DEF,
  '5': WEEKDAY_DEF,
  '6': {
    start: '09:00',
    end: '14:00',
    breaks: [
      { start: '10:30', end: '10:40', label: 'Çay molası' },
      { start: '12:30', end: '12:40', label: 'Çay molası' },
    ],
  },
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function hhmmToMinutes(value: string): number {
  const m = HHMM.exec(value);
  if (!m) throw new Error(`Geçersiz saat: "${value}" (SS:DD bekleniyor)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** İstemciden gelen haftalık takvimi doğrular ve normalize eder. Hata mesajları Türkçedir. */
export function normalizeWeekDef(raw: unknown): QcWeekDef {
  if (!raw || typeof raw !== 'object') throw new Error('Haftalık takvim nesnesi bekleniyor');
  const src = raw as Record<string, unknown>;
  const out: QcWeekDef = {};
  for (let d = 0; d <= 6; d++) {
    const key = String(d);
    const day = src[key];
    if (day === null || day === undefined) {
      out[key] = null;
      continue;
    }
    const dd = day as Partial<QcDayDef>;
    const start = hhmmToMinutes(String(dd.start ?? ''));
    const end = hhmmToMinutes(String(dd.end ?? ''));
    if (end <= start) throw new Error(`Gün ${key}: paydos saati mesai başlangıcından sonra olmalı`);
    const breaks = (Array.isArray(dd.breaks) ? dd.breaks : []).map((b) => {
      const bs = hhmmToMinutes(String(b?.start ?? ''));
      const be = hhmmToMinutes(String(b?.end ?? ''));
      if (be <= bs) throw new Error(`Gün ${key}: mola bitişi başlangıcından sonra olmalı (${b?.start}–${b?.end})`);
      if (bs < start || be > end) throw new Error(`Gün ${key}: mola (${b?.start}–${b?.end}) mesai saatleri içinde olmalı`);
      return { start: String(b.start), end: String(b.end), ...(b?.label ? { label: String(b.label).slice(0, 40) } : {}) };
    });
    breaks.sort((a, b) => hhmmToMinutes(a.start) - hhmmToMinutes(b.start));
    for (let i = 1; i < breaks.length; i++) {
      if (hhmmToMinutes(breaks[i].start) < hhmmToMinutes(breaks[i - 1].end)) {
        throw new Error(`Gün ${key}: molalar çakışıyor`);
      }
    }
    out[key] = { start: String(dd.start), end: String(dd.end), breaks };
  }
  return out;
}

export function localDayKey(ms: number): string {
  return new Date(ms + QC_TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function localDayStartMs(dayKey: string): number {
  return Date.parse(`${dayKey}T00:00:00Z`) - QC_TZ_OFFSET_MS;
}

export function localHour(ms: number): number {
  return new Date(ms + QC_TZ_OFFSET_MS).getUTCHours();
}

interface Interval {
  start: number;
  end: number;
}

export interface DayWindows {
  dayKey: string;
  shiftStart: number;
  shiftEnd: number;
  work: Interval[];
  breaks: Interval[];
}

export class QcShiftCalendar {
  private readonly versions: QcShiftVersion[];
  private readonly cache = new Map<string, DayWindows | null>();

  constructor(versions: QcShiftVersion[] = []) {
    this.versions = [...versions].sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  }

  /** Verilen andaki geçerli takvim; ilk sürümden önceki tarihler için varsayılan takvim. */
  weekAt(ms: number): QcWeekDef {
    let week: QcWeekDef = DEFAULT_QC_WEEK;
    for (const v of this.versions) {
      if (v.effectiveFrom.getTime() <= ms) week = v.week;
      else break;
    }
    return week;
  }

  day(dayKey: string): DayWindows | null {
    if (this.cache.has(dayKey)) return this.cache.get(dayKey)!;
    const dayStart = localDayStartMs(dayKey);
    // Gün içinde kaydedilen takvim değişikliği o günün tamamına uygulanır.
    const week = this.weekAt(dayStart + DAY_MS - 1);
    const weekday = new Date(dayStart + QC_TZ_OFFSET_MS).getUTCDay();
    const def = week[String(weekday)] ?? null;
    let result: DayWindows | null = null;
    if (def) {
      const at = (hhmm: string) => dayStart + hhmmToMinutes(hhmm) * 60_000;
      const shiftStart = at(def.start);
      const shiftEnd = at(def.end);
      const breaks = def.breaks
        .map((b) => ({ start: Math.max(shiftStart, at(b.start)), end: Math.min(shiftEnd, at(b.end)) }))
        .filter((b) => b.end > b.start)
        .sort((a, b) => a.start - b.start);
      const work: Interval[] = [];
      let cursor = shiftStart;
      for (const b of breaks) {
        if (b.start > cursor) work.push({ start: cursor, end: b.start });
        cursor = Math.max(cursor, b.end);
      }
      if (shiftEnd > cursor) work.push({ start: cursor, end: shiftEnd });
      result = { dayKey, shiftStart, shiftEnd, work, breaks };
    }
    this.cache.set(dayKey, result);
    return result;
  }

  kindAt(ms: number): 'WORK' | 'BREAK' | 'OFF' {
    const w = this.day(localDayKey(ms));
    if (!w || ms < w.shiftStart || ms >= w.shiftEnd) return 'OFF';
    return w.breaks.some((b) => ms >= b.start && ms < b.end) ? 'BREAK' : 'WORK';
  }
}

export interface TimelineItem {
  id: string;
  start: number;
  /** Tamamlanma / iptal anı; açık muayenelerde "şu an". */
  end: number;
}

export interface ItemActiveBreakdown {
  /** Performans hesaplarında kullanılan aktif süre (sn). */
  activeSeconds: number;
  inShiftSeconds: number;
  inBreakSeconds: number;
  offShiftSeconds: number;
  /** Gece kalan muayenede sayılmayan mola / mesai dışı süre. */
  excludedSeconds: number;
  /** Başlangıç ve bitiş farklı günlerde (gün sonu iade edilmedi). */
  overnight: boolean;
}

export type IdleGapKind = 'DAY_START' | 'BETWEEN' | 'DAY_END';

export interface IdleGap {
  kind: IdleGapKind;
  start: string;
  end: string;
  idleSeconds: number;
}

export interface DayTimeline {
  date: string;
  hasShift: boolean;
  shiftStart: string | null;
  shiftEnd: string | null;
  /** Bu güne kadar geçen planlı çalışma süresi (molalar hariç). */
  scheduledWorkSeconds: number;
  scheduledBreakSeconds: number;
  activeWorkSeconds: number;
  workedInBreakSeconds: number;
  overtimeSeconds: number;
  idleSeconds: number;
  idleDayStartSeconds: number;
  idleBetweenSeconds: number;
  idleDayEndSeconds: number;
  firstActivityAt: string | null;
  lastActivityAt: string | null;
  idleGaps: IdleGap[];
  /** Yerel saate göre 0–23 saatlik dağılım (sn). */
  hourly: Array<{ hour: number; active: number; idle: number; breakTime: number }>;
}

export interface InspectorTimeline {
  items: Map<string, ItemActiveBreakdown>;
  days: DayTimeline[];
}

function overlap(a: Interval, b: Interval): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function addHourly(
  hourly: DayTimeline['hourly'],
  start: number,
  end: number,
  field: 'active' | 'idle' | 'breakTime',
  sign = 1,
) {
  let cur = start;
  while (cur < end) {
    const hourStart = cur - ((cur + QC_TZ_OFFSET_MS) % 3_600_000);
    const next = Math.min(end, hourStart + 3_600_000);
    hourly[localHour(cur)][field] += (sign * (next - cur)) / 1000;
    cur = next;
  }
}

function emptyHourly(): DayTimeline['hourly'] {
  return Array.from({ length: 24 }, (_, hour) => ({ hour, active: 0, idle: 0, breakTime: 0 }));
}

/**
 * Bir personelin muayenelerinden muayene bazlı aktif süreleri ve gün bazlı mesai / boşta kalma çizelgesini hesaplar.
 * `dayFilter` verilirse yalnızca o günler raporlanır (muayene süreleri her zaman tam hesaplanır).
 */
export function computeInspectorTimeline(
  rawItems: TimelineItem[],
  calendar: QcShiftCalendar,
  nowMs: number,
  dayFilter?: (dayKey: string) => boolean,
): InspectorTimeline {
  const items = rawItems.filter((i) => Number.isFinite(i.start) && Number.isFinite(i.end) && i.end > i.start);
  const breakdown = new Map<string, ItemActiveBreakdown>();
  const overnight = new Map<string, boolean>();
  for (const it of items) {
    const isOvernight = localDayKey(it.start) !== localDayKey(it.end - 1);
    overnight.set(it.id, isOvernight);
    breakdown.set(it.id, {
      activeSeconds: 0,
      inShiftSeconds: 0,
      inBreakSeconds: 0,
      offShiftSeconds: 0,
      excludedSeconds: 0,
      overnight: isOvernight,
    });
  }
  if (items.length === 0) return { items: breakdown, days: [] };

  // Kesim noktaları: muayene başlangıç/bitişleri + her günün gece yarısı, mesai ve mola sınırları
  const points = new Set<number>();
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const it of items) {
    points.add(it.start);
    points.add(it.end);
    minMs = Math.min(minMs, it.start);
    maxMs = Math.max(maxMs, it.end);
  }
  const dayKeys: string[] = [];
  for (let d = localDayStartMs(localDayKey(minMs)); d <= maxMs; d += DAY_MS) {
    const key = localDayKey(d);
    dayKeys.push(key);
    points.add(d);
    const w = calendar.day(key);
    if (w) {
      points.add(w.shiftStart);
      points.add(w.shiftEnd);
      for (const b of w.breaks) {
        points.add(b.start);
        points.add(b.end);
      }
    }
  }
  const sorted = Array.from(points).filter((p) => p >= minMs && p <= maxMs).sort((a, b) => a - b);

  const starts = [...items].sort((a, b) => a.start - b.start);
  const active = new Set<TimelineItem>();
  let startIdx = 0;

  // Gün bazlı kapsanan (union) segmentler
  const covered = new Map<string, Array<Interval & { kind: 'WORK' | 'BREAK' | 'OFF'; counted: boolean }>>();

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    while (startIdx < starts.length && starts[startIdx].start <= a) {
      active.add(starts[startIdx]);
      startIdx++;
    }
    for (const it of Array.from(active)) if (it.end <= a) active.delete(it);
    if (active.size === 0) continue;

    const mid = a + (b - a) / 2;
    const kind = calendar.kindAt(mid);
    const segSeconds = (b - a) / 1000;
    // Gün sonu iade edilmemiş (gece kalan) ürünler, aynı gün açılmış ürünlerin süresini paylaşmaz
    const fresh = Array.from(active).filter((it) => !overnight.get(it.id));
    const participants = fresh.length > 0 ? fresh : Array.from(active);
    if (participants.length < active.size) {
      for (const it of active) {
        if (overnight.get(it.id)) breakdown.get(it.id)!.excludedSeconds += segSeconds;
      }
    }
    const share = segSeconds / participants.length;
    let counted = kind === 'WORK';
    for (const it of participants) {
      const bd = breakdown.get(it.id)!;
      const isOvernight = overnight.get(it.id)!;
      if (kind === 'WORK') {
        bd.inShiftSeconds += share;
        bd.activeSeconds += share;
      } else if (isOvernight) {
        bd.excludedSeconds += share;
      } else {
        if (kind === 'BREAK') bd.inBreakSeconds += share;
        else bd.offShiftSeconds += share;
        bd.activeSeconds += share;
        counted = true;
      }
    }
    const key = localDayKey(mid);
    if (!covered.has(key)) covered.set(key, []);
    covered.get(key)!.push({ start: a, end: b, kind, counted });
  }

  for (const bd of breakdown.values()) {
    bd.activeSeconds = Math.round(bd.activeSeconds);
    bd.inShiftSeconds = Math.round(bd.inShiftSeconds);
    bd.inBreakSeconds = Math.round(bd.inBreakSeconds);
    bd.offShiftSeconds = Math.round(bd.offShiftSeconds);
    bd.excludedSeconds = Math.round(bd.excludedSeconds);
  }

  // Yalnızca sayılan çalışma olan günler raporlanır (ör. paydostan sonra okutulup gece bırakılan ürün o günü "boşta" yapmaz)
  const activityDays = new Set<string>();
  for (const [key, segs] of covered.entries()) {
    if (segs.some((s) => s.counted)) activityDays.add(key);
  }

  const days: DayTimeline[] = [];
  for (const key of dayKeys) {
    if (!activityDays.has(key)) continue;
    if (dayFilter && !dayFilter(key)) continue;
    const w = calendar.day(key);
    const segs = (covered.get(key) ?? []).filter((s) => s.counted);
    const hourly = emptyHourly();
    const day: DayTimeline = {
      date: key,
      hasShift: !!w,
      shiftStart: w ? new Date(w.shiftStart).toISOString() : null,
      shiftEnd: w ? new Date(w.shiftEnd).toISOString() : null,
      scheduledWorkSeconds: 0,
      scheduledBreakSeconds: 0,
      activeWorkSeconds: 0,
      workedInBreakSeconds: 0,
      overtimeSeconds: 0,
      idleSeconds: 0,
      idleDayStartSeconds: 0,
      idleBetweenSeconds: 0,
      idleDayEndSeconds: 0,
      firstActivityAt: segs.length ? new Date(segs[0].start).toISOString() : null,
      lastActivityAt: segs.length ? new Date(segs[segs.length - 1].end).toISOString() : null,
      idleGaps: [],
      hourly,
    };

    for (const s of segs) {
      const sec = (s.end - s.start) / 1000;
      if (s.kind === 'WORK') day.activeWorkSeconds += sec;
      else if (s.kind === 'BREAK') day.workedInBreakSeconds += sec;
      else day.overtimeSeconds += sec;
      addHourly(hourly, s.start, s.end, 'active');
    }

    if (w) {
      const horizon = Math.min(w.shiftEnd, nowMs);
      for (const wk of w.work) day.scheduledWorkSeconds += overlap(wk, { start: wk.start, end: horizon }) / 1000;
      for (const br of w.breaks) {
        const sec = overlap(br, { start: br.start, end: horizon }) / 1000;
        day.scheduledBreakSeconds += sec;
        if (sec > 0) addHourly(hourly, br.start, Math.min(br.end, horizon), 'breakTime');
      }
      // Molada çalışılan süre aktif sayıldığı için mola (dinlenme) dağılımından düşülür
      for (const s of segs) {
        if (s.kind === 'BREAK') addHourly(hourly, s.start, Math.min(s.end, horizon), 'breakTime', -1);
      }

      // Boşta kalma: mesai penceresinde kapsanmayan aralıklar ∩ çalışma (mola hariç) pencereleri
      const merged = mergeIntervals(segs.filter((s) => s.end > w.shiftStart && s.start < horizon));
      const gaps: Interval[] = [];
      let cursor = w.shiftStart;
      for (const m of merged) {
        if (m.start > cursor) gaps.push({ start: cursor, end: Math.min(m.start, horizon) });
        cursor = Math.max(cursor, m.end);
      }
      if (horizon > cursor) gaps.push({ start: cursor, end: horizon });

      for (const g of gaps) {
        if (g.end <= g.start) continue;
        let idleMs = 0;
        for (const wk of w.work) {
          const ov = overlap(g, wk);
          if (ov > 0) {
            idleMs += ov;
            addHourly(hourly, Math.max(g.start, wk.start), Math.min(g.end, wk.end), 'idle');
          }
        }
        if (idleMs <= 0) continue;
        const idleSec = idleMs / 1000;
        let kind: IdleGapKind = 'BETWEEN';
        if (merged.length === 0 || g.start <= w.shiftStart) kind = 'DAY_START';
        else if (g.end >= w.shiftEnd) kind = 'DAY_END';
        day.idleSeconds += idleSec;
        if (kind === 'DAY_START') day.idleDayStartSeconds += idleSec;
        else if (kind === 'DAY_END') day.idleDayEndSeconds += idleSec;
        else day.idleBetweenSeconds += idleSec;
        day.idleGaps.push({
          kind,
          start: new Date(g.start).toISOString(),
          end: new Date(g.end).toISOString(),
          idleSeconds: Math.round(idleSec),
        });
      }
    }

    for (const k of [
      'scheduledWorkSeconds',
      'scheduledBreakSeconds',
      'activeWorkSeconds',
      'workedInBreakSeconds',
      'overtimeSeconds',
      'idleSeconds',
      'idleDayStartSeconds',
      'idleBetweenSeconds',
      'idleDayEndSeconds',
    ] as const) {
      day[k] = Math.round(day[k]);
    }
    for (const h of hourly) {
      h.active = Math.round(h.active);
      h.idle = Math.round(h.idle);
      h.breakTime = Math.max(0, Math.round(h.breakTime));
    }
    days.push(day);
  }

  return { items: breakdown, days };
}

function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const it of sorted) {
    const last = out[out.length - 1];
    if (last && it.start <= last.end) last.end = Math.max(last.end, it.end);
    else out.push({ start: it.start, end: it.end });
  }
  return out;
}
