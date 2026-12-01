import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeBarcode } from '@techcity/shared';
import * as crypto from 'crypto';
import * as ExcelJS from 'exceljs';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';

export interface ImportAmazonReportDto {
  reportType: 'WAYBILL' | 'EXCEL_SHIPMENT';
  fileName: string;
  waybillNo?: string;
  rows: {
    packageId?: string;
    packageBarcode?: string;
    waybillNo?: string;
    barcode?: string;
    sku?: string;
    productName?: string;
    qty: number;
    unitCost?: number;
  }[];
}

export interface ReconcileInvoiceDto {
  invoiceNo: string;
  invoiceDate?: string;
  tolerancePercent?: number;
  items: {
    barcodeCode?: string;
    sku?: string;
    productName: string;
    packageId?: string;
    waybillNo?: string;
    billedQty: number;
    billedUnitCost: number;
  }[];
}

export interface ResolveReconciliationCaseDto {
  decision: 'APPROVE' | 'DISPUTE' | 'CLOSE';
  note: string;
}

@Injectable()
export class AmazonReconciliationService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async getBatchReconciliation(batchId: string) {
    const batch = await this.prisma.purchaseBatch.findUnique({
      where: { id: batchId },
      select: { id: true, referenceNo: true, supplierChannel: true },
    });
    if (!batch) throw new NotFoundException('Alım partisi bulunamadı');

    const [packages, issues, invoices, reports, cases, batchItems, receivedUnits] = await Promise.all([
      this.prisma.inboundPackage.findMany({ where: { batchId }, orderBy: { openedAt: 'desc' } }),
      this.prisma.packageIssue.findMany({ where: { batchId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.supplierInvoice.findMany({
        where: { batchId },
        orderBy: { createdAt: 'desc' },
        include: { items: true },
      }),
      this.prisma.amazonReportImport.findMany({
        where: { batchId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          reportType: true,
          fileName: true,
          waybillNo: true,
          rowCount: true,
          matchedCount: true,
          unmatchedCount: true,
          createdAt: true,
        },
      }),
      this.prisma.reconciliationCase.findMany({
        where: { batchId },
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      }),
      this.prisma.purchaseBatchItem.findMany({
        where: { batchId, isCancelled: false },
        select: { expectedQty: true, goodsReceivedQty: true },
      }),
      this.prisma.unit.findMany({
        where: { purchaseBatchId: batchId, goodsReceivedAt: { not: null } },
        select: { id: true, inboundPackageId: true },
      }),
    ]);

    const totalOrdered = batchItems.reduce((s, i) => s + i.expectedQty, 0);
    const totalReceivedFromItems = batchItems.reduce((s, i) => s + i.goodsReceivedQty, 0);
    const totalReceived = Math.max(totalReceivedFromItems, receivedUnits.length);
    const remainingToReceive = Math.max(0, totalOrdered - totalReceived);

    const pkgById = new Map(packages.map((p) => [p.id, p]));
    let waybillLinkedUnits = 0;
    let waybillMissingUnits = 0;
    for (const u of receivedUnits) {
      const pkg = u.inboundPackageId ? pkgById.get(u.inboundPackageId) : undefined;
      if (pkg && !pkg.isWaybillMissing && pkg.waybillNo) {
        waybillLinkedUnits += 1;
      } else {
        waybillMissingUnits += 1;
      }
    }
    const waybillMissingPackages = packages.filter((p) => p.isWaybillMissing || !p.waybillNo).length;

    const totalBilled = invoices.reduce((s, inv) => s + Number(inv.totalBilledAmount), 0);
    const totalDisputed = invoices.reduce((s, inv) => s + Number(inv.disputedAmount), 0);
    const openCasesCount = cases.filter((c) => c.status === 'OPEN').length;

    return {
      batch,
      packages,
      issues,
      invoices: invoices.map((inv) => ({
        ...inv,
        totalBilledAmount: Number(inv.totalBilledAmount),
        disputedAmount: Number(inv.disputedAmount),
        tolerancePercent: Number(inv.tolerancePercent),
        items: inv.items.map((it) => ({
          ...it,
          billedUnitCost: Number(it.billedUnitCost),
          expectedUnitCost: it.expectedUnitCost !== null ? Number(it.expectedUnitCost) : null,
          costVariance: it.costVariance !== null ? Number(it.costVariance) : null,
          variancePercent: it.variancePercent !== null ? Number(it.variancePercent) : null,
        })),
      })),
      reports,
      cases: cases.map((c) => ({
        ...c,
        expectedUnitCost: c.expectedUnitCost !== null ? Number(c.expectedUnitCost) : null,
        billedUnitCost: c.billedUnitCost !== null ? Number(c.billedUnitCost) : null,
        disputedAmount: c.disputedAmount !== null ? Number(c.disputedAmount) : null,
      })),
      summary: {
        totalBilled: Number(totalBilled.toFixed(2)),
        totalDisputed: Number(totalDisputed.toFixed(2)),
        readyToPay: Number(Math.max(0, totalBilled - totalDisputed).toFixed(2)),
        openCasesCount,
        totalOrdered,
        totalReceived,
        remainingToReceive,
        waybillLinkedUnits,
        waybillMissingUnits,
        waybillMissingPackages,
      },
    };
  }

  /**
   * İrsaliye belgesini (Package ID, Package ID Barkodu, ürün adı, adet) veya ertesi gün Amazon Excel'ini
   * içeri alır; parmak izi (fileHash) ile çift yüklemeyi önler ve irsaliyesi eksik kolilerin tamlığını doğrular.
   */
  async importReport(user: AuthUser, ctx: AuditContext, batchId: string, dto: ImportAmazonReportDto) {
    if (!dto.rows || dto.rows.length === 0) {
      throw new BadRequestException('İçe aktarılacak satır bulunamadı');
    }

    const fileHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ type: dto.reportType, fileName: dto.fileName, rows: dto.rows }))
      .digest('hex');

    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.purchaseBatch.findUnique({
        where: { id: batchId },
        include: {
          items: {
            where: { isCancelled: false },
            include: { variant: { include: { product: { select: { name: true } }, barcodes: true } } },
          },
        },
      });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');

