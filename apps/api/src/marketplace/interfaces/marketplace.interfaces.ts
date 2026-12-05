import { MarketplaceChannel } from '@prisma/client';

export interface MarketplaceCapabilities {
  supportsWebhooks: boolean;
  supportsBatchStockPrice: boolean;
  supportsInvoiceLink: boolean;
  supportsShippingLabel: boolean;
  supportsReturnsApi: boolean;
  supportsCatalogOfferMatch: boolean;
  supportsProductCreation: boolean;
}

export interface BatchSubmissionResult {
  syncJobId: string;
  externalBatchId: string;
  submittedCount: number;
  status: 'SUBMITTED' | 'PARTIAL' | 'FAILED';
  errorMessage?: string;
}

export interface RemoteStoreProduct {
  externalProductId?: string;
  stockCode?: string;
  barcode?: string;
  title: string;
  salePrice?: number;
  listPrice?: number;
  quantity?: number;
  status?: string;
  raw?: unknown;
}

export interface NormalizedOrderItem {
  externalLineId?: string;
  stockCode?: string;
  barcode?: string;
  productName?: string;
  quantity: number;
  unitPrice?: number;
}

export interface NormalizedOrder {
  externalOrderId: string;
  externalOrderNumber?: string;
  externalPackageId?: string;
  status: string;
  totalAmount?: number;
  orderedAt?: Date;
  cargoDeadlineAt?: Date;
  items: NormalizedOrderItem[];
  raw?: unknown;
}

export interface NormalizedWebhookEvent {
  eventType: string;
  externalOrderId?: string;
  payload: unknown;
}

export interface NormalizedReturnItem {
  /** Platformun iade kalemi kimliği (onay/ret çağrılarında kullanılır). */
  externalClaimItemId?: string;
  externalLineId?: string;
  externalSku?: string;
  barcode?: string;
  productName?: string;
  quantity: number;
}

export interface NormalizedReturn {
  externalClaimId: string;
  externalOrderId?: string;
  status: string;
  reason?: string;
  items?: NormalizedReturnItem[];
  raw?: unknown;
}

/** Paket statüsü bildirimi (Trendyol updatePackage, idefix update-shipment-status, n11 sipariş onayı). */
export interface PackageStatusPayload {
  externalPackageId: string;
  status: 'PICKING' | 'INVOICED';
  lines: Array<{ externalLineId: string; quantity: number }>;
  invoiceNumber?: string;
}

/** Kargoya verildi bildirimi (Hepsiburada intransit, idefix kendi kargo anlaşmasıyla takip kodu). */
export interface ShipmentNotificationPayload {
  externalPackageId: string;
  shippedAt: Date;
  carrierCode?: string;
  trackingNumber?: string;
  trackingUrl?: string;
}

/** Satıcı kaynaklı (tedarik edememe) kalem iptali. */
export interface CancelLinesPayload {
  externalOrderId: string;
  externalPackageId?: string;
  lines: Array<{ externalLineId: string; quantity: number }>;
  reasonCode?: string;
  note?: string;
}

export interface ProductStatusQuery {
  barcode: string;
  externalSku?: string;
  /** Pazaryerinin kendi ürün kodu (ör. Hepsiburada SKU); barkod pazaryerindekiyle farklı olduğunda eşleştirmeyi sağlar. */
  externalProductId?: string;
}

export interface ExternalCategoryNode {
  externalCategoryId: string;
  name: string;
  parentId?: string;
  children?: ExternalCategoryNode[];
}

export interface ExternalAttributeDef {
  externalAttributeId: string;
  name: string;
  isRequired: boolean;
  allowCustomValue?: boolean;
  values?: Array<{ id: string; name: string }>;
}

export interface ExternalBrand {
  externalBrandId: string;
  name: string;
}

export interface ExternalCatalogMatch {
  externalProductId: string;
  barcode: string;
  title: string;
  brand?: string;
  imageUrl?: string;
}

export interface NormalizedOfferPayload {
  externalProductId: string;
  externalSku: string;
  barcode: string;
  title?: string;
  salePrice: number;
  listPrice?: number;
  quantity: number;
}

export interface NormalizedCatalogPayload {
  externalSku: string;
  productMainId?: string;
  barcode: string;
  title: string;
  description?: string;
  externalCategoryId: string;
  externalBrandId?: string;
  /** Marka adı (Hepsiburada gibi markayı kimlik yerine adla alan pazaryerleri için). */
  brandName?: string;
  /** Garanti süresi (ay); marka kartından. */
  warrantyMonths?: number;
  salePrice: number;
  listPrice?: number;
  quantity: number;
  vatRate?: number;
  preparingDay?: number;
  shipmentTemplate?: string;
  images: string[];
  attributes: Array<{ attributeId: string; valueId?: string; customValue?: string }>;
}

