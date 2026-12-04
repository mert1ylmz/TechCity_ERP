import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  LocationType,
  MovementType,
  Prisma,
  StoreStockRequestStatus,
  StoreTransferDirection,
  StoreTransferStatus,
  UnitStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { resolveUnitEan, unitEanCodes } from './ean-grouping';
import { DEFAULT_STORE_ALLOWED_GRADES, StoreService } from './store.service';
import { fetchUserNames, hasPerm, storeDocNo } from './store-utils';
import {
  CreateFlowTransferDto,
  TransferCancelDto,
  TransferCompleteReceiveDto,
  TransferHandoverDto,
  TransferNoteDto,
  TransferScanDto,
} from './transfer-flow.dto';

type Tx = Prisma.TransactionClient;
const S = StoreTransferStatus;

/** Teslim alınması tamamlanmamış, ürünleri kilitleyen sevkiyat durumları. */
export const ACTIVE_TRANSFER_STATUSES: StoreTransferStatus[] = [
  S.PREPARING,
  S.READY,
  S.HANDOVER_PENDING,
  S.CARRIER_ACCEPTED,
  S.DISPATCHED,
  S.ARRIVED,
  S.PARTIALLY_RECEIVED,
];

/** Yola çıkmadan önce iptal edilebilen durumlar. */
const CANCELLABLE_STATUSES: StoreTransferStatus[] = [S.PREPARING, S.READY, S.HANDOVER_PENDING, S.CARRIER_ACCEPTED];

const STORE_LOCATION_TYPES: LocationType[] = [LocationType.STORE_BACKROOM, LocationType.STORE_SHELF];

/** Çıkış tarafı (hazırlayan / personele teslim eden) yetkisi. */
export const originPerm = (d: StoreTransferDirection) => (d === StoreTransferDirection.HQ_TO_STORE ? 'store.manage' : 'store.transfer');
/** Varış tarafı (okutarak teslim alan) yetkisi. */
export const destPerm = (d: StoreTransferDirection) => (d === StoreTransferDirection.HQ_TO_STORE ? 'store.transfer' : 'store.manage');

const unitScanSelect = {
  id: true,
  erpSerial: true,
  status: true,
  qcGrade: true,
  locationId: true,
  barcodeCode: true,
  originalBarcodeCode: true,
  location: { select: { id: true, code: true, type: true, warehouseId: true, warehouse: { select: { category: true } } } },
  variant: { select: { sku: true, product: { select: { name: true } }, barcodes: { select: { code: true, codeType: true, isPrimary: true } } } },
} satisfies Prisma.UnitSelect;

