import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  BatchSubmissionResult,
  ContentUpdatePayload,
  NormalizedCatalogPayload,
  CancelLinesPayload,
  ExternalAttributeDef,
  ExternalCategoryNode,
  ExternalProductStatus,
  ICatalogAdapter,
  IInventoryPriceAdapter,
  IInvoiceAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  IReturnAdapter,
  MarketplaceCapabilities,
  NormalizedOfferPayload,
  NormalizedOrder,
  NormalizedReturn,
  ProductStatusQuery,
  RemoteStoreProduct,
  ShipmentNotificationPayload,
} from '../../interfaces/marketplace.interfaces';

/** HB cancelbymerchant: reasonId gönderilmezse veya geçersizse 83 kabul edilir. */
const HB_DEFAULT_CANCEL_REASON = 83;

/** HB talep servisleri tarihleri "yyyy-MM-dd HH:mm" (Türkiye saati) bekler. */
const HB_SKU_PATTERN = /^HB[A-Z0-9]{6,}$/i;

/**
 * Hepsiburada listingi hepsiburadaSku veya merchantSku ile tanınır; ikisi birlikte gönderilip eşleşmezse
 * MismatchingSkusSpecified hatası alınır. Hepsiburada SKU'su biliniyorsa yalnızca o gönderilir
 * (satıcı stok kodu pazaryerinde başka olsa bile işlem doğru listinge gider).
 */
function hbSkuFields(externalProductId: string | null | undefined, externalSku: string): Record<string, string> {
  const hbSku = externalProductId?.trim();
  return hbSku && HB_SKU_PATTERN.test(hbSku) ? { hepsiburadaSku: hbSku } : { merchantSku: externalSku };
}

interface HbInventoryItem {
  hepsiburadaSku: string;
  merchantSku: string;
  availableStock: number;
  price?: number;
  isSalable: boolean;
}

function formatHbDate(d: Date): string {
  const tr = new Date(d.getTime() + 3 * 60 * 60 * 1000).toISOString();
  return `${tr.slice(0, 10)} ${tr.slice(11, 16)}`;
}
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';

export interface HepsiburadaCredentials {
  merchantId: string;
  serviceKey: string;
  userAgent?: string;
  baseUrl?: string;
}

