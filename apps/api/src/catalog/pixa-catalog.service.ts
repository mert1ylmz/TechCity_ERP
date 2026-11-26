import { BadRequestException, Injectable } from '@nestjs/common';
import { normalizeBarcode } from '@techcity/shared';
import * as ExcelJS from 'exceljs';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { resolveVerifiedBrand } from './brand-name';
import { KNOWN_BRANDS } from './turkish-catalog-intelligence.service';

/**
 * Pixa kaynaklı barkod ve stok kodlarındaki baştaki '0'ları ve sondaki K / V / H eklerini temizler.
 * Örn: "0815301001164H" -> "815301001164", "4548736131132K" -> "4548736131132", "0197530990748" -> "197530990748"
 */
export function normalizePixaCode(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  let code = normalizeBarcode(trimmed) || trimmed.toUpperCase();
  // Rakamla biten barkodun sonundaki K, V, H soneklerini temizle
  while (/\d[KVH]$/i.test(code)) {
    code = code.slice(0, -1);
  }
  // Tamamen rakamlardan oluşuyorsa baştaki sıfırları temizle
  if (/^0+\d+$/.test(code)) {
    code = code.replace(/^0+/, '');
  }
  return code || null;
}

export interface PixaColumnMapping {
  primaryJoinCol?: string;
  barcodeCol?: string;
  skuCol?: string;
  sku2Col?: string;
  nameCol?: string;
  brandCol?: string;
  shortDescCol?: string;
  longDescCol?: string;
  imageUrlCol?: string;
  secondaryJoinCol?: string;
  secondarySkuCol?: string;
  secondaryImageCol?: string;
}

export interface PixaLookupHit {
  id: string;
  pixaProductId: string;
  barcode: string | null;
  sku: string | null;
  sku2: string | null;
  name: string;
  brand: string | null;
  description: string | null;
  imageUrl: string | null;
  matchedVia: 'BARCODE' | 'SKU';
}

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&rsquo;': '’',
  '&lsquo;': '‘',
  '&rdquo;': '”',
  '&ldquo;': '“',
  '&ndash;': '–',
  '&mdash;': '—',
  '&trade;': '™',
  '&reg;': '®',
  '&copy;': '©',
  '&deg;': '°',
  '&times;': '×',
  '&bull;': '•',
};

/**
 * Seçenek A: HTML etiketlerini temizler, yapısal kırılımları satır sonlarına dönüştürür
 * ve geçerli <img src="..."> görsellerini RichDescription ile uyumlu şekilde korur.
 */
export function cleanPixaHtmlDescription(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1) Geçerli <img src="..."> etiketlerini geçici yer tutuculara al
  const imgPlaceholders: string[] = [];
  let text = trimmed.replace(
    /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi,
    (_full, src: string) => {
      const cleanSrc = String(src || '').trim();
      if (/^https?:\/\//i.test(cleanSrc)) {
        const idx = imgPlaceholders.length;
        imgPlaceholders.push(`<img src="${cleanSrc}" />`);
        return `\n__PIXA_IMG_${idx}__\n`;
      }
      return '';
    },
  );

  // 2) Script ve style bloklarını tamamen sil
  text = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  // 3) Blok ve liste etiketlerini okunabilir satır sonlarına dönüştür
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|tr|section|article|blockquote|header|footer)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/li>/gi, '')
    .replace(/<\/t[dh]>/gi, ' | ');

  // 4) Kalan tüm HTML etiketlerini kaldır
  text = text.replace(/<[^>]+>/g, '');

  // 5) HTML entity decode
  text = text.replace(/&[a-zA-Z0-9#]+;/g, (entity) => {
    const lower = entity.toLowerCase();
    if (HTML_ENTITIES[lower] !== undefined) return HTML_ENTITIES[lower];
    const numMatch = /^&#(\d+);$/.exec(entity);
    if (numMatch) {
      const cp = Number(numMatch[1]);
      if (Number.isFinite(cp) && cp > 0 && cp < 0x10ffff) return String.fromCodePoint(cp);
    }
    const hexMatch = /^&#x([0-9a-f]+);$/i.exec(entity);
    if (hexMatch) {
      const cp = parseInt(hexMatch[1], 16);
      if (Number.isFinite(cp) && cp > 0 && cp < 0x10ffff) return String.fromCodePoint(cp);
    }
    return entity;
  });

  // 6) Satır bazlı boşluk temizliği
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/^\|\s*|\s*\|$/g, '').trim());

  const collapsed: string[] = [];
  let prevBlank = false;
  for (const line of lines) {
    if (!line) {
      if (!prevBlank && collapsed.length > 0) collapsed.push('');
      prevBlank = true;
    } else {
      collapsed.push(line);
      prevBlank = false;
    }
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === '') {
    collapsed.pop();
  }

  let result = collapsed.join('\n');

  // 7) Korunan görselleri geri yerleştir
  imgPlaceholders.forEach((imgTag, idx) => {
    result = result.replace(`__PIXA_IMG_${idx}__`, imgTag);
  });

  result = result.trim();
  return result.length > 0 ? result : null;
}

