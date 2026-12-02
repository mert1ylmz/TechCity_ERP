import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { BATCH_STAGE_TR, PurchaseBatch } from '../types';

export function PurchaseBatches({ me: propMe }: { me?: Me }) {
  const qc = useQueryClient();
  const { confirm } = useUiFeedback();
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [purchaseFilter, setPurchaseFilter] = useState<'ALL' | 'PENDING' | 'PURCHASED'>('ALL');

  const meQ = useQuery<Me>({
    queryKey: ['me'],
    queryFn: () => api<Me>('/auth/me'),
    enabled: !propMe,
  });
  const currentMe = propMe ?? meQ.data;
  const canDelete =
    Boolean(currentMe?.permissions?.includes('batch.assign')) ||
    Boolean(currentMe?.permissions?.includes('user.manage'));

  const q = useQuery({
    queryKey: ['workflow-batches'],
    queryFn: () => api<PurchaseBatch[]>('/workflow/batches'),
  });

  const handleDelete = async (b: PurchaseBatch) => {
    const ok = await confirm({
      title: '⚠️ Alım Partisini Sil',
      message: `"${b.referenceNo}" numaralı alım partisini tamamen silmek istediğinize emin misiniz?\n\nBu işlem partiye ait kalemleri ve kayıtları silecektir.`,
      confirmLabel: 'Partiyi Sil',
      danger: true,
    });
    if (!ok) return;

    setBusyId(b.id);
    setError('');
    try {
      await api(`/workflow/batches/${b.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['workflow-batches'] });
      await qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const allBatches = q.data ?? [];
  const filteredBatches = allBatches.filter((b) => {
    const isPur = Boolean((b as any).isPurchased);
    if (purchaseFilter === 'PENDING' && isPur) return false;
    if (purchaseFilter === 'PURCHASED' && !isPur) return false;
    const s = search.trim().toLowerCase();
    if (!s) return true;
    const hay = [b.referenceNo, b.supplierName, b.waybillNo, b.purchasedBy?.name, b.assignedTo?.name]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(s);
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Alım Partileri &amp; Satın Alma Belgeleri</h1>
          <p className="page-subtitle">
            Excel&apos;den oluşturulan satın alma belgeleri, sorumlu atamaları, ürün kartı hazırlığı, dış kabul ve iç kabul takibi
          </p>
        </div>
        <Link to="/excel-aktarim">
          <button className="primary">+ Excel İçe Aktar</button>
        </Link>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="card" style={{ padding: '12px 16px', marginBottom: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={`tab-btn ${purchaseFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setPurchaseFilter('ALL')}
            >
              Tümü ({allBatches.length})
            </button>
            <button
              type="button"
              className={`tab-btn ${purchaseFilter === 'PENDING' ? 'active' : ''}`}
              onClick={() => setPurchaseFilter('PENDING')}
            >
              ⏳ Satın Alma Bekleyen (Taslak) ({allBatches.filter((b) => !(b as any).isPurchased).length})
            </button>
            <button
              type="button"
              className={`tab-btn ${purchaseFilter === 'PURCHASED' ? 'active' : ''}`}
              onClick={() => setPurchaseFilter('PURCHASED')}
            >
              ✓ Satın Alındı (Dış Kabule Hazır) ({allBatches.filter((b) => Boolean((b as any).isPurchased)).length})
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Referans no, tedarikçi, irsaliye veya sorumlu ara…"
              style={{ width: 280, maxWidth: '100%' }}
            />
            {(search.trim() || purchaseFilter !== 'ALL') && (
              <button
                type="button"
                className="sm"
                onClick={() => {
                  setSearch('');
                  setPurchaseFilter('ALL');
                }}
              >
                Filtreyi Temizle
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
              <th>Referans / Tarih</th>
              <th>Tedarikçi / İrsaliye</th>
              <th>Satın Alan</th>
              <th>Kart Sorumlusu</th>
              <th>İlerleme</th>
              <th>Aşama</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filteredBatches.map((b) => {
                const isPur = Boolean((b as any).isPurchased);
                const totalExpected = b.items.filter((i: any) => !i.isCancelled).reduce((s, i) => s + i.expectedQty, 0);
                const totalPre = b.items.filter((i: any) => !i.isCancelled).reduce((s, i) => s + i.receivedQty, 0);
                const totalGoods = b.items.filter((i: any) => !i.isCancelled).reduce((s, i) => s + (i.goodsReceivedQty ?? 0), 0);
                const draftCount = b.items.filter((i) => i.variant.product.needsEnrichment || i.variant.product.status === 'DRAFT').length;
                const stage = b.stage ?? 'IMPORTED';

                return (
                  <tr key={b.id}>
                    <td>
                      <Link to={`/alim-partileri/${b.id}`} className="code-pill">
                        {b.referenceNo}
                      </Link>
                      <div style={{ marginTop: 4 }}>
                        {isPur ? (
                          <span className="badge ACTIVE" style={{ fontSize: 10.5 }}>✓ Satın Alındı</span>
                        ) : (
                          <span className="badge DRAFT" style={{ fontSize: 10.5, background: '#fef3c7', color: '#92400e' }}>
                            ⏳ Satın Alma Bekliyor
                          </span>
                        )}
                      </div>
                      <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                        {new Date(b.createdAt).toLocaleString('tr-TR')}
                      </div>
                    </td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{b.supplierName ?? '—'}</div>
                    {b.waybillNo && <div className="muted" style={{ fontSize: 12 }}>İrsaliye: {b.waybillNo}</div>}
                  </td>
                  <td>{b.purchasedBy?.name ?? '—'}</td>
                  <td>
                    {b.assignedTo ? (
                      <div>
                        <div>{b.assignedTo.name}</div>
                        {b.cardWorkCompletedAt ? (
                          <div className="muted" style={{ fontSize: 11.5 }}>Kartlar tamamlandı</div>
                        ) : b.cardWorkStartedAt ? (
                          <div className="muted" style={{ fontSize: 11.5 }}>Hazırlanıyor…</div>
                        ) : (
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {b.assignmentAcceptedAt ? 'Görevi kabul etti' : 'Onay bekliyor'}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="muted">Yönlendirilmedi</span>
                    )}
                  </td>
                  <td>
                    {(b as { supplierChannel?: string }).supplierChannel !== 'AMAZON' && (
                      <div style={{ fontSize: 12.5 }}>
                        <strong>{totalPre}</strong> / {totalExpected} dış kabul
                      </div>
                    )}
                    <div className={(b as { supplierChannel?: string }).supplierChannel === 'AMAZON' ? '' : 'muted'} style={{ fontSize: 12.5 }}>
                      <strong>{totalGoods}</strong> / {totalExpected} iç kabul
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flexDirection: 'column', alignItems: 'flex-start' }}>
                      <span className={`badge ${stage === 'GOODS_RECEIVED' ? 'ACTIVE' : 'DRAFT'}`}>
                        {BATCH_STAGE_TR[stage] ?? stage}
                      </span>
                      {draftCount > 0 && <span className="badge neutral">{draftCount} taslak kart</span>}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <Link to={`/alim-partileri/${b.id}`}>
                        <button className="sm primary">Süreç &amp; Detay →</button>
                      </Link>
                      {canDelete && (
                        <button
                          type="button"
                          className="sm"
                          disabled={busyId === b.id}
                          onClick={() => handleDelete(b)}
                          style={{ color: '#dc2626', borderColor: '#fca5a5' }}
                          title="Alım partisini tamamen sil"
                        >
                          {busyId === b.id ? 'Siliniyor…' : 'Sil'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {q.isLoading && (
              <tr>
                <td colSpan={7} className="muted">
                  Alım partileri yükleniyor…
                </td>
              </tr>
            )}
            {!q.isLoading && filteredBatches.length === 0 && (
              <tr>
                <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                  {allBatches.length === 0
                    ? 'Henüz Excel içe aktarımıyla açılmış alım partisi yok.'
                    : 'Seçili filtre veya arama kriterine uygun alım partisi bulunamadı.'}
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
