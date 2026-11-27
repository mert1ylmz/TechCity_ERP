import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import {
  SendToMarketplaceModal,
  SendToMarketplaceVariantOption,
} from '../components/SendToMarketplaceModal';

type Channel = 'TRENDYOL' | 'HEPSIBURADA' | 'N11' | 'IDEFIX' | 'AMAZON';
type TabKey = 'overview' | 'products' | 'orders' | 'returns' | 'settings';
type ProductsSubTab = 'warehouse' | 'listings';
type OrdersSubTab = 'list' | 'invoices' | 'profitability';
type SettingsSubTab = 'accounts' | 'mappings' | 'advanced';
type QcGrade = 'A' | 'B' | 'C' | 'D1' | 'D2' | 'D3';

interface ProfitabilityRow {
  accountId: string;
  channel: Channel;
  storeName: string;
  ordersCount: number;
  shippedCount: number;
  cancelledCount: number;
  returnsCount: number;
  returnRatePct: number;
  grossRevenueTry: number;
  avgCommissionPct: number;
  estimatedCommissionTry: number;
  estimatedNetTry: number;
}

interface PendingInvoiceOrderRow {
  id: string;
  externalOrderId: string;
  externalOrderNumber?: string | null;
  status: string;
  totalAmount?: string | number | null;
  account: { id: string; channel: Channel; storeName: string };
  packages: Array<{ id: string; externalPackageId: string; status: string; trackingNumber?: string | null }>;
  invoices: Array<{ id: string; status: string; lastError?: string | null }>;
}

interface MarketplaceInvoiceRow {
  id: string;
  orderId: string;
  packageId?: string | null;
  invoiceType: 'E_ARSIV' | 'E_FATURA';
  invoiceNumber: string;
  ettn?: string | null;
  publicUrl?: string | null;
  status: 'PENDING' | 'ISSUED' | 'SENT' | 'FAILED';
  sentToMarketplaceAt?: string | null;
  lastError?: string | null;
  createdAt: string;
  order: {
    id: string;
    externalOrderId: string;
    externalOrderNumber?: string | null;
    totalAmount?: string | number | null;
    account: { id: string; channel: Channel; storeName: string };
  };
}

interface MarketplaceReturnRow {
  id: string;
  accountId: string;
  externalClaimId: string;
  externalOrderId?: string | null;
  status: string;
  decision: string;
  reasonCode?: string | null;
  reasonText?: string | null;
  decisionNote?: string | null;
  createdAt: string;
  account: { id: string; channel: Channel; storeName: string };
  order?: { id: string; externalOrderId: string; externalOrderNumber?: string | null } | null;
  items: Array<{
    id: string;
    externalSku?: string | null;
    externalBarcode?: string | null;
    productName?: string | null;
    quantity: number;
    receivedAt?: string | null;
    qcGradeAfterReturn?: string | null;
    unit?: { id: string; erpSerial: string; status: string; qcGrade?: string | null } | null;
  }>;
}

interface ErpCategoryRow {
  id: string;
  name: string;
  parentId?: string | null;
}

interface ExternalCategoryRow {
  externalCategoryId: string;
  name: string;
  path: string;
  isLeaf: boolean;
}

interface ExternalAttributeRow {
  externalAttributeId: string;
  name: string;
  isRequired: boolean;
  allowCustomValue?: boolean;
  values?: Array<{ id: string; name: string }>;
}

interface CategoryMappingRow {
  id: string;
  channel: Channel;
  categoryId: string;
  externalCategoryId: string;
  externalCategoryPath: string;
  shipmentTemplate?: string | null;
  preparingDay: number;
  category: { id: string; name: string };
  attributeMappings: Array<{
    id: string;
    externalAttributeId: string;
    externalAttributeName: string;
    isRequired: boolean;
    erpAttributeKey?: string | null;
    defaultValue?: string | null;
  }>;
}

interface PublishValidationResp {
  ready: boolean;
  blockers: string[];
  warnings: string[];
  payloadPreview: unknown;
}

interface MarketplaceDashboardSummary {
  accounts: { total: number; active: number; validatedOk: number; killSwitchOn: number };
  listings: { total: number; enabled: number; paused: number; withErrors: number };
  orders: {
    total: number;
    pendingFulfillment: number;
    stockShortage: number;
    shipped: number;
    cancelled: number;
    totalRevenueTry: number;
  };
  returns: { total: number; pendingDecision: number; approved: number; rejected: number };
  jobs: { queued: number; submitted: number; failed: number; dlq: number; completed24h: number };
  apiHealth24h: { totalCalls: number; errorCalls: number; avgLatencyMs: number };
}

interface MarketplaceAccountRow {
  id: string;
  channel: Channel;
  storeName: string;
  isActive: boolean;
  isKillSwitchOn: boolean;
  credentialsHint: string;
  defaultSafetyStock: number;
  defaultAllowedGrades: string[];
  lastValidatedAt?: string | null;
  lastValidationOk?: boolean | null;
  lastValidationMessage?: string | null;
  _count?: { listings: number; syncJobs: number; apiLogs: number };
}

interface MarketplaceListingRow {
  id: string;
  accountId: string;
  variantId?: string | null;
  equivalenceGroupId?: string | null;
  publishMode: string;
  externalProductId?: string | null;
  externalSku?: string | null;
  externalBarcode?: string | null;
  listingStatus: string;
  isEnabled: boolean;
  allowedGrades: string[];
  safetyStock: number;
  stockVersion: number;
  minAllowedPrice?: string | number | null;
  lastSyncedStock?: number | null;
  lastSyncedPrice?: string | number | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  poolQty: number;
  publishableQty: number;
  stockBlockedReason?: string;
  computedPrice: number;
  computedListPrice: number;
  guardrailStatus: string;
  guardrailReason?: string;
  readinessIssues: string[];
  account: { id: string; channel: Channel; storeName: string; isKillSwitchOn: boolean };
  variant?: {
    id: string;
    sku: string;
    name: string;
    salePrice?: string | number | null;
    product?: { id: string; name: string; status: string };
  } | null;
  equivalenceGroup?: {
    id: string;
    altCode: string;
    canonicalName: string;
    unifiedSalePrice?: string | number | null;
  } | null;
}

interface MarketplaceOrderRow {
  id: string;
  accountId: string;
  externalOrderId: string;
  externalOrderNumber?: string | null;
  status: string;
  totalAmount?: string | number | null;
  orderedAt?: string | null;
  account: { id: string; channel: Channel; storeName: string };
  packages: Array<{
    id: string;
    externalPackageId: string;
    status: string;
    carrierCode?: string | null;
    trackingNumber?: string | null;
  }>;
  items: Array<{
    id: string;
    externalSku?: string | null;
    externalBarcode?: string | null;
    productName?: string | null;
    quantity: number;
    cancelledQty: number;
    variant?: { sku: string; name: string } | null;
    allocations: Array<{
      id: string;
      pickedAt?: string | null;
      packedAt?: string | null;
      shippedAt?: string | null;
      unit: { id: string; erpSerial: string; qcGrade?: string | null; status: string };
    }>;
  }>;
}

interface CatalogProductSummary {
  id: string;
  name: string;
  status?: string;
  stock?: { physical: number; sellable: number; expected: number; total: number };
  variants: Array<{
    id: string;
    sku: string;
    name: string;
    salePrice?: string | number | null;
    barcodes?: Array<{ code: string; verified?: boolean }>;
  }>;
}

interface EquivalenceGroupSummary {
  id: string;
  altCode: string;
  canonicalName: string;
  unifiedSalePrice?: string | number | null;
}

interface RemoteProductRow {
  externalProductId?: string;
  stockCode?: string;
  barcode?: string;
  title: string;
  salePrice?: number;
  listPrice?: number;
  quantity?: number;
  status?: string;
}

interface RemoteOrderRow {
  externalOrderId: string;
  externalOrderNumber?: string;
  externalPackageId?: string;
  status: string;
  totalAmount?: number;
  orderedAt?: string;
  items: Array<{ stockCode?: string; barcode?: string; productName?: string; quantity: number }>;
}

interface SyncJobRow {
  id: string;
  jobType: string;
  direction: string;
  priority: number;
  idempotencyKey: string;
  externalBatchId?: string | null;
  status: string;
  retryCount: number;
  maxAttempts: number;
  errorSummary?: string | null;
  createdAt: string;
  account?: { id: string; storeName: string; channel: Channel };
}

interface ApiLogRow {
  id: string;
  channel: Channel;
  method: string;
  endpoint: string;
  httpStatus?: number | null;
  latencyMs: number;
  errorCategory?: string | null;
  correlationId: string;
  requestMaskedJson?: unknown;
  responseMaskedJson?: unknown;
  createdAt: string;
}

const ALL_GRADES: QcGrade[] = ['A', 'B', 'C', 'D1', 'D2', 'D3'];