@Injectable()
export class StoreTransferFlowService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private storeSvc: StoreService,
  ) {}

  private assertPerm(user: AuthUser, perm: string, msg: string) {
    if (!hasPerm(user, perm)) throw new ForbiddenException(msg);
  }

  private assertCarrier(t: { carrierId: string | null }, user: AuthUser) {
    if (t.carrierId !== user.id && !user.permissions.includes('user.manage')) {
      throw new ForbiddenException('Bu adımı yalnızca sevkiyatı götüren personel yapabilir.');
    }
  }

  private event(tx: Tx, transferId: string, actorId: string | undefined, eventType: string, extra: { unitId?: string; note?: string | null; data?: Prisma.InputJsonValue } = {}) {
    return tx.storeTransferEvent.create({
      data: { transferId, actorId: actorId ?? null, eventType, unitId: extra.unitId ?? null, note: extra.note ?? null, data: extra.data },
    });
  }

  private async load(transferId: string) {
    const t = await this.prisma.storeTransfer.findUnique({
      where: { id: transferId },
      include: { store: true, items: true, request: { include: { items: true } } },
    });
    if (!t) throw new NotFoundException('Sevkiyat bulunamadı.');
    return t;
  }

  private assertStatus(t: { status: StoreTransferStatus; transferNo: string }, allowed: StoreTransferStatus[]) {
    if (!allowed.includes(t.status)) {
      throw new ConflictException(`${t.transferNo} bu adım için uygun durumda değil (${t.status}).`);
    }
  }

  private async findUnitByCode(code: string) {
    const c = code.trim();
    const unit = await this.prisma.unit.findFirst({
      where: { OR: [{ erpSerial: { equals: c, mode: 'insensitive' } }, { lpn: { equals: c, mode: 'insensitive' } }] },
      select: unitScanSelect,
    });
    if (unit) return unit;
    const eanMatch = await this.prisma.unit.count({
      where: { OR: [{ barcodeCode: c }, { originalBarcodeCode: c }, { variant: { barcodes: { some: { code: c } } } }] },
    });
    if (eanMatch > 0) {
      throw new BadRequestException(`"${c}" bir EAN barkodu. Sevkiyatta her ürünün ERP seri etiketini okutun.`);
    }
    throw new NotFoundException(`ERP'de bulunamayan seri / barkod: ${c}`);
  }

  // ───────── Oluşturma ─────────

  private async createInTx(tx: Tx, storeId: string, direction: StoreTransferDirection, note: string | null, user: AuthUser, requestId?: string) {
    const seq = await tx.storeTransfer.count();
    const transfer = await tx.storeTransfer.create({
      data: {
        transferNo: storeDocNo('TRF', seq + 1),
        storeId,
        direction,
        status: S.PREPARING,
        note,
        createdById: user.id,
        requestId: requestId ?? null,
      },
    });
    await this.event(tx, transfer.id, user.id, 'CREATED', { note, data: { direction, requestId: requestId ?? null } });
    return transfer;
  }

  async createTransfer(storeId: string, dto: CreateFlowTransferDto, user: AuthUser, ctx: AuditContext) {
    const store = await this.prisma.physicalStore.findUnique({ where: { id: storeId } });
    if (!store) throw new NotFoundException('Fiziksel mağaza bulunamadı.');
    this.assertPerm(user, originPerm(dto.direction), 'Bu yönde sevkiyat hazırlama yetkiniz yok.');
    return this.prisma.$transaction(async (tx) => {
      const t = await this.createInTx(tx, storeId, dto.direction, dto.note?.trim() || null, user);
      await this.audit.log(ctx, 'STORE_TRANSFER_CREATE', 'StoreTransfer', t.id, undefined, { transferNo: t.transferNo, direction: dto.direction }, tx);
      return t;
    });
  }

  async startFromRequest(requestId: string, user: AuthUser, ctx: AuditContext) {
    const req = await this.prisma.storeStockRequest.findUnique({ where: { id: requestId } });
    if (!req) throw new NotFoundException('Talep bulunamadı.');
    if (req.status !== StoreStockRequestStatus.OPEN) throw new ConflictException(`Talep hazırlamaya uygun değil (${req.status}).`);
    this.assertPerm(user, originPerm(req.direction), 'Bu talebi hazırlama yetkiniz yok.');
    return this.prisma.$transaction(async (tx) => {
      const t = await this.createInTx(tx, req.storeId, req.direction, `Talep ${req.requestNo}${req.note ? ` · ${req.note}` : ''}`, user, req.id);
      await tx.storeStockRequest.update({
        where: { id: req.id },
        data: { status: StoreStockRequestStatus.IN_PROGRESS, transferId: t.id, respondedById: user.id, respondedAt: new Date() },
      });
      await this.audit.log(ctx, 'STORE_STOCK_REQUEST_START_TRANSFER', 'StoreStockRequest', req.id, undefined, { requestNo: req.requestNo, transferNo: t.transferNo }, tx);
      return t;
    });
  }

  // ───────── Okutma ─────────

  async scan(transferId: string, dto: TransferScanDto, user: AuthUser) {
    const t = await this.load(transferId);
    if (dto.stage === 'PREPARE') return this.scanPrepare(t, dto.code, user);

    const unit = await this.findUnitByCode(dto.code);
    const item = t.items.find((i) => i.unitId === unit.id);
    if (!item) throw new BadRequestException(`${unit.erpSerial} bu sevkiyatta yok.`);
    const info = { erpSerial: unit.erpSerial, productName: unit.variant.product.name };

    if (dto.stage === 'CARRIER') {
      this.assertStatus(t, [S.HANDOVER_PENDING]);
      this.assertCarrier(t, user);
      if (item.carrierScannedAt) return { duplicate: true, ...info };
      await this.prisma.$transaction(async (tx) => {
        await tx.storeTransferItem.update({ where: { id: item.id }, data: { carrierScannedAt: new Date(), carrierScannedById: user.id } });
        await this.event(tx, t.id, user.id, 'CARRIER_SCAN', { unitId: unit.id });
      });
      return { duplicate: false, ...info };
    }

    this.assertStatus(t, [S.DISPATCHED, S.ARRIVED, S.PARTIALLY_RECEIVED]);
    this.assertPerm(user, destPerm(t.direction), 'Bu sevkiyatı teslim alma yetkiniz yok.');
    if (item.receivedAt || item.receiveScannedAt) return { duplicate: true, ...info };
    await this.prisma.$transaction(async (tx) => {
      await tx.storeTransferItem.update({ where: { id: item.id }, data: { receiveScannedAt: new Date(), receiveScannedById: user.id } });
      await this.event(tx, t.id, user.id, 'RECEIVE_SCAN', { unitId: unit.id });
    });
    return { duplicate: false, ...info };
  }

  private async scanPrepare(t: Awaited<ReturnType<StoreTransferFlowService['load']>>, code: string, user: AuthUser) {
    this.assertStatus(t, [S.PREPARING]);
    this.assertPerm(user, originPerm(t.direction), 'Bu sevkiyatı hazırlama yetkiniz yok.');
    const unit = await this.findUnitByCode(code);
    const info = { erpSerial: unit.erpSerial, productName: unit.variant.product.name };
    if (t.items.some((i) => i.unitId === unit.id)) return { duplicate: true, ...info };

    if (unit.status !== UnitStatus.SELLABLE) {
      throw new BadRequestException(`${unit.erpSerial} satılabilir durumda değil (${unit.status}).`);
    }
    if (t.direction === StoreTransferDirection.HQ_TO_STORE) {
      if (unit.location?.type !== LocationType.SELLABLE_SHELF || unit.location.warehouse.category === 'PHYSICAL_STORE') {
        throw new BadRequestException(`${unit.erpSerial} TechCity deposunun satılabilir rafında değil.`);
      }
      const grades = t.store.allowedGrades?.length ? t.store.allowedGrades : DEFAULT_STORE_ALLOWED_GRADES;
      if (!unit.qcGrade || !grades.includes(unit.qcGrade)) {
        throw new BadRequestException(`${unit.erpSerial} kalite derecesi (${unit.qcGrade ?? 'Belirsiz'}) mağazaya uygun değil. İzinli: ${grades.join(', ')}.`);
      }
    } else if (unit.location?.warehouseId !== t.store.warehouseId || !STORE_LOCATION_TYPES.includes(unit.location.type)) {
      throw new BadRequestException(`${unit.erpSerial} bu mağazanın stoğunda değil.`);
    }

    const busy = await this.prisma.storeTransferItem.findFirst({
      where: { unitId: unit.id, receivedAt: null, transfer: { status: { in: ACTIVE_TRANSFER_STATUSES } } },
      select: { transfer: { select: { transferNo: true } } },
    });
    if (busy) throw new ConflictException(`${unit.erpSerial} başka bir sevkiyatta (${busy.transfer.transferNo}).`);

    let requestItemId: string | null = null;
    if (t.request) {
      const used = new Map<string, number>();
      for (const i of t.items) if (i.requestItemId) used.set(i.requestItemId, (used.get(i.requestItemId) ?? 0) + 1);
      const eans = unitEanCodes(unit);
      const free = (line: { id: string; quantity: number }) => (used.get(line.id) ?? 0) < line.quantity;
      const bySerial = t.request.items.find((l) => l.unitId === unit.id && free(l));
      const byEan = t.request.items.find((l) => !l.unitId && l.ean && eans.has(l.ean) && free(l));
      const line = bySerial ?? byEan;
      if (!line) {
        const full = t.request.items.some((l) => l.unitId === unit.id || (!l.unitId && l.ean && eans.has(l.ean)));
        throw new BadRequestException(
          full ? `${unit.erpSerial}: talep edilen adet zaten okutuldu.` : `${unit.erpSerial} (EAN ${resolveUnitEan(unit).ean}) talepte yok.`,
        );
      }
      requestItemId = line.id;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.storeTransferItem.create({
        data: { transferId: t.id, unitId: unit.id, fromLocationId: unit.locationId, requestItemId, preparedAt: new Date(), preparedById: user.id },
      });
      await this.event(tx, t.id, user.id, 'PREPARE_SCAN', { unitId: unit.id });
    });
    return { duplicate: false, ...info };
  }

  async unscan(transferId: string, itemId: string, user: AuthUser) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.PREPARING]);
    this.assertPerm(user, originPerm(t.direction), 'Bu sevkiyatı hazırlama yetkiniz yok.');
    const item = t.items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException('Kalem bulunamadı.');
    await this.prisma.$transaction(async (tx) => {
      await tx.storeTransferItem.delete({ where: { id: item.id } });
      await this.event(tx, t.id, user.id, 'PREPARE_UNSCAN', { unitId: item.unitId });
    });
    return { ok: true };
  }

  // ───────── Adımlar ─────────

  async markReady(transferId: string, dto: TransferNoteDto, user: AuthUser, ctx: AuditContext) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.PREPARING]);
    this.assertPerm(user, originPerm(t.direction), 'Bu sevkiyatı hazırlama yetkiniz yok.');
    if (t.items.length === 0) throw new BadRequestException('Sevkiyata hazır işaretlemek için en az bir ürün okutun.');
    const requested = t.request?.items.reduce((s, l) => s + l.quantity, 0) ?? null;
    const shortage = requested !== null ? requested - t.items.length : 0;
    if (shortage > 0 && !dto.note?.trim()) {
      throw new BadRequestException(`Talep edilenden ${shortage} adet eksik hazırlandı; eksiklik için açıklama girin.`);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.storeTransfer.update({ where: { id: t.id }, data: { status: S.READY, preparedById: user.id, preparedAt: new Date() } });
      await this.event(tx, t.id, user.id, 'READY', { note: dto.note?.trim() || null, data: { itemCount: t.items.length, requested, shortage: Math.max(shortage, 0) } });
      await this.audit.log(ctx, 'STORE_TRANSFER_READY', 'StoreTransfer', t.id, undefined, { itemCount: t.items.length }, tx);
      return updated;
    });
  }

  async handover(transferId: string, dto: TransferHandoverDto, user: AuthUser, ctx: AuditContext) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.READY]);
    this.assertPerm(user, originPerm(t.direction), 'Sevkiyatı personele teslim etme yetkiniz yok.');
    const carrier = await this.prisma.user.findFirst({
      where: { id: dto.carrierId, isActive: true, roles: { some: { role: { permissions: { has: 'store.carry' } } } } },
      select: { id: true, fullName: true },
    });
    if (!carrier) throw new BadRequestException('Seçilen personel aktif değil veya sevkiyat taşıma yetkisi (store.carry) yok.');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.storeTransfer.update({
        where: { id: t.id },
        data: { status: S.HANDOVER_PENDING, carrierId: carrier.id, handedOverById: user.id, handedOverAt: new Date() },
      });
      await this.event(tx, t.id, user.id, 'HANDED_TO_CARRIER', { note: dto.note?.trim() || null, data: { carrierId: carrier.id } });
      await this.audit.log(ctx, 'STORE_TRANSFER_HANDOVER', 'StoreTransfer', t.id, undefined, { carrierId: carrier.id }, tx);
      return updated;
    });
  }

  async carrierAccept(transferId: string, user: AuthUser, ctx: AuditContext) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.HANDOVER_PENDING]);
    this.assertCarrier(t, user);
    const missing = t.items.filter((i) => !i.carrierScannedAt);
    if (missing.length > 0) throw new BadRequestException(`Teslim almadan önce tüm ürünleri okutun (${missing.length} ürün okutulmadı).`);

    const units = await this.prisma.unit.findMany({ where: { id: { in: t.items.map((i) => i.unitId) } }, select: { id: true, erpSerial: true, status: true, locationId: true } });
    const unitMap = new Map(units.map((u) => [u.id, u]));
    const moved = t.items.filter((i) => {
      const u = unitMap.get(i.unitId);
      return !u || u.status !== UnitStatus.SELLABLE || u.locationId !== i.fromLocationId;
    });
    if (moved.length > 0) {
      const serials = moved.map((i) => unitMap.get(i.unitId)?.erpSerial ?? i.unitId).join(', ');
      throw new ConflictException(`Hazırlıktan sonra durumu/yeri değişen ürünler var: ${serials}. Sevkiyatı iptal edip yeniden hazırlayın.`);
    }

    return this.prisma.$transaction(async (tx) => {
      const transit = await this.storeSvc.ensureTransitLocation(tx);
      for (const i of t.items) {
        await tx.unit.update({ where: { id: i.unitId }, data: { locationId: transit.id } });
        await tx.stockMovement.create({
          data: {
            unitId: i.unitId,
            type: MovementType.TRANSFER,
            fromLocationId: i.fromLocationId,
            toLocationId: transit.id,
            userId: user.id,
            refType: 'STORE_TRANSFER',
            refId: t.id,
            note: `${t.transferNo} taşıyıcı personel teslim aldı`,
          },
        });
      }
      const updated = await tx.storeTransfer.update({ where: { id: t.id }, data: { status: S.CARRIER_ACCEPTED, carrierAcceptedAt: new Date() } });
      await this.event(tx, t.id, user.id, 'CARRIER_ACCEPTED', { data: { itemCount: t.items.length } });
      await this.audit.log(ctx, 'STORE_TRANSFER_CARRIER_ACCEPT', 'StoreTransfer', t.id, undefined, { itemCount: t.items.length }, tx);
      return updated;
    });
  }

  async depart(transferId: string, user: AuthUser) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.CARRIER_ACCEPTED]);
    this.assertCarrier(t, user);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.storeTransfer.update({ where: { id: t.id }, data: { status: S.DISPATCHED, dispatchedAt: new Date(), dispatchedById: user.id } });
      await this.event(tx, t.id, user.id, 'DEPARTED');
      return updated;
    });
  }

  async arrive(transferId: string, user: AuthUser) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.DISPATCHED]);
    this.assertCarrier(t, user);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.storeTransfer.update({ where: { id: t.id }, data: { status: S.ARRIVED, arrivedAt: new Date() } });
      await this.event(tx, t.id, user.id, 'ARRIVED');
      return updated;
    });
  }

  async completeReceive(transferId: string, dto: TransferCompleteReceiveDto, user: AuthUser, ctx: AuditContext) {
    const t = await this.load(transferId);
    this.assertStatus(t, [S.DISPATCHED, S.ARRIVED, S.PARTIALLY_RECEIVED]);
    this.assertPerm(user, destPerm(t.direction), 'Bu sevkiyatı teslim alma yetkiniz yok.');

    const target = await this.prisma.location.findUnique({ where: { id: dto.targetLocationId }, include: { warehouse: true } });
    if (!target || !target.isActive) throw new BadRequestException('Geçerli bir hedef raf seçin.');
    if (t.direction === StoreTransferDirection.HQ_TO_STORE) {
      if (target.warehouseId !== t.store.warehouseId || !STORE_LOCATION_TYPES.includes(target.type)) {
        throw new BadRequestException('Mağazaya gelen ürünler mağazanın Arka Depo veya Vitrin rafına alınmalıdır.');
      }
    } else if (target.type !== LocationType.SELLABLE_SHELF || target.warehouse.category === 'PHYSICAL_STORE') {
      throw new BadRequestException('Merkeze gelen ürünler TechCity satılabilir rafına alınmalıdır.');
    }

    const toReceive = t.items.filter((i) => i.receiveScannedAt && !i.receivedAt);
    if (toReceive.length === 0) throw new BadRequestException('Teslim almak için önce ürünleri okutun.');
    const stillMissing = t.items.filter((i) => !i.receiveScannedAt && !i.receivedAt).length;
    if (stillMissing > 0 && !dto.note?.trim()) {
      throw new BadRequestException(`${stillMissing} ürün okutulmadı. Eksik teslim için açıklama girin.`);
    }

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      for (const i of toReceive) {
        const u = await tx.unit.findUnique({ where: { id: i.unitId }, select: { locationId: true } });
        await tx.storeTransferItem.update({ where: { id: i.id }, data: { receivedAt: now, receivedById: user.id, toLocationId: target.id } });
        await tx.unit.update({ where: { id: i.unitId }, data: { locationId: target.id } });
        await tx.stockMovement.create({
          data: {
            unitId: i.unitId,
            type: MovementType.TRANSFER,
            fromLocationId: u?.locationId ?? null,
            toLocationId: target.id,
            userId: user.id,
            refType: 'STORE_TRANSFER_RECEIVE',
            refId: t.id,
            note: `${t.transferNo} okutularak teslim alındı → ${target.code}`,
          },
        });
      }
      const status = stillMissing === 0 ? S.RECEIVED : S.PARTIALLY_RECEIVED;
      const updated = await tx.storeTransfer.update({
        where: { id: t.id },
        data: { status, ...(t.arrivedAt ? {} : { arrivedAt: now }), ...(status === S.RECEIVED ? { receivedAt: now, receivedById: user.id } : {}) },
      });
      await this.event(tx, t.id, user.id, status === S.RECEIVED ? 'RECEIVED' : 'PARTIALLY_RECEIVED', {
        note: dto.note?.trim() || null,
        data: { receivedCount: toReceive.length, missingCount: stillMissing, targetLocation: target.code },
      });
      if (status === S.RECEIVED && t.requestId) {
        await tx.storeStockRequest.update({ where: { id: t.requestId }, data: { status: StoreStockRequestStatus.FULFILLED } });
      }
      await this.audit.log(ctx, 'STORE_TRANSFER_RECEIVE', 'StoreTransfer', t.id, { status: t.status }, { status, receivedCount: toReceive.length }, tx);
      return updated;
    });
  }

  async cancel(transferId: string, dto: TransferCancelDto, user: AuthUser, ctx: AuditContext) {
    const t = await this.load(transferId);
    const legacyDispatched = t.status === S.DISPATCHED && !t.carrierId && t.items.every((i) => !i.receivedAt);
    if (!CANCELLABLE_STATUSES.includes(t.status) && !legacyDispatched) {
      throw new ConflictException('Yola çıkmış veya teslim alınmış sevkiyat iptal edilemez.');
    }
    this.assertPerm(user, originPerm(t.direction), 'Sevkiyatı iptal etme yetkiniz yok.');
    const unitsMoved = t.status === S.CARRIER_ACCEPTED || legacyDispatched;

    return this.prisma.$transaction(async (tx) => {
      if (unitsMoved) {
        for (const i of t.items) {
          if (!i.fromLocationId) continue;
          const u = await tx.unit.findUnique({ where: { id: i.unitId }, select: { locationId: true } });
          await tx.unit.update({ where: { id: i.unitId }, data: { locationId: i.fromLocationId } });
          await tx.stockMovement.create({
            data: {
              unitId: i.unitId,
              type: MovementType.TRANSFER,
              fromLocationId: u?.locationId ?? null,
              toLocationId: i.fromLocationId,
              userId: user.id,
              refType: 'STORE_TRANSFER_CANCEL',
              refId: t.id,
              note: `${t.transferNo} iptal edildi, cihaz önceki rafına döndü`,
            },
          });
        }
      }
      const updated = await tx.storeTransfer.update({ where: { id: t.id }, data: { status: S.CANCELLED } });
      await this.event(tx, t.id, user.id, 'CANCELLED', { note: dto.reason.trim() });
      if (t.requestId) {
        await tx.storeStockRequest.update({ where: { id: t.requestId }, data: { status: StoreStockRequestStatus.OPEN, transferId: null } });
      }
      await this.audit.log(ctx, 'STORE_TRANSFER_CANCEL', 'StoreTransfer', t.id, { status: t.status }, { status: S.CANCELLED, reason: dto.reason }, tx);
      return updated;
    });
  }

  // ───────── Listeleme ─────────

  async listTransfers(storeId: string) {
    const rows = await this.prisma.storeTransfer.findMany({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      take: 150,
      include: {
        request: { select: { requestNo: true } },
        items: { select: { preparedAt: true, carrierScannedAt: true, receiveScannedAt: true, receivedAt: true } },
      },
    });
    const names = await fetchUserNames(this.prisma, rows.map((r) => r.carrierId));
    return rows.map(({ items, ...r }) => ({
      ...r,
      carrierName: r.carrierId ? (names.get(r.carrierId) ?? null) : null,
      counts: {
        items: items.length,
        carrierScanned: items.filter((i) => i.carrierScannedAt).length,
        receiveScanned: items.filter((i) => i.receiveScannedAt || i.receivedAt).length,
        received: items.filter((i) => i.receivedAt).length,
      },
    }));
  }

  async getTransfer(transferId: string) {
    const t = await this.prisma.storeTransfer.findUnique({
      where: { id: transferId },
      include: {
        store: { select: { id: true, name: true, warehouseId: true } },
        request: { include: { items: { include: { unit: { select: { erpSerial: true } } } } } },
        events: { orderBy: { at: 'asc' } },
        items: {
          orderBy: { preparedAt: 'asc' },
          include: {
            unit: {
              select: {
                id: true,
                erpSerial: true,
                qcGrade: true,
                barcodeCode: true,
                originalBarcodeCode: true,
                variant: { select: { sku: true, product: { select: { name: true } }, barcodes: { select: { code: true, codeType: true, isPrimary: true } } } },
              },
            },
          },
        },
      },
    });
    if (!t) throw new NotFoundException('Sevkiyat bulunamadı.');

    const names = await fetchUserNames(this.prisma, [
      t.createdById, t.preparedById, t.handedOverById, t.carrierId, t.dispatchedById, t.receivedById,
      ...t.events.map((e) => e.actorId),
      ...t.items.flatMap((i) => [i.preparedById, i.carrierScannedById, i.receiveScannedById, i.receivedById]),
    ]);
    const n = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    const unitSerial = new Map(t.items.map((i) => [i.unitId, i.unit.erpSerial]));
    const usedByLine = new Map<string, number>();
    for (const i of t.items) if (i.requestItemId) usedByLine.set(i.requestItemId, (usedByLine.get(i.requestItemId) ?? 0) + 1);

    return {
      ...t,
      createdByName: n(t.createdById),
      preparedByName: n(t.preparedById),
      handedOverByName: n(t.handedOverById),
      carrierName: n(t.carrierId),
      dispatchedByName: n(t.dispatchedById),
      receivedByName: n(t.receivedById),
      request: t.request
        ? {
            id: t.request.id,
            requestNo: t.request.requestNo,
            items: t.request.items.map((l) => ({
              id: l.id,
              ean: l.ean,
              erpSerial: l.unit?.erpSerial ?? null,
              description: l.description,
              quantity: l.quantity,
              prepared: usedByLine.get(l.id) ?? 0,
            })),
          }
        : null,
      events: t.events.map((e) => ({
        id: e.id.toString(),
        at: e.at,
        eventType: e.eventType,
        actorName: n(e.actorId),
        note: e.note,
        data: e.data,
        erpSerial: e.unitId ? (unitSerial.get(e.unitId) ?? null) : null,
      })),
      items: t.items.map(({ unit, ...i }) => ({
        ...i,
        erpSerial: unit.erpSerial,
        qcGrade: unit.qcGrade,
        productName: unit.variant.product.name,
        sku: unit.variant.sku,
        ean: resolveUnitEan(unit).ean,
        preparedByName: n(i.preparedById),
        carrierScannedByName: n(i.carrierScannedById),
        receiveScannedByName: n(i.receiveScannedById),
      })),
    };
  }

  async myCarrierTasks(user: AuthUser) {
    const rows = await this.prisma.storeTransfer.findMany({
      where: { carrierId: user.id, status: { in: [S.HANDOVER_PENDING, S.CARRIER_ACCEPTED, S.DISPATCHED] } },
      orderBy: { handedOverAt: 'asc' },
      include: { store: { select: { id: true, name: true } }, _count: { select: { items: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      transferNo: r.transferNo,
      direction: r.direction,
      status: r.status,
      store: r.store,
      itemCount: r._count.items,
      handedOverAt: r.handedOverAt,
    }));
  }

  listCarriers() {
    return this.prisma.user.findMany({
      where: { isActive: true, roles: { some: { role: { permissions: { has: 'store.carry' } } } } },
      select: { id: true, fullName: true },
      orderBy: { fullName: 'asc' },
    });
  }
}
