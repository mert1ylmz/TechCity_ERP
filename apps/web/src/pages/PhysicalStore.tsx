import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Me } from '../App';
import { Modal } from '../components/Modal';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { EanStockResponse, EanStockTable } from '../components/EanStockTable';
import { CarrierTaskBanner, StoreTransfersPanel } from '../components/StoreTransfers';
import { CountTaskBanner, StoreCountPanel, StoreRequestsPanel, StoreServicePanel } from '../components/StoreOperations';
import { LOCATION_TYPE_TR } from '../types';

type StoreTab = 'inventory' | 'lookup' | 'pos' | 'discounts' | 'requests' | 'service' | 'counts' | 'transfers' | 'locations';

interface StoreLocation {
  id: string;
  code: string;
  type: 'STORE_BACKROOM' | 'STORE_SHELF';
  capacity: number | null;
  _count: { units: number };
}

interface PhysicalStoreRecord {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  warehouseId: string;
  allowedGrades?: string[];
  isActive: boolean;
  warehouse: {
    id: string;
    code: string | null;
    name: string;
    category: string;
    locations: StoreLocation[];
  };
  metrics: {
    shelfCount: number;
    backroomCount: number;
    totalStock: number;
    inTransitTransferCount: number;
    todaySalesCount: number;
    todaySalesRevenue: number;
    pendingDiscountCount?: number;
  };
}

interface StoreInventoryUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  manufacturerSerial: string | null;
  qcGrade: string | null;
  qcNotes: string | null;
  conditionTag: string;
  storePrice: string | number | null;
  effectivePrice: number | null;
  updatedAt: string;
  location: { id: string; code: string; type: 'STORE_BACKROOM' | 'STORE_SHELF' } | null;
  variant: {
    id: string;
    sku: string;
    salePrice?: string | number | null;
    listPrice?: string | number | null;
    product: { id: string; name: string };
  };
}

interface StoreDiscountRequestRecord {
  id: string;
  requestNo: string;
  unitId: string;
  currentPrice: string | number;
  requestedPrice: string | number;
  approvedPrice: string | number | null;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'COUNTER_APPROVED' | 'REJECTED';
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  unit: {
    id: string;
    erpSerial: string;
    qcGrade: string | null;
    qcNotes: string | null;
    storePrice: string | number | null;
    variant: {
      sku: string;
      product: { id: string; name: string };
    };
  };
}

interface StoreSaleRecord {
  id: string;
  saleNo: string;
  salePrice: string | number;
  paymentMethod: 'CASH' | 'CARD' | 'MIXED' | 'TRANSFER';
  customerName: string | null;
  customerPhone: string | null;
  note: string | null;
  soldAt: string;
  unit: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    qcGrade: string | null;
    qcNotes: string | null;
    variant: {
      sku: string;
      product: { id: string; name: string };
    };
  };
}

const DISCOUNT_STATUS_TR: Record<StoreDiscountRequestRecord['status'], string> = {
  PENDING: 'Onay Bekliyor',
  APPROVED: 'Onaylandı',
  COUNTER_APPROVED: 'Karşı Fiyat Onaylandı',
  REJECTED: 'Reddedildi',
};

const PAYMENT_METHOD_TR: Record<StoreSaleRecord['paymentMethod'], string> = {
  CASH: 'Nakit',
  CARD: 'Kredi / Banka Kartı',
  TRANSFER: 'Havale / EFT',
  MIXED: 'Karma Ödeme',
};

function formatTry(val: number | string | null | undefined) {
  if (val === null || val === undefined || val === '') return '—';
  const num = typeof val === 'string' ? Number(val) : val;
  if (!Number.isFinite(num)) return '—';
  return new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(num);
}

function formatDateTime(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
}

