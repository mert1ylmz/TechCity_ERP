import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BarcodeType, Prisma, SupplierChannel, UnitStatus } from '@prisma/client';
import { detectSupplierChannel, normalizeAltCode, SUPPLIER_CHANNEL_TR } from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

export interface StageBucketCounts {
  preAccepted: number;
  staging: number;
  qc: number;
  pendingPutaway: number;
  sellable: number;
  service: number;
  reserved: number;
  sold: number;
  returnQuarantine: number;
  scrap: number;
  total: number;
}

export function emptyStageCounts(): StageBucketCounts {
  return {
    preAccepted: 0,
    staging: 0,
    qc: 0,
    pendingPutaway: 0,
    sellable: 0,
    service: 0,
    reserved: 0,
    sold: 0,
    returnQuarantine: 0,
    scrap: 0,
    total: 0,
  };
}

export function stageBucketKey(status: UnitStatus): keyof Omit<StageBucketCounts, 'total'> | null {
  switch (status) {
    case 'PRE_ACCEPTED':
      return 'preAccepted';
    case 'STAGING':
      return 'staging';
    case 'QC_PENDING':
    case 'QC_IN_PROGRESS':
    case 'QC_DONE_AWAITING_RELEASE':
      return 'qc';
    case 'SELLABLE_PENDING_PUTAWAY':
      return 'pendingPutaway';
    case 'SELLABLE':
      return 'sellable';
    case 'IN_SERVICE':
    case 'AWAITING_PART':
    case 'EXTERNAL_SERVICE':
      return 'service';
    case 'RESERVED':
    case 'PICKED':
    case 'PACKED':
      return 'reserved';
    case 'SOLD':
      return 'sold';
    case 'RETURN_QUARANTINE':
      return 'returnQuarantine';
    case 'SCRAP':
      return 'scrap';
    case 'CANCELLED':
      return null;
  }
}

export function formatAltCode(seqVal: number | bigint): string {
  const num = typeof seqVal === 'bigint' ? seqVal.toString() : String(seqVal);
  return `TCH-ALT-${num.padStart(3, '0')}`;
}

function channelFromBarcodeType(codeType: BarcodeType): SupplierChannel | null {
  switch (codeType) {
    case 'HB_SKU':
      return 'HEPSIBURADA';
    case 'AMAZON_ASIN':
    case 'AMAZON_FNSKU':
      return 'AMAZON';
    case 'TRENDYOL_CODE':
      return 'TRENDYOL';
    case 'IDEFIX_CODE':
      return 'IDEFIX';
    case 'PTTAVM_CODE':
      return 'PTTAVM';
    default:
      return null;
  }
}

function tokenizeProductTitle(raw: string): Set<string> {
  const stop = new Set([
    've',
    'ile',
    'icin',
    'için',
    'usb',
    'pro',
    'plus',
    'max',
    'yeni',
    'siyah',
    'beyaz',
    'gri',
    'mavi',
    'kırmızı',
    'kirmizi',
    'yeşil',
    'yesil',
    'pembe',
    'mor',
    'altın',
    'altin',
    'gümüş',
    'gumus',
    'adet',
    'set',
    'paket',
  ]);
  const words = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !stop.has(w));
  return new Set(words);
}

