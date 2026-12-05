import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  BatchSubmissionResult,
  CancelLinesPayload,
  ContentUpdatePayload,
  ExternalAttributeDef,
  ExternalBrand,
  ExternalCategoryNode,
  ExternalProductStatus,
  ICatalogAdapter,
  IInventoryPriceAdapter,
  IInvoiceAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  IReturnAdapter,
  MarketplaceCapabilities,
  NormalizedCatalogPayload,
  NormalizedOrder,
  NormalizedReturn,
  NormalizedReturnItem,
  PackageStatusPayload,
  ProductStatusQuery,
  RemoteStoreProduct,
} from '../../interfaces/marketplace.interfaces';

/** Trendyol tedarik edememe sebepleri (updatePackage/unsupplied): 500 = Stok tükendi. */
const TRENDYOL_DEFAULT_UNSUPPLIED_REASON = 500;
/** Trendyol limit: aynı endpoint'e 10 saniyede en fazla 50 istek. */
const TRENDYOL_REQUESTS_PER_WINDOW = 45;
const TRENDYOL_WINDOW_MS = 10_000;
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';

export interface TrendyolCredentials {
  supplierId: string;
  apiKey: string;
  apiSecret: string;
  userAgent?: string;
  cargoCompanyId?: number;
  shipmentAddressId?: number;
  returningAddressId?: number;
}

