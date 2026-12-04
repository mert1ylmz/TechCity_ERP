import { useState } from 'react';
import { formatDuration, MyPerformance } from '../qcTypes';

const OPEN_KEY = 'qc_desktop_perf_open';
const PERIODS = [
  { days: 7, label: '7 gün' },
  { days: 30, label: '30 gün' },
  { days: 90, label: '90 gün' },
];

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

function fmtDay(dayKey: string | null): string {
  if (!dayKey) return '';
  const [, m, d] = dayKey.split('-');
  return `${d}.${m}`;
}

type Category = MyPerformance['categories'][number];

/** Süre farkı için suçlayıcı olmayan, kaliteyle karıştırılmayan açıklama. */
function comparisonText(c: Category): { text: string; tone: 'shorter' | 'longer' | 'even' | 'none' } {
  if (!c.comparisonAvailable || c.differencePercent === null) {
    return { text: 'Karşılaştırma için yeterli veri yok', tone: 'none' };
  }
  const d = c.differencePercent;
  if (Math.abs(d) < 5) return { text: 'Diğer personellerle benzer süre', tone: 'even' };
  if (d < 0) return { text: `Diğer personellerden %${Math.abs(Math.round(d))} daha kısa`, tone: 'shorter' };
  return { text: `Diğer personellerden %${Math.round(d)} daha uzun`, tone: 'longer' };
}

