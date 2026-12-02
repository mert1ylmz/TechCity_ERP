import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { InlineCatalogMatchModal, UnmatchedOrderItemTarget } from '../components/InlineCatalogMatchModal';
import { MarketplaceCatalogView } from '../components/MarketplaceCatalogView';
import { ChannelEmblem } from '../components/MarketplaceEmblems';
import { useUiFeedback } from '../context/UiFeedbackContext';
import {
  SendToMarketplaceModal,
  SendToMarketplaceVariantOption,
} from '../components/SendToMarketplaceModal';

const PIXA_NAVY = 'var(--accent)';

const pixaTableWrapStyle: React.CSSProperties = {
  background: 'var(--surface)',
  borderRadius: 'var(--radius-lg)',
  border: '1px solid var(--border)',
  boxShadow: 'var(--shadow-sm)',
  overflowX: 'auto',
};

const pixaThStyle: React.CSSProperties = {
  padding: '12px 14px',
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--text-secondary)',
  background: 'var(--surface-subtle)',
  borderBottom: '1px solid var(--border)',
  textAlign: 'left',
};

const pixaTdStyle: React.CSSProperties = {
  padding: '14px',
  borderBottom: '1px solid var(--border)',
  verticalAlign: 'top',
};

const pixaNavyBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '7px 13px',
  borderRadius: 'var(--radius)',
  background: 'var(--accent)',
  color: '#ffffff',
  border: '1px solid var(--accent)',
  fontWeight: 600,
  fontSize: 12.5,
  cursor: 'pointer',
};

const pixaOutlineBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '7px 12px',
  borderRadius: 'var(--radius)',
  background: 'var(--surface)',
  color: 'var(--text-secondary)',
  border: '1px solid var(--border-strong)',
  fontWeight: 600,
  fontSize: 12.5,
  cursor: 'pointer',
};

function pixaPillStyle(tone: 'success' | 'warning' | 'danger' | 'neutral' | 'indigo'): React.CSSProperties {
  const map = {
    success: { bg: 'var(--ok-bg)', fg: 'var(--ok)', border: 'var(--ok-border)' },
    warning: { bg: 'var(--warn-bg)', fg: 'var(--warn)', border: 'var(--warn-border)' },
    danger: { bg: 'var(--danger-bg)', fg: 'var(--danger)', border: 'var(--danger-border)' },
    indigo: { bg: 'var(--accent-soft)', fg: 'var(--accent-hover)', border: 'var(--border)' },
    neutral: { bg: 'var(--surface-subtle)', fg: 'var(--text-secondary)', border: 'var(--border)' },
  }[tone];
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '3px 10px',
    borderRadius: 999,
    fontSize: 11.5,
    fontWeight: 600,
    background: map.bg,
    color: map.fg,
    border: `1px solid ${map.border}`,
  };
}

function formatOrderStatus(order: { status: string; awaitingQcAllocation?: boolean; items?: Array<{ variant?: unknown | null }> }): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral' | 'indigo';
} {
  if (order.awaitingQcAllocation) {
    return { label: 'Öncelikli KK Bekliyor', tone: 'warning' };
  }
  if (order.status === 'STOCK_SHORTAGE') {
    const hasUnmatchedProduct = (order.items ?? []).some((it) => !it.variant);
    if (hasUnmatchedProduct) {
      return { label: 'Ürün Kartı Eşleşmedi', tone: 'warning' };
    }
    return { label: 'Stok Yetersiz', tone: 'danger' };
  }
  switch (order.status) {
    case 'NEW':
      return { label: 'Yeni Sipariş', tone: 'indigo' };
    case 'RESERVED':
      return { label: 'Stok Ayrıldı', tone: 'indigo' };
    case 'PICKING':
      return { label: 'Toplanıyor', tone: 'indigo' };
    case 'PACKED':
      return { label: 'Paketlendi', tone: 'success' };
    case 'SHIPPED':
      return { label: 'Kargolandı', tone: 'success' };
    case 'CANCELLED':
      return { label: 'İptal Edildi', tone: 'danger' };
    default:
      return { label: order.status, tone: 'neutral' };
  }
}

function formatPackageStatus(status: string): string {
  switch (status) {
    case 'CREATED':
      return 'Oluşturuldu';
    case 'PICKED':
      return 'Toplandı';
    case 'PACKED':
      return 'Paketlendi';
    case 'SHIPPED':
      return 'Kargolandı';
    case 'CANCELLED':
      return 'İptal Edildi';
    default:
      return status;
  }
}

function formatReturnStatus(status: string): string {
  switch (status) {
    case 'OPEN':
      return 'Açık';
    case 'RECEIVED':
      return 'Teslim Alındı';
    case 'CLOSED':
      return 'Kapandı';
    case 'PENDING':
      return 'Bekliyor';
    case 'APPROVED':
      return 'Onaylandı';
    case 'REJECTED':
      return 'Reddedildi';
    default:
      return status;
  }
}

function formatReturnDecision(decision: string): string {
  switch (decision) {
    case 'PENDING':
      return 'Karar Bekliyor';
    case 'APPROVED':
      return 'Onaylandı';
    case 'REJECTED':
      return 'Reddedildi';
    default:
      return decision;
  }
}

function formatInvoiceStatus(status: string): string {
  switch (status) {
    case 'PENDING':
      return 'Bekliyor';
    case 'ISSUED':
      return 'Kesildi';
    case 'SENT':
      return 'Gönderildi';
    case 'FAILED':
      return 'Hatalı';
    default:
      return status;
  }
}

function formatJobStatus(status: string): string {
  switch (status) {
    case 'QUEUED':
      return 'Sırada';
    case 'SUBMITTED':
      return 'Gönderildi';
    case 'COMPLETED':
      return 'Tamamlandı';
    case 'PARTIAL':
      return 'Kısmi Başarılı';
    case 'FAILED':
      return 'Hatalı';
    case 'DLQ':
      return 'Başarısız';
    default:
      return status;
  }
}

