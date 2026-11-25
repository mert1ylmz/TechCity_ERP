import { BadRequestException, Injectable } from '@nestjs/common';
import { normalizeBarcode } from '@techcity/shared';

export interface MarketplaceProductData {
  name?: string;
  model?: string;
  description?: string;
  imageUrl?: string;
  images?: string[];
  brandName?: string;
  categoryPath?: string[]; // En üstten en alt (leaf) kategoriye kadar: ["Telefon", "Aksesuar", "Kulaklık"]
  attributes?: Record<string, string>; // Renk, Cins, Bağlantı Tipi, Güç vb. tanımlayıcı özellikler
  sourceUrl?: string;
  hbSku?: string;
  barcode?: string;
  source: string;
}

export interface HbCategoryItem {
  categoryId: number;
  name: string;
  displayName?: string;
  parentCategoryId?: number;
  paths: string[];
  leaf?: boolean;
  status?: string;
  available?: boolean;
}

function stripInvisibleChars(val: string): string {
  return val.replace(/[\u200B-\u200F\uFEFF]/g, '').trim();
}

export function isAmazonAsin(code: string): boolean {
  return /^B[0-9][A-Z0-9]{8}$/i.test(stripInvisibleChars(code));
}

const CP1252_EXTRA_BYTES: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

export function repairTurkishMojibake(raw: string): string {
  if (!raw) return raw;
  const hasPattern =
    /(?:Ã[\x80-\xBF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A\u20AC\u2122]|Ä[\x80-\xBF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A\u20AC\u2122]|Å[\x80-\xBF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A\u20AC\u2122])/;
  if (!hasPattern.test(raw)) {
    return raw;
  }
  return raw.replace(/\S+/g, (tok) => {
    if (!hasPattern.test(tok)) return tok;
    try {
      const bytes: number[] = [];
      for (let i = 0; i < tok.length; i++) {
        const code = tok.charCodeAt(i);
        if (code <= 0xff) {
          bytes.push(code);
        } else if (CP1252_EXTRA_BYTES[code] !== undefined) {
          bytes.push(CP1252_EXTRA_BYTES[code]);
        } else {
          return tok;
        }
      }
      const repaired = Buffer.from(bytes).toString('utf8');
      if (!repaired.includes('\uFFFD')) return repaired;
    } catch {
      // yoksay
    }
    return tok;
  });
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ndash;|&mdash;/gi, '-')
    .replace(/&hellip;/gi, '...')
    .replace(/&rlm;|&lrm;|&zwnj;|&zwj;/gi, '')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, num) => {
      const cp = Number(num);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/[\u200B-\u200F\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractAmazonSearchAsins(html: string): { asin: string; slug: string }[] {
  if (/(?:için\s+sonuç\s+bulunamadı|Sonuç\s+bulunamadı|No\s+results\s+for)/i.test(html)) {
    return [];
  }

  const organic = new Map<string, string>();
  const sponsored = new Map<string, string>();
  const divRegex = /<div\b[^>]*data-component-type=["']s-search-result["'][^>]*>/gi;
  let dm: RegExpExecArray | null;
  let hasSearchResultCards = false;
  while ((dm = divRegex.exec(html)) !== null) {
    hasSearchResultCards = true;
    const tag = dm[0];
    const asinMatch = /\bdata-asin=["'](B[0-9][A-Z0-9]{8}|\d{9}[\dX])["']/i.exec(tag);
    if (!asinMatch) continue;
    const asin = asinMatch[1].toUpperCase();
    const isAd = /\bAdHolder\b/i.test(tag);
    if (isAd) {
      if (!organic.has(asin) && !sponsored.has(asin)) sponsored.set(asin, '');
    } else {
      if (!organic.has(asin)) organic.set(asin, '');
      sponsored.delete(asin);
    }
  }

  // Fallback: kart özniteliği önce data-asin, sonra data-component-type sırasındaysa zaten yukarıdaki <div[^>]*...> yakalar;
  // yine de s-search-result içermeyen sadeleştirilmiş/DDG HTML için yalnızca <a href=".../dp/ASIN"> bağlantılarına izin ver.
  if (hasSearchResultCards) {
    const hrefRegex =
      /href=["'](?:https?:\/\/www\.amazon\.com(?:\.tr)?)?(\/([^"']*?)\/dp\/(B[0-9][A-Z0-9]{8}|\d{9}[\dX])(?:[/?#"']|$))/gi;
    let hm: RegExpExecArray | null;
    while ((hm = hrefRegex.exec(html)) !== null) {
      const rawHref = decodeHtmlEntities(hm[1]);
      if (rawHref.includes('#customerReviews')) continue;
      const slug = hm[2] || '';
      const asin = hm[3].toUpperCase();
      if (organic.has(asin) && !organic.get(asin)) {
        organic.set(asin, slug);
      } else if (sponsored.has(asin) && !sponsored.get(asin)) {
        sponsored.set(asin, slug);
      }
    }
    return [
      ...[...organic.entries()].map(([asin, slug]) => ({ asin, slug })),
      ...[...sponsored.entries()].map(([asin, slug]) => ({ asin, slug })),
    ];
  }

  if (!html.includes('s-search-result')) {
    const fallbackHrefRegex =
      /href=["'](?:https?:\/\/www\.amazon\.com(?:\.tr)?)?(\/(?:([^"']*?)\/)?dp\/(B[0-9][A-Z0-9]{8}|\d{9}[\dX])(?:[/?#"']|$))/gi;
    let fhm: RegExpExecArray | null;
    while ((fhm = fallbackHrefRegex.exec(html)) !== null) {
      const rawHref = decodeHtmlEntities(fhm[1]);
      if (rawHref.includes('#customerReviews')) continue;
      const slug = fhm[2] || '';
      const asin = fhm[3].toUpperCase();
      if (!organic.has(asin) || !organic.get(asin)) {
        organic.set(asin, slug);
      }
    }
  }

  return [...organic.entries()].map(([asin, slug]) => ({ asin, slug }));
}

function cleanMarketplaceTitle(raw?: string): string | undefined {
  if (!raw) return undefined;
  const decoded = decodeHtmlEntities(raw)
    .replace(/^Amazon(?:\.com\.tr)?:\s*/i, '')
    .replace(/\s*:\s*Amazon(?:\.com\.tr)?(?:\s*:.*)?$/i, '')
    .replace(/\s*[-|•]\s*(Hepsiburada(?:\.com)?|Trendyol|Amazon(?:\.com\.tr)?)(?:\s*[-|•].*)?$/i, '')
    .replace(/\s*(?:[-|•]\s*)?Fiyat[ıi](?:\s+ve\s+Özellikleri)?$/i, '')
    .trim();
  if (!decoded || /^(hepsiburada|trendyol|amazon)$/i.test(decoded)) return undefined;
  return decoded;
}

function pickBestTitle(...candidates: (string | undefined)[]): string | undefined {
  const valid = candidates.map((c) => cleanMarketplaceTitle(c)).filter((c): c is string => Boolean(c && c.length >= 2));
  if (valid.length === 0) return undefined;
  // Tam başlığı seç: sonunda "-" ile yarım kesilmiş başlıkları elerken en uzun ve eksiksiz olanı tercih et
  valid.sort((a, b) => {
    const aIncomplete = /[-–—]\s*$/.test(a) ? 1 : 0;
    const bIncomplete = /[-–—]\s*$/.test(b) ? 1 : 0;
    if (aIncomplete !== bIncomplete) return aIncomplete - bIncomplete;
    return b.length - a.length;
  });
  return valid[0];
}

interface HbMerchantProduct {
  hbSku?: string;
  merchantSku?: string;
  barcode?: string;
  productName?: string;
  brand?: string;
  categoryName?: string;
  categoryId?: number;
  description?: string;
  images?: string[];
  imageUrl?: string;
}