      const duplicate = await tx.amazonReportImport.findUnique({
        where: { batchId_fileHash: { batchId, fileHash } },
      });
      if (duplicate) {
        throw new BadRequestException('Bu dosya daha önce aynı içerikle yüklenmiş (çift yükleme engellendi)');
      }

      const packages = await tx.inboundPackage.findMany({ where: { batchId } });
      const pkgQtyByKey = new Map<string, { waybillNo?: string; expectedQty: number; productNames: string[] }>();
      let matchedCount = 0;
      let unmatchedCount = 0;

      for (const row of dto.rows) {
        const pkgKey = (row.packageBarcode || row.packageId || '').trim();
        if (pkgKey) {
          const cur = pkgQtyByKey.get(pkgKey) ?? {
            waybillNo: row.waybillNo || dto.waybillNo,
            expectedQty: 0,
            productNames: [],
          };
          cur.expectedQty += Math.max(0, Number(row.qty) || 0);
          if (row.productName) cur.productNames.push(row.productName);
          pkgQtyByKey.set(pkgKey, cur);
        }

        const code = normalizeBarcode(row.barcode || row.sku || '').toLowerCase();
        const nameLower = (row.productName || '').trim().toLowerCase();
        const matchedItem = batch.items.find((i) => {
          const itemCodes = [
            i.barcodeCode,
            i.variant.sku,
            ...(i.variant.barcodes ?? []).map((b) => b.code),
          ].map((c) => normalizeBarcode(c).toLowerCase());
          if (code && itemCodes.includes(code)) return true;
          if (nameLower && i.variant.product.name.trim().toLowerCase() === nameLower) return true;
          return false;
        });

        if (matchedItem || pkgKey) {
          matchedCount += 1;
        } else {
          unmatchedCount += 1;
          await tx.reconciliationCase.create({
            data: {
              batchId,
              caseType: 'UNMATCHED_ITEM',
              status: 'OPEN',
              title: `Eşleşmeyen Satır: ${row.productName || row.barcode || row.sku || 'Bilinmeyen'}`,
              description: `${dto.fileName} dosyasındaki kalem katalog/sipariş ile eşleşmedi (Adet: ${row.qty}).`,
              expectedQty: Number(row.qty) || 0,
              actualQty: 0,
            },
          });
        }
      }

