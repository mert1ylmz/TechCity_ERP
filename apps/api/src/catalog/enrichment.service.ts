import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isValidGs1, normalizeBarcode } from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { HepsiburadaService, MarketplaceProductData } from './hepsiburada.service';
import { invalidateCategoryCache } from './category-path';
import { buildProductSvgDataUri, TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';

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
  ) {}

  /** EAN barkod ile web arama motoru üzerinden ürün sayfası bulur ve pazaryeri ayrıştırıcısı ile çeker. */
  private async searchWebByBarcode(ean: string): Promise<Partial<EnrichmentCandidate> | null> {
    const clean = ean.trim();
    if (!/^\d{8,14}$/.test(clean)) return null;

    try {
      const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(clean)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return null;

      const html = await res.text();
      const headMatches = [...html.matchAll(/<h2[^>]*class="result__title"[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
      const snippetMatches = [...html.matchAll(/<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];

      if (headMatches.length === 0) return null;

      // En uygun e-ticaret / ürün linkini bulmayı dene
      for (let i = 0; i < Math.min(headMatches.length, 5); i++) {
        const rawHref = headMatches[i][1];
        let targetUrl = rawHref;
        const uddgMatch = rawHref.match(/uddg=([^&]+)/);
        if (uddgMatch) {
          try {
            targetUrl = decodeURIComponent(uddgMatch[1]);
          } catch {
            targetUrl = rawHref;
          }
        }

        const titleText = headMatches[i][2].replace(/<[^>]+>/g, '').trim();
        const snippetText = snippetMatches[i]?.[1]?.replace(/<[^>]+>/g, '').trim();

        // Eğer ürün sayfası linki ise (Amazon, Hepsiburada, Trendyol veya ürün sayfaları) detay çekmeyi dene
        if (targetUrl.startsWith('http') && !targetUrl.includes('duckduckgo.com')) {
          try {
            const pageData = await this.hb.fetchFromUrl(targetUrl);
            if (pageData && (pageData.name || pageData.imageUrl || pageData.description)) {
              return {
                title: pageData.name || titleText,
                model: pageData.model,
                description: pageData.description || snippetText,
                imageUrl: pageData.imageUrl,
                images: pageData.images,
                sourceUrl: pageData.sourceUrl || targetUrl,
                brand: pageData.brandName,
                categoryPath: pageData.categoryPath,
                attributes: pageData.attributes,
              };
            }
          } catch {
            // Sayfadan tam çekilemezse arama snippet'ini kullan
          }
        }

        // Sayfa açılamasa bile arama sonucu başlığı ve snippet'i varsa kullan
        if (titleText && titleText.length >= 5) {
          const cleanTitle = titleText
            .replace(/\s*[-|•]\s*(Amazon(?:\.com|\.com\.tr)?|Hepsiburada|Trendyol|eBay|AliExpress).*$/i, '')
            .trim();
          return {
            title: cleanTitle,
            description: snippetText || undefined,
            sourceUrl: targetUrl.startsWith('http') ? targetUrl : undefined,
          };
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
    },
  ): Promise<EnrichmentCandidate> {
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
      if (!candidate.brand || candidate.brand === 'Genel' || candidate.brand === 'Tanımsız') {
        if (intel.brand && intel.brand !== 'Genel') {
          candidate.brand = intel.brand;
        }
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

      // Açıklamayı olabildiğince açık ve detaylı hale getir
      if (!candidate.description || candidate.description.trim().length < 80) {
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

    // Görsel Garantisi: Eğer görsel (imageUrl) henüz yoksa pazaryeri isim aramasıyla gerçek görseli çekmeyi dene
    if (!candidate.imageUrl && typeof this.hb.searchByProductNameWeb === 'function') {
      const searchTitle = candidate.title || params.hints?.hintName || '';
      if (searchTitle.length >= 4) {
        const visualHit = await this.hb
          .searchByProductNameWeb(searchTitle, candidate.brand, candidate.model, params.hints?.hintName)
          .catch(() => null);
        if (visualHit && visualHit.imageUrl) {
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

    if (includeAsinDirect && asinCodes.length > 0) {
      for (const asin of asinCodes) {
        const asinHit =
          typeof this.hb.fetchAmazonByAsin === 'function'
            ? await this.hb.fetchAmazonByAsin(asin)
            : typeof this.hb.lookupAmazon === 'function'
              ? await this.hb.lookupAmazon(asin, hints?.hintName)
              : null;
        if (asinHit && (asinHit.name || asinHit.imageUrl || asinHit.description)) {
          steps.push(`✓ [Amazon ASIN]: ASIN (${asin}) doğrudan Amazon.com.tr ürün sayfasından (/dp/${asin}) çekildi`);
          return { data: asinHit, matchedVia: 'SELLER_CODE' };
        }
      }
      steps.push(`– [Amazon ASIN]: ASIN (${asinCodes[0]}) doğrudan sayfasından çekilemedi, alternatif kanallar deneniyor`);
    }

    if (typeof this.hb.searchAmazonByBarcodeWeb === 'function') {
      for (const ean of eanCodes) {
        const hit = await this.hb.searchAmazonByBarcodeWeb(ean, hints?.hintName);
        if (hit && (hit.name || hit.imageUrl || hit.description)) {
          steps.push(`✓ 4. Adım [Amazon Barkod]: EAN (${ean}) Amazon.com.tr kataloğunda bulundu`);
          return { data: hit, matchedVia: 'BARCODE' };
        }
      }
    }

    if (includeAsinDirect && hbSecondaryCodes.length > 0 && typeof this.hb.lookupAmazon === 'function') {
      for (const sc of hbSecondaryCodes) {
        if (/^[A-Z0-9]{10}$/i.test(sc) && !/^X00[A-Z0-9]{7}$/i.test(sc)) {
          const hit = await this.hb.lookupAmazon(sc, hints?.hintName);
          if (hit && (hit.name || hit.imageUrl || hit.description)) {
            steps.push(`✓ 4. Adım [Amazon ASIN]: ASIN (${sc}) Amazon.com.tr üzerinde bulundu`);
            return { data: hit, matchedVia: 'SELLER_CODE' };
          }
        }
      }
    }

    return null;
  }

  /**
   * Sıralı ve çapraz doğrulamalı ürün bilgisi arama (Kullanıcının belirlediği kesin sıra):
   * 0. ADIM (Öncelikli Amazon ASIN): Doğrudan B0... ASIN varsa `/dp/{ASIN}?psc=1` üzerinden çekme
   * 1. ADIM: Hepsiburada -> Barkod (EAN) ile arama (HB Merchant API + HB Web Barkod Arama)
   * 2. ADIM: Bulunamazsa -> Hepsiburada -> Satıcı Stok Kodu / HB Kodu (HBCV... / SKU) ile arama
   * 3. ADIM: Bulunamazsa -> Trendyol -> Barkod (ve Satıcı Stok Kodu) ile arama (Trendyol Resmi Satıcı API)
   * 4. ADIM: Bulunamazsa -> Amazon -> Yalnızca ASIN (/dp/{ASIN}) ve Barkod (EAN) ile arama (Amazon TR Web Arama)
   * 5. ADIM: Bulunamazsa -> Karakter Tamamlama & Türkçe Ürün Zekası + Garantili Görsel & Detay Tamamlama (HB & Amazon)
   * 6. ADIM: Bulunamazsa -> İnternet / Web Araması ve Harici EAN/GTIN veritabanı (Fallback)
   */
  async lookupCodes(
    codes: string[],
    hints?: { hintName?: string; brand?: string; category?: string; onlyTrendyol?: boolean; supplierChannel?: string },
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
      return candidate;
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
        steps.push(`✓ 1. Adım [HB Barkod]: EAN (${primaryEan}) Hepsiburada Merchant API'de bulundu`);
      } else {
        steps.push(`– 1. Adım [HB Barkod]: EAN (${primaryEan}) HB Merchant API'de bulunamadı, HB web araması deneniyor`);
        const webHit = await this.hb.searchByBarcodeWeb(primaryEan, hints?.hintName);
        if (webHit && (webHit.name || webHit.imageUrl)) {
          const webNorm = webHit.barcode ? normalizeBarcode(webHit.barcode).replace(/^0+/, '') : '';
          const eanNorm = normalizeBarcode(primaryEan).replace(/^0+/, '');
          if (webNorm && webNorm !== eanNorm) {
            steps.push(`⚠ 1. Adım [HB Barkod]: HB web araması farklı barkodlu ürün döndürdü (${webHit.barcode}), atlandı`);
          } else {
            eanResult = webHit;
            steps.push(`✓ 1. Adım [HB Barkod]: EAN (${primaryEan}) Hepsiburada barkod aramasında bulundu`);
          }
        } else {
          steps.push(`– 1. Adım [HB Barkod]: EAN (${primaryEan}) Hepsiburada'da bulunamadı`);
        }
      }
    }

    if (eanResult) {
      const candidate = this.toCandidate(eanResult, 'HIGH', steps, 'BARCODE');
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
    //          (Amazon.com.tr Barkod EAN ve Ürün Başlığı / İpucu ile arama)
    // ─────────────────────────────────────────────────────────────────────────
    if (!amazonSearchAttempted && typeof this.hb.searchAmazonByBarcodeWeb === 'function') {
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
    // 5. ADIM: (Pazaryerlerinde Bulunamazsa) -> Karakter Tamamlama & Türkçe Ürün Zekası
    //          + Pazaryeri Görsel & Detay Tamamlama (HB & Amazon)
    // ─────────────────────────────────────────────────────────────────────────
    const synthesized = this.turkishIntel.resolveProfile({
      barcode: primaryEan,
      materialCode: allSecondaryCodes[0],
      hintName: hints?.hintName,
      brand: hints?.brand,
      category: hints?.category,
    });

    if (synthesized && (synthesized.confidence === 'HIGH' || hints?.hintName?.trim())) {
      steps.push(
        `✓ 5. Adım [Karakter Tamamlama]: SAP 40-karakter tamamlama ve Türkçe ürün zekası uygulandı (${synthesized.source})`,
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
      });
    }

    // 6. İnternet / Web Araması ve Harici EAN/GTIN veritabanı (Son Fallback)
    for (const ean of eanCodes) {
      const webHit = await this.searchWebByBarcode(ean);
      if (webHit && (webHit.title || webHit.description)) {
        steps.push(`✓ EAN (${ean}) internet / web aramasında bulundu`);
        const candidate: EnrichmentCandidate = {
          ...webHit,
          barcode: normalizeBarcode(webHit.barcode || ean),
          matchedVia: 'BARCODE',
          source: `İnternet Barkod Araması (${ean})`,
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

    for (const ean of eanCodes) {
      const ext = await this.lookupExternalBarcode(ean);
      if (ext && (ext.title || ext.description || ext.brand)) {
        steps.push(`⚠ Yalnızca harici global barkod veritabanında (İngilizce) bulundu — kontrol önerilir`);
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
        if (refP.description || refP.imageUrl || refP.brand.name !== 'Tanımsız') {
          candidate = {
            title: refP.name,
            description: refP.description ?? undefined,
            imageUrl: refP.imageUrl ?? undefined,
            images: refP.images,
            sourceUrl: refP.sourceUrl ?? undefined,
            brand: refP.brand.name !== 'Tanımsız' ? refP.brand.name : undefined,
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
        brand: p.brand.name !== 'Tanımsız' ? p.brand.name : undefined,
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
    if (candidate.brand && p.brand.name === 'Tanımsız') {
      const b = await this.prisma.brand.upsert({
        where: { name: candidate.brand },
        update: {},
        create: { name: candidate.brand },
      });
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
}
