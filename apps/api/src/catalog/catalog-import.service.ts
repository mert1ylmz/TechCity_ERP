import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { BarcodeType, Prisma, SerialPolicy, SupplierChannel } from '@prisma/client';
import {
  BARCODE_TYPES,
  detectBarcodeType,
  detectSupplierChannel,
  isValidGs1,
  normalizeBarcode,
  SUPPLIER_CHANNEL_TR,
} from '@techcity/shared';
import * as ExcelJS from 'exceljs';
import { Readable } from 'stream';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { ensureCategoryPath } from './enrichment.service';
import { invalidateCategoryCache } from './category-path';
import { CatalogService } from './catalog.service';
import { EquivalenceService } from './equivalence.service';
import { mergeBrandDefaultsIntoProduct } from './brand-defaults';
import { canonicalizeBrandName, isPlaceholderBrandName, normalizeBrandKey } from './brand-name';
import { inferVatRateFromCategoryAndName } from './product-rules';
import { repairTurkishMojibake } from './hepsiburada.service';
import { KNOWN_BRANDS } from './turkish-catalog-intelligence.service';

const PLACEHOLDER_BRANDS = new Set(['tanımsız', 'tanimsiz', 'genel', 'diğer', 'diger', 'unknown', 'belirsiz', '-']);

const SELLER_PREFIX_STOPWORDS = new Set([
  'orijinal', 'original', 'yeni', 'sıfır', 'sifir', 'garantili', 'resmi', 'ithalatçı', 'ithalatci',
  'distribütör', 'distributor', 'türkiye', 'turkiye', 'tr', 'paket', 'set', 'uyumlu', 'için', 'icin',
  'kampanya', 'fırsat', 'firsat', 'ekonomik', 'hediyeli', 'indirimli', 'çift', 'cift', 'tekli', 'adet',
  'kutu', 'kılıf', 'kilif', 'kulaklık', 'kulaklik', 'bluetooth', 'kablosuz', 'akıllı', 'akilli', 'saat',
  'şarj', 'sarj', 'kablo', 'kablosu', 'adaptör', 'adaptor', 'ekran', 'koruyucu', 'cam', 'siyah', 'beyaz',
  'mavi', 'kırmızı', 'kirmizi', 'gri', 'yeşil', 'yesil', 'pembe', 'mor', 'altın', 'altin', 'gümüş', 'gumus',
  'pro', 'max', 'ultra', 'plus', 'mini', 'lite', 'se', 'anc', 'tws', 'hd', '4k', '5g', '4g',
]);

function normalizeBrandTr(s: string): string {
  return normalizeBrandKey(s);
}

export interface BrandAnalysisResult {
  brandName?: string;
  isNewBrand: boolean;
  isSellerPrefixedBrand: boolean;
  suggestedBrand?: string;
  warning?: string;
}

/**
 * Satırın marka alanını ve ürün başlığını inceleyerek:
 * - Katalogda kayıtlı olmayan "Yeni Marka"ları tespit eder
 * - "Teknokapsül Huawei ..." gibi bilinen gerçek markanın önüne satıcı/mağaza adı eklenmiş kayıtları yakalar
 */
export function analyzeImportBrand(params: {
  brandName?: string;
  productName: string;
  existingDbBrands: Map<string, string>;
}): BrandAnalysisResult {
  const rawBrand = params.brandName?.trim() || '';
  const productName = (params.productName || '').trim();

  // Bilinen gerçek marka havuzu: DB'deki kayıtlı markalar + KNOWN_BRANDS
  const knownRealMap = new Map<string, string>();
  for (const kb of KNOWN_BRANDS) {
    knownRealMap.set(normalizeBrandTr(kb), kb);
  }
  for (const [norm, canonical] of params.existingDbBrands.entries()) {
    if (!PLACEHOLDER_BRANDS.has(norm)) {
      knownRealMap.set(norm, canonical);
    }
  }

  const findKnownBrandInText = (text: string): { brand: string; wordIdx: number; words: string[] } | null => {
    const words = text
      .split(/[\s,/|()[\]+-]+/)
      .map((w) => w.trim())
      .filter(Boolean);
    for (let idx = 0; idx < words.length; idx++) {
      const wNorm = normalizeBrandTr(words[idx]);
      if (knownRealMap.has(wNorm)) {
        return { brand: knownRealMap.get(wNorm)!, wordIdx: idx, words };
      }
    }
    return null;
  };

  if (rawBrand && !PLACEHOLDER_BRANDS.has(normalizeBrandTr(rawBrand))) {
    const bNorm = normalizeBrandTr(rawBrand);

    // Tam eşleşen DB markası varsa ve içinde birden fazla farklı marka bileşeni yoksa temizdir
    if (params.existingDbBrands.has(bNorm)) {
      return {
        brandName: params.existingDbBrands.get(bNorm),
        isNewBrand: false,
        isSellerPrefixedBrand: false,
      };
    }

    // "Teknokapsül Huawei" gibi birden fazla kelime olup içinde bilinen marka barındırıyorsa
    const embedded = findKnownBrandInText(rawBrand);
    const nonPlaceholderParts = rawBrand.split(/[\s,/|+-]+/).filter(Boolean);
    if (embedded && nonPlaceholderParts.length >= 2) {
      return {
        brandName: rawBrand,
        isNewBrand: true,
        isSellerPrefixedBrand: true,
        suggestedBrand: embedded.brand,
        warning: `🏷️ Yeni Marka (Satıcı Önekli): "${rawBrand}" katalogda yok — Gerçek marka "${embedded.brand}" olabilir`,
      };
    }

    // DB'de olmayan tek/çok kelimeli yeni marka (ör. "Teknokapsül") — başlıkta bilinen başka marka geçiyor mu bak
    const inTitle = findKnownBrandInText(productName);
    if (inTitle && normalizeBrandTr(inTitle.brand) !== bNorm) {
      return {
        brandName: rawBrand,
        isNewBrand: true,
        isSellerPrefixedBrand: true,
        suggestedBrand: inTitle.brand,
        warning: `🏷️ Yeni Marka: "${rawBrand}" katalogda kayıtlı değil (satıcı markası olabilir) — Ürün adında "${inTitle.brand}" geçiyor`,
      };
    }

    return {
      brandName: rawBrand,
      isNewBrand: true,
      isSellerPrefixedBrand: false,
      warning: `🏷️ Yeni Marka: "${rawBrand}" katalogda kayıtlı değil`,
    };
  }

  // Marka sütunu boşsa ürün adından analiz et ("Teknokapsül Huawei FreeBuds..." gibi)
  if (productName) {
    const inTitle = findKnownBrandInText(productName);
    if (inTitle) {
      if (inTitle.wordIdx === 1) {
        const prefixWord = inTitle.words[0];
        const prefixNorm = normalizeBrandTr(prefixWord);
        if (
          prefixWord.length >= 3 &&
          !/^\d+$/.test(prefixWord) &&
          !SELLER_PREFIX_STOPWORDS.has(prefixNorm) &&
          !knownRealMap.has(prefixNorm)
        ) {
          const combined = `${prefixWord} ${inTitle.brand}`;
          return {
            brandName: combined,
            isNewBrand: true,
            isSellerPrefixedBrand: true,
            suggestedBrand: inTitle.brand,
            warning: `🏷️ Yeni Marka (Satıcı Önekli): "${prefixWord}" öneki ile "${inTitle.brand}" tespit edildi — lütfen markayı kontrol edin`,
          };
        }
      }

      const canonical = params.existingDbBrands.get(normalizeBrandTr(inTitle.brand)) ?? inTitle.brand;
      const inDb = params.existingDbBrands.size === 0 || params.existingDbBrands.has(normalizeBrandTr(inTitle.brand));
      return {
        brandName: canonical,
        isNewBrand: !inDb,
        isSellerPrefixedBrand: false,
        ...(inDb ? {} : { warning: `🏷️ Yeni Marka: "${canonical}" katalogda kayıtlı değil` }),
      };
    }
  }

  return {
    brandName: rawBrand || undefined,
    isNewBrand: false,
    isSellerPrefixedBrand: false,
  };
}

export type ImportMode = 'CATALOG_ONLY' | 'PURCHASE_ORDER';

export interface ColumnMapping {
  nameCol: string;
  codeCol: string;
  qtyCol?: string;
  costCol?: string;
  codeTypeCol?: string;
  skuCol?: string;
  sku2Col?: string;
  supplierCodeCol?: string;
  listPriceCol?: string;
  salePriceCol?: string;
  vatRateCol?: string;
  tagsCol?: string;
  brandCol?: string;
  categoryCol?: string;
  variantNameCol?: string;
  allBarcodesCol?: string;
  sourceChannelCol?: string;
  modelCol?: string;
  descriptionCol?: string;
  imageUrlCol?: string;
  imagesCol?: string;
  sourceUrlCol?: string;
  attributesCol?: string;
  statusCol?: string;
  serialPolicyCol?: string;
  altCodeCol?: string;
  altNameCol?: string;
}

export interface ExtraBarcodeEntry {
  code: string;
  originalCode?: string;
  codeType: BarcodeType;
}

export interface CommitImportRow {
  name: string;
  variantName?: string;
  code: string;
  originalCode?: string;
  codeType: BarcodeType;
  extraBarcodes?: ExtraBarcodeEntry[];
  qty?: number;
  costPrice?: number;
  action: 'USE_EXISTING' | 'CREATE_DRAFT';
  targetVariantId?: string;
  sku?: string;
  sku2?: string;
  supplierCode?: string;
  sourceChannel?: SupplierChannel;
  listPrice?: number;
  salePrice?: number;
  vatRate?: number;
  tags?: string[];
  brandName?: string;
  categoryName?: string;
  categoryPath?: string[];
  description?: string;
  imageUrl?: string;
  images?: string[];
  sourceUrl?: string;
  model?: string;
  attributes?: Record<string, string>;
  initialStatus?: 'DRAFT' | 'ACTIVE' | 'PASSIVE';
  serialPolicy?: SerialPolicy;
  altCode?: string;
  altCanonicalName?: string;
  enrichmentSource?: string;
  intelReviewPending?: boolean;
  pixaReviewPending?: boolean;
  linkToEquivalenceGroupId?: string;
  linkToEquivalenceVariantId?: string;
  rowNumber?: number;
  linkToEquivalenceRowNumber?: number;
}

export interface CommitImportDto {
  rows: CommitImportRow[];
  createBatch: boolean;
  importMode?: ImportMode;
  referenceNo?: string;
  supplierName?: string;
  supplierChannel?: SupplierChannel;
  waybillNo?: string;
  sourceFile?: string;
  defaultSerialPolicy?: SerialPolicy;
  defaultNewStatus?: 'DRAFT' | 'ACTIVE';
}

function channelAnchorBarcodeTypes(ch: SupplierChannel): BarcodeType[] {
  switch (ch) {
    case 'HEPSIBURADA':
      return ['HB_SKU'];
    case 'AMAZON':
      return ['AMAZON_ASIN', 'AMAZON_FNSKU'];
    case 'TRENDYOL':
      return ['TRENDYOL_CODE'];
    case 'IDEFIX':
      return ['IDEFIX_CODE'];
    case 'PTTAVM':
      return ['PTTAVM_CODE'];
    default:
      return [];
  }
}

const IMPORT_STOP_WORDS = new Set([
  've',
  'ile',
  'icin',
  'yeni',
  'adet',
  'set',
  'paket',
  'siyah',
  'beyaz',
  'mavi',
  'gri',
  'gold',
  'altin',
  'gumus',
  'silver',
  'yesil',
  'kirmizi',
  'pembe',
  'mor',
  'sari',
  'turuncu',
  'black',
  'white',
  'blue',
  'gray',
  'grey',
  'green',
  'red',
  'pink',
  'turkiye',
  'garantili',
  'garanti',
  'orijinal',
  'original',
  'usb',
]);

