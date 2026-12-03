import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QcGrade, SupplierChannel } from '@prisma/client';
import {
  isAltGroupCode,
  normalizeAltCode,
  normalizeBarcode,
  SUPPLIER_CHANNEL_TR,
} from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { emptyStageCounts, EquivalenceService, stageBucketKey } from './equivalence.service';

export interface DispatchByAltCodeInput {
  code: string;
  salesChannel: SupplierChannel;
  qty?: number;
  warehouseCategory?: string;
  qcGrade?: QcGrade;
  erpSerial?: string;
  mode: 'RESERVE' | 'SELL';
  orderRef?: string;
  note?: string;
}

@Injectable()
export class ProductIdentityService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private equivalence: EquivalenceService,
  ) {}

  /**
   * 3 Seviyeli Hiyerarşik Barkod / Seri Okuma Motoru:
   * - TCH-ALT-001 (veya alias) -> Seviye 1: GROUP (Alternatif Kod Grubu)
   * - ERP Seri No (10 haneli)   -> Seviye 3: UNIT_SERIAL (Grup > EAN > Stoktaki Fiziksel Cihaz)
   * - EAN / HB_SKU / ASIN / SKU  -> Seviye 2: VARIANT_EAN (Grup altındaki veya tekil ürün + kardeş kaynaklar)
   */
  async scanCode(rawCode: string) {
    const clean = normalizeBarcode(rawCode ?? '');
    if (clean.length < 2) {
      throw new BadRequestException('Okutulacak barkod, alternatif kod veya ERP seri numarası en az 2 karakter olmalıdır');
    }
    const upper = normalizeAltCode(clean);

    // 1. Seviye: Alternatif Kod Grubu (TCH-ALT-XXX veya birleştirilmiş alias)
    const directGroup = await this.prisma.productEquivalenceGroup.findFirst({
      where: { altCode: { equals: upper, mode: 'insensitive' } },
      select: { id: true, altCode: true, status: true },
    });
    if (directGroup) {
      if (directGroup.status === 'MERGED') {
        const resolved = await this.equivalence.resolveGroupRecord(upper);
        const group = await this.equivalence.getGroupDetail(resolved.id);
        return {
          scanLevel: 'GROUP' as const,
          scannedCode: clean,
          resolvedFromAlias: directGroup.altCode,
          group,
        };
      }
      const group = await this.equivalence.getGroupDetail(directGroup.id);
      return {
        scanLevel: 'GROUP' as const,
        scannedCode: clean,
        group,
      };
    }

    const aliasHit = await this.prisma.equivalenceCodeAlias.findFirst({
      where: { oldCode: { equals: upper, mode: 'insensitive' } },
      select: { oldCode: true, groupId: true },
    });
    if (aliasHit || isAltGroupCode(upper)) {
      if (!aliasHit) {
        throw new NotFoundException(`Alternatif kod grubu bulunamadı: ${upper}`);
      }
      const group = await this.equivalence.getGroupDetail(aliasHit.groupId);
      return {
        scanLevel: 'GROUP' as const,
        scannedCode: clean,
        resolvedFromAlias: aliasHit.oldCode,
        group,
      };
    }

    // 3. Seviye: ERP Seri Numarası (Unit.erpSerial) -> doğrudan fiziksel cihaza + üst katmanlarına in
    const unit = await this.prisma.unit.findUnique({
      where: { erpSerial: clean },
      include: {
        location: {
          include: { warehouse: { select: { id: true, name: true, code: true, category: true } } },
        },
        variant: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                model: true,
                imageUrl: true,
                brand: { select: { id: true, name: true } },
                category: { select: { id: true, name: true } },
              },
            },
            barcodes: { orderBy: [{ isPrimary: 'desc' }, { codeType: 'asc' }] },
            equivalenceGroup: {
              include: {
                channelMappings: { orderBy: { channel: 'asc' } },
                variants: { select: { id: true } },
              },
            },
          },
        },
        movements: {
          orderBy: { at: 'desc' },
          take: 15,
          include: {
            from: { select: { code: true, warehouse: { select: { name: true } } } },
            to: { select: { code: true, warehouse: { select: { name: true } } } },
          },
        },
        inspections: {
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, grade: true, passed: true, notes: true, completedAt: true, createdAt: true },
        },
      },
    });

    if (unit) {
      const batch = unit.purchaseBatchId
        ? await this.prisma.purchaseBatch.findUnique({
            where: { id: unit.purchaseBatchId },
            select: { id: true, referenceNo: true, supplierName: true, supplierChannel: true },
          })
        : null;

      const primaryEan =
        unit.variant.barcodes.find((b) => b.codeType === 'EAN' && b.isPrimary)?.code ??
        unit.variant.barcodes.find((b) => b.isPrimary)?.code ??
        unit.variant.barcodes[0]?.code ??
        unit.variant.sku;

      const customerShippedBarcode = unit.originalBarcodeCode ?? unit.barcodeCode ?? primaryEan;
      const eqGroup = unit.variant.equivalenceGroup?.status === 'ACTIVE' ? unit.variant.equivalenceGroup : null;

      return {
        scanLevel: 'UNIT_SERIAL' as const,
        scannedCode: clean,
        breadcrumb: {
          group: eqGroup
            ? {
                id: eqGroup.id,
                altCode: eqGroup.altCode,
                canonicalName: eqGroup.canonicalName,
                memberCount: eqGroup.variants.length,
              }
            : null,
          variant: {
            variantId: unit.variant.id,
            productId: unit.variant.product.id,
            productName: unit.variant.product.name,
            brandName: unit.variant.product.brand.name,
            sku: unit.variant.sku,
            sourceChannel: unit.variant.sourceChannel ?? batch?.supplierChannel ?? null,
            primaryBarcode: primaryEan,
          },
          unit: {
            id: unit.id,
            erpSerial: unit.erpSerial.trim(),
          },
        },
        unit: {
          id: unit.id,
          erpSerial: unit.erpSerial.trim(),
          status: unit.status,
          qcGrade: unit.qcGrade,
          qcNotes: unit.qcNotes,
          originalBarcodeCode: unit.originalBarcodeCode ?? unit.barcodeCode ?? primaryEan,
          barcodeCode: unit.barcodeCode ?? primaryEan,
          customerShippedBarcode,
          receiptKind: unit.receiptKind,
          extraNote: unit.extraNote,
          warehouseId: unit.location?.warehouse?.id ?? null,
          warehouseName: unit.location?.warehouse?.name ?? null,
          warehouseCategory: unit.location?.warehouse?.category ?? null,
          locationCode: unit.location?.code ?? null,
          locationType: unit.location?.type ?? null,
          purchaseBatch: batch,
          goodsReceivedAt: unit.goodsReceivedAt,
          qcCompletedAt: unit.qcCompletedAt,
          createdAt: unit.createdAt,
          imageUrl: unit.variant.product.imageUrl,
          barcodes: unit.variant.barcodes,
          channelListings: eqGroup?.channelMappings ?? [],
          movements: unit.movements,
          inspections: unit.inspections,
        },
      };
    }

    // 2. Seviye: EAN / Pazaryeri Kodu (HB_SKU, ASIN, FNSKU, TRENDYOL_CODE...) / Variant SKU
    const stripped = clean.replace(/^0+/, '');
    const codeCandidates = [...new Set([clean, upper, stripped, stripped ? `0${stripped}` : '', `0${clean}`].filter(Boolean))];

    const [barcodeHits, variantCodeHits] = await Promise.all([
      this.prisma.productBarcode.findMany({
        where: { code: { in: codeCandidates } },
        select: { variantId: true },
      }),
      this.prisma.variant.findMany({
        where: {
          OR: [
            { sku: { in: codeCandidates, mode: 'insensitive' } },
            { sku2: { in: codeCandidates, mode: 'insensitive' } },
            { supplierCode: { in: codeCandidates, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      }),
    ]);

    const matchedVariantIds = [...new Set([...barcodeHits.map((b) => b.variantId), ...variantCodeHits.map((v) => v.id)])];
    if (matchedVariantIds.length === 0) {
      throw new NotFoundException(`Okutulan kod (${clean}) sistemde herhangi bir grup, ürün veya seri ile eşleşmedi`);
    }

    const variants = await this.prisma.variant.findMany({
      where: { id: { in: matchedVariantIds } },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            model: true,
            imageUrl: true,
            status: true,
            brand: { select: { name: true } },
            category: { select: { name: true } },
          },
        },
        barcodes: { orderBy: [{ isPrimary: 'desc' }, { codeType: 'asc' }] },
        equivalenceGroup: {
          include: {
            channelMappings: { orderBy: { channel: 'asc' } },
            variants: {
              include: {
                product: { select: { id: true, name: true } },
                barcodes: { orderBy: [{ isPrimary: 'desc' }] },
              },
            },
          },
        },
        units: {
          where: { status: { not: 'CANCELLED' } },
          include: {
            location: { include: { warehouse: { select: { name: true, category: true } } } },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
    });

    const matches = variants.map((v) => {
      const stageCounts = emptyStageCounts();
      const shelfMap = new Map<string, { warehouseName: string; warehouseCategory: string; locationCode: string; count: number }>();

      for (const u of v.units) {
        const key = stageBucketKey(u.status);
        if (key) {
          stageCounts[key] += 1;
          stageCounts.total += 1;
        }
        if (u.location && u.status !== 'SOLD' && u.status !== 'SCRAP') {
          const sk = `${u.location.warehouse.name}::${u.location.code}`;
          const cur = shelfMap.get(sk) ?? {
            warehouseName: u.location.warehouse.name,
            warehouseCategory: u.location.warehouse.category,
            locationCode: u.location.code,
            count: 0,
          };
          cur.count += 1;
          shelfMap.set(sk, cur);
        }
      }

      const primaryBarcode =
        v.barcodes.find((b) => b.codeType === 'EAN' && b.isPrimary)?.code ??
        v.barcodes.find((b) => b.isPrimary)?.code ??
        v.barcodes[0]?.code ??
        v.sku;

      const eq = v.equivalenceGroup?.status === 'ACTIVE' ? v.equivalenceGroup : null;
      return {
        variantId: v.id,
        productId: v.product.id,
        productName: v.product.name,
        model: v.product.model,
        brandName: v.product.brand.name,
        categoryName: v.product.category.name,
        imageUrl: v.product.imageUrl,
        sku: v.sku,
        sourceChannel: v.sourceChannel,
        primaryBarcode,
        barcodes: v.barcodes,
        stageCounts,
        shelfBreakdown: [...shelfMap.values()],
        units: v.units.slice(0, 50).map((u) => ({
          id: u.id,
          erpSerial: u.erpSerial.trim(),
          originalBarcodeCode: u.originalBarcodeCode ?? u.barcodeCode ?? primaryBarcode,
          status: u.status,
          qcGrade: u.qcGrade,
          warehouseName: u.location?.warehouse?.name ?? null,
          warehouseCategory: u.location?.warehouse?.category ?? null,
          locationCode: u.location?.code ?? null,
        })),
        equivalenceGroup: eq
          ? {
              id: eq.id,
              altCode: eq.altCode,
              canonicalName: eq.canonicalName,
              memberCount: eq.variants.length,
              channelMappings: eq.channelMappings,
              siblings: eq.variants
                .filter((s) => s.id !== v.id)
                .map((s) => ({
                  variantId: s.id,
                  productId: s.product.id,
                  productName: s.product.name,
                  sku: s.sku,
                  sourceChannel: s.sourceChannel,
                  primaryBarcode: s.barcodes.find((b) => b.isPrimary)?.code ?? s.barcodes[0]?.code ?? s.sku,
                })),
            }
          : null,
      };
    });

    return {
      scanLevel: 'VARIANT_EAN' as const,
      scannedCode: clean,
      matches,
    };
  }

  /**
   * Alternatif Kod (TCH-ALT-001) veya EAN ile Çapraz Kanal Satış / Rezervasyon / Sevkiyat Çıkışı.
   * - Satış kanalına (ör. Hepsiburada) grubun HB listeleme EAN/SKU koduyla eşlenir.
   * - Fiziksel stoktan (ör. Amazon'dan gelen cihaz) raf kategorisi + KK derecesi kontrol edilerek
   *   FOR UPDATE SKIP LOCKED ile tam 1 adet (veya qty adet) ünite düşülür.
   * - Müşteriye giden gerçek ürün barkodu olarak fiziksel cihazın originalBarcodeCode'u yazılır.
   * - Stok 0'a düşse bile TCH-ALT grubu silinmez, ACTIVE kalır.
   */
  async dispatchByAltCode(ctx: AuditContext, user: AuthUser, dto: DispatchByAltCodeInput) {
    const canDispatch =
      user.permissions.includes('warehouse.manage') ||
      user.permissions.includes('catalog.write') ||
      user.permissions.includes('user.manage');
    if (!canDispatch) {
      throw new ForbiddenException('Alternatif kodla satış/çıkış işlemi için Depo veya Katalog yazma yetkisi gereklidir');
    }

    const cleanCode = normalizeBarcode(dto.code ?? '');
    if (cleanCode.length < 2) {
      throw new BadRequestException('Geçerli bir alternatif kod (TCH-ALT-...) veya barkod giriniz');
    }
    const qty = dto.qty ?? 1;
    if (!Number.isInteger(qty) || qty < 1) {
      throw new BadRequestException('Adet en az 1 olmalıdır');
    }
    if (dto.erpSerial && qty !== 1) {
      throw new BadRequestException('Belirli bir ERP Seri Numarası okutulduğunda adet yalnızca 1 olabilir');
    }

    return this.prisma.$transaction(async (tx) => {
      // 1. Kodu çözümle (TCH-ALT veya alias veya EAN/SKU)
      const upper = normalizeAltCode(cleanCode);
      let group = await tx.productEquivalenceGroup.findFirst({
        where: { altCode: { equals: upper, mode: 'insensitive' } },
        include: { channelMappings: true, variants: { select: { id: true, sourceChannel: true, equivalencePriority: true } } },
      });
      if (group?.status === 'MERGED') {
        const aliasTarget = await tx.equivalenceCodeAlias.findFirst({ where: { oldCode: group.altCode } });
        if (aliasTarget) {
          group = await tx.productEquivalenceGroup.findUnique({
            where: { id: aliasTarget.groupId },
            include: { channelMappings: true, variants: { select: { id: true, sourceChannel: true, equivalencePriority: true } } },
          });
        }
      }
      if (!group) {
        const aliasHit = await tx.equivalenceCodeAlias.findFirst({ where: { oldCode: { equals: upper, mode: 'insensitive' } } });
        if (aliasHit) {
          group = await tx.productEquivalenceGroup.findUnique({
            where: { id: aliasHit.groupId },
            include: { channelMappings: true, variants: { select: { id: true, sourceChannel: true, equivalencePriority: true } } },
          });
        }
      }

      let targetVariantIds: string[] = [];
      let strategy = 'FIFO';

      if (group) {
        if (group.status !== 'ACTIVE') {
          throw new BadRequestException(`Alternatif kod grubu (${group.altCode}) aktif değil`);
        }
        targetVariantIds = group.variants.map((v) => v.id);
        strategy = group.allocationStrategy || 'FIFO';
      } else {
        // Doğrudan EAN veya SKU ile denendiyse varyantı bul; varyant bir gruptaysa o grubun tamamını kullan
        const bcHits = await tx.productBarcode.findMany({
          where: { code: cleanCode },
          select: { variantId: true },
        });
        const varHits = await tx.variant.findMany({
          where: {
            OR: [
              { id: { in: bcHits.map((b) => b.variantId) } },
              { sku: { equals: upper, mode: 'insensitive' } },
            ],
          },
          include: {
            equivalenceGroup: {
              include: { channelMappings: true, variants: { select: { id: true, sourceChannel: true, equivalencePriority: true } } },
            },
          },
        });
        if (varHits.length === 0) {
          throw new NotFoundException(`Kod bulunamadı: ${cleanCode}`);
        }
        const eq = varHits.find((v) => v.equivalenceGroup?.status === 'ACTIVE')?.equivalenceGroup ?? null;
        if (eq) {
          group = eq;
          targetVariantIds = eq.variants.map((v) => v.id);
          strategy = eq.allocationStrategy || 'FIFO';
        } else {
          targetVariantIds = [...new Set(varHits.map((v) => v.id))];
        }
      }

      if (targetVariantIds.length === 0) {
        throw new BadRequestException('Bu grupta henüz bağlı ürün varyantı bulunmuyor');
      }

      // 2. Satış kanalı için listeleme EAN / SKU bilgisini belirle
      const channelMapping = group?.channelMappings.find((m) => m.channel === dto.salesChannel) ?? null;
      let listedBarcode = channelMapping?.listingBarcode ?? null;
      let listedSku = channelMapping?.listingSku ?? null;

      if (!listedBarcode && !listedSku) {
        // Gruba üye varyantlar içinde satış kanalıyla aynı kaynak varsa onun EAN/SKU bilgisini kullan
        const channelVar = await tx.variant.findFirst({
          where: { id: { in: targetVariantIds }, sourceChannel: dto.salesChannel },
          include: { barcodes: { orderBy: [{ isPrimary: 'desc' }] } },
        });
        if (channelVar) {
          listedBarcode =
            channelVar.barcodes.find((b) => b.codeType === 'EAN')?.code ??
            channelVar.barcodes[0]?.code ??
            null;
          listedSku =
            channelVar.barcodes.find((b) => b.codeType !== 'EAN' && b.codeType !== 'INTERNAL')?.code ??
            channelVar.sku;
        }
      }

      const channelListing = {
        channel: dto.salesChannel,
        channelLabel: SUPPLIER_CHANNEL_TR[dto.salesChannel] ?? dto.salesChannel,
        listingBarcode: listedBarcode,
        listingSku: listedSku,
        hasExplicitChannelListing: Boolean(listedBarcode || listedSku),
        warning:
          !listedBarcode && !listedSku
            ? `${SUPPLIER_CHANNEL_TR[dto.salesChannel]} kanalı için grupta listeleme EAN/SKU eşleşmesi tanımlı değil; fiziksel cihaz kodu referans alındı.`
            : null,
      };

      // 3. Fiziksel Unit seçimi (V/K SONEKİ YOK — raf kategorisi + KK derecesi ile!)
      let lockedUnitIds: string[] = [];

      if (dto.erpSerial?.trim()) {
        const cleanSerial = dto.erpSerial.trim();
        const rows = await tx.$queryRaw<{ id: string; variantId: string; status: string; qcGrade: string | null; whCat: string | null }[]>`
          SELECT u.id, u."variantId", u.status::text AS status, u."qcGrade"::text AS "qcGrade", w.category AS "whCat"
          FROM "Unit" u
          LEFT JOIN "Location" l ON l.id = u."locationId"
          LEFT JOIN "Warehouse" w ON w.id = l."warehouseId"
          WHERE u."erpSerial" = ${cleanSerial}
          FOR UPDATE OF u
        `;
        if (rows.length === 0) {
          throw new NotFoundException(`ERP seri numarası bulunamadı: ${cleanSerial}`);
        }
        const row = rows[0];
        if (!targetVariantIds.includes(row.variantId)) {
          throw new BadRequestException(
            `Okutulan cihaz (${cleanSerial}) ${group ? group.altCode : cleanCode} ürün grubuna ait değil!`,
          );
        }
        if (row.status !== 'SELLABLE') {
          throw new BadRequestException(`Bu cihaz (${cleanSerial}) satılabilir rafta değil (Mevcut durum: ${row.status})`);
        }
        if (dto.warehouseCategory && row.whCat !== dto.warehouseCategory) {
          throw new BadRequestException(
            `Bu cihaz (${cleanSerial}) istenen raf kategorisinde (${dto.warehouseCategory}) değil; mevcut depo kategorisi: ${row.whCat ?? 'Tanımsız'}`,
          );
        }
        if (dto.qcGrade && row.qcGrade !== dto.qcGrade) {
          throw new BadRequestException(`Bu cihaz (${cleanSerial}) KK derecesi ${row.qcGrade ?? '-'}, istenen: ${dto.qcGrade}`);
        }
        lockedUnitIds = [row.id];
      } else {
        const filters: Prisma.Sql[] = [
          Prisma.sql`u."variantId" IN (${Prisma.join(targetVariantIds)})`,
          Prisma.sql`u.status = 'SELLABLE'`,
        ];
        if (dto.warehouseCategory) {
          filters.push(Prisma.sql`w.category = ${dto.warehouseCategory}`);
        }
        if (dto.qcGrade) {
          filters.push(Prisma.sql`u."qcGrade"::text = ${dto.qcGrade}`);
        }
        const orderClause =
          strategy === 'PRIORITY_THEN_FIFO'
            ? Prisma.sql`ORDER BY v."equivalencePriority" ASC, COALESCE(u."goodsReceivedAt", u."createdAt") ASC, u."createdAt" ASC`
            : Prisma.sql`ORDER BY COALESCE(u."goodsReceivedAt", u."createdAt") ASC, u."createdAt" ASC`;

        const candidateRows = await tx.$queryRaw<{ id: string }[]>`
          SELECT u.id
          FROM "Unit" u
          JOIN "Variant" v ON v.id = u."variantId"
          LEFT JOIN "Location" l ON l.id = u."locationId"
          LEFT JOIN "Warehouse" w ON w.id = l."warehouseId"
          WHERE ${Prisma.join(filters, ' AND ')}
          ${orderClause}
          LIMIT ${qty}
          FOR UPDATE OF u SKIP LOCKED
        `;
        if (candidateRows.length < qty) {
          throw new BadRequestException(
            `${group ? group.altCode : cleanCode} için istenen koşullarda yeterli satılabilir stok yok (İstenen: ${qty}, Uygun: ${candidateRows.length})`,
          );
        }
        lockedUnitIds = candidateRows.map((r) => r.id);
      }

      const units = await tx.unit.findMany({
        where: { id: { in: lockedUnitIds } },
        include: {
          location: { include: { warehouse: { select: { name: true, category: true } } } },
          variant: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  brand: { select: { name: true, originCountry: true } },
                },
              },
              barcodes: { orderBy: [{ isPrimary: 'desc' }] },
            },
          },
        },
      });

      const nextStatus = dto.mode === 'SELL' ? 'SOLD' : 'RESERVED';
      const movementType = dto.mode === 'SELL' ? 'SALE_OUT' : 'TRANSFER';
      const dispatchedUnits: {
        unitId: string;
        erpSerial: string;
        sourceVariantId: string;
        sourceProductName: string;
        brandName: string | null;
        originCountry: string;
        sourceChannel: string | null;
        customerShippedBarcode: string;
        channelListingBarcode: string | null;
        channelListingSku: string | null;
        qcGrade: string | null;
        warehouseName: string | null;
        warehouseCategory: string | null;
        locationCode: string | null;
        newStatus: string;
      }[] = [];

      for (const u of units) {
        const variantPrimaryBarcode =
          u.variant.barcodes.find((b) => b.codeType === 'EAN' && b.isPrimary)?.code ??
          u.variant.barcodes.find((b) => b.isPrimary)?.code ??
          u.variant.sku;
        const customerShippedBarcode = u.originalBarcodeCode ?? u.barcodeCode ?? variantPrimaryBarcode;

        await tx.unit.update({
          where: { id: u.id },
          data: {
            status: nextStatus,
            ...(nextStatus === 'SOLD' ? { locationId: null } : {}),
          },
        });

        const noteParts = [
          `Satış Kanalı: ${channelListing.channelLabel}`,
          channelListing.listingSku || channelListing.listingBarcode
            ? `Kanal Listeleme: ${channelListing.listingSku || channelListing.listingBarcode}`
            : null,
          `Müşteriye Giden Fiziksel EAN: ${customerShippedBarcode}`,
          `ERP Seri: ${u.erpSerial.trim()}`,
          group ? `Alternatif Kod Grubu: ${group.altCode}` : null,
          dto.orderRef ? `Sipariş: ${dto.orderRef.trim()}` : null,
          dto.note?.trim() || null,
        ].filter(Boolean);

        await tx.stockMovement.create({
          data: {
            unitId: u.id,
            type: movementType,
            fromLocationId: u.locationId,
            toLocationId: nextStatus === 'RESERVED' ? u.locationId : null,
            userId: user.id,
            refType: 'ALT_CODE_DISPATCH',
            refId: dto.orderRef?.trim() || group?.altCode || u.id,
            note: noteParts.join(' · '),
          },
        });

        await tx.processEvent.create({
          data: {
            actorId: user.id,
            eventType: 'DISPATCH_BY_ALT_CODE',
            unitId: u.id,
            note: noteParts.join(' · '),
            data: {
              altCode: group?.altCode ?? null,
              salesChannel: dto.salesChannel,
              channelListingBarcode: channelListing.listingBarcode,
              channelListingSku: channelListing.listingSku,
              customerShippedBarcode,
              fulfilledSourceChannel: u.variant.sourceChannel ?? null,
              erpSerial: u.erpSerial.trim(),
              mode: dto.mode,
              orderRef: dto.orderRef?.trim() || null,
              warehouseCategory: u.location?.warehouse?.category ?? null,
              qcGrade: u.qcGrade,
            } as Prisma.InputJsonValue,
          },
        });

        dispatchedUnits.push({
          unitId: u.id,
          erpSerial: u.erpSerial.trim(),
          sourceVariantId: u.variantId,
          sourceProductName: u.variant.product.name,
          brandName: u.variant.product.brand?.name ?? null,
          originCountry: u.variant.product.brand?.originCountry?.trim() || 'Çin',
          sourceChannel: u.variant.sourceChannel ?? null,
          customerShippedBarcode,
          channelListingBarcode: channelListing.listingBarcode,
          channelListingSku: channelListing.listingSku,
          qcGrade: u.qcGrade,
          warehouseName: u.location?.warehouse?.name ?? null,
          warehouseCategory: u.location?.warehouse?.category ?? null,
          locationCode: u.location?.code ?? null,
          newStatus: nextStatus,
        });
      }

      const remainingGroupSellable = await tx.unit.count({
        where: { variantId: { in: targetVariantIds }, status: 'SELLABLE' },
      });

      await this.audit.log(
        ctx,
        'DISPATCH_BY_ALT_CODE',
        group ? 'ProductEquivalenceGroup' : 'Variant',
        group?.id ?? targetVariantIds[0],
        undefined,
        {
          altCode: group?.altCode ?? null,
          salesChannel: dto.salesChannel,
          channelListing,
          mode: dto.mode,
          qty: dispatchedUnits.length,
          orderRef: dto.orderRef?.trim() || null,
          dispatchedUnits: dispatchedUnits.map((d) => ({
            erpSerial: d.erpSerial,
            sourceChannel: d.sourceChannel,
            customerShippedBarcode: d.customerShippedBarcode,
          })),
          remainingGroupSellable,
          groupRetainedActive: true,
        },
        tx,
      );

      return {
        success: true,
        altCode: group?.altCode ?? null,
        canonicalName: group?.canonicalName ?? dispatchedUnits[0]?.sourceProductName ?? null,
        mode: dto.mode,
        channelListing,
        dispatchedUnits,
        remainingGroupSellable,
        groupRetainedActive: true,
      };
    });
  }
}
