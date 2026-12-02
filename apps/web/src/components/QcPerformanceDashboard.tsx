import { FormEvent, Fragment, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { CategoryPath } from './CategoryPath';

export type QcThresholdSource = 'CATEGORY_TARGET' | 'CATEGORY_AVG_1_5X' | 'DEFAULT';
export type QcAlertLevel = 'OVERDUE' | 'WARNING' | 'NORMAL';

interface PerformanceResponse {
  summary: {
    days: number;
    completedCount: number;
    overallAvgDurationSeconds: number;
    overallMedianDurationSeconds: number;
    inProgressCount: number;
    overdueCount: number;
    warningCount: number;
    defaultThresholdMinutes: number;
  };
  activeUnits: Array<{
    unitId: string;
    erpSerial: string;
    productName: string;
    categoryId: string | null;
    categoryPath: string[];
    inspectorId: string | null;
    inspectorName: string;
    startedAt: string;
    elapsedSeconds: number;
    thresholdSeconds: number;
    thresholdSource: QcThresholdSource;
    alertLevel: QcAlertLevel;
    transferNo: string | null;
  }>;
  categories: Array<{
    categoryId: string;
    categoryName: string;
    categoryPath: string[];
    completedCount: number;
    avgDurationSeconds: number;
    medianDurationSeconds: number;
    minDurationSeconds: number;
    maxDurationSeconds: number;
    avgQcExitSeconds: number | null;
    targetMinutes: number | null;
    effectiveTargetMinutes: number | null;
    inProgressCount: number;
    overdueCount: number;
  }>;
  staff: Array<{
    inspectorId: string;
    inspectorName: string;
    completedCount: number;
    avgDurationSeconds: number;
    medianDurationSeconds: number;
    minDurationSeconds: number;
    maxDurationSeconds: number;
    inProgressCount: number;
    overdueCount: number;
    vsOverallPct: number;
    byCategory: Array<{
      categoryId: string;
      categoryPath: string[];
      completedCount: number;
      avgDurationSeconds: number;
      categoryAvgDurationSeconds: number;
      deltaPct: number;
    }>;
  }>;
  dailyTrend?: Array<{
    date: string;
    completedCount: number;
    avgDurationSeconds: number;
  }>;
  filterOptions: {
    categories: Array<{
      id: string;
      name: string;
      path: string[];
      qcTargetMinutes: number | null;
    }>;
    inspectors: Array<{ id: string; fullName: string }>;
  };
}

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

function thresholdSourceLabel(src: QcThresholdSource): string {
  switch (src) {
    case 'CATEGORY_TARGET':
      return 'Kategori Hedefi';
    case 'CATEGORY_AVG_1_5X':
      return 'Kat. Ort. × 1.5';
    default:
      return 'Varsayılan (120 dk)';
  }
}

export function QcPerformanceDashboard({
  onOpenUnitCard,
}: {
  onOpenUnitCard?: (erpSerial: string) => void;
}) {
  const qc = useQueryClient();
  const [days, setDays] = useState<string>('30');
  const [categoryId, setCategoryId] = useState<string>('');
  const [inspectorId, setInspectorId] = useState<string>('');
  const [expandedStaffId, setExpandedStaffId] = useState<string | null>(null);
  const [targetEdits, setTargetEdits] = useState<Record<string, string>>({});
  const [newTargetCategoryId, setNewTargetCategoryId] = useState<string>('');
  const [newTargetMinutes, setNewTargetMinutes] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const queryString = useMemo(() => {
    const sp = new URLSearchParams();
    sp.set('days', days);
    if (categoryId) sp.set('categoryId', categoryId);
    if (inspectorId) sp.set('inspectorId', inspectorId);
    return sp.toString();
  }, [days, categoryId, inspectorId]);

  const perfQ = useQuery({
    queryKey: ['qc-analytics-performance', days, categoryId, inspectorId],
    queryFn: () => api<PerformanceResponse>(`/qc/analytics/performance?${queryString}`),
    refetchInterval: 30_000,
  });

  const returnsAnalysisQ = useQuery({
    queryKey: ['qc-returns-analysis'],
    queryFn: () =>
      api<
        {
          unitId: string;
          erpSerial: string;
          productName: string;
          status: string;
          qcGrade: string | null;
          inspectorName: string;
          returnReason: string;
          blameType: 'CUSTOMER_PREFERENCE' | 'QC_OVERSIGHT' | 'OTHER';
          returnedAt: string;
        }[]
      >('/qc/returns-analysis'),
  });

  const saveTargetMut = useMutation({
    mutationFn: ({ catId, minutes }: { catId: string; minutes: number | null }) =>
      api(`/qc/analytics/category-targets/${catId}`, {
        method: 'PATCH',
        body: JSON.stringify({ qcTargetMinutes: minutes }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['qc-analytics-performance'] });
      setFeedback({ kind: 'ok', text: 'Kategori hedef süresi (SLA) güncellendi.' });
    },
    onError: (e: Error) => {
      setFeedback({ kind: 'err', text: e.message });
    },
  });

  const data = perfQ.data;
  const maxCatAvg = useMemo(() => {
    const vals = (data?.categories ?? []).map((c) => c.avgDurationSeconds);
    return Math.max(1, ...vals);
  }, [data?.categories]);

  const handleSaveInlineTarget = (catId: string, currentValue: number | null) => {
    const raw = (targetEdits[catId] ?? (currentValue !== null ? String(currentValue) : '')).trim();
    const parsed = raw === '' ? null : Number(raw);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080)) {
      setFeedback({ kind: 'err', text: 'Hedef süre 1–10080 dakika arasında tam sayı olmalıdır.' });
      return;
    }
    saveTargetMut.mutate({ catId, minutes: parsed });
  };

  const handleAssignNewTarget = (e: FormEvent) => {
    e.preventDefault();
    if (!newTargetCategoryId) return;
    const raw = newTargetMinutes.trim();
    const parsed = raw === '' ? null : Number(raw);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080)) {
      setFeedback({ kind: 'err', text: 'Hedef süre 1–10080 dakika arasında tam sayı olmalıdır.' });
      return;
    }
    saveTargetMut.mutate(
      { catId: newTargetCategoryId, minutes: parsed },
      {
        onSuccess: () => {
          setNewTargetMinutes('');
        },
      },
    );
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16, minWidth: 0, width: '100%' }}>
      {/* Üst Filtre Çubuğu */}
      <div className="card" style={{ padding: '12px 16px', marginBottom: 0 }}>
        <div className="toolbar" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {[
              { val: '1', label: 'Bugün' },
              { val: '7', label: '7 Gün' },
              { val: '30', label: '30 Gün' },
              { val: '90', label: '90 Gün' },
              { val: '0', label: 'Tümü' },
            ].map((p) => (
              <button
                key={p.val}
                type="button"
                className={days === p.val ? 'sm primary' : 'sm'}
                onClick={() => setDays(p.val)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label="Kategori Filtresi"
            style={{ flex: '1 1 200px', minWidth: 0, maxWidth: 300 }}
          >
            <option value="">Tüm Kategoriler</option>
            {(data?.filterOptions.categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.path.join(' › ')}
                {c.qcTargetMinutes ? ` (Hedef: ${c.qcTargetMinutes} dk)` : ''}
              </option>
            ))}
          </select>

          <select
            value={inspectorId}
            onChange={(e) => setInspectorId(e.target.value)}
            aria-label="Personel Filtresi"
            style={{ flex: '1 1 160px', minWidth: 0, maxWidth: 240 }}
          >
            <option value="">Tüm KK Personeli</option>
            {(data?.filterOptions.inspectors ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>

          <button type="button" onClick={() => perfQ.refetch()} disabled={perfQ.isFetching}>
            {perfQ.isFetching ? 'Yenileniyor…' : '🔄 Yenile'}
          </button>
        </div>
      </div>

      {feedback && (
        <div className={feedback.kind === 'ok' ? 'success' : 'error'} style={{ marginBottom: 0 }}>
          {feedback.text}
        </div>
      )}

      {/* 4 KPI Kartı */}
      <div className="stats-grid">
        <div className="stat-box">
          <div className="stat-label">Tamamlanan Muayene</div>
          <div className="stat-value">{data?.summary.completedCount ?? 0}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            {days === '0' ? 'Tüm dönem' : `Son ${days} gün`}
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Ort. Yenileme Süresi</div>
          <div className="stat-value">{formatDuration(data?.summary.overallAvgDurationSeconds)}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            Medyan: {formatDuration(data?.summary.overallMedianDurationSeconds)}
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Şu An Eldeki Cihazlar</div>
          <div className="stat-value">{data?.summary.inProgressCount ?? 0}</div>
          <div className="muted" style={{ fontSize: 12 }}>Muayene aşamasında</div>
        </div>
        <div
          className="stat-box"
          style={
            (data?.summary.overdueCount ?? 0) > 0
              ? { borderColor: 'var(--danger)', backgroundColor: '#fef2f2' }
              : undefined
          }
        >
          <div className="stat-label">Süreyi Aşan / Geciken</div>
          <div
            className="stat-value"
            style={(data?.summary.overdueCount ?? 0) > 0 ? { color: 'var(--danger)' } : undefined}
          >
            {data?.summary.overdueCount ?? 0}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {(data?.summary.warningCount ?? 0) > 0
              ? `+${data?.summary.warningCount} cihaz sınırda (%80+)`
              : 'SLA içinde'}
          </div>
        </div>
      </div>

      {/* Günlük Trend (Line Chart) & Personel İş Yükü (Donut Chart) */}
      {(() => {
        const trend = data?.dailyTrend ?? [];
        const maxTrendCount = Math.max(1, ...trend.map((d) => d.completedCount));
        const chartW = 460;
        const chartH = 140;
        const padX = 28;
        const padY = 18;
        const innerW = chartW - padX * 2;
        const innerH = chartH - padY * 2;
        const points = trend.map((d, i) => {
          const x = trend.length <= 1 ? chartW / 2 : padX + (i / (trend.length - 1)) * innerW;
          const y = padY + innerH - (d.completedCount / maxTrendCount) * innerH;
          return { ...d, x, y };
        });
        const polyPoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

        const staffList = (data?.staff ?? []).filter((s) => s.completedCount > 0);
        const totalStaffDone = staffList.reduce((sum, s) => sum + s.completedCount, 0);
        const colors = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2'];
        const radius = 48;
        const circumference = 2 * Math.PI * radius;
        let accOffset = 0;

        return (
          <div className="responsive-split-grid">
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>📈 Günlük Tamamlanan Muayene Trendi</h3>
              {trend.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>Henüz günlük trend verisi yok.</div>
              ) : (
                <div>
                  <svg viewBox={`0 0 ${chartW} ${chartH}`} style={{ width: '100%', height: 150, display: 'block' }}>
                    <line x1={padX} y1={padY + innerH} x2={chartW - padX} y2={padY + innerH} stroke="#cbd5e1" strokeWidth="1" />
                    {points.length > 1 && (
                      <polyline
                        fill="none"
                        stroke="#2563eb"
                        strokeWidth="2.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={polyPoints}
                      />
                    )}
                    {points.map((p) => (
                      <g key={p.date}>
                        <circle cx={p.x} cy={p.y} r="4" fill="#2563eb" stroke="#fff" strokeWidth="1.5">
                          <title>{`${p.date}: ${p.completedCount} adet · Ort: ${formatDuration(p.avgDurationSeconds)}`}</title>
                        </circle>
                        <text x={p.x} y={Math.max(11, p.y - 7)} textAnchor="middle" fontSize="9.5" fill="#1e293b" fontWeight="700">
                          {p.completedCount}
                        </text>
                      </g>
                    ))}
                  </svg>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#64748b', marginTop: 2 }}>
                    <span>{trend[0]?.date}</span>
                    <span>{trend[trend.length - 1]?.date}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>🍩 Personel İş Yükü Dağılımı</h3>
              {totalStaffDone === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>Henüz tamamlanan muayene verisi yok.</div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
                  <svg viewBox="0 0 130 130" style={{ width: 126, height: 126, flexShrink: 0 }}>
                    {staffList.map((s, idx) => {
                      const frac = s.completedCount / totalStaffDone;
                      const dash = frac * circumference;
                      const offset = -accOffset;
                      accOffset += dash;
                      return (
                        <circle
                          key={s.inspectorId}
                          cx="65"
                          cy="65"
                          r={radius}
                          fill="transparent"
                          stroke={colors[idx % colors.length]}
                          strokeWidth="18"
                          strokeDasharray={`${dash} ${circumference - dash}`}
                          strokeDashoffset={offset}
                          transform="rotate(-90 65 65)"
                        >
                          <title>{`${s.inspectorName}: ${s.completedCount} adet (${Math.round(frac * 100)}%)`}</title>
                        </circle>
                      );
                    })}
                    <text x="65" y="62" textAnchor="middle" fontSize="15" fontWeight="700" fill="#0f172a">
                      {totalStaffDone}
                    </text>
                    <text x="65" y="76" textAnchor="middle" fontSize="9.5" fill="#64748b">
                      Toplam
                    </text>
                  </svg>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 150 }}>
                    {staffList.map((s, idx) => {
                      const pct = Math.round((s.completedCount / totalStaffDone) * 100);
                      return (
                        <div key={s.inspectorId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ width: 10, height: 10, borderRadius: 3, background: colors[idx % colors.length], display: 'inline-block' }} />
                            <span>{s.inspectorName}</span>
                          </span>
                          <span className="muted">
                            <strong>{s.completedCount}</strong> ({pct}%)
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Kategori Bazlı & Personel Bazlı Performans Grafikleri */}
      {(() => {
        const catRows = (data?.categories ?? []).slice(0, 8);
        const maxCatCount = Math.max(1, ...catRows.map((c) => c.completedCount));
        const staffRows = (data?.staff ?? []).slice(0, 8);
        const maxStaffCount = Math.max(1, ...staffRows.map((s) => s.completedCount));
        return (
          <div className="responsive-split-grid">
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>📊 Kategori Bazlı Performans</h3>
              {catRows.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>Henüz tamamlanan kategori verisi yok.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {catRows.map((c) => {
                    const pct = Math.max(4, Math.round((c.completedCount / maxCatCount) * 100));
                    const overTarget =
                      c.targetMinutes != null &&
                      c.avgDurationSeconds != null &&
                      c.avgDurationSeconds > c.targetMinutes * 60;
                    const label = c.categoryPath?.length ? c.categoryPath[c.categoryPath.length - 1] : c.categoryName;
                    return (
                      <div key={c.categoryId}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                          <span style={{ fontWeight: 600 }} title={c.categoryPath?.join(' › ') ?? c.categoryName}>
                            {label}
                          </span>
                          <span className="muted">
                            <strong>{c.completedCount}</strong> adet · Ort: {formatDuration(c.avgDurationSeconds)}
                            {c.targetMinutes ? ` (Hedef: ${c.targetMinutes} dk)` : ''}
                          </span>
                        </div>
                        <div style={{ height: 10, borderRadius: 999, background: '#e2e8f0', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              borderRadius: 999,
                              background: overTarget ? '#ef4444' : '#2563eb',
                              transition: 'width 0.3s ease',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>👥 Personel Bazlı Performans</h3>
              {staffRows.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>Henüz tamamlanan personel verisi yok.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {staffRows.map((s) => {
                    const pct = Math.max(4, Math.round((s.completedCount / maxStaffCount) * 100));
                    return (
                      <div key={s.inspectorId}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                          <span style={{ fontWeight: 600 }}>{s.inspectorName}</span>
                          <span className="muted">
                            <strong>{s.completedCount}</strong> adet · Ort: {formatDuration(s.avgDurationSeconds)}
                            {s.inProgressCount > 0 ? ` · Elde: ${s.inProgressCount}` : ''}
                          </span>
                        </div>
                        <div style={{ height: 10, borderRadius: 999, background: '#e2e8f0', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              borderRadius: 999,
                              background: '#059669',
                              transition: 'width 0.3s ease',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Personel vs Kategori Ortalaması Karşılaştırma Grafiği */}
      {(() => {
        const cats = data?.categories ?? [];
        const selectedCat = cats.find((c) => c.categoryId === categoryId) ?? cats[0] ?? null;
        const staffRows = (data?.staff ?? [])
          .filter((st) => !inspectorId || st.inspectorId === inspectorId)
          .map((st) => {
            const catMatch = selectedCat ? st.byCategory.find((b) => b.categoryId === selectedCat.categoryId) : null;
            const staffAvg = catMatch ? catMatch.avgDurationSeconds : st.avgDurationSeconds;
            const count = catMatch ? catMatch.completedCount : st.completedCount;
            return { id: st.inspectorId, name: st.inspectorName, avg: staffAvg, count };
          })
          .filter((r) => r.count > 0);
        const refAvg = selectedCat ? selectedCat.avgDurationSeconds : (data?.summary.overallAvgDurationSeconds ?? 0);
        const maxVal = Math.max(refAvg, ...staffRows.map((r) => r.avg), 1);
        if (staffRows.length === 0) return null;
        return (
          <div className="card" style={{ padding: '14px 18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 15 }}>📊 Personel vs Kategori Süre Ortalaması</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Referans ({selectedCat ? selectedCat.categoryName : 'Genel'} Ortalaması):{' '}
                  <strong>{formatDuration(refAvg)}</strong>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, fontSize: 11.5 }}>
                <span className="badge ACTIVE">● Ortalamanın Altında (Hızlı)</span>
                <span className="badge" style={{ background: '#fee2e2', color: '#991b1b' }}>● Ortalamanın Üstünde (Yavaş)</span>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {staffRows.map((r) => {
                const isFaster = r.avg <= refAvg;
                const diffPct = refAvg > 0 ? Math.round(((r.avg - refAvg) / refAvg) * 100) : 0;
                const barW = Math.min(100, Math.max(6, Math.round((r.avg / maxVal) * 100)));
                return (
                  <div key={r.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 145px) minmax(0, 1fr) minmax(90px, 115px)', alignItems: 'center', gap: 10 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.name} ({r.count})
                    </div>
                    <div style={{ background: '#f1f5f9', borderRadius: 6, height: 18, position: 'relative', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${barW}%`,
                          height: '100%',
                          background: isFaster ? '#16a34a' : '#dc2626',
                          borderRadius: 6,
                          transition: 'width 0.3s ease',
                        }}
                      />
                    </div>
                    <div className="mono" style={{ fontSize: 12, textAlign: 'right', color: isFaster ? '#15803d' : '#b91c1c', fontWeight: 700 }}>
                      {formatDuration(r.avg)} ({diffPct > 0 ? `+${diffPct}%` : `${diffPct}%`})
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Bölüm 1: Anlık Elde Bekleyen / Geciken Ürünler */}
      <div className="card flush" style={{ minWidth: 0 }}>
        <div className="card-header" style={{ flexWrap: 'wrap' }}>
          <div>
            <h2>Anlık Denetim — Eldeki / Geciken Ürünler</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Personelin seri no okutup teslim aldığı ancak henüz tamamlamadığı cihazlar. Kategori hedefi veya ortalama × 1.5 aşılırsa uyarılır.
            </div>
          </div>
          {(data?.summary.overdueCount ?? 0) > 0 && (
            <span className="badge danger">{data?.summary.overdueCount} Geciken Cihaz</span>
          )}
        </div>
        <table className="qc-perf-table">
          <thead>
            <tr>
              <th>Durum</th>
              <th>ERP Seri No</th>
              <th>Ürün &amp; Kategori</th>
              <th>KK Personeli</th>
              <th>Geçen Süre</th>
              <th>Referans Eşik</th>
              <th>İşlem</th>
            </tr>
          </thead>
          <tbody>
            {(data?.activeUnits ?? []).map((u) => (
              <tr
                key={u.unitId}
                style={
                  u.alertLevel === 'OVERDUE'
                    ? { backgroundColor: '#fef2f2' }
                    : u.alertLevel === 'WARNING'
                      ? { backgroundColor: '#fffbeb' }
                      : undefined
                }
              >
                <td>
                  <span
                    className={`badge ${
                      u.alertLevel === 'OVERDUE'
                        ? 'danger'
                        : u.alertLevel === 'WARNING'
                          ? 'warning'
                          : 'success'
                    }`}
                  >
                    {u.alertLevel === 'OVERDUE'
                      ? 'Gecikti'
                      : u.alertLevel === 'WARNING'
                        ? 'Sınırda'
                        : 'Normal'}
                  </span>
                </td>
                <td>
                  <span className="code-pill">{u.erpSerial}</span>
                  {u.transferNo && (
                    <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                      {u.transferNo}
                    </div>
                  )}
                </td>
                <td>
                  <strong>{u.productName}</strong>
                  <div style={{ marginTop: 2 }}>
                    <CategoryPath categoryPath={u.categoryPath} />
                  </div>
                </td>
                <td>{u.inspectorName}</td>
                <td>
                  <strong>{formatDuration(u.elapsedSeconds)}</strong>
                  <div className="muted" style={{ fontSize: 11 }}>
                    Başlangıç: {new Date(u.startedAt).toLocaleString('tr-TR')}
                  </div>
                </td>
                <td>
                  <div>{formatDuration(u.thresholdSeconds)}</div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {thresholdSourceLabel(u.thresholdSource)}
                  </div>
                </td>
                <td>
                  {onOpenUnitCard && (
                    <button
                      type="button"
                      className="sm"
                      onClick={() => onOpenUnitCard(u.erpSerial)}
                    >
                      KK Kartı
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {(data?.activeUnits ?? []).length === 0 && (
              <tr>
                <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                  {perfQ.isLoading
                    ? 'Aktif cihazlar yükleniyor…'
                    : 'Şu anda kalite kontrolde bekleyen açık cihaz yok.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Bölüm 2: Kategori Bazlı Yenileme Süreleri & Hedef Süre (SLA) */}
      <div className="card flush" style={{ minWidth: 0 }}>
        <div className="card-header" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <h2>Kategori Bazlı Ortalama Yenileme Süreleri</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Her kategori için ortalama yenileme süresi (Teslim alma → Tamamlama) ve KK toplam çıkış süresi (Giriş fişi onayı → Tamamlama).
            </div>
          </div>
          <form onSubmit={handleAssignNewTarget} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', maxWidth: '100%' }}>
            <select
              value={newTargetCategoryId}
              onChange={(e) => {
                const id = e.target.value;
                setNewTargetCategoryId(id);
                const found = (data?.filterOptions.categories ?? []).find((c) => c.id === id);
                setNewTargetMinutes(found?.qcTargetMinutes ? String(found.qcTargetMinutes) : '');
              }}
              style={{ minWidth: 0, maxWidth: 220 }}
            >
              <option value="">Hedef atanacak kategori seç…</option>
              {(data?.filterOptions.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.path.join(' › ')}
                </option>
              ))}
            </select>
            <input
              type="number"
              min={1}
              max={10080}
              placeholder="Hedef (dk)"
              value={newTargetMinutes}
              onChange={(e) => setNewTargetMinutes(e.target.value)}
              style={{ width: 95 }}
            />
            <button
              type="submit"
              className="sm primary"
              disabled={!newTargetCategoryId || saveTargetMut.isPending}
            >
              Hedef Kaydet
            </button>
          </form>
        </div>
        <table className="qc-perf-table">
          <thead>
            <tr>
              <th>Kategori</th>
              <th>Tamamlanan</th>
              <th>Ort. Yenileme Süresi</th>
              <th>Min–Max</th>
              <th>KK Çıkış</th>
              <th>Eldeki / Geciken</th>
              <th>Hedef (dk SLA)</th>
            </tr>
          </thead>
          <tbody>
            {(data?.categories ?? []).map((c) => {
              const barPct = Math.min(100, Math.round((c.avgDurationSeconds / maxCatAvg) * 100));
              const editVal =
                targetEdits[c.categoryId] ??
                (c.targetMinutes !== null ? String(c.targetMinutes) : '');
              return (
                <tr key={c.categoryId}>
                  <td>
                    <CategoryPath categoryPath={c.categoryPath} />
                    {c.targetMinutes === null && c.effectiveTargetMinutes !== null && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        Üst kategori hedefi: {c.effectiveTargetMinutes} dk
                      </div>
                    )}
                  </td>
                  <td>
                    <strong>{c.completedCount}</strong>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ minWidth: 68 }}>{formatDuration(c.avgDurationSeconds)}</strong>
                      <div
                        style={{
                          flex: 1,
                          height: 7,
                          borderRadius: 4,
                          backgroundColor: '#e2e8f0',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${barPct}%`,
                            height: '100%',
                            backgroundColor:
                              c.effectiveTargetMinutes &&
                              c.avgDurationSeconds > c.effectiveTargetMinutes * 60
                                ? '#ef4444'
                                : '#3b82f6',
                          }}
                        />
                      </div>
                    </div>
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    {/* Medyan kaldırıldı */}
                    <div className="muted" style={{ fontSize: 11 }}>
                      {formatDuration(c.minDurationSeconds)} – {formatDuration(c.maxDurationSeconds)}
                    </div>
                  </td>
                  <td>{formatDuration(c.avgQcExitSeconds)}</td>
                  <td>
                    <span>{c.inProgressCount}</span>
                    {c.overdueCount > 0 && (
                      <span className="badge danger" style={{ marginLeft: 6 }}>
                        {c.overdueCount} Geciken
                      </span>
                    )}
                  </td>
                  <td>
                    {c.categoryId !== 'UNCATEGORIZED' ? (
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <input
                          type="number"
                          min={1}
                          max={10080}
                          placeholder={
                            c.effectiveTargetMinutes ? String(c.effectiveTargetMinutes) : 'dk'
                          }
                          value={editVal}
                          onChange={(e) =>
                            setTargetEdits((prev) => ({
                              ...prev,
                              [c.categoryId]: e.target.value,
                            }))
                          }
                          style={{ width: 72 }}
                        />
                        <button
                          type="button"
                          className="sm"
                          disabled={saveTargetMut.isPending}
                          onClick={() => handleSaveInlineTarget(c.categoryId, c.targetMinutes)}
                        >
                          Kaydet
                        </button>
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              );
            })}
            {(data?.categories ?? []).length === 0 && (
              <tr>
                <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                  Seçili filtre için kategori bazlı muayene kaydı bulunmuyor.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Bölüm 3: Personel Bazlı Ortalama Yenileme Süreleri & Kategori Kırılımı */}
      <div className="card flush" style={{ minWidth: 0 }}>
        <div className="card-header" style={{ flexWrap: 'wrap' }}>
          <div>
            <h2>Personel Bazlı Ortalama Yenileme Süreleri</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Personel satırına tıklayarak o personelin kategori bazlı hız karşılaştırmasını açabilirsiniz.
            </div>
          </div>
        </div>
        <table className="qc-perf-table">
          <thead>
            <tr>
              <th>KK Personeli</th>
              <th>Tamamlanan</th>
              <th>Ort. Yenileme Süresi</th>
              <th>Genel Ort. Farkı</th>
              <th>Min–Max</th>
              <th>Eldeki / Geciken</th>
            </tr>
          </thead>
          <tbody>
            {(data?.staff ?? []).map((st) => {
              const isExpanded = expandedStaffId === st.inspectorId;
              const diffBadgeClass =
                st.vsOverallPct > 15 ? 'danger' : st.vsOverallPct < -10 ? 'success' : 'neutral';
              return (
                <Fragment key={st.inspectorId}>
                  <tr
                    onClick={() =>
                      setExpandedStaffId(isExpanded ? null : st.inspectorId)
                    }
                    style={{ cursor: 'pointer' }}
                  >
                    <td>
                      <strong>{st.inspectorName}</strong>{' '}
                      <span className="muted" style={{ fontSize: 11 }}>
                        {isExpanded ? '▾' : '▸'} ({st.byCategory.length} kategori)
                      </span>
                    </td>
                    <td>
                      <strong>{st.completedCount}</strong>
                    </td>
                    <td>
                      <strong>{formatDuration(st.avgDurationSeconds)}</strong>
                    </td>
                    <td>
                      <span className={`badge ${diffBadgeClass}`}>
                        {st.vsOverallPct > 0 ? `+${st.vsOverallPct}%` : `${st.vsOverallPct}%`}
                      </span>
                    </td>
                    <td style={{ fontSize: 12.5 }}>
                      {/* Medyan kaldırıldı */}
                      <div className="muted" style={{ fontSize: 11 }}>
                        {formatDuration(st.minDurationSeconds)} – {formatDuration(st.maxDurationSeconds)}
                      </div>
                    </td>
                    <td>
                      <span>{st.inProgressCount}</span>
                      {st.overdueCount > 0 && (
                        <span className="badge danger" style={{ marginLeft: 6 }}>
                          {st.overdueCount} Geciken
                        </span>
                      )}
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr key={`${st.inspectorId}-breakdown`} style={{ backgroundColor: '#f8fafc' }}>
                      <td colSpan={6} style={{ padding: '10px 18px' }}>
                        {st.byCategory.length === 0 ? (
                          <div className="muted" style={{ fontSize: 12.5 }}>
                            Bu personelin seçili dönemde tamamlanmış muayenesi yok.
                          </div>
                        ) : (
                          <table style={{ marginBottom: 0 }}>
                            <thead>
                              <tr>
                                <th>Kategori</th>
                                <th>Tamamlanan</th>
                                <th>Personel Ort.</th>
                                <th>Kategori Ort.</th>
                                <th>Kategori Ort. Farkı</th>
                              </tr>
                            </thead>
                            <tbody>
                              {st.byCategory.map((b) => (
                                <tr key={b.categoryId}>
                                  <td>
                                    <CategoryPath categoryPath={b.categoryPath} />
                                  </td>
                                  <td>{b.completedCount}</td>
                                  <td>
                                    <strong>{formatDuration(b.avgDurationSeconds)}</strong>
                                  </td>
                                  <td>{formatDuration(b.categoryAvgDurationSeconds)}</td>
                                  <td>
                                    <span
                                      className={`badge ${
                                        b.deltaPct > 15
                                          ? 'danger'
                                          : b.deltaPct < -10
                                            ? 'success'
                                            : 'neutral'
                                      }`}
                                    >
                                      {b.deltaPct > 0 ? `+${b.deltaPct}%` : `${b.deltaPct}%`}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {(data?.staff ?? []).length === 0 && (
              <tr>
                <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                  Personel performans verisi bulunmuyor.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Bölüm 4: İade Gelen Ürünler & KK Personel Sorumluluk Analizi */}
      <div className="card flush" style={{ minWidth: 0 }}>
        <div className="card-header" style={{ flexWrap: 'wrap' }}>
          <div>
            <h2>↩️ İade Gelen Ürünler &amp; Personel Sorumluluk Analizi ({returnsAnalysisQ.data?.length ?? 0})</h2>
            <span className="muted" style={{ fontSize: 12 }}>
              İade edilen ürünün hangi KK personeli tarafından yenilendiğini ve iadenin müşteri kaynaklı mı yoksa satışta belirtilmeyen kusur (personel hatası) kaynaklı mı olduğunu takip edin.
            </span>
          </div>
        </div>
        <div className="table-scroll" style={{ maxHeight: 420, overflowY: 'auto' }}>
          <table className="qc-perf-table">
            <thead>
              <tr>
                <th>ERP Seri</th>
                <th>Ürün</th>
                <th>Yenileyen KK Personeli</th>
                <th>Kalite</th>
                <th>İade Nedeni / Not</th>
                <th>Sorumluluk</th>
                <th>Sınıflandır</th>
              </tr>
            </thead>
            <tbody>
              {(returnsAnalysisQ.data ?? []).map((r) => (
                <tr key={r.unitId}>
                  <td className="mono"><strong>{r.erpSerial}</strong></td>
                  <td>{r.productName}</td>
                  <td><strong>{r.inspectorName}</strong></td>
                  <td>{r.qcGrade ?? '—'}</td>
                  <td style={{ fontSize: 12 }}>{r.returnReason}</td>
                  <td>
                    <span
                      className={`badge ${
                        r.blameType === 'QC_OVERSIGHT'
                          ? 'DRAFT'
                          : r.blameType === 'CUSTOMER_PREFERENCE'
                            ? 'ACTIVE'
                            : 'neutral'
                      }`}
                    >
                      {r.blameType === 'QC_OVERSIGHT'
                        ? '⚠️ Personel Hatası (Belirtilmeyen Kusur)'
                        : r.blameType === 'CUSTOMER_PREFERENCE'
                          ? '👤 Müşteri Beğenmedi'
                          : 'Belirlenmedi'}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="sm"
                        onClick={async () => {
                          await api(`/qc/returns-analysis/${r.unitId}/classify`, {
                            method: 'PATCH',
                            body: JSON.stringify({ blameType: 'CUSTOMER_PREFERENCE' }),
                          });
                          qc.invalidateQueries({ queryKey: ['qc-returns-analysis'] });
                        }}
                      >
                        Müşteri
                      </button>
                      <button
                        type="button"
                        className="sm danger"
                        onClick={async () => {
                          await api(`/qc/returns-analysis/${r.unitId}/classify`, {
                            method: 'PATCH',
                            body: JSON.stringify({ blameType: 'QC_OVERSIGHT' }),
                          });
                          qc.invalidateQueries({ queryKey: ['qc-returns-analysis'] });
                        }}
                      >
                        Personel Hatası
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {(returnsAnalysisQ.data ?? []).length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">Henüz iade kaydı bulunmuyor.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
