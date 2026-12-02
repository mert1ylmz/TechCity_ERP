import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

type Channel = 'TRENDYOL' | 'HEPSIBURADA' | 'N11' | 'IDEFIX' | 'AMAZON';
type PublishMode = 'CATALOG_MATCH' | 'NEW_CATALOG';
type QcGrade = 'A' | 'B' | 'C' | 'D1' | 'D2' | 'D3';

interface MarketplaceAccountRow {
  id: string;
  channel: Channel;
  storeName: string;
  isActive: boolean;
  isKillSwitchOn: boolean;
  defaultAllowedGrades?: QcGrade[];
  defaultSafetyStock?: number;
}

interface MarketplaceListingSummary {
  id: string;
  accountId: string;
  variantId?: string | null;
  equivalenceGroupId?: string | null;
  publishMode: PublishMode;
  externalProductId?: string | null;
  externalSku?: string | null;
  externalBarcode?: string | null;
  isEnabled: boolean;
  listingStatus: string;
  allowedGrades: QcGrade[];
  safetyStock: number;
  minAllowedPrice?: number | string | null;
}

interface CatalogSearchResponse {
  accountId: string;
  channel: Channel;
  barcode: string;
  supportsOfferMatch: boolean;
  matches: Array<{
    externalProductId: string;
    barcode: string;
    title: string;
    brand?: string;
    imageUrl?: string;
    source: 'ERP_CACHE' | 'MARKETPLACE_API';
  }>;
  suggestedPublishMode: PublishMode;
}

