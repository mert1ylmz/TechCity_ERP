import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BarcodeType, BatchStage, Prisma, TripStatus } from '@prisma/client';
import { detectBarcodeType, normalizeBarcode } from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { loadCategoryPathMap } from '../catalog/category-path';
import { PrismaService } from '../prisma/prisma.service';
import {
  AssignBatchDto,
  BindAlternateBarcodeDto,
  CompleteCardWorkDto,
  CreateTripDto,
  GoodsReceiptScanDto,
  MarkShortageDto,
  PreAcceptDto,
  PreAcceptExtraDto,
  SubstituteBatchItemDto,
  TripTransitionDto,
  UpdateBatchItemDto,
} from './dto';
import { canActOnTrip, checkTransition, TRIP_STATUS_TR, TRIP_TRANSITIONS } from './trip-rules';

type Tx = Prisma.TransactionClient;

interface EventInput {
  actorId?: string | null;
  eventType: string;
  batchId?: string | null;
  tripId?: string | null;
  targetUserId?: string | null;
  note?: string | null;
  data?: unknown;
}

const STAGE_ORDER: BatchStage[] = [
  'IMPORTED',
  'ASSIGNED',
  'CARD_WORK',
  'CARDS_DONE',
  'PRE_ACCEPT',
  'IN_TRANSIT',
  'GOODS_RECEIVING',
  'GOODS_RECEIVED',
];
const stageIndex = (s: BatchStage) => STAGE_ORDER.indexOf(s);

