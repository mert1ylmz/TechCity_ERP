import type { ReactNode } from 'react';
import { COLORS, formatDuration, SampleBadge } from './format';
import type { SampleLevel } from './types';

export function Legend({ items }: { items: Array<{ color: string; label: string; dashed?: boolean }> }) {
  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--muted)' }}>
      {items.map((i) => (
        <span key={i.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {i.dashed ? (
            <span style={{ width: 2, height: 12, background: i.color, display: 'inline-block' }} />
          ) : (
            <span style={{ width: 10, height: 10, borderRadius: 2, background: i.color, display: 'inline-block' }} />
          )}
          {i.label}
        </span>
      ))}
    </div>
  );
}

export interface DurationBarRow {
  key: string;
  label: ReactNode;
  value: number | null;
  /** Hedef süre (sn); kırmızı dikey çizgi olarak gösterilir. */
  target?: number | null;
  count: number;
  sampleLevel: SampleLevel;
  extra?: ReactNode;
  onClick?: () => void;
  selected?: boolean;
}

/** Yatay süre çubukları: ortalama aktif süre + hedef çizgisi + örneklem etiketi. */
export function DurationBars({ rows, emptyText }: { rows: DurationBarRow[]; emptyText: string }) {
  if (rows.length === 0) return <div className="muted" style={{ fontSize: 12.5 }}>{emptyText}</div>;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.value ?? 0, r.target ?? 0)));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {rows.map((r) => {
        const pct = r.value ? Math.max(2, (r.value / max) * 100) : 0;
        const targetPct = r.target ? (r.target / max) * 100 : null;
        const over = r.target != null && r.value != null && r.value > r.target;
        const faded = r.sampleLevel === 'INSUFFICIENT';
        return (
          <button
            key={r.key}
            type="button"
            onClick={r.onClick}
            disabled={!r.onClick}
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'left',
              background: r.selected ? 'var(--accent-soft)' : 'transparent',
              border: r.selected ? '1px solid var(--accent)' : '1px solid transparent',
              borderRadius: 6,
              padding: '4px 6px',
              cursor: r.onClick ? 'pointer' : 'default',
              color: 'inherit',
              font: 'inherit',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12.5, marginBottom: 4 }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
                {r.label}
              </span>
              <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                <strong style={{ color: over ? COLORS.bad : undefined }}>{formatDuration(r.value)}</strong>
                {r.target ? <span className="muted" style={{ fontSize: 11 }}>/ {formatDuration(r.target)}</span> : null}
                <SampleBadge level={r.sampleLevel} count={r.count} />
              </span>
            </div>
            <div style={{ position: 'relative', height: 10, background: COLORS.grid, borderRadius: 5 }}>
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  borderRadius: 5,
                  background: over ? COLORS.bad : COLORS.active,
                  opacity: faded ? 0.45 : 1,
                }}
              />
              {targetPct !== null && (
                <div
                  title={`Hedef: ${formatDuration(r.target)}`}
                  style={{ position: 'absolute', left: `${targetPct}%`, top: -3, width: 2, height: 16, background: COLORS.target }}
                />
              )}
            </div>
            {r.extra && <div style={{ marginTop: 4 }}>{r.extra}</div>}
          </button>
        );
      })}
    </div>
  );
}

export interface StackedRow {
  key: string;
  label: ReactNode;
  segments: Array<{ value: number; color: string; label: string }>;
  right?: ReactNode;
  onClick?: () => void;
}

