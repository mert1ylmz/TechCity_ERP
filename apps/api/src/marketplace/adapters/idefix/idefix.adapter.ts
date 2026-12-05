import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  BatchSubmissionResult,
  CancelLinesPayload,
  ExternalAttributeDef,
  ExternalCategoryNode,
  ICatalogAdapter,
  IInventoryPriceAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  IReturnAdapter,
  MarketplaceCapabilities,
  NormalizedCatalogPayload,
  NormalizedOfferPayload,
  NormalizedOrder,
  NormalizedReturn,
  PackageStatusPayload,
  RemoteStoreProduct,
  ShipmentNotificationPayload,
} from '../../interfaces/marketplace.interfaces';

/** idefix tedarik edememe (noship) sebepleri: 500 = Stok tükendi. */
const IDEFIX_DEFAULT_NOSHIP_REASON = 500;

/** idefix tarih filtreleri "yyyy/MM/dd HH:mm:ss" (Türkiye saati) bekler. */
function formatIdefixDate(d: Date): string {
  const tr = new Date(d.getTime() + 3 * 60 * 60 * 1000).toISOString();
  return `${tr.slice(0, 10).replace(/-/g, '/')} ${tr.slice(11, 19)}`;
}
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';

export interface IdefixCredentials {
  vendorId: string;
  apiKey: string;
  apiSecret: string;
  baseUrl?: string;
}

