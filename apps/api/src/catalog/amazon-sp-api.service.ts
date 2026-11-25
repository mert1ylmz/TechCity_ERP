import { Injectable, Logger } from '@nestjs/common';
import { MarketplaceProductData } from './hepsiburada.service';

interface SpApiMarketplace {
  id: string;
  domain: string;
  label: string;
}

const EU_MARKETPLACES: SpApiMarketplace[] = [
  { id: 'A33AVAJ2PDY3EV', domain: 'www.amazon.com.tr', label: 'Amazon.com.tr' },
  { id: 'A1PA6795UKMFR9', domain: 'www.amazon.de', label: 'Amazon.de' },
  { id: 'A1F83G8C2ARO7P', domain: 'www.amazon.co.uk', label: 'Amazon.co.uk' },
  { id: 'A13V1IB3VIYZZH', domain: 'www.amazon.fr', label: 'Amazon.fr' },
];

interface SpCatalogSummary {
  marketplaceId?: string;
  brand?: string;
  itemName?: string;
  modelNumber?: string;
  partNumber?: string;
  color?: string;
  size?: string;
  browseClassification?: { displayName?: string; classificationId?: string };
}

interface SpCatalogImage {
  variant?: string;
  link?: string;
  height?: number;
  width?: number;
}

interface SpCatalogItem {
  asin: string;
  summaries?: SpCatalogSummary[];
  productTypes?: Array<{ marketplaceId?: string; productType?: string }>;
  attributes?: Record<string, Array<{ value?: unknown; marketplace_id?: string; language_tag?: string }>>;
  identifiers?: Array<{
    marketplaceId?: string;
    identifiers?: Array<{ identifierType?: string; identifier?: string }>;
  }>;
  images?: Array<{ marketplaceId?: string; images?: SpCatalogImage[] }>;
}

@Injectable()
export class AmazonSpApiService {
  private readonly logger = new Logger(AmazonSpApiService.name);
  private accessTokenCache: { token: string; expiresAt: number } | null = null;
  private tokenInFlight: Promise<string | null> | null = null;
  private itemCache = new Map<string, { at: number; data: MarketplaceProductData | null }>();

  isConfigured(): boolean {
    return Boolean(
      process.env.AMAZON_SP_CLIENT_ID?.trim() &&
        process.env.AMAZON_SP_CLIENT_SECRET?.trim() &&
        process.env.AMAZON_SP_REFRESH_TOKEN?.trim(),
    );
  }

  private getEndpoint(): string {
    return (process.env.AMAZON_SP_ENDPOINT?.trim() || 'https://sellingpartnerapi-eu.amazon.com').replace(/\/+$/, '');
  }

  private getOrderedMarketplaces(): SpApiMarketplace[] {
    const preferredId = process.env.AMAZON_SP_MARKETPLACE_ID?.trim();
    if (!preferredId) return EU_MARKETPLACES;
    const preferred = EU_MARKETPLACES.find((m) => m.id === preferredId);
    if (!preferred) {
      return [{ id: preferredId, domain: 'www.amazon.com.tr', label: 'Amazon' }, ...EU_MARKETPLACES];
    }
    return [preferred, ...EU_MARKETPLACES.filter((m) => m.id !== preferredId)];
  }

  private getCached(key: string): MarketplaceProductData | null | undefined {
    const hit = this.itemCache.get(key);
    if (!hit) return undefined;
    const ttl = hit.data ? 3600_000 : 45_000;
    if (Date.now() - hit.at > ttl) {
      this.itemCache.delete(key);
      return undefined;
    }
    return hit.data;
  }

  private setCached(key: string, data: MarketplaceProductData | null) {
    this.itemCache.set(key, { at: Date.now(), data });
  }