/** %100 yığılmış yatay çubuk (ör. mesai süresinin aktif / boşta / mola dağılımı). */
export function StackedBars({ rows, emptyText }: { rows: StackedRow[]; emptyText: string }) {
  if (rows.length === 0) return <div className="muted" style={{ fontSize: 12.5 }}>{emptyText}</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {rows.map((r) => {
        const total = r.segments.reduce((s, seg) => s + seg.value, 0);
        return (
          <div key={r.key} onClick={r.onClick} style={{ cursor: r.onClick ? 'pointer' : 'default' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5, marginBottom: 4 }}>
              <strong>{r.label}</strong>
              <span className="muted" style={{ fontSize: 11.5 }}>{r.right}</span>
            </div>
            <div style={{ display: 'flex', height: 14, borderRadius: 4, overflow: 'hidden', background: COLORS.grid }}>
              {total > 0 &&
                r.segments
                  .filter((seg) => seg.value > 0)
                  .map((seg) => (
                    <div
                      key={seg.label}
                      title={`${seg.label}: ${formatDuration(seg.value)} (%${Math.round((seg.value / total) * 100)})`}
                      style={{ width: `${(seg.value / total) * 100}%`, background: seg.color }}
                    />
                  ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Günün saatlerine göre aktif / boşta / mola dağılımı (yığılmış sütun). */
export function HourlyChart({
  hourly,
}: {
  hourly: Array<{ hour: number; active: number; idle: number; breakTime: number }>;
}) {
  const used = hourly.filter((h) => h.active + h.idle + h.breakTime > 0);
  if (used.length === 0) return <div className="muted" style={{ fontSize: 12.5 }}>Seçili dönemde mesai verisi yok.</div>;
  const from = Math.min(8, ...used.map((h) => h.hour));
  const to = Math.max(18, ...used.map((h) => h.hour));
  const hours = hourly.filter((h) => h.hour >= from && h.hour <= to);
  const max = Math.max(1, ...hours.map((h) => h.active + h.idle + h.breakTime));
  const W = 560;
  const H = 190;
  const padL = 8;
  const padB = 22;
  const padT = 18;
  const colW = (W - padL * 2) / hours.length;
  const innerH = H - padB - padT;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Saatlik aktif ve boşta kalma dağılımı">
      <line x1={padL} x2={W - padL} y1={H - padB} y2={H - padB} stroke={COLORS.grid} />
      {hours.map((h, i) => {
        const x = padL + i * colW + colW * 0.15;
        const w = colW * 0.7;
        let y = H - padB;
        const segs = [
          { v: h.active, c: COLORS.active, l: 'Aktif' },
          { v: h.idle, c: COLORS.idle, l: 'Boşta' },
          { v: h.breakTime, c: COLORS.breakRest, l: 'Mola' },
        ];
        const total = h.active + h.idle + h.breakTime;
        const idlePct = h.active + h.idle > 0 ? Math.round((h.idle / (h.active + h.idle)) * 100) : null;
        return (
          <g key={h.hour}>
            <title>
              {`${String(h.hour).padStart(2, '0')}:00–${String(h.hour + 1).padStart(2, '0')}:00\nAktif: ${formatDuration(h.active)}\nBoşta: ${formatDuration(h.idle)}\nMola: ${formatDuration(h.breakTime)}`}
            </title>
            {segs.map((s) => {
              const hh = (s.v / max) * innerH;
              y -= hh;
              return hh > 0 ? <rect key={s.l} x={x} y={y} width={w} height={hh} fill={s.c} rx={1.5} /> : null;
            })}
            {idlePct !== null && total > 0 && (
              <text x={x + w / 2} y={y - 4} textAnchor="middle" fontSize="9.5" fill={idlePct >= 30 ? COLORS.bad : COLORS.axis} fontWeight={600}>
                %{idlePct}
              </text>
            )}
            <text x={x + w / 2} y={H - 7} textAnchor="middle" fontSize="10" fill={COLORS.axis}>
              {String(h.hour).padStart(2, '0')}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Tamamlanan adet (sütun) + ortalama aktif süre (çizgi) trendi. */
export function TrendChart({
  points,
  onPick,
}: {
  points: Array<{ key: string; label: string; count: number; avg: number | null }>;
  onPick?: (key: string) => void;
}) {
  if (points.length === 0) return <div className="muted" style={{ fontSize: 12.5 }}>Henüz trend verisi yok.</div>;
  const W = 560;
  const H = 180;
  const padX = 30;
  const padT = 16;
  const padB = 24;
  const innerW = W - padX * 2;
  const innerH = H - padT - padB;
  const maxCount = Math.max(1, ...points.map((p) => p.count));
  const maxAvg = Math.max(1, ...points.map((p) => p.avg ?? 0));
  const step = innerW / points.length;
  const linePts = points
    .map((p, i) => (p.avg === null ? null : `${padX + i * step + step / 2},${padT + innerH - (p.avg / maxAvg) * innerH}`))
    .filter(Boolean)
    .join(' ');
  const labelEvery = Math.ceil(points.length / 10);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Tamamlanan muayene ve ortalama aktif süre trendi">
      <line x1={padX} x2={W - padX} y1={padT + innerH} y2={padT + innerH} stroke={COLORS.grid} />
      {points.map((p, i) => {
        const h = (p.count / maxCount) * innerH;
        const x = padX + i * step + step * 0.18;
        return (
          <g key={p.key} onClick={() => onPick?.(p.key)} style={{ cursor: onPick ? 'pointer' : 'default' }}>
            <title>{`${p.label}: ${p.count} adet · Ort. aktif: ${formatDuration(p.avg)}`}</title>
            <rect x={padX + i * step} y={padT} width={step} height={innerH} fill="transparent" />
            <rect x={x} y={padT + innerH - h} width={step * 0.64} height={h} fill="#bfdbfe" rx={2} />
            <text x={x + step * 0.32} y={padT + innerH - h - 3} textAnchor="middle" fontSize="9.5" fill={COLORS.axis}>
              {p.count}
            </text>
            {i % labelEvery === 0 && (
              <text x={padX + i * step + step / 2} y={H - 7} textAnchor="middle" fontSize="9.5" fill={COLORS.axis}>
                {p.label}
              </text>
            )}
          </g>
        );
      })}
      {points.filter((p) => p.avg !== null).length > 1 && (
        <polyline points={linePts} fill="none" stroke={COLORS.active} strokeWidth={2} strokeLinejoin="round" pointerEvents="none" />
      )}
      {points.map((p, i) =>
        p.avg === null ? null : (
          <circle
            key={`c-${p.key}`}
            cx={padX + i * step + step / 2}
            cy={padT + innerH - (p.avg / maxAvg) * innerH}
            r={3}
            fill={COLORS.active}
            pointerEvents="none"
          />
        ),
      )}
    </svg>
  );
}
