import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditContext, AuditService } from '../audit/audit.service';
import { loadCategoryPathMap } from '../catalog/category-path';
import { ListUnitsQueryDto } from './dto';
import { LabelItem } from './label-printer';

@Injectable()
export class ReceivingService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async listUnits(q: ListUnitsQueryDto) {
    const search = q.search?.trim();
    const where: Prisma.UnitWhereInput = {
      status: q.status ? q.status : { not: 'CANCELLED' },
      ...(q.purchaseBatchId && { purchaseBatchId: q.purchaseBatchId }),
      ...(q.locationId && { locationId: q.locationId }),
      ...(!q.locationId && q.warehouseId && { location: { warehouseId: q.warehouseId } }),
      ...(q.qcGrade && { qcGrade: q.qcGrade }),
      ...(q.conditionTag && { conditionTag: q.conditionTag }),
      ...(search && {
        OR: [
          { erpSerial: { contains: search, mode: 'insensitive' } },
          { barcodeCode: { contains: search, mode: 'insensitive' } },
          { originalBarcodeCode: { contains: search, mode: 'insensitive' } },
          { manufacturerSerial: { contains: search, mode: 'insensitive' } },
          { variant: { sku: { contains: search, mode: 'insensitive' } } },
          { variant: { product: { name: { contains: search, mode: 'insensitive' } } } },
          { variant: { equivalenceGroup: { altCode: { contains: search, mode: 'insensitive' } } } },
        ],
      }),
    };
    const page = q.page ?? 1;
    const [items, total] = await Promise.all([
      this.prisma.unit.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 50,
        skip: (page - 1) * 50,
        include: {
          location: { include: { warehouse: { select: { id: true, code: true, name: true, category: true } } } },
          variant: {
            include: {
              product: { select: { id: true, name: true, categoryId: true } },
              barcodes: { where: { isPrimary: true }, take: 1 },
              equivalenceGroup: { select: { id: true, altCode: true, canonicalName: true, status: true } },
            },
          },
        },
      }),
      this.prisma.unit.count({ where }),
    ]);

    const categoryPaths = await loadCategoryPathMap(this.prisma);
    return {
      items: items.map((u) => ({
        ...u,
        altCode: u.variant.equivalenceGroup?.status === 'ACTIVE' ? u.variant.equivalenceGroup.altCode : null,
        originalBarcodeCode: u.originalBarcodeCode ?? u.barcodeCode,
        sourceChannel: u.variant.sourceChannel ?? null,
        categoryPath: categoryPaths.get(u.variant.product.categoryId) ?? [],
      })),
      total,
      page,
      pageSize: 50,
    };
  }

  async getLabelPayloads(unitIds: string[]): Promise<LabelItem[]> {
    const units = await this.prisma.unit.findMany({
      where: { id: { in: unitIds } },
      include: {
        variant: {
          include: {
            product: { select: { name: true, model: true, brand: { select: { name: true } } } },
            barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
            equivalenceGroup: { select: { altCode: true, status: true } },
          },
        },
      },
      orderBy: { erpSerial: 'asc' },
    });
    if (units.length === 0) throw new NotFoundException('Etiket basılacak cihaz bulunamadı');

    return units.map((u) => {
      const attrs = (u.variant.attributes ?? {}) as Record<string, unknown>;
      const colorRaw = attrs['Renk'] ?? attrs['Color'] ?? attrs['renk'] ?? attrs['color'];
      return {
        barcodeCode: u.originalBarcodeCode ?? u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku,
        productName: u.variant.product.name,
        brandName: u.variant.product.brand?.name ?? undefined,
        model: u.variant.product.model ?? undefined,
        color: typeof colorRaw === 'string' && colorRaw.trim() ? colorRaw.trim() : undefined,
        erpSerial: u.erpSerial.trim(),
        grade: u.qcGrade ?? undefined,
        altCode: u.variant.equivalenceGroup?.status === 'ACTIVE' ? u.variant.equivalenceGroup.altCode : undefined,
      };
    });
  }

  async getSerialSequence() {
    const rows = await this.prisma.$queryRaw<{ last_value: bigint; is_called: boolean }[]>`
      SELECT last_value, is_called FROM erp_serial_seq
    `;
    const row = rows[0];
    const nextVal = row.is_called ? Number(row.last_value) + 1 : Number(row.last_value);
    return { nextSerial: String(nextVal) };
  }

  async setSerialSequence(ctx: AuditContext, nextSerialRaw: string) {
    const clean = nextSerialRaw.trim();
    if (!/^\d{10}$/.test(clean) || Number(clean) < 1000000000) {
      throw new BadRequestException('Başlangıç ERP seri numarası 1000000000 ile 9999999999 arasında 10 haneli bir sayı olmalıdır');
    }
    const targetNum = BigInt(clean);

    const maxUnit = await this.prisma.unit.findFirst({
      orderBy: { erpSerial: 'desc' },
      select: { erpSerial: true },
    });
    if (maxUnit) {
      const currentMax = BigInt(maxUnit.erpSerial.trim());
      if (targetNum <= currentMax) {
        throw new BadRequestException(
          `Girilen seri numarası (${clean}), sistemde kayıtlı en yüksek seri numarasından (${maxUnit.erpSerial.trim()}) büyük olmalıdır`,
        );
      }
    }

    const prev = await this.getSerialSequence();
    await this.prisma.$executeRawUnsafe(`SELECT setval('erp_serial_seq', ${targetNum.toString()}, false)`);
    await this.audit.log(ctx, 'SET_SERIAL_SEQUENCE', 'Sequence', 'erp_serial_seq', prev, { nextSerial: clean });
    return { nextSerial: clean };
  }
}
