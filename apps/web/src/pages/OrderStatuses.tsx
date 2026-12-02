import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { BATCH_STAGE_TR, PurchaseBatch } from '../types';

type StageFilter =
  | 'ALL'
  | 'PENDING_PURCHASE'
  | 'CARDS'
  | 'PRE_ACCEPT'
  | 'IN_WAREHOUSE'
  | 'COMPLETED';

function getOrderStageBucket(b: PurchaseBatch): Exclude<StageFilter, 'ALL'> {
  const isPur = Boolean((b as { isPurchased?: boolean }).isPurchased);
  if (!isPur) return 'PENDING_PURCHASE';
  const stage = b.stage ?? 'IMPORTED';
  if (stage === 'GOODS_RECEIVED') return 'COMPLETED';
  if (stage === 'IN_TRANSIT' || stage === 'HANDED_OVER' || stage === 'RECEIVING' || stage === 'GOODS_RECEIVING') {
    return 'IN_WAREHOUSE';
  }
  if (stage === 'PRE_ACCEPT' || stage === 'PRE_ACCEPT_DONE') return 'PRE_ACCEPT';
  return 'CARDS';
}

export function OrderStatuses({ me: _me }: { me?: Me }) {
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<StageFilter>('ALL');

  const q = useQuery({
    queryKey: ['workflow-batches'],
    queryFn: () => api<PurchaseBatch[]>('/workflow/batches'),
  });

  const batches = q.data ?? [];

  const counts = {
    ALL: batches.length,
    PENDING_PURCHASE: batches.filter((b) => getOrderStageBucket(b) === 'PENDING_PURCHASE').length,
    CARDS: batches.filter((b) => getOrderStageBucket(b) === 'CARDS').length,
    PRE_ACCEPT: batches.filter((b) => getOrderStageBucket(b) === 'PRE_ACCEPT').length,
    IN_WAREHOUSE: batches.filter((b) => getOrderStageBucket(b) === 'IN_WAREHOUSE').length,
    COMPLETED: batches.filter((b) => getOrderStageBucket(b) === 'COMPLETED').length,
  };

  const filtered = batches.filter((b) => {
    if (stageFilter !== 'ALL' && getOrderStageBucket(b) !== stageFilter) return false;
    const text = search.trim().toLowerCase();
    if (!text) return true;
    const hay = [
      b.referenceNo,
      b.supplierName,
      b.waybillNo,
      b.sourceFile,
      b.purchasedBy?.name,
      b.assignedTo?.name,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(text);
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Sipariş Durumları (Yüklenen Sipariş Belgeleri)</h1>
          <p className="page-subtitle">
            Belge 2 olarak yüklenen önceki ve güncel satın alma siparişlerinin hangi aşamada olduğunu buradan takip edebilirsiniz.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link to="/alim-partileri">
            <button type="button">Alım Partileri Sayfası</button>
          </Link>
          <Link to="/excel-aktarim">
            <button type="button" className="primary">+ Yeni Sipariş Belgesi Yükle</button>
          </Link>
        </div>
      </div>

      <div className="stats-grid" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`stat-box clickable ${stageFilter === 'ALL' ? 'active' : ''}`}
          onClick={() => setStageFilter('ALL')}
        >
          <div className="stat-label">Toplam Sipariş</div>
          <div className="stat-value">{counts.ALL}</div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${stageFilter === 'PENDING_PURCHASE' ? 'active' : ''}`}
          onClick={() => setStageFilter('PENDING_PURCHASE')}
        >
          <div className="stat-label">Satın Alma Bekleyen</div>
          <div className="stat-value">{counts.PENDING_PURCHASE}</div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${stageFilter === 'CARDS' ? 'active' : ''}`}
          onClick={() => setStageFilter('CARDS')}
        >
          <div className="stat-label">Kart Hazırlığı</div>
          <div className="stat-value">{counts.CARDS}</div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${stageFilter === 'PRE_ACCEPT' ? 'active' : ''}`}
          onClick={() => setStageFilter('PRE_ACCEPT')}
        >
          <div className="stat-label">Dış Kabulde</div>
          <div className="stat-value">{counts.PRE_ACCEPT}</div>
        </button>
        <button
          type="button"
          className={`stat-box clickable ${stageFilter === 'COMPLETED' ? 'active' : ''}`}
          onClick={() => setStageFilter('COMPLETED')}
        >
          <div className="stat-label">Tamamlanan (İç Kabul)</div>
          <div className="stat-value">{counts.COMPLETED}</div>
        </button>
      </div>

      <div className="card" style={{ padding: '12px 16px', marginBottom: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={`tab-btn ${stageFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setStageFilter('ALL')}
            >
              Tümü ({counts.ALL})
            </button>
            <button
              type="button"
              className={`tab-btn ${stageFilter === 'PENDING_PURCHASE' ? 'active' : ''}`}
              onClick={() => setStageFilter('PENDING_PURCHASE')}
            >
              Satın Alma Bekliyor ({counts.PENDING_PURCHASE})
            </button>
            <button
              type="button"
              className={`tab-btn ${stageFilter === 'CARDS' ? 'active' : ''}`}
              onClick={() => setStageFilter('CARDS')}
            >
              Kart Hazırlığı ({counts.CARDS})
            </button>
            <button
              type="button"
              className={`tab-btn ${stageFilter === 'PRE_ACCEPT' ? 'active' : ''}`}
              onClick={() => setStageFilter('PRE_ACCEPT')}
            >
              Dış Kabul ({counts.PRE_ACCEPT})
            </button>
            <button
              type="button"
              className={`tab-btn ${stageFilter === 'IN_WAREHOUSE' ? 'active' : ''}`}
              onClick={() => setStageFilter('IN_WAREHOUSE')}
            >
              Yolda / İç Kabul ({counts.IN_WAREHOUSE})
            </button>
            <button
              type="button"
              className={`tab-btn ${stageFilter === 'COMPLETED' ? 'active' : ''}`}
              onClick={() => setStageFilter('COMPLETED')}
            >
              Tamamlandı ({counts.COMPLETED})
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Referans no, tedarikçi, irsaliye ara…"
              style={{ width: 260, maxWidth: '100%' }}
            />
            {(search.trim() || stageFilter !== 'ALL') && (
              <button
                type="button"
                className="sm"
                onClick={() => {
                  setSearch('');
                  setStageFilter('ALL');
                }}
              >
                Temizle
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="card flush">
        <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Sipariş No &amp; Tarih</th>
              <th>Tedarikçi / Belge</th>
              <th>Satın Alma Durumu</th>
              <th>Güncel Aşama &amp; Sefer</th>
              <th>Kabul İlerlemesi</th>
              <th>Sorumlular</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((b) => {
              const isPur = Boolean((b as { isPurchased?: boolean }).isPurchased);
              const activeItems = b.items.filter(
                (i) => !(i as { isCancelled?: boolean }).isCancelled,
              );
              const totalExpected = activeItems.reduce((s, i) => s + i.expectedQty, 0);
              const totalPre = activeItems.reduce((s, i) => s + i.receivedQty, 0);
              const totalGoods = activeItems.reduce((s, i) => s + (i.goodsReceivedQty ?? 0), 0);
              const prePct = totalExpected > 0 ? Math.min(100, Math.round((totalPre / totalExpected) * 100)) : 0;
              const goodsPct =
                totalExpected > 0 ? Math.min(100, Math.round((totalGoods / totalExpected) * 100)) : 0;
              const stage = b.stage ?? 'IMPORTED';
              const activeTrip = b.trips?.find((t) => t.status !== 'CANCELLED') ?? b.trips?.[0];

              return (
                <tr key={b.id}>
                  <td>
                    <Link to={`/alim-partileri/${b.id}`} className="code-pill">
                      {b.referenceNo}
                    </Link>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                      {new Date(b.createdAt).toLocaleString('tr-TR')}
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{b.supplierName ?? '—'}</div>
                    {b.waybillNo && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        İrsaliye: {b.waybillNo}
                      </div>
                    )}
                    {b.sourceFile && (
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        Dosya: {b.sourceFile}
                      </div>
                    )}
                  </td>
                  <td>
                    {isPur ? (
                      <span className="badge ACTIVE">✓ Satın Alındı</span>
                    ) : (
                      <span
                        className="badge DRAFT"
                        style={{ background: '#fef3c7', color: '#92400e' }}
                      >
                        ⏳ Satın Alma Bekliyor
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${stage === 'GOODS_RECEIVED' ? 'ACTIVE' : 'info'}`}>
                      {BATCH_STAGE_TR[stage] ?? stage}
                    </span>
                    {activeTrip && (
                      <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                        Sefer: {activeTrip.statusLabel}
                        {activeTrip.assignedTo ? ` · ${activeTrip.assignedTo.name}` : ''}
                      </div>
                    )}
                  </td>
                  <td style={{ minWidth: 180 }}>
                    {(b as { supplierChannel?: string }).supplierChannel !== 'AMAZON' && (
                      <>
                        <div style={{ fontSize: 12, marginBottom: 4 }}>
                          Dış Kabul: <strong>{totalPre}</strong> / {totalExpected} ({prePct}%)
                        </div>
                        <div style={{ height: 6, borderRadius: 4, background: '#e5e7eb', overflow: 'hidden', marginBottom: 6 }}>
                          <div style={{ width: `${prePct}%`, height: '100%', background: '#3b82f6' }} />
                        </div>
                      </>
                    )}
                    <div style={{ fontSize: 12, marginBottom: 4 }}>
                      İç Kabul: <strong>{totalGoods}</strong> / {totalExpected} ({goodsPct}%)
                    </div>
                    <div style={{ height: 6, borderRadius: 4, background: '#e5e7eb', overflow: 'hidden' }}>
                      <div style={{ width: `${goodsPct}%`, height: '100%', background: '#16a34a' }} />
                    </div>
                  </td>
                  <td style={{ fontSize: 12 }}>
                    <div>
                      <span className="muted">Satın Alan:</span> {b.purchasedBy?.name ?? '—'}
                    </div>
                    <div style={{ marginTop: 2 }}>
                      <span className="muted">Kart Sorumlusu:</span> {b.assignedTo?.name ?? '—'}
                    </div>
                  </td>
                  <td>
                    <Link to={`/alim-partileri/${b.id}`}>
                      <button type="button" className="sm primary">
                        Detay →
                      </button>
                    </Link>
                  </td>
                </tr>
              );
            })}
            {q.isLoading && (
              <tr>
                <td colSpan={7} className="muted" style={{ textAlign: 'center' }}>
                  Sipariş durumları yükleniyor…
                </td>
              </tr>
            )}
            {!q.isLoading && filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="muted" style={{ textAlign: 'center' }}>
                  Kriterlere uygun yüklenmiş sipariş belgesi bulunamadı.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </div>
    </>
  );
}