export function combinePixaDescriptions(shortDesc?: string | null, longDescRaw?: string | null): string | null {
  const cleanShort = cleanPixaHtmlDescription(shortDesc);
  const cleanLong = cleanPixaHtmlDescription(longDescRaw);
  if (cleanShort && cleanLong) {
    const shortNorm = cleanShort.toLocaleLowerCase('tr-TR');
    const longNorm = cleanLong.toLocaleLowerCase('tr-TR');
    if (longNorm.includes(shortNorm)) return cleanLong;
    return `${cleanShort}\n\n${cleanLong}`;
  }
  return cleanLong || cleanShort || null;
}

function parseCsvText(rawText: string): { headers: string[]; rows: Record<string, string>[] } {
  const text = rawText.replace(/^\uFEFF/, '');
  const matrix: string[][] = [];
  let cur: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        cur.push(field);
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        cur.push(field);
        matrix.push(cur);
        cur = [];
        field = '';
      } else if (ch === '\n') {
        cur.push(field);
        matrix.push(cur);
        cur = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || cur.length > 0) {
    cur.push(field);
    matrix.push(cur);
  }

  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0].map((h, idx) => (h.trim() ? h.trim() : `Sütun ${idx + 1}`));
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const line = matrix[r];
    if (!line.some((c) => c && c.trim() !== '')) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (line[idx] ?? '').trim();
    });
    rows.push(obj);
  }
  return { headers, rows };
}

function extractCellString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((t: any) => String(t?.text ?? '')).join('').trim();
    }
    if (typeof obj.text === 'string') return obj.text.trim();
    if (obj.result !== undefined && obj.result !== null) return String(obj.result).trim();
  }
  return String(val).trim();
}

function pickHeader(headers: string[], candidates: string[]): string {
  const norm = (s: string) => s.toLocaleLowerCase('tr-TR').replace(/[^a-z0-9çğıöşü]/gi, '');
  const map = new Map(headers.map((h) => [norm(h), h]));
  for (const c of candidates) {
    const exact = map.get(norm(c));
    if (exact) return exact;
  }
  for (const c of candidates) {
    const nc = norm(c);
    const partial = headers.find((h) => norm(h).includes(nc));
    if (partial) return partial;
  }
  return '';
}