type Channel = 'TRENDYOL' | 'HEPSIBURADA' | 'N11' | 'IDEFIX' | 'AMAZON';
type TabKey = 'overview' | 'products' | 'orders' | 'returns' | 'settings';
type ProductsSubTab = 'warehouse' | 'listings';
type OrdersSubTab = 'list' | 'invoices' | 'profitability';
type SettingsSubTab = 'accounts' | 'mappings' | 'advanced';
type QcGrade = 'A' | 'B' | 'C' | 'D' | 'D1' | 'D2' | 'D3';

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
  awaitingQcAllocation?: boolean;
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
  awaitingQcAllocation?: boolean;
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
    variant?: {
      sku: string;
      name: string;
      product?: { id: string; name: string; imageUrl?: string | null } | null;
    } | null;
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

const ALL_GRADES: QcGrade[] = ['A', 'B', 'C', 'D', 'D1', 'D2', 'D3'];

export function MarketplacePanel({ me }: { me: Me }) {
  const qc = useQueryClient();
  const { confirm } = useUiFeedback();
  const canManage = me.permissions.includes('marketplace.manage') || me.permissions.includes('user.manage');
  const canApproveDGrade = me.permissions.includes('user.manage') || me.permissions.includes('qc.manage');
  const canFulfill = canManage || me.permissions.includes('marketplace.fulfill');
  const canDecideReturns = canManage || me.permissions.includes('marketplace.returns_decide');
  const [tab, setTab] = useState<TabKey>('products');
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
  const [inlineMatchTarget, setInlineMatchTarget] = useState<UnmatchedOrderItemTarget | null>(null);
  const [returnSearch, setReturnSearch] = useState('');
  const [returnDecisionFilter, setReturnDecisionFilter] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [unmatchedReconcileItems, setUnmatchedReconcileItems] = useState<
    Array<{ stockCode?: string; barcode?: string; title: string }>
  >([]);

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
      api<{
        fetched: number;
        matched: number;
        unmatchedCount: number;
        unmatched?: Array<{ stockCode?: string; barcode?: string; title: string }>;
      }>(
        `/marketplace/accounts/${accountId}/reconcile`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['mp-listings'] });
      setErr('');
      setUnmatchedReconcileItems(res.unmatched ?? []);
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
          ? `Seri takası yapıldı (${res.swappedFromSerial} → ${res.erpSerial}) ve toplandı olarak işaretlendi.`
          : `Cihaz (${res.erpSerial}) toplandı.`,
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
      setMsg('Paketleme tamamlandı.');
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
      setMsg('Sevkiyat tamamlandı ve stok hareketi işlendi.');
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
      setMsg('İş tekrar sıraya alındı.');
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
      setMsg('İade cihaz karantina rafına kabul edildi; kalite kontrol sürecine hazır.');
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
      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
        {/* Sol Pixa Navigasyon Menüsü */}
        <aside
          style={{
            width: 190,
            flexShrink: 0,
            background: '#ffffff',
            border: '1px solid #eaecf0',
            borderRadius: 12,
            padding: '14px 10px',
            boxShadow: '0 1px 2px rgba(16, 24, 40, 0.04)',
            position: 'sticky',
            top: 12,
            display: 'grid',
            gap: 4,
          }}
        >
          <div style={{ padding: '4px 10px 8px', fontSize: 11.5, fontWeight: 700, color: '#667085', letterSpacing: '0.03em', textTransform: 'uppercase' }}>
            Pazaryeri
          </div>

          {[
            {
              key: 'products',
              label: 'Katalog Yönetimi',
              icon: '📦',
              active: tab === 'products',
              onClick: () => setTab('products'),
              badge: null as number | null,
              badgeDanger: false,
            },
            {
              key: 'orders',
              label: 'Siparişler',
              icon: '🛒',
              active: tab === 'orders' && ordersSubTab !== 'profitability',
              onClick: () => {
                setTab('orders');
                if (ordersSubTab === 'profitability') setOrdersSubTab('list');
              },
              badge: dash && dash.orders.pendingFulfillment > 0 ? dash.orders.pendingFulfillment : null,
              badgeDanger: false,
            },
            {
              key: 'returns',
              label: 'İadeler',
              icon: '↩️',
              active: tab === 'returns',
              onClick: () => setTab('returns'),
              badge: dash && dash.returns.pendingDecision > 0 ? dash.returns.pendingDecision : null,
              badgeDanger: false,
            },
            {
              key: 'reports',
              label: 'Raporlar',
              icon: '📊',
              active: tab === 'orders' && ordersSubTab === 'profitability',
              onClick: () => {
                setTab('orders');
                setOrdersSubTab('profitability');
              },
              badge: null as number | null,
              badgeDanger: false,
            },
            {
              key: 'settings',
              label: 'Mağazalar & Ayarlar',
              icon: '⚙️',
              active: tab === 'settings',
              onClick: () => setTab('settings'),
              badge: alertJobCount > 0 ? alertJobCount : null,
              badgeDanger: true,
            },
          ].map((nav) => (
            <button
              key={nav.key}
              type="button"
              onClick={nav.onClick}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 8,
                border: 'none',
                background: nav.active ? '#eef2ff' : 'transparent',
                color: nav.active ? '#3730a3' : '#344054',
                fontWeight: nav.active ? 700 : 500,
                fontSize: 13,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'background 0.12s ease',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <span>{nav.icon}</span>
                <span>{nav.label}</span>
              </span>
              {nav.badge !== null && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '1px 7px',
                    borderRadius: 999,
                    background: nav.badgeDanger ? '#fef3f2' : '#e0e7ff',
                    color: nav.badgeDanger ? '#b42318' : '#3730a3',
                  }}
                >
                  {nav.badge}
                </span>
              )}
            </button>
          ))}

          {canManage && tab === 'settings' && settingsSubTab === 'accounts' && (
            <button
              type="button"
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
              style={{
                marginTop: 8,
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #2c3856',
                background: '#2c3856',
                color: '#ffffff',
                fontWeight: 600,
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              + Yeni Mağaza Bağla
            </button>
          )}

          {canFulfill && tab === 'returns' && (accountsQ.data?.length ?? 0) > 0 && (
            <button
              type="button"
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
              style={{
                marginTop: 8,
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #2c3856',
                background: '#2c3856',
                color: '#ffffff',
                fontWeight: 600,
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              + İade Kaydı Aç
            </button>
          )}
        </aside>

        {/* Sağ Ana İçerik Alanı */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {msg && <div className="success" style={{ marginBottom: 12 }}>{msg}</div>}
          {unmatchedReconcileItems.length > 0 && (
            <div
              style={{
                marginBottom: 16,
                padding: 12,
                border: '1px solid #e2e8f0',
                borderRadius: 8,
                backgroundColor: '#fffbeb',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>
                  Eşleşmeyen Pazaryeri Ürünleri ({unmatchedReconcileItems.length})
                </strong>
                <button
                  type="button"
                  style={{ ...pixaOutlineBtnStyle, padding: '2px 8px', fontSize: 12 }}
                  onClick={() => setUnmatchedReconcileItems([])}
                >
                  Kapat
                </button>
              </div>
              <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1px solid #cbd5e1' }}>
                      <th style={{ padding: '4px 6px' }}>#</th>
                      <th style={{ padding: '4px 6px' }}>Ürün Adı</th>
                      <th style={{ padding: '4px 6px' }}>Barkod</th>
                      <th style={{ padding: '4px 6px' }}>Stok Kodu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unmatchedReconcileItems.map((item, idx) => (
                      <tr key={`${item.barcode ?? ''}-${item.stockCode ?? ''}-${idx}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '4px 6px' }}>{idx + 1}</td>
                        <td style={{ padding: '4px 6px' }}>{item.title || '—'}</td>
                        <td style={{ padding: '4px 6px', fontFamily: 'monospace' }}>{item.barcode || '—'}</td>
                        <td style={{ padding: '4px 6px', fontFamily: 'monospace' }}>{item.stockCode || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {err && <div className="error" style={{ marginBottom: 12 }}>{err}</div>}

      {tab === 'settings' && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#101828', letterSpacing: '-0.02em' }}>
            Mağazalar &amp; Ayarlar
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', gap: 4, padding: 4, borderRadius: 10, background: '#ffffff', border: '1px solid #eaecf0' }}>
              <button
                type="button"
                onClick={() => setSettingsSubTab('accounts')}
                style={{
                  padding: '7px 14px',
                  borderRadius: 7,
                  border: 'none',
                  background: settingsSubTab === 'accounts' ? PIXA_NAVY : 'transparent',
                  color: settingsSubTab === 'accounts' ? '#ffffff' : '#475467',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                Bağlı Mağazalar ({accountsQ.data?.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setSettingsSubTab('mappings')}
                style={{
                  padding: '7px 14px',
                  borderRadius: 7,
                  border: 'none',
                  background: settingsSubTab === 'mappings' ? PIXA_NAVY : 'transparent',
                  color: settingsSubTab === 'mappings' ? '#ffffff' : '#475467',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                Kategori Eşleştirme
              </button>
              <button
                type="button"
                onClick={() => setSettingsSubTab('advanced')}
                style={{
                  padding: '7px 14px',
                  borderRadius: 7,
                  border: 'none',
                  background: settingsSubTab === 'advanced' ? PIXA_NAVY : 'transparent',
                  color: settingsSubTab === 'advanced' ? '#ffffff' : '#475467',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                Kuyruk &amp; API Logları{alertJobCount > 0 ? ` (${alertJobCount})` : ''}
              </button>
            </div>
            {canManage && settingsSubTab === 'accounts' && (
              <button
                type="button"
                style={pixaNavyBtnStyle}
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
          </div>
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
                Trendyol, Hepsiburada, n11, İdefix veya Amazon TR mağaza anahtarlarınızı şifreli olarak ekleyip bağlantıyı doğrulayın.
              </div>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: 14 }}>
            {(accountsQ.data ?? []).map((acc) => (
              <div
                key={acc.id}
                style={{
                  background: '#ffffff',
                  borderRadius: 12,
                  border: '1px solid #eaecf0',
                  boxShadow: '0 1px 3px rgba(16, 24, 40, 0.05)',
                  padding: 18,
                  display: 'grid',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                  <div>
                    <ChannelEmblem channel={acc.channel} storeName={acc.storeName} isEnabled={acc.isActive && !acc.isKillSwitchOn} size="md" />
                    <div style={{ fontWeight: 700, fontSize: 15.5, color: '#101828', marginTop: 8 }}>{acc.storeName}</div>
                    <div className="mono" style={{ fontSize: 11.5, color: '#667085', marginTop: 2 }}>{acc.credentialsHint}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <span style={pixaPillStyle(acc.isKillSwitchOn ? 'danger' : acc.isActive ? 'success' : 'neutral')}>
                      ● {acc.isKillSwitchOn ? 'Acil Durdurma Aktif' : acc.isActive ? 'Aktif' : 'Pasif'}
                    </span>
                    <div style={{ fontSize: 11.5, color: '#667085', marginTop: 6 }}>
                      {acc._count?.listings ?? 0} listeleme · {acc._count?.apiLogs ?? 0} API kaydı
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 12, padding: '8px 10px', borderRadius: 8, background: '#f9fafb', border: '1px solid #f2f4f7', fontSize: 12.5 }}>
                  <div>
                    <span style={{ color: '#667085' }}>İzinli Kalite Derecesi:</span>{' '}
                    <strong>{(acc.defaultAllowedGrades ?? ['A', 'B']).join(', ')}</strong>
                  </div>
                  <div>
                    <span style={{ color: '#667085' }}>Güvenlik Stoğu:</span>{' '}
                    <strong>{acc.defaultSafetyStock}</strong>
                  </div>
                </div>

                <div style={{ fontSize: 12 }}>
                  {acc.lastValidatedAt ? (
                    <>
                      <span style={pixaPillStyle(acc.lastValidationOk ? 'success' : 'danger')}>
                        ● {acc.lastValidationOk ? 'Bağlantı Doğrulandı' : 'Bağlantı Hatası'}
                      </span>
                      <div style={{ color: '#667085', marginTop: 5 }}>
                        {acc.lastValidationMessage || '—'}
                      </div>
                    </>
                  ) : (
                    <span style={{ color: '#667085' }}>Henüz canlı bağlantı testi yapılmadı.</span>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4, borderTop: '1px solid #f2f4f7' }}>
                  {canManage && (
                    <>
                      <button
                        type="button"
                        style={pixaNavyBtnStyle}
                        disabled={validateMut.isPending}
                        onClick={() => validateMut.mutate(acc.id)}
                      >
                        Bağlantıyı Test Et
                      </button>
                      <button
                        type="button"
                        style={pixaOutlineBtnStyle}
                        disabled={reconcileMut.isPending}
                        onClick={() => reconcileMut.mutate(acc.id)}
                      >
                        Ürünleri Çek &amp; Eşleştir
                      </button>
                      <button
                        type="button"
                        style={pixaOutlineBtnStyle}
                        disabled={syncOrdersMut.isPending}
                        onClick={() => syncOrdersMut.mutate(acc.id)}
                      >
                        Sipariş Çek
                      </button>
                      <button
                        type="button"
                        style={pixaOutlineBtnStyle}
                        disabled={syncReturnsMut.isPending}
                        onClick={() => syncReturnsMut.mutate(acc.id)}
                      >
                        İade Çek
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    style={pixaOutlineBtnStyle}
                    onClick={() => {
                      setPreviewKind('products');
                      setPreviewAccount(acc);
                    }}
                  >
                    Ürünleri Önizle
                  </button>
                  <button
                    type="button"
                    style={pixaOutlineBtnStyle}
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
                        style={pixaOutlineBtnStyle}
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
                        {acc.isKillSwitchOn ? 'Satışı Yeniden Aç' : 'Acil Durdur'}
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
        <MarketplaceCatalogView
          accounts={accountsQ.data ?? []}
          canManage={canManage}
          canApproveDGrade={canApproveDGrade}
          onNavigateTab={setTab}
          onNotice={(m) => {
            setErr('');
            setMsg(m);
          }}
          onError={(e) => {
            setMsg('');
            setErr(e);
          }}
        />
      )}

      {tab === 'orders' && ordersSubTab !== 'profitability' && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#101828', letterSpacing: '-0.02em' }}>
            {ordersSubTab === 'invoices' ? `Faturalar (${invoicesQ.data?.length ?? 0})` : `Siparişler (${ordersQ.data?.length ?? 0})`}
          </h2>
          <div style={{ display: 'inline-flex', gap: 4, padding: 4, borderRadius: 10, background: '#ffffff', border: '1px solid #eaecf0' }}>
            <button
              type="button"
              onClick={() => setOrdersSubTab('list')}
              style={{
                padding: '7px 14px',
                borderRadius: 7,
                border: 'none',
                background: ordersSubTab === 'list' ? PIXA_NAVY : 'transparent',
                color: ordersSubTab === 'list' ? '#ffffff' : '#475467',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Siparişler &amp; Kargo {dash ? `(${dash.orders.pendingFulfillment})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setOrdersSubTab('invoices')}
              style={{
                padding: '7px 14px',
                borderRadius: 7,
                border: 'none',
                background: ordersSubTab === 'invoices' ? PIXA_NAVY : 'transparent',
                color: ordersSubTab === 'invoices' ? '#ffffff' : '#475467',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Faturalar {pendingInvoiceCount > 0 ? `(${pendingInvoiceCount})` : ''}
            </button>
          </div>
        </div>
      )}

      {tab === 'orders' && ordersSubTab === 'list' && (() => {
        const allOrders = ordersQ.data ?? [];
        const pendingOrdersCount = allOrders.filter((o) => !['SHIPPED', 'CANCELLED'].includes(o.status)).length;
        const shippedOrdersCount = allOrders.filter((o) => o.status === 'SHIPPED').length;
        const problemOrdersCount = allOrders.filter((o) => o.status === 'STOCK_SHORTAGE' || o.status === 'CANCELLED').length;
        return (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
            {[
              { label: 'Toplam Sipariş', val: allOrders.length, status: '', tone: '#101828' },
              { label: 'Kargo Bekleyen', val: pendingOrdersCount, status: 'RESERVED', tone: '#3730a3' },
              { label: 'Kargolanan', val: shippedOrdersCount, status: 'SHIPPED', tone: '#027a48' },
              { label: 'Eşleşmeyen / İptal', val: problemOrdersCount, status: 'CANCELLED', tone: '#b42318' },
            ].map((k) => {
              const active = orderStatusFilter === k.status;
              return (
                <button
                  key={k.label}
                  type="button"
                  onClick={() => setOrderStatusFilter(k.status)}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-lg)',
                    background: 'var(--surface)',
                    border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                    boxShadow: 'var(--shadow-sm)',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500 }}>{k.label}</div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: k.tone, marginTop: 6 }}>{k.val}</div>
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Sipariş no, SKU, barkod veya ürün ara…"
                style={{ width: 290, maxWidth: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #d0d5dd', background: '#ffffff' }}
              />
              <select
                value={orderStatusFilter}
                onChange={(e) => setOrderStatusFilter(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #d0d5dd', background: '#ffffff' }}
              >
                <option value="">Tüm Durumlar</option>
                <option value="NEW">Yeni Sipariş</option>
                <option value="RESERVED">Stok Ayrıldı</option>
                <option value="PICKING">Toplanıyor</option>
                <option value="PACKED">Paketlendi</option>
                <option value="SHIPPED">Kargolandı</option>
                <option value="STOCK_SHORTAGE">Ürün Kartı / Stok Uyuşmazlığı</option>
                <option value="CANCELLED">İptal Edildi</option>
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {canManage && (accountsQ.data ?? []).slice(0, 3).map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  style={pixaOutlineBtnStyle}
                  disabled={syncOrdersMut.isPending}
                  onClick={() => syncOrdersMut.mutate(acc.id)}
                >
                  <ChannelEmblem channel={acc.channel} isEnabled size="xs" />
                  <span>Sipariş Çek</span>
                </button>
              ))}
              <button type="button" style={pixaOutlineBtnStyle} onClick={() => ordersQ.refetch()}>
                ☁️ Yenile
              </button>
            </div>
          </div>

          <div style={pixaTableWrapStyle}>
            <div className="table-scroll" style={{ maxHeight: 620, overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={pixaThStyle}>↕ Sipariş No</th>
                  <th style={pixaThStyle}>↕ Durum &amp; Tutar</th>
                  <th style={pixaThStyle}>Kalemler &amp; Tahsisli Seri</th>
                  <th style={pixaThStyle}>Paketler &amp; Sevkiyat</th>
                </tr>
              </thead>
              <tbody>
                {filteredOrders.map((o) => {
                  const statusInfo = formatOrderStatus(o);
                  return (
                <tr key={o.id} style={{ background: '#ffffff' }}>
                  <td style={pixaTdStyle}>
                    <div style={{ fontWeight: 700, color: '#101828', marginBottom: 6 }}>{o.externalOrderNumber || o.externalOrderId}</div>
                    <ChannelEmblem channel={o.account.channel} storeName={o.account.storeName} isEnabled size="xs" />
                  </td>
                  <td style={pixaTdStyle}>
                    <span style={pixaPillStyle(statusInfo.tone)}>
                      ● {statusInfo.label}
                    </span>
                    <div style={{ marginTop: 6, fontSize: 13, fontWeight: 600, color: '#101828' }}>
                      {o.totalAmount != null ? `${Number(o.totalAmount).toFixed(2)} ₺` : '—'}
                    </div>
                    {canManage && o.status !== 'CANCELLED' && o.status !== 'SHIPPED' && (
                      <button
                        type="button"
                        className="sm danger"
                        style={{ marginTop: 8 }}
                        onClick={async () => {
                          const ok = await confirm({
                            title: '⚠️ Siparişi İptal Et',
                            message: 'Sipariş iptal edilip rezerve cihazlar stoğa açılsın mı?',
                            confirmLabel: 'Siparişi İptal Et',
                            danger: true,
                          });
                          if (ok) {
                            cancelOrderMut.mutate(o.id);
                          }
                        }}
                      >
                        İptal Et
                      </button>
                    )}
                  </td>
                  <td style={{ ...pixaTdStyle, fontSize: 12.5 }}>
                    {o.items.map((item) => {
                      const imgUrl = item.variant?.product?.imageUrl;
                      const prodTitle = item.variant?.product?.name || item.productName;
                      return (
                        <div key={item.id} style={{ marginBottom: 8, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                          {imgUrl && (
                            <img
                              src={imgUrl}
                              alt={prodTitle || item.variant?.sku || 'Ürün'}
                              style={{
                                width: 38,
                                height: 38,
                                objectFit: 'contain',
                                borderRadius: 6,
                                border: '1px solid #e4e7ec',
                                background: '#fff',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          <div style={{ minWidth: 0 }}>
                            {prodTitle && (
                              <div style={{ fontWeight: 600, color: '#101828', lineHeight: 1.3 }}>
                                {prodTitle}
                              </div>
                            )}
                            <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                              <strong>{item.variant?.sku || item.externalSku || item.externalBarcode || 'Kalem'}</strong> ×{' '}
                              {item.quantity}
                            </div>
                            {!item.variant && (item.externalBarcode || item.externalSku) && (
                              <button
                                type="button"
                                className="sm secondary"
                                style={{ marginTop: 4 }}
                                onClick={() =>
                                  setInlineMatchTarget({
                                    externalBarcode: item.externalBarcode,
                                    externalSku: item.externalSku,
                                    productName: item.productName,
                                    channel: o.account.channel,
                                    orderNumber: o.externalOrderNumber || o.externalOrderId,
                                  })
                                }
                              >
                                🔗 Katalogdan Eşleştir
                              </button>
                            )}
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                              {item.allocations.map((a) => (
                                <span
                                  key={a.id}
                                  style={pixaPillStyle(a.pickedAt ? 'success' : 'neutral')}
                                >
                                  {a.unit.erpSerial} ({a.unit.qcGrade || '—'}) {a.pickedAt ? '✓' : '⏳'}
                                </span>
                              ))}
                              {item.allocations.length === 0 && (
                                <span className="muted">Tahsis yok</span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </td>
                  <td style={pixaTdStyle}>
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
                          placeholder="ERP Seri No okut…"
                          style={{ width: 180, padding: '5px 8px', borderRadius: 7, border: '1px solid #d0d5dd' }}
                        />
                        <button type="submit" style={{ ...pixaNavyBtnStyle, padding: '5px 10px', fontSize: 12 }} disabled={pickMut.isPending}>
                          Seri Okut
                        </button>
                      </form>
                    )}
                    {o.packages.map((pkg) => (
                      <div
                        key={pkg.id}
                        style={{
                          padding: '8px 10px',
                          border: '1px solid #eaecf0',
                          background: '#f9fafb',
                          borderRadius: 8,
                          marginBottom: 6,
                          fontSize: 12,
                        }}
                      >
                        <div>
                          Paket <code>{pkg.externalPackageId}</code> · <strong>{formatPackageStatus(pkg.status)}</strong>
                        </div>
                        {canFulfill && pkg.status !== 'PACKED' && pkg.status !== 'SHIPPED' && pkg.status !== 'CANCELLED' && (
                          <button
                            type="button"
                            style={{ ...pixaOutlineBtnStyle, padding: '4px 10px', fontSize: 11.5, marginTop: 6 }}
                            onClick={() => packMut.mutate(pkg.id)}
                          >
                            Paketle
                          </button>
                        )}
                        {canFulfill && pkg.status === 'PACKED' && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                            <input
                              value={shipTrackingByPkg[pkg.id] || ''}
                              onChange={(e) =>
                                setShipTrackingByPkg((prev) => ({ ...prev, [pkg.id]: e.target.value }))
                              }
                              placeholder="Takip No (isteğe bağlı)"
                              style={{ width: 140, padding: '4px 8px', borderRadius: 7, border: '1px solid #d0d5dd' }}
                            />
                            <button
                              type="button"
                              style={{ ...pixaNavyBtnStyle, padding: '5px 10px', fontSize: 11.5 }}
                              onClick={() =>
                                shipMut.mutate({
                                  packageId: pkg.id,
                                  trackingNumber: shipTrackingByPkg[pkg.id],
                                })
                              }
                            >
                              Kargola
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </td>
                </tr>
                  );
                })}
                {!ordersQ.isLoading && filteredOrders.length === 0 && (
                  <tr>
                    <td colSpan={4} style={{ padding: 28, textAlign: 'center', color: '#667085' }}>
                      Kriterlere uygun pazaryeri siparişi yok.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
        );
      })()}

      {tab === 'settings' && settingsSubTab === 'mappings' && (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ ...pixaTableWrapStyle, padding: 18 }}>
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
        </div>
      )}

      {tab === 'returns' && (() => {
        const allReturns = returnsQ.data ?? [];
        const pendingRet = allReturns.filter((r) => r.decision === 'PENDING').length;
        const approvedRet = allReturns.filter((r) => r.decision === 'APPROVED').length;
        const rejectedRet = allReturns.filter((r) => r.decision === 'REJECTED').length;
        const q = returnSearch.trim().toLowerCase();
        const filteredReturns = allReturns.filter((r) => {
          if (returnDecisionFilter && r.decision !== returnDecisionFilter) return false;
          if (!q) return true;
          const hay = `${r.externalClaimId} ${r.order?.externalOrderNumber ?? r.externalOrderId ?? ''} ${r.reasonText ?? ''} ${r.account.storeName} ${r.items.map((i) => `${i.productName ?? ''} ${i.externalSku ?? ''}`).join(' ')}`.toLowerCase();
          return hay.includes(q);
        });
        return (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#101828', letterSpacing: '-0.02em' }}>
              İadeler ({allReturns.length})
            </h2>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" style={pixaOutlineBtnStyle} onClick={() => returnsQ.refetch()}>
                ☁️ Yenile
              </button>
              {canFulfill && (accountsQ.data?.length ?? 0) > 0 && (
                <button
                  type="button"
                  style={pixaNavyBtnStyle}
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
            {[
              { label: 'Toplam İade', val: allReturns.length, filter: '', color: '#101828' },
              { label: 'Karar Bekleyen', val: pendingRet, filter: 'PENDING', color: '#3730a3' },
              { label: 'Onaylanan', val: approvedRet, filter: 'APPROVED', color: '#027a48' },
              { label: 'Reddedilen', val: rejectedRet, filter: 'REJECTED', color: '#b42318' },
            ].map((k) => {
              const active = returnDecisionFilter === k.filter;
              return (
                <button
                  key={k.label}
                  type="button"
                  onClick={() => setReturnDecisionFilter(k.filter)}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-lg)',
                    background: 'var(--surface)',
                    border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                    boxShadow: 'var(--shadow-sm)',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500 }}>{k.label}</div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: k.color, marginTop: 6 }}>{k.val}</div>
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <input
              value={returnSearch}
              onChange={(e) => setReturnSearch(e.target.value)}
              placeholder="Talep no, sipariş no, ürün adı veya iade sebebi ara…"
              style={{ width: 320, maxWidth: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #d0d5dd', background: '#ffffff' }}
            />
            {canManage && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(accountsQ.data ?? []).slice(0, 3).map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    style={pixaOutlineBtnStyle}
                    disabled={syncReturnsMut.isPending}
                    onClick={() => syncReturnsMut.mutate(acc.id)}
                  >
                    <ChannelEmblem channel={acc.channel} isEnabled size="xs" />
                    <span>İade Çek</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div style={pixaTableWrapStyle}>
            <div className="table-scroll" style={{ maxHeight: 620, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={pixaThStyle}>↕ Talep / Sipariş</th>
                    <th style={pixaThStyle}>Mağaza &amp; İade Sebebi</th>
                    <th style={pixaThStyle}>İade Kalemleri &amp; Depo Karantina Kabulü</th>
                    <th style={pixaThStyle}>Durum &amp; Karar</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReturns.map((r) => (
                    <tr key={r.id} style={{ background: '#ffffff' }}>
                      <td style={pixaTdStyle}>
                        <div style={{ fontWeight: 700, color: '#101828' }}>{r.externalClaimId}</div>
                        <div className="mono muted" style={{ fontSize: 12, marginTop: 3 }}>
                          Sipariş: {r.order?.externalOrderNumber || r.externalOrderId || '—'}
                        </div>
                      </td>
                      <td style={{ ...pixaTdStyle, fontSize: 12.5 }}>
                        <div style={{ marginBottom: 6 }}>
                          <ChannelEmblem channel={r.account.channel} storeName={r.account.storeName} isEnabled size="xs" />
                        </div>
                        <div style={{ color: '#475467' }}>{r.reasonText || r.reasonCode || '—'}</div>
                      </td>
                      <td style={{ ...pixaTdStyle, fontSize: 12.5 }}>
                        {r.items.map((item) => (
                          <div key={item.id} style={{ marginBottom: 6 }}>
                            <div style={{ color: '#101828' }}>
                              <strong>{item.productName || item.externalSku || 'Ürün'}</strong> × {item.quantity}
                            </div>
                            {item.unit ? (
                              <span style={{ ...pixaPillStyle('success'), marginTop: 4 }}>
                                ● {item.unit.erpSerial} · {item.unit.status} ({item.unit.qcGrade || 'KK Bekliyor'})
                              </span>
                            ) : (
                              canFulfill && (
                                <form
                                  style={{ display: 'flex', gap: 6, marginTop: 6 }}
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
                                    placeholder="ERP Seri No okut…"
                                    style={{ width: 170, padding: '5px 8px', borderRadius: 7, border: '1px solid #d0d5dd' }}
                                  />
                                  <button
                                    type="submit"
                                    style={{ ...pixaNavyBtnStyle, padding: '5px 10px', fontSize: 12 }}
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
                      <td style={pixaTdStyle}>
                        <span
                          style={pixaPillStyle(
                            r.decision === 'APPROVED'
                              ? 'success'
                              : r.decision === 'REJECTED'
                                ? 'danger'
                                : 'indigo',
                          )}
                        >
                          ● {formatReturnDecision(r.decision)} ({formatReturnStatus(r.status)})
                        </span>
                        {canDecideReturns && r.decision === 'PENDING' && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                            <button
                              type="button"
                              style={{ ...pixaNavyBtnStyle, padding: '5px 10px', fontSize: 12 }}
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
                  {!returnsQ.isLoading && filteredReturns.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ padding: 28, textAlign: 'center', color: '#667085' }}>
                        Kriterlere uygun kayıtlı iade bulunamadı.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        );
      })()}

      {tab === 'settings' && settingsSubTab === 'advanced' && (
        <>
          <div style={{ ...pixaTableWrapStyle, padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <select
                value={jobStatusFilter}
                onChange={(e) => setJobStatusFilter(e.target.value)}
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #d0d5dd', background: '#ffffff' }}
              >
                <option value="">Tüm Durumlar</option>
                <option value="QUEUED">Sırada</option>
                <option value="SUBMITTED">Gönderildi</option>
                <option value="COMPLETED">Tamamlandı</option>
                <option value="PARTIAL">Kısmi Başarılı</option>
                <option value="FAILED">Hatalı</option>
                <option value="DLQ">Başarısız</option>
              </select>
              {canManage && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    style={pixaOutlineBtnStyle}
                    disabled={runSchedulerMut.isPending}
                    onClick={() => runSchedulerMut.mutate()}
                  >
                    {runSchedulerMut.isPending ? 'Döngü Çalışıyor…' : 'Senkron Döngüsünü Çalıştır'}
                  </button>
                  <button
                    type="button"
                    style={pixaOutlineBtnStyle}
                    disabled={reconcileDriftMut.isPending}
                    onClick={() => reconcileDriftMut.mutate()}
                  >
                    {reconcileDriftMut.isPending ? 'Mutabakat…' : 'Stok/Fiyat Mutabakatı'}
                  </button>
                  <button
                    type="button"
                    style={pixaNavyBtnStyle}
                    disabled={pollSubmittedMut.isPending}
                    onClick={() => pollSubmittedMut.mutate()}
                  >
                    Toplu Gönderim Durumlarını Sorgula
                  </button>
                </div>
              )}
            </div>
          </div>
          <div style={pixaTableWrapStyle}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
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
                        {formatJobStatus(j.status)}
                      </span>
                    </td>
                    <td>
                      {j.retryCount} / {j.maxAttempts}
                    </td>
                    <td style={{ fontSize: 11.5 }}>
                      <div>Gönderim: {j.externalBatchId || '—'}</div>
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
                            Tekrar Dene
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

      {tab === 'orders' && ordersSubTab === 'profitability' && (() => {
        const rows = profitabilityQ.data ?? [];
        const totalGross = rows.reduce((s, r) => s + r.grossRevenueTry, 0);
        const totalNet = rows.reduce((s, r) => s + r.estimatedNetTry, 0);
        const totalOrders = rows.reduce((s, r) => s + r.ordersCount, 0);
        const totalShipped = rows.reduce((s, r) => s + r.shippedCount, 0);
        const totalReturns = rows.reduce((s, r) => s + r.returnsCount, 0);
        const avgReturnPct = totalOrders > 0 ? (totalReturns / totalOrders) * 100 : 0;
        return (
        <div style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#101828', letterSpacing: '-0.02em' }}>
              Raporlar · Kanal Kârlılığı ({rows.length})
            </h2>
            <button type="button" style={pixaOutlineBtnStyle} onClick={() => profitabilityQ.refetch()}>
              ☁️ Yenile
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
            {[
              { label: 'Toplam Brüt Ciro', val: `${totalGross.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`, color: '#101828' },
              { label: 'Tahmini Net Hakediş', val: `${totalNet.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`, color: '#027a48' },
              { label: 'Sipariş / Kargolanan', val: `${totalOrders} / ${totalShipped}`, color: '#3730a3' },
              { label: 'Ortalama İade Oranı', val: `%${avgReturnPct.toFixed(1)}`, color: avgReturnPct > 10 ? '#b42318' : '#027a48' },
            ].map((k) => (
              <div
                key={k.label}
                style={{
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: '#ffffff',
                  border: '1px solid #eaecf0',
                  boxShadow: '0 1px 2px rgba(16, 24, 40, 0.04)',
                }}
              >
                <div style={{ fontSize: 12.5, color: '#475467', fontWeight: 500 }}>{k.label}</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: k.color, marginTop: 6 }}>{k.val}</div>
              </div>
            ))}
          </div>

          <div style={pixaTableWrapStyle}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid #eaecf0', background: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14, color: '#101828' }}>Kanal Bazlı Kârlılık &amp; İade Özeti</strong>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={pixaThStyle}>Mağaza / Kanal</th>
                  <th style={pixaThStyle}>Sipariş</th>
                  <th style={pixaThStyle}>Kargolanan</th>
                  <th style={pixaThStyle}>İptal / İade</th>
                  <th style={pixaThStyle}>İade Oranı</th>
                  <th style={pixaThStyle}>Brüt Ciro</th>
                  <th style={pixaThStyle}>Ort. Komisyon</th>
                  <th style={pixaThStyle}>Tahmini Net Hakediş</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.accountId} style={{ background: '#ffffff' }}>
                    <td style={pixaTdStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <ChannelEmblem channel={row.channel} storeName={row.storeName} isEnabled size="xs" />
                        <strong style={{ color: '#101828' }}>{row.storeName}</strong>
                      </div>
                    </td>
                    <td style={pixaTdStyle}>{row.ordersCount}</td>
                    <td style={pixaTdStyle}>{row.shippedCount}</td>
                    <td style={pixaTdStyle}>
                      {row.cancelledCount} / {row.returnsCount}
                    </td>
                    <td style={pixaTdStyle}>
                      <span style={pixaPillStyle(row.returnRatePct > 15 ? 'danger' : row.returnRatePct > 5 ? 'warning' : 'success')}>
                        %{row.returnRatePct.toFixed(1)}
                      </span>
                    </td>
                    <td style={pixaTdStyle}>{row.grossRevenueTry.toFixed(2)} ₺</td>
                    <td style={pixaTdStyle}>
                      %{row.avgCommissionPct.toFixed(1)} ({row.estimatedCommissionTry.toFixed(2)} ₺)
                    </td>
                    <td style={pixaTdStyle}>
                      <strong style={{ color: '#027a48' }}>{row.estimatedNetTry.toFixed(2)} ₺</strong>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', padding: 28, color: '#667085' }}>
                      {profitabilityQ.isLoading ? 'Rapor hesaplanıyor…' : 'Henüz sipariş verisi yok.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}

      {tab === 'orders' && ordersSubTab === 'invoices' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
            <div style={{ padding: '14px 16px', borderRadius: 12, background: '#ffffff', border: '1px solid #eaecf0' }}>
              <div style={{ fontSize: 12.5, color: '#475467', fontWeight: 500 }}>Fatura Bekleyen Sevkiyat</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: '#b54708', marginTop: 6 }}>{pendingInvoicesQ.data?.length ?? 0}</div>
            </div>
            <div style={{ padding: '14px 16px', borderRadius: 12, background: '#ffffff', border: '1px solid #eaecf0' }}>
              <div style={{ fontSize: 12.5, color: '#475467', fontWeight: 500 }}>Pazaryerine İletilen</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: '#027a48', marginTop: 6 }}>
                {(invoicesQ.data ?? []).filter((i) => i.status === 'SENT').length}
              </div>
            </div>
            <div style={{ padding: '14px 16px', borderRadius: 12, background: '#ffffff', border: '1px solid #eaecf0' }}>
              <div style={{ fontSize: 12.5, color: '#475467', fontWeight: 500 }}>Hatalı / Tekrar Bekleyen</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: '#b42318', marginTop: 6 }}>
                {(invoicesQ.data ?? []).filter((i) => i.status === 'FAILED').length}
              </div>
            </div>
          </div>

          <div style={pixaTableWrapStyle}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid #eaecf0' }}>
              <strong style={{ color: '#101828' }}>Fatura Bekleyen Kargolanmış Sevkiyatlar</strong>
              <div style={{ fontSize: 12, color: '#667085', marginTop: 2 }}>
                Kargo çıkışı e-Fatura/GİB servisinden bağımsız tamamlanır; faturalar buradan sonradan kesilip pazaryerine iletilir.
              </div>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={pixaThStyle}>Sipariş No</th>
                  <th style={pixaThStyle}>Kanal / Mağaza</th>
                  <th style={pixaThStyle}>Paket / Takip</th>
                  <th style={pixaThStyle}>Tutar</th>
                  <th style={pixaThStyle}>Durum</th>
                  <th style={pixaThStyle}>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {(pendingInvoicesQ.data ?? []).map((ord) => {
                  const firstPkg = ord.packages[0];
                  return (
                    <tr key={ord.id} style={{ background: '#ffffff' }}>
                      <td style={{ ...pixaTdStyle, fontWeight: 600 }}>{ord.externalOrderNumber ?? ord.externalOrderId}</td>
                      <td style={pixaTdStyle}>
                        <ChannelEmblem channel={ord.account.channel} storeName={ord.account.storeName} isEnabled size="xs" />
                      </td>
                      <td style={pixaTdStyle}>
                        {firstPkg ? (
                          <span style={{ fontSize: 12 }}>
                            {firstPkg.externalPackageId}
                            {firstPkg.trackingNumber ? ` (${firstPkg.trackingNumber})` : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td style={pixaTdStyle}>{ord.totalAmount != null ? `${Number(ord.totalAmount).toFixed(2)} ₺` : '—'}</td>
                      <td style={pixaTdStyle}>
                        <span style={pixaPillStyle('warning')}>● Fatura Bekliyor</span>
                      </td>
                      <td style={pixaTdStyle}>
                        {canManage && (
                          <button
                            type="button"
                            style={pixaNavyBtnStyle}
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
                    <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: '#667085' }}>
                      {pendingInvoicesQ.isLoading
                        ? 'Yükleniyor…'
                        : 'Fatura bekleyen sevkiyat bulunmuyor.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div style={pixaTableWrapStyle}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid #eaecf0' }}>
              <strong style={{ color: '#101828' }}>Oluşturulan Pazaryeri Faturaları</strong>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={pixaThStyle}>Fatura No</th>
                  <th style={pixaThStyle}>Tip</th>
                  <th style={pixaThStyle}>Sipariş</th>
                  <th style={pixaThStyle}>ETTN / Link</th>
                  <th style={pixaThStyle}>Durum</th>
                  <th style={pixaThStyle}>Hata / İşlem</th>
                </tr>
              </thead>
              <tbody>
                {(invoicesQ.data ?? []).map((inv) => (
                  <tr key={inv.id} style={{ background: '#ffffff' }}>
                    <td style={pixaTdStyle}>
                      <strong>{inv.invoiceNumber}</strong>
                    </td>
                    <td style={pixaTdStyle}>{inv.invoiceType === 'E_FATURA' ? 'e-Fatura' : 'e-Arşiv'}</td>
                    <td style={pixaTdStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>{inv.order.externalOrderNumber ?? inv.order.externalOrderId}</span>
                        <ChannelEmblem channel={inv.order.account.channel} isEnabled size="xs" />
                      </div>
                    </td>
                    <td style={{ ...pixaTdStyle, fontSize: 12 }}>
                      {inv.ettn && <div>ETTN: {inv.ettn}</div>}
                      {inv.publicUrl && (
                        <a href={inv.publicUrl} target="_blank" rel="noreferrer">
                          Fatura PDF
                        </a>
                      )}
                      {!inv.ettn && !inv.publicUrl && '—'}
                    </td>
                    <td style={pixaTdStyle}>
                      <span
                        style={pixaPillStyle(
                          inv.status === 'SENT'
                            ? 'success'
                            : inv.status === 'FAILED'
                              ? 'danger'
                              : 'warning',
                        )}
                      >
                        ● {formatInvoiceStatus(inv.status)}
                      </span>
                    </td>
                    <td style={pixaTdStyle}>
                      {inv.lastError && (
                        <div style={{ fontSize: 12, color: '#b42318', marginBottom: 4 }}>
                          {inv.lastError}
                        </div>
                      )}
                      {canManage && inv.status !== 'SENT' && (
                        <button
                          type="button"
                          style={pixaOutlineBtnStyle}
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
                    <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: '#667085' }}>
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
        </div>
      </div>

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

      {inlineMatchTarget && (
        <InlineCatalogMatchModal
          target={inlineMatchTarget}
          onClose={() => setInlineMatchTarget(null)}
          onMatched={() => {
            void ordersQ.refetch();
          }}
        />
      )}
    </>
  );
}
