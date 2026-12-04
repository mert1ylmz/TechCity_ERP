import { FormEvent, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { CategoryPath } from './CategoryPath';
import { DurationBars, HourlyChart, Legend, StackedBars, TrendChart } from './qc-performance/charts';
import {
  COLORS,
  DeltaText,
  formatDate,
  formatDateTime,
  formatDuration,
  formatPct,
  formatTime,
  IDLE_KIND_LABELS,
  QualityValue,
  RESPONSIBILITY_LABELS,
  SampleBadge,
  VERIFICATION_LABELS,
} from './qc-performance/format';
import { ReworkPanel } from './qc-performance/ReworkPanel';
import { ShiftScheduleEditor } from './qc-performance/ShiftScheduleEditor';
import type { DrillDown, InspectionRow, PerformanceResponse, QcThresholdSource, StaffRow } from './qc-performance/types';

export { formatDuration } from './qc-performance/format';

type Section = 'overview' | 'category' | 'staff' | 'idle' | 'quality' | 'live' | 'settings';

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'overview', label: 'Genel Bakış' },
  { id: 'category', label: 'Kategori Performansı' },
  { id: 'staff', label: 'Personel Performansı' },
  { id: 'idle', label: 'Boşta Kalma & Mesai' },
  { id: 'quality', label: 'Kalite & Tekrar İşlem' },
  { id: 'live', label: 'Anlık Denetim' },
  { id: 'settings', label: 'Hedef & Mesai Ayarları' },
];

function thresholdSourceLabel(src: QcThresholdSource, defaultMinutes: number): string {
  switch (src) {
    case 'CATEGORY_TARGET':
      return 'Kategori hedefi';
    case 'CATEGORY_AVG_1_5X':
      return 'Kat. ort. × 1,5';
    default:
      return `Varsayılan (${defaultMinutes} dk)`;
  }
}

function idleSegments(i: StaffRow['idle']) {
  return [
    { value: i.activeWorkSeconds, color: COLORS.active, label: 'Aktif (mesai içi)' },
    { value: i.idleDayStartSeconds, color: COLORS.idleStart, label: 'Boşta — gün başı' },
    { value: i.idleBetweenSeconds, color: COLORS.idleBetween, label: 'Boşta — ürünler arası' },
    { value: i.idleDayEndSeconds, color: COLORS.idleEnd, label: 'Boşta — gün sonu' },
    { value: i.workedInBreakSeconds, color: COLORS.breakWork, label: 'Molada çalışma' },
    { value: i.overtimeSeconds, color: COLORS.overtime, label: 'Mesai dışı çalışma' },
  ];
}

const IDLE_LEGEND = [
  { color: COLORS.active, label: 'Aktif (mesai içi)' },
  { color: COLORS.idleStart, label: 'Boşta — gün başı' },
  { color: COLORS.idleBetween, label: 'Boşta — ürünler arası' },
  { color: COLORS.idleEnd, label: 'Boşta — gün sonu' },
  { color: COLORS.breakWork, label: 'Molada çalışma' },
  { color: COLORS.overtime, label: 'Mesai dışı çalışma' },
];

