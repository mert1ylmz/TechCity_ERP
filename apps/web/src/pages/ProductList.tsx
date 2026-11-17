import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { Product, SERIAL_TR, STATUS_TR } from '../types';

export function ProductList({ me }: { me: Me }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [onlyEnrichment, setOnlyEnrichment] = useState(false);
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  const q = useQuery({
    queryKey: ['products', search, status, onlyEnrichment, page],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (status) params.set('status', status);
      if (onlyEnrichment) params.set('needsEnrichment', 'true');
      params.set('page', String(page));
      return api<{ items: Product[]; total: number; page: number; pageSize: number; needsEnrichmentCount: number }>(
        `/catalog/products?${params.toString()}`,
      );
    },
  });
  const canWrite = me.permissions.includes('catalog.write');
  const totalPages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Ürün Kataloğu</h1>
          <p className="page-subtitle">
            Katalog ürün tanımları, varyant SKU kodları ve doğrulanmış birincil barkodlar
            {q.data ? ` · Toplam ${q.data.total} kayıt` : ''}
          </p>
        </div>
        {canWrite && (
          <div style={{ display: 'flex', gap: 8 }}>
            <Link to="/excel-aktarim">
              <button type="button">Excel İçe Aktar</button>
            </Link>
            <button className="primary" onClick={() => setCreating(true)}>
              + Yeni Ürün Kartı
            </button>
          </div>
        )}
      </div>

      {q.data && q.data.needsEnrichmentCount > 0 && !onlyEnrichment && (
        <div className="info-banner">
          <span>
            <strong>Bilgi Tamamlanması Beklenen Kartlar:</strong> Excel içe aktarımından oluşturulmuş{' '}
            <strong>{q.data.needsEnrichmentCount}</strong> adet taslak ürün kartı marka/kategori onayı bekliyor.
          </span>
          <button
            className="sm"
            onClick={() => {
              setOnlyEnrichment(true);
              setPage(1);
            }}
          >
            Bekleyenleri Göster
          </button>
        </div>
      )}

      <div className="card" style={{ padding: '14px 16px' }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <input
            placeholder="Ürün adı, model, SKU, barkod veya mağaza kodu ara…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            style={{ width: 340, maxWidth: '100%' }}
          />
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            aria-label="Durum"
          >
            <option value="">Tüm durumlar</option>
            {Object.entries(STATUS_TR).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <label className="check-inline">
            <input
              type="checkbox"
              checked={onlyEnrichment}
              onChange={(e) => {
                setOnlyEnrichment(e.target.checked);
                setPage(1);
              }}
            />
            Sadece eksik bilgili taslaklar
          </label>
          <span className="spacer" />
          {(search || status || onlyEnrichment) && (
            <button
              onClick={() => {
                setSearch('');
                setStatus('');
                setOnlyEnrichment(false);
                setPage(1);
              }}
            >
              Filtreleri Temizle
            </button>
          )}
        </div>
      </div>

      {creating && <NewProduct onClose={() => setCreating(false)} />}

      <div className="card flush">
        <table>
          <thead>
            <tr>
              <th>Ürün Adı</th>
              <th>Marka</th>
              <th>Kategori</th>
              <th>Varyant</th>
              <th>Seri Takip Politikası</th>
              <th>Durum</th>
            </tr>
          </thead>
          <tbody>
            {q.data?.items.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/urunler/${p.id}`}>{p.name}</Link>
                  {p.model && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      {p.model}
                    </div>
                  )}
                </td>
                <td>{p.brand.name}</td>
                <td>{p.category.name}</td>
                <td>
                  <span className="code-pill">{p.variants.length}</span>
                </td>
                <td>{SERIAL_TR[p.serialPolicy]}</td>
                <td>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className={`badge ${p.status}`}>{STATUS_TR[p.status]}</span>
                    {p.needsEnrichment && <span className="badge DRAFT">Bilgi Tamamlanmalı</span>}
                  </div>
                </td>
              </tr>
            ))}
            {q.isLoading && (
              <tr>
                <td colSpan={6} className="muted">
                  Kayıtlar yükleniyor…
                </td>
              </tr>
            )}
            {q.data?.items.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  Eşleşen ürün kaydı bulunamadı.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {q.data && totalPages > 1 && (
          <div className="pagination">
            <span>
              Sayfa {q.data.page} / {totalPages} (Toplam {q.data.total})
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                ← Önceki
              </button>
              <button className="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Sonraki →
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function NewProduct({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const brands = useQuery({ queryKey: ['brands'], queryFn: () => api<{ id: string; name: string }[]>('/catalog/brands') });
  const cats = useQuery({ queryKey: ['cats'], queryFn: () => api<{ id: string; name: string }[]>('/catalog/categories') });
  const [f, setF] = useState({ name: '', model: '', description: '', brandId: '', categoryId: '', serialPolicy: 'REQUIRED' });
  const [error, setError] = useState('');
  const [quickKind, setQuickKind] = useState<'brands' | 'categories' | null>(null);
  const [quickName, setQuickName] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api<Product>('/catalog/products', {
        method: 'POST',
        body: JSON.stringify({ ...f, model: f.model || undefined, description: f.description || undefined }),
      }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['products'] });
      nav(`/urunler/${p.id}`);
    },
    onError: (e) => setError((e as Error).message),
  });

  const addQuick = async (e: FormEvent) => {
    e.preventDefault();
    if (!quickKind || !quickName.trim()) return;
    setError('');
    try {
      const created = await api<{ id: string }>(`/catalog/${quickKind}`, { method: 'POST', body: JSON.stringify({ name: quickName.trim() }) });
      await qc.invalidateQueries({ queryKey: [quickKind === 'brands' ? 'brands' : 'cats'] });
      setF((prev) => ({ ...prev, [quickKind === 'brands' ? 'brandId' : 'categoryId']: created.id }));
      setQuickKind(null);
      setQuickName('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    create.mutate();
  };

  return (
    <>
      <form className="card flush" onSubmit={submit}>
        <div className="card-header">
          <h2>Yeni Ürün Kartı (Taslak)</h2>
          <button type="button" className="sm" onClick={onClose}>
            Kapat
          </button>
        </div>
        <div style={{ padding: '18px 20px' }}>
          {error && <div className="error">{error}</div>}
          <div className="row">
            <div className="field">
              <label>Ürün Adı</label>
              <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} placeholder="Örn. iPhone 15" />
            </div>
            <div className="field">
              <label>Model Kodu</label>
              <input value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder="Örn. A3090" />
            </div>
            <div className="field">
              <label>
                Marka{' '}
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setQuickKind('brands');
                    setQuickName('');
                  }}
                >
                  (+ yeni marka)
                </a>
              </label>
              <select value={f.brandId} onChange={(e) => setF({ ...f, brandId: e.target.value })} required>
                <option value="">Seçiniz</option>
                {brands.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>
                Kategori{' '}
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setQuickKind('categories');
                    setQuickName('');
                  }}
                >
                  (+ yeni kategori)
                </a>
              </label>
              <select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })} required>
                <option value="">Seçiniz</option>
                {cats.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Seri Takip Politikası</label>
              <select value={f.serialPolicy} onChange={(e) => setF({ ...f, serialPolicy: e.target.value })}>
                {Object.entries(SERIAL_TR).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Açıklama (Opsiyonel)</label>
              <input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Kısa ürün notu…" />
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button className="primary" disabled={create.isPending}>
              Taslak Oluştur
            </button>
            <button type="button" onClick={onClose}>
              Vazgeç
            </button>
          </div>
        </div>
      </form>

      {quickKind && (
        <div className="modal-backdrop" onClick={() => setQuickKind(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={addQuick}>
            <h2>{quickKind === 'brands' ? 'Yeni Marka Tanımla' : 'Yeni Kategori Tanımla'}</h2>
            <div className="field">
              <label>{quickKind === 'brands' ? 'Marka Adı' : 'Kategori Adı'}</label>
              <input value={quickName} onChange={(e) => setQuickName(e.target.value)} autoFocus required minLength={2} />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setQuickKind(null)}>
                Vazgeç
              </button>
              <button className="primary">Kaydet</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
