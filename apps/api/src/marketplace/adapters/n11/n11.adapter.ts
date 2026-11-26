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
  NormalizedOrder,
  RemoteStoreProduct,
} from '../../interfaces/marketplace.interfaces';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';

export interface N11Credentials {
  appKey: string;
  appSecret: string;
  integrator?: string;
}

@Injectable()
export class N11Adapter
  implements IMarketplaceCoreAdapter, IInventoryPriceAdapter, IOrderAdapter, ICatalogAdapter
{
  readonly channel = MarketplaceChannel.N11;
  private readonly baseUrl = 'https://api.n11.com';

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
      supportsCatalogOfferMatch: false,
      supportsProductCreation: true,
    };
  }

  async validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }> {
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      '/rest/delivery/v1/shipmentPackages?page=0&size=1',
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
        message: `n11 REST API bağlantısı doğrulandı (sevkiyat paketi sayısı: ${total}).`,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `n11 kimlik doğrulaması reddedildi (HTTP ${res.status}). appKey/appSecret değerlerini kontrol edin.`,
      };
    }

    return {
      ok: false,
      message: res.errorMessage || `n11 bağlantı hatası (HTTP ${res.status ?? 'NETWORK'})`,
    };
  }

  async fetchStoreProducts(
    accountId: string,
    params: { page?: number; size?: number },
  ): Promise<{ products: RemoteStoreProduct[]; totalCount?: number }> {
    const page = Math.max(0, params.page ?? 0);
    const size = Math.min(Math.max(params.size ?? 20, 1), 100);
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/ms/product-query?page=${page}&size=${size}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `n11 ürün listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.content)
      ? res.data.content
      : Array.isArray(res.data?.products)
        ? res.data.products
        : Array.isArray(res.data)
          ? (res.data as unknown[])
          : [];

    const products: RemoteStoreProduct[] = rawList.map((entry) => {
      const item = (entry ?? {}) as Record<string, unknown>;
      return {
        externalProductId: item.n11ProductId != null ? String(item.n11ProductId) : item.id != null ? String(item.id) : undefined,
        stockCode: typeof item.stockCode === 'string' ? item.stockCode : undefined,
        barcode: typeof item.barcode === 'string' ? item.barcode : undefined,
        title: typeof item.title === 'string' ? item.title : typeof item.productName === 'string' ? item.productName : '(İsimsiz Ürün)',
        salePrice: typeof item.salePrice === 'number' ? item.salePrice : Number(item.salePrice) || undefined,
        listPrice: typeof item.listPrice === 'number' ? item.listPrice : Number(item.listPrice) || undefined,
        quantity: typeof item.quantity === 'number' ? item.quantity : Number(item.quantity ?? item.stockQuantity) || 0,
        status: typeof item.status === 'string' ? item.status : typeof item.productStatus === 'string' ? item.productStatus : undefined,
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
    const query = new URLSearchParams();
    query.set('page', String(Math.max(0, params.page ?? 0)));
    query.set('size', String(Math.min(Math.max(params.size ?? 20, 1), 100)));
    if (params.status) query.set('status', params.status);
    if (params.updatedAfter) query.set('startDate', String(params.updatedAfter.getTime()));

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'GET',
      `/rest/delivery/v1/shipmentPackages?${query.toString()}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `n11 sipariş listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const rawList = Array.isArray(res.data?.content) ? res.data.content : [];
    const orders: NormalizedOrder[] = rawList.map((entry) => {
      const pkg = (entry ?? {}) as Record<string, unknown>;
      const rawLines = Array.isArray(pkg.lines) ? pkg.lines : Array.isArray(pkg.orderItems) ? pkg.orderItems : [];
      return {
        externalOrderId: String(pkg.orderNumber ?? pkg.id ?? ''),
        externalOrderNumber: pkg.orderNumber != null ? String(pkg.orderNumber) : undefined,
        externalPackageId: pkg.id != null ? String(pkg.id) : undefined,
        status: String(pkg.shipmentPackageStatus ?? pkg.status ?? 'UNKNOWN'),
        totalAmount: typeof pkg.totalAmount === 'number' ? pkg.totalAmount : Number(pkg.totalAmount) || undefined,
        orderedAt: typeof pkg.orderDate === 'number' ? new Date(pkg.orderDate) : undefined,
        cargoDeadlineAt: typeof pkg.agreedDeliveryDate === 'number' ? new Date(pkg.agreedDeliveryDate) : undefined,
        items: rawLines.map((line) => {
          const l = (line ?? {}) as Record<string, unknown>;
          return {
            externalLineId: l.orderLineId != null ? String(l.orderLineId) : l.id != null ? String(l.id) : undefined,
            stockCode: typeof l.stockCode === 'string' ? l.stockCode : undefined,
            barcode: typeof l.barcode === 'string' ? l.barcode : undefined,
            productName: typeof l.productName === 'string' ? l.productName : undefined,
            quantity: Number(l.quantity) || 1,
            unitPrice: Number(l.price ?? l.dueAmount) || undefined,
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
    if (items.length > 1000) {
      throw new BadRequestException('n11 tek istekte en fazla 1000 SKU kabul eder.');
    }

    const creds = await this.loadCredentials(accountId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'N11_STOCK_UPDATE',
      priority: 1,
      idempotencyKey,
      payloadSummary: { count: items.length, skus: items.slice(0, 10).map((i) => i.externalSku) },
    });

    const skus = items.map((item) => ({
      stockCode: item.externalSku,
      quantity: Math.max(0, Math.floor(item.quantity)),
    }));

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      '/ms/product/tasks/price-stock-update',
      {
        integrator: creds.integrator || 'TechCityERP',
        skus,
      },
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return {
        syncJobId: job.id,
        externalBatchId: '',
        submittedCount: items.length,
        status: 'FAILED',
      };
    }

    const taskId = String(res.data?.id ?? res.data?.taskId ?? '');
    await this.outbox.markSubmitted(job.id, taskId);
    return {
      syncJobId: job.id,
      externalBatchId: taskId,
      submittedCount: items.length,
      status: 'SUBMITTED',
    };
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
    if (items.length > 1000) {
      throw new BadRequestException('n11 tek istekte en fazla 1000 SKU kabul eder.');
    }

    for (const item of items) {
      if (item.salePrice <= 0) {
        throw new BadRequestException(`Geçersiz satış fiyatı (${item.externalSku}): ${item.salePrice}`);
      }
      const listPrice = item.listPrice ?? item.salePrice;
      if (listPrice < item.salePrice) {
        throw new BadRequestException(
          `n11 kuralı: listPrice (${listPrice}) salePrice (${item.salePrice}) değerinden küçük olamaz (${item.externalSku}).`,
        );
      }
    }

    const creds = await this.loadCredentials(accountId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'N11_PRICE_UPDATE',
      priority: 5,
      idempotencyKey,
      payloadSummary: { count: items.length, skus: items.slice(0, 10).map((i) => i.externalSku) },
    });

    const skus = items.map((item) => {
      const sale = Number(item.salePrice.toFixed(2));
      const list = Number((item.listPrice ?? item.salePrice).toFixed(2));
      return {
        stockCode: item.externalSku,
        listPrice: list.toFixed(2),
        salePrice: sale.toFixed(2),
        currencyType: 'TL',
      };
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      '/ms/product/tasks/price-stock-update',
      {
        integrator: creds.integrator || 'TechCityERP',
        skus,
      },
      job.id,
    );

    if (!res.ok) {
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, res.errorMessage || `HTTP ${res.status}`, { nonRetryable });
      return {
        syncJobId: job.id,
        externalBatchId: '',
        submittedCount: items.length,
        status: 'FAILED',
      };
    }

    const taskId = String(res.data?.id ?? res.data?.taskId ?? '');
    await this.outbox.markSubmitted(job.id, taskId);
    return {
      syncJobId: job.id,
      externalBatchId: taskId,
      submittedCount: items.length,
      status: 'SUBMITTED',
    };
  }

  async getBatchStatus(accountId: string, externalBatchId: string) {
    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      '/ms/product/task-details/page-query',
      {
        taskId: Number(externalBatchId) || externalBatchId,
        pageable: { page: 0, size: 100 },
      },
    );

    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 görev detayı sorgulanamadı.');
    }

    const rawStatus = String(res.data?.status ?? 'IN_PROGRESS').toUpperCase();
    const mappedStatus: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' =
      rawStatus.includes('FAIL') || rawStatus.includes('ERROR')
        ? 'FAILED'
        : rawStatus.includes('COMPLET') || rawStatus.includes('DONE') || rawStatus.includes('PROCESSED')
          ? 'COMPLETED'
          : 'IN_PROGRESS';

    const skus = Array.isArray(res.data?.skus) ? res.data.skus : Array.isArray(res.data?.content) ? res.data.content : [];
    const itemResults = skus.map((s) => {
      const item = (s ?? {}) as Record<string, unknown>;
      const reasons = Array.isArray(item.reasons) ? item.reasons.join('; ') : undefined;
      return {
        barcode: String(item.stockCode ?? item.barcode ?? ''),
        success: String(item.status ?? '').toUpperCase() !== 'FAIL' && !reasons,
        errorMessage: reasons,
      };
    });

    return { status: mappedStatus, itemResults };
  }

  async getCategories(accountId: string): Promise<ExternalCategoryNode[]> {
    const res = await this.requestJson<Record<string, unknown>>(accountId, 'GET', '/cdn/categories');
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 kategori ağacı alınamadı.');
    }
    const rawCats = Array.isArray(res.data?.categories)
      ? res.data.categories
      : Array.isArray(res.data)
        ? (res.data as unknown[])
        : [];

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
      `/cdn/category/${encodeURIComponent(externalCategoryId)}/attribute`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 kategori özellikleri alınamadı.');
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
            return { id: String(vo.id ?? ''), name: String(vo.value ?? vo.name ?? '') };
          })
        : undefined;
      return {
        externalAttributeId: String(a.attributeId ?? a.id ?? ''),
        name: String(a.attributeName ?? a.name ?? ''),
        isRequired: Boolean(a.isMandatory ?? a.mandatory ?? false),
        allowCustomValue: Boolean(a.isCustomValue ?? false),
        values: vals,
      };
    });
  }

  async createProductsBatch(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (products.length === 0) {
      throw new BadRequestException('Ürün oluşturma listesi boş olamaz.');
    }
    if (products.length > 1000) {
      throw new BadRequestException('n11 tek istekte en fazla 1000 ürün kabul eder.');
    }

    const creds = await this.loadCredentials(accountId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'N11_PRODUCT_CREATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: { count: products.length, skus: products.slice(0, 10).map((p) => p.externalSku) },
    });

    const skus = products.map((p) => {
      const list = Number((p.listPrice ?? p.salePrice).toFixed(2));
      const sale = Number(p.salePrice.toFixed(2));
      return {
        title: p.title,
        description: p.description || p.title,
        categoryId: Number(p.externalCategoryId) || p.externalCategoryId,
        currencyType: 'TL',
        productMainId: p.productMainId || p.externalSku,
        stockCode: p.externalSku,
        barcode: p.barcode,
        preparingDay: p.preparingDay ?? 3,
        shipmentTemplate: p.shipmentTemplate || '1',
        quantity: Math.max(0, Math.floor(p.quantity)),
        listPrice: Math.max(sale, list),
        salePrice: sale,
        vatRate: p.vatRate ?? 20,
        images: p.images.map((url, idx) => ({ url, order: idx + 1 })),
        attributes: p.attributes.map((a) => ({
          id: Number(a.attributeId) || a.attributeId,
          value: a.customValue ?? a.valueId ?? '',
        })),
      };
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      '/ms/product/tasks/product-create',
      {
        payload: {
          integrator: creds.integrator || 'TechCityERP',
          skus,
        },
      },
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
      };
    }

    const taskId = String(res.data?.id ?? res.data?.taskId ?? '');
    await this.outbox.markSubmitted(job.id, taskId);
    return {
      syncJobId: job.id,
      externalBatchId: taskId,
      submittedCount: products.length,
      status: 'SUBMITTED',
    };
  }

  private async loadCredentials(accountId: string): Promise<N11Credentials> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    const creds = this.cryptoSvc.decrypt<N11Credentials>(account.credentialsEncrypted);
    if (!creds.appKey || !creds.appSecret) {
      throw new BadRequestException('n11 hesabı için appKey/appSecret eksik.');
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
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      appKey: creds.appKey,
      appSecret: creds.appSecret,
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const startedAt = Date.now();
    let httpStatus: number | undefined;
    let parsedBody: unknown;
    let errorCategory: string | undefined;

    try {
      const response = await fetch(url, {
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
        channel: MarketplaceChannel.N11,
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
        const msg = extractErrorMessage(parsedBody) || `HTTP ${httpStatus}`;
        return { ok: false, status: httpStatus, data: parsedBody as T, errorMessage: msg };
      }

      return { ok: true, status: httpStatus, data: parsedBody as T };
    } catch (err) {
      errorCategory = 'NETWORK';
      const errorMessage = err instanceof Error ? err.message : 'Bilinmeyen ağ hatası';
      await this.safeLog({
        accountId,
        syncJobId,
        correlationId,
        channel: MarketplaceChannel.N11,
        method,
        endpoint: path,
        httpStatus,
        requestHeaders: headers,
        requestBody: body,
        responseBody: { error: errorMessage },
        latencyMs: Date.now() - startedAt,
        errorCategory,
      });
      return { ok: false, status: httpStatus, errorMessage };
    }
  }

  private async safeLog(input: Parameters<MarketplaceLogService['record']>[0]): Promise<void> {
    try {
      await this.logSvc.record(input);
    } catch {
      // Loglama hatası ana pazaryeri çağrısını bozmaz.
    }
  }
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.message === 'string' && obj.message.trim()) return obj.message;
  if (typeof obj.error === 'string' && obj.error.trim()) return obj.error;
  if (Array.isArray(obj.reasons) && obj.reasons.length > 0) return obj.reasons.join('; ');
  return undefined;
}