  async getAccessToken(): Promise<string | null> {
    if (!this.isConfigured()) return null;
    if (this.accessTokenCache && Date.now() < this.accessTokenCache.expiresAt - 60_000) {
      return this.accessTokenCache.token;
    }
    if (this.tokenInFlight) return this.tokenInFlight;

    this.tokenInFlight = (async () => {
      try {
        const body = new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: process.env.AMAZON_SP_REFRESH_TOKEN!.trim(),
          client_id: process.env.AMAZON_SP_CLIENT_ID!.trim(),
          client_secret: process.env.AMAZON_SP_CLIENT_SECRET!.trim(),
        });
        const res = await fetch('https://api.amazon.com/auth/o2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          this.logger.warn(`Amazon LWA token hatası (${res.status}): ${errText.slice(0, 200)}`);
          return null;
        }
        const json = (await res.json()) as { access_token?: string; expires_in?: number };
        if (!json.access_token) return null;
        this.accessTokenCache = {
          token: json.access_token,
          expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
        };
        return json.access_token;
      } catch (err) {
        this.logger.warn(`Amazon LWA token isteği başarısız: ${(err as Error).message}`);
        return null;
      } finally {
        this.tokenInFlight = null;
      }
    })();

    return this.tokenInFlight;
  }

  private mapSpCatalogItem(
    item: SpCatalogItem,
    mp: SpApiMarketplace,
    requestedBarcode?: string,
  ): MarketplaceProductData | null {
    const summary = item.summaries?.find((s) => s.marketplaceId === mp.id) ?? item.summaries?.[0];
    const attrs = item.attributes ?? {};
    const firstAttrStr = (key: string): string | undefined => {
      const arr = attrs[key];
      if (!Array.isArray(arr) || arr.length === 0) return undefined;
      const val = arr[0]?.value;
      return typeof val === 'string' && val.trim() ? val.trim() : undefined;
    };

    const name = summary?.itemName?.trim() || firstAttrStr('item_name');
    const brandName = summary?.brand?.trim() || firstAttrStr('brand');
    const model = summary?.modelNumber?.trim() || summary?.partNumber?.trim() || firstAttrStr('model_number');

    const bullets = (attrs.bullet_point ?? [])
      .map((b) => (typeof b?.value === 'string' ? b.value.trim() : ''))
      .filter(Boolean);
    const prodDesc = firstAttrStr('product_description');
    const descParts: string[] = [];
    if (prodDesc) descParts.push(prodDesc);
    if (bullets.length > 0) descParts.push(bullets.map((b) => `• ${b}`).join('\n\n'));
    const description = descParts.join('\n\n').trim() || undefined;

    const imgEntry = item.images?.find((i) => i.marketplaceId === mp.id) ?? item.images?.[0];
    const rawImages = (imgEntry?.images ?? []).filter((im) => Boolean(im.link));
    // Aynı görselin farklı çözünürlüklerinden en yüksek çözünürlüklüyü seç (MAIN öne)
    const sortedImages = [...rawImages].sort((a, b) => {
      const aMain = a.variant === 'MAIN' ? 1 : 0;
      const bMain = b.variant === 'MAIN' ? 1 : 0;
      if (aMain !== bMain) return bMain - aMain;
      return (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0);
    });
    const dedupImages: string[] = [];
    const seenVariants = new Set<string>();
    for (const im of sortedImages) {
      if (!im.link) continue;
      const vKey = im.variant || im.link;
      if (seenVariants.has(vKey)) continue;
      seenVariants.add(vKey);
      dedupImages.push(im.link);
    }

    if (!name && !description && dedupImages.length === 0) return null;

    const idEntry = item.identifiers?.find((i) => i.marketplaceId === mp.id) ?? item.identifiers?.[0];
    const barcodeHit = idEntry?.identifiers?.find((x) =>
      ['EAN', 'GTIN', 'UPC'].includes((x.identifierType || '').toUpperCase()),
    )?.identifier;

    const mappedAttrs: Record<string, string> = { ASIN: item.asin };
    if (brandName) mappedAttrs['Marka'] = brandName;
    if (model) mappedAttrs['Model'] = model;
    if (summary?.color) mappedAttrs['Renk'] = summary.color;
    if (summary?.size) mappedAttrs['Boyut / Varyant'] = summary.size;

    const categoryName = summary?.browseClassification?.displayName?.trim();

    return {
      name,
      brandName,
      model,
      description,
      imageUrl: dedupImages[0],
      images: dedupImages,
      barcode: barcodeHit || requestedBarcode,
      hbSku: item.asin,
      sourceUrl: `https://${mp.domain}/dp/${item.asin}`,
      source: `${mp.label} SP-API (${item.asin})`,
      categoryPath: categoryName ? [categoryName] : undefined,
      attributes: mappedAttrs,
    };
  }

  async getCatalogItemByAsin(asin: string): Promise<MarketplaceProductData | null> {
    if (!this.isConfigured()) return null;
    const clean = asin.trim().toUpperCase();
    if (!/^B[0-9][A-Z0-9]{8}$/.test(clean) && !/^\d{9}[\dX]$/.test(clean)) return null;

    const cacheKey = `SP_ASIN_${clean}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;

    const token = await this.getAccessToken();
    if (!token) return null;

    const endpoint = this.getEndpoint();
    for (const mp of this.getOrderedMarketplaces()) {
      try {
        const url = `${endpoint}/catalog/2022-04-01/items/${encodeURIComponent(clean)}?marketplaceIds=${mp.id}&includedData=attributes,identifiers,images,productTypes,summaries`;
        const res = await fetch(url, {
          headers: {
            'x-amz-access-token': token,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) continue;
        const item = (await res.json()) as SpCatalogItem;
        const mapped = this.mapSpCatalogItem(item, mp);
        if (mapped) {
          this.setCached(cacheKey, mapped);
          return mapped;
        }
      } catch {
        // sonraki marketplace'i dene
      }
    }

    this.setCached(cacheKey, null);
    return null;
  }

  async searchCatalogItemsByBarcode(ean: string): Promise<MarketplaceProductData | null> {
    if (!this.isConfigured()) return null;
    const clean = ean.trim().replace(/\D/g, '');
    if (!/^\d{8,14}$/.test(clean)) return null;

    const cacheKey = `SP_EAN_${clean}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;

    const token = await this.getAccessToken();
    if (!token) return null;

    const endpoint = this.getEndpoint();
    const idType = clean.length === 12 ? 'UPC' : clean.length === 14 ? 'GTIN' : 'EAN';
    for (const mp of this.getOrderedMarketplaces()) {
      try {
        const url = `${endpoint}/catalog/2022-04-01/items?identifiers=${encodeURIComponent(clean)}&identifiersType=${idType}&marketplaceIds=${mp.id}&includedData=attributes,identifiers,images,productTypes,summaries`;
        const res = await fetch(url, {
          headers: {
            'x-amz-access-token': token,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) continue;
        const payload = (await res.json()) as { items?: SpCatalogItem[] };
        const first = payload.items?.[0];
        if (!first) continue;
        const mapped = this.mapSpCatalogItem(first, mp, clean);
        if (mapped) {
          this.setCached(cacheKey, mapped);
          return mapped;
        }
      } catch {
        // sonraki marketplace'i dene
      }
    }

    this.setCached(cacheKey, null);
    return null;
  }
}
