import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isValidGs1, normalizeBarcode } from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { AmazonSpApiService } from './amazon-sp-api.service';
import { cleanPixaHtmlDescription, PixaCatalogService } from './pixa-catalog.service';
import { HepsiburadaService, MarketplaceProductData, doesProductMatchQuery, repairTurkishMojibake } from './hepsiburada.service';
import { invalidateCategoryCache } from './category-path';
import { canonicalizeBrandName, isPlaceholderBrandName, resolveVerifiedBrand } from './brand-name';
import { ProductTranslatorService } from './product-translator.service';
import { buildProductSvgDataUri, KNOWN_BRANDS, TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';

export type LookupConfidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'CONFLICT' | 'NONE';

export interface EnrichmentCandidate {
  title?: string;
  description?: string;
  barcode?: string;
  imageUrl?: string;
  images?: string[];
  sourceUrl?: string;
  brand?: string;
  categoryPath?: string[];
  model?: string;
  attributes?: Record<string, string>;
  hbSku?: string;
  matchedVia?: 'BARCODE' | 'SELLER_CODE';
  matchedByName?: boolean;
  source: string;
  confidence?: LookupConfidence;
  isForeignSource?: boolean;
  steps?: string[];
  conflict?: {
    reason: string;
    eanTitle?: string;
    eanSource?: string;
    hbTitle?: string;
    hbSource?: string;
    hbBarcode?: string;
  };
  matchedBy:
    | 'BARCODE_INTERNAL_REF'
    | 'HEPSIBURADA_API'
    | 'TRENDYOL_API'
    | 'AMAZON_MARKETPLACE'
    | 'BARCODE_EXTERNAL_API'
    | 'SELLER_CODE_INTERNAL_REF'
    | 'NONE';
}

/** En üstten en alt (leaf) kategoriye kadar hiyerarşik Category ağacını bulur veya oluşturur; son (leaf) id'yi döner. */
export async function ensureCategoryPath(
  prisma: Prisma.TransactionClient | PrismaService,
  segments: string[],
): Promise<string | null> {
  const clean = segments.map((s) => s.trim()).filter(Boolean);
  if (clean.length === 0) return null;

  let parentId: string | null = null;
  let lastId: string | null = null;
  for (const name of clean) {
    const found: { id: string } | null = await prisma.category.findFirst({
      where: { parentId, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (found) {
      parentId = found.id;
      lastId = found.id;
    } else {
      const created: { id: string } = await prisma.category.create({
        data: { name, parentId },
        select: { id: true },
      });
      invalidateCategoryCache();
      parentId = created.id;
      lastId = created.id;
    }
  }
  return lastId;
}

@Injectable()
export class EnrichmentService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private hb: HepsiburadaService,
    private turkishIntel: TurkishCatalogIntelligenceService,
    @Optional() private translator: ProductTranslatorService = new ProductTranslatorService(),
    @Optional() private amazonSpApi?: AmazonSpApiService,
    @Optional() private pixaCatalog?: PixaCatalogService,
  ) {}

  /** Doğrudan pazaryeri URL'sinden ürün bilgisini çeker ve yabancı kaynak ise otomatik Türkçeye çevirir. */
  async fetchAndTranslateFromUrl(url: string): Promise<MarketplaceProductData & { isForeignSource?: boolean; translated?: boolean }> {
    let raw: MarketplaceProductData | null = null;
    let amazonCleanUrl: string | null = null;

    try {
      const parsed = new URL(url.trim());
      if (parsed.hostname.toLowerCase().includes('amazon.')) {
        const asinMatch = parsed.pathname.match(
          /\/(?:dp|gp\/product|gp\/aw\/d|product|ASIN)\/([A-Z0-9]{10})(?:[/?#]|$)/i,
        );
        if (asinMatch) {
          const asin = asinMatch[1].toUpperCase();
          const host = parsed.hostname.startsWith('www.') ? parsed.hostname : `www.${parsed.hostname}`;
          amazonCleanUrl = `https://${host}/dp/${asin}?psc=1`;

          if (this.amazonSpApi?.isConfigured()) {
            raw = await this.amazonSpApi.getCatalogItemByAsin(asin);
          }
          if (!raw && typeof this.hb.fetchAmazonByAsin === 'function') {
            raw = await this.hb.fetchAmazonByAsin(asin, host);
          }
        }
      }
    } catch {
      // Geçersiz URL ise standart fetchFromUrl hata mesajını döndürsün
    }

    if (!raw) {
      raw = await this.hb.fetchFromUrl(amazonCleanUrl ?? url);
    }

    const tr = await this.translator.translateProductFields({
      name: raw.name,
      description: raw.description,
      brandName: raw.brandName,
      categoryPath: raw.categoryPath,
      attributes: raw.attributes,
      sourceUrl: raw.sourceUrl || url,
    });
    if (tr.wasTranslated) {
      return {
        ...raw,
        name: tr.name,
        description: tr.description,
        categoryPath: tr.categoryPath,
        attributes: tr.attributes,
        source: raw.source ? `${raw.source} (Türkçeye Çevrildi)` : `${tr.sourceRegion || 'Yabancı Kaynak'} (Türkçeye Çevrildi)`,
        isForeignSource: true,
        translated: true,
      };
    }
    return raw;
  }

  /** Web arama sonuçlarında Türkiye teknoloji ve güvenilir e-ticaret sitelerini önceliklendirir; 2. el / C2C ve sosyal siteleri engeller. */
  private scoreWebSearchUrl(url: string): number {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 0;
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      if (!host || host.includes('duckduckgo.com')) return 0;

      // Profesyonel olmayan bireysel / 2. el ilan ve yorum odaklı sosyal platformlara istek atılmaz
      const blockedPrefixes = ['ebay.', 'vinted.', 'gumtree.', 'olx.', 'carousell.', 'pinterest.'];
      if (blockedPrefixes.some((p) => host.startsWith(p) || host.includes(`.${p}`))) return 0;

      const blockedDomains = [
        'sahibinden.com',
        'letgo.com',
        'dolap.com',
        'gardrops.com',
        'zebramo.com',
        'mercari.com',
        'poshmark.com',
        'kleinanzeigen.de',
        'ebay-kleinanzeigen.de',
        'wallapop.com',
        'offerup.com',
        'craigslist.org',
        'depop.com',
        'subito.it',
        'leboncoin.fr',
        'marktplaats.nl',
        'etsy.com',
        'facebook.com',
        'instagram.com',
        'youtube.com',
        'youtu.be',
        'tiktok.com',
        'reddit.com',
        'x.com',
        'twitter.com',
        'quora.com',
        'eksisozluk.com',
      ];
      if (blockedDomains.some((d) => host === d || host.endsWith(`.${d}`))) return 0;

      const tier1 = ['akakce.com', 'epey.com', 'cimri.com', 'mediamarkt.com.tr', 'vatanbilgisayar.com', 'teknosa.com'];
      if (tier1.some((d) => host === d || host.endsWith(`.${d}`))) return 100;

      const tier2 = ['hepsiburada.com', 'trendyol.com', 'n11.com', 'idefix.com', 'pazarama.com', 'amazon.com.tr'];
      if (tier2.some((d) => host === d || host.endsWith(`.${d}`))) return 80;

      const tier3 = ['turkcell.com.tr', 'vodafone.com.tr', 'itopya.com', 'incehesap.com', 'gaming.gen.tr', 'sinerji.gen.tr', 'pttavm.com'];
      if (tier3.some((d) => host === d || host.endsWith(`.${d}`))) return 50;

      return 10;
    } catch {
      return 0;
    }
  }

  /** Open Icecat JSON API üzerinden GTIN/EAN barkod ile küresel marka ürün verisi çeker. */
  private async lookupIcecatByBarcode(ean: string): Promise<Partial<EnrichmentCandidate> | null> {
    const username = process.env.ICECAT_USERNAME?.trim();
    const clean = ean.trim();
    if (!username || !/^\d{8,14}$/.test(clean)) return null;

    for (const lang of ['tr', 'en'] as const) {
      try {
        const url = `https://live.icecat.biz/api/?UserName=${encodeURIComponent(username)}&Language=${lang}&GTIN=${encodeURIComponent(clean)}`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) continue;

        const json = (await res.json()) as {
          data?: {
            GeneralInfo?: {
              Title?: string;
              ProductName?: string;
              Brand?: string;
              BrandPartCode?: string;
              ProductDescriptionUrl?: string;
              Category?: { Name?: { Value?: string } };
              Description?: { LongDesc?: string; ShortDesc?: string; URL?: string };
              SummaryDescription?: { LongSummaryDescription?: string; ShortSummaryDescription?: string };
            };
            Image?: { HighPic?: string; Pic500x500?: string; LowPic?: string };
            Gallery?: Array<{ Pic?: string; Pic500x500?: string }>;
            FeaturesGroups?: Array<{
              Features?: Array<{
                Feature?: { Name?: { Value?: string } };
                PresentationValue?: string;
                Value?: string;
              }>;
            }>;
          };
        };

        const data = json?.data;
        const info = data?.GeneralInfo;
        if (!data || !info) continue;

        const title = (info.Title || info.ProductName || '').trim() || undefined;
        const brand = info.Brand?.trim() || undefined;
        const model = info.BrandPartCode?.trim() || undefined;
        const catVal = info.Category?.Name?.Value?.trim();
        const categoryPath = catVal ? [catVal] : undefined;

        const rawDesc =
          info.Description?.LongDesc ||
          info.Description?.ShortDesc ||
          info.SummaryDescription?.LongSummaryDescription ||
          info.SummaryDescription?.ShortSummaryDescription ||
          '';
        const cleanedDesc = rawDesc ? (cleanPixaHtmlDescription(rawDesc) ?? '').trim() : '';

        const imageSet = new Set<string>();
        const imageCandidates = [
          data.Image?.HighPic,
          data.Image?.Pic500x500,
          data.Image?.LowPic,
          ...(data.Gallery ?? []).flatMap((g) => [g?.Pic, g?.Pic500x500]),
        ];
        for (const img of imageCandidates) {
          if (typeof img === 'string' && /^https?:\/\//i.test(img.trim())) {
            imageSet.add(img.trim());
          }
        }
        const images = [...imageSet];

        const attributes: Record<string, string> = {};
        for (const group of data.FeaturesGroups ?? []) {
          for (const feat of group?.Features ?? []) {
            if (Object.keys(attributes).length >= 20) break;
            const key = feat?.Feature?.Name?.Value?.trim();
            const val = (feat?.PresentationValue || feat?.Value || '').trim();
            if (key && val && !attributes[key]) {
              attributes[key] = val;
            }
          }
          if (Object.keys(attributes).length >= 20) break;
        }

        if (!title && images.length === 0 && !cleanedDesc) continue;

        return {
          title,
          brand,
          model,
          categoryPath,
          description: cleanedDesc || undefined,
          imageUrl: images[0],
          images: images.length > 0 ? images : undefined,
          attributes: Object.keys(attributes).length > 0 ? attributes : undefined,
          sourceUrl: info.Description?.URL || info.ProductDescriptionUrl || undefined,
          isForeignSource: lang !== 'tr',
        };
      } catch {
        continue;
      }
    }

    return null;
  }

  /** EAN barkod ve/veya "EAN + Ürün Adı" ile internette arama yapıp çıkan web sitelerinden ürün bilgilerini çeker. */
  private async searchWebByBarcode(
    ean: string,
    hintName?: string,
    preferCombined = false,
  ): Promise<Partial<EnrichmentCandidate> | null> {
    const clean = ean.trim();
    const hasValidEan = /^\d{8,14}$/.test(clean);

    const cleanHint = hintName
      ? repairTurkishMojibake(hintName)
          .replace(/["'()[\],]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
    const shortHint = cleanHint.split(/\s+/).filter((w) => w.length >= 2).slice(0, 6).join(' ');
    if (!hasValidEan && shortHint.length < 4) return null;

    const serperKey = process.env.SERPER_API_KEY?.trim();

    const queries = hasValidEan
      ? preferCombined && shortHint.length >= 4
        ? serperKey
          ? [`${clean} ${shortHint}`, clean]
          : [`${clean} ${shortHint}`, clean, shortHint]
        : [
            clean,
            ...(shortHint.length >= 4
              ? serperKey
                ? [`${clean} ${shortHint}`]
                : [`${clean} ${shortHint}`, shortHint]
              : []),
          ]
      : [shortHint];

    try {
      for (const q of queries) {
        let rawCandidates: Array<{ targetUrl: string; titleText: string; snippetText?: string }> = [];

        if (serperKey) {
          try {
            const serperRes = await fetch('https://google.serper.dev/search', {
              method: 'POST',
              headers: {
                'X-API-KEY': serperKey,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ q, gl: 'tr', hl: 'tr', num: 10 }),
              signal: AbortSignal.timeout(4500),
            });
            if (serperRes.ok) {
              const serperJson = (await serperRes.json()) as {
                organic?: Array<{ title?: string; link?: string; snippet?: string }>;
              };
              rawCandidates = (serperJson.organic ?? [])
                .filter((item): item is { title?: string; link: string; snippet?: string } => Boolean(item?.link))
                .map((item) => ({
                  targetUrl: item.link,
                  titleText: (item.title || '').trim(),
                  snippetText: item.snippet?.trim(),
                }));
            }
          } catch {
            // Serper başarısız olursa DuckDuckGo yedeğine düş
          }
        }

        if (rawCandidates.length === 0) {
          const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              Accept: 'text/html,application/xhtml+xml',
              'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
            },
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) continue;

          const html = await res.text();
          const headMatches = [
            ...html.matchAll(/<h2[^>]*class="result__title"[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi),
          ];
          const snippetMatches = [...html.matchAll(/<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];

          if (headMatches.length === 0) continue;

          rawCandidates = headMatches.slice(0, 10).map((hm, i) => {
            const rawHref = hm[1];
            let targetUrl = rawHref;
            const uddgMatch = rawHref.match(/uddg=([^&]+)/);
            if (uddgMatch) {
              try {
                targetUrl = decodeURIComponent(uddgMatch[1]);
              } catch {
                targetUrl = rawHref;
              }
            }
            return {
              targetUrl,
              titleText: hm[2].replace(/<[^>]+>/g, '').trim(),
              snippetText: snippetMatches[i]?.[1]?.replace(/<[^>]+>/g, '').trim(),
            };
          });
        }

        const candidates = rawCandidates
          .map((c, idx) => ({ c, score: this.scoreWebSearchUrl(c.targetUrl), idx }))
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score || a.idx - b.idx)
          .slice(0, 3)
          .map((entry) => entry.c);

        if (candidates.length === 0) continue;

        const fetchedPages = await Promise.allSettled(
          candidates.map(async (c) => {
            if (!c.targetUrl.startsWith('http') || c.targetUrl.includes('duckduckgo.com')) return null;
            const pageData =
              typeof this.hb.fetchPublicProductPage === 'function'
                ? await this.hb.fetchPublicProductPage(c.targetUrl)
                : await this.hb.fetchFromUrl(c.targetUrl).catch(() => null);
            if (pageData && (pageData.name || pageData.imageUrl || pageData.description)) {
              if (doesProductMatchQuery(pageData, cleanHint || c.titleText, clean)) {
                return {
                  title: pageData.name || c.titleText,
                  model: pageData.model,
                  description: pageData.description || c.snippetText,
                  imageUrl: pageData.imageUrl,
                  images: pageData.images,
                  sourceUrl: pageData.sourceUrl || c.targetUrl,
                  brand: pageData.brandName,
                  categoryPath: pageData.categoryPath,
                  attributes: pageData.attributes,
                } as Partial<EnrichmentCandidate>;
              }
            }
            return null;
          }),
        );

        for (const r of fetchedPages) {
          if (r.status === 'fulfilled' && r.value) return r.value;
        }

        for (const c of candidates) {
          if (c.titleText && c.titleText.length >= 5) {
            const cleanTitle = c.titleText
              .replace(/\s*[-|•]\s*(Amazon(?:\.com|\.com\.tr)?|Hepsiburada|Trendyol|eBay|AliExpress).*$/i, '')
              .trim();
            if (!cleanHint || doesProductMatchQuery({ name: cleanTitle, source: 'Web' }, cleanHint, clean)) {
              return {
                title: cleanTitle,
                description: c.snippetText || undefined,
                sourceUrl: c.targetUrl.startsWith('http') ? c.targetUrl : undefined,
              };
            }
          }
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  private async lookupExternalBarcode(ean: string): Promise<Partial<EnrichmentCandidate> | null> {
    try {
      const res = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(ean)}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        items?: {
          title?: string;
          description?: string;
          brand?: string;
          category?: string;
          model?: string;
          images?: string[];
        }[];
      };
      const item = data.items?.[0];
      if (!item) return null;
      const imgs = (item.images ?? []).filter((u) => typeof u === 'string' && u.startsWith('http'));
      return {
        title: item.title?.trim(),
        description: item.description?.trim(),
        brand: item.brand?.trim(),
        categoryPath: item.category
          ? item.category.split(/[>/›]/).map((s) => s.trim()).filter(Boolean)
          : undefined,
        model: item.model?.trim(),
        imageUrl: imgs[0],
        images: imgs,
      };
    } catch {
      return null;
    }
  }

  private toCandidate(
    data: MarketplaceProductData,
    confidence: LookupConfidence,
    steps: string[],
    matchedVia: 'BARCODE' | 'SELLER_CODE',
    conflict?: EnrichmentCandidate['conflict'],
    fallbackSellerCode?: string,
  ): EnrichmentCandidate {
    return {
      title: data.name,
      model: data.model,
      description: data.description,
      barcode: data.barcode ? normalizeBarcode(data.barcode) : undefined,
      imageUrl: data.imageUrl,
      images: data.images,
      sourceUrl: data.sourceUrl,
      brand: data.brandName,
      categoryPath: data.categoryPath,
      attributes: data.attributes,
      hbSku: matchedVia === 'SELLER_CODE' ? (data.hbSku || fallbackSellerCode) : undefined,
      matchedVia,
      source: data.source,
      confidence,
      isForeignSource: false,
      steps,
      conflict,
      matchedBy: data.source.includes('Trendyol')
        ? 'TRENDYOL_API'
        : data.source.includes('Amazon')
        ? 'AMAZON_MARKETPLACE'
        : 'HEPSIBURADA_API',
    };
  }

  /** Sistem kataloğunda önce barkod numarasından, bulunamazsa satıcı stok kodundan eşleşen mevcut kartı bulur. */
  async findExistingCatalogMatch(codes: string[]) {
    const clean = [...new Set(codes.map((c) => normalizeBarcode(c)).filter((c) => c.length >= 3))];
    if (clean.length === 0) return null;

    // 1. Önce barkod (baştaki 0 varyantları dahil) üzerinden ara
    const barcodeCandidates = [
      ...new Set(
        clean.flatMap((c) => {
          const stripped = c.replace(/^0+/, '');
          return stripped && stripped !== c ? [c, stripped, `0${stripped}`, `0${c}`] : [c, `0${c}`];
        }),
      ),
    ];

    const barcodeHit = await this.prisma.productBarcode.findFirst({
      where: { code: { in: barcodeCandidates } },
      include: {
        variant: {
          include: {
            product: { select: { id: true, name: true, status: true } },
            units: { select: { status: true } },
          },
        },
      },
    });
    if (barcodeHit) {
      const physicalStock = barcodeHit.variant.units.filter((u) => u.status !== 'SOLD' && u.status !== 'SCRAP').length;
      return {
        productId: barcodeHit.variant.product.id,
        productName: barcodeHit.variant.product.name,
        productStatus: barcodeHit.variant.product.status,
        variantId: barcodeHit.variant.id,
        sku: barcodeHit.variant.sku,
        matchedCode: barcodeHit.code,
        physicalStock,
      };
    }

    // 2. Barkoddan bulunamadıysa Satıcı Stok Kodu (sku / sku2 / supplierCode ve PRD-/IMP- önekli varyantlar) üzerinden ara
    const rawUpper = [
      ...new Set(
        codes
          .map((c) => c.trim().toUpperCase())
          .filter((c) => c.length >= 2)
          .flatMap((c) => [c, `PRD-${c}`, `IMP-${c}`]),
      ),
    ];
    const variantHit = await this.prisma.variant.findFirst({
      where: {
        OR: [
          { sku: { in: rawUpper, mode: 'insensitive' } },
          { sku2: { in: rawUpper, mode: 'insensitive' } },
          { supplierCode: { in: rawUpper, mode: 'insensitive' } },
        ],
      },
      include: {
        product: { select: { id: true, name: true, status: true } },
        units: { select: { status: true } },
      },
    });
    if (variantHit) {
      const physicalStock = variantHit.units.filter((u) => u.status !== 'SOLD' && u.status !== 'SCRAP').length;
      return {
        productId: variantHit.product.id,
        productName: variantHit.product.name,
        productStatus: variantHit.product.status,
        variantId: variantHit.id,
        sku: variantHit.sku,
        matchedCode: variantHit.sku,
        physicalStock,
      };
    }

    return null;
  }

  /**
   * Bulunan ürün adayının eksik alanlarını (Model, Marka, Kategori Ağacı, Teknik Özellikler,
   * Zengin Açıklama ve Görsel Garantisi) Türkçe Katalog Zekası ve Pazaryeri Görsel Tamamlama ile zenginleştirir.
   */
  private async finalizeAndEnrichCandidate(
    candidate: EnrichmentCandidate,
    params: {
      primaryEan?: string;
      sellerCode?: string;
      hints?: { hintName?: string; brand?: string; category?: string };
      steps: string[];
      skipVisualNameSearch?: boolean;
    },
  ): Promise<EnrichmentCandidate> {
    // 0. Yabancı kaynak tespiti ve otomatik Türkçe çeviri
    // Not: Icecat'ten Language=tr ile gelen sonuçlarda `.biz` uzantılı sourceUrl yüzünden zorunlu çeviriyi tetikleme
    const translatorSourceUrl =
      candidate.source?.includes('Icecat') && candidate.isForeignSource === false ? undefined : candidate.sourceUrl;
    const trResult = await this.translator.translateProductFields({
      name: candidate.title,
      description: candidate.description,
      brandName: candidate.brand,
      categoryPath: candidate.categoryPath,
      attributes: candidate.attributes,
      sourceUrl: translatorSourceUrl,
    });
    if (trResult.wasTranslated) {
      if (trResult.name) candidate.title = trResult.name;
      if (trResult.description) candidate.description = trResult.description;
      if (trResult.categoryPath) candidate.categoryPath = trResult.categoryPath;
      if (trResult.attributes) candidate.attributes = trResult.attributes;
      candidate.isForeignSource = true;
      const regionLabel = trResult.sourceRegion || 'Yabancı Kaynak';
      if (!candidate.source.includes('Çevrildi') && !candidate.source.includes('TR Çeviri')) {
        candidate.source = `${candidate.source} · TR Çeviri`;
      }
      params.steps.push(`🌐 Yabancı kaynaktan (${regionLabel}) gelen ürün bilgileri otomatik Türkçeye çevrildi`);
    }

    const intel = this.turkishIntel.resolveProfile({
      barcode: candidate.barcode || params.primaryEan,
      materialCode: candidate.hbSku || params.sellerCode,
      hintName: candidate.title || params.hints?.hintName,
      brand: candidate.brand || params.hints?.brand,
      category: params.hints?.category,
    });

    if (intel) {
      if (!candidate.title || (candidate.title.length <= 40 && intel.canonicalName.length > candidate.title.length)) {
        candidate.title = intel.canonicalName;
      }
      if (!candidate.brand || isPlaceholderBrandName(candidate.brand)) {
        if (intel.brand && !isPlaceholderBrandName(intel.brand)) {
          candidate.brand = canonicalizeBrandName(intel.brand);
        }
      } else if (candidate.title) {
        const verified = resolveVerifiedBrand(candidate.title, candidate.brand, KNOWN_BRANDS);
        candidate.brand = verified ?? canonicalizeBrandName(candidate.brand);
      } else {
        candidate.brand = canonicalizeBrandName(candidate.brand);
      }
      if (!candidate.model && intel.model) {
        candidate.model = intel.model;
      }
      if ((!candidate.categoryPath || candidate.categoryPath.length === 0) && intel.categoryPath?.length) {
        candidate.categoryPath = intel.categoryPath;
      } else if (candidate.categoryPath?.length === 1 && intel.categoryPath?.length > 1) {
        candidate.categoryPath = intel.categoryPath;
      }

      // Özellikleri birleştir (Pazaryeri özellikleri + Türkçe Katalog Zekası nitelikleri)
      const mergedAttrs: Record<string, string> = {
        ...(intel.attributes ?? {}),
        ...(candidate.attributes ?? {}),
      };
      if (candidate.brand && !mergedAttrs['Marka']) mergedAttrs['Marka'] = candidate.brand;
      if (candidate.model && !mergedAttrs['Model']) mergedAttrs['Model'] = candidate.model;
      if (intel.color && !mergedAttrs['Renk']) mergedAttrs['Renk'] = intel.color;
      if (intel.capacity && !mergedAttrs['Teknik Kapasite / Varyant']) {
        mergedAttrs['Teknik Kapasite / Varyant'] = intel.capacity;
      }
      if (candidate.barcode && !mergedAttrs['Barkod (EAN)']) {
        mergedAttrs['Barkod (EAN)'] = candidate.barcode;
      }
      if (Object.keys(mergedAttrs).length > 0) {
        candidate.attributes = mergedAttrs;
      }

      // Açıklamayı olabildiğince açık ve detaylı hale getir (Pixa'nın gerçek açıklamasını sentetik metinle ezme)
      const isPixaSource = Boolean(candidate.source?.includes('Pixa Dahili Kataloğu'));
      if (!candidate.description || (!isPixaSource && candidate.description.trim().length < 80)) {
        candidate.description = intel.description;
      } else if (candidate.attributes && Object.keys(candidate.attributes).length > 0) {
        const specSummary = Object.entries(candidate.attributes)
          .slice(0, 12)
          .map(([k, v]) => `${k}: ${v}`)
          .join(' | ');
        if (!candidate.description.includes('Teknik Özellikler:')) {
          candidate.description = `${candidate.description.trim()}\n\nTeknik Özellikler: ${specSummary}`;
        }
      }
    }

    // Görsel Garantisi: Eğer görsel (imageUrl) henüz yoksa pazaryeri isim aramasıyla gerçek görseli çekmeyi dene;
    // ancak yalnızca gelen ürün adı aranan ürünle güçlü şekilde eşleşiyorsa kabul et (aynı markanın alakasız ürününü basma!).
    if (!params.skipVisualNameSearch && !candidate.imageUrl && typeof this.hb.searchByProductNameWeb === 'function') {
      const rawQueryTitle = repairTurkishMojibake(params.hints?.hintName || candidate.title || '');
      if (rawQueryTitle.length >= 4) {
        const visualHit = await this.hb
          .searchByProductNameWeb(rawQueryTitle, candidate.brand, candidate.model, rawQueryTitle)
          .catch(() => null);
        const brandNorm = (candidate.brand || '').trim().toLocaleLowerCase('tr-TR');
        const tokenize = (s: string) =>
          repairTurkishMojibake(s)
            .toLocaleLowerCase('tr-TR')
            .split(/[^a-z0-9çğıöşü]+/i)
            .filter(
              (t) =>
                t.length >= 2 &&
                t !== brandNorm &&
                !['ve', 'ile', 'için', 'pro', 'yeni', 'orijinal', 'uyumlu', 'seri', 'band', 'kayış'].includes(t),
            );
        const expectedTokens = [...new Set(tokenize(rawQueryTitle))];
        const hitTokens = new Set(tokenize(visualHit?.name || ''));
        const hitJoined = [...hitTokens].join(' ');
        const matchedNonBrand = expectedTokens.filter(
          (t) => hitTokens.has(t) || (t.length >= 4 && hitJoined.includes(t)),
        );
        const hasModelMatch = expectedTokens.some(
          (t) => t.length >= 3 && /[a-z]/i.test(t) && /\d/.test(t) && (hitTokens.has(t) || hitJoined.includes(t)),
        );
        const minNeeded = expectedTokens.length >= 3 ? 2 : Math.max(1, expectedTokens.length);
        const isStrongVisualMatch =
          Boolean(visualHit?.imageUrl) &&
          (hasModelMatch ||
            (matchedNonBrand.length >= minNeeded && matchedNonBrand.length / Math.max(1, expectedTokens.length) >= 0.35));

        if (visualHit && visualHit.imageUrl && isStrongVisualMatch) {
          candidate.imageUrl = visualHit.imageUrl;
          candidate.images = visualHit.images?.length ? visualHit.images : [visualHit.imageUrl];
          if (!candidate.sourceUrl && visualHit.sourceUrl) {
            candidate.sourceUrl = visualHit.sourceUrl;
          }
          if (visualHit.attributes) {
            candidate.attributes = { ...visualHit.attributes, ...(candidate.attributes ?? {}) };
          }
          if (visualHit.description && (!candidate.description || visualHit.description.length > candidate.description.length)) {
            candidate.description = visualHit.description;
          }
          if (visualHit.categoryPath && visualHit.categoryPath.length > (candidate.categoryPath?.length ?? 0)) {
            candidate.categoryPath = visualHit.categoryPath;
          }
          params.steps.push(`✓ Pazaryeri görsel ve teknik detay tamamlaması yapıldı (${visualHit.imageUrl})`);
        } else if (visualHit?.name) {
          params.steps.push(`— Pazaryeri görsel adayı ürün adıyla uyuşmadığı için reddedildi (${visualHit.name})`);
        }
      }
    }

    // Her durumda görsel gelmesi garantisi (Çevrimdışı veya pazaryerinden kalkmış ürünler için SVG ürün kartı görseli)
    if (!candidate.imageUrl) {
      const fallbackImg = buildProductSvgDataUri(
        candidate.brand || 'TechCity',
        candidate.model || candidate.title || 'Ürün',
        candidate.categoryPath?.[candidate.categoryPath.length - 1],
      );
      candidate.imageUrl = fallbackImg;
      candidate.images = [fallbackImg];
    } else if (!candidate.images || candidate.images.length === 0) {
      candidate.images = [candidate.imageUrl];
    }

    return candidate;
  }

  private async tryAmazonEnrichment(params: {
    eanCodes: string[];
    asinCodes: string[];
    hbSecondaryCodes: string[];
    hints?: { hintName?: string; brand?: string; category?: string; supplierChannel?: string };
    steps: string[];
    includeAsinDirect: boolean;
  }): Promise<{ data: MarketplaceProductData; matchedVia: 'BARCODE' | 'SELLER_CODE' } | null> {
    const { eanCodes, asinCodes, hbSecondaryCodes, hints, steps, includeAsinDirect } = params;
    const spApiReady = Boolean(this.amazonSpApi?.isConfigured());

    if (includeAsinDirect && asinCodes.length > 0) {
      for (const asin of asinCodes) {
        if (spApiReady) {
          const spHit = await this.amazonSpApi!.getCatalogItemByAsin(asin);
          if (spHit && (spHit.name || spHit.imageUrl || spHit.description)) {
            steps.push(`✓ [Amazon SP-API ASIN]: ASIN (${asin}) resmi Amazon SP-API üzerinden çekildi (${spHit.source || 'Amazon'})`);
            return { data: spHit, matchedVia: 'SELLER_CODE' };
          }
        }
        const asinHit =
          typeof this.hb.fetchAmazonByAsin === 'function'
            ? await this.hb.fetchAmazonByAsin(asin)
            : typeof this.hb.lookupAmazon === 'function'
              ? await this.hb.lookupAmazon(asin, hints?.hintName)
              : null;
        if (asinHit && (asinHit.name || asinHit.imageUrl || asinHit.description)) {
          steps.push(`✓ [Amazon ASIN]: ASIN (${asin}) doğrudan Amazon ürün sayfasından (/dp/${asin}) çekildi`);
          return { data: asinHit, matchedVia: 'SELLER_CODE' };
        }
      }
      steps.push(`– [Amazon ASIN]: ASIN (${asinCodes[0]}) doğrudan sayfasından çekilemedi, alternatif kanallar deneniyor`);
    }

    if (includeAsinDirect && hbSecondaryCodes.length > 0) {
      for (const sc of hbSecondaryCodes) {
        if (/^[A-Z0-9]{10}$/i.test(sc) && !/^X00[A-Z0-9]{7}$/i.test(sc)) {
          if (spApiReady) {
            const spHit = await this.amazonSpApi!.getCatalogItemByAsin(sc);
            if (spHit && (spHit.name || spHit.imageUrl || spHit.description)) {
              steps.push(`✓ [Amazon SP-API ASIN]: ASIN (${sc}) resmi Amazon SP-API üzerinde bulundu`);
              return { data: spHit, matchedVia: 'SELLER_CODE' };
            }
          }
          if (typeof this.hb.lookupAmazon === 'function') {
            const hit = await this.hb.lookupAmazon(sc, hints?.hintName);
            if (hit && (hit.name || hit.imageUrl || hit.description)) {
              steps.push(`✓ [Amazon ASIN]: ASIN (${sc}) Amazon üzerinde bulundu`);
              return { data: hit, matchedVia: 'SELLER_CODE' };
            }
          }
        }
      }
    }

    for (const ean of eanCodes) {
      if (spApiReady) {
        const spHit = await this.amazonSpApi!.searchCatalogItemsByBarcode(ean);
        if (spHit && (spHit.name || spHit.imageUrl || spHit.description)) {
          steps.push(`✓ [Amazon SP-API Barkod]: EAN (${ean}) resmi Amazon SP-API kataloğunda bulundu (${spHit.source || 'Amazon'})`);
          return { data: spHit, matchedVia: 'BARCODE' };
        }
      }
      if (typeof this.hb.searchAmazonByBarcodeWeb === 'function') {
        const hit = await this.hb.searchAmazonByBarcodeWeb(ean, hints?.hintName);
        if (hit && (hit.name || hit.imageUrl || hit.description)) {
          steps.push(`✓ [Amazon Barkod]: EAN (${ean}) Amazon kataloğunda bulundu`);
          return { data: hit, matchedVia: 'BARCODE' };
        }
      }
    }

    return null;
  }

  /**
   * Sıralı ve çapraz doğrulamalı ürün bilgisi arama:
   * 0. ADIM (Öncelikli Amazon ASIN/Kanal): Doğrudan B0... ASIN veya AMAZON kanalı önceliği
   * 1. ADIM: Hepsiburada -> Barkod (EAN) ile arama (HB Merchant API + HB Web Barkod Arama)
   * 2. ADIM: Bulunamazsa -> Hepsiburada -> Satıcı Stok Kodu / HB Kodu (HBCV... / SKU) ile arama
   * 3. ADIM: Bulunamazsa -> Trendyol -> Barkod ve Satıcı Stok Kodu ile arama (Trendyol Resmi Satıcı API)
   * 4. ADIM: Bulunamazsa -> Amazon -> ASIN ve Barkod (EAN) ile arama (Amazon SP-API + Amazon Web)
   * 5. ADIM: Bulunamazsa -> Open Icecat JSON API -> Serper.dev / DuckDuckGo Web Araması -> Harici Global EAN DB
   * 5.5. ADIM: Bulunamazsa -> Dahili Pixa Veri Kaynağı (Kesin barkod/SKU eşleşmesi, fiyat alınmaz)
   * 6. ADIM: Bulunamazsa -> Ürün Adıyla Doğrulanmış Hepsiburada Araması
   * 7. ADIM (Son Çare): Türkçe Katalog Zekası
   */
  async lookupCodes(
    codes: string[],
    hints?: {
      hintName?: string;
      brand?: string;
      category?: string;
      onlyTrendyol?: boolean;
      onlyAmazon?: boolean;
      onlyHepsiburada?: boolean;
      onlyWeb?: boolean;
      onlyPixa?: boolean;
      supplierChannel?: string;
    },
  ): Promise<EnrichmentCandidate> {
    const cleanCodes = [...new Set(codes.map((c) => normalizeBarcode(c)).filter(Boolean))];
    if (cleanCodes.length === 0 && !hints?.hintName?.trim()) {
      return { source: 'Kod yok', confidence: 'NONE', steps: ['Tanımlayıcı kod ve ürün adı girilmedi'], matchedBy: 'NONE' };
    }

    const expandedCodes = [
      ...new Set(
        cleanCodes.flatMap((c) => {
          const upper = c.toUpperCase();
          return upper.startsWith('PRD-') || upper.startsWith('IMP-') ? [c, upper.slice(4)] : [c];
        }),
      ),
    ];
    const upperExpanded = expandedCodes.map((c) => c.toUpperCase());
    const hasLongEan = expandedCodes.some((c) => /^\d{12,14}$/.test(c));
    const isbnAsinSet = new Set(
      hints?.supplierChannel === 'AMAZON' && hasLongEan ? upperExpanded.filter((c) => /^\d{9}[\dX]$/.test(c)) : [],
    );
    const asinCodes = [
      ...new Set(upperExpanded.filter((c) => /^B[0-9][A-Z0-9]{8}$/.test(c) || isbnAsinSet.has(c))),
    ];
    const asinSet = new Set(asinCodes);
    const eanCodes = expandedCodes
      .filter((c) => /^\d{8,14}$/.test(c) && !asinSet.has(c.toUpperCase()))
      .sort((a, b) => Number(isValidGs1(b)) - Number(isValidGs1(a)));
    const fnskuSet = new Set(
      expandedCodes.map((c) => c.toUpperCase()).filter((c) => /^X00[A-Z0-9]{7}$/.test(c)),
    );
    const hbCodes = expandedCodes.filter((c) => /^HB(?:CV|V|C)[A-Z0-9]+$/i.test(c));
    const sellerCodes = expandedCodes.filter(
      (c) =>
        !/^\d{8,14}$/.test(c) &&
        !/^HB(?:CV|V|C)[A-Z0-9]+$/i.test(c) &&
        !asinSet.has(c.toUpperCase()) &&
        !fnskuSet.has(c.toUpperCase()),
    );
    const hbSecondaryCodes = [...hbCodes, ...sellerCodes];
    const allSecondaryCodes = [...hbSecondaryCodes, ...asinCodes, ...fnskuSet];

    const steps: string[] = [];
    const primaryEan = eanCodes[0];

    // Sadece Pixa Dahili Deposunda ara modu (Pazaryeri / İnternet / Katalog Zekası çağrılmaz)
    if (hints?.onlyPixa) {
      if (!this.pixaCatalog) {
        steps.push('⚠ Pixa dahili katalog servisi kullanılamıyor');
        return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
      }
      const pixaHit = await this.pixaCatalog
        .lookupByCodes({ barcodes: eanCodes, skus: allSecondaryCodes })
        .catch(() => null);
      if (pixaHit) {
        steps.push(
          `✓ [Sadece Pixa Deposu]: Kesin ${pixaHit.matchedVia === 'BARCODE' ? 'barkod' : 'SKU'} eşleşmesi bulundu (doğruluğu kontrol edilmeli)`,
        );
        const candidate: EnrichmentCandidate = {
          title: pixaHit.name,
          brand: pixaHit.brand || undefined,
          description: pixaHit.description || undefined,
          imageUrl: pixaHit.imageUrl || undefined,
          barcode: pixaHit.barcode || (primaryEan ? normalizeBarcode(primaryEan) : undefined),
          hbSku: allSecondaryCodes[0] || pixaHit.sku || undefined,
          matchedVia: pixaHit.matchedVia === 'BARCODE' ? 'BARCODE' : 'SELLER_CODE',
          source: 'Pixa Dahili Kataloğu',
          confidence: pixaHit.imageUrl ? 'HIGH' : 'MEDIUM',
          steps,
          matchedBy: pixaHit.matchedVia === 'BARCODE' ? 'BARCODE_INTERNAL_REF' : 'SELLER_CODE_INTERNAL_REF',
        };
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
          skipVisualNameSearch: true,
        });
      }
      steps.push('– [Sadece Pixa Deposu]: Kesin barkod/SKU eşleşmesi bulunamadı');
      return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
    }

    // Sadece Trendyol API entegrasyon testi modu
    if (hints?.onlyTrendyol) {
      if (typeof this.hb.isTrendyolConfigured === 'function' && !this.hb.isTrendyolConfigured()) {
        steps.push('⚠ Trendyol API kimlik bilgileri tanımlı değil (.env TRENDYOL_SUPPLIER_ID / TRENDYOL_API_KEY / TRENDYOL_API_SECRET)');
        return { source: 'Trendyol API Tanımlı Değil', confidence: 'NONE', steps, matchedBy: 'NONE' };
      }
      if (typeof this.hb.lookupTrendyol !== 'function') {
        steps.push('⚠ Trendyol lookup servisi kullanılamıyor');
        return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
      }

      let tyResult: MarketplaceProductData | null = null;
      let tyMatchedVia: 'BARCODE' | 'SELLER_CODE' = 'BARCODE';

      for (const ean of eanCodes) {
        tyResult = await this.hb.lookupTrendyol(ean);
        if (tyResult && (tyResult.name || tyResult.imageUrl || tyResult.description)) {
          steps.push(`✓ [Trendyol Testi · Barkod]: EAN (${ean}) Trendyol Satıcı API'de bulundu`);
          tyMatchedVia = 'BARCODE';
          break;
        }
      }

      if (!tyResult && allSecondaryCodes.length > 0) {
        for (const sc of allSecondaryCodes) {
          tyResult = await this.hb.lookupTrendyol(sc);
          if (tyResult && (tyResult.name || tyResult.imageUrl || tyResult.description)) {
            steps.push(`✓ [Trendyol Testi · Stok Kodu]: (${sc}) Trendyol Satıcı API'de bulundu`);
            tyMatchedVia = 'SELLER_CODE';
            break;
          }
        }
      }

      if (!tyResult) {
        steps.push('– [Trendyol Testi]: Ürün Trendyol Satıcı API kataloğunda bulunamadı');
        return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
      }

      const candidate = this.toCandidate(tyResult, 'HIGH', steps, tyMatchedVia, undefined, allSecondaryCodes[0]);
      if (primaryEan) {
        candidate.barcode = normalizeBarcode(primaryEan);
      }
      return this.finalizeAndEnrichCandidate(candidate, {
        primaryEan,
        sellerCode: allSecondaryCodes[0],
        hints,
        steps,
      });
    }

    // Sadece Amazon entegrasyon testi modu (SP-API + Amazon Web Fallback)
    if (hints?.onlyAmazon) {
      if (!this.amazonSpApi?.isConfigured()) {
        steps.push('– [Sadece Amazon Modu]: Amazon SP-API kimlik bilgileri tanımlı değil (.env), web fallback deneniyor');
      }
      const amazonOnlyMatch = await this.tryAmazonEnrichment({
        eanCodes,
        asinCodes,
        hbSecondaryCodes,
        hints,
        steps,
        includeAsinDirect: true,
      });
      if (!amazonOnlyMatch) {
        steps.push('– [Sadece Amazon Modu]: Ürün Amazon SP-API veya Amazon sayfasında bulunamadı');
        return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
      }
      const candidate = this.toCandidate(
        amazonOnlyMatch.data,
        'HIGH',
        steps,
        amazonOnlyMatch.matchedVia,
        undefined,
        asinCodes[0] || allSecondaryCodes[0],
      );
      if (primaryEan) {
        candidate.barcode = normalizeBarcode(primaryEan);
      }
      return this.finalizeAndEnrichCandidate(candidate, {
        primaryEan,
        sellerCode: allSecondaryCodes[0],
        hints,
        steps,
      });
    }

    // Sadece Hepsiburada modu (HB Merchant API + HB Web Barkod + HB Satıcı Kodu)
    if (hints?.onlyHepsiburada) {
      let hbHit: MarketplaceProductData | null = null;
      let hbMatchedVia: 'BARCODE' | 'SELLER_CODE' = 'BARCODE';

      if (eanCodes.length > 0) {
        hbHit =
          typeof this.hb.lookupInMerchantApi === 'function' ? await this.hb.lookupInMerchantApi(eanCodes) : null;
        if (hbHit && (hbHit.name || hbHit.imageUrl || hbHit.description)) {
          steps.push(`✓ [Sadece HB · Barkod]: EAN (${eanCodes[0]}) Hepsiburada Merchant API'de bulundu`);
          hbMatchedVia = 'BARCODE';
        } else {
          hbHit = null;
          if (typeof this.hb.searchByBarcodeWeb === 'function') {
            for (const ean of eanCodes) {
              const webHit = await this.hb.searchByBarcodeWeb(ean, hints?.hintName);
              if (webHit && (webHit.name || webHit.imageUrl || webHit.description)) {
                const webNorm = webHit.barcode ? normalizeBarcode(webHit.barcode).replace(/^0+/, '') : '';
                const eanNorm = normalizeBarcode(ean).replace(/^0+/, '');
                if (webNorm && webNorm !== eanNorm) {
                  steps.push(`⚠ [Sadece HB · Barkod]: HB web araması farklı barkodlu ürün döndürdü (${webHit.barcode}), atlandı`);
                  continue;
                }
                hbHit = webHit;
                hbMatchedVia = 'BARCODE';
                steps.push(`✓ [Sadece HB · Barkod]: EAN (${ean}) Hepsiburada web aramasında bulundu`);
                break;
              }
            }
          }
        }
      }

      if (!hbHit && hbSecondaryCodes.length > 0 && typeof this.hb.lookupHbBySellerCode === 'function') {
        hbHit = await this.hb.lookupHbBySellerCode(hbSecondaryCodes, hints?.hintName);
        if (hbHit && (hbHit.name || hbHit.imageUrl || hbHit.description)) {
          steps.push(`✓ [Sadece HB · Stok Kodu]: (${hbSecondaryCodes[0]}) Hepsiburada'da bulundu`);
          hbMatchedVia = 'SELLER_CODE';
        } else {
          hbHit = null;
        }
      }

      if (!hbHit) {
        steps.push('– [Sadece HB Modu]: Ürün Hepsiburada kataloğunda bulunamadı');
        return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
      }

      const candidate = this.toCandidate(hbHit, 'HIGH', steps, hbMatchedVia, undefined, allSecondaryCodes[0]);
      if (primaryEan) {
        candidate.barcode = normalizeBarcode(primaryEan);
      }
      return this.finalizeAndEnrichCandidate(candidate, {
        primaryEan,
        sellerCode: allSecondaryCodes[0],
        hints,
        steps,
      });
    }

    // Sadece Web & Global Barkod Arama modu (Barkod + Excel Ürün Adı öncelikli)
    if (hints?.onlyWeb) {
      const icecatConfigured = Boolean(process.env.ICECAT_USERNAME?.trim());
      if (eanCodes.length > 0) {
        if (!icecatConfigured) {
          steps.push('– [Sadece Web · Open Icecat]: Hesap tanımlı değil, atlandı');
        } else {
          for (const ean of eanCodes) {
            const icecatHit = await this.lookupIcecatByBarcode(ean);
            if (icecatHit && (icecatHit.title || icecatHit.description || icecatHit.imageUrl)) {
              steps.push(`✓ [Sadece Web · Open Icecat]: EAN (${ean}) Icecat Open Catalog'dan çekildi`);
              const candidate: EnrichmentCandidate = {
                ...icecatHit,
                barcode: normalizeBarcode(icecatHit.barcode || ean),
                matchedVia: 'BARCODE',
                source: 'Icecat Open Catalog',
                confidence: 'HIGH',
                steps,
                matchedBy: 'BARCODE_EXTERNAL_API',
              };
              return this.finalizeAndEnrichCandidate(candidate, {
                primaryEan,
                sellerCode: allSecondaryCodes[0],
                hints,
                steps,
                skipVisualNameSearch: Boolean(icecatHit.imageUrl),
              });
            }
          }
          steps.push(`– [Sadece Web · Open Icecat]: EAN (${eanCodes[0]}) Icecat kataloğunda bulunamadı`);
        }
      }

      const webEngine = process.env.SERPER_API_KEY?.trim() ? 'Serper.dev Google TR' : 'DuckDuckGo Web';
      const webTargets = eanCodes.length > 0 ? eanCodes : hints?.hintName?.trim() ? [''] : [];
      for (const ean of webTargets) {
        const webHit = await this.searchWebByBarcode(
          ean,
          hints?.hintName ? repairTurkishMojibake(hints.hintName) : undefined,
          true,
        );
        if (webHit && (webHit.title || webHit.description)) {
          const hostLabel = (() => {
            try {
              return webHit.sourceUrl ? new URL(webHit.sourceUrl).hostname.replace(/^www\./i, '') : 'Web';
            } catch {
              return 'Web';
            }
          })();
          steps.push(
            ean
              ? `✓ [Sadece Web · ${webEngine}]: Barkod (${ean}) + ürün adı ile web sitesinden çekildi (${hostLabel})`
              : `✓ [Sadece Web · ${webEngine}]: Ürün adı ile web sitesinden çekildi (${hostLabel})`,
          );
          const resolvedBarcode = ean ? normalizeBarcode(webHit.barcode || ean) : webHit.barcode ? normalizeBarcode(webHit.barcode) : undefined;
          const candidate: EnrichmentCandidate = {
            ...webHit,
            barcode: resolvedBarcode,
            matchedVia: ean ? 'BARCODE' : 'SELLER_CODE',
            source: `İnternet Web Araması (${hostLabel})`,
            confidence: webHit.imageUrl || webHit.attributes ? 'MEDIUM' : 'LOW',
            steps,
            matchedBy: 'BARCODE_EXTERNAL_API',
          };
          return this.finalizeAndEnrichCandidate(candidate, {
            primaryEan,
            sellerCode: allSecondaryCodes[0],
            hints,
            steps,
          });
        }
      }
      if (webTargets.length > 0) {
        steps.push(`– [Sadece Web · ${webEngine}]: Uygun e-ticaret sayfası bulunamadı`);
      }

      for (const ean of eanCodes) {
        const ext = await this.lookupExternalBarcode(ean);
        if (ext && (ext.title || ext.description || ext.brand)) {
          steps.push(`⚠ [Sadece Web · Global Barkod DB]: EAN (${ean}) harici global barkod veritabanında bulundu`);
          const candidate: EnrichmentCandidate = {
            ...ext,
            barcode: normalizeBarcode(ext.barcode || ean),
            matchedVia: 'BARCODE',
            source: `Harici barkod veritabanı (${ean})`,
            confidence: 'LOW',
            isForeignSource: true,
            steps,
            matchedBy: 'BARCODE_EXTERNAL_API',
          };
          return this.finalizeAndEnrichCandidate(candidate, {
            primaryEan,
            sellerCode: allSecondaryCodes[0],
            hints,
            steps,
          });
        }
      }
      if (eanCodes.length > 0) {
        steps.push(`– [Sadece Web · Global Barkod DB]: EAN (${eanCodes[0]}) global barkod veritabanında bulunamadı`);
      }

      steps.push('– [Sadece Web Modu]: Web ve global barkod veritabanlarında sonuç bulunamadı');
      return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 0. ADIM (Öncelikli): Doğrudan Amazon ASIN (/dp/{ASIN}?psc=1) ve AMAZON Kanalı Önceliği
    // ─────────────────────────────────────────────────────────────────────────
    let amazonSearchAttempted = false;
    if (asinCodes.length > 0) {
      const asinMatch = await this.tryAmazonEnrichment({
        eanCodes: hints?.supplierChannel === 'AMAZON' ? eanCodes : [],
        asinCodes,
        hbSecondaryCodes: [],
        hints,
        steps,
        includeAsinDirect: true,
      });
      if (hints?.supplierChannel === 'AMAZON') amazonSearchAttempted = true;
      if (asinMatch) {
        const candidate = this.toCandidate(
          asinMatch.data,
          'HIGH',
          steps,
          asinMatch.matchedVia,
          undefined,
          asinCodes[0] || allSecondaryCodes[0],
        );
        if (primaryEan) {
          candidate.barcode = normalizeBarcode(primaryEan);
        }
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
        });
      }
    } else if (hints?.supplierChannel === 'AMAZON') {
      amazonSearchAttempted = true;
      const amazonChannelMatch = await this.tryAmazonEnrichment({
        eanCodes,
        asinCodes: [],
        hbSecondaryCodes,
        hints,
        steps,
        includeAsinDirect: false,
      });
      if (amazonChannelMatch) {
        const candidate = this.toCandidate(
          amazonChannelMatch.data,
          'HIGH',
          steps,
          amazonChannelMatch.matchedVia,
          undefined,
          allSecondaryCodes[0],
        );
        if (primaryEan) {
          candidate.barcode = normalizeBarcode(primaryEan);
        }
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
        });
      }
      steps.push(`– [Amazon Kanalı]: Ürün Amazon.com.tr barkod/isim aramasında bulunamadı, HB & Trendyol deneniyor`);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 1. ADIM: Hepsiburada -> Barkod (EAN) ile Arama
    // ─────────────────────────────────────────────────────────────────────────
    let eanResult: MarketplaceProductData | null = null;
    if (eanCodes.length > 0) {
      eanResult = await this.hb.lookupInMerchantApi(eanCodes);
      if (eanResult) {
        steps.push(`✓ 1. Adım [HB Barkod]: EAN (${eanResult.barcode || primaryEan}) Hepsiburada Merchant API'de bulundu`);
      } else {
        steps.push(`– 1. Adım [HB Barkod]: EAN (${primaryEan}) HB Merchant API'de bulunamadı, HB web araması deneniyor`);
        for (const ean of eanCodes) {
          const webHit = await this.hb.searchByBarcodeWeb(ean, hints?.hintName);
          if (webHit && (webHit.name || webHit.imageUrl)) {
            const webNorm = webHit.barcode ? normalizeBarcode(webHit.barcode).replace(/^0+/, '') : '';
            const eanNorm = normalizeBarcode(ean).replace(/^0+/, '');
            if (webNorm && webNorm !== eanNorm) {
              steps.push(`⚠ 1. Adım [HB Barkod]: HB web araması farklı barkodlu ürün döndürdü (${webHit.barcode}), atlandı`);
              continue;
            }
            eanResult = webHit;
            steps.push(`✓ 1. Adım [HB Barkod]: EAN (${ean}) Hepsiburada barkod aramasında bulundu`);
            break;
          }
        }
        if (!eanResult) {
          steps.push(`– 1. Adım [HB Barkod]: EAN (${primaryEan}) Hepsiburada'da bulunamadı`);
        }
      }
    }

    if (eanResult) {
      const candidate = this.toCandidate(eanResult, 'HIGH', steps, 'BARCODE');
      if (primaryEan) {
        candidate.barcode = normalizeBarcode(primaryEan);
      }
      return this.finalizeAndEnrichCandidate(candidate, {
        primaryEan,
        sellerCode: allSecondaryCodes[0],
        hints,
        steps,
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2. ADIM: (HB Barkod Bulunamazsa) -> Hepsiburada Satıcı Stok Kodu / HB Kodu
    // ─────────────────────────────────────────────────────────────────────────
    let hbResult: MarketplaceProductData | null = null;
    if (hbSecondaryCodes.length > 0) {
      hbResult =
        typeof this.hb.lookupHbBySellerCode === 'function'
          ? await this.hb.lookupHbBySellerCode(hbSecondaryCodes, hints?.hintName)
          : await this.hb.lookupByBarcodeOrSellerCode(hbSecondaryCodes);

      if (hbResult && (hbResult.name || hbResult.description || hbResult.imageUrl || hbResult.barcode)) {
        steps.push(`✓ 2. Adım [HB Satıcı Stok Kodu]: (${hbSecondaryCodes[0]}) Hepsiburada üzerinde bulundu`);
      } else {
        hbResult = null;
        steps.push(`– 2. Adım [HB Satıcı Stok Kodu]: (${hbSecondaryCodes[0]}) Hepsiburada'da bulunamadı`);
      }
    }

    if (hbResult) {
      const candidate = this.toCandidate(hbResult, 'HIGH', steps, 'SELLER_CODE', undefined, hbSecondaryCodes[0]);
      // Excel satırında zaten sayısal bir EAN barkodu varsa, satıcı stok kodundan bulunan ürünün barkoduyla değiştirme; Excel barkodunu koru
      if (primaryEan) {
        const eanNorm = normalizeBarcode(primaryEan);
        const hbBarcodeNorm = hbResult.barcode ? normalizeBarcode(hbResult.barcode) : '';
        if (hbBarcodeNorm && hbBarcodeNorm.replace(/^0+/, '') !== eanNorm.replace(/^0+/, '')) {
          steps.push(
            `ℹ Excel EAN barkodu (${eanNorm}) korundu (pazaryeri sayfasındaki barkod: ${hbBarcodeNorm})`,
          );
        }
        candidate.barcode = eanNorm;
      }
      return this.finalizeAndEnrichCandidate(candidate, {
        primaryEan,
        sellerCode: allSecondaryCodes[0],
        hints,
        steps,
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 3. ADIM: (HB Satıcı Stok Kodu Bulunamazsa) -> Trendyol -> Barkod / Stok Kodu
    // ─────────────────────────────────────────────────────────────────────────
    if (typeof this.hb.lookupTrendyol === 'function') {
      let tyResult: MarketplaceProductData | null = null;
      let tyMatchedVia: 'BARCODE' | 'SELLER_CODE' = 'BARCODE';

      for (const ean of eanCodes) {
        tyResult = await this.hb.lookupTrendyol(ean);
        if (tyResult && (tyResult.name || tyResult.imageUrl || tyResult.description)) {
          steps.push(`✓ 3. Adım [Trendyol Barkod]: EAN (${ean}) Trendyol Satıcı API'de bulundu`);
          tyMatchedVia = 'BARCODE';
          break;
        }
      }

      if (!tyResult && hbSecondaryCodes.length > 0) {
        for (const sc of hbSecondaryCodes) {
          tyResult = await this.hb.lookupTrendyol(sc);
          if (tyResult && (tyResult.name || tyResult.imageUrl || tyResult.description)) {
            steps.push(`✓ 3. Adım [Trendyol Stok Kodu]: (${sc}) Trendyol Satıcı API'de bulundu`);
            tyMatchedVia = 'SELLER_CODE';
            break;
          }
        }
      }

      if (!tyResult) {
        steps.push(`– 3. Adım [Trendyol API]: Ürün Trendyol kataloğunda bulunamadı`);
      } else {
        const candidate = this.toCandidate(tyResult, 'HIGH', steps, tyMatchedVia, undefined, allSecondaryCodes[0]);
        if (primaryEan) {
          candidate.barcode = normalizeBarcode(primaryEan);
        }
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
        });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 4. ADIM: (HB ve Trendyol'da Bulunamazsa) -> Amazon Pazaryeri Araması
    //          (Amazon SP-API veya Amazon.com.tr Barkod EAN / Ürün Başlığı ile arama)
    // ─────────────────────────────────────────────────────────────────────────
    if (
      !amazonSearchAttempted &&
      (this.amazonSpApi?.isConfigured() ||
        typeof this.hb.searchAmazonByBarcodeWeb === 'function' ||
        typeof this.hb.fetchAmazonByAsin === 'function')
    ) {
      const amazonMatch = await this.tryAmazonEnrichment({
        eanCodes,
        asinCodes: [],
        hbSecondaryCodes,
        hints,
        steps,
        includeAsinDirect: asinCodes.length === 0,
      });

      if (!amazonMatch) {
        steps.push(`– 4. Adım [Amazon]: Ürün Amazon.com.tr kataloğunda bulunamadı`);
      } else {
        const candidate = this.toCandidate(
          amazonMatch.data,
          'HIGH',
          steps,
          amazonMatch.matchedVia,
          undefined,
          allSecondaryCodes[0],
        );
        if (primaryEan) {
          candidate.barcode = normalizeBarcode(primaryEan);
        }
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
        });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 5. ADIM: Open Icecat + Genel İnternet / Web Araması (Serper / DuckDuckGo -> Gerçek Web Sitesi Okuma)
    //          ve Harici Global EAN/GTIN Veritabanı
    // ─────────────────────────────────────────────────────────────────────────
    const icecatConfigured = Boolean(process.env.ICECAT_USERNAME?.trim());
    if (eanCodes.length > 0) {
      if (!icecatConfigured) {
        steps.push('– 5. Adım [Open Icecat]: Hesap tanımlı değil, atlandı');
      } else {
        for (const ean of eanCodes) {
          const icecatHit = await this.lookupIcecatByBarcode(ean);
          if (icecatHit && (icecatHit.title || icecatHit.description || icecatHit.imageUrl)) {
            steps.push(`✓ 5. Adım [Open Icecat]: EAN (${ean}) uluslararası ürün kataloğundan çekildi`);
            const candidate: EnrichmentCandidate = {
              ...icecatHit,
              barcode: normalizeBarcode(icecatHit.barcode || ean),
              matchedVia: 'BARCODE',
              source: 'Icecat Open Catalog',
              confidence: 'HIGH',
              steps,
              matchedBy: 'BARCODE_EXTERNAL_API',
            };
            return this.finalizeAndEnrichCandidate(candidate, {
              primaryEan,
              sellerCode: allSecondaryCodes[0],
              hints,
              steps,
              skipVisualNameSearch: Boolean(icecatHit.imageUrl),
            });
          }
        }
        steps.push(`– 5. Adım [Open Icecat]: EAN (${eanCodes[0]}) Icecat kataloğunda bulunamadı`);
      }
    }

    const webEngine = process.env.SERPER_API_KEY?.trim() ? 'Serper.dev Google TR' : 'DuckDuckGo Web';
    for (const ean of eanCodes) {
      const webHit = await this.searchWebByBarcode(ean, hints?.hintName ? repairTurkishMojibake(hints.hintName) : undefined);
      if (webHit && (webHit.title || webHit.description)) {
        const hostLabel = (() => {
          try {
            return webHit.sourceUrl ? new URL(webHit.sourceUrl).hostname.replace(/^www\./i, '') : 'Web';
          } catch {
            return 'Web';
          }
        })();
        steps.push(`✓ 5. Adım [${webEngine}]: EAN (${ean}) web sitesinden çekildi (${hostLabel})`);
        const candidate: EnrichmentCandidate = {
          ...webHit,
          barcode: normalizeBarcode(webHit.barcode || ean),
          matchedVia: 'BARCODE',
          source: `İnternet Web Araması (${hostLabel})`,
          confidence: webHit.imageUrl || webHit.attributes ? 'MEDIUM' : 'LOW',
          steps,
          matchedBy: 'BARCODE_EXTERNAL_API',
        };
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
        });
      }
    }
    if (eanCodes.length > 0) {
      steps.push(`– 5. Adım [${webEngine}]: EAN (${eanCodes[0]}) için uygun e-ticaret sayfası bulunamadı`);
    }

    for (const ean of eanCodes) {
      const ext = await this.lookupExternalBarcode(ean);
      if (ext && (ext.title || ext.description || ext.brand)) {
        steps.push(`⚠ 5. Adım [Global Barkod DB]: EAN (${ean}) harici veritabanında bulundu (otomatik Türkçeye çevriliyor)`);
        const candidate: EnrichmentCandidate = {
          ...ext,
          barcode: normalizeBarcode(ext.barcode || ean),
          matchedVia: 'BARCODE',
          source: `Harici barkod veritabanı (${ean})`,
          confidence: 'LOW',
          isForeignSource: true,
          steps,
          matchedBy: 'BARCODE_EXTERNAL_API',
        };
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
        });
      }
    }

    if (eanCodes.length > 0) {
      steps.push(`– 5. Adım [Global Barkod DB]: EAN (${eanCodes[0]}) global barkod veritabanında bulunamadı`);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 5.5. ADIM: Dahili Pixa Veri Kaynağı (Pazaryerleri ve İnternet Aramasından SONRA,
    //            Ürün Adı Araması ve Katalog Zekasından ÖNCE)
    //            Yalnızca KESİN Barkod / EAN / SKU eşleşmesi; fiyat alınmaz.
    // ─────────────────────────────────────────────────────────────────────────
    if (this.pixaCatalog && (eanCodes.length > 0 || allSecondaryCodes.length > 0)) {
      const pixaHit = await this.pixaCatalog
        .lookupByCodes({ barcodes: eanCodes, skus: allSecondaryCodes })
        .catch(() => null);
      if (pixaHit) {
        steps.push(
          `✓ 5.5. Adım [Pixa Dahili Kataloğu]: Kesin ${pixaHit.matchedVia === 'BARCODE' ? 'barkod' : 'SKU'} eşleşmesi bulundu (doğruluğu kontrol edilmeli)`,
        );
        const candidate: EnrichmentCandidate = {
          title: pixaHit.name,
          brand: pixaHit.brand || undefined,
          description: pixaHit.description || undefined,
          imageUrl: pixaHit.imageUrl || undefined,
          barcode: pixaHit.barcode || (primaryEan ? normalizeBarcode(primaryEan) : undefined),
          hbSku: allSecondaryCodes[0] || pixaHit.sku || undefined,
          matchedVia: pixaHit.matchedVia === 'BARCODE' ? 'BARCODE' : 'SELLER_CODE',
          source: 'Pixa Dahili Kataloğu',
          confidence: pixaHit.imageUrl ? 'HIGH' : 'MEDIUM',
          steps,
          matchedBy: pixaHit.matchedVia === 'BARCODE' ? 'BARCODE_INTERNAL_REF' : 'SELLER_CODE_INTERNAL_REF',
        };
        return this.finalizeAndEnrichCandidate(candidate, {
          primaryEan,
          sellerCode: allSecondaryCodes[0],
          hints,
          steps,
          skipVisualNameSearch: Boolean(pixaHit.imageUrl),
        });
      }
      steps.push('– 5.5. Adım [Pixa Dahili Kataloğu]: Kesin barkod/SKU eşleşmesi bulunamadı');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 6. ADIM: Barkod/ASIN ile Bulunamadıysa Ürün Adıyla Doğrulanmış Hepsiburada Araması
    // (Amazon isim araması yanlış eşleşme riski nedeniyle çağrılmaz)
    // ─────────────────────────────────────────────────────────────────────────
    if (hints?.hintName && hints.hintName.trim().length >= 4 && typeof this.hb.searchByProductNameWeb === 'function') {
      const hintClean = repairTurkishMojibake(hints.hintName.trim());
      const nameHit = await this.hb
        .searchByProductNameWeb(hintClean, hints.brand, undefined, hintClean)
        .catch(() => null);

      if (nameHit && (nameHit.name || nameHit.imageUrl)) {
        const brandNorm = (hints.brand || nameHit.brandName || '').trim().toLocaleLowerCase('tr-TR');
        const tok = (s: string) =>
          repairTurkishMojibake(s)
            .toLocaleLowerCase('tr-TR')
            .split(/[^a-z0-9çğıöşü]+/i)
            .filter(
              (t) =>
                t.length >= 2 &&
                t !== brandNorm &&
                !['ve', 'ile', 'için', 'pro', 'yeni', 'orijinal', 'uyumlu', 'seri', 'band', 'kayış'].includes(t),
            );
        const isUnitToken = (t: string) =>
          /^\d+(?:[.,]\d+)?(?:mm|cm|m|km|ml|l|lt|g|gr|kg|mg|mah|w|wh|v|a|hz|khz|mhz|ghz|p|mp|gb|tb|mb|kb|k|x)$/i.test(t);
        const expTokens = [...new Set(tok(hintClean))].filter((t) => !isUnitToken(t));
        const gotTokens = new Set(tok(nameHit.name || ''));
        const gotJoined = [...gotTokens].join(' ');
        const matched = expTokens.filter((t) => gotTokens.has(t) || (t.length >= 4 && gotJoined.includes(t)));
        const hasModelMatch = expTokens.some(
          (t) => t.length >= 3 && /[a-z]/i.test(t) && /\d/.test(t) && (gotTokens.has(t) || gotJoined.includes(t)),
        );
        const minNeeded = expTokens.length >= 3 ? 2 : Math.max(1, expTokens.length);
        if (
          (hasModelMatch && matched.length >= 2) ||
          (matched.length >= minNeeded && matched.length / Math.max(1, expTokens.length) >= 0.6)
        ) {
          steps.push(`✓ 6. Adım [Pazaryeri İsim Eşleşmesi]: Ürün adıyla doğrulandı (${nameHit.source || 'Hepsiburada'})`);
          const candidate = this.toCandidate(
            nameHit,
            'MEDIUM',
            steps,
            primaryEan ? 'BARCODE' : 'SELLER_CODE',
            undefined,
            allSecondaryCodes[0],
          );
          candidate.matchedByName = true;
          if (primaryEan) candidate.barcode = normalizeBarcode(primaryEan);
          return this.finalizeAndEnrichCandidate(candidate, {
            primaryEan,
            sellerCode: allSecondaryCodes[0],
            hints,
            steps,
          });
        }
        steps.push(`– 6. Adım [Pazaryeri İsim Eşleşmesi]: Ad eşleşme oranı yetersiz olduğu için elendi (${nameHit.name || '—'})`);
      } else {
        steps.push(`– 6. Adım [Pazaryeri İsim Eşleşmesi]: Hepsiburada isim aramasında uygun eşleşme bulunamadı`);
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 7. ADIM (Son Çare): Tüm Pazaryeri ve Web Kaynakları Boş Dönerse Türkçe Katalog Zekası
    // ─────────────────────────────────────────────────────────────────────────
    const synthesized = this.turkishIntel.resolveProfile({
      barcode: primaryEan,
      materialCode: allSecondaryCodes[0],
      hintName: hints?.hintName ? repairTurkishMojibake(hints.hintName) : undefined,
      brand: hints?.brand,
      category: hints?.category,
    });

    if (synthesized && (synthesized.confidence === 'HIGH' || hints?.hintName?.trim())) {
      steps.push(
        `✓ 7. Adım [Katalog Zekası Fallback]: Web & pazaryeri sonucu bulunamadığı için Türkçe ürün zekası uygulandı (${synthesized.source})`,
      );
      const candidate: EnrichmentCandidate = {
        title: synthesized.canonicalName,
        model: synthesized.model,
        description: synthesized.description,
        barcode: synthesized.barcode || (primaryEan ? normalizeBarcode(primaryEan) : undefined),
        brand: synthesized.brand,
        categoryPath: synthesized.categoryPath,
        attributes: synthesized.attributes,
        hbSku: allSecondaryCodes[0] || synthesized.materialCode,
        matchedVia: primaryEan ? 'BARCODE' : 'SELLER_CODE',
        source: synthesized.source,
        confidence: synthesized.confidence,
        steps,
        matchedBy: primaryEan ? 'BARCODE_INTERNAL_REF' : 'SELLER_CODE_INTERNAL_REF',
      };

      return this.finalizeAndEnrichCandidate(candidate, {
        primaryEan,
        sellerCode: allSecondaryCodes[0],
        hints,
        steps,
        skipVisualNameSearch: true,
      });
    }

    steps.push('✗ Hiçbir kaynakta ürün detayı bulunamadı — manuel giriş veya pazaryeri linki gerekli');
    return { source: 'Bulunamadı', confidence: 'NONE', steps, matchedBy: 'NONE' };
  }

  async enrichProduct(ctx: AuditContext, productId: string) {
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        brand: true,
        category: true,
        variants: { include: { barcodes: true } },
      },
    });
    if (!p) throw new NotFoundException('Ürün bulunamadı');

    const allBarcodes = p.variants.flatMap((v) => v.barcodes);
    const eanCodes = allBarcodes.filter((b) => b.codeType !== 'INTERNAL').map((b) => b.code);
    const internalCodes = allBarcodes.filter((b) => b.codeType === 'INTERNAL').map((b) => b.code);
    const sellerCodes = [
      ...new Set(
        p.variants
          .flatMap((v) => [v.sku, v.sku2, v.supplierCode])
          .filter((c): c is string => Boolean(c && c.trim())),
      ),
    ];

    let candidate: EnrichmentCandidate = { source: 'Bulunamadı', matchedBy: 'NONE' };

    // 1. Sistem içi tamamlanmış karttan eşleştir
    if (eanCodes.length > 0) {
      const refBarcode = await this.prisma.productBarcode.findFirst({
        where: { code: { in: eanCodes }, variant: { productId: { not: p.id } } },
        include: { variant: { include: { product: { include: { brand: true, category: true } } } } },
        orderBy: { variant: { product: { updatedAt: 'desc' } } },
      });
      if (refBarcode?.variant.product) {
        const refP = refBarcode.variant.product;
        if (refP.description || refP.imageUrl || !isPlaceholderBrandName(refP.brand.name)) {
          candidate = {
            title: refP.name,
            description: refP.description ?? undefined,
            imageUrl: refP.imageUrl ?? undefined,
            images: refP.images,
            sourceUrl: refP.sourceUrl ?? undefined,
            brand: !isPlaceholderBrandName(refP.brand.name) ? canonicalizeBrandName(refP.brand.name) : undefined,
            categoryPath: refP.category.name !== 'Tamamlanacak' ? [refP.category.name] : undefined,
            model: refP.model ?? undefined,
            source: `Sistem içi barkod eşleşmesi (${refBarcode.code})`,
            matchedBy: 'BARCODE_INTERNAL_REF',
          };
        }
      }
    }

    // 2. Pazaryeri API (Amazon ASIN, Hepsiburada, Trendyol) & harici barkod servisinden ara
    if (candidate.matchedBy === 'NONE') {
      candidate = await this.lookupCodes([...eanCodes, ...sellerCodes, ...internalCodes], {
        hintName: p.name,
        brand: !isPlaceholderBrandName(p.brand.name) ? p.brand.name : undefined,
        supplierChannel: p.variants[0]?.sourceChannel ?? undefined,
      });
    }

    // 3. Sistem içi satıcı stok kodu ile ara
    if (candidate.matchedBy === 'NONE' && (internalCodes.length > 0 || sellerCodes.length > 0)) {
      const searchTerms = [...new Set([...sellerCodes, ...internalCodes])];
      const refVariant = await this.prisma.variant.findFirst({
        where: {
          productId: { not: p.id },
          OR: [
            { sku: { in: searchTerms } },
            { sku2: { in: searchTerms } },
            { supplierCode: { in: searchTerms } },
            { barcodes: { some: { code: { in: searchTerms } } } },
          ],
        },
        include: { product: { include: { brand: true, category: true } } },
      });
      if (refVariant?.product) {
        const refP = refVariant.product;
        candidate = {
          title: refP.name,
          description: refP.description ?? undefined,
          imageUrl: refP.imageUrl ?? undefined,
          images: refP.images,
          sourceUrl: refP.sourceUrl ?? undefined,
          brand: refP.brand.name !== 'Tanımsız' ? refP.brand.name : undefined,
          categoryPath: refP.category.name !== 'Tamamlanacak' ? [refP.category.name] : undefined,
          model: refP.model ?? undefined,
          source: `Satıcı stok kodu eşleşmesi (${refVariant.sku})`,
          matchedBy: 'SELLER_CODE_INTERNAL_REF',
        };
      }
    }

    if (candidate.matchedBy === 'NONE') {
      await this.prisma.product.update({
        where: { id: p.id },
        data: {
          enrichmentStatus: 'NOT_FOUND',
          enrichmentData: {
            searchedBarcodes: eanCodes,
            searchedSellerCodes: sellerCodes,
            checkedAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
      });
      return {
        updated: false,
        filledFields: [] as string[],
        source: candidate.source,
        message:
          'Barkod veya satıcı stok kodu ile kaynak bulunamadı. Ürün linkini yapıştırarak bilgileri otomatik çekebilir veya manuel doldurabilirsiniz.',
      };
    }

    const filledFields: string[] = [];
    const patch: Prisma.ProductUpdateInput = {
      enrichmentStatus: 'APPLIED',
      enrichmentData: candidate as unknown as Prisma.InputJsonValue,
      version: { increment: 1 },
    };

    const hasNameMojibake = /(?:Ã[\x80-\xBF\u0152\u0153\u0178\u017E]|Ä[\x80-\xBF\u0178\u017E]|Å[\x80-\xBF\u0178\u017E])/.test(p.name);
    if (
      candidate.title &&
      p.needsEnrichment &&
      (candidate.title.length > p.name.length || (hasNameMojibake && candidate.title !== p.name))
    ) {
      patch.name = candidate.title;
      filledFields.push('Ürün Adı');
    }
    if (candidate.description && (!p.description || p.description.trim().length < 10)) {
      patch.description = candidate.description;
      filledFields.push('Açıklama');
    }
    if (candidate.imageUrl && !p.imageUrl) {
      patch.imageUrl = candidate.imageUrl;
      filledFields.push('Görsel');
    }
    if (candidate.images?.length && p.images.length === 0) {
      patch.images = candidate.images;
    }
    if (candidate.sourceUrl && !p.sourceUrl) {
      patch.sourceUrl = candidate.sourceUrl;
    }
    if (candidate.model && !p.model) {
      patch.model = candidate.model;
      filledFields.push('Model');
    }
    if (candidate.brand && isPlaceholderBrandName(p.brand.name) && !isPlaceholderBrandName(candidate.brand)) {
      const canonicalBrand = canonicalizeBrandName(candidate.brand);
      const b =
        (await this.prisma.brand.findFirst({ where: { name: { equals: canonicalBrand, mode: 'insensitive' } } })) ??
        (await this.prisma.brand.create({ data: { name: canonicalBrand } }));
      patch.brand = { connect: { id: b.id } };
      filledFields.push('Marka');
    }
    if (candidate.categoryPath?.length && p.category.name === 'Tamamlanacak') {
      const leafId = await ensureCategoryPath(this.prisma, candidate.categoryPath);
      if (leafId) {
        patch.category = { connect: { id: leafId } };
        filledFields.push(`Kategori (${candidate.categoryPath.join(' › ')})`);
      }
    }
    if (candidate.source?.includes('Pixa Dahili Kataloğu') && filledFields.length > 0) {
      patch.pixaReviewPending = true;
    }

    const updated = await this.prisma.product.update({
      where: { id: p.id },
      data: patch,
      include: { brand: true, category: true },
    });

    await this.audit.log(
      ctx,
      'ENRICH',
      'Product',
      p.id,
      { name: p.name, description: p.description },
      { source: candidate.source, filledFields },
    );

    return {
      updated: filledFields.length > 0,
      filledFields,
      source: candidate.source,
      message:
        filledFields.length > 0
          ? `${candidate.source} üzerinden şu alanlar tamamlandı: ${filledFields.join(', ')}`
          : `${candidate.source} ile eşleşti ancak tüm alanlar zaten dolu.`,
      product: updated,
    };
  }

  /**
   * Bir ürünün (veya adayın) gerçek bir ürün görseline sahip olup olmadığını kontrol eder.
   * Türkçe Katalog Zekası'nın ürettiği placeholder SVG (`data:image/svg+xml`) gerçek görsel sayılmaz.
   */
  hasRealProductImage(item: { imageUrl?: string | null; images?: string[] | null }): boolean {
    const isReal = (u?: string | null) =>
      Boolean(u && u.trim() && !u.trim().startsWith('data:image/svg+xml'));
    if (isReal(item.imageUrl)) return true;
    if (Array.isArray(item.images) && item.images.some((u) => isReal(u))) return true;
    return false;
  }

  /**
   * Katalogda arşivlenmemiş ve gerçek ürün görseli olmayan (eksik / Türkçe Katalog Zekası ile açılmış)
   * ürün ID'lerini listeler. Gerçek görseli olan hiçbir ürün bu listeye kesinlikle dahil edilmez.
   */
  async listMissingImageProductIds() {
    const candidates = await this.prisma.product.findMany({
      where: {
        status: { not: 'ARCHIVED' },
        OR: [
          { imageUrl: null },
          { imageUrl: '' },
          { imageUrl: { startsWith: 'data:image/svg+xml' } },
        ],
      },
      select: {
        id: true,
        name: true,
        imageUrl: true,
        images: true,
        intelReviewPending: true,
        brand: { select: { name: true } },
        variants: {
          select: {
            sku: true,
            barcodes: {
              select: { code: true, isPrimary: true },
              orderBy: { isPrimary: 'desc' },
              take: 1,
            },
          },
          take: 1,
        },
      },
      orderBy: [{ intelReviewPending: 'desc' }, { updatedAt: 'desc' }],
    });
    const eligible = candidates.filter((p) => !this.hasRealProductImage(p));
    return {
      total: eligible.length,
      ids: eligible.map((p) => p.id),
      items: eligible.map((p) => ({
        id: p.id,
        name: p.name,
        brandName: p.brand?.name ?? 'Tanımsız',
        sku: p.variants[0]?.sku ?? '',
        barcode: p.variants[0]?.barcodes[0]?.code ?? '',
        intelReviewPending: p.intelReviewPending,
      })),
    };
  }

  /**
   * Yalnızca gerçek ürün görseli olmayan katalog kartlarını pazaryerlerinde yeniden tarar.
   * Çift katmanlı güvenlik:
   * 1) Gerçek görseli olan kartlar sunucu tarafında kesinlikle atlanır (SKIPPED_HAS_IMAGE).
   * 2) Pazaryerinden gerçek görselli sonuç dönmezse (veya yalnızca Katalog Zekası fallback dönerse) karta dokunulmaz.
   */
  async rescanMissingCatalogProducts(
    ctx: AuditContext,
    productIds: string[],
    opts?: { onlyPixa?: boolean },
  ) {
    const uniqueIds = [...new Set((productIds ?? []).filter(Boolean))].slice(0, 25);
    const details: {
      id: string;
      name: string;
      status: 'UPDATED' | 'NOT_FOUND' | 'SKIPPED_HAS_IMAGE';
      source?: string;
      filledFields?: string[];
      imageUrl?: string;
    }[] = [];

    let updatedCount = 0;
    let skippedHasImage = 0;
    let notFoundCount = 0;

    const chunkSize = 5;
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const batchIds = uniqueIds.slice(i, i + chunkSize);
      const products = await this.prisma.product.findMany({
        where: { id: { in: batchIds }, status: { not: 'ARCHIVED' } },
        include: {
          brand: true,
          category: true,
          variants: { include: { barcodes: true } },
        },
      });

      await Promise.all(
        products.map(async (p) => {
          // 1. GÜVENLİK KİLİDİ: Gerçek ürün görseli olan kartlara KESİNLİKLE dokunma
          if (this.hasRealProductImage(p)) {
            skippedHasImage += 1;
            details.push({ id: p.id, name: p.name, status: 'SKIPPED_HAS_IMAGE' });
            return;
          }

          const allBarcodes = p.variants.flatMap((v) => v.barcodes);
          const eanCodes = allBarcodes.filter((b) => b.codeType !== 'INTERNAL').map((b) => b.code);
          const internalCodes = allBarcodes.filter((b) => b.codeType === 'INTERNAL').map((b) => b.code);
          const sellerCodes = [
            ...new Set(
              p.variants
                .flatMap((v) => [v.sku, v.sku2, v.supplierCode])
                .filter((c): c is string => Boolean(c && c.trim())),
            ),
          ];

          const candidate = await this.lookupCodes([...eanCodes, ...sellerCodes, ...internalCodes], {
            hintName: p.name,
            brand: !isPlaceholderBrandName(p.brand.name) ? p.brand.name : undefined,
            supplierChannel: p.variants[0]?.sourceChannel ?? undefined,
            onlyPixa: Boolean(opts?.onlyPixa),
          });

          const isPixaHit = Boolean(candidate.source?.includes('Pixa Dahili Kataloğu'));
          const isSyntheticIntel =
            candidate.matchedBy === 'NONE' ||
            candidate.source.includes('Türkçe Katalog Zekası') ||
            (!this.hasRealProductImage(candidate) &&
              !(isPixaHit && p.intelReviewPending && Boolean(candidate.description || candidate.brand)));

          // 2. GÜVENLİK KİLİDİ: Gerçek pazaryeri/Pixa/web görseli (veya Zeka kartı için Pixa verisi) gelmediyse karta dokunma
          if (isSyntheticIntel) {
            notFoundCount += 1;
            details.push({ id: p.id, name: p.name, status: 'NOT_FOUND', source: candidate.source });
            return;
          }

          const filledFields: string[] = [];
          const patch: Prisma.ProductUpdateInput = {
            enrichmentStatus: 'APPLIED',
            enrichmentData: candidate as unknown as Prisma.InputJsonValue,
            intelReviewPending: false,
            ...(isPixaHit ? { pixaReviewPending: true } : {}),
            needsEnrichment: false,
            version: { increment: 1 },
          };

          const realImageUrl =
            candidate.imageUrl && !candidate.imageUrl.startsWith('data:image/svg+xml')
              ? candidate.imageUrl
              : candidate.images?.find((u) => u && !u.startsWith('data:image/svg+xml'));
          if (realImageUrl) {
            patch.imageUrl = realImageUrl;
            filledFields.push('Görsel');
          }
          const realImages = (candidate.images ?? []).filter((u) => u && !u.startsWith('data:image/svg+xml'));
          if (realImages.length > 0) {
            patch.images = realImages;
          }
          const isSyntheticDesc =
            !p.description ||
            p.description.trim().length < 15 ||
            p.intelReviewPending ||
            p.description.includes('katalog standartlarına uygun orijinal stok kartı');
          if (candidate.description && isSyntheticDesc) {
            patch.description = candidate.description;
            filledFields.push('Açıklama');
          }
          if (candidate.sourceUrl && !p.sourceUrl) {
            patch.sourceUrl = candidate.sourceUrl;
          }
          if (candidate.model && !p.model) {
            patch.model = candidate.model;
            filledFields.push('Model');
          }
          if (
            candidate.title &&
            (p.intelReviewPending || p.needsEnrichment) &&
            (candidate.title.length >= p.name.length || isPixaHit)
          ) {
            patch.name = candidate.title;
            filledFields.push('Ürün Adı');
          }
          if (
            candidate.brand &&
            isPlaceholderBrandName(p.brand.name) &&
            !isPlaceholderBrandName(candidate.brand)
          ) {
            const canonicalBrand = canonicalizeBrandName(candidate.brand);
            const b =
              (await this.prisma.brand.findFirst({ where: { name: { equals: canonicalBrand, mode: 'insensitive' } } })) ??
              (await this.prisma.brand.create({ data: { name: canonicalBrand } }));
            patch.brand = { connect: { id: b.id } };
            filledFields.push('Marka');
          }
          if (
            candidate.categoryPath?.length &&
            (p.category.name === 'Tamamlanacak' || p.intelReviewPending)
          ) {
            const leafId = await ensureCategoryPath(this.prisma, candidate.categoryPath);
            if (leafId) {
              patch.category = { connect: { id: leafId } };
              filledFields.push('Kategori');
            }
          }

          await this.prisma.product.update({ where: { id: p.id }, data: patch });

          // Eksik teknik özellikleri ilk varyanta ekle (mevcut dolu niteliklere dokunma)
          if (candidate.attributes && Object.keys(candidate.attributes).length > 0 && p.variants[0]) {
            const v0 = p.variants[0];
            const curAttrs =
              v0.attributes && typeof v0.attributes === 'object' && !Array.isArray(v0.attributes)
                ? { ...(v0.attributes as Record<string, string>) }
                : {};
            let addedAttr = false;
            for (const [ak, av] of Object.entries(candidate.attributes)) {
              if (!curAttrs[ak] && av?.trim()) {
                curAttrs[ak] = av.trim();
                addedAttr = true;
              }
            }
            if (addedAttr) {
              await this.prisma.variant.update({
                where: { id: v0.id },
                data: { attributes: curAttrs as Prisma.InputJsonValue },
              });
            }
          }

          await this.audit.log(
            ctx,
            'RESCAN_MISSING_CATALOG',
            'Product',
            p.id,
            { name: p.name, imageUrl: p.imageUrl, intelReviewPending: p.intelReviewPending },
            { source: candidate.source, filledFields },
          );

          updatedCount += 1;
          details.push({
            id: p.id,
            name: p.name,
            status: 'UPDATED',
            source: candidate.source,
            filledFields,
            imageUrl: realImageUrl,
          });
        }),
      );
    }

    return {
      processed: details.length,
      updated: updatedCount,
      skippedHasImage,
      notFound: notFoundCount,
      details,
    };
  }
}