interface ValidationResponse {
  ready: boolean;
  publishMode: PublishMode;
  blockers: string[];
  warnings: string[];
  payloadPreview: {
    externalSku: string;
    barcode: string;
    title: string;
    salePrice: number;
    listPrice?: number;
    quantity: number;
  } | null;
  offerPreview: {
    externalProductId: string;
    externalSku: string;
    barcode: string;
    salePrice: number;
    listPrice?: number;
    quantity: number;
  } | null;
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

const ALL_GRADES: QcGrade[] = ['A', 'B', 'C', 'D1', 'D2', 'D3'];

export function SendToMarketplaceModal({
  onClose,
  variantOptions,
  productName,
  equivalenceGroup,
}: Props) {
  const qc = useQueryClient();
  const isGroupMode = Boolean(equivalenceGroup);

  const [selectedVariantId, setSelectedVariantId] = useState(
    variantOptions?.[0]?.id ?? '',
  );
  const selectedVariant = variantOptions?.find((v) => v.id === selectedVariantId) ?? variantOptions?.[0];

  const defaultBarcode = isGroupMode
    ? equivalenceGroup?.primaryBarcode ?? ''
    : selectedVariant?.barcodes?.find((b) => b.verified)?.code ??
      selectedVariant?.barcodes?.[0]?.code ??
      '';
  const defaultSku = isGroupMode
    ? equivalenceGroup?.altCode ?? ''
    : selectedVariant?.sku ?? '';

  const [accountId, setAccountId] = useState('');
  const [publishMode, setPublishMode] = useState<PublishMode>('CATALOG_MATCH');
  const [externalProductId, setExternalProductId] = useState('');
  const [externalSku, setExternalSku] = useState(defaultSku);
  const [externalBarcode, setExternalBarcode] = useState(defaultBarcode);
  const [allowedGrades, setAllowedGrades] = useState<QcGrade[]>(['A', 'B']);
  const [safetyStock, setSafetyStock] = useState('0');
  const [minAllowedPrice, setMinAllowedPrice] = useState('');
  const [softLaunchZeroStock, setSoftLaunchZeroStock] = useState(true);

  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [err, setErr] = useState('');
  const [okMsg, setOkMsg] = useState('');

  const accountsQ = useQuery({
    queryKey: ['mp-accounts'],
    queryFn: () => api<MarketplaceAccountRow[]>('/marketplace/accounts'),
  });

  const listingsQ = useQuery({
    queryKey: ['mp-listings'],
    queryFn: () => api<MarketplaceListingSummary[]>('/marketplace/listings'),
  });

  const activeAccounts = (accountsQ.data ?? []).filter((a) => a.isActive);

  useEffect(() => {
    if (!accountId && activeAccounts.length > 0) {
      setAccountId(activeAccounts[0].id);
    }
  }, [accountId, activeAccounts]);

  useEffect(() => {
    if (!isGroupMode && selectedVariant) {
      setExternalSku(selectedVariant.sku);
      setExternalBarcode(
        selectedVariant.barcodes?.find((b) => b.verified)?.code ??
          selectedVariant.barcodes?.[0]?.code ??
          '',
      );
      setValidation(null);
    }
  }, [isGroupMode, selectedVariant]);

  const existingListing = (listingsQ.data ?? []).find((l) => {
    if (l.accountId !== accountId) return false;
    return isGroupMode
      ? l.equivalenceGroupId === equivalenceGroup?.id
      : l.variantId === selectedVariant?.id;
  });

  useEffect(() => {
    if (existingListing) {
      setPublishMode(existingListing.publishMode);
      setExternalProductId(existingListing.externalProductId ?? '');
      if (existingListing.externalSku) setExternalSku(existingListing.externalSku);
      if (existingListing.externalBarcode) setExternalBarcode(existingListing.externalBarcode);
      if (existingListing.allowedGrades.length > 0) {
        setAllowedGrades(existingListing.allowedGrades);
      }
      setSafetyStock(String(existingListing.safetyStock ?? 0));
      setMinAllowedPrice(
        existingListing.minAllowedPrice != null ? String(existingListing.minAllowedPrice) : '',
      );
    }
  }, [existingListing?.id]);

  const catalogSearchQ = useQuery({
    queryKey: ['mp-catalog-search', accountId, externalBarcode],
    queryFn: () =>
      api<CatalogSearchResponse>(
        `/marketplace/accounts/${accountId}/catalog-search?barcode=${encodeURIComponent(externalBarcode.trim())}`,
      ),
    enabled: Boolean(accountId && externalBarcode.trim()),
  });

  useEffect(() => {
    if (!existingListing && catalogSearchQ.data) {
      setPublishMode(catalogSearchQ.data.suggestedPublishMode);
      if (catalogSearchQ.data.matches.length > 0 && !externalProductId) {
        setExternalProductId(catalogSearchQ.data.matches[0].externalProductId);
      }
    }
  }, [catalogSearchQ.data, existingListing]);

  async function ensureListingSaved(): Promise<string> {
    if (!accountId) throw new Error('Lütfen hedef pazaryeri mağazasını seçin.');
    if (!isGroupMode && !selectedVariant?.id) throw new Error('Varyant seçilmelidir.');

    const payload = {
      publishMode,
      externalProductId: externalProductId.trim() || undefined,
      externalSku: externalSku.trim() || undefined,
      externalBarcode: externalBarcode.trim() || undefined,
      allowedGrades,
      safetyStock: Number(safetyStock) || 0,
      minAllowedPrice: minAllowedPrice.trim() ? Number(minAllowedPrice) : undefined,
    };

    if (existingListing) {
      const updated = await api<{ id: string }>(`/marketplace/listings/${existingListing.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      return updated.id;
    }

    const created = await api<{ id: string }>('/marketplace/listings', {
      method: 'POST',
      body: JSON.stringify({
        accountId,
        variantId: isGroupMode ? undefined : selectedVariant?.id,
        equivalenceGroupId: isGroupMode ? equivalenceGroup?.id : undefined,
        isEnabled: false,
        ...payload,
      }),
    });
    return created.id;
  }

  const validateMut = useMutation({
    mutationFn: async () => {
      const listingId = await ensureListingSaved();
      return api<ValidationResponse>(
        `/marketplace/listings/${listingId}/validate-publish?softLaunchZeroStock=${softLaunchZeroStock}`,
      );
    },
    onSuccess: (res) => {
      setErr('');
      setOkMsg('');
      setValidation(res);
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
    },
    onError: (e: Error) => {
      setOkMsg('');
      setErr(e.message);
    },
  });

  const publishMut = useMutation({
    mutationFn: async () => {
      const listingId = await ensureListingSaved();
      const val = await api<ValidationResponse>(
        `/marketplace/listings/${listingId}/validate-publish?softLaunchZeroStock=${softLaunchZeroStock}`,
      );
      setValidation(val);
      if (!val.ready) {
        throw new Error(val.blockers.join(' | '));
      }
      return api<{
        listingId: string;
        publishMode: PublishMode;
        batchResult: { externalBatchId: string; syncJobId: string; status: string };
      }>(`/marketplace/listings/${listingId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ softLaunchZeroStock }),
      });
    },
    onSuccess: (res) => {
      setErr('');
      setOkMsg(
        `Yayınlama kuyruğuna alındı (${res.publishMode === 'CATALOG_MATCH' ? 'Mod A — Teklif Bağlama' : 'Mod B — Yeni Kart'}). Batch: ${res.batchResult.externalBatchId || res.batchResult.syncJobId}`,
      );
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      qc.invalidateQueries({ queryKey: ['mp-summary'] });
    },
    onError: (e: Error) => {
      setOkMsg('');
      setErr(e.message);
    },
  });

  const toggleGrade = (g: QcGrade) => {
    setAllowedGrades((prev) =>
      prev.includes(g) ? (prev.length > 1 ? prev.filter((x) => x !== g) : prev) : [...prev, g],
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Mağazaya Ürün Gönder"
        style={{ maxWidth: 640, width: '96%', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>Mağazaya Ürün Gönder</h2>
        <p className="muted" style={{ fontSize: 12.5, marginTop: -4 }}>
          {isGroupMode ? (
            <>
              Eşdeğerlik Grubu: <strong>{equivalenceGroup?.altCode}</strong> — {equivalenceGroup?.canonicalName}
            </>
          ) : (
            <>
              Ürün: <strong>{productName}</strong>
            </>
          )}
        </p>

        {err && <div className="alert error" style={{ marginBottom: 12 }}>{err}</div>}
        {okMsg && <div className="alert success" style={{ marginBottom: 12 }}>{okMsg}</div>}

        {!isGroupMode && variantOptions && variantOptions.length > 1 && (
          <div className="field">
            <label>Varyant</label>
            <select value={selectedVariantId} onChange={(e) => setSelectedVariantId(e.target.value)}>
              {variantOptions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.sku} {v.name ? `— ${v.name}` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="field">
          <label>Hedef Pazaryeri Mağazası *</label>
          <select
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              setValidation(null);
            }}
          >
            {activeAccounts.length === 0 && <option value="">Aktif mağaza bulunamadı</option>}
            {activeAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.channel} — {acc.storeName}
                {acc.isKillSwitchOn ? ' (Kill Switch Açık)' : ''}
              </option>
            ))}
          </select>
          {existingListing && (
            <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
              Bu mağaza için mevcut listeleme bulundu ({existingListing.listingStatus}) — ayarlar güncellenip yayınlanır.
            </div>
          )}
        </div>

        <div className="field">
          <label>Yayınlama Şekli</label>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
              <input
                type="radio"
                name="mpPublishMode"
                checked={publishMode === 'CATALOG_MATCH'}
                onChange={() => setPublishMode('CATALOG_MATCH')}
              />
              Pazaryerinde Zaten Var (Mevcut Ürüne Teklif Ver)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
              <input
                type="radio"
                name="mpPublishMode"
                checked={publishMode === 'NEW_CATALOG'}
                onChange={() => setPublishMode('NEW_CATALOG')}
              />
              Pazaryerinde Yok (Yeni Ürün Kartı Aç)
            </label>
          </div>
        </div>

        {catalogSearchQ.data && catalogSearchQ.data.matches.length > 0 && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              border: '1px solid #bfdbfe',
              background: '#eff6ff',
              marginBottom: 12,
              fontSize: 12.5,
            }}
          >
            <strong>Bulunan Katalog Eşleşmeleri ({catalogSearchQ.data.matches.length}):</strong>
            <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
              {catalogSearchQ.data.matches.map((m) => (
                <div
                  key={`${m.externalProductId}:${m.barcode}`}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                >
                  <div>
                    <span className="badge info">{m.source}</span> <strong>{m.externalProductId}</strong> — {m.title}
                  </div>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => {
                      setPublishMode('CATALOG_MATCH');
                      setExternalProductId(m.externalProductId);
                    }}
                  >
                    Seç
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field">
            <label>Pazaryeri SKU *</label>
            <input value={externalSku} onChange={(e) => setExternalSku(e.target.value)} />
          </div>
          <div className="field">
            <label>Barkod (EAN) *</label>
            <input value={externalBarcode} onChange={(e) => setExternalBarcode(e.target.value)} />
          </div>
        </div>

        {publishMode === 'CATALOG_MATCH' && (
          <div className="field">
            <label>Harici Katalog Kodu (ASIN / HB SKU / Listing ID)</label>
            <input
              value={externalProductId}
              onChange={(e) => setExternalProductId(e.target.value)}
              placeholder="Örn: B0..., HBCV..., ListingID"
            />
          </div>
        )}

        <div className="field">
          <label>İzin Verilen QC Dereceleri</label>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {ALL_GRADES.map((g) => (
              <label key={g} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input
                  type="checkbox"
                  checked={allowedGrades.includes(g)}
                  onChange={() => toggleGrade(g)}
                />
                {g}
              </label>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field">
            <label>Güvenlik Stoğu</label>
            <input
              type="number"
              min={0}
              value={safetyStock}
              onChange={(e) => setSafetyStock(e.target.value)}
            />
          </div>
          <div className="field">
            <label>Minimum Fiyat Kilidi (TL, Opsiyonel)</label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={minAllowedPrice}
              onChange={(e) => setMinAllowedPrice(e.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={softLaunchZeroStock}
              onChange={(e) => setSoftLaunchZeroStock(e.target.checked)}
            />
            Önce Stoksuz (0) Test Yayını Yap (canlı sayfayı kontrol ettikten sonra stoğu aç)
          </label>
        </div>

        {validation && (
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              border: `1px solid ${validation.ready ? '#86efac' : '#fca5a5'}`,
              background: validation.ready ? '#f0fdf4' : '#fef2f2',
              marginBottom: 12,
              fontSize: 12.5,
            }}
          >
            <div>
              <strong>Ön Kontrol Sonucu:</strong>{' '}
              <span className={`badge ${validation.ready ? 'success' : 'danger'}`}>
                {validation.ready ? 'Yayına Hazır' : 'Engel Var'}
              </span>
            </div>
            {(validation.payloadPreview || validation.offerPreview) && (
              <div style={{ marginTop: 6 }}>
                Hesaplanan Fiyat:{' '}
                <strong>
                  {(validation.offerPreview ?? validation.payloadPreview)!.salePrice.toFixed(2)} TL
                </strong>{' '}
                · Gönderilecek Stok:{' '}
                <strong>{(validation.offerPreview ?? validation.payloadPreview)!.quantity}</strong>
              </div>
            )}
            {validation.blockers.length > 0 && (
              <ul style={{ margin: '6px 0 0 18px', color: '#991b1b' }}>
                {validation.blockers.map((b, idx) => (
                  <li key={idx}>{b}</li>
                ))}
              </ul>
            )}
            {validation.warnings.length > 0 && (
              <ul style={{ margin: '6px 0 0 18px', color: '#92400e' }}>
                {validation.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Kapat
          </button>
          <button
            type="button"
            disabled={validateMut.isPending || publishMut.isPending || activeAccounts.length === 0}
            onClick={() => validateMut.mutate()}
          >
            {validateMut.isPending ? 'Kontrol Ediliyor…' : 'Ön Kontrol Yap'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={validateMut.isPending || publishMut.isPending || activeAccounts.length === 0}
            onClick={() => publishMut.mutate()}
          >
            {publishMut.isPending ? 'Yayınlanıyor…' : 'Pazaryerine Yayınla'}
          </button>
        </div>
      </div>
    </div>
  );
}
