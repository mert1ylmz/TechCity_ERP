import { FormEvent, Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';

interface PartRow {
  schemaPartId: string;
  partId: string;
  originalPartId: string;
  partCode: string;
  partName: string;
  totalAvailable: number;
  locations: Array<{ stockId: string; location: string; quantityAvailable: number }>;
  merge: { id: string; mergedPartNo: string; members: Array<{ partNo: string; partName: string; productName: string }> } | null;
  sources: Array<{ erpSerial: string | null; at: string; byName: string | null }>;
  usedIn: Array<{ erpSerial: string | null; at: string; byName: string | null }>;
}

interface ProductGroup {
  productId: string;
  productName: string;
  ean: string | null;
  sku: string | null;
  partCount: number;
  totalAvailable: number;
  parts: PartRow[];
}

interface MergeRecord {
  id: string;
  mergedPartNo: string;
  status: 'ACTIVE' | 'SPLIT';
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  splitAt: string | null;
  splitByName: string | null;
  splitReason: string | null;
  members: Array<{ schemaPartId: string; previousPartNo: string; partNo: string; partCode: string; partName: string; productName: string }>;
}

function fmt(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
}

const QK_STOCK = ['qc-spare-parts-by-product'];
const QK_MERGES = ['qc-part-id-merges'];

/** Raflardaki sarf stoğu: parçalar ait oldukları ürünün (EAN) altında, tıklayınca açılır. */
export function SparePartStockByProduct() {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: QK_STOCK, queryFn: () => api<ProductGroup[]>('/qc/spare-parts/by-product') });

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const term = search.trim().toLocaleLowerCase('tr');
  const groups = (q.data ?? []).filter(
    (g) =>
      !term ||
      g.productName.toLocaleLowerCase('tr').includes(term) ||
      (g.ean ?? '').includes(term) ||
      g.parts.some(
        (p) =>
          p.partId.toLocaleLowerCase('tr').includes(term) ||
          p.originalPartId.toLocaleLowerCase('tr').includes(term) ||
          p.partName.toLocaleLowerCase('tr').includes(term) ||
          p.sources.some((s) => s.erpSerial?.includes(term)),
      ),
  );

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>📦 Raflardaki Sarf Malzeme Stoğu</h2>
        <input
          type="search"
          aria-label="Ürün, EAN, parça ID veya ERP seri ara"
          placeholder="Ürün, EAN, parça ID veya ERP seri…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ minWidth: 260 }}
        />
      </div>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 12px' }}>
        Parçalar ait oldukları ürünün altında toplanır. Ürün satırına tıklayınca parçaları, ID’leri ve hangi ERP seri numaralı üründen
        çıkarıldıkları görünür.
      </p>
      {q.isLoading ? (
        <div className="muted">Yükleniyor…</div>
      ) : groups.length === 0 ? (
        <div className="muted">{term ? 'Aramayla eşleşen sarf stoğu yok.' : 'Henüz sarf stoğu kaydı yok.'}</div>
      ) : (
        <div className="table-wrap">
          <table className="ean-stock-table">
            <thead>
              <tr>
                <th>EAN / Ürün</th>
                <th style={{ textAlign: 'right' }}>Parça Çeşidi</th>
                <th style={{ textAlign: 'right' }}>Müsait Adet</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const isOpen = open.has(g.productId) || Boolean(term);
                return (
                  <Fragment key={g.productId}>
                    <tr className={`ean-row${isOpen ? ' open' : ''}`} style={{ cursor: 'pointer' }} onClick={() => toggle(g.productId)}>
                      <td>
                        <button
                          type="button"
                          className="ean-toggle"
                          aria-expanded={isOpen}
                          aria-label={`${g.productName} parçalarını ${isOpen ? 'gizle' : 'göster'}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggle(g.productId);
                          }}
                        >
                          <span aria-hidden="true" className="ean-chevron">▸</span>
                          <span className="code-pill">{g.ean ?? (g.sku ? `SKU ${g.sku}` : 'EAN yok')}</span>
                        </button>
                        <div style={{ fontWeight: 500, marginTop: 3 }}>{g.productName}</div>
                      </td>
                      <td className="store-num" style={{ textAlign: 'right' }}>{g.partCount}</td>
                      <td className="store-num" style={{ textAlign: 'right', fontWeight: 700 }}>{g.totalAvailable}</td>
                    </tr>
                    {isOpen && (
                      <tr className="ean-detail-row">
                        <td colSpan={3} style={{ padding: 0 }}>
                          <table className="ean-serial-table">
                            <thead>
                              <tr>
                                <th>Parça ID</th>
                                <th>Parça</th>
                                <th>Raf</th>
                                <th style={{ textAlign: 'right' }}>Müsait</th>
                                <th>Çıkarıldığı Ürün (ERP Seri)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {g.parts.map((p) => (
                                <tr key={p.schemaPartId}>
                                  <td>
                                    <span className="code-pill">{p.partId}</span>
                                    {p.merge && (
                                      <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                                        Eski ID: {p.originalPartId}
                                        <br />
                                        Ortak: {p.merge.members.filter((m) => m.partNo !== p.originalPartId).map((m) => `${m.partNo} (${m.productName})`).join(', ')}
                                      </div>
                                    )}
                                  </td>
                                  <td>
                                    <strong>{p.partCode}</strong> — {p.partName}
                                  </td>
                                  <td className="mono">
                                    {p.locations.map((l) => (
                                      <div key={l.stockId}>{l.location}: {l.quantityAvailable}</div>
                                    ))}
                                  </td>
                                  <td className="store-num" style={{ textAlign: 'right' }}>
                                    <span className={`badge ${p.totalAvailable > 0 ? 'ACTIVE' : 'neutral'}`}>{p.totalAvailable} adet</span>
                                  </td>
                                  <td>
                                    {p.sources.length === 0 ? (
                                      <span className="muted">Kayıt yok (manuel giriş)</span>
                                    ) : (
                                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                        {p.sources.map((s, i) => (
                                          <span key={i} className="code-pill" title={`${fmt(s.at)}${s.byName ? ` · ${s.byName}` : ''}`}>
                                            {s.erpSerial ?? '—'}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                    {p.usedIn.length > 0 && (
                                      <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                                        Kullanıldığı ürünler: {p.usedIn.map((u) => u.erpSerial ?? '—').join(', ')}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Birbirinin yerine kullanılabilen parçaların ID'lerini birleştirme / ayırma. */
export function PartIdMergePanel({ canMerge }: { canMerge: boolean }) {
  const qc = useQueryClient();
  const { toast, prompt } = useUiFeedback();
  const [ids, setIds] = useState<string[]>(['', '']);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');

  const q = useQuery({ queryKey: QK_MERGES, queryFn: () => api<MergeRecord[]>('/qc/part-id-merges') });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: QK_MERGES });
    qc.invalidateQueries({ queryKey: QK_STOCK });
    qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
  };

  const mergeMut = useMutation({
    mutationFn: () =>
      api<{ mergedPartNo: string; previousPartNos: string[] }>('/qc/part-id-merges', {
        method: 'POST',
        body: JSON.stringify({ partIds: ids.map((x) => x.trim()).filter(Boolean), note: note.trim() || undefined }),
      }),
    onSuccess: (r) => {
      refresh();
      setIds(['', '']);
      setNote('');
      setErr('');
      toast(`${r.previousPartNos.join(' + ')} → ${r.mergedPartNo} olarak birleştirildi.`, 'success');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const split = async (m: MergeRecord) => {
    const reason = await prompt({
      title: `${m.mergedPartNo} birleştirmesini ayır`,
      message: `Parçalar eski ID'lerine (${m.members.map((x) => x.previousPartNo).join(', ')}) dönecek. Ayırma nedeni:`,
      required: true,
      minLength: 3,
      danger: true,
      confirmLabel: 'Ayır',
    });
    if (!reason) return;
    try {
      await api(`/qc/part-id-merges/${m.id}/split`, { method: 'POST', body: JSON.stringify({ reason }) });
      refresh();
      toast(`${m.mergedPartNo} ayrıldı; parçalar eski ID'lerine döndü.`, 'success');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const filled = Array.from(new Set(ids.map((x) => x.trim().toUpperCase()).filter(Boolean)));
    if (filled.length < 2) return setErr('Birleştirmek için en az 2 farklı parça ID girin.');
    setErr('');
    mergeMut.mutate();
  };

  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>🔗 Uyumlu Parça ID Birleştirme</h2>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 12px' }}>
        Farklı ürünlerin birbirinin yerine kullanılabilen parçalarının ID’lerini girip birleştirin. İki parça ortak yeni bir ID alır, eski
        ID’ler saklanır ve eksik parça eşleştirmesinde muadil olarak kullanılır. Hatalı birleştirme ayrılabilir.
      </p>

      {canMerge && (
        <form onSubmit={submit} style={{ display: 'grid', gap: 10, maxWidth: 620, marginBottom: 16 }}>
          {err && <div className="error" role="alert">{err}</div>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            {ids.map((v, i) => (
              <div className="field" key={i} style={{ flex: '1 1 160px' }}>
                <label htmlFor={`merge-id-${i}`}>{i + 1}. Parça ID</label>
                <input
                  id={`merge-id-${i}`}
                  className="mono"
                  autoComplete="off"
                  placeholder="PRC-000123"
                  value={v}
                  onChange={(e) => setIds((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                />
              </div>
            ))}
            {ids.length < 10 && (
              <button type="button" className="sm" onClick={() => setIds((prev) => [...prev, ''])}>
                + ID
              </button>
            )}
          </div>
          <div className="field">
            <label htmlFor="merge-note">Not (isteğe bağlı)</label>
            <input id="merge-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Örn: Aynı pil kapağı, iki modelde de uyuyor" />
          </div>
          <div>
            <button type="submit" className="primary" disabled={mergeMut.isPending}>
              {mergeMut.isPending ? 'Birleştiriliyor…' : 'Birleştir'}
            </button>
          </div>
        </form>
      )}

      {(q.data?.length ?? 0) === 0 ? (
        <div className="muted">Henüz parça ID birleştirmesi yok.</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Ortak ID</th>
                <th>Eski ID’ler → Parçalar</th>
                <th>Birleştiren</th>
                <th>Durum</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data!.map((m) => (
                <tr key={m.id}>
                  <td>
                    <span className="code-pill">{m.mergedPartNo}</span>
                    {m.note && <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>{m.note}</div>}
                  </td>
                  <td>
                    {m.members.map((x) => (
                      <div key={x.schemaPartId} style={{ marginBottom: 2 }}>
                        <span className="code-pill">{x.previousPartNo}</span> {x.partCode} — {x.partName}{' '}
                        <span className="muted">({x.productName})</span>
                      </div>
                    ))}
                  </td>
                  <td>
                    <div>{m.createdByName ?? '—'}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{fmt(m.createdAt)}</div>
                  </td>
                  <td>
                    {m.status === 'ACTIVE' ? (
                      <span className="badge ACTIVE">Birleşik</span>
                    ) : (
                      <>
                        <span className="badge ARCHIVED">Ayrıldı</span>
                        <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                          {m.splitByName ?? '—'} · {fmt(m.splitAt)}
                          {m.splitReason ? ` · ${m.splitReason}` : ''}
                        </div>
                      </>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {canMerge && m.status === 'ACTIVE' && (
                      <button type="button" className="sm" onClick={() => split(m)}>Ayır</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
