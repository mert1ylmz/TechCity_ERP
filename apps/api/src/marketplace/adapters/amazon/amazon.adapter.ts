import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  BatchSubmissionResult,
  ExternalAttributeDef,
  ExternalCatalogMatch,
  ExternalCategoryNode,
  ExternalProductStatus,
  IInventoryPriceAdapter,
  ICatalogAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  MarketplaceCapabilities,
  NormalizedOfferPayload,
  NormalizedOrder,
  ProductStatusQuery,
} from '../../interfaces/marketplace.interfaces';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';

const AMAZON_ASIN_PATTERN = /^B0[A-Z0-9]{8}$/i;
const AMAZON_CALL_GAP_MS = 220; // putListingsItem / patchListingsItem: saniyede 5 istek

export interface AmazonCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  marketplaceId?: string;
  endpoint?: string;
  /** Satıcı kimliği (Seller Central → Hesap Bilgileri → "Satıcı Jetonu"/Merchant Token); Listings API yolunda zorunludur. */
  sellerId?: string;
  /** Teklif durumu (condition_type); varsayılan new_new. Örn. used_like_new, refurbished_refurbished. */
  condition?: string;
}

@Injectable()
export class AmazonAdapter
  implements IMarketplaceCoreAdapter, IOrderAdapter, ICatalogAdapter, Partial<IInventoryPriceAdapter>
{
  readonly channel = MarketplaceChannel.AMAZON;
  private readonly lwaUrl = 'https://api.amazon.com/auth/o2/token';
  private readonly defaultEndpoint = 'https://sellingpartnerapi-eu.amazon.com';
  private readonly defaultMarketplaceId = 'A33AVAJ2PDY3EV'; // Amazon.com.tr
  private readonly tokenCache = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CredentialCryptoService,
    private readonly logSvc: MarketplaceLogService,
    private readonly outbox: MarketplaceOutboxService,
  ) {}

  getCapabilities(): MarketplaceCapabilities {
    return {
      supportsWebhooks: false,
      supportsBatchStockPrice: false,
      supportsInvoiceLink: false,
      supportsShippingLabel: false,
      supportsReturnsApi: false,
      supportsCatalogOfferMatch: true,
      supportsProductCreation: false,
    };
  }

  async validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }> {
    const creds = await this.loadCredentials(accountId);
    const tokenRes = await this.getLwaAccessToken(accountId, creds);
    if (!tokenRes.ok || !tokenRes.token) {
      return {
        ok: false,
        message: tokenRes.errorMessage || 'Amazon LWA erişim tokenı alınamadı.',
      };
    }

    const endpoint = (creds.endpoint || this.defaultEndpoint).replace(/\/+$/, '');
    const res = await this.spRequestJson<Record<string, unknown>>(
      accountId,
      creds,
      tokenRes.token,
      'GET',
      `${endpoint}/sellers/v1/marketplaceParticipations`,
    );

    if (res.ok) {
      const payload = Array.isArray(res.data?.payload) ? res.data.payload : [];
      return {
        ok: true,
        message: `Amazon SP-API bağlantısı doğrulandı (aktif pazaryeri katılımı: ${payload.length}).`,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `Amazon SP-API yetkilendirme reddedildi (HTTP ${res.status} Unauthorized). Seller Central SP-API uygulama rollerini ve Refresh Token yetkilerini kontrol edin.`,
      };
    }

    return {
      ok: false,
      message: res.errorMessage || `Amazon SP-API bağlantı hatası (HTTP ${res.status ?? 'NETWORK'})`,
    };
  }

  async fetchOrders(
    accountId: string,
    params: { updatedAfter?: Date; page?: number; size?: number; status?: string },
  ): Promise<{ orders: NormalizedOrder[]; totalCount?: number }> {
    const creds = await this.loadCredentials(accountId);
    const tokenRes = await this.getLwaAccessToken(accountId, creds);
    if (!tokenRes.ok || !tokenRes.token) {
      throw new BadRequestException(tokenRes.errorMessage || 'Amazon LWA token alınamadı.');
    }

    const endpoint = (creds.endpoint || this.defaultEndpoint).replace(/\/+$/, '');
    const mpId = creds.marketplaceId || this.defaultMarketplaceId;
    const createdAfter = (params.updatedAfter ?? new Date(Date.now() - 14 * 86400_000)).toISOString();
    const query = new URLSearchParams({
      MarketplaceIds: mpId,
      CreatedAfter: createdAfter,
      MaxResultsPerPage: String(Math.min(Math.max(params.size ?? 20, 1), 100)),
    });

    const res = await this.spRequestJson<Record<string, unknown>>(
      accountId,
      creds,
      tokenRes.token,
      'GET',
      `${endpoint}/orders/v0/orders?${query.toString()}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `Amazon sipariş listesi alınamadı (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const payloadObj = (res.data?.payload ?? {}) as Record<string, unknown>;
    const rawOrders = Array.isArray(payloadObj.Orders) ? payloadObj.Orders : [];

    const orders: NormalizedOrder[] = rawOrders.map((entry) => {
      const o = (entry ?? {}) as Record<string, unknown>;
      const totalObj = (o.OrderTotal ?? {}) as Record<string, unknown>;
      return {
        externalOrderId: String(o.AmazonOrderId ?? ''),
        externalOrderNumber: o.AmazonOrderId != null ? String(o.AmazonOrderId) : undefined,
        status: String(o.OrderStatus ?? 'UNKNOWN'),
        totalAmount: totalObj.Amount != null ? Number(totalObj.Amount) || undefined : undefined,
        orderedAt: typeof o.PurchaseDate === 'string' ? new Date(o.PurchaseDate) : undefined,
        items: [],
        raw: o,
      };
    });

    return { orders, totalCount: orders.length };
  }

  async searchCatalogByBarcode(accountId: string, barcode: string): Promise<ExternalCatalogMatch[]> {
    const clean = barcode.trim();
    if (!clean) return [];
    const creds = await this.loadCredentials(accountId);
    const tokenRes = await this.getLwaAccessToken(accountId, creds);
    if (!tokenRes.ok || !tokenRes.token) {
      throw new BadRequestException(tokenRes.errorMessage || 'Amazon LWA token alınamadı.');
    }

    const endpoint = (creds.endpoint || this.defaultEndpoint).replace(/\/+$/, '');
    const mpId = creds.marketplaceId || this.defaultMarketplaceId;
    const query = new URLSearchParams({
      marketplaceIds: mpId,
      identifiers: clean,
      identifiersType: 'EAN',
      includedData: 'summaries,images',
    });

    const res = await this.spRequestJson<Record<string, unknown>>(
      accountId,
      creds,
      tokenRes.token,
      'GET',
      `${endpoint}/catalog/2022-04-01/items?${query.toString()}`,
    );

    if (!res.ok) {
      throw new BadRequestException(
        res.errorMessage || `Amazon katalog araması başarısız (HTTP ${res.status ?? 'NETWORK'}).`,
      );
    }

    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    return items.map((entry) => {
      const it = (entry ?? {}) as Record<string, unknown>;
      const summaries = Array.isArray(it.summaries) ? it.summaries : [];
      const sum = (summaries[0] ?? {}) as Record<string, unknown>;
      const imageGroups = Array.isArray(it.images) ? it.images : [];
      const firstGroup = (imageGroups[0] ?? {}) as Record<string, unknown>;
      const firstImgs = Array.isArray(firstGroup.images) ? firstGroup.images : [];
      const firstImg = (firstImgs[0] ?? {}) as Record<string, unknown>;
      return {
        externalProductId: String(it.asin ?? ''),
        barcode: clean,
        title: String(sum.itemName ?? it.asin ?? ''),
        brand: typeof sum.brand === 'string' ? sum.brand : undefined,
        imageUrl: typeof firstImg.link === 'string' ? firstImg.link : undefined,
      };
    });
  }

  async getCategories(): Promise<ExternalCategoryNode[]> {
    return [];
  }

  async getCategoryAttributes(): Promise<ExternalAttributeDef[]> {
    return [];
  }

  /** Listings Items API çağrısı: LWA tokenı, satıcı kimliği ve pazaryeri parametresiyle. */
  private async listingsCall<T>(
    accountId: string,
    method: 'GET' | 'PUT' | 'PATCH',
    sku: string,
    extraQuery: Record<string, string>,
    body?: unknown,
  ): Promise<{ ok: boolean; status?: number; data?: T; errorMessage?: string }> {
    const creds = await this.loadCredentials(accountId);
    if (!creds.sellerId?.trim()) {
      throw new BadRequestException(
        'Amazon hesabında satıcı kimliği (sellerId / Merchant Token) tanımlı değil; mağaza ayarlarından ekleyin.',
      );
    }
    const tokenRes = await this.getLwaAccessToken(accountId, creds);
    if (!tokenRes.ok || !tokenRes.token) {
      return { ok: false, errorMessage: tokenRes.errorMessage || 'Amazon LWA erişim tokenı alınamadı.' };
    }
    const endpoint = (creds.endpoint || this.defaultEndpoint).replace(/\/+$/, '');
    const marketplaceId = creds.marketplaceId || this.defaultMarketplaceId;
    const query = new URLSearchParams({ marketplaceIds: marketplaceId, issueLocale: 'tr_TR', ...extraQuery });
    return this.spRequestJson<T>(
      accountId,
      creds,
      tokenRes.token,
      method,
      `${endpoint}/listings/2021-08-01/items/${encodeURIComponent(creds.sellerId.trim())}/${encodeURIComponent(sku)}?${query.toString()}`,
      body,
    );
  }

  private issueMessages(data: unknown, onlyErrors = true): string[] {
    const issues = (data as { issues?: Array<Record<string, unknown>> } | undefined)?.issues;
    if (!Array.isArray(issues)) return [];
    return issues
      .filter((i) => !onlyErrors || String(i.severity ?? '').toUpperCase() === 'ERROR')
      .map((i) => `${i.code ?? ''}${i.message ? `: ${i.message}` : ''}`.trim())
      .filter(Boolean);
  }

  /**
   * Mevcut ASIN'e teklif bağlama (putListingsItem, requirements=LISTING_OFFER_ONLY): ASIN (merchant_suggested_asin),
   * durum (condition_type), fiyat ve stok gönderilir. Yanıt ACCEPTED ise teklif kuyruğa alınmıştır; yayında olduğu
   * `getProductStatus` ile doğrulanır.
   */
  async attachOfferToCatalog(
    accountId: string,
    offer: NormalizedOfferPayload,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    const asin = offer.externalProductId?.trim().toUpperCase();
    if (!asin || !AMAZON_ASIN_PATTERN.test(asin)) {
      throw new BadRequestException(
        `Amazon teklifi için geçerli bir ASIN gerekli (ürün: ${offer.barcode || offer.externalSku}). Ürün kartına ASIN ekleyin veya "Entegrasyon Kodu" alanına yazın.`,
      );
    }
    const creds = await this.loadCredentials(accountId);
    const marketplaceId = creds.marketplaceId || this.defaultMarketplaceId;
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType: 'AMAZON_OFFER_ATTACH',
      priority: 5,
      idempotencyKey,
      payloadSummary: { barcode: offer.barcode, sku: offer.externalSku, asin },
    });

    const res = await this.listingsCall<Record<string, unknown>>(
      accountId,
      'PUT',
      offer.externalSku,
      {},
      {
        productType: 'PRODUCT',
        requirements: 'LISTING_OFFER_ONLY',
        attributes: {
          condition_type: [{ value: creds.condition || 'new_new', marketplace_id: marketplaceId }],
          merchant_suggested_asin: [{ value: asin, marketplace_id: marketplaceId }],
          purchasable_offer: [
            {
              currency: 'TRY',
              marketplace_id: marketplaceId,
              our_price: [{ schedule: [{ value_with_tax: Number(offer.salePrice.toFixed(2)) }] }],
            },
          ],
          fulfillment_availability: [
            { fulfillment_channel_code: 'DEFAULT', quantity: Math.max(0, Math.floor(offer.quantity)) },
          ],
        },
      },
    );

    const accepted = res.ok && String(res.data?.status ?? '').toUpperCase() === 'ACCEPTED';
    if (!accepted) {
      const message =
        this.issueMessages(res.data).join(' | ') ||
        (res.ok ? 'Amazon teklifi kabul etmedi (INVALID).' : res.errorMessage) ||
        'Amazon teklifi gönderilemedi.';
      const nonRetryable = res.ok || (res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 429);
      await this.outbox.recordFailure(job.id, message, { nonRetryable });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: 1, status: 'FAILED', errorMessage: message };
    }

    // Listings API eşzamanlıdır; sonuç `getProductStatus` ile okunur, bu yüzden yoklanacak batch yoktur.
    await this.outbox.markCompleted(job.id, { submissionId: String(res.data?.submissionId ?? '') });
    return { syncJobId: job.id, externalBatchId: '', submittedCount: 1, status: 'SUBMITTED' };
  }

  private async patchListings(
    accountId: string,
    jobType: string,
    idempotencyKey: string,
    items: Array<{ sku: string; path: string; value: unknown }>,
  ): Promise<BatchSubmissionResult> {
    const { job } = await this.outbox.enqueue({
      accountId,
      jobType,
      priority: 1,
      idempotencyKey,
      payloadSummary: { count: items.length, skus: items.slice(0, 10).map((i) => i.sku) },
    });
    const errors: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (i > 0) await new Promise((r) => setTimeout(r, AMAZON_CALL_GAP_MS));
      const item = items[i];
      const res = await this.listingsCall<Record<string, unknown>>(accountId, 'PATCH', item.sku, {}, {
        productType: 'PRODUCT',
        patches: [{ op: 'replace', path: item.path, value: item.value }],
      });
      const accepted = res.ok && String(res.data?.status ?? '').toUpperCase() === 'ACCEPTED';
      if (!accepted) {
        errors.push(`${item.sku}: ${this.issueMessages(res.data).join(' | ') || res.errorMessage || 'INVALID'}`);
      }
    }
    if (errors.length === items.length) {
      const message = errors.join(' | ');
      await this.outbox.recordFailure(job.id, message, { nonRetryable: true });
      return { syncJobId: job.id, externalBatchId: '', submittedCount: items.length, status: 'FAILED', errorMessage: message };
    }
    await this.outbox.markCompleted(job.id, errors.length > 0 ? { errors } : undefined, errors.length > 0);
    return {
      syncJobId: job.id,
      externalBatchId: '',
      submittedCount: items.length,
      status: errors.length > 0 ? 'PARTIAL' : 'SUBMITTED',
      ...(errors.length > 0 ? { errorMessage: errors.join(' | ') } : {}),
    };
  }

  async pushStockBatch(
    accountId: string,
    items: Array<{ externalSku: string; barcode: string; quantity: number }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (items.length === 0) throw new BadRequestException('Stok güncelleme listesi boş olamaz.');
    return this.patchListings(
      accountId,
      'AMAZON_STOCK_UPDATE',
      idempotencyKey,
      items.map((i) => ({
        sku: i.externalSku,
        path: '/attributes/fulfillment_availability',
        value: [{ fulfillment_channel_code: 'DEFAULT', quantity: Math.max(0, Math.floor(i.quantity)) }],
      })),
    );
  }

  async pushPriceBatch(
    accountId: string,
    items: Array<{ externalSku: string; barcode: string; salePrice: number; listPrice?: number; currency: 'TRY' }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult> {
    if (items.length === 0) throw new BadRequestException('Fiyat güncelleme listesi boş olamaz.');
    const creds = await this.loadCredentials(accountId);
    const marketplaceId = creds.marketplaceId || this.defaultMarketplaceId;
    return this.patchListings(
      accountId,
      'AMAZON_PRICE_UPDATE',
      idempotencyKey,
      items.map((i) => ({
        sku: i.externalSku,
        path: '/attributes/purchasable_offer',
        value: [
          {
            currency: 'TRY',
            marketplace_id: marketplaceId,
            our_price: [{ schedule: [{ value_with_tax: Number(i.salePrice.toFixed(2)) }] }],
          },
        ],
      })),
    );
  }

  /** Teklifin yayın durumu (getListingsItem): BUYABLE = satışta, yalnızca DISCOVERABLE = kapalı/stoksuz, ERROR sorunları = red. */
  async getProductStatus(accountId: string, items: ProductStatusQuery[]): Promise<ExternalProductStatus[]> {
    const results: ExternalProductStatus[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const sku = item.externalSku?.trim() || item.barcode;
      if (i > 0) await new Promise((r) => setTimeout(r, AMAZON_CALL_GAP_MS));
      const res = await this.listingsCall<Record<string, unknown>>(accountId, 'GET', sku, {
        includedData: 'summaries,issues',
      });
      if (res.status === 404) {
        results.push({ barcode: item.barcode, status: 'UNKNOWN', reason: 'Amazon satıcı listesinde bu SKU görünmüyor' });
        continue;
      }
      if (!res.ok) {
        results.push({ barcode: item.barcode, status: 'UNKNOWN', reason: res.errorMessage || 'Amazon durum sorgusu başarısız' });
        continue;
      }
      const summaries = Array.isArray(res.data?.summaries) ? (res.data.summaries as Array<Record<string, unknown>>) : [];
      const statuses = summaries.flatMap((s) => (Array.isArray(s.status) ? (s.status as unknown[]).map(String) : []));
      const errors = this.issueMessages(res.data);
      if (statuses.includes('BUYABLE')) {
        results.push({ barcode: item.barcode, status: 'APPROVED' });
      } else if (errors.length > 0) {
        results.push({ barcode: item.barcode, status: 'REJECTED', reason: errors.join(' | ') });
      } else if (statuses.includes('DISCOVERABLE')) {
        results.push({ barcode: item.barcode, status: 'PAUSED', reason: 'Amazon\'da görünür ancak satın alınamıyor (stok 0 veya pasif)' });
      } else {
        results.push({ barcode: item.barcode, status: 'PENDING', reason: 'Amazon teklifi işleniyor' });
      }
    }
    return results;
  }

  private async loadCredentials(accountId: string): Promise<AmazonCredentials> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    const creds = this.cryptoSvc.decrypt<AmazonCredentials>(account.credentialsEncrypted);
    if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
      throw new BadRequestException(
        'Amazon hesabı için clientId, clientSecret ve refreshToken alanları zorunludur.',
      );
    }
    return creds;
  }

  private async getLwaAccessToken(
    accountId: string,
    creds: AmazonCredentials,
  ): Promise<{ ok: boolean; token?: string; errorMessage?: string }> {
    const cached = this.tokenCache.get(accountId);
    if (cached && Date.now() < cached.expiresAt - 60_000) {
      return { ok: true, token: cached.token };
    }

    const correlationId = crypto.randomUUID();
    const startedAt = Date.now();
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: creds.refreshToken.trim(),
      client_id: creds.clientId.trim(),
      client_secret: creds.clientSecret.trim(),
    });

    try {
      const response = await fetch(this.lwaUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = { rawText: text.slice(0, 500) };
      }

      await this.safeLog({
        accountId,
        correlationId,
        channel: MarketplaceChannel.AMAZON,
        method: 'POST',
        endpoint: '/auth/o2/token',
        httpStatus: response.status,
        requestHeaders: { 'Content-Type': 'application/x-www-form-urlencoded' },
        requestBody: { grant_type: 'refresh_token', client_id: creds.clientId, refresh_token: creds.refreshToken },
        responseBody: parsed,
        latencyMs: Date.now() - startedAt,
        errorCategory: response.ok ? undefined : 'AUTH',
      });

      if (!response.ok || typeof parsed.access_token !== 'string') {
        const desc = typeof parsed.error_description === 'string' ? parsed.error_description : typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.status}`;
        return {
          ok: false,
          errorMessage: `Amazon LWA token reddedildi (HTTP ${response.status}): ${desc}`,
        };
      }

      const ttl = (Number(parsed.expires_in) || 3600) * 1000;
      this.tokenCache.set(accountId, { token: parsed.access_token, expiresAt: Date.now() + ttl });
      return { ok: true, token: parsed.access_token };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'LWA bağlantı hatası';
      await this.safeLog({
        accountId,
        correlationId,
        channel: MarketplaceChannel.AMAZON,
        method: 'POST',
        endpoint: '/auth/o2/token',
        requestBody: { grant_type: 'refresh_token' },
        responseBody: { error: msg },
        latencyMs: Date.now() - startedAt,
        errorCategory: 'NETWORK',
      });
      return { ok: false, errorMessage: msg };
    }
  }

  private async spRequestJson<T>(
    accountId: string,
    _creds: AmazonCredentials,
    accessToken: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    url: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status?: number; data?: T; errorMessage?: string }> {
    const correlationId = crypto.randomUUID();
    const headers: Record<string, string> = {
      'x-amz-access-token': accessToken,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };
    const startedAt = Date.now();
    let httpStatus: number | undefined;
    let parsed: unknown;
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
        correlationId,
        channel: MarketplaceChannel.AMAZON,
        method,
        endpoint: url.replace(/^https?:\/\/[^/]+/, ''),
        httpStatus,
        requestHeaders: headers,
        requestBody: body,
        responseBody: parsed,
        latencyMs: Date.now() - startedAt,
        errorCategory,
      });

      if (!response.ok) {
        const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
        const errs = Array.isArray(obj.errors) ? (obj.errors[0] as Record<string, unknown> | undefined) : undefined;
        const msg =
          (errs && typeof errs.message === 'string' && errs.message) ||
          (typeof obj.message === 'string' && obj.message) ||
          `HTTP ${httpStatus}`;
        return { ok: false, status: httpStatus, data: parsed as T, errorMessage: msg };
      }

      return { ok: true, status: httpStatus, data: parsed as T };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Amazon SP-API ağ hatası';
      await this.safeLog({
        accountId,
        correlationId,
        channel: MarketplaceChannel.AMAZON,
        method,
        endpoint: url.replace(/^https?:\/\/[^/]+/, ''),
        httpStatus,
        requestHeaders: headers,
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