@Injectable()
export class IdefixAdapter
  implements IMarketplaceCoreAdapter, IInventoryPriceAdapter, IOrderAdapter, IReturnAdapter, ICatalogAdapter
{
  readonly channel = MarketplaceChannel.IDEFIX;
  private readonly defaultBaseUrl = 'https://merchantapi.idefix.com';

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CredentialCryptoService,
    private readonly logSvc: MarketplaceLogService,
    private readonly outbox: MarketplaceOutboxService,
  ) {}

  getCapabilities(): MarketplaceCapabilities {
    return {
      supportsWebhooks: false,
      supportsBatchStockPrice: true,
      supportsInvoiceLink: false,
      supportsShippingLabel: false,
      supportsReturnsApi: true,
      supportsCatalogOfferMatch: true,
      supportsProductCreation: true,
    };
  }

  /** update-shipment-status: "picking" müşteri iptalini kapatır, "invoiced" fatura numarası ile beslenir. */
  async updatePackageStatus(accountId: string, payload: PackageStatusPayload): Promise<void> {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    if (payload.status === 'INVOICED' && !payload.invoiceNumber?.trim()) {
      throw new BadRequestException('idefix invoiced statüsü için fatura numarası zorunludur.');
    }
    const body: Record<string, unknown> = { status: payload.status === 'PICKING' ? 'picking' : 'invoiced' };
    if (payload.invoiceNumber?.trim()) body.invoiceNumber = payload.invoiceNumber.trim();
    const res = await this.requestJson(
      accountId,
      'POST',
      `/oms/${vid}/${encodeURIComponent(payload.externalPackageId)}/update-shipment-status`,
      body,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || `idefix shipment statüsü (${payload.status}) bildirilemedi.`);
    }
  }

  /**
   * update-tracking-number yalnızca satıcının kendi kargo anlaşmasıyla gönderimde kullanılır
   * (platform anlaşmasında takip kodu idefix tarafından oluşur). Takip URL'i kargo profiliyle uyumlu olmalıdır.
   */
  async notifyShipment(
    accountId: string,
    payload: ShipmentNotificationPayload,
  ): Promise<{ notified: boolean; message?: string }> {
    if (!payload.trackingNumber?.trim() || !payload.trackingUrl?.trim()) {
      return {
        notified: false,
        message: 'Platform anlaşmalı kargo: takip kodu idefix tarafından oluşturulur, bildirim gerekmez.',
      };
    }
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const res = await this.requestJson(
      accountId,
      'POST',
      `/oms/${vid}/${encodeURIComponent(payload.externalPackageId)}/update-tracking-number`,
      { trackingUrl: payload.trackingUrl.trim(), trackingNumber: payload.trackingNumber.trim() },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix kargo kodu bildirimi gönderilemedi.');
    }
    return { notified: true };
  }

  /** unsupplied: kalemler iptal edilir, kalan ürünler aynı orderNumber altında yeni shipmentId ile oluşur. */
  async cancelOrderLines(accountId: string, payload: CancelLinesPayload): Promise<void> {
    if (!payload.externalPackageId) {
      throw new BadRequestException('idefix iptali için shipment ID bilgisi zorunludur.');
    }
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const reasonId = payload.reasonCode ? Number(payload.reasonCode) : IDEFIX_DEFAULT_NOSHIP_REASON;
    if (!Number.isInteger(reasonId)) {
      throw new BadRequestException('idefix tedarik edememe sebebi sayısal olmalıdır (reasons/noship).');
    }
    const res = await this.requestJson(
      accountId,
      'POST',
      `/oms/${vid}/${encodeURIComponent(payload.externalPackageId)}/unsupplied`,
      { items: payload.lines.map((l) => ({ id: Number(l.externalLineId), reasonId })) },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix tedarik edilemedi bildirimi gönderilemedi.');
    }
  }

  async fetchReturns(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ returns: NormalizedReturn[]; nextCursor?: string }> {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const query = new URLSearchParams({ lastUpdatedAt: formatIdefixDate(params.updatedAfter) });
    if (params.cursor) query.set('page', params.cursor);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/oms/${vid}/claim-list?${query.toString()}`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix iade listesi alınamadı.');
    }

    const rawList = Array.isArray(res.data?.items) ? res.data.items : [];
    const returns: NormalizedReturn[] = rawList.map((entry) => {
      const c = (entry ?? {}) as Record<string, unknown>;
      const lines = Array.isArray(c.items) ? c.items : [];
      const first = (lines[0] ?? {}) as Record<string, unknown>;
      const str = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : undefined);
      return {
        externalClaimId: String(c.id ?? ''),
        externalOrderId: str(c.orderNumber),
        status: String(first.state ?? 'created'),
        reason: str(first.customerReason) ?? str(first.platformReason) ?? str(first.vendorReason),
        items: lines.map((line) => {
          const l = (line ?? {}) as Record<string, unknown>;
          return {
            externalClaimItemId: str(l.id),
            externalLineId: str(l.orderLineId),
            barcode: str(l.barcode),
            productName: str(l.productName),
            quantity: 1,
          };
        }),
        raw: c,
      };
    });

    const currentPage = Number(res.data?.currentPage) || 1;
    const pageCount = Number(res.data?.pageCount) || 1;
    return { returns, nextCursor: currentPage < pageCount ? String(currentPage + 1) : undefined };
  }

  async approveReturn(accountId: string, externalClaimId: string, itemIds: string[]): Promise<void> {
    if (itemIds.length === 0) {
      throw new BadRequestException('idefix iade onayı için iade kalem ID’leri zorunludur.');
    }
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const res = await this.requestJson(
      accountId,
      'POST',
      `/oms/${vid}/${encodeURIComponent(externalClaimId)}/claim-approve`,
      { claimLineIds: itemIds.map((id) => Number(id)) },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix iade onayı gönderilemedi.');
    }
  }

  /** claim-decline-request: depoya ulaşan iade incelendikten sonra ret talebi açılır (sebep ID zorunlu). */
  async rejectReturn(
    accountId: string,
    externalClaimId: string,
    itemIds: string[],
    reasonCode: string,
    note?: string,
  ): Promise<void> {
    const reasonId = Number(reasonCode);
    if (!Number.isInteger(reasonId)) {
      throw new BadRequestException('idefix iade reddi için sayısal ret sebebi ID’si (claim-decline-reasons) zorunludur.');
    }
    if (itemIds.length === 0) {
      throw new BadRequestException('idefix iade reddi için iade kalem ID’leri zorunludur.');
    }
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const res = await this.requestJson(
      accountId,
      'POST',
      `/oms/${vid}/${encodeURIComponent(externalClaimId)}/claim-decline-request`,
      {
        claimLines: itemIds.map((id) => ({
          id: Number(id),
          claimDeclineReasonId: reasonId,
          ...(note?.trim() ? { description: note.trim() } : {}),
        })),
      },
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix iade ret talebi gönderilemedi.');
    }
  }

  async validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }> {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/pim/pool/${vid}/list?page=0&limit=1`,
    );

    if (res.ok) {
      return {
        ok: true,
        message: 'idefix Merchant API bağlantısı doğrulandı.',
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `idefix kimlik doğrulaması reddedildi (HTTP ${res.status}). vendorId/apiKey/apiSecret kontrol edin.`,
      };
    }

    return {
      ok: false,
      message: res.errorMessage || `idefix bağlantı hatası (HTTP ${res.status ?? 'NETWORK'})`,
    };
  }

  async fetchStoreProducts(
    accountId: string,
    params: { page?: number; size?: number },
  ): Promise<{ products: RemoteStoreProduct[]; totalCount?: number }> {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const page = Math.max(0, params.page ?? 0);
    const limit = Math.min(Math.max(params.size ?? 20, 1), 100);

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/pim/pool/${vid}/list?page=${page}&limit=${limit}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `idefix ürün listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.products)
      ? res.data.products
      : Array.isArray(res.data?.content)
        ? res.data.content
        : Array.isArray(res.data)
          ? (res.data as unknown[])
          : [];

    const products: RemoteStoreProduct[] = rawList.map((entry) => {
      const item = (entry ?? {}) as Record<string, unknown>;
      return {
        externalProductId: item.id != null ? String(item.id) : undefined,
        stockCode: typeof item.vendorStockCode === 'string' ? item.vendorStockCode : typeof item.stockCode === 'string' ? item.stockCode : undefined,
        barcode: typeof item.barcode === 'string' ? item.barcode : undefined,
        title: typeof item.title === 'string' ? item.title : '(İsimsiz Ürün)',
        salePrice: Number(item.price) || undefined,
        listPrice: Number(item.comparePrice) || undefined,
        quantity: Number(item.inventoryQuantity ?? item.stock ?? 0) || 0,
        status: typeof item.status === 'string' ? item.status : undefined,
        raw: item,
      };
    });

    return { products, totalCount: Number(res.data?.totalCount ?? products.length) };
  }

  async fetchOrders(
    accountId: string,
    params: { updatedAfter?: Date; page?: number; size?: number; status?: string },
  ): Promise<{ orders: NormalizedOrder[]; totalCount?: number }> {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const page = Math.max(0, params.page ?? 0);
    const limit = Math.min(Math.max(params.size ?? 20, 1), 100);

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/oms/${vid}/list?page=${page}&limit=${limit}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `idefix sipariş listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.items)
      ? res.data.items
      : Array.isArray(res.data?.content)
        ? res.data.content
        : Array.isArray(res.data)
          ? (res.data as unknown[])
          : [];

    const orders: NormalizedOrder[] = rawList.map((entry) => {
      const pkg = (entry ?? {}) as Record<string, unknown>;
      const rawItems = Array.isArray(pkg.items) ? pkg.items : [];
      return {
        externalOrderId: String(pkg.orderNumber ?? pkg.id ?? ''),
        externalOrderNumber: pkg.orderNumber != null ? String(pkg.orderNumber) : undefined,
        externalPackageId: pkg.id != null ? String(pkg.id) : undefined,
        status: String(pkg.status ?? 'UNKNOWN'),
        totalAmount: Number(pkg.totalPrice) || undefined,
        orderedAt: typeof pkg.createdAt === 'string' ? new Date(pkg.createdAt) : undefined,
        items: rawItems.map((line) => {
          const l = (line ?? {}) as Record<string, unknown>;
          return {
            externalLineId: l.id != null ? String(l.id) : undefined,
            stockCode: typeof l.vendorStockCode === 'string' ? l.vendorStockCode : undefined,
            barcode: typeof l.barcode === 'string' ? l.barcode : undefined,
            productName: typeof l.productName === 'string' ? l.productName : undefined,
            quantity: Number(l.quantity) || 1,
            unitPrice: Number(l.price) || undefined,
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
    if (items.length === 0) throw new BadRequestException('Stok listesi boş olamaz.');
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'IDEFIX_STOCK_UPDATE',
      priority: 1,
      idempotencyKey,
      payloadSummary: { count: items.length },
    });

    const payload = {
      items: items.map((i) => ({
        barcode: i.barcode || i.externalSku,
        inventoryQuantity: Math.max(0, Math.floor(i.quantity)),
      })),
    };

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/pim/catalog/${vid}/inventory-upload`,
      payload,
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? res.data?.id ?? '');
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
    if (items.length === 0) throw new BadRequestException('Fiyat listesi boş olamaz.');
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'IDEFIX_PRICE_UPDATE',
      priority: 5,
      idempotencyKey,
      payloadSummary: { count: items.length },
    });

    const payload = {
      items: items.map((i) => {
        const price = Number(i.salePrice.toFixed(2));
        const comparePrice = Number(Math.max(price, i.listPrice ?? price).toFixed(2));
        return {
          barcode: i.barcode || i.externalSku,
          price,
          comparePrice,
        };
      }),
    };

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/pim/catalog/${vid}/inventory-upload`,
      payload,
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? res.data?.id ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: items.length, status: 'SUBMITTED' };
  }

  /**
   * Hızlı ürün ekleme sonucu (`POST /pim/catalog/{vendorId}/fast-listing-result/{batchId}`): ürün başına
   * status = completed | decline ve decline hata kodu (ör. PRODUCT_BARCODE_NOT_EXIST).
   */
  private async getFastListingResult(accountId: string, batchId: string) {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/pim/catalog/${vid}/fast-listing-result/${encodeURIComponent(batchId)}`,
      {},
    );
    const items = res.ok && Array.isArray(res.data?.items) ? (res.data.items as Array<Record<string, unknown>>) : [];
    if (items.length === 0) return null;

    const pending = String(res.data?.status ?? '').toUpperCase() === 'IN_PROGRESS';
    const itemResults = items.map((item) => {
      const itemStatus = String(item.status ?? '').toLowerCase();
      const code =
        [item.errorCode, item.error, item.errorMessage, item.reason, item.declineReason]
          .map((v) => (typeof v === 'string' ? v.trim() : ''))
          .find(Boolean) ||
        (Array.isArray(item.errors) ? (item.errors as unknown[]).map(String).join(' | ') : '');
      const success = itemStatus === 'completed' || itemStatus === 'approved';
      return {
        barcode: String(item.barcode ?? item.vendorStockCode ?? '').trim(),
        success,
        ...(success
          ? {}
          : { errorMessage: code || (itemStatus ? `idefix hızlı listeleme durumu: ${itemStatus}` : 'idefix hızlı listeleme başarısız') }),
      };
    });
    return { status: pending ? ('IN_PROGRESS' as const) : ('COMPLETED' as const), itemResults };
  }

  async getBatchStatus(accountId: string, externalBatchId: string) {
    const fastListing = await this.getFastListingResult(accountId, externalBatchId).catch(() => null);
    if (fastListing) return fastListing;

    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/pim/catalog/${vid}/inventory-result/${encodeURIComponent(externalBatchId)}`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix batch durumu sorgulanamadı.');
    }
    const rawStatus = String(res.data?.status ?? 'IN_PROGRESS').toUpperCase();
    const status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' =
      rawStatus.includes('FAIL') || rawStatus.includes('ERROR')
        ? 'FAILED'
        : rawStatus.includes('COMPLET') || rawStatus.includes('DONE')
          ? 'COMPLETED'
          : 'IN_PROGRESS';
    return { status, itemResults: [] };
  }

  /** Mod A — Global barkod ile idefix kataloğuna hızlı teklif bağlama */
  async attachOfferToCatalog(
    accountId: string,
    payload: NormalizedOfferPayload,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'IDEFIX_FAST_LISTING',
      priority: 5,
      idempotencyKey,
      payloadSummary: { barcode: payload.barcode, sku: payload.externalSku },
    });

    const body = {
      items: [
        {
          barcode: payload.barcode,
          vendorStockCode: payload.externalSku,
          price: Number(payload.salePrice.toFixed(2)),
          comparePrice: Number(Math.max(payload.salePrice, payload.listPrice ?? payload.salePrice).toFixed(2)),
          inventoryQuantity: Math.max(0, Math.floor(payload.quantity)),
        },
      ],
    };

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/pim/pool/${vid}/fast-listing`,
      body,
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: 1, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? res.data?.id ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: 1, status: 'SUBMITTED' };
  }

  async getCategories(accountId: string): Promise<ExternalCategoryNode[]> {
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      '/pim/product-category',
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix kategori ağacı alınamadı.');
    }
    const rawList = Array.isArray(res.data)
      ? (res.data as unknown[])
      : Array.isArray(res.data?.categories)
        ? res.data.categories
        : [];
    const mapNode = (node: unknown): ExternalCategoryNode => {
      const c = (node ?? {}) as Record<string, unknown>;
      const subs = Array.isArray(c.subs) ? c.subs.map(mapNode) : undefined;
      return {
        externalCategoryId: String(c.id ?? ''),
        name: String(c.name ?? ''),
        parentId: c.parentId != null ? String(c.parentId) : undefined,
        children: subs,
      };
    };
    return rawList.map(mapNode);
  }

  async getCategoryAttributes(
    accountId: string,
    externalCategoryId: string,
  ): Promise<ExternalAttributeDef[]> {
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/pim/category-attribute/${encodeURIComponent(externalCategoryId)}`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'idefix kategori özellikleri alınamadı.');
    }
    const rawAttrs = Array.isArray(res.data?.categoryAttributes)
      ? res.data.categoryAttributes
      : Array.isArray(res.data)
        ? (res.data as unknown[])
        : [];
    return rawAttrs.map((entry) => {
      const a = (entry ?? {}) as Record<string, unknown>;
      const vals = Array.isArray(a.attributeValues)
        ? a.attributeValues.map((v) => {
            const vo = (v ?? {}) as Record<string, unknown>;
            return { id: String(vo.id ?? ''), name: String(vo.name ?? '') };
          })
        : undefined;
      return {
        externalAttributeId: String(a.attributeId ?? a.id ?? ''),
        name: String(a.attributeTitle ?? a.name ?? ''),
        isRequired: Boolean(a.required ?? false),
        allowCustomValue: Boolean(a.allowCustom ?? false),
        values: vals,
      };
    });
  }

  async createProductsBatch(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (products.length === 0) throw new BadRequestException('Ürün listesi boş olamaz.');
    const creds = await this.loadCredentials(accountId);
    const vid = encodeURIComponent(creds.vendorId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'IDEFIX_PRODUCT_CREATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: { count: products.length },
    });

    const body = {
      products: products.map((p) => {
        const price = Number(p.salePrice.toFixed(2));
        const comparePrice = Number(Math.max(price, p.listPrice ?? price).toFixed(2));
        return {
          title: p.title,
          productMainId: p.productMainId || p.externalSku,
          vendorStockCode: p.externalSku,
          barcode: p.barcode,
          categoryId: Number(p.externalCategoryId) || p.externalCategoryId,
          brandId: Number(p.externalBrandId) || undefined,
          price,
          comparePrice,
          inventoryQuantity: Math.max(0, Math.floor(p.quantity)),
          vatRate: p.vatRate ?? 20,
          description: p.description || p.title,
          images: p.images.map((url) => ({ url })),
          attributes: p.attributes.map((a) => ({
            attributeId: Number(a.attributeId) || a.attributeId,
            ...(a.valueId ? { attributeValueId: Number(a.valueId) || a.valueId } : {}),
            ...(a.customValue ? { customAttributeValue: a.customValue } : {}),
          })),
        };
      }),
    };

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      `/pim/pool/${vid}/create`,
      body,
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: products.length, status: 'FAILED' };
    }

    const batchId = String(res.data?.batchRequestId ?? res.data?.id ?? '');
    await this.outbox.markSubmitted(job.id, batchId);
    return { syncJobId: job.id, externalBatchId: batchId, submittedCount: products.length, status: 'SUBMITTED' };
  }

  private async loadCredentials(accountId: string): Promise<IdefixCredentials> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    const creds = this.cryptoSvc.decrypt<IdefixCredentials>(account.credentialsEncrypted);
    if (!creds.vendorId || !creds.apiKey || !creds.apiSecret) {
      throw new BadRequestException('idefix hesabı için vendorId/apiKey/apiSecret eksik.');
    }
    return creds;
  }

  private async requestJson<T>(
    accountId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    syncJobId?: string,
  ): Promise<{ ok: boolean; status?: number; data?: T; errorMessage?: string }> {
    const creds = await this.loadCredentials(accountId);
    const correlationId = crypto.randomUUID();
    const base = (creds.baseUrl || this.defaultBaseUrl).replace(/\/+$/, '');
    const vendorToken = Buffer.from(`${creds.apiKey}:${creds.apiSecret}`).toString('base64');
    const headers: Record<string, string> = {
      'X-API-KEY': vendorToken,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };
    const startedAt = Date.now();
    let httpStatus: number | undefined;
    let parsed: unknown;
    let errorCategory: string | undefined;

    try {
      const response = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      httpStatus = response.status;
      const text = await response.text();
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { rawText: text.slice(0, 1000) };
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
        channel: MarketplaceChannel.IDEFIX,
        method,
        endpoint: path,
        httpStatus,
        requestHeaders: headers,
        requestBody: body,
        responseBody: parsed,
        latencyMs: Date.now() - startedAt,
        errorCategory,
      });

      if (!response.ok) {
        const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
        const msg = (typeof obj.message === 'string' && obj.message) || `HTTP ${httpStatus}`;
        return { ok: false, status: httpStatus, data: parsed as T, errorMessage: msg };
      }
      return { ok: true, status: httpStatus, data: parsed as T };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'idefix ağ hatası';
      await this.safeLog({
        accountId,
        syncJobId,
        correlationId,
        channel: MarketplaceChannel.IDEFIX,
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
      // ignore log error
    }
  }
}
