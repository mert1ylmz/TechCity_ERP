import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BarcodeType, Prisma, SerialPolicy } from '@prisma/client';
import { BARCODE_TYPES, detectBarcodeType, isValidGs1, normalizeBarcode } from '@techcity/shared';
import * as ExcelJS from 'exceljs';
import { Readable } from 'stream';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

export interface ColumnMapping {
  nameCol: string;
  codeCol: string;
  qtyCol: string;
  codeTypeCol?: string;
  skuCol?: string;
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
  brandName?: string;
  categoryName?: string;
}

export interface CommitImportDto {
  rows: CommitImportRow[];
  createBatch: boolean;
  referenceNo?: string;
  supplierName?: string;
  waybillNo?: string;
  sourceFile?: string;
  defaultSerialPolicy?: SerialPolicy;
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
  constructor(private prisma: PrismaService, private audit: AuditService) {}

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
    const find = (patterns: RegExp[]) => headers.find((h) => patterns.some((p) => p.test(h.toLowerCase())));
    return {
      nameCol: find([/ürün\s*ad/, /urun\s*ad/, /product\s*name/, /^ad[ıi]?$/, /başlık/, /title/, /stok\s*ad/]),
      codeCol: find([/barkod/, /barcode/, /ean/, /gtin/, /asin/, /fnsku/, /hb\s*kod/, /mağaza\s*kod/, /ürün\s*kod/, /^kod$/]),
      qtyCol: find([/adet/, /stok/, /miktar/, /qty/, /quantity/, /say[ıi]/]),
      skuCol: find([/^sku$/, /stok\s*kod/]),
      brandCol: find([/marka/, /brand/]),
      categoryCol: find([/kategori/, /category/]),
      codeTypeCol: find([/kod\s*tip/, /code\s*type/]),
    };
  }

  async inspect(file: Express.Multer.File) {
    const { headers, rawRows } = await this.readRows(file);
    return {
      fileName: file.originalname,
      headers,
      totalRows: rawRows.length,
      sampleRows: rawRows.slice(0, 5).map((r) => r.values),
      suggestedMapping: this.suggestMapping(headers),
    };
  }

  async preview(file: Express.Multer.File, mapping: ColumnMapping) {
    if (!mapping.nameCol || !mapping.codeCol || !mapping.qtyCol) {
      throw new BadRequestException('Ürün Adı, Barkod/Kod ve Stok Adedi sütunları eşleştirilmelidir');
    }
    const { rawRows } = await this.readRows(file);

    // Aynı dosya içinde aynı (code, name) satırlarını birleştir; aynı code farklı name ise ortak barkod uyarısı ver.
    interface Aggregated {
      rowNumbers: number[];
      name: string;
      code: string;
      codeType: BarcodeType;
      qty: number | null;
      sku?: string;
      brandName?: string;
      categoryName?: string;
      invalidReason?: string;
    }

    const items: Aggregated[] = [];
    const byKey = new Map<string, Aggregated>();
    const namesByCode = new Map<string, Set<string>>();

    for (const r of rawRows) {
      const name = (r.values[mapping.nameCol] ?? '').trim();
      const code = normalizeBarcode(r.values[mapping.codeCol] ?? '');
      const qtyRaw = r.values[mapping.qtyCol] ?? '';
      const qty = parseQty(qtyRaw);
      const explicitType = mapping.codeTypeCol ? parseCodeType(r.values[mapping.codeTypeCol]) : null;
      const codeType = explicitType ?? (code ? detectBarcodeType(code) : 'EAN');
      const sku = mapping.skuCol ? r.values[mapping.skuCol]?.trim().toUpperCase() || undefined : undefined;
      const brandName = mapping.brandCol ? r.values[mapping.brandCol]?.trim() || undefined : undefined;
      const categoryName = mapping.categoryCol ? r.values[mapping.categoryCol]?.trim() || undefined : undefined;

      let invalidReason: string | undefined;
      if (name.length < 2) invalidReason = 'Ürün adı en az 2 karakter olmalı';
      else if (code.length < 3) invalidReason = 'Barkod / mağaza kodu en az 3 karakter olmalı';
      else if (qty === null) invalidReason = `Geçersiz stok adedi: "${qtyRaw}"`;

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
          brandName,
          categoryName,
          invalidReason,
        };
        items.push(agg);
        if (!invalidReason) byKey.set(key, agg);
      }
    }

    const validCodes = [...new Set(items.filter((i) => !i.invalidReason).map((i) => i.code))];
    const existingBarcodes = validCodes.length
      ? await this.prisma.productBarcode.findMany({
          where: { code: { in: validCodes } },
          include: {
            variant: {
              include: { product: { select: { id: true, name: true, status: true } } },
            },
          },
        })
      : [];

    const byCodeDb = new Map<string, typeof existingBarcodes>();
    for (const b of existingBarcodes) {
      const list = byCodeDb.get(b.code) ?? [];
      list.push(b);
      byCodeDb.set(b.code, list);
    }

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

      const matches = (byCodeDb.get(item.code) ?? []).map((b) => ({
        barcodeId: b.id,
        variantId: b.variantId,
        sku: b.variant.sku,
        productId: b.variant.product.id,
        productName: b.variant.product.name,
        productStatus: b.variant.product.status,
        codeType: b.codeType,
      }));

      const warnings: string[] = [];
      if (item.rowNumbers.length > 1) {
        warnings.push(`Aynı ürün/kodlu ${item.rowNumbers.length} satır birleştirildi`);
      }
      if ((namesByCode.get(item.code)?.size ?? 0) > 1) {
        warnings.push('Bu kod dosya içinde farklı ürün adlarıyla da geçiyor (ortak barkod)');
      }
      if (item.codeType === 'EAN' && !isValidGs1(item.code)) {
        warnings.push('EAN kontrol hanesi tutmuyor (mağaza koduysa tipini değiştirebilirsiniz)');
      }

      if (matches.length === 0) {
        return {
          ...item,
          qty: item.qty!,
          status: 'NEW_DRAFT' as const,
          action: 'CREATE_DRAFT' as const,
          targetVariantId: undefined,
          matches,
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
          matches,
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
        matches,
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
    };

    return { fileName: file.originalname, summary, rows };
  }

  async commit(ctx: AuditContext, dto: CommitImportDto) {
    if (!dto.rows?.length) throw new BadRequestException('İçe aktarılacak satır bulunamadı');

    const referenceNo =
      dto.referenceNo?.trim() ||
      `IMP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    return this.prisma.$transaction(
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
            const c = existing ?? (await tx.category.create({ data: { name: name.trim(), parentId: null } }));
            categoryCache.set(k, c.id);
            return c.id;
          }
          if (!defaultCategory) {
            defaultCategory =
              (await tx.category.findFirst({
                where: { parentId: null, name: { equals: 'Tamamlanacak', mode: 'insensitive' } },
              })) ?? (await tx.category.create({ data: { name: 'Tamamlanacak', parentId: null } }));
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

        const createdProducts: { id: string; name: string; sku: string; code: string; codeType: BarcodeType }[] = [];
        const sharedBarcodeWarnings: { code: string; newProductName: string; sharedWith: string[] }[] = [];
        const batchLineMap = new Map<string, { variantId: string; barcodeCode: string; codeType: BarcodeType; expectedQty: number }>();
        let linkedExistingCount = 0;

        for (const row of dto.rows) {
          const code = normalizeBarcode(row.code);
          if (row.name.trim().length < 2 || code.length < 3 || !Number.isInteger(row.qty) || row.qty < 1) {
            throw new BadRequestException(`Geçersiz satır: ${row.name || code}`);
          }

          let variantId: string;

          if (row.action === 'USE_EXISTING') {
            if (!row.targetVariantId) {
              throw new BadRequestException(`"${row.name}" için mevcut varyant seçilmedi`);
            }
            const v = await tx.variant.findUnique({ where: { id: row.targetVariantId } });
            if (!v) throw new BadRequestException(`Seçilen varyant bulunamadı (${row.name})`);
            variantId = v.id;
            linkedExistingCount += 1;
          } else {
            // Ürün kartı önce Taslak (DRAFT) olarak açılır; ihtiyaç duyulan bilgiler sonradan tamamlanır.
            const brandId = await getBrandId(row.brandName);
            const categoryId = await getCategoryId(row.categoryName);
            const sku = await ensureUniqueSku(row.sku, code);

            const otherHolders = await tx.productBarcode.findMany({
              where: { code },
              include: { variant: { include: { product: { select: { name: true } } } } },
            });

            const hasExplicitMeta = Boolean(row.brandName?.trim() && row.categoryName?.trim());
            const product = await tx.product.create({
              data: {
                name: row.name.trim(),
                brandId,
                categoryId,
                status: 'DRAFT',
                serialPolicy: dto.defaultSerialPolicy ?? 'REQUIRED',
                needsEnrichment: !hasExplicitMeta,
                enrichmentStatus: hasExplicitMeta ? 'NONE' : 'PENDING',
              },
            });
            const variant = await tx.variant.create({
              data: {
                productId: product.id,
                sku,
                name: 'Standart',
                status: 'DRAFT',
              },
            });
            await tx.productBarcode.create({
              data: {
                variantId: variant.id,
                codeType: row.codeType,
                code,
                isPrimary: true,
                verified: false,
              },
            });

            await this.audit.log(
              ctx,
              'IMPORT_EXCEL_DRAFT',
              'Product',
              product.id,
              undefined,
              { name: product.name, sku, code, codeType: row.codeType, sharedWithCount: otherHolders.length },
              tx,
            );

            if (otherHolders.length > 0) {
              sharedBarcodeWarnings.push({
                code,
                newProductName: product.name,
                sharedWith: otherHolders.map((h) => `${h.variant.product.name} (${h.variant.sku})`),
              });
            }

            createdProducts.push({ id: product.id, name: product.name, sku, code, codeType: row.codeType });
            variantId = variant.id;
          }

          if (dto.createBatch) {
            const lineKey = `${variantId}::${code}`;
            const cur = batchLineMap.get(lineKey);
            if (cur) cur.expectedQty += row.qty;
            else batchLineMap.set(lineKey, { variantId, barcodeCode: code, codeType: row.codeType, expectedQty: row.qty });
          }
        }

        let batch: { id: string; referenceNo: string; itemCount: number; totalExpectedQty: number } | undefined;
        if (dto.createBatch) {
          const batchLines = [...batchLineMap.values()];
          const createdBatch = await tx.purchaseBatch.create({
            data: {
              referenceNo,
              supplierName: dto.supplierName?.trim() || null,
              waybillNo: dto.waybillNo?.trim() || null,
              sourceFile: dto.sourceFile?.trim() || null,
              status: 'OPEN',
              createdById: ctx.userId,
              items: {
                create: batchLines.map((l) => ({
                  variantId: l.variantId,
                  barcodeCode: l.barcodeCode,
                  codeType: l.codeType,
                  expectedQty: l.expectedQty,
                })),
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
          sharedBarcodeWarnings,
          createdProducts,
          batch,
        };
      },
      { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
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
}
