import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { InteractivePartSchema } from '../components/InteractivePartSchema';
import type { Me } from '../App';
import { buildCategorySelectOptions, formatCategorySegments, resolveCategoryPath } from '../components/CategoryPath';
import { ImageLightbox } from '../components/ImageLightbox';
import { Modal } from '../components/Modal';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { DescriptionEditor, RichDescription } from '../components/RichDescription';
import { SearchableCategorySelect } from '../components/SearchableCategorySelect';
import { SendToMarketplaceModal } from '../components/SendToMarketplaceModal';
import { UniversalScanModal } from '../components/UniversalScanModal';
import { useTabItem } from '../context/TabContext';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { BARCODE_TYPE_TR, Product, SERIAL_TR, STATUS_TR, SUPPLIER_CHANNEL_TR, Variant } from '../types';

function guessCodeType(raw: string): string {
  const c = raw.replace(/\s+/g, '').toUpperCase();
  if (/^B0[A-Z0-9]{8}$/.test(c)) return 'AMAZON_ASIN';
  if (/^X00[A-Z0-9]{7}$/.test(c)) return 'AMAZON_FNSKU';
  if (/^(HBCV|HBV0)[A-Z0-9]+$/.test(c)) return 'HB_SKU';
  if (/^\d+$/.test(c)) return 'EAN';
  return 'INTERNAL';
}

function formatDate(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatCurrency(val?: number | string | null): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = Number(val);
  if (!Number.isFinite(num)) return '—';
  return new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(num);
}