@Injectable()
export class HepsiburadaAdapter
  implements
    IMarketplaceCoreAdapter,
    IInventoryPriceAdapter,
    IOrderAdapter,
    IInvoiceAdapter,
    IReturnAdapter,
    ICatalogAdapter
{
  readonly channel = MarketplaceChannel.HEPSIBURADA;
  private readonly defaultMpopBase = 'https://mpop.hepsiburada.com';
  private readonly omsBase = 'https://oms-external.hepsiburada.com';
  private readonly listingBase = 'https://listing-external.hepsiburada.com';

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CredentialCryptoService,
    private readonly logSvc: MarketplaceLogService,
    private readonly outbox: MarketplaceOutboxService,
  ) {}

  getCapabilities(): MarketplaceCapabilities {
    return {
      supportsWebhooks: true,
      supportsBatchStockPrice: true,
      supportsInvoiceLink: true,
      supportsShippingLabel: false,
      supportsReturnsApi: true,
      supportsCatalogOfferMatch: true,
      supportsProductCreation: false,
    };
  }

  private extractHbErrors(data: unknown): string[] {
    if (!data || typeof data !== 'object') return [];
    const objRoot = data as Record<string, unknown>;
    const rawErrors = Array.isArray(objRoot.errors)
      ? objRoot.errors
      : Array.isArray((objRoot.data as Record<string, unknown> | undefined)?.errors)
        ? ((objRoot.data as Record<string, unknown>).errors as unknown[])
        : null;
    if (!rawErrors) return [];
    return rawErrors
      .map((e) => {
        if (typeof e === 'string') return e;
        if (e && typeof e === 'object') {
          const obj = e as Record<string, unknown>;
          const nestedErrs = Array.isArray(obj.errors) ? obj.errors.map((x) => String(x)).join(', ') : '';
          const msg =
            (typeof obj.message === 'string' && obj.message) ||
            nestedErrs ||
            JSON.stringify(obj);
          const skuTag = obj.merchantSku || obj.hepsiburadaSku ? ` (${String(obj.merchantSku || obj.hepsiburadaSku)})` : '';
          const lineTag = obj.elementNo != null ? obj.elementNo : obj.line;
          return lineTag != null ? `Satır ${lineTag}${skuTag}: ${msg}` : `${skuTag ? skuTag.trim() + ' ' : ''}${msg}`;
        }
        return String(e);
      })
      .filter(Boolean);
  }

  async attachOfferToCatalog(
    accountId: string,
    offer: NormalizedOfferPayload,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    const creds = await this.loadCredentials(accountId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'HB_OFFER_ATTACH',
      priority: 1,
      idempotencyKey,
      payloadSummary: {
        count: 1,
        skus: [offer.externalSku],
        barcodes: [offer.barcode],
      },
    });

    const hasHbSku = /^HB[A-Z0-9]{6,}$/i.test((offer.externalProductId || '').trim());
    const body = [
      {
        merchant: creds.merchantId,
        merchantSku: offer.externalSku,
        productName: offer.title || offer.externalSku,
        ...(offer.barcode ? { barcode: offer.barcode } : {}),
        ...(hasHbSku ? { hbSku: offer.externalProductId.trim() } : {}),
        stock: String(Math.max(0, Math.floor(offer.quantity))),
        price: offer.salePrice.toFixed(2),
      },
    ];

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `${mpopBase}/product/api/products/fastlisting`,
      body,
      job.id,
    );

    const hbErrors = this.extractHbErrors(res.data);
    const topSuccessFalse = res.data && typeof res.data === 'object' && res.data.success === false;
    const topMsg = res.data && typeof res.data === 'object' && typeof res.data.message === 'string' ? res.data.message : '';
    if (!res.ok || hbErrors.length > 0 || topSuccessFalse) {
      const errorMessage = hbErrors.join(' | ') || topMsg || res.errorMessage || `HTTP ${res.status}`;
      const nonRetryable =
        hbErrors.length > 0 ||
        Boolean(topSuccessFalse) ||
        (res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429);
      await this.outbox.recordFailure(job.id, errorMessage, { nonRetryable });
      return {
        syncJobId: job.id,
        externalBatchId: '',
        submittedCount: 1,
        status: 'FAILED',
        errorMessage,
      };
    }

    const nestedData =
      res.data?.data && typeof res.data.data === 'object'
        ? (res.data.data as Record<string, unknown>)
        : undefined;
    const trackingId = String(
      nestedData?.trackingId ?? res.data?.trackingId ?? res.data?.id ?? `hb-fast-${Date.now()}`,
    );
    await this.outbox.markSubmitted(job.id, trackingId);
    return { syncJobId: job.id, externalBatchId: trackingId, submittedCount: 1, status: 'SUBMITTED' };
  }

  async validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${mpopBase}/product/api/products/all-products-of-merchant/${mid}?page=0&size=1`,
    );

    if (res.ok) {
      const total =
        typeof res.data?.totalElements === 'number'
          ? res.data.totalElements
          : Array.isArray(res.data?.data)
            ? res.data.data.length
            : 0;
      return {
        ok: true,
        message: `Hepsiburada MPOP bağlantısı doğrulandı (ürün sayısı: ${total}).`,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `Hepsiburada kimlik doğrulaması reddedildi (HTTP ${res.status}). merchantId/serviceKey/User-Agent kontrol edin.`,
      };
    }

    return {
      ok: false,
      message: res.errorMessage || `Hepsiburada bağlantı hatası (HTTP ${res.status ?? 'NETWORK'})`,
    };
  }

  private readonly inventoryCache = new Map<string, { at: number; map: Map<string, HbInventoryItem> }>();

  /** Satıcının Hepsiburada envanteri (listing-external): ürünün gerçekten satış teklifi (listing) olup olmadığının kaynağı. */
  private async loadInventory(accountId: string): Promise<Map<string, HbInventoryItem>> {
    const cached = this.inventoryCache.get(accountId);
    if (cached && Date.now() - cached.at < 30_000) return cached.map;

    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const map = new Map<string, HbInventoryItem>();
    const limit = 100;
    for (let page = 0; page < 30; page += 1) {
      const res = await this.requestJson<Record<string, unknown>>(
        accountId,
        'GET',
        `${this.listingBase}/listings/merchantid/${mid}?offset=${page * limit}&limit=${limit}`,
      );
      if (!res.ok) {
        throw new BadRequestException(res.errorMessage || 'Hepsiburada envanter listesi alınamadı.');
      }
      const listings = Array.isArray(res.data?.listings) ? res.data.listings : [];
      for (const entry of listings) {
        const l = (entry ?? {}) as Record<string, unknown>;
        const item: HbInventoryItem = {
          hepsiburadaSku: String(l.hepsiburadaSku ?? '').trim(),
          merchantSku: String(l.merchantSku ?? '').trim(),
          availableStock: Number(l.availableStock) || 0,
          price: Number(l.price) || undefined,
          isSalable: Boolean(l.isSalable),
        };
        if (item.merchantSku) map.set(item.merchantSku, item);
        if (item.hepsiburadaSku) map.set(item.hepsiburadaSku, item);
      }
      const total = Number(res.data?.totalCount) || 0;
      if (listings.length < limit || (page + 1) * limit >= total) break;
    }
    this.inventoryCache.set(accountId, { at: Date.now(), map });
    return map;
  }

  /** MPOP katalog kayıtları (MATCHED, REJECTED, MISSING_INFO …); barkod ve merchantSku ile dizinlenir. */
  private async loadCatalog(accountId: string): Promise<Map<string, Record<string, unknown>>> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const map = new Map<string, Record<string, unknown>>();
    for (let page = 0; page < 30; page += 1) {
      const res = await this.requestJson<Record<string, unknown>>(
        accountId,
        'GET',
        `${mpopBase}/product/api/products/all-products-of-merchant/${mid}?page=${page}&size=100`,
      );
      if (!res.ok) {
        throw new BadRequestException(res.errorMessage || 'Hepsiburada katalog listesi alınamadı.');
      }
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      for (const entry of list) {
        const item = (entry ?? {}) as Record<string, unknown>;
        for (const key of [item.barcode, item.merchantSku, item.hbSku]) {
          const k = typeof key === 'string' ? key.trim() : '';
          if (k && !map.has(k)) map.set(k, item);
        }
      }
      const totalPages = Number(res.data?.totalPages) || 1;
      if (list.length === 0 || page + 1 >= totalPages) break;
    }
    return map;
  }

  /**
   * Hepsiburada'da "satışta" = envanterde (listing) satılabilir teklif olması. Katalogda MATCHED olmak tek başına satış değildir.
   * Reddedilen ürünler (ör. orijinallik belgesi) "envantere aktarılamayanlar"da kalır ve envanterde görünmez.
   */
  private resolveStatus(
    codes: Array<string | undefined>,
    inventory: Map<string, HbInventoryItem>,
    catalog: Map<string, Record<string, unknown>> | null,
  ): { status: string; reason?: string; inventoryItem?: HbInventoryItem; catalogItem?: Record<string, unknown> } {
    const keys = codes.map((c) => c?.trim()).filter((c): c is string => Boolean(c));
    const inv = keys.map((k) => inventory.get(k)).find(Boolean);
    const cat = catalog ? keys.map((k) => catalog.get(k)).find(Boolean) : undefined;
    if (inv) {
      return inv.isSalable && inv.availableStock > 0
        ? { status: 'ON_SALE', inventoryItem: inv, catalogItem: cat }
        : { status: 'PAUSED', reason: 'Envanterde var ancak satışa kapalı (stok 0 veya pasif)', inventoryItem: inv, catalogItem: cat };
    }
    if (cat) {
      const raw = String(cat.status ?? cat.productStatus ?? '').toUpperCase();
      const reasons = Array.isArray(cat.rejectReasons)
        ? (cat.rejectReasons as unknown[])
            .map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))
            .filter(Boolean)
            .join(' | ')
        : '';
      if (raw.includes('REJECT') || raw.includes('BAN')) {
        return {
          status: 'REJECTED',
          reason: reasons || 'Hepsiburada ürünü reddetti (orijinallik/belge gerekli olabilir); envantere aktarılamadı',
          catalogItem: cat,
        };
      }
      if (raw.includes('MISSING')) {
        return { status: 'REJECTED', reason: reasons || 'Eksik bilgi: Hepsiburada ürün bilgilerini tamamlamanızı bekliyor', catalogItem: cat };
      }
      return {
        status: 'NOT_LISTED',
        reason: raw.includes('PRE')
          ? 'Hepsiburada katalog eşleşmesi onayınızı bekliyor (PRE_MATCHED): eşleşmeyi onaylayın veya reddedin'
          : `Katalogda (${raw || 'eşleşti'}) ancak envanterde satış teklifi yok`,
        catalogItem: cat,
      };
    }
    return { status: 'UNKNOWN', reason: 'Hepsiburada katalog ve envanterinde görünmüyor' };
  }

  /**
   * Eşleşen statü onay (`POST /product/api/products/approve-prematch`): Hepsiburada barkodu mevcut bir ürüne ön eşleştirdiğinde
   * (PRE_MATCHED) satıcı onayı beklenir; merchantSku listesi ile onaylanır.
   */
  async approvePreMatch(accountId: string, merchantSkus: string[]): Promise<{ approved: number; message?: string }> {
    const skus = Array.from(new Set(merchantSkus.map((s) => s.trim()).filter(Boolean)));
    if (skus.length === 0) throw new BadRequestException('Onaylanacak satıcı stok kodu (merchantSku) yok.');
    const creds = await this.loadCredentials(accountId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `${mpopBase}/product/api/products/approve-prematch`,
      [{ merchant: creds.merchantId, merchantSkuList: skus }],
    );
    const hbErrors = this.extractHbErrors(res.data);
    if (!res.ok || hbErrors.length > 0 || (res.data && res.data.success === false)) {
      throw new BadRequestException(
        hbErrors.join(' | ') ||
          (typeof res.data?.message === 'string' && res.data.message) ||
          res.errorMessage ||
          'Hepsiburada eşleşme onayı gönderilemedi.',
      );
    }
    return { approved: skus.length, message: typeof res.data?.message === 'string' ? res.data.message : undefined };
  }

  async getProductStatus(accountId: string, items: ProductStatusQuery[]): Promise<ExternalProductStatus[]> {
    if (items.length === 0) return [];
    const inventory = await this.loadInventory(accountId);
    const catalog = await this.loadCatalog(accountId);
    return items.map((item) => {
      const r = this.resolveStatus([item.externalProductId, item.externalSku, item.barcode], inventory, catalog);
      const status = r.status === 'ON_SALE' ? 'APPROVED' : r.status;
      return { barcode: item.barcode, status, ...(r.reason ? { reason: r.reason } : {}) };
    });
  }

  async fetchStoreProducts(
    accountId: string,
    params: { page?: number; size?: number },
  ): Promise<{ products: RemoteStoreProduct[]; totalCount?: number }> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const page = Math.max(0, params.page ?? 0);
    const size = Math.min(Math.max(params.size ?? 20, 1), 100);

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${mpopBase}/product/api/products/all-products-of-merchant/${mid}?page=${page}&size=${size}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `Hepsiburada ürün listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.data)
      ? res.data.data
      : Array.isArray(res.data?.content)
        ? res.data.content
        : Array.isArray(res.data)
          ? (res.data as unknown[])
          : [];

    const inventory = await this.loadInventory(accountId);

    const products: RemoteStoreProduct[] = rawList.map((entry) => {
      const item = (entry ?? {}) as Record<string, unknown>;
      const resolved = this.resolveStatus(
        [
          typeof item.merchantSku === 'string' ? item.merchantSku : undefined,
          typeof item.hbSku === 'string' ? item.hbSku : undefined,
          typeof item.barcode === 'string' ? item.barcode : undefined,
        ],
        inventory,
        new Map([[String(item.merchantSku ?? item.barcode ?? ''), item]]),
      );
      const baseAttrs = Array.isArray(item.baseAttributes) ? item.baseAttributes : [];
      const stockAttr = baseAttrs.find(
        (a) => a && typeof a === 'object' && String((a as Record<string, unknown>).name).toLowerCase() === 'stock',
      ) as Record<string, unknown> | undefined;
      const parseNum = (v: unknown): number | undefined => {
        if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
        if (typeof v === 'string' && v.trim()) {
          const norm = v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v;
          const n = Number(norm);
          return Number.isFinite(n) ? n : undefined;
        }
        return undefined;
      };
      return {
        externalProductId: typeof item.hbSku === 'string' ? item.hbSku : undefined,
        stockCode: typeof item.merchantSku === 'string' ? item.merchantSku : undefined,
        barcode: typeof item.barcode === 'string' ? item.barcode : undefined,
        title:
          typeof item.productName === 'string'
            ? item.productName
            : typeof item.title === 'string'
              ? item.title
              : '(İsimsiz Ürün)',
        salePrice: resolved.inventoryItem?.price ?? parseNum(item.price),
        quantity:
          resolved.inventoryItem?.availableStock ??
          parseNum(item.availableStock ?? item.quantity ?? stockAttr?.value) ??
          0,
        status: resolved.status === 'UNKNOWN' ? undefined : resolved.status,
        raw: item,
      };
    });

    const totalCount =
      typeof res.data?.totalElements === 'number' ? res.data.totalElements : products.length;

    return { products, totalCount };
  }

  async fetchOrders(
    accountId: string,
    params: { updatedAfter?: Date; page?: number; size?: number; status?: string },
  ): Promise<{ orders: NormalizedOrder[]; totalCount?: number }> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const size = Math.min(Math.max(params.size ?? 20, 1), 100);
    const offset = Math.max(0, params.page ?? 0) * size;

    let res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${this.omsBase}/packages/merchantid/${mid}?offset=${offset}&limit=${size}`,
    );
    if (!res.ok && res.status === 404) {
      res = await this.requestJson<Record<string, unknown>>(
        accountId,
        'GET',
        `${this.omsBase}/orders/merchantid/${mid}?offset=${offset}&limit=${size}`,
      );
    }

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `Hepsiburada sipariş listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data)
      ? (res.data as unknown[])
      : Array.isArray(res.data?.items)
        ? res.data.items
        : Array.isArray(res.data?.content)
          ? res.data.content
          : [];

    const orders: NormalizedOrder[] = rawList.map((entry) => {
      const pkg = (entry ?? {}) as Record<string, unknown>;
      const rawItems = Array.isArray(pkg.items) ? pkg.items : [];
      const firstItem = (rawItems[0] ?? {}) as Record<string, unknown>;
      return {
        externalOrderId: String(pkg.orderNumber ?? firstItem.orderNumber ?? pkg.packageNumber ?? pkg.id ?? ''),
        externalOrderNumber: pkg.orderNumber != null ? String(pkg.orderNumber) : undefined,
        externalPackageId: pkg.packageNumber != null ? String(pkg.packageNumber) : pkg.id != null ? String(pkg.id) : undefined,
        status: String(pkg.status ?? 'UNKNOWN'),
        totalAmount: Number(pkg.totalPrice ?? firstItem.totalPrice) || undefined,
        orderedAt: typeof pkg.orderDate === 'string' ? new Date(pkg.orderDate) : undefined,
        items: rawItems.map((line) => {
          const l = (line ?? {}) as Record<string, unknown>;
          return {
            externalLineId: l.id != null ? String(l.id) : undefined,
            stockCode: typeof l.merchantSku === 'string' ? l.merchantSku : undefined,
            barcode: typeof l.hbSku === 'string' ? l.hbSku : undefined,
            productName: typeof l.productName === 'string' ? l.productName : undefined,
            quantity: Number(l.quantity) || 1,
            unitPrice: Number(l.unitPrice ?? l.price) || undefined,
          };
        }),
        raw: pkg,
      };
    });

    return { orders, totalCount: orders.length };
  }

  async pushStockBatch(
    accountId: string,
    items: Array<{ externalSku: string; barcode: string; quantity: number }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (items.length === 0) {
      throw new BadRequestException('Stok güncelleme listesi boş olamaz.');
    }
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'HB_STOCK_UPDATE',
      priority: 1,
      idempotencyKey,
      payloadSummary: { count: items.length, skus: items.slice(0, 10).map((i) => i.externalSku) },
    });

    const skus = items.map((i) => i.externalSku).filter(Boolean);
    const existingListings =
      typeof (this.prisma as { marketplaceListing?: { findMany?: unknown } }).marketplaceListing?.findMany === 'function' && skus.length > 0
        ? await this.prisma.marketplaceListing.findMany({
            where: { accountId, externalSku: { in: skus } },
            select: { externalSku: true, lastSyncedPrice: true, externalProductId: true },
          })
        : [];
    const bySku = new Map(existingListings.map((l) => [l.externalSku, l]));

    const listings = items.map((item) => {
      const cached = bySku.get(item.externalSku);
      const cachedPrice = cached?.lastSyncedPrice != null ? Number(cached.lastSyncedPrice) : undefined;
      return {
        ...hbSkuFields(cached?.externalProductId, item.externalSku),
        availableStock: Math.max(0, Math.floor(item.quantity)),
        ...(cachedPrice != null && Number.isFinite(cachedPrice) && cachedPrice > 0 ? { price: Number(cachedPrice.toFixed(2)) } : {}),
      };
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `${this.listingBase}/listings/merchantid/${mid}/inventory-uploads`,
      listings,
      job.id,
    );

    const hbErrors = this.extractHbErrors(res.data);
    if (!res.ok || hbErrors.length > 0) {
      const errorMessage = hbErrors.join(' | ') || res.errorMessage || `HTTP ${res.status}`;
      const nonRetryable = hbErrors.length > 0 || (res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429);
      await this.outbox.recordFailure(job.id, errorMessage, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED', errorMessage };
    }

    const uploadId = String(res.data?.id ?? '');
    await this.outbox.markSubmitted(job.id, uploadId);
    return { syncJobId: job.id, externalBatchId: uploadId, submittedCount: items.length, status: 'SUBMITTED' };
  }

  async pushPriceBatch(
    accountId: string,
    items: Array<{
      externalSku: string;
      barcode: string;
      salePrice: number;
      listPrice?: number;
      currency: 'TRY';
    }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (items.length === 0) {
      throw new BadRequestException('Fiyat güncelleme listesi boş olamaz.');
    }
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'HB_PRICE_UPDATE',
      priority: 5,
      idempotencyKey,
      payloadSummary: { count: items.length, skus: items.slice(0, 10).map((i) => i.externalSku) },
    });

    const skus = items.map((i) => i.externalSku).filter(Boolean);
    const existingListings =
      typeof (this.prisma as { marketplaceListing?: { findMany?: unknown } }).marketplaceListing?.findMany === 'function' && skus.length > 0
        ? await this.prisma.marketplaceListing.findMany({
            where: { accountId, externalSku: { in: skus } },
            select: { externalSku: true, lastSyncedStock: true, externalProductId: true },
          })
        : [];
    const bySku = new Map(existingListings.map((l) => [l.externalSku, l]));

    const listings = items.map((item) => {
      const cached = bySku.get(item.externalSku);
      return {
        ...hbSkuFields(cached?.externalProductId, item.externalSku),
        price: Number(item.salePrice.toFixed(2)),
        ...(cached?.lastSyncedStock != null ? { availableStock: Math.max(0, Math.floor(cached.lastSyncedStock)) } : {}),
      };
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `${this.listingBase}/listings/merchantid/${mid}/inventory-uploads`,
      listings,
      job.id,
    );

    const hbErrors = this.extractHbErrors(res.data);
    if (!res.ok || hbErrors.length > 0) {
      const errorMessage = hbErrors.join(' | ') || res.errorMessage || `HTTP ${res.status}`;
      const nonRetryable = hbErrors.length > 0 || (res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429);
      await this.outbox.recordFailure(job.id, errorMessage, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED', errorMessage };
    }

    const uploadId = String(res.data?.id ?? '');
    await this.outbox.markSubmitted(job.id, uploadId);
    return { syncJobId: job.id, externalBatchId: uploadId, submittedCount: items.length, status: 'SUBMITTED' };
  }

  /**
   * Fastlisting / ürün aktarımı takip sonucu (`/product/api/products/status/{trackingId}`): ürün başına importStatus
   * (SUCCESS/FAILED), importMessages ve red sebepleri döner. Envantere aktarılamayanlar buradan görülür.
   */
  private async getProductImportStatus(accountId: string, trackingId: string) {
    const creds = await this.loadCredentials(accountId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${mpopBase}/product/api/products/status/${encodeURIComponent(trackingId)}`,
    );
    const rows = res.ok && Array.isArray(res.data?.data) ? (res.data.data as Array<Record<string, unknown>>) : [];
    if (rows.length === 0) return null;

    const texts = (v: unknown): string[] =>
      Array.isArray(v)
        ? v
            .map((m) => {
              if (typeof m === 'string') return m;
              if (m && typeof m === 'object') {
                const o = m as Record<string, unknown>;
                return String(o.message ?? o.description ?? o.reason ?? JSON.stringify(o));
              }
              return '';
            })
            .filter(Boolean)
        : [];

    const itemResults = rows.map((row) => {
      const importStatus = String(row.importStatus ?? '').toUpperCase();
      const messages = [
        ...texts(row.importMessages),
        ...texts(row.rejectReasonsMessages),
        ...texts(row.validationResults),
      ];
      return {
        barcode: String(row.barcode ?? row.merchantSku ?? '').trim(),
        success: importStatus === 'SUCCESS' && messages.length === 0,
        errorMessage: messages.join(' | ') || (importStatus && importStatus !== 'SUCCESS' ? `Aktarım durumu: ${importStatus}` : undefined),
      };
    });
    const pending = rows.some((row) => !row.importStatus || String(row.importStatus).toUpperCase() === 'PROCESSING');
    return { status: pending ? ('IN_PROGRESS' as const) : ('COMPLETED' as const), itemResults };
  }

  async getBatchStatus(accountId: string, externalBatchId: string) {
    const importStatus = await this.getProductImportStatus(accountId, externalBatchId).catch(() => null);
    if (importStatus) return importStatus;

    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${this.listingBase}/listings/merchantid/${mid}/inventory-uploads/id/${encodeURIComponent(externalBatchId)}`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada batch durumu sorgulanamadı.');
    }
    const rawStatus = String(res.data?.status ?? 'IN_PROGRESS').toUpperCase();
    const rawErrors = Array.isArray(res.data?.errors) ? res.data.errors : [];
    const status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' =
      rawStatus.includes('FAIL') || rawStatus.includes('ERROR')
        ? 'FAILED'
        : rawStatus.includes('DONE') || rawStatus.includes('PROCESSED') || rawStatus.includes('COMPLET')
          ? 'COMPLETED'
          : 'IN_PROGRESS';
    const itemResults = rawErrors.map((entry) => {
      if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        const sku = String(obj.merchantSku || obj.hepsiburadaSku || '').trim();
        const nestedErrs = Array.isArray(obj.errors) ? obj.errors.map((x) => String(x)).join(', ') : '';
        const msg =
          (typeof obj.message === 'string' && obj.message) ||
          nestedErrs ||
          JSON.stringify(obj);
        return {
          barcode: sku,
          success: false,
          errorMessage: msg.includes('ListingNotFound')
            ? `${msg} (Ürün henüz Hepsiburada satıcı kataloğunda eşleştirilmemiş)`
            : msg,
        };
      }
      return {
        barcode: '',
        success: false,
        errorMessage: String(entry),
      };
    });
    return { status, itemResults };
  }

  async sendInvoiceLink(
    accountId: string,
    payload: {
      externalOrderId: string;
      externalPackageId?: string;
      invoiceNumber: string;
      invoiceUrl: string;
      invoiceDate: Date;
    },
  ): Promise<void> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const pkgNo = encodeURIComponent(payload.externalPackageId || payload.externalOrderId);
    const res = await this.requestJson(
      accountId,
      'PUT',
      `${this.omsBase}/packages/merchantid/${mid}/packagenumber/${pkgNo}/invoice`,
      {
        invoiceLink: payload.invoiceUrl,
        invoiceNumber: payload.invoiceNumber,
      },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada fatura linki gönderilemedi.');
    }
  }

  /** Teslimat statüsü iletimi (kargoda): shippedDate zorunlu, takip bilgileri opsiyonel. */
  async notifyShipment(
    accountId: string,
    payload: ShipmentNotificationPayload,
  ): Promise<{ notified: boolean; message?: string }> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const pkgNo = encodeURIComponent(payload.externalPackageId);
    const body: Record<string, unknown> = { shippedDate: payload.shippedAt.toISOString() };
    if (payload.trackingNumber?.trim()) body.trackingNumber = payload.trackingNumber.trim();
    if (payload.trackingUrl?.trim()) body.trackingUrl = payload.trackingUrl.trim();
    const res = await this.requestJson(
      accountId,
      'POST',
      `${this.omsBase}/packages/merchantid/${mid}/packagenumber/${pkgNo}/intransit`,
      body,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada kargoya verildi bildirimi gönderilemedi.');
    }
    return { notified: true };
  }

  /** cancelbymerchant: yalnızca henüz paketlenmemiş kalemler, kalem bazında iptal edilir. */
  async cancelOrderLines(accountId: string, payload: CancelLinesPayload): Promise<void> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const reasonId = payload.reasonCode ? Number(payload.reasonCode) : HB_DEFAULT_CANCEL_REASON;
    const errors: string[] = [];
    for (const line of payload.lines) {
      const res = await this.requestJson(
        accountId,
        'POST',
        `${this.omsBase}/lineitems/merchantid/${mid}/id/${encodeURIComponent(line.externalLineId)}/cancelbymerchant`,
        { reasonId: Number.isInteger(reasonId) ? reasonId : HB_DEFAULT_CANCEL_REASON },
      );
      if (!res.ok) errors.push(`${line.externalLineId}: ${res.errorMessage || `HTTP ${res.status}`}`);
    }
    if (errors.length > 0) {
      throw new BadRequestException(`Hepsiburada kalem iptali başarısız: ${errors.join(' | ')}`);
    }
  }

  async fetchReturns(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ returns: NormalizedReturn[]; nextCursor?: string }> {
    const creds = await this.loadCredentials(accountId);
    const mid = encodeURIComponent(creds.merchantId);
    const limit = 100;
    const offset = Math.max(0, Number(params.cursor) || 0);
    const query = new URLSearchParams({
      beginDate: formatHbDate(params.updatedAfter),
      endDate: formatHbDate(new Date()),
      offset: String(offset),
      limit: String(limit),
    });
    const res = await this.requestJson<unknown>(
      accountId,
      'GET',
      `${this.omsBase}/claims/merchantId/${mid}?${query.toString()}`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada talepleri alınamadı.');
    }

    const data = res.data as Record<string, unknown> | unknown[] | undefined;
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.data)
          ? data.data
          : [];

    // HB talebi tek kalemlidir: claimNumber, lineItemId, merchantSku, hbSku, quantity, status, reason
    const returns: NormalizedReturn[] = rawList.map((entry) => {
      const c = (entry ?? {}) as Record<string, unknown>;
      const str = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : undefined);
      return {
        externalClaimId: String(c.claimNumber ?? c.id ?? ''),
        externalOrderId: str(c.orderNumber),
        status: String(c.status ?? 'NewRequest'),
        reason: str(c.reason) ?? str(c.explanation),
        items: [
          {
            externalLineId: str(c.lineItemId),
            externalSku: str(c.merchantSku),
            barcode: str(c.hbSku),
            productName: str(c.productName),
            quantity: Number(c.quantity) || 1,
          },
        ],
        raw: c,
      };
    });

    return { returns, nextCursor: rawList.length === limit ? String(offset + limit) : undefined };
  }

  async approveReturn(accountId: string, externalClaimId: string): Promise<void> {
    const res = await this.requestJson(
      accountId,
      'POST',
      `${this.omsBase}/claims/number/${encodeURIComponent(externalClaimId)}/accept`,
      {},
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada talep onayı gönderilemedi.');
    }
  }

  /** ClaimRejectionReason ve MerchantStatement zorunludur; ret sonrası talep ihtilaflı sürece girer. */
  async rejectReturn(
    accountId: string,
    externalClaimId: string,
    _itemIds: string[],
    reasonCode: string,
    note?: string,
  ): Promise<void> {
    if (!note?.trim()) {
      throw new BadRequestException('Hepsiburada talep reddi için satıcı açıklaması (not) zorunludur.');
    }
    const res = await this.requestJson(
      accountId,
      'POST',
      `${this.omsBase}/claims/number/${encodeURIComponent(externalClaimId)}/reject`,
      { ClaimRejectionReason: reasonCode, MerchantStatement: note.trim() },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada talep reddi gönderilemedi.');
    }
  }

  async getCategories(accountId: string): Promise<ExternalCategoryNode[]> {
    const creds = await this.loadCredentials(accountId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${mpopBase}/product/api/categories/get-all-categories?leaf=true&status=ACTIVE&available=true&page=0&size=200`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada kategori listesi alınamadı.');
    }
    const rawCats = Array.isArray(res.data?.data) ? res.data.data : [];
    return rawCats.map((entry) => {
      const c = (entry ?? {}) as Record<string, unknown>;
      const paths = Array.isArray(c.paths) ? c.paths.join(' > ') : undefined;
      return {
        externalCategoryId: String(c.categoryId ?? ''),
        name: paths || String(c.displayName ?? c.name ?? ''),
        parentId: c.parentCategoryId != null ? String(c.parentCategoryId) : undefined,
      };
    });
  }

  async getCategoryAttributes(
    accountId: string,
    externalCategoryId: string,
  ): Promise<ExternalAttributeDef[]> {
    const creds = await this.loadCredentials(accountId);
    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `${mpopBase}/product/api/categories/${encodeURIComponent(externalCategoryId)}/attributes`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Hepsiburada kategori özellikleri alınamadı.');
    }
    const dataObj = (res.data?.data ?? res.data ?? {}) as Record<string, unknown>;
    const baseAttrs = Array.isArray(dataObj.baseAttributes) ? dataObj.baseAttributes : [];
    const attrs = Array.isArray(dataObj.attributes) ? dataObj.attributes : [];
    return [...baseAttrs, ...attrs].map((entry) => {
      const a = (entry ?? {}) as Record<string, unknown>;
      return {
        externalAttributeId: String(a.id ?? a.name ?? ''),
        name: String(a.name ?? ''),
        isRequired: Boolean(a.mandatory ?? false),
        allowCustomValue: true,
      };
    });
  }

  private async loadCredentials(accountId: string): Promise<HepsiburadaCredentials> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    const creds = this.cryptoSvc.decrypt<HepsiburadaCredentials>(account.credentialsEncrypted);
    if (!creds.merchantId || !creds.serviceKey) {
      throw new BadRequestException('Hepsiburada hesabı için merchantId/serviceKey eksik.');
    }
    return creds;
  }

  private buildMultipart(file: { field: string; filename: string }, content: unknown): FormData {
    const form = new FormData();
    form.append(file.field, new Blob([JSON.stringify(content)], { type: 'application/json' }), file.filename);
    return form;
  }

  /**
   * Yeni katalog ürünü (`POST /product/api/products/import`, multipart JSON dosyası): kategori, marka, görseller ve kategori
   * özellikleri gönderilir; ürün Hepsiburada ürün giriş ekibinin incelemesinden geçer, "Satışa Hazır" olunca verilen
   * fiyat ve stokla otomatik satışa açılır. Sonuç `trackingId` ile `/product/api/products/status/{trackingId}` üzerinden izlenir.
   */
  async createProductsBatch(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (products.length === 0) throw new BadRequestException('Ürün oluşturma listesi boş olamaz.');
    const creds = await this.loadCredentials(accountId);
    const price = (n: number) => n.toFixed(2).replace('.', ',');

    const items = products.map((p) => {
      const categoryId = Number(p.externalCategoryId);
      if (!Number.isInteger(categoryId) || categoryId <= 0) {
        throw new BadRequestException(`Hepsiburada için sayısal kategori kimliği gerekli (ürün: ${p.barcode || p.externalSku}).`);
      }
      if (!p.brandName?.trim()) {
        throw new BadRequestException(`Hepsiburada ürün girişi için marka adı gerekli (ürün: ${p.barcode || p.externalSku}).`);
      }
      if (!p.barcode?.trim()) {
        throw new BadRequestException(`Hepsiburada ürün girişi için barkod gerekli (ürün: ${p.externalSku}).`);
      }
      if (p.images.length === 0) {
        throw new BadRequestException(`Hepsiburada ürün girişi için en az 1 görsel gerekli (ürün: ${p.barcode}).`);
      }
      const merchantSku = (p.externalSku || p.barcode).replace(/\s+/g, '').toUpperCase();
      const attributes: Record<string, unknown> = {
        merchantSku,
        VaryantGroupID: (p.productMainId || merchantSku).replace(/\s+/g, ''),
        Barcode: p.barcode.trim(),
        UrunAdi: p.title.trim(),
        UrunAciklamasi: (p.description || p.title).trim(),
        Marka: p.brandName.trim(),
        GarantiSuresi: Math.max(0, Math.floor(p.warrantyMonths ?? 24)),
        kg: '1',
        tax_vat_rate: String(p.vatRate ?? 20),
        price: price(p.salePrice),
        stock: String(Math.max(0, Math.floor(p.quantity))),
      };
      p.images.slice(0, 5).forEach((url, i) => {
        attributes[`Image${i + 1}`] = url;
      });
      for (const a of p.attributes) {
        const value = a.customValue ?? a.valueId;
        if (a.attributeId && value) attributes[a.attributeId] = value;
      }
      return { categoryId, merchant: creds.merchantId, attributes };
    });

    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'HB_PRODUCT_CREATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: {
        count: items.length,
        barcodes: products.slice(0, 10).map((p) => p.barcode),
        skus: items.slice(0, 10).map((i) => String(i.attributes.merchantSku)),
      },
    });

    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `${mpopBase}/product/api/products/import`,
      items,
      job.id,
      { field: 'file', filename: 'products.json' },
    );

    const nested = res.data?.data && typeof res.data.data === 'object' ? (res.data.data as Record<string, unknown>) : undefined;
    const trackingId = String(nested?.trackingId ?? res.data?.trackingId ?? '');
    const topFail = res.data && typeof res.data === 'object' && res.data.success === false;
    if (!res.ok || topFail || !trackingId) {
      const message =
        (typeof res.data?.message === 'string' && res.data.message) || res.errorMessage || 'Hepsiburada ürün girişi başarısız oldu.';
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, message, { nonRetryable: nonRetryable || Boolean(topFail) });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED', errorMessage: message };
    }

    await this.outbox.markSubmitted(job.id, trackingId);
    return { syncJobId: job.id, externalBatchId: trackingId, submittedCount: items.length, status: 'SUBMITTED' };
  }

  /**
   * Ürün güncelleme servisi (`POST /ticket-api/api/integrator/import`): JSON dosyası multipart olarak yüklenir.
   * Hepsiburada tarafından zenginleştirilmiş içerik ezilmesin diye yalnızca başlık, açıklama ve görseller gönderilir;
   * hbSku zorunludur ve güncellenemez. İşlem asenkrondur (trackingId).
   */
  async updateProductsBatch(
    accountId: string,
    products: ContentUpdatePayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (products.length === 0) {
      throw new BadRequestException('İçerik güncelleme listesi boş olamaz.');
    }
    const creds = await this.loadCredentials(accountId);
    const items = products.map((p) => {
      const hbSku = p.externalProductId?.trim();
      if (!hbSku || !HB_SKU_PATTERN.test(hbSku)) {
        throw new BadRequestException(
          `Hepsiburada içerik güncellemesi için Hepsiburada SKU (HBCV…) gerekli (ürün: ${p.barcode || p.externalSku}). Ürün kartına HB SKU ekleyin veya "Ürünleri Çek & Eşleştir" çalıştırın.`,
        );
      }
      const images = p.images.slice(0, 10);
      return {
        hbSku,
        productName: p.title.trim(),
        ...(p.description?.trim() ? { productDescription: p.description.trim() } : {}),
        ...Object.fromEntries(images.map((url, i) => [`image${i + 1}`, url])),
      };
    });

    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'HB_PRODUCT_UPDATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: { count: items.length, skus: items.slice(0, 10).map((i) => i.hbSku) },
    });

    const mpopBase = (creds.baseUrl || this.defaultMpopBase).replace(/\/$/, '');
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `${mpopBase}/ticket-api/api/integrator/import?version=1`,
      { merchantId: creds.merchantId, items },
      job.id,
      { field: 'file', filename: 'integrator-ticket-upload.json' },
    );

    const nested =
      res.data?.data && typeof res.data.data === 'object' ? (res.data.data as Record<string, unknown>) : undefined;
    const trackingId = String(nested?.trackingId ?? res.data?.trackingId ?? '');
    const topFail = res.data && typeof res.data === 'object' && res.data.success === false;
    if (!res.ok || topFail || !trackingId) {
      const message =
        (typeof res.data?.message === 'string' && res.data.message) || res.errorMessage || 'Hepsiburada ürün güncelleme isteği başarısız oldu.';
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, message, { nonRetryable: nonRetryable || Boolean(topFail) });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED', errorMessage: message };
    }

    // Güncelleme sonucu ayrı bir "talep durumu" servisinde izlenir; yoklama döngüsüne girmesin diye iş tamamlandı sayılır.
    await this.outbox.markCompleted(job.id, { trackingId });
    return { syncJobId: job.id, externalBatchId: trackingId, submittedCount: items.length, status: 'SUBMITTED' };
  }

  private async requestJson<T>(
    accountId: string,
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    body?: unknown,
    syncJobId?: string,
    /** Verilirse istek multipart/form-data olarak, içerik JSON dosyası halinde gönderilir (ör. ürün güncelleme). */
    multipartFile?: { field: string; filename: string },
  ): Promise<{ ok: boolean; status?: number; data?: T; errorMessage?: string }> {
    const creds = await this.loadCredentials(accountId);
    const correlationId = crypto.randomUUID();
    const token = Buffer.from(`${creds.merchantId}:${creds.serviceKey}`).toString('base64');
    const headers: Record<string, string> = {
      Authorization: `Basic ${token}`,
      'User-Agent': (creds.userAgent || `${creds.merchantId} - TechCity_ERP`).trim(),
      Accept: 'application/json',
      ...(body !== undefined && !multipartFile ? { 'Content-Type': 'application/json' } : {}),
    };

    const startedAt = Date.now();
    let httpStatus: number | undefined;
    let parsedBody: unknown;
    let errorCategory: string | undefined;

    try {
      const response = await fetch(url, {
        method,
        headers,
        body: multipartFile && body !== undefined ? this.buildMultipart(multipartFile, body) : body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      httpStatus = response.status;
      const text = await response.text();
      try {
        parsedBody = text ? JSON.parse(text) : null;
      } catch {
        parsedBody = { rawText: text.slice(0, 1000) };
      }

      if (!response.ok) {
        errorCategory =
          httpStatus === 401 || httpStatus === 403
            ? 'AUTH'
            : httpStatus === 429
              ? 'RATE_LIMIT'
              : httpStatus >= 500
                ? 'UPSTREAM_5XX'
                : 'VALIDATION_4XX';
      }

      await this.safeLog({
        accountId,
        syncJobId,
        correlationId,
        channel: MarketplaceChannel.HEPSIBURADA,
        method,
        endpoint: url.replace(/^https?:\/\/[^/]+/, ''),
        httpStatus,
        requestHeaders: headers,
        requestBody: body,
        responseBody: parsedBody,
        latencyMs: Date.now() - startedAt,
        errorCategory,
      });

      if (!response.ok) {
        const obj = (parsedBody && typeof parsedBody === 'object' ? parsedBody : {}) as Record<string, unknown>;
        const msg =
          (typeof obj.message === 'string' && obj.message) ||
          (typeof obj.error === 'string' && obj.error) ||
          `HTTP ${httpStatus}`;
        return { ok: false, status: httpStatus, data: parsedBody as T, errorMessage: msg };
      }

      return { ok: true, status: httpStatus, data: parsedBody as T };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Hepsiburada ağ hatası';
      await this.safeLog({
        accountId,
        syncJobId,
        correlationId,
        channel: MarketplaceChannel.HEPSIBURADA,
        method,
        endpoint: url.replace(/^https?:\/\/[^/]+/, ''),
        httpStatus,
        requestHeaders: headers,
        requestBody: body,
        responseBody: { error: errorMessage },
        latencyMs: Date.now() - startedAt,
        errorCategory: 'NETWORK',
      });
      return { ok: false, status: httpStatus, errorMessage };
    }
  }

  private async safeLog(input: Parameters<MarketplaceLogService['record']>[0]): Promise<void> {
    try {
      await this.logSvc.record(input);
    } catch {
      // ignore logging error
    }
  }
}
