import { formatDuration, QcBenchmark } from '../qcTypes';

interface KpiStripProps {
  benchmark: QcBenchmark | null | undefined;
  isLoading: boolean;
  inspectCount: number;
  releaseCount: number;
}

export function KpiStrip({ benchmark, isLoading, inspectCount, releaseCount }: KpiStripProps) {
  if (isLoading && !benchmark) {
    return (
      <div className="stats-grid" aria-label="Performans özeti yükleniyor">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="stat-box">
            <div className="skeleton-line" style={{ width: '55%', marginBottom: 10 }} />
            <div className="skeleton-line" style={{ width: '40%', height: 22, marginBottom: 8 }} />
            <div className="skeleton-line" style={{ width: '70%' }} />
          </div>
        ))}
      </div>
    );
  }

  const hasPaceComparison =
    Boolean(benchmark) && (benchmark?.myAvgSeconds ?? 0) > 0 && (benchmark?.teamAvgSeconds ?? 0) > 0;
  const isFaster =
    hasPaceComparison && (benchmark?.myAvgSeconds ?? 0) <= (benchmark?.teamAvgSeconds ?? 0);
  const diffPct = hasPaceComparison
    ? Math.round(
        (Math.abs((benchmark?.teamAvgSeconds ?? 0) - (benchmark?.myAvgSeconds ?? 0)) /
          (benchmark?.teamAvgSeconds ?? 1)) *
          100,
      )
    : 0;

  return (
    <section className="stats-grid" aria-label="KK Performans ve Zimmet Özeti">
      <div className="stat-box">
        <div className="stat-label">Kendi Muayene Ortalaman</div>
        <div className="stat-value">{benchmark ? formatDuration(benchmark.myAvgSeconds) : '—'}</div>
        <div className="stat-meta">
          {benchmark ? `${benchmark.myCompletedCount} tamamlanan cihaz` : 'Kayıt bekleniyor'}
        </div>
      </div>

      <div className="stat-box">
        <div className="stat-label">KK Ekip Ortalaması</div>
        <div className="stat-value">{benchmark ? formatDuration(benchmark.teamAvgSeconds) : '—'}</div>
        <div className="stat-meta">
          {benchmark ? `${benchmark.teamCompletedCount} toplam ekip muayenesi` : 'Genel ekip hızı'}
        </div>
      </div>

      <div className="stat-box">
        <div className="stat-label">Performans Farkı</div>
        <div className={`stat-value sm ${hasPaceComparison ? (isFaster ? 'ok' : 'danger') : 'muted'}`}>
          {hasPaceComparison
            ? isFaster
              ? `Ortalamadan %${diffPct} daha hızlı`
              : `Ortalamadan %${diffPct} daha yavaş`
            : 'Veri bekleniyor'}
        </div>
        <div className="stat-meta">Yalnızca kişisel karşılaştırma</div>
      </div>

      <div className="stat-box">
        <div className="stat-label">Aktif Zimmetim</div>
        <div className="stat-value">{inspectCount}</div>
        <div className="stat-meta">{releaseCount} adet depo çıkışı bekliyor</div>
      </div>
    </section>
  );
}