export function MyPerformancePanel({
  data,
  isLoading,
  error,
  days,
  onDaysChange,
}: {
  data: MyPerformance | undefined;
  isLoading: boolean;
  error: Error | null;
  days: number;
  onDaysChange: (days: number) => void;
}) {
  const [open, setOpen] = useState(readOpen);
  const toggle = () => {
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? '0' : '1');
      } catch {
        /* tercih kaydedilemezse panel yine çalışır */
      }
      return !v;
    });
  };

  const s = data?.summary;
  const preliminary = s && s.completedCount > 0 && s.sampleLevel !== 'RELIABLE';
  const topCategories = (data?.categories ?? []).slice(0, 3);

  return (
    <section className="perf-panel" aria-label="Performansım">
      <div className="perf-head">
        <button type="button" className="perf-toggle" onClick={toggle} aria-expanded={open}>
          <span className="perf-title">Performansım</span>
          <span className="perf-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>

        <div className="perf-inline" aria-live="polite">
          {isLoading && !data ? (
            <span className="muted">Yükleniyor…</span>
          ) : error && !data ? (
            <span className="perf-error">Performans verisi alınamadı</span>
          ) : (
            <>
              <span>
                Bugün <strong>{s?.todayCompletedCount ?? 0}</strong> ürün
              </span>
              <span className="perf-sep">·</span>
              <span>
                Son {days} gün <strong>{s?.completedCount ?? 0}</strong> ürün
              </span>
              <span className="perf-sep">·</span>
              <span>
                Ort. aktif süre <strong>{formatDuration(s?.averageActiveSeconds)}</strong>
              </span>
            </>
          )}
        </div>

        <div className="seg" role="group" aria-label="Dönem">
          {PERIODS.map((p) => (
            <button
              key={p.days}
              type="button"
              className={days === p.days ? 'active' : ''}
              aria-pressed={days === p.days}
              onClick={() => onDaysChange(p.days)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {open && data && (
        <div className="perf-body">
          <div className="perf-cards">
            <div className="perf-kv">
              <span className="stat-label">Tamamlanan ürün</span>
              <strong>{s!.completedCount}</strong>
            </div>
            <div className="perf-kv">
              <span className="stat-label">Ortalama aktif süre</span>
              <strong>{formatDuration(s!.averageActiveSeconds)}</strong>
            </div>
            <div className="perf-kv">
              <span className="stat-label">Medyan aktif süre</span>
              <strong>{formatDuration(s!.medianActiveSeconds)}</strong>
            </div>
            <div className="perf-kv">
              <span className="stat-label">İlk kontrolde başarı</span>
              {s!.quality.available ? (
                <strong>%{s!.quality.firstPassRate ?? '—'}</strong>
              ) : (
                <span className="muted" title="Tekrar işlem kaydı henüz yok">Veri mevcut değil</span>
              )}
            </div>
            <div className="perf-period muted">
              {fmtDay(data.period.from)} – {fmtDay(data.period.to)}
              {preliminary ? ' · ön değerlendirme' : ''}
            </div>
          </div>

          <div className="perf-compare">
            <div className="perf-subtitle">
              Kategorilerde yerim
              <span className="legend">
                <i className="dot me" /> Ben <i className="dot others" /> Diğer personeller (anonim)
              </span>
            </div>
            {topCategories.length === 0 ? (
              <div className="muted perf-empty">Bu dönemde tamamladığın ürün yok.</div>
            ) : (
              topCategories.map((c) => {
                const max = Math.max(1, c.myAverageActiveSeconds ?? 0, c.othersAverageActiveSeconds ?? 0);
                const msg = comparisonText(c);
                return (
                  <div key={c.categoryId} className="perf-cat" title={c.categoryPath.join(' › ')}>
                    <div className="perf-cat-name">
                      {c.categoryName} <span className="muted">· {c.myCompletedCount} ürün</span>
                    </div>
                    <div className="perf-bars">
                      <div className="perf-track">
                        <div className="perf-bar me" style={{ width: `${((c.myAverageActiveSeconds ?? 0) / max) * 100}%` }} />
                      </div>
                      <div className="perf-track">
                        {c.othersAverageActiveSeconds !== null && (
                          <div className="perf-bar others" style={{ width: `${(c.othersAverageActiveSeconds / max) * 100}%` }} />
                        )}
                      </div>
                    </div>
                    <div className="perf-vals">
                      <span>{formatDuration(c.myAverageActiveSeconds)}</span>
                      <span className="muted">{c.othersAverageActiveSeconds !== null ? formatDuration(c.othersAverageActiveSeconds) : '—'}</span>
                    </div>
                    <div className={`perf-msg ${msg.tone}`}>
                      {msg.text}
                      {c.targetMinutes ? ` · Hedef ${c.targetMinutes} dk` : ''}
                    </div>
                  </div>
                );
              })
            )}
            {(data.categories.length > topCategories.length) && (
              <div className="muted perf-more">En çok çalıştığın {topCategories.length} kategori gösteriliyor.</div>
            )}
          </div>

          <div className="perf-trend">
            <div className="perf-subtitle">Haftalık gidişatım (ort. aktif süre)</div>
            <WeeklyBars weeks={data.weeklyTrend} />
          </div>

          <div className="perf-foot muted">
            Süre karşılaştırması kalite sonucunu tek başına göstermez. Diğer personellerin anonim ortalaması en az {data.rules.minOtherStaff} kişi ve {data.rules.minOtherProducts} ürün olduğunda gösterilir.
          </div>
        </div>
      )}
    </section>
  );
}

function WeeklyBars({ weeks }: { weeks: MyPerformance['weeklyTrend'] }) {
  const max = Math.max(1, ...weeks.map((w) => w.avgActiveSeconds ?? 0));
  const hasAny = weeks.some((w) => w.avgActiveSeconds !== null);
  if (!hasAny) return <div className="muted perf-empty">Son 12 haftada tamamlanan ürün yok.</div>;
  return (
    <div className="perf-weeks" role="img" aria-label="Son 12 haftanın ortalama aktif süresi">
      {weeks.map((w, i) => {
        const isLast = i === weeks.length - 1;
        return (
          <div
            key={w.weekStart}
            className="perf-week"
            title={
              w.avgActiveSeconds === null
                ? `${fmtDay(w.weekStart)} haftası: ürün yok`
                : `${fmtDay(w.weekStart)} haftası: ${w.completedCount} ürün · ort. ${formatDuration(w.avgActiveSeconds)}`
            }
          >
            <div className="perf-week-col">
              {w.avgActiveSeconds === null ? (
                <div className="perf-week-empty" />
              ) : (
                <div className={`perf-week-bar${isLast ? ' current' : ''}`} style={{ height: `${Math.max(6, (w.avgActiveSeconds / max) * 100)}%` }} />
              )}
            </div>
            <span className="perf-week-label">{isLast ? 'Bu hf.' : (weeks.length - 1 - i) % 3 === 0 ? fmtDay(w.weekStart) : ''}</span>
          </div>
        );
      })}
    </div>
  );
}
