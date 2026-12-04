import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { LocationType, Prisma, QcGrade, ServiceTicketStatus, StoreStockCountStatus, StoreStockRequestStatus, StoreTransferDirection, UnitStatus } from '@prisma/client';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { countReminderPhase } from './count-phase';
import { groupUnitsByEan } from './ean-grouping';
import {
  CreateStockRequestDto,
  CreateStoreCountDto,
  CreateStoreServiceTicketDto,
  RespondStockRequestDto,
  ScanStoreCountDto,
} from './operations.dto';
import { DEFAULT_STORE_ALLOWED_GRADES } from './store.service';
import { originPerm } from './store-transfer-flow.service';
import { fetchUserNames, hasPerm, storeDocNo } from './store-utils';

const STORE_STOCK_LOCATION_TYPES = [LocationType.STORE_BACKROOM, LocationType.STORE_SHELF];
const EAN_STOCK_UNIT_LIMIT = 5000;
const STOCK_GRADES = ['A', 'B', 'C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5', 'E', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6'];

@Injectable()
export class StoreOperationsService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private async getStore(storeId: string) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException(`Fiziksel mağaza bulunamadı: ${storeId}`);
    return store;
  }

  private docNo(prefix: string, seq: number) {
    return storeDocNo(prefix, seq);
  }

  private userNames(ids: Array<string | null | undefined>) {
    return fetchUserNames(this.prisma, ids);
  }

  private storeStockWhere(warehouseId: string): Prisma.UnitWhereInput {
    return { status: UnitStatus.SELLABLE, location: { warehouseId, type: { in: STORE_STOCK_LOCATION_TYPES } } };
  }

  /** TechCity deposu satılabilir stoğu; allowedGrades verilirse yalnızca mağazaya sevk edilebilir dereceler. */
  private hqStockWhere(allowedGrades?: string[]): Prisma.UnitWhereInput {
    return {
      status: UnitStatus.SELLABLE,
      location: { type: LocationType.SELLABLE_SHELF, warehouse: { category: { not: 'PHYSICAL_STORE' } } },
      ...(allowedGrades ? { qcGrade: { in: allowedGrades as QcGrade[] } } : {}),
    };
  }

  private storeGrades(store: { allowedGrades: string[] }) {
    return store.allowedGrades?.length ? store.allowedGrades : DEFAULT_STORE_ALLOWED_GRADES;
  }

  // ───────── EAN gruplu stok (mağaza + TechCity deposu) ─────────

  async getEanStock(storeId: string, query: { side?: string; search?: string; grade?: string; storeEligible?: boolean }) {
    const store = await this.getStore(storeId);
    const side = query.side === 'STORE' || query.side === 'HQ' ? query.side : 'BOTH';
    const q = query.search?.trim();
    const grade = query.grade?.trim().toUpperCase();

    const filter: Prisma.UnitWhereInput = {
      ...(grade && STOCK_GRADES.includes(grade) ? { qcGrade: grade as Prisma.UnitWhereInput['qcGrade'] } : {}),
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
    };
    const select = {
      id: true,
      erpSerial: true,
      barcodeCode: true,
      originalBarcodeCode: true,
      qcGrade: true,
      qcNotes: true,
      storePrice: true,
      location: { select: { code: true, warehouse: { select: { name: true } } } },
      variant: {
        select: {
          id: true,
          sku: true,
          salePrice: true,
          listPrice: true,
          product: { select: { name: true } },
          barcodes: { select: { code: true, codeType: true, isPrimary: true } },
        },
      },
    } satisfies Prisma.UnitSelect;

    const load = async (where: Prisma.UnitWhereInput) => {
      const units = await this.prisma.unit.findMany({
        where: { ...where, ...filter },
        select,
        orderBy: { erpSerial: 'asc' },
        take: EAN_STOCK_UNIT_LIMIT + 1,
      });
      const truncated = units.length > EAN_STOCK_UNIT_LIMIT;
      const kept = truncated ? units.slice(0, EAN_STOCK_UNIT_LIMIT) : units;
      return { unitCount: kept.length, truncated, groups: groupUnitsByEan(kept) };
    };

    const [storeSide, hqSide] = await Promise.all([
      side === 'HQ' ? null : load(this.storeStockWhere(store.warehouseId)),
      side === 'STORE' ? null : load(this.hqStockWhere(query.storeEligible ? this.storeGrades(store) : undefined)),
    ]);
    return { store: storeSide, hq: hqSide };
  }

  // ───────── Servis kaydı ─────────

  async createServiceTicket(storeId: string, dto: CreateStoreServiceTicketDto, user: AuthUser, auditCtx: AuditContext) {
    const store = await this.getStore(storeId);
    if (!dto.unitId && !dto.erpSerial?.trim()) {
      throw new BadRequestException('Servis kaydı için unitId veya erpSerial zorunludur.');
    }
    const unit = await this.prisma.unit.findFirst({
      where: dto.unitId ? { id: dto.unitId } : { erpSerial: { equals: dto.erpSerial!.trim(), mode: 'insensitive' } },
      include: { location: true, variant: { select: { product: { select: { brand: { select: { name: true } } } } } } },
    });
    if (!unit) throw new NotFoundException('Cihaz bulunamadı.');
    if (unit.location?.warehouseId !== store.warehouseId) {
      throw new BadRequestException(`Cihaz (${unit.erpSerial}) bu mağazanın stoğunda değil.`);
    }
    const open = await this.prisma.serviceTicket.findFirst({
      where: { unitId: unit.id, status: { notIn: [ServiceTicketStatus.RESOLVED, ServiceTicketStatus.SCRAP] } },
      select: { ticketNo: true },
    });
    if (open) throw new ConflictException(`Bu cihaz için açık bir servis kaydı var (${open.ticketNo ?? 'numarasız'}).`);

    // Ürün markasına ait aktif yetkili servis otomatik eşleştirilir.
    const brandName = unit.variant?.product?.brand?.name?.trim();
    const vendor = brandName
      ? await this.prisma.authorizedVendor.findFirst({ where: { brand: { equals: brandName, mode: 'insensitive' }, isActive: true } })
      : null;

    return this.prisma.$transaction(async (tx) => {
      const res = await tx.$queryRawUnsafe<{ val: string }[]>(`SELECT nextval('service_ticket_seq')::text AS val`);
      const ticketNo = `SRV-${new Date().getFullYear()}-${String(res?.[0]?.val ?? '1').padStart(6, '0')}`;
      const ticket = await tx.serviceTicket.create({
        data: {
          unitId: unit.id,
          ticketNo,
          type: vendor ? 'EXTERNAL' : 'INTERNAL',
          status: 'OPEN',
          issueDescription: dto.issueDescription.trim(),
          createdById: user.id,
          sourceStoreId: store.id,
          vendorId: vendor?.id ?? null,
          externalVendor: vendor?.name ?? null,
        },
      });
      await this.audit.log(auditCtx, 'STORE_SERVICE_TICKET_CREATE', 'ServiceTicket', ticket.id, undefined, { ticketNo, storeId: store.id, unitId: unit.id, vendorId: vendor?.id ?? null }, tx);
      return ticket;
    });
  }

  async listServiceTickets(storeId: string) {
    await this.getStore(storeId);
    const tickets = await this.prisma.serviceTicket.findMany({
      where: { sourceStoreId: storeId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        vendor: { select: { id: true, name: true, brand: true, contactName: true, phone: true, city: true } },
        unit: {
          select: {
            id: true,
            erpSerial: true,
            qcGrade: true,
            status: true,
            variant: { select: { sku: true, product: { select: { name: true, brand: { select: { name: true } } } } } },
          },
        },
        dispatchItems: {
          orderBy: { createdAt: 'desc' },
          include: {
            dispatch: {
              select: {
                dispatchNo: true,
                status: true,
                createdAt: true,
                internalHandoverAt: true,
                deliveredAt: true,
                deliveredToPerson: true,
                carrierId: true,
                vendor: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    // Yetkili servisi atanmamış kayıtlar için markaya göre önerilen servis.
    const brandsWithoutVendor = Array.from(
      new Set(tickets.filter((t) => !t.vendor).map((t) => t.unit.variant?.product?.brand?.name).filter((b): b is string => Boolean(b))),
    );
    const suggested = brandsWithoutVendor.length
      ? await this.prisma.authorizedVendor.findMany({
          where: { isActive: true, OR: brandsWithoutVendor.map((b) => ({ brand: { equals: b, mode: 'insensitive' as const } })) },
          select: { id: true, name: true, brand: true, contactName: true, phone: true, city: true },
        })
      : [];
    const suggestedByBrand = new Map(suggested.map((v) => [v.brand.toLocaleLowerCase('tr'), v]));

    const names = await this.userNames(tickets.flatMap((t) => [t.createdById, ...t.dispatchItems.map((d) => d.dispatch.carrierId)]));
    return tickets.map(({ dispatchItems, ...t }) => {
      const brand = t.unit.variant?.product?.brand?.name ?? null;
      return {
        ...t,
        brand,
        createdByName: t.createdById ? (names.get(t.createdById) ?? null) : null,
        suggestedVendor: !t.vendor && brand ? (suggestedByBrand.get(brand.toLocaleLowerCase('tr')) ?? null) : null,
        dispatches: dispatchItems.map((d) => ({
          ...d.dispatch,
          carrierName: d.dispatch.carrierId ? (names.get(d.dispatch.carrierId) ?? null) : null,
        })),
      };
    });
  }

  // ───────── Ürün talebi (yalnızca EAN veya ERP seri ile) ─────────

  async createStockRequest(storeId: string, dto: CreateStockRequestDto, user: AuthUser, auditCtx: AuditContext) {
    const store = await this.getStore(storeId);
    if (dto.direction === StoreTransferDirection.STORE_TO_HQ && !hasPerm(user, 'store.manage')) {
      throw new ForbiddenException('Mağazadan ürün talep etme (depo → mağaza) yalnızca depo yetkililerince yapılabilir.');
    }
    const fromHq = dto.direction === StoreTransferDirection.HQ_TO_STORE;
    // Depodan mağazaya yalnızca mağazanın kabul ettiği kalite derecelerindeki ürünler talep edilebilir.
    const sourceWhere = fromHq ? this.hqStockWhere(this.storeGrades(store)) : this.storeStockWhere(store.warehouseId);
    const sourceLabel = fromHq ? `TechCity deposu (mağazaya uygun ${this.storeGrades(store).join('/')} derece)` : 'Mağaza';

    const merged = new Map<string, number>();
    for (const i of dto.items) {
      const code = i.code.trim();
      merged.set(code, (merged.get(code) ?? 0) + i.quantity);
    }

    const lines: Array<{ variantId: string; ean: string | null; unitId: string | null; description: string; quantity: number }> = [];
    for (const [code, qty] of merged) {
      const unit = await this.prisma.unit.findFirst({
        where: { erpSerial: { equals: code, mode: 'insensitive' } },
        select: { id: true, erpSerial: true, variantId: true, variant: { select: { product: { select: { name: true } } } } },
      });
      if (unit) {
        const inSource = await this.prisma.unit.count({ where: { AND: [sourceWhere, { id: unit.id }] } });
        if (!inSource) throw new BadRequestException(`${unit.erpSerial} ${sourceLabel} stoğunda satılabilir durumda değil.`);
        lines.push({ variantId: unit.variantId, ean: null, unitId: unit.id, description: `${unit.variant.product.name} · Seri ${unit.erpSerial}`, quantity: 1 });
        continue;
      }

      const eanWhere: Prisma.UnitWhereInput = {
        OR: [{ barcodeCode: code }, { originalBarcodeCode: code }, { variant: { barcodes: { some: { code, codeType: 'EAN' } } } }],
      };
      const [available, sample] = await Promise.all([
        this.prisma.unit.count({ where: { AND: [sourceWhere, eanWhere] } }),
        this.prisma.unit.findFirst({ where: { AND: [sourceWhere, eanWhere] }, select: { variantId: true, variant: { select: { product: { select: { name: true } } } } } }),
      ]);
      if (!sample) {
        const known = await this.prisma.productBarcode.count({ where: { code, codeType: 'EAN' } });
        throw new BadRequestException(
          known ? `EAN ${code}: ${sourceLabel} stoğunda satılabilir ürün yok.` : `"${code}" geçerli bir EAN barkodu veya ERP seri numarası değil.`,
        );
      }
      if (available < qty) throw new BadRequestException(`EAN ${code}: ${sourceLabel} stoğunda ${available} adet var, ${qty} adet talep edildi.`);
      lines.push({ variantId: sample.variantId, ean: code, unitId: null, description: `${sample.variant.product.name} · EAN ${code}`, quantity: qty });
    }

    const count = await this.prisma.storeStockRequest.count();
    const req = await this.prisma.storeStockRequest.create({
      data: {
        requestNo: this.docNo('TLP', count + 1),
        storeId: store.id,
        direction: dto.direction,
        note: dto.note?.trim() || null,
        requestedById: user.id,
        items: { create: lines },
      },
      include: { items: true },
    });
    await this.audit.log(auditCtx, 'STORE_STOCK_REQUEST_CREATE', 'StoreStockRequest', req.id, undefined, { requestNo: req.requestNo, storeId: store.id, direction: dto.direction, lines: lines.length });
    return req;
  }

  async listStockRequests(query: { storeId?: string; status?: string; direction?: string }) {
    const where: Prisma.StoreStockRequestWhereInput = {
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(query.status && query.status in StoreStockRequestStatus ? { status: query.status as StoreStockRequestStatus } : {}),
      ...(query.direction && query.direction in StoreTransferDirection ? { direction: query.direction as StoreTransferDirection } : {}),
    };
    const rows = await this.prisma.storeStockRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        store: { select: { id: true, code: true, name: true } },
        items: { include: { unit: { select: { erpSerial: true } } } },
        transfers: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, transferNo: true, status: true } },
      },
    });
    const names = await this.userNames(rows.flatMap((r) => [r.requestedById, r.respondedById]));
    return rows.map(({ transfers, ...r }) => ({
      ...r,
      items: r.items.map(({ unit, ...i }) => ({ ...i, erpSerial: unit?.erpSerial ?? null })),
      transfer: transfers[0] ?? null,
      requestedByName: r.requestedById ? (names.get(r.requestedById) ?? null) : null,
      respondedByName: r.respondedById ? (names.get(r.respondedById) ?? null) : null,
    }));
  }

  private async getOpenRequest(requestId: string) {
    const req = await this.prisma.storeStockRequest.findUnique({ where: { id: requestId } });
    if (!req) throw new NotFoundException('Talep bulunamadı.');
    if (req.status !== StoreStockRequestStatus.OPEN) throw new ConflictException(`Talep artık açık değil (${req.status}).`);
    return req;
  }

  async rejectStockRequest(requestId: string, dto: RespondStockRequestDto, user: AuthUser, auditCtx: AuditContext) {
    const req = await this.getOpenRequest(requestId);
    if (!hasPerm(user, originPerm(req.direction))) {
      throw new ForbiddenException('Bu talebi yalnızca ürünleri gönderecek taraf reddedebilir.');
    }
    const updated = await this.prisma.storeStockRequest.update({
      where: { id: req.id },
      data: { status: StoreStockRequestStatus.REJECTED, respondedById: user.id, respondedAt: new Date(), responseNote: dto.responseNote.trim() },
    });
    await this.audit.log(auditCtx, 'STORE_STOCK_REQUEST_REJECT', 'StoreStockRequest', req.id, undefined, { requestNo: req.requestNo });
    return updated;
  }

  async cancelStockRequest(requestId: string, user: AuthUser, auditCtx: AuditContext) {
    const req = await this.getOpenRequest(requestId);
    if (req.requestedById !== user.id && !hasPerm(user, 'store.manage')) {
      throw new ForbiddenException('Talebi yalnızca oluşturan kişi iptal edebilir.');
    }
    const updated = await this.prisma.storeStockRequest.update({
      where: { id: req.id },
      data: { status: StoreStockRequestStatus.CANCELLED, respondedById: user.id, respondedAt: new Date() },
    });
    await this.audit.log(auditCtx, 'STORE_STOCK_REQUEST_CANCEL', 'StoreStockRequest', req.id, undefined, { requestNo: req.requestNo });
    return updated;
  }

  // ───────── Stok sayımı ─────────

  /** Sayım atanabilecek personel: mağaza sayım yetkisi (store.count) olan roldeki aktif kullanıcılar. */
  async listCountStaff() {
    const users = await this.prisma.user.findMany({
      where: { isActive: true, roles: { some: { role: { permissions: { has: 'store.count' } } } } },
      select: { id: true, fullName: true, email: true },
      orderBy: { fullName: 'asc' },
    });
    return users;
  }

  async createCount(storeId: string, dto: CreateStoreCountDto, user: AuthUser, auditCtx: AuditContext) {
    const store = await this.getStore(storeId);
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    if (!(endsAt > startsAt)) throw new BadRequestException('Bitiş zamanı başlangıçtan sonra olmalıdır.');
    if (endsAt <= new Date()) throw new BadRequestException('Bitiş zamanı geçmişte olamaz.');

    const assigneeIds = Array.from(new Set(dto.assigneeIds));
    const found = await this.prisma.user.count({ where: { id: { in: assigneeIds }, isActive: true } });
    if (found !== assigneeIds.length) throw new BadRequestException('Seçilen personellerden bazıları bulunamadı veya pasif.');

    const overlap = await this.prisma.storeStockCount.findFirst({
      where: { storeId, status: StoreStockCountStatus.SCHEDULED, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } },
      select: { countNo: true },
    });
    if (overlap) throw new ConflictException(`Bu zaman aralığı başka bir sayımla çakışıyor (${overlap.countNo}).`);

    const seq = await this.prisma.storeStockCount.count();
    const count = await this.prisma.storeStockCount.create({
      data: {
        countNo: this.docNo('SYM', seq + 1),
        storeId: store.id,
        title: dto.title.trim(),
        startsAt,
        endsAt,
        assigneeIds,
        note: dto.note?.trim() || null,
        createdById: user.id,
      },
    });
    await this.audit.log(auditCtx, 'STORE_COUNT_CREATE', 'StoreStockCount', count.id, undefined, { countNo: count.countNo, storeId, assignees: assigneeIds.length });
    return count;
  }

  async listCounts(storeId: string) {
    const store = await this.getStore(storeId);
    const counts = await this.prisma.storeStockCount.findMany({
      where: { storeId },
      orderBy: { startsAt: 'desc' },
      take: 100,
      include: { _count: { select: { entries: true } } },
    });
    const expected = await this.prisma.unit.count({ where: this.storeStockWhere(store.warehouseId) });
    const names = await this.userNames(counts.flatMap((c) => c.assigneeIds));
    const now = new Date();
    return counts.map((c) => ({
      ...c,
      assignees: c.assigneeIds.map((id) => ({ id, fullName: names.get(id) ?? id })),
      scannedCount: c._count.entries,
      expectedNow: c.status === StoreStockCountStatus.SCHEDULED ? expected : c.expectedCount,
      phase: c.status === StoreStockCountStatus.SCHEDULED ? countReminderPhase(c.startsAt, c.endsAt, now) : null,
    }));
  }

  async getCount(countId: string) {
    const count = await this.prisma.storeStockCount.findUnique({
      where: { id: countId },
      include: {
        store: { select: { id: true, name: true, warehouseId: true } },
        entries: {
          orderBy: { scannedAt: 'desc' },
          include: { unit: { select: { id: true, erpSerial: true, qcGrade: true, variant: { select: { sku: true, product: { select: { name: true } } } } } } },
        },
      },
    });
    if (!count) throw new NotFoundException('Sayım bulunamadı.');

    const unitSelect = { id: true, erpSerial: true, qcGrade: true, variant: { select: { sku: true, product: { select: { name: true } } } } } as const;
    const open = count.status === StoreStockCountStatus.SCHEDULED;
    const scannedIds = count.entries.map((e) => e.unitId);
    const missing = open
      ? await this.prisma.unit.findMany({ where: { ...this.storeStockWhere(count.store.warehouseId), id: { notIn: scannedIds } }, select: unitSelect, orderBy: { erpSerial: 'asc' } })
      : count.missingUnitIds.length
        ? await this.prisma.unit.findMany({ where: { id: { in: count.missingUnitIds } }, select: unitSelect, orderBy: { erpSerial: 'asc' } })
        : [];
    const scans = await this.prisma.storeStockCountScan.findMany({ where: { countId }, orderBy: { at: 'desc' }, take: 1000 });
    const names = await this.userNames([...count.assigneeIds, count.closedById, ...count.entries.map((e) => e.scannedById), ...scans.map((x) => x.actorId)]);
    const byUser = new Map<string, { userId: string; fullName: string; counted: number; extra: number }>();
    for (const e of count.entries) {
      const key = e.scannedById ?? '—';
      const row = byUser.get(key) ?? { userId: key, fullName: e.scannedById ? (names.get(e.scannedById) ?? '—') : '—', counted: 0, extra: 0 };
      if (e.isExpected) row.counted += 1;
      else row.extra += 1;
      byUser.set(key, row);
    }
    return {
      ...count,
      phase: open ? countReminderPhase(count.startsAt, count.endsAt) : null,
      closedByName: count.closedById ? (names.get(count.closedById) ?? null) : null,
      assignees: count.assigneeIds.map((id) => ({ id, fullName: names.get(id) ?? id })),
      entries: count.entries.map((e) => ({ ...e, scannedByName: e.scannedById ? (names.get(e.scannedById) ?? null) : null })),
      missing,
      byUser: Array.from(byUser.values()),
      scans: scans.map((x) => ({ id: x.id.toString(), at: x.at, code: x.code, result: x.result, actorName: x.actorId ? (names.get(x.actorId) ?? null) : null })),
    };
  }

  async scanCount(countId: string, dto: ScanStoreCountDto, user: AuthUser) {
    const count = await this.prisma.storeStockCount.findUnique({ where: { id: countId }, include: { store: true } });
    if (!count) throw new NotFoundException('Sayım bulunamadı.');
    if (count.status !== StoreStockCountStatus.SCHEDULED) throw new ConflictException('Bu sayım artık açık değil.');
    if (!count.assigneeIds.includes(user.id) && !user.permissions.includes('store.count_manage')) {
      throw new ForbiddenException('Bu sayım size atanmamış.');
    }
    const now = new Date();
    if (now < count.startsAt) throw new BadRequestException('Sayım henüz başlamadı.');
    if (now > count.endsAt) throw new BadRequestException('Sayım süresi doldu.');

    const serial = dto.erpSerial.trim();
    const log = (result: 'COUNTED' | 'EXTRA' | 'DUPLICATE' | 'NOT_FOUND', unitId: string | null, tx: Prisma.TransactionClient = this.prisma) =>
      tx.storeStockCountScan.create({ data: { countId, actorId: user.id, code: serial, unitId, result } });

    // Sayım ERP seri etiketi ile yapılır; EAN aynı üründen birden çok adeti temsil ettiği için kabul edilmez.
    const unit = await this.prisma.unit.findFirst({
      where: { OR: [{ erpSerial: { equals: serial, mode: 'insensitive' } }, { lpn: { equals: serial, mode: 'insensitive' } }] },
      include: { location: true, variant: { select: { sku: true, product: { select: { name: true } } } } },
    });
    if (!unit) {
      await log('NOT_FOUND', null);
      throw new NotFoundException(`ERP'de bulunamayan seri: ${serial} (EAN değil, ürünün ERP seri etiketini okutun)`);
    }

    const existing = await this.prisma.storeStockCountEntry.findUnique({ where: { countId_unitId: { countId, unitId: unit.id } } });
    const info = { erpSerial: unit.erpSerial, productName: unit.variant?.product?.name ?? null, sku: unit.variant?.sku ?? null };
    if (existing) {
      await log('DUPLICATE', unit.id);
      return { duplicate: true, isExpected: existing.isExpected, ...info };
    }

    const isExpected =
      unit.status === UnitStatus.SELLABLE &&
      unit.location?.warehouseId === count.store.warehouseId &&
      STORE_STOCK_LOCATION_TYPES.includes(unit.location.type as 'STORE_BACKROOM' | 'STORE_SHELF');
    await this.prisma.$transaction(async (tx) => {
      await tx.storeStockCountEntry.create({
        data: { countId, unitId: unit.id, locationId: unit.locationId, isExpected, scannedById: user.id },
      });
      await log(isExpected ? 'COUNTED' : 'EXTRA', unit.id, tx);
    });
    return { duplicate: false, isExpected, ...info };
  }

  async closeCount(countId: string, user: AuthUser, auditCtx: AuditContext) {
    const count = await this.prisma.storeStockCount.findUnique({ where: { id: countId }, include: { store: true } });
    if (!count) throw new NotFoundException('Sayım bulunamadı.');
    if (count.status !== StoreStockCountStatus.SCHEDULED) throw new ConflictException('Sayım zaten kapatılmış veya iptal edilmiş.');

    const [expectedUnits, entries] = await Promise.all([
      this.prisma.unit.findMany({ where: this.storeStockWhere(count.store.warehouseId), select: { id: true } }),
      this.prisma.storeStockCountEntry.findMany({ where: { countId }, select: { unitId: true, isExpected: true } }),
    ]);
    const scanned = new Set(entries.map((e) => e.unitId));
    const missingUnitIds = expectedUnits.filter((u) => !scanned.has(u.id)).map((u) => u.id);
    const extraCount = entries.filter((e) => !e.isExpected).length;

    const closed = await this.prisma.storeStockCount.update({
      where: { id: countId },
      data: {
        status: StoreStockCountStatus.CLOSED,
        closedAt: new Date(),
        closedById: user.id,
        expectedCount: expectedUnits.length,
        missingCount: missingUnitIds.length,
        extraCount,
        missingUnitIds,
      },
    });
    await this.audit.log(auditCtx, 'STORE_COUNT_CLOSE', 'StoreStockCount', countId, undefined, {
      countNo: count.countNo,
      expected: expectedUnits.length,
      scanned: entries.length,
      missing: missingUnitIds.length,
      extra: extraCount,
    });
    return closed;
  }

  async cancelCount(countId: string, auditCtx: AuditContext) {
    const count = await this.prisma.storeStockCount.findUnique({ where: { id: countId } });
    if (!count) throw new NotFoundException('Sayım bulunamadı.');
    if (count.status !== StoreStockCountStatus.SCHEDULED) throw new ConflictException('Yalnızca planlı sayım iptal edilebilir.');
    const updated = await this.prisma.storeStockCount.update({ where: { id: countId }, data: { status: StoreStockCountStatus.CANCELLED } });
    await this.audit.log(auditCtx, 'STORE_COUNT_CANCEL', 'StoreStockCount', countId, undefined, { countNo: count.countNo });
    return updated;
  }

  /**
   * Personelin sayım görevleri. Sayımdan 1 gün önce (TOMORROW) ve sayım gününde (TODAY)
   * görev olarak görünür; süre dolmuşsa OVERDUE olarak kalır.
   */
  async myCountTasks(user: AuthUser) {
    const counts = await this.prisma.storeStockCount.findMany({
      where: { status: StoreStockCountStatus.SCHEDULED, assigneeIds: { has: user.id }, startsAt: { lte: new Date(Date.now() + 3 * 86_400_000) } },
      orderBy: { startsAt: 'asc' },
      include: { store: { select: { id: true, name: true } }, _count: { select: { entries: true } } },
    });
    const now = new Date();
    const mine = await this.prisma.storeStockCountEntry.groupBy({
      by: ['countId'],
      where: { countId: { in: counts.map((c) => c.id) }, scannedById: user.id },
      _count: { _all: true },
    });
    const mineMap = new Map(mine.map((m) => [m.countId, m._count._all]));
    return counts
      .map((c) => ({
        id: c.id,
        countNo: c.countNo,
        title: c.title,
        store: c.store,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        note: c.note,
        phase: countReminderPhase(c.startsAt, c.endsAt, now),
        scannedTotal: c._count.entries,
        scannedByMe: mineMap.get(c.id) ?? 0,
      }))
      .filter((c) => c.phase !== 'UPCOMING');
  }
}
