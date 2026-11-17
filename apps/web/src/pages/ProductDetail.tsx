import { FormEvent, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import type { Me } from '../App';
import { BARCODE_TYPE_TR, Product, SERIAL_TR, STATUS_TR } from '../types';

function guessCodeType(raw: string): string {
  const c = raw.replace(/\s+/g, '').toUpperCase();
  if (/^B0[A-Z0-9]{8}$/.test(c)) return 'AMAZON_ASIN';
  if (/^X00[A-Z0-9]{7}$/.test(c)) return 'AMAZON_FNSKU';
  if (/^(HBCV|HBV0)[A-Z0-9]+$/.test(c)) return 'HB_SKU';
  if (/^\d+$/.test(c)) return 'EAN';
  return 'INTERNAL';
}

export function ProductDetail({ me }: { me: Me }) {
  const { id } = useParams();
  const qc = useQueryClient();
  const [error, setError] = useState<{ message: string; problems?: string[] } | null>(null);
  const [warning, setWarning] = useState('');
  const [modal, setModal] = useState<
    | { kind: 'variant'; sku: string; name: string }
    | { kind: 'barcode'; variantId: string; sku: string; code: string; codeType: string; isPrimary: boolean }
    | { kind: 'archive'; reason: string }
    | {
        kind: 'edit';
        name: string;
        model: string;
        description: string;
        brandId: string;
        categoryId: string;
        serialPolicy: string;
        markComplete: boolean;
      }
    | null
  >(null);

  const key = ['product', id];
  const q = useQuery({ queryKey: key, queryFn: () => api<Product>(`/catalog/products/${id}`) });
  const brands = useQuery({ queryKey: ['brands'], queryFn: () => api<{ id: string; name: string }[]>('/catalog/brands') });
  const cats = useQuery({ queryKey: ['cats'], queryFn: () => api<{ id: string; name: string }[]>('/catalog/categories') });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['products'] });
  };
  const can = (p: string) => me.permissions.includes(p);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    setWarning('');
    try {
      const r = await fn();
      refresh();
      return r;
    } catch (e) {
      const err = e as ApiError;
      setError({ message: err.message, problems: err.problems });
    }
  };

  const setStatus = useMutation({
    mutationFn: async ({ status, reason }: { status: string; reason?: string }) => {
      await run(() => api(`/catalog/products/${id}/status`, { method: 'POST', body: JSON.stringify({ status, reason }) }));
    },
  });

  if (!q.data) return <div className="muted">Ürün kartı yükleniyor…</div>;
  const p = q.data;
  const editable = p.status !== 'ARCHIVED';

  const openEditModal = () =>
    setModal({
      kind: 'edit',
      name: p.name,
      model: p.model ?? '',
      description: p.description ?? '',
      brandId: p.brand.id,
      categoryId: p.category.id,
      serialPolicy: p.serialPolicy,
      markComplete: true,
    });

  const submitModal = async (e: FormEvent) => {
    e.preventDefault();
    if (!modal) return;
    if (modal.kind === 'variant') {
      const ok = await run(() =>
        api(`/catalog/products/${id}/variants`, {
          method: 'POST',
          body: JSON.stringify({ sku: modal.sku, name: modal.name }),
        }),
      );
      if (ok) setModal(null);
    } else if (modal.kind === 'barcode') {
      const r = await run(() =>
        api<{ warning?: string }>(`/catalog/variants/${modal.variantId}/barcodes`, {
          method: 'POST',
          body: JSON.stringify({ code: modal.code, codeType: modal.codeType, isPrimary: modal.isPrimary }),
        }),
      );
      if (r) {
        if (r.warning) setWarning(r.warning);
        setModal(null);
      }
    } else if (modal.kind === 'archive') {
      await setStatus.mutateAsync({ status: 'ARCHIVED', reason: modal.reason });
      setModal(null);
    } else if (modal.kind === 'edit') {
      const ok = await run(() =>
        api(`/catalog/products/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            version: p.version,
            name: modal.name,
            model: modal.model || undefined,
            description: modal.description || undefined,
            brandId: modal.brandId,
            categoryId: modal.categoryId,
            serialPolicy: modal.serialPolicy,
            needsEnrichment: p.needsEnrichment ? !modal.markComplete : undefined,
          }),
        }),
      );
      if (ok) setModal(null);
    }
  };

  const verify = (barcodeId: string) => run(() => api(`/catalog/barcodes/${barcodeId}/verify`, { method: 'POST' }));

  return (
    <>
      <div className="breadcrumb">
        <Link to="/urunler">← Ürün Kataloğu</Link>
      </div>

      <div className="page-header">
        <div>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {p.name}
            <span className={`badge ${p.status}`}>{STATUS_TR[p.status]}</span>
            {p.needsEnrichment && <span className="badge DRAFT">Bilgi Tamamlanmalı</span>}
          </h1>
          <p className="page-subtitle">
            {p.brand.name} · {p.category.name}
            {p.model ? ` · Model: ${p.model}` : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {can('catalog.write') && editable && (
            <button onClick={openEditModal}>Bilgileri Düzenle</button>
          )}
          {can('catalog.activate') && (
            <>
              {(p.status === 'DRAFT' || p.status === 'PASSIVE') && (
                <button className="primary" onClick={() => setStatus.mutate({ status: 'ACTIVE' })}>
                  Aktif Yap
                </button>
              )}
              {p.status === 'ACTIVE' && (
                <button onClick={() => setStatus.mutate({ status: 'PASSIVE' })}>Pasife Al</button>
              )}
              {editable && (
                <button className="danger" onClick={() => setModal({ kind: 'archive', reason: '' })}>
                  Arşivle
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {p.needsEnrichment && (
        <div className="warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <span>
            <strong>Eksik Bilgili Taslak Kart:</strong> Bu ürün Excel içe aktarımından otomatik oluşturuldu. Marka, kategori ve
            detayları kontrol edip onayladıktan sonra Aktif yapabilirsiniz.
          </span>
          {can('catalog.write') && editable && (
            <button className="sm" onClick={openEditModal}>
              Bilgileri Tamamla
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="error">
          <strong>{error.message}</strong>
          {error.problems && (
            <ul>
              {error.problems.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {warning && <div className="warn">{warning}</div>}

      <div className="card flush">
        <div className="card-header">
          <h2>Temel Tanım Bilgileri</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            Revizyon v{p.version}
          </span>
        </div>
        <div style={{ padding: '18px 20px' }}>
          <div className="meta-grid">
            <div className="meta-item">
              <label>Marka</label>
              <div className="meta-value">{p.brand.name}</div>
            </div>
            <div className="meta-item">
              <label>Kategori</label>
              <div className="meta-value">{p.category.name}</div>
            </div>
            <div className="meta-item">
              <label>Model</label>
              <div className="meta-value">{p.model ?? '—'}</div>
            </div>
            <div className="meta-item">
              <label>Seri Takip Politikası</label>
              <div className="meta-value">{SERIAL_TR[p.serialPolicy]}</div>
            </div>
          </div>
          {p.description && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <label>Açıklama</label>
              <div style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>{p.description}</div>
            </div>
          )}
        </div>
      </div>

      <div className="card flush">
        <div className="card-header">
          <h2>Varyantlar, Barkodlar ve Mağaza Kodları</h2>
          {can('catalog.write') && editable && (
            <button className="sm primary" onClick={() => setModal({ kind: 'variant', sku: '', name: '' })}>
              + Varyant Ekle
            </button>
          )}
        </div>
        <table>
          <thead>
            <tr>
              <th>Stok Kodu (SKU)</th>
              <th>Varyant Adı</th>
              <th>Tanımlı Barkodlar ve Mağaza Kodları</th>
            </tr>
          </thead>
          <tbody>
            {p.variants.map((v) => (
              <tr key={v.id}>
                <td>
                  <span className="code-pill">{v.sku}</span>
                </td>
                <td>{v.name}</td>
                <td>
                  {v.barcodes.map((b) => (
                    <div key={b.id} className="barcode-row">
                      <span className="badge neutral">{BARCODE_TYPE_TR[b.codeType] ?? b.codeType}</span>
                      <span className="code-pill">{b.code}</span>
                      {b.isPrimary && <span className="badge neutral">Birincil</span>}
                      {b.verified ? (
                        <span className="badge ACTIVE">Doğrulandı</span>
                      ) : (
                        <>
                          <span className="badge DRAFT">Onay bekliyor</span>
                          {can('catalog.activate') && (
                            <button className="sm" onClick={() => verify(b.id)}>
                              Doğrula
                            </button>
                          )}
                        </>
                      )}
                      {b.sharedWith && b.sharedWith.length > 0 && (
                        <span className="badge DRAFT" title="Aynı barkodu/kodu taşıyan diğer ürünler">
                          Ortak kod ({b.sharedWith.length} ürün):{' '}
                          {b.sharedWith.map((s, idx) => (
                            <span key={s.barcodeId}>
                              {idx > 0 ? ', ' : ''}
                              <Link to={`/urunler/${s.productId}`}>{s.productName}</Link>
                            </span>
                          ))}
                        </span>
                      )}
                    </div>
                  ))}
                  {can('catalog.write') && editable && (
                    <button
                      className="sm"
                      onClick={() =>
                        setModal({
                          kind: 'barcode',
                          variantId: v.id,
                          sku: v.sku,
                          code: '',
                          codeType: 'EAN',
                          isPrimary: v.barcodes.length === 0,
                        })
                      }
                      style={{ marginTop: v.barcodes.length ? 6 : 0 }}
                    >
                      + Barkod / Mağaza Kodu Ekle
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {p.variants.length === 0 && (
              <tr>
                <td colSpan={3} className="muted">
                  Henüz varyant tanımlanmamış.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submitModal}>
            {modal.kind === 'variant' && (
              <>
                <h2>Yeni Varyant Ekle</h2>
                <div className="field">
                  <label>Stok Kodu (SKU)</label>
                  <input
                    value={modal.sku}
                    onChange={(e) => setModal({ ...modal, sku: e.target.value })}
                    placeholder="Örn. IP15-128-BLK"
                    autoFocus
                    required
                    minLength={2}
                  />
                </div>
                <div className="field">
                  <label>Varyant Adı</label>
                  <input
                    value={modal.name}
                    onChange={(e) => setModal({ ...modal, name: e.target.value })}
                    placeholder="Örn. 128 GB Siyah"
                    required
                  />
                </div>
              </>
            )}

            {modal.kind === 'barcode' && (
              <>
                <h2>Barkod / Mağaza Kodu Ekle — {modal.sku}</h2>
                <div className="field">
                  <label>Kod Tipi</label>
                  <select value={modal.codeType} onChange={(e) => setModal({ ...modal, codeType: e.target.value })}>
                    {Object.entries(BARCODE_TYPE_TR).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Barkod / Mağaza Kodu (baştaki sıfırlar korunur)</label>
                  <input
                    className="mono"
                    value={modal.code}
                    onChange={(e) => {
                      const val = e.target.value;
                      setModal({ ...modal, code: val, codeType: guessCodeType(val) });
                    }}
                    placeholder="Örn. 0195949035944 veya B0CHX1W1XY veya HBCV000..."
                    autoFocus
                    required
                    minLength={3}
                  />
                </div>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    checked={modal.isPrimary}
                    onChange={(e) => setModal({ ...modal, isPrimary: e.target.checked })}
                  />
                  Bu varyant için birincil kod yap
                </label>
              </>
            )}

            {modal.kind === 'edit' && (
              <>
                <h2>Ürün Kartını Düzenle</h2>
                <div className="field">
                  <label>Ürün Adı</label>
                  <input value={modal.name} onChange={(e) => setModal({ ...modal, name: e.target.value })} required minLength={2} />
                </div>
                <div className="field">
                  <label>Model Kodu</label>
                  <input value={modal.model} onChange={(e) => setModal({ ...modal, model: e.target.value })} />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Marka</label>
                    <select value={modal.brandId} onChange={(e) => setModal({ ...modal, brandId: e.target.value })} required>
                      {brands.data?.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>Kategori</label>
                    <select value={modal.categoryId} onChange={(e) => setModal({ ...modal, categoryId: e.target.value })} required>
                      {cats.data?.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>Seri Takip Politikası</label>
                  <select value={modal.serialPolicy} onChange={(e) => setModal({ ...modal, serialPolicy: e.target.value })}>
                    {Object.entries(SERIAL_TR).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Açıklama</label>
                  <textarea rows={2} value={modal.description} onChange={(e) => setModal({ ...modal, description: e.target.value })} />
                </div>
                {p.needsEnrichment && (
                  <label className="check-inline">
                    <input
                      type="checkbox"
                      checked={modal.markComplete}
                      onChange={(e) => setModal({ ...modal, markComplete: e.target.checked })}
                    />
                    Eksik bilgiler tamamlandı olarak işaretle
                  </label>
                )}
              </>
            )}

            {modal.kind === 'archive' && (
              <>
                <h2>Ürünü Arşivle</h2>
                <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
                  Arşivlenen ürün tekrar aktif edilemez ve üzerinde düzenleme yapılamaz.
                </p>
                <div className="field">
                  <label>Arşivleme Gerekçesi</label>
                  <input
                    value={modal.reason}
                    onChange={(e) => setModal({ ...modal, reason: e.target.value })}
                    placeholder="Zorunlu gerekçe yazın…"
                    autoFocus
                    required
                    minLength={2}
                  />
                </div>
              </>
            )}

            <div className="modal-actions">
              <button type="button" onClick={() => setModal(null)}>
                Vazgeç
              </button>
              <button className={modal.kind === 'archive' ? 'danger' : 'primary'}>
                {modal.kind === 'archive' ? 'Arşivle' : 'Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