      // İrsaliyesi eksik veya açık bekleyen kolileri Package ID / Package Barcode ile eşleştir
      for (const [pkgKey, info] of pkgQtyByKey.entries()) {
        const matchedPkg = packages.find(
          (p) =>
            p.packageBarcode.toLowerCase() === pkgKey.toLowerCase() ||
            p.packageId.toLowerCase() === pkgKey.toLowerCase(),
        );
        if (!matchedPkg) continue;

        const nextStatus = matchedPkg.scannedQty === info.expectedQty ? 'RECONCILED' : 'DISCREPANCY';
        await tx.inboundPackage.update({
          where: { id: matchedPkg.id },
          data: {
            waybillNo: info.waybillNo || matchedPkg.waybillNo,
            isWaybillMissing: false,
            expectedQty: info.expectedQty,
            status: nextStatus,
          },
        });

        if (nextStatus === 'DISCREPANCY') {
          await tx.reconciliationCase.create({
            data: {
              batchId,
              inboundPackageId: matchedPkg.id,
              caseType: matchedPkg.scannedQty < info.expectedQty ? 'UNRECEIVED_BILLED' : 'OVERAGE_UNBILLED',
              status: 'OPEN',
              title: `Koli Tamlık Farkı (${matchedPkg.packageId})`,
              description: `İrsaliye/Excel beklenen: ${info.expectedQty} adet, Fiziksel kabul: ${matchedPkg.scannedQty} adet.`,
              expectedQty: info.expectedQty,
              actualQty: matchedPkg.scannedQty,
            },
          });
        }
      }

      const report = await tx.amazonReportImport.create({
        data: {
          batchId,
          reportType: dto.reportType,
          fileName: dto.fileName,
          fileHash,
          waybillNo: dto.waybillNo?.trim() || null,
          rowCount: dto.rows.length,
          matchedCount,
          unmatchedCount,
          rawRows: dto.rows as unknown as Prisma.InputJsonValue,
          importedById: user.id,
        },
      });