export function PhysicalStore({ me }: { me: Me }) {
  const qc = useQueryClient();
  const { toast, confirm } = useUiFeedback();
  const perms = useMemo(() => new Set(me.permissions), [me.permissions]);
  const canDispatch = perms.has('store.manage') || perms.has('warehouse.manage') || perms.has('user.manage');
  const canApproveDiscount = perms.has('store.discount_approve') || perms.has('user.manage');
  const canRequestDiscount = perms.has('store.discount_request') || perms.has('store.sell') || perms.has('user.manage');
  const canSell = perms.has('store.sell') || perms.has('user.manage');
  const canRequestStock = perms.has('store.stock_request') || perms.has('user.manage');
  const canOpenService = perms.has('store.service_request') || perms.has('user.manage');
  const canCount = perms.has('store.count') || perms.has('store.count_manage') || perms.has('user.manage');
  const canManageCount = perms.has('store.count_manage') || perms.has('user.manage');
  const [focusCountId, setFocusCountId] = useState<string | null>(null);
  const [focusTransferId, setFocusTransferId] = useState<string | null>(null);
  const canCarry = perms.has('store.carry') || perms.has('user.manage');

  const [selectedStoreId, setSelectedStoreId] = useState('');
  const [activeTab, setActiveTab] = useState<StoreTab>('inventory');
  const [formErr, setFormErr] = useState('');
  const [modalErr, setModalErr] = useState('');

  // Inventory filters
  const [invSearch, setInvSearch] = useState('');
  const [invLocationFilter, setInvLocationFilter] = useState<'ALL' | 'STORE_SHELF' | 'STORE_BACKROOM'>('ALL');

  // Dual-warehouse stock lookup + TechCity HQ stock browser
  const [lookupInput, setLookupInput] = useState('');
  const [submittedLookup, setSubmittedLookup] = useState('');
  const [hqBrowseSearch, setHqBrowseSearch] = useState('');
  const [hqBrowseGrade, setHqBrowseGrade] = useState('');

    // Discount request modal state
  const [discountModalUnit, setDiscountModalUnit] = useState<StoreInventoryUnit | null>(null);
  const [discountRequestedPrice, setDiscountRequestedPrice] = useState('');
  const [discountReason, setDiscountReason] = useState('');

  // Price override modal (authorized roles only)
  const [priceModalUnit, setPriceModalUnit] = useState<StoreInventoryUnit | null>(null);
  const [priceInput, setPriceInput] = useState('');
  const [priceNote, setPriceNote] = useState('');

  // Discount review modal (authorized roles only)
  const [reviewModalReq, setReviewModalReq] = useState<StoreDiscountRequestRecord | null>(null);
  const [reviewDecision, setReviewDecision] = useState<'APPROVE' | 'COUNTER' | 'REJECT'>('APPROVE');
  const [reviewApprovedPrice, setReviewApprovedPrice] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  // POS sale state
  const [saleSerial, setSaleSerial] = useState('');
  const [salePrice, setSalePrice] = useState('');
  const [salePaymentMethod, setSalePaymentMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'MIXED'>('CARD');
  const [saleCustomerName, setSaleCustomerName] = useState('');
  const [saleCustomerPhone, setSaleCustomerPhone] = useState('');
  const [saleNote, setSaleNote] = useState('');

  // Add store location state
  const [newLocCode, setNewLocCode] = useState('');
  const [newLocType, setNewLocType] = useState<'STORE_SHELF' | 'STORE_BACKROOM'>('STORE_SHELF');
  const [newLocCapacity, setNewLocCapacity] = useState('');

  const storesQ = useQuery({
    queryKey: ['physical-stores'],
    queryFn: () => api<PhysicalStoreRecord[]>('/stores'),
  });

  const stores = storesQ.data ?? [];
  const activeStore = useMemo(
    () => stores.find((s) => s.id === selectedStoreId) ?? stores[0] ?? null,
    [stores, selectedStoreId],
  );

  useEffect(() => {
    if (!selectedStoreId && stores.length > 0) {
      setSelectedStoreId(stores[0].id);
    }
  }, [stores, selectedStoreId]);

  const inventoryQ = useQuery({
    queryKey: ['store-inventory', activeStore?.id, invLocationFilter, invSearch],
    enabled: Boolean(activeStore?.id),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (invLocationFilter !== 'ALL') qs.set('locationType', invLocationFilter);
      if (invSearch.trim()) qs.set('search', invSearch.trim());
      return api<StoreInventoryUnit[]>(`/stores/${activeStore!.id}/inventory?${qs.toString()}`);
    },
  });

  const allStoreInventoryQ = useQuery({
    queryKey: ['store-inventory-all', activeStore?.id],
    enabled: Boolean(activeStore?.id),
    queryFn: () => api<StoreInventoryUnit[]>(`/stores/${activeStore!.id}/inventory`),
  });

  const lookupQ = useQuery({
    queryKey: ['store-ean-stock', activeStore?.id, 'BOTH', submittedLookup.trim(), ''],
    enabled: Boolean(activeStore?.id && submittedLookup.trim()),
    queryFn: () =>
      api<EanStockResponse>(
        `/stores/${activeStore!.id}/ean-stock?side=BOTH&search=${encodeURIComponent(submittedLookup.trim())}`,
      ),
  });

  const hqStockQ = useQuery({
    queryKey: ['store-ean-stock', activeStore?.id, 'HQ', hqBrowseSearch.trim(), hqBrowseGrade],
    enabled: activeTab === 'lookup' && Boolean(activeStore?.id),
    queryFn: () => {
      const qs = new URLSearchParams({ side: 'HQ' });
      if (hqBrowseSearch.trim()) qs.set('search', hqBrowseSearch.trim());
      if (hqBrowseGrade) qs.set('grade', hqBrowseGrade);
      return api<EanStockResponse>(`/stores/${activeStore!.id}/ean-stock?${qs.toString()}`);
    },
  });

  const discountsQ = useQuery({
    queryKey: ['store-discount-requests', activeStore?.id],
    enabled: Boolean(activeStore?.id),
    queryFn: () => api<StoreDiscountRequestRecord[]>(`/stores/${activeStore!.id}/discount-requests`),
  });

  const salesQ = useQuery({
    queryKey: ['store-sales', activeStore?.id],
    enabled: Boolean(activeStore?.id),
    queryFn: () => api<StoreSaleRecord[]>(`/stores/${activeStore!.id}/sales`),
  });

  // Match typed POS serial against store inventory so staff immediately sees locked approved price
  const matchedPosUnit = useMemo(() => {
    const clean = saleSerial.trim().toLowerCase();
    if (!clean) return null;
    return (allStoreInventoryQ.data ?? []).find((u) => u.erpSerial.toLowerCase() === clean) ?? null;
  }, [saleSerial, allStoreInventoryQ.data]);

  useEffect(() => {
    if (!canApproveDiscount && matchedPosUnit) {
      setSalePrice(matchedPosUnit.effectivePrice != null ? String(matchedPosUnit.effectivePrice) : '');
    }
  }, [canApproveDiscount, matchedPosUnit]);

  const invalidateAllStoreQueries = () => {
    qc.invalidateQueries({ queryKey: ['physical-stores'] });
    qc.invalidateQueries({ queryKey: ['store-inventory'] });
    qc.invalidateQueries({ queryKey: ['store-inventory-all'] });
    qc.invalidateQueries({ queryKey: ['store-flow-transfers'] });
    qc.invalidateQueries({ queryKey: ['store-sales'] });
    qc.invalidateQueries({ queryKey: ['store-ean-stock'] });
    qc.invalidateQueries({ queryKey: ['store-discount-requests'] });
  };

  const moveUnitMut = useMutation({
    mutationFn: (payload: { unitId: string; targetLocationId: string; note?: string }) =>
      api(`/stores/${activeStore!.id}/move`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      invalidateAllStoreQueries();
      setFormErr('');
      toast('Ürün mağaza içi yeni rafına taşındı.', 'success');
    },
    onError: (e: Error) => {
      setFormErr(e.message);
      toast(e.message, 'error');
    },
  });

  const setUnitPriceMut = useMutation({
    mutationFn: () =>
      api(`/stores/${activeStore!.id}/units/${priceModalUnit!.id}/price`, {
        method: 'PATCH',
        body: JSON.stringify({
          storePrice: Number(priceInput),
          note: priceNote.trim() || undefined,
        }),
      }),
    onSuccess: () => {
      invalidateAllStoreQueries();
      setPriceModalUnit(null);
      setPriceInput('');
      setPriceNote('');
      setModalErr('');
      toast('Ürün mağaza satış fiyatı güncellendi.', 'success');
    },
    onError: (e: Error) => setModalErr(e.message),
  });

  const createDiscountMut = useMutation({
    mutationFn: () =>
      api<StoreDiscountRequestRecord>(`/stores/${activeStore!.id}/discount-requests`, {
        method: 'POST',
        body: JSON.stringify({
          unitId: discountModalUnit!.id,
          requestedPrice: Number(discountRequestedPrice),
          reason: discountReason.trim(),
        }),
      }),
    onSuccess: (req) => {
      invalidateAllStoreQueries();
      setDiscountModalUnit(null);
      setDiscountRequestedPrice('');
      setDiscountReason('');
      setModalErr('');
      toast(`İndirim talebi iletildi (${req.requestNo}).`, 'success');
    },
    onError: (e: Error) => setModalErr(e.message),
  });

  const reviewDiscountMut = useMutation({
    mutationFn: () =>
      api(`/stores/discount-requests/${reviewModalReq!.id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision: reviewDecision,
          approvedPrice: reviewDecision === 'COUNTER' ? Number(reviewApprovedPrice) : undefined,
          reviewNote: reviewNote.trim() || undefined,
        }),
      }),
    onSuccess: () => {
      invalidateAllStoreQueries();
      setReviewModalReq(null);
      setReviewApprovedPrice('');
      setReviewNote('');
      setModalErr('');
      toast('İndirim talebi sonuçlandırıldı.', 'success');
    },
    onError: (e: Error) => setModalErr(e.message),
  });

  const createSaleMut = useMutation({
    mutationFn: () =>
      api<StoreSaleRecord>(`/stores/${activeStore!.id}/sales`, {
        method: 'POST',
        body: JSON.stringify({
          erpSerial: saleSerial.trim(),
          ...(salePrice.trim() ? { salePrice: Number(salePrice) } : {}),
          paymentMethod: salePaymentMethod,
          customerName: saleCustomerName.trim() || undefined,
          customerPhone: saleCustomerPhone.trim() || undefined,
          note: saleNote.trim() || undefined,
        }),
      }),
    onSuccess: (sale) => {
      invalidateAllStoreQueries();
      setSaleSerial('');
      setSalePrice('');
      setSaleCustomerName('');
      setSaleCustomerPhone('');
      setSaleNote('');
      setFormErr('');
      toast(`Satış tamamlandı (${sale.saleNo}).`, 'success');
    },
    onError: (e: Error) => setFormErr(e.message),
  });

  const addLocationMut = useMutation({
    mutationFn: () =>
      api(`/stores/${activeStore!.id}/locations`, {
        method: 'POST',
        body: JSON.stringify({
          code: newLocCode.trim(),
          type: newLocType,
          capacity: newLocCapacity.trim() ? Number(newLocCapacity) : undefined,
        }),
      }),
    onSuccess: () => {
      invalidateAllStoreQueries();
      setNewLocCode('');
      setNewLocCapacity('');
      setFormErr('');
      toast('Mağaza deposuna yeni raf eklendi.', 'success');
    },
    onError: (e: Error) => setFormErr(e.message),
  });

  const handleSaleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormErr('');
    if (!saleSerial.trim()) {
      setFormErr('Satılacak cihazın ERP seri numarasını girin.');
      return;
    }
    if (canApproveDiscount) {
      const priceNum = Number(salePrice);
      if (!salePrice.trim() || !Number.isFinite(priceNum) || priceNum < 0) {
        setFormErr('Geçerli bir satış fiyatı (₺) girin.');
        return;
      }
    } else if (!salePrice.trim()) {
      setFormErr('Bu ürün için onaylı satış fiyatı tanımlı değil. Yetkiliden fiyat onayı veya indirim talebi alın.');
      return;
    }
    createSaleMut.mutate();
  };

  const visibleTabs = useMemo(() => {
    const base: Array<{ id: StoreTab; label: string }> = [
      { id: 'inventory', label: `Mağaza Stoğu (${activeStore?.metrics.totalStock ?? 0})` },
      { id: 'lookup', label: 'Stok Sorgula & TechCity Depo' },
      { id: 'pos', label: 'Kasa / Hızlı Satış' },
      {
        id: 'discounts',
        label: `İndirim Talepleri${activeStore?.metrics.pendingDiscountCount ? ` (${activeStore.metrics.pendingDiscountCount})` : ''}`,
      },
    ];
    base.push(
      { id: 'requests', label: 'Ürün Talepleri' },
      { id: 'transfers', label: `Sevkiyatlar (${activeStore?.metrics.inTransitTransferCount ?? 0} aktif)` },
      { id: 'service', label: 'Servis Kayıtları' },
      { id: 'counts', label: 'Stok Sayımı' },
    );
    if (canDispatch) {
      base.push({ id: 'locations', label: `Depo & Raflar (${activeStore?.warehouse.locations.length ?? 0})` });
    }
    return base;
  }, [activeStore, canDispatch]);

  useEffect(() => {
    if (!visibleTabs.some((t) => t.id === activeTab)) {
      setActiveTab('inventory');
    }
  }, [visibleTabs, activeTab]);

  const storeShelfLocations = activeStore?.warehouse.locations.filter((l) => l.type === 'STORE_SHELF') ?? [];
  const storeBackroomLocations = activeStore?.warehouse.locations.filter((l) => l.type === 'STORE_BACKROOM') ?? [];
  const allowedGradesText = (activeStore?.allowedGrades ?? ['C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5']).join(', ');

  return (
    <div className="store-page">
      {/* Üst Başlık ve Mağaza Seçimi */}
      <div className="store-header">
        <div>
          <h1>Fiziksel Mağaza Yönetimi</h1>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            {activeStore
              ? `${activeStore.code} · ${activeStore.warehouse.name} (Çevrimiçi pazaryeri stoğundan izole)`
              : 'Mağaza stoğu, merkez stok sorgulama, indirim talepleri ve kasa satış operasyonları'}
          </p>
        </div>

        <div className="store-header-controls">
          {stores.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label htmlFor="store-select" style={{ margin: 0, whiteSpace: 'nowrap' }}>
                Aktif Mağaza
              </label>
              <select
                id="store-select"
                value={activeStore?.id ?? ''}
                onChange={(e) => {
                  setSelectedStoreId(e.target.value);
                  setFormErr('');
                }}
              >
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

        </div>
      </div>

      {formErr && (
        <div className="error" role="alert">
          {formErr}
        </div>
      )}

      {storesQ.isLoading && <div className="card">Mağaza bilgileri yükleniyor...</div>}

      {!storesQ.isLoading && !activeStore && (
        <div className="store-empty">
          <p style={{ margin: '0 0 12px', fontWeight: 500, color: 'var(--text)' }}>
            Henüz tanımlı fiziksel mağaza bulunmuyor.
          </p>
        </div>
      )}

      {activeStore && (
        <>
          {/* KPI Şeridi */}
          <div className="store-kpi-grid" aria-label="Mağaza Özet Metrikleri">
            <div className="store-kpi-card">
              <div className="store-kpi-label">Vitrin / Satış Alanı</div>
              <div className="store-kpi-value">{activeStore.metrics.shelfCount}</div>
              <div className="store-kpi-sub">Satışa hazır sergilenen cihaz</div>
            </div>
            <div className="store-kpi-card">
              <div className="store-kpi-label">Mağaza Arka Depo</div>
              <div className="store-kpi-value">{activeStore.metrics.backroomCount}</div>
              <div className="store-kpi-sub">Toplam mağaza stoğu: {activeStore.metrics.totalStock}</div>
            </div>
            <div className="store-kpi-card">
              <div className="store-kpi-label">Bekleyen İndirim Talebi</div>
              <div className="store-kpi-value">{activeStore.metrics.pendingDiscountCount ?? 0}</div>
              <div className="store-kpi-sub">Yetkili fiyat onayı bekleyen</div>
            </div>
            <div className="store-kpi-card">
              <div className="store-kpi-label">Bugünkü Kasa Satışı</div>
              <div className="store-kpi-value">{formatTry(activeStore.metrics.todaySalesRevenue)}</div>
              <div className="store-kpi-sub">{activeStore.metrics.todaySalesCount} adet işlem</div>
            </div>
          </div>

          <CarrierTaskBanner
            canCarry={canCarry}
            onOpen={(t) => {
              setSelectedStoreId(t.store.id);
              setFocusTransferId(t.id);
              setActiveTab('transfers');
            }}
          />

          <CountTaskBanner
            canCount={canCount}
            onOpen={(t) => {
              setSelectedStoreId(t.store.id);
              setFocusCountId(t.id);
              setActiveTab('counts');
            }}
          />

          {/* Sekmeler */}
          <div
            className="store-tabs"
            role="tablist"
            aria-label="Mağaza Operasyon Sekmeleri"
            onKeyDown={(e) => {
              const order = visibleTabs.map((t) => t.id);
              const idx = order.indexOf(activeTab);
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                const next = order[(idx + 1) % order.length];
                setActiveTab(next);
                document.getElementById(`store-tab-${next}`)?.focus();
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                const prev = order[(idx - 1 + order.length) % order.length];
                setActiveTab(prev);
                document.getElementById(`store-tab-${prev}`)?.focus();
              }
            }}
          >
            {visibleTabs.map((t) => (
              <button
                key={t.id}
                id={`store-tab-${t.id}`}
                role="tab"
                type="button"
                aria-selected={activeTab === t.id}
                aria-controls={`store-panel-${t.id}`}
                className="store-tab"
                onClick={() => {
                  setActiveTab(t.id);
                  setFormErr('');
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* 1. Sekme: Mağaza Stoğu */}
          {activeTab === 'inventory' && (
            <section id="store-panel-inventory" role="tabpanel" aria-labelledby="store-tab-inventory" className="card">
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 10,
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 14,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {(
                    [
                      { key: 'ALL', label: 'Tümü' },
                      { key: 'STORE_SHELF', label: 'Vitrin' },
                      { key: 'STORE_BACKROOM', label: 'Arka Depo' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      className={invLocationFilter === f.key ? 'primary sm' : 'secondary sm'}
                      onClick={() => setInvLocationFilter(f.key)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <label htmlFor="store-inv-search" style={{ margin: 0 }}>
                    Ara
                  </label>
                  <input
                    id="store-inv-search"
                    type="search"
                    placeholder="ERP seri, barkod, SKU veya ürün..."
                    value={invSearch}
                    onChange={(e) => setInvSearch(e.target.value)}
                    style={{ minWidth: 240 }}
                  />
                </div>
              </div>

              {inventoryQ.isLoading ? (
                <p className="muted">Mağaza stoğu yükleniyor...</p>
              ) : (inventoryQ.data?.length ?? 0) === 0 ? (
                <div className="store-empty">
                  <p style={{ margin: '0 0 10px' }}>
                    {invSearch.trim() || invLocationFilter !== 'ALL'
                      ? 'Seçilen filtreyle eşleşen mağaza stoğu bulunamadı.'
                      : 'Bu mağazanın deposunda henüz satılabilir ürün yok.'}
                  </p>
                  {canDispatch && !invSearch.trim() && (
                    <button type="button" className="primary sm" onClick={() => setActiveTab('transfers')}>
                      TechCity Depodan Sevkiyat Oluştur
                    </button>
                  )}
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>ERP Seri</th>
                        <th>Ürün / SKU</th>
                        <th>Kalite &amp; KK Notu</th>
                        <th>Konum</th>
                        <th style={{ textAlign: 'right' }}>Onaylı Fiyat</th>
                        <th style={{ textAlign: 'right' }}>İşlemler</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inventoryQ.data!.map((u) => {
                        const isShelf = u.location?.type === 'STORE_SHELF';
                        const targetShelf = storeShelfLocations[0];
                        const targetBackroom = storeBackroomLocations[0];
                        return (
                          <tr key={u.id}>
                            <td>
                              <span className="code-pill">{u.erpSerial}</span>
                            </td>
                            <td>
                              <div style={{ fontWeight: 500 }}>{u.variant.product.name}</div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                SKU: {u.variant.sku}
                                {u.barcodeCode ? ` · Barkod: ${u.barcodeCode}` : ''}
                              </div>
                            </td>
                            <td>
                              <span className="badge">{u.qcGrade ?? '—'}</span>
                              <div className="muted" style={{ fontSize: 12, marginTop: 3, maxWidth: 260 }}>
                                {u.qcNotes || 'KK notu yok'}
                              </div>
                            </td>
                            <td>
                              <span className={`badge ${isShelf ? 'ACTIVE' : 'DRAFT'}`}>
                                {u.location?.code ?? '—'}
                              </span>
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                                {u.location ? LOCATION_TYPE_TR[u.location.type] ?? u.location.type : '—'}
                              </div>
                            </td>
                            <td className="store-num" style={{ textAlign: 'right', fontWeight: 600 }}>
                              {formatTry(u.effectivePrice)}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                {canApproveDiscount && (
                                  <button
                                    type="button"
                                    className="secondary sm"
                                    onClick={() => {
                                      setModalErr('');
                                      setPriceInput(u.effectivePrice != null ? String(u.effectivePrice) : '');
                                      setPriceNote('');
                                      setPriceModalUnit(u);
                                    }}
                                  >
                                    Fiyat Belirle
                                  </button>
                                )}
                                {canRequestDiscount && (
                                  <button
                                    type="button"
                                    className="secondary sm"
                                    onClick={() => {
                                      setModalErr('');
                                      setDiscountRequestedPrice('');
                                      setDiscountReason('');
                                      setDiscountModalUnit(u);
                                    }}
                                  >
                                    İndirim Talep Et
                                  </button>
                                )}
                                {canDispatch && !isShelf && targetShelf && (
                                  <button
                                    type="button"
                                    className="secondary sm"
                                    disabled={moveUnitMut.isPending}
                                    onClick={() =>
                                      moveUnitMut.mutate({ unitId: u.id, targetLocationId: targetShelf.id })
                                    }
                                  >
                                    Vitrine Al
                                  </button>
                                )}
                                {canDispatch && isShelf && targetBackroom && (
                                  <button
                                    type="button"
                                    className="secondary sm"
                                    disabled={moveUnitMut.isPending}
                                    onClick={() =>
                                      moveUnitMut.mutate({ unitId: u.id, targetLocationId: targetBackroom.id })
                                    }
                                  >
                                    Depoya Çek
                                  </button>
                                )}
                                {canSell && (
                                  <button
                                    type="button"
                                    className="primary sm"
                                    onClick={() => {
                                      setSaleSerial(u.erpSerial);
                                      setSalePrice(u.effectivePrice != null ? String(u.effectivePrice) : '');
                                      setActiveTab('pos');
                                    }}
                                  >
                                    Satış Yap
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* 2. Sekme: Stok Sorgula & TechCity Depo */}
          {activeTab === 'lookup' && (
            <section id="store-panel-lookup" role="tabpanel" aria-labelledby="store-tab-lookup" className="store-page">
              <div className="card">
                <h2 style={{ marginBottom: 10 }}>Çift Depo Stok Sorgulama (Mağaza + TechCity Depo)</h2>
                <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
                  ERP seri numarası veya EAN barkod okutarak ürünün hem fiziksel mağaza deposundaki hem de TechCity ana deposundaki stok durumunu ve kalite notlarını anında kontrol edin.
                </p>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSubmittedLookup(lookupInput.trim());
                  }}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}
                >
                  <div style={{ flex: '1 1 280px' }}>
                    <label htmlFor="dual-lookup-input">ERP Seri veya EAN Barkod</label>
                    <input
                      id="dual-lookup-input"
                      type="search"
                      placeholder="Seri no veya EAN barkod okutun / girin..."
                      value={lookupInput}
                      onChange={(e) => setLookupInput(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="primary">
                    Stok Kontrol Et
                  </button>
                </form>

                {submittedLookup && lookupQ.isLoading && (
                  <p className="muted" style={{ marginTop: 12 }}>
                    Depolar sorgulanıyor...
                  </p>
                )}

                {lookupQ.data && (
                  <div className="store-dual-grid" style={{ marginTop: 16 }}>
                    <div className="card" style={{ marginBottom: 0 }}>
                      <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>
                        Fiziksel Mağaza Deposu ({lookupQ.data.store?.unitCount ?? 0})
                      </h3>
                      <EanStockTable side={lookupQ.data.store} emptyText="Mağaza deposunda eşleşen ürün bulunamadı." />
                    </div>

                    <div className="card" style={{ marginBottom: 0 }}>
                      <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>
                        TechCity Ana Depo ({lookupQ.data.hq?.unitCount ?? 0})
                      </h3>
                      <EanStockTable
                        side={lookupQ.data.hq}
                        showWarehouse
                        emptyText="TechCity ana depoda eşleşen satılabilir ürün yok."
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* TechCity Depo Salt-Okunur Stok Listesi */}
              <div className="card">
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 10,
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 12,
                  }}
                >
                  <h2>TechCity Depo Güncel Stok Durumu</h2>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <label htmlFor="hq-browse-grade" style={{ margin: 0 }}>
                      Kalite
                    </label>
                    <select
                      id="hq-browse-grade"
                      value={hqBrowseGrade}
                      onChange={(e) => setHqBrowseGrade(e.target.value)}
                    >
                      <option value="">Tümü</option>
                      {['A', 'B', 'C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5'].map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label="TechCity depoda ara"
                      type="search"
                      placeholder="Seri, barkod, SKU veya ürün..."
                      value={hqBrowseSearch}
                      onChange={(e) => setHqBrowseSearch(e.target.value)}
                      style={{ minWidth: 220 }}
                    />
                  </div>
                </div>

                <EanStockTable
                  side={hqStockQ.data?.hq}
                  loading={hqStockQ.isLoading}
                  showWarehouse
                  emptyText="TechCity depoda eşleşen satılabilir ürün bulunamadı."
                />
              </div>
            </section>
          )}

          {/* 3. Sekme: Kasa / Hızlı Satış */}
          {activeTab === 'pos' && (
            <section id="store-panel-pos" role="tabpanel" aria-labelledby="store-tab-pos">
              <div className="store-split-grid">
                {canSell && (
                  <form className="card" onSubmit={handleSaleSubmit}>
                    <h2 style={{ marginBottom: 12 }}>Kasa Satış İşlemi</h2>

                    {!canApproveDiscount && (
                      <div className="info-banner" style={{ fontSize: 12.5, marginBottom: 12 }}>
                        Mağaza personeli ürün fiyatını değiştiremez. Ürünler yalnızca onaylı fiyattan satılır; indirim gerektiğinde İndirim Talebi oluşturabilirsiniz.
                      </div>
                    )}

                    <div className="field">
                      <label htmlFor="pos-serial">ERP Seri Numarası</label>
                      <input
                        id="pos-serial"
                        type="text"
                        placeholder="Mağazadaki cihazın ERP seri no"
                        value={saleSerial}
                        onChange={(e) => setSaleSerial(e.target.value)}
                      />
                      {matchedPosUnit && (
                        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                          {matchedPosUnit.variant.product.name} · Kalite:{' '}
                          <strong>{matchedPosUnit.qcGrade ?? '—'}</strong>
                          {matchedPosUnit.qcNotes ? ` (${matchedPosUnit.qcNotes})` : ''}
                        </div>
                      )}
                    </div>

                    <div className="row">
                      <div className="field">
                        <label htmlFor="pos-price">
                          Satış Fiyatı (₺) {!canApproveDiscount && '(Kilitli)'}
                        </label>
                        <input
                          id="pos-price"
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder={canApproveDiscount ? '0.00' : 'Seri no girildiğinde otomatik gelir'}
                          value={salePrice}
                          readOnly={!canApproveDiscount}
                          onChange={(e) => {
                            if (canApproveDiscount) setSalePrice(e.target.value);
                          }}
                        />
                        {!canApproveDiscount && matchedPosUnit && (
                          <button
                            type="button"
                            className="secondary sm"
                            style={{ marginTop: 6 }}
                            onClick={() => {
                              setModalErr('');
                              setDiscountRequestedPrice('');
                              setDiscountReason('');
                              setDiscountModalUnit(matchedPosUnit);
                            }}
                          >
                            Bu Ürün İçin İndirim Talep Et
                          </button>
                        )}
                      </div>

                      <div className="field">
                        <label htmlFor="pos-payment">Ödeme Yöntemi</label>
                        <select
                          id="pos-payment"
                          value={salePaymentMethod}
                          onChange={(e) =>
                            setSalePaymentMethod(e.target.value as 'CASH' | 'CARD' | 'TRANSFER' | 'MIXED')
                          }
                        >
                          <option value="CARD">Kredi / Banka Kartı</option>
                          <option value="CASH">Nakit</option>
                          <option value="TRANSFER">Havale / EFT</option>
                          <option value="MIXED">Karma Ödeme</option>
                        </select>
                      </div>
                    </div>

                    <div className="row">
                      <div className="field">
                        <label htmlFor="pos-customer">Müşteri Adı</label>
                        <input
                          id="pos-customer"
                          type="text"
                          placeholder="İsteğe bağlı"
                          value={saleCustomerName}
                          onChange={(e) => setSaleCustomerName(e.target.value)}
                        />
                      </div>

                      <div className="field">
                        <label htmlFor="pos-phone">Telefon</label>
                        <input
                          id="pos-phone"
                          type="tel"
                          placeholder="05XX..."
                          value={saleCustomerPhone}
                          onChange={(e) => setSaleCustomerPhone(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="field">
                      <label htmlFor="pos-note">Not</label>
                      <input
                        id="pos-note"
                        type="text"
                        placeholder="Garanti / kasa fişi notu"
                        value={saleNote}
                        onChange={(e) => setSaleNote(e.target.value)}
                      />
                    </div>

                    <button
                      type="submit"
                      className="primary"
                      style={{ width: '100%' }}
                      disabled={createSaleMut.isPending}
                    >
                      {createSaleMut.isPending ? 'Kaydediliyor...' : 'Satışı Tamamla'}
                    </button>
                  </form>
                )}

                <div className="card">
                  <h2 style={{ marginBottom: 12 }}>Son Mağaza Satışları</h2>
                  {salesQ.isLoading ? (
                    <p className="muted">Satış geçmişi yükleniyor...</p>
                  ) : (salesQ.data?.length ?? 0) === 0 ? (
                    <div className="store-empty">Bu mağazada henüz satış kaydı bulunmuyor.</div>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Satış No</th>
                            <th>Cihaz / Ürün</th>
                            <th>Ödeme</th>
                            <th>Müşteri</th>
                            <th style={{ textAlign: 'right' }}>Tutar</th>
                            <th>Tarih</th>
                          </tr>
                        </thead>
                        <tbody>
                          {salesQ.data!.map((s) => (
                            <tr key={s.id}>
                              <td>
                                <span className="code-pill">{s.saleNo}</span>
                              </td>
                              <td>
                                <div style={{ fontWeight: 500 }}>{s.unit.variant.product.name}</div>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  Seri: {s.unit.erpSerial} · {s.unit.variant.sku}
                                </div>
                              </td>
                              <td>{PAYMENT_METHOD_TR[s.paymentMethod]}</td>
                              <td>
                                {s.customerName || '—'}
                                {s.customerPhone && (
                                  <div className="muted" style={{ fontSize: 11.5 }}>
                                    {s.customerPhone}
                                  </div>
                                )}
                              </td>
                              <td className="store-num" style={{ textAlign: 'right', fontWeight: 600 }}>
                                {formatTry(s.salePrice)}
                              </td>
                              <td className="store-num">{formatDateTime(s.soldAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* 4. Sekme: İndirim Talepleri */}
          {activeTab === 'discounts' && (
            <section id="store-panel-discounts" role="tabpanel" aria-labelledby="store-tab-discounts" className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <h2>İndirim ve Fiyat Onay Talepleri</h2>
                  <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                    Mağaza personeli indirim talebi oluşturur; Satın Alma veya yetkili yöneticiler talebi onaylar ya da karşı fiyat belirler.
                  </p>
                </div>
              </div>

              {discountsQ.isLoading ? (
                <p className="muted">İndirim talepleri yükleniyor...</p>
              ) : (discountsQ.data?.length ?? 0) === 0 ? (
                <div className="store-empty">
                  Henüz indirim talebi bulunmuyor. Mağaza Stoğu sekmesinden bir ürün için &quot;İndirim Talep Et&quot; butonunu kullanabilirsiniz.
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Talep No</th>
                        <th>Ürün / Seri / Kalite</th>
                        <th style={{ textAlign: 'right' }}>Mevcut</th>
                        <th style={{ textAlign: 'right' }}>Talep</th>
                        <th style={{ textAlign: 'right' }}>Onaylı Fiyat</th>
                        <th>Gerekçe</th>
                        <th>Durum</th>
                        {canApproveDiscount && <th style={{ textAlign: 'right' }}>İşlem</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {discountsQ.data!.map((req) => {
                        const statusClass =
                          req.status === 'APPROVED' || req.status === 'COUNTER_APPROVED'
                            ? 'ACTIVE'
                            : req.status === 'REJECTED'
                              ? 'ARCHIVED'
                              : 'DRAFT';
                        return (
                          <tr key={req.id}>
                            <td>
                              <span className="code-pill">{req.requestNo}</span>
                            </td>
                            <td>
                              <div style={{ fontWeight: 500 }}>{req.unit.variant.product.name}</div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                Seri: {req.unit.erpSerial} · Kalite: {req.unit.qcGrade ?? '—'}
                              </div>
                            </td>
                            <td className="store-num" style={{ textAlign: 'right' }}>
                              {formatTry(req.currentPrice)}
                            </td>
                            <td className="store-num" style={{ textAlign: 'right', fontWeight: 600 }}>
                              {formatTry(req.requestedPrice)}
                            </td>
                            <td className="store-num" style={{ textAlign: 'right', fontWeight: 600 }}>
                              {formatTry(req.approvedPrice)}
                            </td>
                            <td style={{ maxWidth: 240 }}>
                              <div>{req.reason}</div>
                              {req.reviewNote && (
                                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                                  Yanıt: {req.reviewNote}
                                </div>
                              )}
                            </td>
                            <td>
                              <span className={`badge ${statusClass}`}>{DISCOUNT_STATUS_TR[req.status]}</span>
                            </td>
                            {canApproveDiscount && (
                              <td style={{ textAlign: 'right' }}>
                                {req.status === 'PENDING' && (
                                  <button
                                    type="button"
                                    className="primary sm"
                                    onClick={() => {
                                      setModalErr('');
                                      setReviewDecision('APPROVE');
                                      setReviewApprovedPrice(String(req.requestedPrice));
                                      setReviewNote('');
                                      setReviewModalReq(req);
                                    }}
                                  >
                                    Değerlendir
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === 'requests' && (
            <StoreRequestsPanel
              store={activeStore}
              me={me}
              canRequest={canRequestStock}
              canDispatch={canDispatch}
              onOpenTransfer={(id) => {
                setFocusTransferId(id);
                setActiveTab('transfers');
              }}
            />
          )}
          {activeTab === 'service' && <StoreServicePanel storeId={activeStore.id} canCreate={canOpenService} />}
          {activeTab === 'counts' && (
            <StoreCountPanel
              key={`${activeStore.id}:${focusCountId ?? ''}`}
              storeId={activeStore.id}
              canCount={canCount}
              canManage={canManageCount}
              focusCountId={focusCountId}
            />
          )}

          {/* 5. Sekme: Okutmalı sevkiyat süreci */}
          {activeTab === 'transfers' && (
            <StoreTransfersPanel
              store={activeStore}
              me={me}
              focusTransferId={focusTransferId}
              onFocusTransfer={setFocusTransferId}
            />
          )}

          {/* 6. Sekme: Mağaza Depo & Raflar (Sadece Yetkili Depo/Yönetim Rollerine Görünür) */}
          {canDispatch && activeTab === 'locations' && (
            <section id="store-panel-locations" role="tabpanel" aria-labelledby="store-tab-locations">
              <div className="store-split-grid">
                <form
                  className="card"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setFormErr('');
                    if (!newLocCode.trim()) {
                      setFormErr('Raf / alan kodu girin (ör. MAG01-RAF-2).');
                      return;
                    }
                    addLocationMut.mutate();
                  }}
                >
                  <h2 style={{ marginBottom: 12 }}>Mağaza Deposuna Raf Ekle</h2>

                  <div className="field">
                    <label htmlFor="loc-code-input">Raf / Alan Kodu</label>
                    <input
                      id="loc-code-input"
                      type="text"
                      placeholder="Örn: MAG01-VITRIN-2"
                      value={newLocCode}
                      onChange={(e) => setNewLocCode(e.target.value)}
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="loc-type-select">Alan Tipi</label>
                    <select
                      id="loc-type-select"
                      value={newLocType}
                      onChange={(e) => setNewLocType(e.target.value as 'STORE_SHELF' | 'STORE_BACKROOM')}
                    >
                      <option value="STORE_SHELF">Mağaza Vitrin / Satış Alanı</option>
                      <option value="STORE_BACKROOM">Mağaza Arka Depo</option>
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="loc-cap-input">Kapasite (Adet)</label>
                    <input
                      id="loc-cap-input"
                      type="number"
                      min="1"
                      placeholder="İsteğe bağlı"
                      value={newLocCapacity}
                      onChange={(e) => setNewLocCapacity(e.target.value)}
                    />
                  </div>

                  <button
                    type="submit"
                    className="primary"
                    style={{ width: '100%' }}
                    disabled={addLocationMut.isPending}
                  >
                    {addLocationMut.isPending ? 'Ekleniyor...' : 'Rafı Ekle'}
                  </button>
                </form>

                <div className="card">
                  <h2 style={{ marginBottom: 12 }}>
                    {activeStore.warehouse.name} — Raflar ({activeStore.warehouse.locations.length})
                  </h2>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Raf Kodu</th>
                          <th>Alan Tipi</th>
                          <th style={{ textAlign: 'right' }}>Mevcut Stok</th>
                          <th style={{ textAlign: 'right' }}>Kapasite</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeStore.warehouse.locations.map((loc) => (
                          <tr key={loc.id}>
                            <td>
                              <span className="code-pill">{loc.code}</span>
                            </td>
                            <td>
                              <span className={`badge ${loc.type === 'STORE_SHELF' ? 'ACTIVE' : 'DRAFT'}`}>
                                {LOCATION_TYPE_TR[loc.type] ?? loc.type}
                              </span>
                            </td>
                            <td className="store-num" style={{ textAlign: 'right', fontWeight: 600 }}>
                              {loc._count.units}
                            </td>
                            <td className="store-num" style={{ textAlign: 'right' }}>
                              {loc.capacity ?? '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </section>
          )}
        </>
      )}

      {/* İndirim Talebi Modalı */}
      {discountModalUnit && (
        <Modal
          title={`İndirim Talebi Oluştur · ${discountModalUnit.erpSerial}`}
          subtitle={`${discountModalUnit.variant.product.name} · Mevcut Onaylı Fiyat: ${formatTry(discountModalUnit.effectivePrice)}`}
          onClose={() => {
            setModalErr('');
            setDiscountModalUnit(null);
          }}
          maxWidth={480}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setModalErr('');
              const p = Number(discountRequestedPrice);
              if (!discountRequestedPrice.trim() || !Number.isFinite(p) || p < 0) {
                setModalErr('Geçerli bir indirimli fiyat (₺) girin.');
                return;
              }
              if (discountReason.trim().length < 3) {
                setModalErr('İndirim gerekçesini en az 3 karakter olarak belirtin.');
                return;
              }
              createDiscountMut.mutate();
            }}
          >
            {modalErr && (
              <div className="error" role="alert" style={{ marginBottom: 12 }}>
                {modalErr}
              </div>
            )}

            <div className="field">
              <label htmlFor="disc-req-price">Talep Edilen Fiyat (₺)</label>
              <input
                id="disc-req-price"
                type="number"
                min="0"
                step="0.01"
                autoFocus
                placeholder="Örn: 8500"
                value={discountRequestedPrice}
                onChange={(e) => setDiscountRequestedPrice(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="disc-req-reason">İndirim Gerekçesi</label>
              <textarea
                id="disc-req-reason"
                rows={3}
                placeholder="Müşteri pazarlığı, kozmetik kusur, teşhir indirimi vb."
                value={discountReason}
                onChange={(e) => setDiscountReason(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="secondary" onClick={() => setDiscountModalUnit(null)}>
                Vazgeç
              </button>
              <button type="submit" className="primary" disabled={createDiscountMut.isPending}>
                {createDiscountMut.isPending ? 'Gönderiliyor...' : 'Talebi Gönder'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Yetkili Fiyat Belirleme Modalı */}
      {priceModalUnit && canApproveDiscount && (
        <Modal
          title={`Mağaza Satış Fiyatı Belirle · ${priceModalUnit.erpSerial}`}
          subtitle={priceModalUnit.variant.product.name}
          onClose={() => {
            setModalErr('');
            setPriceModalUnit(null);
          }}
          maxWidth={440}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setModalErr('');
              const p = Number(priceInput);
              if (!priceInput.trim() || !Number.isFinite(p) || p < 0) {
                setModalErr('Geçerli bir satış fiyatı (₺) girin.');
                return;
              }
              setUnitPriceMut.mutate();
            }}
          >
            {modalErr && (
              <div className="error" role="alert" style={{ marginBottom: 12 }}>
                {modalErr}
              </div>
            )}

            <div className="field">
              <label htmlFor="set-unit-price">Onaylı Mağaza Satış Fiyatı (₺)</label>
              <input
                id="set-unit-price"
                type="number"
                min="0"
                step="0.01"
                autoFocus
                value={priceInput}
                onChange={(e) => setPriceInput(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="set-unit-price-note">Not</label>
              <input
                id="set-unit-price-note"
                type="text"
                placeholder="İsteğe bağlı fiyat notu"
                value={priceNote}
                onChange={(e) => setPriceNote(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="secondary" onClick={() => setPriceModalUnit(null)}>
                Vazgeç
              </button>
              <button type="submit" className="primary" disabled={setUnitPriceMut.isPending}>
                {setUnitPriceMut.isPending ? 'Kaydediliyor...' : 'Fiyatı Kaydet'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* İndirim Talebi Değerlendirme Modalı */}
      {reviewModalReq && canApproveDiscount && (
        <Modal
          title={`İndirim Talebini Değerlendir · ${reviewModalReq.requestNo}`}
          subtitle={`${reviewModalReq.unit.variant.product.name} · Mevcut: ${formatTry(reviewModalReq.currentPrice)} → Talep: ${formatTry(reviewModalReq.requestedPrice)}`}
          onClose={() => {
            setModalErr('');
            setReviewModalReq(null);
          }}
          maxWidth={480}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setModalErr('');
              if (reviewDecision === 'COUNTER') {
                const p = Number(reviewApprovedPrice);
                if (!reviewApprovedPrice.trim() || !Number.isFinite(p) || p < 0) {
                  setModalErr('Karşı fiyat için geçerli bir tutar (₺) girin.');
                  return;
                }
              }
              reviewDiscountMut.mutate();
            }}
          >
            {modalErr && (
              <div className="error" role="alert" style={{ marginBottom: 12 }}>
                {modalErr}
              </div>
            )}

            <div className="field">
              <label htmlFor="review-decision">Karar</label>
              <select
                id="review-decision"
                value={reviewDecision}
                onChange={(e) => setReviewDecision(e.target.value as 'APPROVE' | 'COUNTER' | 'REJECT')}
              >
                <option value="APPROVE">Talep Edilen Fiyatı Onayla ({formatTry(reviewModalReq.requestedPrice)})</option>
                <option value="COUNTER">Daha Uygun Karşı Fiyat Belirle</option>
                <option value="REJECT">Talebi Reddet</option>
              </select>
            </div>

            {reviewDecision === 'COUNTER' && (
              <div className="field">
                <label htmlFor="review-counter-price">Onaylanan Karşı Fiyat (₺)</label>
                <input
                  id="review-counter-price"
                  type="number"
                  min="0"
                  step="0.01"
                  autoFocus
                  value={reviewApprovedPrice}
                  onChange={(e) => setReviewApprovedPrice(e.target.value)}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="review-note">Değerlendirme Notu</label>
              <input
                id="review-note"
                type="text"
                placeholder="Mağaza personeline not"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="secondary" onClick={() => setReviewModalReq(null)}>
                Vazgeç
              </button>
              <button type="submit" className="primary" disabled={reviewDiscountMut.isPending}>
                {reviewDiscountMut.isPending ? 'Kaydediliyor...' : 'Kararı Kaydet'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
