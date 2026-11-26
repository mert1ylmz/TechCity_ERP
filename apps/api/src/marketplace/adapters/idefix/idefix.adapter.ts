import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  BatchSubmissionResult,
  ExternalAttributeDef,
  ExternalCategoryNode,
  ICatalogAdapter,
  IInventoryPriceAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  MarketplaceCapabilities,
  NormalizedCatalogPayload,
  NormalizedOfferPayload,
  NormalizedOrder,
  RemoteStoreProduct,
} from '../../interfaces/marketplace.interfaces';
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
  implements IMarketplaceCoreAdapter, IInventoryPriceAdapter, IOrderAdapter, ICatalogAdapter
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
      supportsReturnsApi: false,
      supportsCatalogOfferMatch: true,
      supportsProductCreation: true,
    };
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

  async getBatchStatus(accountId: string, externalBatchId: string) {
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