      await this.audit.log(ctx, 'IMPORT_AMAZON_REPORT', 'AmazonReportImport', report.id, undefined, { fileName: dto.fileName, matchedCount, unmatchedCount }, tx);
      return report;
    });
  }

  /**
   * Ertesi gün gelen Liq_WeeklyManifest_...xlsx E-İrsaliye dosyasını okur:
   * - BOL sütununa göre gruplar
   * - Depoda okutulan (özellikle irsaliyesiz kolideki) ürünlerin EAN/ASIN/ItemDesc kesişiminden doğru BOL'u otomatik bulur
   * - İrsaliyesiz kolileri bu BOL ile eşleştirir, BOL'da olup kolide olmayan ürünler için uyarı açar
   */
  async importManifestExcel(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    file: Express.Multer.File,
    requestedBolNo?: string,
  ) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new BadRequestException('Excel dosyasında çalışma sayfası bulunamadı');

    const headers: string[] = [];
    const manifestRows: Array<{
      bol: string;
      asin: string;
      ean: string;
      fcSku: string;
      itemDesc: string;
      units: number;
    }> = [];

    const normText = (s?: string | null) =>
      String(s ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9çğıöşü]/gi, '')
        .trim();

    ws.eachRow((row, rowNumber) => {
      const vals = (row.values as unknown[]).slice(1);
      if (rowNumber === 1) {
        vals.forEach((v) => headers.push(String(v ?? '').trim().toLowerCase()));
        return;
      }
      const getCol = (...names: string[]) => {
        for (const n of names) {
          const idx = headers.indexOf(n.toLowerCase());
          if (idx >= 0 && vals[idx] != null) return String(vals[idx]).trim();
        }
        return '';
      };
      const bol = getCol('bol', 'bolno', 'irsaliyeno');
      const itemDesc = getCol('itemdesc', 'productname', 'urunadi', 'malzemetanimi');
      const asin = getCol('asin');
      const ean = getCol('ean', 'upc');
      const fcSku = getCol('fcsku', 'sku');
      const unitsRaw = Number(getCol('units', 'qty', 'adet') || 1);
      const units = Number.isFinite(unitsRaw) && unitsRaw > 0 ? Math.round(unitsRaw) : 1;
      if (!bol && !itemDesc && !ean && !asin) return;
      manifestRows.push({ bol: bol || 'GENEL', asin, ean, fcSku, itemDesc, units });
    });

    if (manifestRows.length === 0) {
      throw new BadRequestException('Excel dosyasında geçerli E-İrsaliye satırı bulunamadı');
    }

    const byBol = new Map<string, typeof manifestRows>();
    for (const r of manifestRows) {
      const list = byBol.get(r.bol) ?? [];
      list.push(r);
      byBol.set(r.bol, list);
    }

    const fileHash = crypto.createHash('sha256').update(file.buffer).digest('hex');

    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.purchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');

      const [packages, receivedUnits] = await Promise.all([
        tx.inboundPackage.findMany({ where: { batchId } }),
        tx.unit.findMany({
          where: { purchaseBatchId: batchId, goodsReceivedAt: { not: null } },
          include: {
            variant: {
              include: {
                product: { select: { name: true } },
                barcodes: { select: { code: true } },
              },
            },
          },
        }),
      ]);

      const missingPkgIds = new Set(packages.filter((p) => p.isWaybillMissing || !p.waybillNo).map((p) => p.id));
      const targetUnits =
        missingPkgIds.size > 0
          ? receivedUnits.filter((u) => u.inboundPackageId && missingPkgIds.has(u.inboundPackageId))
          : receivedUnits;

      const unitMatchesRow = (
        u: (typeof receivedUnits)[number],
        r: (typeof manifestRows)[number],
      ) => {
        const uCodes = new Set(
          [
            normalizeBarcode(u.barcodeCode ?? ''),
            normalizeBarcode(u.variant.sku),
            ...u.variant.barcodes.map((b) => normalizeBarcode(b.code)),
          ].filter(Boolean),
        );
        if (r.ean && uCodes.has(normalizeBarcode(r.ean))) return true;
        if (r.asin && uCodes.has(normalizeBarcode(r.asin))) return true;
        if (r.fcSku && uCodes.has(normalizeBarcode(r.fcSku))) return true;
        const rDesc = normText(r.itemDesc);
        const uName = normText(u.variant.product.name);
        if (rDesc && uName && (rDesc.includes(uName) || uName.includes(rDesc))) return true;
        return false;
      };

      const candidates = [...byBol.entries()].map(([bol, rows]) => {
        const totalUnits = rows.reduce((s, r) => s + r.units, 0);
        let matchedUnits = 0;
        for (const u of targetUnits) {
          if (rows.some((r) => unitMatchesRow(u, r))) matchedUnits += 1;
        }
        return { bol, totalUnits, matchedUnits, rows };
      });

      candidates.sort((a, b) => {
        if (b.matchedUnits !== a.matchedUnits) return b.matchedUnits - a.matchedUnits;
        return Math.abs(a.totalUnits - targetUnits.length) - Math.abs(b.totalUnits - targetUnits.length);
      });

      const explicitBol = requestedBolNo?.trim();
      const chosen = explicitBol
        ? candidates.find((c) => c.bol.toLowerCase() === explicitBol.toLowerCase())
        : candidates[0];

      if (!chosen) {
        throw new BadRequestException(`Belirtilen BOL numarası (${explicitBol}) Excel dosyasında bulunamadı`);
      }

      // Seçilen BOL altındaki satırları ürün anahtarına göre topla
      const bolItemsAgg = new Map<string, { sample: (typeof manifestRows)[number]; qty: number }>();
      for (const r of chosen.rows) {
        const key = r.ean || r.asin || r.fcSku || normText(r.itemDesc);
        const prev = bolItemsAgg.get(key) ?? { sample: r, qty: 0 };
        prev.qty += r.units;
        bolItemsAgg.set(key, prev);
      }

      // İrsaliyesiz kolilerden bu BOL'a uyanları otomatik eşleştir
      let updatedPackagesCount = 0;
      for (const pkg of packages) {
        if (!pkg.isWaybillMissing && pkg.waybillNo) continue;
        const pkgUnits = receivedUnits.filter((u) => u.inboundPackageId === pkg.id);
        const matchesThisBol =
          pkgUnits.length > 0 && pkgUnits.some((u) => chosen.rows.some((r) => unitMatchesRow(u, r)));
        if (matchesThisBol) {
          await tx.inboundPackage.update({
            where: { id: pkg.id },
            data: { waybillNo: chosen.bol, isWaybillMissing: false, status: 'RECONCILED' },
          });
          updatedPackagesCount += 1;
        }
      }

      // BOL'da olup depoda okutulmamış (eksik) kalemler için uyarı aç
      let missingFromDeliveryCount = 0;
      for (const { sample, qty } of bolItemsAgg.values()) {
        const scannedForItem = receivedUnits.filter((u) => unitMatchesRow(u, sample)).length;
        if (scannedForItem < qty) {
          missingFromDeliveryCount += qty - scannedForItem;
          await tx.reconciliationCase.create({
            data: {
              batchId,
              caseType: 'UNRECEIVED_BILLED',
              status: 'OPEN',
              title: `Kolide olması gereken bu ürün yok fakat E-İrsaliyede (BOL: ${chosen.bol}) var: ${sample.itemDesc || sample.asin || sample.ean}`,
              description: `BOL ${chosen.bol} içinde ${qty} adet görünüyor ancak depoda ${scannedForItem} adet okutuldu (${qty - scannedForItem} adet eksik).`,
              expectedQty: qty,
              actualQty: scannedForItem,
            },
          });
        }
      }

      const existingImport = await tx.amazonReportImport.findUnique({
        where: { batchId_fileHash: { batchId, fileHash } },
      });
      if (!existingImport) {
        await tx.amazonReportImport.create({
          data: {
            batchId,
            reportType: 'EXCEL_SHIPMENT',
            fileName: file.originalname || 'amazon-manifest.xlsx',
            fileHash,
            waybillNo: chosen.bol,
            rowCount: chosen.rows.length,
            matchedCount: chosen.matchedUnits,
            unmatchedCount: missingFromDeliveryCount,
            rawRows: chosen.rows.slice(0, 200) as unknown as Prisma.InputJsonValue,
            importedById: user.id,
          },
        });
      }

      await this.audit.log(
        ctx,
        'IMPORT_AMAZON_MANIFEST_EXCEL',
        'PurchaseBatch',
        batchId,
        undefined,
        {
          selectedBol: chosen.bol,
          bolTotalUnits: chosen.totalUnits,
          matchedUnits: chosen.matchedUnits,
          updatedPackagesCount,
          missingFromDeliveryCount,
        },
        tx,
      );

      return {
        selectedBol: chosen.bol,
        bolTotalUnits: chosen.totalUnits,
        scannedTargetUnits: targetUnits.length,
        matchedCount: chosen.matchedUnits,
        updatedPackagesCount,
        missingFromDeliveryCount,
        candidateBols: candidates.slice(0, 5).map((c) => ({
          bol: c.bol,
          totalUnits: c.totalUnits,
          matchedUnits: c.matchedUnits,
        })),
      };
    });
  }

  /**
   * 3'lü Mutabakat Motoru: Sipariş (PO) <-> Fiziksel Kabul <-> Fatura
   * - 5/6 koli: teslim alınmayan kaleme ödeme blokajı + İtiraz Dosyası
   * - Fiyat farkı: %1–%2 tolerans kontrolü, her durumda Sistem Yöneticisi onayı
   * - Faturasız fazla: 0 TL maliyet; Faturalı fazla (3000 -> 3100): Yönetici onayı
   */
  async reconcileInvoice(user: AuthUser, ctx: AuditContext, batchId: string, dto: ReconcileInvoiceDto) {
    if (!dto.invoiceNo?.trim()) throw new BadRequestException('Fatura numarası zorunludur');
    if (!dto.items?.length) throw new BadRequestException('Fatura kalemi bulunamadı');

    const tolerance = Math.min(2, Math.max(0, Number(dto.tolerancePercent ?? 1)));

    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.purchaseBatch.findUnique({
        where: { id: batchId },
        include: {
          items: {
            where: { isCancelled: false },
            include: { variant: { include: { product: { select: { name: true } }, barcodes: true } } },
          },
        },
      });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');

      const existingInv = await tx.supplierInvoice.findUnique({
        where: { batchId_invoiceNo: { batchId, invoiceNo: dto.invoiceNo.trim() } },
      });
      if (existingInv) {
        throw new BadRequestException(`Bu fatura (${dto.invoiceNo}) bu parti için zaten işlenmiş`);
      }

      const [activeUnits, packages] = await Promise.all([
        tx.unit.findMany({
          where: { purchaseBatchId: batchId, status: { not: 'CANCELLED' } },
          select: { id: true, purchaseBatchItemId: true, variantId: true, barcodeCode: true, isUnbilledExtra: true, inboundPackageId: true },
        }),
        tx.inboundPackage
          ? tx.inboundPackage.findMany({
              where: { trip: { batchId } },
              select: { id: true, packageId: true, waybillNo: true, isWaybillMissing: true },
            })
          : Promise.resolve([]),
      ]);
      const knownWaybills = new Set(packages.map((p) => p.waybillNo?.trim()).filter((w): w is string => Boolean(w)));

      let totalBilledAmount = 0;
      let disputedAmount = 0;
      let hasUnreceivedBlock = false;
      let hasPriceVarianceBlock = false;

      const invoice = await tx.supplierInvoice.create({
        data: {
          batchId,
          invoiceNo: dto.invoiceNo.trim(),
          invoiceDate: dto.invoiceDate ? new Date(dto.invoiceDate) : null,
          tolerancePercent: new Prisma.Decimal(tolerance),
          createdById: user.id,
        },
      });

      for (const line of dto.items) {
        const billedQty = Math.max(0, Number(line.billedQty) || 0);
        const billedCost = Math.max(0, Number(line.billedUnitCost) || 0);
        totalBilledAmount += billedQty * billedCost;

        const cleanCode = normalizeBarcode(line.barcodeCode || line.sku || '').toLowerCase();
        const nameLower = line.productName.trim().toLowerCase();

        const batchItem = batch.items.find((i) => {
          const itemCodes = [
            i.barcodeCode,
            i.variant.sku,
            ...(i.variant.barcodes ?? []).map((b) => b.code),
          ].map((c) => normalizeBarcode(c).toLowerCase());
          if (cleanCode && itemCodes.includes(cleanCode)) return true;
          if (nameLower && i.variant.product.name.trim().toLowerCase() === nameLower) return true;
          return false;
        });

        const matchingUnits = batchItem
          ? activeUnits.filter((u) => u.purchaseBatchItemId === batchItem.id || u.variantId === batchItem.variantId)
          : [];
        const physicalQty = matchingUnits.length;

        const expectedCost = batchItem?.expectedUnitPrice ? Number(batchItem.expectedUnitPrice) : null;
        const costVariance = expectedCost !== null ? Number((billedCost - expectedCost).toFixed(4)) : null;
        const variancePercent =
          expectedCost && expectedCost > 0 && costVariance !== null
            ? Number(((costVariance / expectedCost) * 100).toFixed(2))
            : null;
        const withinTolerance = variancePercent === null ? true : Math.abs(variancePercent) <= tolerance;

        let lineStatus = 'MATCHED';
        if (!batchItem) lineStatus = 'UNMATCHED';
        else if (billedQty !== physicalQty) lineStatus = 'QUANTITY_MISMATCH';
        else if (costVariance !== null && costVariance !== 0) lineStatus = 'PRICE_VARIANCE';

        const invItem = await tx.supplierInvoiceItem.create({
          data: {
            invoiceId: invoice.id,
            batchItemId: batchItem?.id ?? null,
            barcodeCode: line.barcodeCode?.trim() || null,
            sku: line.sku?.trim() || null,
            productName: line.productName.trim(),
            packageId: line.packageId?.trim() || null,
            billedQty,
            receivedQty: physicalQty,
            billedUnitCost: new Prisma.Decimal(billedCost),
            expectedUnitCost: expectedCost !== null ? new Prisma.Decimal(expectedCost) : null,
            costVariance: costVariance !== null ? new Prisma.Decimal(costVariance) : null,
            variancePercent: variancePercent !== null ? new Prisma.Decimal(variancePercent) : null,
            isWithinTolerance: withinTolerance,
            status: lineStatus,
          },
        });

        // 1. Teslim alınmayan mal faturalandırılmış (6. koli senaryosu)
        if (billedQty > physicalQty) {
          const diffQty = billedQty - physicalQty;
          const lineDispute = Number((diffQty * billedCost).toFixed(4));
          disputedAmount += lineDispute;
          hasUnreceivedBlock = true;
          await tx.reconciliationCase.create({
            data: {
              batchId,
              invoiceId: invoice.id,
              invoiceItemId: invItem.id,
              caseType: 'UNRECEIVED_BILLED',
              status: 'OPEN',
              title: `Teslim Alınmayan Ürün Faturası: ${line.productName}`,
              description: `Fatura: ${billedQty} adet, Fiziksel Kabul: ${physicalQty} adet. Fark (${diffQty} adet) için ödeme bloke edildi.`,
              expectedQty: billedQty,
              actualQty: physicalQty,
              billedUnitCost: new Prisma.Decimal(billedCost),
              disputedAmount: new Prisma.Decimal(lineDispute),
            },
          });
        }

        // 2. Sipariş adedinden fazla gelip faturaya da yansımış (3000 -> 3100)
        if (batchItem && billedQty > batchItem.expectedQty && physicalQty > batchItem.expectedQty) {
          const extraBilledQty = Math.min(billedQty, physicalQty) - batchItem.expectedQty;
          const extraAmt = Number((extraBilledQty * billedCost).toFixed(4));
          await tx.reconciliationCase.create({
            data: {
              batchId,
              invoiceId: invoice.id,
              invoiceItemId: invItem.id,
              caseType: 'OVERAGE_BILLED',
              status: 'OPEN',
              title: `Sipariş Fazlası Faturalı Ürün: ${line.productName}`,
              description: `Sipariş: ${batchItem.expectedQty}, Fiziksel: ${physicalQty}, Fatura: ${billedQty}. ${extraBilledQty} adet için Sistem Yöneticisi onayı bekleniyor.`,
              expectedQty: batchItem.expectedQty,
              actualQty: physicalQty,
              billedUnitCost: new Prisma.Decimal(billedCost),
              disputedAmount: new Prisma.Decimal(extraAmt),
            },
          });
        }

        // 3. Faturasız fazla (bedava) ürün -> maliyet 0 TL
        if (physicalQty > billedQty) {
          const freeCount = physicalQty - billedQty;
          const extraUnitIds = matchingUnits.slice(-freeCount).map((u) => u.id);
          await tx.unit.updateMany({
            where: { id: { in: extraUnitIds } },
            data: { isUnbilledExtra: true },
          });
          await tx.reconciliationCase.create({
            data: {
              batchId,
              invoiceId: invoice.id,
              invoiceItemId: invItem.id,
              caseType: 'OVERAGE_UNBILLED',
              status: 'APPROVED',
              title: `Faturasız Fazla (Bedava) Ürün: ${line.productName}`,
              description: `${freeCount} adet faturasız fazla ürün 0 TL maliyetle kabul edildi.`,
              expectedQty: billedQty,
              actualQty: physicalQty,
              disputedAmount: new Prisma.Decimal(0),
            },
          });
        }

        // 3b. Fiziken ayrı kolisi/belgesi gelmemiş ama faturada çıkan 6. (yeni) irsaliyenin diğer kolilerdeki fazlalıklarla eşleştirilmesi
        const lineWaybill = line.waybillNo?.trim();
        if (lineWaybill && !knownWaybills.has(lineWaybill) && physicalQty >= billedQty && billedQty > 0) {
          const matchedIds = matchingUnits.slice(0, billedQty).map((u) => u.id);
          if (matchedIds.length > 0) {
            await tx.unit.updateMany({
              where: { id: { in: matchedIds } },
              data: { isUnbilledExtra: false },
            });
          }
          await tx.reconciliationCase.create({
            data: {
              batchId,
              invoiceId: invoice.id,
              invoiceItemId: invItem.id,
              caseType: 'CROSS_WAYBILL_MATCHED',
              status: 'APPROVED',
              title: `Çapraz İrsaliye Eşleşmesi (${lineWaybill}): ${line.productName}`,
              description: `Fiziki irsaliyesi olmayan ${lineWaybill} numaralı faturadaki ${billedQty} adet ürün, diğer kolilerde okutulan fazlalık/eşleşmemiş ürünlerle otomatik eşleştirildi.`,
              expectedQty: billedQty,
              actualQty: physicalQty,
              disputedAmount: new Prisma.Decimal(0),
            },
          });
        }

        // 4. Fiyat farkı denetimi (tolere edilse bile Sistem Yöneticisi onayı gerekir)
        if (costVariance !== null && costVariance !== 0 && expectedCost !== null) {
          const priceDiffTotal = Number((Math.max(0, costVariance) * Math.min(billedQty, physicalQty)).toFixed(4));
          if (costVariance > 0) {
            disputedAmount += priceDiffTotal;
            hasPriceVarianceBlock = true;
          }
          await tx.reconciliationCase.create({
            data: {
              batchId,
              invoiceId: invoice.id,
              invoiceItemId: invItem.id,
              caseType: 'PRICE_VARIANCE',
              status: 'OPEN',
              title: `Fiyat Farkı (${withinTolerance ? 'Tolerans İçi' : 'Kritik Sapma'}): ${line.productName}`,
              description: `Beklenen: ${expectedCost.toLocaleString('tr-TR')} TL · Fatura: ${billedCost.toLocaleString('tr-TR')} TL (Fark: ${costVariance >= 0 ? '+' : ''}${costVariance.toLocaleString('tr-TR')} TL / %${variancePercent ?? 0}). Sistem Yöneticisi onayı gerekir.`,
              expectedQty: physicalQty,
              actualQty: billedQty,
              expectedUnitCost: new Prisma.Decimal(expectedCost),
              billedUnitCost: new Prisma.Decimal(billedCost),
              disputedAmount: new Prisma.Decimal(priceDiffTotal),
            },
          });
        }
      }

      const paymentStatus = hasUnreceivedBlock
        ? 'BLOCKED_UNRECEIVED_GOODS'
        : hasPriceVarianceBlock
          ? 'BLOCKED_PRICE_VARIANCE'
          : 'APPROVED_FOR_PAY';

      const updatedInvoice = await tx.supplierInvoice.update({
        where: { id: invoice.id },
        data: {
          totalBilledAmount: new Prisma.Decimal(totalBilledAmount.toFixed(4)),
          disputedAmount: new Prisma.Decimal(disputedAmount.toFixed(4)),
          paymentStatus,
          ...(paymentStatus === 'APPROVED_FOR_PAY' ? { approvedById: user.id, approvedAt: new Date() } : {}),
        },
        include: { items: true },
      });

      await this.audit.log(ctx, 'RECONCILE_SUPPLIER_INVOICE', 'SupplierInvoice', invoice.id, undefined, { invoiceNo: dto.invoiceNo, paymentStatus, disputedAmount }, tx);
      return updatedInvoice;
    });
  }

  /** Sistem Yöneticisinin fiyat farkı, faturalı fazla ürün veya eksik teslim itirazını karara bağlaması. */
  async resolveCase(user: AuthUser, ctx: AuditContext, caseId: string, dto: ResolveReconciliationCaseDto) {
    if (!dto.note?.trim()) {
      throw new BadRequestException('Karar gerekçesi zorunludur');
    }

    return this.prisma.$transaction(async (tx) => {
      const c = await tx.reconciliationCase.findUnique({ where: { id: caseId } });
      if (!c) throw new NotFoundException('Uyuşmazlık kaydı bulunamadı');

      if (dto.decision === 'APPROVE' && ['PRICE_VARIANCE', 'OVERAGE_BILLED'].includes(c.caseType)) {
        if (!user.permissions.includes('user.manage')) {
          throw new ForbiddenException('Fiyat farkı ve faturalı fazla ürün onayını yalnızca Sistem Yöneticisi verebilir');
        }
      }

      const nextStatus =
        dto.decision === 'APPROVE'
          ? 'APPROVED'
          : dto.decision === 'DISPUTE'
            ? 'DISPUTED'
            : 'CLOSED';

      const updated = await tx.reconciliationCase.update({
        where: { id: caseId },
        data: {
          status: nextStatus,
          resolutionNote: dto.note.trim(),
          decidedById: user.id,
          decidedAt: new Date(),
        },
      });

      if (dto.decision === 'APPROVE' && c.caseType === 'OVERAGE_BILLED' && c.invoiceItemId && c.actualQty) {
        const invItem = await tx.supplierInvoiceItem.findUnique({ where: { id: c.invoiceItemId } });
        if (invItem?.batchItemId) {
          await tx.purchaseBatchItem.update({
            where: { id: invItem.batchItemId },
            data: { expectedQty: c.actualQty },
          });
        }
      }

      if (c.invoiceId) {
        const remainingOpen = await tx.reconciliationCase.count({
          where: { invoiceId: c.invoiceId, status: 'OPEN' },
        });
        const disputedCases = await tx.reconciliationCase.findMany({
          where: { invoiceId: c.invoiceId, status: 'DISPUTED' },
          select: { disputedAmount: true },
        });
        const newDisputed = disputedCases.reduce((s, d) => s + Number(d.disputedAmount ?? 0), 0);
        if (remainingOpen === 0) {
          await tx.supplierInvoice.update({
            where: { id: c.invoiceId },
            data: {
              disputedAmount: new Prisma.Decimal(newDisputed.toFixed(4)),
              paymentStatus: newDisputed > 0 ? 'PARTIALLY_DISPUTED' : 'APPROVED_FOR_PAY',
              approvedById: user.id,
              approvedAt: new Date(),
            },
          });
        }
      }

      await this.audit.log(ctx, 'RESOLVE_RECONCILIATION_CASE', 'ReconciliationCase', caseId, c, updated, tx);
      return updated;
    });
  }
}
