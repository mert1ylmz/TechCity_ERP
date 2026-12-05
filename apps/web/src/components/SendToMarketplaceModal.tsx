import { MpIcon } from '../pages/marketplace/icons';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

type Channel = 'TRENDYOL' | 'HEPSIBURADA' | 'N11' | 'IDEFIX' | 'AMAZON';
type PublishMode = 'CATALOG_MATCH' | 'NEW_CATALOG';
type QcGrade = 'A' | 'B' | 'C';

interface MarketplaceAccountRow {
  id: string;
  channel: Channel;
  storeName: string;
  isActive: boolean;
  isKillSwitchOn: boolean;
  defaultAllowedGrades?: QcGrade[];
  defaultSafetyStock?: number;
}

interface PreparePublishResponse {
  account: { id: string; channel: Channel; storeName: string };
  variantId: string;
  equivalenceGroupId: string | null;
  productName: string;
  effectiveSku: string;
  effectiveBarcode: string;
  availableStock: number;
  httpsImageCount: number;
  autoFetchedImages?: string[];
  supportsCatalogOfferMatch: boolean;
  recommendedMode: PublishMode;
  catalogMatches: Array<{
    externalProductId: string;
    barcode: string;
    title: string;
    brand?: string;
    imageUrl?: string;
    source: 'ERP_CACHE' | 'MARKETPLACE_API';
  }>;
  existingListingId: string | null;
  brand: {
    status: 'RESOLVED' | 'NEEDS_SELECTION' | 'OPTIONAL';
    brandId: string | null;
    brandName: string;
    externalBrandId?: string;
    externalBrandName?: string;
    autoMatched: boolean;
    candidates: Array<{ externalBrandId: string; name: string }>;
  };
  category: {
    status: 'RESOLVED' | 'NEEDS_SELECTION';
    erpCategoryId: string;
    erpCategoryName: string;
    externalCategoryId?: string;
    externalCategoryPath?: string;
    suggestions: Array<{
      externalCategoryId: string;
      name: string;
      path: string;
      isLeaf: boolean;
    }>;
  };
  requiredAttributes: Array<{
    externalAttributeId: string;
    name: string;
    isRequired: boolean;
    currentValue?: string;
    currentValueId?: string;
    source: 'LISTING_OVERRIDE' | 'VARIANT' | 'PRODUCT_CARD' | 'TITLE_INFERENCE' | 'CATEGORY_DEFAULT' | 'AI_INFERRED' | 'MISSING';
    allowCustomValue: boolean;
    values: Array<{ id: string; name: string }>;
  }>;
  suggestedSalePrice: number;
  suggestedListPrice?: number;
}

interface ExternalCategorySearchRow {
  externalCategoryId: string;
  name: string;
  path: string;
  isLeaf: boolean;
}

export interface SendToMarketplaceVariantOption {
  id: string;
  sku: string;
  name?: string | null;
  salePrice?: number | string | null;
  barcodes?: Array<{ code: string; verified?: boolean }>;
}

interface Props {
  onClose: () => void;
  variantOptions?: SendToMarketplaceVariantOption[];
  productName?: string;
  equivalenceGroup?: {
    id: string;
    altCode: string;
    canonicalName: string;
    primaryBarcode?: string | null;
    unifiedSalePrice?: number | string | null;
  };
}

// D ve E dereceli ürünler pazaryerlerine açılamaz.
const ALL_GRADES: QcGrade[] = ['A', 'B', 'C'];

const ATTR_SOURCE_LABEL: Record<string, string> = {
  LISTING_OVERRIDE: 'Ürüne Özel',
  VARIANT: 'Varyant Kartı',
  PRODUCT_CARD: 'Ürün Kartından Otomatik',
  TITLE_INFERENCE: 'Başlıktan Otomatik',
  CATEGORY_DEFAULT: 'Kategori Şablonu',
  AI_INFERRED: 'AI Otomatik',
  MISSING: 'Seçim Gerekli',
};

