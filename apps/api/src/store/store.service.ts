import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  LocationType,
  MovementType,
  Prisma,
  QcGrade,
  StoreDiscountStatus,
  StoreTransferDirection,
  StoreTransferStatus,
  UnitStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateDiscountRequestDto,
  CreateStoreDto,
  CreateStoreLocationDto,
  CreateStoreSaleDto,
  CreateStoreTransferDto,
  DiscountReviewDecision,
  MoveStoreUnitDto,
  ReceiveStoreTransferDto,
  ReviewDiscountRequestDto,
  SetUnitStorePriceDto,
} from './dto';

export const DEFAULT_STORE_ALLOWED_GRADES = ['C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5'];

@Injectable()
export class StoreService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private resolveEffectivePrice(unit: {
    storePrice?: Prisma.Decimal | number | string | null;
    variant?: {
      salePrice?: Prisma.Decimal | number | string | null;
      listPrice?: Prisma.Decimal | number | string | null;
    } | null;
  }): number | null {
    const raw = unit.storePrice ?? unit.variant?.salePrice ?? unit.variant?.listPrice ?? null;
    if (raw === null || raw === undefined) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  private getAllowedGrades(store?: { allowedGrades?: string[] | null } | null): string[] {
    if (store?.allowedGrades && store.allowedGrades.length > 0) {
      return store.allowedGrades;
    }
    return DEFAULT_STORE_ALLOWED_GRADES;
  }

  private formatDocNumber(prefix: string, seq: number): string {
    const now = new Date();
    const ymd = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('');
    const rand = String(Math.floor(1000 + Math.random() * 9000));
    return `${prefix}-${ymd}-${String(seq).padStart(3, '0')}${rand.slice(0, 2)}`;
  }

  async ensureTransitLocation(tx: Prisma.TransactionClient) {
    const existing = await tx.location.findFirst({
      where: { type: LocationType.IN_TRANSIT, isActive: true },
      orderBy: { code: 'asc' },
    });
    if (existing) return existing;

    const transitWh = await tx.warehouse.upsert({
      where: { name: 'Yolda (Transfer)' },
      update: { code: 'YOLDA', category: 'TRANSIT', isActive: true },
      create: { code: 'YOLDA', name: 'Yolda (Transfer)', category: 'TRANSIT', isActive: true },
    });
    return tx.location.upsert({
      where: { warehouseId_code: { warehouseId: transitWh.id, code: 'YOLDA-01' } },
      update: { type: LocationType.IN_TRANSIT, isActive: true },
      create: { warehouseId: transitWh.id, code: 'YOLDA-01', type: LocationType.IN_TRANSIT, isActive: true },
    });
  }

  async listStores() {
    const stores = await this.prisma.physicalStore.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        warehouse: {
          include: {
            locations: {
              where: { isActive: true },
              orderBy: { code: 'asc' },
              include: {
                _count: {
                  select: {
                    units: { where: { status: UnitStatus.SELLABLE } },
                  },
                },
              },
            },
          },
        },
      },
    });

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const enriched = await Promise.all(
      stores.map(async (store) => {
        const locs = store.warehouse.locations;
        const shelfCount = locs
          .filter((l) => l.type === LocationType.STORE_SHELF)
          .reduce((sum, l) => sum + l._count.units, 0);
        const backroomCount = locs
          .filter((l) => l.type === LocationType.STORE_BACKROOM)
          .reduce((sum, l) => sum + l._count.units, 0);

        const [inTransitTransferCount, todaySalesAgg, pendingDiscountCount] = await Promise.all([
          this.prisma.storeTransfer.count({
            where: {
              storeId: store.id,
              status: { notIn: [StoreTransferStatus.DRAFT, StoreTransferStatus.RECEIVED, StoreTransferStatus.CANCELLED] },
            },
          }),
          this.prisma.storeSale.aggregate({
            where: { storeId: store.id, soldAt: { gte: startOfDay } },
            _count: { id: true },
            _sum: { salePrice: true },
          }),
          this.prisma.storeDiscountRequest.count({
            where: { storeId: store.id, status: StoreDiscountStatus.PENDING },
          }),
        ]);

        return {
          ...store,
          allowedGrades: this.getAllowedGrades(store),
          metrics: {
            shelfCount,
            backroomCount,
            totalStock: shelfCount + backroomCount,
            inTransitTransferCount,
            todaySalesCount: todaySalesAgg._count.id,
            todaySalesRevenue: Number(todaySalesAgg._sum.salePrice ?? 0),
            pendingDiscountCount,
          },
        };
      }),
    );

    return enriched;
  }

  async createStore(dto: CreateStoreDto, auditCtx: AuditContext) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const warehouseName = `${name} Deposu`;

    const existingStore = await this.prisma.physicalStore.findFirst({
      where: { OR: [{ code }, { name }] },
    });
    if (existingStore) {
      throw new ConflictException(`Bu mağaza kodu veya adı zaten kayıtlı (${code} / ${name}).`);
    }

    const existingWh = await this.prisma.warehouse.findFirst({
      where: { OR: [{ code }, { name: warehouseName }] },
    });
    if (existingWh) {
      throw new ConflictException(`Bu depo kodu veya adı zaten kullanımda (${code} / ${warehouseName}).`);
    }

    const prefix = code.replace(/[^A-Z0-9]/g, '') || 'MAG';

    return this.prisma.$transaction(async (tx) => {
      const warehouse = await tx.warehouse.create({
        data: {
          code,
          name: warehouseName,
          category: 'PHYSICAL_STORE',
          isActive: true,
        },
      });

      await tx.location.createMany({
        data: [
          {
            warehouseId: warehouse.id,
            code: `${prefix}-DEPO`,
            type: LocationType.STORE_BACKROOM,
            isActive: true,
          },
          {
            warehouseId: warehouse.id,
            code: `${prefix}-VITRIN`,
            type: LocationType.STORE_SHELF,
            isActive: true,
          },
        ],
      });

      const store = await tx.physicalStore.create({
        data: {
          code,
          name,
          address: dto.address?.trim() || null,
          phone: dto.phone?.trim() || null,
          warehouseId: warehouse.id,
          allowedGrades: DEFAULT_STORE_ALLOWED_GRADES,
          isActive: true,
        },
        include: {
          warehouse: {
            include: { locations: true },
          },
        },
      });

      await this.audit.log(auditCtx, 'STORE_CREATE', 'PhysicalStore', store.id, undefined, { code, name, warehouseId: warehouse.id }, tx);
      return store;
    });
  }

  async addLocation(storeId: string, dto: CreateStoreLocationDto, auditCtx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const code = dto.code.trim().toUpperCase();
    const duplicate = await this.prisma.location.findUnique({
      where: { warehouseId_code: { warehouseId: store.warehouseId, code } },
    });
    if (duplicate) {
      throw new ConflictException(`Bu mağaza deposunda ${code} kodlu raf zaten mevcut.`);
    }

    const location = await this.prisma.location.create({
      data: {
        warehouseId: store.warehouseId,
        code,
        type: dto.type as LocationType,
        capacity: dto.capacity ?? null,
        isActive: true,
      },
    });

    await this.audit.log(auditCtx, 'STORE_LOCATION_CREATE', 'Location', location.id, undefined, { storeId, code, type: dto.type });
    return location;
  }

  async getAvailableHqUnits(storeId?: string, search?: string) {
    let allowedGrades = DEFAULT_STORE_ALLOWED_GRADES;
    if (storeId) {
      const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
      if (store) allowedGrades = this.getAllowedGrades(store);
    }

    const q = search?.trim();
    const units = await this.prisma.unit.findMany({
      where: {
        status: UnitStatus.SELLABLE,
        qcGrade: { in: allowedGrades as QcGrade[] },
        location: {
          type: LocationType.SELLABLE_SHELF,
          warehouse: { category: { not: 'PHYSICAL_STORE' } },
        },
        ...(q
          ? {
              OR: [
                { erpSerial: { contains: q, mode: 'insensitive' } },
                { barcodeCode: { contains: q, mode: 'insensitive' } },
                { originalBarcodeCode: { contains: q, mode: 'insensitive' } },
                { variant: { sku: { contains: q, mode: 'insensitive' } } },
                { variant: { product: { name: { contains: q, mode: 'insensitive' } } } },
                { variant: { barcodes: { some: { code: { contains: q, mode: 'insensitive' } } } } },
              ],
            }
          : {}),
      },
      take: 50,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        erpSerial: true,
        barcodeCode: true,
        qcGrade: true,
        qcNotes: true,
        storePrice: true,
        location: {
          select: {
            id: true,
            code: true,
            warehouse: { select: { id: true, code: true, name: true } },
          },
        },
        variant: {
          select: {
            sku: true,
            salePrice: true,
            listPrice: true,
            product: { select: { id: true, name: true } },
          },
        },
      },
    });

    return units.map((u) => ({
      ...u,
      effectivePrice: this.resolveEffectivePrice(u),
    }));
  }

  async getHqStock(query: { search?: string; grade?: string }) {
    const q = query.search?.trim();
    const gradeFilter = query.grade?.trim().toUpperCase();

    const units = await this.prisma.unit.findMany({
      where: {
        status: UnitStatus.SELLABLE,
        ...(gradeFilter && Object.values(QcGrade).includes(gradeFilter as QcGrade)
          ? { qcGrade: gradeFilter as QcGrade }
          : {}),
        location: {
          type: LocationType.SELLABLE_SHELF,
          warehouse: { category: { not: 'PHYSICAL_STORE' } },
        },
        ...(q
          ? {
              OR: [
                { erpSerial: { contains: q, mode: 'insensitive' } },
                { barcodeCode: { contains: q, mode: 'insensitive' } },
                { originalBarcodeCode: { contains: q, mode: 'insensitive' } },
                { variant: { sku: { contains: q, mode: 'insensitive' } } },
                { variant: { product: { name: { contains: q, mode: 'insensitive' } } } },
                { variant: { barcodes: { some: { code: { contains: q, mode: 'insensitive' } } } } },
              ],
            }
          : {}),
      },
      take: 100,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        erpSerial: true,
        barcodeCode: true,
        originalBarcodeCode: true,
        qcGrade: true,
        qcNotes: true,
        storePrice: true,
        updatedAt: true,
        location: {
          select: {
            id: true,
            code: true,
            warehouse: { select: { id: true, code: true, name: true } },
          },
        },
        variant: {
          select: {
            sku: true,
            salePrice: true,
            listPrice: true,
            product: { select: { id: true, name: true } },
          },
        },
      },
    });

    return units.map((u) => ({
      ...u,
      effectivePrice: this.resolveEffectivePrice(u),
    }));
  }

  async stockLookup(storeId: string, qRaw?: string) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const q = qRaw?.trim();
    if (!q) {
      return { query: '', storeUnits: [], hqUnits: [], storeCount: 0, hqCount: 0 };
    }

    const searchWhere: Prisma.UnitWhereInput = {
      OR: [
        { erpSerial: { equals: q, mode: 'insensitive' } },
        { erpSerial: { contains: q, mode: 'insensitive' } },
        { barcodeCode: { equals: q, mode: 'insensitive' } },
        { barcodeCode: { contains: q, mode: 'insensitive' } },
        { originalBarcodeCode: { equals: q, mode: 'insensitive' } },
        { originalBarcodeCode: { contains: q, mode: 'insensitive' } },
        { variant: { sku: { contains: q, mode: 'insensitive' } } },
        { variant: { product: { name: { contains: q, mode: 'insensitive' } } } },
        { variant: { barcodes: { some: { code: { equals: q, mode: 'insensitive' } } } } },
        { variant: { barcodes: { some: { code: { contains: q, mode: 'insensitive' } } } } },
      ],
    };

    const unitSelect = {
      id: true,
      erpSerial: true,
      barcodeCode: true,
      originalBarcodeCode: true,
      qcGrade: true,
      qcNotes: true,
      storePrice: true,
      status: true,
      updatedAt: true,
      location: {
        select: {
          id: true,
          code: true,
          type: true,
          warehouse: { select: { id: true, code: true, name: true } },
        },
      },
      variant: {
        select: {
          id: true,
          sku: true,
          salePrice: true,
          listPrice: true,
          product: { select: { id: true, name: true } },
          barcodes: { select: { code: true }, take: 3 },
        },
      },
    } satisfies Prisma.UnitSelect;

    const [storeUnitsRaw, hqUnitsRaw] = await Promise.all([
      this.prisma.unit.findMany({
        where: {
          status: UnitStatus.SELLABLE,
          location: {
            warehouseId: store.warehouseId,
            type: { in: [LocationType.STORE_BACKROOM, LocationType.STORE_SHELF] },
          },
          ...searchWhere,
        },
        take: 50,
        orderBy: { updatedAt: 'desc' },
        select: unitSelect,
      }),
      this.prisma.unit.findMany({
        where: {
          status: UnitStatus.SELLABLE,
          location: {
            type: LocationType.SELLABLE_SHELF,
            warehouse: { category: { not: 'PHYSICAL_STORE' } },
          },
          ...searchWhere,
        },
        take: 50,
        orderBy: { updatedAt: 'desc' },
        select: unitSelect,
      }),
    ]);

    const mapItem = (u: (typeof storeUnitsRaw)[number]) => ({
      ...u,
      effectivePrice: this.resolveEffectivePrice(u),
    });

    return {
      query: q,
      storeUnits: storeUnitsRaw.map(mapItem),
      hqUnits: hqUnitsRaw.map(mapItem),
      storeCount: storeUnitsRaw.length,
      hqCount: hqUnitsRaw.length,
    };
  }

  async listHqReturnLocations() {
    return this.prisma.location.findMany({
      where: {
        isActive: true,
        type: LocationType.SELLABLE_SHELF,
        warehouse: { isActive: true, category: { not: 'PHYSICAL_STORE' } },
      },
      orderBy: [{ warehouse: { name: 'asc' } }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        type: true,
        warehouse: { select: { id: true, code: true, name: true } },
      },
    });
  }

  async getInventory(storeId: string, query: { locationType?: string; search?: string }) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const locType =
      query.locationType === LocationType.STORE_BACKROOM || query.locationType === LocationType.STORE_SHELF
        ? (query.locationType as LocationType)
        : undefined;
    const q = query.search?.trim();

    const units = await this.prisma.unit.findMany({
      where: {
        status: UnitStatus.SELLABLE,
        location: {
          warehouseId: store.warehouseId,
          ...(locType ? { type: locType } : { type: { in: [LocationType.STORE_BACKROOM, LocationType.STORE_SHELF] } }),
        },
        ...(q
          ? {
              OR: [
                { erpSerial: { contains: q, mode: 'insensitive' } },
                { barcodeCode: { contains: q, mode: 'insensitive' } },
                { originalBarcodeCode: { contains: q, mode: 'insensitive' } },
                { manufacturerSerial: { contains: q, mode: 'insensitive' } },
                { variant: { sku: { contains: q, mode: 'insensitive' } } },
                { variant: { product: { name: { contains: q, mode: 'insensitive' } } } },
                { variant: { barcodes: { some: { code: { contains: q, mode: 'insensitive' } } } } },
              ],
            }
          : {}),
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        erpSerial: true,
        barcodeCode: true,
        manufacturerSerial: true,
        qcGrade: true,
        qcNotes: true,
        conditionTag: true,
        storePrice: true,
        updatedAt: true,
        location: {
          select: { id: true, code: true, type: true },
        },
        variant: {
          select: {
            id: true,
            sku: true,
            salePrice: true,
            listPrice: true,
            product: { select: { id: true, name: true } },
          },
        },
      },
    });

    return units.map((u) => ({
      ...u,
      effectivePrice: this.resolveEffectivePrice(u),
    }));
  }

  async moveUnit(storeId: string, dto: MoveStoreUnitDto, auditCtx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    if (!dto.unitId && !dto.erpSerial?.trim()) {
      throw new BadRequestException('Taşınacak cihaz için unitId veya erpSerial zorunludur.');
    }

    const unit = await this.prisma.unit.findFirst({
      where: dto.unitId ? { id: dto.unitId } : { erpSerial: dto.erpSerial!.trim() },
      include: { location: true },
    });
    if (!unit) throw new NotFoundException('Belirtilen cihaz bulunamadı.');
    if (unit.status !== UnitStatus.SELLABLE || unit.location?.warehouseId !== store.warehouseId) {
      throw new BadRequestException(`Cihaz (${unit.erpSerial}) bu mağaza deposunda satılabilir durumda değil.`);
    }

    const targetLoc = await this.prisma.location.findUnique({ where: { id: dto.targetLocationId } });
    if (
      !targetLoc ||
      targetLoc.warehouseId !== store.warehouseId ||
      (targetLoc.type !== LocationType.STORE_BACKROOM && targetLoc.type !== LocationType.STORE_SHELF)
    ) {
      throw new BadRequestException('Hedef raf bu mağazaya ait geçerli bir mağaza rafı olmalıdır.');
    }

    if (unit.locationId === targetLoc.id) {
      throw new BadRequestException(`Cihaz (${unit.erpSerial}) zaten ${targetLoc.code} konumunda.`);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.unit.update({
        where: { id: unit.id },
        data: { locationId: targetLoc.id },
        include: { location: true },
      });

      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: MovementType.TRANSFER,
          fromLocationId: unit.locationId,
          toLocationId: targetLoc.id,
          userId: auditCtx.userId,
          refType: 'STORE_MOVE',
          refId: store.id,
          note: dto.note?.trim() || `Mağaza içi transfer: ${unit.location?.code ?? '-'} → ${targetLoc.code}`,
        },
      });

      await this.audit.log(
        auditCtx,
        'STORE_UNIT_MOVE',
        'Unit',
        unit.id,
        { locationId: unit.locationId, locationCode: unit.location?.code },
        { locationId: targetLoc.id, locationCode: targetLoc.code },
        tx,
      );

      return updated;
    });
  }

  async listTransfers(storeId: string) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    return this.prisma.storeTransfer.findMany({
      where: { storeId: store.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        items: {
          include: {
            unit: {
              select: {
                id: true,
                erpSerial: true,
                barcodeCode: true,
                qcGrade: true,
                qcNotes: true,
                status: true,
                variant: {
                  select: {
                    sku: true,
                    product: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
  }

  async createTransfer(storeId: string, dto: CreateStoreTransferDto, auditCtx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const serials = Array.from(new Set(dto.erpSerials.map((s) => s.trim()).filter(Boolean)));
    if (serials.length === 0) {
      throw new BadRequestException('En az bir geçerli ERP seri numarası girilmelidir.');
    }

    const units = await this.prisma.unit.findMany({
      where: { erpSerial: { in: serials } },
      include: { location: { include: { warehouse: true } } },
    });

    const unitMap = new Map(units.map((u) => [u.erpSerial, u]));
    const missing = serials.filter((s) => !unitMap.has(s));
    if (missing.length > 0) {
      throw new NotFoundException(`ERP'de bulunamayan seri numaraları: ${missing.join(', ')}`);
    }

    const allowedGrades = this.getAllowedGrades(store);

    for (const unit of units) {
      if (unit.status !== UnitStatus.SELLABLE) {
        throw new BadRequestException(`Cihaz (${unit.erpSerial}) satılabilir (SELLABLE) durumda değil (mevcut: ${unit.status}).`);
      }
      if (dto.direction === StoreTransferDirection.HQ_TO_STORE) {
        if (unit.location?.type !== LocationType.SELLABLE_SHELF || unit.location.warehouse?.category === 'PHYSICAL_STORE') {
          throw new BadRequestException(
            `Cihaz (${unit.erpSerial}) TechCity ana depo satılabilir rafında (SELLABLE_SHELF) bulunmuyor.`,
          );
        }
        if (!unit.qcGrade || !allowedGrades.includes(unit.qcGrade)) {
          throw new BadRequestException(
            `Cihaz (${unit.erpSerial}) kalite derecesi (${unit.qcGrade ?? 'Belirsiz'}) fiziksel mağazaya sevk için uygun değil. İzin verilen dereceler: ${allowedGrades.join(', ')}.`,
          );
        }
      } else {
        if (unit.location?.warehouseId !== store.warehouseId) {
          throw new BadRequestException(`Cihaz (${unit.erpSerial}) bu mağazanın deposunda bulunmuyor.`);
        }
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const transitLoc = await this.ensureTransitLocation(tx);
      const countToday = await tx.storeTransfer.count();
      const transferNo = this.formatDocNumber('TRF', countToday + 1);
      const now = new Date();

      const transfer = await tx.storeTransfer.create({
        data: {
          transferNo,
          storeId: store.id,
          direction: dto.direction,
          status: StoreTransferStatus.DISPATCHED,
          note: dto.note?.trim() || null,
          dispatchedById: auditCtx.userId ?? null,
          dispatchedAt: now,
          items: {
            create: units.map((u) => ({
              unitId: u.id,
              fromLocationId: u.locationId,
            })),
          },
        },
        include: {
          items: {
            include: {
              unit: { select: { id: true, erpSerial: true, qcGrade: true, qcNotes: true } },
            },
          },
        },
      });

      for (const u of units) {
        await tx.unit.update({
          where: { id: u.id },
          data: { locationId: transitLoc.id },
        });
        await tx.stockMovement.create({
          data: {
            unitId: u.id,
            type: MovementType.TRANSFER,
            fromLocationId: u.locationId,
            toLocationId: transitLoc.id,
            userId: auditCtx.userId,
            refType: 'STORE_TRANSFER',
            refId: transfer.id,
            note: `${transferNo} (${dto.direction}) sevkiyata çıkarıldı`,
          },
        });
      }

      await this.audit.log(
        auditCtx,
        'STORE_TRANSFER_CREATE',
        'StoreTransfer',
        transfer.id,
        undefined,
        { transferNo, storeId: store.id, direction: dto.direction, count: units.length },
        tx,
      );

      return transfer;
    });
  }

  async receiveTransfer(transferId: string, dto: ReceiveStoreTransferDto, auditCtx: AuditContext) {
    const transfer = await this.prisma.storeTransfer.findUnique({
      where: { id: transferId },
      include: {
        store: true,
        items: {
          include: {
            unit: true,
          },
        },
      },
    });
    if (!transfer) throw new NotFoundException(`Sevkiyat bulunamadı: ${transferId}`);

    if (
      transfer.status !== StoreTransferStatus.DISPATCHED &&
      transfer.status !== StoreTransferStatus.PARTIALLY_RECEIVED
    ) {
      throw new BadRequestException(`Bu sevkiyat (${transfer.transferNo}) teslim alınabilir durumda değil (${transfer.status}).`);
    }

    const targetLoc = await this.prisma.location.findUnique({
      where: { id: dto.targetLocationId },
      include: { warehouse: true },
    });
    if (!targetLoc || !targetLoc.isActive) {
      throw new BadRequestException('Geçerli bir hedef raf seçilmelidir.');
    }

    if (transfer.direction === StoreTransferDirection.HQ_TO_STORE) {
      if (
        targetLoc.warehouseId !== transfer.store.warehouseId ||
        (targetLoc.type !== LocationType.STORE_BACKROOM && targetLoc.type !== LocationType.STORE_SHELF)
      ) {
        throw new BadRequestException('Mağazaya gelen sevkiyat yalnızca mağazanın Arka Depo veya Vitrin rafına alınabilir.');
      }
    } else {
      if (targetLoc.type !== LocationType.SELLABLE_SHELF || targetLoc.warehouse.category === 'PHYSICAL_STORE') {
        throw new BadRequestException('Merkeze iade sevkiyatı TechCity ana depo satılabilir rafına (SELLABLE_SHELF) alınmalıdır.');
      }
    }

    const unreceivedItems = transfer.items.filter((i) => !i.receivedAt);
    if (unreceivedItems.length === 0) {
      throw new BadRequestException('Bu sevkiyattaki tüm ürünler zaten teslim alınmış.');
    }

    let itemsToReceive = unreceivedItems;
    if (dto.erpSerials && dto.erpSerials.length > 0) {
      const wanted = new Set(dto.erpSerials.map((s) => s.trim()).filter(Boolean));
      itemsToReceive = unreceivedItems.filter((i) => wanted.has(i.unit.erpSerial));
      if (itemsToReceive.length === 0) {
        throw new BadRequestException('Seçilen seri numaraları arasında teslim bekleyen kalem bulunamadı.');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      for (const item of itemsToReceive) {
        await tx.storeTransferItem.update({
          where: { id: item.id },
          data: {
            receivedAt: now,
            receivedById: auditCtx.userId ?? null,
            toLocationId: targetLoc.id,
          },
        });

        await tx.unit.update({
          where: { id: item.unitId },
          data: { locationId: targetLoc.id },
        });

        await tx.stockMovement.create({
          data: {
            unitId: item.unitId,
            type: MovementType.TRANSFER,
            fromLocationId: item.unit.locationId,
            toLocationId: targetLoc.id,
            userId: auditCtx.userId,
            refType: 'STORE_TRANSFER_RECEIVE',
            refId: transfer.id,
            note: dto.note?.trim() || `${transfer.transferNo} teslim alındı → ${targetLoc.code}`,
          },
        });
      }

      const remaining = unreceivedItems.length - itemsToReceive.length;
      const nextStatus = remaining === 0 ? StoreTransferStatus.RECEIVED : StoreTransferStatus.PARTIALLY_RECEIVED;

      const updated = await tx.storeTransfer.update({
        where: { id: transfer.id },
        data: {
          status: nextStatus,
          ...(nextStatus === StoreTransferStatus.RECEIVED
            ? { receivedAt: now, receivedById: auditCtx.userId ?? null }
            : {}),
        },
        include: { items: true },
      });

      await this.audit.log(
        auditCtx,
        'STORE_TRANSFER_RECEIVE',
        'StoreTransfer',
        transfer.id,
        { status: transfer.status },
        { status: nextStatus, receivedCount: itemsToReceive.length, targetLocationId: targetLoc.id },
        tx,
      );

      return updated;
    });
  }

  async cancelTransfer(transferId: string, auditCtx: AuditContext) {
    const transfer = await this.prisma.storeTransfer.findUnique({
      where: { id: transferId },
      include: {
        items: { include: { unit: true } },
      },
    });
    if (!transfer) throw new NotFoundException(`Sevkiyat bulunamadı: ${transferId}`);

    if (transfer.status !== StoreTransferStatus.DISPATCHED || transfer.items.some((i) => i.receivedAt)) {
      throw new BadRequestException('Yalnızca hiç teslim alınmamış (DISPATCHED) sevkiyatlar iptal edilebilir.');
    }

    return this.prisma.$transaction(async (tx) => {
      for (const item of transfer.items) {
        if (item.fromLocationId) {
          await tx.unit.update({
            where: { id: item.unitId },
            data: { locationId: item.fromLocationId },
          });
          await tx.stockMovement.create({
            data: {
              unitId: item.unitId,
              type: MovementType.TRANSFER,
              fromLocationId: item.unit.locationId,
              toLocationId: item.fromLocationId,
              userId: auditCtx.userId,
              refType: 'STORE_TRANSFER_CANCEL',
              refId: transfer.id,
              note: `${transfer.transferNo} iptal edildi, cihaz önceki rafına döndü`,
            },
          });
        }
      }

      const updated = await tx.storeTransfer.update({
        where: { id: transfer.id },
        data: { status: StoreTransferStatus.CANCELLED },
      });

      await this.audit.log(
        auditCtx,
        'STORE_TRANSFER_CANCEL',
        'StoreTransfer',
        transfer.id,
        { status: transfer.status },
        { status: StoreTransferStatus.CANCELLED },
        tx,
      );

      return updated;
    });
  }

  async setUnitPrice(storeId: string, unitId: string, dto: SetUnitStorePriceDto, auditCtx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const unit = await this.prisma.unit.findUnique({
      where: { id: unitId },
      include: { location: true },
    });
    if (!unit) throw new NotFoundException(`Cihaz bulunamadı: ${unitId}`);

    const updated = await this.prisma.unit.update({
      where: { id: unit.id },
      data: { storePrice: new Prisma.Decimal(dto.storePrice) },
      select: { id: true, erpSerial: true, storePrice: true },
    });

    await this.audit.log(
      auditCtx,
      'STORE_UNIT_PRICE_SET',
      'Unit',
      unit.id,
      { storePrice: unit.storePrice != null ? Number(unit.storePrice) : null },
      { storeId, storePrice: dto.storePrice, note: dto.note },
    );

    return updated;
  }

  async listDiscountRequests(storeId: string, status?: string) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const statusFilter =
      status && Object.values(StoreDiscountStatus).includes(status as StoreDiscountStatus)
        ? (status as StoreDiscountStatus)
        : undefined;

    return this.prisma.storeDiscountRequest.findMany({
      where: {
        storeId: store.id,
        ...(statusFilter ? { status: statusFilter } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        unit: {
          select: {
            id: true,
            erpSerial: true,
            qcGrade: true,
            qcNotes: true,
            storePrice: true,
            variant: {
              select: {
                sku: true,
                salePrice: true,
                listPrice: true,
                product: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
  }

  async createDiscountRequest(storeId: string, dto: CreateDiscountRequestDto, auditCtx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    if (!dto.unitId && !dto.erpSerial?.trim()) {
      throw new BadRequestException('İndirim talebi için unitId veya erpSerial zorunludur.');
    }

    const unit = await this.prisma.unit.findFirst({
      where: dto.unitId ? { id: dto.unitId } : { erpSerial: dto.erpSerial!.trim() },
      include: {
        location: true,
        variant: { select: { salePrice: true, listPrice: true } },
      },
    });
    if (!unit) throw new NotFoundException('İndirim talep edilen cihaz bulunamadı.');

    if (unit.status !== UnitStatus.SELLABLE || unit.location?.warehouseId !== store.warehouseId) {
      throw new BadRequestException(`Cihaz (${unit.erpSerial}) bu mağazada satılabilir durumda değil.`);
    }

    const existingPending = await this.prisma.storeDiscountRequest.findFirst({
      where: { storeId: store.id, unitId: unit.id, status: StoreDiscountStatus.PENDING },
    });
    if (existingPending) {
      throw new ConflictException(`Bu cihaz (${unit.erpSerial}) için zaten onay bekleyen bir indirim talebi (${existingPending.requestNo}) mevcut.`);
    }

    const currentPrice = this.resolveEffectivePrice(unit) ?? 0;
    if (currentPrice > 0 && dto.requestedPrice >= currentPrice) {
      throw new BadRequestException(
        `Talep edilen indirimli fiyat (${dto.requestedPrice} ₺) mevcut satış fiyatından (${currentPrice} ₺) düşük olmalıdır.`,
      );
    }

    const countReqs = await this.prisma.storeDiscountRequest.count();
    const requestNo = this.formatDocNumber('IND', countReqs + 1);

    const req = await this.prisma.storeDiscountRequest.create({
      data: {
        requestNo,
        storeId: store.id,
        unitId: unit.id,
        currentPrice: new Prisma.Decimal(currentPrice),
        requestedPrice: new Prisma.Decimal(dto.requestedPrice),
        reason: dto.reason.trim(),
        status: StoreDiscountStatus.PENDING,
        requestedById: auditCtx.userId ?? null,
      },
      include: {
        unit: {
          select: {
            id: true,
            erpSerial: true,
            qcGrade: true,
            qcNotes: true,
            variant: { select: { sku: true, product: { select: { id: true, name: true } } } },
          },
        },
      },
    });

    await this.audit.log(
      auditCtx,
      'STORE_DISCOUNT_REQUEST_CREATE',
      'StoreDiscountRequest',
      req.id,
      undefined,
      { requestNo, storeId: store.id, unitId: unit.id, currentPrice, requestedPrice: dto.requestedPrice },
    );

    return req;
  }

  async reviewDiscountRequest(requestId: string, dto: ReviewDiscountRequestDto, auditCtx: AuditContext) {
    const req = await this.prisma.storeDiscountRequest.findUnique({
      where: { id: requestId },
      include: { unit: true },
    });
    if (!req) throw new NotFoundException(`İndirim talebi bulunamadı: ${requestId}`);

    if (req.status !== StoreDiscountStatus.PENDING) {
      throw new BadRequestException(`Bu indirim talebi (${req.requestNo}) zaten sonuçlandırılmış (${req.status}).`);
    }

    if (dto.decision === DiscountReviewDecision.COUNTER && (dto.approvedPrice == null || dto.approvedPrice < 0)) {
      throw new BadRequestException('Karşı fiyat belirlemek için geçerli bir onaylı fiyat (₺) girmelisiniz.');
    }

    const now = new Date();
    const nextStatus =
      dto.decision === DiscountReviewDecision.APPROVE
        ? StoreDiscountStatus.APPROVED
        : dto.decision === DiscountReviewDecision.COUNTER
          ? StoreDiscountStatus.COUNTER_APPROVED
          : StoreDiscountStatus.REJECTED;

    const finalPrice =
      dto.decision === DiscountReviewDecision.APPROVE
        ? Number(req.requestedPrice)
        : dto.decision === DiscountReviewDecision.COUNTER
          ? Number(dto.approvedPrice)
          : null;

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.storeDiscountRequest.update({
        where: { id: req.id },
        data: {
          status: nextStatus,
          approvedPrice: finalPrice != null ? new Prisma.Decimal(finalPrice) : null,
          reviewNote: dto.reviewNote?.trim() || null,
          reviewedById: auditCtx.userId ?? null,
          reviewedAt: now,
        },
      });

      if (finalPrice != null) {
        await tx.unit.update({
          where: { id: req.unitId },
          data: { storePrice: new Prisma.Decimal(finalPrice) },
        });
      }

      await this.audit.log(
        auditCtx,
        'STORE_DISCOUNT_REQUEST_REVIEW',
        'StoreDiscountRequest',
        req.id,
        { status: req.status },
        { status: nextStatus, approvedPrice: finalPrice, reviewNote: dto.reviewNote },
        tx,
      );

      return updated;
    });
  }

  async listSales(storeId: string) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    return this.prisma.storeSale.findMany({
      where: { storeId: store.id },
      orderBy: { soldAt: 'desc' },
      take: 100,
      include: {
        unit: {
          select: {
            id: true,
            erpSerial: true,
            barcodeCode: true,
            qcGrade: true,
            qcNotes: true,
            variant: {
              select: {
                sku: true,
                product: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
  }

  async createSale(storeId: string, dto: CreateStoreSaleDto, user: AuthUser, auditCtx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);

    const serial = dto.erpSerial.trim();
    const unit = await this.prisma.unit.findUnique({
      where: { erpSerial: serial },
      include: {
        location: true,
        variant: { select: { salePrice: true, listPrice: true } },
      },
    });
    if (!unit) throw new NotFoundException(`ERP seri numarası bulunamadı: ${serial}`);

    if (unit.status !== UnitStatus.SELLABLE || unit.location?.warehouseId !== store.warehouseId) {
      throw new BadRequestException(
        `Cihaz (${serial}) bu mağazanın deposunda satılabilir (SELLABLE) durumda değil (mevcut durum: ${unit.status}).`,
      );
    }

    const effectivePrice = this.resolveEffectivePrice(unit);
    const canOverridePrice = user.permissions.includes('store.discount_approve');
    let finalSalePrice: number;

    if (!canOverridePrice) {
      if (effectivePrice === null) {
        throw new BadRequestException(
          'Bu ürün için onaylı satış fiyatı tanımlı değil. Satın alma veya yetkili tarafından fiyat onayı gereklidir.',
        );
      }
      if (dto.salePrice != null && Math.abs(dto.salePrice - effectivePrice) > 0.01) {
        throw new BadRequestException(
          `Mağaza personeli ürün fiyatını değiştiremez (Onaylı fiyat: ${effectivePrice} ₺). İndirim için indirim talebi oluşturun.`,
        );
      }
      finalSalePrice = effectivePrice;
    } else {
      const candidate = dto.salePrice ?? effectivePrice;
      if (candidate === null || !Number.isFinite(candidate) || candidate < 0) {
        throw new BadRequestException('Geçerli bir satış fiyatı (₺) belirtilmelidir.');
      }
      finalSalePrice = candidate;
    }

    return this.prisma.$transaction(async (tx) => {
      const countSales = await tx.storeSale.count();
      const saleNo = this.formatDocNumber('SAT', countSales + 1);

      const sale = await tx.storeSale.create({
        data: {
          saleNo,
          storeId: store.id,
          unitId: unit.id,
          salePrice: new Prisma.Decimal(finalSalePrice),
          paymentMethod: dto.paymentMethod,
          customerName: dto.customerName?.trim() || null,
          customerPhone: dto.customerPhone?.trim() || null,
          note: dto.note?.trim() || null,
          soldById: auditCtx.userId ?? null,
        },
        include: {
          unit: {
            select: {
              id: true,
              erpSerial: true,
              qcGrade: true,
              qcNotes: true,
              variant: { select: { sku: true, product: { select: { id: true, name: true } } } },
            },
          },
        },
      });

      await tx.unit.update({
        where: { id: unit.id },
        data: { status: UnitStatus.SOLD },
      });

      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: MovementType.SALE_OUT,
          fromLocationId: unit.locationId,
          toLocationId: null,
          userId: auditCtx.userId,
          refType: 'STORE_SALE',
          refId: sale.id,
          note: `Mağaza satışı ${saleNo} (${dto.paymentMethod})`,
        },
      });

      await this.audit.log(
        auditCtx,
        'STORE_SALE_CREATE',
        'StoreSale',
        sale.id,
        { status: unit.status },
        { saleNo, unitId: unit.id, erpSerial: serial, salePrice: finalSalePrice, paymentMethod: dto.paymentMethod },
        tx,
      );

      return sale;
    });
  }
}