export function ProductDetail({ me }: { me: Me }) {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { confirm, prompt, toast } = useUiFeedback();
  const { setTitle, setDirty } = useTabItem();
  const [error, setError] = useState<{ message: string; problems?: string[] } | null>(null);
  const [warning, setWarning] = useState('');
  const [success, setSuccess] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [scanCodeModal, setScanCodeModal] = useState<string | null>(null);
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [showEqLinkModal, setShowEqLinkModal] = useState(false);
  const [cardInfoModal, setCardInfoModal] = useState<'alt' | 'urgent' | null>(null);
  const [urgentNoteDraft, setUrgentNoteDraft] = useState('');
  const [showTechSchema, setShowTechSchema] = useState(false);
  const [eqLinkTab, setEqLinkTab] = useState<'existing' | 'new'>('existing');
  const [eqSearch, setEqSearch] = useState('');
  const [eqCanonicalName, setEqCanonicalName] = useState('');
  const [eqSelectedPartnerIds, setEqSelectedPartnerIds] = useState<string[]>([]);
  const [showMarketplaceModal, setShowMarketplaceModal] = useState(false);
  const [modal, setModal] = useState<
    | {
        kind: 'variant';
        sku: string;
        sku2: string;
        supplierCode: string;
        name: string;
        listPrice: string;
        salePrice: string;
        vatRate: number;
      }
    | {
        kind: 'editVariant';
        variantId: string;
        sku: string;
        sku2: string;
        supplierCode: string;
        name: string;
        listPrice: string;
        salePrice: string;
        vatRate: number;
        autoSyncSalePrice: boolean;
      }
    | { kind: 'barcode'; variantId: string; sku: string; code: string; codeType: string; isPrimary: boolean }
    | { kind: 'editBarcode'; barcodeId: string; sku: string; code: string; codeType: string; isPrimary: boolean }
    | { kind: 'archive'; reason: string }
    | {
        kind: 'edit';
        name: string;
        model: string;
        description: string;
        imageUrl: string;
        sourceUrl: string;
        tags: string;
        brandId: string;
        categoryId: string;
        serialPolicy: string;
        status: string;
        markComplete: boolean;
      }
    | null
  >(null);

  const key = ['product', id];
  const q = useQuery({ queryKey: key, queryFn: () => api<Product>(`/catalog/products/${id}`) });

  useEffect(() => {
    const p = q.data;
    if (!p) return;
    const primaryBarcode = p.variants?.[0]?.barcodes?.find((b) => b.isPrimary)?.code ?? p.variants?.[0]?.barcodes?.[0]?.code;
    const sku = p.variants?.[0]?.sku;
    const label = primaryBarcode || sku || p.name.slice(0, 24);
    setTitle(`Ürün · ${label}`);
  }, [q.data, setTitle]);

  useEffect(() => {
    setDirty(modal !== null);
    return () => setDirty(false);
  }, [modal, setDirty]);
  const brands = useQuery({ queryKey: ['brands'], queryFn: () => api<{ id: string; name: string }[]>('/catalog/brands') });
  const cats = useQuery({ queryKey: ['cats'], queryFn: () => api<{ id: string; name: string; parentId?: string | null }[]>('/catalog/categories') });
  const existingGroupsQ = useQuery({
    queryKey: ['equivalence-groups-picker', eqSearch],
    queryFn: () => api<{ id: string; altCode: string; canonicalName: string; memberCount: number; totalPhysical: number }[]>(`/catalog/equivalence${eqSearch.trim() ? `?search=${encodeURIComponent(eqSearch.trim())}` : ''}`),
    enabled: showEqLinkModal && eqLinkTab === 'existing',
  });
  const partnerProductsQ = useQuery({
    queryKey: ['products-eq-picker', eqSearch],
    queryFn: () => api<{ items: Product[] }>(`/catalog/products?page=1${eqSearch.trim() ? `&search=${encodeURIComponent(eqSearch.trim())}` : ''}`),
    enabled: showEqLinkModal && eqLinkTab === 'new',
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['products'] });
    qc.invalidateQueries({ queryKey: ['urgent-clearance-alerts'] });
    qc.invalidateQueries({ queryKey: ['equivalence-groups'] });
    qc.invalidateQueries({ queryKey: ['equivalence-detail'] });
  };
  const can = (p: string) => me.permissions.includes(p);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    setWarning('');
    setSuccess('');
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
  const [previewImage, setPreviewImage] = useState<{ src: string; alt?: string } | null>(null);

  if (!q.data) return <div className="muted">Ürün kartı yükleniyor…</div>;
  const p = q.data;
  const editable = p.status !== 'ARCHIVED';

  const openEditModal = () =>
    setModal({
      kind: 'edit',
      name: p.name,
      model: p.model ?? '',
      description: p.description ?? '',
      imageUrl: p.imageUrl ?? '',
      sourceUrl: p.sourceUrl ?? '',
      tags: p.tags?.join(', ') ?? '',
      brandId: p.brand.id,
      categoryId: p.category.id,
      serialPolicy: p.serialPolicy,
      status: p.status,
      markComplete: true,
    });

  const openEditVariantModal = (v: Variant) => {
    const lp = v.listPrice ? String(v.listPrice) : '';
    const sp = v.salePrice ? String(v.salePrice) : '';
    setModal({
      kind: 'editVariant',
      variantId: v.id,
      sku: v.sku,
      sku2: v.sku2 ?? '',
      supplierCode: v.supplierCode ?? '',
      name: v.name,
      listPrice: lp,
      salePrice: sp,
      vatRate: v.vatRate ?? 20,
      autoSyncSalePrice: !sp || (Boolean(lp) && Number(lp) === Number(sp)),
    });
  };

  const submitModal = async (e: FormEvent) => {
    e.preventDefault();
    if (!modal) return;

    if (modal.kind === 'variant') {
      const ok = await run(() =>
        api(`/catalog/products/${id}/variants`, {
          method: 'POST',
          body: JSON.stringify({
            sku: modal.sku,
            sku2: modal.sku2.trim() || undefined,
            supplierCode: modal.supplierCode.trim() || undefined,
            name: modal.name,
            listPrice: modal.listPrice ? Number(modal.listPrice) : undefined,
            salePrice: modal.salePrice ? Number(modal.salePrice) : undefined,
            vatRate: modal.vatRate,
          }),
        }),
      );
      if (ok) {
        setSuccess('Yeni varyant başarıyla eklendi.');
        setModal(null);
      }
    } else if (modal.kind === 'editVariant') {
      const ok = await run(() =>
        api(`/catalog/variants/${modal.variantId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            sku: modal.sku,
            sku2: modal.sku2.trim() || null,
            supplierCode: modal.supplierCode.trim() || null,
            name: modal.name,
            listPrice: modal.listPrice ? Number(modal.listPrice) : null,
            salePrice: modal.salePrice ? Number(modal.salePrice) : modal.listPrice ? Number(modal.listPrice) : null,
            vatRate: modal.vatRate,
          }),
        }),
      );
      if (ok) {
        setSuccess('Varyant ve fiyat bilgileri başarıyla güncellendi.');
        setModal(null);
      }
    } else if (modal.kind === 'barcode') {
      const r = await run(() =>
        api<{ warning?: string }>(`/catalog/variants/${modal.variantId}/barcodes`, {
          method: 'POST',
          body: JSON.stringify({ code: modal.code, codeType: modal.codeType, isPrimary: modal.isPrimary }),
        }),
      );
      if (r) {
        if (r.warning) setWarning(r.warning);
        else setSuccess('Barkod başarıyla eklendi.');
        setModal(null);
      }
    } else if (modal.kind === 'editBarcode') {
      const r = await run(() =>
        api<{ warning?: string }>(`/catalog/barcodes/${modal.barcodeId}`, {
          method: 'PATCH',
          body: JSON.stringify({ code: modal.code, codeType: modal.codeType, isPrimary: modal.isPrimary }),
        }),
      );
      if (r) {
        if (r.warning) setWarning(r.warning);
        else setSuccess('Barkod güncellendi.');
        setModal(null);
      }
    } else if (modal.kind === 'archive') {
      await setStatus.mutateAsync({ status: 'ARCHIVED', reason: modal.reason });
      setSuccess('Ürün başarıyla arşivlendi.');
      setModal(null);
    } else if (modal.kind === 'edit') {
      const tagList = modal.tags
        .split(/[,#]/)
        .map((t) => t.trim())
        .filter(Boolean);

      const ok = await run(() =>
        api(`/catalog/products/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            version: p.version,
            name: modal.name,
            model: modal.model || undefined,
            description: modal.description || undefined,
            imageUrl: modal.imageUrl || undefined,
            sourceUrl: modal.sourceUrl || undefined,
            tags: tagList,
            brandId: modal.brandId,
            categoryId: modal.categoryId,
            status: modal.status !== p.status ? modal.status : undefined,
            needsEnrichment: p.needsEnrichment ? !modal.markComplete : undefined,
          }),
        }),
      );
      if (ok) {
        setSuccess('Ürün bilgileri başarıyla güncellendi.');
        setModal(null);
      }
    }
  };

  const approveIntelReview = async () => {
    const ok = await run(() => api(`/catalog/products/${id}/approve-intel`, { method: 'POST' }));
    if (ok) {
      setSuccess('Katalog zekası bilgileri kontrol edildi ve onaylandı.');
    }
  };

  const updateCategoryDirect = async (categoryId: string) => {
    const ok = await run(() =>
      api(`/catalog/products/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ categoryId }),
      }),
    );
    if (ok) {
      setSuccess('Ürün kategorisi güncellendi.');
    }
  };

  const approvePixaReview = async () => {
    const ok = await run(() => api(`/catalog/products/${id}/approve-pixa`, { method: 'POST' }));
    if (ok) {
      setSuccess('Pixa dahili kataloğundan çekilen bilgiler kontrol edildi ve onaylandı.');
    }
  };

  const verify = async (barcodeId: string) => {
    const r = await run(() => api(`/catalog/barcodes/${barcodeId}/verify`, { method: 'POST' }));
    if (r) setSuccess('Barkod doğrulandı.');
  };

  const removeBarcode = async (barcodeId: string) => {
    const r = await run(() => api(`/catalog/barcodes/${barcodeId}`, { method: 'DELETE' }));
    if (r) setSuccess('Barkod silindi.');
  };

  const deleteProductBeforeGoodsReceipt = async () => {
    if (!p) return;
    const ok = await confirm({
      title: '⚠️ Ürün Kartını Sil',
      message: `"${p.name}" ürününü silmek istediğinize emin misiniz?\n\nİç kabul aşamasına gelmemiş açık parti satırları da listeden kaldırılacaktır.`,
      confirmLabel: 'Ürünü Sil',
      danger: true,
    });
    if (!ok) {
      return;
    }
    const r = await run(() => api<{ deleted: boolean; mode: string }>(`/catalog/products/${id}`, { method: 'DELETE' }));
    if (r) {
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['workflow-batches'] });
      nav('/urunler');
    }
  };

  const enrichNow = async () => {
    const r = await run(() =>
      api<{ updated: boolean; message: string }>(`/catalog/products/${id}/enrich`, { method: 'POST' }),
    );
    if (r) {
      if (r.updated) setSuccess(r.message);
      else setWarning(r.message);
    }
  };

  const fetchFromUrlAndSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    const data = await run(() =>
      api<{
        name?: string;
        model?: string;
        description?: string;
        imageUrl?: string;
        images?: string[];
        brandName?: string;
        categoryPath?: string[];
        attributes?: Record<string, string>;
        sourceUrl?: string;
      }>('/catalog/products/fetch-from-url', {
        method: 'POST',
        body: JSON.stringify({ url: urlInput.trim() }),
      }),
    );
    if (!data) return;

    let brandId: string | undefined;
    if (data.brandName) {
      const ensured = await run(() =>
        api<{ id: string }>('/catalog/brands/ensure', { method: 'POST', body: JSON.stringify({ name: data.brandName }) }),
      );
      if (ensured) brandId = ensured.id;
    }

    let categoryId: string | undefined;
    if (data.categoryPath?.length) {
      const ensured = await run(() =>
        api<{ id: string | null }>('/catalog/categories/ensure-path', {
          method: 'POST',
          body: JSON.stringify({ segments: data.categoryPath }),
        }),
      );
      if (ensured?.id) categoryId = ensured.id;
    }

    const updated = await run(() =>
      api(`/catalog/products/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          version: p.version,
          name: data.name || p.name,
          model: data.model || p.model || undefined,
          description: data.description || p.description || undefined,
          imageUrl: data.imageUrl || p.imageUrl || undefined,
          images: data.images?.length ? data.images : p.images,
          sourceUrl: data.sourceUrl || urlInput.trim(),
          brandId,
          categoryId,
          needsEnrichment: false,
        }),
      }),
    );
    if (data.attributes && Object.keys(data.attributes).length > 0 && p.variants[0]) {
      await run(() =>
        api(`/catalog/variants/${p.variants[0].id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            attributes: { ...(p.variants[0].attributes ?? {}), ...data.attributes },
          }),
        }),
      );
    }
    if (updated) {
      setUrlInput('');
      setSuccess('Pazaryeri linkinden ürün adı, açıklama, görsel ve en alt kategoriye kadar tüm bilgiler güncellendi.');
    }
  };

  const physStock = p.stock?.physical ?? 0;
  const sellableStock = p.stock?.sellable ?? 0;
  const expStock = p.stock?.expected ?? 0;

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
            {p.readiness?.isReady && <span className="badge ACTIVE">E-Ticarete Hazır</span>}
            {(p.intakeSummary?.extraCount ?? 0) > 0 && (
              <span className="badge DRAFT" style={{ background: '#eff6ff', color: '#1d4ed8' }}>
                Manuel olarak eklendi ({p.intakeSummary!.extraCount})
              </span>
            )}
            {(p.intakeSummary?.substituteCount ?? 0) > 0 && (
              <span className="badge DRAFT" style={{ background: '#dbeafe', color: '#1e40af' }}>
                İkame / Muadil ({p.intakeSummary!.substituteCount})
              </span>
            )}
            {(p.intakeSummary?.shortageCount ?? 0) > 0 && (
              <span className="badge DRAFT" style={{ background: '#fee2e2', color: '#991b1b' }}>
                Alınamadı / Eksik ({p.intakeSummary!.shortageCount})
              </span>
            )}
          </h1>
          <p className="page-subtitle" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span>{p.brand.name} ·</span>
            {can('catalog.write') && editable ? (
              <SearchableCategorySelect
                categories={cats.data ?? []}
                value={p.category.id}
                onChange={updateCategoryDirect}
                inlineLabel={formatCategorySegments(resolveCategoryPath(p.categoryPath, p.category))}
                compact
              />
            ) : (
              <span>{formatCategorySegments(resolveCategoryPath(p.categoryPath, p.category))}</span>
            )}
            {p.model ? <span>· Model: {p.model}</span> : null}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {can('marketplace.manage') && p.variants.length > 0 && p.status !== 'ARCHIVED' && (
            <button
              type="button"
              className="primary"
              onClick={() => setShowMarketplaceModal(true)}
            >
              🛒 Pazaryerine Gönder
            </button>
          )}
          {can('catalog.write') && editable && (
            <>
              <button onClick={enrichNow}>Barkod / Satıcı Kodu ile Eksikleri Getir</button>
              <button onClick={openEditModal}>Bilgileri Düzenle</button>
            </>
          )}
          {can('catalog.write') && p.canDeleteBeforeGoodsReceipt && p.status !== 'ARCHIVED' && (
            <button
              className="danger"
              onClick={deleteProductBeforeGoodsReceipt}
              title="Bu ürüne ait cihazlar henüz İç Kabul aşamasına geçmediği için silinebilir"
            >
              Ürünü Sil
            </button>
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

      {p.status === 'ARCHIVED' && (
        <div className="warn" style={{ borderLeftColor: 'var(--danger)', background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>
          <strong>Arşivlendi:</strong> {p.archiveReason ? `Gerekçe: ${p.archiveReason}` : 'Bu ürün arşive alınmıştır.'}
        </div>
      )}

      {p.intelReviewPending && (
        <div
          className="warn"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            background: '#fffbeb',
            borderColor: '#f59e0b',
            color: '#92400e',
          }}
        >
          <span>
            <strong>⚠ Katalog Zekası Uyarısı (Kontrol &amp; Onay Bekliyor):</strong> Bu ürün pazaryerlerinde bulunamadığı için{' '}
            <strong>Türkçe Katalog Zekası</strong> tarafından otomatik dolduruldu. Lütfen ürün adı, marka, kategori ve teknik özellikleri kontrol edip onaylayın.{' '}
            <span style={{ opacity: 0.85 }}>(Onaylanmadan da iç kabul, kalite kontrol ve stok işlemlerine devam edilebilir.)</span>
          </span>
          {can('catalog.write') && editable && (
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button className="sm primary" onClick={approveIntelReview}>
                ✓ Kontrol Ettim, Onayla
              </button>
              <button className="sm" onClick={openEditModal}>
                Düzenle
              </button>
            </div>
          )}
        </div>
      )}

      {!p.intelReviewPending && p.intelReviewedAt && (
        <div className="info-banner" style={{ fontSize: 12.5 }}>
          <span>
            ✓ <strong>Katalog Zekası Kontrolü Onaylandı</strong>
            {p.intelReviewedByName ? ` (${p.intelReviewedByName})` : ''} · {new Date(p.intelReviewedAt).toLocaleString('tr-TR')}
          </span>
        </div>
      )}

      {p.pixaReviewPending && (
        <div
          className="warn"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            background: '#fffbeb',
            borderColor: '#f59e0b',
            color: '#92400e',
          }}
        >
          <span>
            <strong>⚠ Pixa Kataloğundan Çekildi (Kontrol &amp; Onay Bekliyor):</strong> Bu kartın bilgileri dahili{' '}
            <strong>Pixa Kataloğu</strong> kaynağından çekildi. Pixa verileri her zaman güncel veya eksiksiz olmayabileceğinden
            lütfen ürün adı, marka, görsel ve açıklamayı kontrol edip onaylayın.
          </span>
          {can('catalog.write') && editable && (
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button className="sm primary" onClick={approvePixaReview}>
                ✓ Kontrol Ettim, Onayla
              </button>
              <button className="sm" onClick={openEditModal}>
                Düzenle
              </button>
            </div>
          )}
        </div>
      )}

      {!p.pixaReviewPending && p.pixaReviewedAt && (
        <div className="info-banner" style={{ fontSize: 12.5 }}>
          <span>
            ✓ <strong>Pixa Kataloğu Kontrolü Onaylandı</strong>
            {p.pixaReviewedByName ? ` (${p.pixaReviewedByName})` : ''} · {new Date(p.pixaReviewedAt).toLocaleString('tr-TR')}
          </span>
        </div>
      )}

      {p.needsEnrichment && (
        <div className="warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <span>
            <strong>Eksik Bilgili Taslak Kart:</strong> Bu ürün Excel içe aktarımından otomatik oluşturuldu. Marka, kategori,
            fiyat ve barkod bilgilerini tamamladıktan sonra Aktif edebilirsiniz.
          </span>
          {can('catalog.write') && editable && (
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button className="sm primary" onClick={enrichNow}>
                Barkod / Satıcı Kodu ile Getir
              </button>
              <button className="sm" onClick={openEditModal}>
                Bilgileri Tamamla
              </button>
            </div>
          )}
        </div>
      )}

      {p.intakeSummary &&
        (p.intakeSummary.extraCount > 0 ||
          p.intakeSummary.substituteCount > 0 ||
          p.intakeSummary.shortageCount > 0 ||
          (p.intakeSummary.batchNotes?.length ?? 0) > 0) && (
          <div className="card flush" style={{ borderLeft: '4px solid #f59e0b' }}>
            <div className="card-header">
              <h2 style={{ margin: 0 }}>Dış Kabul &amp; İç Kabul İbareleri (Manuel Eklenen / İkame / Eksik)</h2>
            </div>
            <div style={{ padding: '12px 20px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
              {p.intakeSummary.extraUnits && p.intakeSummary.extraUnits.length > 0 && (
                <div>
                  <strong style={{ color: '#1d4ed8' }}>Manuel Olarak Eklenen Cihazlar ({p.intakeSummary.extraUnits.length} adet):</strong>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    {p.intakeSummary.extraUnits.map((u) => (
                      <div key={u.id}>
                        <span className="code-pill">{u.erpSerial}</span> · Barkod: <span className="code-pill">{u.barcodeCode ?? '—'}</span>
                        {u.referenceNo && u.purchaseBatchId && (
                          <>
                            {' '}· Parti: <Link to={`/alim-partileri/${u.purchaseBatchId}`}>{u.referenceNo}</Link>
                          </>
                        )}
                        {u.extraNote && <span className="muted"> · Not: {u.extraNote}</span>}
                        <span className="muted"> · {u.goodsReceivedAt ? 'İç Kabul Alındı' : 'Dış Kabul (Yolda)'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {p.intakeSummary.substituteUnits && p.intakeSummary.substituteUnits.length > 0 && (
                <div>
                  <strong style={{ color: '#1e40af' }}>İkame / Muadil Olarak Alınan Cihazlar ({p.intakeSummary.substituteUnits.length} adet):</strong>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    {p.intakeSummary.substituteUnits.map((u) => (
                      <div key={u.id}>
                        <span className="code-pill">{u.erpSerial}</span> · Barkod: <span className="code-pill">{u.barcodeCode ?? '—'}</span>
                        {u.referenceNo && u.purchaseBatchId && (
                          <>
                            {' '}· Parti: <Link to={`/alim-partileri/${u.purchaseBatchId}`}>{u.referenceNo}</Link>
                          </>
                        )}
                        {u.extraNote && <span className="muted"> · {u.extraNote}</span>}
                        <span className="muted"> · {u.goodsReceivedAt ? 'İç Kabul Alındı' : 'Dış Kabul (Yolda)'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {p.intakeSummary.batchNotes && p.intakeSummary.batchNotes.length > 0 && (
                <div>
                  <strong>Parti İşlem Kayıtları:</strong>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    {p.intakeSummary.batchNotes.map((bn) => (
                      <div key={bn.id}>
                        Parti <Link to={`/alim-partileri/${bn.batchId}`}>{bn.referenceNo}</Link>:
                        {bn.replacesItemId && (
                          <span className="badge DRAFT" style={{ marginLeft: 6, background: '#dbeafe', color: '#1e40af' }}>
                            İkame Kalemi
                          </span>
                        )}
                        {bn.shortageQty > 0 && (
                          <span className="badge DRAFT" style={{ marginLeft: 6, background: '#fee2e2', color: '#991b1b' }}>
                            Alınamadı / Eksik: {bn.shortageQty}
                          </span>
                        )}
                        {bn.resolutionNote && <span className="muted" style={{ marginLeft: 6 }}>{bn.resolutionNote}</span>}
                        {bn.substitutions.map((s) => (
                          <div key={s.id} className="muted" style={{ marginLeft: 14, fontSize: 12 }}>
                            • {s.decision === 'ACCEPTED' ? '✓ İkame Kabul:' : '✗ Reddedilen Teklif:'} {s.offeredName} ({s.offeredBarcode})
                            {s.priceDiff !== null ? ` · Fiyat Farkı: ${s.priceDiff >= 0 ? '+' : ''}${s.priceDiff} ₺` : ''}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

      {success && <div className="success">{success}</div>}
      {warning && <div className="warn">{warning}</div>}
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

      {/* Acil Elden Çıkarılacak Ürün Durumu & 15 Günlük Hatırlatma */}
      <div
        style={{
          marginBottom: 14,
          padding: '10px 14px',
          borderRadius: 8,
          border: `1.5px solid ${(p as any).isUrgentClearance ? '#fca5a5' : 'var(--border)'}`,
          background: (p as any).isUrgentClearance ? '#fef2f2' : 'var(--surface-subtle)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        {(p as any).isUrgentClearance ? (
          <>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, color: '#991b1b' }}>
                🚨 Acil Elden Çıkarılacak Ürün (15 Günlük Uyarı Aktif)
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                İşaretlenme:{' '}
                {(p as any).urgentClearanceMarkedAt
                  ? new Date((p as any).urgentClearanceMarkedAt).toLocaleDateString('tr-TR')
                  : '—'}
                {(p as any).urgentClearanceNote ? ` · Not: ${(p as any).urgentClearanceNote}` : ''}
              </div>
            </div>
            {can('catalog.write') && (
              <button
                type="button"
                className="sm"
                onClick={async () => {
                  await run(() => api(`/catalog/products/${p.id}/urgent-clearance`, { method: 'DELETE' }));
                  setSuccess('✓ Acil elden çıkarma işareti geri çekildi.');
                }}
              >
                ↩️ İşareti Geri Çek
              </button>
            )}
          </>
        ) : (
          <>
            <span className="muted" style={{ fontSize: 12.5 }}>
              🚨 Acil elden çıkarma: <strong>Pasif</strong>
            </span>
            {can('catalog.write') && (
              <button type="button" className="sm danger" onClick={() => setCardInfoModal('urgent')}>
                🚨 Acil Elden Çıkarılacak İşaretle
              </button>
            )}
          </>
        )}
      </div>

      {/* ── Alternatif Kod Grubu (TCH-ALT) Paneli ── */}
      {p.equivalenceDetail ? (
        <div className="card" style={{ borderLeft: '4px solid #6366f1', background: '#f8fafc' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge ACTIVE" style={{ background: '#eef2ff', color: '#3730a3', borderColor: '#818cf8' }}>
                  🔗 Alternatif Kod Grubu
                </span>
                <span className="code-pill" style={{ fontWeight: 800, fontSize: 14 }}>
                  {p.equivalenceDetail.group.altCode}
                </span>
                {p.equivalenceDetail.isOutOfStock ? (
                  <span className="badge DRAFT">Stok Tükendi (0) · Kalıcı Aktif</span>
                ) : (
                  <span className="badge ACTIVE">
                    Toplam Depoda: {p.equivalenceDetail.totalPhysical} · Satılabilir Rafta: {p.equivalenceDetail.totalSellable}
                  </span>
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 14.5, marginTop: 6 }}>{p.equivalenceDetail.group.canonicalName}</div>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                Dış Kabul: <strong>{p.equivalenceDetail.totalsByStage.preAccepted}</strong> · Mal Kabul Deposu:{' '}
                <strong>{p.equivalenceDetail.totalsByStage.staging}</strong> · KK:{' '}
                <strong>{p.equivalenceDetail.totalsByStage.qc}</strong> · Rafta:{' '}
                <strong>{p.equivalenceDetail.totalsByStage.sellable}</strong> · Satıldı:{' '}
                <strong>{p.equivalenceDetail.totalsByStage.sold}</strong>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="sm" onClick={() => setScanCodeModal(p.equivalenceDetail!.group.altCode)}>
                🔍 3 Seviyeli İncele
              </button>
              <Link to={`/alternatif-kodlar?code=${encodeURIComponent(p.equivalenceDetail.group.altCode)}`}>
                <button type="button" className="sm primary">Grubu Yönet →</button>
              </Link>
              {can('catalog.write') && p.variants[0] && (
                <button
                  type="button"
                  className="sm"
                  style={{ color: 'var(--danger)' }}
                  onClick={async () => {
                    const ok = await confirm({
                      title: 'Alternatif Kod Grubundan Ayır',
                      message: `Bu ürün ${p.equivalenceDetail!.group.altCode} grubundan ayrılsın mı? Grup kodu ve geçmiş kayıtlar korunur.`,
                      confirmLabel: 'Gruptan Ayır',
                      danger: true,
                    });
                    if (ok) {
                      run(() =>
                        api(`/catalog/equivalence/${p.equivalenceDetail!.group.id}/members/${p.variants[0].id}`, {
                          method: 'DELETE',
                        }),
                      ).then((r) => {
                        if (r) setSuccess(`✓ Ürün ${p.equivalenceDetail!.group.altCode} grubundan ayrıldı.`);
                      });
                    }
                  }}
                >
                  Gruptan Ayır
                </button>
              )}
            </div>
          </div>

          {/* Kardeş Kaynaklar & Aşama Özeti */}
          <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 8 }}>
            {p.equivalenceDetail.members.map((m) => {
              const isSelf = m.productId === p.id;
              return (
                <div
                  key={m.variantId}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: isSelf ? '#eef2ff' : '#fff',
                    border: isSelf ? '1px solid #818cf8' : '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <strong style={{ fontSize: 12 }}>
                      {m.sourceChannel ? SUPPLIER_CHANNEL_TR[m.sourceChannel] ?? m.sourceChannel : 'Diğer'}
                      {isSelf && ' (Bu Kart)'}
                    </strong>
                    <span className="mono" style={{ fontSize: 11.5 }}>{m.primaryBarcode ?? m.sku}</span>
                  </div>
                  <div style={{ fontSize: 12, marginTop: 2 }}>
                    {isSelf ? (
                      <span>{m.productName}</span>
                    ) : (
                      <Link to={`/urunler/${m.productId}`} style={{ fontWeight: 600 }}>{m.productName}</Link>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                    Mal Kabul: {m.stageCounts.staging} · KK: {m.stageCounts.qc} · Rafta: {m.stageCounts.sellable} (Top: {m.stageCounts.total})
                  </div>
                </div>
              );
            })}
          </div>

          {p.equivalenceDetail.channelMappings.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ color: '#92400e' }}>Kanal Listeleme:</strong>
              {p.equivalenceDetail.channelMappings.map((cm) => (
                <span key={cm.id} className="code-pill" style={{ fontSize: 11.5 }}>
                  {SUPPLIER_CHANNEL_TR[cm.channel] ?? cm.channel}: {cm.listingBarcode ?? '—'} / {cm.listingSku ?? '—'}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div
          className="card"
          style={{
            padding: '10px 16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span className="muted" style={{ fontSize: 12.5 }}>
            🔗 Tekil ürün
          </span>
          {can('catalog.write') && p.variants[0] && (
            <button type="button" className="sm" onClick={() => setCardInfoModal('alt')}>
              🔗 Alternatif Kod Grubuna Bağla / Oluştur
            </button>
          )}
        </div>
      )}

      <div style={{ marginBottom: 14 }}>
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 13 }}>
            <strong>🧩 Teknik Parça Şeması &amp; Sarf Malzeme Haritası</strong>{' '}
            <span className="muted" style={{ fontSize: 12 }}>(Dahili KK / Tamir amaçlıdır — Pazaryerine gönderilmez)</span>
          </div>
          <button type="button" className="sm" onClick={() => setShowTechSchema((v) => !v)}>
            {showTechSchema ? 'Gizle' : 'Şemayı Göster / Yönet'}
          </button>
        </div>
        {showTechSchema && (
          <div style={{ marginTop: 8 }}>
            <InteractivePartSchema
              productId={p.id}
              canManage={can('qc.manage')}
              onNotice={(m) => toast(m, 'success')}
              onError={(m) => toast(m, 'error')}
            />
          </div>
        )}
      </div>

      {/* Stok ve Tarihçe İstatistik Şeridi */}
      <div className="stats-grid">
        <div className="stat-box">
          <div className="stat-label">Depoda Fiziksel Stok</div>
          <div className="stat-value" style={{ color: physStock > 0 ? 'var(--ok)' : 'inherit' }}>
            {physStock} adet
          </div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
            {sellableStock} adet satış rafında
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Beklenen Alım Stoğu</div>
          <div className="stat-value" style={{ color: expStock > 0 ? 'var(--accent)' : 'inherit' }}>
            {expStock} adet
          </div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
            Alım partilerinde onaylı
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Oluşturulma Tarihi</div>
          <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 4 }}>{formatDate(p.createdAt)}</div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>Revizyon: v{p.version}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">Son Değişiklik Tarihi</div>
          <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 4 }}>{formatDate(p.updatedAt)}</div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>Sistem zaman damgası</div>
        </div>
      </div>

      {/* E-Ticaret / Pazaryeri Satış Uygunluğu Paneli */}
      {p.readiness && (
        <div className="card flush">
          <div className="card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h2 style={{ margin: 0 }}>E-Ticaret / Pazaryeri Satış Uygunluğu</h2>
              <span className={`badge ${p.readiness.isReady ? 'ACTIVE' : 'DRAFT'}`}>
                {p.readiness.isReady ? 'Satışa Hazır (%100)' : `Tamamlanma: %${p.readiness.score}`}
              </span>
            </div>
            <span className="muted" style={{ fontSize: 12.5 }}>
              {p.readiness.missingCount === 0
                ? 'Tüm zorunlu alanlar tamamlandı'
                : `${p.readiness.missingCount} eksik alan var`}
            </span>
          </div>
          <div style={{ padding: '16px 20px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
              {p.readiness.checks.map((chk) => (
                <div
                  key={chk.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    fontSize: 13,
                    padding: '6px 8px',
                    borderRadius: 4,
                    background: chk.passed ? 'var(--surface-subtle)' : 'var(--warn-bg)',
                    border: `1px solid ${chk.passed ? 'var(--border)' : 'var(--warn-border)'}`,
                  }}
                >
                  <span style={{ color: chk.passed ? 'var(--ok)' : 'var(--warn)', fontWeight: 700 }}>
                    {chk.passed ? '✓' : '✗'}
                  </span>
                  <div>
                    <div style={{ fontWeight: 500, color: chk.passed ? 'var(--text)' : 'var(--warn)' }}>{chk.label}</div>
                    {chk.hint && <div className="muted" style={{ fontSize: 11.5 }}>{chk.hint}</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Temel Ürün Bilgileri Kartı */}
      <div className="card flush">
        <div className="card-header">
          <h2>Temel Tanım Bilgileri</h2>
          {can('catalog.write') && editable && (
            <button className="sm" onClick={openEditModal}>Düzenle</button>
          )}
        </div>
        <div style={{ padding: '18px 20px' }}>
          <div className="meta-grid">
            <div className="meta-item">
              <label>Marka</label>
              <div className="meta-value">{p.brand.name}</div>
            </div>
            <div className="meta-item">
              <label>Kategori (En Alt Seviyeye Kadar)</label>
              <div className="meta-value">{formatCategorySegments(resolveCategoryPath(p.categoryPath, p.category))}</div>
            </div>
            <div className="meta-item">
              <label>Model</label>
              <div className="meta-value">{p.model ?? '—'}</div>
            </div>
            <div className="meta-item">
              <label>Seri Takip Politikası</label>
              <div className="meta-value">
                <span className="badge ACTIVE">{SERIAL_TR[p.serialPolicy] ?? 'Zorunlu Seri Takipli'}</span>
              </div>
            </div>
          </div>

          {(p.brand.originCountry || p.brand.warrantyMonths || p.brand.serviceInfo || p.brand.website) && (
            <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 6, background: 'var(--surface-subtle)', border: '1px solid var(--border)', fontSize: 12.5, display: 'flex', flexWrap: 'wrap', gap: 16 }}>
              <div>
                <strong>Marka Bilgileri ({p.brand.name}):</strong>
              </div>
              {p.brand.originCountry && <div>Menşei: <strong>{p.brand.originCountry}</strong></div>}
              {p.brand.warrantyMonths && <div>Garanti: <strong>{p.brand.warrantyMonths} Ay</strong></div>}
              {p.brand.serviceInfo && <div>Yetkili Servis: <strong>{p.brand.serviceInfo}</strong></div>}
              {p.brand.website && (
                <div>
                  Web: <a href={p.brand.website} target="_blank" rel="noreferrer">{p.brand.website}</a>
                </div>
              )}
            </div>
          )}

          {(p.imageUrl || p.sourceUrl) && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
              {p.imageUrl && (
                <img
                  src={p.imageUrl}
                  alt={p.name}
                  title="Görseli büyütmek için tıklayın"
                  onClick={() => setPreviewImage({ src: p.imageUrl!, alt: p.name })}
                  style={{
                    width: 72,
                    height: 72,
                    objectFit: 'contain',
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: '#fff',
                    padding: 4,
                    cursor: 'zoom-in',
                  }}
                />
              )}
              {p.sourceUrl && (
                <div>
                  <label>Pazaryeri Kaynak Linki</label>
                  <div style={{ fontSize: 13 }}>
                    <a href={p.sourceUrl} target="_blank" rel="noreferrer">
                      {p.sourceUrl}
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          {can('catalog.write') && editable && (
            <form
              onSubmit={fetchFromUrlAndSave}
              style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
            >
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Pazaryeri ürün linkini yapıştırıp bilgileri çekin (Hepsiburada / Trendyol / Amazon)…"
                style={{ flex: 1, minWidth: 280 }}
              />
              <button type="submit" disabled={!urlInput.trim()}>
                Linkten Bilgileri Çek
              </button>
            </form>
          )}

          {p.tags && p.tags.length > 0 && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <label>Ürün Etiketleri</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                {p.tags.map((t) => (
                  <span key={t} className="badge neutral">
                    #{t}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <label style={{ margin: 0 }}>Açıklama &amp; Açıklama Görselleri</label>
              {can('catalog.write') && editable && (
                <button type="button" className="sm" onClick={openEditModal}>
                  Açıklama / Görsel Düzenle
                </button>
              )}
            </div>
            {p.description ? (
              <RichDescription content={p.description} />
            ) : (
              <div className="muted" style={{ fontSize: 13 }}>
                Açıklama girilmemiş. &quot;Açıklama / Görsel Düzenle&quot; ile metin ve sürükle-bırak görseller ekleyebilirsiniz.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Varyantlar ve Fiyatlandırma Tablosu */}
      <div className="card flush">
        <div className="card-header">
          <h2>Varyantlar, Fiyatlandırma ve Kod Tanımları</h2>
          {can('catalog.write') && editable && (
            <button
              className="sm primary"
              onClick={() =>
                setModal({
                  kind: 'variant',
                  sku: '',
                  sku2: '',
                  supplierCode: '',
                  name: '',
                  listPrice: '',
                  salePrice: '',
                  vatRate: 20,
                })
              }
            >
              + Varyant Ekle
            </button>
          )}
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {p.variants.map((v) => {
            const vPhys = v.stock?.physical ?? 0;
            const vExp = v.stock?.expected ?? 0;
            const attrEntries = v.attributes ? Object.entries(v.attributes) : [];

            return (
              <div
                key={v.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: 14,
                  background: 'var(--surface, #fff)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                {/* Üst Özet Satırı: Varyant Adı, SKU, Fiyat, Stok ve Düzenle */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                    paddingBottom: 10,
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>{v.name}</strong>
                    <span className="code-pill">{v.sku}</span>
                    {v.sku2 && (
                      <span className="muted" style={{ fontSize: 12 }}>
                        SKU 2: <span className="mono">{v.sku2}</span>
                      </span>
                    )}
                    {v.supplierCode && (
                      <span className="muted" style={{ fontSize: 12 }}>
                        Tedarikçi: <span className="mono">{v.supplierCode}</span>
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                    <div style={{ fontSize: 13 }}>
                      <span className="muted">Satış: </span>
                      <strong>{formatCurrency(v.salePrice)}</strong>
                      {v.listPrice && v.listPrice !== v.salePrice && (
                        <span className="muted" style={{ marginLeft: 6, fontSize: 12 }}>
                          <del>{formatCurrency(v.listPrice)}</del>
                        </span>
                      )}
                      <span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>
                        KDV %{v.vatRate}
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span
                        className={`badge ${vPhys > 0 ? 'ACTIVE' : 'neutral'}`}
                        style={{ fontSize: 12, fontWeight: 600 }}
                      >
                        {vPhys} Fiziksel
                      </span>
                      {vExp > 0 && (
                        <span className="badge DRAFT" style={{ fontSize: 11.5 }}>
                          +{vExp} Beklenen
                        </span>
                      )}
                    </div>

                    {can('catalog.write') && editable && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button className="sm" onClick={() => openEditVariantModal(v)}>
                          ✏️ Fiyat &amp; Kod Düzenle
                        </button>
                        <button
                          type="button"
                          className="sm"
                          onClick={async () => {
                            const raw = await prompt({
                              title: `Dummy Stok Aç — ${v.sku}`,
                              message:
                                'Pazaryeri Entegrasyonu → Genel Ürün Listesinde görünmesi için açılacak sanal (dummy) stok adedini girin (0 girerseniz kapatılır):',
                              defaultValue: '5',
                              placeholder: 'Örn. 5',
                              required: true,
                              confirmLabel: 'Dummy Stok Uygula',
                            });
                            if (raw === null) return;
                            const qty = Math.max(0, Math.floor(Number(raw)));
                            if (!Number.isFinite(qty)) {
                              toast('Geçerli bir tam sayı girin.', 'error');
                              return;
                            }
                            try {
                              await api('/marketplace/catalog/dummy-stock', {
                                method: 'POST',
                                body: JSON.stringify({
                                  variantId: v.id,
                                  quantity: qty,
                                  note: 'Ürün kartından dummy stok açıldı',
                                }),
                              });
                              qc.invalidateQueries({ queryKey: ['product', id] });
                              qc.invalidateQueries({ queryKey: ['mp-general-catalog'] });
                              qc.invalidateQueries({ queryKey: ['mp-listings'] });
                              toast(
                                qty > 0
                                  ? `✓ ${v.sku} için ${qty} adet dummy stok açıldı. Pazaryeri Entegrasyonu → Genel Ürün Listesinden aktarabilirsiniz.`
                                  : `✓ ${v.sku} için dummy stok silindi ve kataloglardan kaldırıldı.`,
                                'success',
                              );
                            } catch (err) {
                              toast((err as Error).message, 'error');
                            }
                          }}
                        >
                          Dummy Stok Aç
                        </button>
                        <button
                          type="button"
                          className="sm danger-outline"
                          onClick={async () => {
                            const ok = await confirm({
                              title: `Dummy Stok Sil — ${v.sku}`,
                              message:
                                'Bu varyanta ait dummy stok sıfırlanacak; fiziksel stok yoksa genel ürün listesinden ve pazaryeri kataloglarından kaldırılacaktır. Devam edilsin mi?',
                              confirmLabel: 'Dummy Stoku Sil',
                              danger: true,
                            });
                            if (!ok) return;
                            try {
                              await api('/marketplace/catalog/dummy-stock', {
                                method: 'POST',
                                body: JSON.stringify({
                                  variantId: v.id,
                                  quantity: 0,
                                  note: 'Ürün kartından dummy stok silindi',
                                }),
                              });
                              qc.invalidateQueries({ queryKey: ['product', id] });
                              qc.invalidateQueries({ queryKey: ['mp-general-catalog'] });
                              qc.invalidateQueries({ queryKey: ['mp-listings'] });
                              toast(`✓ ${v.sku} için dummy stok silindi.`, 'success');
                            } catch (err) {
                              toast((err as Error).message, 'error');
                            }
                          }}
                        >
                          Dummy Stok Sil
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Teknik Özellikler (Varsa Kompakt Rozetler) */}
                {attrEntries.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {attrEntries.slice(0, 6).map(([k, val]) => (
                      <span key={k} className="badge neutral" style={{ fontSize: 11.5, padding: '2px 8px' }}>
                        <strong>{k}:</strong>&nbsp;{val}
                      </span>
                    ))}
                    {attrEntries.length > 6 && (
                      <details style={{ display: 'inline-block' }}>
                        <summary
                          className="badge neutral"
                          style={{ fontSize: 11.5, padding: '2px 8px', cursor: 'pointer', listStyle: 'none' }}
                        >
                          +{attrEntries.length - 6} özellik daha ▾
                        </summary>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                          {attrEntries.slice(6).map(([k, val]) => (
                            <span key={k} className="badge neutral" style={{ fontSize: 11.5, padding: '2px 8px' }}>
                              <strong>{k}:</strong>&nbsp;{val}
                            </span>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}

                {/* Barkodlar & Mağaza Kodları (Tek Satır Yatay Düzen) */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                      BARKODLAR &amp; MAĞAZA KODLARI ({v.barcodes.length})
                    </span>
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
                      >
                        + Kod Ekle
                      </button>
                    )}
                  </div>

                  {v.barcodes.map((b) => (
                    <div
                      key={b.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                        padding: '7px 10px',
                        borderRadius: 8,
                        background: 'var(--surface-subtle)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="badge neutral" style={{ fontSize: 11.5 }}>
                          {BARCODE_TYPE_TR[b.codeType] ?? b.codeType}
                        </span>
                        <span className="code-pill">{b.code}</span>
                        {b.isPrimary && <span className="badge neutral">Birincil</span>}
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

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {can('catalog.write') && editable && (
                          <>
                            <button
                              className="sm"
                              onClick={() =>
                                setModal({
                                  kind: 'editBarcode',
                                  barcodeId: b.id,
                                  sku: v.sku,
                                  code: b.code,
                                  codeType: b.codeType,
                                  isPrimary: b.isPrimary,
                                })
                              }
                            >
                              Düzenle
                            </button>
                            <button className="sm danger" onClick={() => removeBarcode(b.id)}>
                              Sil
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {p.variants.length === 0 && (
            <div className="muted" style={{ padding: 12 }}>
              Henüz varyant tanımlanmamış.
            </div>
          )}
        </div>
      </div>

      {/* Modallar */}
      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <form
            className="modal"
            style={
              modal.kind === 'edit'
                ? { maxWidth: 680, width: '95%', maxHeight: '90vh', overflowY: 'auto' }
                : undefined
            }
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitModal}
          >
            {modal.kind === 'variant' && (
              <>
                <h2>Yeni Varyant Ekle</h2>
                <div className="field">
                  <label>Stok Kodu (SKU) *</label>
                  <input
                    value={modal.sku}
                    onChange={(e) => setModal({ ...modal, sku: e.target.value })}
                    placeholder="Örn. IP15-128-BLK"
                    autoFocus
                    required
                    minLength={2}
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Stok Kodu 2 (Alternatif SKU)</label>
                    <input
                      value={modal.sku2}
                      onChange={(e) => setModal({ ...modal, sku2: e.target.value })}
                      placeholder="Örn. AP-IP15-B128"
                    />
                  </div>
                  <div className="field">
                    <label>Tedarikçi Kodu</label>
                    <input
                      value={modal.supplierCode}
                      onChange={(e) => setModal({ ...modal, supplierCode: e.target.value })}
                      placeholder="Örn. SUPP-9844"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Varyant Adı *</label>
                  <input
                    value={modal.name}
                    onChange={(e) => setModal({ ...modal, name: e.target.value })}
                    placeholder="Örn. 128 GB Siyah"
                    required
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Liste Fiyatı (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={modal.listPrice}
                      onChange={(e) => {
                        const lp = e.target.value;
                        setModal({
                          ...modal,
                          listPrice: lp,
                          salePrice: modal.salePrice === modal.listPrice || !modal.salePrice ? lp : modal.salePrice,
                        });
                      }}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="field">
                    <label>Satış Fiyatı (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={modal.salePrice}
                      onChange={(e) => setModal({ ...modal, salePrice: e.target.value })}
                      placeholder="0.00 (Boşsa liste fiyatı alınır)"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>KDV Oranı (%)</label>
                  <select
                    value={modal.vatRate}
                    onChange={(e) => setModal({ ...modal, vatRate: Number(e.target.value) })}
                  >
                    <option value={20}>%20 (Standart)</option>
                    <option value={10}>%10</option>
                    <option value={1}>%1</option>
                    <option value={0}>%0 (Muaf)</option>
                  </select>
                </div>
              </>
            )}

            {modal.kind === 'editVariant' && (
              <>
                <h2>Varyant Fiyat &amp; Kod Bilgileri</h2>
                <div className="field">
                  <label>Varyant Adı *</label>
                  <input
                    value={modal.name}
                    onChange={(e) => setModal({ ...modal, name: e.target.value })}
                    required
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Stok Kodu (SKU) *</label>
                    <input
                      value={modal.sku}
                      onChange={(e) => setModal({ ...modal, sku: e.target.value })}
                      required
                      minLength={2}
                    />
                  </div>
                  <div className="field">
                    <label>Stok Kodu 2 (Alternatif)</label>
                    <input
                      value={modal.sku2}
                      onChange={(e) => setModal({ ...modal, sku2: e.target.value })}
                      placeholder="Alternatif SKU"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Tedarikçi Kodu</label>
                  <input
                    value={modal.supplierCode}
                    onChange={(e) => setModal({ ...modal, supplierCode: e.target.value })}
                    placeholder="Tedarikçi stok kodu"
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Liste Fiyatı (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={modal.listPrice}
                      onChange={(e) => {
                        const lp = e.target.value;
                        setModal({
                          ...modal,
                          listPrice: lp,
                          salePrice: modal.autoSyncSalePrice ? lp : modal.salePrice,
                        });
                      }}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="field">
                    <label>Satış Fiyatı (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={modal.salePrice}
                      onChange={(e) => setModal({ ...modal, salePrice: e.target.value, autoSyncSalePrice: false })}
                      placeholder="0.00"
                    />
                    {modal.autoSyncSalePrice && (
                      <span className="muted" style={{ fontSize: 11 }}>
                        Otomatik liste fiyatıyla eşitleniyor
                      </span>
                    )}
                  </div>
                </div>
                <div className="field">
                  <label>KDV Oranı (%)</label>
                  <select
                    value={modal.vatRate}
                    onChange={(e) => setModal({ ...modal, vatRate: Number(e.target.value) })}
                  >
                    <option value={20}>%20 (Standart)</option>
                    <option value={10}>%10</option>
                    <option value={1}>%1</option>
                    <option value={0}>%0 (Muaf)</option>
                  </select>
                </div>
              </>
            )}

            {(modal.kind === 'barcode' || modal.kind === 'editBarcode') && (
              <>
                <h2>{modal.kind === 'editBarcode' ? 'Barkod / Mağaza Kodunu Düzenle' : 'Barkod / Mağaza Kodu Ekle'} — {modal.sku}</h2>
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
                  <label>Ürün Adı *</label>
                  <input value={modal.name} onChange={(e) => setModal({ ...modal, name: e.target.value })} required minLength={2} />
                </div>
                <div className="field">
                  <label>Model Kodu</label>
                  <input value={modal.model} onChange={(e) => setModal({ ...modal, model: e.target.value })} />
                </div>
                <div className="row" style={{ alignItems: 'flex-start' }}>
                  <div className="field" style={{ flex: '0 0 180px', minWidth: 0 }}>
                    <label>Marka</label>
                    <select value={modal.brandId} onChange={(e) => setModal({ ...modal, brandId: e.target.value })} required style={{ width: '100%' }}>
                      {brands.data?.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field" style={{ flex: 1, minWidth: 0 }}>
                    <label>Kategori</label>
                    <SearchableCategorySelect
                      categories={cats.data ?? []}
                      value={modal.categoryId}
                      onChange={(categoryId) => setModal({ ...modal, categoryId })}
                    />
                  </div>
                </div>
                <div className="row">
                  <div className="field">
                    <label>Seri Takip Politikası</label>
                    <div style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
                      <span className="badge ACTIVE">Zorunlu Seri Takipli</span>
                    </div>
                  </div>
                  <div className="field">
                    <label>Kart Durumu</label>
                    <select
                      value={modal.status}
                      onChange={(e) => setModal({ ...modal, status: e.target.value })}
                      disabled={!can('catalog.activate')}
                    >
                      <option value="DRAFT">Taslak</option>
                      <option value="ACTIVE">Aktif</option>
                      <option value="PASSIVE">Pasif</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>Ürün Etiketleri (Virgülle ayırın: Yeni, Outlet, Fırsat vb.)</label>
                  <input
                    value={modal.tags}
                    onChange={(e) => setModal({ ...modal, tags: e.target.value })}
                    placeholder="Örn. Yeni, Çok Satan, Elektronik"
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Ürün Görsel URL</label>
                    <input
                      type="url"
                      value={modal.imageUrl}
                      onChange={(e) => setModal({ ...modal, imageUrl: e.target.value })}
                      placeholder="https://..."
                    />
                  </div>
                  <div className="field">
                    <label>Pazaryeri Kaynak Linki</label>
                    <input
                      type="url"
                      value={modal.sourceUrl}
                      onChange={(e) => setModal({ ...modal, sourceUrl: e.target.value })}
                      placeholder="https://www.hepsiburada.com/..."
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Açıklama &amp; Açıklama Görselleri</label>
                  <DescriptionEditor
                    rows={5}
                    value={modal.description}
                    onChange={(next) => setModal({ ...modal, description: next })}
                  />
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

      {showEqLinkModal && p.variants[0] && (
        <div className="modal-backdrop" onClick={() => setShowEqLinkModal(false)}>
          <div className="modal" style={{ width: 'min(640px, 95vw)', maxHeight: '88vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h2>🔗 Alternatif Kod Grubuna Bağla ({p.name})</h2>
            <div className="tabs" style={{ marginBottom: 12 }}>
              <button
                type="button"
                className={`tab-btn ${eqLinkTab === 'existing' ? 'active' : ''}`}
                onClick={() => setEqLinkTab('existing')}
              >
                Mevcut TCH-ALT Grubuna Ekle
              </button>
              <button
                type="button"
                className={`tab-btn ${eqLinkTab === 'new' ? 'active' : ''}`}
                onClick={() => setEqLinkTab('new')}
              >
                Yeni TCH-ALT Grubu Oluştur
              </button>
            </div>

            <input
              value={eqSearch}
              onChange={(e) => setEqSearch(e.target.value)}
              placeholder={eqLinkTab === 'existing' ? 'TCH-ALT-001 veya grup adı ara…' : 'Eşdeğer ürün adı, marka veya EAN ara…'}
              style={{ marginBottom: 10 }}
            />

            {eqLinkTab === 'existing' && (
              <div style={{ maxHeight: 300, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                {(existingGroupsQ.data ?? []).length === 0 ? (
                  <div className="muted" style={{ padding: 12, fontSize: 12.5 }}>Uygun mevcut grup bulunamadı.</div>
                ) : (
                  (existingGroupsQ.data ?? []).map((g) => (
                    <div
                      key={g.id}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--border)' }}
                    >
                      <div>
                        <span className="code-pill" style={{ fontWeight: 700 }}>{g.altCode}</span>{' '}
                        <strong>{g.canonicalName}</strong>
                        <div className="muted" style={{ fontSize: 11.5 }}>{g.memberCount} kaynak · Depoda: {g.totalPhysical}</div>
                      </div>
                      <button
                        type="button"
                        className="sm primary"
                        onClick={async () => {
                          const r = await run(() =>
                            api(`/catalog/equivalence/${g.id}/members`, {
                              method: 'POST',
                              body: JSON.stringify({ variantIds: [p.variants[0].id] }),
                            }),
                          );
                          if (r) {
                            setShowEqLinkModal(false);
                            setSuccess(`✓ Ürün ${g.altCode} grubuna bağlandı.`);
                          }
                        }}
                      >
                        Bu Gruba Bağla
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {eqLinkTab === 'new' && (
              <div>
                <div className="field">
                  <label>Ortak Grup Adı</label>
                  <input value={eqCanonicalName} onChange={(e) => setEqCanonicalName(e.target.value)} />
                </div>
                <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                  Bu ürünle birlikte çatıya alınacak diğer ürünü/ürünleri seçin (opsiyonel — tek başına grup da açabilirsiniz):
                </div>
                <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {(partnerProductsQ.data?.items ?? [])
                    .filter((op) => op.id !== p.id)
                    .flatMap((op) =>
                      op.variants.map((ov) => {
                        const inGrp = ov.equivalenceGroup?.status === 'ACTIVE' ? ov.equivalenceGroup.altCode : null;
                        const checked = eqSelectedPartnerIds.includes(ov.id);
                        return (
                          <label
                            key={ov.id}
                            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: '1px solid var(--border)', opacity: inGrp ? 0.5 : 1 }}
                          >
                            <input
                              type="checkbox"
                              disabled={Boolean(inGrp)}
                              checked={checked}
                              onChange={(e) =>
                                setEqSelectedPartnerIds((prev) =>
                                  e.target.checked ? [...prev, ov.id] : prev.filter((x) => x !== ov.id),
                                )
                              }
                            />
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 13 }}>{op.name}</div>
                              <div className="muted" style={{ fontSize: 11.5 }}>
                                {ov.sourceChannel ? `${SUPPLIER_CHANNEL_TR[ov.sourceChannel]} · ` : ''}
                                {ov.barcodes[0]?.code ?? ov.sku}
                                {inGrp && ` · Zaten ${inGrp} grubunda`}
                              </div>
                            </div>
                          </label>
                        );
                      }),
                    )}
                </div>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={async () => {
                      const r = await run(() =>
                        api<{ group: { altCode: string } }>('/catalog/equivalence', {
                          method: 'POST',
                          body: JSON.stringify({
                            canonicalName: eqCanonicalName.trim() || p.name,
                            variantIds: [p.variants[0].id, ...eqSelectedPartnerIds],
                          }),
                        }),
                      );
                      if (r) {
                        setShowEqLinkModal(false);
                        setSuccess(`✓ Yeni ${r.group.altCode} Alternatif Kod Grubu oluşturuldu.`);
                      }
                    }}
                  >
                    Yeni TCH-ALT Grubu Oluştur
                  </button>
                </div>
              </div>
            )}

            <div className="modal-actions">
              <button type="button" onClick={() => setShowEqLinkModal(false)}>Kapat</button>
            </div>
          </div>
        </div>
      )}

      {scanCodeModal !== null && <UniversalScanModal initialCode={scanCodeModal} onClose={() => setScanCodeModal(null)} />}
      {showMarketplaceModal && (
        <SendToMarketplaceModal
          productName={p.name}
          variantOptions={p.variants}
          onClose={() => setShowMarketplaceModal(false)}
        />
      )}
      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      {cardInfoModal === 'alt' && (
        <Modal
          onClose={() => setCardInfoModal(null)}
          title="🔗 Alternatif Kod Grubuna Bağla"
          maxWidth={520}
        >
          <p style={{ fontSize: 13.5, lineHeight: 1.5 }}>
            Bu ürün şu an <strong>tekil</strong> (bir Alternatif Kod Grubuna bağlı değil). Farklı tedarikçilerden farklı
            EAN/SKU ile gelen aynı ürün varsa tek <strong>TCH-ALT</strong> çatısına alabilirsiniz.
          </p>
          <div className="modal-actions">
            <button type="button" onClick={() => setCardInfoModal(null)}>
              Vazgeç
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setCardInfoModal(null);
                setEqCanonicalName(p.name);
                setEqSearch('');
                setEqSelectedPartnerIds([]);
                setShowEqLinkModal(true);
              }}
            >
              Devam Et
            </button>
          </div>
        </Modal>
      )}
      {cardInfoModal === 'urgent' && (
        <Modal
          onClose={() => setCardInfoModal(null)}
          title="🚨 Acil Elden Çıkarılacak İşaretle"
          maxWidth={520}
        >
          <p style={{ fontSize: 13.5, lineHeight: 1.5 }}>
            Bu ürün acil elden çıkarılacak olarak işaretlenecek ve 15 günde bir hatırlatma verilecektir.
          </p>
          <div className="field">
            <label>Not (Opsiyonel)</label>
            <input
              value={urgentNoteDraft}
              onChange={(e) => setUrgentNoteDraft(e.target.value)}
              placeholder="Örn: Sezon sonu, hızlı satış gerekli…"
            />
          </div>
          <div className="modal-actions">
            <button type="button" onClick={() => setCardInfoModal(null)}>
              Vazgeç
            </button>
            <button
              type="button"
              className="danger"
              onClick={async () => {
                const note = urgentNoteDraft.trim();
                setCardInfoModal(null);
                setUrgentNoteDraft('');
                await run(() =>
                  api(`/catalog/products/${p.id}/urgent-clearance`, {
                    method: 'POST',
                    body: JSON.stringify({ note: note || undefined }),
                  }),
                );
                setSuccess('✓ Ürün acil elden çıkarılacak olarak işaretlendi (15 günde bir uyarı verilecek).');
              }}
            >
              İşaretle
            </button>
          </div>
        </Modal>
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