/** Pazaryerinde zaten onaylı ürünün içerik güncellemesi (başlık, açıklama, görseller). */
export interface ContentUpdatePayload {
  /** Pazaryerinin ürün/içerik kimliği (Trendyol: contentId). */
  externalProductId: string;
  externalSku: string;
  barcode: string;
  title: string;
  description?: string;
  images: string[];
  /** Verilirse kategori özellikleri de güncellenir; pazaryerleri (Trendyol) tüm özelliklerin birlikte gönderilmesini ister. */
  attributes?: Array<{ attributeId: string; valueId?: string; customValue?: string }>;
}

export interface ExternalProductStatus {
  barcode: string;
  status: string;
  reason?: string;
}

export interface IMarketplaceCoreAdapter {
  readonly channel: MarketplaceChannel;
  getCapabilities(): MarketplaceCapabilities;
  validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }>;
}

export interface IInventoryPriceAdapter {
  pushStockBatch(
    accountId: string,
    items: Array<{ externalSku: string; barcode: string; quantity: number }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;

  pushPriceBatch(
    accountId: string,
    items: Array<{
      externalSku: string;
      barcode: string;
      salePrice: number;
      listPrice?: number;
      currency: 'TRY';
    }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;

  getBatchStatus(
    accountId: string,
    externalBatchId: string,
  ): Promise<{
    status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
    itemResults: Array<{ barcode: string; success: boolean; errorMessage?: string }>;
  }>;
}

export interface IOrderAdapter {
  fetchOrders(
    accountId: string,
    params: { updatedAfter?: Date; page?: number; size?: number; status?: string },
  ): Promise<{ orders: NormalizedOrder[]; totalCount?: number; nextCursor?: string }>;

  acknowledgeOrder?(accountId: string, externalOrderId: string): Promise<void>;
  updatePackageStatus?(accountId: string, payload: PackageStatusPayload): Promise<void>;
  cancelOrderLines?(accountId: string, payload: CancelLinesPayload): Promise<void>;
  parseWebhook?(headers: Record<string, string>, rawBody: Buffer): NormalizedWebhookEvent;
}

export interface IShipmentAdapter {
  getShippingLabel(
    accountId: string,
    externalPackageId: string,
  ): Promise<{ format: 'PDF' | 'ZPL'; content: Buffer }>;

  /** notified=false: bu gönderim modelinde bildirim gerekmiyor (ör. platform anlaşmalı kargo). */
  notifyShipment(
    accountId: string,
    payload: ShipmentNotificationPayload,
  ): Promise<{ notified: boolean; message?: string }>;
}

export interface IInvoiceAdapter {
  sendInvoiceLink(
    accountId: string,
    payload: {
      externalOrderId: string;
      externalPackageId?: string;
      invoiceNumber: string;
      invoiceUrl: string;
      invoiceDate: Date;
    },
  ): Promise<void>;
}

export interface IReturnAdapter {
  fetchReturns(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ returns: NormalizedReturn[]; nextCursor?: string }>;

  approveReturn(accountId: string, externalClaimId: string, itemIds: string[]): Promise<void>;
  rejectReturn(
    accountId: string,
    externalClaimId: string,
    itemIds: string[],
    reasonCode: string,
    note?: string,
  ): Promise<void>;
}

export interface ICatalogAdapter {
  fetchStoreProducts?(
    accountId: string,
    params: { page?: number; size?: number },
  ): Promise<{ products: RemoteStoreProduct[]; totalCount?: number }>;

  searchCatalogByBarcode?(accountId: string, barcode: string): Promise<ExternalCatalogMatch[]>;
  attachOfferToCatalog?(
    accountId: string,
    payload: NormalizedOfferPayload,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;

  getCategories(accountId: string): Promise<ExternalCategoryNode[]>;
  getCategoryAttributes(accountId: string, externalCategoryId: string): Promise<ExternalAttributeDef[]>;
  getBrands?(accountId: string, query?: string): Promise<ExternalBrand[]>;
  createProductsBatch?(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;
  updateProductsBatch?(
    accountId: string,
    products: ContentUpdatePayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;
  getProductStatus?(accountId: string, items: ProductStatusQuery[]): Promise<ExternalProductStatus[]>;
  unpublishProduct?(accountId: string, externalSku: string): Promise<void>;
  /** Pazaryerinin önerdiği katalog eşleşmesini (ör. Hepsiburada PRE_MATCHED) satıcı adına onaylar. */
  approvePreMatch?(accountId: string, merchantSkus: string[]): Promise<{ approved: number; message?: string }>;
}
