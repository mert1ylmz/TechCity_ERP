import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import {
  ExternalAttributeDef,
  ExternalCatalogMatch,
  ExternalCategoryNode,
  ICatalogAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  MarketplaceCapabilities,
  NormalizedOrder,
} from '../../interfaces/marketplace.interfaces';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';

export interface AmazonCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  marketplaceId?: string;
  endpoint?: string;
}

@Injectable()
export class AmazonAdapter
  implements IMarketplaceCoreAdapter, IOrderAdapter, ICatalogAdapter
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
    method: 'GET' | 'POST',
    url: string,
  ): Promise<{ ok: boolean; status?: number; data?: T; errorMessage?: string }> {
    const correlationId = crypto.randomUUID();
    const headers: Record<string, string> = {
      'x-amz-access-token': accessToken,
      Accept: 'application/json',
    };
    const startedAt = Date.now();
    let httpStatus: number | undefined;
    let parsed: unknown;
    let errorCategory: string | undefined;

    try {
      const response = await fetch(url, {
        method,
        headers,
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