@Injectable()
export class TrendyolAdapter
  implements
    IMarketplaceCoreAdapter,
    IInventoryPriceAdapter,
    IOrderAdapter,
    IReturnAdapter,
    IInvoiceAdapter,
    ICatalogAdapter
{
  readonly channel = MarketplaceChannel.TRENDYOL;
  private readonly baseUrl = 'https://apigw.trendyol.com';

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
      supportsCatalogOfferMatch: false,
      supportsProductCreation: true,
    };
  }

  async validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/integration/product/sellers/${sid}/products/approved?page=0&size=1`,
    );

    if (res.ok) {
      const total =
        typeof res.data?.totalElements === 'number'
          ? res.data.totalElements
          : Array.isArray(res.data?.content)
            ? res.data.content.length
            : 0;
      return {
        ok: true,
        message: `Trendyol Seller API bağlantısı doğrulandı (ürün sayısı: ${total}).`,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `Trendyol kimlik doğrulaması reddedildi (HTTP ${res.status}). supplierId/apiKey/apiSecret/User-Agent kontrol edin.`,
      };
    }

    return {
      ok: false,
      message: res.errorMessage || `Trendyol bağlantı hatası (HTTP ${res.status ?? 'NETWORK'})`,
    };
  }

  async fetchStoreProducts(
    accountId: string,
    params: { page?: number; size?: number },
  ): Promise<{ products: RemoteStoreProduct[]; totalCount?: number }> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const page = Math.max(0, params.page ?? 0);
    const size = Math.min(Math.max(params.size ?? 20, 1), 100);

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/integration/product/sellers/${sid}/products/approved?page=${page}&size=${size}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `Trendyol ürün listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.content) ? res.data.content : [];
    const str = (v: unknown): string | undefined => {
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      return undefined;
    };
    const num = (v: unknown): number | undefined => {
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const obj = (v: unknown): Record<string, unknown> =>
      v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

    // Güncel Trendyol yanıtı ürün (contentId) altında variants[] döner; barkod, stok kodu, fiyat ve stok her varyanttadır.
    // Eski düz biçim (barkod doğrudan üründe) de desteklenir.
    const products: RemoteStoreProduct[] = rawList.flatMap((entry): RemoteStoreProduct[] => {
      const item = obj(entry);
      const title = typeof item.title === 'string' && item.title.trim() ? item.title : '(İsimsiz Ürün)';
      const variants = Array.isArray(item.variants) ? item.variants : [];

      if (variants.length === 0) {
        return [
          {
            externalProductId: str(item.productContentId) ?? str(item.contentId) ?? str(item.id),
            stockCode: str(item.stockCode) ?? str(item.productMainId),
            barcode: str(item.barcode),
            title,
            salePrice: num(item.salePrice),
            listPrice: num(item.listPrice),
            quantity: num(item.quantity) ?? 0,
            status: item.onSale ? 'ON_SALE' : item.approved ? 'APPROVED' : 'PENDING',
            raw: item,
          },
        ];
      }

      return variants.map((v): RemoteStoreProduct => {
        const variant = obj(v);
        const price = obj(variant.price);
        const stock = obj(variant.stock);
        const status = variant.blacklisted
          ? 'BLACKLISTED'
          : variant.docNeeded
            ? 'REJECTED_DOCUMENT_NEEDED'
            : variant.archived
              ? 'ARCHIVED'
              : variant.onSale
                ? 'ON_SALE'
                : 'APPROVED';
        return {
          externalProductId: str(item.contentId) ?? str(variant.variantId),
          stockCode: str(variant.stockCode) ?? str(item.productMainId),
          barcode: str(variant.barcode),
          title,
          salePrice: num(price.salePrice),
          listPrice: num(price.listPrice),
          quantity: num(stock.quantity) ?? 0,
          status,
          raw: { ...item, variants: undefined, variant },
        };
      });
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
    const sid = encodeURIComponent(creds.supplierId);
    const query = new URLSearchParams();
    query.set('page', String(Math.max(0, params.page ?? 0)));
    query.set('size', String(Math.min(Math.max(params.size ?? 20, 1), 100)));
    if (params.status) query.set('status', params.status);
    if (params.updatedAfter) query.set('startDate', String(params.updatedAfter.getTime()));

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/integration/order/sellers/${sid}/orders?${query.toString()}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `Trendyol sipariş listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.content) ? res.data.content : [];
    const orders: NormalizedOrder[] = rawList.map((entry) => {
      const pkg = (entry ?? {}) as Record<string, unknown>;
      const rawLines = Array.isArray(pkg.lines) ? pkg.lines : [];
      return {
        externalOrderId: String(pkg.orderNumber ?? pkg.id ?? ''),
        externalOrderNumber: pkg.orderNumber != null ? String(pkg.orderNumber) : undefined,
        externalPackageId: pkg.id != null ? String(pkg.id) : undefined,
        status: String(pkg.status ?? pkg.shipmentPackageStatus ?? 'UNKNOWN'),
        totalAmount: typeof pkg.totalPrice === 'number' ? pkg.totalPrice : Number(pkg.totalPrice) || undefined,
        orderedAt: typeof pkg.orderDate === 'number' ? new Date(pkg.orderDate) : undefined,
        cargoDeadlineAt: typeof pkg.agreedDeliveryDate === 'number' ? new Date(pkg.agreedDeliveryDate) : undefined,
        items: rawLines.map((line) => {
          const l = (line ?? {}) as Record<string, unknown>;
          return {
            externalLineId: l.id != null ? String(l.id) : undefined,
            stockCode: typeof l.merchantSku === 'string' ? l.merchantSku : undefined,
            barcode: typeof l.barcode === 'string' ? l.barcode : undefined,
            productName: typeof l.productName === 'string' ? l.productName : undefined,
            quantity: Number(l.quantity) || 1,
            unitPrice: Number(l.amount ?? l.price) || undefined,
          };
        }),
        raw: pkg,
      };
    });

    const totalCount =
      typeof res.data?.totalElements === 'number' ? res.data.totalElements : orders.length;

    return { orders, totalCount };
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
    const sid = encodeURIComponent(creds.supplierId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'TRENDYOL_STOCK_UPDATE',
      priority: 1,
      idempotencyKey,
      payloadSummary: { count: items.length, barcodes: items.slice(0, 10).map((i) => i.barcode) },
    });

    const payloadItems = items.map((item) => ({
      barcode: item.barcode || item.externalSku,
      quantity: Math.max(0, Math.floor(item.quantity)),
    }));

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/integration/inventory/sellers/${sid}/products/price-and-inventory`,
      { items: payloadItems },
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: items.length, status: 'SUBMITTED' };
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
    const sid = encodeURIComponent(creds.supplierId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'TRENDYOL_PRICE_UPDATE',
      priority: 5,
      idempotencyKey,
      payloadSummary: { count: items.length, barcodes: items.slice(0, 10).map((i) => i.barcode) },
    });

    const payloadItems = items.map((item) => {
      const salePrice = Number(item.salePrice.toFixed(2));
      const listPrice = Number(Math.max(salePrice, item.listPrice ?? salePrice).toFixed(2));
      return {
        barcode: item.barcode || item.externalSku,
        salePrice,
        listPrice,
      };
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/integration/inventory/sellers/${sid}/products/price-and-inventory`,
      { items: payloadItems },
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: items.length, status: 'SUBMITTED' };
  }

  async getBatchStatus(accountId: string, externalBatchId: string) {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/integration/product/sellers/${sid}/products/batch-requests/${encodeURIComponent(externalBatchId)}`,
    );

    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol batch durumu sorgulanamadı.');
    }

    const rawStatus = String(res.data?.status ?? 'IN_PROGRESS').toUpperCase();
    const status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' =
      rawStatus === 'FAILED'
        ? 'FAILED'
        : rawStatus === 'COMPLETED'
          ? 'COMPLETED'
          : 'IN_PROGRESS';

    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    const itemResults = items.map((it) => {
      const obj = (it ?? {}) as Record<string, unknown>;
      const reqItem = (obj.requestItem ?? {}) as Record<string, unknown>;
      const reasons = Array.isArray(obj.failureReasons) ? obj.failureReasons.join('; ') : undefined;
      return {
        barcode: String(reqItem.barcode ?? ''),
        success: String(obj.status ?? '').toUpperCase() === 'SUCCESS' && !reasons,
        errorMessage: reasons,
      };
    });

    return { status, itemResults };
  }

  async fetchReturns(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ returns: NormalizedReturn[]; nextCursor?: string }> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const startMs = params.updatedAfter.getTime();
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/integration/order/sellers/${sid}/claims?startDate=${startMs}&page=0&size=50`,
    );

    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol iade talepleri alınamadı.');
    }

    const rawList = Array.isArray(res.data?.content) ? res.data.content : [];
    const returns: NormalizedReturn[] = rawList.map((entry) => {
      const c = (entry ?? {}) as Record<string, unknown>;
      // getClaims: items[] = { orderLine: {...}, claimItems: [{ id (claimLineItemId), claimItemStatus, customerClaimItemReason }] }
      const groups = Array.isArray(c.items) ? c.items : [];
      const items: NormalizedReturnItem[] = [];
      let status: string | undefined;
      let reason: string | undefined;
      for (const g of groups) {
        const group = (g ?? {}) as Record<string, unknown>;
        const orderLine = (group.orderLine ?? {}) as Record<string, unknown>;
        const claimItems = Array.isArray(group.claimItems) ? group.claimItems : [];
        for (const ci of claimItems) {
          const claimItem = (ci ?? {}) as Record<string, unknown>;
          const itemStatus = (claimItem.claimItemStatus ?? {}) as Record<string, unknown>;
          const customerReason = (claimItem.customerClaimItemReason ?? {}) as Record<string, unknown>;
          status ??= typeof itemStatus.name === 'string' ? itemStatus.name : undefined;
          reason ??= typeof customerReason.name === 'string' ? customerReason.name : undefined;
          items.push({
            externalClaimItemId: claimItem.id != null ? String(claimItem.id) : undefined,
            externalLineId: orderLine.id != null ? String(orderLine.id) : undefined,
            externalSku: typeof orderLine.merchantSku === 'string' ? orderLine.merchantSku : undefined,
            barcode: typeof orderLine.barcode === 'string' ? orderLine.barcode : undefined,
            productName: typeof orderLine.productName === 'string' ? orderLine.productName : undefined,
            quantity: 1,
          });
        }
      }
      return {
        externalClaimId: String(c.claimId ?? c.id ?? ''),
        externalOrderId: c.orderNumber != null ? String(c.orderNumber) : undefined,
        status: status ?? String(c.claimStatus ?? 'Created'),
        reason,
        items,
        raw: c,
      };
    });

    return { returns };
  }

  /** updatePackage: önce Picking, sonra (fatura numarası ile) Invoiced beslenir. Diğer statüleri Trendyol yönetir. */
  async updatePackageStatus(accountId: string, payload: PackageStatusPayload): Promise<void> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    if (payload.status === 'INVOICED' && !payload.invoiceNumber?.trim()) {
      throw new BadRequestException('Trendyol Invoiced statüsü için fatura numarası zorunludur.');
    }
    const res = await this.requestJson(
      accountId,
      'PUT',
      `/integration/order/sellers/${sid}/shipment-packages/${encodeURIComponent(payload.externalPackageId)}`,
      {
        lines: payload.lines.map((l) => ({ lineId: Number(l.externalLineId), quantity: l.quantity })),
        params: payload.status === 'INVOICED' ? { invoiceNumber: payload.invoiceNumber?.trim() } : {},
        status: payload.status === 'PICKING' ? 'Picking' : 'Invoiced',
      },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || `Trendyol paket statüsü (${payload.status}) bildirilemedi.`);
    }
  }

  /** Tedarik edememe bildirimi: paket bozulur, aynı orderNumber altında yeni paket oluşur. */
  async cancelOrderLines(accountId: string, payload: CancelLinesPayload): Promise<void> {
    if (!payload.externalPackageId) {
      throw new BadRequestException('Trendyol iptali için paket (shipmentPackageId) bilgisi zorunludur.');
    }
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const reasonId = payload.reasonCode ? Number(payload.reasonCode) : TRENDYOL_DEFAULT_UNSUPPLIED_REASON;
    if (!Number.isInteger(reasonId)) {
      throw new BadRequestException('Trendyol tedarik edememe sebebi sayısal olmalıdır (500–506).');
    }
    const res = await this.requestJson(
      accountId,
      'PUT',
      `/integration/order/sellers/${sid}/shipment-packages/${encodeURIComponent(payload.externalPackageId)}/items/unsupplied`,
      {
        lines: payload.lines.map((l) => ({ lineId: Number(l.externalLineId), quantity: l.quantity })),
        reasonId,
      },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol tedarik edememe bildirimi gönderilemedi.');
    }
  }

  async approveReturn(accountId: string, externalClaimId: string, itemIds: string[]): Promise<void> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const res = await this.requestJson(
      accountId,
      'PUT',
      `/integration/order/sellers/${sid}/claims/${encodeURIComponent(externalClaimId)}/items/approve`,
      { claimLineItemIdList: itemIds, params: {} },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol iade onayı gönderilemedi.');
    }
  }

  async rejectReturn(
    accountId: string,
    externalClaimId: string,
    itemIds: string[],
    reasonCode: string,
    note?: string,
  ): Promise<void> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const res = await this.requestJson(
      accountId,
      'POST',
      `/integration/order/sellers/${sid}/claims/${encodeURIComponent(externalClaimId)}/issue`,
      {
        claimIssueReasonId: Number(reasonCode) || 1,
        claimItemIdList: itemIds,
        description: note || 'İade reddedildi.',
      },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol iade reddi gönderilemedi.');
    }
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
    const sid = encodeURIComponent(creds.supplierId);
    const res = await this.requestJson(
      accountId,
      'POST',
      `/integration/sellers/${sid}/seller-invoice-links`,
      {
        invoiceLink: payload.invoiceUrl,
        shipmentPackageId: Number(payload.externalPackageId) || payload.externalPackageId,
        invoiceNumber: payload.invoiceNumber,
        invoiceDateTime: Math.floor(payload.invoiceDate.getTime() / 1000),
      },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol fatura linki gönderilemedi.');
    }
  }

  async getCategories(accountId: string): Promise<ExternalCategoryNode[]> {
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      '/integration/product/product-categories',
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol kategori ağacı alınamadı.');
    }
    const rawCats = Array.isArray(res.data?.categories) ? res.data.categories : [];
    const mapNode = (node: unknown): ExternalCategoryNode => {
      const c = (node ?? {}) as Record<string, unknown>;
      const sub = Array.isArray(c.subCategories) ? c.subCategories.map(mapNode) : undefined;
      return {
        externalCategoryId: String(c.id ?? ''),
        name: String(c.name ?? ''),
        parentId: c.parentId != null ? String(c.parentId) : undefined,
        children: sub,
      };
    };
    return rawCats.map(mapNode);
  }

  async getCategoryAttributes(
    accountId: string,
    externalCategoryId: string,
  ): Promise<ExternalAttributeDef[]> {
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/integration/product/product-categories/${encodeURIComponent(externalCategoryId)}/attributes`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol kategori özellikleri alınamadı.');
    }
    const rawAttrs = Array.isArray(res.data?.categoryAttributes) ? res.data.categoryAttributes : [];
    return rawAttrs.map((entry) => {
      const a = (entry ?? {}) as Record<string, unknown>;
      const attr = (a.attribute ?? a) as Record<string, unknown>;
      const vals = Array.isArray(a.attributeValues)
        ? a.attributeValues.map((v) => {
            const vo = (v ?? {}) as Record<string, unknown>;
            return { id: String(vo.id ?? ''), name: String(vo.name ?? '') };
          })
        : undefined;
      return {
        externalAttributeId: String(attr.id ?? ''),
        name: String(attr.name ?? ''),
        isRequired: Boolean(a.required ?? false),
        allowCustomValue: Boolean(a.allowCustom ?? false),
        values: vals,
      };
    });
  }

  async getBrands(accountId: string, query?: string): Promise<ExternalBrand[]> {
    const q = (query ?? '').trim();
    const path = q
      ? `/integration/product/brands/by-name?name=${encodeURIComponent(q)}`
      : '/integration/product/brands?page=0&size=500';
    const res = await this.requestJson<unknown>(accountId, 'GET', path);
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'Trendyol marka listesi alınamadı.');
    }
    const rawList = Array.isArray(res.data)
      ? res.data
      : res.data && typeof res.data === 'object' && Array.isArray((res.data as Record<string, unknown>).brands)
        ? ((res.data as Record<string, unknown>).brands as unknown[])
        : [];
    return rawList
      .map((entry) => {
        const b = (entry ?? {}) as Record<string, unknown>;
        return {
          externalBrandId: String(b.id ?? ''),
          name: String(b.name ?? ''),
        };
      })
      .filter((b) => Boolean(b.externalBrandId && b.name));
  }

  async createProductsBatch(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (products.length === 0) {
      throw new BadRequestException('Ürün oluşturma listesi boş olamaz.');
    }
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'TRENDYOL_PRODUCT_CREATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: { count: products.length, barcodes: products.slice(0, 10).map((p) => p.barcode) },
    });

    const items = products.map((p) => {
      const brandId = Number(p.externalBrandId);
      if (!Number.isInteger(brandId) || brandId <= 0) {
        throw new BadRequestException(
          `Trendyol ürün oluşturma için geçerli sayısal marka ID (brandId) zorunludur (ürün: ${p.barcode || p.externalSku}).`,
        );
      }
      const salePrice = Number(p.salePrice.toFixed(2));
      const listPrice = Number(Math.max(salePrice, p.listPrice ?? salePrice).toFixed(2));
      const cargoCompanyId = Number(p.shipmentTemplate) || Number(creds.cargoCompanyId) || 10;
      return {
        barcode: p.barcode,
        title: p.title,
        productMainId: p.productMainId || p.externalSku,
        brandId,
        categoryId: Number(p.externalCategoryId) || p.externalCategoryId,
        quantity: Math.max(0, Math.floor(p.quantity)),
        stockCode: p.externalSku,
        dimensionalWeight: 1,
        description: p.description || p.title,
        currencyType: 'TRY',
        listPrice,
        salePrice,
        vatRate: p.vatRate ?? 20,
        cargoCompanyId,
        ...(creds.shipmentAddressId ? { shipmentAddressId: Number(creds.shipmentAddressId) } : {}),
        ...(creds.returningAddressId ? { returningAddressId: Number(creds.returningAddressId) } : {}),
        images: p.images.map((url) => ({ url })),
        attributes: p.attributes.map((a) => ({
          attributeId: Number(a.attributeId) || a.attributeId,
          ...(a.valueId
            ? { attributeValueId: Number(a.valueId) || a.valueId }
            : a.customValue
              ? { customAttributeValue: a.customValue }
              : {}),
        })),
      };
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/integration/product/sellers/${sid}/v2/products`,
      { items },
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: products.length, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: products.length, status: 'SUBMITTED' };
  }

  /**
   * Ürün v2: eski `/products?barcode=` ucu kullanımdan kalktı (426 UPGRADE_REQUIRED). Önce onaylı ürünlerde
   * (`/products/approved`), bulunamazsa onay bekleyen/reddedilenlerde (`/products/unapproved`) barkod aranır.
   */
  /**
   * Onaylı ürünün içeriğini günceller (updateContentBulk): contentId zorunlu; başlık, açıklama ve görseller (en fazla 8).
   * Özellikler (attributes) gönderilmez; gönderilecekse tamamı gönderilmelidir. Sonuç batch kimliğiyle takip edilir.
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
    const sid = encodeURIComponent(creds.supplierId);
    const items = products.map((p) => {
      const contentId = Number(p.externalProductId);
      if (!Number.isInteger(contentId) || contentId <= 0) {
        throw new BadRequestException(
          `Trendyol içerik güncelleme için sayısal contentId gerekli (ürün: ${p.barcode || p.externalSku}). Önce "Ürünleri Çek & Eşleştir" çalıştırın.`,
        );
      }
      return {
        contentId,
        title: p.title.trim().slice(0, 100),
        ...(p.description?.trim() ? { description: p.description.trim() } : {}),
        ...(p.images.length > 0 ? { images: p.images.slice(0, 8).map((url) => ({ url })) } : {}),
        ...(p.attributes && p.attributes.length > 0
          ? {
              attributes: p.attributes.map((a) => ({
                attributeId: Number(a.attributeId) || a.attributeId,
                ...(a.valueId
                  ? { attributeValueId: Number(a.valueId) || a.valueId }
                  : a.customValue
                    ? { customAttributeValue: a.customValue }
                    : {}),
              })),
            }
          : {}),
      };
    });

    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'TRENDYOL_CONTENT_UPDATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: { count: products.length, barcodes: products.slice(0, 10).map((p) => p.barcode) },
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/integration/product/sellers/${sid}/products/content-bulk-update`,
      { items },
      job.id,
    );
    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return {
        syncJobId: job.id,
        externalBatchId: '',
        submittedCount: products.length,
        status: 'FAILED',
        errorMessage: res.errorMessage,
      };
    }
    const batchId = String(res.data?.batchRequestId ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: products.length, status: 'SUBMITTED' };
  }

  async getProductStatus(
    accountId: string,
    items: ProductStatusQuery[],
  ): Promise<ExternalProductStatus[]> {
    const creds = await this.loadCredentials(accountId);
    const sid = encodeURIComponent(creds.supplierId);
    const unique = Array.from(new Set(items.map((i) => i.barcode.trim()).filter(Boolean)));
    const results: ExternalProductStatus[] = [];
    let windowStart = Date.now();
    let windowCount = 0;

    const throttle = async () => {
      if (windowCount >= TRENDYOL_REQUESTS_PER_WINDOW) {
        const waitMs = TRENDYOL_WINDOW_MS - (Date.now() - windowStart);
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        windowStart = Date.now();
        windowCount = 0;
      }
      windowCount += 1;
    };
    const query = async (kind: 'approved' | 'unapproved', barcode: string) => {
      await throttle();
      return this.requestJson<Record<string, unknown>>(
        accountId,
        'GET',
        `/integration/product/sellers/${sid}/products/${kind}?barcode=${encodeURIComponent(barcode)}&page=0&size=10`,
      );
    };
    const reasonText = (v: Record<string, unknown>): string => {
      const details = Array.isArray(v.rejectReasonDetails)
        ? (v.rejectReasonDetails as Array<Record<string, unknown>>)
            .map((d) => [d.rejectReason, d.rejectReasonDetail].filter(Boolean).join(': '))
            .filter(Boolean)
            .join(' | ')
        : '';
      return details || (typeof v.rejectReason === 'string' ? v.rejectReason : '');
    };

    for (const barcode of unique) {
      const approvedRes = await query('approved', barcode);
      if (!approvedRes.ok) {
        results.push({
          barcode,
          status: 'UNKNOWN',
          reason: approvedRes.errorMessage || `Trendyol durum sorgusu başarısız (HTTP ${approvedRes.status ?? 'NETWORK'})`,
        });
        continue;
      }

      const approvedContent = Array.isArray(approvedRes.data?.content) ? approvedRes.data.content : [];
      if (approvedContent.length > 0) {
        const contentItem = (approvedContent[0] ?? {}) as Record<string, unknown>;
        const variants = Array.isArray(contentItem.variants)
          ? (contentItem.variants as Array<Record<string, unknown>>)
          : [];
        const variant = variants.find((v) => String(v?.barcode ?? '').trim() === barcode) ?? variants[0];
        // Eski düz biçimde bayraklar doğrudan üründedir.
        const item = (variant ? { ...contentItem, ...variant } : contentItem) as Record<string, unknown>;

        if (item.blacklisted) {
          results.push({
            barcode,
            status: 'REJECTED',
            reason:
              (typeof item.blacklistReason === 'string' && item.blacklistReason) ||
              'Trendyol kara listesinde (belge/orijinallik kontrolü)',
          });
        } else if (item.docNeeded) {
          results.push({
            barcode,
            status: 'REJECTED',
            reason: 'Trendyol belge istiyor (docNeeded); belgeyi satıcı panelinden yükleyin',
          });
        } else if (item.rejected) {
          results.push({
            barcode,
            status: 'REJECTED',
            reason: reasonText(item) || 'Trendyol tarafından reddedildi (onay/belge gerekli olabilir)',
          });
        } else if (item.archived || (variant ? !item.onSale : Boolean(item.approved) && !item.onSale)) {
          results.push({
            barcode,
            status: 'PAUSED',
            reason: item.archived ? 'Trendyol\'da arşivlenmiş' : 'Onaylı — Satışa Kapalı (Stok 0 veya Pasif)',
          });
        } else {
          results.push({ barcode, status: 'APPROVED' });
        }
        continue;
      }

      // Onaylı listede yok: onay bekleyen veya reddedilen ürünlerde ara.
      const pendingRes = await query('unapproved', barcode);
      const pendingContent = pendingRes.ok && Array.isArray(pendingRes.data?.content) ? pendingRes.data.content : [];
      if (pendingContent.length > 0) {
        const contentItem = (pendingContent[0] ?? {}) as Record<string, unknown>;
        const variants = Array.isArray(contentItem.variants)
          ? (contentItem.variants as Array<Record<string, unknown>>)
          : [];
        const variant = variants.find((v) => String(v?.barcode ?? '').trim() === barcode) ?? variants[0];
        const item = (variant ? { ...contentItem, ...variant } : contentItem) as Record<string, unknown>;
        const reason = reasonText(item);
        if (item.rejected || reason) {
          results.push({
            barcode,
            status: 'REJECTED',
            reason: reason || 'Trendyol tarafından reddedildi (onay/belge gerekli olabilir)',
          });
        } else {
          results.push({
            barcode,
            status: 'PENDING',
            reason: 'Trendyol Onay / Kontrol Sürecinde (48 saat)',
          });
        }
        continue;
      }

      results.push({
        barcode,
        status: 'UNKNOWN',
        reason: 'Trendyol satıcı panelinde henüz görünmüyor',
      });
    }

    return results;
  }

  private async loadCredentials(accountId: string): Promise<TrendyolCredentials> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    const creds = this.cryptoSvc.decrypt<TrendyolCredentials>(account.credentialsEncrypted);
    if (!creds.supplierId || !creds.apiKey || !creds.apiSecret) {
      throw new BadRequestException('Trendyol hesabı için supplierId/apiKey/apiSecret eksik.');
    }
    return creds;
  }

  private buildHeaders(creds: TrendyolCredentials, hasBody: boolean): Record<string, string> {
    const token = Buffer.from(`${creds.apiKey}:${creds.apiSecret}`).toString('base64');
    const rawUa = (creds.userAgent || `${creds.supplierId} - SelfIntegration`)
      .split('#')[0]
      .trim();
    const asciiUa = rawUa
      .replace(/ğ/g, 'g')
      .replace(/Ğ/g, 'G')
      .replace(/ş/g, 's')
      .replace(/Ş/g, 'S')
      .replace(/ı/g, 'i')
      .replace(/İ/g, 'I')
      .replace(/ö/g, 'o')
      .replace(/Ö/g, 'O')
      .replace(/ü/g, 'u')
      .replace(/Ü/g, 'U')
      .replace(/ç/g, 'c')
      .replace(/Ç/g, 'C')
      .replace(/[^\x20-\x7E]/g, '')
      .trim();
    const userAgent =
      creds.supplierId && !asciiUa.startsWith(creds.supplierId)
        ? `${creds.supplierId} - ${asciiUa || 'SelfIntegration'}`
        : asciiUa || `${creds.supplierId} - SelfIntegration`;

    return {
      Authorization: `Basic ${token}`,
      'User-Agent': userAgent,
      Accept: 'application/json',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  private async requestJson<T>(
    accountId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    syncJobId?: string,
  ): Promise<{ ok: boolean; status?: number; data?: T; errorMessage?: string }> {
    const creds = await this.loadCredentials(accountId);
    const correlationId = crypto.randomUUID();
    const headers = this.buildHeaders(creds, body !== undefined);
    const startedAt = Date.now();
    let httpStatus: number | undefined;
    let parsedBody: unknown;
    let errorCategory: string | undefined;

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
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
        channel: MarketplaceChannel.TRENDYOL,
        method,
        endpoint: path,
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
          (Array.isArray(obj.errors) ? JSON.stringify(obj.errors) : undefined) ||
          `HTTP ${httpStatus}`;
        return { ok: false, status: httpStatus, data: parsedBody as T, errorMessage: msg };
      }
      return { ok: true, status: httpStatus, data: parsedBody as T };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Trendyol ağ hatası';
      await this.safeLog({
        accountId,
        syncJobId,
        correlationId,
        channel: MarketplaceChannel.TRENDYOL,
        method,
        endpoint: path,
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