export function SendToMarketplaceModal({
  onClose,
  variantOptions,
  productName,
  equivalenceGroup,
}: Props) {
  const qc = useQueryClient();
  const isGroupMode = Boolean(equivalenceGroup);

  const [selectedVariantId, setSelectedVariantId] = useState(variantOptions?.[0]?.id ?? '');
  const selectedVariant = variantOptions?.find((v) => v.id === selectedVariantId) ?? variantOptions?.[0];

  const [accountId, setAccountId] = useState('');
  const [publishMode, setPublishMode] = useState<PublishMode>('NEW_CATALOG');
  const [salePrice, setSalePrice] = useState('');
  const [listPrice, setListPrice] = useState('');
  const [externalProductId, setExternalProductId] = useState('');
  const [externalSku, setExternalSku] = useState('');
  const [externalBarcode, setExternalBarcode] = useState('');
  const [allowedGrades, setAllowedGrades] = useState<QcGrade[]>(['A', 'B']);
  const [safetyStock, setSafetyStock] = useState('0');
  const [softLaunchZeroStock, setSoftLaunchZeroStock] = useState(false);

  // Satır içi Marka & Kategori & Özellik Çözümleme Durumları
  const [pickedBrandId, setPickedBrandId] = useState('');
  const [pickedBrandName, setPickedBrandName] = useState('');
  const [pickedCategory, setPickedCategory] = useState<{ id: string; path: string } | null>(null);
  const [catSearchText, setCatSearchText] = useState('');
  const [catSearchTrigger, setCatSearchTrigger] = useState('');
  const [attrValues, setAttrValues] = useState<Record<string, { value: string; valueId?: string }>>({});
  const [showDetails, setShowDetails] = useState(false);

  const [err, setErr] = useState('');
  const [okMsg, setOkMsg] = useState('');

  const accountsQ = useQuery({
    queryKey: ['mp-accounts'],
    queryFn: () => api<MarketplaceAccountRow[]>('/marketplace/accounts'),
  });

  const activeAccounts = (accountsQ.data ?? []).filter((a) => a.isActive);

  useEffect(() => {
    if (!accountId && activeAccounts.length > 0) {
      setAccountId(activeAccounts[0].id);
    }
  }, [accountId, activeAccounts]);

  // Hedef mağaza veya varyant değiştiğinde satır içi seçimleri sıfırla
  useEffect(() => {
    setPickedBrandId('');
    setPickedBrandName('');
    setPickedCategory(null);
    setCatSearchText('');
    setCatSearchTrigger('');
    setAttrValues({});
    setErr('');
    setOkMsg('');
  }, [accountId, selectedVariant?.id, equivalenceGroup?.id]);

  const prepareQ = useQuery({
    queryKey: [
      'mp-prepare-publish',
      accountId,
      isGroupMode ? equivalenceGroup?.id : selectedVariant?.id,
      pickedCategory?.id ?? '',
    ],
    queryFn: () =>
      api<PreparePublishResponse>(`/marketplace/accounts/${accountId}/prepare-publish`, {
        method: 'POST',
        body: JSON.stringify({
          variantId: isGroupMode ? undefined : selectedVariant?.id,
          equivalenceGroupId: isGroupMode ? equivalenceGroup?.id : undefined,
          externalCategoryId: pickedCategory?.id,
          externalCategoryPath: pickedCategory?.path,
        }),
      }),
    enabled: Boolean(accountId && (isGroupMode ? equivalenceGroup?.id : selectedVariant?.id)),
  });

  const catSearchQ = useQuery({
    queryKey: ['mp-modal-ext-cats', accountId, catSearchTrigger],
    queryFn: () =>
      api<ExternalCategorySearchRow[]>(
        `/marketplace/accounts/${accountId}/external-categories?search=${encodeURIComponent(catSearchTrigger)}`,
      ),
    enabled: Boolean(accountId && catSearchTrigger.trim()),
  });

  useEffect(() => {
    const p = prepareQ.data;
    if (!p) return;
    setPublishMode(p.recommendedMode);
    setExternalSku(p.effectiveSku || '');
    setExternalBarcode(p.effectiveBarcode || '');
    if (p.catalogMatches.length > 0 && !externalProductId) {
      setExternalProductId(p.catalogMatches[0].externalProductId);
    }
    if (p.suggestedSalePrice > 0) {
      setSalePrice(String(p.suggestedSalePrice));
    } else if (selectedVariant?.salePrice != null && Number(selectedVariant.salePrice) > 0) {
      setSalePrice(String(selectedVariant.salePrice));
    }
    if (p.suggestedListPrice && p.suggestedListPrice > 0) {
      setListPrice(String(p.suggestedListPrice));
    }
    setSoftLaunchZeroStock(p.availableStock <= 0);
    if (p.brand.externalBrandId) {
      setPickedBrandId(p.brand.externalBrandId);
      setPickedBrandName(p.brand.externalBrandName || p.brand.brandName);
    }
    if (p.category.status === 'NEEDS_SELECTION' && !catSearchText) {
      setCatSearchText(p.category.erpCategoryName);
    }

    const nextAttrs: Record<string, { value: string; valueId?: string }> = {};
    for (const a of p.requiredAttributes) {
      nextAttrs[a.externalAttributeId] = {
        value: a.currentValue ?? '',
        valueId: a.currentValueId,
      };
    }
    setAttrValues(nextAttrs);
  }, [prepareQ.data]);

  const forceAutoFillMut = useMutation({
    mutationFn: () =>
      api<PreparePublishResponse>(`/marketplace/accounts/${accountId}/prepare-publish`, {
        method: 'POST',
        body: JSON.stringify({
          variantId: isGroupMode ? undefined : selectedVariant?.id,
          equivalenceGroupId: isGroupMode ? equivalenceGroup?.id : undefined,
          externalCategoryId: pickedCategory?.id,
          externalCategoryPath: pickedCategory?.path,
          fillAllRequired: true,
        }),
      }),
    onSuccess: (data) => {
      qc.setQueryData(
        [
          'mp-prepare-publish',
          accountId,
          isGroupMode ? equivalenceGroup?.id : selectedVariant?.id,
          pickedCategory?.id ?? '',
        ],
        data,
      );
      setErr('');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const quickPublishMut = useMutation({
    mutationFn: async () => {
      if (!accountId) throw new Error('Hedef mağaza seçilmelidir.');
      const priceNum = Number(salePrice);
      if (!Number.isFinite(priceNum) || priceNum <= 0) {
        throw new Error('Satışa açmak için 0’dan büyük bir satış fiyatı girmelisiniz.');
      }

      const p = prepareQ.data;
      if (publishMode === 'NEW_CATALOG') {
        if (p?.brand.status === 'NEEDS_SELECTION' && !pickedBrandId.trim()) {
          throw new Error('Marka eşleşmesi zorunludur. Listeden markayı seçin.');
        }
        if (p?.category.status === 'NEEDS_SELECTION' && !pickedCategory?.id) {
          throw new Error('Kategori eşleşmesi zorunludur. Önerilerden veya arayarak bir kategori seçin.');
        }
        const missingAttr = (p?.requiredAttributes ?? []).find((a) => {
          if (!a.isRequired) return false;
          const draft = attrValues[a.externalAttributeId];
          return !draft?.value?.trim() && !draft?.valueId?.trim();
        });
        if (missingAttr) {
          throw new Error(`Zorunlu kategori özelliği eksik: ${missingAttr.name}`);
        }
      }

      const attributeOverrides: Record<string, { value?: string; valueId?: string }> = {};
      for (const a of p?.requiredAttributes ?? []) {
        const draft = attrValues[a.externalAttributeId];
        if (!draft?.value?.trim() && !draft?.valueId?.trim()) continue;
        let matchedId = draft.valueId;
        if (!matchedId && draft.value && a.values.length > 0) {
          const hit = a.values.find(
            (v) => v.name.trim().toLocaleLowerCase('tr-TR') === draft.value.trim().toLocaleLowerCase('tr-TR'),
          );
          if (hit) matchedId = hit.id;
        }
        attributeOverrides[a.externalAttributeId] = {
          value: draft.value.trim() || undefined,
          valueId: matchedId || undefined,
        };
      }

      return api<{ listingId: string; status?: string; batchId?: string; message?: string }>(
        `/marketplace/accounts/${accountId}/quick-publish`,
        {
          method: 'POST',
          body: JSON.stringify({
            variantId: isGroupMode ? undefined : selectedVariant?.id,
            equivalenceGroupId: isGroupMode ? equivalenceGroup?.id : undefined,
            publishMode,
            salePrice: priceNum,
            listPrice: listPrice.trim() && Number(listPrice) > 0 ? Number(listPrice) : undefined,
            externalProductId: externalProductId.trim() || undefined,
            externalSku: externalSku.trim() || undefined,
            externalBarcode: externalBarcode.trim() || undefined,
            allowedGrades,
            safetyStock: Number(safetyStock) || 0,
            softLaunchZeroStock,
            externalBrandId: pickedBrandId.trim() || undefined,
            externalBrandName: pickedBrandName.trim() || undefined,
            externalCategoryId: pickedCategory?.id || p?.category.externalCategoryId,
            externalCategoryPath: pickedCategory?.path || p?.category.externalCategoryPath,
            attributeOverrides,
          }),
        },
      );
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      qc.invalidateQueries({ queryKey: ['mp-dashboard'] });
      qc.invalidateQueries({ queryKey: ['mp-category-mappings'] });
      qc.invalidateQueries({ queryKey: ['mp-brand-mappings'] });
      setErr('');
      setOkMsg(
        res.message ||
          `Ürün başarıyla pazaryerine gönderildi${res.batchId ? ` (Batch: ${res.batchId})` : ''}.`,
      );
    },
    onError: (e: Error) => setErr(e.message),
  });

  const saveDraftMut = useMutation({
    mutationFn: async () => {
      if (!accountId) throw new Error('Hedef mağaza seçilmelidir.');
      const payload = {
        publishMode,
        externalProductId: externalProductId.trim() || undefined,
        externalSku: externalSku.trim() || undefined,
        externalBarcode: externalBarcode.trim() || undefined,
        allowedGrades,
        safetyStock: Number(safetyStock) || 0,
      };
      if (prepareQ.data?.existingListingId) {
        return api<{ id: string }>(`/marketplace/listings/${prepareQ.data.existingListingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<{ id: string }>('/marketplace/listings', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          variantId: isGroupMode ? undefined : selectedVariant?.id,
          equivalenceGroupId: isGroupMode ? equivalenceGroup?.id : undefined,
          ...payload,
        }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setOkMsg('Listeleme taslağı kaydedildi.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const toggleGrade = (g: QcGrade) => {
    setAllowedGrades((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  };

  const p = prepareQ.data;
  const requiredList = p?.requiredAttributes ?? [];
  const requiredReadyCount = requiredList.filter((a) => {
    const d = attrValues[a.externalAttributeId];
    return Boolean(d?.value?.trim() || d?.valueId?.trim());
  }).length;
  const brandOk = !p || p.brand.status !== 'NEEDS_SELECTION' || Boolean(pickedBrandId.trim());
  const catOk = !p || p.category.status === 'RESOLVED' || Boolean(pickedCategory?.id);
  const attrsOk = requiredList.length === 0 || requiredReadyCount === requiredList.length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 740, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Hızlı Pazaryerinde Satışa Aç</h2>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
              {isGroupMode
                ? `Eşdeğerlik Grubu: ${equivalenceGroup?.altCode} — ${equivalenceGroup?.canonicalName}`
                : productName || p?.productName || selectedVariant?.sku}
            </div>
          </div>
          <button type="button" className="sm" onClick={onClose}>
            <MpIcon name="close" /> Kapat
          </button>
        </div>

        {err && <div className="error" style={{ marginBottom: 10 }}>{err}</div>}
        {okMsg && (
          <div
            style={{
              background: 'var(--ok-bg)',
              color: 'var(--ok)',
              border: '1px solid var(--ok-border)',
              borderRadius: 8,
              padding: '10px 12px',
              marginBottom: 10,
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            {okMsg}
          </div>
        )}

        {/* Hedef Mağaza & Varyant */}
        <div className="row" style={{ marginBottom: 12 }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>Hedef Pazaryeri Mağazası *</label>
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {activeAccounts.length === 0 && <option value="">Aktif mağaza bulunamadı</option>}
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.channel} — {a.storeName} {a.isKillSwitchOn ? '(Kill Switch Aktif)' : ''}
                </option>
              ))}
            </select>
          </div>
          {!isGroupMode && variantOptions && variantOptions.length > 1 && (
            <div className="field" style={{ marginBottom: 0 }}>
              <label>Varyant</label>
              <select value={selectedVariant?.id ?? ''} onChange={(e) => setSelectedVariantId(e.target.value)}>
                {variantOptions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} {v.name ? `— ${v.name}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {prepareQ.isLoading && (
          <div className="sub-card" style={{ marginBottom: 12 }}>
            <div className="muted" style={{ fontSize: 13 }}>
              Marka, kategori, barkod eşleşmesi ve zorunlu özellikler otomatik çözümleniyor…
            </div>
          </div>
        )}

        {p && (
          <>
            {/* Otomatik Hazırlık Özeti */}
            <div
              className="sub-card"
              style={{
                marginBottom: 12,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className={`badge ${brandOk ? 'ok' : 'warn'}`}>
                  Marka: {brandOk ? (pickedBrandName || p.brand.externalBrandName || p.brand.brandName || 'OK') : 'Seçim Gerekli'} {brandOk ? '✓' : ''}
                  {p.brand.autoMatched ? ' (Oto)' : ''}
                </span>
                <span className={`badge ${catOk ? 'ok' : 'warn'}`}>
                  Kategori: {catOk ? 'Hazır ✓' : 'Seçim Gerekli'}
                </span>
                {publishMode === 'NEW_CATALOG' && (
                  <span className={`badge ${attrsOk ? 'ok' : 'warn'}`}>
                    Özellik: {requiredReadyCount}/{requiredList.length}
                  </span>
                )}
                <span className={`badge ${p.availableStock > 0 ? 'info' : 'neutral'}`}>
                  Stok: {p.availableStock}
                </span>
                <span className={`badge ${p.httpsImageCount > 0 ? 'ok' : 'danger'}`}>
                  HTTPS Görsel: {p.httpsImageCount}
                  {p.autoFetchedImages && p.autoFetchedImages.length > 0 ? ' (Web’den Çekildi ✓)' : ''}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="sm primary"
                  disabled={prepareQ.isFetching || forceAutoFillMut.isPending}
                  onClick={() => forceAutoFillMut.mutate()}
                  title="Ürün kartı, AI ve standart değerlerle tüm zorunlu özellikleri ve eksik görselleri tek tıkla doldurur"
                >
                  {forceAutoFillMut.isPending || prepareQ.isFetching
                    ? 'Dolduruluyor…'
                    : 'Tümünü Otomatik Doldur'}
                </button>
                {p.supportsCatalogOfferMatch && (
                  <select
                    className="sm"
                    style={{ width: 'auto' }}
                    value={publishMode}
                    onChange={(e) => setPublishMode(e.target.value as PublishMode)}
                  >
                    <option value="CATALOG_MATCH">Mod A · Kataloğa Bağla</option>
                    <option value="NEW_CATALOG">Mod B · Yeni Ürün Aç</option>
                  </select>
                )}
              </div>
            </div>

            {p.httpsImageCount === 0 && publishMode === 'NEW_CATALOG' && (
              <div className="error" style={{ marginBottom: 12, fontSize: 12.5 }}>
                Üründe kalıcı HTTPS görseli bulunamadı. Ürün kartına görsel eklemeden Mod B yayını yapılamaz.
              </div>
            )}

            {/* Fiyat & Stok (Ana Tek Ekran) */}
            <div className="row" style={{ marginBottom: 10 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Satış Fiyatı (TRY) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={salePrice}
                  onChange={(e) => setSalePrice(e.target.value)}
                  placeholder="Örn. 1499.90"
                />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Liste / Üstü Çizili Fiyat (Opsiyonel)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={listPrice}
                  onChange={(e) => setListPrice(e.target.value)}
                  placeholder="Örn. 1799.90"
                />
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                marginBottom: 12,
              }}
            >
              <label className="check-inline" style={{ margin: 0, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={softLaunchZeroStock}
                  onChange={(e) => setSoftLaunchZeroStock(e.target.checked)}
                />
                <span>İlk açılışta 0 stok ile aç (Soft Launch)</span>
              </label>
              <button
                type="button"
                className="sm"
                onClick={() => setShowDetails((v) => !v)}
              >
                {showDetails
                  ? 'Detayları Gizle'
                  : `Özellik & Eşleştirmeleri Gör (${requiredList.length})`}
              </button>
            </div>

            {/* Mod A Eşleşmeleri (yalnızca Mod A seçili ve detay açıksa ya da elle seçilecekse) */}
            {publishMode === 'CATALOG_MATCH' && p.catalogMatches.length > 0 && showDetails && (
              <div className="sub-card" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Mevcut Katalog Eşleşmesi (Buybox)
                </div>
                <div style={{ display: 'grid', gap: 6 }}>
                  {p.catalogMatches.slice(0, 3).map((m) => (
                    <button
                      key={m.externalProductId}
                      type="button"
                      onClick={() => setExternalProductId(m.externalProductId)}
                      style={{
                        textAlign: 'left',
                        padding: '7px 10px',
                        borderRadius: 6,
                        border:
                          externalProductId === m.externalProductId
                            ? '1.5px solid var(--accent)'
                            : '1px solid var(--border)',
                        background:
                          externalProductId === m.externalProductId ? 'var(--accent-soft)' : 'var(--surface)',
                        fontSize: 12.5,
                      }}
                    >
                      <strong>{m.externalProductId}</strong> — {m.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Marka Seçimi (çözümlenemediyse veya kullanıcı düzenlemek isterse) */}
            {publishMode === 'NEW_CATALOG' && (!brandOk || showDetails) && p.brand.status !== 'OPTIONAL' && (
              <div className="sub-card" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Marka Eşleşmesi ({p.brand.brandName || 'Marka'})
                </div>
                {p.brand.candidates.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                    {p.brand.candidates.map((c) => (
                      <button
                        key={c.externalBrandId}
                        type="button"
                        className={`sm ${pickedBrandId === c.externalBrandId ? 'primary' : ''}`}
                        onClick={() => {
                          setPickedBrandId(c.externalBrandId);
                          setPickedBrandName(c.name);
                        }}
                      >
                        {c.name} (#{c.externalBrandId})
                      </button>
                    ))}
                  </div>
                )}
                <input
                  value={pickedBrandId}
                  onChange={(e) => setPickedBrandId(e.target.value)}
                  placeholder="Pazaryeri Sayısal Marka ID (Örn. 1043)"
                />
              </div>
            )}

            {/* Kategori Seçimi (çözümlenemediyse veya kullanıcı değiştirmek isterse) */}
            {publishMode === 'NEW_CATALOG' && (!catOk || showDetails) && (
              <div className="sub-card" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                  Kategori Eşleştirmesi ({p.category.erpCategoryName})
                </div>
                {(pickedCategory?.path || p.category.externalCategoryPath) && (
                  <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                    Seçili: <code>{pickedCategory?.id || p.category.externalCategoryId}</code> —{' '}
                    {pickedCategory?.path || p.category.externalCategoryPath}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <input
                    value={catSearchText}
                    onChange={(e) => setCatSearchText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        setCatSearchTrigger(catSearchText.trim() || ' ');
                      }
                    }}
                    placeholder="Farklı pazaryeri kategorisi ara…"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setCatSearchTrigger(catSearchText.trim() || ' ')}
                  >
                    {catSearchQ.isFetching ? 'Aranıyor…' : 'Ara'}
                  </button>
                </div>
                {(catSearchQ.data ?? p.category.suggestions).length > 0 && (
                  <div style={{ maxHeight: 150, overflowY: 'auto', display: 'grid', gap: 4 }}>
                    {(catSearchQ.data ?? p.category.suggestions).map((s) => (
                      <button
                        key={s.externalCategoryId}
                        type="button"
                        onClick={() => setPickedCategory({ id: s.externalCategoryId, path: s.path })}
                        style={{
                          textAlign: 'left',
                          padding: '6px 9px',
                          borderRadius: 6,
                          border:
                            (pickedCategory?.id || p.category.externalCategoryId) === s.externalCategoryId
                              ? '1px solid var(--accent)'
                              : '1px solid var(--border)',
                          background:
                            (pickedCategory?.id || p.category.externalCategoryId) === s.externalCategoryId
                              ? 'var(--accent-soft)'
                              : 'var(--surface)',
                          fontSize: 12,
                        }}
                      >
                        <code>{s.externalCategoryId}</code> — {s.path} {s.isLeaf ? '✓' : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Zorunlu Özellikler (varsayılan gizli; sadece eksik varsa veya kullanıcı açarsa görünür) */}
            {publishMode === 'NEW_CATALOG' && requiredList.length > 0 && (!attrsOk || showDetails) && (
              <div className="sub-card" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                  Zorunlu Kategori Özellikleri ({requiredReadyCount}/{requiredList.length} hazır)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  {requiredList.map((attr) => {
                    const draft = attrValues[attr.externalAttributeId] ?? { value: '' };
                    const datalistId = `quick-attr-${attr.externalAttributeId}`;
                    const isFilled = Boolean(draft.value.trim() || draft.valueId?.trim());
                    return (
                      <div key={attr.externalAttributeId} className="field" style={{ marginBottom: 0 }}>
                        <label style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                          <span>{attr.name} *</span>
                          <span className="muted" style={{ fontWeight: 400, fontSize: 11 }}>
                            {isFilled ? ATTR_SOURCE_LABEL[attr.source] || 'Hazır' : 'Eksik'}
                          </span>
                        </label>
                        <input
                          list={attr.values.length > 0 ? datalistId : undefined}
                          value={draft.value}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            const hit = attr.values.find(
                              (v) => v.name.trim().toLocaleLowerCase('tr-TR') === nextVal.trim().toLocaleLowerCase('tr-TR'),
                            );
                            setAttrValues((prev) => ({
                              ...prev,
                              [attr.externalAttributeId]: {
                                value: nextVal,
                                valueId: hit?.id,
                              },
                            }));
                          }}
                          placeholder={
                            attr.values.length > 0
                              ? `${attr.values.length} değerden seçin (Örn. ${attr.values[0].name})`
                              : `${attr.name} değeri girin`
                          }
                          style={{
                            borderColor: isFilled ? undefined : 'var(--warn)',
                          }}
                        />
                        {attr.values.length > 0 && (
                          <datalist id={datalistId}>
                            {attr.values.map((v) => (
                              <option key={v.id} value={v.name} />
                            ))}
                          </datalist>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {showDetails && (
              <div className="sub-card" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                  SKU, Barkod &amp; Stok Ayarları
                </div>
                <div className="row" style={{ marginBottom: 8 }}>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Pazaryeri SKU</label>
                    <input value={externalSku} onChange={(e) => setExternalSku(e.target.value)} />
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Barkod</label>
                    <input value={externalBarcode} onChange={(e) => setExternalBarcode(e.target.value)} />
                  </div>
                </div>
                <div className="row" style={{ marginBottom: 8 }}>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Katalog Kodu (HB SKU / ASIN)</label>
                    <input
                      value={externalProductId}
                      onChange={(e) => setExternalProductId(e.target.value)}
                      placeholder="Opsiyonel"
                    />
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Güvenlik Stoğu (Tampon)</label>
                    <input
                      type="number"
                      min={0}
                      value={safetyStock}
                      onChange={(e) => setSafetyStock(e.target.value)}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 12 }}>İzinli KK:</span>
                  {ALL_GRADES.map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={`sm ${allowedGrades.includes(g) ? 'primary' : ''}`}
                      onClick={() => toggleGrade(g)}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Kapat
          </button>
          <button
            type="button"
            disabled={!accountId || saveDraftMut.isPending}
            onClick={() => saveDraftMut.mutate()}
          >
            {saveDraftMut.isPending ? 'Kaydediliyor…' : 'Taslak Kaydet'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!accountId || prepareQ.isLoading || quickPublishMut.isPending}
            onClick={() => quickPublishMut.mutate()}
          >
            {quickPublishMut.isPending ? 'Pazaryerine Gönderiliyor…' : 'Hemen Satışa Aç (Yayınla)'}
          </button>
        </div>
      </div>
    </div>
  );
}
