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
    <div style={{ display: 'grid', gap: 16 }}>
      {/* Üst Filtre Çubuğu */}
      <div className="card" style={{ padding: '12px 16px' }}>
        <div className="toolbar" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 8 }}>
          <select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Tarih Dönemi">
            <option value="7">Son 7 Gün</option>
            <option value="30">Son 30 Gün</option>
            <option value="90">Son 90 Gün</option>
            <option value="0">Tüm Zamanlar</option>
          </select>

          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label="Kategori Filtresi"
            style={{ minWidth: 220 }}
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
            style={{ minWidth: 180 }}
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
          <div className="muted" style={{ fontSize: 12 }}>QC_IN_PROGRESS aşamasında</div>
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

      {/* Bölüm 1: Anlık Elde Bekleyen / Geciken Ürünler */}
      <div className="card flush">
        <div className="card-header">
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
        <table>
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
      <div className="card flush">
        <div className="card-header" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2>Kategori Bazlı Ortalama Yenileme Süreleri</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Her kategori için ortalama yenileme süresi (Teslim alma → Tamamlama) ve KK toplam çıkış süresi (Giriş fişi onayı → Tamamlama).
            </div>
          </div>
          <form onSubmit={handleAssignNewTarget} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              value={newTargetCategoryId}
              onChange={(e) => {
                const id = e.target.value;
                setNewTargetCategoryId(id);
                const found = (data?.filterOptions.categories ?? []).find((c) => c.id === id);
                setNewTargetMinutes(found?.qcTargetMinutes ? String(found.qcTargetMinutes) : '');
              }}
              style={{ maxWidth: 230 }}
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
              style={{ width: 105 }}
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
        <table>
          <thead>
            <tr>
              <th>Kategori</th>
              <th>Tamamlanan</th>
              <th style={{ minWidth: 190 }}>Ort. Yenileme Süresi</th>
              <th>Medyan / Min–Max</th>
              <th>KK Çıkış (Teslim→Bitiş)</th>
              <th>Eldeki / Geciken</th>
              <th>Hedef Süre (dk SLA)</th>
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
                    <div>Medyan: {formatDuration(c.medianDurationSeconds)}</div>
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
      <div className="card flush">
        <div className="card-header">
          <div>
            <h2>Personel Bazlı Ortalama Yenileme Süreleri</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Personel satırına tıklayarak o personelin kategori bazlı hız karşılaştırmasını açabilirsiniz.
            </div>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>KK Personeli</th>
              <th>Tamamlanan</th>
              <th>Ort. Yenileme Süresi</th>
              <th>Genel Ort. Farkı</th>
              <th>Medyan / Min–Max</th>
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
                      <div>Medyan: {formatDuration(st.medianDurationSeconds)}</div>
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
    </div>
  );
}