@Injectable()
export class PixaCatalogService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async parseUploadedFile(file: Express.Multer.File): Promise<{ headers: string[]; rows: Record<string, string>[] }> {
    if (!file || !file.buffer) {
      throw new BadRequestException('Dosya boş veya okunamadı');
    }
    const lowerName = (file.originalname || '').toLowerCase();
    if (lowerName.endsWith('.csv') || file.mimetype === 'text/csv') {
      return parseCsvText(file.buffer.toString('utf8'));
    }

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer as any);
    const ws = wb.worksheets[0];
    if (!ws) throw new BadRequestException('Excel dosyasında çalışma sayfası bulunamadı');

    const headers: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const val = extractCellString(cell.value);
      headers[colNumber - 1] = val || `Sütun ${colNumber}`;
    });

    const rows: Record<string, string>[] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      const obj: Record<string, string> = {};
      let hasAny = false;
      headers.forEach((h, idx) => {
        const s = extractCellString(row.getCell(idx + 1).value);
        if (s) hasAny = true;
        obj[h] = s;
      });
      if (hasAny) rows.push(obj);
    });

    return { headers, rows };
  }

  suggestMapping(primaryHeaders: string[], secondaryHeaders: string[] = []): PixaColumnMapping {
    return {
      primaryJoinCol: pickHeader(primaryHeaders, ['ProductId', 'Product Id', 'Id']),
      barcodeCol: pickHeader(primaryHeaders, ['Barkodu', 'Barkod', 'EAN', 'Birincil Barkod', 'Sku']),
      skuCol: pickHeader(primaryHeaders, ['Stok Kodu', 'SKU', 'Sku']),
      sku2Col: pickHeader(primaryHeaders, ['Stok Kodu 2', 'SKU 2']),
      nameCol: pickHeader(primaryHeaders, ['Ürün Adı', 'Urun Adi', 'Name', 'Title']),
      brandCol: pickHeader(primaryHeaders, ['Marka', 'Brand']),
      shortDescCol: pickHeader(primaryHeaders, ['Kısa Açıklama', 'Kisa Aciklama']),
      longDescCol: pickHeader(primaryHeaders, ['Uzun Açıklama', 'Uzun Aciklama', 'Açıklama', 'Description']),
      imageUrlCol: pickHeader(primaryHeaders, ['Ürün Adı Src', 'Ana Görsel URL', 'Görsel', 'Image']),
      secondaryJoinCol: pickHeader(secondaryHeaders, ['Id', 'ProductId', 'Product Id']),
      secondarySkuCol: pickHeader(secondaryHeaders, ['Sku', 'Stok Kodu', 'Barkodu']),
      secondaryImageCol: pickHeader(secondaryHeaders, ['Ürün Adı Src', 'Ana Görsel URL', 'Görsel', 'Image']),
    };
  }

  async inspectFiles(primaryFile: Express.Multer.File, secondaryFile?: Express.Multer.File) {
    const primary = await this.parseUploadedFile(primaryFile);
    const secondary = secondaryFile ? await this.parseUploadedFile(secondaryFile) : null;
    const suggestedMapping = this.suggestMapping(primary.headers, secondary?.headers ?? []);

    return {
      primary: {
        fileName: primaryFile.originalname,
        rowCount: primary.rows.length,
        headers: primary.headers,
        sampleRows: primary.rows.slice(0, 3),
      },
      secondary: secondary
        ? {
            fileName: secondaryFile!.originalname,
            rowCount: secondary.rows.length,
            headers: secondary.headers,
            sampleRows: secondary.rows.slice(0, 3),
          }
        : null,
      suggestedMapping,
    };
  }

  async importFiles(
    ctx: AuditContext,
    primaryFile: Express.Multer.File,
    secondaryFile?: Express.Multer.File,
    mappingOverride?: PixaColumnMapping,
  ) {
    const primary = await this.parseUploadedFile(primaryFile);
    const secondary = secondaryFile ? await this.parseUploadedFile(secondaryFile) : null;

    const autoMap = this.suggestMapping(primary.headers, secondary?.headers ?? []);
    const map: PixaColumnMapping = {
      ...autoMap,
      ...(mappingOverride || {}),
    };

    if (!map.nameCol) {
      throw new BadRequestException('Ürün Adı sütunu seçilmelidir');
    }

    // İkincil dosya (ör. UiPath CSV) indeksleri: önce Id/ProductId, yedek olarak Sku
    const secondaryByJoin = new Map<string, Record<string, string>>();
    const secondaryBySku = new Map<string, Record<string, string>>();
    if (secondary) {
      for (const sRow of secondary.rows) {
        const joinKey = map.secondaryJoinCol ? (sRow[map.secondaryJoinCol] || '').trim() : '';
        if (joinKey) secondaryByJoin.set(joinKey, sRow);
        const skuKey = map.secondarySkuCol ? (sRow[map.secondarySkuCol] || '').trim() : '';
        if (skuKey) {
          secondaryBySku.set(skuKey, sRow);
          const normSku = normalizeBarcode(skuKey);
          if (normSku) secondaryBySku.set(normSku, sRow);
        }
      }
    }

    const uploader = ctx.userId
      ? await this.prisma.user.findUnique({ where: { id: ctx.userId }, select: { fullName: true } })
      : null;

    const sourceFileName = secondaryFile
      ? `${primaryFile.originalname} + ${secondaryFile.originalname}`
      : primaryFile.originalname;

    interface PreparedRow {
      pixaProductId: string;
      barcode: string | null;
      sku: string | null;
      sku2: string | null;
      name: string;
      brand: string | null;
      shortDescription: string | null;
      description: string | null;
      imageUrl: string | null;
    }

    const dedupMap = new Map<string, PreparedRow>();
    let matchedSecondaryCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < primary.rows.length; i++) {
      const row = primary.rows[i];
      const rawName = (row[map.nameCol] || '').split(/\r?\n/)[0].trim();
      if (!rawName) {
        skippedCount++;
        continue;
      }

      const rawJoinId = map.primaryJoinCol ? (row[map.primaryJoinCol] || '').trim() : '';
      const rawBarcode = map.barcodeCol ? (row[map.barcodeCol] || '').trim() : '';
      const rawSku = map.skuCol ? (row[map.skuCol] || '').trim() : '';
      const rawSku2 = map.sku2Col ? (row[map.sku2Col] || '').trim() : '';

      const normBarcode = normalizePixaCode(rawBarcode);
      const cleanSku = normalizePixaCode(rawSku) || rawSku || null;
      const cleanSku2 = normalizePixaCode(rawSku2) || rawSku2 || null;

      // Kesin eşleştirme için en az bir tanımlayıcı kod olmalı
      if (!normBarcode && !cleanSku && !cleanSku2) {
        skippedCount++;
        continue;
      }

      const pixaProductId = rawJoinId || (normBarcode ? `BC:${normBarcode}` : `SKU:${cleanSku || cleanSku2}`);

      // İkincil dosyadan görsel URL eşleştirme
      let imageUrl = map.imageUrlCol ? (row[map.imageUrlCol] || '').trim() : '';
      if (secondary) {
        const secHit =
          (rawJoinId ? secondaryByJoin.get(rawJoinId) : undefined) ||
          (cleanSku ? secondaryBySku.get(cleanSku) : undefined) ||
          (normBarcode ? secondaryBySku.get(normBarcode) : undefined);
        if (secHit) {
          matchedSecondaryCount++;
          if (!imageUrl && map.secondaryImageCol) {
            imageUrl = (secHit[map.secondaryImageCol] || '').trim();
          }
        }
      }

      const validImageUrl = imageUrl && /^https?:\/\//i.test(imageUrl) ? imageUrl : null;
      const rawBrand = map.brandCol ? (row[map.brandCol] || '').trim() || null : null;
      const brand = resolveVerifiedBrand(rawName, rawBrand, KNOWN_BRANDS);
      const shortDescRaw = map.shortDescCol ? (row[map.shortDescCol] || '').trim() : '';
      const longDescRaw = map.longDescCol ? (row[map.longDescCol] || '').trim() : '';
      const cleanShort = cleanPixaHtmlDescription(shortDescRaw);
      const combinedDesc = combinePixaDescriptions(shortDescRaw, longDescRaw);

      dedupMap.set(pixaProductId, {
        pixaProductId,
        barcode: normBarcode,
        sku: cleanSku,
        sku2: cleanSku2,
        name: rawName,
        brand,
        shortDescription: cleanShort,
        description: combinedDesc,
        imageUrl: validImageUrl,
      });
    }

    const prepared = Array.from(dedupMap.values());
    const BATCH_SIZE = 200;
    let upsertedCount = 0;

    for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
      const chunk = prepared.slice(i, i + BATCH_SIZE);
      await this.prisma.$transaction(
        chunk.map((item) =>
          this.prisma.pixaCatalogItem.upsert({
            where: { pixaProductId: item.pixaProductId },
            create: {
              ...item,
              sourceFileName,
              uploadedById: ctx.userId ?? null,
              uploadedByName: uploader?.fullName ?? null,
            },
            update: {
              barcode: item.barcode,
              sku: item.sku,
              sku2: item.sku2,
              name: item.name,
              brand: item.brand,
              shortDescription: item.shortDescription,
              description: item.description,
              imageUrl: item.imageUrl ?? undefined,
              sourceFileName,
              uploadedById: ctx.userId ?? null,
              uploadedByName: uploader?.fullName ?? null,
            },
          }),
        ),
      );
      upsertedCount += chunk.length;
    }

    const withImageCount = prepared.filter((p) => Boolean(p.imageUrl)).length;
    const withBrandCount = prepared.filter((p) => Boolean(p.brand)).length;
    const withDescriptionCount = prepared.filter((p) => Boolean(p.description)).length;

    await this.audit.log(ctx, 'PIXA_SOURCE_IMPORT', 'PixaCatalogItem', 'bulk', null, {
      sourceFileName,
      totalRows: primary.rows.length,
      upsertedCount,
      matchedSecondaryCount,
      withImageCount,
      withBrandCount,
      withDescriptionCount,
      skippedCount,
    });

    return {
      sourceFileName,
      totalRows: primary.rows.length,
      upsertedCount,
      matchedSecondaryCount,
      withImageCount,
      withBrandCount,
      withDescriptionCount,
      skippedCount,
    };
  }

  /**
   * Zenginleştirme pipeline'ı için yalnızca KESİN Barkod / EAN / SKU eşleşmesi arar.
   * Fiyat döndürmez; yalnızca Ad, Marka, Temizlenmiş Açıklama ve Ana Görsel URL verir.
   */
  async lookupByCodes(params: {
    barcodes?: string[];
    skus?: string[];
  }): Promise<PixaLookupHit | null> {
    const rawBarcodes = (params.barcodes || []).map((c) => c.trim()).filter(Boolean);
    const normBarcodes = Array.from(
      new Set([
        ...rawBarcodes,
        ...rawBarcodes.map((c) => normalizeBarcode(c)).filter(Boolean),
        ...rawBarcodes.map((c) => normalizePixaCode(c)).filter((c): c is string => Boolean(c)),
      ]),
    );

    const rawSkus = (params.skus || []).map((c) => c.trim()).filter(Boolean);
    const allSkus = Array.from(
      new Set([
        ...rawSkus,
        ...rawSkus.map((c) => normalizeBarcode(c)).filter(Boolean),
        ...rawSkus.map((c) => normalizePixaCode(c)).filter((c): c is string => Boolean(c)),
      ]),
    );

    if (normBarcodes.length === 0 && allSkus.length === 0) return null;

    // 1) Önce kesin Barkod eşleşmesi
    if (normBarcodes.length > 0) {
      const byBarcode = await this.prisma.pixaCatalogItem.findFirst({
        where: {
          OR: [
            { barcode: { in: normBarcodes } },
            { sku: { in: normBarcodes } },
          ],
        },
        orderBy: [{ imageUrl: 'desc' }, { updatedAt: 'desc' }],
      });
      if (byBarcode) {
        return {
          id: byBarcode.id,
          pixaProductId: byBarcode.pixaProductId,
          barcode: byBarcode.barcode,
          sku: byBarcode.sku,
          sku2: byBarcode.sku2,
          name: byBarcode.name,
          brand: resolveVerifiedBrand(byBarcode.name, byBarcode.brand, KNOWN_BRANDS),
          description: byBarcode.description,
          imageUrl: byBarcode.imageUrl,
          matchedVia: 'BARCODE',
        };
      }
    }

    // 2) Ardından kesin SKU / SKU2 eşleşmesi
    if (allSkus.length > 0) {
      const bySku = await this.prisma.pixaCatalogItem.findFirst({
        where: {
          OR: [
            { sku: { in: allSkus } },
            { sku2: { in: allSkus } },
            { barcode: { in: allSkus } },
          ],
        },
        orderBy: [{ imageUrl: 'desc' }, { updatedAt: 'desc' }],
      });
      if (bySku) {
        return {
          id: bySku.id,
          pixaProductId: bySku.pixaProductId,
          barcode: bySku.barcode,
          sku: bySku.sku,
          sku2: bySku.sku2,
          name: bySku.name,
          brand: resolveVerifiedBrand(bySku.name, bySku.brand, KNOWN_BRANDS),
          description: bySku.description,
          imageUrl: bySku.imageUrl,
          matchedVia: 'SKU',
        };
      }
    }

    return null;
  }

  async getStats() {
    const [total, withImage, withBrand, withDescription, latest] = await Promise.all([
      this.prisma.pixaCatalogItem.count(),
      this.prisma.pixaCatalogItem.count({ where: { imageUrl: { not: null } } }),
      this.prisma.pixaCatalogItem.count({ where: { brand: { not: null } } }),
      this.prisma.pixaCatalogItem.count({ where: { description: { not: null } } }),
      this.prisma.pixaCatalogItem.findFirst({
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true, sourceFileName: true, uploadedByName: true },
      }),
    ]);
    return {
      total,
      withImage,
      withBrand,
      withDescription,
      lastUpdatedAt: latest?.updatedAt ?? null,
      lastSourceFileName: latest?.sourceFileName ?? null,
      lastUploadedByName: latest?.uploadedByName ?? null,
    };
  }

  async listItems(search?: string, page = 1, limit = 50) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const q = (search || '').trim();
    const where = q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' as const } },
            { barcode: { contains: q, mode: 'insensitive' as const } },
            { sku: { contains: q, mode: 'insensitive' as const } },
            { brand: { contains: q, mode: 'insensitive' as const } },
            { pixaProductId: { contains: q, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [items, total] = await Promise.all([
      this.prisma.pixaCatalogItem.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
      }),
      this.prisma.pixaCatalogItem.count({ where }),
    ]);

    return {
      items,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  }

  async exportExcel(): Promise<{ buffer: Buffer; total: number }> {
    const items = await this.prisma.pixaCatalogItem.findMany({
      orderBy: [{ updatedAt: 'desc' }, { name: 'asc' }],
    });

    const wb = new ExcelJS.Workbook();
    wb.creator = 'TechCity ERP';
    wb.created = new Date();

    const ws = wb.addWorksheet('Pixa Dahili Deposu');
    ws.columns = [
      { header: 'ProductId', key: 'pixaProductId', width: 14 },
      { header: 'Barkodu', key: 'barcode', width: 18 },
      { header: 'Stok Kodu', key: 'sku', width: 18 },
      { header: 'Stok Kodu 2', key: 'sku2', width: 18 },
      { header: 'Ürün Adı', key: 'name', width: 52 },
      { header: 'Marka', key: 'brand', width: 18 },
      { header: 'Ana Görsel URL', key: 'imageUrl', width: 48 },
      { header: 'Kısa Açıklama', key: 'shortDescription', width: 38 },
      { header: 'Açıklama', key: 'description', width: 65 },
      { header: 'Kaynak Dosya', key: 'sourceFileName', width: 30 },
      { header: 'Yükleyen', key: 'uploadedByName', width: 20 },
      { header: 'Güncellenme Tarihi', key: 'updatedAt', width: 22 },
    ];
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = 'A1:L1';
    const headerRow = ws.getRow(1);
    headerRow.font = { bold: true };
    headerRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF0FA' } };
    });

    const clip = (val?: string | null) => {
      if (!val) return '';
      return val.length > 32700 ? val.slice(0, 32700) : val;
    };

    for (const it of items) {
      ws.addRow({
        pixaProductId: it.pixaProductId,
        barcode: it.barcode ?? '',
        sku: it.sku ?? '',
        sku2: it.sku2 ?? '',
        name: it.name,
        brand: it.brand ?? '',
        imageUrl: it.imageUrl ?? '',
        shortDescription: clip(it.shortDescription),
        description: clip(it.description),
        sourceFileName: it.sourceFileName ?? '',
        uploadedByName: it.uploadedByName ?? '',
        updatedAt: it.updatedAt ? new Date(it.updatedAt).toLocaleString('tr-TR') : '',
      });
    }

    const raw = await wb.xlsx.writeBuffer();
    return { buffer: Buffer.from(raw as ArrayBuffer), total: items.length };
  }

  async clearAll(ctx: AuditContext) {
    const { count } = await this.prisma.pixaCatalogItem.deleteMany({});
    await this.audit.log(ctx, 'PIXA_SOURCE_CLEAR', 'PixaCatalogItem', 'all', { deletedCount: count }, null);
    return { deletedCount: count };
  }
}