const GENERIC_CATEGORY_WORDS = new Set([
  'kulaklik',
  'kulakici',
  'kulakustu',
  'bluetooth',
  'kablosuz',
  'wireless',
  'tws',
  'kablo',
  'sarj',
  'adaptor',
  'kilif',
  'kapak',
  'saat',
  'akilli',
  'telefon',
  'aksesuar',
  'mikrofon',
  'mikrofonlu',
  'aktif',
  'gurultu',
  'engelleyici',
  'engelleme',
  'anc',
  'pil',
  'omru',
  'saatlik',
  'hizli',
  'destekli',
  'uyumlu',
]);

export function tokenizeImportName(raw: string): Set<string> {
  const normalized = raw
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9\s]/g, ' ');
  return new Set(
    normalized
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && !IMPORT_STOP_WORDS.has(w)),
  );
}

function tokensOverlap(a: Set<string>, b: Set<string>): { total: number; distinctive: number; hasModelMatch: boolean } {
  let total = 0;
  let distinctive = 0;
  let hasModelMatch = false;
  const bArr = [...b];

  for (const t of a) {
    let matched = b.has(t);
    // SAP 40-karakter kesik kelimeleri için ön-ek (prefix) eşleşmesi (ör. 'bluetoot' <-> 'bluetooth', 'adapti' <-> 'adaptif')
    if (!matched && t.length >= 4) {
      matched = bArr.some((bt) => bt.length >= 4 && (bt.startsWith(t) || t.startsWith(bt)));
    }
    if (matched) {
      total += 1;
      if (!GENERIC_CATEGORY_WORDS.has(t)) {
        distinctive += 1;
        if (/[a-z]/.test(t) && /\d/.test(t)) {
          hasModelMatch = true;
        }
      }
    }
  }
  return { total, distinctive, hasModelMatch };
}

export function computeImportEquivalenceScore(params: {
  rowTokens: Set<string>;
  candTokens: Set<string>;
  rowBrand?: string;
  candBrand?: string;
  sameCode?: boolean;
}): number | null {
  const { rowTokens, candTokens, rowBrand, candBrand, sameCode } = params;

  const rb = rowBrand && rowBrand !== 'tanımsız' && rowBrand !== 'genel' ? rowBrand : undefined;
  const cb = candBrand && candBrand !== 'tanımsız' && candBrand !== 'genel' ? candBrand : undefined;
  if (rb && cb && rb !== cb) return null;

  if (sameCode) {
    const ov = tokensOverlap(rowTokens, candTokens);
    return ov.total >= 1 ? 99 : 95;
  }

  if (rowTokens.size < 2 || candTokens.size < 2) return null;

  const { total, distinctive, hasModelMatch } = tokensOverlap(rowTokens, candTokens);
  if (total < 2) return null;
  if (distinctive < 2 && !hasModelMatch) return null;

  const minSize = Math.min(rowTokens.size, candTokens.size);
  const unionSize = new Set([...rowTokens, ...candTokens]).size;
  const overlapCoeff = minSize > 0 ? total / minSize : 0;
  const jaccard = unionSize > 0 ? total / unionSize : 0;

  // Uzun Amazon başlığı vs 40-karakter kesik HB başlığı için Overlap Katsayısı ağırlıklı hibrit skor
  let score = 0.72 * overlapCoeff + 0.28 * jaccard;
  if (rb && cb && rb === cb) score += 0.15;
  if (hasModelMatch) score += 0.1;

  if (score < 0.5) return null;
  return Math.min(99, Math.round(score * 100));
}

function inferRowChannelFromCodes(codes: (string | undefined)[]): SupplierChannel | null {
  for (const raw of codes) {
    if (!raw) continue;
    const bt = detectBarcodeType(normalizeBarcode(raw));
    if (bt === 'HB_SKU') return 'HEPSIBURADA';
    if (bt === 'AMAZON_ASIN' || bt === 'AMAZON_FNSKU') return 'AMAZON';
    if (bt === 'TRENDYOL_CODE') return 'TRENDYOL';
    if (bt === 'IDEFIX_CODE') return 'IDEFIX';
    if (bt === 'PTTAVM_CODE') return 'PTTAVM';
  }
  return null;
}

function cellToText(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('').trim();
    if ('result' in v && v.result !== undefined && v.result !== null) {
      return typeof v.result === 'number' && Number.isInteger(v.result) ? v.result.toFixed(0) : String(v.result).trim();
    }
    if ('text' in v && typeof v.text === 'string') return v.text.trim();
  }
  return (cell.text ?? '').trim();
}

function parseQty(raw: string): number | null {
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0 || !Number.isInteger(num)) return null;
  return num;
}

function parsePrice(raw?: string): number | undefined {
  if (!raw) return undefined;
  let cleaned = raw.replace(/[₺$€\s]/g, '');
  if (!cleaned) return undefined;
  // Hem nokta hem virgül varsa son görünen ondalık ayırıcıdır (örn. 1.250,50 veya 1,250.50)
  if (cleaned.includes(',') && cleaned.includes('.')) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function parseVatRate(raw?: string): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[%\s]/g, '');
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) && Number.isInteger(num) && num >= 0 && num <= 100 ? num : undefined;
}

function parseCategoryPathSegments(raw?: string): string[] | undefined {
  if (!raw?.trim()) return undefined;
  const segments = raw
    .split(/[>›/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return segments.length > 0 ? segments : undefined;
}

function parseImageUrlList(raw?: string): string[] | undefined {
  if (!raw?.trim()) return undefined;
  const urls = raw
    .split(/[|\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.startsWith('http://') || s.startsWith('https://') || s.startsWith('/api/'));
  return urls.length > 0 ? [...new Set(urls)] : undefined;
}

function parseAttributesRecord(raw?: string): Record<string, string> | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (k.trim() && v !== undefined && v !== null && String(v).trim()) {
            out[k.trim()] = String(v).trim();
          }
        }
        return Object.keys(out).length > 0 ? out : undefined;
      }
    } catch {
      // fall through to key:value parsing
    }
  }
  const out: Record<string, string> = {};
  for (const part of trimmed.split(/[|\n;]+/)) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const VALID_BARCODE_TYPES: BarcodeType[] = [
  'EAN',
  'AMAZON_ASIN',
  'AMAZON_FNSKU',
  'HB_SKU',
  'TRENDYOL_CODE',
  'IDEFIX_CODE',
  'PTTAVM_CODE',
  'INTERNAL',
];