export function MarketplacePanel({ me }: { me: Me }) {
  const qc = useQueryClient();
  const canManage = me.permissions.includes('marketplace.manage') || me.permissions.includes('user.manage');
  const canFulfill = canManage || me.permissions.includes('marketplace.fulfill');
  const canDecideReturns = canManage || me.permissions.includes('marketplace.returns_decide');
  const [tab, setTab] = useState<TabKey>('overview');
  const [productsSubTab, setProductsSubTab] = useState<ProductsSubTab>('warehouse');
  const [ordersSubTab, setOrdersSubTab] = useState<OrdersSubTab>('list');
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('accounts');
  const [warehouseSearch, setWarehouseSearch] = useState('');
  const [sendProductTarget, setSendProductTarget] = useState<{
    productName: string;
    variants: SendToMarketplaceVariantOption[];
  } | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [listingSearch, setListingSearch] = useState('');
  const [listingAccountFilter, setListingAccountFilter] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [returnModal, setReturnModal] = useState<{
    accountId: string;
    externalClaimId: string;
    externalOrderId: string;
    reasonText: string;
    externalSku: string;
    productName: string;
  } | null>(null);
  const [returnSerialByItem, setReturnSerialByItem] = useState<Record<string, string>>({});

  // Hesap Ekle/Düzenle Modal
  const [accountModal, setAccountModal] = useState<{
    id?: string;
    channel: Channel;
    storeName: string;
    appKey: string;
    appSecret: string;
    supplierId: string;
    vendorId: string;
    apiKey: string;
    apiSecret: string;
    merchantId: string;
    serviceKey: string;
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    marketplaceId: string;
    userAgent: string;
    defaultSafetyStock: string;
  } | null>(null);

  const [invoiceModal, setInvoiceModal] = useState<{
    orderId: string;
    orderNumber: string;
    packageId?: string;
    invoiceType: 'E_ARSIV' | 'E_FATURA';
    invoiceNumber: string;
    ettn: string;
    publicUrl: string;
    sendImmediately: boolean;
  } | null>(null);

  // Listeleme Oluşturma Modal
  const [listingModal, setListingModal] = useState<{
    accountId: string;
    targetType: 'variant' | 'group';
    variantId: string;
    equivalenceGroupId: string;
    externalSku: string;
    externalBarcode: string;
    safetyStock: string;
    minAllowedPrice: string;
    allowedGrades: QcGrade[];
    isEnabled: boolean;
  } | null>(null);

  // Canlı Önizleme Modal
  const [previewAccount, setPreviewAccount] = useState<MarketplaceAccountRow | null>(null);
  const [previewKind, setPreviewKind] = useState<'products' | 'orders'>('products');

  // Sipariş Toplama & Kargo Inputları
  const [pickSerialByOrder, setPickSerialByOrder] = useState<Record<string, string>>({});
  const [shipTrackingByPkg, setShipTrackingByPkg] = useState<Record<string, string>>({});

  // Yayınlama Ön Kontrol Modal (Faz 2)
  const [publishListingId, setPublishListingId] = useState<string | null>(null);
  const [softLaunchZeroStock, setSoftLaunchZeroStock] = useState(true);

  // Kategori & Özellik Mapping Durumları (Faz 2)
  const [mapAccountId, setMapAccountId] = useState('');
  const [mapErpCategoryId, setMapErpCategoryId] = useState('');
  const [extCatSearch, setExtCatSearch] = useState('');
  const [extCatQueryTrigger, setExtCatQueryTrigger] = useState('');
  const [selectedExtCat, setSelectedExtCat] = useState<ExternalCategoryRow | null>(null);
  const [shipmentTemplate, setShipmentTemplate] = useState('1');
  const [preparingDay, setPreparingDay] = useState('3');
  const [attrDraftById, setAttrDraftById] = useState<
    Record<string, { erpAttributeKey: string; defaultValue: string }>
  >({});

  // Filtreler
  const [jobStatusFilter, setJobStatusFilter] = useState('');
  const [logChannelFilter, setLogChannelFilter] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const dashboardQ = useQuery({
    queryKey: ['mp-dashboard'],
    queryFn: () => api<MarketplaceDashboardSummary>('/marketplace/dashboard'),
  });

  const accountsQ = useQuery({
    queryKey: ['mp-accounts'],
    queryFn: () => api<MarketplaceAccountRow[]>('/marketplace/accounts'),
  });

  const listingsQ = useQuery({
    queryKey: ['mp-listings'],
    queryFn: () => api<MarketplaceListingRow[]>('/marketplace/listings'),
    enabled: tab === 'products' || tab === 'overview',
  });

  const warehouseProductsQ = useQuery({
    queryKey: ['mp-warehouse-products', warehouseSearch],
    queryFn: () =>
      api<{ items?: CatalogProductSummary[] } | CatalogProductSummary[]>(
        `/catalog/products?page=1${warehouseSearch.trim() ? `&search=${encodeURIComponent(warehouseSearch.trim())}` : ''}`,
      ),
    enabled: tab === 'products' && productsSubTab === 'warehouse',
  });

  const ordersQ = useQuery({
    queryKey: ['mp-orders'],
    queryFn: () => api<MarketplaceOrderRow[]>('/marketplace/orders'),
    enabled: tab === 'orders' && ordersSubTab === 'list',
  });

  const returnsQ = useQuery({
    queryKey: ['mp-returns'],
    queryFn: () => api<MarketplaceReturnRow[]>('/marketplace/returns'),
    enabled: tab === 'returns',
  });

  const catalogProductsQ = useQuery({
    queryKey: ['mp-catalog-products'],
    queryFn: () => api<{ items?: CatalogProductSummary[] } | CatalogProductSummary[]>('/catalog/products?limit=100'),
    enabled: Boolean(listingModal),
  });

  const eqGroupsQ = useQuery({
    queryKey: ['mp-eq-groups'],
    queryFn: () => api<EquivalenceGroupSummary[]>('/catalog/equivalence'),
    enabled: Boolean(listingModal),
  });

  const jobsQ = useQuery({
    queryKey: ['mp-jobs', jobStatusFilter],
    queryFn: () =>
      api<SyncJobRow[]>(
        `/marketplace/jobs${jobStatusFilter ? `?status=${encodeURIComponent(jobStatusFilter)}` : ''}`,
      ),
    enabled: tab === 'settings' && settingsSubTab === 'advanced',
  });

  const logsQ = useQuery({
    queryKey: ['mp-logs', logChannelFilter],
    queryFn: () =>
      api<ApiLogRow[]>(
        `/marketplace/logs${logChannelFilter ? `?channel=${encodeURIComponent(logChannelFilter)}` : ''}`,
      ),
    enabled: tab === 'settings' && settingsSubTab === 'advanced',
  });

  const profitabilityQ = useQuery({
    queryKey: ['mp-profitability'],
    queryFn: () => api<ProfitabilityRow[]>('/marketplace/reports/profitability'),
    enabled: tab === 'orders' && ordersSubTab === 'profitability',
  });

  const pendingInvoicesQ = useQuery({
    queryKey: ['mp-pending-invoices'],
    queryFn: () => api<PendingInvoiceOrderRow[]>('/marketplace/invoices/pending-shipments'),
    enabled: tab === 'overview' || (tab === 'orders' && ordersSubTab === 'invoices'),
  });

  const invoicesQ = useQuery({
    queryKey: ['mp-invoices'],
    queryFn: () => api<MarketplaceInvoiceRow[]>('/marketplace/invoices'),
    enabled: tab === 'orders' && ordersSubTab === 'invoices',
  });

  const previewProductsQ = useQuery({
    queryKey: ['mp-preview-products', previewAccount?.id],
    queryFn: () =>
      api<{ products: RemoteProductRow[]; totalCount?: number }>(
        `/marketplace/accounts/${previewAccount!.id}/remote-products?page=0&size=20`,
      ),
    enabled: Boolean(previewAccount) && previewKind === 'products',
  });

  const previewOrdersQ = useQuery({
    queryKey: ['mp-preview-orders', previewAccount?.id],
    queryFn: () =>
      api<{ orders: RemoteOrderRow[]; totalCount?: number }>(
        `/marketplace/accounts/${previewAccount!.id}/remote-orders?page=0&size=20`,
      ),
    enabled: Boolean(previewAccount) && previewKind === 'orders',
  });

  const erpCategoriesQ = useQuery({
    queryKey: ['mp-erp-categories'],
    queryFn: () => api<ErpCategoryRow[]>('/catalog/categories'),
    enabled: tab === 'settings' && settingsSubTab === 'mappings',
  });

  const categoryMappingsQ = useQuery({
    queryKey: ['mp-category-mappings'],
    queryFn: () => api<CategoryMappingRow[]>('/marketplace/mappings/categories'),
    enabled: tab === 'settings' && settingsSubTab === 'mappings',
  });

  const effectiveMapAccountId = mapAccountId || accountsQ.data?.[0]?.id || '';

  const extCategoriesQ = useQuery({
    queryKey: ['mp-ext-categories', effectiveMapAccountId, extCatQueryTrigger],
    queryFn: () =>
      api<ExternalCategoryRow[]>(
        `/marketplace/accounts/${effectiveMapAccountId}/external-categories${
          extCatQueryTrigger ? `?search=${encodeURIComponent(extCatQueryTrigger)}` : ''
        }`,
      ),
    enabled:
      tab === 'settings' &&
      settingsSubTab === 'mappings' &&
      Boolean(effectiveMapAccountId) &&
      Boolean(extCatQueryTrigger),
  });

  const extAttrsQ = useQuery({
    queryKey: ['mp-ext-attrs', effectiveMapAccountId, selectedExtCat?.externalCategoryId],
    queryFn: () =>
      api<ExternalAttributeRow[]>(
        `/marketplace/accounts/${effectiveMapAccountId}/external-categories/${encodeURIComponent(
          selectedExtCat!.externalCategoryId,
        )}/attributes`,
      ),
    enabled:
      tab === 'settings' &&
      settingsSubTab === 'mappings' &&
      Boolean(effectiveMapAccountId) &&
      Boolean(selectedExtCat),
  });

  const publishValidationQ = useQuery({
    queryKey: ['mp-validate-publish', publishListingId, softLaunchZeroStock],
    queryFn: () =>
      api<PublishValidationResp>(
        `/marketplace/listings/${publishListingId}/validate-publish?softLaunchZeroStock=${softLaunchZeroStock}`,
      ),
    enabled: Boolean(publishListingId),
  });

  const saveAccountMut = useMutation({
    mutationFn: async () => {
      if (!accountModal) return;
      const credentials: Record<string, string> = {};
      if (accountModal.channel === 'N11') {
        if (accountModal.appKey.trim()) credentials.appKey = accountModal.appKey.trim();
        if (accountModal.appSecret.trim()) credentials.appSecret = accountModal.appSecret.trim();
      } else if (accountModal.channel === 'TRENDYOL') {
        if (accountModal.supplierId.trim()) credentials.supplierId = accountModal.supplierId.trim();
        if (accountModal.apiKey.trim()) credentials.apiKey = accountModal.apiKey.trim();
        if (accountModal.apiSecret.trim()) credentials.apiSecret = accountModal.apiSecret.trim();
        if (accountModal.userAgent.trim()) credentials.userAgent = accountModal.userAgent.trim();
      } else if (accountModal.channel === 'HEPSIBURADA') {
        if (accountModal.merchantId.trim()) credentials.merchantId = accountModal.merchantId.trim();
        if (accountModal.serviceKey.trim()) credentials.serviceKey = accountModal.serviceKey.trim();
        if (accountModal.userAgent.trim()) credentials.userAgent = accountModal.userAgent.trim();
      } else if (accountModal.channel === 'AMAZON') {
        if (accountModal.clientId.trim()) credentials.clientId = accountModal.clientId.trim();
        if (accountModal.clientSecret.trim()) credentials.clientSecret = accountModal.clientSecret.trim();
        if (accountModal.refreshToken.trim()) credentials.refreshToken = accountModal.refreshToken.trim();
        if (accountModal.marketplaceId.trim()) credentials.marketplaceId = accountModal.marketplaceId.trim();
      } else if (accountModal.channel === 'IDEFIX') {
        if (accountModal.vendorId.trim()) credentials.vendorId = accountModal.vendorId.trim();
        if (accountModal.apiKey.trim()) credentials.apiKey = accountModal.apiKey.trim();
        if (accountModal.apiSecret.trim()) credentials.apiSecret = accountModal.apiSecret.trim();
      } else {
        if (accountModal.appKey.trim()) credentials.appKey = accountModal.appKey.trim();
        if (accountModal.appSecret.trim()) credentials.appSecret = accountModal.appSecret.trim();
      }

      if (accountModal.id) {
        return api(`/marketplace/accounts/${accountModal.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            storeName: accountModal.storeName.trim(),
            defaultSafetyStock: Number(accountModal.defaultSafetyStock) || 0,
            ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
          }),
        });
      }
      return api('/marketplace/accounts', {
        method: 'POST',
        body: JSON.stringify({
          channel: accountModal.channel,
          storeName: accountModal.storeName.trim(),
          credentials,
          defaultSafetyStock: Number(accountModal.defaultSafetyStock) || 0,
        }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-accounts'] });
      setAccountModal(null);
      setErr('');
      setMsg('Mağaza hesabı şifreli olarak kaydedildi.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const syncReturnsMut = useMutation({
    mutationFn: (accountId: string) =>
      api<{ fetched: number; createdCount: number }>(
        `/marketplace/accounts/${accountId}/sync-returns`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-returns'] });
      setErr('');
      setMsg(`İade senkronu tamamlandı: ${res.fetched} talep tarandı, ${res.createdCount} yeni talep kaydedildi.`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const validateMut = useMutation({
    mutationFn: (accountId: string) =>
      api<{ account: MarketplaceAccountRow; result: { ok: boolean; message?: string } }>(
        `/marketplace/accounts/${accountId}/validate`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-accounts'] });
      qc.invalidateQueries({ queryKey: ['mp-logs'] });
      if (res.result.ok) {
        setErr('');
        setMsg(res.result.message || 'Bağlantı doğrulandı.');
      } else {
        setMsg('');
        setErr(res.result.message || 'Bağlantı doğrulanamadı.');
      }
    },
    onError: (e: Error) => setErr(e.message),
  });

  const reconcileMut = useMutation({
    mutationFn: (accountId: string) =>
      api<{ fetched: number; matched: number; unmatchedCount: number }>(
        `/marketplace/accounts/${accountId}/reconcile`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setMsg(`Eşleştirme tamamlandı: ${res.fetched} üründen ${res.matched} tanesi ERP'ye bağlandı (${res.unmatchedCount} eşleşmedi).`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const syncOrdersMut = useMutation({
    mutationFn: (accountId: string) =>
      api<{ fetched: number; createdCount: number; allocatedCount: number }>(
        `/marketplace/accounts/${accountId}/sync-orders`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setMsg(`Sipariş senkronu tamamlandı: ${res.fetched} paket tarandı, ${res.createdCount} yeni sipariş alındı (${res.allocatedCount} rezerve edildi).`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const killSwitchMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api(`/marketplace/accounts/${id}/kill-switch`, {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ['mp-accounts'] });
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setMsg(vars.enabled ? 'Acil Durdurma (Kill Switch) açıldı.' : 'Acil Durdurma kapatıldı.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const createListingMut = useMutation({
    mutationFn: async () => {
      if (!listingModal) return;
      return api('/marketplace/listings', {
        method: 'POST',
        body: JSON.stringify({
          accountId: listingModal.accountId,
          variantId: listingModal.targetType === 'variant' ? listingModal.variantId || undefined : undefined,
          equivalenceGroupId:
            listingModal.targetType === 'group' ? listingModal.equivalenceGroupId || undefined : undefined,
          externalSku: listingModal.externalSku.trim() || undefined,
          externalBarcode: listingModal.externalBarcode.trim() || undefined,
          safetyStock: Number(listingModal.safetyStock) || 0,
          minAllowedPrice: listingModal.minAllowedPrice.trim()
            ? Number(listingModal.minAllowedPrice)
            : undefined,
          allowedGrades: listingModal.allowedGrades,
          isEnabled: listingModal.isEnabled,
        }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setListingModal(null);
      setErr('');
      setMsg('Pazaryeri listeleme kaydı oluşturuldu.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const toggleListingMut = useMutation({
    mutationFn: ({ id, isEnabled }: { id: string; isEnabled: boolean }) =>
      api(`/marketplace/listings/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const syncStockMut = useMutation({
    mutationFn: (listingId: string) =>
      api<{ publishableQty: number; stockVersion: number }>(
        `/marketplace/listings/${listingId}/sync-stock`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      setErr('');
      setMsg(`Stok gönderildi (adet: ${res.publishableQty}, v${res.stockVersion}).`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const syncPriceMut = useMutation({
    mutationFn: ({ listingId, forceApprove }: { listingId: string; forceApprove?: boolean }) =>
      api<{ price: number }>(`/marketplace/listings/${listingId}/sync-price`, {
        method: 'POST',
        body: JSON.stringify({ forceApprove }),
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      setErr('');
      setMsg(`Fiyat gönderildi (${res.price} TL).`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const pickMut = useMutation({
    mutationFn: ({ orderId, erpSerial }: { orderId: string; erpSerial: string }) =>
      api<{ mode: string; erpSerial: string; swappedFromSerial?: string }>(
        `/marketplace/orders/${orderId}/pick`,
        {
          method: 'POST',
          body: JSON.stringify({ erpSerial }),
        },
      ),
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      setPickSerialByOrder((prev) => ({ ...prev, [vars.orderId]: '' }));
      setErr('');
      setMsg(
        res.mode === 'PICKER_SWAP'
          ? `Seri takası yapıldı (${res.swappedFromSerial} → ${res.erpSerial}) ve PICKED olarak işaretlendi.`
          : `Cihaz (${res.erpSerial}) toplandı (PICKED).`,
      );
    },
    onError: (e: Error) => setErr(e.message),
  });

  const packMut = useMutation({
    mutationFn: (packageId: string) =>
      api(`/marketplace/packages/${packageId}/pack`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      setErr('');
      setMsg('Paketleme (PACKED) tamamlandı.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const shipMut = useMutation({
    mutationFn: ({ packageId, trackingNumber }: { packageId: string; trackingNumber?: string }) =>
      api(`/marketplace/packages/${packageId}/ship`, {
        method: 'POST',
        body: JSON.stringify({ trackingNumber }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      setErr('');
      setMsg('Sevkiyat tamamlandı (SOLD) ve StockMovement işlendi.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const cancelOrderMut = useMutation({
    mutationFn: (orderId: string) =>
      api(`/marketplace/orders/${orderId}/cancel`, { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setMsg('Sipariş iptal edildi; rezerve cihazlar stoğa geri açıldı.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const replayMut = useMutation({
    mutationFn: (jobId: string) => api(`/marketplace/jobs/${jobId}/replay`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      setErr('');
      setMsg('İş tekrar kuyruğa (QUEUED) alındı.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const pollSubmittedMut = useMutation({
    mutationFn: () =>
      api<{ checked: number; completed: number; failed: number; inProgress: number }>(
        '/marketplace/jobs/poll-submitted',
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      setErr('');
      setMsg(
        `Batch sorgulaması tamamlandı: ${res.checked} iş tarandı (${res.completed} tamamlandı, ${res.failed} hatalı, ${res.inProgress} sürüyor).`,
      );
    },
    onError: (e: Error) => setErr(e.message),
  });

  const runSchedulerMut = useMutation({
    mutationFn: () =>
      api<{
        skipped: boolean;
        reason?: string;
        polledBatches?: { checked: number; completed: number; failed: number; inProgress: number };
        syncedAccounts?: Array<{ accountId: string; channel: string; createdOrders: number }>;
        errors?: Array<{ accountId: string; channel: string; error: string }>;
      }>('/marketplace/scheduler/run-cycle', { method: 'POST' }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      qc.invalidateQueries({ queryKey: ['mp-orders'] });
      qc.invalidateQueries({ queryKey: ['mp-summary'] });
      setErr('');
      if (res.skipped) {
        setMsg(`Senkron döngüsü atlandı: ${res.reason ?? 'aktif döngü sürüyor'}`);
      } else {
        const created = (res.syncedAccounts ?? []).reduce((s, a) => s + a.createdOrders, 0);
        const errCount = (res.errors ?? []).length;
        setMsg(
          `Senkron döngüsü tamamlandı: ${(res.syncedAccounts ?? []).length} mağaza tarandı, ${created} yeni sipariş, ${res.polledBatches?.checked ?? 0} batch kontrol edildi${errCount > 0 ? `, ${errCount} hata` : ''}.`,
        );
      }
    },
    onError: (e: Error) => setErr(e.message),
  });

  const reconcileDriftMut = useMutation({
    mutationFn: () =>
      api<{
        checked: number;
        stockDriftCount: number;
        fixedStockCount: number;
        priceDriftCount: number;
        errors: Array<{ listingId: string; error: string }>;
      }>('/marketplace/scheduler/reconcile-drift', {
        method: 'POST',
        body: JSON.stringify({ autoFixStock: true }),
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      setErr('');
      setMsg(
        `Mutabakat tamamlandı: ${res.checked} listeleme tarandı (${res.stockDriftCount} stok farkı / ${res.fixedStockCount} düzeltildi, ${res.priceDriftCount} fiyat farkı/guardrail).`,
      );
    },
    onError: (e: Error) => setErr(e.message),
  });

  const createInvoiceMut = useMutation({
    mutationFn: () => {
      if (!invoiceModal) throw new Error('Fatura bilgisi eksik.');
      return api('/marketplace/invoices', {
        method: 'POST',
        body: JSON.stringify({
          orderId: invoiceModal.orderId,
          packageId: invoiceModal.packageId || undefined,
          invoiceType: invoiceModal.invoiceType,
          invoiceNumber: invoiceModal.invoiceNumber.trim(),
          ettn: invoiceModal.ettn.trim() || undefined,
          publicUrl: invoiceModal.publicUrl.trim() || undefined,
          sendImmediately: invoiceModal.sendImmediately,
        }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-invoices'] });
      qc.invalidateQueries({ queryKey: ['mp-pending-invoices'] });
      setInvoiceModal(null);
      setErr('');
      setMsg('Fatura kaydı oluşturuldu.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const sendInvoiceMut = useMutation({
    mutationFn: (invoiceId: string) =>
      api(`/marketplace/invoices/${invoiceId}/send`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-invoices'] });
      qc.invalidateQueries({ queryKey: ['mp-pending-invoices'] });
      setErr('');
      setMsg('Fatura pazaryerine iletildi.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const saveCategoryMappingMut = useMutation({
    mutationFn: async () => {
      const account = (accountsQ.data ?? []).find((a) => a.id === effectiveMapAccountId);
      if (!account || !mapErpCategoryId || !selectedExtCat) {
        throw new Error('Mağaza, ERP kategorisi ve pazaryeri kategorisi seçilmelidir.');
      }
      const savedCat = await api<CategoryMappingRow>('/marketplace/mappings/categories', {
        method: 'POST',
        body: JSON.stringify({
          channel: account.channel,
          categoryId: mapErpCategoryId,
          externalCategoryId: selectedExtCat.externalCategoryId,
          externalCategoryPath: selectedExtCat.path,
          shipmentTemplate: shipmentTemplate.trim() || undefined,
          preparingDay: Number(preparingDay) || 3,
        }),
      });
      if (extAttrsQ.data && extAttrsQ.data.length > 0) {
        await api(`/marketplace/mappings/categories/${savedCat.id}/attributes`, {
          method: 'PUT',
          body: JSON.stringify({
            items: extAttrsQ.data.map((a) => ({
              externalAttributeId: a.externalAttributeId,
              externalAttributeName: a.name,
              isRequired: a.isRequired,
              erpAttributeKey: attrDraftById[a.externalAttributeId]?.erpAttributeKey || undefined,
              defaultValue: attrDraftById[a.externalAttributeId]?.defaultValue || undefined,
            })),
          }),
        });
      }
      return savedCat;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-category-mappings'] });
      setErr('');
      setMsg('Kategori ve özellik eşleştirmesi kaydedildi.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const publishListingMut = useMutation({
    mutationFn: () =>
      api<{ batchResult: { externalBatchId: string } }>(
        `/marketplace/listings/${publishListingId}/publish`,
        {
          method: 'POST',
          body: JSON.stringify({ softLaunchZeroStock }),
        },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      qc.invalidateQueries({ queryKey: ['mp-jobs'] });
      setPublishListingId(null);
      setErr('');
      setMsg(`Ürün pazaryerine gönderildi (Batch ID: ${res.batchResult.externalBatchId || 'Kuyrukta'}).`);
    },
    onError: (e: Error) => setErr(e.message),
  });

  const createManualReturnMut = useMutation({
    mutationFn: () => {
      if (!returnModal) return Promise.resolve();
      return api('/marketplace/returns', {
        method: 'POST',
        body: JSON.stringify({
          accountId: returnModal.accountId,
          externalClaimId: returnModal.externalClaimId.trim(),
          externalOrderId: returnModal.externalOrderId.trim() || undefined,
          reasonText: returnModal.reasonText.trim() || undefined,
          externalSku: returnModal.externalSku.trim() || undefined,
          productName: returnModal.productName.trim() || undefined,
        }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-returns'] });
      setReturnModal(null);
      setErr('');
      setMsg('İade / hak talebi kaydı oluşturuldu.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const receiveReturnUnitMut = useMutation({
    mutationFn: ({ returnItemId, erpSerial }: { returnItemId: string; erpSerial: string }) =>
      api(`/marketplace/return-items/${returnItemId}/receive-unit`, {
        method: 'POST',
        body: JSON.stringify({ erpSerial }),
      }),
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ['mp-returns'] });
      setReturnSerialByItem((prev) => ({ ...prev, [vars.returnItemId]: '' }));
      setErr('');
      setMsg('İade cihaz RETURN_QUARANTINE rafına kabul edildi; KK sürecine hazır.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const decideReturnMut = useMutation({
    mutationFn: ({ returnId, decision }: { returnId: string; decision: 'APPROVED' | 'REJECTED' }) =>
      api(`/marketplace/returns/${returnId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      }),
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ['mp-returns'] });
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setMsg(vars.decision === 'APPROVED' ? 'İade onaylandı.' : 'İade reddedildi.');
    },
    onError: (e: Error) => setErr(e.message),
  });

  const catalogProducts = Array.isArray(catalogProductsQ.data)
    ? catalogProductsQ.data
    : (catalogProductsQ.data?.items ?? []);
  const allVariants = catalogProducts.flatMap((p) =>
    (p.variants ?? []).map((v) => ({ ...v, productName: p.name })),
  );

  const handleSaveAccount = (e: FormEvent) => {
    e.preventDefault();
    saveAccountMut.mutate();
  };

  const handleCreateListing = (e: FormEvent) => {
    e.preventDefault();
    createListingMut.mutate();
  };

  const filteredListings = (listingsQ.data ?? []).filter((l) => {
    if (listingAccountFilter && l.accountId !== listingAccountFilter) return false;
    const q = listingSearch.trim().toLowerCase();
    if (!q) return true;
    const hay = [
      l.variant?.sku,
      l.variant?.name,
      l.variant?.product?.name,
      l.equivalenceGroup?.altCode,
      l.equivalenceGroup?.canonicalName,
      l.externalSku,
      l.externalBarcode,
      l.account.storeName,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  const filteredOrders = (ordersQ.data ?? []).filter((o) => {
    if (orderStatusFilter && o.status !== orderStatusFilter) return false;
    const q = orderSearch.trim().toLowerCase();
    if (!q) return true;
    const hay = [
      o.externalOrderId,
      o.externalOrderNumber,
      o.account.storeName,
      ...o.items.flatMap((i) => [i.externalSku, i.externalBarcode, i.variant?.sku, i.productName]),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  const dash = dashboardQ.data;
  const alertJobCount = (dash?.jobs.dlq ?? 0) + (dash?.jobs.failed ?? 0);
  const pendingInvoiceCount = pendingInvoicesQ.data?.length ?? 0;

  const warehouseRawList = Array.isArray(warehouseProductsQ.data)
    ? warehouseProductsQ.data
    : warehouseProductsQ.data?.items ?? [];
  const sellableWarehouseProducts = warehouseRawList.filter((p) => (p.stock?.sellable ?? 0) > 0);
  const listingsByVariantId = new Map<string, MarketplaceListingRow[]>();
  for (const l of listingsQ.data ?? []) {
    if (l.variant?.id) {
      const arr = listingsByVariantId.get(l.variant.id) ?? [];
      arr.push(l);
      listingsByVariantId.set(l.variant.id, arr);
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Pazaryeri Yönetimi</h1>
          <p className="page-subtitle">
            Depodaki satılabilir ürünlerinizi mağazalara açın; sipariş, kargo, fatura ve iadeleri tek yerden yönetin.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setShowGuide((v) => !v)}>
            {showGuide ? 'Rehberi Gizle' : 'ℹ️ Süreç Nasıl İşler?'}
          </button>
          {canManage && tab === 'settings' && settingsSubTab === 'accounts' && (
            <button
              className="primary"
              onClick={() => {
                setErr('');
                setAccountModal({
                  channel: 'N11',
                  storeName: '',
                  appKey: '',
                  appSecret: '',
                  supplierId: '',
                  vendorId: '',
                  apiKey: '',
                  apiSecret: '',
                  merchantId: '',
                  serviceKey: '',
                  clientId: '',
                  clientSecret: '',
                  refreshToken: '',
                  marketplaceId: 'A33AVAJ2PDY3EV',
                  userAgent: '',
                  defaultSafetyStock: '0',
                });
              }}
            >
              + Yeni Mağaza Bağla
            </button>
          )}
          {canManage && tab === 'products' && productsSubTab === 'listings' && (accountsQ.data?.length ?? 0) > 0 && (
            <button
              className="primary"
              onClick={() => {
                setErr('');
                setListingModal({
                  accountId: accountsQ.data![0].id,
                  targetType: 'variant',
                  variantId: '',
                  equivalenceGroupId: '',
                  externalSku: '',
                  externalBarcode: '',
                  safetyStock: String(accountsQ.data![0].defaultSafetyStock ?? 0),
                  minAllowedPrice: '',
                  allowedGrades: ['A', 'B'],
                  isEnabled: false,
                });
              }}
            >
              + Manuel Listeleme Ekle
            </button>
          )}
          {canFulfill && tab === 'returns' && (accountsQ.data?.length ?? 0) > 0 && (
            <button
              className="primary"
              onClick={() => {
                setErr('');
                setReturnModal({
                  accountId: accountsQ.data![0].id,
                  externalClaimId: '',
                  externalOrderId: '',
                  reasonText: '',
                  externalSku: '',
                  productName: '',
                });
              }}
            >
              + İade Kaydı Aç
            </button>
          )}
        </div>
      </div>

      {dash && (
        <div className="stats-grid" style={{ marginBottom: 14 }}>
          <div className="stat-box">
            <div className="stat-label">Bağlı Mağaza</div>
            <div className="stat-value">
              {dash.accounts.validatedOk} / {dash.accounts.total}
            </div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {dash.accounts.killSwitchOn > 0
                ? `${dash.accounts.killSwitchOn} acil durdurma aktif`
                : 'Tümü çalışıyor'}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Satışa Açık Ürün</div>
            <div className="stat-value">
              {dash.listings.enabled} / {dash.listings.total}
            </div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {dash.listings.withErrors > 0 ? `${dash.listings.withErrors} hatalı ilan` : 'Stok kontrollü'}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Kargo Bekleyen Sipariş</div>
            <div className="stat-value">{dash.orders.pendingFulfillment}</div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Toplam {dash.orders.total} · {dash.orders.shipped} kargolandı
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Karar Bekleyen İade</div>
            <div className="stat-value">{dash.returns.pendingDecision}</div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Toplam {dash.returns.total} iade kaydı
            </div>
          </div>
        </div>
      )}

      {showGuide && (
        <div className="mp-help-box">
          <div style={{ fontWeight: 600, fontSize: 14 }}>3 Adımda Pazaryeri Süreci</div>
          <div className="mp-help-grid">
            <div className="mp-help-item">
              <strong>1. Kurulum (1 Kez Yapılır)</strong>
              &quot;Mağazalar &amp; Ayarlar&quot; sekmesinden mağazanızı bağlayıp &quot;Bağlantıyı Test Et&quot; deyin. İsterseniz &quot;Mağazadaki Ürünleri Çek &amp; Eşleştir&quot; ile mevcut ilanlarınızı çekebilirsiniz.
            </div>
            <div className="mp-help-item">
              <strong>2. Ürünleri Satışa Açma</strong>
              &quot;Ürünlerim → Depodaki Satılabilir Ürünler&quot; listesinden raftaki ürünleri seçip &quot;Mağazaya Gönder&quot; deyin. Bundan sonra depoda stok değiştikçe pazaryeri otomatik güncellenir.
            </div>
            <div className="mp-help-item">
              <strong>3. Sipariş &amp; Kargo &amp; Fatura</strong>
              Gelen siparişlerde cihaz seri no okutulup kargolanır. Fatura gecikmelerinin kargoyu durdurmaması için e-Fatura/e-Arşiv işlemi kargodan sonra &quot;Fatura Bekleyenler&quot; sekmesinden tamamlanır.
            </div>
            <div className="mp-help-item">
              <strong>4. İade &amp; Güvenlik</strong>
              İadeler önce karantina rafına alınıp Kalite Kontrol sonrası stoğa döner. Sorunlu gönderimler &quot;Mağazalar &amp; Ayarlar → Gelişmiş&quot; altından tek tıkla tekrar denenebilir.
            </div>
          </div>
        </div>
      )}

      {msg && <div className="success">{msg}</div>}
      {err && <div className="error">{err}</div>}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
          Özet &amp; Yapılacaklar
        </button>
        <button className={tab === 'products' ? 'active' : ''} onClick={() => setTab('products')}>
          Ürünlerim {dash ? `(${dash.listings.enabled}/${dash.listings.total})` : ''}
        </button>
        <button className={tab === 'orders' ? 'active' : ''} onClick={() => setTab('orders')}>
          Siparişler &amp; Fatura{' '}
          {dash && dash.orders.pendingFulfillment > 0 ? `(${dash.orders.pendingFulfillment})` : ''}
        </button>
        <button className={tab === 'returns' ? 'active' : ''} onClick={() => setTab('returns')}>
          İadeler {dash && dash.returns.pendingDecision > 0 ? `(${dash.returns.pendingDecision})` : ''}
        </button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
          Mağazalar &amp; Ayarlar{' '}
          {alertJobCount > 0 && <span className="badge danger" style={{ marginLeft: 4 }}>{alertJobCount}</span>}
        </button>
      </div>

      {tab === 'overview' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="card" style={{ padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <h3 style={{ margin: 0 }}>Süreç Nasıl İşler?</h3>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                  1) Mağazayı bağlayın → 2) Depodaki satılabilir ürünü seçip mağazaya gönderin → 3) Siparişleri kargolayıp faturasını kesin.
                </p>
              </div>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setTab('products');
                  setProductsSubTab('warehouse');
                }}
              >
                🛒 Depodaki Ürünleri Mağazaya Gönder
              </button>
            </div>
          </div>

          <div>
            <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Şimdi Ne Yapmalıyım?</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
              <div className="card" style={{ padding: 14, display: 'grid', gap: 8 }}>
                <div className="muted" style={{ fontSize: 12 }}>1. Kargo Bekleyen Siparişler</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{dash?.orders.pendingFulfillment ?? 0} adet</div>
                <button
                  type="button"
                  className="sm primary"
                  onClick={() => {
                    setTab('orders');
                    setOrdersSubTab('list');
                  }}
                >
                  Siparişlere Git →
                </button>
              </div>

              <div className="card" style={{ padding: 14, display: 'grid', gap: 8 }}>
                <div className="muted" style={{ fontSize: 12 }}>2. Fatura Bekleyen Sevkiyatlar</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{pendingInvoiceCount} adet</div>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setTab('orders');
                    setOrdersSubTab('invoices');
                  }}
                >
                  Fatura Kesmeye Git →
                </button>
              </div>

              <div className="card" style={{ padding: 14, display: 'grid', gap: 8 }}>
                <div className="muted" style={{ fontSize: 12 }}>3. Karar Bekleyen İadeler</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{dash?.returns.pendingDecision ?? 0} adet</div>
                <button
                  type="button"
                  className="sm"
                  onClick={() => setTab('returns')}
                >
                  İadeleri İncele →
                </button>
              </div>

              <div className="card" style={{ padding: 14, display: 'grid', gap: 8 }}>
                <div className="muted" style={{ fontSize: 12 }}>4. Hatalı Gönderimler</div>
                <div style={{ fontSize: 22, fontWeight: 700, color: alertJobCount > 0 ? 'var(--danger)' : undefined }}>
                  {alertJobCount} adet
                </div>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setTab('settings');
                    setSettingsSubTab('advanced');
                  }}
                >
                  Gönderim Geçmişine Bak →
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'settings' && (
        <div className="tabs" style={{ marginBottom: 14 }}>
          <button
            className={settingsSubTab === 'accounts' ? 'active' : ''}
            onClick={() => setSettingsSubTab('accounts')}
          >
            Bağlı Mağazalar ({accountsQ.data?.length ?? 0})
          </button>
          <button
            className={settingsSubTab === 'mappings' ? 'active' : ''}
            onClick={() => setSettingsSubTab('mappings')}
          >
            Kategori Eşleştirme
          </button>
          <button
            className={settingsSubTab === 'advanced' ? 'active' : ''}
            onClick={() => setSettingsSubTab('advanced')}
          >
            Gelişmiş: Gönderim Kuyruğu &amp; API Logları{' '}
            {alertJobCount > 0 && <span className="badge danger" style={{ marginLeft: 4 }}>{alertJobCount}</span>}
          </button>
        </div>
      )}

      {tab === 'settings' && settingsSubTab === 'accounts' && (
        <>
          {accountsQ.isLoading && <div className="card muted">Mağaza hesapları yükleniyor…</div>}
          {!accountsQ.isLoading && (accountsQ.data?.length ?? 0) === 0 && (
            <div className="empty-state-card">
              <div className="empty-state-icon">🛒</div>
              <div className="empty-state-title">Henüz bağlı pazaryeri mağazası yok</div>
              <div className="empty-state-desc">
                Trendyol, Hepsiburada, n11 veya Amazon TR mağaza anahtarlarınızı şifreli olarak ekleyip bağlantıyı doğrulayın.
              </div>
            </div>
          )}
          <div className="mp-account-grid">
            {(accountsQ.data ?? []).map((acc) => (
              <div key={acc.id} className="mp-account-card">
                <div className="mp-account-card-head">
                  <div>
                    <span className={`mp-channel-pill ${acc.channel}`}>{acc.channel}</span>
                    <div style={{ fontWeight: 600, fontSize: 15.5, marginTop: 6 }}>{acc.storeName}</div>
                    <div style={{ marginTop: 4 }}>
                      <span className="code-pill">{acc.credentialsHint}</span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    {acc.isKillSwitchOn ? (
                      <span className="badge danger">KILL SWITCH AKTİF</span>
                    ) : acc.isActive ? (
                      <span className="badge success">Aktif</span>
                    ) : (
                      <span className="badge neutral">Pasif</span>
                    )}
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                      {acc._count?.listings ?? 0} listeleme · {acc._count?.apiLogs ?? 0} API log
                    </div>
                  </div>
                </div>

                <div className="mp-account-meta">
                  <div>
                    <span className="muted">İzinli QcGrade:</span>{' '}
                    <strong>{(acc.defaultAllowedGrades ?? ['A', 'B']).join(', ')}</strong>
                  </div>
                  <div>
                    <span className="muted">Güvenlik Stoğu:</span>{' '}
                    <strong>{acc.defaultSafetyStock}</strong>
                  </div>
                </div>

                <div className="mp-account-diag">
                  {acc.lastValidatedAt ? (
                    <>
                      <span className={`badge ${acc.lastValidationOk ? 'success' : 'danger'}`}>
                        {acc.lastValidationOk ? 'Bağlantı Doğrulandı' : 'Bağlantı Hatası'}
                      </span>
                      <div className="muted" style={{ marginTop: 5 }}>
                        {acc.lastValidationMessage || '—'}
                      </div>
                    </>
                  ) : (
                    <span className="muted">Henüz canlı bağlantı testi yapılmadı.</span>
                  )}
                </div>

                <div className="mp-action-row">
                  {canManage && (
                    <>
                      <button
                        type="button"
                        className="sm primary"
                        disabled={validateMut.isPending}
                        onClick={() => validateMut.mutate(acc.id)}
                      >
                        Bağlantıyı Test Et
                      </button>
                      <button
                        type="button"
                        className="sm"
                        disabled={reconcileMut.isPending}
                        onClick={() => reconcileMut.mutate(acc.id)}
                      >
                        Mağazadaki Ürünleri Çek &amp; Eşleştir
                      </button>
                      <button
                        type="button"
                        className="sm"
                        disabled={syncOrdersMut.isPending}
                        onClick={() => syncOrdersMut.mutate(acc.id)}
                      >
                        Siparişleri Çek
                      </button>
                      <button
                        type="button"
                        className="sm"
                        disabled={syncReturnsMut.isPending}
                        onClick={() => syncReturnsMut.mutate(acc.id)}
                      >
                        İadeleri Çek
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="sm"
                    onClick={() => {
                      setPreviewKind('products');
                      setPreviewAccount(acc);
                    }}
                  >
                    Ürünleri Önizle
                  </button>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => {
                      setPreviewKind('orders');
                      setPreviewAccount(acc);
                    }}
                  >
                    Siparişleri Önizle
                  </button>
                  {canManage && (
                    <>
                      <button
                        type="button"
                        className="sm"
                        onClick={() => {
                          setErr('');
                          setAccountModal({
                            id: acc.id,
                            channel: acc.channel,
                            storeName: acc.storeName,
                            appKey: '',
                            appSecret: '',
                            supplierId: '',
                            vendorId: '',
                            apiKey: '',
                            apiSecret: '',
                            merchantId: '',
                            serviceKey: '',
                            clientId: '',
                            clientSecret: '',
                            refreshToken: '',
                            marketplaceId: '',
                            userAgent: '',
                            defaultSafetyStock: String(acc.defaultSafetyStock ?? 0),
                          });
                        }}
                      >
                        Düzenle
                      </button>
                      <button
                        type="button"
                        className={`sm ${acc.isKillSwitchOn ? '' : 'danger'}`}
                        onClick={() =>
                          killSwitchMut.mutate({ id: acc.id, enabled: !acc.isKillSwitchOn })
                        }
                      >
                        {acc.isKillSwitchOn ? 'Kill Switch Kapat' : 'Acil Durdur'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'products' && (
        <div className="tabs" style={{ marginBottom: 14 }}>
          <button
            className={productsSubTab === 'warehouse' ? 'active' : ''}
            onClick={() => setProductsSubTab('warehouse')}
          >
            Depodaki Satılabilir Ürünler ({sellableWarehouseProducts.length})
          </button>
          <button
            className={productsSubTab === 'listings' ? 'active' : ''}
            onClick={() => setProductsSubTab('listings')}
          >
            Pazaryerindeki Listelemeler ({listingsQ.data?.length ?? 0})
          </button>
        </div>
      )}

      {tab === 'products' && productsSubTab === 'warehouse' && (
        <>
          <div className="card" style={{ padding: '12px 16px' }}>
            <div className="mp-search-bar" style={{ marginBottom: 0 }}>
              <input
                value={warehouseSearch}
                onChange={(e) => setWarehouseSearch(e.target.value)}
                placeholder="Ürün adı, SKU veya barkod ara…"
                style={{ width: 320, maxWidth: '100%' }}
              />
              <span className="muted" style={{ fontSize: 12.5 }}>
                Satılabilir rafta stoğu bulunan: <strong>{sellableWarehouseProducts.length}</strong> ürün
              </span>
            </div>
          </div>
          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Ürün Adı</th>
                  <th>SKU / Barkod</th>
                  <th>Raftaki Satılabilir Stok</th>
                  <th>Satış Fiyatı</th>
                  <th>Pazaryeri Durumu</th>
                  {canManage && <th>İşlem</th>}
                </tr>
              </thead>
              <tbody>
                {sellableWarehouseProducts.map((p) => {
                  const firstVar = p.variants?.[0];
                  const firstBarcode =
                    firstVar?.barcodes?.find((b) => b.verified)?.code ?? firstVar?.barcodes?.[0]?.code;
                  const linkedListings = p.variants.flatMap((v) => listingsByVariantId.get(v.id) ?? []);
                  return (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.name}</strong>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        <div>SKU: {firstVar?.sku ?? '—'}</div>
                        <div className="muted">Barkod: {firstBarcode ?? '—'}</div>
                      </td>
                      <td>
                        <span className="badge success">{p.stock?.sellable ?? 0} adet hazır</span>
                      </td>
                      <td>
                        {firstVar?.salePrice != null ? `${Number(firstVar.salePrice).toFixed(2)} TL` : '—'}
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {linkedListings.length > 0 ? (
                          linkedListings.map((ll) => (
                            <span
                              key={ll.id}
                              className={`badge ${ll.isEnabled ? 'success' : 'neutral'}`}
                              style={{ marginRight: 4 }}
                            >
                              {ll.account.channel}
                            </span>
                          ))
                        ) : (
                          <span className="muted">Henüz mağazaya gönderilmedi</span>
                        )}
                      </td>
                      {canManage && (
                        <td>
                          <button
                            type="button"
                            className="sm primary"
                            disabled={(p.variants?.length ?? 0) === 0}
                            onClick={() =>
                              setSendProductTarget({
                                productName: p.name,
                                variants: p.variants.map((v) => ({
                                  id: v.id,
                                  sku: v.sku,
                                  name: v.name,
                                  salePrice: v.salePrice,
                                  barcodes: v.barcodes,
                                })),
                              })
                            }
                          >
                            🛒 Mağazaya Gönder
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!warehouseProductsQ.isLoading && sellableWarehouseProducts.length === 0 && (
                  <tr>
                    <td colSpan={canManage ? 6 : 5} className="muted" style={{ textAlign: 'center' }}>
                      {warehouseProductsQ.isLoading
                        ? 'Depo ürünleri yükleniyor…'
                        : 'Kriterlere uygun satılabilir raf stoğu olan ürün bulunamadı.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'products' && productsSubTab === 'listings' && (
        <>
          <div className="card" style={{ padding: '12px 16px' }}>
            <div className="mp-search-bar" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 1 }}>
                <input
                  value={listingSearch}
                  onChange={(e) => setListingSearch(e.target.value)}
                  placeholder="Ürün adı, SKU, TCH-ALT veya barkod ara…"
                  style={{ width: 280, maxWidth: '100%' }}
                />
                <select
                  value={listingAccountFilter}
                  onChange={(e) => setListingAccountFilter(e.target.value)}
                >
                  <option value="">Tüm Mağazalar</option>
                  {(accountsQ.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.channel} — {a.storeName}
                    </option>
                  ))}
                </select>
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Gösterilen: <strong>{filteredListings.length}</strong> / {listingsQ.data?.length ?? 0}
              </span>
            </div>
          </div>
          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Ürün / Grup</th>
                  <th>Mağaza &amp; SKU</th>
                  <th>QcGrade &amp; Stok</th>
                  <th>Hesaplanan Fiyat &amp; Guardrail</th>
                  <th>Yayın Durumu</th>
                  {canManage && <th style={{ width: 280 }}>İşlemler</th>}
                </tr>
              </thead>
              <tbody>
                {filteredListings.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.equivalenceGroup ? (
                      <>
                        <div style={{ fontWeight: 600 }}>{l.equivalenceGroup.canonicalName}</div>
                        <span className="code-pill">{l.equivalenceGroup.altCode}</span>
                      </>
                    ) : (
                      <>
                        <div style={{ fontWeight: 600 }}>{l.variant?.product?.name || l.variant?.name || '—'}</div>
                        <span className="code-pill">{l.variant?.sku}</span>
                      </>
                    )}
                    {l.readinessIssues.length > 0 && (
                      <div style={{ marginTop: 4, color: 'var(--danger)', fontSize: 11.5 }}>
                        ⚠ {l.readinessIssues.join(', ')}
                      </div>
                    )}
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>
                      <span className="badge info">{l.account.channel}</span> {l.account.storeName}
                    </div>
                    <div className="muted" style={{ marginTop: 4 }}>
                      SKU: {l.externalSku || '—'} · Barkod: {l.externalBarcode || '—'}
                    </div>
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>
                      Derece: <strong>{l.allowedGrades.join(', ')}</strong> · Emniyet: {l.safetyStock}
                    </div>
                    <div>
                      Havuz: <strong>{l.poolQty}</strong> → Yayın: <strong>{l.publishableQty}</strong>{' '}
                      <span className="muted">(v{l.stockVersion})</span>
                    </div>
                    {l.stockBlockedReason && (
                      <div style={{ color: 'var(--danger)', fontSize: 11.5 }}>{l.stockBlockedReason}</div>
                    )}
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>
                      <strong>{l.computedPrice} TL</strong>{' '}
                      <span className="muted">(Son: {l.lastSyncedPrice ?? '—'})</span>
                    </div>
                    <span
                      className={`badge ${
                        l.guardrailStatus === 'OK'
                          ? 'success'
                          : l.guardrailStatus === 'PRICE_GUARDRAIL_HOLD'
                            ? 'warning'
                            : 'danger'
                      }`}
                    >
                      {l.guardrailStatus}
                    </span>
                    {l.guardrailReason && (
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        {l.guardrailReason}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${l.isEnabled ? 'success' : 'neutral'}`}>
                      {l.isEnabled ? 'Satışa Açık' : 'Kapalı / Taslak'}
                    </span>
                    {l.lastError && (
                      <div style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{l.lastError}</div>
                    )}
                  </td>
                  {canManage && (
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="sm"
                          onClick={() => toggleListingMut.mutate({ id: l.id, isEnabled: !l.isEnabled })}
                        >
                          {l.isEnabled ? 'Duraklat' : 'Yayına Aç'}
                        </button>
                        <button
                          type="button"
                          className="sm primary"
                          disabled={!l.isEnabled || syncStockMut.isPending}
                          onClick={() => syncStockMut.mutate(l.id)}
                        >
                          Stok Gönder
                        </button>
                        <button
                          type="button"
                          className="sm"
                          disabled={!l.isEnabled || syncPriceMut.isPending}
                          onClick={() => syncPriceMut.mutate({ listingId: l.id })}
                        >
                          Fiyat Gönder
                        </button>
                        <button
                          type="button"
                          className="sm primary"
                          onClick={() => {
                            setErr('');
                            setSoftLaunchZeroStock(true);
                            setPublishListingId(l.id);
                          }}
                        >
                          Yayınla (Kontrol)
                        </button>
                        {l.guardrailStatus === 'PRICE_GUARDRAIL_HOLD' && (
                          <button
                            type="button"
                            className="sm danger"
                            onClick={() => syncPriceMut.mutate({ listingId: l.id, forceApprove: true })}
                          >
                            Düşüşü Onayla
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {!listingsQ.isLoading && filteredListings.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    Kriterlere uygun listeleme kaydı yok. "+ Ürün Listele" veya "Mağazadan Eşleştir" kullanabilirsiniz.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        </>
      )}

      {tab === 'orders' && (
        <div className="tabs" style={{ marginBottom: 14 }}>
          <button
            className={ordersSubTab === 'list' ? 'active' : ''}
            onClick={() => setOrdersSubTab('list')}
          >
            Siparişler &amp; Kargo {dash ? `(${dash.orders.pendingFulfillment})` : ''}
          </button>
          <button
            className={ordersSubTab === 'invoices' ? 'active' : ''}
            onClick={() => setOrdersSubTab('invoices')}
          >
            Fatura Bekleyenler &amp; Faturalar{' '}
            {pendingInvoiceCount > 0 ? `(${pendingInvoiceCount})` : ''}
          </button>
          <button
            className={ordersSubTab === 'profitability' ? 'active' : ''}
            onClick={() => setOrdersSubTab('profitability')}
          >
            Kârlılık Özeti
          </button>
        </div>
      )}

      {tab === 'orders' && ordersSubTab === 'list' && (
        <>
          <div className="card" style={{ padding: '12px 16px' }}>
            <div className="mp-search-bar" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 1 }}>
                <input
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Sipariş no, SKU, barkod veya ürün ara…"
                  style={{ width: 280, maxWidth: '100%' }}
                />
                <select
                  value={orderStatusFilter}
                  onChange={(e) => setOrderStatusFilter(e.target.value)}
                >
                  <option value="">Tüm Sipariş Durumları</option>
                  <option value="NEW">NEW</option>
                  <option value="RESERVED">RESERVED</option>
                  <option value="PICKING">PICKING</option>
                  <option value="PACKED">PACKED</option>
                  <option value="SHIPPED">SHIPPED</option>
                  <option value="STOCK_SHORTAGE">STOCK_SHORTAGE</option>
                  <option value="CANCELLED">CANCELLED</option>
                </select>
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Gösterilen: <strong>{filteredOrders.length}</strong> / {ordersQ.data?.length ?? 0}
              </span>
            </div>
          </div>
          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Sipariş No</th>
                  <th>Durum &amp; Tutar</th>
                  <th>Kalemler &amp; Tahsisli Seri (`erpSerial`)</th>
                  <th>Paketler &amp; Toplama / Sevkiyat</th>
                </tr>
              </thead>
              <tbody>
                {filteredOrders.map((o) => (
                <tr key={o.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{o.externalOrderNumber || o.externalOrderId}</div>
                    <span className="badge info">{o.account.channel}</span>{' '}
                    <span className="muted" style={{ fontSize: 12 }}>
                      {o.account.storeName}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        o.status === 'SHIPPED' || o.status === 'PACKED'
                          ? 'success'
                          : o.status === 'STOCK_SHORTAGE' || o.status === 'CANCELLED'
                            ? 'danger'
                            : 'info'
                      }`}
                    >
                      {o.status}
                    </span>
                    <div style={{ marginTop: 4, fontSize: 12.5 }}>
                      {o.totalAmount != null ? `${o.totalAmount} TL` : '—'}
                    </div>
                    {canManage && o.status !== 'CANCELLED' && o.status !== 'SHIPPED' && (
                      <button
                        type="button"
                        className="sm danger"
                        style={{ marginTop: 6 }}
                        onClick={() => {
                          if (confirm('Sipariş iptal edilip rezerve cihazlar stoğa açılsın mı?')) {
                            cancelOrderMut.mutate(o.id);
                          }
                        }}
                      >
                        İptal Et
                      </button>
                    )}
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    {o.items.map((item) => (
                      <div key={item.id} style={{ marginBottom: 6 }}>
                        <div>
                          <strong>{item.variant?.sku || item.externalSku || item.externalBarcode || 'Kalem'}</strong> ×{' '}
                          {item.quantity}
                        </div>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                          {item.allocations.map((a) => (
                            <span
                              key={a.id}
                              className={`badge ${a.pickedAt ? 'success' : 'neutral'}`}
                              style={{ fontSize: 11 }}
                            >
                              {a.unit.erpSerial} ({a.unit.qcGrade || '—'}) {a.pickedAt ? '✓' : '⏳'}
                            </span>
                          ))}
                          {item.allocations.length === 0 && (
                            <span className="muted">Tahsis yok</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </td>
                  <td>
                    {canFulfill && o.status !== 'CANCELLED' && o.status !== 'SHIPPED' && (
                      <form
                        style={{ display: 'flex', gap: 6, marginBottom: 8 }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const val = (pickSerialByOrder[o.id] || '').trim();
                          if (val) pickMut.mutate({ orderId: o.id, erpSerial: val });
                        }}
                      >
                        <input
                          value={pickSerialByOrder[o.id] || ''}
                          onChange={(e) =>
                            setPickSerialByOrder((prev) => ({ ...prev, [o.id]: e.target.value }))
                          }
                          placeholder="ERP Seri No okut (Picker Swap)"
                          style={{ width: 190 }}
                        />
                        <button type="submit" className="sm primary" disabled={pickMut.isPending}>
                          Okut (PICK)
                        </button>
                      </form>
                    )}
                    {o.packages.map((pkg) => (
                      <div
                        key={pkg.id}
                        style={{
                          padding: '6px 8px',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          marginBottom: 6,
                          fontSize: 12,
                        }}
                      >
                        <div>
                          Paket <code>{pkg.externalPackageId}</code> · <strong>{pkg.status}</strong>
                        </div>
                        {canFulfill && pkg.status !== 'PACKED' && pkg.status !== 'SHIPPED' && pkg.status !== 'CANCELLED' && (
                          <button
                            type="button"
                            className="sm"
                            style={{ marginTop: 4 }}
                            onClick={() => packMut.mutate(pkg.id)}
                          >
                            Paketle (PACKED)
                          </button>
                        )}
                        {canFulfill && pkg.status === 'PACKED' && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                            <input
                              value={shipTrackingByPkg[pkg.id] || ''}
                              onChange={(e) =>
                                setShipTrackingByPkg((prev) => ({ ...prev, [pkg.id]: e.target.value }))
                              }
                              placeholder="Takip No (opsiyonel)"
                              style={{ width: 140 }}
                            />
                            <button
                              type="button"
                              className="sm primary"
                              onClick={() =>
                                shipMut.mutate({
                                  packageId: pkg.id,
                                  trackingNumber: shipTrackingByPkg[pkg.id],
                                })
                              }
                            >
                              Kargola (SOLD)
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
              {!ordersQ.isLoading && filteredOrders.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    Kriterlere uygun pazaryeri siparişi yok.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        </>
      )}

      {tab === 'settings' && settingsSubTab === 'mappings' && (
        <>
          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>ERP Kategorisi → Pazaryeri Kategori &amp; Özellik Eşleştirme</h3>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Bir ERP kategorisini kanal kategorisine bir defa bağladığınızda, o kategorideki tüm ürünlerde otomatik kullanılır.
            </p>
            <div className="row">
              <div className="field">
                <label>Mağaza / Kanal</label>
                <select
                  value={effectiveMapAccountId}
                  onChange={(e) => {
                    setMapAccountId(e.target.value);
                    setSelectedExtCat(null);
                  }}
                >
                  {(accountsQ.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.channel} — {a.storeName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>ERP Kategorisi *</label>
                <select
                  value={mapErpCategoryId}
                  onChange={(e) => setMapErpCategoryId(e.target.value)}
                >
                  <option value="">ERP kategorisi seçin…</option>
                  {(erpCategoriesQ.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Pazaryeri Kategorisi Ara (Örn. Kulaklık, Telefon, Saat)</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={extCatSearch}
                    onChange={(e) => setExtCatSearch(e.target.value)}
                    placeholder="En az 2 karakter yazıp Ara butonuna basın…"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="primary"
                    disabled={!effectiveMapAccountId || extCategoriesQ.isFetching}
                    onClick={() => setExtCatQueryTrigger(extCatSearch.trim() || ' ')}
                  >
                    {extCategoriesQ.isFetching ? 'Aranıyor…' : 'Pazaryerinden Ara'}
                  </button>
                </div>
              </div>
            </div>

            {extCategoriesQ.data && (
              <div style={{ marginTop: 10 }}>
                <label style={{ display: 'block', marginBottom: 4 }}>
                  Bulunan Kategoriler ({extCategoriesQ.data.length})
                </label>
                <div
                  style={{
                    maxHeight: 180,
                    overflow: 'auto',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 6,
                  }}
                >
                  {extCategoriesQ.data.map((ec) => (
                    <div
                      key={ec.externalCategoryId}
                      onClick={() => setSelectedExtCat(ec)}
                      style={{
                        padding: '5px 8px',
                        cursor: 'pointer',
                        borderRadius: 4,
                        background:
                          selectedExtCat?.externalCategoryId === ec.externalCategoryId
                            ? 'var(--surface-subtle)'
                            : 'transparent',
                        fontSize: 12.5,
                      }}
                    >
                      <code>{ec.externalCategoryId}</code> — {ec.path} {ec.isLeaf ? '✓' : ''}
                    </div>
                  ))}
                  {extCategoriesQ.data.length === 0 && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      Sonuç bulunamadı.
                    </div>
                  )}
                </div>
              </div>
            )}

            {selectedExtCat && (
              <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>
                  Seçili Hedef: <code>{selectedExtCat.externalCategoryId}</code> — {selectedExtCat.path}
                </div>
                <div className="row">
                  <div className="field">
                    <label>Kargo Şablonu (shipmentTemplate)</label>
                    <input
                      value={shipmentTemplate}
                      onChange={(e) => setShipmentTemplate(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>Hazırlık Süresi (Gün)</label>
                    <input
                      type="number"
                      min={1}
                      value={preparingDay}
                      onChange={(e) => setPreparingDay(e.target.value)}
                    />
                  </div>
                </div>

                {extAttrsQ.isLoading && <div className="muted">Kategori özellikleri çekiliyor…</div>}
                {extAttrsQ.data && extAttrsQ.data.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <strong>Kategori Özellikleri ({extAttrsQ.data.length})</strong>
                    <table style={{ marginTop: 6 }}>
                      <thead>
                        <tr>
                          <th>Özellik Adı</th>
                          <th>Zorunlu</th>
                          <th>ERP `Variant.attributes` Anahtarı</th>
                          <th>Varsayılan Sabit Değer</th>
                        </tr>
                      </thead>
                      <tbody>
                        {extAttrsQ.data.slice(0, 30).map((attr) => (
                          <tr key={attr.externalAttributeId}>
                            <td>
                              {attr.name} <code className="muted">({attr.externalAttributeId})</code>
                            </td>
                            <td>
                              {attr.isRequired ? (
                                <span className="badge danger">Zorunlu</span>
                              ) : (
                                <span className="badge neutral">Opsiyonel</span>
                              )}
                            </td>
                            <td>
                              <input
                                value={attrDraftById[attr.externalAttributeId]?.erpAttributeKey || ''}
                                onChange={(e) =>
                                  setAttrDraftById((prev) => ({
                                    ...prev,
                                    [attr.externalAttributeId]: {
                                      erpAttributeKey: e.target.value,
                                      defaultValue: prev[attr.externalAttributeId]?.defaultValue || '',
                                    },
                                  }))
                                }
                                placeholder="Örn. renk, kapasite"
                              />
                            </td>
                            <td>
                              <input
                                value={attrDraftById[attr.externalAttributeId]?.defaultValue || ''}
                                onChange={(e) =>
                                  setAttrDraftById((prev) => ({
                                    ...prev,
                                    [attr.externalAttributeId]: {
                                      erpAttributeKey: prev[attr.externalAttributeId]?.erpAttributeKey || '',
                                      defaultValue: e.target.value,
                                    },
                                  }))
                                }
                                placeholder={attr.values?.[0]?.name || 'Varsayılan değer'}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {canManage && (
                  <div style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="primary"
                      disabled={saveCategoryMappingMut.isPending}
                      onClick={() => saveCategoryMappingMut.mutate()}
                    >
                      {saveCategoryMappingMut.isPending
                        ? 'Kaydediliyor…'
                        : 'Kategori & Özellik Eşleştirmesini Kaydet'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Kanal</th>
                  <th>ERP Kategorisi</th>
                  <th>Pazaryeri Kategorisi</th>
                  <th>Özellik Eşleşmeleri</th>
                  <th>Kargo / Hazırlık</th>
                </tr>
              </thead>
              <tbody>
                {(categoryMappingsQ.data ?? []).map((cm) => (
                  <tr key={cm.id}>
                    <td>
                      <span className="badge info">{cm.channel}</span>
                    </td>
                    <td>
                      <strong>{cm.category.name}</strong>
                    </td>
                    <td>
                      <code>{cm.externalCategoryId}</code> · {cm.externalCategoryPath}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {cm.attributeMappings.length} özellik (
                      {cm.attributeMappings.filter((a) => a.isRequired).length} zorunlu)
                    </td>
                    <td style={{ fontSize: 12 }}>
                      Şablon: {cm.shipmentTemplate || '—'} · {cm.preparingDay} gün
                    </td>
                  </tr>
                ))}
                {!categoryMappingsQ.isLoading && (categoryMappingsQ.data?.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      Henüz kayıtlı kategori eşleştirmesi yok.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'returns' && (
        <div className="card flush">
          <table>
            <thead>
              <tr>
                <th>Claim / Sipariş</th>
                <th>Mağaza &amp; Sebep</th>
                <th>İade Kalemleri &amp; Depo Kabul (`RETURN_QUARANTINE`)</th>
                <th>Karar</th>
              </tr>
            </thead>
            <tbody>
              {(returnsQ.data ?? []).map((r) => (
                <tr key={r.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.externalClaimId}</div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Sipariş: {r.order?.externalOrderNumber || r.externalOrderId || '—'}
                    </div>
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>
                      <span className="badge info">{r.account.channel}</span> {r.account.storeName}
                    </div>
                    <div className="muted" style={{ marginTop: 4 }}>
                      {r.reasonText || r.reasonCode || '—'}
                    </div>
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    {r.items.map((item) => (
                      <div key={item.id} style={{ marginBottom: 6 }}>
                        <div>
                          <strong>{item.productName || item.externalSku || 'Ürün'}</strong> × {item.quantity}
                        </div>
                        {item.unit ? (
                          <span className="badge success" style={{ marginTop: 2 }}>
                            {item.unit.erpSerial} · {item.unit.status} ({item.unit.qcGrade || 'KK Bekliyor'})
                          </span>
                        ) : (
                          canFulfill && (
                            <form
                              style={{ display: 'flex', gap: 6, marginTop: 4 }}
                              onSubmit={(e) => {
                                e.preventDefault();
                                const s = (returnSerialByItem[item.id] || '').trim();
                                if (s) receiveReturnUnitMut.mutate({ returnItemId: item.id, erpSerial: s });
                              }}
                            >
                              <input
                                value={returnSerialByItem[item.id] || ''}
                                onChange={(e) =>
                                  setReturnSerialByItem((prev) => ({
                                    ...prev,
                                    [item.id]: e.target.value,
                                  }))
                                }
                                placeholder="ERP Seri No okut"
                                style={{ width: 160 }}
                              />
                              <button
                                type="submit"
                                className="sm primary"
                                disabled={receiveReturnUnitMut.isPending}
                              >
                                Karantinaya Al
                              </button>
                            </form>
                          )
                        )}
                      </div>
                    ))}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        r.decision === 'APPROVED'
                          ? 'success'
                          : r.decision === 'REJECTED'
                            ? 'danger'
                            : 'info'
                      }`}
                    >
                      {r.status} / {r.decision}
                    </span>
                    {canDecideReturns && r.decision === 'PENDING' && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        <button
                          type="button"
                          className="sm primary"
                          disabled={decideReturnMut.isPending}
                          onClick={() => decideReturnMut.mutate({ returnId: r.id, decision: 'APPROVED' })}
                        >
                          Onayla
                        </button>
                        <button
                          type="button"
                          className="sm danger"
                          disabled={decideReturnMut.isPending}
                          onClick={() => decideReturnMut.mutate({ returnId: r.id, decision: 'REJECTED' })}
                        >
                          Reddet
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {!returnsQ.isLoading && (returnsQ.data?.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    Henüz kayıtlı iade veya hak talebi yok.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'settings' && settingsSubTab === 'advanced' && (
        <>
          <div className="card" style={{ padding: '12px 16px' }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <select value={jobStatusFilter} onChange={(e) => setJobStatusFilter(e.target.value)}>
                <option value="">Tüm Durumlar</option>
                <option value="QUEUED">QUEUED</option>
                <option value="SUBMITTED">SUBMITTED</option>
                <option value="COMPLETED">COMPLETED</option>
                <option value="PARTIAL">PARTIAL</option>
                <option value="FAILED">FAILED</option>
                <option value="DLQ">DLQ</option>
              </select>
              {canManage && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="sm"
                    disabled={runSchedulerMut.isPending}
                    onClick={() => runSchedulerMut.mutate()}
                  >
                    {runSchedulerMut.isPending ? 'Döngü Çalışıyor…' : 'Senkron Döngüsünü Çalıştır'}
                  </button>
                  <button
                    type="button"
                    className="sm"
                    disabled={reconcileDriftMut.isPending}
                    onClick={() => reconcileDriftMut.mutate()}
                  >
                    {reconcileDriftMut.isPending ? 'Mutabakat…' : 'Stok/Fiyat Mutabakatı'}
                  </button>
                  <button
                    type="button"
                    className="sm primary"
                    disabled={pollSubmittedMut.isPending}
                    onClick={() => pollSubmittedMut.mutate()}
                  >
                    Batch Durumlarını Sorgula
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>İş Tipi</th>
                  <th>Mağaza</th>
                  <th>Durum</th>
                  <th>Deneme</th>
                  <th>Batch / Idempotency</th>
                  <th>Hata Özeti</th>
                  {canManage && <th>İşlem</th>}
                </tr>
              </thead>
              <tbody>
                {(jobsQ.data ?? []).map((j) => (
                  <tr key={j.id}>
                    <td>
                      <strong>{j.jobType}</strong>
                      <div className="muted" style={{ fontSize: 11 }}>
                        Öncelik: {j.priority} · {j.direction}
                      </div>
                    </td>
                    <td>{j.account ? `${j.account.channel} / ${j.account.storeName}` : '—'}</td>
                    <td>
                      <span
                        className={`badge ${
                          j.status === 'COMPLETED'
                            ? 'success'
                            : j.status === 'DLQ' || j.status === 'FAILED'
                              ? 'danger'
                              : 'info'
                        }`}
                      >
                        {j.status}
                      </span>
                    </td>
                    <td>
                      {j.retryCount} / {j.maxAttempts}
                    </td>
                    <td style={{ fontSize: 11.5 }}>
                      <div>Batch: {j.externalBatchId || '—'}</div>
                      <div className="muted">{j.idempotencyKey}</div>
                    </td>
                    <td style={{ maxWidth: 260, fontSize: 12 }}>{j.errorSummary || '—'}</td>
                    {canManage && (
                      <td>
                        {(j.status === 'DLQ' || j.status === 'FAILED') && (
                          <button
                            type="button"
                            className="sm primary"
                            disabled={replayMut.isPending}
                            onClick={() => replayMut.mutate(j.id)}
                          >
                            Tekrar Dene (Replay)
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {!jobsQ.isLoading && (jobsQ.data?.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={7} className="muted">
                      Kayıtlı senkron işi bulunamadı.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'orders' && ordersSubTab === 'profitability' && (
        <div className="card flush">
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
            <strong>Kanal Bazlı Kârlılık &amp; İade Özeti</strong>
          </div>
          <table>
            <thead>
              <tr>
                <th>Mağaza / Kanal</th>
                <th>Sipariş</th>
                <th>Kargolanan</th>
                <th>İptal / İade</th>
                <th>İade Oranı</th>
                <th>Brüt Ciro</th>
                <th>Ort. Komisyon</th>
                <th>Tahmini Net Hakediş</th>
              </tr>
            </thead>
            <tbody>
              {(profitabilityQ.data ?? []).map((row) => (
                <tr key={row.accountId}>
                  <td>
                    <strong>{row.storeName}</strong>{' '}
                    <span className="badge info">{row.channel}</span>
                  </td>
                  <td>{row.ordersCount}</td>
                  <td>{row.shippedCount}</td>
                  <td>
                    {row.cancelledCount} / {row.returnsCount}
                  </td>
                  <td>%{row.returnRatePct.toFixed(1)}</td>
                  <td>{row.grossRevenueTry.toFixed(2)} TL</td>
                  <td>
                    %{row.avgCommissionPct.toFixed(1)} ({row.estimatedCommissionTry.toFixed(2)} TL)
                  </td>
                  <td>
                    <strong>{row.estimatedNetTry.toFixed(2)} TL</strong>
                  </td>
                </tr>
              ))}
              {(profitabilityQ.data ?? []).length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                    {profitabilityQ.isLoading ? 'Rapor hesaplanıyor…' : 'Henüz sipariş verisi yok.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'orders' && ordersSubTab === 'invoices' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="card flush">
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <strong>Fatura Bekleyen Kargolanmış Sevkiyatlar</strong>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                Kargo çıkışı e-Fatura/GİB servisinden bağımsız tamamlanır; faturalar buradan sonradan kesilip pazaryerine iletilir.
              </div>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Sipariş No</th>
                  <th>Kanal / Mağaza</th>
                  <th>Paket / Takip</th>
                  <th>Tutar</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {(pendingInvoicesQ.data ?? []).map((ord) => {
                  const firstPkg = ord.packages[0];
                  return (
                    <tr key={ord.id}>
                      <td>{ord.externalOrderNumber ?? ord.externalOrderId}</td>
                      <td>
                        <span className="badge info">{ord.account.channel}</span> {ord.account.storeName}
                      </td>
                      <td>
                        {firstPkg ? (
                          <span style={{ fontSize: 12 }}>
                            {firstPkg.externalPackageId}
                            {firstPkg.trackingNumber ? ` (${firstPkg.trackingNumber})` : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{ord.totalAmount != null ? `${Number(ord.totalAmount).toFixed(2)} TL` : '—'}</td>
                      <td>
                        <span className="badge warning">Fatura Bekliyor</span>
                      </td>
                      <td>
                        {canManage && (
                          <button
                            type="button"
                            className="sm primary"
                            onClick={() =>
                              setInvoiceModal({
                                orderId: ord.id,
                                orderNumber: ord.externalOrderNumber ?? ord.externalOrderId,
                                packageId: firstPkg?.id,
                                invoiceType: 'E_ARSIV',
                                invoiceNumber: '',
                                ettn: '',
                                publicUrl: '',
                                sendImmediately: true,
                              })
                            }
                          >
                            Fatura Oluştur &amp; Gönder
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {(pendingInvoicesQ.data ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                      {pendingInvoicesQ.isLoading
                        ? 'Yükleniyor…'
                        : 'Fatura bekleyen sevkiyat bulunmuyor.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="card flush">
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <strong>Oluşturulan Pazaryeri Faturaları</strong>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Fatura No</th>
                  <th>Tip</th>
                  <th>Sipariş</th>
                  <th>ETTN / Link</th>
                  <th>Durum</th>
                  <th>Hata / İşlem</th>
                </tr>
              </thead>
              <tbody>
                {(invoicesQ.data ?? []).map((inv) => (
                  <tr key={inv.id}>
                    <td>
                      <strong>{inv.invoiceNumber}</strong>
                    </td>
                    <td>{inv.invoiceType}</td>
                    <td>
                      {inv.order.externalOrderNumber ?? inv.order.externalOrderId}{' '}
                      <span className="badge neutral">{inv.order.account.channel}</span>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {inv.ettn && <div>ETTN: {inv.ettn}</div>}
                      {inv.publicUrl && (
                        <a href={inv.publicUrl} target="_blank" rel="noreferrer">
                          Fatura PDF
                        </a>
                      )}
                      {!inv.ettn && !inv.publicUrl && '—'}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          inv.status === 'SENT'
                            ? 'success'
                            : inv.status === 'FAILED'
                              ? 'danger'
                              : 'warning'
                        }`}
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td>
                      {inv.lastError && (
                        <div style={{ fontSize: 12, color: 'var(--danger)', marginBottom: 4 }}>
                          {inv.lastError}
                        </div>
                      )}
                      {canManage && inv.status !== 'SENT' && (
                        <button
                          type="button"
                          className="sm"
                          disabled={sendInvoiceMut.isPending}
                          onClick={() => sendInvoiceMut.mutate(inv.id)}
                        >
                          Pazaryerine Gönder
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {(invoicesQ.data ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                      {invoicesQ.isLoading ? 'Yükleniyor…' : 'Henüz fatura kaydı oluşturulmadı.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'settings' && settingsSubTab === 'advanced' && (
        <>
          <div className="card" style={{ padding: '12px 16px' }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <select value={logChannelFilter} onChange={(e) => setLogChannelFilter(e.target.value)}>
                <option value="">Tüm Kanallar</option>
                <option value="N11">N11</option>
                <option value="TRENDYOL">TRENDYOL</option>
                <option value="HEPSIBURADA">HEPSIBURADA</option>
                <option value="IDEFIX">IDEFIX</option>
                <option value="AMAZON">AMAZON</option>
              </select>
            </div>
          </div>
          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Zaman</th>
                  <th>Kanal</th>
                  <th>İstek</th>
                  <th>HTTP</th>
                  <th>Süre</th>
                  <th>Detay</th>
                </tr>
              </thead>
              <tbody>
                {(logsQ.data ?? []).map((l) => (
                  <>
                    <tr key={l.id}>
                      <td style={{ fontSize: 12 }}>
                        {new Date(l.createdAt).toLocaleString('tr-TR')}
                      </td>
                      <td>
                        <span className="badge info">{l.channel}</span>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        <strong>{l.method}</strong> <code>{l.endpoint}</code>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            l.httpStatus && l.httpStatus >= 200 && l.httpStatus < 300
                              ? 'success'
                              : 'danger'
                          }`}
                        >
                          {l.httpStatus ?? 'ERR'}
                        </span>
                      </td>
                      <td>{l.latencyMs} ms</td>
                      <td>
                        <button
                          type="button"
                          className="sm"
                          onClick={() => setExpandedLogId(expandedLogId === l.id ? null : l.id)}
                        >
                          {expandedLogId === l.id ? 'Gizle' : 'Maskeli JSON'}
                        </button>
                      </td>
                    </tr>
                    {expandedLogId === l.id && (
                      <tr key={`${l.id}-detail`}>
                        <td colSpan={6} style={{ background: 'var(--surface-subtle)', fontSize: 12 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                            <div>
                              <strong>Request (Maskeli):</strong>
                              <pre style={{ margin: '6px 0', overflow: 'auto', maxHeight: 220 }}>
                                {JSON.stringify(l.requestMaskedJson, null, 2)}
                              </pre>
                            </div>
                            <div>
                              <strong>Response (Maskeli):</strong>
                              <pre style={{ margin: '6px 0', overflow: 'auto', maxHeight: 220 }}>
                                {JSON.stringify(l.responseMaskedJson, null, 2)}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </>
                ))}
                {!logsQ.isLoading && (logsQ.data?.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={6} className="muted">
                      API log kaydı bulunamadı.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {accountModal && (
        <div className="modal-backdrop" onClick={() => setAccountModal(null)}>
          <form
            className="modal"
            style={{ maxWidth: 520, width: '95%' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveAccount}
          >
            <h2>{accountModal.id ? `Mağaza Düzenle: ${accountModal.storeName}` : 'Yeni Pazaryeri Mağazası'}</h2>
            <div className="row">
              <div className="field">
                <label>Pazaryeri Kanalı</label>
                <select
                  disabled={Boolean(accountModal.id)}
                  value={accountModal.channel}
                  onChange={(e) =>
                    setAccountModal({ ...accountModal, channel: e.target.value as Channel })
                  }
                >
                  <option value="N11">n11</option>
                  <option value="TRENDYOL">Trendyol</option>
                  <option value="HEPSIBURADA">Hepsiburada</option>
                  <option value="IDEFIX">idefix</option>
                  <option value="AMAZON">Amazon TR</option>
                </select>
              </div>
              <div className="field">
                <label>Mağaza Adı *</label>
                <input
                  required
                  value={accountModal.storeName}
                  onChange={(e) => setAccountModal({ ...accountModal, storeName: e.target.value })}
                  placeholder="Örn. N11 Ana Mağaza"
                />
              </div>
              {accountModal.channel === 'TRENDYOL' ? (
                <>
                  <div className="field">
                    <label>Supplier ID {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.supplierId}
                      onChange={(e) => setAccountModal({ ...accountModal, supplierId: e.target.value })}
                      placeholder="Trendyol Satıcı ID"
                    />
                  </div>
                  <div className="field">
                    <label>User-Agent (Opsiyonel)</label>
                    <input
                      value={accountModal.userAgent}
                      onChange={(e) => setAccountModal({ ...accountModal, userAgent: e.target.value })}
                      placeholder="TechCity - SelfIntegration"
                    />
                  </div>
                  <div className="field">
                    <label>API Key {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.apiKey}
                      onChange={(e) => setAccountModal({ ...accountModal, apiKey: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>API Secret {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      type="password"
                      required={!accountModal.id}
                      value={accountModal.apiSecret}
                      onChange={(e) => setAccountModal({ ...accountModal, apiSecret: e.target.value })}
                    />
                  </div>
                </>
              ) : accountModal.channel === 'HEPSIBURADA' ? (
                <>
                  <div className="field">
                    <label>Merchant ID {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.merchantId}
                      onChange={(e) => setAccountModal({ ...accountModal, merchantId: e.target.value })}
                      placeholder="Hepsiburada Merchant ID"
                    />
                  </div>
                  <div className="field">
                    <label>User-Agent (Opsiyonel)</label>
                    <input
                      value={accountModal.userAgent}
                      onChange={(e) => setAccountModal({ ...accountModal, userAgent: e.target.value })}
                      placeholder="usersdot_dev"
                    />
                  </div>
                  <div className="field" style={{ gridColumn: '1 / -1' }}>
                    <label>Service Key {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      type="password"
                      required={!accountModal.id}
                      value={accountModal.serviceKey}
                      onChange={(e) => setAccountModal({ ...accountModal, serviceKey: e.target.value })}
                    />
                  </div>
                </>
              ) : accountModal.channel === 'AMAZON' ? (
                <>
                  <div className="field">
                    <label>LWA Client ID {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.clientId}
                      onChange={(e) => setAccountModal({ ...accountModal, clientId: e.target.value })}
                      placeholder="amzn1.application-oa2-client..."
                    />
                  </div>
                  <div className="field">
                    <label>Marketplace ID (Opsiyonel)</label>
                    <input
                      value={accountModal.marketplaceId}
                      onChange={(e) => setAccountModal({ ...accountModal, marketplaceId: e.target.value })}
                      placeholder="A33AVAJ2PDY3EV (Amazon.com.tr)"
                    />
                  </div>
                  <div className="field">
                    <label>LWA Client Secret {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      type="password"
                      required={!accountModal.id}
                      value={accountModal.clientSecret}
                      onChange={(e) => setAccountModal({ ...accountModal, clientSecret: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>SP-API Refresh Token {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      type="password"
                      required={!accountModal.id}
                      value={accountModal.refreshToken}
                      onChange={(e) => setAccountModal({ ...accountModal, refreshToken: e.target.value })}
                    />
                  </div>
                </>
              ) : accountModal.channel === 'IDEFIX' ? (
                <>
                  <div className="field">
                    <label>Vendor ID {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.vendorId}
                      onChange={(e) => setAccountModal({ ...accountModal, vendorId: e.target.value })}
                      placeholder="Örn: 12345"
                    />
                  </div>
                  <div className="field">
                    <label>API Key {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.apiKey}
                      onChange={(e) => setAccountModal({ ...accountModal, apiKey: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>API Secret {accountModal.id ? '(Boşsa değişmez)' : '*'}</label>
                    <input
                      type="password"
                      required={!accountModal.id}
                      value={accountModal.apiSecret}
                      onChange={(e) => setAccountModal({ ...accountModal, apiSecret: e.target.value })}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="field">
                    <label>API Anahtarı (appKey) {accountModal.id ? '(Boş bırakılırsa değişmez)' : '*'}</label>
                    <input
                      required={!accountModal.id}
                      value={accountModal.appKey}
                      onChange={(e) => setAccountModal({ ...accountModal, appKey: e.target.value })}
                      placeholder="API Key"
                    />
                  </div>
                  <div className="field">
                    <label>API Şifresi (appSecret) {accountModal.id ? '(Boş bırakılırsa değişmez)' : '*'}</label>
                    <input
                      type="password"
                      required={!accountModal.id}
                      value={accountModal.appSecret}
                      onChange={(e) => setAccountModal({ ...accountModal, appSecret: e.target.value })}
                      placeholder="API Secret"
                    />
                  </div>
                </>
              )}
              <div className="field">
                <label>Varsayılan Güvenlik Stoğu</label>
                <input
                  type="number"
                  min={0}
                  value={accountModal.defaultSafetyStock}
                  onChange={(e) =>
                    setAccountModal({ ...accountModal, defaultSafetyStock: e.target.value })
                  }
                />
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setAccountModal(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={saveAccountMut.isPending}>
                {saveAccountMut.isPending ? 'Kaydediliyor…' : 'Şifreli Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}

      {listingModal && (
        <div className="modal-backdrop" onClick={() => setListingModal(null)}>
          <form
            className="modal"
            style={{ maxWidth: 620, width: '95%' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateListing}
          >
            <h2>Pazaryerine Ürün Listele (Opt-in)</h2>
            <div className="row">
              <div className="field">
                <label>Mağaza *</label>
                <select
                  value={listingModal.accountId}
                  onChange={(e) => setListingModal({ ...listingModal, accountId: e.target.value })}
                >
                  {(accountsQ.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.channel} — {a.storeName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Hedef Tipi</label>
                <select
                  value={listingModal.targetType}
                  onChange={(e) =>
                    setListingModal({
                      ...listingModal,
                      targetType: e.target.value as 'variant' | 'group',
                    })
                  }
                >
                  <option value="variant">Tekil Varyant (SKU)</option>
                  <option value="group">Eşdeğerlik Grubu (TCH-ALT)</option>
                </select>
              </div>
              {listingModal.targetType === 'variant' ? (
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label>ERP Varyant *</label>
                  <select
                    required
                    value={listingModal.variantId}
                    onChange={(e) => {
                      const v = allVariants.find((item) => item.id === e.target.value);
                      setListingModal({
                        ...listingModal,
                        variantId: e.target.value,
                        externalSku: listingModal.externalSku || v?.sku || '',
                      });
                    }}
                  >
                    <option value="">Varyant seçin…</option>
                    {allVariants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.sku} — {v.productName} ({v.name})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label>Eşdeğerlik Grubu *</label>
                  <select
                    required
                    value={listingModal.equivalenceGroupId}
                    onChange={(e) => {
                      const g = (eqGroupsQ.data ?? []).find((item) => item.id === e.target.value);
                      setListingModal({
                        ...listingModal,
                        equivalenceGroupId: e.target.value,
                        externalSku: listingModal.externalSku || g?.altCode || '',
                      });
                    }}
                  >
                    <option value="">TCH-ALT grubu seçin…</option>
                    {(eqGroupsQ.data ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.altCode} — {g.canonicalName}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="field">
                <label>Pazaryeri SKU</label>
                <input
                  value={listingModal.externalSku}
                  onChange={(e) => setListingModal({ ...listingModal, externalSku: e.target.value })}
                  placeholder="stockCode"
                />
              </div>
              <div className="field">
                <label>Pazaryeri Barkod</label>
                <input
                  value={listingModal.externalBarcode}
                  onChange={(e) =>
                    setListingModal({ ...listingModal, externalBarcode: e.target.value })
                  }
                  placeholder="EAN / GTIN"
                />
              </div>
              <div className="field">
                <label>Güvenlik Stoğu</label>
                <input
                  type="number"
                  min={0}
                  value={listingModal.safetyStock}
                  onChange={(e) => setListingModal({ ...listingModal, safetyStock: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Minimum Alt Fiyat (Guardrail TL)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={listingModal.minAllowedPrice}
                  onChange={(e) =>
                    setListingModal({ ...listingModal, minAllowedPrice: e.target.value })
                  }
                  placeholder="Opsiyonel"
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>İzin Verilen Kalite Dereceleri (`QcGrade`)</label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                  {ALL_GRADES.map((g) => {
                    const checked = listingModal.allowedGrades.includes(g);
                    return (
                      <label key={g} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = checked
                              ? listingModal.allowedGrades.filter((x) => x !== g)
                              : [...listingModal.allowedGrades, g];
                            setListingModal({ ...listingModal, allowedGrades: next });
                          }}
                        />
                        {g}
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={listingModal.isEnabled}
                    onChange={(e) =>
                      setListingModal({ ...listingModal, isEnabled: e.target.checked })
                    }
                  />
                  Oluşturulur oluşturulmaz yayına aç (Opt-in)
                </label>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setListingModal(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={createListingMut.isPending}>
                {createListingMut.isPending ? 'Kaydediliyor…' : 'Listelemeyi Oluştur'}
              </button>
            </div>
          </form>
        </div>
      )}

      {invoiceModal && (
        <div className="modal-backdrop" onClick={() => setInvoiceModal(null)}>
          <form
            className="modal"
            style={{ maxWidth: 480, width: '95%' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              createInvoiceMut.mutate();
            }}
          >
            <h3>Fatura Kaydı — {invoiceModal.orderNumber}</h3>
            <div className="field">
              <label>Fatura Tipi</label>
              <select
                value={invoiceModal.invoiceType}
                onChange={(e) =>
                  setInvoiceModal({
                    ...invoiceModal,
                    invoiceType: e.target.value as 'E_ARSIV' | 'E_FATURA',
                  })
                }
              >
                <option value="E_ARSIV">e-Arşiv</option>
                <option value="E_FATURA">e-Fatura</option>
              </select>
            </div>
            <div className="field">
              <label>Fatura Numarası *</label>
              <input
                required
                value={invoiceModal.invoiceNumber}
                onChange={(e) =>
                  setInvoiceModal({ ...invoiceModal, invoiceNumber: e.target.value })
                }
                placeholder="Örn: TCH2026000000123"
              />
            </div>
            <div className="field">
              <label>ETTN (Opsiyonel)</label>
              <input
                value={invoiceModal.ettn}
                onChange={(e) => setInvoiceModal({ ...invoiceModal, ettn: e.target.value })}
                placeholder="UUID"
              />
            </div>
            <div className="field">
              <label>Fatura PDF / Görüntüleme Linki (Opsiyonel)</label>
              <input
                value={invoiceModal.publicUrl}
                onChange={(e) => setInvoiceModal({ ...invoiceModal, publicUrl: e.target.value })}
                placeholder="https://..."
              />
            </div>
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={invoiceModal.sendImmediately}
                  onChange={(e) =>
                    setInvoiceModal({ ...invoiceModal, sendImmediately: e.target.checked })
                  }
                />
                Kaydettikten hemen sonra pazaryeri API&apos;sine ilet
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setInvoiceModal(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={createInvoiceMut.isPending}>
                {createInvoiceMut.isPending ? 'Kaydediliyor…' : 'Faturayı Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}

      {returnModal && (
        <div className="modal-backdrop" onClick={() => setReturnModal(null)}>
          <form
            className="modal"
            style={{ maxWidth: 520, width: '95%' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              createManualReturnMut.mutate();
            }}
          >
            <h2>Yeni Pazaryeri İade / Claim Kaydı</h2>
            <div className="row">
              <div className="field">
                <label>Mağaza *</label>
                <select
                  value={returnModal.accountId}
                  onChange={(e) => setReturnModal({ ...returnModal, accountId: e.target.value })}
                >
                  {(accountsQ.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.channel} — {a.storeName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Claim / İade Talep No *</label>
                <input
                  required
                  value={returnModal.externalClaimId}
                  onChange={(e) =>
                    setReturnModal({ ...returnModal, externalClaimId: e.target.value })
                  }
                  placeholder="Örn. CLM-2026-001"
                />
              </div>
              <div className="field">
                <label>Dış Sipariş No (Opsiyonel)</label>
                <input
                  value={returnModal.externalOrderId}
                  onChange={(e) =>
                    setReturnModal({ ...returnModal, externalOrderId: e.target.value })
                  }
                />
              </div>
              <div className="field">
                <label>SKU / Stok Kodu</label>
                <input
                  value={returnModal.externalSku}
                  onChange={(e) => setReturnModal({ ...returnModal, externalSku: e.target.value })}
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Ürün Adı</label>
                <input
                  value={returnModal.productName}
                  onChange={(e) => setReturnModal({ ...returnModal, productName: e.target.value })}
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>İade Sebebi</label>
                <input
                  value={returnModal.reasonText}
                  onChange={(e) => setReturnModal({ ...returnModal, reasonText: e.target.value })}
                  placeholder="Müşteri beyanı / iade nedeni"
                />
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setReturnModal(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={createManualReturnMut.isPending}>
                {createManualReturnMut.isPending ? 'Kaydediliyor…' : 'Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}

      {publishListingId && (
        <div className="modal-backdrop" onClick={() => setPublishListingId(null)}>
          <div
            className="modal"
            style={{ maxWidth: 680, width: '95%', maxHeight: '85vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>Yayınlama Ön Kontrolü (Mod B — Yeni Kart Açma)</h2>
            {publishValidationQ.isLoading && <div className="muted">Kurallar ve kategori eşleştirmeleri kontrol ediliyor…</div>}
            {publishValidationQ.data && (
              <>
                <div style={{ marginBottom: 10 }}>
                  Durum:{' '}
                  <span className={`badge ${publishValidationQ.data.ready ? 'success' : 'danger'}`}>
                    {publishValidationQ.data.ready ? 'YAYINA HAZIR' : 'ENGELLİ'}
                  </span>
                </div>
                {publishValidationQ.data.blockers.length > 0 && (
                  <div className="error" style={{ marginBottom: 10 }}>
                    <strong>Engeller:</strong>
                    <ul style={{ margin: '4px 0 0 18px' }}>
                      {publishValidationQ.data.blockers.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {publishValidationQ.data.warnings.length > 0 && (
                  <div className="card" style={{ padding: 10, marginBottom: 10, fontSize: 12.5 }}>
                    <strong>Uyarılar:</strong> {publishValidationQ.data.warnings.join(' · ')}
                  </div>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                  <input
                    type="checkbox"
                    checked={softLaunchZeroStock}
                    onChange={(e) => setSoftLaunchZeroStock(e.target.checked)}
                  />
                  İlk yayında <strong>stok = 0 (Soft Launch)</strong> gönder (canlı kontrol sonrası stok açılsın)
                </label>
                {publishValidationQ.data.payloadPreview && (
                  <pre style={{ maxHeight: 220, overflow: 'auto', fontSize: 11.5, background: 'var(--surface-subtle)', padding: 10, borderRadius: 6 }}>
                    {JSON.stringify(publishValidationQ.data.payloadPreview, null, 2)}
                  </pre>
                )}
              </>
            )}
            <div className="modal-actions">
              <button type="button" onClick={() => setPublishListingId(null)}>
                Kapat
              </button>
              {canManage && publishValidationQ.data?.ready && (
                <button
                  type="button"
                  className="primary"
                  disabled={publishListingMut.isPending}
                  onClick={() => publishListingMut.mutate()}
                >
                  {publishListingMut.isPending ? 'Gönderiliyor…' : 'Pazaryerine Gönder'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {sendProductTarget && (
        <SendToMarketplaceModal
          productName={sendProductTarget.productName}
          variantOptions={sendProductTarget.variants}
          onClose={() => setSendProductTarget(null)}
        />
      )}

      {previewAccount && (
        <div className="modal-backdrop" onClick={() => setPreviewAccount(null)}>
          <div
            className="modal"
            style={{ maxWidth: 860, width: '96%', maxHeight: '85vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>
              {previewAccount.channel} · {previewAccount.storeName} —{' '}
              {previewKind === 'products' ? 'Mağaza Ürünleri (Salt Okunur)' : 'Son Siparişler / Paketler'}
            </h2>
            {(previewKind === 'products' ? previewProductsQ.isLoading : previewOrdersQ.isLoading) && (
              <div className="muted">Pazaryerinden veri çekiliyor…</div>
            )}
            {previewKind === 'products' && previewProductsQ.isError && (
              <div className="error">{(previewProductsQ.error as Error).message}</div>
            )}
            {previewKind === 'orders' && previewOrdersQ.isError && (
              <div className="error">{(previewOrdersQ.error as Error).message}</div>
            )}
            {previewKind === 'products' && previewProductsQ.data && (
              <>
                <p className="muted" style={{ fontSize: 12.5 }}>
                  Toplam kayıt: <strong>{previewProductsQ.data.totalCount ?? previewProductsQ.data.products.length}</strong> (ilk 20 gösteriliyor)
                </p>
                <table>
                  <thead>
                    <tr>
                      <th>Stok Kodu</th>
                      <th>Barkod</th>
                      <th>Ürün Adı</th>
                      <th>Fiyat</th>
                      <th>Stok</th>
                      <th>Durum</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewProductsQ.data.products.map((p, idx) => (
                      <tr key={`${p.stockCode || p.externalProductId || idx}`}>
                        <td>{p.stockCode || '—'}</td>
                        <td>{p.barcode || '—'}</td>
                        <td>{p.title}</td>
                        <td>{p.salePrice != null ? `${p.salePrice} TL` : '—'}</td>
                        <td>{p.quantity ?? '—'}</td>
                        <td>{p.status || '—'}</td>
                      </tr>
                    ))}
                    {previewProductsQ.data.products.length === 0 && (
                      <tr>
                        <td colSpan={6} className="muted">
                          Mağazada listelenen ürün bulunamadı.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </>
            )}
            {previewKind === 'orders' && previewOrdersQ.data && (
              <>
                <p className="muted" style={{ fontSize: 12.5 }}>
                  Toplam paket: <strong>{previewOrdersQ.data.totalCount ?? previewOrdersQ.data.orders.length}</strong> (ilk 20 gösteriliyor)
                </p>
                <table>
                  <thead>
                    <tr>
                      <th>Sipariş No</th>
                      <th>Paket ID</th>
                      <th>Durum</th>
                      <th>Tutar</th>
                      <th>Kalemler</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewOrdersQ.data.orders.map((o, idx) => (
                      <tr key={`${o.externalPackageId || o.externalOrderId || idx}`}>
                        <td>{o.externalOrderNumber || o.externalOrderId}</td>
                        <td>{o.externalPackageId || '—'}</td>
                        <td>{o.status}</td>
                        <td>{o.totalAmount != null ? `${o.totalAmount} TL` : '—'}</td>
                        <td>{o.items.map((i) => `${i.stockCode || i.barcode || 'Kalem'} ×${i.quantity}`).join(', ') || '—'}</td>
                      </tr>
                    ))}
                    {previewOrdersQ.data.orders.length === 0 && (
                      <tr>
                        <td colSpan={5} className="muted">
                          Kayıtlı sevkiyat paketi bulunamadı.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </>
            )}
            <div className="modal-actions">
              <button type="button" onClick={() => setPreviewAccount(null)}>
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