@Injectable()
export class EquivalenceService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async nextAltCode(tx: Prisma.TransactionClient): Promise<string> {
    const rows = await tx.$queryRaw<{ val: bigint }[]>`SELECT nextval('alt_code_seq') AS val`;
    return formatAltCode(rows[0].val);
  }

  /**
   * Gruba bağlı tüm varyantların kaynak kanalı ve pazaryeri kodlarını (EAN, HB_SKU, ASIN, TRENDYOL_CODE...)
   * inceleyerek EquivalenceChannelMapping tablosunu otomatik olarak doldurur (mevcut elle düzenlemeleri ezmez).
   */
  async syncAutoChannelMappings(tx: Prisma.TransactionClient, groupId: string): Promise<void> {
    const variants = await tx.variant.findMany({
      where: { equivalenceGroupId: groupId },
      include: { barcodes: true },
      orderBy: [{ equivalencePriority: 'asc' }, { createdAt: 'asc' }],
    });
    if (variants.length === 0) return;

    const existing = await tx.equivalenceChannelMapping.findMany({ where: { groupId } });
    const byChannel = new Map(existing.map((m) => [m.channel, m]));

    // Her varyantın hangi kanallarda katalog bilgisi sunduğunu çıkar
    const candidatesByChannel = new Map<
      SupplierChannel,
      { listingBarcode: string | null; listingSku: string | null; sourceVariantId: string }
    >();

    for (const v of variants) {
      const ean =
        v.barcodes.find((b) => b.codeType === 'EAN' && b.isPrimary)?.code ??
        v.barcodes.find((b) => b.codeType === 'EAN')?.code ??
        null;

      // 1. Barkod tiplerine göre kanal kodları
      const detectedChannels = new Set<SupplierChannel>();
      if (v.sourceChannel && v.sourceChannel !== 'OTHER') {
        detectedChannels.add(v.sourceChannel);
      }
      for (const b of v.barcodes) {
        const ch = b.supplierChannel && b.supplierChannel !== 'OTHER' ? b.supplierChannel : channelFromBarcodeType(b.codeType);
        if (ch && ch !== 'OTHER') detectedChannels.add(ch);
      }

      for (const ch of detectedChannels) {
        const skuForChannel =
          v.barcodes.find((b) => channelFromBarcodeType(b.codeType) === ch)?.code ??
          (v.sourceChannel === ch ? v.supplierCode || v.sku : null);
        const cur = candidatesByChannel.get(ch) ?? {
          listingBarcode: null,
          listingSku: null,
          sourceVariantId: v.id,
        };
        if (!cur.listingBarcode && ean) {
          cur.listingBarcode = ean;
          cur.sourceVariantId = v.id;
        }
        if (!cur.listingSku && skuForChannel) {
          cur.listingSku = skuForChannel;
          cur.sourceVariantId = v.id;
        }
        candidatesByChannel.set(ch, cur);
      }
    }

    for (const [channel, cand] of candidatesByChannel.entries()) {
      const cur = byChannel.get(channel);
      if (!cur) {
        if (cand.listingBarcode || cand.listingSku) {
          await tx.equivalenceChannelMapping.create({
            data: {
              groupId,
              channel,
              listingBarcode: cand.listingBarcode,
              listingSku: cand.listingSku,
              sourceVariantId: cand.sourceVariantId,
              note: `${SUPPLIER_CHANNEL_TR[channel]} kaynağından otomatik eşlendi`,
            },
          });
        }
      } else if ((!cur.listingBarcode && cand.listingBarcode) || (!cur.listingSku && cand.listingSku)) {
        await tx.equivalenceChannelMapping.update({
          where: { id: cur.id },
          data: {
            listingBarcode: cur.listingBarcode ?? cand.listingBarcode,
            listingSku: cur.listingSku ?? cand.listingSku,
            sourceVariantId: cur.sourceVariantId ?? cand.sourceVariantId,
          },
        });
      }
    }
  }

  /** Excel commit veya hızlı bağlama içinde transaction destekli çatı bağlayıcı */
  async linkVariantInTransaction(
    tx: Prisma.TransactionClient,
    ctx: AuditContext,
    opts: {
      newVariantId: string;
      targetGroupId?: string;
      targetVariantId?: string;
      canonicalName?: string;
    },
  ) {
    let groupId = opts.targetGroupId;

    if (!groupId && opts.targetVariantId) {
      const targetVar = await tx.variant.findUnique({
        where: { id: opts.targetVariantId },
        include: { product: { select: { name: true } }, equivalenceGroup: true },
      });
      if (!targetVar) throw new NotFoundException('Eşleştirilecek hedef ürün varyantı bulunamadı');

      if (targetVar.equivalenceGroupId && targetVar.equivalenceGroup?.status === 'ACTIVE') {
        groupId = targetVar.equivalenceGroupId;
      } else {
        const altCode = await this.nextAltCode(tx);
        const created = await tx.productEquivalenceGroup.create({
          data: {
            altCode,
            canonicalName: (opts.canonicalName || targetVar.product.name).trim(),
            masterVariantId: targetVar.id,
            status: 'ACTIVE',
            createdById: ctx.userId ?? null,
          },
        });
        await tx.variant.update({
          where: { id: targetVar.id },
          data: { equivalenceGroupId: created.id },
        });
        await this.audit.log(
          ctx,
          'EQUIVALENCE_CREATE',
          'ProductEquivalenceGroup',
          created.id,
          undefined,
          { altCode, variantIds: [targetVar.id, opts.newVariantId] },
          tx,
        );
        groupId = created.id;
      }
    }

    if (!groupId) return null;

    await tx.variant.update({
      where: { id: opts.newVariantId },
      data: { equivalenceGroupId: groupId },
    });
    await this.syncAutoChannelMappings(tx, groupId);
    await this.audit.log(
      ctx,
      'EQUIVALENCE_ADD_MEMBER',
      'ProductEquivalenceGroup',
      groupId,
      undefined,
      { variantId: opts.newVariantId },
      tx,
    );
    return groupId;
  }

  async listGroups(query?: { search?: string; stockFilter?: 'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK' }) {
    const search = query?.search?.trim();
    const where: Prisma.ProductEquivalenceGroupWhereInput = {
      status: 'ACTIVE',
      ...(search
        ? {
            OR: [
              { altCode: { contains: search, mode: 'insensitive' } },
              { canonicalName: { contains: search, mode: 'insensitive' } },
              { aliases: { some: { oldCode: { contains: search, mode: 'insensitive' } } } },
              {
                variants: {
                  some: {
                    OR: [
                      { sku: { contains: search, mode: 'insensitive' } },
                      { product: { name: { contains: search, mode: 'insensitive' } } },
                      { barcodes: { some: { code: { contains: search, mode: 'insensitive' } } } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };

    const groups = await this.prisma.productEquivalenceGroup.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      include: {
        aliases: true,
        channelMappings: true,
        variants: {
          include: {
            product: { select: { id: true, name: true, imageUrl: true, brand: { select: { name: true } } } },
            barcodes: { orderBy: [{ isPrimary: 'desc' }, { codeType: 'asc' }] },
          },
          orderBy: [{ equivalencePriority: 'asc' }, { createdAt: 'asc' }],
        },
      },
      take: 200,
    });

    const variantIds = groups.flatMap((g) => g.variants.map((v) => v.id));
    const unitGroups = variantIds.length
      ? await this.prisma.unit.groupBy({
          by: ['variantId', 'status'],
          where: { variantId: { in: variantIds }, status: { not: 'CANCELLED' } },
          _count: { _all: true },
        })
      : [];

    const stageByVariant = new Map<string, StageBucketCounts>();
    for (const row of unitGroups) {
      let counts = stageByVariant.get(row.variantId);
      if (!counts) {
        counts = emptyStageCounts();
        stageByVariant.set(row.variantId, counts);
      }
      const key = stageBucketKey(row.status);
      if (key) {
        counts[key] += row._count._all;
        counts.total += row._count._all;
      }
    }

    const mapped = groups.map((g) => {
      const totals = emptyStageCounts();
      const sources = g.variants.map((v) => {
        const sc = stageByVariant.get(v.id) ?? emptyStageCounts();
        for (const k of Object.keys(totals) as (keyof StageBucketCounts)[]) {
          totals[k] += sc[k];
        }
        const primaryEan = v.barcodes.find((b) => b.codeType === 'EAN' && b.isPrimary)?.code ?? v.barcodes[0]?.code ?? null;
        return {
          variantId: v.id,
          productId: v.product.id,
          productName: v.product.name,
          brandName: v.product.brand.name,
          imageUrl: v.product.imageUrl,
          sku: v.sku,
          sourceChannel: v.sourceChannel ?? detectSupplierChannel(v.supplierCode ?? v.sku),
          primaryBarcode: primaryEan,
          barcodes: v.barcodes.map((b) => ({ code: b.code, codeType: b.codeType, isPrimary: b.isPrimary })),
          stageCounts: sc,
        };
      });

      const totalPhysical =
        totals.staging + totals.qc + totals.pendingPutaway + totals.sellable + totals.service + totals.reserved + totals.returnQuarantine;
      return {
        id: g.id,
        altCode: g.altCode,
        canonicalName: g.canonicalName,
        masterVariantId: g.masterVariantId,
        unifiedSalePrice: g.unifiedSalePrice ? Number(g.unifiedSalePrice) : null,
        allocationStrategy: g.allocationStrategy,
        status: g.status,
        note: g.note,
        aliases: g.aliases,
        channelMappings: g.channelMappings,
        memberCount: g.variants.length,
        totalsByStage: totals,
        totalPhysical,
        totalSellable: totals.sellable,
        isOutOfStock: totalPhysical === 0 && totals.preAccepted === 0,
        sources,
        createdAt: g.createdAt,
        updatedAt: g.updatedAt,
      };
    });

    const filter = query?.stockFilter ?? 'ALL';
    if (filter === 'IN_STOCK') {
      return mapped.filter((g) => g.totalPhysical > 0 || g.totalsByStage.preAccepted > 0);
    }
    if (filter === 'OUT_OF_STOCK') {
      return mapped.filter((g) => g.isOutOfStock);
    }
    return mapped;
  }

  async resolveGroupRecord(idOrCode: string) {
    const clean = idOrCode.trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean);
    if (isUuid) {
      const g = await this.prisma.productEquivalenceGroup.findUnique({ where: { id: clean } });
      if (g) return g;
    }

    const upper = normalizeAltCode(clean);
    const direct = await this.prisma.productEquivalenceGroup.findFirst({
      where: { altCode: { equals: upper, mode: 'insensitive' } },
    });
    if (direct) return direct;

    const alias = await this.prisma.equivalenceCodeAlias.findFirst({
      where: { oldCode: { equals: upper, mode: 'insensitive' } },
      include: { group: true },
    });
    if (alias?.group) return alias.group;

    throw new NotFoundException(`Alternatif kod grubu bulunamadı: ${idOrCode}`);
  }

  async getGroupDetail(idOrCode: string) {
    const base = await this.resolveGroupRecord(idOrCode);
    const group = await this.prisma.productEquivalenceGroup.findUniqueOrThrow({
      where: { id: base.id },
      include: {
        aliases: { orderBy: { createdAt: 'asc' } },
        channelMappings: { orderBy: { channel: 'asc' } },
        variants: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                model: true,
                imageUrl: true,
                status: true,
                brand: { select: { name: true } },
              },
            },
            barcodes: { orderBy: [{ isPrimary: 'desc' }, { codeType: 'asc' }] },
          },
          orderBy: [{ equivalencePriority: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });

    const variantIds = group.variants.map((v) => v.id);
    const units = variantIds.length
      ? await this.prisma.unit.findMany({
          where: { variantId: { in: variantIds }, status: { not: 'CANCELLED' } },
          include: {
            location: {
              include: { warehouse: { select: { id: true, name: true, code: true, category: true } } },
            },
          },
          orderBy: [{ createdAt: 'desc' }],
        })
      : [];

    const batchIds = [...new Set(units.map((u) => u.purchaseBatchId).filter((x): x is string => Boolean(x)))];
    const batches = batchIds.length
      ? await this.prisma.purchaseBatch.findMany({
          where: { id: { in: batchIds } },
          select: { id: true, referenceNo: true, supplierChannel: true, supplierName: true },
        })
      : [];
    const batchMap = new Map(batches.map((b) => [b.id, b]));

    const totalsByStage = emptyStageCounts();
    const sellableByWarehouseCategory: Record<string, number> = {};

    const unitsByVariant = new Map<string, typeof units>();
    for (const u of units) {
      const arr = unitsByVariant.get(u.variantId) ?? [];
      arr.push(u);
      unitsByVariant.set(u.variantId, arr);
    }

    const members = group.variants.map((v) => {
      const vUnits = unitsByVariant.get(v.id) ?? [];
      const stageCounts = emptyStageCounts();
      const shelfMap = new Map<
        string,
        { warehouseName: string; warehouseCategory: string; locationCode: string; count: number; grades: Record<string, number> }
      >();

      for (const u of vUnits) {
        const key = stageBucketKey(u.status);
        if (key) {
          stageCounts[key] += 1;
          stageCounts.total += 1;
          totalsByStage[key] += 1;
          totalsByStage.total += 1;
        }
        const whCat = u.location?.warehouse?.category ?? 'GENERAL';
        if (u.status === 'SELLABLE') {
          sellableByWarehouseCategory[whCat] = (sellableByWarehouseCategory[whCat] ?? 0) + 1;
        }
        if (u.location && u.status !== 'SOLD' && u.status !== 'SCRAP') {
          const sk = `${u.location.warehouse.name}::${u.location.code}`;
          const cur = shelfMap.get(sk) ?? {
            warehouseName: u.location.warehouse.name,
            warehouseCategory: whCat,
            locationCode: u.location.code,
            count: 0,
            grades: {},
          };
          cur.count += 1;
          if (u.qcGrade) cur.grades[u.qcGrade] = (cur.grades[u.qcGrade] ?? 0) + 1;
          shelfMap.set(sk, cur);
        }
      }

      const primaryBarcode =
        v.barcodes.find((b) => b.codeType === 'EAN' && b.isPrimary)?.code ??
        v.barcodes.find((b) => b.isPrimary)?.code ??
        v.barcodes[0]?.code ??
        null;

      return {
        variantId: v.id,
        productId: v.product.id,
        productName: v.product.name,
        brandName: v.product.brand.name,
        imageUrl: v.product.imageUrl,
        sku: v.sku,
        sourceChannel: v.sourceChannel ?? null,
        equivalencePriority: v.equivalencePriority,
        primaryBarcode,
        barcodes: v.barcodes,
        stageCounts,
        shelfBreakdown: [...shelfMap.values()].sort((a, b) => b.count - a.count),
        units: vUnits.map((u) => {
          const batch = u.purchaseBatchId ? batchMap.get(u.purchaseBatchId) : undefined;
          return {
            id: u.id,
            erpSerial: u.erpSerial.trim(),
            originalBarcodeCode: u.originalBarcodeCode ?? u.barcodeCode ?? primaryBarcode,
            barcodeCode: u.barcodeCode ?? primaryBarcode,
            status: u.status,
            qcGrade: u.qcGrade,
            warehouseName: u.location?.warehouse?.name ?? null,
            warehouseCategory: u.location?.warehouse?.category ?? null,
            locationCode: u.location?.code ?? null,
            purchaseBatchId: u.purchaseBatchId,
            purchaseBatchRef: batch?.referenceNo ?? null,
            goodsReceivedAt: u.goodsReceivedAt,
            qcCompletedAt: u.qcCompletedAt,
            createdAt: u.createdAt,
          };
        }),
      };
    });

    const totalPhysical =
      totalsByStage.staging +
      totalsByStage.qc +
      totalsByStage.pendingPutaway +
      totalsByStage.sellable +
      totalsByStage.service +
      totalsByStage.reserved +
      totalsByStage.returnQuarantine;

    return {
      group: {
        id: group.id,
        altCode: group.altCode,
        canonicalName: group.canonicalName,
        masterVariantId: group.masterVariantId,
        unifiedSalePrice: group.unifiedSalePrice ? Number(group.unifiedSalePrice) : null,
        allocationStrategy: group.allocationStrategy,
        status: group.status,
        note: group.note,
        aliases: group.aliases,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
      },
      channelMappings: group.channelMappings,
      totalsByStage,
      sellableByWarehouseCategory,
      totalPhysical,
      totalSellable: totalsByStage.sellable,
      isOutOfStock: totalPhysical === 0 && totalsByStage.preAccepted === 0,
      members,
    };
  }

  async createGroup(
    ctx: AuditContext,
    dto: {
      canonicalName?: string;
      variantIds: string[];
      masterVariantId?: string;
      unifiedSalePrice?: number | null;
      allocationStrategy?: string;
      note?: string;
    },
  ) {
    const uniqueVariantIds = [...new Set(dto.variantIds.filter(Boolean))];
    if (uniqueVariantIds.length === 0) {
      throw new BadRequestException('Alternatif kod grubu için en az 1 ürün varyantı seçilmelidir');
    }

    return this.prisma.$transaction(async (tx) => {
      const variants = await tx.variant.findMany({
        where: { id: { in: uniqueVariantIds } },
        include: { product: { select: { id: true, name: true } }, equivalenceGroup: true },
      });
      if (variants.length !== uniqueVariantIds.length) {
        throw new BadRequestException('Seçilen ürün varyantlarından biri sistemde bulunamadı');
      }

      const alreadyGrouped = variants.filter((v) => v.equivalenceGroupId && v.equivalenceGroup?.status === 'ACTIVE');
      if (alreadyGrouped.length > 0) {
        const desc = alreadyGrouped
          .map((v) => `${v.product.name} (${v.equivalenceGroup?.altCode})`)
          .join(', ');
        throw new ConflictException(
          `Aşağıdaki ürünler zaten aktif bir alternatif kod grubunda: ${desc}. Lütfen mevcut gruba ekleyin veya "Grupları Birleştir" özelliğini kullanın.`,
        );
      }

      const altCode = await this.nextAltCode(tx);
      const masterId =
        dto.masterVariantId && uniqueVariantIds.includes(dto.masterVariantId)
          ? dto.masterVariantId
          : variants[0].id;
      const canonicalName = (dto.canonicalName?.trim() || variants[0].product.name).trim();

      const group = await tx.productEquivalenceGroup.create({
        data: {
          altCode,
          canonicalName,
          masterVariantId: masterId,
          unifiedSalePrice:
            dto.unifiedSalePrice !== undefined && dto.unifiedSalePrice !== null
              ? new Prisma.Decimal(dto.unifiedSalePrice)
              : null,
          allocationStrategy: dto.allocationStrategy === 'PRIORITY_THEN_FIFO' ? 'PRIORITY_THEN_FIFO' : 'FIFO',
          status: 'ACTIVE',
          note: dto.note?.trim() || null,
          createdById: ctx.userId ?? null,
        },
      });

      await tx.variant.updateMany({
        where: { id: { in: uniqueVariantIds } },
        data: { equivalenceGroupId: group.id },
      });

      await this.syncAutoChannelMappings(tx, group.id);

      await this.audit.log(
        ctx,
        'EQUIVALENCE_CREATE',
        'ProductEquivalenceGroup',
        group.id,
        undefined,
        { altCode, canonicalName, variantIds: uniqueVariantIds },
        tx,
      );

      return { id: group.id, altCode: group.altCode };
    }).then((res) => this.getGroupDetail(res.id));
  }

  async updateGroup(
    ctx: AuditContext,
    groupId: string,
    dto: {
      canonicalName?: string;
      masterVariantId?: string | null;
      unifiedSalePrice?: number | null;
      allocationStrategy?: string;
      note?: string | null;
    },
  ) {
    await this.prisma.$transaction(async (tx) => {
      const old = await tx.productEquivalenceGroup.findUnique({ where: { id: groupId } });
      if (!old) throw new NotFoundException('Alternatif kod grubu bulunamadı');

      const data: Prisma.ProductEquivalenceGroupUpdateInput = {};
      if (dto.canonicalName !== undefined && dto.canonicalName.trim().length >= 2) {
        data.canonicalName = dto.canonicalName.trim();
      }
      if (dto.masterVariantId !== undefined) data.masterVariantId = dto.masterVariantId || null;
      if (dto.unifiedSalePrice !== undefined) {
        data.unifiedSalePrice = dto.unifiedSalePrice !== null ? new Prisma.Decimal(dto.unifiedSalePrice) : null;
      }
      if (dto.allocationStrategy !== undefined) {
        data.allocationStrategy = dto.allocationStrategy === 'PRIORITY_THEN_FIFO' ? 'PRIORITY_THEN_FIFO' : 'FIFO';
      }
      if (dto.note !== undefined) data.note = dto.note?.trim() || null;

      const updated = await tx.productEquivalenceGroup.update({ where: { id: groupId }, data });
      await this.audit.log(ctx, 'EQUIVALENCE_UPDATE', 'ProductEquivalenceGroup', groupId, old, updated, tx);
    });
    return this.getGroupDetail(groupId);
  }

  async addMembers(ctx: AuditContext, groupId: string, variantIds: string[]) {
    const cleanIds = [...new Set(variantIds.filter(Boolean))];
    if (cleanIds.length === 0) throw new BadRequestException('Eklenecek ürün varyantı seçilmedi');

    await this.prisma.$transaction(async (tx) => {
      const group = await tx.productEquivalenceGroup.findUnique({ where: { id: groupId } });
      if (!group || group.status !== 'ACTIVE') {
        throw new NotFoundException('Aktif alternatif kod grubu bulunamadı');
      }

      const variants = await tx.variant.findMany({
        where: { id: { in: cleanIds } },
        include: { product: { select: { name: true } }, equivalenceGroup: true },
      });
      if (variants.length !== cleanIds.length) {
        throw new BadRequestException('Varyantlardan biri bulunamadı');
      }

      const conflicting = variants.filter(
        (v) => v.equivalenceGroupId && v.equivalenceGroupId !== groupId && v.equivalenceGroup?.status === 'ACTIVE',
      );
      if (conflicting.length > 0) {
        throw new ConflictException(
          `Bu ürünler başka bir aktif grupta: ${conflicting.map((c) => `${c.product.name} (${c.equivalenceGroup?.altCode})`).join(', ')}`,
        );
      }

      await tx.variant.updateMany({
        where: { id: { in: cleanIds } },
        data: { equivalenceGroupId: groupId },
      });

      await this.syncAutoChannelMappings(tx, groupId);

      await this.audit.log(
        ctx,
        'EQUIVALENCE_ADD_MEMBER',
        'ProductEquivalenceGroup',
        groupId,
        undefined,
        { altCode: group.altCode, addedVariantIds: cleanIds },
        tx,
      );
    });

    return this.getGroupDetail(groupId);
  }

  /**
   * Üyeyi gruptan çıkarır. ÖNEMLİ: Grup ve altCode ASLA silinmez ve geri dönüşüme sokulmaz.
   */
  async removeMember(ctx: AuditContext, groupId: string, variantId: string, reason?: string) {
    await this.prisma.$transaction(async (tx) => {
      const group = await tx.productEquivalenceGroup.findUnique({ where: { id: groupId } });
      if (!group) throw new NotFoundException('Alternatif kod grubu bulunamadı');

      const v = await tx.variant.findUnique({
        where: { id: variantId },
        include: { product: { select: { name: true } } },
      });
      if (!v || v.equivalenceGroupId !== groupId) {
        throw new BadRequestException('Bu ürün varyantı seçili grupta yer almıyor');
      }

      await tx.variant.update({
        where: { id: variantId },
        data: { equivalenceGroupId: null },
      });

      if (group.masterVariantId === variantId) {
        const nextMaster = await tx.variant.findFirst({
          where: { equivalenceGroupId: groupId },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        await tx.productEquivalenceGroup.update({
          where: { id: groupId },
          data: { masterVariantId: nextMaster?.id ?? null },
        });
      }

      await this.audit.log(
        ctx,
        'EQUIVALENCE_REMOVE_MEMBER',
        'ProductEquivalenceGroup',
        groupId,
        { variantId, productName: v.product.name },
        { removed: true, reason: reason?.trim() || null, groupPreserved: true },
        tx,
      );
    });

    return this.getGroupDetail(groupId);
  }

  /**
   * Alternatif kod grubunu siler; bağlı varyantların grup bağlantısını koparır (ürün ve stoklara dokunmaz).
   */
  async deleteGroup(ctx: AuditContext, groupId: string) {
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.productEquivalenceGroup.findUnique({
        where: { id: groupId },
        include: {
          variants: { select: { id: true } },
          aliases: { select: { oldCode: true } },
        },
      });
      if (!group) throw new NotFoundException('Alternatif kod grubu bulunamadı');

      const unlinkedVariantIds = group.variants.map((v) => v.id);
      if (unlinkedVariantIds.length > 0) {
        await tx.variant.updateMany({
          where: { equivalenceGroupId: groupId },
          data: { equivalenceGroupId: null },
        });
      }

      await tx.productEquivalenceGroup.delete({ where: { id: groupId } });

      await this.audit.log(
        ctx,
        'EQUIVALENCE_DELETE',
        'ProductEquivalenceGroup',
        groupId,
        {
          altCode: group.altCode,
          canonicalName: group.canonicalName,
          unlinkedVariantIds,
          aliases: group.aliases.map((a) => a.oldCode),
        },
        { deleted: true },
        tx,
      );

      return {
        ok: true,
        id: groupId,
        altCode: group.altCode,
        unlinkedCount: unlinkedVariantIds.length,
      };
    });
  }

  /**
   * İki grubu birleştirir: kaynak grubun üyeleri hedefe taşınır, kaynak altCode alias olarak hedefe yönlenir.
   */
  async mergeGroups(ctx: AuditContext, targetGroupId: string, sourceGroupId: string) {
    if (targetGroupId === sourceGroupId) {
      throw new BadRequestException('Aynı grup kendisiyle birleştirilemez');
    }

    await this.prisma.$transaction(async (tx) => {
      const [target, source] = await Promise.all([
        tx.productEquivalenceGroup.findUnique({ where: { id: targetGroupId } }),
        tx.productEquivalenceGroup.findUnique({
          where: { id: sourceGroupId },
          include: { aliases: true, variants: { select: { id: true } }, channelMappings: true },
        }),
      ]);
      if (!target || target.status !== 'ACTIVE') throw new NotFoundException('Hedef aktif grup bulunamadı');
      if (!source || source.status !== 'ACTIVE') throw new NotFoundException('Kaynak aktif grup bulunamadı');

      await tx.variant.updateMany({
        where: { equivalenceGroupId: sourceGroupId },
        data: { equivalenceGroupId: targetGroupId },
      });

      // Eski kaynak kanal haritalarından hedef grupta olmayanları taşı
      const targetMaps = await tx.equivalenceChannelMapping.findMany({ where: { groupId: targetGroupId } });
      const targetChSet = new Set(targetMaps.map((m) => m.channel));
      for (const m of source.channelMappings) {
        if (!targetChSet.has(m.channel)) {
          await tx.equivalenceChannelMapping.create({
            data: {
              groupId: targetGroupId,
              channel: m.channel,
              listingBarcode: m.listingBarcode,
              listingSku: m.listingSku,
              sourceVariantId: m.sourceVariantId,
              note: m.note,
            },
          });
        }
      }

      // Kaynak grubun kendi kodunu ve varsa alt aliaslarını hedefe yönlendir
      await tx.equivalenceCodeAlias.updateMany({
        where: { groupId: sourceGroupId },
        data: { groupId: targetGroupId },
      });
      await tx.equivalenceCodeAlias.upsert({
        where: { oldCode: source.altCode },
        update: { groupId: targetGroupId },
        create: { oldCode: source.altCode, groupId: targetGroupId },
      });

      await tx.productEquivalenceGroup.update({
        where: { id: sourceGroupId },
        data: { status: 'MERGED' },
      });

      await this.syncAutoChannelMappings(tx, targetGroupId);

      await this.audit.log(
        ctx,
        'EQUIVALENCE_MERGE',
        'ProductEquivalenceGroup',
        targetGroupId,
        { sourceGroupId, sourceAltCode: source.altCode },
        { targetAltCode: target.altCode, movedVariantCount: source.variants.length },
        tx,
      );
    });

    return this.getGroupDetail(targetGroupId);
  }

  async upsertChannelMapping(
    ctx: AuditContext,
    groupId: string,
    dto: {
      channel: SupplierChannel;
      listingBarcode?: string | null;
      listingSku?: string | null;
      sourceVariantId?: string | null;
      note?: string | null;
    },
  ) {
    await this.prisma.$transaction(async (tx) => {
      const group = await tx.productEquivalenceGroup.findUnique({ where: { id: groupId } });
      if (!group || group.status !== 'ACTIVE') {
        throw new NotFoundException('Aktif alternatif kod grubu bulunamadı');
      }

      const saved = await tx.equivalenceChannelMapping.upsert({
        where: { groupId_channel: { groupId, channel: dto.channel } },
        update: {
          listingBarcode: dto.listingBarcode?.trim() || null,
          listingSku: dto.listingSku?.trim() || null,
          sourceVariantId: dto.sourceVariantId || null,
          note: dto.note?.trim() || null,
        },
        create: {
          groupId,
          channel: dto.channel,
          listingBarcode: dto.listingBarcode?.trim() || null,
          listingSku: dto.listingSku?.trim() || null,
          sourceVariantId: dto.sourceVariantId || null,
          note: dto.note?.trim() || null,
        },
      });

      await this.audit.log(
        ctx,
        'EQUIVALENCE_CHANNEL_MAP_UPDATE',
        'ProductEquivalenceGroup',
        groupId,
        undefined,
        { altCode: group.altCode, ...saved },
        tx,
      );
    });

    return this.getGroupDetail(groupId);
  }

  /**
   * Farklı EAN/SKU veya tedarikçiden gelmiş ancak aynı marka + yüksek isim benzerliği taşıyan
   * (ve henüz aynı aktif grupta bulunmayan) potansiyel aynı ürün çiftlerini önerir.
   */
  async suggestPotentialDuplicates() {
    const variants = await this.prisma.variant.findMany({
      where: { product: { status: { not: 'ARCHIVED' } } },
      include: {
        product: { select: { id: true, name: true, model: true, brandId: true, brand: { select: { name: true } }, imageUrl: true } },
        barcodes: { orderBy: [{ isPrimary: 'desc' }] },
        equivalenceGroup: { select: { id: true, altCode: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 400,
    });

    const prepared = variants.map((v) => ({
      v,
      tokens: tokenizeProductTitle(`${v.product.name} ${v.product.model ?? ''}`),
      primaryCode: v.barcodes.find((b) => b.isPrimary)?.code ?? v.barcodes[0]?.code ?? v.sku,
    }));

    const suggestions: {
      score: number;
      reason: string;
      left: {
        variantId: string;
        productId: string;
        productName: string;
        brandName: string;
        sku: string;
        primaryBarcode: string;
        sourceChannel: string | null;
        altCode: string | null;
      };
      right: {
        variantId: string;
        productId: string;
        productName: string;
        brandName: string;
        sku: string;
        primaryBarcode: string;
        sourceChannel: string | null;
        altCode: string | null;
      };
    }[] = [];

    for (let i = 0; i < prepared.length; i++) {
      for (let j = i + 1; j < prepared.length; j++) {
        const a = prepared[i];
        const b = prepared[j];
        if (a.v.product.brandId !== b.v.product.brandId) continue;
        if (
          a.v.equivalenceGroupId &&
          a.v.equivalenceGroupId === b.v.equivalenceGroupId &&
          a.v.equivalenceGroup?.status === 'ACTIVE'
        ) {
          continue;
        }
        if (a.primaryCode === b.primaryCode) continue; // Aynı barkod zaten eşdeğer sayılır

        const unionSize = new Set([...a.tokens, ...b.tokens]).size;
        if (unionSize === 0) continue;
        let overlap = 0;
        for (const t of a.tokens) {
          if (b.tokens.has(t)) overlap += 1;
        }
        const jaccard = overlap / unionSize;
        const sameModel =
          Boolean(a.v.product.model && b.v.product.model) &&
          a.v.product.model!.trim().toLowerCase() === b.v.product.model!.trim().toLowerCase();

        if (sameModel || (overlap >= 2 && jaccard >= 0.48)) {
          const score = Math.round((sameModel ? 0.95 : jaccard) * 100);
          suggestions.push({
            score,
            reason: sameModel
              ? `Aynı Marka + Aynı Model (${a.v.product.model})`
              : `Aynı Marka (${a.v.product.brand.name}) · %${score} ad benzerliği`,
            left: {
              variantId: a.v.id,
              productId: a.v.product.id,
              productName: a.v.product.name,
              brandName: a.v.product.brand.name,
              sku: a.v.sku,
              primaryBarcode: a.primaryCode,
              sourceChannel: a.v.sourceChannel ?? null,
              altCode: a.v.equivalenceGroup?.status === 'ACTIVE' ? a.v.equivalenceGroup.altCode : null,
            },
            right: {
              variantId: b.v.id,
              productId: b.v.product.id,
              productName: b.v.product.name,
              brandName: b.v.product.brand.name,
              sku: b.v.sku,
              primaryBarcode: b.primaryCode,
              sourceChannel: b.v.sourceChannel ?? null,
              altCode: b.v.equivalenceGroup?.status === 'ACTIVE' ? b.v.equivalenceGroup.altCode : null,
            },
          });
        }
      }
    }

    return suggestions.sort((a, b) => b.score - a.score).slice(0, 30);
  }
}