/** HTML içinden JSON-LD bloklarını ve OpenGraph etiketlerini güvenli şekilde ayrıştırır. */
export function parseHtmlMarketplaceProduct(html: string, url: string): MarketplaceProductData | null {
  const isAmazonUrl = /(?:^|\.)amazon\./i.test(url);
  const amazonTitleMatch = /<span[^>]*id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i.exec(html);

  // Amazon yetişkin içerik uyarısı / CAPTCHA / oturum kapısı koruması
  if (isAmazonUrl) {
    const isBlockedUrl = /\/black-curtain\/|\/errors\/validateCaptcha|\/ap\/signin/i.test(url);
    const hasBlockContent =
      !amazonTitleMatch &&
      /(?:validateCaptcha|api-services-support@amazon|Uyarı:\s*Yetişkinlere\s*Yönelik\s*İçerik)/i.test(html);
    if (isBlockedUrl || hasBlockContent) {
      return null;
    }
  }

  const result: MarketplaceProductData = {
    sourceUrl: url,
    source: url.includes('hepsiburada.com')
      ? 'Hepsiburada Sayfa Linki'
      : url.includes('trendyol.com')
        ? 'Trendyol Sayfa Linki'
        : isAmazonUrl
          ? 'Amazon Sayfa Linki'
          : 'Pazaryeri Sayfa Linki',
  };

  const hbMatch = url.match(/-(?:p|pm)-([A-Z0-9]{8,})/i) ?? url.match(/\b(HB(?:CV|V)[A-Z0-9]+)\b/i);
  if (hbMatch) result.hbSku = hbMatch[1].toUpperCase();

  const amazonAsinMatch = url.match(/(?:\/dp\/|\/gp\/product\/)([A-Z0-9]{10})/i) ?? html.match(/data-asin=["']([A-Z0-9]{10})["']/i);
  if (amazonAsinMatch) {
    if (!result.hbSku) result.hbSku = amazonAsinMatch[1].toUpperCase();
  }

  const extractBalancedDiv = (startRegex: RegExp, maxSpan = 40000): string | null => {
    const m = startRegex.exec(html);
    if (!m) return null;
    const startIdx = m.index + m[0].length;
    let depth = 1;
    const tagRegex = /<\/?div\b[^>]*>/gi;
    tagRegex.lastIndex = startIdx;
    let t: RegExpExecArray | null;
    while ((t = tagRegex.exec(html)) !== null) {
      if (t[0].startsWith('</')) depth -= 1;
      else depth += 1;
      if (depth === 0) {
        return html.slice(startIdx, t.index);
      }
      if (t.index - startIdx > maxSpan) break;
    }
    return html.slice(startIdx, startIdx + maxSpan);
  };

  const titleCandidates: (string | undefined)[] = [];
  const attrs: Record<string, string> = {};
  const addAttr = (k: unknown, v: unknown) => {
    if (typeof k !== 'string' || typeof v !== 'string') return;
    const key = decodeHtmlEntities(k).replace(/[:：]+$/, '').trim();
    const val = decodeHtmlEntities(v).trim();
    if (key.length >= 2 && key.length <= 50 && val.length >= 1 && val.length <= 120 && !/^[-—]+$/.test(val)) {
      if (!attrs[key]) attrs[key] = val;
    }
  };

  // 1. JSON-LD bloklarını tara
  let hasProductJsonLd = false;
  const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = ldRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const nodes = Array.isArray(parsed) ? parsed : parsed['@graph'] ? parsed['@graph'] : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const type = String(node['@type'] ?? '').toLowerCase();
        if (type === 'product') {
          hasProductJsonLd = true;
          if (typeof node.name === 'string') titleCandidates.push(node.name);
          if (typeof node.description === 'string' && !result.description) {
            result.description = decodeHtmlEntities(node.description);
          }
          if (typeof node.model === 'string' && node.model.trim() && !result.model) result.model = node.model.trim();
          else if (typeof node.mpn === 'string' && node.mpn.trim() && !result.model) result.model = node.mpn.trim();
          if (typeof node.color === 'string') addAttr('Renk', node.color);
          if (typeof node.material === 'string') addAttr('Malzeme', node.material);
          if (typeof node.size === 'string') addAttr('Boyut / Ebat', node.size);
          if (Array.isArray(node.additionalProperty)) {
            for (const prop of node.additionalProperty) {
              if (prop && typeof prop === 'object') {
                addAttr((prop as { name?: string }).name, String((prop as { value?: unknown }).value ?? ''));
              }
            }
          }
          if (node.brand) {
            const b = typeof node.brand === 'string' ? node.brand : node.brand.name;
            if (typeof b === 'string' && b.trim() && !result.brandName) result.brandName = b.trim();
          }
          if (node.image) {
            const imgs = (Array.isArray(node.image) ? node.image : [node.image])
              .map((img: unknown) => (typeof img === 'string' ? img : (img as { url?: string })?.url))
              .filter((u: string | undefined): u is string => Boolean(u && u.startsWith('http')));
            if (imgs.length > 0) {
              result.images = [...new Set([...(result.images ?? []), ...imgs])];
              result.imageUrl = result.imageUrl ?? imgs[0];
            }
          }
          if (typeof node.gtin13 === 'string') result.barcode = normalizeBarcode(node.gtin13);
          else if (typeof node.gtin === 'string') result.barcode = normalizeBarcode(node.gtin);
          if (typeof node.category === 'string' && !result.categoryPath?.length) {
            result.categoryPath = node.category
              .split(/[>/›]/)
              .map((s: string) => s.trim())
              .filter(Boolean);
          }
        } else if (type === 'breadcrumblist' && Array.isArray(node.itemListElement)) {
          const crumbs = node.itemListElement
            .map((el: { name?: string; item?: { name?: string } }) => el.name ?? el.item?.name)
            .filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s: string) => s.trim())
            .filter((s: string) => !['anasayfa', 'ana sayfa', 'home', 'hepsiburada'].includes(s.toLowerCase()));
          if (crumbs.length > (result.categoryPath?.length ?? 0)) {
            result.categoryPath = crumbs;
          }
        } else if (
          type === 'webpage' &&
          node.breadcrumb &&
          typeof node.breadcrumb === 'object' &&
          Array.isArray(node.breadcrumb.itemListElement)
        ) {
          const crumbs = node.breadcrumb.itemListElement
            .map((el: { name?: string; item?: { name?: string } }) => el.name ?? el.item?.name)
            .filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s: string) => s.trim())
            .filter((s: string) => !['anasayfa', 'ana sayfa', 'home', 'hepsiburada'].includes(s.toLowerCase()));
          if (crumbs.length > (result.categoryPath?.length ?? 0)) {
            result.categoryPath = crumbs;
          }
        }
      }
    } catch {
      // Hatalı JSON-LD bloğunu yoksay
    }
  }

  // 2. OpenGraph meta, <h1> ve <title> adayları
  const getMeta = (prop: string): string | undefined => {
    const r1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i');
    const r2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i');
    return (r1.exec(html)?.[1] ?? r2.exec(html)?.[1])?.trim();
  };

  // Amazon breadcrumbs
  if (isAmazonUrl) {
    const amazonBreadcrumbs = extractBalancedDiv(
      /<div[^>]*id=["']wayfinding-breadcrumbs_(?:feature_div|container)["'][^>]*>/i,
      15000,
    );
    if (amazonBreadcrumbs) {
      const crumbItems = [...amazonBreadcrumbs.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')).trim())
        .filter((s) => s.length > 0 && !['ana sayfa', 'anasayfa', 'home', 'amazon'].includes(s.toLowerCase()));
      if (crumbItems.length > (result.categoryPath?.length ?? 0)) {
        result.categoryPath = crumbItems;
      }
    }
  }

  const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1Match?.[1]) {
    titleCandidates.push(h1Match[1].replace(/<[^>]+>/g, ' '));
  }
  if (amazonTitleMatch?.[1]) {
    titleCandidates.push(amazonTitleMatch[1].replace(/<[^>]+>/g, ' '));
  }
  titleCandidates.push(getMeta('og:title'), getMeta('twitter:title'));
  const titleTagMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleTagMatch?.[1]) titleCandidates.push(titleTagMatch[1]);

  if (isAmazonUrl && amazonTitleMatch?.[1]) {
    const directAmazonTitle = cleanMarketplaceTitle(amazonTitleMatch[1].replace(/<[^>]+>/g, ' '));
    if (directAmazonTitle && directAmazonTitle.length >= 2) {
      result.name = directAmazonTitle;
    }
  }
  if (!result.name) {
    result.name = pickBestTitle(...titleCandidates);
  }

  if (result.name && result.categoryPath && result.categoryPath.length > 0) {
    const last = result.categoryPath[result.categoryPath.length - 1];
    if (last.toLowerCase() === result.name.toLowerCase()) {
      result.categoryPath.pop();
    }
  }

  // 2b. Zengin ürün açıklaması (HTML blokları + gömülü JSON) ve OpenGraph / JSON-LD karşılaştırması
  const descCandidates: string[] = [];
  if (result.description) descCandidates.push(result.description);

  const htmlToText = (rawHtml: string) => {
    const withImgs = rawHtml.replace(
      /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi,
      (_, rawSrc: string) => {
        const src = rawSrc.trim();
        if (!/^https?:\/\//i.test(src) || /\.svg(?:\?|$)/i.test(src)) return ' ';
        return `\n![Ürün Açıklama Görseli](${src})\n`;
      },
    );
    return decodeHtmlEntities(
      withImgs
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, ' '),
    )
      .replace(/(!\[[^\]]*\]\([^)]+\))/g, '\n$1\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  const descBlockHtml = extractBalancedDiv(
    /<div[^>]+(?:id=["']productDescriptionContent["']|class=["'][^"']*productDescriptionContent[^"']*["']|data-test-id=["']product-description["'])[^>]*>/i,
  );
  if (descBlockHtml) {
    const txt = htmlToText(descBlockHtml);
    if (txt.length >= 20) descCandidates.push(txt);
  }

  // Amazon kitap açıklaması (#bookDescription_feature_div) ve standart #productDescription
  const bookDescBlock = extractBalancedDiv(/<div[^>]*id=["']bookDescription_feature_div["'][^>]*>/i, 20000);
  if (bookDescBlock) {
    const txt = htmlToText(bookDescBlock)
      .replace(/\s*(?:Devamını oku|Daha az oku|Read more|Read less)\s*$/i, '')
      .trim();
    if (txt.length >= 20) descCandidates.push(txt);
  }
  const amazonProdDesc = extractBalancedDiv(/<div[^>]*id=["']productDescription["'][^>]*>/i, 20000);
  if (amazonProdDesc) {
    const txt = htmlToText(amazonProdDesc);
    if (txt.length >= 20) descCandidates.push(txt);
  }

  // Amazon feature bullets (Madde imleri)
  const bulletBlock = extractBalancedDiv(/<div[^>]*id=["']feature-bullets["'][^>]*>/i, 20000);
  if (bulletBlock) {
    const bullets = [...bulletBlock.matchAll(/<span[^>]*class=["'][^"']*a-list-item[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)]
      .map((m) => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')).trim())
      .filter(
        (s) =>
          s.length >= 10 &&
          !s.includes('JavaScript') &&
          !s.includes('function(') &&
          !/^(?:Bu ürün hakkında|Daha fazla ürün bilgisi göster|About this item|Info zu diesem Artikel|À propos de cet article|Informazioni su questo articolo|Acerca de este producto)$/i.test(
            s,
          ),
      );
    if (bullets.length > 0) {
      descCandidates.push(bullets.map((b) => `• ${b}`).join('\n\n'));
    }
  }

  const prodDescDiv = extractBalancedDiv(/<div[^>]*id=["']productDescription["'][^>]*>/i);
  if (prodDescDiv) {
    const txt = htmlToText(prodDescDiv);
    if (txt.length >= 20) descCandidates.push(txt);
  }

  const richJsonMatch = /"(?:productDescription|richDescription|fullDescription)"\s*:\s*"((?:[^"\\]|\\.){30,12000})"/i.exec(
    html,
  );
  if (richJsonMatch?.[1]) {
    try {
      const unescaped = JSON.parse(`"${richJsonMatch[1]}"`) as string;
      const txt = htmlToText(unescaped);
      if (txt.length >= 20) descCandidates.push(txt);
    } catch {
      // yoksay
    }
  }

  const ogDesc = getMeta('og:description') ?? getMeta('description');
  if (ogDesc) descCandidates.push(decodeHtmlEntities(ogDesc));

  const validDescs = descCandidates.filter((d) => d.length >= 10);
  if (validDescs.length > 0) {
    validDescs.sort((a, b) => b.length - a.length);
    result.description = validDescs[0];
  }

  // HTML içerisindeki yüksek çözünürlüklü ürün galerisi görsellerini de topla (Hepsiburada + Amazon)
  const galleryRegex = /https:\/\/productimages\.hepsiburada\.net\/s\/\d+\/\d+(?:-\d+)?\/\d+\.jpg(?:\?[^"'\s<>]*)?(?:\/format:webp)?/gi;
  const htmlGalleryImgs = [...new Set((html.match(galleryRegex) ?? []).map((u) => u.trim()))];
  if (htmlGalleryImgs.length > 0) {
    result.images = [...new Set([...(result.images ?? []), ...htmlGalleryImgs])].slice(0, 8);
    if (!result.imageUrl) {
      result.imageUrl = result.images[0];
    }
  }

  // Amazon görselleri (data-a-dynamic-image, data-old-hires, landingImage ve m.media-amazon.com)
  const isAmazonThumbOrUi = (u: string) =>
    /(?:_SS40_|_AC_SR38_|_SX38_|_SY50_|_US40_|_CR,0,0,|_SR38,50_|_AC_US40_|grey-pixel|play-icon)/i.test(u);
  const amazonDynamicMatch = /data-a-dynamic-image=["'](\{[\s\S]*?\})["']/i.exec(html);
  if (amazonDynamicMatch?.[1]) {
    try {
      const dynamicImgs = JSON.parse(decodeHtmlEntities(amazonDynamicMatch[1]));
      const keys = Object.keys(dynamicImgs).filter((k) => k.startsWith('http') && !isAmazonThumbOrUi(k));
      if (keys.length > 0) {
        result.images = [...new Set([...(result.images ?? []), ...keys])].slice(0, 8);
        if (!result.imageUrl) result.imageUrl = keys[0];
      }
    } catch {
      // yoksay
    }
  }
  const oldHiresMatch = /data-old-hires=["']([^"']+)["']/i.exec(html);
  if (oldHiresMatch?.[1] && oldHiresMatch[1].startsWith('http') && !isAmazonThumbOrUi(oldHiresMatch[1])) {
    result.imageUrl = oldHiresMatch[1];
    result.images = [oldHiresMatch[1], ...(result.images ?? [])].slice(0, 8);
  }
  const landingImgMatch = /<img[^>]*id=["']landingImage["'][^>]*src=["']([^"']+)["']/i.exec(html);
  if (landingImgMatch?.[1] && landingImgMatch[1].startsWith('http') && !isAmazonThumbOrUi(landingImgMatch[1])) {
    if (!result.imageUrl) result.imageUrl = landingImgMatch[1];
    result.images = [...new Set([...(result.images ?? []), landingImgMatch[1]])].slice(0, 8);
  }
  const amazonMediaRegex = /https:\/\/m\.media-amazon\.com\/images\/I\/[A-Za-z0-9%_+-]+\.(?:jpg|jpeg|png|webp)/gi;
  const rawAmazonImgs = [...new Set(html.match(amazonMediaRegex) ?? [])].filter((u) => !isAmazonThumbOrUi(u));
  if (rawAmazonImgs.length > 0) {
    result.images = [...new Set([...(result.images ?? []), ...rawAmazonImgs])].slice(0, 8);
    if (!result.imageUrl) result.imageUrl = result.images[0];
  }

  if (!result.imageUrl) {
    const ogImg = getMeta('og:image');
    if (ogImg && ogImg.startsWith('http')) {
      result.imageUrl = ogImg;
      result.images = [ogImg];
    }
  }

  // 3. HTML teknik özellik tablolarından, listelerden ve gömülü JSON alanlarından tanımlayıcı özellikleri çıkar
  const ignoredAttrKeys =
    /^(stok adedi|stok kodu|satıcı|kargo|değerlendirme|puan|yorum|fiyat|non-segmented-price|müşteri yorumları|en çok satanlar(?:\s+sıralaması)?|ilk kullanılabilirlik tarihi|garanti ve destek|üretici tarafından sonlandırıldı|asin|customer reviews|best sellers rank|amazon best sellers rank|date first available|is discontinued by manufacturer|warranty & support|feedback|durchschnittliche kundenbewertung|amazon bestseller-rang|im angebot von amazon(?:\.[a-z.]+)? seit|auslaufartikel|moyenne des commentaires client|classement des meilleures ventes d'amazon|date de mise en ligne|media recensioni|posizione nella classifica bestseller|disponibile su amazon|valoración media de los clientes|clasificación en los más vendidos de amazon|producto en amazon(?:\.[a-z.]+)? desde)$/i;
  const safeAddAttr = (k: unknown, v: unknown) => {
    if (typeof k !== 'string' || typeof v !== 'string') return;
    const key = decodeHtmlEntities(k).replace(/[:：]+$/, '').trim();
    if (!key || /^\d+$/.test(key) || /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(key) || ignoredAttrKeys.test(key)) return;
    addAttr(key, v);
  };

  if (isAmazonUrl) {
    const overviewDiv = extractBalancedDiv(/<div[^>]*id=["']productOverview_feature_div["'][^>]*>/i, 20000);
    if (overviewDiv) {
      const ovRowRegex = /<tr[^>]*>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/gi;
      let ovMatch: RegExpExecArray | null;
      while ((ovMatch = ovRowRegex.exec(overviewDiv)) !== null && Object.keys(attrs).length < 30) {
        safeAddAttr(ovMatch[1].replace(/<[^>]+>/g, ' '), ovMatch[2].replace(/<[^>]+>/g, ' '));
      }
    }

    const prodDetailsDiv = extractBalancedDiv(/<div[^>]*id=["']prodDetails["'][^>]*>/i, 50000);
    if (prodDetailsDiv) {
      const pdRowRegex = /<tr[^>]*>\s*<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi;
      let pdMatch: RegExpExecArray | null;
      while ((pdMatch = pdRowRegex.exec(prodDetailsDiv)) !== null && Object.keys(attrs).length < 30) {
        safeAddAttr(pdMatch[1].replace(/<[^>]+>/g, ' '), pdMatch[2].replace(/<[^>]+>/g, ' '));
      }
    }

    const detailBulletsDiv = extractBalancedDiv(/<div[^>]*id=["']detailBullets_feature_div["'][^>]*>/i, 20000);
    if (detailBulletsDiv) {
      const dbRegex =
        /<li[^>]*>[\s\S]*?<span[^>]*class=["'][^"']*a-text-bold[^"']*["'][^>]*>([\s\S]*?)<\/span>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/gi;
      let dbMatch: RegExpExecArray | null;
      while ((dbMatch = dbRegex.exec(detailBulletsDiv)) !== null && Object.keys(attrs).length < 30) {
        safeAddAttr(dbMatch[1].replace(/<[^>]+>/g, ' '), dbMatch[2].replace(/<[^>]+>/g, ' '));
      }
    }

    if (!result.brandName) {
      if (attrs['Marka'] || attrs['Brand'] || attrs['Marke'] || attrs['Marque'] || attrs['Marca']) {
        result.brandName = attrs['Marka'] || attrs['Brand'] || attrs['Marke'] || attrs['Marque'] || attrs['Marca'];
      } else {
        const amazonBrandMatch =
          /<a[^>]*id=["']bylineInfo["'][^>]*>([\s\S]*?)<\/a>/i.exec(html) ||
          /<(?:span|td)[^>]*id=["']brand["'][^>]*>([\s\S]*?)<\/(?:span|td)>/i.exec(html);
        if (amazonBrandMatch?.[1]) {
          const cleanBrand = decodeHtmlEntities(
            amazonBrandMatch[1].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' '),
          )
            .replace(/^(?:Marka|Brand|Marke|Marque|Marca):\s*/i, '')
            .replace(/^(?:Visit\s+the|Besuchen\s+Sie\s+den|Visiter\s+la\s+boutique|Visita\s+lo\s+Store\s+di|Visita\s+la\s+tienda\s+de)\s+/i, '')
            .replace(/^(?:Ziyaret\s+Et|Mağaza):\s*/i, '')
            .replace(
              /\s*(?:Store['’]?u\s+ziyaret\s+edin|Mağazasını\s+ziyaret\s+edin|ziyaret\s+edin|Store['’]?u|-?Store|Store|Mağazası|Brand|Boutique)\s*$/i,
              '',
            )
            .trim();
          if (cleanBrand.length >= 2 && cleanBrand.length <= 50) {
            result.brandName = cleanBrand;
          }
        }
      }
    }
  } else {
    const rowRegex = /<tr[^>]*>\s*<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      safeAddAttr(rowMatch[1].replace(/<[^>]+>/g, ' '), rowMatch[2].replace(/<[^>]+>/g, ' '));
    }

    const dlRegex = /<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi;
    let dlMatch: RegExpExecArray | null;
    while ((dlMatch = dlRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      safeAddAttr(dlMatch[1].replace(/<[^>]+>/g, ' '), dlMatch[2].replace(/<[^>]+>/g, ' '));
    }

    const liSpecRegex =
      /<li[^>]*>\s*<(?:span|div)[^>]*>([\s\S]{2,80}?)<\/(?:span|div)>\s*<(?:span|div|strong|a)[^>]*>([\s\S]{1,120}?)<\/(?:span|div|strong|a)>\s*<\/li>/gi;
    let liMatch: RegExpExecArray | null;
    while ((liMatch = liSpecRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      safeAddAttr(liMatch[1].replace(/<[^>]+>/g, ' '), liMatch[2].replace(/<[^>]+>/g, ' '));
    }

    // Hepsiburada "Ürün özellikleri" ve "Diğer" HTML bölümündeki 2 sütunlu div/span çiftlerini tara
    const specHeadingRegex = /(?:Ürün\s*[Öö]zellikleri|>Diğer<)/gi;
    let shMatch: RegExpExecArray | null;
    while ((shMatch = specHeadingRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      const specSlice = html.slice(shMatch.index, shMatch.index + 15000);
      const pairDivRegex =
        /<(?:div|li)[^>]*>\s*<(?:div|span)[^>]*>([\s\S]{2,150}?)<\/(?:div|span)>\s*<(?:div|span|a)[^>]*>([\s\S]{1,200}?)<\/(?:div|span|a)>\s*<\/(?:div|li)>/gi;
      let pdMatch: RegExpExecArray | null;
      while ((pdMatch = pairDivRegex.exec(specSlice)) !== null && Object.keys(attrs).length < 30) {
        const k = pdMatch[1].replace(/<[^>]+>/g, ' ');
        const v = pdMatch[2].replace(/<[^>]+>/g, ' ');
        safeAddAttr(k, v);
      }
    }

    const jsonPropRegex =
      /"(?:propertyName|displayName|attributeName)"\s*:\s*"([^"\\]{2,50})"\s*,[^}]{0,120}?"(?:value|propertyValue|displayValue|attributeValue)"\s*:\s*(?:"([^"\\]{1,120})"|(\d+(?:\.\d+)?))/g;
    let jpMatch: RegExpExecArray | null;
    while ((jpMatch = jsonPropRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      safeAddAttr(jpMatch[1], jpMatch[2] ?? jpMatch[3]);
    }

    const jsonPropRevRegex =
      /"(?:value|propertyValue|displayValue|attributeValue)"\s*:\s*(?:"([^"\\]{1,120})"|(\d+(?:\.\d+)?))\s*,[^}]{0,120}?"(?:propertyName|displayName|attributeName)"\s*:\s*"([^"\\]{2,50})"/g;
    let jprMatch: RegExpExecArray | null;
    while ((jprMatch = jsonPropRevRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      safeAddAttr(jprMatch[3], jprMatch[1] ?? jprMatch[2]);
    }

    const jsonArrayPropRegex =
      /"(?:propertyName|displayName|attributeName)"\s*:\s*"([^"\\]{2,50})"\s*,[^}]{0,120}?"values"\s*:\s*\[\s*"([^"\\]{1,120})"/g;
    let japMatch: RegExpExecArray | null;
    while ((japMatch = jsonArrayPropRegex.exec(html)) !== null && Object.keys(attrs).length < 30) {
      safeAddAttr(japMatch[1], japMatch[2]);
    }
  }
  if (Object.keys(attrs).length > 0) {
    result.attributes = attrs;
    if (!result.model) {
      result.model =
        attrs['Ürün Model Numarası'] ||
        attrs['Model Numarası'] ||
        attrs['Model Adı'] ||
        attrs['Item model number'] ||
        attrs['Modellnummer'] ||
        attrs['Model Number'] ||
        attrs['Model Name'] ||
        attrs['Modellname'] ||
        attrs['Numéro du modèle'] ||
        attrs['Numero modello articolo'];
    }
  }

  if (!result.name && !result.description && !result.imageUrl) return null;

  // Kategori / liste sayfası koruması: Hepsiburada ve Amazon liste/arama sayfaları için koruma
  const isProductUrl =
    /-(?:p|pm)-[A-Z0-9]+/i.test(url) ||
    /\/(?:dp|gp\/product)\/[A-Z0-9]{10}/i.test(url) ||
    /\b[a-z0-9-]+-p-\d+/i.test(url);
  const isCategoryUrl = !isProductUrl && (/-c-\d+(?:[/?#]|$)/i.test(url) || /\/ara(?:\?|$)/i.test(url) || /\/s\?k=/i.test(url));
  const looksLikeCategoryTitle =
    Boolean(result.name) &&
    /(?:^En Ucuz\b|\bModelleri$|\bÇeşitleri$|%\d+\s*indirim)/i.test(result.name!);
  if (isCategoryUrl || (!hasProductJsonLd && !isProductUrl && looksLikeCategoryTitle)) {
    return null;
  }

  return result;
}

export const ALLOWED_MARKETPLACE_DOMAINS = [
  'hepsiburada.com',
  'trendyol.com',
  'amazon.com.tr',
  'amazon.com',
  'amazon.de',
  'amazon.co.uk',
  'amazon.fr',
  'amazon.it',
  'amazon.es',
  'amazon.nl',
  'amazon.se',
  'amazon.pl',
  'amazon.ca',
  'amazon.co.jp',
  'amazon.com.be',
  'amazon.com.au',
  'amazon.ae',
  'idefix.com',
  'pttavm.com',
  'n11.com',
  'ebay.com',
  'ebay.de',
  'ebay.co.uk',
];

export function mergeMarketplaceData(
  primary: MarketplaceProductData | null,
  secondary: MarketplaceProductData | null,
): MarketplaceProductData | null {
  if (!primary && !secondary) return null;
  if (!primary) return secondary;
  if (!secondary) return primary;

  const images = [
    ...new Set([
      ...(primary.images || (primary.imageUrl ? [primary.imageUrl] : [])),
      ...(secondary.images || (secondary.imageUrl ? [secondary.imageUrl] : [])),
    ]),
  ].slice(0, 5);

  const desc =
    (secondary.description?.length ?? 0) > (primary.description?.length ?? 0)
      ? secondary.description
      : primary.description;

  const attributes = {
    ...(secondary.attributes || {}),
    ...(primary.attributes || {}),
  };

  return {
    name: primary.name || secondary.name,
    model: primary.model || secondary.model,
    brandName: primary.brandName || secondary.brandName,
    categoryPath: primary.categoryPath?.length ? primary.categoryPath : secondary.categoryPath,
    description: desc,
    imageUrl: images[0] || primary.imageUrl || secondary.imageUrl,
    images: images.length > 0 ? images : undefined,
    barcode: primary.barcode || secondary.barcode,
    hbSku: primary.hbSku || secondary.hbSku,
    sourceUrl: primary.sourceUrl || secondary.sourceUrl,
    attributes: Object.keys(attributes).length > 0 ? attributes : undefined,
    source: `${primary.source} & ${secondary.source}`,
  };
}

export function isPublicSafeUrl(url: URL): boolean {
  if (!['http:', 'https:'].includes(url.protocol)) {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  // IP adresi, localhost, yerel ağ ve portlu dahili istekleri kesinlikle engelle (SSRF koruması)
  if (
    /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.includes(':') ||
    (url.port && url.port !== '80' && url.port !== '443')
  ) {
    return false;
  }
  return true;
}

export function isAllowedMarketplaceUrl(url: URL): boolean {
  if (!isPublicSafeUrl(url)) return false;
  const hostname = url.hostname.toLowerCase();
  return ALLOWED_MARKETPLACE_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith('.' + domain),
  );
}

function toAsciiSlugTokens(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !['ile', 'uyumlu', 'icin', 've', 'seri', 'series'].includes(t));
}

const GENERIC_STOP_WORDS = new Set([
  'turkiye',
  'turk',
  'turkey',
  'garantili',
  'garanti',
  'garantisi',
  'ithalatci',
  'distributor',
  'orijinal',
  'original',
  'dahil',
  'ozel',
  'adet',
  'paket',
  'yeni',
  'model',
  'modelleri',
  'serisi',
  'seri',
  'renk',
  'siyah',
  'black',
  'beyaz',
  'white',
  'gri',
  'gray',
  'grey',
  'mavi',
  'blue',
  'gold',
  'altin',
  'gumus',
  'silver',
  'pro',
  'max',
  'plus',
  'ultra',
  'mini',
  'lite',
  'se',
  'ile',
  'icin',
  've',
  'veya',
  'uyumlu',
  'telefon',
  'aksesuar',
  'urun',
  'kutulu',
]);

const KNOWN_ELECTRONIC_BRANDS = [
  'samsung',
  'apple',
  'philips',
  'xiaomi',
  'huawei',
  'amazfit',
  'spigen',
  'baseus',
  'anker',
  'jbl',
  'logitech',
  'qcy',
  'tcl',
  'sony',
  'asus',
  'lenovo',
  'ugreen',
  'mcdodo',
  'ttec',
  'robor',
  'braun',
  'tefal',
  'arzum',
  'beko',
  'bosch',
  'siemens',
  'dyson',
  'delonghi',
  'stanley',
  'marshall',
];

const KNOWN_ELECTRONIC_BRANDS_SET = new Set(KNOWN_ELECTRONIC_BRANDS);

/** Metinde geçen İLK bilinen markayı döndürür (örn. "Spigen Apple Watch" -> 'spigen', 'apple' değil!) */
function detectLeadingKnownBrand(tokens: string[]): string | undefined {
  return tokens.find((t) => KNOWN_ELECTRONIC_BRANDS_SET.has(t));
}

function scoreProductUrlAgainstQuery(urlPath: string, queryText: string, brand?: string, model?: string): number {
  const slug = urlPath.toLowerCase();
  const tokens = toAsciiSlugTokens(queryText);
  if (tokens.length === 0) return 0;

  // Marka çatışması: Sorgu markası ile URL slug'ındaki rakip marka uyuşmazlığı
  const queryBrand =
    (brand && brand !== 'Genel' ? brand.toLowerCase() : undefined) ||
    detectLeadingKnownBrand(tokens);
  if (queryBrand) {
    const brandAscii = toAsciiSlugTokens(queryBrand)[0];
    if (brandAscii && !slug.includes(brandAscii)) {
      // Slug başka bir bilinen markayı barındırıyorsa bu linki hemen ele
      const rivalBrand = KNOWN_ELECTRONIC_BRANDS.find((b) => b !== brandAscii && slug.includes(b));
      if (rivalBrand) return -50;
      return -10;
    }
  }

  let score = 0;
  for (const t of tokens) {
    if (GENERIC_STOP_WORDS.has(t)) continue; // Genel kelimeleri puana katma
    if (slug.includes(t)) {
      score += t.length >= 5 ? 3 : 1;
    }
  }
  if (model) {
    const modelTokens = toAsciiSlugTokens(model);
    for (const mt of modelTokens) {
      if (slug.includes(mt)) score += 5;
    }
  }
  return score;
}

function isHbNoResultsHtml(html: string): boolean {
  const visible = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  return /aramana uygun ürün bulunamadı|için sonuç bulunamadı|kriterlere uygun ürün bulunamadı|arama sonucu bulunamadı/i.test(
    visible,
  );
}

const UNIT_MEASUREMENT_TOKEN_RE = /^\d+(?:[.,]\d+)?(?:mm|cm|m|km|ml|l|lt|g|gr|kg|mg|mah|w|wh|v|a|hz|khz|mhz|ghz|p|mp|gb|tb|mb|kb|k|x)$/i;

export function doesProductMatchQuery(
  pageData: MarketplaceProductData,
  queryText: string,
  ean?: string,
): boolean {
  if (ean) {
    const eanNorm = stripInvisibleChars(ean).replace(/^0+/, '');
    if (eanNorm.length >= 8) {
      const pageBarcodeNorm = pageData.barcode ? stripInvisibleChars(pageData.barcode).replace(/^0+/, '') : '';
      if (pageBarcodeNorm) {
        if (pageBarcodeNorm === eanNorm) return true;
        // Sayfada farklı bir barkod varsa kesinlikle eşleşmez (farklı ürün)
        return false;
      }
      if (pageData.attributes) {
        for (const [k, v] of Object.entries(pageData.attributes)) {
          if (/^(?:upc|ean|gtin|barkod)$/i.test(k.trim()) && typeof v === 'string') {
            const tokens = v.split(/[\s,;]+/).map((t) => stripInvisibleChars(t).replace(/^0+/, ''));
            if (tokens.includes(eanNorm)) return true;
          }
        }
      }
    }
  }

  const repairedQuery = repairTurkishMojibake(queryText || '');
  const queryTokens = [...new Set(toAsciiSlugTokens(repairedQuery))];
  if (queryTokens.length === 0) return true;

  // 1. Marka Çatışması Kontrolü (Query markası ile Sayfa markası farklı ise kesinlikle eşleşemez)
  const queryBrand = detectLeadingKnownBrand(queryTokens);
  const pageBrandTokens = toAsciiSlugTokens(`${pageData.brandName ?? ''} ${pageData.name ?? ''}`);
  const pageBrand = detectLeadingKnownBrand(pageBrandTokens);

  if (queryBrand && pageBrand && queryBrand !== pageBrand) {
    return false; // Örn: Amazfit != Samsung
  }

  const targetList = toAsciiSlugTokens(`${pageData.name ?? ''} ${pageData.brandName ?? ''} ${pageData.model ?? ''}`);
  const targetTokens = new Set(targetList);
  const targetJoined = targetList.join(' ');

  // 2. Anlamlı (ayırt edici) kelimeleri kontrol et - genel kelimeleri ve ölçü birimlerini ele
  const distinctiveTokens = queryTokens.filter(
    (qt) => !GENERIC_STOP_WORDS.has(qt) && !UNIT_MEASUREMENT_TOKEN_RE.test(qt) && qt.length >= 2,
  );
  if (distinctiveTokens.length === 0) return true;

  let matchedCount = 0;
  let hasStrongModelMatch = false;
  for (const qt of distinctiveTokens) {
    if (targetTokens.has(qt) || (qt.length >= 4 && targetJoined.includes(qt))) {
      matchedCount += 1;
      if (qt.length >= 3 && /[a-z]/i.test(qt) && /\d/.test(qt) && !UNIT_MEASUREMENT_TOKEN_RE.test(qt)) {
        hasStrongModelMatch = true;
      }
    }
  }

  if (matchedCount >= Math.min(2, distinctiveTokens.length)) return true;
  if (hasStrongModelMatch && matchedCount >= 1) return true;
  return false;
}

@Injectable()
export class HepsiburadaService {
  private merchantCache: { at: number; byCode: Map<string, HbMerchantProduct> } | null = null;
  private merchantCacheInFlight: Promise<Map<string, HbMerchantProduct>> | null = null;
  private trendyolCache: { at: number; byCode: Map<string, MarketplaceProductData> } | null = null;
  private trendyolCacheInFlight: Promise<Map<string, MarketplaceProductData>> | null = null;
  // 1 saatlik (3600 sn) O(1) bellek içi TTL sorgu önbelleği (Network gecikmesini sıfıra indirir)
  private lookupTtlCache = new Map<string, { at: number; data: MarketplaceProductData | null }>();

  // Web WAF / Rate-Limit Koruması: Aynı anda en fazla 6 web isteği ve istekler arası min 80ms boşluk
  private activeWebRequests = 0;
  private webQueue: (() => void)[] = [];
  private lastWebRequestAt = 0;
  // Amazon geçici bot/hız sınırı devre kesicisi (engelli IP'de her üründe 15 sn beklemeyi önler)
  private amazonBlockedStreak = 0;
  private amazonGatedUntil = 0;

  isAmazonTemporarilyGated(): boolean {
    return Date.now() < this.amazonGatedUntil;
  }

  private recordAmazonGate() {
    this.amazonBlockedStreak += 1;
    if (this.amazonBlockedStreak >= 2) {
      this.amazonGatedUntil = Date.now() + 60_000;
    }
  }

  private recordAmazonSuccess() {
    this.amazonBlockedStreak = 0;
    this.amazonGatedUntil = 0;
  }

  private async acquireWebSlot(): Promise<void> {
    if (this.activeWebRequests >= 6) {
      await new Promise<void>((resolve) => this.webQueue.push(resolve));
    }
    this.activeWebRequests += 1;
    const elapsed = Date.now() - this.lastWebRequestAt;
    if (elapsed < 80) {
      await new Promise((r) => setTimeout(r, 80 - elapsed));
    }
    this.lastWebRequestAt = Date.now();
  }

  private releaseWebSlot() {
    this.activeWebRequests = Math.max(0, this.activeWebRequests - 1);
    const next = this.webQueue.shift();
    if (next) next();
  }

  private async fetchWebPolite(url: string, timeoutMs = 5500): Promise<Response> {
    const isTurkishSite =
      url.includes('.com.tr') ||
      url.includes('hepsiburada.com') ||
      url.includes('trendyol.com') ||
      url.includes('n11.com') ||
      url.includes('idefix.com') ||
      url.includes('pttavm.com');
    const acceptLang = isTurkishSite
      ? 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7'
      : url.includes('amazon.de') || url.includes('ebay.de')
        ? 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7'
        : 'en-US,en;q=0.9,de;q=0.8';

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': acceptLang,
      'Cache-Control': 'no-cache',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Upgrade-Insecure-Requests': '1',
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      await this.acquireWebSlot();
      try {
        res = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } finally {
        this.releaseWebSlot();
      }
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      return res;
    }
    return fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  }

  getCached(code: string): MarketplaceProductData | null | undefined {
    const key = stripInvisibleChars(code).toUpperCase();
    const hit = this.lookupTtlCache.get(key);
    if (!hit) return undefined;
    // Pozitif sonuçlar 1 saat, bulunamayan (null) sonuçlar yalnızca 45 saniye tutulur
    const ttlMs = hit.data ? 3600_000 : 45_000;
    if (Date.now() - hit.at > ttlMs) {
      this.lookupTtlCache.delete(key);
      return undefined;
    }
    return hit.data;
  }

  setCached(code: string, data: MarketplaceProductData | null) {
    const key = stripInvisibleChars(code).toUpperCase();
    this.lookupTtlCache.set(key, { at: Date.now(), data });
  }

  isConfigured(): boolean {
    return Boolean(
      (process.env.HB_MERCHANT_ID?.trim() || process.env.HEPSIBURADA_MERCHANT_ID?.trim()) &&
      (process.env.HB_SERVICE_KEY?.trim() || process.env.HEPSIBURADA_SERVICE_KEY?.trim())
    );
  }

  isTrendyolConfigured(): boolean {
    return Boolean(
      (process.env.TRENDYOL_SUPPLIER_ID?.trim() || process.env.TY_SUPPLIER_ID?.trim()) &&
      (process.env.TRENDYOL_API_KEY?.trim() || process.env.TY_API_KEY?.trim()) &&
      (process.env.TRENDYOL_API_SECRET?.trim() || process.env.TY_API_SECRET?.trim())
    );
  }

  private getAuthHeaders(): Record<string, string> {
    const merchantId = (process.env.HB_MERCHANT_ID || process.env.HEPSIBURADA_MERCHANT_ID || '').trim();
    const serviceKey = (process.env.HB_SERVICE_KEY || process.env.HEPSIBURADA_SERVICE_KEY || '').trim();
    const userAgent =
      (process.env.HB_USER_AGENT || process.env.HEPSIBURADA_USER_AGENT || `${merchantId} - TechCity_ERP`).trim();
    const token = Buffer.from(`${merchantId}:${serviceKey}`).toString('base64');
    return {
      Authorization: `Basic ${token}`,
      'User-Agent': userAgent,
      Accept: 'application/json',
    };
  }

  private getTrendyolAuthHeaders(): Record<string, string> {
    const supplierId = (process.env.TRENDYOL_SUPPLIER_ID || process.env.TY_SUPPLIER_ID || '').trim();
    const apiKey = (process.env.TRENDYOL_API_KEY || process.env.TY_API_KEY || '').trim();
    const apiSecret = (process.env.TRENDYOL_API_SECRET || process.env.TY_API_SECRET || '').trim();
    const rawUserAgent =
      (process.env.TRENDYOL_USER_AGENT || process.env.TY_USER_AGENT || `${supplierId} - SelfIntegration`).trim();
    // HTTP başlıklarında ISO-8859-1 / ByteString sınırını aşan Türkçe karakterleri (ş, ğ, ı vb.) güvenli ASCII'ye çevir
    const asciiUa = rawUserAgent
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
      supplierId && !asciiUa.startsWith(supplierId)
        ? `${supplierId} - ${asciiUa || 'SelfIntegration'}`
        : asciiUa || `${supplierId} - SelfIntegration`;
    const token = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
    return {
      Authorization: `Basic ${token}`,
      'User-Agent': userAgent,
      Accept: 'application/json',
    };
  }

  private getTrendyolProductsEndpoint(supplierId: string): string {
    const rawBase = (
      process.env.TRENDYOL_API_BASE_URL ||
      process.env.TY_BASE_URL ||
      'https://apigw.trendyol.com/integration/product/sellers'
    )
      .trim()
      .replace(/\/$/, '');

    // Eski api.trendyol.com/sapigw adresi Cloudflare 403 engeline takıldığı için otomatik yeni APIGW v2 adresine yönlendir
    if (rawBase.includes('api.trendyol.com/sapigw') || rawBase.endsWith('/sapigw')) {
      return `https://apigw.trendyol.com/integration/product/sellers/${encodeURIComponent(supplierId)}/products`;
    }
    if (rawBase.includes('/integration/product/sellers')) {
      return `${rawBase}/${encodeURIComponent(supplierId)}/products`;
    }
    return `https://apigw.trendyol.com/integration/product/sellers/${encodeURIComponent(supplierId)}/products`;
  }

  /** Trendyol Sipariş v2 API endpoint'i */
  getTrendyolOrdersEndpoint(supplierId: string): string {
    return `https://apigw.trendyol.com/integration/order/sellers/${encodeURIComponent(supplierId)}/orders`;
  }

  private mapTrendyolItemToProductData(item: any, fallbackCode?: string): MarketplaceProductData {
    const imgs = (item.images || [])
      .map((img: any) => (typeof img === 'string' ? img : img?.url))
      .filter((u: any): u is string => Boolean(u && typeof u === 'string'));

    const attrs: Record<string, string> = {};
    if (Array.isArray(item.attributes)) {
      for (const attr of item.attributes) {
        const k = attr.attributeName || attr.name;
        const v = attr.attributeValue || attr.value;
        if (k && v) attrs[String(k).trim()] = String(v).trim();
      }
    }
    if (item.origin && !attrs['Menşei']) {
      attrs['Menşei'] = String(item.origin).trim();
    }
    if (item.vatRate !== undefined && item.vatRate !== null && !attrs['KDV Oranı']) {
      attrs['KDV Oranı'] = `%${item.vatRate}`;
    }

    const brandName =
      typeof item.brand === 'object' && item.brand !== null
        ? (item.brand.name || '').trim()
        : typeof item.brand === 'string'
          ? item.brand.trim()
          : undefined;

    const categoryName =
      typeof item.categoryName === 'string'
        ? item.categoryName.trim()
        : typeof item.category === 'object' && item.category !== null
          ? (item.category.name || '').trim()
          : undefined;

    const model =
      (typeof item.modelCode === 'string' ? item.modelCode.trim() : '') ||
      (item.productMainId ? String(item.productMainId).trim() : '') ||
      (typeof item.stockCode === 'string' ? item.stockCode.trim() : '') ||
      undefined;

    const rawDesc = typeof item.description === 'string' ? item.description.trim() : '';
    const formattedDesc = rawDesc
      ? rawDesc
        .replace(/;\s*✔/g, '\n✔')
        .replace(/;\s*•/g, '\n•')
        .replace(/;\s+/g, '\n')
        .trim()
      : undefined;

    const rawBarcode = item.barcode ? stripInvisibleChars(String(item.barcode)) : undefined;

    return {
      name: (item.title || item.productName || '').trim(),
      brandName: brandName || undefined,
      categoryPath: categoryName ? [categoryName] : undefined,
      model,
      description: formattedDesc,
      imageUrl: imgs[0],
      images: imgs.length > 0 ? imgs : undefined,
      barcode: rawBarcode || (fallbackCode && /^\d{8,14}$/.test(fallbackCode) ? fallbackCode : undefined),
      sourceUrl: typeof item.productUrl === 'string' ? item.productUrl.trim() : undefined,
      attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
      source: 'Trendyol Satıcı API',
    };
  }

  /** Trendyol mağaza ürünlerini çeker ve 5 dakika bellekte indeksler (barkod, stok kodu ve ana ürün kodu ile O(1) erişim). */
  private async getTrendyolCatalogMap(): Promise<Map<string, MarketplaceProductData>> {
    if (!this.isTrendyolConfigured()) return new Map();
    if (this.trendyolCache && Date.now() - this.trendyolCache.at < 5 * 60_000) {
      return this.trendyolCache.byCode;
    }
    if (this.trendyolCacheInFlight) {
      return this.trendyolCacheInFlight;
    }

    this.trendyolCacheInFlight = (async () => {
      const supplierId = (process.env.TRENDYOL_SUPPLIER_ID || process.env.TY_SUPPLIER_ID || '').trim();
      const endpoint = this.getTrendyolProductsEndpoint(supplierId);
      const map = new Map<string, MarketplaceProductData>();

      try {
        const headers = this.getTrendyolAuthHeaders();
        // Trendyol v2 API: onaylı (/products/approved) ve onaysız (/products/unapproved) uç noktalarını tara;
        // ikisi de yanıt vermezse /products yedek uç noktasını dene
        const v2Targets = [`${endpoint}/approved`, `${endpoint}/unapproved`];
        let anyV2Ok = false;

        const indexList = (list: any[]) => {
          for (const item of list) {
            const data = this.mapTrendyolItemToProductData(item);
            const indexKey = (k?: string) => {
              if (!k) return;
              const clean = stripInvisibleChars(String(k)).toUpperCase();
              if (!clean) return;
              map.set(clean, data);
              const norm = normalizeBarcode(clean).toUpperCase();
              if (norm) map.set(norm, data);
              const stripped = norm.replace(/^0+/, '');
              if (stripped && stripped !== norm) {
                map.set(stripped, data);
                map.set(`0${stripped}`, data);
              }
            };
            indexKey(item.barcode);
            indexKey(item.stockCode);
            indexKey(item.productMainId);
            indexKey(item.productCode ? String(item.productCode) : undefined);
          }
        };

        for (const targetUrl of v2Targets) {
          for (let page = 0; page < 25; page++) {
            const res = await fetch(`${targetUrl}?page=${page}&size=100`, {
              headers,
              signal: AbortSignal.timeout(4000),
            });
            if (!res.ok) break;
            anyV2Ok = true;
            const json = (await res.json()) as any;
            const list = json.content ?? json.items ?? (Array.isArray(json) ? json : []);
            if (!Array.isArray(list) || list.length === 0) break;
            indexList(list);
            if (list.length < 100) break;
          }
        }

        if (!anyV2Ok) {
          for (let page = 0; page < 25; page++) {
            const res = await fetch(`${endpoint}?page=${page}&size=100`, {
              headers,
              signal: AbortSignal.timeout(4000),
            });
            if (!res.ok) break;
            const json = (await res.json()) as any;
            const list = json.content ?? json.items ?? (Array.isArray(json) ? json : []);
            if (!Array.isArray(list) || list.length === 0) break;
            indexList(list);
            if (list.length < 100) break;
          }
        }
      } catch {
        // Ağ / zaman aşımı durumunda boş veya kısmi map ile devam et
      }

      this.trendyolCache = { at: Date.now(), byCode: map };
      this.trendyolCacheInFlight = null;
      return map;
    })();

    return this.trendyolCacheInFlight;
  }

  /** Trendyol Resmi Satıcı / Ürün API sorgusu (< 2.5 sn timeout, hem barkod hem stok kodu destekler) */
  async lookupTrendyol(code: string): Promise<MarketplaceProductData | null> {
    const clean = stripInvisibleChars(code);
    if (!this.isTrendyolConfigured() || clean.length < 3) return null;

    // 1. Önce 5 dakikalık Trendyol mağaza kataloğu önbelleğinden O(1) kontrol et
    const tyMap = await this.getTrendyolCatalogMap();
    const candidates = [
      clean.toUpperCase(),
      normalizeBarcode(clean).toUpperCase(),
      normalizeBarcode(clean).replace(/^0+/, '').toUpperCase(),
      `0${normalizeBarcode(clean).replace(/^0+/, '')}`.toUpperCase(),
    ].filter(Boolean);

    for (const c of candidates) {
      const hit = tyMap.get(c);
      if (hit) return hit;
    }

    // 2. Önbellekte yoksa doğrudan Trendyol v2 API filtre sorgusu yap (barcode veya stockCode)
    const supplierId = (process.env.TRENDYOL_SUPPLIER_ID || process.env.TY_SUPPLIER_ID || '').trim();
    const endpoint = this.getTrendyolProductsEndpoint(supplierId);

    try {
      const isBarcode = /^\d{8,14}$/.test(clean);
      const queryParam = isBarcode
        ? `barcode=${encodeURIComponent(clean)}`
        : `stockCode=${encodeURIComponent(clean)}`;
      const queryUrls = [
        `${endpoint}/approved?${queryParam}&size=1`,
        `${endpoint}/unapproved?${queryParam}&size=1`,
        `${endpoint}?${queryParam}&size=1`,
      ];
      for (const url of queryUrls) {
        const res = await fetch(url, {
          headers: this.getTrendyolAuthHeaders(),
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) continue;
        const json = (await res.json()) as any;
        const item = json.content?.[0] || json.items?.[0] || (Array.isArray(json) ? json[0] : null);
        if (item) {
          return this.mapTrendyolItemToProductData(item, clean);
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  // Geriye dönük uyumluluk için alias
  async lookupTrendyolByBarcode(barcode: string): Promise<MarketplaceProductData | null> {
    return this.lookupTrendyol(barcode);
  }

  /** Mağaza ürünlerini MPOP API'den çeker ve 5 dakika önbellekte tutar. */
  private async getMerchantCatalogMap(): Promise<Map<string, HbMerchantProduct>> {
    if (!this.isConfigured()) return new Map();
    if (this.merchantCache && Date.now() - this.merchantCache.at < 5 * 60_000) {
      return this.merchantCache.byCode;
    }
    if (this.merchantCacheInFlight) {
      return this.merchantCacheInFlight;
    }

    this.merchantCacheInFlight = (async () => {
      const merchantId = (process.env.HB_MERCHANT_ID || process.env.HEPSIBURADA_MERCHANT_ID || '').trim();
      const baseUrl = (process.env.HB_BASE_URL?.trim() || 'https://mpop.hepsiburada.com').replace(/\/$/, '');
      const map = new Map<string, HbMerchantProduct>();

      try {
        const headers = this.getAuthHeaders();
        // Tüm mağaza sayfalarını çek (limit=100, bittiğinde otomatik durur)
        for (let page = 0; page < 25; page++) {
          const url = `${baseUrl}/product/api/products/all-products-of-merchant/${encodeURIComponent(merchantId)}?page=${page}&size=100`;
          const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
          if (!res.ok) break;
          const json = (await res.json()) as { data?: HbMerchantProduct[]; content?: HbMerchantProduct[] } | HbMerchantProduct[];
          const list = Array.isArray(json) ? json : json.data ?? json.content ?? [];
          if (list.length === 0) break;
          for (const item of list) {
            if (item.barcode) {
              const raw = stripInvisibleChars(item.barcode).toUpperCase();
              map.set(raw, item);
              const norm = normalizeBarcode(raw).toUpperCase();
              if (norm !== raw) map.set(norm, item);
              const stripped = norm.replace(/^0+/, '');
              if (stripped && stripped !== norm) {
                map.set(stripped, item);
                map.set(`0${stripped}`, item);
              }
            }
            if (item.hbSku) map.set(stripInvisibleChars(item.hbSku).toUpperCase(), item);
            if (item.merchantSku) map.set(stripInvisibleChars(item.merchantSku).toUpperCase(), item);
          }
          if (list.length < 100) break;
        }
      } catch {
        // Ağ/zaman aşımı durumunda boş map ile devam et
      }

      this.merchantCache = { at: Date.now(), byCode: map };
      this.merchantCacheInFlight = null;
      return map;
    })();

    return this.merchantCacheInFlight;
  }

  /** Hepsiburada Merchant API önbelleğinde verilen kodlarla arama yapar. */
  async lookupInMerchantApi(codes: string[]): Promise<MarketplaceProductData | null> {
    const cleanCodes = [
      ...new Set(
        codes
          .flatMap((c) => {
            const clean = stripInvisibleChars(c).toUpperCase();
            const norm = normalizeBarcode(clean).toUpperCase();
            const stripped = norm.replace(/^0+/, '');
            return [clean, norm, stripped, stripped ? `0${stripped}` : ''];
          })
          .filter(Boolean),
      ),
    ];
    if (cleanCodes.length === 0 || !this.isConfigured()) return null;

    const map = await this.getMerchantCatalogMap();
    for (const code of cleanCodes) {
      const hit = map.get(code);
      if (hit) {
        const imgs = (hit.images ?? (hit.imageUrl ? [hit.imageUrl] : [])).filter(Boolean);
        const hbSku = hit.hbSku ? stripInvisibleChars(hit.hbSku) : undefined;
        const data: MarketplaceProductData = {
          name: hit.productName?.trim(),
          description: hit.description?.trim(),
          brandName: hit.brand?.trim(),
          categoryPath: hit.categoryName
            ? hit.categoryName.split(/[>/]/).map((s) => s.trim()).filter(Boolean)
            : undefined,
          imageUrl: imgs[0],
          images: imgs,
          hbSku,
          barcode: hit.barcode ? normalizeBarcode(stripInvisibleChars(hit.barcode)) : undefined,
          sourceUrl: hbSku ? `https://www.hepsiburada.com/urun-p-${hbSku}` : undefined,
          source: 'Hepsiburada Merchant API',
        };

        const nameLooksIncomplete = !data.name || /[-–—]\s*$/.test(data.name);
        const descLooksShort = !data.description || data.description.trim().length < 150;
        if (hbSku && (nameLooksIncomplete || descLooksShort || !data.imageUrl || !data.categoryPath?.length || !data.attributes)) {
          const pageData = await this.fetchFromUrl(`https://www.hepsiburada.com/urun-p-${hbSku}`).catch(() => null);
          if (pageData) {
            data.name = pickBestTitle(data.name, pageData.name);
            data.model = data.model || pageData.model;
            if (pageData.description && (!data.description || pageData.description.length > data.description.length)) {
              data.description = pageData.description;
            }
            data.imageUrl = data.imageUrl || pageData.imageUrl;
            data.images = pageData.images?.length
              ? [...new Set([...(data.images ?? []), ...pageData.images])].slice(0, 8)
              : data.images;
            data.brandName = data.brandName || pageData.brandName;
            data.categoryPath = pageData.categoryPath?.length ? pageData.categoryPath : data.categoryPath;
            data.attributes = pageData.attributes ?? data.attributes;
          }
        }
        return data;
      }
    }
    return null;
  }

  /** Hepsiburada web araması üzerinden EAN barkodu ile ürün sayfasını bulup çeker ve barkod/isim doğrulaması yapar. */
  async searchByBarcodeWeb(ean: string, hintName?: string): Promise<MarketplaceProductData | null> {
    const clean = stripInvisibleChars(ean);
    if (!/^\d{8,14}$/.test(clean)) return null;
    try {
      const res = await this.fetchWebPolite(`https://www.hepsiburada.com/ara?q=${encodeURIComponent(clean)}`, 5500);
      if (!res.ok) return null;
      const html = await res.text();

      // Hepsiburada arama sonucu boşsa (yalnızca görünür HTML'de kontrol et; <script> i18n paketlerini sayma)
      if (isHbNoResultsHtml(html)) {
        return null;
      }

      const links = [
        ...new Set(
          [
            ...html.matchAll(
              /href=["'](?:https?:\/\/www\.hepsiburada\.com)?(\/[a-z0-9-]+-p[m]?-HB(?:CV|V|C)[A-Z0-9]+)(?:["'?#])/gi,
            ),
          ].map((m) => m[1]),
        ),
      ];
      if (links.length === 0) return null;

      // Eğer ipucu ürün adı varsa en yüksek örtüşen linki öne al
      if (hintName) {
        links.sort((a, b) => scoreProductUrlAgainstQuery(b, hintName) - scoreProductUrlAgainstQuery(a, hintName));
      }

      for (const targetLink of links.slice(0, 3)) {
        if (hintName && scoreProductUrlAgainstQuery(targetLink, hintName) < 0) {
          continue; // Marka çatışması olan linkleri atla
        }

        const pageData = await this.fetchFromUrl(`https://www.hepsiburada.com${targetLink}`).catch(() => null);
        if (!pageData) continue;

        // Doğrulama: Sayfadaki barkod veya isim aranan barkod/ürünle eşleşiyor mu?
        if (!doesProductMatchQuery(pageData, hintName || '', clean)) {
          continue;
        }

        pageData.barcode = pageData.barcode || clean;
        pageData.source = `Hepsiburada Barkod Arama (${clean})`;
        return pageData;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * 2. ADIM: Hepsiburada üzerinde Satıcı Stok Kodu / HB SKU (HBCV... / HBV... / HBC...) ile arama yapar.
   */
  async lookupHbBySellerCode(codes: string[], hintName?: string): Promise<MarketplaceProductData | null> {
    const cleanCodes = [...new Set(codes.map((c) => stripInvisibleChars(c).toUpperCase()).filter(Boolean))];
    if (cleanCodes.length === 0) return null;

    // 1. Önce Hepsiburada Merchant API önbelleğinde satıcı stok kodu / HB SKU ara
    const merchantHit = await this.lookupInMerchantApi(cleanCodes);
    if (merchantHit) {
      merchantHit.source = `Hepsiburada Merchant API (${cleanCodes[0]})`;
      return merchantHit;
    }

    // 2. Doğrudan HBCV... / HBV... / HBC... formatındaki kodla Hepsiburada ürün sayfasından çek
    const hbCodes = cleanCodes.filter((c) => /^HB(?:CV|V|C)[A-Z0-9]+$/i.test(c));
    for (const hbCode of hbCodes) {
      const pageData = await this.fetchFromUrl(`https://www.hepsiburada.com/urun-p-${hbCode}`).catch(() => null);
      if (pageData && (pageData.name || pageData.imageUrl || pageData.description)) {
        // Eğer ipucu isim varsa marka/ürün çatışmasını kontrol et
        if (hintName && !doesProductMatchQuery(pageData, hintName)) {
          continue;
        }
        pageData.hbSku = pageData.hbSku || hbCode;
        pageData.source = `Hepsiburada Satıcı/HB Kodu (${hbCode})`;
        return pageData;
      }
    }

    // 3. HB arama sayfasında satıcı stok kodu ile ara
    for (const code of cleanCodes) {
      if (/^\d{8,14}$/.test(code)) continue;
      try {
        const res = await this.fetchWebPolite(`https://www.hepsiburada.com/ara?q=${encodeURIComponent(code)}`, 5000);
        if (!res.ok) continue;
        const html = await res.text();

        // Hepsiburada arama sonucu bulunamadıysa (yalnızca görünür HTML'de kontrol et)
        if (isHbNoResultsHtml(html)) {
          continue;
        }

        const links = [
          ...new Set(
            [
              ...html.matchAll(
                /href=["'](?:https?:\/\/www\.hepsiburada\.com)?(\/[a-z0-9-]+-p[m]?-HB(?:CV|V|C)[A-Z0-9]+)(?:["'?#])/gi,
              ),
            ].map((m) => m[1]),
          ),
        ];
        if (links.length === 0) continue;

        const matchingLink = links.find((l) => l.toUpperCase().includes(code));
        const candidateLink =
          matchingLink ||
          (hintName
            ? links.sort((a, b) => scoreProductUrlAgainstQuery(b, hintName) - scoreProductUrlAgainstQuery(a, hintName))[0]
            : undefined);

        if (!candidateLink) continue;
        if (!matchingLink && hintName && scoreProductUrlAgainstQuery(candidateLink, hintName) < 2) {
          continue;
        }

        const pageData = await this.fetchFromUrl(`https://www.hepsiburada.com${candidateLink}`).catch(() => null);
        if (pageData && (pageData.name || pageData.imageUrl)) {
          if (hintName && !doesProductMatchQuery(pageData, hintName)) {
            continue;
          }
          pageData.source = `Hepsiburada Satıcı Kodu Arama (${code})`;
          return pageData;
        }
      } catch {
        // devam et
      }
    }

    return null;
  }

  /**
   * 4. ADIM GÖRSEL VE DETAY TAMAMLAMA:
   * Karakter tamamlama sonrasında görseli veya teknik özellikleri eksik kalan ürünler için
   * tamamlanan ürün adı / marka / model ile pazaryerinden en yüksek örtüşmeli ürün sayfasını bulup görsellerini çeker.
   */
  async searchByProductNameWeb(
    productName: string,
    brand?: string,
    model?: string,
    rawHint?: string,
  ): Promise<MarketplaceProductData | null> {
    const rawClean = repairTurkishMojibake(rawHint || productName || '')
      .replace(/["'()[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (rawClean.length < 4) return null;

    // Hepsiburada araması uzun/kesikli/eğik çizgili ("4/3/2/1", "12/11/10", "ile uyumlu") başlıklarda 0 dönebiliyor;
    // önce temiz kompakt sorguyu (marka + model + ilk 5 anlamlı kelime), olmazsa tam başlığı dene.
    const compactTokens = rawClean
      .replace(/\b\d+\/\d+(?:\/\d+)*\b/g, ' ')
      .replace(/\bile\s+uyumlu\b/gi, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !/^[-/|•,]+$/.test(w));
    const compactQuery = compactTokens.slice(0, 6).join(' ').trim();
    const queryList = [...new Set([compactQuery, rawClean].filter((q) => q.length >= 4))];

    for (const queryBase of queryList) {
      try {
        const res = await this.fetchWebPolite(`https://www.hepsiburada.com/ara?q=${encodeURIComponent(queryBase)}`, 5000);
        if (!res.ok) continue;
        const html = await res.text();
        if (isHbNoResultsHtml(html)) {
          continue;
        }
        const links = [
          ...new Set(
            [
              ...html.matchAll(
                /href=["'](?:https?:\/\/www\.hepsiburada\.com)?(\/[a-z0-9-]+-p[m]?-HB(?:CV|V|C)[A-Z0-9]+)(?:["'?#])/gi,
              ),
            ].map((m) => m[1]),
          ),
        ];
        if (links.length === 0) continue;

        const scoreTarget = repairTurkishMojibake(`${rawHint || ''} ${productName}`.trim());
        const scored = links
          .map((link) => ({
            link,
            score: scoreProductUrlAgainstQuery(link, scoreTarget, brand, model),
          }))
          .filter((x) => x.score >= 3)
          .sort((a, b) => b.score - a.score);

        for (const item of scored.slice(0, 2)) {
          const pageData = await this.fetchFromUrl(`https://www.hepsiburada.com${item.link}`).catch(() => null);
          if (pageData && (pageData.imageUrl || pageData.description)) {
            if (!doesProductMatchQuery(pageData, scoreTarget)) {
              continue;
            }
            pageData.source = 'Hepsiburada Ürün Eşleşmesi';
            return pageData;
          }
        }
      } catch {
        // yoksay
      }
    }

    return null;
  }

  private formatAmazonRegionLabel(domain: string): string {
    const clean = domain.replace(/^www\./i, '').toLowerCase();
    return clean.charAt(0).toUpperCase() + clean.slice(1);
  }

  /**
   * Amazon TR (öncelikli) ve bulunamazsa uluslararası Amazon siteleri (.com, .de, .co.uk, .fr, .it, .es vb.)
   * üzerinden doğrudan ASIN şablonuyla ürün detaylarını çeker.
   */
  async fetchAmazonByAsin(asin: string, preferredDomain?: string): Promise<MarketplaceProductData | null> {
    const clean = stripInvisibleChars(asin).toUpperCase();
    if (!/^B[0-9][A-Z0-9]{8}$/.test(clean) && !/^\d{9}[\dX]$/.test(clean)) return null;

    const cacheKey = preferredDomain ? `AMAZON_ASIN_${preferredDomain}_${clean}` : `AMAZON_ASIN_${clean}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;
    if (this.isAmazonTemporarilyGated()) return null;

    const tryDomain = async (domain: string): Promise<MarketplaceProductData | null> => {
      const host = domain.startsWith('www.') ? domain : `www.${domain}`;
      const url = `https://${host}/dp/${clean}?psc=1`;
      const pageData = await this.fetchFromUrl(url).catch(() => null);
      if (pageData && (pageData.name || pageData.imageUrl || pageData.description)) {
        pageData.hbSku = clean;
        pageData.sourceUrl = `https://${host}/dp/${clean}`;
        pageData.source = `${this.formatAmazonRegionLabel(host)} ASIN (${clean})`;
        pageData.attributes = { ...(pageData.attributes ?? {}), ASIN: clean };
        return pageData;
      }
      return null;
    };

    // 1. Öncelik: Tercih edilen domain veya Amazon Türkiye (tek temiz URL)
    if (preferredDomain) {
      const hit = await tryDomain(preferredDomain);
      if (hit) {
        this.setCached(cacheKey, hit);
        return hit;
      }
    }
    if (preferredDomain !== 'www.amazon.com.tr' && preferredDomain !== 'amazon.com.tr') {
      const trHit = await tryDomain('www.amazon.com.tr');
      if (trHit) {
        this.setCached(cacheKey, trHit);
        return trHit;
      }
    }

    // 2. Amazon TR'de yoksa: Uluslararası Amazon bölgelerinde (.com, .de, .co.uk) tek URL ile paralel tara
    const intlResults = await Promise.all(
      ['www.amazon.com', 'www.amazon.de', 'www.amazon.co.uk']
        .filter((d) => d !== preferredDomain)
        .map((d) => tryDomain(d).catch(() => null)),
    );
    const intlHit = intlResults.find((r): r is MarketplaceProductData => Boolean(r));
    if (intlHit) {
      this.setCached(cacheKey, intlHit);
      return intlHit;
    }

    this.setCached(cacheKey, null);
    return null;
  }

  /** Amazon TR ve bulunamazsa uluslararası Amazon sitelerinden tekilleştirilmiş ASIN adaylarını çıkarır. */
  private async collectAmazonSearchAsins(
    query: string,
  ): Promise<{ asin: string; slug: string; domain: string }[]> {
    if (this.isAmazonTemporarilyGated()) return [];

    // 1. Öncelik: Amazon TR doğrudan arama
    try {
      const res = await this.fetchWebPolite(`https://www.amazon.com.tr/s?k=${encodeURIComponent(query)}`, 5000);
      if (res.ok) {
        const html = await res.text();
        const found = extractAmazonSearchAsins(html);
        if (found.length > 0) {
          this.recordAmazonSuccess();
          return found.map((f) => ({ ...f, domain: 'www.amazon.com.tr' }));
        }
      } else if (res.status === 503 || res.status === 429 || res.status === 403) {
        this.recordAmazonGate();
        if (this.isAmazonTemporarilyGated()) return [];
      }
    } catch {
      // devam et
    }

    const extractDdgAmazonCandidates = (ddgHtml: string, allowedDomainRegex: RegExp) => {
      const seen = new Map<string, { asin: string; slug: string; domain: string }>();
      for (const m of ddgHtml.matchAll(/uddg=([^&]+)/g)) {
        let decoded = m[1];
        try {
          decoded = decodeURIComponent(m[1]);
        } catch {
          // ham hali kullan
        }
        if (!allowedDomainRegex.test(decoded)) continue;
        try {
          const parsed = new URL(decoded);
          const asinMatch = decoded.match(/(?:\/([^/]+))?\/(?:dp|gp\/product)\/(B[0-9][A-Z0-9]{8}|\d{9}[\dX])/i);
          if (asinMatch) {
            const asin = asinMatch[2].toUpperCase();
            if (!seen.has(asin)) {
              seen.set(asin, { asin, slug: asinMatch[1] ?? '', domain: parsed.hostname });
            }
          }
        } catch {
          // geçersiz URL
        }
      }
      return [...seen.values()];
    };

    // 2. Amazon TR bulunamazsa: DDG (amazon.com.tr & yurtdışı amazon) + Amazon.com & Amazon.de doğrudan aramasını PARALEL çalıştır
    const parallelResults = await Promise.allSettled([
      fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:amazon.com.tr ${query}`)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(3500),
      }).then(async (r) => (r.ok ? extractDdgAmazonCandidates(await r.text(), /amazon\.com\.tr/i) : [])),
      this.fetchWebPolite(`https://www.amazon.com/s?k=${encodeURIComponent(query)}`, 4500).then(async (r) =>
        r.ok ? extractAmazonSearchAsins(await r.text()).map((f) => ({ ...f, domain: 'www.amazon.com' })) : [],
      ),
      this.fetchWebPolite(`https://www.amazon.de/s?k=${encodeURIComponent(query)}`, 4500).then(async (r) =>
        r.ok ? extractAmazonSearchAsins(await r.text()).map((f) => ({ ...f, domain: 'www.amazon.de' })) : [],
      ),
      fetch(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:amazon.com OR site:amazon.de OR site:amazon.co.uk ${query}`)}`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'en-US,en;q=0.9,de;q=0.8',
          },
          signal: AbortSignal.timeout(3500),
        },
      ).then(async (r) =>
        r.ok ? extractDdgAmazonCandidates(await r.text(), /amazon\.(?:com|de|co\.uk|fr|it|es)/i) : [],
      ),
    ]);

    const combined: { asin: string; slug: string; domain: string }[] = [];
    for (const res of parallelResults) {
      if (res.status === 'fulfilled' && res.value.length > 0) {
        combined.push(...res.value);
      }
    }
    return combined;
  }

  /** Amazon TR ve uluslararası Amazon siteleri üzerinden EAN barkodu ile ürün sayfasını bulup çeker. */
  async searchAmazonByBarcodeWeb(ean: string, hintName?: string): Promise<MarketplaceProductData | null> {
    const clean = stripInvisibleChars(ean);
    if (!/^\d{8,14}$/.test(clean)) return null;

    const cacheKey = `AMAZON_EAN_${clean}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;

    const candidates = await this.collectAmazonSearchAsins(clean);
    if (candidates.length === 0) {
      this.setCached(cacheKey, null);
      return null;
    }

    const cleanHint = hintName ? repairTurkishMojibake(hintName) : '';
    if (cleanHint && candidates.length > 1) {
      candidates.sort(
        (a, b) => scoreProductUrlAgainstQuery(b.slug, cleanHint) - scoreProductUrlAgainstQuery(a.slug, cleanHint),
      );
    }

    for (const { asin, domain } of candidates.slice(0, 3)) {
      const pageData = await this.fetchAmazonByAsin(asin, domain);
      if (pageData && (pageData.name || pageData.imageUrl || pageData.description)) {
        if (cleanHint && !doesProductMatchQuery(pageData, cleanHint, clean)) {
          continue;
        }
        pageData.barcode = clean;
        pageData.source = `${this.formatAmazonRegionLabel(domain)} Barkod Arama (${clean})`;
        this.setCached(cacheKey, pageData);
        return pageData;
      }
    }

    this.setCached(cacheKey, null);
    return null;
  }

  /** Amazon TR ve uluslararası Amazon siteleri üzerinden ürün adı / ipucu ile ürün sayfasını bulup çeker. */
  async searchAmazonByNameWeb(
    productName: string,
    brand?: string,
    model?: string,
    rawHint?: string,
  ): Promise<MarketplaceProductData | null> {
    const queryBase = repairTurkishMojibake(rawHint || productName || '')
      .replace(/["']/g, ' ')
      .trim();
    if (queryBase.length < 4) return null;

    const cacheKey = `AMAZON_NAME_${queryBase.toUpperCase()}`;
    const cached = this.getCached(cacheKey);
    if (cached !== undefined) return cached;

    let candidates = await this.collectAmazonSearchAsins(queryBase);
    if (candidates.length === 0) {
      const words = queryBase.split(/\s+/).filter((w) => w.length >= 2);
      if (words.length > 6) {
        candidates = await this.collectAmazonSearchAsins(words.slice(0, 6).join(' '));
      }
    }

    if (candidates.length === 0) {
      this.setCached(cacheKey, null);
      return null;
    }

    const scoreTarget = repairTurkishMojibake(`${productName} ${rawHint || ''}`).trim();
    const scored = candidates
      .map((c) => ({
        asin: c.asin,
        domain: c.domain,
        score: scoreProductUrlAgainstQuery(c.slug, scoreTarget, brand, model),
      }))
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score);

    const orderedCandidates =
      scored.length > 0 ? scored.map((s) => ({ asin: s.asin, domain: s.domain })) : candidates;

    for (const { asin, domain } of orderedCandidates.slice(0, 3)) {
      const pageData = await this.fetchAmazonByAsin(asin, domain);
      if (pageData && (pageData.name || pageData.imageUrl || pageData.description)) {
        if (!doesProductMatchQuery(pageData, scoreTarget)) {
          continue;
        }
        pageData.source = `${this.formatAmazonRegionLabel(domain)} Ürün Arama (${asin})`;
        this.setCached(cacheKey, pageData);
        return pageData;
      }
    }

    this.setCached(cacheKey, null);
    return null;
  }

  /** Amazon ASIN veya barkod (EAN) ile arama yapar (ürün adı araması yapmaz) */
  async lookupAmazon(codeOrQuery: string, hintName?: string): Promise<MarketplaceProductData | null> {
    const clean = stripInvisibleChars(codeOrQuery);
    if (!clean) return null;

    if (/^\d{8,14}$/.test(clean)) {
      return this.searchAmazonByBarcodeWeb(clean, hintName);
    }
    if (isAmazonAsin(clean) || /^\d{9}[\dX]$/i.test(clean)) {
      return this.fetchAmazonByAsin(clean);
    }
    return null;
  }

  async lookupByBarcodeOrSellerCode(codes: string[]): Promise<MarketplaceProductData | null> {
    const cleanCodes = [...new Set(codes.map((c) => stripInvisibleChars(c).toUpperCase()).filter(Boolean))];
    if (cleanCodes.length === 0) return null;

    // 0. TTL Önbellek Kontrolü (< 0.1 ms)
    for (const code of cleanCodes) {
      const cached = this.getCached(code);
      if (cached !== undefined) {
        return cached;
      }
    }

    // Sıralı arama: 1. HB (Merchant API + Ürün Sayfası) -> 2. Trendyol API
    const hbData = await this.lookupHbBySellerCode(cleanCodes);
    let result: MarketplaceProductData | null = hbData;

    if (!result) {
      for (const code of cleanCodes) {
        const tyHit = await this.lookupTrendyol(code);
        if (tyHit) {
          result = tyHit;
          break;
        }
      }
    }

    // Sonucu önbelleğe al
    for (const code of cleanCodes) {
      this.setCached(code, result);
    }

    return result;
  }

  async fetchFromUrl(rawUrl: string): Promise<MarketplaceProductData> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new BadRequestException('Geçerli bir pazaryeri ürün linki giriniz (https://...)');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestException('Yalnızca http/https bağlantıları desteklenir');
    }
    if (!isAllowedMarketplaceUrl(parsed)) {
      throw new BadRequestException(
        'Güvenlik nedeniyle yalnızca onaylı pazaryeri bağlantıları desteklenir (Hepsiburada, Trendyol, Amazon TR/Global/DE/UK/EU, idefix, PTTAVM, N11, eBay).',
      );
    }

    let html = '';
    let finalUrl = parsed.toString();
    const isAmazonHost = parsed.hostname.toLowerCase().includes('amazon.');
    try {
      const res = await this.fetchWebPolite(parsed.toString(), isAmazonHost ? 6500 : 4500);
      if (!res.ok) {
        if (isAmazonHost && (res.status === 503 || res.status === 429 || res.status === 403)) {
          this.recordAmazonGate();
        }
        throw new BadRequestException(`Pazaryeri sayfası yanıt vermedi (HTTP ${res.status})`);
      }
      finalUrl = res.url || finalUrl;
      if (isAmazonHost && /\/black-curtain\/|\/errors\/validateCaptcha|\/ap\/signin/i.test(finalUrl)) {
        this.recordAmazonGate();
        throw new BadRequestException('Amazon sayfası yetişkin içerik kapısına veya bot doğrulamasına yönlendirildi.');
      }
      const isHbProductUrl = /-(?:p|pm)-[A-Z0-9]+/i.test(finalUrl);
      if (
        parsed.hostname.includes('hepsiburada.com') &&
        !isHbProductUrl &&
        (/-c-\d+(?:[/?#]|$)/i.test(finalUrl) || /\/ara(?:\?|$)/i.test(finalUrl))
      ) {
        throw new BadRequestException('Ürün bulunamadı (sayfa kategori/arama listesine yönlendirildi).');
      }
      html = await res.text();
      if (
        isAmazonHost &&
        html.length < 15000 &&
        /validateCaptcha|Robot Check|continue shopping|enter the characters you see below/i.test(html)
      ) {
        this.recordAmazonGate();
        throw new BadRequestException('Amazon bu IP için geçici bot doğrulaması gösterdi.');
      }
      if (isAmazonHost) {
        this.recordAmazonSuccess();
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Pazaryeri sayfasına bağlanılamadı veya zaman aşımına uğradı');
    }

    const data = parseHtmlMarketplaceProduct(html, finalUrl);
    if (!data) {
      throw new BadRequestException(
        'Sayfadan ürün bilgisi okunamadı (site bot koruması veya farklı sayfa yapısı). Bilgileri manuel girebilirsiniz.',
      );
    }
    return data;
  }

  /**
   * İnternet / web aramasından dönen genel ürün sayfalarını (üretici siteleri, e-ticaret mağazaları vb.)
   * SSRF koruması altında güvenli şekilde okuyup JSON-LD / OpenGraph / HTML verilerini çıkarır.
   */
  async fetchPublicProductPage(rawUrl: string): Promise<MarketplaceProductData | null> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return null;
    }
    if (!isPublicSafeUrl(parsed)) {
      return null;
    }

    if (isAllowedMarketplaceUrl(parsed)) {
      return this.fetchFromUrl(parsed.toString()).catch(() => null);
    }

    try {
      const res = await this.fetchWebPolite(parsed.toString(), 5500);
      if (!res.ok) return null;

      const finalUrl = res.url || parsed.toString();
      try {
        if (!isPublicSafeUrl(new URL(finalUrl))) return null;
      } catch {
        return null;
      }

      const contentType = res.headers.get('content-type') || '';
      if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
        return null;
      }

      const html = await res.text();
      const data = parseHtmlMarketplaceProduct(html, finalUrl);
      if (!data) return null;

      try {
        const host = new URL(finalUrl).hostname.replace(/^www\./i, '');
        data.source = data.source || `Web (${host})`;
      } catch {
        // yoksay
      }
      return data;
    } catch {
      return null;
    }
  }

  /**
   * Hepsiburada MPOP API'sinden tüm kategori ağacını sayfa sayfa çeker.
   * API erişilemezse veya çevrimdışı moddaysa zengin yerleşik teknoloji/elektronik kategori ağacını döner.
   */
  async fetchCategoryTreeFromHepsiburada(options?: {
    maxPages?: number;
    pageSize?: number;
  }): Promise<HbCategoryItem[]> {
    const pageSize = Math.min(Math.max(options?.pageSize ?? 1000, 100), 2000);
    const maxPages = options?.maxPages ?? 35;
    const categories: HbCategoryItem[] = [];

    if (this.isConfigured()) {
      const baseUrl = (process.env.HB_BASE_URL?.trim() || 'https://mpop.hepsiburada.com').replace(/\/$/, '');
      const headers = this.getAuthHeaders();

      try {
        for (let page = 0; page < maxPages; page++) {
          const url = `${baseUrl}/product/api/categories/get-all-categories?page=${page}&size=${pageSize}`;
          const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
          if (!res.ok) break;

          const json = (await res.json()) as {
            data?: HbCategoryItem[];
            content?: HbCategoryItem[];
            totalPages?: number;
            totalElements?: number;
          };
          const list = Array.isArray(json.data) ? json.data : Array.isArray(json.content) ? json.content : [];
          if (list.length === 0) break;

          for (const item of list) {
            if (item && item.name && Array.isArray(item.paths) && item.paths.length > 0) {
              categories.push(item);
            }
          }

          if (json.totalPages !== undefined && page >= json.totalPages - 1) {
            break;
          }
          if (list.length < pageSize) {
            break;
          }
        }
      } catch {
        // API bağlantı hatası veya zaman aşımında mevcut toplanan veya fallback döndürülür
      }
    }

    if (categories.length > 0) {
      return categories;
    }

    // Fallback: Hepsiburada standart teknoloji, tüketici elektroniği ve aksesuar kategori ağacı
    return this.getBuiltinHepsiburadaCategories();
  }

  /** Hepsiburada standart kategori ağacı şablonu (API erişilemediğinde veya testlerde kullanılır) */
  private getBuiltinHepsiburadaCategories(): HbCategoryItem[] {
    const templates = [
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Bluetooth Kulaklıklar'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Taşınabilir Şarj Cihazları'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Şarj Kabloları'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Şarj Cihazları & Adaptörler'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Kılıflar'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Ekran Koruyucular'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Giyilebilir Teknoloji', 'Akıllı Saatler'],
      ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Giyilebilir Teknoloji', 'Akıllı Bileklikler'],
      ['Bilgisayar', 'Bilgisayarlar & Tabletler', 'Dizüstü Bilgisayar (Laptop)'],
      ['Bilgisayar', 'Bilgisayarlar & Tabletler', 'Tablet'],
      ['Bilgisayar', 'Bilgisayar Bileşenleri', 'Bellek (RAM)'],
      ['Bilgisayar', 'Bilgisayar Bileşenleri', 'SSD'],
      ['Bilgisayar', 'Aksesuarlar', 'Klavye & Mouse'],
      ['Bilgisayar', 'Aksesuarlar', 'Kulaklık'],
      ['Elektrikli Ev Aletleri', 'Küçük Ev Aletleri', 'Süpürgeler', 'Robot Süpürgeler'],
      ['Elektrikli Ev Aletleri', 'Kişisel Bakım Aletleri', 'Tıraş Makineleri'],
      ['Elektrikli Ev Aletleri', 'Kişisel Bakım Aletleri', 'Epilasyon & Ağda', 'IPL Cihazları'],
      ['Ev Yaşam / Ofis', 'Ofis & Kırtasiye', 'Yazıcı & Tarayıcı'],
    ];

    let idSeq = 10000;
    return templates.map((path) => {
      idSeq++;
      return {
        categoryId: idSeq,
        name: path[path.length - 1],
        paths: path,
        leaf: true,
        status: 'ACTIVE',
        available: true,
      };
    });
  }
}
