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

export interface ColumnMapping {
  nameCol: string;
  codeCol: string;
  qtyCol: string;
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
}

export interface CommitImportRow {
  name: string;
  code: string;
  codeType: BarcodeType;
  qty: number;
  action: 'USE_EXISTING' | 'CREATE_DRAFT';
  targetVariantId?: string;
  sku?: string;
  sku2?: string;
  supplierCode?: string;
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
  initialStatus?: 'DRAFT' | 'ACTIVE';
  enrichmentSource?: string;
  intelReviewPending?: boolean;
  linkToEquivalenceGroupId?: string;
  linkToEquivalenceVariantId?: string;
}

export interface CommitImportDto {
  rows: CommitImportRow[];
  createBatch: boolean;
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

function tokenizeImportName(raw: string): Set<string> {
  const stop = new Set(['ve', 'ile', 'icin', 'için', 'usb', 'siyah', 'beyaz', 'adet', 'set', 'paket', 'yeni']);
  return new Set(
    raw
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && !stop.has(w)),
  );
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
    const codeCol = find([/barkod/, /barcode/, /ean/, /gtin/, /asin/, /fnsku/, /hb\s*kod/, /mağaza\s*kod/, /ürün\s*kod/, /^kod$/]);
    return {
      nameCol: find([
        /ürün\s*ad/,
        /urun\s*ad/,
        /product\s*name/,
        /item\s*desc/,
        /malzeme\s*k[ıi]sa\s*metni/,
        /ürün\s*tan[ıi]m/,
        /^ad[ıi]?$/,
        /başlık/,
        /title/,
        /stok\s*ad/,
      ]),
      codeCol,
      qtyCol: find([/adet/, /stok\s*aded/, /stok/, /miktar/, /qty/, /quantity/, /^units?$/, /\bunits?\b/, /say[ıi]/]),
      skuCol: find(
        [
          /^sku$/,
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
      listPriceCol: find([/liste\s*fiyat/, /piyasa\s*fiyat/, /psf/, /list\s*price/]),
      salePriceCol: find([/sat[ıi][sş]\s*fiyat/, /fiyat/, /price/]),
      vatRateCol: find([/kdv/, /vergi/, /vat/]),
      tagsCol: find([/etiket/, /tag/]),
      brandCol: find([/marka/, /brand/]),
      categoryCol: find([/kategori/, /category/]),
      codeTypeCol: find([/kod\s*tip/, /code\s*type/]),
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

  async inspect(file: Express.Multer.File) {
    const { headers, rawRows } = await this.readRows(file);
    const sampleRows = rawRows.slice(0, 5).map((r) => r.values);
    return {
      fileName: file.originalname,
      headers,
      totalRows: rawRows.length,
      sampleRows,
      suggestedMapping: this.suggestMapping(headers),
      suggestedSupplierChannel: this.detectChannelFromInspect(file.originalname || '', headers, sampleRows),
    };
  }

  async preview(
    file: Express.Multer.File,
    mapping: ColumnMapping,
    supplierMeta?: { supplierName?: string; supplierChannel?: SupplierChannel },
  ) {
    if (!mapping.nameCol || !mapping.qtyCol) {
      throw new BadRequestException('Ürün Adı ve Stok Adedi sütunları eşleştirilmelidir');
    }
    const { rawRows } = await this.readRows(file);
    const effectiveChannel: SupplierChannel =
      supplierMeta?.supplierChannel ?? detectSupplierChannel(supplierMeta?.supplierName);

    // Aynı dosya içinde aynı (code, name) satırlarını birleştir; aynı code farklı name ise ortak barkod uyarısı ver.
    interface Aggregated {
      rowNumbers: number[];
      name: string;
      code: string;
      codeType: BarcodeType;
      qty: number | null;
      sku?: string;
      sku2?: string;
      supplierCode?: string;
      listPrice?: number;
      salePrice?: number;
      vatRate?: number;
      tags?: string[];
      brandName?: string;
      categoryName?: string;
      invalidReason?: string;
    }

    const items: Aggregated[] = [];
    const byKey = new Map<string, Aggregated>();
    const namesByCode = new Map<string, Set<string>>();

    for (const r of rawRows) {
      const rawName = (r.values[mapping.nameCol] ?? '').trim();
      const code = mapping.codeCol ? normalizeBarcode(r.values[mapping.codeCol] ?? '') : '';
      const qtyRaw = r.values[mapping.qtyCol] ?? '';
      const qty = parseQty(qtyRaw);
      const explicitType = mapping.codeTypeCol ? parseCodeType(r.values[mapping.codeTypeCol]) : null;
      const codeType = explicitType ?? (code.length >= 3 ? detectBarcodeType(code) : 'INTERNAL');
      let sku = mapping.skuCol ? r.values[mapping.skuCol]?.trim().toUpperCase() || undefined : undefined;
      if (!sku) {
        // Kullanıcı opsiyonel SKU sütununu seçmemiş olsa bile satırda Malzeme / HBCV / ASIN / FNSKU / FCSku kodu varsa otomatik yakala
        for (const [colName, colVal] of Object.entries(r.values)) {
          if (colName === mapping.codeCol || colName === mapping.nameCol || colName === mapping.qtyCol) continue;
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
      const listPrice = mapping.listPriceCol ? parsePrice(r.values[mapping.listPriceCol]) : undefined;
      const salePrice = mapping.salePriceCol ? parsePrice(r.values[mapping.salePriceCol]) : undefined;
      const vatRate = mapping.vatRateCol ? parseVatRate(r.values[mapping.vatRateCol]) : undefined;
      const tags = mapping.tagsCol ? r.values[mapping.tagsCol]?.split(/[,#]/).map((t) => t.trim()).filter(Boolean) : undefined;
      const brandName = mapping.brandCol ? r.values[mapping.brandCol]?.trim() || undefined : undefined;
      const categoryName = mapping.categoryCol ? r.values[mapping.categoryCol]?.trim() || undefined : undefined;

      const hasAnyIdentifier =
        rawName.length >= 2 ||
        code.length >= 2 ||
        Boolean(sku && sku.length >= 2) ||
        Boolean(sku2 && sku2.length >= 2) ||
        Boolean(supplierCode && supplierCode.length >= 2);
      const name = rawName || code || sku || sku2 || supplierCode || '';

      let invalidReason: string | undefined;
      if (!hasAnyIdentifier) {
        invalidReason = 'Ürüne ait hiçbir tanımlayıcı bilgi (ad, barkod, SKU veya satıcı kodu) yok';
      } else if (qty === null) {
        invalidReason = `Geçersiz stok adedi: "${qtyRaw}"`;
      }

      if (code) {
        const set = namesByCode.get(code) ?? new Set<string>();
        set.add(name.toLowerCase());
        namesByCode.set(code, set);
      }

      const key = `${code}::${name.toLowerCase()}`;
      const existing = !invalidReason ? byKey.get(key) : undefined;
      if (existing && qty !== null && existing.qty !== null) {
        existing.qty += qty;
        existing.rowNumbers.push(r.rowNumber);
      } else {
        const agg: Aggregated = {
          rowNumbers: [r.rowNumber],
          name,
          code,
          codeType,
          qty,
          sku,
          sku2,
          supplierCode,
          listPrice,
          salePrice,
          vatRate,
          tags,
          brandName,
          categoryName,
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
          .flatMap((i) => [i.code, i.sku, i.sku2, i.supplierCode])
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

    // Katman 3 (Farklı Tedarikçi Olası Aynı Ürün): Katalogdaki mevcut varyantları hafif sorguyla yükle
    const catalogCandidates = await this.prisma.variant.findMany({
      where: { product: { status: { not: 'ARCHIVED' } } },
      select: {
        id: true,
        sku: true,
        sourceChannel: true,
        product: {
          select: {
            id: true,
            name: true,
            model: true,
            brand: { select: { name: true } },
          },
        },
        barcodes: { orderBy: [{ isPrimary: 'desc' }], take: 3, select: { code: true, codeType: true } },
        equivalenceGroup: { select: { id: true, altCode: true, canonicalName: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 400,
    });
    const preparedCatalogCandidates = catalogCandidates.map((c) => ({
      v: c,
      tokens: tokenizeImportName(`${c.product.name} ${c.product.model ?? ''}`),
      brandNorm: c.product.brand.name.trim().toLowerCase(),
      primaryBarcode: c.barcodes[0]?.code ?? c.sku,
    }));

    const anchorTypes = channelAnchorBarcodeTypes(effectiveChannel);

    const rows = items.map((item) => {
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
        matches = (byCodeDb.get(item.code) ?? []).map((b) => {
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

      // Katman 3: Eşleşmeyen (NEW_DRAFT) satırlar için farklı tedarikçi / farklı EAN olası aynı ürün tespiti
      let potentialEquivalents: {
        variantId: string;
        productId: string;
        productName: string;
        brandName: string;
        sku: string;
        primaryBarcode: string;
        sourceChannel: SupplierChannel | null;
        equivalenceGroupId: string | null;
        altCode: string | null;
        score: number;
      }[] = [];

      if (matches.length === 0 && item.name.trim().length >= 3) {
        const rowTokens = tokenizeImportName(item.name);
        const rowBrand = item.brandName?.trim().toLowerCase();
        if (rowTokens.size >= 2) {
          potentialEquivalents = preparedCatalogCandidates
            .map((cand) => {
              let overlap = 0;
              for (const t of rowTokens) {
                if (cand.tokens.has(t)) overlap += 1;
              }
              if (overlap < 2) return null;
              const unionSize = new Set([...rowTokens, ...cand.tokens]).size;
              let score = unionSize ? overlap / unionSize : 0;
              if (rowBrand && cand.brandNorm === rowBrand) score += 0.2;
              else if (rowBrand && cand.brandNorm && cand.brandNorm !== rowBrand) return null;
              if (score < 0.45) return null;
              const eq = cand.v.equivalenceGroup?.status === 'ACTIVE' ? cand.v.equivalenceGroup : null;
              return {
                variantId: cand.v.id,
                productId: cand.v.product.id,
                productName: cand.v.product.name,
                brandName: cand.v.product.brand.name,
                sku: cand.v.sku,
                primaryBarcode: cand.primaryBarcode,
                sourceChannel: cand.v.sourceChannel,
                equivalenceGroupId: eq?.id ?? null,
                altCode: eq?.altCode ?? null,
                score: Math.min(99, Math.round(score * 100)),
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x))
            .sort((a, b) => b.score - a.score)
            .slice(0, 5);
        }
      }

      if (item.rowNumbers.length > 1) {
        warnings.push(`Aynı ürün/kodlu ${item.rowNumbers.length} satır birleştirildi`);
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
          qty: item.qty!,
          status: 'NEW_DRAFT' as const,
          action: 'CREATE_DRAFT' as const,
          targetVariantId: undefined,
          matchReason,
          autoAbsorbNewBarcode: false,
          matches,
          potentialEquivalents,
          warnings,
        };
      }
      if (matches.length === 1) {
        return {
          ...item,
          qty: item.qty!,
          status: 'MATCHED' as const,
          action: 'USE_EXISTING' as const,
          targetVariantId: matches[0].variantId,
          matchReason,
          autoAbsorbNewBarcode,
          matches,
          potentialEquivalents: [],
          warnings,
        };
      }
      warnings.push(`Bu barkod sistemde ${matches.length} farklı üründe kayıtlı; lütfen eşleşmeyi doğrulayın veya ortak barkodlu yeni kart açın`);
      return {
        ...item,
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
      totalQty: rows.filter((r) => r.status !== 'INVALID').reduce((acc, r) => acc + r.qty, 0),
      effectiveChannel,
    };

    return { fileName: file.originalname, summary, rows };
  }

  async commit(ctx: AuditContext, dto: CommitImportDto) {
    if (!dto.rows?.length) throw new BadRequestException('İçe aktarılacak satır bulunamadı');

    const referenceNo =
      dto.referenceNo?.trim() ||
      `IMP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const result = await this.prisma.$transaction(
      async (tx) => {
        if (dto.createBatch) {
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
            const k = name.trim().toLowerCase();
            if (brandCache.has(k)) return brandCache.get(k)!;
            const existing = await tx.brand.findFirst({ where: { name: { equals: name.trim(), mode: 'insensitive' } } });
            const b = existing ?? (await tx.brand.create({ data: { name: name.trim() } }));
            brandCache.set(k, b.id);
            return b.id;
          }
          if (!defaultBrand) {
            defaultBrand =
              (await tx.brand.findFirst({ where: { name: { equals: 'Tanımsız', mode: 'insensitive' } } })) ??
              (await tx.brand.create({ data: { name: 'Tanımsız' } }));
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
        const batchLineMap = new Map<
          string,
          { variantId: string; barcodeCode: string; codeType: BarcodeType; expectedQty: number; expectedUnitPrice?: Prisma.Decimal | null }
        >();
        let linkedExistingCount = 0;
        let absorbedBarcodesCount = 0;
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

          if (row.name.trim().length < 2 || !Number.isInteger(row.qty) || row.qty < 1) {
            throw new BadRequestException(`Geçersiz satır: ${row.name || code}`);
          }

          let variantId: string;
          let lineUnitPrice: Prisma.Decimal | null =
            row.salePrice !== undefined && row.salePrice !== null
              ? new Prisma.Decimal(row.salePrice)
              : row.listPrice !== undefined && row.listPrice !== null
                ? new Prisma.Decimal(row.listPrice)
                : null;

          if (row.action === 'USE_EXISTING') {
            if (!row.targetVariantId) {
              throw new BadRequestException(`"${row.name}" için mevcut varyant seçilmedi`);
            }
            const v = await tx.variant.findUnique({ where: { id: row.targetVariantId }, include: { barcodes: true } });
            if (!v) throw new BadRequestException(`Seçilen varyant bulunamadı (${row.name})`);
            variantId = v.id;
            if (!lineUnitPrice) lineUnitPrice = v.salePrice ?? v.listPrice ?? null;
            linkedExistingCount += 1;

            // Tedarikçi kanalı boşsa doldur
            if (!v.sourceChannel && effectiveSupplierChannel !== 'OTHER') {
              await tx.variant.update({ where: { id: v.id }, data: { sourceChannel: effectiveSupplierChannel } });
            }

            // Aynı tedarikçi + farklı EAN veya yeni barkod geldiyse mevcut varyanta ek barkod olarak otomatik kaydet
            if (rawCode.length >= 3) {
              const alreadyHas = v.barcodes.some((b) => b.code === code && b.codeType === effectiveCodeType);
              if (!alreadyHas) {
                await tx.productBarcode.create({
                  data: {
                    variantId: v.id,
                    codeType: effectiveCodeType,
                    code,
                    isPrimary: v.barcodes.length === 0,
                    verified: false,
                    supplierChannel: effectiveSupplierChannel !== 'OTHER' ? effectiveSupplierChannel : null,
                    supplierName: dto.supplierName?.trim() || null,
                    isAutoAbsorbed: true,
                    note: `Aynı tedarikçi (${SUPPLIER_CHANNEL_TR[effectiveSupplierChannel]}) ile otomatik eklenen farklı EAN`,
                  },
                });
                absorbedBarcodesCount += 1;
                await this.audit.log(
                  ctx,
                  'AUTO_ABSORB_SUPPLIER_EAN',
                  'Variant',
                  v.id,
                  undefined,
                  {
                    sku: v.sku,
                    absorbedCode: code,
                    codeType: effectiveCodeType,
                    supplierChannel: effectiveSupplierChannel,
                  },
                  tx,
                );
              }
            }

            // İstenirse mevcut varyantı da alternatif kod grubuna bağla
            if ((row.linkToEquivalenceGroupId || row.linkToEquivalenceVariantId) && this.equivalence) {
              const linked = await this.equivalence.linkVariantInTransaction(tx, ctx, {
                newVariantId: v.id,
                targetGroupId: row.linkToEquivalenceGroupId,
                targetVariantId: row.linkToEquivalenceVariantId,
                canonicalName: row.name,
              });
              if (linked) linkedGroupsCount += 1;
            }
          } else {
            // Ürün kartı önce Taslak (DRAFT) olarak açılır; ihtiyaç duyulan bilgiler sonradan tamamlanır.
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
            const rowStatus = row.initialStatus ?? dto.defaultNewStatus ?? 'DRAFT';
            const isIntelFilled = Boolean(
              row.intelReviewPending || row.enrichmentSource?.includes('Türkçe Katalog Zekası'),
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
                serialPolicy: 'REQUIRED', // Tüm ürünler zorunlu seri takipli olmak zorundadır
                intelReviewPending: isIntelFilled,
                needsEnrichment: rowStatus === 'ACTIVE' ? false : !hasExplicitMeta,
                enrichmentStatus: row.sourceUrl || row.description ? 'APPLIED' : hasExplicitMeta ? 'NONE' : 'PENDING',
              },
            });

            const lp = row.listPrice !== undefined && row.listPrice !== null ? new Prisma.Decimal(row.listPrice) : null;
            const sp = row.salePrice !== undefined && row.salePrice !== null ? new Prisma.Decimal(row.salePrice) : lp;

            const variant = await tx.variant.create({
              data: {
                productId: product.id,
                sku,
                sku2: row.sku2?.trim() || null,
                supplierCode: row.supplierCode?.trim() || null,
                sourceChannel: effectiveSupplierChannel !== 'OTHER' ? effectiveSupplierChannel : null,
                name: 'Standart',
                listPrice: lp,
                salePrice: sp,
                vatRate: row.vatRate ?? 20,
                status: rowStatus,
                attributes: brandMerged.attributes as Prisma.InputJsonValue,
              },
            });
            await tx.productBarcode.create({
              data: {
                variantId: variant.id,
                codeType: effectiveCodeType,
                code,
                isPrimary: true,
                verified: false,
                supplierChannel: effectiveSupplierChannel !== 'OTHER' ? effectiveSupplierChannel : null,
                supplierName: dto.supplierName?.trim() || null,
              },
            });

            // Satırda gelen SKU / tedarikçi kodu ayrıca bir pazaryeri koduysa (HB_SKU, ASIN, TRENDYOL vb.) ek barkod olarak da kaydet
            const extraAnchorCode = [row.sku, row.supplierCode]
              .map((c) => normalizeBarcode(c ?? '').toUpperCase())
              .find((c) => c.length >= 4 && c !== code.toUpperCase());
            if (extraAnchorCode) {
              const detectedExtraType = detectBarcodeType(extraAnchorCode);
              if (detectedExtraType !== 'EAN' && detectedExtraType !== effectiveCodeType) {
                await tx.productBarcode.create({
                  data: {
                    variantId: variant.id,
                    codeType: detectedExtraType,
                    code: extraAnchorCode,
                    isPrimary: false,
                    verified: false,
                    supplierChannel: effectiveSupplierChannel !== 'OTHER' ? effectiveSupplierChannel : null,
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
                canonicalName: row.name,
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
            if (!lineUnitPrice) lineUnitPrice = sp ?? lp ?? null;
          }

          if (dto.createBatch) {
            const lineKey = `${variantId}::${code}`;
            const cur = batchLineMap.get(lineKey);
            if (cur) cur.expectedQty += row.qty;
            else batchLineMap.set(lineKey, { variantId, barcodeCode: code, codeType: effectiveCodeType, expectedQty: row.qty, expectedUnitPrice: lineUnitPrice });
          }
        }

        let batch: { id: string; referenceNo: string; itemCount: number; totalExpectedQty: number } | undefined;
        if (dto.createBatch) {
          const batchLines = [...batchLineMap.values()];
          const createdBatch = await tx.purchaseBatch.create({
            data: {
              referenceNo,
              supplierName: dto.supplierName?.trim() || null,
              supplierChannel: effectiveSupplierChannel,
              waybillNo: dto.waybillNo?.trim() || null,
              sourceFile: dto.sourceFile?.trim() || null,
              status: 'OPEN',
              stage: 'IMPORTED',
              createdById: ctx.userId,
              purchasedById: ctx.userId,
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
              },
            },
          });
          await this.audit.log(
            ctx,
            'CREATE',
            'PurchaseBatch',
            createdBatch.id,
            undefined,
            { referenceNo: createdBatch.referenceNo, items: batchLines.length },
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
          createdProductsCount: createdProducts.length,
          linkedExistingCount,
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

  listBatches() {
    return this.prisma.purchaseBatch.findMany({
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
  }

  async getBatch(id: string) {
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
    return b;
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

    let matchedCount = 0;
    let missingCardCount = 0;
    let conflictCount = 0;
    let invalidCount = 0;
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

      const matchedCardLabel = r.matches?.length
        ? r.matches.map((m) => `${m.productName ?? ''} (${m.sku ?? ''})`).join(' | ')
        : '—';

      const row = ws.addRow([
        r.rowNumbers?.length ? r.rowNumbers.join(', ') : '',
        statusText,
        r.rawName || r.name || '',
        r.name || '',
        String(r.code ?? ''),
        r.sku || '',
        r.qty ?? 0,
        r.brandName || '',
        r.categoryName || '',
        r.listPrice ?? '',
        r.salePrice ?? '',
        matchedCardLabel,
        r.enrichmentSource || (r.status === 'MATCHED' ? 'Mevcut Katalog' : 'Bekliyor'),
        [r.error, ...(r.warnings ?? [])].filter(Boolean).join(' | '),
      ]);

      row.getCell(5).numFmt = '@';
      row.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
      row.getCell(2).font = { bold: true, color: { argb: fontArgb } };
    }

    ws.columns = [
      { width: 15 },
      { width: 34 },
      { width: 42 },
      { width: 44 },
      { width: 20 },
      { width: 18 },
      { width: 10 },
      { width: 16 },
      { width: 24 },
      { width: 14 },
      { width: 14 },
      { width: 38 },
      { width: 26 },
      { width: 42 },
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
