import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  BatchSubmissionResult,
  ContentUpdatePayload,
  CancelLinesPayload,
  ExternalAttributeDef,
  ExternalCategoryNode,
  ExternalProductStatus,
  ICatalogAdapter,
  IInventoryPriceAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  IReturnAdapter,
  MarketplaceCapabilities,
  NormalizedCatalogPayload,
  NormalizedOrder,
  NormalizedReturn,
  PackageStatusPayload,
  ProductStatusQuery,
  RemoteStoreProduct,
} from '../../interfaces/marketplace.interfaces';

type N11SoapService = 'returnService' | 'claimCancelService';

/** n11 SOAP tarihleri "dd/MM/yyyy" (Türkiye saati) formatındadır. */
function formatN11Date(d: Date): string {
  const tr = new Date(d.getTime() + 3 * 60 * 60 * 1000).toISOString();
  return `${tr.slice(8, 10)}/${tr.slice(5, 7)}/${tr.slice(0, 4)}`;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Namespace önekinden bağımsız ilk etiket değeri (ör. <ns3:status> veya <status>). */
function xmlValue(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${tag}>([\\s\\S]*?)</(?:\\w+:)?${tag}>`));
  return m ? xmlUnescape(m[1].trim()) : undefined;
}

function xmlBlocks(xml: string, tag: string): string[] {
  return Array.from(xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g'))).map(
    (m) => m[1],
  );
}
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';

export interface N11Credentials {
  appKey: string;
  appSecret: string;
  integrator?: string;
}

@Injectable()
export class N11Adapter
  implements IMarketplaceCoreAdapter, IInventoryPriceAdapter, IOrderAdapter, IReturnAdapter, ICatalogAdapter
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
      supportsReturnsApi: true,
      supportsCatalogOfferMatch: false,
      supportsProductCreation: true,
    };
  }

  /**
   * n11 UpdateOrder servisi şu an yalnızca Picking (sipariş kalemi onayı) destekler; yalnızca Created
   * statüsündeki kalemler onaylanabilir. Fatura statüsü n11'de ayrı bir bildirim değildir.
   */
  async updatePackageStatus(accountId: string, payload: PackageStatusPayload): Promise<void> {
    if (payload.status !== 'PICKING') return;
    const res = await this.requestJson<Record<string, unknown>>(accountId, 'PUT', '/rest/order/v1/update', {
      lines: payload.lines.map((l) => ({ lineId: Number(l.externalLineId) })),
      status: 'Picking',
    });
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 sipariş kalemi onayı (Picking) gönderilemedi.');
    }
    const content = Array.isArray(res.data?.content) ? res.data.content : [];
    const failed = content
      .map((c) => (c ?? {}) as Record<string, unknown>)
      .filter((c) => String(c.status ?? '').toUpperCase() !== 'SUCCESS');
    if (failed.length > 0) {
      throw new BadRequestException(
        `n11 sipariş kalemi onayı kısmen başarısız: ${failed.map((f) => `${f.lineId}: ${f.reasons ?? f.status}`).join(' | ')}`,
      );
    }
  }

  /** ClaimCancelPartial: yalnızca Onaylandı / Geciken Kargolama statüsündeki kalemler, kalem ve adet bazında. */
  async cancelOrderLines(accountId: string, payload: CancelLinesPayload): Promise<void> {
    const reasonTypeId = await this.resolveCancelReasonId(accountId, payload.reasonCode);
    const errors: string[] = [];
    for (const line of payload.lines) {
      const res = await this.soapRequest(
        accountId,
        'claimCancelService',
        'ClaimCancelPartial',
        `<orderItemId>${xmlEscape(line.externalLineId)}</orderItemId>` +
          `<cancelQuantity>${Math.max(1, Math.floor(line.quantity))}</cancelQuantity>` +
          `<cancelReasonTypeId>${reasonTypeId}</cancelReasonTypeId>` +
          `<cancelReasonDescription>${xmlEscape(payload.note?.trim() || 'Tedarik edilemedi')}</cancelReasonDescription>`,
      );
      if (!res.ok) errors.push(`${line.externalLineId}: ${res.errorMessage}`);
    }
    if (errors.length > 0) {
      throw new BadRequestException(`n11 parçalı iptal başarısız: ${errors.join(' | ')}`);
    }
  }

  async fetchReturns(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ returns: NormalizedReturn[]; nextCursor?: string }> {
    const currentPage = Math.max(0, Number(params.cursor) || 0);
    const res = await this.soapRequest(
      accountId,
      'returnService',
      'ClaimReturnList',
      '<searchData><status>ALL</status>' +
        `<period><startDate>${formatN11Date(params.updatedAfter)}</startDate>` +
        `<endDate>${formatN11Date(new Date())}</endDate></period></searchData>` +
        `<pagingData><currentPage>${currentPage}</currentPage></pagingData>`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 iade talepleri alınamadı.');
    }

    // n11 iade talebi tek kalemlidir; onay/ret claimReturnId ile yapılır.
    const returns: NormalizedReturn[] = xmlBlocks(res.xml, 'claimReturn').map((block) => {
      const reasonType = xmlValue(block, 'returnReasonType');
      const reasonDesc = xmlValue(block, 'returnReasonDescription');
      return {
        externalClaimId: xmlValue(block, 'claimReturnId') ?? '',
        externalOrderId: xmlValue(block, 'orderNumber'),
        status: xmlValue(block, 'status') ?? 'REQUESTED',
        reason: [reasonType, reasonDesc].filter(Boolean).join(' — ') || undefined,
        items: [
          {
            externalClaimItemId: xmlValue(block, 'claimReturnId'),
            productName: xmlValue(block, 'productName'),
            quantity: Number(xmlValue(block, 'quantity')) || 1,
          },
        ],
        raw: { xml: block },
      };
    });

    const pageCount = Number(xmlValue(xmlBlocks(res.xml, 'pagingData')[0] ?? '', 'pageCount')) || 1;
    return { returns, nextCursor: currentPage + 1 < pageCount ? String(currentPage + 1) : undefined };
  }

  async approveReturn(accountId: string, externalClaimId: string): Promise<void> {
    // Doküman örneğinde <claimCancelId> geçiyor; WSDL (ClaimReturnApproveRequest) claimReturnId bekliyor.
    const res = await this.soapRequest(
      accountId,
      'returnService',
      'ClaimReturnApprove',
      `<claimReturnId>${xmlEscape(externalClaimId)}</claimReturnId>`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 iade onayı gönderilemedi.');
    }
  }

  async rejectReturn(
    accountId: string,
    externalClaimId: string,
    _itemIds: string[],
    reasonCode: string,
    note?: string,
  ): Promise<void> {
    const denyReasonId = Number(reasonCode);
    if (!Number.isInteger(denyReasonId)) {
      throw new BadRequestException('n11 iade reddi için sayısal ret sebebi ID’si (ClaimReturnDenyReasonTypes) zorunludur.');
    }
    if (!note?.trim()) {
      throw new BadRequestException('n11 iade reddi için ret açıklaması (not) zorunludur.');
    }
    const res = await this.soapRequest(
      accountId,
      'returnService',
      'ClaimReturnDeny',
      `<claimReturnId>${xmlEscape(externalClaimId)}</claimReturnId>` +
        `<denyReasonId>${denyReasonId}</denyReasonId>` +
        `<denyReasonNote>${xmlEscape(note.trim())}</denyReasonNote>`,
    );
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 iade reddi gönderilemedi.');
    }
  }

  /** product-query stockCode başına tek değer alır; ürün onay ve satış durumunu döner. */
  async getProductStatus(accountId: string, items: ProductStatusQuery[]): Promise<ExternalProductStatus[]> {
    const results: ExternalProductStatus[] = [];
    for (const item of items) {
      const stockCode = item.externalSku?.trim();
      if (!stockCode) {
        results.push({ barcode: item.barcode, status: 'UNKNOWN', reason: 'n11 durum sorgusu için satıcı stok kodu yok' });
        continue;
      }
      const res = await this.requestJson<Record<string, unknown>>(
        accountId,
        'GET',
        `/ms/product-query?stockCode=${encodeURIComponent(stockCode)}`,
      );
      if (!res.ok) {
        results.push({ barcode: item.barcode, status: 'UNKNOWN', reason: res.errorMessage || 'n11 durum sorgusu başarısız' });
        continue;
      }
      const content = Array.isArray(res.data?.content) ? res.data.content : [];
      const product = (content[0] ?? null) as Record<string, unknown> | null;
      if (!product) {
        results.push({ barcode: item.barcode, status: 'UNKNOWN', reason: 'n11 satıcı ürünlerinde henüz görünmüyor' });
        continue;
      }
      const productStatus = String(product.status ?? product.productStatus ?? '');
      const saleStatus = String(product.saleStatus ?? '');
      if (productStatus === 'Active') {
        results.push(
          saleStatus === 'On_Sale'
            ? { barcode: item.barcode, status: 'APPROVED' }
            : { barcode: item.barcode, status: 'PAUSED', reason: 'Onaylı — Stokta Yok' },
        );
      } else if (productStatus === 'CatalogRejected' || productStatus === 'Prohibited') {
        const rejectInfo = product.rejectInfo;
        results.push({
          barcode: item.barcode,
          status: 'REJECTED',
          reason:
            (typeof rejectInfo === 'string' && rejectInfo) ||
            (rejectInfo ? JSON.stringify(rejectInfo) : productStatus === 'Prohibited' ? 'Yasaklı ürün' : 'Katalogdan reddedildi'),
        });
      } else if (productStatus === 'Unlisted') {
        results.push({ barcode: item.barcode, status: 'PAUSED', reason: 'Limit dışı (Unlisted)' });
      } else {
        results.push({ barcode: item.barcode, status: 'PENDING', reason: `n11 onay sürecinde (${productStatus || 'bilinmiyor'})` });
      }
    }
    return results;
  }

  private async resolveCancelReasonId(accountId: string, reasonCode?: string): Promise<number> {
    if (reasonCode) {
      const id = Number(reasonCode);
      if (!Number.isInteger(id)) {
        throw new BadRequestException('n11 iptal sebebi sayısal olmalıdır (ClaimCancelPartialReasonType).');
      }
      return id;
    }
    const res = await this.soapRequest(accountId, 'claimCancelService', 'ClaimCancelPartialReasonType', '');
    if (!res.ok) {
      throw new BadRequestException(res.errorMessage || 'n11 iptal sebepleri alınamadı.');
    }
    const reasons = xmlBlocks(res.xml, 'cancelReasonTypeData').map((b) => ({
      id: Number(xmlValue(b, 'id')),
      value: xmlValue(b, 'value') ?? '',
    }));
    const stockReason = reasons.find((r) => /stok/i.test(r.value) && Number.isInteger(r.id));
    if (!stockReason) {
      throw new BadRequestException(
        `n11 iptal sebebi seçilmeli. Mevcut sebepler: ${reasons.map((r) => `${r.id}=${r.value}`).join(', ') || 'yok'}`,
      );
    }
    return stockReason.id;
  }

  /** n11 iade/iptal servisleri SOAP'tır; auth bilgisi istek gövdesinde gönderilir ve loglarda maskelenir. */
  private async soapRequest(
    accountId: string,
    service: N11SoapService,
    operation: string,
    innerXml: string,
  ): Promise<{ ok: boolean; status?: number; xml: string; errorMessage?: string }> {
    const creds = await this.loadCredentials(accountId);
    const correlationId = crypto.randomUUID();
    const buildEnvelope = (key: string, secret: string) =>
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sch="http://www.n11.com/ws/schemas">' +
      `<soapenv:Header/><soapenv:Body><sch:${operation}Request>` +
      `<auth><appKey>${xmlEscape(key)}</appKey><appSecret>${xmlEscape(secret)}</appSecret></auth>` +
      `${innerXml}</sch:${operation}Request></soapenv:Body></soapenv:Envelope>`;
    const endpoint = `/ws/${service}/`;
    const headers = { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""', Accept: 'text/xml' };
    const startedAt = Date.now();
    let httpStatus: number | undefined;

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers,
        body: buildEnvelope(creds.appKey, creds.appSecret),
        signal: AbortSignal.timeout(15_000),
      });
      httpStatus = response.status;
      const xml = await response.text();
      const resultBlock = xmlBlocks(xml, 'result')[0] ?? '';
      const resultStatus = xmlValue(resultBlock, 'status');
      const ok = response.ok && resultStatus === 'success';
      const errorMessage = ok
        ? undefined
        : xmlValue(resultBlock, 'errorMessage') || xmlValue(xml, 'faultstring') || `HTTP ${httpStatus}`;

      await this.safeLog({
        accountId,
        correlationId,
        channel: MarketplaceChannel.N11,
        method: 'POST',
        endpoint: `${endpoint}${operation}`,
        httpStatus,
        requestHeaders: headers,
        requestBody: buildEnvelope('***', '***'),
        responseBody: { xml: xml.slice(0, 4000) },
        latencyMs: Date.now() - startedAt,
        errorCategory: ok ? undefined : httpStatus && httpStatus >= 500 ? 'UPSTREAM_5XX' : 'VALIDATION_4XX',
      });
      return { ok, status: httpStatus, xml, errorMessage };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'n11 SOAP ağ hatası';
      await this.safeLog({
        accountId,
        correlationId,
        channel: MarketplaceChannel.N11,
        method: 'POST',
        endpoint: `${endpoint}${operation}`,
        httpStatus,
        requestHeaders: headers,
        requestBody: buildEnvelope('***', '***'),
        responseBody: { error: errorMessage },
        latencyMs: Date.now() - startedAt,
        errorCategory: 'NETWORK',
      });
      return { ok: false, status: httpStatus, xml: '', errorMessage };
    }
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

  /**
   * n11 Ürün Bilgisi Güncelleme (`POST /ms/product/tasks/product-update`): içerik olarak yalnızca açıklama güncellenebilir;
   * başlık, görseller ve marka/renk gibi temel özellikler yalnızca n11 tarafından değiştirilir.
   */
  async updateProductsBatch(
    accountId: string,
    products: ContentUpdatePayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    const skus = products
      .filter((p) => p.externalSku?.trim() && p.description?.trim())
      .map((p) => ({ stockCode: p.externalSku.trim(), description: p.description!.trim() }));
    if (skus.length === 0) {
      throw new BadRequestException(
        'n11 yalnızca ürün açıklamasını güncelleyebilir (başlık ve görseller n11 tarafından yönetilir); gönderilecek açıklama yok.',
      );
    }
    const creds = await this.loadCredentials(accountId);
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'N11_PRODUCT_UPDATE',
      priority: 10,
      idempotencyKey,
      payloadSummary: { count: skus.length, skus: skus.slice(0, 10).map((i) => i.stockCode) },
    });

    const res = await this.requestJson<Record<string, unknown>>(
      accountId,
      'POST',
      '/ms/product/tasks/product-update',
      { payload: { integrator: creds.integrator || 'TechCityERP', skus } },
      job.id,
    );

    const reasons = Array.isArray(res.data?.reasons) ? (res.data.reasons as unknown[]).map(String).join(' | ') : '';
    if (!res.ok || String(res.data?.status ?? '').toUpperCase() === 'REJECT') {
      const message = reasons || res.errorMessage || `HTTP ${res.status}`;
      const nonRetryable = res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429;
      await this.outbox.recordFailure(job.id, message, { nonRetryable: nonRetryable || Boolean(reasons) });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: skus.length, status: 'FAILED', errorMessage: message };
    }

    const taskId = String(res.data?.id ?? res.data?.taskId ?? '');
    await this.outbox.markSubmitted(job.id, taskId);
    return { syncJobId: job.id, externalBatchId: taskId, submittedCount: skus.length, status: 'SUBMITTED' };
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
    method: 'GET' | 'POST' | 'PUT',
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
