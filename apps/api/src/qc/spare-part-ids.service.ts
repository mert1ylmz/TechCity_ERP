import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';

const READ_PERMS = ['qc.read', 'qc.inspect', 'qc.manage', 'warehouse.manage', 'warehouse.handover'];
const MERGE_PERMS = ['qc.manage', 'warehouse.manage'];

const hasAny = (user: AuthUser, perms: string[]) => user.permissions.includes('user.manage') || perms.some((p) => user.permissions.includes(p));

/** Parçanın geçerli ID'si: aktif birleştirmedeki ortak ID, yoksa kendi benzersiz ID'si. */
export const effectivePartNo = (p: { partNo: string; currentPartNo: string | null }) => p.currentPartNo ?? p.partNo;

/** Ürünün EAN'ı: birincil EAN, yoksa ilk EAN. */
export function productEan(variants: Array<{ barcodes: Array<{ code: string; codeType: string; isPrimary: boolean }> }>): string | null {
  const eans = variants.flatMap((v) => v.barcodes).filter((b) => b.codeType === 'EAN');
  return (eans.find((b) => b.isPrimary) ?? eans[0])?.code ?? null;
}

@Injectable()
export class SparePartIdsService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private async names(ids: Array<string | null | undefined>) {
    const uniq = Array.from(new Set(ids.filter((x): x is string => Boolean(x))));
    if (!uniq.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({ where: { id: { in: uniq } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  /**
   * Raflardaki sarf stoğu, parçaların ait olduğu ürün altında gruplu: ürün EAN'ı, parça ID'leri,
   * raf bazında adet ve parçaların hangi ERP seri numaralı üründen çıkarıldığı.
   */
  async stockByProduct(user: AuthUser) {
    if (!hasAny(user, READ_PERMS)) throw new ForbiddenException('Sarf malzeme stoğunu görüntüleme yetkiniz yok');

    const stocks = await this.prisma.sparePartInventory.findMany({
      // Dış kasa açıları sarf değildir; eski şema versiyonlarının boş satırları listeyi kirletmesin
      where: {
        schemaPart: { partType: { not: 'CHASSIS_ANGLE' } },
        OR: [{ quantityAvailable: { gt: 0 } }, { quantityReserved: { gt: 0 } }, { schemaPart: { schema: { isActive: true } } }],
      },
      include: {
        schemaPart: {
          select: {
            id: true,
            partNo: true,
            currentPartNo: true,
            partCode: true,
            partName: true,
            sequenceOrder: true,
            schema: {
              select: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    variants: { select: { sku: true, barcodes: { select: { code: true, codeType: true, isPrimary: true } } } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const partIds = Array.from(new Set(stocks.map((s) => s.schemaPartId)));
    const [txs, memberships] = await Promise.all([
      this.prisma.sparePartTransaction.findMany({
        where: { schemaPartId: { in: partIds }, transactionType: { in: ['SALVAGE_IN', 'REPAIR_OUT'] } },
        orderBy: { createdAt: 'desc' },
        select: { schemaPartId: true, transactionType: true, sourceUnitId: true, targetUnitId: true, performedById: true, note: true, createdAt: true },
      }),
      this.prisma.partIdMergeMember.findMany({
        where: { schemaPartId: { in: partIds }, merge: { status: 'ACTIVE' } },
        include: {
          merge: {
            include: {
              members: { include: { schemaPart: { select: { partNo: true, partName: true, schema: { select: { product: { select: { name: true } } } } } } } },
            },
          },
        },
      }),
    ]);
    const unitIds = Array.from(new Set(txs.flatMap((t) => [t.sourceUnitId, t.targetUnitId]).filter((x): x is string => Boolean(x))));
    const [units, names] = await Promise.all([
      unitIds.length ? this.prisma.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, erpSerial: true } }) : [],
      this.names(txs.map((t) => t.performedById)),
    ]);
    const serial = new Map(units.map((u) => [u.id, u.erpSerial]));
    const mergeByPart = new Map(memberships.map((m) => [m.schemaPartId, m.merge]));

    type PartRow = {
      schemaPartId: string;
      partId: string;
      originalPartId: string;
      partCode: string;
      partName: string;
      sequenceOrder: number;
      totalAvailable: number;
      locations: Array<{ stockId: string; location: string; quantityAvailable: number }>;
      merge: { id: string; mergedPartNo: string; members: Array<{ partNo: string; partName: string; productName: string }> } | null;
      sources: Array<{ erpSerial: string | null; at: Date; byName: string | null; note: string | null }>;
      usedIn: Array<{ erpSerial: string | null; at: Date; byName: string | null }>;
    };
    const products = new Map<string, { productId: string; productName: string; ean: string | null; sku: string | null; parts: Map<string, PartRow> }>();

    for (const st of stocks) {
      const sp = st.schemaPart;
      const prod = sp.schema.product;
      let g = products.get(prod.id);
      if (!g) {
        g = { productId: prod.id, productName: prod.name, ean: productEan(prod.variants), sku: prod.variants[0]?.sku ?? null, parts: new Map() };
        products.set(prod.id, g);
      }
      let row = g.parts.get(sp.id);
      if (!row) {
        const merge = mergeByPart.get(sp.id);
        row = {
          schemaPartId: sp.id,
          partId: effectivePartNo(sp),
          originalPartId: sp.partNo,
          partCode: sp.partCode,
          partName: sp.partName,
          sequenceOrder: sp.sequenceOrder,
          totalAvailable: 0,
          locations: [],
          merge: merge
            ? {
                id: merge.id,
                mergedPartNo: merge.mergedPartNo,
                members: merge.members.map((m) => ({ partNo: m.schemaPart.partNo, partName: m.schemaPart.partName, productName: m.schemaPart.schema.product.name })),
              }
            : null,
          sources: txs
            .filter((t) => t.schemaPartId === sp.id && t.transactionType === 'SALVAGE_IN')
            .map((t) => ({ erpSerial: t.sourceUnitId ? (serial.get(t.sourceUnitId) ?? null) : null, at: t.createdAt, byName: names.get(t.performedById) ?? null, note: t.note })),
          usedIn: txs
            .filter((t) => t.schemaPartId === sp.id && t.transactionType === 'REPAIR_OUT')
            .map((t) => ({ erpSerial: t.targetUnitId ? (serial.get(t.targetUnitId) ?? null) : null, at: t.createdAt, byName: names.get(t.performedById) ?? null })),
        };
        g.parts.set(sp.id, row);
      }
      row.totalAvailable += st.quantityAvailable;
      row.locations.push({ stockId: st.id, location: st.warehouseLocation, quantityAvailable: st.quantityAvailable });
    }

    // Hiç parça girmemiş (0 adet, kurtarma/kullanım geçmişi olmayan) stok satırları listelenmez.
    const hasHistory = (p: PartRow) => p.totalAvailable > 0 || p.sources.length > 0 || p.usedIn.length > 0;
    return Array.from(products.values())
      .map(({ parts, ...g }) => {
        const list = Array.from(parts.values()).filter(hasHistory).sort((a, b) => a.sequenceOrder - b.sequenceOrder || a.partCode.localeCompare(b.partCode, 'tr'));
        return { ...g, partCount: list.length, totalAvailable: list.reduce((s, p) => s + p.totalAvailable, 0), parts: list };
      })
      .filter((g) => g.partCount > 0)
      .sort((a, b) => b.totalAvailable - a.totalAvailable || a.productName.localeCompare(b.productName, 'tr'));
  }

  async listMerges(user: AuthUser) {
    if (!hasAny(user, READ_PERMS)) throw new ForbiddenException('Parça ID birleştirmelerini görüntüleme yetkiniz yok');
    const merges = await this.prisma.partIdMerge.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        members: {
          include: { schemaPart: { select: { partNo: true, partCode: true, partName: true, schema: { select: { product: { select: { name: true } } } } } } },
        },
      },
    });
    const names = await this.names(merges.flatMap((m) => [m.createdById, m.splitById]));
    return merges.map((m) => ({
      id: m.id,
      mergedPartNo: m.mergedPartNo,
      status: m.status,
      note: m.note,
      createdAt: m.createdAt,
      createdByName: m.createdById ? (names.get(m.createdById) ?? null) : null,
      splitAt: m.splitAt,
      splitByName: m.splitById ? (names.get(m.splitById) ?? null) : null,
      splitReason: m.splitReason,
      members: m.members.map((x) => ({
        schemaPartId: x.schemaPartId,
        previousPartNo: x.previousPartNo,
        partNo: x.schemaPart.partNo,
        partCode: x.schemaPart.partCode,
        partName: x.schemaPart.partName,
        productName: x.schemaPart.schema.product.name,
      })),
    }));
  }

  /**
   * Birbirinin yerine kullanılabilen parçaların ID'lerini ortak yeni bir ID altında birleştirir.
   * Eski ID'ler birleştirme kaydında saklanır; eksik parça eşleştirmesi için uyumluluk grubu da kurulur.
   */
  async merge(user: AuthUser, ctx: AuditContext, dto: { partIds: string[]; note?: string }) {
    if (!hasAny(user, MERGE_PERMS)) throw new ForbiddenException('Parça ID birleştirme yetkiniz yok');
    const codes = Array.from(new Set((dto.partIds ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean)));
    if (codes.length < 2) throw new BadRequestException('Birleştirmek için en az 2 farklı parça ID girin.');

    const parts = await this.prisma.schemaPart.findMany({
      where: { OR: [{ partNo: { in: codes } }, { currentPartNo: { in: codes } }] },
      select: { id: true, partNo: true, currentPartNo: true, partName: true },
    });
    for (const code of codes) {
      const hits = parts.filter((p) => p.partNo === code || p.currentPartNo === code);
      if (hits.length === 0) throw new NotFoundException(`Parça ID bulunamadı: ${code}`);
      const merged = hits.find((p) => p.currentPartNo);
      if (merged) {
        throw new ConflictException(`${code} zaten ${merged.currentPartNo} ortak ID'si altında birleştirilmiş. Önce o birleştirmeyi ayırın.`);
      }
    }

    const seq = await this.prisma.$queryRawUnsafe<{ val: string }[]>(`SELECT nextval('part_merge_no_seq')::text AS val`);
    const mergedPartNo = `PRC-M-${String(seq?.[0]?.val ?? '1').padStart(6, '0')}`;

    return this.prisma.$transaction(async (tx) => {
      const group = await tx.partCompatibilityGroup.create({ data: { groupName: `Birleşik parça ID ${mergedPartNo}` } });
      await tx.schemaPartCompatibility.createMany({ data: parts.map((p) => ({ schemaPartId: p.id, compatibilityGroupId: group.id })) });
      const merge = await tx.partIdMerge.create({
        data: {
          mergedPartNo,
          note: dto.note?.trim() || null,
          groupId: group.id,
          createdById: user.id,
          members: { create: parts.map((p) => ({ schemaPartId: p.id, previousPartNo: p.partNo })) },
        },
      });
      await tx.schemaPart.updateMany({ where: { id: { in: parts.map((p) => p.id) } }, data: { currentPartNo: mergedPartNo } });
      await this.audit.log(ctx, 'SPARE_PART_ID_MERGE', 'PartIdMerge', merge.id, undefined, { mergedPartNo, previous: parts.map((p) => p.partNo) }, tx);
      return { ...merge, previousPartNos: parts.map((p) => p.partNo) };
    });
  }

  /** Hatalı birleştirmeyi ayırır: parçalar eski ID'lerine döner, uyumluluk grubu kaldırılır. */
  async split(user: AuthUser, ctx: AuditContext, mergeId: string, dto: { reason: string }) {
    if (!hasAny(user, MERGE_PERMS)) throw new ForbiddenException('Parça ID birleştirmesini ayırma yetkiniz yok');
    const reason = dto.reason?.trim();
    if (!reason || reason.length < 3) throw new BadRequestException('Ayırma nedenini yazın.');
    const merge = await this.prisma.partIdMerge.findUnique({ where: { id: mergeId }, include: { members: true } });
    if (!merge) throw new NotFoundException('Birleştirme kaydı bulunamadı.');
    if (merge.status !== 'ACTIVE') throw new ConflictException('Bu birleştirme zaten ayrılmış.');

    return this.prisma.$transaction(async (tx) => {
      for (const m of merge.members) {
        await tx.schemaPart.updateMany({
          where: { id: m.schemaPartId, currentPartNo: merge.mergedPartNo },
          data: { currentPartNo: null },
        });
      }
      if (merge.groupId) await tx.partCompatibilityGroup.deleteMany({ where: { id: merge.groupId } });
      const updated = await tx.partIdMerge.update({
        where: { id: merge.id },
        data: { status: 'SPLIT', splitById: user.id, splitAt: new Date(), splitReason: reason },
      });
      await this.audit.log(ctx, 'SPARE_PART_ID_SPLIT', 'PartIdMerge', merge.id, { status: 'ACTIVE' }, { status: 'SPLIT', reason }, tx);
      return updated;
    });
  }
}