export function QcPerformanceDashboard({
  onOpenUnitCard,
}: {
  onOpenUnitCard?: (erpSerial: string) => void;
}) {
  const qc = useQueryClient();
  const [days, setDays] = useState<string>('30');
  const [categoryId, setCategoryId] = useState<string>('');
  const [inspectorId, setInspectorId] = useState<string>('');
  const [section, setSection] = useState<Section>('overview');
  const [trendMode, setTrendMode] = useState<'daily' | 'weekly'>('daily');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [idleStaffId, setIdleStaffId] = useState<string>('');
  const [drill, setDrill] = useState<DrillDown | null>(null);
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
    refetchInterval: 60_000,
  });

  const saveTargetMut = useMutation({
    mutationFn: ({ catId, minutes }: { catId: string; minutes: number | null }) =>
      api(`/qc/analytics/category-targets/${catId}`, {
        method: 'PATCH',
        body: JSON.stringify({ qcTargetMinutes: minutes }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['qc-analytics-performance'] });
      setFeedback({ kind: 'ok', text: 'Kategori hedef süresi güncellendi. Geçmiş muayeneler eski hedefle değerlendirilmeye devam eder.' });
    },
    onError: (e: Error) => setFeedback({ kind: 'err', text: e.message }),
  });

  const data = perfQ.data;
  const summary = data?.summary;
  const periodLabel = days === '0' ? 'Tüm dönem' : days === '1' ? 'Bugün' : `Son ${days} gün`;

  const parseTarget = (raw: string): number | null | 'invalid' => {
    const t = raw.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isInteger(n) && n >= 1 && n <= 10080 ? n : 'invalid';
  };

  const handleSaveInlineTarget = (catId: string, currentValue: number | null) => {
    const parsed = parseTarget(targetEdits[catId] ?? (currentValue !== null ? String(currentValue) : ''));
    if (parsed === 'invalid') {
      setFeedback({ kind: 'err', text: 'Hedef süre 1–10080 dakika arasında tam sayı olmalıdır.' });
      return;
    }
    saveTargetMut.mutate({ catId, minutes: parsed });
  };

  const handleAssignNewTarget = (e: FormEvent) => {
    e.preventDefault();
    if (!newTargetCategoryId) return;
    const parsed = parseTarget(newTargetMinutes);
    if (parsed === 'invalid') {
      setFeedback({ kind: 'err', text: 'Hedef süre 1–10080 dakika arasında tam sayı olmalıdır.' });
      return;
    }
    saveTargetMut.mutate({ catId: newTargetCategoryId, minutes: parsed }, { onSuccess: () => setNewTargetMinutes('') });
  };

  const openDrill = (title: string, filter: DrillDown['filter']) => setDrill({ title, filter });

  const selectedCategory = data?.categories.find((c) => c.categoryId === selectedCategoryId) ?? null;
  const selectedStaff = data?.staff.find((s) => s.inspectorId === selectedStaffId) ?? null;

  const trendPoints =
    trendMode === 'daily'
      ? (data?.dailyTrend ?? []).map((d) => ({ key: d.date, label: formatDate(d.date).slice(0, 5), count: d.completedCount, avg: d.avgActiveSeconds }))
      : (data?.weeklyTrend ?? []).map((d) => ({ key: d.weekStart, label: formatDate(d.weekStart).slice(0, 5), count: d.completedCount, avg: d.avgActiveSeconds }));

  const pickTrend = (key: string) => {
    if (trendMode === 'daily') {
      openDrill(`${formatDate(key)} tarihinde tamamlanan muayeneler`, (r) => r.date === key);
    } else {
      const end = new Date(`${key}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 7);
      const endKey = end.toISOString().slice(0, 10);
      openDrill(`${formatDate(key)} haftası`, (r) => r.date >= key && r.date < endKey);
    }
  };

  const prevDiff =
    summary?.previousAvgActiveSeconds && summary.active.avgSeconds
      ? Math.round(((summary.active.avgSeconds - summary.previousAvgActiveSeconds) / summary.previousAvgActiveSeconds) * 1000) / 10
      : null;

  const idleStaffDays = (data?.idleAnalysis.byStaffDay ?? []).filter((d) => !idleStaffId || d.inspectorId === idleStaffId);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16, minWidth: 0, width: '100%' }}>
      {/* Filtreler */}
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
              <button key={p.val} type="button" className={days === p.val ? 'sm primary' : 'sm'} onClick={() => setDays(p.val)}>
                {p.label}
              </button>
            ))}
          </div>
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label="Kategori filtresi"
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
            aria-label="Personel filtresi"
            style={{ flex: '1 1 160px', minWidth: 0, maxWidth: 240 }}
          >
            <option value="">Tüm KK Personeli</option>
            {(data?.filterOptions.inspectors ?? []).map((u) => (
              <option key={u.id} value={u.id}>{u.fullName}</option>
            ))}
          </select>
          <button type="button" onClick={() => perfQ.refetch()} disabled={perfQ.isFetching}>
            {perfQ.isFetching ? 'Yenileniyor…' : 'Yenile'}
          </button>
        </div>
        <div className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>
          Kapsam: <strong>{periodLabel}</strong> · Tarih ve personel filtresi tüm bölümlere uygulanır; kategori filtresi boşta kalma / mesai analizine uygulanmaz (kişi bazlı ölçü).
          Süreler <strong>aktif işlem süresidir</strong> (mesai içi + molada / mesai dışında çalışma; gece kalan üründe yalnızca mesai içi).
        </div>
      </div>

      {feedback && (
        <div className={feedback.kind === 'ok' ? 'success' : 'error'} style={{ marginBottom: 0 }} onClick={() => setFeedback(null)}>
          {feedback.text}
        </div>
      )}
      {perfQ.error && <div className="error">{(perfQ.error as Error).message}</div>}

      {/* Özet kartları */}
      <div className="stats-grid">
        <div className="stat-box" style={{ cursor: 'pointer' }} onClick={() => openDrill(`${periodLabel} — tamamlanan muayeneler`, () => true)}>
          <div className="stat-label">Tamamlanan Ürün</div>
          <div className="stat-value">{summary?.completedCount ?? 0}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            {summary?.previousCompletedCount != null ? `Önceki dönem: ${summary.previousCompletedCount}` : periodLabel}
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Ort. Aktif İşlem Süresi</div>
          <div className="stat-value">{formatDuration(summary?.active.avgSeconds)}</div>
          <div className="muted" style={{ fontSize: 12 }}>
            Medyan {formatDuration(summary?.active.medianSeconds)} · P75 {formatDuration(summary?.active.p75Seconds)}
          </div>
          <div style={{ marginTop: 4, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {summary && <SampleBadge level={summary.active.sampleLevel} count={summary.active.count} />}
            {prevDiff !== null && (
              <span style={{ fontSize: 11 }}>
                Önceki döneme göre <DeltaText value={prevDiff} />
              </span>
            )}
          </div>
        </div>
        <div className="stat-box" style={{ cursor: 'pointer' }} onClick={() => setSection('quality')}>
          <div className="stat-label">Tekrar İşlem Oranı</div>
          <div className="stat-value">
            <QualityValue value={summary?.quality.reworkRate ?? null} available={!!summary?.quality.available} />
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            İlk kontrolde başarı: <QualityValue value={summary?.quality.firstPassRate ?? null} available={!!summary?.quality.available} />
          </div>
        </div>
        <div
          className="stat-box"
          style={{
            cursor: 'pointer',
            ...((summary?.overdueCount ?? 0) > 0 ? { borderColor: 'var(--danger)', backgroundColor: '#fef2f2' } : {}),
          }}
          onClick={() => setSection('live')}
        >
          <div className="stat-label">Geciken Ürün</div>
          <div className="stat-value" style={(summary?.overdueCount ?? 0) > 0 ? { color: 'var(--danger)' } : undefined}>
            {summary?.overdueCount ?? 0}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            Eldeki: {summary?.inProgressCount ?? 0}
            {(summary?.overnightOpenCount ?? 0) > 0 ? ` · ${summary?.overnightOpenCount} gün sonu iade edilmedi` : ''}
            {(summary?.warningCount ?? 0) > 0 ? ` · ${summary?.warningCount} sınırda` : ''}
          </div>
        </div>
        <div className="stat-box" style={{ cursor: 'pointer' }} onClick={() => setSection('idle')}>
          <div className="stat-label">Boşta Kalma Oranı</div>
          <div className="stat-value" style={(summary?.idle.idleRate ?? 0) >= 30 ? { color: COLORS.bad } : undefined}>
            {formatPct(summary?.idle.idleRate ?? null)}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {formatDuration(summary?.idle.idleSeconds)} / {formatDuration(summary?.idle.scheduledWorkSeconds)} mesai
          </div>
        </div>
      </div>

      {(data?.dataQuality.overnightCount || data?.dataQuality.tooShortCount || data?.dataQuality.invalidCount) ? (
        <div className="card" style={{ marginBottom: 0, padding: '10px 14px', borderColor: '#f59e0b', background: '#fffbeb', cursor: 'pointer' }} onClick={() => setSection('live')}>
          <strong>Veri kalitesi uyarıları:</strong>{' '}
          {data.dataQuality.overnightCount > 0 && `${data.dataQuality.overnightCount} gece kalan ürün · `}
          {data.dataQuality.tooShortCount > 0 && `${data.dataQuality.tooShortCount} çok kısa (${data.scope.tooShortSeconds} sn altı) muayene · `}
          {data.dataQuality.invalidCount > 0 && `${data.dataQuality.invalidCount} hatalı zaman damgası · `}
          <span className="muted">Kayıtlar silinmez; ayrıntılar Anlık Denetim sekmesinde.</span>
        </div>
      ) : null}

      <div className="tabs" role="tablist" aria-label="Performans bölümleri" style={{ flexWrap: 'wrap', marginBottom: 0 }}>
        {SECTIONS.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={section === s.id} className={`tab-btn${section === s.id ? ' active' : ''}`} onClick={() => setSection(s.id)}>
            {s.label}
          </button>
        ))}
      </div>

      {/* ───── Genel bakış ───── */}
      {section === 'overview' && (
        <>
          <div className="responsive-split-grid">
            <div className="card" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: 14.5 }}>Tamamlanan muayene ve ortalama aktif süre</h3>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="button" className={trendMode === 'daily' ? 'sm primary' : 'sm'} onClick={() => setTrendMode('daily')}>Günlük</button>
                  <button type="button" className={trendMode === 'weekly' ? 'sm primary' : 'sm'} onClick={() => setTrendMode('weekly')}>Haftalık</button>
                </div>
              </div>
              <div style={{ margin: '8px 0' }}>
                <Legend items={[{ color: '#bfdbfe', label: 'Tamamlanan adet' }, { color: COLORS.active, label: 'Ort. aktif süre' }]} />
              </div>
              <TrendChart points={trendPoints} onPick={pickTrend} />
              <div className="muted" style={{ fontSize: 11 }}>Sütuna tıklayınca o güne / haftaya ait kayıtlar açılır.</div>
            </div>
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>Mesai kullanımı (personel bazında)</h3>
              <div style={{ marginBottom: 8 }}><Legend items={IDLE_LEGEND} /></div>
              <StackedBars
                emptyText="Seçili dönemde mesai verisi yok."
                rows={(data?.staff ?? [])
                  .filter((s) => s.idle.daysWorked > 0)
                  .map((s) => ({
                    key: s.inspectorId,
                    label: s.inspectorName,
                    right: `Boşta ${formatPct(s.idle.idleRate)} · ${s.idle.daysWorked} gün`,
                    segments: idleSegments(s.idle),
                    onClick: () => {
                      setIdleStaffId(s.inspectorId);
                      setSection('idle');
                    },
                  }))}
              />
            </div>
          </div>

          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header">
              <div>
                <h2>Personel iş yükü</h2>
                <div className="muted" style={{ fontSize: 12 }}>Tamamlanan adedin yanında eldeki, bekleyen, parça bekleyen ve geciken işler.</div>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Personel</th>
                    <th>Tamamlanan</th>
                    <th>Üzerinde çalıştığı</th>
                    <th>Atanmış, başlanmamış</th>
                    <th>Parça bekleyen</th>
                    <th>Geciken</th>
                    <th>Gün sonu iade edilmedi</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.staff ?? []).map((s) => (
                    <tr key={s.inspectorId}>
                      <td><strong>{s.inspectorName}</strong></td>
                      <td>
                        <button type="button" className="sm" onClick={() => openDrill(`${s.inspectorName} — tamamlananlar`, (r) => r.inspectorId === s.inspectorId)} disabled={s.workload.completed === 0}>
                          {s.workload.completed}
                        </button>
                      </td>
                      <td>{s.workload.inProgress}</td>
                      <td>{s.workload.assignedNotStarted}</td>
                      <td>{s.workload.partWaiting || '—'}</td>
                      <td style={s.workload.overdue ? { color: COLORS.bad, fontWeight: 700 } : undefined}>{s.workload.overdue}</td>
                      <td style={s.workload.overnightOpen + s.workload.overnightViolations ? { color: COLORS.bad } : undefined}>
                        {s.workload.overnightOpen > 0 ? `${s.workload.overnightOpen} şu an` : ''}
                        {s.workload.overnightOpen > 0 && s.workload.overnightViolations > 0 ? ' · ' : ''}
                        {s.workload.overnightViolations > 0 ? `${s.workload.overnightViolations} dönemde` : ''}
                        {s.workload.overnightOpen + s.workload.overnightViolations === 0 ? '—' : ''}
                      </td>
                    </tr>
                  ))}
                  {(data?.staff ?? []).length === 0 && (
                    <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 16 }}>{perfQ.isLoading ? 'Yükleniyor…' : 'Veri yok.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ───── Kategori performansı ───── */}
      {section === 'category' && (
        <>
          <div className="responsive-split-grid">
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>Kategori ortalaması ve hedef süre</h3>
              <div style={{ marginBottom: 8 }}>
                <Legend items={[{ color: COLORS.active, label: 'Ort. aktif süre' }, { color: COLORS.bad, label: 'Hedefi aşan' }, { color: COLORS.target, label: 'Hedef', dashed: true }]} />
              </div>
              <DurationBars
                emptyText="Henüz tamamlanan kategori verisi yok."
                rows={(data?.categories ?? [])
                  .filter((c) => c.count > 0)
                  .map((c) => ({
                    key: c.categoryId,
                    label: c.categoryPath.join(' › '),
                    value: c.avgSeconds,
                    target: c.effectiveTargetMinutes ? c.effectiveTargetMinutes * 60 : null,
                    count: c.count,
                    sampleLevel: c.sampleLevel,
                    selected: c.categoryId === selectedCategoryId,
                    onClick: () => setSelectedCategoryId(c.categoryId === selectedCategoryId ? null : c.categoryId),
                  }))}
              />
              <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>Kategoriye tıklayınca o kategorideki personel karşılaştırması açılır.</div>
            </div>
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>
                {selectedCategory ? `${selectedCategory.categoryPath.join(' › ')} — personel karşılaştırması` : 'Kategori seçin'}
              </h3>
              {selectedCategory ? (
                <>
                  <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                    Kategori referansı: <strong>{formatDuration(selectedCategory.avgSeconds)}</strong> (tüm personel, n={selectedCategory.count}).
                    Fark = (personel ort. − kategori ort.) / kategori ort.
                  </div>
                  <DurationBars
                    emptyText="Bu kategoride tamamlanan muayene yok."
                    rows={selectedCategory.staff.map((s) => ({
                      key: s.inspectorId,
                      label: s.inspectorName,
                      value: s.avgSeconds,
                      target: selectedCategory.avgSeconds,
                      count: s.count,
                      sampleLevel: s.sampleLevel,
                      extra: (
                        <span style={{ fontSize: 11.5 }}>
                          Fark: <DeltaText value={s.deltaPct} uncertain={s.sampleLevel === 'INSUFFICIENT' || selectedCategory.sampleLevel === 'INSUFFICIENT'} /> · Medyan {formatDuration(s.medianSeconds)} · P75 {formatDuration(s.p75Seconds)}
                        </span>
                      ),
                      onClick: () =>
                        openDrill(`${s.inspectorName} — ${selectedCategory.categoryPath.join(' › ')}`, (r) => r.inspectorId === s.inspectorId && r.categoryId === selectedCategory.categoryId),
                    }))}
                  />
                  <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>Kırmızı çizgi kategori ortalamasıdır. * işaretli farklar yetersiz örnekleme dayanır.</div>
                </>
              ) : (
                <div className="muted" style={{ fontSize: 12.5 }}>Soldaki listeden bir kategori seçin.</div>
              )}
            </div>
          </div>

          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header">
              <div>
                <h2>Kategori süre istatistikleri</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Hedef uyumu, her muayenenin <strong>tamamlandığı andaki</strong> hedefe göre hesaplanır. Çevrim süresi: KK giriş fişi onayı → tamamlama (takvim süresi).
                </div>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Kategori</th>
                    <th>Örneklem</th>
                    <th>Ortalama</th>
                    <th>Medyan</th>
                    <th>P75</th>
                    <th>Min – Maks</th>
                    <th>Hedef</th>
                    <th>Hedef uyumu</th>
                    <th>Ort. çevrim</th>
                    <th>Açık / Geciken</th>
                    <th>Tekrar işlem</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.categories ?? []).map((c) => (
                    <tr key={c.categoryId}>
                      <td><CategoryPath categoryPath={c.categoryPath} /></td>
                      <td><SampleBadge level={c.sampleLevel} count={c.count} /></td>
                      <td><strong>{formatDuration(c.avgSeconds)}</strong></td>
                      <td>{formatDuration(c.medianSeconds)}</td>
                      <td>{formatDuration(c.p75Seconds)}</td>
                      <td>{c.count ? `${formatDuration(c.minSeconds)} – ${formatDuration(c.maxSeconds)}` : '—'}</td>
                      <td>
                        {c.effectiveTargetMinutes ? `${c.effectiveTargetMinutes} dk` : '—'}
                        {c.effectiveTargetMinutes && c.targetMinutes == null ? <div className="muted" style={{ fontSize: 10.5 }}>üst kategoriden</div> : null}
                      </td>
                      <td>{c.targetEvaluatedCount ? `${formatPct(c.withinTargetPct)} (${c.targetEvaluatedCount})` : '—'}</td>
                      <td>{formatDuration(c.avgCycleSeconds)}</td>
                      <td>
                        {c.inProgressCount} / <span style={c.overdueCount ? { color: COLORS.bad, fontWeight: 700 } : undefined}>{c.overdueCount}</span>
                      </td>
                      <td><QualityValue value={c.quality.reworkRate} available={c.quality.available} /></td>
                      <td>
                        <button type="button" className="sm" disabled={!c.count} onClick={() => openDrill(c.categoryPath.join(' › '), (r) => r.categoryId === c.categoryId)}>
                          Kayıtlar
                        </button>
                      </td>
                    </tr>
                  ))}
                  {(data?.categories ?? []).length === 0 && (
                    <tr><td colSpan={12} className="muted" style={{ textAlign: 'center', padding: 16 }}>Veri yok.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ───── Personel performansı ───── */}
      {section === 'staff' && (
        <>
          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header">
              <div>
                <h2>Personel performansı</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Kategori farkı, personelin her kategorideki ortalamasının o kategorinin tüm personel ortalamasına göre farkının ürün adedine göre ağırlıklı ortalamasıdır. Negatif = referanstan hızlı. Hız tek başına başarı ölçütü değildir; kalite sütunlarıyla birlikte okuyun.
                </div>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Personel</th>
                    <th>Örneklem</th>
                    <th>Ortalama</th>
                    <th>Medyan</th>
                    <th>P75</th>
                    <th>Kategori</th>
                    <th>Kategori farkı</th>
                    <th>Tekrar işlem</th>
                    <th>Personel hatası</th>
                    <th>Boşta kalma</th>
                    <th>Eldeki / Geciken</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.staff ?? []).map((s) => (
                    <tr
                      key={s.inspectorId}
                      onClick={() => setSelectedStaffId(s.inspectorId === selectedStaffId ? null : s.inspectorId)}
                      style={{ cursor: 'pointer', ...(s.inspectorId === selectedStaffId ? { background: 'var(--accent-soft)' } : {}) }}
                    >
                      <td><strong>{s.inspectorName}</strong></td>
                      <td><SampleBadge level={s.sampleLevel} count={s.count} /></td>
                      <td><strong>{formatDuration(s.avgSeconds)}</strong></td>
                      <td>{formatDuration(s.medianSeconds)}</td>
                      <td>{formatDuration(s.p75Seconds)}</td>
                      <td>{s.categoryCount}</td>
                      <td><DeltaText value={s.weightedDeltaPct} uncertain={s.sampleLevel === 'INSUFFICIENT'} /></td>
                      <td><QualityValue value={s.quality.reworkRate} available={s.quality.available} /></td>
                      <td>
                        <QualityValue value={s.quality.staffErrorRate} available={s.quality.available} />
                        {s.quality.pendingVerificationCount ? (
                          <div className="muted" style={{ fontSize: 10.5 }}>{s.quality.pendingVerificationCount} doğrulama bekliyor</div>
                        ) : null}
                      </td>
                      <td>{formatPct(s.idle.idleRate)}</td>
                      <td>
                        {s.workload.inProgress} / <span style={s.workload.overdue ? { color: COLORS.bad, fontWeight: 700 } : undefined}>{s.workload.overdue}</span>
                      </td>
                    </tr>
                  ))}
                  {(data?.staff ?? []).length === 0 && (
                    <tr><td colSpan={11} className="muted" style={{ textAlign: 'center', padding: 16 }}>Veri yok.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {selectedStaff ? (
            <div className="responsive-split-grid">
              <div className="card" style={{ marginBottom: 0 }}>
                <h3 style={{ marginTop: 0, fontSize: 14.5 }}>{selectedStaff.inspectorName} — kategorilere göre süre</h3>
                <div style={{ marginBottom: 8 }}>
                  <Legend items={[{ color: COLORS.active, label: 'Personel ortalaması' }, { color: COLORS.target, label: 'Kategori ortalaması', dashed: true }]} />
                </div>
                <DurationBars
                  emptyText="Bu personelin seçili dönemde tamamladığı ürün yok."
                  rows={selectedStaff.byCategory.map((b) => ({
                    key: b.categoryId,
                    label: b.categoryPath.join(' › '),
                    value: b.avgSeconds,
                    target: b.categoryAvgSeconds,
                    count: b.count,
                    sampleLevel: b.sampleLevel,
                    extra: (
                      <span style={{ fontSize: 11.5 }}>
                        Fark: <DeltaText value={b.deltaPct} uncertain={b.sampleLevel === 'INSUFFICIENT' || b.categorySampleLevel === 'INSUFFICIENT'} /> · Kategori n={b.categoryCount} · Tekrar işlem: <QualityValue value={b.quality.reworkRate} available={b.quality.available} />
                      </span>
                    ),
                    onClick: () =>
                      openDrill(`${selectedStaff.inspectorName} — ${b.categoryPath.join(' › ')}`, (r) => r.inspectorId === selectedStaff.inspectorId && r.categoryId === b.categoryId),
                  }))}
                />
              </div>
              <div className="card" style={{ marginBottom: 0 }}>
                <h3 style={{ marginTop: 0, fontSize: 14.5 }}>{selectedStaff.inspectorName} — iş yükü ve mesai</h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, fontSize: 12.5 }}>
                  <div>Tamamlanan<br /><strong>{selectedStaff.workload.completed}</strong></div>
                  <div>Üzerinde çalıştığı<br /><strong>{selectedStaff.workload.inProgress}</strong></div>
                  <div>Atanmış, başlanmamış<br /><strong>{selectedStaff.workload.assignedNotStarted}</strong></div>
                  <div>Parça bekleyen<br /><strong>{selectedStaff.workload.partWaiting}</strong></div>
                  <div>Geciken<br /><strong>{selectedStaff.workload.overdue}</strong></div>
                  <div>Gece kalan (dönem)<br /><strong>{selectedStaff.workload.overnightViolations}</strong></div>
                  <div>Çalışılan gün<br /><strong>{selectedStaff.idle.daysWorked}</strong></div>
                  <div>Ort. ilk okutma gecikmesi<br /><strong>{formatDuration(selectedStaff.idle.avgFirstActivityDelaySeconds)}</strong></div>
                </div>
                <div style={{ marginTop: 12 }}>
                  <StackedBars
                    emptyText="Mesai verisi yok."
                    rows={[{ key: 'x', label: 'Mesai kullanımı', right: `Boşta ${formatPct(selectedStaff.idle.idleRate)}`, segments: idleSegments(selectedStaff.idle) }]}
                  />
                  <div style={{ marginTop: 6 }}><Legend items={IDLE_LEGEND} /></div>
                </div>
              </div>
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 12.5 }}>Kategori kırılımı için tablodan bir personel seçin.</div>
          )}
        </>
      )}

      {/* ───── Boşta kalma & mesai ───── */}
      {section === 'idle' && (
        <>
          <div className="card" style={{ marginBottom: 0, padding: '10px 14px' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <select value={idleStaffId} onChange={(e) => setIdleStaffId(e.target.value)} aria-label="Boşta kalma personel seçimi">
                <option value="">Tüm personel</option>
                {(data?.staff ?? []).map((s) => (
                  <option key={s.inspectorId} value={s.inspectorId}>{s.inspectorName}</option>
                ))}
              </select>
              <span className="muted" style={{ fontSize: 12 }}>
                Boşta kalma: mesai içinde (molalar hariç) elinde açık muayene olmadan geçen süre. Yalnızca personelin muayene hareketi olan günler hesaplanır.
                {data?.shift.isDefault ? ' Varsayılan mesai takvimi kullanılıyor (Hedef & Mesai Ayarları).' : ''}
              </span>
            </div>
          </div>
          <div className="responsive-split-grid">
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>Günün saatlerine göre aktif / boşta / mola</h3>
              <div style={{ marginBottom: 8 }}>
                <Legend items={[{ color: COLORS.active, label: 'Aktif' }, { color: COLORS.idle, label: 'Boşta' }, { color: COLORS.breakRest, label: 'Mola (dinlenme)' }]} />
              </div>
              <HourlyChart
                hourly={(idleStaffId ? data?.idleAnalysis.hourlyByStaff[idleStaffId] : data?.idleAnalysis.hourly) ?? []}
              />
              <div className="muted" style={{ fontSize: 11 }}>
                Sütun üstündeki yüzde, o saatteki boşta kalma oranıdır (boşta / (aktif + boşta)). %30 ve üzeri kırmızı.
              </div>
            </div>
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>En uzun boşta kalma aralıkları</h3>
              <div className="table-scroll" style={{ maxHeight: 300, overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Personel</th>
                      <th>Tarih</th>
                      <th>Tür</th>
                      <th>Aralık</th>
                      <th>Boşta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.idleAnalysis.longestGaps ?? [])
                      .filter((g) => !idleStaffId || g.inspectorId === idleStaffId)
                      .map((g) => (
                        <tr key={`${g.inspectorId}-${g.start}`}>
                          <td>{g.inspectorName}</td>
                          <td>{formatDate(g.date)}</td>
                          <td>{IDLE_KIND_LABELS[g.kind]}</td>
                          <td>{formatTime(g.start)} – {formatTime(g.end)}</td>
                          <td><strong>{formatDuration(g.idleSeconds)}</strong></td>
                        </tr>
                      ))}
                    {(data?.idleAnalysis.longestGaps ?? []).length === 0 && (
                      <tr><td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 14 }}>Boşta kalma aralığı yok.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header">
              <div>
                <h2>Gün sonu mesai özeti</h2>
                <div className="muted" style={{ fontSize: 12 }}>Her personelin her çalışma günü için ilk okutma, son tamamlama, aktif ve boşta süreleri.</div>
              </div>
            </div>
            <div style={{ padding: '0 16px 12px' }}>
              <Legend items={IDLE_LEGEND} />
            </div>
            <div className="table-scroll" style={{ maxHeight: 520, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Tarih</th>
                    <th>Personel</th>
                    <th>Mesai</th>
                    <th>İlk okutma</th>
                    <th>Son işlem</th>
                    <th style={{ minWidth: 180 }}>Dağılım</th>
                    <th>Aktif</th>
                    <th>Boşta (başı / arası / sonu)</th>
                    <th>Molada / mesai dışı</th>
                  </tr>
                </thead>
                <tbody>
                  {idleStaffDays.map((d) => {
                    const total =
                      d.activeWorkSeconds + d.idleSeconds + d.workedInBreakSeconds + d.overtimeSeconds;
                    const segs = [
                      { v: d.activeWorkSeconds, c: COLORS.active },
                      { v: d.idleDayStartSeconds, c: COLORS.idleStart },
                      { v: d.idleBetweenSeconds, c: COLORS.idleBetween },
                      { v: d.idleDayEndSeconds, c: COLORS.idleEnd },
                      { v: d.workedInBreakSeconds, c: COLORS.breakWork },
                      { v: d.overtimeSeconds, c: COLORS.overtime },
                    ];
                    return (
                      <tr
                        key={`${d.inspectorId}-${d.date}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => openDrill(`${d.inspectorName} — ${formatDate(d.date)}`, (r) => r.inspectorId === d.inspectorId && r.date === d.date)}
                      >
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDate(d.date)}</td>
                        <td>{d.inspectorName}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{d.shiftStart ? `${formatTime(d.shiftStart)}–${formatTime(d.shiftEnd)}` : 'Mesai yok'}</td>
                        <td>{formatTime(d.firstActivityAt)}</td>
                        <td>{formatTime(d.lastActivityAt)}</td>
                        <td>
                          <div style={{ display: 'flex', height: 10, borderRadius: 3, overflow: 'hidden', background: COLORS.grid }}>
                            {total > 0 && segs.filter((s) => s.v > 0).map((s, i) => <div key={i} style={{ width: `${(s.v / total) * 100}%`, background: s.c }} />)}
                          </div>
                        </td>
                        <td>{formatDuration(d.activeWorkSeconds)}</td>
                        <td>
                          <strong>{formatDuration(d.idleSeconds)}</strong>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {formatDuration(d.idleDayStartSeconds)} / {formatDuration(d.idleBetweenSeconds)} / {formatDuration(d.idleDayEndSeconds)}
                          </div>
                        </td>
                        <td>{formatDuration(d.workedInBreakSeconds)} / {formatDuration(d.overtimeSeconds)}</td>
                      </tr>
                    );
                  })}
                  {idleStaffDays.length === 0 && (
                    <tr><td colSpan={9} className="muted" style={{ textAlign: 'center', padding: 16 }}>Seçili dönemde çalışma günü yok.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ───── Kalite & tekrar işlem ───── */}
      {section === 'quality' && (
        <>
          <div className="responsive-split-grid">
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>Kalite göstergeleri ({periodLabel})</h3>
              {!summary?.quality.available && (
                <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                  Sistemde henüz tekrar işlem kaydı yok; oranlar %0 varsayılmaz, "Veri yok" gösterilir.
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, fontSize: 12.5 }}>
                <div>İlk kontrolde başarı<br /><strong style={{ fontSize: 18 }}><QualityValue value={summary?.quality.firstPassRate ?? null} available={!!summary?.quality.available} /></strong></div>
                <div>Tekrar işlem oranı<br /><strong style={{ fontSize: 18 }}><QualityValue value={summary?.quality.reworkRate ?? null} available={!!summary?.quality.available} /></strong></div>
                <div>Personel kaynaklı hata<br /><strong style={{ fontSize: 18 }}><QualityValue value={summary?.quality.staffErrorRate ?? null} available={!!summary?.quality.available} /></strong>
                  <div className="muted" style={{ fontSize: 10.5 }}>yalnızca doğrulanmış kayıtlar</div>
                </div>
                <div>Doğrulama bekleyen<br /><strong style={{ fontSize: 18 }}>{summary?.quality.pendingVerificationCount ?? '—'}</strong></div>
              </div>
              <button type="button" className="sm" style={{ marginTop: 10 }} disabled={!data?.inspections.some((r) => r.reworkCount > 0)} onClick={() => openDrill('Tekrar işleme konu olan muayeneler', (r) => r.reworkCount > 0)}>
                Tekrar işlem gören muayeneleri listele
              </button>
            </div>
            <div className="card" style={{ marginBottom: 0 }}>
              <h3 style={{ marginTop: 0, fontSize: 14.5 }}>Tekrar işlem nedenleri ve sorumluluk</h3>
              {(data?.quality.reasons ?? []).length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>Seçili kapsamda tekrar işlem kaydı yok.</div>
              ) : (
                <>
                  {(() => {
                    const max = Math.max(1, ...(data?.quality.reasons ?? []).map((r) => r.count));
                    return (data?.quality.reasons ?? []).map((r) => (
                      <div key={r.reason} style={{ fontSize: 12.5, marginBottom: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{r.label}</span><strong>{r.count}</strong></div>
                        <div style={{ height: 8, background: COLORS.grid, borderRadius: 4 }}>
                          <div style={{ width: `${(r.count / max) * 100}%`, height: '100%', background: COLORS.idleBetween, borderRadius: 4 }} />
                        </div>
                      </div>
                    ));
                  })()}
                  <div style={{ marginTop: 10, fontSize: 12 }}>
                    {(data?.quality.responsibility ?? []).map((r) => (
                      <span key={`${r.responsibilityType}-${r.verification}`} className="badge neutral" style={{ marginRight: 4, marginBottom: 4 }}>
                        {RESPONSIBILITY_LABELS[r.responsibilityType]} · {VERIFICATION_LABELS[r.verification]}: {r.count}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
          <ReworkPanel days={days} onMessage={(kind, text) => setFeedback({ kind, text })} />
        </>
      )}

      {/* ───── Anlık denetim ───── */}
      {section === 'live' && (
        <>
          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header" style={{ flexWrap: 'wrap' }}>
              <div>
                <h2>Anlık Denetim — Eldeki / Geciken Ürünler</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Eşik aktif işlem süresiyle karşılaştırılır. Gece personelde kalan ürün her zaman geciken sayılır.
                </div>
              </div>
              {(summary?.overdueCount ?? 0) > 0 && <span className="badge danger">{summary?.overdueCount} geciken</span>}
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Durum</th>
                    <th>ERP Seri No</th>
                    <th>Ürün &amp; Kategori</th>
                    <th>Sorumlu</th>
                    <th>Başlangıç</th>
                    <th>Geçen toplam</th>
                    <th>Aktif</th>
                    <th>Mola / mesai dışı</th>
                    <th>Eşik</th>
                    <th>Gecikme nedeni</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.activeUnits ?? []).map((u) => (
                    <tr
                      key={u.unitId}
                      style={u.alertLevel === 'OVERDUE' ? { backgroundColor: '#fef2f2' } : u.alertLevel === 'WARNING' ? { backgroundColor: '#fffbeb' } : undefined}
                    >
                      <td>
                        <span className={`badge ${u.alertLevel === 'OVERDUE' ? 'danger' : u.alertLevel === 'WARNING' ? 'warning' : 'success'}`}>
                          {u.alertLevel === 'OVERDUE' ? 'Gecikti' : u.alertLevel === 'WARNING' ? 'Sınırda' : 'Normal'}
                        </span>
                      </td>
                      <td>
                        <span className="code-pill">{u.erpSerial}</span>
                        {u.transferNo && <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{u.transferNo}</div>}
                      </td>
                      <td>
                        <strong>{u.productName}</strong>
                        <div style={{ marginTop: 2 }}><CategoryPath categoryPath={u.categoryPath} /></div>
                      </td>
                      <td>{u.inspectorName}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {formatDateTime(u.startedAt)}
                        {u.transferAcceptedAt && <div className="muted" style={{ fontSize: 11 }}>Teslim: {formatDateTime(u.transferAcceptedAt)}</div>}
                      </td>
                      <td>{formatDuration(u.elapsedSeconds)}</td>
                      <td><strong>{formatDuration(u.activeSeconds)}</strong></td>
                      <td>{formatDuration(u.waitingSeconds)}</td>
                      <td>
                        {formatDuration(u.thresholdSeconds)}
                        <div className="muted" style={{ fontSize: 11 }}>{thresholdSourceLabel(u.thresholdSource, summary?.defaultThresholdMinutes ?? 120)}</div>
                      </td>
                      <td style={{ fontSize: 12 }}>{u.delayReasons.length ? u.delayReasons.join(', ') : '—'}</td>
                      <td>
                        {onOpenUnitCard && (
                          <button type="button" className="sm" onClick={() => onOpenUnitCard(u.erpSerial)}>KK Kartı</button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {(data?.activeUnits ?? []).length === 0 && (
                    <tr>
                      <td colSpan={11} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                        {perfQ.isLoading ? 'Aktif cihazlar yükleniyor…' : 'Şu anda kalite kontrolde açık cihaz yok.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header">
              <div>
                <h2>Veri kalitesi uyarıları ({data?.dataQuality.issues.length ?? 0})</h2>
                <div className="muted" style={{ fontSize: 12 }}>Kayıtlar otomatik silinmez veya düzeltilmez; inceleme için listelenir.</div>
              </div>
            </div>
            <div className="table-scroll" style={{ maxHeight: 360, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Tür</th>
                    <th>ERP Seri</th>
                    <th>Personel</th>
                    <th>Zaman</th>
                    <th>Açıklama</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.dataQuality.issues ?? []).map((i) => (
                    <tr key={`${i.type}-${i.inspectionId}`}>
                      <td>
                        <span className={`badge ${i.type === 'TOO_SHORT' ? 'warning' : 'danger'}`}>
                          {i.type === 'OVERNIGHT' ? 'Gece kaldı' : i.type === 'TOO_SHORT' ? 'Çok kısa' : i.type === 'ORPHAN_OPEN' ? 'Açık kalmış kayıt' : 'Hatalı zaman'}
                        </span>
                      </td>
                      <td>
                        {onOpenUnitCard ? (
                          <button type="button" className="sm" onClick={() => onOpenUnitCard(i.erpSerial)}>{i.erpSerial}</button>
                        ) : (
                          i.erpSerial
                        )}
                      </td>
                      <td>{i.inspectorName}</td>
                      <td>{formatDateTime(i.at)}</td>
                      <td style={{ fontSize: 12 }}>{i.detail}</td>
                    </tr>
                  ))}
                  {(data?.dataQuality.issues ?? []).length === 0 && (
                    <tr><td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 14 }}>Uyarı yok.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ───── Hedef & mesai ayarları ───── */}
      {section === 'settings' && (
        <>
          <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
            <div className="card-header" style={{ flexWrap: 'wrap', gap: 12 }}>
              <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                <h2>Kategori hedef süreleri</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Hedef <strong>aktif işlem süresine</strong> uygulanır. Her değişiklik kullanıcı ve zamanla kaydedilir; geçmiş muayeneler kendi tamamlandıkları andaki hedefle değerlendirilir. Alt kategoride hedef yoksa üst kategorinin hedefi geçerlidir.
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
                  style={{ minWidth: 0, maxWidth: 240 }}
                  aria-label="Hedef atanacak kategori"
                >
                  <option value="">Hedef atanacak kategori seç…</option>
                  {(data?.filterOptions.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.path.join(' › ')}</option>
                  ))}
                </select>
                <input type="number" min={1} max={10080} placeholder="Hedef (dk)" value={newTargetMinutes} onChange={(e) => setNewTargetMinutes(e.target.value)} style={{ width: 100 }} />
                <button type="submit" className="sm primary" disabled={!newTargetCategoryId || saveTargetMut.isPending}>Hedef kaydet</button>
              </form>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Kategori</th>
                    <th>Geçerli hedef</th>
                    <th>Ort. aktif süre</th>
                    <th>Hedef uyumu</th>
                    <th>Kendi hedefi (dk)</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.categories ?? []).filter((c) => c.categoryId !== 'UNCATEGORIZED').map((c) => (
                    <tr key={c.categoryId}>
                      <td><CategoryPath categoryPath={c.categoryPath} /></td>
                      <td>
                        {c.effectiveTargetMinutes ? `${c.effectiveTargetMinutes} dk` : '—'}
                        {c.effectiveTargetMinutes && c.targetMinutes == null ? <span className="muted" style={{ fontSize: 11 }}> (üst kategoriden)</span> : null}
                      </td>
                      <td>{formatDuration(c.avgSeconds)} <SampleBadge level={c.sampleLevel} count={c.count} /></td>
                      <td>{c.targetEvaluatedCount ? formatPct(c.withinTargetPct) : '—'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <input
                            type="number"
                            min={1}
                            max={10080}
                            style={{ width: 90 }}
                            value={targetEdits[c.categoryId] ?? (c.targetMinutes !== null ? String(c.targetMinutes) : '')}
                            onChange={(e) => setTargetEdits({ ...targetEdits, [c.categoryId]: e.target.value })}
                            aria-label="Kategori hedef süresi (dk)"
                          />
                          <button type="button" className="sm" disabled={saveTargetMut.isPending} onClick={() => handleSaveInlineTarget(c.categoryId, c.targetMinutes)}>
                            Kaydet
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(data?.targetHistory.length ?? 0) > 0 && (
              <div style={{ padding: '8px 16px 16px' }}>
                <h4 style={{ margin: '6px 0' }}>Hedef değişiklik geçmişi</h4>
                <div className="table-scroll" style={{ maxHeight: 260, overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Kategori</th>
                        <th>Hedef</th>
                        <th>Geçerlilik</th>
                        <th>Değiştiren</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data!.targetHistory.map((h) => (
                        <tr key={h.id}>
                          <td>{h.categoryPath.join(' › ')}</td>
                          <td>{h.targetMinutes != null ? `${h.targetMinutes} dk (aktif süre)` : 'Kaldırıldı'}</td>
                          <td>{formatDateTime(h.effectiveFrom)} → {h.effectiveTo ? formatDateTime(h.effectiveTo) : 'halen'}</td>
                          <td>{h.updatedByName ?? 'İlk kayıt'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <div className="card" style={{ marginBottom: 0 }}>
            <h2 style={{ marginTop: 0 }}>KK mesai ve mola takvimi</h2>
            <ShiftScheduleEditor onSaved={(text) => setFeedback({ kind: 'ok', text })} />
          </div>
        </>
      )}

      {drill && data && (
        <InspectionDrillModal
          title={drill.title}
          rows={data.inspections.filter(drill.filter)}
          onClose={() => setDrill(null)}
          onOpenUnitCard={onOpenUnitCard}
        />
      )}
    </div>
  );
}

function InspectionDrillModal({
  title,
  rows,
  onClose,
  onOpenUnitCard,
}: {
  title: string;
  rows: InspectionRow[];
  onClose: () => void;
  onOpenUnitCard?: (erpSerial: string) => void;
}) {
  const totalActive = rows.reduce((s, r) => s + r.activeSeconds, 0);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 1100 }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="modal-header">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>{title}</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              {rows.length} muayene · Ort. aktif {formatDuration(rows.length ? totalActive / rows.length : null)}
            </div>
          </div>
          <button type="button" className="sm" onClick={onClose}>Kapat</button>
        </div>
        <div className="table-scroll" style={{ maxHeight: '65vh', overflowY: 'auto', marginTop: 10 }}>
          <table>
            <thead>
              <tr>
                <th>ERP Seri</th>
                <th>Ürün / Kategori</th>
                <th>Personel</th>
                <th>Başlangıç → Bitiş</th>
                <th>Aktif</th>
                <th>Molada / mesai dışı</th>
                <th>Hedef</th>
                <th>Derece</th>
                <th>İşaretler</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.inspectionId}>
                  <td>
                    {onOpenUnitCard ? (
                      <button type="button" className="sm" onClick={() => onOpenUnitCard(r.erpSerial)}>{r.erpSerial}</button>
                    ) : (
                      <span className="code-pill">{r.erpSerial}</span>
                    )}
                  </td>
                  <td>
                    {r.productName}
                    <div><CategoryPath categoryPath={r.categoryPath} /></div>
                  </td>
                  <td>{r.inspectorName}</td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>
                    {formatDateTime(r.startedAt)} → {formatTime(r.completedAt)}
                    <div className="muted" style={{ fontSize: 11 }}>Takvim: {formatDuration(r.wallSeconds)}</div>
                  </td>
                  <td style={r.overTarget ? { color: COLORS.bad, fontWeight: 700 } : { fontWeight: 600 }}>{formatDuration(r.activeSeconds)}</td>
                  <td>{formatDuration(r.inBreakSeconds)} / {formatDuration(r.offShiftSeconds)}</td>
                  <td>{r.targetMinutes ? `${r.targetMinutes} dk` : '—'}</td>
                  <td>{r.grade ?? '—'}</td>
                  <td style={{ fontSize: 11 }}>
                    {r.overnight && <span className="badge danger" style={{ marginRight: 3 }}>Gece kaldı</span>}
                    {r.tooShort && <span className="badge warning" style={{ marginRight: 3 }}>Çok kısa</span>}
                    {r.reworkCount > 0 && <span className="badge info" style={{ marginRight: 3 }}>Tekrar işlem ×{r.reworkCount}</span>}
                    {r.staffError && <span className="badge danger">Personel hatası</span>}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={9} className="muted" style={{ textAlign: 'center', padding: 16 }}>Kayıt yok.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