function parseExtraBarcodeList(raw?: string): ExtraBarcodeEntry[] | undefined {
  if (!raw?.trim()) return undefined;
  const entries: ExtraBarcodeEntry[] = [];
  const seen = new Set<string>();
  for (const token of raw.split(/[|\n,;]+/)) {
    const clean = token.trim();
    if (!clean) continue;
    const colonIdx = clean.indexOf(':');
    let codeType: BarcodeType | null = null;
    let codeRaw = clean;
    if (colonIdx > 0) {
      const prefix = clean.slice(0, colonIdx).trim().toUpperCase();
      if ((VALID_BARCODE_TYPES as string[]).includes(prefix)) {
        codeType = prefix as BarcodeType;
        codeRaw = clean.slice(colonIdx + 1).trim();
      }
    }
    const code = normalizeBarcode(codeRaw);
    if (code.length < 3) continue;
    const resolvedType = codeType ?? detectBarcodeType(code);
    const key = `${resolvedType}::${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ code, codeType: resolvedType });
  }
  return entries.length > 0 ? entries : undefined;
}

function parseProductStatusValue(raw?: string): 'DRAFT' | 'ACTIVE' | 'PASSIVE' | undefined {
  if (!raw?.trim()) return undefined;
  const u = raw.trim().toUpperCase();
  if (u === 'ACTIVE' || u === 'AKTİF' || u === 'AKTIF') return 'ACTIVE';
  if (u === 'DRAFT' || u === 'TASLAK') return 'DRAFT';
  if (u === 'PASSIVE' || u === 'PASİF' || u === 'PASIF') return 'PASSIVE';
  return undefined;
}

function parseSerialPolicyValue(raw?: string): SerialPolicy | undefined {
  if (!raw?.trim()) return undefined;
  const u = raw.trim().toUpperCase();
  if (u === 'REQUIRED' || u === 'ZORUNLU') return 'REQUIRED';
  if (u === 'OPTIONAL' || u === 'İSTEĞE BAĞLI' || u === 'ISTEGE BAGLI') return 'OPTIONAL';
  if (u === 'NONE' || u === 'YOK') return 'NONE';
  return undefined;
}

function parseSupplierChannelInput(raw?: string): SupplierChannel | undefined {
  if (!raw?.trim()) return undefined;
  const u = raw.trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(SUPPLIER_CHANNEL_TR, u)) return u as SupplierChannel;
  return undefined;
}

function parseCodeType(raw?: string): BarcodeType | null {
  if (!raw) return null;
  const u = raw.trim().toUpperCase();
  if ((BARCODE_TYPES as readonly string[]).includes(u)) return u as BarcodeType;
  if (u.includes('ASIN')) return 'AMAZON_ASIN';
  if (u.includes('FNSKU')) return 'AMAZON_FNSKU';
  if (u.includes('HB') || u.includes('HEPSI')) return 'HB_SKU';
  if (u.includes('TREND')) return 'TRENDYOL_CODE';
  if (u.includes('IDEFIX')) return 'IDEFIX_CODE';
  if (u.includes('PTT')) return 'PTTAVM_CODE';
  if (u.includes('EAN') || u.includes('GTIN') || u.includes('BARKOD')) return 'EAN';
  if (u.includes('IC') || u.includes('İÇ') || u.includes('INTERNAL')) return 'INTERNAL';
  return null;
}

@Injectable()
export class CatalogImportService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    @Optional() private equivalence?: EquivalenceService,
    @Optional() private catalog?: CatalogService,
  ) {}

  private async readRows(file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('Dosya boş veya okunamadı');
    const lower = (file.originalname || '').toLowerCase();
    if (lower.endsWith('.xls')) {
      throw new BadRequestException('Lütfen dosyayı .xlsx veya .csv formatında yükleyin (eski .xls formatı desteklenmiyor)');
    }
    const wb = new ExcelJS.Workbook();
    if (lower.endsWith('.csv') || file.mimetype === 'text/csv') {
      const text = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
      const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
      const delimiter = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
      await wb.csv.read(Readable.from([text]), { parserOptions: { delimiter } });
    } else {
      await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    }

    const ws = wb.worksheets.find((s) => s.rowCount > 0);
    if (!ws) throw new BadRequestException('Dosyada veri içeren sayfa bulunamadı');

    const headerRow = ws.getRow(1);
    const colCount = Math.max(headerRow.cellCount, ws.columnCount);
    const headers: string[] = [];
    for (let c = 1; c <= colCount; c++) {
      const h = cellToText(headerRow.getCell(c));
      headers.push(h || `Sütun ${c}`);
    }
    if (headers.every((h) => h.startsWith('Sütun '))) {
      throw new BadRequestException('İlk satırda sütun başlıkları bulunamadı');
    }

    const rawRows: { rowNumber: number; values: Record<string, string> }[] = [];
    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const values: Record<string, string> = {};
      let hasData = false;
      for (let c = 1; c <= headers.length; c++) {
        const val = cellToText(row.getCell(c));
        values[headers[c - 1]] = val;
        if (val) hasData = true;
      }
      if (hasData) rawRows.push({ rowNumber: r, values });
    }

    if (rawRows.length === 0) throw new BadRequestException('Dosyada içe aktarılacak veri satırı yok');
    if (rawRows.length > 5000) throw new BadRequestException('Tek seferde en fazla 5.000 satır yüklenebilir');

    return { headers, rawRows };
  }

  private suggestMapping(headers: string[]): Partial<ColumnMapping> {
    const find = (patterns: RegExp[], exclude?: string) =>
      headers.find((h) => h !== exclude && patterns.some((p) => p.test(h.toLowerCase())));
    const codeCol = find([
      /birincil\s*barkod/,
      /barkod/,
      /barcode/,
      /ean/,
      /gtin/,
      /asin/,
      /fnsku/,
      /hb\s*kod/,
      /mağaza\s*kod/,
      /ürün\s*kod/,
      /^kod$/,
    ]);
    return {
      nameCol: find([
        /ürün\s*ad/,
        /urun\s*ad/,
        /ürün\s*[ıi]sm/,
        /urun\s*ism/,
        /product\s*name/,
        /item\s*desc/,
        /malzeme\s*k[ıi]sa\s*metni/,
        /ürün\s*tan[ıi]m/,
        /^ad[ıi]?$/,
        /^isim$/,
        /başlık/,
        /title/,
        /stok\s*ad/,
      ]),
      codeCol,
      qtyCol: find([/adet/, /stok\s*aded/, /stok/, /miktar/, /qty/, /quantity/, /^units?$/, /\bunits?\b/, /say[ıi]/]),
      skuCol: find(
        [
          /^sku$/,
          /\bsku\b/,
          /fc\s*sku/,
          /fn\s*sku/,
          /\basin\b/,
          /seller\s*sku/,
          /merchant\s*sku/,
          /^stok\s*kod[u]?$/,
          /sat[ıi]c[ıi]\s*(?:stok\s*)?kod/,
          /^malzeme(?:\s*kod[u]?)?$/,
          /hb\s*kod/,
          /hepsiburada/,
          /pazaryeri\s*kod/,
        ],
        codeCol,
      ),
      sku2Col: find([/sku\s*2/, /stok\s*kod\s*2/, /ikincil\s*kod/, /alt\s*kod/], codeCol),
      supplierCodeCol: find([/tedarik[çc]i\s*kod/, /supplier\s*code/, /üretici\s*kod/], codeCol),
      costCol: find([
        /birim\s*maliyet/,
        /maliyet/,
        /al[ıi][sş]\s*fiyat/,
        /\bcost\b/,
        /unit\s*cost/,
        /birim\s*fiyat/,
        /unit\s*price/,
        /^fiyat$/,
      ]),
      listPriceCol: find([/liste\s*fiyat/, /piyasa\s*fiyat/, /psf/, /list\s*price/]),
      salePriceCol: find([/sat[ıi][sş]\s*fiyat/, /sale\s*price/]),
      vatRateCol: find([/kdv/, /vergi/, /vat/]),
      tagsCol: find([/etiket/, /tag/]),
      brandCol: find([/marka/, /brand/]),
      categoryCol: find([/kategori\s*yol/, /kategori/, /category/]),
      codeTypeCol: find([/barkod\s*tip/, /kod\s*tip/, /code\s*type/]),
      variantNameCol: find([/varyant\s*ad/, /variant\s*name/]),
      allBarcodesCol: find([/t[üu]m\s*barkod/, /ek\s*barkod/, /all\s*barcodes/], codeCol),
      sourceChannelCol: find([/tedarik[çc]i\s*kanal/, /source\s*channel/, /sat[ıi][sş]\s*kanal/]),
      modelCol: find([/^model$/, /model\s*kod/, /model\s*no/]),
      descriptionCol: find([/a[çc][ıi]klama/, /description/, /detay\s*metn/]),
      imageUrlCol: find([/ana\s*g[öo]rsel/, /g[öo]rsel\s*url/, /image\s*url/, /^resim$/, /^g[öo]rsel$/]),
      imagesCol: find([/ek\s*g[öo]rsel/, /di[ğg]er\s*g[öo]rsel/, /extra\s*images/, /^images$/]),
      sourceUrlCol: find([/kaynak\s*url/, /source\s*url/, /[üu]r[üu]n\s*link/, /^link$/]),
      attributesCol: find([/teknik\s*[öo]zellik/, /[öo]zellikler/, /attributes/, /nitelikler/]),
      statusCol: find([/^durum$/, /kart\s*durum/, /product\s*status/, /^status$/]),
      serialPolicyCol: find([/seri\s*takip/, /serial\s*policy/]),
      altCodeCol: find([/alternatif\s*[çc]at[ıi]\s*kod/, /tch-alt/, /alt\s*kod/], codeCol),
      altNameCol: find([/alternatif\s*[çc]at[ıi]\s*ad/, /[çc]at[ıi]\s*ad/]),
    };
  }

  private detectChannelFromInspect(
    fileName: string,
    headers: string[],
    sampleRows: Record<string, string>[],
  ): SupplierChannel {
    const lowerName = (fileName || '').toLowerCase();
    const lowerHeaders = headers.map((h) => h.toLowerCase());
    const sampleVals = sampleRows.flatMap((r) => Object.values(r).map((v) => (v ?? '').trim().toUpperCase()));

    if (
      lowerName.includes('amazon') ||
      lowerHeaders.some((h) => /(?:fc\s*sku|fn\s*sku|\basin\b)/.test(h)) ||
      sampleVals.some((v) => /^B0[A-Z0-9]{8}$/.test(v) || /^X00[A-Z0-9]{7}$/.test(v))
    ) {
      return 'AMAZON';
    }
    if (
      lowerName.includes('hepsiburada') ||
      /\bhb\b/.test(lowerName) ||
      sampleVals.some((v) => /^HB(?:CV|V0)[A-Z0-9]{6,}$/.test(v))
    ) {
      return 'HEPSIBURADA';
    }
    if (lowerName.includes('trendyol')) {
      return 'TRENDYOL';
    }
    return 'OTHER';
  }

  async inspect(file: Express.Multer.File, mode?: ImportMode) {
    const { headers, rawRows } = await this.readRows(file);
    const sampleRows = rawRows.slice(0, 5).map((r) => r.values);
    const suggestedMapping = this.suggestMapping(headers);
    const hasCoreId = Boolean(suggestedMapping.nameCol && (suggestedMapping.codeCol || suggestedMapping.skuCol));
    const isStandardFormat =
      mode === 'CATALOG_ONLY'
        ? hasCoreId
        : mode === 'PURCHASE_ORDER'
          ? Boolean(hasCoreId && suggestedMapping.qtyCol && suggestedMapping.costCol)
          : Boolean(hasCoreId && suggestedMapping.qtyCol);
    return {
      fileName: file.originalname,
      headers,
      totalRows: rawRows.length,
      sampleRows,
      suggestedMapping,
      isStandardFormat,
      suggestedSupplierChannel: this.detectChannelFromInspect(file.originalname || '', headers, sampleRows),
    };
  }

  async buildStandardTemplateWorkbook(type: 'catalog' | 'purchase' = 'catalog'): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'TechCity ERP';
    wb.created = new Date();
    const ws = wb.addWorksheet(type === 'purchase' ? 'Satin_Alma_Siparisi' : 'Katalog_Urun_Kartlari');

    if (type === 'purchase') {
      ws.columns = [
        { header: 'EAN', key: 'ean', width: 20 },
        { header: 'SKU', key: 'sku', width: 20 },
        { header: 'Ürün Adı', key: 'name', width: 52 },
        { header: 'Adet', key: 'qty', width: 12 },
        { header: 'Birim Maliyet', key: 'cost', width: 16 },
      ];
    } else {
      ws.columns = [
        { header: 'EAN', key: 'ean', width: 20 },
        { header: 'SKU', key: 'sku', width: 20 },
        { header: 'Ürün Adı', key: 'name', width: 52 },
      ];
    }

    const headerRow = ws.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 24;

    if (type === 'purchase') {
      ws.addRow({
        ean: '195949688553',
        sku: 'MXP63TU/A',
        name: 'Apple AirPods 4. Nesil (Örnek Satır - Silip kendi verinizi girebilirsiniz)',
        qty: 5,
        cost: 4250.5,
      });
      ws.addRow({
        ean: '8806095123456',
        sku: 'B07TWSQZWS',
        name: 'Örnek Amazon ASIN / Ürün Adı Satırı',
        qty: 2,
        cost: 1890,
      });
    } else {
      ws.addRow({
        ean: '195949688553',
        sku: 'MXP63TU/A',
        name: 'Apple AirPods 4. Nesil (Örnek Satır - Silip kendi verinizi girebilirsiniz)',
      });
      ws.addRow({
        ean: '8806095123456',
        sku: 'B07TWSQZWS',
        name: 'Örnek Amazon ASIN / Ürün Adı Satırı',
      });
    }

    // EAN ve SKU sütunlarını metin formatında tut (baştaki sıfırların kaybolmaması için)
    ws.getColumn(1).numFmt = '@';
    ws.getColumn(2).numFmt = '@';

    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out as ArrayBuffer);
  }

  async preview(
    file: Express.Multer.File,
    mapping: ColumnMapping,
    supplierMeta?: { supplierName?: string; supplierChannel?: SupplierChannel; mode?: ImportMode },
  ) {
    const isCatalogOnly = supplierMeta?.mode === 'CATALOG_ONLY';
    const isPurchaseOrder = supplierMeta?.mode === 'PURCHASE_ORDER';

    if (!mapping.nameCol) {
      throw new BadRequestException('Ürün Adı sütunu eşleştirilmelidir');
    }
    if (!isCatalogOnly && !mapping.qtyCol) {
      throw new BadRequestException('Ürün Adı ve Stok Adedi sütunları eşleştirilmelidir');
    }
    if (isPurchaseOrder && !mapping.costCol) {
      throw new BadRequestException('Satın alma sipariş belgesinde Maliyet / Birim Maliyet sütunu zorunludur');
    }
    const { rawRows } = await this.readRows(file);
    const effectiveChannel: SupplierChannel =
      supplierMeta?.supplierChannel ?? detectSupplierChannel(supplierMeta?.supplierName);

    // Aynı dosya içinde aynı (code, name) satırlarını birleştir; aynı code farklı name ise ortak barkod uyarısı ver.
    interface Aggregated {
      rowNumbers: number[];
      name: string;
      variantName?: string;
      code: string;
      codeType: BarcodeType;
      extraBarcodes?: ExtraBarcodeEntry[];
      qty: number | null;
      costPrice?: number;
      mergedCostNotes?: number[];
      sku?: string;
      sku2?: string;
      supplierCode?: string;
      sourceChannel?: SupplierChannel;
      listPrice?: number;
      salePrice?: number;
      vatRate?: number;
      tags?: string[];
      brandName?: string;
      isNewBrand?: boolean;
      suggestedBrand?: string;
      categoryName?: string;
      categoryPath?: string[];
      model?: string;
      description?: string;
      imageUrl?: string;
      images?: string[];
      sourceUrl?: string;
      attributes?: Record<string, string>;
      initialStatus?: 'DRAFT' | 'ACTIVE' | 'PASSIVE';
      serialPolicy?: SerialPolicy;
      altCode?: string;
      altCanonicalName?: string;
      enrichmentSource?: string;
      invalidReason?: string;
    }

    const items: Aggregated[] = [];
    const byKey = new Map<string, Aggregated>();
    const namesByCode = new Map<string, Set<string>>();

    for (const r of rawRows) {
      const rawName = repairTurkishMojibake((r.values[mapping.nameCol] ?? '').trim());
      const variantName = mapping.variantNameCol ? r.values[mapping.variantNameCol]?.trim() || undefined : undefined;
      const code = mapping.codeCol ? normalizeBarcode(r.values[mapping.codeCol] ?? '') : '';
      const qtyRaw = mapping.qtyCol ? (r.values[mapping.qtyCol] ?? '') : '';
      const qty = isCatalogOnly && !mapping.qtyCol ? 1 : parseQty(qtyRaw);
      const costRaw = mapping.costCol ? (r.values[mapping.costCol] ?? '') : '';
      const costPrice = mapping.costCol ? parsePrice(costRaw) : undefined;
      const explicitType = mapping.codeTypeCol ? parseCodeType(r.values[mapping.codeTypeCol]) : null;
      const codeType = explicitType ?? (code.length >= 3 ? detectBarcodeType(code) : 'INTERNAL');
      const extraBarcodes = mapping.allBarcodesCol ? parseExtraBarcodeList(r.values[mapping.allBarcodesCol]) : undefined;
      let sku = mapping.skuCol ? r.values[mapping.skuCol]?.trim().toUpperCase() || undefined : undefined;
      if (!sku) {
        // Kullanıcı opsiyonel SKU sütununu seçmemiş olsa bile satırda Malzeme / HBCV / ASIN / FNSKU / FCSku kodu varsa otomatik yakala
        for (const [colName, colVal] of Object.entries(r.values)) {
          if (colName === mapping.codeCol || colName === mapping.nameCol || colName === mapping.qtyCol || colName === mapping.costCol) continue;
          const trimmed = (colVal ?? '').trim().toUpperCase();
          if (
            /^HB(?:CV|V|C)[A-Z0-9]{6,}$/i.test(trimmed) ||
            /^B0[A-Z0-9]{8}$/i.test(trimmed) ||
            /^X00[A-Z0-9]{7}$/i.test(trimmed) ||
            (/^(?:malzeme|sku|fc\s*sku|fn\s*sku|asin|stok\s*kod)/i.test(colName) && trimmed.length >= 3)
          ) {
            sku = trimmed;
            break;
          }
        }
      }
      const sku2 = mapping.sku2Col ? r.values[mapping.sku2Col]?.trim() || undefined : undefined;
      const supplierCode = mapping.supplierCodeCol ? r.values[mapping.supplierCodeCol]?.trim() || undefined : undefined;
      const sourceChannel = mapping.sourceChannelCol ? parseSupplierChannelInput(r.values[mapping.sourceChannelCol]) : undefined;
      const listPrice = mapping.listPriceCol ? parsePrice(r.values[mapping.listPriceCol]) : undefined;
      const salePrice = mapping.salePriceCol ? parsePrice(r.values[mapping.salePriceCol]) : undefined;
      const vatRate = mapping.vatRateCol ? parseVatRate(r.values[mapping.vatRateCol]) : undefined;
      const tags = mapping.tagsCol ? r.values[mapping.tagsCol]?.split(/[,#]/).map((t) => t.trim()).filter(Boolean) : undefined;
      const brandName = mapping.brandCol ? r.values[mapping.brandCol]?.trim() || undefined : undefined;
      const rawCategory = mapping.categoryCol ? r.values[mapping.categoryCol]?.trim() || undefined : undefined;
      const categoryPath = parseCategoryPathSegments(rawCategory);
      const categoryName = categoryPath?.[categoryPath.length - 1] ?? rawCategory;
      const model = mapping.modelCol ? r.values[mapping.modelCol]?.trim() || undefined : undefined;
      const description = mapping.descriptionCol ? repairTurkishMojibake(r.values[mapping.descriptionCol]?.trim() || '') || undefined : undefined;
      const imageUrlRaw = mapping.imageUrlCol ? r.values[mapping.imageUrlCol]?.trim() || undefined : undefined;
      const imageUrl =
        imageUrlRaw && (imageUrlRaw.startsWith('http://') || imageUrlRaw.startsWith('https://') || imageUrlRaw.startsWith('/api/'))
          ? imageUrlRaw
          : undefined;
      const images = mapping.imagesCol ? parseImageUrlList(r.values[mapping.imagesCol]) : undefined;
      const sourceUrlRaw = mapping.sourceUrlCol ? r.values[mapping.sourceUrlCol]?.trim() || undefined : undefined;
      const sourceUrl = sourceUrlRaw && (sourceUrlRaw.startsWith('http://') || sourceUrlRaw.startsWith('https://')) ? sourceUrlRaw : undefined;
      const attributes = mapping.attributesCol ? parseAttributesRecord(r.values[mapping.attributesCol]) : undefined;
      const initialStatus = mapping.statusCol ? parseProductStatusValue(r.values[mapping.statusCol]) : undefined;
      const serialPolicy = mapping.serialPolicyCol ? parseSerialPolicyValue(r.values[mapping.serialPolicyCol]) : undefined;
      const altCode = mapping.altCodeCol ? r.values[mapping.altCodeCol]?.trim().toUpperCase() || undefined : undefined;
      const altCanonicalName = mapping.altNameCol ? r.values[mapping.altNameCol]?.trim() || undefined : undefined;
      const hasFullCatalogMeta = Boolean(description || imageUrl || (images && images.length > 0) || attributes);
      const enrichmentSource = hasFullCatalogMeta ? 'Excel Tam Katalog' : undefined;

      const hasAnyIdentifier =
        rawName.length >= 2 ||
        code.length >= 2 ||
        Boolean(sku && sku.length >= 2) ||
        Boolean(sku2 && sku2.length >= 2) ||
        Boolean(supplierCode && supplierCode.length >= 2) ||
        Boolean(extraBarcodes && extraBarcodes.length > 0);
      const name = rawName || code || sku || sku2 || supplierCode || extraBarcodes?.[0]?.code || '';

      let invalidReason: string | undefined;
      if (!hasAnyIdentifier) {
        invalidReason = 'Ürüne ait hiçbir tanımlayıcı bilgi (ad, barkod, SKU veya satıcı kodu) yok';
      } else if (!isCatalogOnly && qty === null) {
        invalidReason = `Geçersiz stok adedi: "${qtyRaw}"`;
      }

      if (code) {
        const set = namesByCode.get(code) ?? new Set<string>();
        set.add(name.toLowerCase());
        namesByCode.set(code, set);
      }

      const key = `${code}::${(variantName || '').toLowerCase()}::${name.toLowerCase()}`;
      const existing = !invalidReason ? byKey.get(key) : undefined;
      if (existing && qty !== null && existing.qty !== null) {
        const prevQty = existing.qty;
        const nextQty = prevQty + qty;
        if (costPrice !== undefined) {
          if (existing.costPrice === undefined) {
            existing.costPrice = costPrice;
          } else if (existing.costPrice !== costPrice && nextQty > 0) {
            const prevPrice = existing.costPrice;
            const weighted = Number(((prevPrice * prevQty + costPrice * qty) / nextQty).toFixed(2));
            existing.costPrice = weighted;
            existing.mergedCostNotes = existing.mergedCostNotes ?? [prevPrice];
            existing.mergedCostNotes.push(costPrice);
          }
        }
        existing.qty = nextQty;
        existing.rowNumbers.push(r.rowNumber);
      } else {
        const agg: Aggregated = {
          rowNumbers: [r.rowNumber],
          name,
          variantName,
          code: code || extraBarcodes?.[0]?.code || '',
          codeType: code ? codeType : (extraBarcodes?.[0]?.codeType ?? 'INTERNAL'),
          extraBarcodes,
          qty: qty ?? 1,
          costPrice,
          sku,
          sku2,
          supplierCode,
          sourceChannel,
          listPrice,
          salePrice,
          vatRate: vatRate ?? inferVatRateFromCategoryAndName(categoryPath ?? (categoryName ? [categoryName] : undefined), name),
          tags,
          brandName,
          categoryName,
          categoryPath,
          model,
          description,
          imageUrl: imageUrl ?? images?.[0],
          images,
          sourceUrl,
          attributes,
          initialStatus,
          serialPolicy,
          altCode,
          altCanonicalName,
          enrichmentSource,
          invalidReason,
        };
        items.push(agg);
        if (!invalidReason) byKey.set(key, agg);
      }
    }

    const allBarcodeSearchTerms = [
      ...new Set(
        items
          .filter((i) => !i.invalidReason)
          .flatMap((i) => [i.code, i.sku, i.sku2, i.supplierCode, ...(i.extraBarcodes ?? []).map((eb) => eb.code)])
          .filter((x): x is string => Boolean(x && x.trim()))
          .map((x) => normalizeBarcode(x))
          .flatMap((c) => {
            const stripped = c.replace(/^0+/, '');
            return stripped && stripped !== c ? [c, stripped, `0${stripped}`, `0${c}`] : [c, `0${c}`];
          }),
      ),
    ];
    const existingBarcodes = allBarcodeSearchTerms.length
      ? await this.prisma.productBarcode.findMany({
          where: { code: { in: allBarcodeSearchTerms } },
          include: {
            variant: {
              include: {
                product: { select: { id: true, name: true, status: true } },
                equivalenceGroup: { select: { id: true, altCode: true, canonicalName: true, status: true } },
              },
            },
          },
        })
      : [];

    const byCodeDb = new Map<string, typeof existingBarcodes>();
    for (const b of existingBarcodes) {
      const keys = new Set([b.code, normalizeBarcode(b.code), b.code.replace(/^0+/, ''), `0${b.code.replace(/^0+/, '')}`]);
      for (const k of keys) {
        if (!k) continue;
        const list = byCodeDb.get(k) ?? [];
        if (!list.some((x) => x.id === b.id)) list.push(b);
        byCodeDb.set(k, list);
      }
    }

    // 2. Barkod ile eşleşmeyen satırlar veya Aynı Tedarikçi Ana Çapası (HB_SKU / ASIN / TRENDYOL_CODE) için Satıcı Stok Kodu ile eşleştirme
    const sellerTerms = [
      ...new Set(
        items
          .filter((i) => !i.invalidReason)
          .flatMap((i) => [i.sku, i.sku2, i.supplierCode, i.code])
          .filter((x): x is string => Boolean(x && x.trim()))
          .map((x) => x.trim().toUpperCase())
          .flatMap((c) => [c, `PRD-${c}`, `IMP-${c}`]),
      ),
    ];
    const existingVariantsBySeller = sellerTerms.length
      ? await this.prisma.variant.findMany({
          where: {
            OR: [
              { sku: { in: sellerTerms, mode: 'insensitive' } },
              { sku2: { in: sellerTerms, mode: 'insensitive' } },
              { supplierCode: { in: sellerTerms, mode: 'insensitive' } },
            ],
          },
          include: {
            product: { select: { id: true, name: true, status: true } },
            equivalenceGroup: { select: { id: true, altCode: true, canonicalName: true, status: true } },
          },
        })
      : [];

    const bySellerCodeDb = new Map<string, (typeof existingVariantsBySeller)[number]>();
    for (const v of existingVariantsBySeller) {
      const rawSku = v.sku.toUpperCase();
      bySellerCodeDb.set(rawSku, v);
      if (rawSku.startsWith('PRD-') || rawSku.startsWith('IMP-')) {
        bySellerCodeDb.set(rawSku.slice(4), v);
      }
      if (v.sku2) bySellerCodeDb.set(v.sku2.toUpperCase(), v);
      if (v.supplierCode) bySellerCodeDb.set(v.supplierCode.toUpperCase(), v);
    }

    // Katalogdaki mevcut markaları yükle ("Yeni Marka" ve satıcı önekli marka kontrolü için)
    const dbBrandsRaw = (await this.prisma.brand?.findMany?.({ select: { name: true } })) ?? [];
    const existingDbBrands = new Map<string, string>();
    for (const b of dbBrandsRaw) {
      const norm = normalizeBrandTr(b.name);
      if (norm && !PLACEHOLDER_BRANDS.has(norm)) {
        existingDbBrands.set(norm, b.name);
      }
    }

    // Alternatif Çatı (TCH-ALT-XXX) eşleştirmesi için mevcut aktif grupları yükle
    const altCodeTerms = [...new Set(items.map((i) => i.altCode).filter((x): x is string => Boolean(x)))];
    const eqGroupsRaw = altCodeTerms.length
      ? ((await this.prisma.productEquivalenceGroup?.findMany?.({
          where: { altCode: { in: altCodeTerms }, status: 'ACTIVE' },
          select: { id: true, altCode: true },
        })) ?? [])
      : [];
    const eqGroupIdByAltCode = new Map(eqGroupsRaw.map((g) => [g.altCode.toUpperCase(), g.id]));

    // Aynı dosya içinde aynı EAN, SKU veya TCH-ALT koduyla gelen satırların otomatik eşleştirilmesi
    const preparedBatchItems = items.slice(0, 500).map((it, idx) => ({
      idx,
      rowNumber: it.rowNumbers[0] ?? idx + 2,
      invalid: Boolean(it.invalidReason),
      code: it.code,
      sku: it.sku ?? '',
      altCode: it.altCode ?? '',
      name: it.name,
    }));

    const anchorTypes = channelAnchorBarcodeTypes(effectiveChannel);

    const rows = items.map((item, itemIdx) => {
      if (item.invalidReason) {
        return {
          ...item,
          qty: item.qty ?? 0,
          status: 'INVALID' as const,
          action: 'CREATE_DRAFT' as const,
          matches: [],
          warnings: [] as string[],
          error: item.invalidReason,
        };
      }

      const warnings: string[] = [];
      let matchReason: 'BARCODE' | 'SELLER_CODE' | 'SUPPLIER_ANCHOR' | undefined;
      let autoAbsorbNewBarcode = false;

      const sellerCandidates = [item.sku, item.supplierCode, item.sku2]
        .filter((x): x is string => Boolean(x))
        .map((x) => normalizeBarcode(x).toUpperCase());

      // Katman 1: Aynı tedarikçi kanalında (ör. Hepsiburada) pazaryeri kodu (HB_SKU / ASIN) çapa önceliği taşır
      let matches: {
        barcodeId: string;
        variantId: string;
        sku: string;
        productId: string;
        productName: string;
        productStatus: string;
        codeType: BarcodeType;
        sourceChannel?: SupplierChannel | null;
        equivalenceGroupId?: string | null;
        altCode?: string | null;
      }[] = [];

      if (effectiveChannel !== 'OTHER' && sellerCandidates.length > 0) {
        const anchorBarcodeHit = sellerCandidates
          .flatMap((c) => byCodeDb.get(c) ?? [])
          .find(
            (b) =>
              anchorTypes.includes(b.codeType) ||
              b.variant.sourceChannel === effectiveChannel ||
              b.supplierChannel === effectiveChannel,
          );
        const anchorVariantHit = sellerCandidates
          .flatMap((c) => [bySellerCodeDb.get(c), bySellerCodeDb.get(`PRD-${c}`), bySellerCodeDb.get(`IMP-${c}`)])
          .find((v) => v && (!v.sourceChannel || v.sourceChannel === effectiveChannel));

        if (anchorBarcodeHit) {
          const eq = anchorBarcodeHit.variant.equivalenceGroup?.status === 'ACTIVE' ? anchorBarcodeHit.variant.equivalenceGroup : null;
          matches = [
            {
              barcodeId: anchorBarcodeHit.id,
              variantId: anchorBarcodeHit.variantId,
              sku: anchorBarcodeHit.variant.sku,
              productId: anchorBarcodeHit.variant.product.id,
              productName: anchorBarcodeHit.variant.product.name,
              productStatus: anchorBarcodeHit.variant.product.status,
              codeType: anchorBarcodeHit.codeType,
              sourceChannel: anchorBarcodeHit.variant.sourceChannel,
              equivalenceGroupId: eq?.id ?? null,
              altCode: eq?.altCode ?? null,
            },
          ];
          matchReason = 'SUPPLIER_ANCHOR';
        } else if (anchorVariantHit) {
          const eq = anchorVariantHit.equivalenceGroup?.status === 'ACTIVE' ? anchorVariantHit.equivalenceGroup : null;
          matches = [
            {
              barcodeId: `anchor:${anchorVariantHit.id}`,
              variantId: anchorVariantHit.id,
              sku: anchorVariantHit.sku,
              productId: anchorVariantHit.product.id,
              productName: anchorVariantHit.product.name,
              productStatus: anchorVariantHit.product.status,
              codeType: item.codeType,
              sourceChannel: anchorVariantHit.sourceChannel,
              equivalenceGroupId: eq?.id ?? null,
              altCode: eq?.altCode ?? null,
            },
          ];
          matchReason = 'SUPPLIER_ANCHOR';
        }

        if (matches.length === 1 && item.code && item.code.length >= 3) {
          const sameCodeAlreadyOnVariant = (byCodeDb.get(item.code) ?? []).some((b) => b.variantId === matches[0].variantId);
          if (!sameCodeAlreadyOnVariant) {
            autoAbsorbNewBarcode = true;
            warnings.push(
              `✓ Aynı Tedarikçi (${SUPPLIER_CHANNEL_TR[effectiveChannel]}) kodu eşleşti — Farklı EAN (${item.code}) mevcut karta ek barkod olarak otomatik işlenecek`,
            );
          } else {
            warnings.push(`Aynı Tedarikçi (${SUPPLIER_CHANNEL_TR[effectiveChannel]}) çapasıyla doğrulandı`);
          }
        }
      }

      if (matches.length === 0) {
        const extraHits = (item.extraBarcodes ?? [])
          .flatMap((eb) => byCodeDb.get(eb.code) ?? [])
          .filter((b, i, arr) => arr.findIndex((x) => x.variantId === b.variantId) === i);
        const codeHits = (byCodeDb.get(item.code) ?? []).length > 0 ? byCodeDb.get(item.code) ?? [] : extraHits;
        matches = codeHits.map((b) => {
          const eq = b.variant.equivalenceGroup?.status === 'ACTIVE' ? b.variant.equivalenceGroup : null;
          return {
            barcodeId: b.id,
            variantId: b.variantId,
            sku: b.variant.sku,
            productId: b.variant.product.id,
            productName: b.variant.product.name,
            productStatus: b.variant.product.status,
            codeType: b.codeType,
            sourceChannel: b.variant.sourceChannel,
            equivalenceGroupId: eq?.id ?? null,
            altCode: eq?.altCode ?? null,
          };
        });
        if (matches.length > 0) matchReason = 'BARCODE';
      }

      // Barkod ile eşleşmediyse (ör. satıcının kendi iç barkoduysa) Satıcı Stok Kodu ile eşleşmeyi dene
      if (matches.length === 0) {
        const allSellerCandidates = [item.sku, item.supplierCode, item.sku2, item.code]
          .filter((x): x is string => Boolean(x))
          .map((x) => normalizeBarcode(x));
        const barcodeBySeller = allSellerCandidates.flatMap((c) => byCodeDb.get(c) ?? [])[0];
        const foundVar = allSellerCandidates
          .flatMap((c) => [bySellerCodeDb.get(c), bySellerCodeDb.get(c.toUpperCase())])
          .find(Boolean);
        if (barcodeBySeller) {
          const eq = barcodeBySeller.variant.equivalenceGroup?.status === 'ACTIVE' ? barcodeBySeller.variant.equivalenceGroup : null;
          matches = [
            {
              barcodeId: barcodeBySeller.id,
              variantId: barcodeBySeller.variantId,
              sku: barcodeBySeller.variant.sku,
              productId: barcodeBySeller.variant.product.id,
              productName: barcodeBySeller.variant.product.name,
              productStatus: barcodeBySeller.variant.product.status,
              codeType: barcodeBySeller.codeType,
              sourceChannel: barcodeBySeller.variant.sourceChannel,
              equivalenceGroupId: eq?.id ?? null,
              altCode: eq?.altCode ?? null,
            },
          ];
          matchReason = 'SELLER_CODE';
          warnings.push(`Satıcı stok kodu (${barcodeBySeller.code}) ile sistemdeki ürünle eşleşti`);
        } else if (foundVar) {
          const eq = foundVar.equivalenceGroup?.status === 'ACTIVE' ? foundVar.equivalenceGroup : null;
          matches = [
            {
              barcodeId: `seller:${foundVar.id}`,
              variantId: foundVar.id,
              sku: foundVar.sku,
              productId: foundVar.product.id,
              productName: foundVar.product.name,
              productStatus: foundVar.product.status,
              codeType: item.codeType,
              sourceChannel: foundVar.sourceChannel,
              equivalenceGroupId: eq?.id ?? null,
              altCode: eq?.altCode ?? null,
            },
          ];
          matchReason = 'SELLER_CODE';
          warnings.push(`Satıcı stok kodu (${foundVar.sku}) ile sistemdeki ürünle eşleşti`);
        }
      }

      // Katman 3: İsim benzerliğine dayalı otomatik alternatif kod çatısı önerisi kaldırıldı;
      // yalnızca kesin aynı EAN veya aynı SKU ile gelen dosya içi satırlar otomatik aynı çatıya bağlanır.
      let linkToEquivalenceGroupId = item.altCode ? eqGroupIdByAltCode.get(item.altCode) : undefined;
      let linkToEquivalenceRowNumber: number | undefined;
      if (matches.length === 0 && !linkToEquivalenceGroupId && itemIdx < preparedBatchItems.length) {
        const itemSkuNorm = item.sku?.trim().toUpperCase() || '';
        const itemAltNorm = item.altCode?.trim().toUpperCase() || '';
        for (let j = 0; j < itemIdx; j++) {
          const other = preparedBatchItems[j];
          if (other.invalid) continue;
          const sameEan = Boolean(item.code && item.code.length >= 3 && other.code === item.code);
          const otherSkuNorm = other.sku.trim().toUpperCase();
          const sameSku = Boolean(itemSkuNorm && otherSkuNorm && itemSkuNorm === otherSkuNorm);
          const sameAlt = Boolean(itemAltNorm && other.altCode && itemAltNorm === other.altCode);
          if (sameEan || sameSku || sameAlt) {
            linkToEquivalenceRowNumber = other.rowNumber;
            warnings.push(
              `✓ Aynı ${sameAlt ? `Çatı Kodu (${itemAltNorm})` : sameEan ? 'EAN' : 'SKU'} (Satır #${other.rowNumber}) nedeniyle aynı Alternatif Kod Çatısına otomatik eklendi`,
            );
            break;
          }
        }
      }

      // Marka analizi: Yeni marka veya satıcı önekli marka ("Teknokapsül Huawei" vb.) uyarısı
      const brandAnalysis = analyzeImportBrand({
        brandName: item.brandName,
        productName: item.name,
        existingDbBrands,
      });
      if (brandAnalysis.warning) {
        warnings.push(brandAnalysis.warning);
      }

      if (isPurchaseOrder && item.costPrice === undefined) {
        warnings.push('Maliyet bilgisi zorunludur — tabloda birim maliyet giriniz');
      }
      if (item.rowNumbers.length > 1) {
        warnings.push(`Aynı ürün/kodlu ${item.rowNumbers.length} satır birleştirildi`);
      }
      if (item.mergedCostNotes?.length && item.costPrice !== undefined) {
        warnings.push(
          `Aynı barkod belgede farklı birim maliyetlerle geldi (${item.mergedCostNotes.join(' ₺, ')} ₺); ağırlıklı ortalama (${item.costPrice} ₺) uygulandı.`,
        );
      }
      if ((namesByCode.get(item.code)?.size ?? 0) > 1) {
        warnings.push('Bu kod dosya içinde farklı ürün adlarıyla da geçiyor (ortak barkod)');
      }
      if (!item.code || item.code.length < 3) {
        warnings.push('Barkod numarası yok — pazaryerinden getirilebilir veya manuel girilebilir');
      } else if (item.codeType === 'EAN' && !isValidGs1(item.code)) {
        warnings.push('EAN kontrol hanesi tutmuyor (mağaza koduysa tipini değiştirebilirsiniz)');
      }

      if (matches.length === 0) {
        return {
          ...item,
          brandName: brandAnalysis.brandName ?? item.brandName,
          isNewBrand: brandAnalysis.isNewBrand,
          isSellerPrefixedBrand: brandAnalysis.isSellerPrefixedBrand,
          suggestedBrand: brandAnalysis.suggestedBrand,
          brandWarning: brandAnalysis.warning,
          qty: item.qty!,
          status: 'NEW_DRAFT' as const,
          action: 'CREATE_DRAFT' as const,
          targetVariantId: undefined,
          matchReason,
          autoAbsorbNewBarcode: false,
          matches,
          linkToEquivalenceGroupId,
          linkToEquivalenceRowNumber,
          potentialEquivalents: [],
          warnings,
        };
      }
      if (matches.length === 1) {
        return {
          ...item,
          brandName: brandAnalysis.brandName ?? item.brandName,
          isNewBrand: brandAnalysis.isNewBrand,
          isSellerPrefixedBrand: brandAnalysis.isSellerPrefixedBrand,
          suggestedBrand: brandAnalysis.suggestedBrand,
          brandWarning: brandAnalysis.warning,
          qty: item.qty!,
          status: 'MATCHED' as const,
          action: 'USE_EXISTING' as const,
          targetVariantId: matches[0].variantId,
          matchReason,
          autoAbsorbNewBarcode,
          matches,
          linkToEquivalenceGroupId,
          potentialEquivalents: [],
          warnings,
        };
      }
      warnings.push(`Bu barkod sistemde ${matches.length} farklı üründe kayıtlı; lütfen eşleşmeyi doğrulayın veya ortak barkodlu yeni kart açın`);
      return {
        ...item,
        brandName: brandAnalysis.brandName ?? item.brandName,
        isNewBrand: brandAnalysis.isNewBrand,
        isSellerPrefixedBrand: brandAnalysis.isSellerPrefixedBrand,
        suggestedBrand: brandAnalysis.suggestedBrand,
        brandWarning: brandAnalysis.warning,
        qty: item.qty!,
        status: 'SHARED_CONFLICT' as const,
        action: 'USE_EXISTING' as const,
        targetVariantId: matches[0].variantId,
        matchReason,
        autoAbsorbNewBarcode,
        matches,
        potentialEquivalents: [],
        warnings,
      };
    });

    const summary = {
      totalRows: rows.length,
      matchedCount: rows.filter((r) => r.status === 'MATCHED').length,
      newDraftCount: rows.filter((r) => r.status === 'NEW_DRAFT').length,
      sharedConflictCount: rows.filter((r) => r.status === 'SHARED_CONFLICT').length,
      errorCount: rows.filter((r) => r.status === 'INVALID').length,
      newBrandCount: rows.filter((r) => Boolean((r as { isNewBrand?: boolean }).isNewBrand)).length,
      totalQty: rows.filter((r) => r.status !== 'INVALID').reduce((acc, r) => acc + r.qty, 0),
      effectiveChannel,
    };

    return { fileName: file.originalname, summary, rows };
  }

  async commit(ctx: AuditContext, dto: CommitImportDto) {
    if (!dto.rows?.length) throw new BadRequestException('İçe aktarılacak satır bulunamadı');

    const isCatalogOnly = dto.importMode === 'CATALOG_ONLY';
    const isPurchaseOrder = dto.importMode === 'PURCHASE_ORDER';
    const effectiveCreateBatch = isCatalogOnly ? false : isPurchaseOrder ? true : dto.createBatch;

    if (isPurchaseOrder) {
      for (const row of dto.rows) {
        if (row.costPrice === undefined || row.costPrice === null || !Number.isFinite(row.costPrice) || row.costPrice < 0) {
          throw new BadRequestException(`"${row.name}" için maliyet bilgisi zorunludur`);
        }
      }
    }

    const referenceNo =
      dto.referenceNo?.trim() ||
      `IMP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const result = await this.prisma.$transaction(
      async (tx) => {
        if (effectiveCreateBatch) {
          const dupRef = await tx.purchaseBatch.findUnique({ where: { referenceNo } });
          if (dupRef) throw new ConflictException(`Alım partisi referans numarası zaten var: ${referenceNo}`);
        }

        // Varsayılan marka/kategori (yalnızca ihtiyaç varsa oluşturulur)
        let defaultBrand: { id: string } | null = null;
        let defaultCategory: { id: string } | null = null;
        const brandCache = new Map<string, string>();
        const categoryCache = new Map<string, string>();

        const getBrandId = async (name?: string) => {
          if (name?.trim()) {
            const canonical = canonicalizeBrandName(name);
            const k = normalizeBrandKey(canonical);
            if (brandCache.has(k)) return brandCache.get(k)!;
            const existing = await tx.brand.findFirst({ where: { name: { equals: canonical, mode: 'insensitive' } } });
            const b = existing ?? (await tx.brand.create({ data: { name: canonical } }));
            brandCache.set(k, b.id);
            return b.id;
          }
          if (!defaultBrand) {
            defaultBrand =
              (await tx.brand.findFirst({ where: { name: { equals: 'TANIMSIZ', mode: 'insensitive' } } })) ??
              (await tx.brand.create({ data: { name: 'TANIMSIZ' } }));
          }
          return defaultBrand.id;
        };

        const getCategoryId = async (name?: string) => {
          if (name?.trim()) {
            const k = name.trim().toLowerCase();
            if (categoryCache.has(k)) return categoryCache.get(k)!;
            const existing = await tx.category.findFirst({
              where: { parentId: null, name: { equals: name.trim(), mode: 'insensitive' } },
            });
            let c = existing;
            if (!c) {
              c = await tx.category.create({ data: { name: name.trim(), parentId: null } });
              invalidateCategoryCache();
            }
            categoryCache.set(k, c.id);
            return c.id;
          }
          if (!defaultCategory) {
            defaultCategory = await tx.category.findFirst({
              where: { parentId: null, name: { equals: 'Tamamlanacak', mode: 'insensitive' } },
            });
            if (!defaultCategory) {
              defaultCategory = await tx.category.create({ data: { name: 'Tamamlanacak', parentId: null } });
              invalidateCategoryCache();
            }
          }
          return defaultCategory.id;
        };

        const ensureUniqueSku = async (preferred: string | undefined, code: string) => {
          const base = (preferred?.trim() || `IMP-${code}`).toUpperCase().replace(/[^A-Z0-9._-]/g, '-').slice(0, 48);
          let candidate = base || `IMP-${Date.now()}`;
          let n = 1;
          while (await tx.variant.findUnique({ where: { sku: candidate } })) {
            n += 1;
            candidate = `${base.slice(0, 42)}-${n}`;
          }
          return candidate;
        };

        const effectiveSupplierChannel: SupplierChannel =
          dto.supplierChannel ?? detectSupplierChannel(dto.supplierName);
        const createdProducts: { id: string; name: string; sku: string; code: string; codeType: BarcodeType }[] = [];
        const sharedBarcodeWarnings: { code: string; newProductName: string; sharedWith: string[] }[] = [];
        const createdVariantByRowNumber = new Map<number, string>();
        const pendingRowLinks: { newVariantId: string; targetRowNumber: number; canonicalName: string }[] = [];
        const batchLineMap = new Map<
          string,
          { variantId: string; barcodeCode: string; codeType: BarcodeType; expectedQty: number; expectedUnitPrice?: Prisma.Decimal | null }
        >();
        let linkedExistingCount = 0;
        let absorbedBarcodesCount = 0;
        let enrichedExistingCount = 0;
        let linkedGroupsCount = 0;

        for (const row of dto.rows) {
          const rawCode = normalizeBarcode(row.code ?? '');
          const effectiveCode =
            rawCode.length >= 3
              ? rawCode
              : (row.sku?.trim().toUpperCase() ||
                  row.supplierCode?.trim().toUpperCase() ||
                  `INT-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`);
          const effectiveCodeType: BarcodeType = rawCode.length >= 3 ? row.codeType : 'INTERNAL';
          const code = effectiveCode;

          const effectiveQty = isCatalogOnly ? (row.qty ?? 1) : row.qty;
          if (row.name.trim().length < 2 || !effectiveQty || !Number.isInteger(effectiveQty) || effectiveQty < 1) {
            throw new BadRequestException(`Geçersiz satır: ${row.name || code}`);
          }

          let variantId: string;
          let lineUnitPrice: Prisma.Decimal | null =
            row.costPrice !== undefined && row.costPrice !== null
              ? new Prisma.Decimal(row.costPrice)
              : row.salePrice !== undefined && row.salePrice !== null
                ? new Prisma.Decimal(row.salePrice)
                : row.listPrice !== undefined && row.listPrice !== null
                  ? new Prisma.Decimal(row.listPrice)
                  : null;

          if (row.action === 'USE_EXISTING') {
            if (!row.targetVariantId) {
              throw new BadRequestException(`"${row.name}" için mevcut varyant seçilmedi`);
            }
            const v = await tx.variant.findUnique({
              where: { id: row.targetVariantId },
              include: {
                barcodes: true,
                product: { include: { brand: true, category: true } },
              },
            });
            if (!v) throw new BadRequestException(`Seçilen varyant bulunamadı (${row.name})`);
            variantId = v.id;
            if (!lineUnitPrice && !isPurchaseOrder) lineUnitPrice = v.salePrice ?? v.listPrice ?? null;
            linkedExistingCount += 1;

            let didEnrichExisting = false;

            // Mevcut Ürün Kartındaki SADECE BOŞ / EKSİK alanları doldur (mevcut dolu verilere dokunma)
            if (v.product) {
              const pData: Prisma.ProductUpdateInput = {};
              if (!v.product.model && row.model?.trim()) pData.model = row.model.trim();
              if (!v.product.description && row.description?.trim()) pData.description = row.description.trim();
              if (!v.product.imageUrl && row.imageUrl?.trim()) pData.imageUrl = row.imageUrl.trim();
              if ((!v.product.images || v.product.images.length === 0) && row.images?.length) {
                pData.images = row.images;
              }
              if (!v.product.sourceUrl && row.sourceUrl?.trim()) pData.sourceUrl = row.sourceUrl.trim();
              if ((!v.product.tags || v.product.tags.length === 0) && row.tags?.length) pData.tags = row.tags;
              if (
                v.product.brand?.name &&
                isPlaceholderBrandName(v.product.brand.name) &&
                row.brandName?.trim()
              ) {
                const upgradedBrandId = await getBrandId(row.brandName);
                pData.brand = { connect: { id: upgradedBrandId } };
              }
              if (
                v.product.category?.name &&
                ['tamamlanacak', 'genel'].includes(v.product.category.name.toLowerCase()) &&
                (row.categoryPath?.length || row.categoryName?.trim())
              ) {
                const upgradedCatId = row.categoryPath?.length
                  ? (await ensureCategoryPath(tx, row.categoryPath)) ?? (await getCategoryId(row.categoryName))
                  : await getCategoryId(row.categoryName);
                pData.category = { connect: { id: upgradedCatId } };
              }
              if (Object.keys(pData).length > 0) {
                if (pData.description || pData.imageUrl) {
                  pData.enrichmentStatus = 'APPLIED';
                  pData.needsEnrichment = false;
                }
                pData.version = { increment: 1 };
                await tx.product.update({ where: { id: v.product.id }, data: pData });
                didEnrichExisting = true;
              }
            }

            // Mevcut Varyanttaki SADECE BOŞ / EKSİK alanları doldur
            const vData: Prisma.VariantUpdateInput = {};
            const preferredChannel = row.sourceChannel ?? (effectiveSupplierChannel !== 'OTHER' ? effectiveSupplierChannel : undefined);
            if (!v.sourceChannel && preferredChannel) vData.sourceChannel = preferredChannel;
            if (!v.sku2 && row.sku2?.trim()) vData.sku2 = row.sku2.trim();
            if (!v.supplierCode && row.supplierCode?.trim()) vData.supplierCode = row.supplierCode.trim();
            if (v.listPrice == null && row.listPrice !== undefined && row.listPrice !== null) {
              vData.listPrice = new Prisma.Decimal(row.listPrice);
            }
            if (v.salePrice == null && row.salePrice !== undefined && row.salePrice !== null) {
              vData.salePrice = new Prisma.Decimal(row.salePrice);
            }
            if (row.attributes && Object.keys(row.attributes).length > 0) {
              const curAttrs =
                v.attributes && typeof v.attributes === 'object' && !Array.isArray(v.attributes)
                  ? { ...(v.attributes as Record<string, string>) }
                  : {};
              let addedAttr = false;
              for (const [ak, av] of Object.entries(row.attributes)) {
                if (!curAttrs[ak] && av?.trim()) {
                  curAttrs[ak] = av.trim();
                  addedAttr = true;
                }
              }
              if (addedAttr) vData.attributes = curAttrs as Prisma.InputJsonValue;
            }
            if (Object.keys(vData).length > 0) {
              await tx.variant.update({ where: { id: v.id }, data: vData });
              didEnrichExisting = true;
            }

            // Eksik tüm barkodları (birincil + Tüm Barkodlar sütunu) ekle
            const existingBarcodeKeys = new Set(v.barcodes.map((b) => `${b.codeType}::${b.code}`));
            const candidateBarcodes: ExtraBarcodeEntry[] = [];
            if (rawCode.length >= 3) candidateBarcodes.push({ code, codeType: effectiveCodeType });
            for (const eb of row.extraBarcodes ?? []) {
              const normEb = normalizeBarcode(eb.code);
              if (normEb.length >= 3) candidateBarcodes.push({ code: normEb, codeType: eb.codeType });
            }

            let hasPrimaryBc = v.barcodes.some((b) => b.isPrimary);
            for (const cand of candidateBarcodes) {
              const key = `${cand.codeType}::${cand.code}`;
              if (existingBarcodeKeys.has(key)) continue;
              existingBarcodeKeys.add(key);
              await tx.productBarcode.create({
                data: {
                  variantId: v.id,
                  codeType: cand.codeType,
                  code: cand.code,
                  isPrimary: !hasPrimaryBc,
                  verified: false,
                  supplierChannel: preferredChannel ?? null,
                  supplierName: dto.supplierName?.trim() || null,
                  isAutoAbsorbed: true,
                  note: `Excel içe aktarım ile eksik barkod tamamlandı`,
                },
              });
              hasPrimaryBc = true;
              absorbedBarcodesCount += 1;
              didEnrichExisting = true;
              await this.audit.log(
                ctx,
                'AUTO_ABSORB_SUPPLIER_EAN',
                'Variant',
                v.id,
                undefined,
                {
                  sku: v.sku,
                  absorbedCode: cand.code,
                  codeType: cand.codeType,
                  supplierChannel: preferredChannel ?? effectiveSupplierChannel,
                },
                tx,
              );
            }

            if (didEnrichExisting) enrichedExistingCount += 1;

            // İstenirse mevcut varyantı da alternatif kod grubuna bağla
            const existingGroupTargetId = row.linkToEquivalenceGroupId;
            if ((existingGroupTargetId || row.linkToEquivalenceVariantId) && this.equivalence) {
              const linked = await this.equivalence.linkVariantInTransaction(tx, ctx, {
                newVariantId: v.id,
                targetGroupId: existingGroupTargetId,
                targetVariantId: row.linkToEquivalenceVariantId,
                canonicalName: row.altCanonicalName || row.name,
              });
              if (linked) linkedGroupsCount += 1;
            }
          } else {
            // Ürün kartı Belge 1'de (CATALOG_ONLY) doğrudan tamamlanmış ACTIVE olarak açılır; diğer modlarda tercihe göre DRAFT/ACTIVE açılır.
            const brandId = await getBrandId(row.brandName);
            const brandObj = await tx.brand.findUnique({ where: { id: brandId } });
            const brandMerged = mergeBrandDefaultsIntoProduct(brandObj, row.description, row.attributes);

            const categoryId = row.categoryPath?.length
              ? (await ensureCategoryPath(tx, row.categoryPath)) ?? (await getCategoryId(row.categoryName))
              : await getCategoryId(row.categoryName);
            const sku = await ensureUniqueSku(row.sku, code);

            const otherHolders = await tx.productBarcode.findMany({
              where: { code },
              include: { variant: { include: { product: { select: { name: true } } } } },
            });

            const hasCategory = Boolean(row.categoryPath?.length || row.categoryName?.trim());
            const hasExplicitMeta = Boolean(row.brandName?.trim() && hasCategory);
            const rowStatus = isCatalogOnly
              ? (row.initialStatus ?? dto.defaultNewStatus ?? 'ACTIVE')
              : (row.initialStatus ?? dto.defaultNewStatus ?? 'DRAFT');
            const isIntelFilled = Boolean(
              row.intelReviewPending || row.enrichmentSource?.includes('Türkçe Katalog Zekası'),
            );
            const isPixaFilled = Boolean(
              row.pixaReviewPending || row.enrichmentSource?.includes('Pixa Dahili Kataloğu'),
            );

            const product = await tx.product.create({
              data: {
                name: row.name.trim(),
                model: row.model?.trim() || null,
                description: brandMerged.description ?? (row.description?.trim() || null),
                imageUrl: row.imageUrl?.trim() || null,
                images: row.images ?? [],
                sourceUrl: row.sourceUrl?.trim() || null,
                brandId,
                categoryId,
                tags: row.tags ?? [],
                status: rowStatus,
                serialPolicy: row.serialPolicy ?? dto.defaultSerialPolicy ?? 'REQUIRED',
                intelReviewPending: isIntelFilled,
                pixaReviewPending: isPixaFilled,
                needsEnrichment: isCatalogOnly ? false : rowStatus === 'ACTIVE' ? false : !hasExplicitMeta,
                enrichmentStatus: row.sourceUrl || row.description ? 'APPLIED' : isCatalogOnly || hasExplicitMeta ? 'NONE' : 'PENDING',
              },
            });

            const lp = row.listPrice !== undefined && row.listPrice !== null ? new Prisma.Decimal(row.listPrice) : null;
            const sp = row.salePrice !== undefined && row.salePrice !== null ? new Prisma.Decimal(row.salePrice) : lp;
            const preferredChannel = row.sourceChannel ?? (effectiveSupplierChannel !== 'OTHER' ? effectiveSupplierChannel : null);

            const variant = await tx.variant.create({
              data: {
                productId: product.id,
                sku,
                sku2: row.sku2?.trim() || null,
                supplierCode: row.supplierCode?.trim() || null,
                sourceChannel: preferredChannel,
                name: row.variantName?.trim() || 'Standart',
                listPrice: lp,
                salePrice: sp,
                vatRate: row.vatRate ?? inferVatRateFromCategoryAndName(row.categoryPath, row.name),
                status: rowStatus,
                attributes: brandMerged.attributes as Prisma.InputJsonValue,
              },
            });
            const createdBcKeys = new Set<string>([`${effectiveCodeType}::${code}`]);
            await tx.productBarcode.create({
              data: {
                variantId: variant.id,
                codeType: effectiveCodeType,
                code,
                isPrimary: true,
                verified: false,
                supplierChannel: preferredChannel,
                supplierName: dto.supplierName?.trim() || null,
              },
            });

            // Excel içe aktarım sırasında barkod pazaryerinden güncellendiyse eski barkodu da ürün detayında görünmesi için ek barkod olarak sakla
            const rawOrig = row.originalCode?.trim();
            if (rawOrig) {
              const normOrig = normalizeBarcode(rawOrig) || rawOrig;
              const origType = detectBarcodeType(normOrig);
              const origKey = `${origType}::${normOrig}`;
              if (normOrig.length >= 3 && normOrig.toUpperCase() !== code.toUpperCase() && !createdBcKeys.has(origKey)) {
                createdBcKeys.add(origKey);
                await tx.productBarcode.create({
                  data: {
                    variantId: variant.id,
                    codeType: origType,
                    code: normOrig,
                    isPrimary: false,
                    verified: false,
                    supplierChannel: preferredChannel,
                    supplierName: dto.supplierName?.trim() || null,
                    note: 'Excel içe aktarımdaki eski barkod (pazaryeri barkoduyla güncellendi)',
                  },
                });
              }
            }

            // Excel "Tüm Barkodlar" sütunundan gelen ek barkodları da eksiksiz kaydet
            for (const eb of row.extraBarcodes ?? []) {
              const normEb = normalizeBarcode(eb.code);
              if (normEb.length < 3) continue;
              const k = `${eb.codeType}::${normEb}`;
              if (createdBcKeys.has(k)) continue;
              createdBcKeys.add(k);
              await tx.productBarcode.create({
                data: {
                  variantId: variant.id,
                  codeType: eb.codeType,
                  code: normEb,
                  isPrimary: false,
                  verified: false,
                  supplierChannel: preferredChannel,
                  supplierName: dto.supplierName?.trim() || null,
                },
              });
            }

            // Satırda gelen SKU / tedarikçi kodu ayrıca bir pazaryeri koduysa (HB_SKU, ASIN, TRENDYOL vb.) ek barkod olarak da kaydet
            const extraAnchorCode = [row.sku, row.supplierCode]
              .map((c) => normalizeBarcode(c ?? '').toUpperCase())
              .find((c) => c.length >= 4 && c !== code.toUpperCase());
            if (extraAnchorCode) {
              const detectedExtraType = detectBarcodeType(extraAnchorCode);
              const extraKey = `${detectedExtraType}::${extraAnchorCode}`;
              if (detectedExtraType !== 'EAN' && !createdBcKeys.has(extraKey)) {
                createdBcKeys.add(extraKey);
                await tx.productBarcode.create({
                  data: {
                    variantId: variant.id,
                    codeType: detectedExtraType,
                    code: extraAnchorCode,
                    isPrimary: false,
                    verified: false,
                    supplierChannel: preferredChannel,
                    supplierName: dto.supplierName?.trim() || null,
                  },
                });
              }
            }

            if ((row.linkToEquivalenceGroupId || row.linkToEquivalenceVariantId) && this.equivalence) {
              const linked = await this.equivalence.linkVariantInTransaction(tx, ctx, {
                newVariantId: variant.id,
                targetGroupId: row.linkToEquivalenceGroupId,
                targetVariantId: row.linkToEquivalenceVariantId,
                canonicalName: row.altCanonicalName || row.name,
              });
              if (linked) linkedGroupsCount += 1;
            }

            await this.audit.log(
              ctx,
              rowStatus === 'ACTIVE' ? 'IMPORT_EXCEL_ACTIVE' : 'IMPORT_EXCEL_DRAFT',
              'Product',
              product.id,
              undefined,
              { name: product.name, sku, code, codeType: effectiveCodeType, sharedWithCount: otherHolders.length },
              tx,
            );

            if (otherHolders.length > 0) {
              sharedBarcodeWarnings.push({
                code,
                newProductName: product.name,
                sharedWith: otherHolders.map((h) => `${h.variant.product.name} (${h.variant.sku})`),
              });
            }

            createdProducts.push({ id: product.id, name: product.name, sku, code, codeType: effectiveCodeType });
            variantId = variant.id;
            if (!lineUnitPrice && !isPurchaseOrder) lineUnitPrice = sp ?? lp ?? null;
          }

          if (row.rowNumber !== undefined) {
            createdVariantByRowNumber.set(row.rowNumber, variantId);
          }
          if (row.linkToEquivalenceRowNumber !== undefined) {
            pendingRowLinks.push({
              newVariantId: variantId,
              targetRowNumber: row.linkToEquivalenceRowNumber,
              canonicalName: row.name,
            });
          }

          if (effectiveCreateBatch) {
            const lineKey = `${variantId}::${code}`;
            const cur = batchLineMap.get(lineKey);
            if (cur) {
              const prevQty = cur.expectedQty;
              const nextQty = prevQty + effectiveQty;
              if (lineUnitPrice !== null && lineUnitPrice !== undefined) {
                if (!cur.expectedUnitPrice) {
                  cur.expectedUnitPrice = lineUnitPrice;
                } else if (nextQty > 0) {
                  const weighted =
                    (Number(cur.expectedUnitPrice) * prevQty + Number(lineUnitPrice) * effectiveQty) / nextQty;
                  cur.expectedUnitPrice = new Prisma.Decimal(weighted.toFixed(2));
                }
              }
              cur.expectedQty = nextQty;
            } else {
              batchLineMap.set(lineKey, {
                variantId,
                barcodeCode: code,
                codeType: effectiveCodeType,
                expectedQty: effectiveQty,
                expectedUnitPrice: lineUnitPrice,
              });
            }
          }
        }

        // Aynı Excel dosyası içinden birbirine bağlanan (In-Batch) TCH-ALT çatılarını oluştur
        if (pendingRowLinks.length > 0 && this.equivalence) {
          for (const link of pendingRowLinks) {
            const targetVariantId = createdVariantByRowNumber.get(link.targetRowNumber);
            if (targetVariantId && targetVariantId !== link.newVariantId) {
              const linked = await this.equivalence.linkVariantInTransaction(tx, ctx, {
                newVariantId: link.newVariantId,
                targetVariantId,
                canonicalName: link.canonicalName,
              });
              if (linked) linkedGroupsCount += 1;
            }
          }
        }

        let batch: { id: string; referenceNo: string; itemCount: number; totalExpectedQty: number } | undefined;
        if (effectiveCreateBatch) {
          const batchLines = [...batchLineMap.values()];
          const now = new Date();
          const createdBatch = await tx.purchaseBatch.create({
            data: {
              referenceNo,
              supplierName: dto.supplierName?.trim() || null,
              supplierChannel: effectiveSupplierChannel,
              waybillNo: dto.waybillNo?.trim() || null,
              sourceFile: dto.sourceFile?.trim() || null,
              status: 'OPEN',
              stage: isPurchaseOrder ? 'CARDS_DONE' : 'IMPORTED',
              isPurchased: isPurchaseOrder ? true : false,
              purchasedAt: isPurchaseOrder ? now : null,
              createdById: ctx.userId,
              purchasedById: ctx.userId,
              cardWorkCompletedAt: isPurchaseOrder ? now : null,
              cardWorkCompletedById: isPurchaseOrder ? ctx.userId : null,
              items: {
                create: batchLines.map((l) => ({
                  variantId: l.variantId,
                  barcodeCode: l.barcodeCode,
                  codeType: l.codeType,
                  expectedQty: l.expectedQty,
                  expectedUnitPrice: l.expectedUnitPrice ?? null,
                })),
              },
            },
          });
          await tx.processEvent.create({
            data: {
              actorId: ctx.userId ?? null,
              eventType: 'BATCH_CREATED',
              batchId: createdBatch.id,
              note: createdBatch.supplierName ? `Tedarikçi: ${createdBatch.supplierName}` : null,
              data: {
                referenceNo: createdBatch.referenceNo,
                waybillNo: createdBatch.waybillNo,
                sourceFile: createdBatch.sourceFile,
                itemCount: batchLines.length,
                totalExpectedQty: batchLines.reduce((a, b) => a + b.expectedQty, 0),
                importMode: dto.importMode ?? 'LEGACY',
              },
            },
          });
          if (isPurchaseOrder) {
            await tx.processEvent.create({
              data: {
                actorId: ctx.userId ?? null,
                eventType: 'PURCHASE_CONFIRMED',
                batchId: createdBatch.id,
                note: 'Satın alma sipariş belgesi (maliyetli) onaylandı → Dış kabul veya Doğrudan iç kabule hazır',
                data: { activeItemCount: batchLines.length },
              },
            });
          }
          await this.audit.log(
            ctx,
            'CREATE',
            'PurchaseBatch',
            createdBatch.id,
            undefined,
            { referenceNo: createdBatch.referenceNo, items: batchLines.length, importMode: dto.importMode ?? 'LEGACY' },
            tx,
          );
          batch = {
            id: createdBatch.id,
            referenceNo: createdBatch.referenceNo,
            itemCount: batchLines.length,
            totalExpectedQty: batchLines.reduce((a, b) => a + b.expectedQty, 0),
          };
        }

        return {
          importMode: dto.importMode ?? 'LEGACY',
          createdProductsCount: createdProducts.length,
          linkedExistingCount,
          enrichedExistingCount,
          absorbedBarcodesCount,
          linkedGroupsCount,
          sharedBarcodeWarnings,
          createdProducts,
          batch,
        };
      },
      { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    if (result.createdProducts.length > 0 && this.catalog) {
      await this.catalog.assignHepsiburadaCategoriesToProducts(ctx, false).catch(() => undefined);
    }
    return result;
  }

  async listBatches(canViewCost = true) {
    const rows = await this.prisma.purchaseBatch.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        items: {
          include: {
            variant: { include: { product: { select: { id: true, name: true, status: true, needsEnrichment: true } } } },
          },
        },
      },
    });
    if (canViewCost) return rows;
    return rows.map((b) => ({
      ...b,
      items: b.items.map((i) => ({
        ...i,
        expectedUnitPrice: null,
        variant: { ...i.variant, listPrice: null, salePrice: null },
      })),
    }));
  }

  async getBatch(id: string, canViewCost = true) {
    const b = await this.prisma.purchaseBatch.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            variant: { include: { product: { include: { brand: true, category: true } } } },
          },
        },
      },
    });
    if (!b) throw new NotFoundException('Alım partisi bulunamadı');
    if (canViewCost) return b;
    return {
      ...b,
      items: b.items.map((i) => ({
        ...i,
        expectedUnitPrice: null,
        variant: { ...i.variant, listPrice: null, salePrice: null },
      })),
    };
  }

  /**
   * Önizleme tablosundaki mevcut durumlarla orijinal Excel satırlarını karşılaştıran .xlsx raporu üretir.
   * Katalogda kartı olan/olmayan ürünler renkli durum sütunu ile net biçimde ayrıştırılır.
   */
  async buildComparisonWorkbook(input: {
    fileName?: string;
    rows: Array<{
      rowNumbers?: number[];
      rawName?: string;
      name: string;
      code?: string;
      qty: number;
      sku?: string;
      brandName?: string;
      isNewBrand?: boolean;
      suggestedBrand?: string;
      categoryName?: string;
      listPrice?: number | null;
      salePrice?: number | null;
      status: string;
      action?: string;
      enrichmentSource?: string;
      matches?: Array<{ sku?: string; productName?: string; productStatus?: string }>;
      warnings?: string[];
      error?: string;
    }>;
  }): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'TechCity ERP';
    wb.created = new Date();

    const ws = wb.addWorksheet('Karsilastirma_Raporu');
    const headers = [
      'Excel Satır No',
      'Ürün Kartı Durumu',
      'Orijinal Excel Ürün Adı',
      'ERP / Zenginleştirilmiş Ürün Adı',
      'Barkod / Kod',
      'SKU',
      'Adet',
      'Marka',
      'Kategori',
      'Liste Fiyatı',
      'Satış Fiyatı',
      'Katalogdaki Eşleşen Kart',
      'Bilgi Kaynağı',
      'Uyarılar / Hata',
    ];
    const headerRow = ws.addRow(headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    headerRow.alignment = { vertical: 'middle' };
    headerRow.height = 24;

    const dbBrandsRaw = (await this.prisma.brand?.findMany?.({ select: { name: true } })) ?? [];
    const existingDbBrands = new Map<string, string>();
    for (const b of dbBrandsRaw) {
      const norm = normalizeBrandTr(b.name);
      if (norm && !PLACEHOLDER_BRANDS.has(norm)) {
        existingDbBrands.set(norm, b.name);
      }
    }

    let matchedCount = 0;
    let missingCardCount = 0;
    let conflictCount = 0;
    let invalidCount = 0;
    let newBrandCount = 0;
    let totalQty = 0;

    for (const r of input.rows) {
      let statusText = 'Ürün Kartı Yok (Yeni Taslak Açılacak)';
      let fillArgb = 'FFFFEDD5';
      let fontArgb = 'FF9A3412';

      if (r.status === 'INVALID') {
        statusText = 'Geçersiz / Hatalı Satır';
        fillArgb = 'FFFEE2E2';
        fontArgb = 'FF991B1B';
        invalidCount += 1;
      } else if (r.status === 'MATCHED' || r.action === 'USE_EXISTING') {
        statusText = 'Katalogda Var';
        fillArgb = 'FFDCFCE7';
        fontArgb = 'FF166534';
        matchedCount += 1;
      } else if (r.status === 'SHARED_CONFLICT') {
        statusText = 'Ortak Barkod Çakışması (Kart Kontrolü Gerekli)';
        fillArgb = 'FFFEF3C7';
        fontArgb = 'FF92400E';
        conflictCount += 1;
      } else {
        missingCardCount += 1;
      }

      if (r.status !== 'INVALID' && Number.isFinite(r.qty)) {
        totalQty += r.qty;
      }

      const brandAnalysis = analyzeImportBrand({
        brandName: r.brandName,
        productName: r.rawName || r.name || '',
        existingDbBrands,
      });
      const effectiveBrandName = r.brandName?.trim() || brandAnalysis.brandName || '';
      const isNewBrand = Boolean(r.isNewBrand ?? brandAnalysis.isNewBrand);
      const suggestedBrand = r.suggestedBrand || brandAnalysis.suggestedBrand;
      if (isNewBrand) newBrandCount += 1;

      const matchedCardLabel = r.matches?.length
        ? r.matches.map((m) => `${m.productName ?? ''} (${m.sku ?? ''})`).join(' | ')
        : '—';

      const warningList = [...(r.warnings ?? [])];
      if (isNewBrand && !warningList.some((w) => /yeni marka/i.test(w))) {
        warningList.unshift(
          suggestedBrand
            ? `Yeni Marka / Satıcı Öneki: "${effectiveBrandName}" (Olası gerçek marka: ${suggestedBrand})`
            : `Yeni Marka: "${effectiveBrandName || 'Belirsiz'}" katalogda kayıtlı değil`,
        );
      }

      const row = ws.addRow([
        r.rowNumbers?.length ? r.rowNumbers.join(', ') : '',
        statusText,
        r.rawName || r.name || '',
        r.name || '',
        String(r.code ?? ''),
        r.sku || '',
        r.qty ?? 0,
        isNewBrand && effectiveBrandName ? `${effectiveBrandName} [YENİ MARKA]` : effectiveBrandName,
        r.categoryName || '',
        r.listPrice ?? '',
        r.salePrice ?? '',
        matchedCardLabel,
        r.enrichmentSource || (r.status === 'MATCHED' ? 'Mevcut Katalog' : 'Bekliyor'),
        [r.error, ...warningList].filter(Boolean).join(' | '),
      ]);

      row.getCell(5).numFmt = '@';
      row.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
      row.getCell(2).font = { bold: true, color: { argb: fontArgb } };
      if (isNewBrand) {
        const brandCell = row.getCell(8);
        brandCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEB3B' } };
        brandCell.font = { bold: true, color: { argb: 'FF991B1B' } };
        brandCell.border = {
          top: { style: 'medium', color: { argb: 'FFD97706' } },
          bottom: { style: 'medium', color: { argb: 'FFD97706' } },
          left: { style: 'medium', color: { argb: 'FFD97706' } },
          right: { style: 'medium', color: { argb: 'FFD97706' } },
        };
        brandCell.note = suggestedBrand
          ? `Yeni Marka / Satıcı öneki uyarısı! Önerilen gerçek marka: ${suggestedBrand}`
          : 'Yeni Marka uyarısı: Bu marka sistemde kayıtlı değil.';
      }
    }

    ws.columns = [
      { width: 15 },
      { width: 34 },
      { width: 42 },
      { width: 44 },
      { width: 20 },
      { width: 18 },
      { width: 10 },
      { width: 28 },
      { width: 24 },
      { width: 14 },
      { width: 14 },
      { width: 38 },
      { width: 26 },
      { width: 46 },
    ];
    ws.autoFilter = { from: 'A1', to: 'N1' };

    const summarySheet = wb.addWorksheet('Ozet');
    summarySheet.addRow(['TechCity ERP — Satın Alım Excel & Katalog Karşılaştırma Özeti']).font = { bold: true, size: 13 };
    summarySheet.addRow(['Kaynak Dosya', input.fileName || 'excel_listesi.xlsx']);
    summarySheet.addRow(['Oluşturma Tarihi', new Date().toLocaleString('tr-TR')]);
    summarySheet.addRow([]);
    summarySheet.addRow(['Toplam Satır', input.rows.length]);
    summarySheet.addRow(['Katalogda Var (Hazır Kartlı)', matchedCount]);
    summarySheet.addRow(['Ürün Kartı Yok (Yeni Taslak)', missingCardCount]);
    summarySheet.addRow(['Ortak Barkod Çakışması', conflictCount]);
    summarySheet.addRow(['Yeni Marka / Satıcı Öneki Uyarısı', newBrandCount]);
    summarySheet.addRow(['Geçersiz / Hatalı Satır', invalidCount]);
    summarySheet.addRow(['Toplam Geçerli Ürün Adedi', totalQty]);
    summarySheet.columns = [{ width: 34 }, { width: 32 }];

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  async logExportComparison(ctx: AuditContext, input: { fileName?: string; rows: any[] }, outName: string) {
    const rowCount = input.rows?.length ?? 0;
    const readyCount = input.rows?.filter((r) => r.hadCard).length ?? 0;
    await this.audit.log(
      ctx,
      'EXCEL_EXPORT',
      'CatalogImportComparison',
      input.fileName || 'comparison',
      undefined,
      {
        fileName: outName,
        originalFile: input.fileName,
        rowCount,
        readyProductCount: readyCount,
        missingProductCount: rowCount - readyCount,
      },
    );
  }
}
