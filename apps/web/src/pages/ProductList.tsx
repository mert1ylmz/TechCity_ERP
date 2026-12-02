import { FormEvent, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tokens } from '../api';
import type { Me } from '../App';
import { BulkActionBar } from '../components/BulkActionBar';
import { buildCategorySelectOptions, CategoryPath } from '../components/CategoryPath';
import { ImageLightbox } from '../components/ImageLightbox';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { SearchableCategorySelect } from '../components/SearchableCategorySelect';
import { UniversalScanModal } from '../components/UniversalScanModal';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { normalizeBarcode, Product, SERIAL_TR, STATUS_TR, SUPPLIER_CHANNEL_TR } from '../types';
import { useDebounce } from '../utils/useDebounce';

export function ProductList({ me }: { me: Me }) {
  const qc = useQueryClient();
  const { confirm } = useUiFeedback();
  const [toolsOpen, setToolsOpen] = useState(false);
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
  const [previewImage, setPreviewImage] = useState<{ src: string; alt?: string } | null>(null);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [bulkPrintLabels, setBulkPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [purgeMsg, setPurgeMsg] = useState('');
  const [hbMsg, setHbMsg] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);
  const [rescanBusy, setRescanBusy] = useState(false);
  const [rescanProgress, setRescanProgress] = useState<{
    done: number;
    total: number;
    updated: number;
    notFound: number;
  } | null>(null);
  const rescanPauseRef = useRef(false);

  interface RescanModalItem {
    id: string;
    name: string;
    brandName: string;
    sku: string;
    barcode: string;
    intelReviewPending?: boolean;
    selected: boolean;
    status: 'PENDING' | 'SCANNING' | 'UPDATED' | 'NOT_FOUND' | 'SKIPPED_HAS_IMAGE';
    source?: string;
    filledFields?: string[];
    imageUrl?: string;
  }
  const [rescanModal, setRescanModal] = useState<{
    phase: 'READY' | 'RUNNING' | 'DONE';
    items: RescanModalItem[];
    filter: 'ALL' | 'UPDATED' | 'NOT_FOUND';
  } | null>(null);

  const handleRescanMissingProducts = async () => {
    if (rescanBusy) return;
    setHbMsg('');
    try {
      const cand = await api<{
        total: number;
        ids: string[];
        items?: {
          id: string;
          name: string;
          brandName: string;
          sku: string;
          barcode: string;
          intelReviewPending?: boolean;
        }[];
      }>('/catalog/products/rescan-missing/candidates');
      if (cand.total === 0) {
        setHbMsg('✓ Katalogda gerçek ürün görseli eksik olan ürün kartı bulunamadı.');
        return;
      }
      const list = (cand.items ?? cand.ids.map((id) => ({ id, name: id, brandName: '', sku: '', barcode: '' }))).map(
        (it) => ({
          ...it,
          selected: true,
          status: 'PENDING' as const,
        }),
      );
      setRescanModal({ phase: 'READY', items: list, filter: 'ALL' });
    } catch (err) {
      setHbMsg(`✗ ${(err as Error).message}`);
    }
  };

  const startRescanFromModal = async (onlyPixa = false) => {
    if (!rescanModal || rescanBusy) return;
    const targetItems = rescanModal.items.filter((it) => it.selected);
    if (targetItems.length === 0) return;

    rescanPauseRef.current = false;
    setRescanBusy(true);
    setRescanModal((prev) => (prev ? { ...prev, phase: 'RUNNING', filter: 'ALL' } : null));

    const targetIds = targetItems.map((it) => it.id);
    const CHUNK = 5;
    let done = 0;
    let updated = 0;
    let notFound = 0;
    let skipped = 0;
    setRescanProgress({ done: 0, total: targetIds.length, updated: 0, notFound: 0 });

    try {
      for (let i = 0; i < targetIds.length; i += CHUNK) {
        if (rescanPauseRef.current) break;
        const slice = targetIds.slice(i, i + CHUNK);
        const sliceSet = new Set(slice);
        setRescanModal((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((it) => (sliceSet.has(it.id) ? { ...it, status: 'SCANNING' } : it)),
              }
            : null,
        );

        try {
          const res = await api<{
            processed: number;
            updated: number;
            skippedHasImage: number;
            notFound: number;
            details: {
              id: string;
              name: string;
              status: 'UPDATED' | 'NOT_FOUND' | 'SKIPPED_HAS_IMAGE';
              source?: string;
              filledFields?: string[];
              imageUrl?: string;
            }[];
          }>('/catalog/products/rescan-missing', {
            method: 'POST',
            body: JSON.stringify({ productIds: slice, onlyPixa }),
          });
          updated += res.updated;
          notFound += res.notFound;
          skipped += res.skippedHasImage;

          const detailById = new Map(res.details.map((d) => [d.id, d]));
          setRescanModal((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((it) => {
                    const d = detailById.get(it.id);
                    if (!d) return it;
                    return {
                      ...it,
                      status: d.status,
                      source: d.source,
                      filledFields: d.filledFields,
                      imageUrl: d.imageUrl,
                    };
                  }),
                }
              : null,
          );
        } catch {
          notFound += slice.length;
          setRescanModal((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((it) =>
                    sliceSet.has(it.id) ? { ...it, status: 'NOT_FOUND', source: 'İstek hatası' } : it,
                  ),
                }
              : null,
          );
        }

        done = Math.min(i + CHUNK, targetIds.length);
        setRescanProgress({ done, total: targetIds.length, updated, notFound });
      }

      qc.invalidateQueries({ queryKey: ['products'] });
      const pausedText = rescanPauseRef.current ? ' (duraklatıldı)' : '';
      setHbMsg(
        `✓ Eksik kart taraması tamamlandı${pausedText}: ${done}/${targetIds.length} görselsiz kart tarandı · ${updated} kart pazaryerlerinden güncellendi · ${notFound} kart bulunamadı${skipped > 0 ? ` · ${skipped} görselli kart atlandı` : ''}.`,
      );
      setRescanModal((prev) => (prev ? { ...prev, phase: 'DONE' } : null));
    } finally {
      setRescanBusy(false);
    }
  };

  const handleExportCatalog = async () => {
    if (exportingExcel) return;
    setExportingExcel(true);
    setHbMsg('');
    try {
      const token = tokens.access || localStorage.getItem('tc_access') || '';
      const qs = status ? `?status=${encodeURIComponent(status)}` : '';
      const resp = await fetch(`/api/catalog/export${qs}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error('Katalog Excel dışa aktarımı başarısız oldu');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `TechCity_Urun_Katalogu_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setHbMsg('✓ Ürün kataloğu tüm bilgileriyle Excel dosyası olarak indirildi.');
    } catch (err) {
      setHbMsg(`✗ ${(err as Error).message}`);
    } finally {
      setExportingExcel(false);
    }
  };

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
        summary?: {
          totalProducts: number;
          activeCount: number;
          draftCount: number;
          archivedCount: number;
          totalVariants: number;
        };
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

  const handlePurgeAll = async () => {
    setToolsOpen(false);
    const ok = await confirm({
      title: '⚠️ Tüm Ürün Kataloğunu ve Stokları Sil',
      message:
        'Veritabanındaki TÜM ürünler, varyantlar, barkodlar, alım partileri ve stok üniteleri kalıcı olarak silinecek ve seri numarası sayacı sıfırlanacaktır.\n\nBu işlem geri alınamaz. Devam etmek istiyor musunuz?',
      confirmLabel: 'Evet, Tümünü Sil',
      cancelLabel: 'Vazgeç',
      danger: true,
    });
    if (!ok) return;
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
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" onClick={handleExportCatalog} disabled={exportingExcel}>
            {exportingExcel ? '⏳ Hazırlanıyor…' : "📤 Kataloğu Excel'e Aktar"}
          </button>
          {canWrite && (
            <>
              <Link to="/excel-aktarim">
                <button type="button">📥 Excel İçe Aktar</button>
              </Link>
              <button className="primary" onClick={() => setCreating(true)}>
                + Yeni Ürün Kartı
              </button>
              <div className="action-dropdown">
              <button
                type="button"
                onClick={() => setToolsOpen((v) => !v)}
                disabled={syncHbCategories.isPending || assignHbCategories.isPending || purge.isPending}
              >
                {syncHbCategories.isPending || assignHbCategories.isPending || purge.isPending
                  ? '⏳ İşleniyor…'
                  : '⚙️ Katalog Araçları ▾'}
              </button>
              {toolsOpen && (
                <div className="action-dropdown-menu" onMouseLeave={() => setToolsOpen(false)}>
                  <button
                    type="button"
                    className="action-dropdown-item"
                    disabled={rescanBusy}
                    onClick={() => {
                      setToolsOpen(false);
                      handleRescanMissingProducts();
                    }}
                  >
                    🔄 Eksik/Görselsiz Kartları Pazaryerinden Tara
                  </button>
                  <button
                    type="button"
                    className="action-dropdown-item"
                    disabled={assignHbCategories.isPending}
                    onClick={() => {
                      setToolsOpen(false);
                      setHbMsg('');
                      assignHbCategories.mutate(false);
                    }}
                  >
                    🎯 Ürünlere HB Kategorisi Ata
                  </button>
                  <button
                    type="button"
                    className="action-dropdown-item"
                    disabled={syncHbCategories.isPending}
                    onClick={() => {
                      setToolsOpen(false);
                      setHbMsg('');
                      syncHbCategories.mutate();
                    }}
                  >
                    🌳 HB Kategori Ağacını Eşitle
                  </button>
                  <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
                  <button
                    type="button"
                    className="action-dropdown-item danger"
                    disabled={purge.isPending}
                    onClick={handlePurgeAll}
                  >
                    🗑️ Tüm Ürünleri Sil (Sıfırla)
                  </button>
                </div>
              )}
            </div>
            </>
          )}
        </div>
      </div>

      {q.data?.summary && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <button
            type="button"
            className={`sm ${status === '' ? 'primary' : ''}`}
            onClick={() => {
              setStatus('');
              setPage(1);
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}
          >
            <span>Toplam Ürün:</span>
            <strong>{q.data.summary.totalProducts}</strong>
          </button>
          <button
            type="button"
            className={`sm ${status === 'ACTIVE' ? 'primary' : ''}`}
            onClick={() => {
              setStatus(status === 'ACTIVE' ? '' : 'ACTIVE');
              setPage(1);
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}
          >
            <span>Aktif:</span>
            <strong>{q.data.summary.activeCount}</strong>
          </button>
          <button
            type="button"
            className={`sm ${status === 'DRAFT' ? 'primary' : ''}`}
            onClick={() => {
              setStatus(status === 'DRAFT' ? '' : 'DRAFT');
              setPage(1);
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}
          >
            <span>Taslak:</span>
            <strong>{q.data.summary.draftCount}</strong>
          </button>
          {q.data.summary.archivedCount > 0 && (
            <button
              type="button"
              className={`sm ${status === 'ARCHIVED' ? 'primary' : ''}`}
              onClick={() => {
                setStatus(status === 'ARCHIVED' ? '' : 'ARCHIVED');
                setPage(1);
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}
            >
              <span>Arşiv:</span>
              <strong>{q.data.summary.archivedCount}</strong>
            </button>
          )}
          <span
            className="badge"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', fontSize: 13 }}
          >
            <span>Toplam Varyant (SKU):</span>
            <strong>{q.data.summary.totalVariants}</strong>
          </span>
        </div>
      )}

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

      {rescanBusy && rescanProgress && (
        <div className="info-banner" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <span>
            ⏳ <strong>Eksik / Görselsiz Kartlar Taranıyor:</strong> {rescanProgress.done} / {rescanProgress.total} ·{' '}
            <strong>{rescanProgress.updated}</strong> güncellendi · {rescanProgress.notFound} bulunamadı (görselli kartlara dokunulmaz)
          </span>
          <button
            type="button"
            className="sm"
            onClick={() => {
              rescanPauseRef.current = true;
            }}
          >
            Duraklat
          </button>
        </div>
      )}

      {q.data && (q.data.intelReviewPendingCount ?? 0) > 0 && !onlyIntelReview && (
        <div className="warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
          <span>
            <strong>⚠ Katalog Zekası Kontrolü Bekleyen Kartlar:</strong> Pazaryerlerinde bulunamadığı için Türkçe Katalog Zekası ile doldurulmuş{' '}
            <strong>{q.data.intelReviewPendingCount}</strong> adet ürün kartı kontrol &amp; onay bekliyor (işlemeye devam edilebilir).
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {canWrite && (
              <button
                type="button"
                className="sm primary"
                disabled={rescanBusy}
                onClick={handleRescanMissingProducts}
              >
                🔄 Görselsiz Kartları Pazaryerinden Tara
              </button>
            )}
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
        </div>
      )}

      {onlyIntelReview && (
        <div className="info-banner" style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span>Yalnızca <strong>Türkçe Katalog Zekası onayı bekleyen</strong> ürünler listeleniyor.</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {canWrite && (
              <button
                type="button"
                className="sm primary"
                disabled={rescanBusy}
                onClick={handleRescanMissingProducts}
              >
                🔄 Görselsiz Kartları Pazaryerinden Tara
              </button>
            )}
            <button className="sm" onClick={() => { setOnlyIntelReview(false); setPage(1); }}>
              Filtreyi Kaldır
            </button>
          </div>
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
        <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th style={{ width: 36 }}>
                <input
                  type="checkbox"
                  aria-label="Sayfadaki tüm ürünleri seç"
                  checked={(q.data?.items?.length ?? 0) > 0 && selectedProductIds.length === (q.data?.items?.length ?? 0)}
                  onChange={() => {
                    const allIds = (q.data?.items ?? []).map((x) => x.id);
                    setSelectedProductIds((prev) => (prev.length === allIds.length ? [] : allIds));
                  }}
                />
              </th>
              <th>Ürün Adı &amp; Kategori</th>
              <th>Barkod / Mağaza Kodu</th>
              <th className="col-hide-tablet">Marka / Model</th>
              <th className="col-hide-tablet">Varyant</th>
              <th>Stok Durumu</th>
              <th className="col-hide-tablet">Seri Takip</th>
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
                      <input
                        type="checkbox"
                        aria-label={`Ürünü seç: ${p.name}`}
                        checked={selectedProductIds.includes(p.id)}
                        onChange={() =>
                          setSelectedProductIds((prev) =>
                            prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id],
                          )
                        }
                      />
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {p.imageUrl && (
                          <img
                            src={p.imageUrl}
                            alt={p.name}
                            title="Görseli büyütmek için tıklayın"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setPreviewImage({
                                src: p.imageUrl!,
                                alt: isCollapsedGroup ? p.equivalenceGroupSummary!.canonicalName : p.name,
                              });
                            }}
                            style={{
                              width: 34,
                              height: 34,
                              objectFit: 'contain',
                              borderRadius: 4,
                              border: '1px solid var(--border)',
                              flexShrink: 0,
                              background: '#fff',
                              cursor: 'zoom-in',
                            }}
                          />
                        )}
                        <div>
                          <Link to={`/urunler/${p.id}`} style={{ fontWeight: 500 }}>
                            {isCollapsedGroup ? p.equivalenceGroupSummary!.canonicalName : p.name}
                          </Link>
                          <div className="mobile-row-meta">
                            {p.brand.name}{p.model ? ` · ${p.model}` : ''} · {p.variants.length} varyant
                          </div>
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
                          {(() => {
                            const channels = new Set<string>();
                            for (const v of p.variants) {
                              if (v.sourceChannel && v.sourceChannel !== 'OTHER') channels.add(v.sourceChannel);
                              for (const b of v.barcodes) {
                                if (b.supplierChannel && b.supplierChannel !== 'OTHER') channels.add(b.supplierChannel);
                              }
                            }
                            const mUrl = (p as { marketplaceUrl?: string | null }).marketplaceUrl;
                            if (channels.size === 0 && mUrl) {
                              const u = mUrl.toLowerCase();
                              if (u.includes('trendyol.com')) channels.add('TRENDYOL');
                              else if (u.includes('hepsiburada.com')) channels.add('HEPSIBURADA');
                              else if (u.includes('n11.com')) channels.add('N11');
                              else if (u.includes('amazon.')) channels.add('AMAZON');
                              else if (u.includes('pazarama.com')) channels.add('PAZARAMA');
                              else if (u.includes('ciceksepeti.com')) channels.add('CICEKSEPETI');
                              else if (u.includes('idefix.com')) channels.add('IDEFIX');
                            }
                            if (channels.size === 0) return null;
                            return (
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                                {[...channels].map((ch) => (
                                  <span
                                    key={ch}
                                    className="badge"
                                    style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', fontSize: 11, fontWeight: 700 }}
                                  >
                                    🛒 {SUPPLIER_CHANNEL_TR[ch] ?? ch}
                                  </span>
                                ))}
                              </div>
                            );
                          })()}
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
                  <td className="col-hide-tablet">
                    <div>{p.brand.name}</div>
                    {p.model && <div className="muted" style={{ fontSize: 12 }}>{p.model}</div>}
                  </td>
                  <td className="col-hide-tablet">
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
                  <td className="col-hide-tablet">{SERIAL_TR[p.serialPolicy]}</td>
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
                      {p.pixaReviewPending && (
                        <span className="badge" style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b' }}>
                          ⚠ Pixa Kataloğundan Çekildi
                        </span>
                      )}
                      {(p.intakeSummary?.extraCount ?? 0) > 0 && (
                        <span className="badge DRAFT" style={{ background: '#eff6ff', color: '#1d4ed8' }}>
                          Manuel olarak eklendi ({p.intakeSummary!.extraCount})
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
                <td colSpan={8} className="muted">
                  Kayıtlar yükleniyor…
                </td>
              </tr>
            )}
            {q.data?.items.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  Eşleşen ürün kaydı bulunamadı.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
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

      <BulkActionBar
        selectedCount={selectedProductIds.length}
        entityLabel="ürün"
        onClear={() => setSelectedProductIds([])}
      >
        <button
          type="button"
          className="sm primary"
          onClick={() => {
            const chosen = (q.data?.items ?? [])
              .filter((p) => selectedProductIds.includes(p.id))
              .map((p): PrintableLabel => {
                const v = p.variants[0];
                const primaryBc =
                  v?.barcodes.find((b) => b.isPrimary)?.code ??
                  v?.barcodes[0]?.code ??
                  v?.sku ??
                  p.id.slice(0, 10);
                return {
                  unitId: p.id,
                  erpSerial: primaryBc,
                  barcodeCode: primaryBc,
                  productName: p.name,
                  altCode: p.equivalenceGroupSummary?.altCode ?? undefined,
                };
              });
            if (chosen.length > 0) setBulkPrintLabels(chosen);
          }}
        >
          🏷️ Seçilenlere Barkod Yazdır ({selectedProductIds.length})
        </button>
      </BulkActionBar>

      {bulkPrintLabels && (
        <LabelPrintModal labels={bulkPrintLabels} onClose={() => setBulkPrintLabels(null)} />
      )}

      {rescanModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!rescanBusy) {
              setRescanModal(null);
              setRescanProgress(null);
            }
          }}
        >
          <div
            className="modal"
            style={{ maxWidth: 880, width: '95vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <h2 style={{ margin: 0 }}>
                {rescanModal.phase === 'READY'
                  ? `Taranacak Görselsiz Ürünler (${rescanModal.items.length})`
                  : rescanModal.phase === 'RUNNING'
                    ? 'Pazaryeri Taraması Sürüyor…'
                    : 'Tarama Tamamlandı'}
              </h2>
              {!rescanBusy && (
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setRescanModal(null);
                    setRescanProgress(null);
                  }}
                >
                  ✕ Kapat
                </button>
              )}
            </div>

            <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
              Hazırda gerçek ürün görseli bulunan kartlar bu listede yer almaz ve tarama sırasında kesinlikle güncellenmez.
              Tarama sırası: <strong>Pazaryerleri → Dahili Pixa Kataloğu → İnternet</strong>.
            </p>

            {rescanModal.phase !== 'READY' && rescanProgress && (
              <div className="info-banner" style={{ marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span>
                  İlerleme: <strong>{rescanProgress.done} / {rescanProgress.total}</strong> ·{' '}
                  <strong style={{ color: '#15803d' }}>✓ {rescanProgress.updated} güncellendi</strong> ·{' '}
                  <span>— {rescanProgress.notFound} bulunamadı</span>
                </span>
                {rescanModal.phase === 'RUNNING' && (
                  <button
                    type="button"
                    className="sm"
                    onClick={() => {
                      rescanPauseRef.current = true;
                    }}
                  >
                    Duraklat
                  </button>
                )}
              </div>
            )}

            {(() => {
              const selectedCount = rescanModal.items.filter((it) => it.selected).length;
              const updatedCount = rescanModal.items.filter((it) => it.status === 'UPDATED').length;
              const notFoundCount = rescanModal.items.filter((it) => it.status === 'NOT_FOUND').length;
              const visibleItems = rescanModal.items.filter((it) => {
                if (rescanModal.phase !== 'READY' && !it.selected) return false;
                if (rescanModal.filter === 'UPDATED') return it.status === 'UPDATED';
                if (rescanModal.filter === 'NOT_FOUND') return it.status === 'NOT_FOUND';
                return true;
              });

              return (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                    {rescanModal.phase === 'READY' ? (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <button
                          type="button"
                          className="sm"
                          onClick={() =>
                            setRescanModal((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    items: prev.items.map((it) => ({
                                      ...it,
                                      selected: selectedCount < prev.items.length,
                                    })),
                                  }
                                : null,
                            )
                          }
                        >
                          {selectedCount < rescanModal.items.length ? 'Tümünü Seç' : 'Tümünün Seçimini Kaldır'}
                        </button>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {selectedCount} / {rescanModal.items.length} ürün tarama için seçili
                        </span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className={`sm ${rescanModal.filter === 'ALL' ? 'primary' : ''}`}
                          onClick={() => setRescanModal((prev) => (prev ? { ...prev, filter: 'ALL' } : null))}
                        >
                          Tümü ({selectedCount})
                        </button>
                        <button
                          type="button"
                          className={`sm ${rescanModal.filter === 'UPDATED' ? 'primary' : ''}`}
                          onClick={() => setRescanModal((prev) => (prev ? { ...prev, filter: 'UPDATED' } : null))}
                        >
                          ✓ Bulunanlar ({updatedCount})
                        </button>
                        <button
                          type="button"
                          className={`sm ${rescanModal.filter === 'NOT_FOUND' ? 'primary' : ''}`}
                          onClick={() => setRescanModal((prev) => (prev ? { ...prev, filter: 'NOT_FOUND' } : null))}
                        >
                          — Bulunamayanlar ({notFoundCount})
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ overflowY: 'auto', flex: 1, border: '1px solid var(--border)', borderRadius: 8 }}>
                    <table>
                      <thead>
                        <tr>
                          {rescanModal.phase === 'READY' && <th style={{ width: 36 }}>Seç</th>}
                          <th>Ürün</th>
                          <th>SKU / Barkod</th>
                          <th>Durum</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleItems.map((it) => (
                          <tr key={it.id}>
                            {rescanModal.phase === 'READY' && (
                              <td>
                                <input
                                  type="checkbox"
                                  checked={it.selected}
                                  onChange={(e) =>
                                    setRescanModal((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            items: prev.items.map((x) =>
                                              x.id === it.id ? { ...x, selected: e.target.checked } : x,
                                            ),
                                          }
                                        : null,
                                    )
                                  }
                                />
                              </td>
                            )}
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                {it.imageUrl && (
                                  <img
                                    src={it.imageUrl}
                                    alt=""
                                    style={{ width: 32, height: 32, objectFit: 'contain', borderRadius: 4, border: '1px solid var(--border)' }}
                                  />
                                )}
                                <div>
                                  <div style={{ fontWeight: 500 }}>{it.name}</div>
                                  {it.brandName && (
                                    <div className="muted" style={{ fontSize: 12 }}>
                                      {it.brandName}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td style={{ fontSize: 12 }}>
                              <div>{it.sku || '—'}</div>
                              {it.barcode && <div className="muted">{it.barcode}</div>}
                            </td>
                            <td style={{ fontSize: 12 }}>
                              {it.status === 'PENDING' && <span className="badge DRAFT">Bekliyor</span>}
                              {it.status === 'SCANNING' && <span className="badge DRAFT">🔄 Taranıyor…</span>}
                              {it.status === 'UPDATED' && (
                                <div>
                                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <span className="badge ACTIVE">✓ Güncellendi</span>
                                    {it.source?.includes('Pixa Dahili Kataloğu') && (
                                      <span
                                        className="badge"
                                        style={{
                                          background: '#fef3c7',
                                          color: '#92400e',
                                          border: '1px solid #f59e0b',
                                          fontSize: 10.5,
                                        }}
                                      >
                                        ⚠ Pixa kataloğundan çekildi
                                      </span>
                                    )}
                                  </div>
                                  {it.source && (
                                    <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                                      {it.source}
                                      {it.filledFields?.length ? ` · ${it.filledFields.join(', ')}` : ''}
                                    </div>
                                  )}
                                </div>
                              )}
                              {it.status === 'NOT_FOUND' && (
                                <span className="badge PASSIVE">— Bulunamadı</span>
                              )}
                              {it.status === 'SKIPPED_HAS_IMAGE' && (
                                <span className="badge ACTIVE">Atlandı (Görseli Var)</span>
                              )}
                            </td>
                          </tr>
                        ))}
                        {visibleItems.length === 0 && (
                          <tr>
                            <td colSpan={4} className="muted">
                              Bu filtrede ürün yok.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                    {rescanModal.phase === 'READY' && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setRescanModal(null);
                            setRescanProgress(null);
                          }}
                        >
                          Vazgeç
                        </button>
                        <button
                          type="button"
                          disabled={selectedCount === 0}
                          onClick={() => startRescanFromModal(true)}
                          title="Pazaryerleri veya internete çıkmadan yalnızca dahili Pixa deposunda kesin barkod/SKU araması yapar"
                        >
                          🗄️ Sadece Pixa Deposunda Ara ({selectedCount})
                        </button>
                        <button
                          type="button"
                          className="primary"
                          disabled={selectedCount === 0}
                          onClick={() => startRescanFromModal(false)}
                        >
                          🔄 Seçilenleri Taramayı Başlat ({selectedCount})
                        </button>
                      </>
                    )}
                    {rescanModal.phase === 'DONE' && (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          setRescanModal(null);
                          setRescanProgress(null);
                        }}
                      >
                        Tamam
                      </button>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
      {previewImage && (
        <ImageLightbox
          src={previewImage.src}
          alt={previewImage.alt}
          onClose={() => setPreviewImage(null)}
        />
      )}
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
    initialVatRate: 20,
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
          initialVatRate: f.initialVatRate,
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
    const isAsinCode = (s: string) => /^B[0-9][A-Z0-9]{8}$/i.test(s);
    const asinFromData = isAsinCode(normDataBarcode)
      ? normDataBarcode
      : isAsinCode(normFallback)
        ? normFallback
        : data.hbSku && isAsinCode(data.hbSku)
          ? data.hbSku
          : '';
    const eanDataBarcode = isAsinCode(normDataBarcode) ? '' : normDataBarcode;
    const eanFallback = isAsinCode(normFallback) ? '' : normFallback;

    const resolvedBarcode =
      (sameExceptLeadingZero ? eanFallback : eanDataBarcode || eanFallback) || normalizeBarcode(f.initialBarcode);
    // Amazon ASIN (B0...) veya satış yeri stok kodu varsa SKU alanına yazılır; yoksa EAN barkodu doğrudan yazılır
    const resolvedSellerSku = asinFromData
      ? f.initialSku || asinFromData
      : data.matchedVia === 'SELLER_CODE' && data.hbSku
        ? f.initialSku || data.hbSku
        : f.initialSku || resolvedBarcode;
    const catText = (data.categoryPath ?? []).join(' ').toLocaleLowerCase('tr-TR');
    const nameText = (data.name ?? '').toLocaleLowerCase('tr-TR');
    const combinedVatText = `${catText} ${nameText}`.trim();
    let inferredVat: number | undefined;
    if (
      /(?:e-?kitap|e-?book|sesli\s*kitap|dijital\s*kitap|kitap\s*basım|poşetli\s*yayın|kitaplık|kitap\s*ayracı|kitap\s*okuma\s*lambası|kitap\s*standı|kitap\s*kılıfı)/i.test(
        combinedVatText,
      )
    ) {
      inferredVat = 20;
    } else if (/(?:e-?dergi|e-?gazete|dijital\s*dergi|dijital\s*gazete)/i.test(combinedVatText)) {
      inferredVat = 1;
    } else if (
      /(?:boyama\s*defteri|boyama\s*kitabı|yaprak\s*test|kırtasiye|defter|tükenmez\s*kalem|kurşun\s*kalem|dolma\s*kalem)/i.test(
        combinedVatText,
      ) ||
      /(?:giyim|tekstil|ayakkabı|çanta|tişört|pantolon|elbise|mont|ceket|gömlek)/i.test(catText)
    ) {
      inferredVat = 10;
    } else if (
      /(?:^|[\s›>/])(?:kitap|kitaplar|dergi|gazete|roman|hikaye|öykü|şiir|ansiklopedi|sözlük|test\s*kitabı|ders\s*kitabı|çocuk\s*kitabı)(?:$|[\s›>/])/i.test(
        combinedVatText,
      ) ||
      catText.includes('kitap')
    ) {
      inferredVat = 0;
    }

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
      initialVatRate: inferredVat !== undefined ? inferredVat : prev.initialVatRate,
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
                        ? 'Harici Kaynak (Türkçeye Çevrildi)'
                        : lookupMeta.confidence === 'MEDIUM'
                          ? 'Orta Güven'
                          : 'Bulunamadı'}
                </span>
                {lookupMeta.isForeignSource && (
                  <span style={{ color: 'var(--warn)' }}>
                    Bu bilgi yabancı kaynaktan (Amazon Global/EU vb.) çekildi ve otomatik olarak Türkçeye çevrildi; kontrol etmeniz önerilir.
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
              <input className="mono" value={f.initialSku} onChange={(e) => setF({ ...f, initialSku: e.target.value })} placeholder="Boşsa barkod yazılır" />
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
              <SearchableCategorySelect
                categories={cats.data ?? []}
                value={f.categoryId}
                onChange={(categoryId) => setF({ ...f, categoryId })}
                inlineLabel="Seçiniz"
              />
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
              <label>KDV Oranı (%)</label>
              <select
                value={f.initialVatRate}
                onChange={(e) => setF({ ...f, initialVatRate: Number(e.target.value) })}
              >
                <option value={20}>%20 (Genel)</option>
                <option value={10}>%10</option>
                <option value={1}>%1</option>
                <option value={0}>%0 (KDV Muaf / Kitap vb.)</option>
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
