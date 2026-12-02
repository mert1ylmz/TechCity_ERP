import { FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { useUiFeedback } from '../context/UiFeedbackContext';
import type { Brand } from '../types';

interface BrandFormState {
  id?: string;
  name: string;
  logoUrl: string;
  originCountry: string;
  warrantyMonths: string;
  serviceInfo: string;
  website: string;
  description: string;
  defaultAttributes: Record<string, string>;
  attrKey: string;
  attrVal: string;
}

const emptyForm = (): BrandFormState => ({
  name: '',
  logoUrl: '',
  originCountry: '',
  warrantyMonths: '',
  serviceInfo: '',
  website: '',
  description: '',
  defaultAttributes: {},
  attrKey: '',
  attrVal: '',
});

export function Brands({ me }: { me: Me }) {
  const qc = useQueryClient();
  const { confirm } = useUiFeedback();
  const canWrite = me.permissions.includes('catalog.write');
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState<BrandFormState | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal]);

  const q = useQuery({
    queryKey: ['brands'],
    queryFn: () => api<Brand[]>('/catalog/brands'),
  });

  const saveMut = useMutation({
    mutationFn: async (form: BrandFormState) => {
      const payload = {
        name: form.name.trim(),
        logoUrl: form.logoUrl.trim() || undefined,
        originCountry: form.originCountry.trim() || undefined,
        warrantyMonths: form.warrantyMonths.trim() ? Number(form.warrantyMonths) : undefined,
        serviceInfo: form.serviceInfo.trim() || undefined,
        website: form.website.trim() || undefined,
        description: form.description.trim() || undefined,
        defaultAttributes: form.defaultAttributes,
      };
      if (form.id) {
        return api<Brand>(`/catalog/brands/${form.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<Brand>('/catalog/brands', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (b) => {
      qc.invalidateQueries({ queryKey: ['brands'] });
      setModal(null);
      setErr('');
      setMsg(`"${b.name}" marka bilgileri kaydedildi. Yeni oluşturulacak ürün kartlarına otomatik uygulanacaktır.`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const applyMut = useMutation({
    mutationFn: (brand: Brand) =>
      api<{ updatedProducts: number }>(`/catalog/brands/${brand.id}/apply-to-products`, {
        method: 'POST',
      }),
    onSuccess: (res, brand) => {
      qc.invalidateQueries({ queryKey: ['products'] });
      setErr('');
      setMsg(`"${brand.name}" varsayılan özellikleri mevcut ${res.updatedProducts} ürün kartına uygulandı.`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const brands = (q.data ?? []).filter((b) => {
    const s = search.trim().toLowerCase();
    if (!s) return true;
    return (
      b.name.toLowerCase().includes(s) ||
      (b.originCountry ?? '').toLowerCase().includes(s) ||
      (b.serviceInfo ?? '').toLowerCase().includes(s)
    );
  });

  const openEdit = (b: Brand) => {
    setErr('');
    setModal({
      id: b.id,
      name: b.name,
      logoUrl: b.logoUrl ?? '',
      originCountry: b.originCountry ?? '',
      warrantyMonths: b.warrantyMonths != null ? String(b.warrantyMonths) : '',
      serviceInfo: b.serviceInfo ?? '',
      website: b.website ?? '',
      description: b.description ?? '',
      defaultAttributes: { ...(b.defaultAttributes ?? {}) },
      attrKey: '',
      attrVal: '',
    });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!modal || !modal.name.trim()) return;
    saveMut.mutate(modal);
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Marka Yönetimi</h1>
          <p className="page-subtitle">
            Markalara ait garanti, menşei, yetkili servis ve varsayılan ürün özelliklerini yönetin — yeni ürün kartlarına otomatik işlenir.
          </p>
        </div>
        {canWrite && (
          <button
            className="primary"
            onClick={() => {
              setErr('');
              setModal(emptyForm());
            }}
          >
            + Yeni Marka
          </button>
        )}
      </div>

      {msg && <div className="success">{msg}</div>}
      {err && <div className="error">{err}</div>}

      <div className="card" style={{ padding: '14px 16px' }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <input
            placeholder="Marka adı, menşei veya servis bilgisi ara…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 320, maxWidth: '100%' }}
          />
          {search.trim() && (
            <button type="button" className="sm" onClick={() => setSearch('')}>
              Temizle
            </button>
          )}
          <span className="muted" style={{ fontSize: 13 }}>
            Toplam <strong>{brands.length}</strong> marka
          </span>
        </div>
      </div>

      <div className="card flush">
        <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Marka</th>
              <th>Menşei &amp; Garanti</th>
              <th>Yetkili Servis / Açıklama</th>
              <th>Varsayılan Özellikler</th>
              <th>Ürün Sayısı</th>
              {canWrite && <th style={{ width: 210 }}>İşlemler</th>}
            </tr>
          </thead>
          <tbody>
            {brands.map((b) => (
              <tr key={b.id}>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {b.logoUrl && (
                      <img
                        src={b.logoUrl}
                        alt=""
                        style={{
                          width: 34,
                          height: 34,
                          objectFit: 'contain',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: '#fff',
                          padding: 2,
                        }}
                      />
                    )}
                    <div>
                      <div style={{ fontWeight: 600 }}>{b.name}</div>
                      {b.website && (
                        <a href={b.website} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
                          {b.website}
                        </a>
                      )}
                    </div>
                  </div>
                </td>
                <td>
                  <div style={{ fontSize: 13 }}>
                    {b.originCountry ? <div>Menşei: <strong>{b.originCountry}</strong></div> : <span className="muted">Menşei: —</span>}
                    {b.warrantyMonths != null ? (
                      <div>Garanti: <strong>{b.warrantyMonths} Ay</strong></div>
                    ) : (
                      <div className="muted">Garanti: —</div>
                    )}
                  </div>
                </td>
                <td style={{ maxWidth: 280 }}>
                  {b.serviceInfo && (
                    <div style={{ fontSize: 12.5, marginBottom: 4 }}>
                      <strong>Servis:</strong> {b.serviceInfo}
                    </div>
                  )}
                  {b.description && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      {b.description.slice(0, 100)}
                      {b.description.length > 100 ? '…' : ''}
                    </div>
                  )}
                  {!b.serviceInfo && !b.description && <span className="muted">—</span>}
                </td>
                <td>
                  {b.defaultAttributes && Object.keys(b.defaultAttributes).length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {Object.entries(b.defaultAttributes).map(([k, v]) => (
                        <span key={k} className="badge neutral" style={{ fontSize: 11 }}>
                          {k}: {v}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>
                  <span className="code-pill">{b._count?.products ?? 0}</span>
                </td>
                {canWrite && (
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="sm" onClick={() => openEdit(b)}>
                        Düzenle
                      </button>
                      {(b._count?.products ?? 0) > 0 && (
                        <button
                          type="button"
                          className="sm"
                          disabled={applyMut.isPending}
                          onClick={async () => {
                            const ok = await confirm({
                              title: 'Marka Varsayılanlarını Uygula',
                              message: `"${b.name}" marka varsayılanları mevcut ${b._count?.products} ürüne uygulansın mı?`,
                              confirmLabel: 'Uygula',
                            });
                            if (ok) {
                              applyMut.mutate(b);
                            }
                          }}
                        >
                          Ürünlere Uygula
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
            {q.isLoading && (
              <tr>
                <td colSpan={6} className="muted">
                  Markalar yükleniyor…
                </td>
              </tr>
            )}
            {!q.isLoading && brands.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  Kriterlere uygun marka bulunamadı.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </div>

      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <form className="modal" style={{ maxWidth: 640, width: '95%' }} onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
            <h2>{modal.id ? `Marka Düzenle: ${modal.name}` : 'Yeni Marka Tanımla'}</h2>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Buraya girilen marka özellikleri, bu marka seçilerek oluşturulan tüm yeni ürün kartlarına otomatik olarak eklenecektir.
            </p>
            <div className="row">
              <div className="field">
                <label>Marka Adı *</label>
                <input
                  required
                  value={modal.name}
                  onChange={(e) => setModal({ ...modal, name: e.target.value })}
                  placeholder="Örn. Samsung, Philips, Spigen"
                />
              </div>
              <div className="field">
                <label>Menşei</label>
                <input
                  value={modal.originCountry}
                  onChange={(e) => setModal({ ...modal, originCountry: e.target.value })}
                  placeholder="Örn. Güney Kore, Çin, Hollanda"
                />
              </div>
              <div className="field">
                <label>Varsayılan Garanti Süresi (Ay)</label>
                <input
                  type="number"
                  min={0}
                  value={modal.warrantyMonths}
                  onChange={(e) => setModal({ ...modal, warrantyMonths: e.target.value })}
                  placeholder="Örn. 24"
                />
              </div>
              <div className="field">
                <label>Resmi Web Sitesi</label>
                <input
                  value={modal.website}
                  onChange={(e) => setModal({ ...modal, website: e.target.value })}
                  placeholder="https://..."
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Yetkili Servis / Garanti Bilgisi</label>
                <input
                  value={modal.serviceInfo}
                  onChange={(e) => setModal({ ...modal, serviceInfo: e.target.value })}
                  placeholder="Örn. Philips Yetkili Servisi - Resmi Distribütör Garantili"
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Logo URL (Opsiyonel)</label>
                <input
                  value={modal.logoUrl}
                  onChange={(e) => setModal({ ...modal, logoUrl: e.target.value })}
                  placeholder="https://..."
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Marka Genel Açıklaması / Katalog Notu</label>
                <textarea
                  rows={3}
                  value={modal.description}
                  onChange={(e) => setModal({ ...modal, description: e.target.value })}
                  placeholder="Yeni açılan ürün kartlarının açıklamasına eklenecek genel marka bilgisi…"
                />
              </div>
            </div>

            <div style={{ marginTop: 8, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
              <label style={{ display: 'block', marginBottom: 6 }}>Markaya Özel Varsayılan Teknik Özellikler</label>
              {Object.keys(modal.defaultAttributes).length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {Object.entries(modal.defaultAttributes).map(([k, v]) => (
                    <span key={k} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <strong>{k}:</strong> {v}
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...modal.defaultAttributes };
                          delete next[k];
                          setModal({ ...modal, defaultAttributes: next });
                        }}
                        style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: 13 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                  value={modal.attrKey}
                  onChange={(e) => setModal({ ...modal, attrKey: e.target.value })}
                  placeholder="Özellik (ör. Garanti Tipi)"
                  style={{ width: 180 }}
                />
                <input
                  value={modal.attrVal}
                  onChange={(e) => setModal({ ...modal, attrVal: e.target.value })}
                  placeholder="Değer (ör. Resmi Distribütör)"
                  style={{ width: 200 }}
                />
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    if (!modal.attrKey.trim() || !modal.attrVal.trim()) return;
                    setModal({
                      ...modal,
                      attrKey: '',
                      attrVal: '',
                      defaultAttributes: {
                        ...modal.defaultAttributes,
                        [modal.attrKey.trim()]: modal.attrVal.trim(),
                      },
                    });
                  }}
                >
                  + Ekle
                </button>
              </div>
            </div>

            <div className="modal-actions">
              <button type="button" onClick={() => setModal(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={saveMut.isPending}>
                {saveMut.isPending ? 'Kaydediliyor…' : 'Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
