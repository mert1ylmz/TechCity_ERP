import type { SampleLevel } from './types';

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} sn`;
  const totalMinutes = Math.round(s / 60);
  if (totalMinutes < 60) return `${totalMinutes} dk`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMin = totalMinutes % 60;
  if (totalHours < 24) {
    return remMin > 0 ? `${totalHours} sa ${remMin} dk` : `${totalHours} sa`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days} g ${remHours} sa` : `${days} g`;
}

export function formatPct(value: number | null | undefined, withSign = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = withSign && value > 0 ? '+' : '';
  return `${sign}%${value.toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

export function formatDate(dayKey: string): string {
  const [y, m, d] = dayKey.split('-');
  return `${d}.${m}.${y}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export const COLORS = {
  active: '#2563eb',
  idle: '#f59e0b',
  idleStart: '#fbbf24',
  idleBetween: '#f97316',
  idleEnd: '#fcd34d',
  breakRest: '#cbd5e1',
  breakWork: '#7c3aed',
  overtime: '#0891b2',
  target: '#dc2626',
  good: '#059669',
  bad: '#dc2626',
  grid: '#e2e8f0',
  axis: '#64748b',
};

const SAMPLE_META: Record<SampleLevel, { label: string; className: string; title: string }> = {
  INSUFFICIENT: { label: 'Yetersiz veri', className: 'neutral', title: '5 üründen az — kesin yorum yapılmamalı' },
  PRELIMINARY: { label: 'Ön değerlendirme', className: 'warning', title: '5–19 ürün — eğilim gösterir, kesin değil' },
  RELIABLE: { label: 'Güvenilir', className: 'success', title: '20 ve üzeri ürün' },
};

export function SampleBadge({ level, count }: { level: SampleLevel; count: number }) {
  const meta = SAMPLE_META[level];
  return (
    <span className={`badge ${meta.className}`} title={meta.title} style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
      n={count} · {meta.label}
    </span>
  );
}

/** Pozitif fark = referanstan yavaş (kırmızı), negatif = hızlı (yeşil). Yetersiz örneklemde gri. */
export function DeltaText({ value, uncertain }: { value: number | null; uncertain?: boolean }) {
  if (value === null) return <span className="muted">—</span>;
  const color = uncertain ? 'var(--muted)' : value > 10 ? COLORS.bad : value < -10 ? COLORS.good : 'var(--text-secondary)';
  return (
    <span style={{ color, fontWeight: 600 }} title={uncertain ? 'Yetersiz örneklem — kesin değil' : undefined}>
      {formatPct(value, true)}
      {uncertain ? ' *' : ''}
    </span>
  );
}

export function QualityValue({ value, available }: { value: number | null; available: boolean }) {
  if (!available) return <span className="muted" title="Sistemde henüz tekrar işlem kaydı yok">Veri yok</span>;
  return <span>{formatPct(value)}</span>;
}

export const REASON_LABELS: Record<string, string> = {
  CUSTOMER_PREFERENCE: 'Müşteri beğenmedi / vazgeçti',
  NEW_FAULT: 'Sonradan oluşan arıza',
  MISSING_PART: 'Eksik parça / aksesuar',
  WRONG_PRODUCT_INFO: 'Yanlış ürün bilgisi',
  WRONG_GRADE: 'Hatalı kalite derecesi',
  UNREPORTED_DEFECT: 'Belirtilmeyen kusur',
  OTHER: 'Diğer',
};

export const RESPONSIBILITY_LABELS: Record<string, string> = {
  STAFF: 'Personel',
  CUSTOMER: 'Müşteri',
  PRODUCT: 'Ürün / üretici',
  PART_WAREHOUSE: 'Parça / depo',
  UNDETERMINED: 'Belirsiz',
};

export const VERIFICATION_LABELS: Record<string, string> = {
  PENDING: 'Doğrulama bekliyor',
  VERIFIED: 'Doğrulandı',
  REJECTED: 'Reddedildi',
};

export const SOURCE_LABELS: Record<string, string> = {
  MARKETPLACE_RETURN: 'Pazaryeri iadesi',
  CORRECTION: 'Derece düzeltmesi',
  MANUAL: 'Manuel',
};

export const IDLE_KIND_LABELS: Record<string, string> = {
  DAY_START: 'Gün başı',
  BETWEEN: 'Ürünler arası',
  DAY_END: 'Gün sonu',
};
