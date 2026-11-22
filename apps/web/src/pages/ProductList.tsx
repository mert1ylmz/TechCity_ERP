import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { buildCategorySelectOptions, CategoryPath } from '../components/CategoryPath';
import { UniversalScanModal } from '../components/UniversalScanModal';
import { normalizeBarcode, Product, SERIAL_TR, STATUS_TR, SUPPLIER_CHANNEL_TR } from '../types';
import { useDebounce } from '../utils/useDebounce';

export function ProductList({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [onlyEnrichment, setOnlyEnrichment] = useState(false);
  const [onlyIntelReview, setOnlyIntelReview] = useState(false);
  const [sortOption, setSortOption] = useState('createdAt:desc');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [groupByEquivalence, setGroupByEquivalence] = useState(false);
  const [scanAltCode, setScanAltCode] = useState<string | null>(null);
  const [purgeMsg, setPurgeMsg] = useState('');
  const [hbMsg, setHbMsg] = useState('');

  const debouncedSearch = useDebounce(search, 350);

  const cats = useQuery({
    queryKey: ['cats'],
    queryFn: () => api<{ id: string; name: string; parentId?: string | null }[]>('/catalog/categories'),
  });
  const catOptions = buildCategorySelectOptions(cats.data ?? []);

  const syncHbCategories = useMutation({
    mutationFn: () =>
      api<{ message: string; totalFromHb: number; newCreated: number; totalDbCategories: number }>(
        '/catalog/categories/sync-hb',
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['cats'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      setHbMsg(res.message);
    },
    onError: (err) => {
      setHbMsg(`Hata: ${(err as Error).message}`);
    },
  });

  const assignHbCategories = useMutation({
    mutationFn: (force?: boolean) =>
      api<{ message: string; assignedCount: number; alreadyAssignedCount: number }>(
        '/catalog/categories/assign-to-products',
        { method: 'POST', body: JSON.stringify({ force: Boolean(force) }) },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['cats'] });
      setHbMsg(res.message);
    },
    onError: (err) => {
      setHbMsg(`Hata: ${(err as Error).message}`);
    },
  });

  const q = useQuery({
    queryKey: ['products', debouncedSearch, status, categoryId, onlyEnrichment, onlyIntelReview, sortOption, page],
    queryFn: () => {
      const params = new URLSearchParams();
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (status) params.set('status', status);
      if (categoryId) params.set('categoryId', categoryId);
      if (onlyEnrichment) params.set('needsEnrichment', 'true');
      if (onlyIntelReview) params.set('intelReviewPending', 'true');
      const [sortBy, sortDir] = sortOption.split(':');
      if (sortBy) params.set('sortBy', sortBy);
      if (sortDir) params.set('sortDir', sortDir);
      params.set('page', String(page));
      return api<{
        items: Product[];
        total: number;
        page: number;
        pageSize: number;
        needsEnrichmentCount: number;
        intelReviewPendingCount?: number;
      }>(
        `/catalog/products?${params.toString()}`,
      );
    },
  });
  const canWrite = me.permissions.includes('catalog.write');
  const totalPages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  const purge = useMutation({
    mutationFn: () =>
      api<{ deletedProducts: number; deletedUnits: number; deletedBatches: number }>('/catalog/products/purge-all', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['purchase-batches'] });
      qc.invalidateQueries({ queryKey: ['units'] });
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
      qc.invalidateQueries({ queryKey: ['qc-tasks'] });
      qc.invalidateQueries({ queryKey: ['service-tickets'] });
      setPage(1);
      setPurgeMsg(
        `Veritabanı temizlendi: ${res.deletedProducts} ürün, ${res.deletedUnits} ünite ve ${res.deletedBatches} alım partisi silindi.`,
      );
    },
  });

  const handlePurgeAll = () => {
    if (
      !window.confirm(
        'DİKKAT: Veritabanındaki TÜM ürünler, varyantlar, barkodlar, alım partileri ve stok üniteleri kalıcı olarak silinecek ve seri numarası sayacı sıfırlanacak. Devam etmek istiyor musunuz?',
      )
    ) {
      return;
    }
    setPurgeMsg('');
    purge.mutate();
  };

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
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => {
                setHbMsg('');
                syncHbCategories.mutate();
              }}
              disabled={syncHbCategories.isPending}
              title="Hepsiburada API'sinden kategori ağacını çeker ve sisteme eşitler"
              style={{ background: 'linear-gradient(135deg, #ff6000 0%, #e05300 100%)', color: '#fff', border: 'none' }}
            >
              {syncHbCategories.isPending ? '⏳ HB Ağacı Eşitleniyor…' : '🌳 HB Kategori Ağacını Eşitle'}
            </button>
            <button
              type="button"
              onClick={() => {
                setHbMsg('');
                assignHbCategories.mutate(false);
              }}
              disabled={assignHbCategories.isPending}
              title="Sistemdeki ürünlere Hepsiburada kategori ağacından yaprak kategorileri otomatik atar"
              style={{ background: '#2563eb', color: '#fff', border: 'none' }}
            >
              {assignHbCategories.isPending ? '⏳ Kategoriler Atanıyor…' : '🎯 Ürünlere HB Kategorisi Ata'}
            </button>
            <button
              type="button"
              onClick={handlePurgeAll}
              disabled={purge.isPending}
              style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
              title="Test ve geliştirme sürecinde tüm ürünleri veritabanından siler"
            >
              {purge.isPending ? 'Siliniyor…' : 'Tüm Ürünleri Sil'}
            </button>
            <Link to="/excel-aktarim">
              <button type="button">Excel İçe Aktar</button>
            </Link>
            <button className="primary" onClick={() => setCreating(true)}>
              + Yeni Ürün Kartı
            </button>
          </div>
        )}
      </div>

      {hbMsg && (
        <div
          className={hbMsg.startsWith('Hata') ? 'error' : 'success'}
          style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
        >
          <span>{hbMsg}</span>
          <button className="sm" onClick={() => setHbMsg('')} style={{ background: 'transparent', border: 'none' }}>
            ✕
          </button>
        </div>
      )}

      {purgeMsg && <div className="success">{purgeMsg}</div>}
      {purge.error && <div className="error">{(purge.error as Error).message}</div>}

      {q.data && (q.data.intelReviewPendingCount ?? 0) > 0 && !onlyIntelReview && (
        <div className="warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <span>
            <strong>⚠ Katalog Zekası Kontrolü Bekleyen Kartlar:</strong> Pazaryerlerinde bulunamadığı için Türkçe Katalog Zekası ile doldurulmuş{' '}
            <strong>{q.data.intelReviewPendingCount}</strong> adet ürün kartı kontrol &amp; onay bekliyor (işlemeye devam edilebilir).
          </span>
          <button
            className="sm"
            onClick={() => {
              setOnlyIntelReview(true);
              setPage(1);
            }}
          >
            Kontrol Bekleyenleri Göster
          </button>
        </div>
      )}

      {onlyIntelReview && (
        <div className="info-banner" style={{ marginBottom: 12 }}>
          <span>Yalnızca <strong>Türkçe Katalog Zekası onayı bekleyen</strong> ürünler listeleniyor.</span>
          <button className="sm" onClick={() => { setOnlyIntelReview(false); setPage(1); }}>
            Filtreyi Kaldır
          </button>
        </div>
      )}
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
            placeholder="Ürün adı, model, SKU, barkod veya TCH-ALT-... ara…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            style={{ width: 340, maxWidth: '100%' }}
          />
          <select
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
            aria-label="Kategori"
            style={{ maxWidth: 260 }}
          >
            <option value="">Tüm kategoriler</option>
            {catOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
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
          <select
            value={sortOption}
            onChange={(e) => {
              setSortOption(e.target.value);
              setPage(1);
            }}
            aria-label="Sıralama Ölçütü"
          >
            <option value="createdAt:desc">Sırala: En Yeniler</option>
            <option value="updatedAt:desc">Sırala: Son Güncellenenler</option>
            <option value="name:asc">Sırala: Ürün Adı (A → Z)</option>
            <option value="name:desc">Sırala: Ürün Adı (Z → A)</option>
            <option value="brand:asc">Sırala: Marka (A → Z)</option>
            <option value="category:asc">Sırala: Kategori (A → Z)</option>
            <option value="status:asc">Sırala: Durum</option>
            <option value="needsEnrichment:desc">Sırala: Eksik Bilgili Taslaklar Önce</option>
            <option value="intelReviewPending:desc">Sırala: Zeka Onayı Bekleyenler Önce</option>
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
          <label className="check-inline">
            <input
              type="checkbox"
              checked={groupByEquivalence}
              onChange={(e) => setGroupByEquivalence(e.target.checked)}
            />
            Çatı gruplarını tek satırda göster
          </label>
          <span className="spacer" />
          {(search || status || categoryId || onlyEnrichment) && (
            <button
              onClick={() => {
                setSearch('');
                setStatus('');
                setCategoryId('');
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
      {scanAltCode !== null && <UniversalScanModal initialCode={scanAltCode} onClose={() => setScanAltCode(null)} />}

      <div className="card flush">
        <table>
          <thead>
            <tr>
              <th>Ürün Adı &amp; Kategori</th>
              <th>Barkod / Mağaza Kodu</th>
              <th>Marka / Model</th>
              <th>Varyant</th>
              <th>Stok Durumu</th>
              <th>Seri Takip</th>
              <th>Durum</th>
            </tr>
          </thead>
          <tbody>
            {(() => {
              const rawList = q.data?.items ?? [];
              const seenGroups = new Set<string>();
              const displayList: Product[] = [];
              const groupedSiblings = new Map<string, Product[]>();
              for (const item of rawList) {
                const gid = item.equivalenceGroupSummary?.id;
                if (gid) {
                  const arr = groupedSiblings.get(gid) ?? [];
                  arr.push(item);
                  groupedSiblings.set(gid, arr);
                }
                if (groupByEquivalence && gid) {
                  if (seenGroups.has(gid)) continue;
                  seenGroups.add(gid);
                }
                displayList.push(item);
              }
              return displayList.map((p) => {
                const gid = p.equivalenceGroupSummary?.id;
                const siblingsInPage = gid ? groupedSiblings.get(gid) ?? [p] : [p];
                const isCollapsedGroup = Boolean(groupByEquivalence && p.equivalenceGroupSummary);
                const phys = isCollapsedGroup ? p.equivalenceGroupSummary!.totalPhysical : p.stock?.physical ?? 0;
                const exp = p.stock?.expected ?? 0;
                const sellable = isCollapsedGroup ? p.equivalenceGroupSummary!.totalSellable : p.stock?.sellable ?? 0;
                const allBarcodes = (isCollapsedGroup ? siblingsInPage.flatMap((sp) => sp.variants) : p.variants)
                  .flatMap((v) => v.barcodes)
                  .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));

                return (
                  <tr key={p.id}>
                    <td>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {p.imageUrl && (
                          <img
                            src={p.imageUrl}
                            alt=""
                            style={{ width: 34, height: 34, objectFit: 'contain', borderRadius: 4, border: '1px solid var(--border)', flexShrink: 0, background: '#fff' }}
                          />
                        )}
                        <div>
                          <Link to={`/urunler/${p.id}`} style={{ fontWeight: 500 }}>
                            {isCollapsedGroup ? p.equivalenceGroupSummary!.canonicalName : p.name}
                          </Link>
                          <CategoryPath categoryPath={p.categoryPath} category={p.category} style={{ marginTop: 2 }} />
                          {p.equivalenceGroupSummary && (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setScanAltCode(p.equivalenceGroupSummary!.altCode)}
                                title="Alternatif kod grubunu 3 seviyeli tarama penceresinde incele"
                                style={{
                                  background: '#eef2ff',
                                  borderColor: '#818cf8',
                                  color: '#3730a3',
                                  fontWeight: 700,
                                  fontSize: 11.5,
                                  padding: '2px 7px',
                                }}
                              >
                                🔗 {p.equivalenceGroupSummary.altCode} ({p.equivalenceGroupSummary.memberCount} kaynak ·{' '}
                                {p.equivalenceGroupSummary.isOutOfStock
                                  ? 'Stok: 0 · Kalıcı Aktif'
                                  : `Grup: ${p.equivalenceGroupSummary.totalPhysical} depoda / ${p.equivalenceGroupSummary.totalSellable} rafta`}
                                )
                              </button>
                              <Link
                                to={`/alternatif-kodlar?code=${encodeURIComponent(p.equivalenceGroupSummary.altCode)}`}
                                style={{ fontSize: 11.5 }}
                              >
                                Grubu Yönet
                              </Link>
                            </div>
                          )}
                          {isCollapsedGroup && siblingsInPage.length > 1 && (
                            <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                              Birleşen Kartlar:{' '}
                              {siblingsInPage.map((sp, i) => (
                                <span key={sp.id}>
                                  {i > 0 && ' · '}
                                  <Link to={`/urunler/${sp.id}`}>
                                    {sp.variants[0]?.sourceChannel
                                      ? `${SUPPLIER_CHANNEL_TR[sp.variants[0].sourceChannel!] ?? sp.variants[0].sourceChannel}: `
                                      : ''}
                                    {sp.variants[0]?.barcodes[0]?.code ?? sp.name}
                                  </Link>
                                </span>
                              ))}
                            </div>
                          )}
                          {p.tags && p.tags.length > 0 && (
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                              {p.tags.map((t) => (
                                <span key={t} className="badge neutral" style={{ fontSize: 11, padding: '1px 6px' }}>
                                  #{t}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                  <td>
                    {allBarcodes.length === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {allBarcodes.slice(0, 2).map((b) => (
                          <span key={b.id} className="code-pill" style={{ width: 'fit-content' }}>
                            {b.code}
                          </span>
                        ))}
                        {allBarcodes.length > 2 && (
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            +{allBarcodes.length - 2} kod daha
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td>
                    <div>{p.brand.name}</div>
                    {p.model && <div className="muted" style={{ fontSize: 12 }}>{p.model}</div>}
                  </td>
                  <td>
                    <span className="code-pill">{p.variants.length}</span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontWeight: 600, color: phys > 0 ? 'var(--ok)' : 'var(--text-secondary)' }}>
                        {phys} Depoda {sellable > 0 ? `(${sellable} Satılabilir)` : ''}
                      </span>
                      {exp > 0 ? (
                        <span className="badge DRAFT" style={{ width: 'fit-content', fontSize: 11.5, padding: '1px 6px' }}>
                          +{exp} Beklenen (Parti)
                        </span>
                      ) : (
                        phys === 0 && <span className="muted" style={{ fontSize: 11.5 }}>Stok yok</span>
                      )}
                    </div>
                  </td>
                  <td>{SERIAL_TR[p.serialPolicy]}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flexDirection: 'column' }}>
                      <span className={`badge ${p.status}`}>{STATUS_TR[p.status]}</span>
                      {p.status === 'ARCHIVED' && p.archiveReason && (
                        <span className="muted" style={{ fontSize: 11, fontStyle: 'italic', maxWidth: 140 }}>
                          {p.archiveReason}
                        </span>
                      )}
                      {p.needsEnrichment && <span className="badge DRAFT">Bilgi Tamamlanmalı</span>}
                      {p.intelReviewPending && (
                        <span className="badge" style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b' }}>
                          ⚠ Zeka Onayı Bekliyor
                        </span>
                      )}
                      {(p.intakeSummary?.extraCount ?? 0) > 0 && (
                        <span className="badge DRAFT" style={{ background: '#fef3c7', color: '#92400e' }}>
                          Fazlalık (+{p.intakeSummary!.extraCount})
                        </span>
                      )}
                      {(p.intakeSummary?.substituteCount ?? 0) > 0 && (
                        <span className="badge DRAFT" style={{ background: '#dbeafe', color: '#1e40af' }}>
                          İkame ({p.intakeSummary!.substituteCount})
                        </span>
                      )}
                      {(p.intakeSummary?.shortageCount ?? 0) > 0 && (
                        <span className="badge DRAFT" style={{ background: '#fee2e2', color: '#991b1b' }}>
                          Eksik / Alınamadı ({p.intakeSummary!.shortageCount})
                        </span>
                      )}
                      {p.intakeSummary?.needsProductCard && (
                        <span className="badge DRAFT" style={{ background: '#ede9fe', color: '#5b21b6' }}>
                          İkame Kart Bekliyor
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            });
            })()}
            {q.isLoading && (
              <tr>
                <td colSpan={7} className="muted">
                  Kayıtlar yükleniyor…
                </td>
              </tr>
            )}
            {q.data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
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
  const cats = useQuery({ queryKey: ['cats'], queryFn: () => api<{ id: string; name: string; parentId?: string | null }[]>('/catalog/categories') });
  const [f, setF] = useState({
    name: '',
    model: '',
    description: '',
    imageUrl: '',
    images: [] as string[],
    sourceUrl: '',
    brandId: '',
    categoryId: '',
    serialPolicy: 'REQUIRED',
    initialSku: '',
    initialBarcode: '',
    initialStatus: 'DRAFT' as 'DRAFT' | 'ACTIVE',
    initialAttributes: {} as Record<string, string>,
    createPurchaseBatch: true,
    initialQty: 1,
  });
  const [attrKey, setAttrKey] = useState('');
  const [attrVal, setAttrVal] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [linkInput, setLinkInput] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkHint, setLinkHint] = useState('');
  const [lookupMeta, setLookupMeta] = useState<{
    confidence?: string;
    isForeignSource?: boolean;
    steps?: string[];
    conflict?: {
      reason: string;
      eanTitle?: string;
      eanSource?: string;
      hbTitle?: string;
      hbSource?: string;
      hbBarcode?: string;
    };
    existingMatch?: {
      productId: string;
      productName: string;
      productStatus: string;
      variantId: string;
      sku: string;
      matchedCode: string;
      physicalStock: number;
    } | null;
  } | null>(null);
  const [stockBusy, setStockBusy] = useState(false);
  const [error, setError] = useState('');
  const [quickKind, setQuickKind] = useState<'brands' | 'categories' | null>(null);
  const [quickName, setQuickName] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api<Product>('/catalog/products', {
        method: 'POST',
        body: JSON.stringify({
          ...f,
          model: f.model || undefined,
          description: f.description || undefined,
          imageUrl: f.imageUrl || undefined,
          images: f.images.length ? f.images : undefined,
          sourceUrl: f.sourceUrl || undefined,
          initialSku: f.initialSku || undefined,
          initialBarcode: f.initialBarcode || undefined,
          initialStatus: f.initialStatus,
          initialAttributes: Object.keys(f.initialAttributes).length ? f.initialAttributes : undefined,
          createPurchaseBatch: f.createPurchaseBatch,
          initialQty: f.createPurchaseBatch ? f.initialQty : undefined,
        }),
      }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['purchase-batches'] });
      qc.invalidateQueries({ queryKey: ['receiving-batches'] });
      nav(`/urunler/${p.id}`);
    },
    onError: (e) => setError((e as Error).message),
  });

  const applyFetchedMetadata = async (
    data: {
      name?: string;
      model?: string;
      description?: string;
      barcode?: string;
      imageUrl?: string;
      images?: string[];
      brandName?: string;
      categoryPath?: string[];
      attributes?: Record<string, string>;
      sourceUrl?: string;
      source?: string;
      matchedVia?: 'BARCODE' | 'SELLER_CODE';
      hbSku?: string;
    },
    fallbackBarcode?: string,
    fallbackUrl?: string,
  ) => {
    let brandId = f.brandId;
    if (data.brandName) {
      const ensured = await api<{ id: string }>('/catalog/brands/ensure', {
        method: 'POST',
        body: JSON.stringify({ name: data.brandName }),
      });
      await qc.invalidateQueries({ queryKey: ['brands'] });
      brandId = ensured.id;
    }

    let categoryId = f.categoryId;
    if (data.categoryPath && data.categoryPath.length > 0) {
      const ensured = await api<{ id: string | null }>('/catalog/categories/ensure-path', {
        method: 'POST',
        body: JSON.stringify({ segments: data.categoryPath }),
      });
      if (ensured.id) {
        await qc.invalidateQueries({ queryKey: ['cats'] });
        categoryId = ensured.id;
      }
    }

    const normDataBarcode = data.barcode ? normalizeBarcode(data.barcode) : '';
    const normFallback = fallbackBarcode ? normalizeBarcode(fallbackBarcode) : '';
    const sameExceptLeadingZero =
      normDataBarcode &&
      normFallback &&
      normDataBarcode.replace(/^0+/, '') === normFallback.replace(/^0+/, '');
    const resolvedBarcode =
      (sameExceptLeadingZero ? normFallback : normDataBarcode || normFallback) || normalizeBarcode(f.initialBarcode);
    // Barkoddan bulunduysa satış yeri stok koduna gerek yok; satış yeri stok kodundan bulunduysa barkod araştırması için kodu sakla
    const resolvedSellerSku =
      data.matchedVia === 'SELLER_CODE' && data.hbSku ? f.initialSku || data.hbSku : f.initialSku;
    setF((prev) => ({
      ...prev,
      name: data.name || prev.name,
      model: data.model || prev.model,
      description: data.description || prev.description,
      imageUrl: data.imageUrl || prev.imageUrl,
      images: data.images?.length ? data.images : prev.images,
      sourceUrl: data.sourceUrl || fallbackUrl || prev.sourceUrl,
      initialBarcode: resolvedBarcode,
      initialSku: resolvedSellerSku,
      initialAttributes: data.attributes ? { ...prev.initialAttributes, ...data.attributes } : prev.initialAttributes,
      brandId,
      categoryId,
    }));
    setLinkHint(
      `Bilgiler çekildi${data.source ? ` (${data.source})` : ''}${data.categoryPath?.length ? ` · Kategori: ${data.categoryPath.join(' › ')}` : ''}. Kontrol edip Taslak Oluştur diyebilirsiniz.`,
    );
  };

  const handleLookupCode = async () => {
    if (!codeInput.trim()) return;
    setLinkBusy(true);
    setError('');
    setLinkHint('');
    setLookupMeta(null);
    try {
      const data = await api<{
        found: boolean;
        existingMatch?: {
          productId: string;
          productName: string;
          productStatus: string;
          variantId: string;
          sku: string;
          matchedCode: string;
          physicalStock: number;
        } | null;
        source: string;
        confidence?: string;
        matchedVia?: 'BARCODE' | 'SELLER_CODE';
        hbSku?: string;
        isForeignSource?: boolean;
        steps?: string[];
        conflict?: {
          reason: string;
          eanTitle?: string;
          eanSource?: string;
          hbTitle?: string;
          hbSource?: string;
          hbBarcode?: string;
        };
        name?: string;
        description?: string;
        barcode?: string;
        imageUrl?: string;
        images?: string[];
        brandName?: string;
        categoryPath?: string[];
        sourceUrl?: string;
      }>('/catalog/products/lookup-code', {
        method: 'POST',
        body: JSON.stringify({ code: codeInput.trim() }),
      });

      setLookupMeta({
        existingMatch: data.existingMatch,
        confidence: data.confidence,
        isForeignSource: data.isForeignSource,
        steps: data.steps,
        conflict: data.conflict,
      });

      if (!data.found) {
        setF((prev) => ({ ...prev, initialBarcode: codeInput.trim() }));
        setError('Hiçbir kaynaktan ürün detayı getirilemedi; aşağıdan manuel giriş yapabilir veya pazaryeri ürün linkini yapıştırabilirsiniz.');
        return;
      }

      await applyFetchedMetadata(data, codeInput.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLinkBusy(false);
    }
  };

  const handleAddStockToExisting = async () => {
    const match = lookupMeta?.existingMatch;
    if (!match) return;
    setStockBusy(true);
    setError('');
    try {
      const res = await api<{ batch?: { id: string } }>('/catalog/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          createBatch: true,
          rows: [
            {
              name: match.productName,
              code: match.matchedCode,
              codeType: /^\d{8,14}$/.test(match.matchedCode) ? 'EAN' : 'INTERNAL',
              qty: 1,
              action: 'USE_EXISTING',
              targetVariantId: match.variantId,
            },
          ],
        }),
      });
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['workflow-batches'] });
      nav(res.batch?.id ? `/alim-partileri/${res.batch.id}` : '/alim-partileri');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStockBusy(false);
    }
  };

  const handleFetchFromLink = async () => {
    if (!linkInput.trim()) return;
    setLinkBusy(true);
    setError('');
    setLinkHint('');
    try {
      const data = await api<{
        name?: string;
        description?: string;
        barcode?: string;
        imageUrl?: string;
        images?: string[];
        brandName?: string;
        categoryPath?: string[];
        sourceUrl?: string;
        source?: string;
      }>('/catalog/products/fetch-from-url', {
        method: 'POST',
        body: JSON.stringify({ url: linkInput.trim() }),
      });

      await applyFetchedMetadata(data, undefined, linkInput.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLinkBusy(false);
    }
  };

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
          <h2>Yeni Ürün Kartı ({f.initialStatus === 'ACTIVE' ? 'Direkt Aktif' : 'Taslak'})</h2>
          <button type="button" className="sm" onClick={onClose}>
            Kapat
          </button>
        </div>
        <div style={{ padding: '18px 20px' }}>
          {error && <div className="error">{error}</div>}
          {linkHint && <div className="success">{linkHint}</div>}

          {lookupMeta?.existingMatch && (
            <div style={{ marginBottom: 12, padding: '12px 14px', borderRadius: 6, border: '1px solid var(--warn-border)', background: 'var(--warn-bg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <strong>Bu kod sistemde zaten kayıtlı:</strong> {lookupMeta.existingMatch.productName}{' '}
                <span className="mono" style={{ fontSize: 12 }}>({lookupMeta.existingMatch.sku})</span> · Fiziksel Stok:{' '}
                <strong>{lookupMeta.existingMatch.physicalStock}</strong>
                <div className="muted" style={{ fontSize: 12 }}>
                  Yeni kart açmak yerine mevcut karta stok ekleyebilirsiniz.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="sm" onClick={() => nav(`/urunler/${lookupMeta.existingMatch!.productId}`)}>
                  Mevcut Karta Git
                </button>
                <button type="button" className="sm primary" onClick={handleAddStockToExisting} disabled={stockBusy}>
                  {stockBusy ? 'Ekleniyor…' : 'Mevcut Karta Stok Ekle (+1)'}
                </button>
              </div>
            </div>
          )}

          {lookupMeta && (lookupMeta.isForeignSource || lookupMeta.conflict || lookupMeta.steps?.length) && (
            <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface-subtle)', fontSize: 12.5 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: lookupMeta.steps?.length ? 6 : 0 }}>
                <span className={`badge ${lookupMeta.confidence === 'HIGH' ? 'ACTIVE' : 'DRAFT'}`}>
                  {lookupMeta.confidence === 'HIGH'
                    ? 'Yüksek Güven (Doğrulandı)'
                    : lookupMeta.confidence === 'CONFLICT'
                      ? 'Kod Çakışması (EAN ≠ HB)!'
                      : lookupMeta.confidence === 'LOW'
                        ? 'Yabancı Kaynak (İngilizce)'
                        : lookupMeta.confidence === 'MEDIUM'
                          ? 'Orta Güven'
                          : 'Bulunamadı'}
                </span>
                {lookupMeta.isForeignSource && (
                  <span style={{ color: 'var(--warn)' }}>
                    Bu bilgi global İngilizce veritabanından geldi; ürün adını/kategorisini Türkçeleştirmeniz önerilir.
                  </span>
                )}
                {lookupMeta.conflict && (
                  <span style={{ color: 'var(--danger)' }}>{lookupMeta.conflict.reason}</span>
                )}
              </div>
              {lookupMeta.steps && lookupMeta.steps.length > 0 && (
                <div className="muted" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {lookupMeta.steps.map((s, i) => (
                    <div key={i}>{s}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ marginBottom: 14, padding: '12px 14px', background: 'var(--surface-subtle)', border: '1px solid var(--border)', borderRadius: 6, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <label style={{ marginBottom: 4 }}>Barkod veya HB Kodu ile Hızlı Getir (EAN / HBCV…)</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleLookupCode();
                    }
                  }}
                  placeholder="Barkod (ör. 8801643993542) veya HB Kodu (ör. HBCV000047WC98) girin…"
                  style={{ flex: 1 }}
                />
                <button type="button" className="primary" onClick={handleLookupCode} disabled={linkBusy || !codeInput.trim()}>
                  {linkBusy ? 'Aranıyor…' : 'Kodu Sorgula'}
                </button>
              </div>
            </div>
            <div>
              <label style={{ marginBottom: 4 }}>veya Pazaryeri Ürün Linkinden Otomatik Doldur (Hepsiburada / Trendyol / Amazon)</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {f.imageUrl && (
                  <img src={f.imageUrl} alt="" loading="lazy" decoding="async" style={{ width: 38, height: 38, objectFit: 'contain', borderRadius: 4, border: '1px solid var(--border)', background: '#fff' }} />
                )}
                <input
                  type="url"
                  value={linkInput}
                  onChange={(e) => setLinkInput(e.target.value)}
                  placeholder="https://www.hepsiburada.com/... ürün linkini yapıştırın"
                  style={{ flex: 1 }}
                />
                <button type="button" onClick={handleFetchFromLink} disabled={linkBusy || !linkInput.trim()}>
                  {linkBusy ? 'Çekiliyor…' : 'Linkten Bilgileri Çek'}
                </button>
              </div>
            </div>
          </div>
          <div className="row">
            <div className="field">
              <label>Ürün Adı</label>
              <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} placeholder="Örn. iPhone 15" />
            </div>
            <div className="field">
              <label>Barkod / Mağaza Kodu (Opsiyonel)</label>
              <input className="mono" value={f.initialBarcode} onChange={(e) => setF({ ...f, initialBarcode: e.target.value })} placeholder="Örn. 0195949035944" />
            </div>
            <div className="field">
              <label>Stok Kodu / SKU (Opsiyonel)</label>
              <input className="mono" value={f.initialSku} onChange={(e) => setF({ ...f, initialSku: e.target.value })} placeholder="Boşsa otomatik üretilir" />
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
                {buildCategorySelectOptions(cats.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Seri Takip Politikası</label>
              <div style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
                <span className="badge ACTIVE">Zorunlu Seri Takipli</span>
              </div>
            </div>
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <label>Açıklama (Opsiyonel)</label>
              <textarea
                rows={4}
                value={f.description}
                onChange={(e) => setF({ ...f, description: e.target.value })}
                placeholder="Ürün açıklaması, öne çıkan özellikler…"
              />
            </div>
            <div className="field">
              <label>Kayıt Tipi</label>
              <select
                value={f.initialStatus}
                onChange={(e) => setF({ ...f, initialStatus: e.target.value as 'DRAFT' | 'ACTIVE' })}
              >
                <option value="DRAFT">Taslak Olarak Kaydet (Sonradan Onaylanır)</option>
                <option value="ACTIVE">Direkt Aktif Ürün Olarak Ekle (Stoka Hazır)</option>
              </select>
            </div>
            <div className="field">
              <label>İç Kabul / Alım Partisi</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36, flexWrap: 'wrap' }}>
                <label className="check-inline" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={f.createPurchaseBatch}
                    onChange={(e) => setF({ ...f, createPurchaseBatch: e.target.checked })}
                  />
                  <span>İç Kabul İçin Alım Partisi Aç</span>
                </label>
                {f.createPurchaseBatch && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="muted" style={{ fontSize: 12.5 }}>Adet:</span>
                    <input
                      type="number"
                      min={1}
                      value={f.initialQty}
                      onChange={(e) => setF({ ...f, initialQty: Math.max(1, Number(e.target.value) || 1) })}
                      placeholder="Adet"
                      style={{ width: 90 }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
          <div style={{ marginTop: 10, marginBottom: 14, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
            <label style={{ display: 'block', marginBottom: 6 }}>Tanımlayıcı Özellikler (Renk, Cins, Bağlantı Tipi, Güç vb.)</label>
            {Object.keys(f.initialAttributes).length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {Object.entries(f.initialAttributes).map(([k, v]) => (
                  <span key={k} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <strong>{k}:</strong> {v}
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...f.initialAttributes };
                        delete next[k];
                        setF({ ...f, initialAttributes: next });
                      }}
                      style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: 13, lineHeight: 1 }}
                      title="Kaldır"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                value={attrKey}
                onChange={(e) => setAttrKey(e.target.value)}
                placeholder="Özellik (ör. Renk, Cins, Güç)"
                style={{ width: 180 }}
              />
              <input
                value={attrVal}
                onChange={(e) => setAttrVal(e.target.value)}
                placeholder="Değer (ör. Siyah, Type-C, 25W)"
                style={{ width: 200 }}
              />
              <button
                type="button"
                className="sm"
                onClick={() => {
                  if (!attrKey.trim() || !attrVal.trim()) return;
                  setF({
                    ...f,
                    initialAttributes: { ...f.initialAttributes, [attrKey.trim()]: attrVal.trim() },
                  });
                  setAttrKey('');
                  setAttrVal('');
                }}
              >
                + Özellik Ekle
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button className="primary" disabled={create.isPending}>
              {f.initialStatus === 'ACTIVE' ? 'Direkt Aktif Ürün Ekle' : 'Taslak Oluştur'}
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