@Injectable()
export class WorkflowService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  // ───────────────────────── Yardımcılar ─────────────────────────

  /** Kullanıcı kimliklerini ad-soyada çevirir (kayıtlarda kişi adı gösterilir). */
  async userNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private person(names: Map<string, string>, id: string | null | undefined) {
    return id ? { id, name: names.get(id) ?? 'Bilinmeyen Kullanıcı' } : null;
  }

  /** Olay defterine (append-only) kayıt düşer. Sunucu saatini kullanır. */
  private event(tx: Tx, e: EventInput) {
    return tx.processEvent.create({
      data: {
        actorId: e.actorId ?? null,
        eventType: e.eventType,
        batchId: e.batchId ?? null,
        tripId: e.tripId ?? null,
        targetUserId: e.targetUserId ?? null,
        note: e.note ?? null,
        data: e.data === undefined ? undefined : (JSON.parse(JSON.stringify(e.data)) as Prisma.InputJsonValue),
      },
    });
  }

  /** Personelin ilgili izne sahip ve aktif olduğunu doğrular. */
  private async requireStaff(userId: string, permission: string, roleLabel: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    });
    if (!user || !user.isActive) throw new BadRequestException(`${roleLabel} olarak seçilen kullanıcı bulunamadı veya pasif`);
    const perms = new Set(user.roles.flatMap((r) => r.role.permissions));
    if (!perms.has(permission) && !perms.has('user.manage')) {
      throw new BadRequestException(`${user.fullName} için ${roleLabel} yetkisi tanımlı değil (Yönetim Paneli > Roller)`);
    }
    return user;
  }

  private async ensureTransitLocation(tx: Tx) {
    const found = await tx.location.findFirst({ where: { type: 'IN_TRANSIT', isActive: true }, orderBy: { code: 'asc' } });
    if (found) return found;
    const wh = await tx.warehouse.upsert({
      where: { name: 'Yolda (Transfer)' },
      update: {},
      create: { code: 'YOLDA', name: 'Yolda (Transfer)', category: 'TRANSIT' },
    });
    return tx.location.upsert({
      where: { warehouseId_code: { warehouseId: wh.id, code: 'YOLDA-01' } },
      update: {},
      create: { warehouseId: wh.id, code: 'YOLDA-01', type: 'IN_TRANSIT' },
    });
  }

  private async ensureGoodsReceiptLocation(tx: Tx) {
    const wh = await tx.warehouse.upsert({
      where: { name: 'İç Kabul Deposu' },
      update: {},
      create: { code: 'MALKABUL', name: 'İç Kabul Deposu', category: 'GENERAL' },
    });
    return tx.location.upsert({
      where: { warehouseId_code: { warehouseId: wh.id, code: 'MK-RAF-01' } },
      update: {},
      create: { warehouseId: wh.id, code: 'MK-RAF-01', type: 'STAGING' },
    });
  }

  private async lockBatch(tx: Tx, batchId: string) {
    await tx.$queryRaw`SELECT id FROM "PurchaseBatch" WHERE id = ${batchId} FOR UPDATE`;
  }

  private async getBatchOrThrow(tx: Tx | PrismaService, id: string) {
    const b = await tx.purchaseBatch.findUnique({ where: { id }, include: { items: true } });
    if (!b) throw new NotFoundException('Alım partisi bulunamadı');
    return b;
  }

  private isManager(user: AuthUser) {
    return user.permissions.includes('batch.assign') || user.permissions.includes('user.manage');
  }

  private people(names: Map<string, string>, ids: string[] | undefined | null, fallbackId?: string | null) {
    const merged = ids && ids.length > 0 ? ids : fallbackId ? [fallbackId] : [];
    const unique = [...new Set(merged.filter(Boolean))];
    return unique.map((id) => ({ id, fullName: names.get(id) ?? 'Bilinmeyen' }));
  }

  private async resolveStaffIds(
    primaryId: string | undefined,
    listIds: string[] | undefined,
    permission: string,
    roleLabel: string,
  ): Promise<string[]> {
    const raw = [...(listIds ?? []), ...(primaryId ? [primaryId] : [])].filter(Boolean);
    const unique = [...new Set(raw)];
    for (const id of unique) {
      await this.requireStaff(id, permission, roleLabel);
    }
    return unique;
  }

  // ───────────────────────── Personel listesi ─────────────────────────

  /** Görev atama listeleri için aktif personel (isteğe bağlı: belirli izne sahip olanlar). */
  async listStaff(permission?: string) {
    const users = await this.prisma.user.findMany({
      where: { isActive: true },
      orderBy: { fullName: 'asc' },
      include: { roles: { include: { role: true } } },
    });
    return users
      .map((u) => ({
        id: u.id,
        fullName: u.fullName,
        roles: u.roles.map((r) => r.role.name),
        permissions: [...new Set(u.roles.flatMap((r) => r.role.permissions))],
      }))
      .filter((u) => !permission || u.permissions.includes(permission) || u.permissions.includes('user.manage'))
      .map(({ permissions: _p, ...rest }) => rest);
  }

  // ───────────────────────── Alım partisi (satın alma belgesi) ─────────────────────────

  async listBatches() {
    const batches = await this.prisma.purchaseBatch.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        items: {
          include: {
            variant: { include: { product: { select: { id: true, name: true, status: true, needsEnrichment: true } } } },
          },
        },
        trips: { orderBy: { createdAt: 'asc' } },
      },
    });
    const names = await this.userNames(
      batches.flatMap((b) => [b.purchasedById, b.createdById, b.assignedToId, ...b.trips.map((t) => t.assignedToId)]),
    );
    return batches.map((b) => ({
      ...b,
      purchasedBy: this.person(names, b.purchasedById ?? b.createdById),
      assignedTo: this.person(names, b.assignedToId),
      trips: b.trips.map((t) => ({
        id: t.id,
        status: t.status,
        statusLabel: TRIP_STATUS_TR[t.status],
        destinationName: t.destinationName,
        assignedTo: this.person(names, t.assignedToId),
      })),
    }));
  }

  async getBatch(id: string) {
    const b = await this.prisma.purchaseBatch.findUnique({
      where: { id },
      include: {
        items: {
          orderBy: { id: 'asc' },
          include: {
            variant: {
              include: {
                product: { select: { id: true, name: true, status: true, needsEnrichment: true, categoryId: true } },
              },
            },
            substitutions: {
              orderBy: { createdAt: 'desc' },
              include: {
                offeredVariant: {
                  include: { product: { select: { id: true, name: true } } },
                },
              },
            },
          },
        },
        trips: { orderBy: { createdAt: 'asc' } },
        documents: { orderBy: { uploadedAt: 'desc' } },
      },
    });
    if (!b) throw new NotFoundException('Alım partisi bulunamadı');

    const [events, unitGroups, extraUnits, categoryPaths] = await Promise.all([
      this.prisma.processEvent.findMany({ where: { batchId: id }, orderBy: { id: 'asc' } }),
      this.prisma.unit.groupBy({
        by: ['preAcceptTripId', 'status', 'receiptKind'],
        where: { purchaseBatchId: id, status: { not: 'CANCELLED' } },
        _count: { _all: true },
      }),
      this.prisma.unit.findMany({
        where: { purchaseBatchId: id, receiptKind: 'EXTRA', status: { not: 'CANCELLED' } },
        orderBy: { createdAt: 'desc' },
        include: { variant: { include: { product: { select: { id: true, name: true } } } } },
      }),
      loadCategoryPathMap(this.prisma),
    ]);

    const names = await this.userNames([
      b.createdById,
      b.purchasedById,
      b.assignedToId,
      b.assignedById,
      b.assignmentRejectedById,
      b.cardWorkStartedById,
      b.cardWorkCompletedById,
      ...b.trips.flatMap((t) => [
        t.assignedToId,
        ...(t.assigneeIds ?? []),
        t.assignedById,
        t.handedOverToId,
        ...(t.receiverIds ?? []),
        t.handedOverById,
        t.rejectedById,
      ]),
      ...events.flatMap((e) => [e.actorId, e.targetUserId]),
      ...b.documents.map((d) => d.uploadedById),
    ]);

    const timeline = events.map((e) => ({
      id: e.id.toString(),
      at: e.at,
      eventType: e.eventType,
      tripId: e.tripId,
      note: e.note,
      data: e.data,
      actor: this.person(names, e.actorId),
      target: this.person(names, e.targetUserId),
    }));
    // Eski (olay defteri öncesi) partiler için oluşturma kaydı sentetik eklenir.
    if (!timeline.some((t) => t.eventType === 'BATCH_CREATED')) {
      timeline.unshift({
        id: 'legacy-created',
        at: b.createdAt,
        eventType: 'BATCH_CREATED',
        tripId: null,
        note: null,
        data: null,
        actor: this.person(names, b.createdById),
        target: null,
      });
    }

    const tripCounts = (tripId: string) => {
      const rows = unitGroups.filter((g) => g.preAcceptTripId === tripId);
      const total = rows.reduce((s, r) => s + r._count._all, 0);
      const waiting = rows.filter((r) => r.status === 'PRE_ACCEPTED').reduce((s, r) => s + r._count._all, 0);
      const extra = rows.filter((r) => r.receiptKind === 'EXTRA').reduce((s, r) => s + r._count._all, 0);
      const substitute = rows.filter((r) => r.receiptKind === 'SUBSTITUTE').reduce((s, r) => s + r._count._all, 0);
      return { preAccepted: total, goodsReceived: total - waiting, waitingGoodsReceipt: waiting, extra, substitute };
    };

    const plannedItems = b.items.filter((i) => !i.replacesItemId);
    const summaryCounts = {
      plannedExpected: plannedItems.reduce((s, i) => s + i.expectedQty, 0),
      plannedReceived: plannedItems.reduce((s, i) => s + i.receivedQty, 0),
      plannedShortage: plannedItems.reduce((s, i) => s + i.shortageQty, 0),
      plannedGoodsReceived: plannedItems.reduce((s, i) => s + i.goodsReceivedQty, 0),
      extraCount: extraUnits.length,
      substituteCount: b.items.filter((i) => Boolean(i.replacesItemId)).reduce((s, i) => s + i.receivedQty, 0),
    };

    return {
      ...b,
      summaryCounts,
      purchasedBy: this.person(names, b.purchasedById ?? b.createdById),
      assignedTo: this.person(names, b.assignedToId),
      assignedBy: this.person(names, b.assignedById),
      assignmentRejectedBy: this.person(names, b.assignmentRejectedById),
      cardWorkStartedBy: this.person(names, b.cardWorkStartedById),
      cardWorkCompletedBy: this.person(names, b.cardWorkCompletedById),
      items: b.items.map((i) => ({
        ...i,
        expectedUnitPrice: i.expectedUnitPrice ? Number(i.expectedUnitPrice) : null,
        substitutions: i.substitutions.map((sub) => ({
          ...sub,
          originalPrice: sub.originalPrice ? Number(sub.originalPrice) : null,
          offeredPrice: sub.offeredPrice ? Number(sub.offeredPrice) : null,
          priceDiff: sub.priceDiff ? Number(sub.priceDiff) : null,
        })),
        variant: {
          ...i.variant,
          listPrice: i.variant.listPrice ? Number(i.variant.listPrice) : null,
          salePrice: i.variant.salePrice ? Number(i.variant.salePrice) : null,
          product: { ...i.variant.product, categoryPath: categoryPaths.get(i.variant.product.categoryId) ?? [] },
        },
      })),
      extraUnits: extraUnits.map((u) => ({
        id: u.id,
        erpSerial: u.erpSerial.trim(),
        barcodeCode: u.barcodeCode,
        extraNote: u.extraNote,
        status: u.status,
        preAcceptedAt: u.preAcceptedAt,
        goodsReceivedAt: u.goodsReceivedAt,
        productId: u.variant.product.id,
        productName: u.variant.product.name,
        sku: u.variant.sku,
      })),
      trips: b.trips.map((t) => ({
        ...t,
        statusLabel: TRIP_STATUS_TR[t.status],
        assignedTo: this.person(names, t.assignedToId),
        assignees: this.people(names, t.assigneeIds, t.assignedToId),
        assignedBy: this.person(names, t.assignedById),
        handedOverTo: this.person(names, t.handedOverToId),
        receivers: this.people(names, t.receiverIds, t.handedOverToId),
        rejectedBy: this.person(names, t.rejectedById),
        counts: tripCounts(t.id),
      })),
      documents: b.documents.map(({ storagePath: _s, ...d }) => ({ ...d, uploadedBy: this.person(names, d.uploadedById) })),
      timeline,
    };
  }

  async setPurchaser(user: AuthUser, ctx: AuditContext, batchId: string, purchasedById: string) {
    const target = await this.prisma.user.findUnique({ where: { id: purchasedById } });
    if (!target || !target.isActive) throw new BadRequestException('Seçilen kullanıcı bulunamadı veya pasif');
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.getBatchOrThrow(tx, batchId);
      await tx.purchaseBatch.update({ where: { id: batchId }, data: { purchasedById } });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_PURCHASER_SET',
        batchId,
        targetUserId: purchasedById,
        data: { previous: batch.purchasedById ?? batch.createdById },
      });
      await this.audit.log(ctx, 'SET_PURCHASER', 'PurchaseBatch', batchId, { purchasedById: batch.purchasedById }, { purchasedById }, tx);
      return { ok: true };
    });
  }

  /** Satın alma belgesini ürün kartlarını oluşturacak kişiye yönlendirir (yeniden yönlendirme mümkün). */
  async assignBatch(user: AuthUser, ctx: AuditContext, batchId: string, dto: AssignBatchDto) {
    const assignee = await this.requireStaff(dto.assigneeId, 'catalog.write', 'ürün kartı hazırlama');
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      if (batch.status === 'CANCELLED') throw new BadRequestException('İptal edilmiş belge yönlendirilemez');
      if (stageIndex(batch.stage) >= stageIndex('CARDS_DONE')) {
        throw new BadRequestException('Ürün kartları tamamlanmış belge yeniden yönlendirilemez');
      }
      const nextStage: BatchStage = batch.stage === 'CARD_WORK' ? 'CARD_WORK' : 'ASSIGNED';
      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: {
          assignedToId: assignee.id,
          assignedById: user.id,
          assignedAt: new Date(),
          assignmentAcceptedAt: null,
          assignmentRejectionStatus: null,
          assignmentRejectedAt: null,
          assignmentRejectedById: null,
          assignmentRejectionReason: null,
          stage: nextStage,
        },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_ASSIGNED',
        batchId,
        targetUserId: assignee.id,
        note: dto.note?.trim() || null,
        data: { previousAssigneeId: batch.assignedToId },
      });
      await this.audit.log(ctx, 'ASSIGN', 'PurchaseBatch', batchId, { assignedToId: batch.assignedToId }, { assignedToId: assignee.id }, tx);
      return updated;
    });
  }

  private assertBatchAssignee(user: AuthUser, batch: { assignedToId: string | null }) {
    if (!batch.assignedToId) throw new BadRequestException('Bu belge henüz kimseye yönlendirilmemiş');
    if (batch.assignedToId !== user.id && !user.permissions.includes('user.manage')) {
      throw new ForbiddenException('Bu belge size yönlendirilmemiş');
    }
  }

  async acceptAssignment(user: AuthUser, ctx: AuditContext, batchId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      this.assertBatchAssignee(user, batch);
      if (batch.assignmentRejectionStatus === 'PENDING_APPROVAL') {
        throw new BadRequestException('Bu görev için red talebi onay bekliyor');
      }
      if (batch.assignmentAcceptedAt) throw new BadRequestException('Görev zaten kabul edilmiş');
      const updated = await tx.purchaseBatch.update({ where: { id: batchId }, data: { assignmentAcceptedAt: new Date() } });
      await this.event(tx, { actorId: user.id, eventType: 'BATCH_ASSIGNMENT_ACCEPTED', batchId });
      await this.audit.log(ctx, 'ASSIGNMENT_ACCEPTED', 'PurchaseBatch', batchId, undefined, { by: user.id }, tx);
      return updated;
    });
  }

  async startCardWork(user: AuthUser, ctx: AuditContext, batchId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      this.assertBatchAssignee(user, batch);
      if (batch.assignmentRejectionStatus === 'PENDING_APPROVAL') {
        throw new BadRequestException('Bu görev için red talebi onay bekliyor');
      }
      if (batch.stage !== 'ASSIGNED') {
        throw new BadRequestException(
          batch.stage === 'CARD_WORK' ? 'Ürün kartı hazırlığı zaten başlatılmış' : 'Bu belge için kart hazırlığı başlatılamaz',
        );
      }
      const now = new Date();
      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: {
          stage: 'CARD_WORK',
          cardWorkStartedAt: now,
          cardWorkStartedById: user.id,
          assignmentAcceptedAt: batch.assignmentAcceptedAt ?? now,
        },
      });
      if (!batch.assignmentAcceptedAt) {
        await this.event(tx, { actorId: user.id, eventType: 'BATCH_ASSIGNMENT_ACCEPTED', batchId, note: 'Kart hazırlığı başlatılırken otomatik kabul' });
      }
      await this.event(tx, { actorId: user.id, eventType: 'CARD_WORK_STARTED', batchId });
      await this.audit.log(ctx, 'CARD_WORK_START', 'PurchaseBatch', batchId, undefined, { by: user.id }, tx);
      return updated;
    });
  }

  async completeCardWork(user: AuthUser, ctx: AuditContext, batchId: string, dto: CompleteCardWorkDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await tx.purchaseBatch.findUnique({
        where: { id: batchId },
        include: { items: { include: { variant: { include: { product: { select: { name: true, status: true, needsEnrichment: true } } } } } } },
      });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');
      this.assertBatchAssignee(user, batch);
      if (batch.stage !== 'CARD_WORK') {
        throw new BadRequestException('Önce "Kart Hazırlığını Başlat" yapılmalı (belge şu an kart hazırlama aşamasında değil)');
      }
      const incomplete = batch.items
        .filter((i) => i.variant.product.needsEnrichment || i.variant.product.status === 'DRAFT')
        .map((i) => i.variant.product.name);
      if (incomplete.length > 0 && !dto.confirmIncomplete) {
        throw new BadRequestException({
          message: `${incomplete.length} ürün kartı hâlâ taslak / bilgisi eksik. Yine de tamamlamak için onaylayın.`,
          problems: incomplete.slice(0, 20),
        });
      }
      const now = new Date();
      let finalStage: BatchStage = 'CARDS_DONE';

      const requestedTripAssignees = await this.resolveStaffIds(
        dto.tripAssigneeId,
        dto.tripAssigneeIds,
        'preaccept.write',
        'dış kabul görevlisi',
      );
      if (requestedTripAssignees.length > 0) {
        const destination = dto.destinationName?.trim() || batch.supplierName?.trim() || 'Tedarikçi Deposu';
        const isDirect = dto.deliveryMode === 'DIRECT_WAREHOUSE';
        const trip = await tx.preAcceptTrip.create({
          data: {
            batchId,
            assignedToId: requestedTripAssignees[0],
            assigneeIds: requestedTripAssignees,
            assignedById: user.id,
            destinationName: isDirect ? 'Tech City İç Kabul Deposu (Kapıda Teslim)' : destination,
            destinationNote: dto.destinationNote?.trim() || (isDirect ? 'Tedarikçi depomuza getirdi (Doğrudan İç Kabul)' : null),
            vehiclePlate: dto.vehiclePlate?.trim().toUpperCase() || null,
            driverName: dto.driverName?.trim() || null,
            ...(isDirect ? { status: 'AT_SUPPLIER', arrivedAtSupplierAt: now } : {}),
          },
        });
        finalStage = 'PRE_ACCEPT';
        await this.event(tx, {
          actorId: user.id,
          eventType: 'TRIP_CREATED',
          batchId,
          tripId: trip.id,
          note: isDirect ? 'Doğrudan iç kabul için sefer açıldı' : 'Kart tamamlama ile dış kabul seferi görevlendirildi',
        });
      }

      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: { stage: finalStage, cardWorkCompletedAt: now, cardWorkCompletedById: user.id },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'CARD_WORK_COMPLETED',
        batchId,
        note: dto.note?.trim() || null,
        data: { incompleteCardCount: incomplete.length, startedAt: batch.cardWorkStartedAt },
      });
      await this.audit.log(ctx, 'CARD_WORK_COMPLETE', 'PurchaseBatch', batchId, undefined, { by: user.id, incomplete: incomplete.length }, tx);
      return updated;
    });
  }

  // ───────────────────────── Dış kabul seferi ─────────────────────────

  async createTrip(user: AuthUser, ctx: AuditContext, batchId: string, dto: CreateTripDto) {
    const assigneeIds = await this.resolveStaffIds(dto.assigneeId, dto.assigneeIds, 'preaccept.write', 'dış kabul görevlisi');
    if (assigneeIds.length === 0) throw new BadRequestException('En az bir dış kabul görevlisi seçilmeli');
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      if (batch.status === 'CANCELLED') throw new BadRequestException('İptal edilmiş belge için sefer açılamaz');
      if (!batch.cardWorkCompletedAt) {
        throw new BadRequestException('Ürün kartları tamamlanmadan dış kabul seferi görevlendirilemez');
      }
      const remaining = batch.items.reduce((s, i) => s + Math.max(0, i.expectedQty - i.receivedQty), 0);
      if (remaining <= 0) throw new BadRequestException('Bu belgede dış kabul edilecek ürün kalmadı');

      const trip = await tx.preAcceptTrip.create({
        data: {
          batchId,
          assignedToId: assigneeIds[0],
          assigneeIds,
          assignedById: user.id,
          destinationName: dto.destinationName.trim(),
          destinationNote: dto.destinationNote?.trim() || null,
          vehiclePlate: dto.vehiclePlate?.trim().toUpperCase() || null,
          driverName: dto.driverName?.trim() || null,
        },
      });
      if (stageIndex(batch.stage) < stageIndex('PRE_ACCEPT')) {
        await tx.purchaseBatch.update({ where: { id: batchId }, data: { stage: 'PRE_ACCEPT' } });
      }
      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_CREATED',
        batchId,
        tripId: trip.id,
        targetUserId: assigneeIds[0],
        data: { assigneeIds, destinationName: trip.destinationName, destinationNote: trip.destinationNote, vehiclePlate: trip.vehiclePlate, driverName: trip.driverName },
      });
      await this.audit.log(ctx, 'CREATE', 'PreAcceptTrip', trip.id, undefined, trip, tx);
      return trip;
    });
  }

  async getTrip(id: string) {
    const t = await this.prisma.preAcceptTrip.findUnique({
      where: { id },
      include: {
        batch: {
          include: {
            items: {
              orderBy: { id: 'asc' },
              include: {
                variant: {
                  include: {
                    product: { select: { id: true, name: true, status: true, categoryId: true, imageUrl: true } },
                    barcodes: true,
                    equivalenceGroup: { select: { id: true, altCode: true, canonicalName: true, status: true } },
                  },
                },
                substitutions: {
                  orderBy: { createdAt: 'desc' },
                  include: {
                    offeredVariant: {
                      include: { product: { select: { id: true, name: true } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!t) throw new NotFoundException('Sefer bulunamadı');
    const [units, names, categoryPaths, total, waiting, extraCount, substituteCount] = await Promise.all([
      this.prisma.unit.findMany({
        where: { preAcceptTripId: id, status: { not: 'CANCELLED' } },
        orderBy: { erpSerial: 'desc' },
        take: 500,
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true } },
              equivalenceGroup: { select: { altCode: true, status: true } },
            },
          },
        },
      }),
      this.userNames([
        t.assignedToId,
        ...(t.assigneeIds ?? []),
        t.assignedById,
        t.handedOverToId,
        ...(t.receiverIds ?? []),
        t.handedOverById,
        t.rejectedById,
      ]),
      loadCategoryPathMap(this.prisma),
      this.prisma.unit.count({ where: { preAcceptTripId: id, status: { not: 'CANCELLED' } } }),
      this.prisma.unit.count({ where: { preAcceptTripId: id, status: 'PRE_ACCEPTED' } }),
      this.prisma.unit.count({ where: { preAcceptTripId: id, receiptKind: 'EXTRA', status: { not: 'CANCELLED' } } }),
      this.prisma.unit.count({ where: { preAcceptTripId: id, receiptKind: 'SUBSTITUTE', status: { not: 'CANCELLED' } } }),
    ]);

    const plannedItems = t.batch.items.filter((i) => !i.replacesItemId);
    const plannedExpected = plannedItems.reduce((s, i) => s + i.expectedQty, 0);
    const plannedReceived = plannedItems.reduce((s, i) => s + i.receivedQty, 0);
    const plannedShortage = plannedItems.reduce((s, i) => s + i.shortageQty, 0);

    return {
      ...t,
      statusLabel: TRIP_STATUS_TR[t.status],
      assignedTo: this.person(names, t.assignedToId),
      assignees: this.people(names, t.assigneeIds, t.assignedToId),
      assignedBy: this.person(names, t.assignedById),
      handedOverTo: this.person(names, t.handedOverToId),
      receivers: this.people(names, t.receiverIds, t.handedOverToId),
      rejectedBy: this.person(names, t.rejectedById),
      counts: {
        preAccepted: total,
        goodsReceived: total - waiting,
        waitingGoodsReceipt: waiting,
        extra: extraCount,
        substitute: substituteCount,
        plannedExpected,
        plannedReceived,
        plannedShortage,
      },
      batch: {
        ...t.batch,
        items: t.batch.items.map((i) => ({
          ...i,
          expectedUnitPrice: i.expectedUnitPrice ? Number(i.expectedUnitPrice) : null,
          substitutions: i.substitutions.map((sub) => ({
            ...sub,
            originalPrice: sub.originalPrice ? Number(sub.originalPrice) : null,
            offeredPrice: sub.offeredPrice ? Number(sub.offeredPrice) : null,
            priceDiff: sub.priceDiff ? Number(sub.priceDiff) : null,
          })),
          variant: {
            ...i.variant,
            listPrice: i.variant.listPrice ? Number(i.variant.listPrice) : null,
            salePrice: i.variant.salePrice ? Number(i.variant.salePrice) : null,
            product: { ...i.variant.product, categoryPath: categoryPaths.get(i.variant.product.categoryId) ?? [] },
          },
        })),
      },
      units: units.map((u) => ({
        id: u.id,
        erpSerial: u.erpSerial.trim(),
        barcodeCode: u.barcodeCode,
        originalBarcodeCode: u.originalBarcodeCode ?? u.barcodeCode,
        altCode: u.variant.equivalenceGroup?.status === 'ACTIVE' ? u.variant.equivalenceGroup.altCode : null,
        receiptKind: u.receiptKind,
        extraNote: u.extraNote,
        status: u.status,
        preAcceptedAt: u.preAcceptedAt,
        goodsReceivedAt: u.goodsReceivedAt,
        productId: u.variant.product.id,
        productName: u.variant.product.name,
        sku: u.variant.sku,
      })),
    };
  }

  private async loadTripForUpdate(tx: Tx, tripId: string) {
    const trip = await tx.preAcceptTrip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Sefer bulunamadı');
    return trip;
  }

  /** Eksik işaretlenen her kalem için yerine ikame ürün alınıp alınmadığını doğrular. */
  private async assertNoUnresolvedShortages(tx: Tx, batchId: string) {
    const items = await tx.purchaseBatchItem.findMany({
      where: { batchId },
      include: { variant: { include: { product: { select: { name: true } } } } },
    });
    const unresolved = items
      .filter((i) => !i.replacesItemId && i.shortageQty > 0)
      .filter((i) => {
        const subQty = items
          .filter((s) => s.replacesItemId === i.id)
          .reduce((sum, s) => sum + s.receivedQty, 0);
        return subQty < i.shortageQty;
      });
    if (unresolved.length > 0) {
      const names = unresolved.map((i) => i.variant.product.name).join(', ');
      throw new BadRequestException(
        `Eksik işaretlenen ürünler (${names}) için ikame ürün alınmadan dış kabul bitirilemez ve depodan ayrılınamaz.`,
      );
    }
  }

  async transitionTrip(user: AuthUser, ctx: AuditContext, tripId: string, dto: TripTransitionDto) {
    const rule = TRIP_TRANSITIONS[dto.action];
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      await this.lockBatch(tx, trip.batchId);

      if (!canActOnTrip(rule.actor, trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException(
          rule.actor === 'ASSIGNEE'
            ? 'Bu işlemi yalnızca seferin görevlisi yapabilir'
            : rule.actor === 'RECEIVER'
              ? 'Bu işlemi yalnızca ürünleri teslim alan depo elemanı yapabilir'
              : 'Bu işlem için yetkiniz yok',
        );
      }
      const err = checkTransition(dto.action, trip.status);
      if (err) throw new BadRequestException(err);
      if ((dto.action === 'ACCEPT' || dto.action === 'RECEIVER_ACCEPT') && trip.rejectionStatus === 'PENDING_APPROVAL') {
        throw new BadRequestException('Bu görev için red talebi onay bekliyor');
      }

      const now = new Date();
      const data: Prisma.PreAcceptTripUpdateManyMutationInput = { status: rule.to };
      if (rule.stampField) (data as Record<string, unknown>)[rule.stampField] = now;
      let targetUserId: string | null = null;
      const eventData: Record<string, unknown> = {};
      let batchStage: BatchStage | undefined;

      switch (dto.action) {
        case 'FINISH_PRE_ACCEPT': {
          const count = await tx.unit.count({ where: { preAcceptTripId: tripId } });
          if (count === 0) throw new BadRequestException('Hiç ürün okutulmadan dış kabul bitirilemez');
          await this.assertNoUnresolvedShortages(tx, trip.batchId);
          eventData.preAcceptedCount = count;
          break;
        }
        case 'LOAD_AND_LEAVE':
          await this.assertNoUnresolvedShortages(tx, trip.batchId);
          batchStage = 'IN_TRANSIT';
          eventData.unitCount = await tx.unit.count({ where: { preAcceptTripId: tripId } });
          break;
        case 'ARRIVE_WAREHOUSE': {
          const receiverIds = await this.resolveStaffIds(
            dto.handedOverToId,
            dto.receiverIds,
            'goods_receipt.write',
            'iç kabul',
          );
          if (receiverIds.length === 0) throw new BadRequestException('Ürünleri teslim alan depo elemanı seçilmeli');
          data.handedOverToId = receiverIds[0];
          data.receiverIds = receiverIds;
          data.handedOverById = user.id;
          data.handedOverAt = now;
          targetUserId = receiverIds[0];
          eventData.receiverIds = receiverIds;
          eventData.unitCount = await tx.unit.count({ where: { preAcceptTripId: tripId } });
          break;
        }
        case 'RECEIVER_ACCEPT':
          batchStage = 'GOODS_RECEIVING';
          break;
        case 'FINISH_GOODS_RECEIPT': {
          const waiting = await tx.unit.findMany({
            where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' },
            select: { erpSerial: true },
            orderBy: { erpSerial: 'asc' },
          });
          const note = dto.note?.trim();
          if (waiting.length > 0 && !note) {
            throw new BadRequestException(
              `${waiting.length} ürün İç Kabulde okutulmadı. Eksik ürünler için açıklama girmeden tamamlanamaz.`,
            );
          }
          data.completionNote = note || null;
          eventData.missingCount = waiting.length;
          eventData.missingSerials = waiting.map((w) => w.erpSerial.trim()).slice(0, 200);
          break;
        }
        case 'CANCEL':
          if (!dto.note?.trim()) throw new BadRequestException('Sefer iptali için gerekçe zorunludur');
          data.completionNote = dto.note.trim();
          break;
        default:
          break;
      }

      // İyimser eşzamanlılık: durum bu arada değiştiyse güncelleme yapılmaz.
      const res = await tx.preAcceptTrip.updateMany({ where: { id: tripId, status: { in: rule.from } }, data });
      if (res.count !== 1) throw new BadRequestException('Sefer durumu başka biri tarafından değiştirildi, sayfayı yenileyin');

      await this.event(tx, {
        actorId: user.id,
        eventType: `TRIP_${dto.action}`,
        batchId: trip.batchId,
        tripId,
        targetUserId,
        note: dto.note?.trim() || null,
        data: { from: trip.status, to: rule.to, ...eventData },
      });
      await this.audit.log(
        ctx,
        'TRIP_TRANSITION',
        'PreAcceptTrip',
        tripId,
        { status: trip.status },
        { status: rule.to, action: dto.action, ...eventData },
        tx,
      );

      // Parti aşaması
      const batch = await tx.purchaseBatch.findUniqueOrThrow({ where: { id: trip.batchId }, include: { items: true } });
      if (dto.action === 'FINISH_GOODS_RECEIPT') {
        const allReceived = batch.items.every((i) => i.goodsReceivedQty >= i.expectedQty);
        const stillOpenTrip = await tx.preAcceptTrip.count({
          where: { batchId: trip.batchId, id: { not: tripId }, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        });
        if (allReceived) batchStage = 'GOODS_RECEIVED';
        else if (stillOpenTrip === 0) batchStage = 'CARDS_DONE'; // yeni sefer planlanabilir
      }
      if (dto.action === 'CANCEL') {
        const otherActive = await tx.preAcceptTrip.count({
          where: { batchId: trip.batchId, id: { not: tripId }, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        });
        const anyUnits = await tx.unit.count({ where: { purchaseBatchId: trip.batchId } });
        if (otherActive === 0 && anyUnits === 0 && batch.stage === 'PRE_ACCEPT') batchStage = 'CARDS_DONE';
      }
      if (batchStage && batchStage !== batch.stage) {
        // IN_TRANSIT / GOODS_RECEIVING gibi ilerleme aşamaları geriye gitmez (CARDS_DONE, iptal/yeni sefer hariç)
        const forward = stageIndex(batchStage) > stageIndex(batch.stage);
        const allowedBack = batchStage === 'CARDS_DONE';
        if (forward || allowedBack) await tx.purchaseBatch.update({ where: { id: batch.id }, data: { stage: batchStage } });
      }

      await this.audit.log(ctx, `TRIP_${dto.action}`, 'PreAcceptTrip', tripId, { status: trip.status }, { status: rule.to }, tx);
      return tx.preAcceptTrip.findUniqueOrThrow({ where: { id: tripId } });
    });
  }

  // ───────────────────────── Dış kabul okutma (ERP seri üretimi) ─────────────────────────

  async preAccept(user: AuthUser, ctx: AuditContext, tripId: string, dto: PreAcceptDto) {
    return this.prisma.$transaction(
      async (tx) => {
        const trip = await this.loadTripForUpdate(tx, tripId);
        await this.lockBatch(tx, trip.batchId);
        if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu seferin dış kabulünü yalnızca görevli personel yapabilir');
        }
        if (trip.status !== 'AT_SUPPLIER' && trip.status !== 'PRE_ACCEPTING') {
          throw new BadRequestException(
            `Dış kabul okutması için önce "Tedarikçi deposuna vardım" denmeli (sefer durumu: ${TRIP_STATUS_TR[trip.status]})`,
          );
        }

        const batch = await tx.purchaseBatch.findUnique({
          where: { id: trip.batchId },
          include: {
            items: {
              include: {
                variant: {
                  include: {
                    product: { select: { id: true, name: true } },
                    barcodes: true,
                    equivalenceGroup: { select: { altCode: true, status: true } },
                  },
                },
              },
            },
          },
        });
        if (!batch) throw new NotFoundException('Alım partisi bulunamadı');
        if (batch.status === 'CANCELLED') throw new BadRequestException('İptal edilmiş partiden dış kabul yapılamaz');

        const qtyByItemId = new Map<string, { qty: number; serials: string[] }>();
        for (const line of dto.items) {
          let item = line.batchItemId ? batch.items.find((i) => i.id === line.batchItemId) : undefined;
          if (!item && line.barcode) {
            const code = normalizeBarcode(line.barcode);
            item = batch.items.find(
              (i) =>
                i.barcodeCode === code ||
                i.variant.barcodes.some((b) => b.code === code) ||
                i.variant.sku === code.toUpperCase(),
            );
          }
          if (!item) {
            throw new BadRequestException(
              line.barcode ? `Okutulan kod (${line.barcode}) bu alım partisinde bulunamadı` : 'Geçersiz parti kalemi',
            );
          }
          const prev = qtyByItemId.get(item.id) ?? { qty: 0, serials: [] };
          prev.qty += line.qty;
          if (line.manufacturerSerials?.length) prev.serials.push(...line.manufacturerSerials);
          qtyByItemId.set(item.id, prev);
        }

        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();

        // Dış kabulün ilk okutması otomatik "dış kabul başladı" sayılır.
        if (trip.status === 'AT_SUPPLIER') {
          await tx.preAcceptTrip.update({ where: { id: tripId }, data: { status: 'PRE_ACCEPTING', preAcceptStartedAt: now } });
          await this.event(tx, {
            actorId: user.id,
            eventType: 'TRIP_START_PRE_ACCEPT',
            batchId: batch.id,
            tripId,
            note: 'İlk ürün okutulurken otomatik başlatıldı',
            data: { from: 'AT_SUPPLIER', to: 'PRE_ACCEPTING', auto: true },
          });
        }

        const unitsToInsert: Array<{
          variantId: string;
          purchaseBatchId: string;
          purchaseBatchItemId: string;
          originalBarcodeCode: string;
          barcodeCode: string;
          manufacturerSerial: string | null;
          status: 'PRE_ACCEPTED';
          locationId: string;
          preAcceptedAt: Date;
          preAcceptedById: string;
          preAcceptTripId: string;
        }> = [];
        const summary: { productName: string; qty: number }[] = [];

        for (const [itemId, req] of qtyByItemId.entries()) {
          const item = batch.items.find((i) => i.id === itemId)!;
          const remaining = item.expectedQty - item.receivedQty - item.shortageQty;
          if (req.qty > remaining) {
            throw new BadRequestException(
              `${item.variant.product.name} (${item.barcodeCode}) için kalan adet ${remaining}, istenen ${req.qty}`,
            );
          }
          for (let idx = 0; idx < req.qty; idx++) {
            unitsToInsert.push({
              variantId: item.variantId,
              purchaseBatchId: batch.id,
              purchaseBatchItemId: item.id,
              originalBarcodeCode: item.barcodeCode ?? '',
              barcodeCode: item.barcodeCode ?? '',
              manufacturerSerial: req.serials[idx]?.trim() || null,
              status: 'PRE_ACCEPTED',
              locationId: transit.id,
              preAcceptedAt: now,
              preAcceptedById: user.id,
              preAcceptTripId: tripId,
            });
          }
          const nextReceived = item.receivedQty + req.qty;
          const nextResStatus =
            nextReceived + item.shortageQty >= item.expectedQty && item.resolutionStatus === 'OPEN'
              ? ('COMPLETED' as const)
              : undefined;
          await tx.purchaseBatchItem.update({
            where: { id: item.id },
            data: {
              receivedQty: { increment: req.qty },
              ...(nextResStatus ? { resolutionStatus: nextResStatus } : {}),
            },
          });
          item.receivedQty += req.qty;
          summary.push({ productName: item.variant.product.name, qty: req.qty });
        }

        let createdUnits: Array<{
          id: string;
          erpSerial: string;
          purchaseBatchItemId: string | null;
          status: any;
          createdAt: Date;
        }> = [];

        if (unitsToInsert.length > 0) {
          createdUnits = await tx.unit.createManyAndReturn({
            data: unitsToInsert,
            select: {
              id: true,
              erpSerial: true,
              purchaseBatchItemId: true,
              status: true,
              createdAt: true,
            },
          });

          await tx.stockMovement.createMany({
            data: createdUnits.map((u) => ({
              unitId: u.id,
              type: 'RECEIPT' as const,
              toLocationId: transit.id,
              userId: user.id,
              refType: 'PRE_ACCEPT_TRIP',
              refId: tripId,
              note: dto.note?.trim() || `Dış kabul: ${batch.referenceNo} / ${trip.destinationName}`,
            })),
          });
        }

        const itemMap = new Map(batch.items.map((i) => [i.id, i]));
        const created = createdUnits.map((u) => {
          const item = u.purchaseBatchItemId ? itemMap.get(u.purchaseBatchItemId) : undefined;
          const eq = item?.variant.equivalenceGroup;
          return {
            id: u.id,
            erpSerial: u.erpSerial.trim(),
            barcodeCode: item?.barcodeCode ?? '',
            altCode: eq?.status === 'ACTIVE' ? eq.altCode : undefined,
            productName: item?.variant.product.name ?? 'Bilinmeyen Ürün',
            variantSku: item?.variant.sku ?? '',
            status: u.status,
            createdAt: u.createdAt,
          };
        });

        const allDone = batch.items
          .filter((i) => !i.replacesItemId)
          .every((i) => i.receivedQty + i.shortageQty >= i.expectedQty);
        await tx.purchaseBatch.update({
          where: { id: batch.id },
          data: {
            status: allDone ? 'COMPLETED' : 'RECEIVING',
            ...(stageIndex(batch.stage) < stageIndex('PRE_ACCEPT') ? { stage: 'PRE_ACCEPT' } : {}),
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'PRE_ACCEPT_SCAN',
          batchId: batch.id,
          tripId,
          note: dto.note?.trim() || null,
          data: {
            count: created.length,
            firstSerial: created[0]?.erpSerial,
            lastSerial: created[created.length - 1]?.erpSerial,
            items: summary,
          },
        });
        await this.audit.log(
          ctx,
          'PRE_ACCEPT',
          'PurchaseBatch',
          batch.id,
          undefined,
          { tripId, createdCount: created.length, serials: created.map((u) => u.erpSerial) },
          tx,
        );

        return {
          batchId: batch.id,
          tripId,
          referenceNo: batch.referenceNo,
          batchStatus: allDone ? 'COMPLETED' : 'RECEIVING',
          createdCount: created.length,
          createdUnits: created,
        };
      },
      { timeout: 60_000 },
    );
  }

  async preAcceptRemaining(user: AuthUser, ctx: AuditContext, tripId: string) {
    const trip = await this.prisma.preAcceptTrip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Sefer bulunamadı');
    const batch = await this.getBatchOrThrow(this.prisma, trip.batchId);
    const items = batch.items
      .filter((i) => !i.replacesItemId && i.expectedQty - i.receivedQty - i.shortageQty > 0)
      .map((i) => ({ batchItemId: i.id, qty: i.expectedQty - i.receivedQty - i.shortageQty }));
    if (items.length === 0) throw new BadRequestException('Dış kabul edilecek kalan ürün yok');
    return this.preAccept(user, ctx, tripId, { items, note: `Parti kalanı toplu dış kabul (${batch.referenceNo})` });
  }

  // ───────────────────────── İç Kabul (ERP seri okutarak) ─────────────────────────

  async goodsReceiptScan(user: AuthUser, ctx: AuditContext, tripId: string, dto: GoodsReceiptScanDto) {
    const serial = dto.erpSerial.trim();
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Bu seferin ürünlerini yalnızca teslim alan depo elemanı İç Kabul edebilir');
      }
      if (trip.status !== 'RECEIVING') {
        throw new BadRequestException(
          trip.status === 'HANDED_OVER'
            ? 'Önce "Teslimatı Aldım" onayı verilmeli'
            : `Bu sefer İç Kabul okutmasına uygun değil (${TRIP_STATUS_TR[trip.status]})`,
        );
      }

      const unit = await tx.unit.findUnique({
        where: { erpSerial: serial },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!unit) throw new NotFoundException(`ERP seri numarası bulunamadı: ${serial}`);
      if (unit.preAcceptTripId !== tripId) {
        throw new BadRequestException(
          unit.preAcceptTripId
            ? `Bu ürün (${serial}) başka bir seferin ürünü; bu sefer için okutulamaz`
            : `Bu ürün (${serial}) bir dış kabul seferine bağlı değil`,
        );
      }
      if (unit.status !== 'PRE_ACCEPTED') {
        throw new BadRequestException(
          `Bu ürün (${serial}) zaten İç Kabul edilmiş${unit.goodsReceivedAt ? ` (${unit.goodsReceivedAt.toLocaleString('tr-TR')})` : ''}`,
        );
      }

      const mk = await this.ensureGoodsReceiptLocation(tx);
      const now = new Date();
      const res = await tx.unit.updateMany({
        where: { id: unit.id, status: 'PRE_ACCEPTED', preAcceptTripId: tripId },
        data: { status: 'STAGING', locationId: mk.id, goodsReceivedAt: now, goodsReceivedById: user.id },
      });
      if (res.count !== 1) throw new BadRequestException('Bu ürün az önce başka bir işlemle kabul edildi');

      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: 'TRANSFER',
          fromLocationId: unit.locationId,
          toLocationId: mk.id,
          userId: user.id,
          refType: 'GOODS_RECEIPT',
          refId: tripId,
          note: 'İç Kabul: İç Kabul Deposuna alındı',
        },
      });
      if (unit.purchaseBatchItemId) {
        await tx.purchaseBatchItem.update({ where: { id: unit.purchaseBatchItemId }, data: { goodsReceivedQty: { increment: 1 } } });
      }

      if (!trip.goodsReceiveStartedAt) {
        await tx.preAcceptTrip.update({ where: { id: tripId }, data: { goodsReceiveStartedAt: now } });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'GOODS_RECEIPT_STARTED',
          batchId: trip.batchId,
          tripId,
          note: 'İlk ERP seri okutuldu',
        });
      }
      await this.audit.log(ctx, 'GOODS_RECEIPT', 'Unit', unit.id, { status: 'PRE_ACCEPTED' }, { status: 'STAGING', tripId }, tx);

      const [total, waiting] = await Promise.all([
        tx.unit.count({ where: { preAcceptTripId: tripId, status: { not: 'CANCELLED' } } }),
        tx.unit.count({ where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' } }),
      ]);
      return {
        unit: {
          id: unit.id,
          erpSerial: serial,
          productName: unit.variant.product.name,
          barcodeCode: unit.barcodeCode,
          receiptKind: unit.receiptKind,
          extraNote: unit.extraNote,
          goodsReceivedAt: now,
        },
        progress: { total, received: total - waiting, waiting },
      };
    });
  }

  /** Test/deneme ve hızlı kabul için seferdeki tüm bekleyen PRE_ACCEPTED ürünleri tek seferde İç Kabul eder. */
  async goodsReceiptScanAll(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Bu seferin ürünlerini yalnızca teslim alan depo elemanı İç Kabul edebilir');
      }
      if (trip.status !== 'RECEIVING') {
        throw new BadRequestException(
          trip.status === 'HANDED_OVER'
            ? 'Önce "Teslimatı Aldım" onayı verilmeli'
            : `Bu sefer İç Kabul okutmasına uygun değil (${TRIP_STATUS_TR[trip.status]})`,
        );
      }

      const waitingUnits = await tx.unit.findMany({
        where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' },
        select: { id: true, locationId: true, purchaseBatchItemId: true },
      });
      if (waitingUnits.length === 0) {
        throw new BadRequestException('İç kabul bekleyen ürün kalmadı');
      }

      const mk = await this.ensureGoodsReceiptLocation(tx);
      const now = new Date();
      const unitIds = waitingUnits.map((u) => u.id);

      await tx.unit.updateMany({
        where: { id: { in: unitIds }, status: 'PRE_ACCEPTED', preAcceptTripId: tripId },
        data: { status: 'STAGING', locationId: mk.id, goodsReceivedAt: now, goodsReceivedById: user.id },
      });

      await tx.stockMovement.createMany({
        data: waitingUnits.map((u) => ({
          unitId: u.id,
          type: 'TRANSFER' as const,
          fromLocationId: u.locationId,
          toLocationId: mk.id,
          userId: user.id,
          refType: 'GOODS_RECEIPT',
          refId: tripId,
          note: 'Toplu İç Kabul: İç Kabul Deposuna alındı',
        })),
      });

      const byItem = new Map<string, number>();
      for (const u of waitingUnits) {
        if (u.purchaseBatchItemId) {
          byItem.set(u.purchaseBatchItemId, (byItem.get(u.purchaseBatchItemId) ?? 0) + 1);
        }
      }
      for (const [itemId, count] of byItem.entries()) {
        await tx.purchaseBatchItem.update({
          where: { id: itemId },
          data: { goodsReceivedQty: { increment: count } },
        });
      }

      if (!trip.goodsReceiveStartedAt) {
        await tx.preAcceptTrip.update({ where: { id: tripId }, data: { goodsReceiveStartedAt: now } });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'GOODS_RECEIPT_STARTED',
          batchId: trip.batchId,
          tripId,
          note: `Toplu iç kabul ile ${waitingUnits.length} ürün okutuldu`,
        });
      }
      await this.audit.log(
        ctx,
        'GOODS_RECEIPT_SCAN_ALL',
        'PreAcceptTrip',
        tripId,
        { waitingCount: waitingUnits.length },
        { scannedCount: waitingUnits.length },
        tx,
      );

      const [total, waiting] = await Promise.all([
        tx.unit.count({ where: { preAcceptTripId: tripId, status: { not: 'CANCELLED' } } }),
        tx.unit.count({ where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' } }),
      ]);
      return {
        scannedCount: waitingUnits.length,
        progress: { total, received: total - waiting, waiting },
      };
    });
  }

  // ───────────────────────── Görev Reddetme ve Onay ─────────────────────────

  async rejectBatchAssignment(user: AuthUser, ctx: AuditContext, batchId: string, reason: string) {
    const trimmed = reason.trim();
    if (trimmed.length < 3) throw new BadRequestException('Red nedeni en az 3 karakter olmalıdır');
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      this.assertBatchAssignee(user, batch);
      if (batch.stage !== 'ASSIGNED' || batch.assignmentAcceptedAt) {
        throw new BadRequestException('Kabul edilmiş veya başlamış görev reddedilemez');
      }
      if (batch.assignmentRejectionStatus === 'PENDING_APPROVAL') {
        throw new BadRequestException('Bu görev için zaten onay bekleyen bir red talebi var');
      }
      const now = new Date();
      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: {
          assignmentRejectionStatus: 'PENDING_APPROVAL',
          assignmentRejectedAt: now,
          assignmentRejectedById: user.id,
          assignmentRejectionReason: trimmed,
        },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_ASSIGNMENT_REJECTED',
        batchId,
        note: trimmed,
      });
      await this.audit.log(ctx, 'REJECT_ASSIGNMENT', 'PurchaseBatch', batchId, undefined, { reason: trimmed }, tx);
      return updated;
    });
  }

  async approveBatchRejection(user: AuthUser, ctx: AuditContext, batchId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      if (batch.assignmentRejectionStatus !== 'PENDING_APPROVAL') {
        throw new BadRequestException('Bu görev için onay bekleyen red talebi yok');
      }
      if (batch.assignedById !== user.id && !this.isManager(user)) {
        throw new ForbiddenException('Red talebini yalnızca görevi atayan kişi veya yönetici onaylayabilir');
      }
      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: {
          assignedToId: null,
          assignmentAcceptedAt: null,
          assignmentRejectionStatus: 'APPROVED',
          stage: 'IMPORTED',
        },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_REJECTION_APPROVED',
        batchId,
        targetUserId: batch.assignmentRejectedById ?? batch.assignedToId,
        note: batch.assignmentRejectionReason,
      });
      await this.audit.log(
        ctx,
        'APPROVE_BATCH_REJECTION',
        'PurchaseBatch',
        batchId,
        { assignedToId: batch.assignedToId },
        { assignedToId: null, status: 'APPROVED' },
        tx,
      );
      return updated;
    });
  }

  async rejectTripTask(user: AuthUser, ctx: AuditContext, tripId: string, reason: string) {
    const trimmed = reason.trim();
    if (trimmed.length < 3) throw new BadRequestException('Red nedeni en az 3 karakter olmalıdır');
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      await this.lockBatch(tx, trip.batchId);
      if (trip.rejectionStatus === 'PENDING_APPROVAL') {
        throw new BadRequestException('Bu sefer görevi için zaten onay bekleyen bir red talebi var');
      }

      let target: 'PRE_ACCEPT' | 'GOODS_RECEIPT';
      if (trip.status === 'ASSIGNED') {
        if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu görevi yalnızca atanan dış kabul personeli reddedebilir');
        }
        target = 'PRE_ACCEPT';
      } else if (trip.status === 'HANDED_OVER') {
        if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu görevi yalnızca teslim alan depo personeli reddedebilir');
        }
        target = 'GOODS_RECEIPT';
      } else {
        throw new BadRequestException('Yalnızca henüz kabul edilmemiş görevler reddedilebilir');
      }

      const now = new Date();
      const updated = await tx.preAcceptTrip.update({
        where: { id: tripId },
        data: {
          rejectionStatus: 'PENDING_APPROVAL',
          rejectedAt: now,
          rejectedById: user.id,
          rejectionReason: trimmed,
          rejectionTarget: target,
        },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_TASK_REJECTED',
        batchId: trip.batchId,
        tripId,
        note: trimmed,
        data: { target },
      });
      await this.audit.log(ctx, 'REJECT_TRIP_TASK', 'PreAcceptTrip', tripId, undefined, { target, reason: trimmed }, tx);
      return updated;
    });
  }

  async approveTripRejection(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      await this.lockBatch(tx, trip.batchId);
      if (trip.rejectionStatus !== 'PENDING_APPROVAL' || !trip.rejectionTarget) {
        throw new BadRequestException('Bu sefer için onay bekleyen red talebi yok');
      }

      const isPreAccept = trip.rejectionTarget === 'PRE_ACCEPT';
      const assignerId = isPreAccept ? trip.assignedById : (trip.handedOverById ?? trip.assignedToId);
      if (assignerId !== user.id && !this.isManager(user)) {
        throw new ForbiddenException('Red talebini yalnızca görevi atayan kişi veya yönetici onaylayabilir');
      }

      const rejectedUserId = trip.rejectedById;
      if (isPreAccept) {
        const current = trip.assigneeIds?.length ? trip.assigneeIds : [trip.assignedToId];
        const remaining = rejectedUserId ? current.filter((id) => id !== rejectedUserId) : [];

        if (remaining.length > 0) {
          const updated = await tx.preAcceptTrip.update({
            where: { id: tripId },
            data: {
              assignedToId: remaining[0],
              assigneeIds: remaining,
              rejectionStatus: null,
              rejectedAt: null,
              rejectedById: null,
              rejectionReason: null,
              rejectionTarget: null,
            },
          });
          await this.event(tx, {
            actorId: user.id,
            eventType: 'TRIP_REJECTION_APPROVED',
            batchId: trip.batchId,
            tripId,
            targetUserId: rejectedUserId,
            note: trip.rejectionReason,
            data: { remainingAssignees: remaining },
          });
          return updated;
        }

        const updated = await tx.preAcceptTrip.update({
          where: { id: tripId },
          data: {
            status: 'CANCELLED',
            rejectionStatus: 'APPROVED',
            completionNote: `Red onaylandı: ${trip.rejectionReason ?? ''}`.trim(),
          },
        });
        const openTrips = await tx.preAcceptTrip.count({
          where: { batchId: trip.batchId, id: { not: tripId }, status: { not: 'CANCELLED' } },
        });
        if (openTrips === 0) {
          await tx.purchaseBatch.update({ where: { id: trip.batchId }, data: { stage: 'CARDS_DONE' } });
        }
        await this.event(tx, {
          actorId: user.id,
          eventType: 'TRIP_REJECTION_APPROVED',
          batchId: trip.batchId,
          tripId,
          targetUserId: rejectedUserId,
          note: trip.rejectionReason,
          data: { cancelled: true },
        });
        return updated;
      }

      // GOODS_RECEIPT rejection approval
      const currentReceivers = trip.receiverIds?.length
        ? trip.receiverIds
        : trip.handedOverToId
          ? [trip.handedOverToId]
          : [];
      const remainingReceivers = rejectedUserId ? currentReceivers.filter((id) => id !== rejectedUserId) : [];

      if (remainingReceivers.length > 0) {
        const updated = await tx.preAcceptTrip.update({
          where: { id: tripId },
          data: {
            handedOverToId: remainingReceivers[0],
            receiverIds: remainingReceivers,
            rejectionStatus: null,
            rejectedAt: null,
            rejectedById: null,
            rejectionReason: null,
            rejectionTarget: null,
          },
        });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'TRIP_REJECTION_APPROVED',
          batchId: trip.batchId,
          tripId,
          targetUserId: rejectedUserId,
          note: trip.rejectionReason,
          data: { remainingReceivers },
        });
        return updated;
      }

      const updated = await tx.preAcceptTrip.update({
        where: { id: tripId },
        data: {
          status: 'IN_TRANSIT',
          handedOverToId: null,
          receiverIds: [],
          handedOverAt: null,
          arrivedAtWarehouseAt: null,
          rejectionStatus: 'APPROVED',
        },
      });
      await tx.purchaseBatch.updateMany({
        where: { id: trip.batchId, stage: 'GOODS_RECEIVING' },
        data: { stage: 'IN_TRANSIT' },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_REJECTION_APPROVED',
        batchId: trip.batchId,
        tripId,
        targetUserId: rejectedUserId,
        note: trip.rejectionReason,
        data: { revertedToInTransit: true },
      });
      return updated;
    });
  }

  // ───────────────────────── Görevlerim ─────────────────────────

  async myTasks(user: AuthUser, query?: { scope?: 'all' | 'me'; staffId?: string }) {
    const isManager = user.permissions.includes('user.manage');
    const canAssign = user.permissions.includes('batch.assign') || isManager;
    // Yönetici varsayılan olarak tüm personellerin görevlerini görür; scope 'me' verilirse sadece kendine atananları görür.
    const scopeAll = isManager && query?.scope !== 'me';
    const filterStaffId = query?.staffId?.trim() || null;

    const [cardBatches, assigneeTrips, receiverTrips, batchesAwaitingTrip, batchesAwaitingAssign] = await Promise.all([
      this.prisma.purchaseBatch.findMany({
        where: {
          ...(scopeAll
            ? filterStaffId
              ? { assignedToId: filterStaffId }
              : { assignedToId: { not: null } }
            : {
                OR: [
                  { assignedToId: user.id },
                  { assignedById: user.id, assignmentRejectionStatus: 'PENDING_APPROVAL' },
                ],
              }),
          stage: { in: ['ASSIGNED', 'CARD_WORK'] },
          status: { not: 'CANCELLED' },
        },
        orderBy: { assignedAt: 'asc' },
        include: {
          items: { select: { expectedQty: true } },
        },
      }),
      this.prisma.preAcceptTrip.findMany({
        where: {
          ...(scopeAll
            ? filterStaffId
              ? { OR: [{ assignedToId: filterStaffId }, { assigneeIds: { has: filterStaffId } }] }
              : {}
            : {
                OR: [
                  { assignedToId: user.id },
                  { assigneeIds: { has: user.id } },
                  { assignedById: user.id, rejectionStatus: 'PENDING_APPROVAL', rejectionTarget: 'PRE_ACCEPT' },
                ],
              }),
          status: { notIn: ['COMPLETED', 'CANCELLED', 'HANDED_OVER', 'RECEIVING'] },
        },
        orderBy: { assignedAt: 'asc' },
        include: {
          batch: { select: { referenceNo: true, supplierName: true } },
        },
      }),
      this.prisma.preAcceptTrip.findMany({
        where: {
          ...(scopeAll
            ? filterStaffId
              ? { OR: [{ handedOverToId: filterStaffId }, { receiverIds: { has: filterStaffId } }] }
              : {}
            : {
                OR: [
                  { handedOverToId: user.id },
                  { receiverIds: { has: user.id } },
                  { handedOverById: user.id, rejectionStatus: 'PENDING_APPROVAL', rejectionTarget: 'GOODS_RECEIPT' },
                ],
              }),
          status: { in: ['HANDED_OVER', 'RECEIVING'] },
        },
        orderBy: { handedOverAt: 'asc' },
        include: {
          batch: { select: { referenceNo: true, supplierName: true } },
        },
      }),
      canAssign && !filterStaffId
        ? this.prisma.purchaseBatch.findMany({
            where: { stage: 'CARDS_DONE', status: { not: 'CANCELLED' } },
            orderBy: { cardWorkCompletedAt: 'asc' },
            include: { items: { select: { expectedQty: true, receivedQty: true, shortageQty: true, replacesItemId: true } } },
          })
        : Promise.resolve([]),
      canAssign && !filterStaffId
        ? this.prisma.purchaseBatch.findMany({
            where: { stage: 'IMPORTED', assignedToId: null, status: { not: 'CANCELLED' } },
            orderBy: { createdAt: 'asc' },
            include: { items: { select: { expectedQty: true } } },
          })
        : Promise.resolve([]),
    ]);

    // İlgili personelleri ve rollerini tek sorguda yükle
    const allStaffIds = [
      ...cardBatches.flatMap((b) => [b.assignedToId, b.assignmentRejectedById]),
      ...assigneeTrips.flatMap((t) => [t.assignedToId, ...(t.assigneeIds ?? []), t.rejectedById]),
      ...receiverTrips.flatMap((t) => [t.handedOverToId, ...(t.receiverIds ?? []), t.rejectedById]),
    ].filter((id): id is string => Boolean(id));

    const staffUsers = allStaffIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: [...new Set(allStaffIds)] } },
          select: {
            id: true,
            fullName: true,
            roles: { select: { role: { select: { name: true } } } },
          },
        })
      : [];

    const staffMap = new Map(
      staffUsers.map((u) => [
        u.id,
        {
          id: u.id,
          fullName: u.fullName,
          roles: u.roles.map((r) => r.role.name),
        },
      ]),
    );

    const tripNext: Partial<Record<TripStatus, string>> = {
      ASSIGNED: 'Görevi kabul et',
      ACCEPTED: 'Yola çık',
      EN_ROUTE: 'Tedarikçiye vardığını bildir',
      AT_SUPPLIER: 'Dış kabule başla (ürünleri okut)',
      PRE_ACCEPTING: 'Ürünleri okut, bitince dış kabulü bitir',
      PRE_ACCEPT_DONE: 'Ürünleri araca yükle ve yola çık',
      IN_TRANSIT: 'Depoya ulaştığını bildir ve ürünleri teslim et',
    };

    // N+1 sorgu döngüsü yerine tek bir groupBy ile tüm sefer sayaçlarını tek sorguda topla
    const receiverTripIds = receiverTrips.map((t) => t.id);
    const receiverUnitGroups = receiverTripIds.length
      ? await this.prisma.unit.groupBy({
          by: ['preAcceptTripId', 'status'],
          where: { preAcceptTripId: { in: receiverTripIds } },
          _count: { _all: true },
        })
      : [];

    const tripCounts = (tripId: string) => {
      const rows = receiverUnitGroups.filter((g) => g.preAcceptTripId === tripId);
      const total = rows.reduce((s, r) => s + r._count._all, 0);
      const waiting = rows.filter((r) => r.status === 'PRE_ACCEPTED').reduce((s, r) => s + r._count._all, 0);
      return { total, received: total - waiting };
    };

    const tasks: {
      type:
        | 'CARD_WORK'
        | 'PRE_ACCEPT_TRIP'
        | 'GOODS_RECEIPT'
        | 'QC_TRANSFER'
        | 'QC_RELEASE'
        | 'QC_INSPECT'
        | 'PUTAWAY'
        | 'QC_REQUEST'
        | 'QC_REQUEST_ALERT';
      id: string;
      title: string;
      subtitle: string;
      statusLabel: string;
      nextAction: string;
      since: Date | null;
      link: string;
      progress?: { done: number; total: number };
      assignee?: {
        id: string;
        fullName: string;
        roles?: string[];
      } | null;
      assignees?: {
        id: string;
        fullName: string;
        roles?: string[];
      }[];
      metadata?: any;
    }[] = [];

    for (const b of cardBatches) {
      const pendingReject = b.assignmentRejectionStatus === 'PENDING_APPROVAL';
      const rejectedByUser = b.assignmentRejectedById ? staffMap.get(b.assignmentRejectedById) : null;
      const isBatchAssignee = b.assignedToId === user.id;
      const canApproveBatchReject = pendingReject && (b.assignedById === user.id || isManager);
      tasks.push({
        type: 'CARD_WORK',
        id: b.id,
        title: `Ürün kartı hazırlığı · ${b.referenceNo}`,
        subtitle: `${b.supplierName ?? 'Tedarikçi belirtilmemiş'} · ${b.items.length} kalem / ${b.items.reduce((s, i) => s + i.expectedQty, 0)} adet`,
        statusLabel: pendingReject
          ? 'Red Onayı Bekliyor'
          : b.stage === 'ASSIGNED'
            ? b.assignmentAcceptedAt
              ? 'Kabul edildi'
              : 'Yönlendirildi'
            : 'Kartlar hazırlanıyor',
        nextAction: pendingReject
          ? 'Atayan onayı bekleniyor'
          : b.stage === 'ASSIGNED'
            ? b.assignmentAcceptedAt
              ? 'Kart hazırlığını başlat'
              : 'Görevi kabul et'
            : 'Kartları tamamladığında "Kartları Tamamladım" de',
        since: b.assignedAt,
        link: `/alim-partileri/${b.id}`,
        assignee: b.assignedToId ? staffMap.get(b.assignedToId) ?? null : null,
        metadata: {
          rejectionPendingApproval: pendingReject,
          rejectionReason: b.assignmentRejectionReason,
          rejectedByName: rejectedByUser?.fullName ?? null,
          canApproveRejection: canApproveBatchReject,
          canReject: !pendingReject && b.stage === 'ASSIGNED' && !b.assignmentAcceptedAt && isBatchAssignee,
        },
      });
    }

    for (const b of batchesAwaitingAssign) {
      const totalExpected = b.items.reduce((s: number, i: any) => s + i.expectedQty, 0);
      tasks.push({
        type: 'CARD_WORK',
        id: b.id,
        title: `Atama Bekliyor · ${b.referenceNo}`,
        subtitle: `${b.supplierName ?? 'Tedarikçi belirtilmemiş'} · ${b.items.length} kalem / ${totalExpected} adet · Kart hazırlığı için personel seçin`,
        statusLabel: 'Yönlendirme Bekliyor',
        nextAction: 'Katalog personeline yönlendir',
        since: b.createdAt,
        link: `/alim-partileri/${b.id}`,
        assignee: null,
      });
    }

    for (const b of batchesAwaitingTrip) {
      const remaining = b.items
        .filter((i: any) => !i.replacesItemId)
        .reduce((s: number, i: any) => s + Math.max(0, i.expectedQty - i.receivedQty - (i.shortageQty ?? 0)), 0);
      if (remaining > 0) {
        tasks.push({
          type: 'CARD_WORK',
          id: b.id,
          title: `Sefer / Teslimat Bekliyor · ${b.referenceNo}`,
          subtitle: `${b.supplierName ?? 'Tedarikçi belirtilmemiş'} · ${b.items.length} kalem / ${remaining} adet · Kartlar tamamlandı`,
          statusLabel: 'Sefer Bekliyor',
          nextAction: 'Dış kabul seferi ata veya doğrudan iç kabule sevk et',
          since: b.cardWorkCompletedAt,
          link: `/alim-partileri/${b.id}`,
          assignee: null,
        });
      }
    }
    for (const t of assigneeTrips) {
      const tripAssigneesIds = t.assigneeIds?.length ? t.assigneeIds : [t.assignedToId];
      const tripAssignees = tripAssigneesIds.map((id) => staffMap.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
      const pendingReject = t.rejectionStatus === 'PENDING_APPROVAL' && t.rejectionTarget === 'PRE_ACCEPT';
      const rejectedByUser = t.rejectedById ? staffMap.get(t.rejectedById) : null;
      const isTripAssignee = tripAssigneesIds.includes(user.id);
      const canApproveTripReject = pendingReject && (t.assignedById === user.id || isManager);
      tasks.push({
        type: 'PRE_ACCEPT_TRIP',
        id: t.id,
        title: `Dış kabul · ${t.destinationName}`,
        subtitle: `${t.batch.referenceNo}${t.batch.supplierName ? ` · ${t.batch.supplierName}` : ''}`,
        statusLabel: pendingReject ? 'Red Onayı Bekliyor' : TRIP_STATUS_TR[t.status],
        nextAction: pendingReject ? 'Atayan onayı bekleniyor' : (tripNext[t.status] ?? ''),
        since: t.assignedAt,
        link: `/on-kabul/${t.id}`,
        assignee: t.assignedToId ? staffMap.get(t.assignedToId) ?? null : null,
        assignees: tripAssignees,
        metadata: {
          rejectionPendingApproval: pendingReject,
          rejectionReason: pendingReject ? t.rejectionReason : null,
          rejectedByName: pendingReject ? (rejectedByUser?.fullName ?? null) : null,
          canApproveRejection: canApproveTripReject,
          canReject: !pendingReject && t.status === 'ASSIGNED' && isTripAssignee,
        },
      });
    }
    for (const t of receiverTrips) {
      const c = tripCounts(t.id);
      const tripReceiverIds = t.receiverIds?.length ? t.receiverIds : t.handedOverToId ? [t.handedOverToId] : [];
      const tripReceivers = tripReceiverIds.map((id) => staffMap.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
      const pendingReject = t.rejectionStatus === 'PENDING_APPROVAL' && t.rejectionTarget === 'GOODS_RECEIPT';
      const rejectedByUser = t.rejectedById ? staffMap.get(t.rejectedById) : null;
      const isTripReceiver = tripReceiverIds.includes(user.id);
      const canApproveReceiverReject =
        pendingReject && ((t.handedOverById ?? t.assignedToId) === user.id || isManager);
      tasks.push({
        type: 'GOODS_RECEIPT',
        id: t.id,
        title: `İç kabul · ${t.batch.referenceNo}`,
        subtitle: `${t.destinationName}${t.batch.supplierName ? ` · ${t.batch.supplierName}` : ''}`,
        statusLabel: pendingReject ? 'Red Onayı Bekliyor' : TRIP_STATUS_TR[t.status],
        nextAction: pendingReject
          ? 'Atayan onayı bekleniyor'
          : t.status === 'HANDED_OVER'
            ? 'Teslimatı onayla'
            : 'ERP serileri okutarak iç kabul yap',
        since: t.handedOverAt,
        link: `/mal-kabul/${t.id}`,
        progress: { done: c.received, total: c.total },
        assignee: t.handedOverToId ? staffMap.get(t.handedOverToId) ?? null : null,
        assignees: tripReceivers,
        metadata: {
          rejectionPendingApproval: pendingReject,
          rejectionReason: pendingReject ? t.rejectionReason : null,
          rejectedByName: pendingReject ? (rejectedByUser?.fullName ?? null) : null,
          canApproveRejection: canApproveReceiverReject,
          canReject: !pendingReject && t.status === 'HANDED_OVER' && isTripReceiver,
        },
      });
    }

    const canQcManage = user.permissions.includes('qc.manage') || isManager;
    const canQcWrite = user.permissions.includes('qc.write');
    const canHandover = user.permissions.includes('warehouse.handover') || isManager;
    const canPutawayPerm =
      canHandover || user.permissions.includes('goods_receipt.write') || user.permissions.includes('warehouse.manage');

    if (canQcManage) {
      // Depoda Stok Yok Bildirimleri (KK Yöneticisi talep etti, Depo yöneticisi bulunamadı dedi)
      const notAvailableRequests = await this.prisma.qcRequest.findMany({
        where: {
          status: 'NOT_AVAILABLE',
          dismissedByRequester: false,
          ...(scopeAll
            ? filterStaffId
              ? { requestedById: filterStaffId }
              : {}
            : { requestedById: user.id }),
        },
        orderBy: { respondedAt: 'desc' },
      });

      if (notAvailableRequests.length > 0) {
        const notAvailStaffMap = await this.userNames(
          notAvailableRequests.flatMap((r) => [r.respondedById, r.requestedById].filter(Boolean) as string[]),
        );
        for (const req of notAvailableRequests) {
          tasks.push({
            type: 'QC_REQUEST_ALERT',
            id: req.id,
            title: `Ürün Depoda Yok · ${req.requestNo}`,
            subtitle: `${req.productName} için depodan talep ettiğiniz ürün bulunamadı. Depo Açıklaması: ${req.responseNote || 'Depoda stok kalmamıştır'}${req.respondedById ? ` (${notAvailStaffMap.get(req.respondedById) ?? 'Depo Sorumlusu'})` : ''}`,
            statusLabel: 'Depoda Stok Yok',
            nextAction: 'Bildirimi incele / onayla',
            since: req.respondedAt ?? req.updatedAt,
            link: '/kalite-kontrol?tab=requests',
            assignee: req.requestedById
              ? {
                  id: req.requestedById,
                  fullName: notAvailStaffMap.get(req.requestedById) ?? 'KK Sorumlusu',
                  roles: ['Kalite Kontrol'],
                }
              : null,
            metadata: {
              requestId: req.id,
              productName: req.productName,
              responseNote: req.responseNote,
            },
          });
        }
      }

      const pendingTransfers = await this.prisma.qcTransfer.findMany({
        where: {
          status: 'PENDING_ACCEPTANCE',
          ...(scopeAll
            ? filterStaffId
              ? { OR: [{ handedOverToId: filterStaffId }, { handedOverById: filterStaffId }] }
              : {}
            : { handedOverToId: user.id }),
        },
        include: { _count: { select: { items: true } } },
        orderBy: { handedOverAt: 'asc' },
      });
      const staffMap = await this.userNames(
        pendingTransfers.flatMap((t) => [t.handedOverById, t.handedOverToId]),
      );
      for (const tr of pendingTransfers) {
        tasks.push({
          type: 'QC_TRANSFER',
          id: tr.id,
          title: `KK Giriş Teslimi · ${tr.transferNo}`,
          subtitle: `Teslim eden: ${staffMap.get(tr.handedOverById) ?? 'Depo'} · Teslim alan: ${staffMap.get(tr.handedOverToId) ?? 'KK'} · ${tr._count.items} cihaz`,
          statusLabel: 'Onay Bekliyor',
          nextAction: 'Teslim fişini onayla (KK teslim al)',
          since: tr.handedOverAt,
          link: '/kalite-kontrol',
          assignee: tr.handedOverToId
            ? {
                id: tr.handedOverToId,
                fullName: staffMap.get(tr.handedOverToId) ?? 'KK Sorumlusu',
                roles: ['Kalite Kontrol'],
              }
            : null,
        });
      }

      if (!filterStaffId) {
        const awaitingReleaseCount = await this.prisma.unit.count({
          where: {
            status: 'QC_DONE_AWAITING_RELEASE',
            qcReleaseItems: { none: { release: { status: 'PENDING_ACCEPTANCE' } } },
          },
        });
        if (awaitingReleaseCount > 0) {
          tasks.push({
            type: 'QC_INSPECT',
            id: 'qc-awaiting-release',
            title: `Depoya Çıkış Bekleyen Cihazlar (${awaitingReleaseCount} adet)`,
            subtitle: 'KK muayenesi tamamlandı, kontrol edilip depo yöneticisine çıkış fişi kesilecek',
            statusLabel: 'Çıkış Bekliyor',
            nextAction: 'Derece/yorumu kontrol et ve Depo yöneticisine çıkış fişi oluştur',
            since: null,
            link: '/kalite-kontrol',
            assignee: null,
          });
        }
      }
    }

    if (canQcWrite && !filterStaffId) {
      const qcQueueCount = await this.prisma.unit.count({
        where: { status: { in: ['QC_PENDING', 'QC_IN_PROGRESS'] } },
      });
      if (qcQueueCount > 0) {
        tasks.push({
          type: 'QC_INSPECT',
          id: 'qc-queue',
          title: `Kalite Kontrol Kuyruğu (${qcQueueCount} cihaz)`,
          subtitle: 'ERP seri okutularak teslim alınacak ve kalite derecesi + QC yorumu girilecek',
          statusLabel: 'QC Bekliyor',
          nextAction: 'ERP seri okut ve derece/yorum gir',
          since: null,
          link: '/kalite-kontrol',
          assignee: null,
        });
      }
    }

    if (canHandover) {
      // Bekleyen Kalite Kontrol Ürün Talepleri (KK Yöneticisi talep etti, Depo Yöneticisi karşılayacak)
      const pendingQcRequests = await this.prisma.qcRequest.findMany({
        where: {
          status: 'PENDING',
          ...(scopeAll
            ? filterStaffId
              ? { assignedWarehouseUserId: filterStaffId }
              : {}
            : {
                OR: [
                  { assignedWarehouseUserId: user.id },
                  { assignedWarehouseUserId: null },
                ],
              }),
        },
        orderBy: { createdAt: 'asc' },
      });

      if (pendingQcRequests.length > 0) {
        const reqStaffMap = await this.userNames(
          pendingQcRequests.flatMap((r) => [r.requestedById, r.assignedWarehouseUserId].filter(Boolean) as string[]),
        );
        for (const req of pendingQcRequests) {
          tasks.push({
            type: 'QC_REQUEST',
            id: req.id,
            title: `KK Ürün Talebi · ${req.requestNo}`,
            subtitle: `${req.productName} · Talep Eden: ${reqStaffMap.get(req.requestedById) ?? 'KK Sorumlusu'} · İstenen: ${req.requestedQty} adet${req.note ? ` · Not: ${req.note}` : ''}`,
            statusLabel: 'Depo Onayı Bekliyor',
            nextAction: 'Depo stoğunu kontrol et ve kabul et veya "Ürün Yok" bildir',
            since: req.createdAt,
            link: '/kalite-kontrol?tab=requests',
            assignee: req.assignedWarehouseUserId
              ? {
                  id: req.assignedWarehouseUserId,
                  fullName: reqStaffMap.get(req.assignedWarehouseUserId) ?? 'Depo Sorumlusu',
                  roles: ['Depo'],
                }
              : null,
            metadata: {
              requestId: req.id,
              productName: req.productName,
              requestedQty: req.requestedQty,
              barcodeCode: req.barcodeCode,
              note: req.note,
            },
          });
        }
      }

      const pendingReleases = await this.prisma.qcRelease.findMany({
        where: {
          status: 'PENDING_ACCEPTANCE',
          ...(scopeAll
            ? filterStaffId
              ? { OR: [{ receivedById: filterStaffId }, { releasedById: filterStaffId }] }
              : {}
            : { receivedById: user.id }),
        },
        include: { _count: { select: { items: true } } },
        orderBy: { releasedAt: 'asc' },
      });
      const relStaffMap = await this.userNames(
        pendingReleases.flatMap((r) => [r.releasedById, r.receivedById]),
      );
      for (const rel of pendingReleases) {
        tasks.push({
          type: 'QC_RELEASE',
          id: rel.id,
          title: `KK Çıkış Teslimi · ${rel.releaseNo}`,
          subtitle: `Teslim eden: ${relStaffMap.get(rel.releasedById) ?? 'KK'} · Teslim alan: ${relStaffMap.get(rel.receivedById) ?? 'Depo'} · ${rel._count.items} cihaz`,
          statusLabel: 'Onay Bekliyor',
          nextAction: 'KK çıkış fişini incele ve teslim al',
          since: rel.releasedAt,
          link: '/kalite-kontrol',
          assignee: rel.receivedById
            ? {
                id: rel.receivedById,
                fullName: relStaffMap.get(rel.receivedById) ?? 'Depo Sorumlusu',
                roles: ['Depo'],
              }
            : null,
        });
      }
    }

    if (canPutawayPerm && !filterStaffId) {
      const putawayCount = await this.prisma.unit.count({ where: { status: 'SELLABLE_PENDING_PUTAWAY' } });
      if (putawayCount > 0) {
        tasks.push({
          type: 'PUTAWAY',
          id: 'putaway-queue',
          title: `Rafa Yerleştirme Bekleyen (${putawayCount} cihaz)`,
          subtitle: 'KK çıkışı onaylanan cihazlar kalite derecesine göre raflara yerleştirilecek',
          statusLabel: 'Rafa Kaldırılacak',
          nextAction: 'Depo ve raf seçerek yerleştir',
          since: null,
          link: '/depolar',
          assignee: null,
        });
      }
    }

    return tasks;
  }

  /** İç Kabul ekranı için: kullanıcıya teslim edilen / bekleyen seferler. */
  async listGoodsReceiptTrips(user: AuthUser) {
    const trips = await this.prisma.preAcceptTrip.findMany({
      where: {
        status: { in: ['HANDED_OVER', 'RECEIVING', 'IN_TRANSIT', 'COMPLETED'] },
        ...(user.permissions.includes('user.manage') || user.permissions.includes('batch.assign')
          ? {}
          : { OR: [{ handedOverToId: user.id }, { receiverIds: { has: user.id } }] }),
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      include: { batch: { select: { referenceNo: true, supplierName: true } } },
    });
    const names = await this.userNames(
      trips.flatMap((t) => [t.assignedToId, ...(t.assigneeIds ?? []), t.handedOverToId, ...(t.receiverIds ?? [])]),
    );
    return Promise.all(
      trips.map(async (t) => {
        const [total, waiting] = await Promise.all([
          this.prisma.unit.count({ where: { preAcceptTripId: t.id, status: { not: 'CANCELLED' } } }),
          this.prisma.unit.count({ where: { preAcceptTripId: t.id, status: 'PRE_ACCEPTED' } }),
        ]);
        return {
          id: t.id,
          status: t.status,
          statusLabel: TRIP_STATUS_TR[t.status],
          destinationName: t.destinationName,
          referenceNo: t.batch.referenceNo,
          supplierName: t.batch.supplierName,
          assignedTo: this.person(names, t.assignedToId),
          assignees: this.people(names, t.assigneeIds, t.assignedToId),
          handedOverTo: this.person(names, t.handedOverToId),
          receivers: this.people(names, t.receiverIds, t.handedOverToId),
          arrivedAtWarehouseAt: t.arrivedAtWarehouseAt,
          counts: { total, received: total - waiting, waiting },
        };
      }),
    );
  }

  /** Dış kabul ekranı için: kullanıcının seferleri (yönetici hepsini görür). */
  async listPreAcceptTrips(user: AuthUser) {
    const trips = await this.prisma.preAcceptTrip.findMany({
      where: this.isManager(user) ? {} : { OR: [{ assignedToId: user.id }, { assigneeIds: { has: user.id } }] },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      include: { batch: { select: { referenceNo: true, supplierName: true } } },
    });
    const names = await this.userNames(trips.flatMap((t) => [t.assignedToId, ...(t.assigneeIds ?? [])]));
    return trips.map((t) => ({
      id: t.id,
      status: t.status,
      statusLabel: TRIP_STATUS_TR[t.status],
      destinationName: t.destinationName,
      referenceNo: t.batch.referenceNo,
      supplierName: t.batch.supplierName,
      assignedTo: this.person(names, t.assignedToId),
      assignees: this.people(names, t.assigneeIds, t.assignedToId),
      assignedAt: t.assignedAt,
    }));
  }

  // ───────────────────────── İç Kabul Öncesi Parti Kalemi Düzenleme / Silme ─────────────────────────

  async updateBatchItem(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    itemId: string,
    dto: UpdateBatchItemDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const item = await tx.purchaseBatchItem.findFirst({
        where: { id: itemId, batchId },
        include: { variant: { include: { product: { select: { id: true, name: true } } } } },
      });
      if (!item) throw new NotFoundException('Parti kalemi bulunamadı');

      const lockedUnits = await tx.unit.count({
        where: {
          purchaseBatchItemId: item.id,
          OR: [{ goodsReceivedAt: { not: null } }, { status: { notIn: ['PRE_ACCEPTED', 'CANCELLED'] } }],
        },
      });
      if (lockedUnits > 0 || item.goodsReceivedQty > 0) {
        throw new BadRequestException('İç kabul aşamasına geçmiş parti kalemi değiştirilemez');
      }

      if (dto.expectedQty !== undefined && dto.expectedQty < item.receivedQty + item.shortageQty) {
        throw new BadRequestException(
          `Beklenen adet (${dto.expectedQty}), halihazırda işlem gören adetten (${item.receivedQty + item.shortageQty}) küçük olamaz`,
        );
      }

      let nextVariantId = item.variantId;
      let nextBarcode = dto.barcodeCode ? normalizeBarcode(dto.barcodeCode) : item.barcodeCode;
      let nextCodeType: BarcodeType = dto.barcodeCode ? detectBarcodeType(nextBarcode) : item.codeType;

      if (dto.variantId && dto.variantId !== item.variantId) {
        const targetVariant = await tx.variant.findUnique({
          where: { id: dto.variantId },
          include: { barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 }, product: { select: { name: true } } },
        });
        if (!targetVariant) throw new NotFoundException('Seçilen yeni ürün varyantı bulunamadı');
        nextVariantId = targetVariant.id;
        if (!dto.barcodeCode && targetVariant.barcodes[0]?.code) {
          nextBarcode = targetVariant.barcodes[0].code;
          nextCodeType = targetVariant.barcodes[0].codeType;
        }
        // Dış kabulde PRE_ACCEPTED durumda olan birimlerin varyantını da güncelle (DB trigger izin verir)
        await tx.unit.updateMany({
          where: { purchaseBatchItemId: item.id, status: 'PRE_ACCEPTED', goodsReceivedAt: null },
          data: { variantId: nextVariantId, ...(dto.barcodeCode ? { barcodeCode: nextBarcode } : {}) },
        });
      }

      const updated = await tx.purchaseBatchItem.update({
        where: { id: item.id },
        data: {
          variantId: nextVariantId,
          barcodeCode: nextBarcode,
          codeType: nextCodeType,
          ...(dto.expectedQty !== undefined ? { expectedQty: dto.expectedQty } : {}),
          ...(dto.expectedUnitPrice !== undefined ? { expectedUnitPrice: new Prisma.Decimal(dto.expectedUnitPrice) } : {}),
          ...(dto.variantId ? { needsProductCard: false } : {}),
        },
        include: { variant: { include: { product: { select: { id: true, name: true } } } } },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_ITEM_UPDATED',
        batchId,
        note: `${item.variant.product.name} → ${updated.variant.product.name} (${nextBarcode})`,
        data: { itemId, oldVariantId: item.variantId, newVariantId: nextVariantId, expectedQty: updated.expectedQty },
      });
      await this.audit.log(ctx, 'UPDATE_BATCH_ITEM', 'PurchaseBatchItem', item.id, item, updated, tx);
      return updated;
    });
  }

  async deleteBatchItem(user: AuthUser, ctx: AuditContext, batchId: string, itemId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const item = await tx.purchaseBatchItem.findFirst({
        where: { id: itemId, batchId },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!item) throw new NotFoundException('Parti kalemi bulunamadı');

      const lockedUnits = await tx.unit.count({
        where: {
          purchaseBatchItemId: item.id,
          OR: [{ goodsReceivedAt: { not: null } }, { status: { notIn: ['PRE_ACCEPTED', 'CANCELLED'] } }],
        },
      });
      if (lockedUnits > 0 || item.goodsReceivedQty > 0) {
        throw new BadRequestException('İç kabul aşamasına geçmiş parti kalemi silinemez');
      }

      const cancelledUnits = await tx.unit.updateMany({
        where: { purchaseBatchItemId: item.id, status: 'PRE_ACCEPTED' },
        data: { status: 'CANCELLED', purchaseBatchItemId: null },
      });
      await tx.purchaseBatchItem.delete({ where: { id: item.id } });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_ITEM_DELETED',
        batchId,
        note: `${item.variant.product.name} (${item.barcodeCode}) listeden kaldırıldı`,
        data: { itemId, cancelledPreAcceptUnits: cancelledUnits.count },
      });
      await this.audit.log(ctx, 'DELETE_BATCH_ITEM', 'PurchaseBatchItem', item.id, item, undefined, tx);
      return { deleted: true, cancelledUnits: cancelledUnits.count };
    });
  }

  async deleteBatch(user: AuthUser, ctx: AuditContext, batchId: string) {
    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.purchaseBatch.findUnique({
        where: { id: batchId },
        include: { items: true, trips: true },
      });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');

      const receivedUnitsCount = await tx.unit.count({
        where: {
          purchaseBatchId: batchId,
          OR: [
            { goodsReceivedAt: { not: null } },
            { status: { notIn: ['PRE_ACCEPTED', 'CANCELLED'] } },
          ],
        },
      });

      if (receivedUnitsCount > 0) {
        throw new BadRequestException(
          'Bu alım partisindeki ürünlerin iç kabulü tamamlanmış ve depoya girişi yapılmıştır. İç kabulü yapılan partiler silinemez.',
        );
      }

      // Ön kabul birimlerini ve ilişkili kayıtları temizle
      await tx.unit.deleteMany({ where: { purchaseBatchId: batchId } });
      await tx.batchSubstitution.deleteMany({ where: { batchId } });
      await tx.preAcceptTrip.deleteMany({ where: { batchId } });
      await tx.processEvent.deleteMany({ where: { batchId } });
      await tx.document.deleteMany({ where: { batchId } });
      await tx.purchaseBatchItem.deleteMany({ where: { batchId } });
      await tx.purchaseBatch.delete({ where: { id: batchId } });

      await this.audit.log(
        ctx,
        'DELETE_BATCH',
        'PurchaseBatch',
        batchId,
        { referenceNo: batch.referenceNo, supplierName: batch.supplierName, stage: batch.stage },
        undefined,
        tx,
      );

      return {
        success: true,
        message: `${batch.referenceNo} numaralı alım partisi başarıyla silindi.`,
      };
    });
  }

  // ───────────────────────── Dış Kabul Yardımcıları & Akıllı Barkod / Fazlalık / İkame ─────────────────────────

  private async ensureDraftVariantForBarcode(
    tx: Tx,
    opts: { barcode: string; name?: string; price?: number | null; isExtra?: boolean },
  ): Promise<{ variantId: string; productId: string; productName: string; sku: string; hadExistingCard: boolean }> {
    const clean = normalizeBarcode(opts.barcode);
    const existingBarcode = await tx.productBarcode.findFirst({
      where: { code: clean, variant: { status: { not: 'ARCHIVED' } } },
      include: { variant: { include: { product: { select: { id: true, name: true, status: true } } } } },
    });
    if (existingBarcode) {
      return {
        variantId: existingBarcode.variantId,
        productId: existingBarcode.variant.product.id,
        productName: existingBarcode.variant.product.name,
        sku: existingBarcode.variant.sku,
        hadExistingCard: true,
      };
    }

    const brand =
      (await tx.brand.findFirst({ where: { name: { equals: 'Tanımsız', mode: 'insensitive' } } })) ??
      (await tx.brand.create({ data: { name: 'Tanımsız' } }));
    const category =
      (await tx.category.findFirst({ where: { parentId: null, name: { equals: 'Tamamlanacak', mode: 'insensitive' } } })) ??
      (await tx.category.create({ data: { name: 'Tamamlanacak', parentId: null } }));

    const baseSku = `${opts.isExtra ? 'EXT' : 'SUB'}-${clean}`
      .toUpperCase()
      .replace(/[^A-Z0-9._-]/g, '-')
      .slice(0, 44);
    let sku = baseSku || `TMP-${Date.now()}`;
    let n = 1;
    while (await tx.variant.findUnique({ where: { sku } })) {
      n += 1;
      sku = `${baseSku.slice(0, 40)}-${n}`;
    }

    const productName =
      opts.name?.trim() || (opts.isExtra ? `Kayıtsız Fazlalık Ürün · ${clean}` : `İkame Ürün (Kart Açılacak) · ${clean}`);
    const priceDec = opts.price !== undefined && opts.price !== null ? new Prisma.Decimal(opts.price) : null;

    const product = await tx.product.create({
      data: {
        name: productName,
        brandId: brand.id,
        categoryId: category.id,
        status: 'DRAFT',
        serialPolicy: 'REQUIRED',
        needsEnrichment: true,
        enrichmentStatus: 'PENDING',
      },
    });
    const variant = await tx.variant.create({
      data: {
        productId: product.id,
        sku,
        name: 'Standart',
        listPrice: priceDec,
        salePrice: priceDec,
        status: 'DRAFT',
      },
    });
    await tx.productBarcode.create({
      data: {
        variantId: variant.id,
        codeType: detectBarcodeType(clean),
        code: clean,
        isPrimary: true,
        verified: false,
        note: opts.isExtra ? 'Dış kabul fazlalık ürün' : 'Dış kabul ikame ürün',
      },
    });
    return { variantId: variant.id, productId: product.id, productName: product.name, sku, hadExistingCard: false };
  }

  /** Dış kabulde okutulan bilinmeyen barkodu katalogda ve açık parti kalemlerinde araştırır. */
  async lookupBarcodeForTrip(tripId: string, rawCode: string) {
    const clean = normalizeBarcode(rawCode);
    if (!clean) throw new BadRequestException('Barkod boş olamaz');

    const trip = await this.prisma.preAcceptTrip.findUnique({
      where: { id: tripId },
      include: {
        batch: {
          include: {
            items: {
              orderBy: { id: 'asc' },
              include: {
                variant: {
                  include: {
                    product: { select: { id: true, name: true, imageUrl: true, brand: { select: { name: true } } } },
                    barcodes: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!trip) throw new NotFoundException('Sefer bulunamadı');

    const directItem = trip.batch.items.find(
      (i) =>
        i.barcodeCode.toLowerCase() === clean.toLowerCase() ||
        i.variant.sku.toLowerCase() === clean.toLowerCase() ||
        i.variant.barcodes.some((b) => b.code.toLowerCase() === clean.toLowerCase()),
    );

    const catalogBarcodes = await this.prisma.productBarcode.findMany({
      where: { code: clean, variant: { status: { not: 'ARCHIVED' } } },
      include: {
        variant: {
          include: { product: { select: { id: true, name: true, imageUrl: true, brand: { select: { name: true } } } } },
        },
      },
      take: 5,
    });

    const pendingItems = trip.batch.items
      .filter((i) => !i.replacesItemId && i.expectedQty - i.receivedQty - i.shortageQty > 0)
      .map((i) => ({
        id: i.id,
        variantId: i.variantId,
        productId: i.variant.product.id,
        productName: i.variant.product.name,
        brandName: i.variant.product.brand?.name ?? null,
        imageUrl: i.variant.product.imageUrl ?? null,
        sku: i.variant.sku,
        barcodeCode: i.barcodeCode,
        expectedQty: i.expectedQty,
        receivedQty: i.receivedQty,
        shortageQty: i.shortageQty,
        remainingQty: i.expectedQty - i.receivedQty - i.shortageQty,
        expectedUnitPrice: i.expectedUnitPrice ? Number(i.expectedUnitPrice) : i.variant.salePrice ? Number(i.variant.salePrice) : i.variant.listPrice ? Number(i.variant.listPrice) : null,
      }));

    return {
      code: clean,
      directItemId: directItem?.id ?? null,
      catalogMatches: catalogBarcodes.map((b) => ({
        variantId: b.variantId,
        productId: b.variant.product.id,
        productName: b.variant.product.name,
        brandName: b.variant.product.brand?.name ?? null,
        imageUrl: b.variant.product.imageUrl ?? null,
        sku: b.variant.sku,
        listPrice: b.variant.listPrice ? Number(b.variant.listPrice) : null,
        salePrice: b.variant.salePrice ? Number(b.variant.salePrice) : null,
      })),
      pendingItems,
    };
  }

  /** Tedarikçinin partiye eklediği beklenmeyen fazlalık ürünü 40/40 sayacını bozmadan EXTRA olarak kaydeder. */
  async preAcceptExtra(user: AuthUser, ctx: AuditContext, tripId: string, dto: PreAcceptExtraDto) {
    const clean = normalizeBarcode(dto.barcode);
    if (clean.length < 2) throw new BadRequestException('Geçerli bir barkod giriniz');
    const qty = dto.qty ?? 1;

    return this.prisma.$transaction(
      async (tx) => {
        const trip = await this.loadTripForUpdate(tx, tripId);
        await this.lockBatch(tx, trip.batchId);
        if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu seferin dış kabulünü yalnızca görevli personel yapabilir');
        }
        if (trip.status !== 'AT_SUPPLIER' && trip.status !== 'PRE_ACCEPTING') {
          throw new BadRequestException('Dış kabul için önce "Tedarikçi deposuna vardım" denmeli');
        }

        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();
        if (trip.status === 'AT_SUPPLIER') {
          await tx.preAcceptTrip.update({ where: { id: tripId }, data: { status: 'PRE_ACCEPTING', preAcceptStartedAt: now } });
        }

        let targetVariantId = dto.variantId;
        let productName = dto.note?.trim() || `Kayıtsız Fazlalık Ürün · ${clean}`;
        let sku = '';

        if (targetVariantId) {
          const v = await tx.variant.findUnique({
            where: { id: targetVariantId },
            include: { product: { select: { name: true } } },
          });
          if (!v) throw new NotFoundException('Seçilen ürün varyantı bulunamadı');
          productName = v.product.name;
          sku = v.sku;
        } else {
          const ensured = await this.ensureDraftVariantForBarcode(tx, {
            barcode: clean,
            name: dto.note?.trim() || undefined,
            isExtra: true,
          });
          targetVariantId = ensured.variantId;
          productName = ensured.productName;
          sku = ensured.sku;
        }

        const unitsData = Array.from({ length: qty }, (_, idx) => ({
          variantId: targetVariantId!,
          purchaseBatchId: trip.batchId,
          purchaseBatchItemId: null,
          originalBarcodeCode: clean,
          barcodeCode: clean,
          manufacturerSerial: dto.manufacturerSerials?.[idx]?.trim() || null,
          receiptKind: 'EXTRA' as const,
          extraNote: dto.note?.trim() || null,
          status: 'PRE_ACCEPTED' as const,
          locationId: transit.id,
          preAcceptedAt: now,
          preAcceptedById: user.id,
          preAcceptTripId: tripId,
        }));

        const targetVarEq = await tx.variant?.findUnique?.({
          where: { id: targetVariantId! },
          select: { equivalenceGroup: { select: { altCode: true, status: true } } },
        });
        const extraAltCode =
          targetVarEq?.equivalenceGroup?.status === 'ACTIVE' ? targetVarEq.equivalenceGroup.altCode : undefined;

        const createdUnits = await tx.unit.createManyAndReturn({
          data: unitsData,
          select: { id: true, erpSerial: true, barcodeCode: true, status: true, createdAt: true },
        });

        await tx.stockMovement.createMany({
          data: createdUnits.map((u) => ({
            unitId: u.id,
            type: 'RECEIPT' as const,
            toLocationId: transit.id,
            userId: user.id,
            refType: 'PRE_ACCEPT_TRIP',
            refId: tripId,
            note: `Dış kabul fazlalık (+): ${clean}${dto.note ? ` · ${dto.note}` : ''}`,
          })),
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'PRE_ACCEPT_EXTRA',
          batchId: trip.batchId,
          tripId,
          note: dto.note?.trim() || `Fazlalık ürün okutuldu: ${clean} (${qty} adet)`,
          data: { barcode: clean, count: qty, serials: createdUnits.map((u) => u.erpSerial.trim()) },
        });
        await this.audit.log(ctx, 'PRE_ACCEPT_EXTRA', 'PreAcceptTrip', tripId, undefined, { barcode: clean, qty }, tx);

        return {
          createdCount: createdUnits.length,
          createdUnits: createdUnits.map((u) => ({
            id: u.id,
            erpSerial: u.erpSerial.trim(),
            barcodeCode: u.barcodeCode ?? clean,
            altCode: extraAltCode,
            productName,
            variantSku: sku,
            receiptKind: 'EXTRA',
            status: u.status,
            createdAt: u.createdAt,
          })),
        };
      },
      { timeout: 60_000 },
    );
  }

  /**
   * Aynı A ürününün tedarikçide farklı bir barkodla gelmesi durumunda, okutulan barkodu
   * bekleyen kaleme bağlar (40/40 içinde sayar) ve sonraki okutmalar için alternatif barkod olarak öğrenir.
   */
  async bindAlternateBarcode(user: AuthUser, ctx: AuditContext, tripId: string, dto: BindAlternateBarcodeDto) {
    const scanned = normalizeBarcode(dto.scannedBarcode);
    if (scanned.length < 2) throw new BadRequestException('Geçerli bir barkod giriniz');
    const qty = dto.qty ?? 1;

    return this.prisma.$transaction(
      async (tx) => {
        const trip = await this.loadTripForUpdate(tx, tripId);
        await this.lockBatch(tx, trip.batchId);
        if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu seferin dış kabulünü yalnızca görevli personel yapabilir');
        }
        if (trip.status !== 'AT_SUPPLIER' && trip.status !== 'PRE_ACCEPTING') {
          throw new BadRequestException('Dış kabul için önce "Tedarikçi deposuna vardım" denmeli');
        }

        const item = await tx.purchaseBatchItem.findFirst({
          where: { id: dto.batchItemId, batchId: trip.batchId },
          include: {
            batch: { select: { supplierChannel: true, supplierName: true } },
            variant: {
              include: {
                product: { select: { name: true } },
                barcodes: true,
                equivalenceGroup: { select: { altCode: true, status: true } },
              },
            },
          },
        });
        if (!item) throw new NotFoundException('Alım kalemi bulunamadı');

        const remaining = item.expectedQty - item.receivedQty - item.shortageQty;
        if (qty > remaining) {
          throw new BadRequestException(`${item.variant.product.name} için kalan adet ${remaining}, istenen ${qty}`);
        }

        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();
        if (trip.status === 'AT_SUPPLIER') {
          await tx.preAcceptTrip.update({ where: { id: tripId }, data: { status: 'PRE_ACCEPTING', preAcceptStartedAt: now } });
        }

        // Sonraki aynı ürün okutmalarında otomatik tanıması için alternatif barkodu varyanta kaydet
        let aliasSaved = false;
        if (dto.saveAlias !== false) {
          const codeType = detectBarcodeType(scanned);
          const exists = await tx.productBarcode.findFirst({
            where: { variantId: item.variantId, codeType, code: scanned },
          });
          if (!exists) {
            await tx.productBarcode.create({
              data: {
                variantId: item.variantId,
                codeType,
                code: scanned,
                isPrimary: false,
                verified: false,
                supplierChannel:
                  item.batch?.supplierChannel && item.batch.supplierChannel !== 'OTHER'
                    ? item.batch.supplierChannel
                    : null,
                supplierName: item.batch?.supplierName ?? null,
                note: 'Dış kabulde eşleştirilen alternatif barkod',
              },
            });
            aliasSaved = true;
          }
        }

        const unitsData = Array.from({ length: qty }, (_, idx) => ({
          variantId: item.variantId,
          purchaseBatchId: trip.batchId,
          purchaseBatchItemId: item.id,
          originalBarcodeCode: scanned,
          barcodeCode: scanned,
          manufacturerSerial: dto.manufacturerSerials?.[idx]?.trim() || null,
          receiptKind: 'PLANNED' as const,
          status: 'PRE_ACCEPTED' as const,
          locationId: transit.id,
          preAcceptedAt: now,
          preAcceptedById: user.id,
          preAcceptTripId: tripId,
        }));

        const createdUnits = await tx.unit.createManyAndReturn({
          data: unitsData,
          select: { id: true, erpSerial: true, barcodeCode: true, status: true, createdAt: true },
        });

        await tx.stockMovement.createMany({
          data: createdUnits.map((u) => ({
            unitId: u.id,
            type: 'RECEIPT' as const,
            toLocationId: transit.id,
            userId: user.id,
            refType: 'PRE_ACCEPT_TRIP',
            refId: tripId,
            note: `Dış kabul alternatif barkod (${item.barcodeCode} ← ${scanned})`,
          })),
        });

        const nextReceived = item.receivedQty + qty;
        await tx.purchaseBatchItem.update({
          where: { id: item.id },
          data: {
            receivedQty: { increment: qty },
            ...(nextReceived + item.shortageQty >= item.expectedQty && item.resolutionStatus === 'OPEN'
              ? { resolutionStatus: 'COMPLETED' }
              : {}),
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'PRE_ACCEPT_ALT_BARCODE',
          batchId: trip.batchId,
          tripId,
          note: dto.note?.trim() || `${item.variant.product.name} · Liste: ${item.barcodeCode} ↔ Fiziksel: ${scanned}`,
          data: { itemId: item.id, expectedBarcode: item.barcodeCode, scannedBarcode: scanned, aliasSaved, qty },
        });
        await this.audit.log(ctx, 'BIND_ALTERNATE_BARCODE', 'PurchaseBatchItem', item.id, undefined, { scanned, aliasSaved, qty }, tx);

        return {
          aliasSaved,
          createdCount: createdUnits.length,
          createdUnits: createdUnits.map((u) => ({
            id: u.id,
            erpSerial: u.erpSerial.trim(),
            barcodeCode: u.barcodeCode ?? scanned,
            altCode: item.variant.equivalenceGroup?.status === 'ACTIVE' ? item.variant.equivalenceGroup.altCode : undefined,
            productName: item.variant.product.name,
            variantSku: item.variant.sku,
            status: u.status,
            createdAt: u.createdAt,
          })),
        };
      },
      { timeout: 60_000 },
    );
  }

  /** Tedarikçide bulunamayan B ürününü sistemde "Alınamadı (Eksik)" olarak işaretler. */
  async markShortage(user: AuthUser, ctx: AuditContext, tripId: string, itemId: string, dto: MarkShortageDto) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      await this.lockBatch(tx, trip.batchId);
      if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Bu seferin eksik bildirimini yalnızca görevli personel yapabilir');
      }

      const item = await tx.purchaseBatchItem.findFirst({
        where: { id: itemId, batchId: trip.batchId },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!item) throw new NotFoundException('Alım kalemi bulunamadı');

      const remaining = item.expectedQty - item.receivedQty - item.shortageQty;
      if (dto.shortageQty > remaining) {
        throw new BadRequestException(`Kalan adet (${remaining}) kadar eksik girilebilir (istenen: ${dto.shortageQty})`);
      }

      const nextShortage = item.shortageQty + dto.shortageQty;
      const updated = await tx.purchaseBatchItem.update({
        where: { id: item.id },
        data: {
          shortageQty: nextShortage,
          resolutionStatus: item.resolutionStatus === 'SUBSTITUTED' ? 'SUBSTITUTED' : 'SHORTAGE',
          resolutionNote: dto.note?.trim() || item.resolutionNote,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_ITEM_SHORTAGE',
        batchId: trip.batchId,
        tripId,
        note: dto.note?.trim() || `${item.variant.product.name} alınamadı (Eksik: ${dto.shortageQty})`,
        data: { itemId: item.id, shortageQty: dto.shortageQty, totalShortage: nextShortage },
      });
      await this.audit.log(ctx, 'MARK_SHORTAGE', 'PurchaseBatchItem', item.id, item, updated, tx);
      return updated;
    });
  }

  /** Eksik ürün B yerine tedarikçinin teklif ettiği C/D ürünüyle fiyat farkı karşılaştırması yapar. */
  async lookupSubstitutionCandidate(tripId: string, originalItemId: string, rawCode: string) {
    const clean = normalizeBarcode(rawCode);
    if (!clean) throw new BadRequestException('Barkod boş olamaz');

    const trip = await this.prisma.preAcceptTrip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Sefer bulunamadı');

    const orig = await this.prisma.purchaseBatchItem.findFirst({
      where: { id: originalItemId, batchId: trip.batchId },
      include: { variant: { include: { product: { select: { id: true, name: true, imageUrl: true } } } } },
    });
    if (!orig) throw new NotFoundException('Eksik ürün kalemi bulunamadı');

    const origPrice = orig.expectedUnitPrice
      ? Number(orig.expectedUnitPrice)
      : orig.variant.salePrice
        ? Number(orig.variant.salePrice)
        : orig.variant.listPrice
          ? Number(orig.variant.listPrice)
          : null;

    const barcodeHit = await this.prisma.productBarcode.findFirst({
      where: { code: clean, variant: { status: { not: 'ARCHIVED' } } },
      include: {
        variant: {
          include: {
            product: { select: { id: true, name: true, imageUrl: true, categoryId: true, brand: { select: { name: true } } } },
          },
        },
      },
    });

    const candidatePrice = barcodeHit
      ? barcodeHit.variant.salePrice
        ? Number(barcodeHit.variant.salePrice)
        : barcodeHit.variant.listPrice
          ? Number(barcodeHit.variant.listPrice)
          : null
      : null;

    return {
      original: {
        itemId: orig.id,
        productName: orig.variant.product.name,
        barcodeCode: orig.barcodeCode,
        price: origPrice,
        remainingForShortage: orig.expectedQty - orig.receivedQty,
      },
      candidate: barcodeHit
        ? {
            foundInCatalog: true,
            variantId: barcodeHit.variantId,
            productId: barcodeHit.variant.product.id,
            name: barcodeHit.variant.product.name,
            brandName: barcodeHit.variant.product.brand?.name ?? null,
            imageUrl: barcodeHit.variant.product.imageUrl ?? null,
            sku: barcodeHit.variant.sku,
            barcode: clean,
            listPrice: barcodeHit.variant.listPrice ? Number(barcodeHit.variant.listPrice) : null,
            salePrice: barcodeHit.variant.salePrice ? Number(barcodeHit.variant.salePrice) : null,
            price: candidatePrice,
          }
        : {
            foundInCatalog: false,
            variantId: null,
            productId: null,
            name: null,
            brandName: null,
            imageUrl: null,
            sku: null,
            barcode: clean,
            listPrice: null,
            salePrice: null,
            price: null,
          },
      priceDiff: origPrice !== null && candidatePrice !== null ? Number((candidatePrice - origPrice).toFixed(2)) : null,
    };
  }

  /**
   * Eksik B ürünü yerine teklif edilen C/D ürününü reddeder (kayıt tutar) veya kabul edip
   * alım partisine ikame kalemi + ERP seri + kart açma kuyruğu olarak işler.
   */
  async substituteBatchItem(
    user: AuthUser,
    ctx: AuditContext,
    tripId: string,
    itemId: string,
    dto: SubstituteBatchItemDto,
  ) {
    const cleanBarcode = normalizeBarcode(dto.offeredBarcode);
    if (cleanBarcode.length < 2) throw new BadRequestException('Geçerli bir ikame barkodu giriniz');
    const qty = dto.qty ?? 1;

    return this.prisma.$transaction(
      async (tx) => {
        const trip = await this.loadTripForUpdate(tx, tripId);
        await this.lockBatch(tx, trip.batchId);
        if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('İkame kararını yalnızca sefer görevlisi verebilir');
        }
        if (dto.decision === 'ACCEPTED' && trip.status !== 'AT_SUPPLIER' && trip.status !== 'PRE_ACCEPTING') {
          throw new BadRequestException('İkame kabulü için önce "Tedarikçi deposuna vardım" denmeli');
        }

        const orig = await tx.purchaseBatchItem.findFirst({
          where: { id: itemId, batchId: trip.batchId },
          include: { variant: { include: { product: { select: { name: true } } } } },
        });
        if (!orig) throw new NotFoundException('Eksik ürün kalemi bulunamadı');

        const origPrice = orig.expectedUnitPrice
          ? Number(orig.expectedUnitPrice)
          : orig.variant.salePrice
            ? Number(orig.variant.salePrice)
            : orig.variant.listPrice
              ? Number(orig.variant.listPrice)
              : null;

        let resolvedVariant = dto.offeredVariantId
          ? await tx.variant.findUnique({
              where: { id: dto.offeredVariantId },
              include: { product: { select: { id: true, name: true } } },
            })
          : null;

        if (!resolvedVariant) {
          const hit = await tx.productBarcode.findFirst({
            where: { code: cleanBarcode, variant: { status: { not: 'ARCHIVED' } } },
            include: { variant: { include: { product: { select: { id: true, name: true } } } } },
          });
          if (hit) resolvedVariant = hit.variant;
        }

        const offeredPriceNum =
          dto.offeredPrice !== undefined
            ? dto.offeredPrice
            : resolvedVariant?.salePrice
              ? Number(resolvedVariant.salePrice)
              : resolvedVariant?.listPrice
                ? Number(resolvedVariant.listPrice)
                : null;
        const offeredName = dto.offeredName?.trim() || resolvedVariant?.product.name || `İkame Ürün · ${cleanBarcode}`;
        const priceDiff =
          origPrice !== null && offeredPriceNum !== null ? Number((offeredPriceNum - origPrice).toFixed(2)) : null;

        if (dto.decision === 'REJECTED') {
          const sub = await tx.batchSubstitution.create({
            data: {
              batchId: trip.batchId,
              tripId,
              originalItemId: orig.id,
              offeredVariantId: resolvedVariant?.id ?? null,
              offeredBarcode: cleanBarcode,
              offeredName,
              originalPrice: origPrice !== null ? new Prisma.Decimal(origPrice) : null,
              offeredPrice: offeredPriceNum !== null ? new Prisma.Decimal(offeredPriceNum) : null,
              priceDiff: priceDiff !== null ? new Prisma.Decimal(priceDiff) : null,
              qty,
              decision: 'REJECTED',
              note: dto.note?.trim() || 'Fiyat/değer farkı nedeniyle reddedildi',
              decidedById: user.id,
            },
          });
          await this.event(tx, {
            actorId: user.id,
            eventType: 'TRIP_SUBSTITUTION_REJECTED',
            batchId: trip.batchId,
            tripId,
            note: `${orig.variant.product.name} yerine teklif edilen ${offeredName} reddedildi`,
            data: { originalItemId: orig.id, offeredBarcode: cleanBarcode, originalPrice: origPrice, offeredPrice: offeredPriceNum, priceDiff },
          });
          await this.audit.log(ctx, 'REJECT_SUBSTITUTION', 'BatchSubstitution', sub.id, undefined, sub, tx);
          return { decision: 'REJECTED', substitution: sub, createdUnits: [] };
        }

        // ACCEPTED: Orijinal satırda en fazla (expectedQty - receivedQty) kadar eksik/ikame alanı aç
        const maxSubstitutable = orig.expectedQty - orig.receivedQty;
        const existingAcceptedAgg = await tx.batchSubstitution.aggregate({
          where: { originalItemId: orig.id, decision: 'ACCEPTED' },
          _sum: { qty: true },
        });
        const totalAcceptedAfter = (existingAcceptedAgg._sum.qty ?? 0) + qty;
        if (totalAcceptedAfter > maxSubstitutable) {
          throw new BadRequestException(
            `${orig.variant.product.name} için ikame edilebilir kalan en fazla adet ${maxSubstitutable - (existingAcceptedAgg._sum.qty ?? 0)}`,
          );
        }

        const nextShortage = Math.min(maxSubstitutable, Math.max(orig.shortageQty, totalAcceptedAfter));
        await tx.purchaseBatchItem.update({
          where: { id: orig.id },
          data: {
            shortageQty: nextShortage,
            resolutionStatus: 'SUBSTITUTED',
            resolutionNote: dto.note?.trim() || `Yerine ikame alındı: ${offeredName} (${cleanBarcode})`,
          },
        });

        let targetVariantId = resolvedVariant?.id;
        let targetProductName = resolvedVariant?.product.name ?? offeredName;
        let targetSku = resolvedVariant?.sku ?? '';
        let hadExistingCard = Boolean(resolvedVariant);

        if (!targetVariantId) {
          const ensured = await this.ensureDraftVariantForBarcode(tx, {
            barcode: cleanBarcode,
            name: offeredName,
            price: offeredPriceNum,
            isExtra: false,
          });
          targetVariantId = ensured.variantId;
          targetProductName = ensured.productName;
          targetSku = ensured.sku;
          hadExistingCard = ensured.hadExistingCard;
        }

        // Aynı (batchId, targetVariantId, cleanBarcode) varsa güncelle, yoksa ikame satırı oluştur
        const existingSubItem = await tx.purchaseBatchItem.findUnique({
          where: {
            batchId_variantId_barcodeCode: {
              batchId: trip.batchId,
              variantId: targetVariantId,
              barcodeCode: cleanBarcode,
            },
          },
        });

        const subItem = existingSubItem
          ? await tx.purchaseBatchItem.update({
              where: { id: existingSubItem.id },
              data: {
                expectedQty: { increment: qty },
                receivedQty: { increment: qty },
                replacesItemId: existingSubItem.replacesItemId ?? orig.id,
                needsProductCard: existingSubItem.needsProductCard || !hadExistingCard,
              },
            })
          : await tx.purchaseBatchItem.create({
              data: {
                batchId: trip.batchId,
                variantId: targetVariantId,
                barcodeCode: cleanBarcode,
                codeType: detectBarcodeType(cleanBarcode),
                expectedQty: qty,
                receivedQty: qty,
                resolutionStatus: 'COMPLETED',
                replacesItemId: orig.id,
                needsProductCard: !hadExistingCard,
                expectedUnitPrice: offeredPriceNum !== null ? new Prisma.Decimal(offeredPriceNum) : null,
                resolutionNote: `İkame (${orig.variant.product.name} yerine)`,
              },
            });

        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();
        if (trip.status === 'AT_SUPPLIER') {
          await tx.preAcceptTrip.update({ where: { id: tripId }, data: { status: 'PRE_ACCEPTING', preAcceptStartedAt: now } });
        }

        const createdUnits = await tx.unit.createManyAndReturn({
          data: Array.from({ length: qty }, () => ({
            variantId: targetVariantId!,
            purchaseBatchId: trip.batchId,
            purchaseBatchItemId: subItem.id,
            originalBarcodeCode: cleanBarcode,
            barcodeCode: cleanBarcode,
            receiptKind: 'SUBSTITUTE' as const,
            extraNote: `İkame (${orig.variant.product.name} yerine)`,
            status: 'PRE_ACCEPTED' as const,
            locationId: transit.id,
            preAcceptedAt: now,
            preAcceptedById: user.id,
            preAcceptTripId: tripId,
          })),
          select: { id: true, erpSerial: true, barcodeCode: true, status: true, createdAt: true },
        });
        const subVarEq = await tx.variant?.findUnique?.({
          where: { id: targetVariantId! },
          select: { equivalenceGroup: { select: { altCode: true, status: true } } },
        });
        const subAltCode =
          subVarEq?.equivalenceGroup?.status === 'ACTIVE' ? subVarEq.equivalenceGroup.altCode : undefined;

        await tx.stockMovement.createMany({
          data: createdUnits.map((u) => ({
            unitId: u.id,
            type: 'RECEIPT' as const,
            toLocationId: transit.id,
            userId: user.id,
            refType: 'PRE_ACCEPT_TRIP',
            refId: tripId,
            note: `Dış kabul ikame: ${orig.variant.product.name} → ${targetProductName} (${cleanBarcode})`,
          })),
        });

        const sub = await tx.batchSubstitution.create({
          data: {
            batchId: trip.batchId,
            tripId,
            originalItemId: orig.id,
            offeredVariantId: targetVariantId,
            offeredBarcode: cleanBarcode,
            offeredName: targetProductName,
            originalPrice: origPrice !== null ? new Prisma.Decimal(origPrice) : null,
            offeredPrice: offeredPriceNum !== null ? new Prisma.Decimal(offeredPriceNum) : null,
            priceDiff: priceDiff !== null ? new Prisma.Decimal(priceDiff) : null,
            qty,
            decision: 'ACCEPTED',
            note: dto.note?.trim() || null,
            decidedById: user.id,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'TRIP_ITEM_SUBSTITUTED',
          batchId: trip.batchId,
          tripId,
          note: `${orig.variant.product.name} yerine ${targetProductName} (${qty} adet) ikame alındı`,
          data: {
            originalItemId: orig.id,
            substituteItemId: subItem.id,
            offeredBarcode: cleanBarcode,
            originalPrice: origPrice,
            offeredPrice: offeredPriceNum,
            priceDiff,
            needsProductCard: !hadExistingCard,
          },
        });
        await this.audit.log(ctx, 'ACCEPT_SUBSTITUTION', 'BatchSubstitution', sub.id, undefined, sub, tx);

        return {
          decision: 'ACCEPTED',
          substitution: sub,
          substituteItem: subItem,
          needsProductCard: !hadExistingCard,
          createdCount: createdUnits.length,
          createdUnits: createdUnits.map((u) => ({
            id: u.id,
            erpSerial: u.erpSerial.trim(),
            barcodeCode: u.barcodeCode ?? cleanBarcode,
            altCode: subAltCode,
            productName: targetProductName,
            variantSku: targetSku,
            receiptKind: 'SUBSTITUTE',
            status: u.status,
            createdAt: u.createdAt,
          })),
        };
      },
      { timeout: 60_000 },
    );
  }
}
