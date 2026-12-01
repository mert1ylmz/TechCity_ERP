import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BarcodeType, BatchStage, Prisma, TripStatus } from '@prisma/client';
import { Subject } from 'rxjs';
import { detectBarcodeType, normalizeBarcode } from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { loadCategoryPathMap } from '../catalog/category-path';
import { PrismaService } from '../prisma/prisma.service';
import {
  AddManualBatchItemDto,
  AmazonLpnScanDto,
  ApproveBatchSubstitutionDto,
  AssignBatchDto,
  BindAlternateBarcodeDto,
  BindBatchItemBarcodeDto,
  BlindScanDto,
  CompleteCardWorkDto,
  ConfirmPurchaseDto,
  CreateDirectReceiptDto,
  CreateTripDto,
  GoodsReceiptScanDto,
  MarkShortageDto,
  OpenInboundPackageDto,
  PreAcceptDto,
  PreAcceptExtraDto,
  ReportPackageIssueDto,
  ResolveExtraUnitDto,
  SubstituteBatchItemDto,
  ToggleBatchItemCancelDto,
  TripTransitionDto,
  UpdateBatchItemDto,
  UpdateBatchWaybillDto,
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
  private readonly tripStreams = new Map<string, Subject<{ data: { type: string; at: string } }>>();

  constructor(private prisma: PrismaService, private audit: AuditService) {}

  streamTripEvents(tripId: string) {
    let subject = this.tripStreams.get(tripId);
    if (!subject) {
      subject = new Subject<{ data: { type: string; at: string } }>();
      this.tripStreams.set(tripId, subject);
    }
    return subject.asObservable();
  }

  private emitTripUpdate(tripId: string) {
    const subject = this.tripStreams.get(tripId);
    if (subject) {
      subject.next({ data: { type: 'TRIP_UPDATED', at: new Date().toISOString() } });
    }
  }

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

  private canViewCost(user?: AuthUser): boolean {
    if (!user) return false;
    return user.permissions.includes('finance.view_cost') || user.permissions.includes('user.manage');
  }

  private canViewExpectedList(user?: AuthUser): boolean {
    if (!user) return false;
    return user.permissions.includes('batch.assign') || user.permissions.includes('user.manage');
  }

  private canViewBatch(user?: AuthUser): boolean {
    if (!user) return false;
    return (
      user.permissions.includes('batch.assign') ||
      user.permissions.includes('user.manage') ||
      user.permissions.includes('catalog.write') ||
      user.permissions.includes('goods_receipt.write')
    );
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
      .filter((u) => {
        if (!permission) return true;
        if (permission === 'goods_receipt.receivers') {
          const isPurchasing =
            u.permissions.includes('batch.assign') &&
            !u.permissions.includes('goods_receipt.write') &&
            !u.permissions.includes('user.manage');
          if (isPurchasing) return false;
          return (
            u.permissions.includes('goods_receipt.write') ||
            u.permissions.includes('preaccept.write') ||
            u.permissions.includes('user.manage')
          );
        }
        return u.permissions.includes(permission) || u.permissions.includes('user.manage');
      })
      .map(({ permissions: _p, ...rest }) => rest);
  }

  // ───────────────────────── Alım partisi (satın alma belgesi) ─────────────────────────

  async listBatches(user?: AuthUser) {
    if (user && !this.canViewBatch(user)) {
      throw new ForbiddenException('Alım partilerini görüntüleme yetkiniz yok');
    }
    const viewCost = user ? this.canViewCost(user) : true;
    const batches = await this.prisma.purchaseBatch.findMany({
      where: { status: { not: 'CANCELLED' } },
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
      items: b.items.map((i) => ({
        ...i,
        expectedUnitPrice: viewCost && i.expectedUnitPrice ? Number(i.expectedUnitPrice) : null,
        variant: {
          ...i.variant,
          listPrice: viewCost && i.variant.listPrice ? Number(i.variant.listPrice) : null,
          salePrice: viewCost && i.variant.salePrice ? Number(i.variant.salePrice) : null,
        },
      })),
      purchasedBy: this.person(names, b.purchasedById ?? b.createdById),
      assignedTo: this.person(names, b.assignedToId),
      trips: b.trips.map((t) => ({
        id: t.id,
        status: t.status,
        statusLabel: TRIP_STATUS_TR[t.status],
        deliveryMode: (t as { deliveryMode?: string }).deliveryMode ?? 'SUPPLIER_PICKUP',
        destinationName: t.destinationName,
        assignedTo: this.person(names, t.assignedToId),
      })),
    }));
  }

  async getBatch(user: AuthUser, id: string) {
    if (!this.canViewBatch(user)) {
      throw new ForbiddenException('Alım partisi detayını görüntüleme yetkiniz yok');
    }
    const viewCost = this.canViewCost(user);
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

    const notFoundEventsQ = this.prisma.processEvent.findMany({ where: { batchId: id }, orderBy: { id: 'asc' } });
    const [events, unitGroups, itemUnitGroups, extraUnits, lastScannedPlannedUnit, categoryPaths] = await Promise.all([
      notFoundEventsQ,
      this.prisma.unit.groupBy({
        by: ['preAcceptTripId', 'status', 'receiptKind'],
        where: { purchaseBatchId: id, status: { not: 'CANCELLED' } },
        _count: { _all: true },
      }),
      typeof (this.prisma.unit as any).groupBy === 'function'
        ? this.prisma.unit.groupBy({
            by: ['purchaseBatchItemId', 'receiptKind'],
            where: { purchaseBatchId: id, purchaseBatchItemId: { not: null }, status: { not: 'CANCELLED' } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      this.prisma.unit.findMany({
        where: { purchaseBatchId: id, receiptKind: 'EXTRA', purchaseBatchItemId: null, status: { not: 'CANCELLED' } },
        orderBy: { createdAt: 'desc' },
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true, status: true, needsEnrichment: true, enrichmentData: true } },
            },
          },
        },
      }),
      typeof (this.prisma.unit as any).findFirst === 'function'
        ? this.prisma.unit.findFirst({
            where: {
              purchaseBatchId: id,
              status: { not: 'CANCELLED' },
              receiptKind: { in: ['PLANNED', 'SUBSTITUTE'] },
              preAcceptedAt: { not: null },
            },
            orderBy: [{ preAcceptedAt: 'desc' }, { createdAt: 'desc' }],
            include: {
              variant: {
                include: {
                  product: { select: { id: true, name: true, imageUrl: true } },
                },
              },
            },
          })
        : Promise.resolve(null),
      loadCategoryPathMap(this.prisma),
    ]);

    const notFoundRawBarcodes = events
      .filter((e) => e.eventType === 'PRE_ACCEPT_SCAN_NOT_FOUND')
      .map((e) => String(((e.data as Record<string, unknown> | null) ?? {}).barcode ?? '').trim())
      .filter(Boolean);
    const notFoundCatalogMap = await this.lookupCatalogProductsByBarcodes(notFoundRawBarcodes);

    const names = await this.userNames([
      b.createdById,
      b.purchasedById,
      b.assignedToId,
      b.assignedById,
      b.assignmentRejectedById,
      b.cardWorkStartedById,
      b.cardWorkCompletedById,
      lastScannedPlannedUnit?.preAcceptedById,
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

    const manualAddedItemIds = new Set<string>();
    type CorrectionDetail = {
      wrongBarcode: string;
      wrongBarcodeType: string | null;
      reason: string | null;
      at: string;
      actorName: string | null;
    };
    const correctionsByItemId = new Map<string, CorrectionDetail[]>();
    const correctionsByBarcode = new Map<string, CorrectionDetail[]>();
    for (const ev of events) {
      const d = (ev.data as Record<string, unknown> | null) ?? {};
      if (ev.eventType === 'BATCH_MANUAL_ITEM_ADDED') {
        if (typeof d.batchItemId === 'string' && d.batchItemId) {
          manualAddedItemIds.add(d.batchItemId);
        }
      } else if (ev.eventType === 'PRE_ACCEPT_BARCODE_CORRECTION' && d.matched !== false) {
        const detail: CorrectionDetail = {
          wrongBarcode: String(d.wrongBarcode ?? ''),
          wrongBarcodeType: d.wrongBarcodeType ? String(d.wrongBarcodeType) : null,
          reason: (d.reason ? String(d.reason) : null) ?? ev.note ?? null,
          at: ev.at.toISOString(),
          actorName: this.person(names, ev.actorId)?.name ?? null,
        };
        if (typeof d.batchItemId === 'string' && d.batchItemId) {
          const list = correctionsByItemId.get(d.batchItemId) ?? [];
          list.push(detail);
          correctionsByItemId.set(d.batchItemId, list);
        } else {
          const code = normalizeBarcode(String(d.correctedBarcode ?? ''));
          if (code) {
            const list = correctionsByBarcode.get(code) ?? [];
            list.push(detail);
            correctionsByBarcode.set(code, list);
          }
        }
      }
    }

    const extraByItemId = new Map<string, number>();
    for (const g of itemUnitGroups as { purchaseBatchItemId: string | null; receiptKind: string; _count: { _all: number } }[]) {
      if (g.purchaseBatchItemId && g.receiptKind === 'EXTRA') {
        extraByItemId.set(g.purchaseBatchItemId, (extraByItemId.get(g.purchaseBatchItemId) ?? 0) + g._count._all);
      }
    }
    const classifiedItems = b.items.map((i) => {
      const barcodeCorrections = [
        ...(correctionsByItemId.get(i.id) ?? []),
        ...(correctionsByBarcode.get(normalizeBarcode(i.barcodeCode)) ?? []),
      ];
      return {
        ...i,
        ...this.classifyBatchItem(i, extraByItemId.get(i.id) ?? 0),
        isManualAdded: Boolean(
          i.resolutionNote?.includes('[MANUEL_EKLENDI]') || manualAddedItemIds.has(i.id),
        ),
        isBarcodeCorrected: barcodeCorrections.length > 0,
        barcodeCorrectedCount: barcodeCorrections.length,
        barcodeCorrections,
      };
    });

    const plannedItems = classifiedItems.filter((i) => !i.isCancelled && i.itemKind === 'PLANNED');
    const summaryCounts = {
      plannedExpected: plannedItems.reduce((s, i) => s + i.expectedQty, 0),
      plannedReceived: plannedItems.reduce((s, i) => s + i.receivedQty, 0),
      plannedShortage: plannedItems.reduce((s, i) => s + i.shortageQty, 0),
      plannedGoodsReceived: plannedItems.reduce((s, i) => s + i.goodsReceivedQty, 0),
      extraCount: extraUnits.length,
      substituteCount: classifiedItems.filter((i) => i.itemKind === 'SUBSTITUTE').reduce((s, i) => s + i.receivedQty, 0),
    };

    const resolvedNotFoundAtByBarcode = new Map<string, number>();
    for (const ev of events) {
      if (ev.eventType !== 'BATCH_MANUAL_ITEM_ADDED' && ev.eventType !== 'TRIP_ITEM_SUBSTITUTED') continue;
      const d = (ev.data as Record<string, unknown> | null) ?? {};
      const rawCode = ev.eventType === 'TRIP_ITEM_SUBSTITUTED' ? d.offeredBarcode : d.barcode;
      const code = normalizeBarcode(String(rawCode ?? ''));
      if (!code) continue;
      const ts = ev.at.getTime();
      if (ts > (resolvedNotFoundAtByBarcode.get(code) ?? -1)) {
        resolvedNotFoundAtByBarcode.set(code, ts);
      }
    }

    const notFoundScans = events
      .filter((e) => {
        if (e.eventType !== 'PRE_ACCEPT_SCAN_NOT_FOUND') return false;
        const d = (e.data as Record<string, unknown> | null) ?? {};
        const code = normalizeBarcode(String(d.barcode ?? ''));
        const resolvedAt = resolvedNotFoundAtByBarcode.get(code);
        return resolvedAt == null || resolvedAt < e.at.getTime();
      })
      .map((e) => {
        const d = (e.data as Record<string, unknown> | null) ?? {};
        const barcode = String(d.barcode ?? '').trim();
        const catHit = notFoundCatalogMap.get(barcode);
        return {
          id: e.id.toString(),
          at: e.at,
          tripId: e.tripId,
          barcode,
          reason: String(d.reason ?? 'NOT_IN_BATCH'),
          actor: this.person(names, e.actorId),
          productId: catHit?.productId ?? null,
          productName: catHit?.productName ?? null,
          imageUrl: catHit?.imageUrl ?? null,
        };
      })
      .reverse();

    const lastScannedBatchItem = lastScannedPlannedUnit?.purchaseBatchItemId
      ? b.items.find((i) => i.id === lastScannedPlannedUnit.purchaseBatchItemId) ?? null
      : null;

    const lastScannedPlanned =
      lastScannedPlannedUnit && lastScannedPlannedUnit.variant?.product
        ? {
            id: lastScannedPlannedUnit.id,
            erpSerial: lastScannedPlannedUnit.erpSerial.trim(),
            barcodeCode: lastScannedPlannedUnit.barcodeCode,
            receiptKind: this.normalizeUnitReceiptKind(
              lastScannedPlannedUnit.receiptKind,
              lastScannedPlannedUnit.extraNote,
              lastScannedBatchItem,
            ),
            preAcceptedAt: lastScannedPlannedUnit.preAcceptedAt,
            preAcceptedBy: this.person(names, lastScannedPlannedUnit.preAcceptedById),
            productId: lastScannedPlannedUnit.variant.product.id,
            productName: lastScannedPlannedUnit.variant.product.name,
            imageUrl: lastScannedPlannedUnit.variant.product.imageUrl ?? null,
            sku: lastScannedPlannedUnit.variant.sku,
            batchItemId: lastScannedPlannedUnit.purchaseBatchItemId,
            itemExpectedQty: lastScannedBatchItem?.expectedQty ?? null,
            itemReceivedQty: lastScannedBatchItem?.receivedQty ?? null,
          }
        : null;

    return {
      ...b,
      canViewCost: viewCost,
      summaryCounts,
      notFoundScans,
      lastScannedPlannedUnit: lastScannedPlanned,
      purchasedBy: this.person(names, b.purchasedById ?? b.createdById),
      assignedTo: this.person(names, b.assignedToId),
      assignedBy: this.person(names, b.assignedById),
      assignmentRejectedBy: this.person(names, b.assignmentRejectedById),
      cardWorkStartedBy: this.person(names, b.cardWorkStartedById),
      cardWorkCompletedBy: this.person(names, b.cardWorkCompletedById),
      items: classifiedItems.map((i) => ({
        ...i,
        expectedUnitPrice: viewCost && i.expectedUnitPrice ? Number(i.expectedUnitPrice) : null,
        substitutions: i.substitutions.map((sub) => ({
          ...sub,
          originalPrice: viewCost && sub.originalPrice ? Number(sub.originalPrice) : null,
          offeredPrice: viewCost && sub.offeredPrice ? Number(sub.offeredPrice) : null,
          priceDiff: viewCost && sub.priceDiff ? Number(sub.priceDiff) : null,
        })),
        variant: {
          ...i.variant,
          listPrice: viewCost && i.variant.listPrice ? Number(i.variant.listPrice) : null,
          salePrice: viewCost && i.variant.salePrice ? Number(i.variant.salePrice) : null,
          product: { ...i.variant.product, categoryPath: categoryPaths.get(i.variant.product.categoryId) ?? [] },
        },
      })),
      extraUnits: extraUnits.map((u) => {
        const ed = (u.variant.product.enrichmentData as Record<string, unknown> | null) ?? {};
        return {
          id: u.id,
          erpSerial: u.erpSerial.trim(),
          barcodeCode: u.barcodeCode,
          extraNote: u.extraNote,
          status: u.status,
          lpn: (u as { lpn?: string | null }).lpn ?? null,
          inboundPackageId: (u as { inboundPackageId?: string | null }).inboundPackageId ?? null,
          isUnbilledExtra: Boolean((u as { isUnbilledExtra?: boolean }).isUnbilledExtra),
          preAcceptedAt: u.preAcceptedAt,
          goodsReceivedAt: u.goodsReceivedAt,
          productId: u.variant.product.id,
          productName: u.variant.product.name,
          productStatus: u.variant.product.status,
          needsEnrichment: u.variant.product.needsEnrichment,
          cardAssignedToName: typeof ed.cardAssignedToName === 'string' ? ed.cardAssignedToName : null,
          sku: u.variant.sku,
        };
      }),
      trips: b.trips.map((t) => ({
        ...t,
        deliveryMode: (t as { deliveryMode?: string }).deliveryMode ?? 'SUPPLIER_PICKUP',
        purchaserApprovedAt:
          timeline.find((e) => e.tripId === t.id && e.eventType === 'PRE_ACCEPT_PURCHASER_APPROVED')?.at ?? null,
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

  // ───────────────────────── Satın alma onayı & kısmi kalem iptali ─────────────────────────

  async confirmBatchPurchased(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    dto: ConfirmPurchaseDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      if (batch.status === 'CANCELLED') {
        throw new BadRequestException('İptal edilmiş belge satın alındı olarak işaretlenemez');
      }

      const cancelledSet = new Set(dto.cancelledItemIds ?? []);
      if (cancelledSet.size > 0) {
        await tx.purchaseBatchItem.updateMany({
          where: { id: { in: [...cancelledSet] }, batchId, receivedQty: 0 },
          data: { isCancelled: true },
        });
      }

      for (const iq of dto.itemQuantities ?? []) {
        const target = batch.items.find((i) => i.id === iq.itemId);
        if (!target) continue;
        if (iq.expectedQty < target.receivedQty) {
          throw new BadRequestException(
            `${target.barcodeCode} için beklenen adet, şimdiden alınan (${target.receivedQty}) adetten az olamaz`,
          );
        }
        await tx.purchaseBatchItem.update({
          where: { id: iq.itemId },
          data: { expectedQty: iq.expectedQty },
        });
      }

      const refreshedItems = await tx.purchaseBatchItem.findMany({
        where: { batchId, isCancelled: false },
      });
      if (refreshedItems.length === 0) {
        throw new BadRequestException('En az bir aktif ürün kalemi kalmalıdır; tüm ürünler iptal edilemez');
      }

      const now = new Date();
      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: {
          isPurchased: true,
          purchasedAt: batch.purchasedAt ?? now,
          purchasedById: user.id,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'PURCHASE_CONFIRMED',
        batchId,
        note:
          dto.note?.trim() ||
          `Satın alma kesinleşti (${refreshedItems.length} aktif kalem${cancelledSet.size > 0 ? `, ${cancelledSet.size} kalem alımdan çıkarıldı` : ''}) → Dış kabule açıldı`,
        data: {
          activeItemCount: refreshedItems.length,
          cancelledCount: cancelledSet.size,
        },
      });
      await this.audit.log(ctx, 'CONFIRM_PURCHASE', 'PurchaseBatch', batchId, batch, updated, tx);

      return updated;
    });
  }

  async toggleBatchItemCancel(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    itemId: string,
    dto: ToggleBatchItemCancelDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const item = await tx.purchaseBatchItem.findFirst({
        where: { id: itemId, batchId },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!item) throw new NotFoundException('Alım kalemi bulunamadı');
      if (dto.isCancelled && item.receivedQty > 0) {
        throw new BadRequestException(
          `${item.variant.product.name} için ${item.receivedQty} adet dış kabul yapılmış, alımdan çıkarılamaz`,
        );
      }

      const updated = await tx.purchaseBatchItem.update({
        where: { id: itemId },
        data: { isCancelled: dto.isCancelled },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: dto.isCancelled ? 'BATCH_ITEM_CANCELLED' : 'BATCH_ITEM_RESTORED',
        batchId,
        note:
          dto.note?.trim() ||
          `${item.variant.product.name} (${item.barcodeCode}) ${dto.isCancelled ? 'alımdan çıkarıldı (iptal)' : 'tekrar alıma dahil edildi'}`,
        data: { itemId, isCancelled: dto.isCancelled },
      });
      await this.audit.log(
        ctx,
        dto.isCancelled ? 'CANCEL_BATCH_ITEM' : 'RESTORE_BATCH_ITEM',
        'PurchaseBatchItem',
        itemId,
        item,
        updated,
        tx,
      );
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
      if (!batch.isPurchased) {
        throw new BadRequestException(
          'Bu alım partisi henüz "Satın Alındı" olarak onaylanmadı. Dış kabul seferi açmadan önce Alım Partisi ekranından "Satın Alındı Olarak İşaretle" butonuna basılmalıdır.',
        );
      }
      if (!batch.cardWorkCompletedAt) {
        throw new BadRequestException('Ürün kartları tamamlanmadan dış kabul seferi görevlendirilemez');
      }
      const remaining = batch.items
        .filter((i) => !i.isCancelled)
        .reduce((s, i) => s + Math.max(0, i.expectedQty - i.receivedQty), 0);
      if (remaining <= 0) throw new BadRequestException('Bu belgede dış kabul edilecek ürün kalmadı');

      const trip = await tx.preAcceptTrip.create({
        data: {
          batchId,
          deliveryMode: 'SUPPLIER_PICKUP',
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
        data: { assigneeIds, deliveryMode: 'SUPPLIER_PICKUP', destinationName: trip.destinationName, destinationNote: trip.destinationNote, vehiclePlate: trip.vehiclePlate, driverName: trip.driverName },
      });
      await this.audit.log(ctx, 'CREATE', 'PreAcceptTrip', trip.id, undefined, trip, tx);
      return trip;
    });
  }

  async createDirectReceipt(user: AuthUser, ctx: AuditContext, batchId: string, dto: CreateDirectReceiptDto) {
    const receiverIds = await this.resolveStaffIds(undefined, dto.receiverIds, 'goods_receipt.write', 'iç kabul depo personeli');
    if (receiverIds.length === 0) throw new BadRequestException('En az bir iç kabul depo personeli seçilmeli');

    return this.prisma.$transaction(
      async (tx) => {
        await this.lockBatch(tx, batchId);
        const batch = await tx.purchaseBatch.findUnique({
          where: { id: batchId },
          include: {
            items: {
              orderBy: { id: 'asc' },
              include: {
                variant: {
                  include: {
                    product: { select: { id: true, name: true } },
                    equivalenceGroup: { select: { altCode: true, status: true } },
                  },
                },
              },
            },
          },
        });
        if (!batch) throw new NotFoundException('Alım partisi bulunamadı');
        if (batch.status === 'CANCELLED') throw new BadRequestException('İptal edilmiş belge için iç kabul başlatılamaz');
        if (!batch.isPurchased) {
          throw new BadRequestException('Bu alım partisi henüz "Satın Alındı" olarak onaylanmadı');
        }

        const openItems = batch.items.filter((i) => !i.isCancelled && i.expectedQty - i.receivedQty - i.shortageQty > 0);
        if (openItems.length === 0) {
          throw new BadRequestException('Bu belgede iç kabul bekleyen ürün kalmadı');
        }

        const now = new Date();
        const trip = await tx.preAcceptTrip.create({
          data: {
            batchId,
            deliveryMode: 'DIRECT_WAREHOUSE',
            status: 'HANDED_OVER',
            assignedToId: user.id,
            assigneeIds: [user.id],
            assignedById: user.id,
            handedOverToId: receiverIds[0],
            receiverIds,
            handedOverById: user.id,
            handedOverAt: now,
            arrivedAtWarehouseAt: now,
            destinationName: 'Tech City İç Kabul Deposu (Doğrudan Teslim)',
            destinationNote: dto.note?.trim() || 'Tedarikçi ürünleri doğrudan Tech City deposuna teslim ediyor',
          },
        });

        const prepareNow = dto.prepareSerialsNow !== false;
        let createdUnits: Array<{
          id: string;
          erpSerial: string;
          barcodeCode: string;
          altCode?: string;
          productName: string;
          variantSku: string;
          status: string;
          createdAt: Date;
        }> = [];

        if (prepareNow) {
          const transit = await this.ensureTransitLocation(tx);
          const unitsToInsert: Array<{
            variantId: string;
            purchaseBatchId: string;
            purchaseBatchItemId: string;
            originalBarcodeCode: string;
            barcodeCode: string;
            receiptKind: 'PLANNED' | 'SUBSTITUTE';
            status: 'PRE_ACCEPTED';
            locationId: string;
            preAcceptedAt: Date;
            preAcceptedById: string;
            preAcceptTripId: string;
          }> = [];

          for (const item of openItems) {
            const rem = item.expectedQty - item.receivedQty - item.shortageQty;
            for (let k = 0; k < rem; k++) {
              unitsToInsert.push({
                variantId: item.variantId,
                purchaseBatchId: batch.id,
                purchaseBatchItemId: item.id,
                originalBarcodeCode: item.barcodeCode,
                barcodeCode: item.barcodeCode,
                receiptKind: item.replacesItemId ? 'SUBSTITUTE' : 'PLANNED',
                status: 'PRE_ACCEPTED',
                locationId: transit.id,
                preAcceptedAt: now,
                preAcceptedById: user.id,
                preAcceptTripId: trip.id,
              });
            }
            await tx.purchaseBatchItem.update({
              where: { id: item.id },
              data: {
                receivedQty: { increment: rem },
                ...(item.resolutionStatus === 'OPEN' ? { resolutionStatus: 'COMPLETED' } : {}),
              },
            });
          }

          if (unitsToInsert.length > 0) {
            const inserted = await tx.unit.createManyAndReturn({
              data: unitsToInsert,
              select: { id: true, erpSerial: true, purchaseBatchItemId: true, barcodeCode: true, status: true, createdAt: true },
            });
            await tx.stockMovement.createMany({
              data: inserted.map((u) => ({
                unitId: u.id,
                type: 'RECEIPT' as const,
                toLocationId: transit.id,
                userId: user.id,
                refType: 'DIRECT_WAREHOUSE_RECEIPT',
                refId: trip.id,
                note: `Doğrudan iç kabul ERP seri hazırlığı (${batch.referenceNo})`,
              })),
            });
            const itemMap = new Map(openItems.map((i) => [i.id, i]));
            createdUnits = inserted.map((u) => {
              const item = u.purchaseBatchItemId ? itemMap.get(u.purchaseBatchItemId) : undefined;
              const eq = item?.variant.equivalenceGroup;
              return {
                id: u.id,
                erpSerial: u.erpSerial.trim(),
                barcodeCode: u.barcodeCode ?? item?.barcodeCode ?? '',
                altCode: eq?.status === 'ACTIVE' ? eq.altCode : undefined,
                productName: item?.variant.product.name ?? 'Ürün',
                variantSku: item?.variant.sku ?? '',
                status: u.status,
                createdAt: u.createdAt,
              };
            });
          }
        }

        await tx.purchaseBatch.update({
          where: { id: batchId },
          data: {
            stage: 'GOODS_RECEIVING',
            status: prepareNow ? 'COMPLETED' : 'RECEIVING',
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'TRIP_CREATED',
          batchId,
          tripId: trip.id,
          targetUserId: receiverIds[0],
          note: prepareNow
            ? `Doğrudan iç kabul başlatıldı ve ${createdUnits.length} adet ERP seri numarası hazırlandı`
            : 'Doğrudan iç kabul başlatıldı (ERP serileri iç kabulde okutuldukça üretilecek)',
          data: { deliveryMode: 'DIRECT_WAREHOUSE', receiverIds, preparedSerialCount: createdUnits.length },
        });
        await this.audit.log(ctx, 'CREATE_DIRECT_RECEIPT', 'PreAcceptTrip', trip.id, undefined, { receiverIds, preparedCount: createdUnits.length }, tx);

        return {
          trip,
          preparedSerialCount: createdUnits.length,
          createdUnits,
        };
      },
      { timeout: 60_000 },
    );
  }

  async directPrepareSerials(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const trip = await this.loadTripForUpdate(tx, tripId);
        await this.lockBatch(tx, trip.batchId);
        if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu işlem için yetkiniz yok');
        }
        if ((trip as { deliveryMode?: string }).deliveryMode !== 'DIRECT_WAREHOUSE') {
          throw new BadRequestException('Bu işlem yalnızca Doğrudan İç Kabul teslimatlarında kullanılabilir');
        }
        const items = await tx.purchaseBatchItem.findMany({
          where: { batchId: trip.batchId, isCancelled: false },
          orderBy: { id: 'asc' },
          include: {
            variant: {
              include: {
                product: { select: { name: true } },
                equivalenceGroup: { select: { altCode: true, status: true } },
              },
            },
          },
        });
        const openItems = items.filter((i) => i.expectedQty - i.receivedQty - i.shortageQty > 0);
        if (openItems.length === 0) {
          throw new BadRequestException('ERP seri hazırlanacak bekleyen ürün kalmadı');
        }

        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();
        const unitsToInsert: Array<{
          variantId: string;
          purchaseBatchId: string;
          purchaseBatchItemId: string;
          originalBarcodeCode: string;
          barcodeCode: string;
          receiptKind: 'PLANNED' | 'SUBSTITUTE';
          status: 'PRE_ACCEPTED';
          locationId: string;
          preAcceptedAt: Date;
          preAcceptedById: string;
          preAcceptTripId: string;
        }> = [];

        for (const item of openItems) {
          const rem = item.expectedQty - item.receivedQty - item.shortageQty;
          for (let k = 0; k < rem; k++) {
            unitsToInsert.push({
              variantId: item.variantId,
              purchaseBatchId: trip.batchId,
              purchaseBatchItemId: item.id,
              originalBarcodeCode: item.barcodeCode,
              barcodeCode: item.barcodeCode,
              receiptKind: item.replacesItemId ? 'SUBSTITUTE' : 'PLANNED',
              status: 'PRE_ACCEPTED',
              locationId: transit.id,
              preAcceptedAt: now,
              preAcceptedById: user.id,
              preAcceptTripId: trip.id,
            });
          }
          await tx.purchaseBatchItem.update({
            where: { id: item.id },
            data: {
              receivedQty: { increment: rem },
              ...(item.resolutionStatus === 'OPEN' ? { resolutionStatus: 'COMPLETED' } : {}),
            },
          });
        }

        const inserted = await tx.unit.createManyAndReturn({
          data: unitsToInsert,
          select: { id: true, erpSerial: true, purchaseBatchItemId: true, barcodeCode: true, status: true, createdAt: true },
        });
        await tx.stockMovement.createMany({
          data: inserted.map((u) => ({
            unitId: u.id,
            type: 'RECEIPT' as const,
            toLocationId: transit.id,
            userId: user.id,
            refType: 'DIRECT_WAREHOUSE_RECEIPT',
            refId: trip.id,
            note: 'Doğrudan iç kabul ERP seri hazırlığı',
          })),
        });

        await tx.purchaseBatch.update({ where: { id: trip.batchId }, data: { status: 'COMPLETED' } });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'DIRECT_SERIALS_PREPARED',
          batchId: trip.batchId,
          tripId: trip.id,
          note: `${inserted.length} adet ERP seri numarası hazırlandı`,
          data: { count: inserted.length },
        });

        const itemMap = new Map(openItems.map((i) => [i.id, i]));
        return {
          createdCount: inserted.length,
          createdUnits: inserted.map((u) => {
            const item = u.purchaseBatchItemId ? itemMap.get(u.purchaseBatchItemId) : undefined;
            const eq = item?.variant.equivalenceGroup;
            return {
              id: u.id,
              erpSerial: u.erpSerial.trim(),
              barcodeCode: u.barcodeCode ?? item?.barcodeCode ?? '',
              altCode: eq?.status === 'ACTIVE' ? eq.altCode : undefined,
              productName: item?.variant.product.name ?? 'Ürün',
              variantSku: item?.variant.sku ?? '',
              status: u.status,
              createdAt: u.createdAt,
            };
          }),
        };
      },
      { timeout: 60_000 },
    );
  }

  async getTrip(user: AuthUser, id: string) {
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

    const deliveryMode = (t as { deliveryMode?: string }).deliveryMode ?? 'SUPPLIER_PICKUP';
    const isManager = this.canViewExpectedList(user);
    const viewCost = this.canViewCost(user);
    const blindMode = deliveryMode === 'SUPPLIER_PICKUP' && !isManager;

    const [units, names, categoryPaths, total, waiting, extraCount, substituteCount, notFoundEvents, manualAddEvents, approvedEvent, correctionEvents, itemUnitGroups, inboundPackages, packageIssues] = await Promise.all([
      this.prisma.unit.findMany({
        where: { preAcceptTripId: id, status: { not: 'CANCELLED' } },
        orderBy: { erpSerial: 'desc' },
        take: 500,
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true, imageUrl: true } },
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
      this.prisma.processEvent.findMany({
        where: { tripId: id, eventType: 'PRE_ACCEPT_SCAN_NOT_FOUND' },
        orderBy: { id: 'desc' },
        take: 200,
      }),
      this.prisma.processEvent.findMany({
        where: { batchId: t.batchId, eventType: { in: ['BATCH_MANUAL_ITEM_ADDED', 'TRIP_ITEM_SUBSTITUTED'] } },
        orderBy: { id: 'desc' },
        take: 200,
      }),
      this.prisma.processEvent.findFirst({
        where: { tripId: id, eventType: 'PRE_ACCEPT_PURCHASER_APPROVED' },
        orderBy: { id: 'desc' },
      }),
      this.prisma.processEvent.findMany({
        where: { tripId: id, eventType: 'PRE_ACCEPT_BARCODE_CORRECTION' },
        orderBy: { id: 'desc' },
        take: 200,
      }),
      typeof (this.prisma.unit as any).groupBy === 'function'
        ? this.prisma.unit.groupBy({
            by: ['purchaseBatchItemId', 'receiptKind'],
            where: { purchaseBatchId: t.batchId, purchaseBatchItemId: { not: null }, status: { not: 'CANCELLED' } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      typeof (this.prisma as any).inboundPackage?.findMany === 'function'
        ? (this.prisma as any).inboundPackage.findMany({
            where: { tripId: id },
            orderBy: { openedAt: 'desc' },
          })
        : Promise.resolve([]),
      typeof (this.prisma as any).packageIssue?.findMany === 'function'
        ? (this.prisma as any).packageIssue.findMany({
            where: { tripId: id },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const extraByItemId = new Map<string, number>();
    for (const g of itemUnitGroups as { purchaseBatchItemId: string | null; receiptKind: string; _count: { _all: number } }[]) {
      if (g.purchaseBatchItemId && g.receiptKind === 'EXTRA') {
        extraByItemId.set(g.purchaseBatchItemId, (extraByItemId.get(g.purchaseBatchItemId) ?? 0) + g._count._all);
      }
    }
    const classifiedBatchItems = t.batch.items.map((i) => ({
      ...i,
      ...this.classifyBatchItem(i, extraByItemId.get(i.id) ?? 0),
    }));

    const plannedItems = classifiedBatchItems.filter((i) => !i.isCancelled && i.itemKind === 'PLANNED');
    const plannedExpected = plannedItems.reduce((s, i) => s + i.expectedQty, 0);
    const plannedReceived = plannedItems.reduce((s, i) => s + i.receivedQty, 0);
    const plannedShortage = plannedItems.reduce((s, i) => s + i.shortageQty, 0);
    const unserializedCount = plannedItems.reduce(
      (s, i) => s + Math.max(0, i.expectedQty - i.receivedQty - i.shortageQty),
      0,
    );

    const approvalByBarcode = new Map<string, { kind: 'MANUAL_ADD' | 'SUBSTITUTE'; at: number; atIso: string }>();
    for (const ev of manualAddEvents) {
      const d = (ev.data as Record<string, unknown> | null) ?? {};
      const kind: 'MANUAL_ADD' | 'SUBSTITUTE' =
        ev.eventType === 'TRIP_ITEM_SUBSTITUTED' ? 'SUBSTITUTE' : 'MANUAL_ADD';
      const rawCode = kind === 'SUBSTITUTE' ? d.offeredBarcode : d.barcode;
      const code = normalizeBarcode(String(rawCode ?? ''));
      if (!code) continue;
      const ts = ev.at.getTime();
      const prev = approvalByBarcode.get(code);
      if (!prev || ts > prev.at) {
        approvalByBarcode.set(code, { kind, at: ts, atIso: ev.at.toISOString() });
      }
    }

    const notFoundBarcodes = notFoundEvents
      .map((e) => String(((e.data as Record<string, unknown> | null) ?? {}).barcode ?? '').trim())
      .filter(Boolean);
    const notFoundCatalogMap = await this.lookupCatalogProductsByBarcodes(notFoundBarcodes);

    const notFoundScans = notFoundEvents.map((e) => {
      const d = (e.data as Record<string, unknown> | null) ?? {};
      const barcode = String(d.barcode ?? '').trim();
      const normCode = normalizeBarcode(barcode);
      const catHit = notFoundCatalogMap.get(barcode);
      const approval = normCode ? approvalByBarcode.get(normCode) : undefined;
      const isApproved = Boolean(approval && approval.at >= e.at.getTime());
      const matchingUnit =
        isApproved && approval?.kind === 'MANUAL_ADD'
          ? units.find((u) => normalizeBarcode(u.barcodeCode ?? '') === normCode) ?? null
          : null;
      return {
        id: e.id.toString(),
        at: e.at,
        barcode,
        productId: catHit?.productId ?? null,
        productName: catHit?.productName ?? null,
        imageUrl: catHit?.imageUrl ?? null,
        purchasingApproved: isApproved ? approval!.kind : null,
        purchasingApprovedAt: isApproved ? approval!.atIso : null,
        approvedUnit: matchingUnit
          ? {
              id: matchingUnit.id,
              erpSerial: matchingUnit.erpSerial.trim(),
              barcodeCode: matchingUnit.barcodeCode ?? barcode,
              productName: matchingUnit.variant.product.name,
              altCode:
                matchingUnit.variant.equivalenceGroup?.status === 'ACTIVE'
                  ? matchingUnit.variant.equivalenceGroup.altCode
                  : undefined,
            }
          : null,
      };
    });

    const batchItemById = new Map(t.batch.items.map((i) => [i.id, i]));
    const receiverUserIds = [...new Set(units.map((u) => u.goodsReceivedById).filter((x): x is string => Boolean(x)))];
    const receiverNames = receiverUserIds.length > 0 ? await this.userNames(receiverUserIds) : new Map<string, string>();
    const correctionBySerial = new Map<string, { wrongBarcode: string; reason: string | null }>();
    for (const ev of correctionEvents) {
      const d = (ev.data as Record<string, unknown> | null) ?? {};
      const serial = String(d.erpSerial ?? '').trim();
      if (!serial || correctionBySerial.has(serial)) continue;
      correctionBySerial.set(serial, {
        wrongBarcode: String(d.wrongBarcode ?? ''),
        reason: (d.reason ? String(d.reason) : null) ?? ev.note ?? null,
      });
    }

    return {
      ...t,
      deliveryMode,
      blindMode,
      canViewCost: viewCost,
      purchaserApprovedAt: approvedEvent?.at ?? null,
      preAcceptApprovalStatus:
        t.status === 'PRE_ACCEPT_DONE' ? (approvedEvent ? 'APPROVED' : 'PENDING_APPROVAL') : null,
      statusLabel: TRIP_STATUS_TR[t.status],
      assignedTo: this.person(names, t.assignedToId),
      assignees: this.people(names, t.assigneeIds, t.assignedToId),
      assignedBy: this.person(names, t.assignedById),
      handedOverTo: this.person(names, t.handedOverToId),
      receivers: this.people(names, t.receiverIds, t.handedOverToId),
      rejectedBy: this.person(names, t.rejectedById),
      counts: blindMode
        ? {
            preAccepted: total,
            goodsReceived: total - waiting,
            waitingGoodsReceipt: waiting,
            scannedCount: total,
          }
        : {
            preAccepted: total,
            goodsReceived: total - waiting,
            waitingGoodsReceipt: waiting,
            extra: extraCount,
            substitute: substituteCount,
            plannedExpected,
            plannedReceived,
            plannedShortage,
            unserializedCount,
          },
      notFoundScans,
      inboundPackages,
      packageIssues,
      batch: blindMode
        ? {
            id: t.batch.id,
            referenceNo: t.batch.referenceNo,
            supplierName: t.batch.supplierName,
            supplierChannel: t.batch.supplierChannel,
            items: [],
          }
        : {
            ...t.batch,
            items: classifiedBatchItems.map((i) => ({
              ...i,
              expectedUnitPrice: viewCost && i.expectedUnitPrice ? Number(i.expectedUnitPrice) : null,
              substitutions: i.substitutions.map((sub) => ({
                ...sub,
                originalPrice: viewCost && sub.originalPrice ? Number(sub.originalPrice) : null,
                offeredPrice: viewCost && sub.offeredPrice ? Number(sub.offeredPrice) : null,
                priceDiff: viewCost && sub.priceDiff ? Number(sub.priceDiff) : null,
              })),
              variant: {
                ...i.variant,
                listPrice: viewCost && i.variant.listPrice ? Number(i.variant.listPrice) : null,
                salePrice: viewCost && i.variant.salePrice ? Number(i.variant.salePrice) : null,
                product: { ...i.variant.product, categoryPath: categoryPaths.get(i.variant.product.categoryId) ?? [] },
              },
            })),
          },
      units: units.map((u) => {
        const serial = u.erpSerial.trim();
        const corr = correctionBySerial.get(serial);
        return {
          id: u.id,
          erpSerial: serial,
          barcodeCode: u.barcodeCode,
          originalBarcodeCode: u.originalBarcodeCode ?? u.barcodeCode,
          altCode: u.variant.equivalenceGroup?.status === 'ACTIVE' ? u.variant.equivalenceGroup.altCode : null,
          receiptKind: this.normalizeUnitReceiptKind(
            u.receiptKind,
            u.extraNote,
            u.purchaseBatchItemId ? batchItemById.get(u.purchaseBatchItemId) ?? null : null,
          ),
          extraNote: u.extraNote,
          isBarcodeCorrected: Boolean(corr),
          barcodeCorrectionNote: corr
            ? `Yanlış barkod (${corr.wrongBarcode}) düzeltilerek okutuldu${corr.reason ? `: ${corr.reason}` : ''}`
            : null,
          status: u.status,
          lpn: (u as { lpn?: string | null }).lpn ?? null,
          inboundPackageId: (u as { inboundPackageId?: string | null }).inboundPackageId ?? null,
          isUnbilledExtra: Boolean((u as { isUnbilledExtra?: boolean }).isUnbilledExtra),
          preAcceptedAt: u.preAcceptedAt,
          goodsReceivedAt: u.goodsReceivedAt,
          goodsReceivedByName: u.goodsReceivedById ? (receiverNames.get(u.goodsReceivedById) ?? null) : null,
          productId: blindMode ? undefined : u.variant.product.id,
          productName: u.variant.product.name,
          imageUrl: u.variant.product.imageUrl ?? null,
          sku: u.variant.sku,
        };
      }),
    };
  }

  /** Depo yöneticisinin iç kabul görevlilerini (İç Kabul + Dış Kabul personeli, Satın Alma hariç) ataması */
  async updateTripReceivers(user: AuthUser, ctx: AuditContext, tripId: string, receiverIds: string[]) {
    const unique = [...new Set((receiverIds ?? []).filter(Boolean))];
    if (unique.length === 0) {
      throw new BadRequestException('En az bir iç kabul görevlisi seçilmelidir');
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique }, isActive: true },
      include: { roles: { include: { role: true } } },
    });
    if (users.length !== unique.length) {
      throw new BadRequestException('Seçilen personellerden biri bulunamadı veya pasif');
    }
    for (const u of users) {
      const perms = new Set(u.roles.flatMap((r) => r.role.permissions));
      if (perms.has('batch.assign') && !perms.has('goods_receipt.write') && !perms.has('user.manage')) {
        throw new BadRequestException(`Satın alma personeli (${u.fullName}) iç kabul görevine atanamaz`);
      }
      if (!perms.has('goods_receipt.write') && !perms.has('preaccept.write') && !perms.has('user.manage')) {
        throw new BadRequestException(`${u.fullName} iç kabul veya dış kabul yetkisine sahip değil`);
      }
    }
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      const updated = await tx.preAcceptTrip.update({
        where: { id: tripId },
        data: {
          receiverIds: unique,
          handedOverToId: unique[0],
        },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_RECEIVERS_UPDATED',
        batchId: trip.batchId,
        tripId,
        note: `İç kabul görevlileri güncellendi (${users.map((u) => u.fullName).join(', ')})`,
        data: { receiverIds: unique },
      });
      await this.audit.log(ctx, 'UPDATE_TRIP_RECEIVERS', 'PreAcceptTrip', tripId, undefined, { receiverIds: unique }, tx);
      return updated;
    }).then((res) => {
      this.emitTripUpdate(tripId);
      return res;
    });
  }

  // ───────────────────────── Amazon Package ID & LPN İç Kabul ─────────────────────────

  async startPartialReceipt(user: AuthUser, ctx: AuditContext, batchId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await tx.purchaseBatch.findUnique({
        where: { id: batchId },
        include: { items: { where: { isCancelled: false } } },
      });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');
      if (batch.status === 'CANCELLED') {
        throw new BadRequestException('İptal edilmiş belge için iç kabul başlatılamaz');
      }

      const openItems = batch.items.filter((i) => i.expectedQty - i.goodsReceivedQty > 0);
      if (openItems.length === 0) {
        throw new BadRequestException('Bu siparişte teslim alınmayı bekleyen ürün kalmadı');
      }

      const existingTrip = await tx.preAcceptTrip.findFirst({
        where: {
          batchId,
          deliveryMode: 'DIRECT_WAREHOUSE',
          status: { in: ['HANDED_OVER', 'RECEIVING'] },
        },
        orderBy: { createdAt: 'desc' },
      });

      const now = new Date();
      if (existingTrip) {
        const currentReceivers = Array.isArray(existingTrip.receiverIds) ? existingTrip.receiverIds : [];
        if (!currentReceivers.includes(user.id) || existingTrip.status !== 'RECEIVING') {
          await tx.preAcceptTrip.update({
            where: { id: existingTrip.id },
            data: {
              receiverIds: currentReceivers.includes(user.id) ? currentReceivers : [...currentReceivers, user.id],
              handedOverToId: existingTrip.handedOverToId ?? user.id,
              receiverAcceptedAt: existingTrip.receiverAcceptedAt ?? now,
              goodsReceiveStartedAt: existingTrip.goodsReceiveStartedAt ?? now,
              status: 'RECEIVING',
            },
          });
        }
        return { tripId: existingTrip.id, reused: true, batchReferenceNo: batch.referenceNo };
      }

      const trip = await tx.preAcceptTrip.create({
        data: {
          batchId,
          deliveryMode: 'DIRECT_WAREHOUSE',
          status: 'RECEIVING',
          assignedToId: user.id,
          assigneeIds: [user.id],
          assignedById: user.id,
          handedOverToId: user.id,
          receiverIds: [user.id],
          handedOverById: user.id,
          handedOverAt: now,
          arrivedAtWarehouseAt: now,
          receiverAcceptedAt: now,
          goodsReceiveStartedAt: now,
          destinationName: 'Tech City İç Kabul Deposu (Kısmi Amazon Teslimatı)',
          destinationNote: 'İç kabul personeli tarafından kısmi sipariş okutması başlatıldı',
        },
      });

      await tx.purchaseBatch.update({
        where: { id: batchId },
        data: {
          isPurchased: true,
          purchasedAt: batch.purchasedAt ?? now,
          purchasedById: batch.purchasedById ?? user.id,
          stage: 'GOODS_RECEIVING',
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_CREATED',
        batchId,
        tripId: trip.id,
        targetUserId: user.id,
        note: 'Kısmi teslimat için doğrudan iç kabul oturumu başlatıldı',
        data: { deliveryMode: 'DIRECT_WAREHOUSE', partialReceipt: true },
      });
      await this.audit.log(ctx, 'START_PARTIAL_RECEIPT', 'PreAcceptTrip', trip.id, undefined, { batchId }, tx);

      return { tripId: trip.id, reused: false, batchReferenceNo: batch.referenceNo };
    });

    this.emitTripUpdate(result.tripId);
    return result;
  }

  async openInboundPackage(user: AuthUser, ctx: AuditContext, tripId: string, dto: OpenInboundPackageDto) {
    const cleanBarcode = dto.packageBarcode.trim();
    const cleanPkgId = dto.packageId?.trim() || cleanBarcode;
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Koli açma yetkisi yalnızca görevli iç kabul personeline aittir');
      }
      const now = new Date();
      if (trip.status === 'HANDED_OVER') {
        await tx.preAcceptTrip.update({
          where: { id: tripId },
          data: { status: 'RECEIVING', goodsReceiveStartedAt: trip.goodsReceiveStartedAt ?? now },
        });
      }

      const existing = await tx.inboundPackage.findUnique({
        where: { batchId_packageBarcode: { batchId: trip.batchId, packageBarcode: cleanBarcode } },
      });

      const pkg = existing
        ? await tx.inboundPackage.update({
            where: { id: existing.id },
            data: { status: 'OPEN', closedAt: null, tripId },
          })
        : await tx.inboundPackage.create({
            data: {
              batchId: trip.batchId,
              tripId,
              packageId: cleanPkgId,
              packageBarcode: cleanBarcode,
              waybillNo: dto.waybillNo?.trim() || null,
              isWaybillMissing: Boolean(dto.isWaybillMissing) || !dto.waybillNo?.trim(),
              expectedQty: dto.expectedQty ?? null,
              status: 'OPEN',
              openedById: user.id,
            },
          });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'INBOUND_PACKAGE_OPENED',
        batchId: trip.batchId,
        tripId,
        note: `Koli açıldı: ${pkg.packageId} (${pkg.packageBarcode})`,
        data: { inboundPackageId: pkg.id, packageId: pkg.packageId, packageBarcode: pkg.packageBarcode },
      });
      await this.audit.log(ctx, 'OPEN_INBOUND_PACKAGE', 'InboundPackage', pkg.id, undefined, pkg, tx);
      return pkg;
    }).then((res) => {
      this.emitTripUpdate(tripId);
      return res;
    });
  }

  async closeInboundPackage(
    user: AuthUser,
    ctx: AuditContext,
    tripId: string,
    packageId: string,
    body?: {
      waybillNo?: string;
      waybillMissing?: boolean;
      waybillRows?: Array<{
        materialDesc?: string;
        sku?: string;
        asin?: string;
        quantity: number;
      }>;
    },
  ) {
    const fixMojibake = (s?: string | null) =>
      (s ?? '')
        .replace(/Ä±/g, 'ı')
        .replace(/Ä°/g, 'İ')
        .replace(/Ã¶/g, 'ö')
        .replace(/Ã–/g, 'Ö')
        .replace(/Ã¼/g, 'ü')
        .replace(/Ãœ/g, 'Ü')
        .replace(/ÅŸ/g, 'ş')
        .replace(/Åž/g, 'Ş')
        .replace(/ÄŸ/g, 'ğ')
        .replace(/Äž/g, 'Ğ')
        .replace(/Ã§/g, 'ç')
        .replace(/Ã‡/g, 'Ç');

    const foldTr = (s: string) =>
      fixMojibake(s)
        .toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c');

    const normText = (s?: string | null) =>
      foldTr(s ?? '')
        .replace(/[^a-z0-9]/g, '')
        .trim();

    const tokenize = (s?: string | null) =>
      foldTr(s ?? '')
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 2);

    const result = await this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      const pkg = await tx.inboundPackage.findFirst({ where: { id: packageId, batchId: trip.batchId } });
      if (!pkg) throw new NotFoundException('Koli kaydı bulunamadı');

      const pkgUnits = await tx.unit.findMany({
        where: { inboundPackageId: pkg.id },
        include: {
          variant: {
            include: {
              product: { select: { name: true } },
              barcodes: { select: { code: true } },
            },
          },
        },
      });

      const batchItems = await tx.purchaseBatchItem.findMany({
        where: { batchId: trip.batchId, isCancelled: false },
        include: {
          variant: {
            include: {
              product: { select: { name: true } },
              barcodes: { select: { code: true } },
            },
          },
        },
      });

      const cleanWaybill = body?.waybillNo?.trim() || null;
      const waybillMissing = Boolean(body?.waybillMissing) || (!cleanWaybill && !pkg.waybillNo && !(body?.waybillRows?.length));
      const finalWaybillNo = waybillMissing ? null : cleanWaybill ?? pkg.waybillNo ?? null;

      const missingFromBox: Array<{
        label: string;
        sku?: string;
        expectedQty: number;
        scannedQty: number;
        missingQty: number;
        expectedUnitCost: number | null;
        missingTotalCost: number | null;
      }> = [];
      let matchedWaybillLines = 0;

      const rows = (body?.waybillRows ?? []).filter((r) => (Number(r.quantity) || 0) > 0);
      if (!waybillMissing && rows.length > 0) {
        const matchesMeta = (
          row: { materialDesc?: string; sku?: string; asin?: string },
          meta: { sku?: string | null; productName?: string | null; barcodes?: string[] },
        ) => {
          const rSku = normText(row.sku);
          const rAsin = normText(row.asin);
          const rDesc = normText(row.materialDesc);
          const vSku = normText(meta.sku);
          const vName = normText(meta.productName);
          const codes = (meta.barcodes ?? []).map((b) => normText(b)).filter(Boolean);

          if (rSku && (rSku === vSku || codes.includes(rSku))) return true;
          if (rAsin && (rAsin === vSku || codes.includes(rAsin))) return true;
          if (rDesc && vSku && (rDesc.includes(vSku) || vSku.includes(rDesc))) return true;
          if (rDesc && vName && (rDesc.includes(vName) || vName.includes(rDesc))) return true;
          const rTokens = tokenize(row.materialDesc);
          const vTokens = new Set(tokenize(meta.productName));
          if (rTokens.length >= 2 && vTokens.size >= 2) {
            const common = rTokens.filter((t) => vTokens.has(t)).length;
            if (common >= Math.min(3, Math.ceil(Math.min(rTokens.length, vTokens.size) * 0.6))) return true;
          }
          return false;
        };

        for (const row of rows) {
          const expectedQty = Math.max(1, Math.round(Number(row.quantity) || 0));
          const matchedUnits = pkgUnits.filter((u) =>
            matchesMeta(row, {
              sku: u.variant.sku,
              productName: u.variant.product.name,
              barcodes: [u.barcodeCode ?? '', ...u.variant.barcodes.map((b) => b.code)],
            }),
          );
          const matchedBatchItem = batchItems.find((bi) =>
            matchesMeta(row, {
              sku: bi.variant.sku,
              productName: bi.variant.product.name,
              barcodes: [bi.barcodeCode, ...bi.variant.barcodes.map((b) => b.code)],
            }),
          );

          const scannedQty = matchedUnits.length;
          if (scannedQty > 0) matchedWaybillLines += 1;

          if (scannedQty < expectedQty) {
            const missingQty = expectedQty - scannedQty;
            const label =
              row.materialDesc?.trim() ||
              matchedBatchItem?.variant.product.name ||
              row.sku?.trim() ||
              row.asin?.trim() ||
              'Tanımsız Ürün';
            const sku = matchedBatchItem?.variant.sku || row.sku?.trim() || row.asin?.trim() || undefined;
            const expectedUnitCost =
              matchedBatchItem?.expectedUnitPrice != null ? Number(matchedBatchItem.expectedUnitPrice) : null;
            const missingTotalCost =
              expectedUnitCost != null ? Number((expectedUnitCost * missingQty).toFixed(2)) : null;
            missingFromBox.push({
              label,
              sku,
              expectedQty,
              scannedQty,
              missingQty,
              expectedUnitCost,
              missingTotalCost,
            });

            await tx.reconciliationCase.create({
              data: {
                batchId: trip.batchId,
                inboundPackageId: pkg.id,
                caseType: 'UNRECEIVED_BILLED',
                status: 'OPEN',
                title: `Kolide olması gereken bu ürün yok fakat irsaliyede var: ${label}`,
                description:
                  `Koli: ${pkg.packageId}${finalWaybillNo ? ` · İrsaliye: ${finalWaybillNo}` : ''}. İrsaliyede ${expectedQty} adet görünüyor ancak koli içinde ${scannedQty} adet okutuldu (${missingQty} adet kolide yok).` +
                  (expectedUnitCost != null
                    ? ` Belge 2 Birim Maliyeti: ${expectedUnitCost.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺ · Eksik Tutar: ${(missingTotalCost ?? 0).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺.`
                    : ''),
                expectedQty,
                actualQty: scannedQty,
                expectedUnitCost: expectedUnitCost ?? undefined,
                disputedAmount: missingTotalCost ?? undefined,
              },
            });
          }
        }
      }

      const nextStatus = missingFromBox.length > 0 ? 'DISCREPANCY' : 'CLOSED';
      const updated = await tx.inboundPackage.update({
        where: { id: pkg.id },
        data: {
          status: nextStatus,
          closedAt: new Date(),
          waybillNo: finalWaybillNo,
          isWaybillMissing: waybillMissing,
          scannedQty: pkgUnits.length,
        },
      });

      if (missingFromBox.length > 0) {
        await this.event(tx, {
          actorId: user.id,
          eventType: 'GOODS_RECEIVE_ISSUE',
          batchId: trip.batchId,
          tripId,
          note: `⚠️ Koli ${pkg.packageId} (${finalWaybillNo ?? 'İrsaliye'}) kapatıldı: İrsaliyede olup kolide olmayan ${missingFromBox.length} kalem tespit edildi`,
          data: { packageId: pkg.packageId, waybillNo: finalWaybillNo, missingFromBox },
        });
      }

      await this.audit.log(ctx, 'CLOSE_INBOUND_PACKAGE', 'InboundPackage', pkg.id, pkg, updated, tx);
      return {
        ...updated,
        waybillMissing,
        matchedWaybillLines,
        missingFromBox,
      };
    });

    this.emitTripUpdate(tripId);
    return result;
  }

  /**
   * Amazon iç kabulünde önce ürün üzerindeki LPN barkodu, ardından LPN sökülünce altındaki EAN okutularak
   * ERP seri numarası basılır ve ERP seri <-> LPN <-> Package ID bağlantısı kurulur.
   */
  async amazonLpnScan(user: AuthUser, ctx: AuditContext, tripId: string, dto: AmazonLpnScanDto) {
    const cleanBarcode = normalizeBarcode(dto.barcode);
    if (cleanBarcode.length < 2) throw new BadRequestException('Geçerli bir EAN / ürün barkodu okutunuz');
    const cleanLpn = dto.lpn?.trim() || null;

    if (!dto.withoutLpn && !cleanLpn) {
      throw new BadRequestException('Önce ürün üzerindeki LPN barkodunu okutmalısınız');
    }
    if (dto.withoutLpn && !user.permissions.includes('user.manage')) {
      throw new ForbiddenException("LPN etiketi olmadan ürün kabulü için Sistem Yöneticisi yetkisi gerekir");
    }

    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Bu seferin ürünlerini yalnızca görevli iç kabul personeli okutabilir');
      }
      if (trip.status !== 'HANDED_OVER' && trip.status !== 'RECEIVING') {
        throw new BadRequestException(`Bu sefer iç kabul okutmasına uygun değil (${TRIP_STATUS_TR[trip.status]})`);
      }

      const pkg = await tx.inboundPackage.findFirst({
        where: { id: dto.inboundPackageId, batchId: trip.batchId },
      });
      if (!pkg) throw new NotFoundException('Seçili koli (Package ID) bulunamadı');

      if (cleanLpn) {
        const dupLpn = await tx.unit.findFirst({
          where: { lpn: cleanLpn, status: { not: 'CANCELLED' } },
          select: { id: true, erpSerial: true },
        });
        if (dupLpn) {
          throw new BadRequestException(`Bu LPN (${cleanLpn}) zaten ERP seri ${dupLpn.erpSerial.trim()} ile eşleşmiş`);
        }
      }

      const batchItems = await tx.purchaseBatchItem.findMany({
        where: { batchId: trip.batchId, isCancelled: false },
        orderBy: { id: 'asc' },
        include: {
          variant: {
            include: {
              product: { select: { name: true } },
              barcodes: true,
              equivalenceGroup: { select: { altCode: true, status: true } },
            },
          },
        },
      });

      const stripped = cleanBarcode.replace(/^0+/, '');
      const candidateKeys = new Set([cleanBarcode, stripped, stripped ? `0${stripped}` : cleanBarcode].map((s) => s.toLowerCase()));

      const matchingItems = batchItems.filter((i) => {
        const codes = [
          i.barcodeCode,
          i.variant.sku,
          ...(i.variant.barcodes ?? []).map((b) => b.code),
        ].map((c) => normalizeBarcode(c).toLowerCase());
        return codes.some((c) => candidateKeys.has(c));
      });
      const openItem = matchingItems.find((i) => i.expectedQty - i.receivedQty - i.shortageQty > 0);
      const targetItem = openItem ?? matchingItems[0] ?? null;
      const isOverDelivery = Boolean(targetItem && !openItem);

      const mk = await this.ensureGoodsReceiptLocation(tx);
      const now = new Date();

      let variantId: string;
      let productName: string;
      let barcodeCode: string;
      let altCode: string | undefined;
      let receiptKind: 'PLANNED' | 'EXTRA' | 'SUBSTITUTE';
      let isUnbilledExtra = false;
      let extraNote: string | null = null;
      let purchaseBatchItemId: string | null = null;

      if (targetItem) {
        variantId = targetItem.variantId;
        productName = targetItem.variant.product.name;
        barcodeCode = targetItem.barcodeCode;
        altCode = targetItem.variant.equivalenceGroup?.status === 'ACTIVE' ? targetItem.variant.equivalenceGroup.altCode : undefined;
        receiptKind = targetItem.replacesItemId ? 'SUBSTITUTE' : isOverDelivery ? 'EXTRA' : 'PLANNED';
        isUnbilledExtra = isOverDelivery;
        extraNote = isOverDelivery ? '[FATURASIZ_FAZLA] Sipariş adedinden fazla gelen ürün (maliyet 0 TL adayı)' : null;
        purchaseBatchItemId = targetItem.id;
      } else {
        const existingCatalog = await this.findBestCatalogVariantByCode(tx, cleanBarcode);
        if (existingCatalog) {
          variantId = existingCatalog.variantId;
          productName = existingCatalog.product.name;
          barcodeCode = cleanBarcode;
          altCode = existingCatalog.altCode;
        } else {
          const ensured = await this.ensureDraftVariantForBarcode(tx, { barcode: cleanBarcode, isExtra: true });
          variantId = ensured.variantId;
          productName = ensured.productName;
          barcodeCode = cleanBarcode;
        }
        receiptKind = 'EXTRA';
        isUnbilledExtra = true;
        extraNote = '[FATURASIZ_FAZLA] Siparişte olmayan ürün (bedava/fazla · maliyet 0 TL)';
      }

      const [created] = await tx.unit.createManyAndReturn({
        data: [
          {
            variantId,
            purchaseBatchId: trip.batchId,
            purchaseBatchItemId,
            originalBarcodeCode: cleanBarcode,
            barcodeCode,
            lpn: cleanLpn,
            inboundPackageId: pkg.id,
            isUnbilledExtra,
            receiptKind,
            extraNote,
            status: 'STAGING',
            locationId: mk.id,
            preAcceptedAt: now,
            preAcceptedById: user.id,
            preAcceptTripId: tripId,
            goodsReceivedAt: now,
            goodsReceivedById: user.id,
          },
        ],
        select: { id: true, erpSerial: true, barcodeCode: true, lpn: true, receiptKind: true, extraNote: true },
      });

      if (targetItem && openItem) {
        await tx.purchaseBatchItem.update({
          where: { id: targetItem.id },
          data: {
            receivedQty: { increment: 1 },
            goodsReceivedQty: { increment: 1 },
            ...(targetItem.receivedQty + 1 + targetItem.shortageQty >= targetItem.expectedQty && targetItem.resolutionStatus === 'OPEN'
              ? { resolutionStatus: 'COMPLETED' }
              : {}),
          },
        });
      }

      await tx.inboundPackage.update({
        where: { id: pkg.id },
        data: { scannedQty: { increment: 1 } },
      });

      await tx.stockMovement.create({
        data: {
          unitId: created.id,
          type: 'RECEIPT',
          toLocationId: mk.id,
          userId: user.id,
          refType: 'AMAZON_LPN_RECEIPT',
          refId: tripId,
          note: `Amazon İç Kabul · Koli: ${pkg.packageId}${cleanLpn ? ` · LPN: ${cleanLpn}` : ' · LPNsiz (Yönetici)'}`,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'AMAZON_LPN_UNIT_SCANNED',
        batchId: trip.batchId,
        tripId,
        note: `ERP Seri ${created.erpSerial.trim()} ↔ LPN ${cleanLpn ?? 'YOK'} (${pkg.packageId})`,
        data: { unitId: created.id, erpSerial: created.erpSerial.trim(), lpn: cleanLpn, inboundPackageId: pkg.id, packageId: pkg.packageId, barcode: cleanBarcode },
      });

      const [total, waiting] = await Promise.all([
        tx.unit.count({ where: { preAcceptTripId: tripId, status: { not: 'CANCELLED' } } }),
        tx.unit.count({ where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' } }),
      ]);

      return {
        generatedSerial: true,
        unit: {
          id: created.id,
          erpSerial: created.erpSerial.trim(),
          productName,
          barcodeCode: created.barcodeCode,
          lpn: created.lpn,
          altCode,
          receiptKind: created.receiptKind,
          extraNote: created.extraNote,
          goodsReceivedAt: now,
        },
        progress: { total, received: total - waiting, waiting },
      };
    }).then((res) => {
      this.emitTripUpdate(tripId);
      return res;
    });
  }

  async reportPackageIssue(user: AuthUser, ctx: AuditContext, tripId: string, dto: ReportPackageIssueDto) {
    const cleanLpn = dto.lpn.trim();
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      const issue = await tx.packageIssue.create({
        data: {
          batchId: trip.batchId,
          tripId,
          inboundPackageId: dto.inboundPackageId ?? null,
          lpn: cleanLpn,
          issueType: dto.issueType,
          description: dto.description.trim(),
          photoUrls: dto.photoUrls ?? [],
          unitId: dto.unitId ?? null,
          reportedById: user.id,
        },
      });

      await tx.reconciliationCase.create({
        data: {
          batchId: trip.batchId,
          inboundPackageId: dto.inboundPackageId ?? null,
          caseType: 'PACKAGE_ISSUE',
          status: 'OPEN',
          title: `LPN Sorunu (${dto.issueType}): ${cleanLpn}`,
          description: dto.description.trim(),
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'AMAZON_LPN_ISSUE_REPORTED',
        batchId: trip.batchId,
        tripId,
        note: `LPN Sorunu (${dto.issueType}) · LPN: ${cleanLpn} — ${dto.description.trim()}`,
        data: { issueId: issue.id, unitId: dto.unitId ?? null, lpn: cleanLpn, issueType: dto.issueType, inboundPackageId: dto.inboundPackageId ?? null },
      });
      await this.audit.log(ctx, 'REPORT_PACKAGE_ISSUE', 'PackageIssue', issue.id, undefined, issue, tx);
      return issue;
    }).then((res) => {
      this.emitTripUpdate(tripId);
      return res;
    });
  }

  private async loadTripForUpdate(tx: Tx, tripId: string) {
    const trip = await tx.preAcceptTrip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Sefer bulunamadı');
    return trip;
  }

  /** Eksik işaretlenen her kalem için özet kontrolü (49/50 gibi eksik kapatmaya izin verilir, bilgi döner). */
  private async getShortageSummary(tx: Tx, batchId: string) {
    const items = await tx.purchaseBatchItem.findMany({
      where: { batchId, isCancelled: false },
      select: { id: true, replacesItemId: true, expectedQty: true, receivedQty: true, shortageQty: true },
    });
    const unresolvedCount = items
      .filter((i) => !i.replacesItemId && i.shortageQty > 0)
      .filter((i) => {
        const subQty = items.filter((s) => s.replacesItemId === i.id).reduce((sum, s) => sum + s.receivedQty, 0);
        return subQty < i.shortageQty;
      }).length;
    return { unresolvedCount };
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
          const { unresolvedCount } = await this.getShortageSummary(tx, trip.batchId);
          eventData.preAcceptedCount = count;
          if (unresolvedCount > 0) eventData.unresolvedShortageItems = unresolvedCount;
          break;
        }
        case 'LOAD_AND_LEAVE': {
          const mode = (trip as { deliveryMode?: string }).deliveryMode ?? 'SUPPLIER_PICKUP';
          if (mode === 'SUPPLIER_PICKUP' && !this.canViewExpectedList(user)) {
            const approved = await tx.processEvent.findFirst({
              where: { tripId, eventType: 'PRE_ACCEPT_PURCHASER_APPROVED' },
            });
            if (!approved) {
              throw new BadRequestException(
                'Dış kabul sayımı tamamlandı ancak henüz Satın Alma onayı verilmedi. Onay sonrası yola çıkabilirsiniz.',
              );
            }
          }
          batchStage = 'IN_TRANSIT';
          eventData.unitCount = await tx.unit.count({ where: { preAcceptTripId: tripId } });
          break;
        }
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
        case 'RECEIVER_ACCEPT': {
          if (!user.permissions.includes('warehouse.manage') && !user.permissions.includes('user.manage')) {
            throw new ForbiddenException('Teslimatı Aldım onayını yalnızca Depo Yöneticisi verebilir');
          }
          const waitingCount = await tx.unit.count({
            where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' },
          });
          if (waitingCount > 0) {
            if (!user.permissions.includes('user.manage')) {
              throw new BadRequestException(
                `Tüm ürünler okutulmadan teslimat onaylanamaz (${waitingCount} ürün bekliyor). İstisnai durumlarda yalnızca Sistem Yöneticisi onay verebilir.`,
              );
            }
            if (!dto.note?.trim()) {
              throw new BadRequestException(
                `${waitingCount} ürün henüz okutulmadı. İstisnai Sistem Yöneticisi onayı için açıklama girilmelidir.`,
              );
            }
            eventData.adminExceptionNote = dto.note.trim();
          }
          batchStage = 'GOODS_RECEIVING';
          break;
        }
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
      const batch = await tx.purchaseBatch.findUniqueOrThrow({
        where: { id: trip.batchId },
        include: {
          items: {
            include: {
              substitutions: { where: { decision: 'ACCEPTED' }, select: { qty: true } },
            },
          },
        },
      });
      if (dto.action === 'FINISH_GOODS_RECEIPT') {
        const allReceived = batch.items
          .filter((i) => !i.replacesItemId && !i.isCancelled)
          .every((i) => {
            const subQty = i.substitutions.reduce((s, sub) => s + sub.qty, 0);
            return i.goodsReceivedQty + i.shortageQty + subQty >= i.expectedQty;
          });
        const stillOpenTrip = await tx.preAcceptTrip.count({
          where: { batchId: trip.batchId, id: { not: tripId }, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        });
        if (allReceived) batchStage = 'GOODS_RECEIVED';
        else if (batch.supplierChannel === 'AMAZON') batchStage = 'GOODS_RECEIVING';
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
        if (trip.status !== 'EN_ROUTE' && trip.status !== 'AT_SUPPLIER' && trip.status !== 'PRE_ACCEPTING') {
          throw new BadRequestException(
            `Dış kabul okutması için önce "Tedarikçi deposuna yola çıktım" aşamasına geçilmeli (sefer durumu: ${TRIP_STATUS_TR[trip.status]})`,
          );
        }

        // Sunucu tarafı çift-okutma koruması (tekli anlık okutmalarda son 2.5 sn içinde aynı barkod)
        const singleScanBarcode =
          dto.items.length === 1 && dto.items[0].qty === 1 && dto.items[0].barcode
            ? normalizeBarcode(dto.items[0].barcode)
            : '';
        if (singleScanBarcode) {
          const recentDup = await tx.unit.findFirst({
            where: {
              preAcceptTripId: tripId,
              preAcceptedById: user.id,
              originalBarcodeCode: singleScanBarcode,
              status: { not: 'CANCELLED' },
              preAcceptedAt: { gte: new Date(Date.now() - 2500) },
            },
            select: { id: true, erpSerial: true },
            orderBy: { preAcceptedAt: 'desc' },
          });
          if (recentDup) {
            throw new BadRequestException(
              `Çift okutma engellendi: ${singleScanBarcode} barkodu az önce okutuldu (Seri: ${recentDup.erpSerial.trim()}).`,
            );
          }
        }

        const batch = await tx.purchaseBatch.findUnique({
          where: { id: trip.batchId },
          include: {
            items: {
              include: {
                variant: {
                  include: {
                    product: { select: { id: true, name: true, imageUrl: true } },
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

        const qtyByItemId = new Map<string, { qty: number; serials: string[]; rawBarcode?: string }>();
        for (const line of dto.items) {
          let item = line.batchItemId ? batch.items.find((i) => !i.isCancelled && i.id === line.batchItemId) : undefined;
          if (!item && line.barcode) {
            const code = normalizeBarcode(line.barcode);
            item = batch.items.find(
              (i) =>
                !i.isCancelled &&
                (i.barcodeCode === code ||
                  i.variant.barcodes.some((b) => b.code === code) ||
                  i.variant.sku === code.toUpperCase()),
            );
          }
          if (!item) {
            throw new BadRequestException(
              line.barcode ? `Okutulan kod (${line.barcode}) bu alım partisinde bulunamadı` : 'Geçersiz parti kalemi',
            );
          }
          const prev = qtyByItemId.get(item.id) ?? { qty: 0, serials: [] };
          prev.qty += line.qty;
          if (line.barcode && !prev.rawBarcode) prev.rawBarcode = normalizeBarcode(line.barcode);
          if (line.manufacturerSerials?.length) prev.serials.push(...line.manufacturerSerials);
          qtyByItemId.set(item.id, prev);
        }

        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();
        const existingUnitCount =
          typeof tx.unit?.count === 'function'
            ? await tx.unit.count({
                where: { preAcceptTripId: tripId, status: { not: 'CANCELLED' } },
              })
            : trip.status === 'PRE_ACCEPTING'
              ? 1
              : 0;

        // Tedarikçiye varış zamanı ilk ürün okutuluş zamanıdır ve otomatik "dış kabul başladı" sayılır.
        if (existingUnitCount === 0 || trip.status === 'EN_ROUTE' || trip.status === 'AT_SUPPLIER') {
          await tx.preAcceptTrip.update({
            where: { id: tripId },
            data: {
              status: 'PRE_ACCEPTING',
              arrivedAtSupplierAt: existingUnitCount === 0 ? now : (trip.arrivedAtSupplierAt ?? now),
              preAcceptStartedAt: trip.preAcceptStartedAt ?? now,
            },
          });
          if (trip.status !== 'PRE_ACCEPTING') {
            await this.event(tx, {
              actorId: user.id,
              eventType: 'TRIP_START_PRE_ACCEPT',
              batchId: batch.id,
              tripId,
              note: 'İlk ürün okutulurken tedarikçiye varış ve dış kabul otomatik kaydedildi',
              data: { from: trip.status, to: 'PRE_ACCEPTING', auto: true, arrivedAtSupplierAt: now },
            });
          }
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
              originalBarcodeCode: req.rawBarcode || item.barcodeCode || '',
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

  /**
   * Kör dış kabul barkod okutma:
   * - Beklenen listede açık kalemle eşleşirse: "Ürün bulundu" + 10 haneli ERP seri üretir.
   * - Eşleşmezse (veya beklenen adet dolmuşsa): "Ürün bulunamadı" uyarısı döner ve olayı kaydeder.
   * - confirmExtra=true ile tekrar onaylanırsa: "+1 Fazlalık" (EXTRA) olarak kaydeder ve ERP seri üretir.
   */
  /** Satın alma biriminin dış kabul sayımını onaylayıp dış kabulcünün yola çıkmasına izin vermesi */
  async approvePreAccept(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (trip.status !== 'PRE_ACCEPT_DONE') {
        throw new BadRequestException('Onaylamak için dış kabulün "Dış Kabulu Bitir" ile tamamlanmış olması gerekir');
      }
      // Fazladan kabul edilen kalemler (örn. 50 beklenirken 54 geldiyse) sipariş adedi olarak kesinleştirilir.
      const overageItems = await tx.purchaseBatchItem.findMany({
        where: { batchId: trip.batchId, isCancelled: false },
        select: { id: true, expectedQty: true, receivedQty: true },
      });
      for (const item of overageItems) {
        if (item.receivedQty > item.expectedQty) {
          await tx.purchaseBatchItem.update({
            where: { id: item.id },
            data: { expectedQty: item.receivedQty },
          });
        }
      }
      const existing = await tx.processEvent.findFirst({
        where: { tripId, eventType: 'PRE_ACCEPT_PURCHASER_APPROVED' },
      });
      if (existing) {
        return { approved: true, approvedAt: existing.at };
      }
      const ev = await this.event(tx, {
        actorId: user.id,
        eventType: 'PRE_ACCEPT_PURCHASER_APPROVED',
        batchId: trip.batchId,
        tripId,
        note: 'Satın alma dış kabul sayımını onayladı; ürünler araca yüklenip yola çıkabilir',
      });
      await this.audit.log(ctx, 'PRE_ACCEPT_PURCHASER_APPROVED', 'PreAcceptTrip', tripId, undefined, { by: user.id }, tx);
      return { approved: true, approvedAt: ev.at };
    });
  }

  /** Satın alma biriminin eksik ürünleri "alınamadı / faturadan düşülecek" olarak işaretleyip dış kabulü kapatması */
  async shortClosePreAccept(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (trip.status !== 'PRE_ACCEPT_DONE') {
        throw new BadRequestException('Eksik kabul için dış kabulün "Dış Kabulu Bitir" ile tamamlanmış olması gerekir');
      }
      const items = await tx.purchaseBatchItem.findMany({
        where: { batchId: trip.batchId, isCancelled: false, replacesItemId: null },
        select: { id: true, expectedQty: true, receivedQty: true, shortageQty: true },
      });
      for (const item of items) {
        if (item.receivedQty > item.expectedQty) {
          await tx.purchaseBatchItem.update({
            where: { id: item.id },
            data: { expectedQty: item.receivedQty },
          });
        } else {
          const missing = Math.max(0, item.expectedQty - item.receivedQty);
          if (missing > item.shortageQty) {
            await tx.purchaseBatchItem.update({
              where: { id: item.id },
              data: {
                shortageQty: missing,
                resolutionStatus: 'SHORTAGE',
                resolutionNote: 'Eksik kabul edildi — faturadan düşülecek',
              },
            });
          }
        }
      }
      const existing = await tx.processEvent.findFirst({
        where: { tripId, eventType: 'PRE_ACCEPT_PURCHASER_APPROVED' },
      });
      if (existing) {
        return { approved: true, shortClosed: true, approvedAt: existing.at };
      }
      const ev = await this.event(tx, {
        actorId: user.id,
        eventType: 'PRE_ACCEPT_PURCHASER_APPROVED',
        batchId: trip.batchId,
        tripId,
        note: 'Satın alma dış kabulü eksik ürünlerle kapattı (Eksik Kabul); alınamayan ürünler faturadan düşülecek',
      });
      await this.audit.log(ctx, 'PRE_ACCEPT_SHORT_CLOSED', 'PreAcceptTrip', tripId, undefined, { by: user.id }, tx);
      return { approved: true, shortClosed: true, approvedAt: ev.at };
    });
  }

  /** Satın alma biriminin dış kabul sayımını reddederek dış kabulcüyü tekrar okutma / kontrol adımına döndürmesi */
  async rejectPreAccept(user: AuthUser, ctx: AuditContext, tripId: string, note?: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (trip.status !== 'PRE_ACCEPT_DONE') {
        throw new BadRequestException('Reddetmek için dış kabulün "Dış Kabulu Bitir" ile tamamlanmış olması gerekir');
      }
      await tx.preAcceptTrip.update({
        where: { id: tripId },
        data: {
          status: 'PRE_ACCEPTING',
          preAcceptCompletedAt: null,
        },
      });
      const reason =
        note?.trim() || 'Satın alma dış kabul sayımını reddetti — ürünler kontrol edilip yeniden okutulmalıdır';
      const ev = await this.event(tx, {
        actorId: user.id,
        eventType: 'PRE_ACCEPT_PURCHASER_REJECTED',
        batchId: trip.batchId,
        tripId,
        note: reason,
      });
      await this.audit.log(ctx, 'PRE_ACCEPT_PURCHASER_REJECTED', 'PreAcceptTrip', tripId, undefined, { by: user.id, reason }, tx);
      return { rejected: true, rejectedAt: ev.at };
    });
  }

  async blindScan(user: AuthUser, ctx: AuditContext, tripId: string, dto: BlindScanDto) {
    const clean = normalizeBarcode(dto.barcode);
    if (clean.length < 2) throw new BadRequestException('Geçerli bir barkod okutunuz');

    const stripped = clean.replace(/^0+/, '');
    const candidateKeys = new Set(
      [clean, stripped, stripped ? `0${stripped}` : clean]
        .filter(Boolean)
        .map((s) => s.toLowerCase()),
    );

    return this.prisma.$transaction(
      async (tx) => {
        const trip = await this.loadTripForUpdate(tx, tripId);
        await this.lockBatch(tx, trip.batchId);
        if (!canActOnTrip('ASSIGNEE', trip, { userId: user.id, permissions: user.permissions })) {
          throw new ForbiddenException('Bu seferin dış kabulünü yalnızca görevli personel yapabilir');
        }
        if (trip.status !== 'EN_ROUTE' && trip.status !== 'AT_SUPPLIER' && trip.status !== 'PRE_ACCEPTING') {
          throw new BadRequestException(
            `Dış kabul okutması için önce "Tedarikçi deposuna yola çıktım" aşamasına geçilmeli (sefer durumu: ${TRIP_STATUS_TR[trip.status]})`,
          );
        }

        // ERP seri etiketi yanlışlıkla okutulduysa fazlalık/bilinmeyen akışına sokma
        const scannedErpUnit = await tx.unit.findFirst({
          where: { erpSerial: clean },
          select: {
            id: true,
            erpSerial: true,
            variant: { select: { product: { select: { name: true } } } },
          },
        });
        if (scannedErpUnit) {
          throw new BadRequestException(
            `ERP seri etiketi okutuldu (${clean} — ${scannedErpUnit.variant?.product?.name ?? 'Ürün'}). Dış kabulde ERP etiketi değil, ürünün orijinal kutu barkodunu okutun.`,
          );
        }

        // Sunucu tarafı çift-okutma koruması: aynı personel aynı seferde son 2.5 sn içinde aynı barkodu okuttuysa engelle
        const recentDup = await tx.unit.findFirst({
          where: {
            preAcceptTripId: tripId,
            preAcceptedById: user.id,
            originalBarcodeCode: clean,
            status: { not: 'CANCELLED' },
            preAcceptedAt: { gte: new Date(Date.now() - 2500) },
          },
          select: { id: true, erpSerial: true },
          orderBy: { preAcceptedAt: 'desc' },
        });
        if (recentDup) {
          throw new BadRequestException(
            `Çift okutma engellendi: ${clean} barkodu az önce okutuldu (Seri: ${recentDup.erpSerial.trim()}).`,
          );
        }

        const batch = await tx.purchaseBatch.findUnique({
          where: { id: trip.batchId },
          include: {
            items: {
              orderBy: { id: 'asc' },
              include: {
                variant: {
                  include: {
                    product: { select: { id: true, name: true, imageUrl: true } },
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

        const matchingItems = batch.items.filter((i) => {
          if (i.isCancelled) return false;
          const codes = [
            i.barcodeCode,
            i.variant.sku,
            i.variant.sku2,
            i.variant.supplierCode,
            ...i.variant.barcodes.map((b) => b.code),
          ]
            .filter((x): x is string => Boolean(x))
            .map((x) => normalizeBarcode(x).toLowerCase());
          return codes.some((c) => candidateKeys.has(c));
        });

        const openItem = matchingItems.find((i) => i.expectedQty - i.receivedQty - i.shortageQty > 0);
        const targetItem = openItem ?? matchingItems[0];
        const isOverDelivery = !openItem && Boolean(targetItem);
        const now = new Date();
        const existingUnitCount =
          typeof tx.unit?.count === 'function'
            ? await tx.unit.count({
                where: { preAcceptTripId: tripId, status: { not: 'CANCELLED' } },
              })
            : trip.status === 'PRE_ACCEPTING'
              ? 1
              : 0;

        // Tedarikçiye varış zamanı ilk ürün okutuluş zamanıdır ve otomatik "dış kabul başladı" sayılır.
        if (existingUnitCount === 0 || trip.status === 'EN_ROUTE' || trip.status === 'AT_SUPPLIER') {
          await tx.preAcceptTrip.update({
            where: { id: tripId },
            data: {
              status: 'PRE_ACCEPTING',
              arrivedAtSupplierAt: existingUnitCount === 0 ? now : (trip.arrivedAtSupplierAt ?? now),
              preAcceptStartedAt: trip.preAcceptStartedAt ?? now,
            },
          });
          if (trip.status !== 'PRE_ACCEPTING') {
            await this.event(tx, {
              actorId: user.id,
              eventType: 'TRIP_START_PRE_ACCEPT',
              batchId: batch.id,
              tripId,
              note: 'İlk ürün okutulurken tedarikçiye varış ve dış kabul otomatik kaydedildi',
              data: { from: trip.status, to: 'PRE_ACCEPTING', auto: true, arrivedAtSupplierAt: now },
            });
          }
        }

        const transit = await this.ensureTransitLocation(tx);

        if (targetItem) {
          const receiptKind = targetItem.replacesItemId ? ('SUBSTITUTE' as const) : ('PLANNED' as const);
          const createdUnits = await tx.unit.createManyAndReturn({
            data: [
              {
                variantId: targetItem.variantId,
                purchaseBatchId: batch.id,
                purchaseBatchItemId: targetItem.id,
                originalBarcodeCode: clean,
                barcodeCode: targetItem.barcodeCode,
                receiptKind,
                extraNote: targetItem.replacesItemId
                  ? targetItem.resolutionNote
                  : isOverDelivery
                    ? 'Beklenen adetten fazla (+1) kabul edildi'
                    : null,
                status: 'PRE_ACCEPTED',
                locationId: transit.id,
                preAcceptedAt: now,
                preAcceptedById: user.id,
                preAcceptTripId: tripId,
              },
            ],
            select: { id: true, erpSerial: true, barcodeCode: true, status: true, createdAt: true },
          });
          const unit = createdUnits[0];
          const nextReceived = targetItem.receivedQty + 1;
          await tx.purchaseBatchItem.update({
            where: { id: targetItem.id },
            data: {
              receivedQty: { increment: 1 },
              ...(nextReceived + targetItem.shortageQty >= targetItem.expectedQty && targetItem.resolutionStatus === 'OPEN'
                ? { resolutionStatus: 'COMPLETED' }
                : {}),
            },
          });
          targetItem.receivedQty = nextReceived;

          await tx.stockMovement.create({
            data: {
              unitId: unit.id,
              type: 'RECEIPT',
              toLocationId: transit.id,
              userId: user.id,
              refType: 'PRE_ACCEPT_TRIP',
              refId: tripId,
              note: `Dış kabul: ${batch.referenceNo} / ${trip.destinationName}`,
            },
          });

          const allDone = batch.items
            .filter((i) => !i.replacesItemId && !i.isCancelled)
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
            data: { count: 1, firstSerial: unit.erpSerial.trim(), barcode: clean },
          });
          if (dto.correctedFromBarcode?.trim()) {
            await this.event(tx, {
              actorId: user.id,
              eventType: 'PRE_ACCEPT_BARCODE_CORRECTION',
              batchId: batch.id,
              tripId,
              note: dto.correctionReason?.trim() || null,
              data: {
                wrongBarcode: dto.correctedFromBarcode.trim(),
                wrongBarcodeType: dto.wrongBarcodeType?.trim() || null,
                correctedBarcode: clean,
                reason: dto.correctionReason?.trim() || null,
                erpSerial: unit.erpSerial.trim(),
                batchItemId: targetItem.id,
              },
            });
          }
          await this.audit.log(
            ctx,
            'PRE_ACCEPT_BLIND_FOUND',
            'PurchaseBatch',
            batch.id,
            undefined,
            { tripId, erpSerial: unit.erpSerial.trim(), barcode: clean, isOverDelivery },
            tx,
          );

          const eq = targetItem.variant.equivalenceGroup;
          return {
            outcome: 'FOUND' as const,
            message: isOverDelivery
              ? 'Fazla adet (+1) kabul edildi — ERP seri numarası üretildi'
              : 'Ürün bulundu — ERP seri numarası üretildi',
            createdUnit: {
              id: unit.id,
              erpSerial: unit.erpSerial.trim(),
              barcodeCode: targetItem.barcodeCode,
              altCode: eq?.status === 'ACTIVE' ? eq.altCode : undefined,
              productName: targetItem.variant.product.name,
              imageUrl: targetItem.variant.product.imageUrl ?? null,
              variantSku: targetItem.variant.sku,
              receiptKind,
              status: unit.status,
              createdAt: unit.createdAt,
            },
          };
        }

        // Eşleşen açık kalem yok:
        // - Katalogda varsa (Senaryo 3 & 5) veya kullanıcı ikinci kez onayladıysa (Senaryo 2) veya yanlış barkod düzeltmesinden geldiyse (Senaryo 6) direkt Kenara Ayrılanlara kaydet
        if (!dto.confirmExtra) {
          const reason = matchingItems.length > 0 ? 'QUOTA_FULL' : 'NOT_IN_BATCH';
          const inCatalog = await this.findBestCatalogVariantByCode(tx, clean);
          const shouldSaveNotFound = Boolean(dto.confirmNotFound || inCatalog || dto.correctedFromBarcode?.trim());
          if (shouldSaveNotFound) {
            await this.event(tx, {
              actorId: user.id,
              eventType: 'PRE_ACCEPT_SCAN_NOT_FOUND',
              batchId: batch.id,
              tripId,
              note: inCatalog
                ? `Katalogda var, siparişte yok — kenara ayrıldı: ${clean} (${inCatalog.product.name})`
                : `Barkod eşleşmedi — kenara ayrıldı: ${clean}`,
              data: {
                barcode: clean,
                reason,
                inCatalog: Boolean(inCatalog),
                productName: inCatalog?.product?.name ?? null,
              },
            });
          }
          if (dto.correctedFromBarcode?.trim()) {
            await this.event(tx, {
              actorId: user.id,
              eventType: 'PRE_ACCEPT_BARCODE_CORRECTION',
              batchId: batch.id,
              tripId,
              note: dto.correctionReason?.trim() || null,
              data: {
                wrongBarcode: dto.correctedFromBarcode.trim(),
                wrongBarcodeType: dto.wrongBarcodeType?.trim() || null,
                correctedBarcode: clean,
                reason: dto.correctionReason?.trim() || null,
                matched: false,
              },
            });
          }
          return {
            outcome: 'NOT_FOUND' as const,
            barcode: clean,
            reason,
            savedToNotFound: shouldSaveNotFound,
            message: shouldSaveNotFound
              ? inCatalog
                ? `Ürün katalogda bulundu (${inCatalog.product.name}) ancak siparişte yok — direkt kenara ayrıldı.`
                : 'Barkod kenara ayrılanlar tablosuna eklendi.'
              : 'Ürün bulunamadı — Yanlış barkod okutmuş olabilirsiniz. Barkodu kontrol edin.',
          };
        }

        // confirmExtra = true -> +1 Fazlalık (EXTRA) olarak kaydet
        const existingCatalog = await this.findBestCatalogVariantByCode(tx, clean);

        let targetVariantId: string;
        let productName: string;
        let sku: string;
        let altCode: string | undefined;

        if (existingCatalog) {
          targetVariantId = existingCatalog.variantId;
          productName = existingCatalog.product.name;
          sku = existingCatalog.sku;
          altCode = existingCatalog.altCode;
        } else {
          const ensured = await this.ensureDraftVariantForBarcode(tx, {
            barcode: clean,
            isExtra: true,
          });
          targetVariantId = ensured.variantId;
          productName = ensured.productName;
          sku = ensured.sku;
        }

        const createdUnits = await tx.unit.createManyAndReturn({
          data: [
            {
              variantId: targetVariantId,
              purchaseBatchId: batch.id,
              purchaseBatchItemId: null,
              originalBarcodeCode: clean,
              barcodeCode: clean,
              receiptKind: 'EXTRA',
              extraNote: 'Dış kabulde +1 fazlalık olarak okutuldu',
              status: 'PRE_ACCEPTED',
              locationId: transit.id,
              preAcceptedAt: now,
              preAcceptedById: user.id,
              preAcceptTripId: tripId,
            },
          ],
          select: { id: true, erpSerial: true, barcodeCode: true, status: true, createdAt: true },
        });
        const extraUnit = createdUnits[0];

        await tx.stockMovement.create({
          data: {
            unitId: extraUnit.id,
            type: 'RECEIPT',
            toLocationId: transit.id,
            userId: user.id,
            refType: 'PRE_ACCEPT_TRIP',
            refId: tripId,
            note: `Dış kabul fazlalık (+1): ${clean}`,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'PRE_ACCEPT_EXTRA',
          batchId: batch.id,
          tripId,
          note: `Fazlalık ürün (+1) okutuldu: ${clean}`,
          data: { barcode: clean, count: 1, serials: [extraUnit.erpSerial.trim()] },
        });
        await this.audit.log(ctx, 'PRE_ACCEPT_EXTRA', 'PreAcceptTrip', tripId, undefined, { barcode: clean, qty: 1 }, tx);

        return {
          outcome: 'EXTRA_CREATED' as const,
          message: '+1 Fazlalık ürün kaydedildi ve ERP seri numarası üretildi',
          createdUnit: {
            id: extraUnit.id,
            erpSerial: extraUnit.erpSerial.trim(),
            barcodeCode: extraUnit.barcodeCode ?? clean,
            altCode,
            productName,
            variantSku: sku,
            receiptKind: 'EXTRA',
            status: extraUnit.status,
            createdAt: extraUnit.createdAt,
          },
        };
      },
      { timeout: 60_000 },
    );
  }

  // ───────────────────────── İç Kabul (ERP seri okutarak) ─────────────────────────

  async goodsReceiptScan(user: AuthUser, ctx: AuditContext, tripId: string, dto: GoodsReceiptScanDto) {
    const serial = dto.erpSerial.trim();
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Bu seferin ürünlerini yalnızca teslim alan depo elemanı İç Kabul edebilir');
      }
      if (trip.status !== 'HANDED_OVER' && trip.status !== 'RECEIVING') {
        throw new BadRequestException(
          `Bu sefer İç Kabul okutmasına uygun değil (${TRIP_STATUS_TR[trip.status]})`,
        );
      }

      const unit = await tx.unit.findUnique({
        where: { erpSerial: serial },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });

      const mk = await this.ensureGoodsReceiptLocation(tx);
      const now = new Date();

      // Doğrudan İç Kabul modunda henüz ERP seri üretilmemiş ürünün barkodu okutulursa anında ERP seri üret + STAGING'e al
      if (!unit && (trip as { deliveryMode?: string }).deliveryMode === 'DIRECT_WAREHOUSE') {
        const clean = normalizeBarcode(serial);
        const batchItems = await tx.purchaseBatchItem.findMany({
          where: { batchId: trip.batchId, isCancelled: false },
          orderBy: { id: 'asc' },
          include: {
            variant: {
              include: {
                product: { select: { name: true } },
                barcodes: true,
                equivalenceGroup: { select: { altCode: true, status: true } },
              },
            },
          },
        });
        const openItem = batchItems.find((i) => {
          if (i.expectedQty - i.receivedQty - i.shortageQty <= 0) return false;
          return (
            i.barcodeCode.toLowerCase() === clean.toLowerCase() ||
            i.variant.sku.toLowerCase() === clean.toLowerCase() ||
            i.variant.barcodes.some((b) => b.code.toLowerCase() === clean.toLowerCase())
          );
        });
        if (!openItem) {
          throw new NotFoundException(`ERP seri numarası veya beklenen ürün barkodu bulunamadı: ${serial}`);
        }

        const inserted = await tx.unit.createManyAndReturn({
          data: [
            {
              variantId: openItem.variantId,
              purchaseBatchId: trip.batchId,
              purchaseBatchItemId: openItem.id,
              originalBarcodeCode: clean,
              barcodeCode: openItem.barcodeCode,
              receiptKind: openItem.replacesItemId ? 'SUBSTITUTE' : 'PLANNED',
              status: 'STAGING',
              locationId: mk.id,
              preAcceptedAt: now,
              preAcceptedById: user.id,
              preAcceptTripId: tripId,
              goodsReceivedAt: now,
              goodsReceivedById: user.id,
            },
          ],
          select: { id: true, erpSerial: true, barcodeCode: true, receiptKind: true, extraNote: true },
        });
        const created = inserted[0];
        await tx.stockMovement.create({
          data: {
            unitId: created.id,
            type: 'RECEIPT',
            toLocationId: mk.id,
            userId: user.id,
            refType: 'GOODS_RECEIPT',
            refId: tripId,
            note: 'Doğrudan İç Kabul: Barkod okutularak ERP seri üretildi ve İç Kabul Deposuna alındı',
          },
        });
        await tx.purchaseBatchItem.update({
          where: { id: openItem.id },
          data: {
            receivedQty: { increment: 1 },
            goodsReceivedQty: { increment: 1 },
            ...(openItem.receivedQty + 1 + openItem.shortageQty >= openItem.expectedQty && openItem.resolutionStatus === 'OPEN'
              ? { resolutionStatus: 'COMPLETED' }
              : {}),
          },
        });
        if (!trip.goodsReceiveStartedAt) {
          await tx.preAcceptTrip.update({ where: { id: tripId }, data: { goodsReceiveStartedAt: now } });
        }
        const [total, waiting] = await Promise.all([
          tx.unit.count({ where: { preAcceptTripId: tripId, status: { not: 'CANCELLED' } } }),
          tx.unit.count({ where: { preAcceptTripId: tripId, status: 'PRE_ACCEPTED' } }),
        ]);
        return {
          generatedSerial: true,
          unit: {
            id: created.id,
            erpSerial: created.erpSerial.trim(),
            productName: openItem.variant.product.name,
            barcodeCode: created.barcodeCode,
            altCode:
              openItem.variant.equivalenceGroup?.status === 'ACTIVE'
                ? openItem.variant.equivalenceGroup.altCode
                : undefined,
            receiptKind: created.receiptKind,
            extraNote: created.extraNote,
            goodsReceivedAt: now,
          },
          progress: { total, received: total - waiting, waiting },
        };
      }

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
    }).then((res) => {
      this.emitTripUpdate(tripId);
      return res;
    });
  }

  /** Test/deneme ve hızlı kabul için seferdeki tüm bekleyen PRE_ACCEPTED ürünleri tek seferde İç Kabul eder. */
  /** İç kabulde okutulan ürünleri kısmi parti (batch) olarak onaylayıp depoya yerleştirmeye açar */
  async commitGoodsReceiptBatch(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!['HANDED_OVER', 'RECEIVING'].includes(trip.status)) {
        throw new BadRequestException('Kısmi batch kabulü yalnızca aktif iç kabul oturumunda yapılabilir');
      }
      const receivedCount = await tx.unit.count({
        where: { preAcceptTripId: tripId, goodsReceivedAt: { not: null } },
      });
      if (receivedCount === 0) {
        throw new BadRequestException('Henüz iç kabulde okutulmuş ürün yok');
      }
      const totalCount = await tx.unit.count({
        where: { preAcceptTripId: tripId },
      });
      const remainingCount = Math.max(0, totalCount - receivedCount);

      if (trip.status === 'HANDED_OVER') {
        await tx.preAcceptTrip.update({
          where: { id: tripId },
          data: { status: 'RECEIVING' },
        });
      }

      const ev = await this.event(tx, {
        actorId: user.id,
        eventType: 'GOODS_RECEIPT_BATCH_COMMITTED',
        batchId: trip.batchId,
        tripId,
        note: `İç kabul kısmi parti (batch) onaylandı: ${receivedCount} adet ürün kabul edildi ve depoya yerleştirmeye hazır (Kalan: ${remainingCount})`,
      });
      await this.audit.log(
        ctx,
        'GOODS_RECEIPT_BATCH_COMMITTED',
        'PreAcceptTrip',
        tripId,
        undefined,
        { by: user.id, committedCount: receivedCount, remainingCount },
        tx,
      );
      return { committedCount: receivedCount, remainingCount, committedAt: ev.at };
    });
  }

  async goodsReceiptScanAll(user: AuthUser, ctx: AuditContext, tripId: string) {
    return this.prisma.$transaction(async (tx) => {
      const trip = await this.loadTripForUpdate(tx, tripId);
      if (!canActOnTrip('RECEIVER', trip, { userId: user.id, permissions: user.permissions })) {
        throw new ForbiddenException('Bu seferin ürünlerini yalnızca teslim alan depo elemanı İç Kabul edebilir');
      }
      if (trip.status !== 'HANDED_OVER' && trip.status !== 'RECEIVING') {
        throw new BadRequestException(
          `Bu sefer İç Kabul okutmasına uygun değil (${TRIP_STATUS_TR[trip.status]})`,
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
    }).then((res) => {
      this.emitTripUpdate(tripId);
      return res;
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

  async deleteTask(user: AuthUser, ctx: AuditContext, type: string, id: string) {
    if (!user.permissions.includes('user.manage')) {
      throw new ForbiddenException('Görev silme yetkisi yalnızca yöneticilere aittir.');
    }

    if (type === 'CARD_WORK') {
      return this.deleteBatch(user, ctx, id);
    }

    if (type === 'PRE_ACCEPT_TRIP' || type === 'GOODS_RECEIPT') {
      return this.prisma.$transaction(async (tx) => {
        const trip = await tx.preAcceptTrip.findUnique({
          where: { id },
          include: { batch: { select: { id: true, referenceNo: true, stage: true } } },
        });
        if (!trip) throw new NotFoundException('Sefer görevi bulunamadı');

        const receivedUnitsCount = await tx.unit.count({
          where: {
            preAcceptTripId: id,
            OR: [{ goodsReceivedAt: { not: null } }, { status: { notIn: ['PRE_ACCEPTED', 'CANCELLED'] } }],
          },
        });
        if (receivedUnitsCount > 0) {
          throw new BadRequestException('İç kabulü tamamlanmış sefere ait görev silinemez.');
        }

        const tripUnits = await tx.unit.findMany({
          where: { preAcceptTripId: id },
          select: { id: true },
        });
        const unitIds = tripUnits.map((u) => u.id);
        const movementCount =
          unitIds.length > 0
            ? await tx.stockMovement.count({ where: { unitId: { in: unitIds } } })
            : 0;

        if (movementCount > 0) {
          // StockMovement salt-eklemeli (append-only) olduğu için birimler silinmez, sefer ve ön-kabul birimleri iptal edilir.
          await tx.unit.updateMany({
            where: { preAcceptTripId: id, status: 'PRE_ACCEPTED' },
            data: { status: 'CANCELLED' },
          });
          await tx.preAcceptTrip.update({
            where: { id },
            data: { status: 'CANCELLED' },
          });
        } else {
          if (unitIds.length > 0) {
            await tx.processEvent.deleteMany({ where: { unitId: { in: unitIds } } });
            await tx.unit.deleteMany({ where: { id: { in: unitIds } } });
          }
          await tx.processEvent.deleteMany({ where: { tripId: id } });
          await tx.document.deleteMany({ where: { tripId: id } });
          await tx.preAcceptTrip.delete({ where: { id } });
        }

        const remainingTrips = await tx.preAcceptTrip.count({
          where: { batchId: trip.batchId, status: { not: 'CANCELLED' } },
        });
        if (remainingTrips === 0 && trip.batch.stage === 'PRE_ACCEPT') {
          await tx.purchaseBatch.update({
            where: { id: trip.batchId },
            data: { stage: 'CARDS_DONE' },
          });
        }

        await this.audit.log(
          ctx,
          'DELETE_TASK_TRIP',
          'PreAcceptTrip',
          id,
          { destinationName: trip.destinationName, status: trip.status, batchRef: trip.batch.referenceNo },
          { deleted: true },
          tx,
        );

        return { success: true, message: `${trip.destinationName} (${trip.batch.referenceNo}) seferi silindi.` };
      });
    }

    if (type === 'QC_TRANSFER') {
      return this.prisma.$transaction(async (tx) => {
        const tr = await tx.qcTransfer.findUnique({ where: { id } });
        if (!tr) throw new NotFoundException('KK giriş teslim görevi bulunamadı');
        if (tr.status !== 'PENDING_ACCEPTANCE') {
          throw new BadRequestException('Yalnızca onay bekleyen KK giriş teslim görevi silinebilir.');
        }

        await tx.qcRequest.updateMany({ where: { qcTransferId: id }, data: { qcTransferId: null } });
        await tx.processEvent.deleteMany({ where: { qcTransferId: id } });
        await tx.qcTransfer.delete({ where: { id } });

        await this.audit.log(
          ctx,
          'DELETE_TASK_QC_TRANSFER',
          'QcTransfer',
          id,
          { transferNo: tr.transferNo, status: tr.status },
          { deleted: true },
          tx,
        );

        return { success: true, message: `${tr.transferNo} KK giriş teslim görevi silindi.` };
      });
    }

    if (type === 'QC_RELEASE') {
      return this.prisma.$transaction(async (tx) => {
        const rel = await tx.qcRelease.findUnique({ where: { id } });
        if (!rel) throw new NotFoundException('KK çıkış teslim görevi bulunamadı');
        if (rel.status !== 'PENDING_ACCEPTANCE') {
          throw new BadRequestException('Yalnızca onay bekleyen KK çıkış teslim görevi silinebilir.');
        }

        await tx.processEvent.deleteMany({ where: { qcReleaseId: id } });
        await tx.qcRelease.delete({ where: { id } });

        await this.audit.log(
          ctx,
          'DELETE_TASK_QC_RELEASE',
          'QcRelease',
          id,
          { releaseNo: rel.releaseNo, status: rel.status },
          { deleted: true },
          tx,
        );

        return { success: true, message: `${rel.releaseNo} KK çıkış teslim görevi silindi.` };
      });
    }

    if (type === 'QC_REQUEST' || type === 'QC_REQUEST_ALERT') {
      return this.prisma.$transaction(async (tx) => {
        const req = await tx.qcRequest.findUnique({ where: { id } });
        if (!req) throw new NotFoundException('KK ürün talebi bulunamadı');

        await tx.qcRequest.delete({ where: { id } });

        await this.audit.log(
          ctx,
          'DELETE_TASK_QC_REQUEST',
          'QcRequest',
          id,
          { requestNo: req.requestNo, productName: req.productName, status: req.status },
          { deleted: true },
          tx,
        );

        return { success: true, message: `${req.requestNo} KK ürün talebi silindi.` };
      });
    }

    throw new BadRequestException('Bu görev türü doğrudan silinemez.');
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

    if (this.prisma.product?.findMany) {
      const assignedExtraProducts = await this.prisma.product.findMany({
        where: { needsEnrichment: true, status: 'DRAFT' },
        select: { id: true, name: true, enrichmentData: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      });
      const matchingCards = assignedExtraProducts.filter((p) => {
        const ed = (p.enrichmentData as Record<string, unknown> | null) ?? {};
        const assignedTo = typeof ed.cardAssignedToId === 'string' ? ed.cardAssignedToId : null;
        if (!assignedTo) return false;
        if (scopeAll) return !filterStaffId || assignedTo === filterStaffId;
        return assignedTo === user.id;
      });
      if (matchingCards.length > 0) {
        const cardNames = await this.userNames(
          matchingCards.map((p) => String((p.enrichmentData as Record<string, unknown>).cardAssignedToId)),
        );
        for (const p of matchingCards) {
          const ed = (p.enrichmentData as Record<string, unknown> | null) ?? {};
          const assignedToId = String(ed.cardAssignedToId);
          tasks.push({
            type: 'CARD_WORK',
            id: `prod-card-${p.id}`,
            title: `Yeni Ürün Kartı Oluştur · ${p.name}`,
            subtitle: `${ed.cardBatchRef ? `Parti: ${String(ed.cardBatchRef)} · ` : ''}Dış kabul +1 fazlalık ürün kartı tamamlanacak${ed.cardAssignNote ? ` · ${String(ed.cardAssignNote)}` : ''}`,
            statusLabel: 'Kart Bekliyor',
            nextAction: 'Ürün kartını tamamlayıp aktif et',
            since: p.updatedAt,
            link: `/urunler/${p.id}`,
            assignee: {
              id: assignedToId,
              fullName: cardNames.get(assignedToId) ?? 'Katalog Sorumlusu',
              roles: ['Katalog'],
            },
          });
        }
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
          deliveryMode: (t as { deliveryMode?: string }).deliveryMode ?? 'SUPPLIER_PICKUP',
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
      where: {
        deliveryMode: 'SUPPLIER_PICKUP',
        status: { not: 'CANCELLED' },
        ...(this.isManager(user) ? {} : { OR: [{ assignedToId: user.id }, { assigneeIds: { has: user.id } }] }),
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      include: { batch: { select: { referenceNo: true, supplierName: true } } },
    });
    const names = await this.userNames(trips.flatMap((t) => [t.assignedToId, ...(t.assigneeIds ?? [])]));
    return trips.map((t) => ({
      id: t.id,
      deliveryMode: (t as { deliveryMode?: string }).deliveryMode ?? 'SUPPLIER_PICKUP',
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

      if (dto.expectedUnitPrice !== undefined && !this.canViewCost(user)) {
        throw new ForbiddenException('Maliyet / birim fiyat düzenleme yetkiniz yok');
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
        data: { status: 'CANCELLED', locationId: null, purchaseBatchItemId: null },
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

      // Ön kabul birimlerini ve ilişkili kayıtları temizle (StockMovement salt-eklemeli ise iptal et)
      const batchUnits = await tx.unit.findMany({
        where: { purchaseBatchId: batchId },
        select: { id: true },
      });
      const batchUnitIds = batchUnits.map((u) => u.id);
      const batchMovementCount =
        batchUnitIds.length > 0
          ? await tx.stockMovement.count({ where: { unitId: { in: batchUnitIds } } })
          : 0;

      if (batchMovementCount > 0) {
        await tx.unit.updateMany({
          where: { purchaseBatchId: batchId, status: 'PRE_ACCEPTED' },
          data: { status: 'CANCELLED', locationId: null },
        });
        await tx.preAcceptTrip.updateMany({
          where: { batchId, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED' },
        });
        await tx.purchaseBatch.update({
          where: { id: batchId },
          data: { status: 'CANCELLED' },
        });

        await this.audit.log(
          ctx,
          'CANCEL_BATCH',
          'PurchaseBatch',
          batchId,
          { referenceNo: batch.referenceNo, supplierName: batch.supplierName, stage: batch.stage },
          { status: 'CANCELLED', reason: 'StockMovement geçmişi bulunduğu için iptal edildi' },
          tx,
        );

        return {
          success: true,
          message: `${batch.referenceNo} numaralı alım partisi ve bağlı görevleri iptal edildi.`,
        };
      }

      await tx.$executeRawUnsafe('ALTER TABLE "ProcessEvent" DISABLE TRIGGER process_event_immutable');
      try {
        if (batchUnitIds.length > 0) {
          await tx.processEvent.deleteMany({ where: { unitId: { in: batchUnitIds } } });
          await tx.unit.deleteMany({ where: { id: { in: batchUnitIds } } });
        }
        await tx.batchSubstitution.deleteMany({ where: { batchId } });
        await tx.preAcceptTrip.deleteMany({ where: { batchId } });
        await tx.processEvent.deleteMany({ where: { batchId } });
        await tx.document.deleteMany({ where: { batchId } });
        await tx.purchaseBatchItem.deleteMany({ where: { batchId } });
        await tx.purchaseBatch.delete({ where: { id: batchId } });
      } finally {
        await tx.$executeRawUnsafe('ALTER TABLE "ProcessEvent" ENABLE TRIGGER process_event_immutable');
      }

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

  /**
   * Hatalı / bulunamayan okutmalar için yalnızca yerel katalogda barkod/SKU eşlemesi arar (dış arama yapmaz).
   */
  private async lookupCatalogProductsByBarcodes(
    barcodes: string[],
  ): Promise<Map<string, { productId: string; productName: string; imageUrl: string | null }>> {
    const result = new Map<string, { productId: string; productName: string; imageUrl: string | null }>();
    const uniqueRaw = [...new Set(barcodes.map((b) => b.trim()).filter(Boolean))];
    if (uniqueRaw.length === 0) return result;

    const candidateMap = new Map<string, string[]>();
    const allBarcodeCandidates = new Set<string>();
    const allUpperCodes = new Set<string>();

    for (const raw of uniqueRaw) {
      const clean = normalizeBarcode(raw);
      if (!clean) continue;
      const stripped = clean.replace(/^0+/, '');
      const candidates = [...new Set([clean, stripped, stripped ? `0${stripped}` : '', `0${clean}`].filter(Boolean))];
      candidateMap.set(raw, candidates);
      candidates.forEach((c) => allBarcodeCandidates.add(c));
      allUpperCodes.add(raw.toUpperCase());
      allUpperCodes.add(clean.toUpperCase());
    }

    if (allBarcodeCandidates.size === 0) return result;

    const isTempDraftName = (name?: string | null) =>
      Boolean(name && /^(?:Kayıtsız Fazlalık Ürün|İkame Ürün)\b/i.test(name.trim()));
    type Hit = { codeKey: string; productId: string; productName: string; imageUrl: string | null; status: string };
    const hitsByKey = new Map<string, Hit[]>();
    const addHit = (key: string, hit: Hit) => {
      const arr = hitsByKey.get(key) ?? [];
      arr.push(hit);
      hitsByKey.set(key, arr);
    };

    if (typeof (this.prisma as any).productBarcode?.findMany === 'function') {
      const rows = await this.prisma.productBarcode.findMany({
        where: { code: { in: [...allBarcodeCandidates] }, variant: { status: { not: 'ARCHIVED' } } },
        include: {
          variant: {
            select: {
              product: { select: { id: true, name: true, status: true, imageUrl: true } },
            },
          },
        },
      });
      for (const r of rows) {
        if (!r?.variant?.product) continue;
        addHit(r.code, {
          codeKey: r.code,
          productId: r.variant.product.id,
          productName: r.variant.product.name,
          imageUrl: r.variant.product.imageUrl ?? null,
          status: r.variant.product.status,
        });
      }
    }

    if (typeof (this.prisma as any).variant?.findMany === 'function') {
      const skuRows = await this.prisma.variant.findMany({
        where: {
          status: { not: 'ARCHIVED' },
          OR: [
            { sku: { in: [...allUpperCodes], mode: 'insensitive' } },
            { sku2: { in: [...allUpperCodes], mode: 'insensitive' } },
            { supplierCode: { in: [...allUpperCodes], mode: 'insensitive' } },
          ],
        },
        select: {
          sku: true,
          sku2: true,
          supplierCode: true,
          product: { select: { id: true, name: true, status: true, imageUrl: true } },
        },
      });
      for (const v of skuRows) {
        if (!v?.product) continue;
        for (const k of [v.sku, v.sku2, v.supplierCode].filter((x): x is string => Boolean(x))) {
          addHit(k.toUpperCase(), {
            codeKey: k,
            productId: v.product.id,
            productName: v.product.name,
            imageUrl: v.product.imageUrl ?? null,
            status: v.product.status,
          });
        }
      }
    }

    const score = (h: Hit) => (isTempDraftName(h.productName) ? 10 : 0) + (h.status === 'ACTIVE' ? 0 : 3);
    for (const [raw, candidates] of candidateMap.entries()) {
      const collected: Hit[] = [];
      for (const c of candidates) {
        const direct = hitsByKey.get(c);
        if (direct) collected.push(...direct);
        const upper = hitsByKey.get(c.toUpperCase());
        if (upper) collected.push(...upper);
      }
      const upperRaw = hitsByKey.get(raw.toUpperCase());
      if (upperRaw) collected.push(...upperRaw);

      if (collected.length > 0) {
        const best = collected.sort((a, b) => score(a) - score(b))[0];
        if (!isTempDraftName(best.productName)) {
          result.set(raw, {
            productId: best.productId,
            productName: best.productName,
            imageUrl: best.imageUrl,
          });
        }
      }
    }
    return result;
  }

  private classifyBatchItem(
    item: {
      replacesItemId?: string | null;
      expectedQty: number;
      receivedQty: number;
      resolutionNote?: string | null;
    },
    extraUnitCount: number,
  ): { itemKind: 'PLANNED' | 'EXTRA' | 'SUBSTITUTE'; extraUnitCount: number } {
    if (item.replacesItemId) {
      return { itemKind: 'SUBSTITUTE', extraUnitCount };
    }
    if (
      (extraUnitCount > 0 && extraUnitCount >= item.expectedQty) ||
      (/^\+\d+\s*Fazlalık/i.test(item.resolutionNote?.trim() ?? '') && item.expectedQty === item.receivedQty)
    ) {
      return { itemKind: 'EXTRA', extraUnitCount: Math.max(extraUnitCount, item.receivedQty) };
    }
    return { itemKind: 'PLANNED', extraUnitCount };
  }

  private normalizeUnitReceiptKind(
    receiptKind?: string | null,
    extraNote?: string | null,
    batchItem?: { replacesItemId?: string | null; resolutionNote?: string | null; expectedQty: number; receivedQty: number } | null,
  ): string {
    if (receiptKind === 'EXTRA' || receiptKind === 'SUBSTITUTE') return receiptKind;
    if (batchItem?.replacesItemId) return 'SUBSTITUTE';
    if (
      /fazlalık|\+\d+|\[MANUEL_EKLENDI\]/i.test(extraNote ?? '') ||
      batchItem?.resolutionNote?.includes('[MANUEL_EKLENDI]') ||
      (batchItem && /^\+\d+\s*Fazlalık/i.test(batchItem.resolutionNote?.trim() ?? '') && batchItem.expectedQty === batchItem.receivedQty)
    ) {
      return 'EXTRA';
    }
    return receiptKind || 'PLANNED';
  }

  /** Verilen barkod/SKU için geçici taslak yerine gerçek (tercihen ACTIVE) katalog ürün varyantını seçer. */
  private async findBestCatalogVariantByCode(
    tx: Tx,
    rawCode: string,
  ): Promise<{
    variantId: string;
    sku: string;
    altCode?: string;
    product: {
      id: string;
      name: string;
      status: string;
      brandId?: string | null;
      categoryId?: string | null;
      model?: string | null;
      description?: string | null;
      imageUrl?: string | null;
    };
  } | null> {
    const clean = normalizeBarcode(rawCode);
    if (!clean) return null;
    const stripped = clean.replace(/^0+/, '');
    const barcodeCandidates = [...new Set([clean, stripped, stripped ? `0${stripped}` : '', `0${clean}`].filter(Boolean))];

    type HitShape = {
      variantId: string;
      sku: string;
      variantStatus?: string;
      altCode?: string;
      product: {
        id: string;
        name: string;
        status: string;
        brandId?: string | null;
        categoryId?: string | null;
        model?: string | null;
        description?: string | null;
        imageUrl?: string | null;
      };
    };

    const isTempDraftName = (name?: string | null) =>
      Boolean(name && /^(?:Kayıtsız Fazlalık Ürün|İkame Ürün)\b/i.test(name.trim()));
    const scoreHit = (h: HitShape) =>
      (/^EXT-/i.test(h.sku) ? 8 : /^(?:IMP|PRD)-/i.test(h.sku) ? 6 : 0) +
      (isTempDraftName(h.product.name) ? 10 : 0) +
      (h.product.status === 'ACTIVE' ? 0 : 3) +
      (h.variantStatus === 'ACTIVE' ? 0 : 1);

    const hits: HitShape[] = [];
    const barcodeSelect = {
      variant: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
              status: true,
              brandId: true,
              categoryId: true,
              model: true,
              description: true,
              imageUrl: true,
            },
          },
          equivalenceGroup: { select: { altCode: true, status: true } },
        },
      },
    };

    if (typeof (tx as any).productBarcode?.findMany === 'function') {
      const rows = await tx.productBarcode.findMany({
        where: { code: { in: barcodeCandidates }, variant: { status: { not: 'ARCHIVED' } } },
        include: barcodeSelect,
      });
      for (const r of rows) {
        if (!r?.variant?.product) continue;
        hits.push({
          variantId: r.variantId,
          sku: r.variant.sku,
          variantStatus: r.variant.status,
          altCode: r.variant.equivalenceGroup?.status === 'ACTIVE' ? r.variant.equivalenceGroup.altCode : undefined,
          product: r.variant.product,
        });
      }
    } else if (typeof (tx as any).productBarcode?.findFirst === 'function') {
      const single = await tx.productBarcode.findFirst({
        where: { code: { in: barcodeCandidates }, variant: { status: { not: 'ARCHIVED' } } },
        include: barcodeSelect,
      });
      if (single?.variant?.product) {
        hits.push({
          variantId: single.variantId,
          sku: single.variant.sku,
          variantStatus: single.variant.status,
          altCode:
            single.variant.equivalenceGroup?.status === 'ACTIVE' ? single.variant.equivalenceGroup.altCode : undefined,
          product: single.variant.product,
        });
      }
    }

    const bestBarcode = [...hits].sort((a, b) => scoreHit(a) - scoreHit(b))[0];
    if (
      bestBarcode &&
      !/^(?:EXT|IMP|PRD)-/i.test(bestBarcode.sku) &&
      !isTempDraftName(bestBarcode.product.name) &&
      bestBarcode.product.status === 'ACTIVE'
    ) {
      return bestBarcode;
    }

    if (typeof (tx as any).variant?.findMany === 'function') {
      const upperCodes = [...new Set([rawCode.trim().toUpperCase(), clean.toUpperCase()].filter(Boolean))];
      const skuRows = await tx.variant.findMany({
        where: {
          status: { not: 'ARCHIVED' },
          OR: [
            { sku: { in: upperCodes, mode: 'insensitive' } },
            { sku2: { in: upperCodes, mode: 'insensitive' } },
            { supplierCode: { in: upperCodes, mode: 'insensitive' } },
          ],
        },
        include: barcodeSelect.variant.include,
      });
      for (const v of skuRows) {
        if (!v?.product) continue;
        hits.push({
          variantId: v.id,
          sku: v.sku,
          variantStatus: v.status,
          altCode: v.equivalenceGroup?.status === 'ACTIVE' ? v.equivalenceGroup.altCode : undefined,
          product: v.product,
        });
      }
    }

    const best = [...hits].sort((a, b) => scoreHit(a) - scoreHit(b))[0];
    return best ?? null;
  }

  private async ensureDraftVariantForBarcode(
    tx: Tx,
    opts: { barcode: string; name?: string; price?: number | null; isExtra?: boolean },
  ): Promise<{ variantId: string; productId: string; productName: string; sku: string; hadExistingCard: boolean }> {
    const clean = normalizeBarcode(opts.barcode);
    const existingBarcode = await this.findBestCatalogVariantByCode(tx, clean);
    if (existingBarcode) {
      return {
        variantId: existingBarcode.variantId,
        productId: existingBarcode.product.id,
        productName: existingBarcode.product.name,
        sku: existingBarcode.sku,
        hadExistingCard: true,
      };
    }

    const brand =
      (await tx.brand.findFirst({ where: { name: { equals: 'TANIMSIZ', mode: 'insensitive' } } })) ??
      (await tx.brand.create({ data: { name: 'TANIMSIZ' } }));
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
  async lookupBarcodeForTrip(user: AuthUser, tripId: string, rawCode: string) {
    if (!this.canViewExpectedList(user)) {
      throw new ForbiddenException('Kör dış kabul modunda alım listesi sorgulanamaz');
    }
    const viewCost = this.canViewCost(user);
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
        expectedUnitPrice: viewCost
          ? i.expectedUnitPrice
            ? Number(i.expectedUnitPrice)
            : i.variant.salePrice
              ? Number(i.variant.salePrice)
              : i.variant.listPrice
                ? Number(i.variant.listPrice)
                : null
          : null,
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
        listPrice: viewCost && b.variant.listPrice ? Number(b.variant.listPrice) : null,
        salePrice: viewCost && b.variant.salePrice ? Number(b.variant.salePrice) : null,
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

        const scannedErpUnit = await tx.unit.findFirst({
          where: { erpSerial: clean },
          select: {
            id: true,
            erpSerial: true,
            variant: { select: { product: { select: { name: true } } } },
          },
        });
        if (scannedErpUnit) {
          throw new BadRequestException(
            `ERP seri etiketi okutuldu (${clean} — ${scannedErpUnit.variant?.product?.name ?? 'Ürün'}). ERP seri numaraları fazlalık olarak eklenemez.`,
          );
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

        const scannedErpUnit = await tx.unit.findFirst({
          where: { erpSerial: scanned },
          select: {
            id: true,
            erpSerial: true,
            variant: { select: { product: { select: { name: true } } } },
          },
        });
        if (scannedErpUnit) {
          throw new BadRequestException(
            `ERP seri etiketi okutuldu (${scanned} — ${scannedErpUnit.variant?.product?.name ?? 'Ürün'}). Alternatif barkod olarak ERP seri numarası bağlanamaz.`,
          );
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

      const existingAcceptedAgg = await tx.batchSubstitution.aggregate({
        where: { originalItemId: item.id, decision: 'ACCEPTED' },
        _sum: { qty: true },
      });
      const acceptedSubQty = existingAcceptedAgg._sum.qty ?? 0;
      const remaining = item.expectedQty - item.receivedQty - acceptedSubQty - item.shortageQty;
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
  async lookupSubstitutionCandidate(user: AuthUser, tripId: string, originalItemId: string, rawCode: string) {
    const viewCost = this.canViewCost(user);
    const clean = normalizeBarcode(rawCode);
    if (!clean) throw new BadRequestException('Barkod boş olamaz');

    const trip = await this.prisma.preAcceptTrip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Sefer bulunamadı');

    const orig = await this.prisma.purchaseBatchItem.findFirst({
      where: { id: originalItemId, batchId: trip.batchId },
      include: { variant: { include: { product: { select: { id: true, name: true, imageUrl: true } } } } },
    });
    if (!orig) throw new NotFoundException('Eksik ürün kalemi bulunamadı');

    const origPrice = viewCost
      ? orig.expectedUnitPrice
        ? Number(orig.expectedUnitPrice)
        : orig.variant.salePrice
          ? Number(orig.variant.salePrice)
          : orig.variant.listPrice
            ? Number(orig.variant.listPrice)
            : null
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

    const candidatePrice =
      viewCost && barcodeHit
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
            listPrice: viewCost && barcodeHit.variant.listPrice ? Number(barcodeHit.variant.listPrice) : null,
            salePrice: viewCost && barcodeHit.variant.salePrice ? Number(barcodeHit.variant.salePrice) : null,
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
      priceDiff: viewCost && origPrice !== null && candidatePrice !== null ? Number((candidatePrice - origPrice).toFixed(2)) : null,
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

        if (
          cleanBarcode === normalizeBarcode(orig.barcodeCode) ||
          (resolvedVariant && resolvedVariant.id === orig.variantId)
        ) {
          throw new BadRequestException(
            'Bir ürün kendi barkodu veya kendisi ile ikame edilemez. Bu ürünü teslim aldıysanız doğrudan dış kabul barkod okutma alanından okutunuz.',
          );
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

        // İkame kabul edildiğinde: orijinal satırdaki eksik (alınamadı) adedi, kalan açık/eksik kapasiteyi aşmayacak şekilde düşür
        // Örn: Beklenen 2, Eksik 2 iken 1 adet ikame alınırsa -> Alınan (İkame): 1, Eksik: 1 olur.
        const nextShortage = Math.max(0, Math.min(orig.shortageQty, maxSubstitutable - totalAcceptedAfter));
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

  // ───────────────────────── Satın Alma: İrsaliye, Fazlalık (+1), Eksik & İkame Yönetimi ─────────────────────────

  async updateBatchWaybill(user: AuthUser, ctx: AuditContext, batchId: string, dto: UpdateBatchWaybillDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      const waybillNo = dto.waybillNo?.trim() || null;
      const updated = await tx.purchaseBatch.update({
        where: { id: batchId },
        data: { waybillNo },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_WAYBILL_UPDATED',
        batchId,
        note: dto.note?.trim() || `İrsaliye No güncellendi: ${waybillNo ?? 'Temizlendi'}`,
        data: { oldWaybillNo: batch.waybillNo, waybillNo },
      });
      await this.audit.log(ctx, 'UPDATE_WAYBILL', 'PurchaseBatch', batchId, { waybillNo: batch.waybillNo }, { waybillNo }, tx);
      return updated;
    });
  }

  async resolveExtraUnit(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    unitId: string,
    dto: ResolveExtraUnitDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await this.getBatchOrThrow(tx, batchId);
      const unit = await tx.unit.findFirst({
        where: { id: unitId, purchaseBatchId: batchId, receiptKind: 'EXTRA', purchaseBatchItemId: null, status: { not: 'CANCELLED' } },
        include: { variant: { include: { product: true } } },
      });
      if (!unit) throw new NotFoundException('Fazlalık ürün kaydı bulunamadı');

      if (dto.action === 'ASSIGN_CARD_WORK') {
        if (!dto.assigneeId) throw new BadRequestException('Kartı oluşturacak katalog personeli seçilmelidir');
        const assignee = await this.requireStaff(dto.assigneeId, 'catalog.write', 'ürün kartı oluşturma');
        const existingEd = (unit.variant.product.enrichmentData as Record<string, unknown> | null) ?? {};
        await tx.product.update({
          where: { id: unit.variant.productId },
          data: {
            needsEnrichment: true,
            enrichmentData: {
              ...existingEd,
              cardAssignedToId: assignee.id,
              cardAssignedToName: assignee.fullName,
              cardAssignedById: user.id,
              cardAssignedAt: new Date().toISOString(),
              cardAssignNote: dto.note?.trim() || null,
              cardBatchId: batch.id,
              cardBatchRef: batch.referenceNo,
            } as Prisma.InputJsonValue,
          },
        });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'EXTRA_CARD_ASSIGNED',
          batchId,
          targetUserId: assignee.id,
          note: dto.note?.trim() || `${unit.barcodeCode ?? unit.variant.sku} için ürün kartı görevi yönlendirildi`,
          data: { unitId, productId: unit.variant.productId, erpSerial: unit.erpSerial.trim() },
        });
        await this.audit.log(ctx, 'ASSIGN_EXTRA_CARD', 'Product', unit.variant.productId, undefined, { assigneeId: assignee.id, unitId }, tx);
        return { ok: true, action: dto.action, assigneeName: assignee.fullName };
      }

      if (dto.action === 'INCLUDE_IN_WAYBILL') {
        const cleanCode = normalizeBarcode(unit.barcodeCode ?? unit.originalBarcodeCode ?? unit.variant.sku);
        let resolvedVariantId = unit.variantId;
        let resolvedProductStatus: string = unit.variant.product.status;

        // Eğer +1 fazlalık okutulduğunda geçici "Kayıtsız Fazlalık Ürün" taslağı açıldıysa ve sonra gerçek kart oluşturulduysa onu bul & eşle
        if (
          unit.variant.product.status === 'DRAFT' ||
          /^(?:Kayıtsız Fazlalık Ürün|İkame Ürün)\b/i.test(unit.variant.product.name.trim())
        ) {
          const catalogCard = await this.findBestCatalogVariantByCode(tx, cleanCode);
          if (catalogCard && !/^(?:Kayıtsız Fazlalık Ürün|İkame Ürün)\b/i.test(catalogCard.product.name.trim())) {
            resolvedVariantId = catalogCard.variantId;
            resolvedProductStatus = catalogCard.product.status;
            // unit_identity_guard Unit.variantId değişimine izin vermediğinden geçici ürün kartı meta verisini gerçek kartla senkronla
            if (
              catalogCard.product.id !== unit.variant.productId &&
              typeof (tx as any).product?.update === 'function'
            ) {
              await tx.product.update({
                where: { id: unit.variant.productId },
                data: {
                  name: catalogCard.product.name,
                  ...(catalogCard.product.brandId ? { brandId: catalogCard.product.brandId } : {}),
                  ...(catalogCard.product.categoryId ? { categoryId: catalogCard.product.categoryId } : {}),
                  ...(catalogCard.product.model !== undefined ? { model: catalogCard.product.model } : {}),
                  ...(catalogCard.product.imageUrl !== undefined ? { imageUrl: catalogCard.product.imageUrl } : {}),
                  ...(catalogCard.product.description !== undefined ? { description: catalogCard.product.description } : {}),
                  needsEnrichment: false,
                },
              });
            }
          }
        }

        const existingItem = await tx.purchaseBatchItem.findUnique({
          where: {
            batchId_variantId_barcodeCode: {
              batchId,
              variantId: resolvedVariantId,
              barcodeCode: cleanCode,
            },
          },
        });
        const buildExtraNote = (prev?: string | null) => {
          const extraText = dto.note?.trim();
          const m = prev?.match(/\+(\d+)\s*Fazlalık/i);
          if (m) {
            const nextCount = Number(m[1]) + 1;
            return prev!.replace(/\+\d+\s*Fazlalık/i, `+${nextCount} Fazlalık`);
          }
          if (prev) return `${prev} · +1 Fazlalık${extraText ? ` (${extraText})` : ''}`;
          return extraText ? `+1 Fazlalık · ${extraText}` : '+1 Fazlalık (İrsaliyeye Eklendi)';
        };

        const priceDec = dto.costPrice !== undefined ? new Prisma.Decimal(dto.costPrice) : null;
        const item = existingItem
          ? await tx.purchaseBatchItem.update({
              where: { id: existingItem.id },
              data: {
                expectedQty: { increment: 1 },
                receivedQty: { increment: 1 },
                ...(priceDec !== null ? { expectedUnitPrice: priceDec } : {}),
                resolutionNote: buildExtraNote(existingItem.resolutionNote),
              },
            })
          : await tx.purchaseBatchItem.create({
              data: {
                batchId,
                variantId: resolvedVariantId,
                barcodeCode: cleanCode,
                codeType: detectBarcodeType(cleanCode),
                expectedQty: 1,
                receivedQty: 1,
                goodsReceivedQty: unit.goodsReceivedAt ? 1 : 0,
                resolutionStatus: 'COMPLETED',
                expectedUnitPrice: priceDec,
                needsProductCard: resolvedProductStatus === 'DRAFT',
                resolutionNote: buildExtraNote(null),
              },
            });
        if (existingItem && unit.goodsReceivedAt) {
          await tx.purchaseBatchItem.update({ where: { id: item.id }, data: { goodsReceivedQty: { increment: 1 } } });
        }
        await tx.unit.update({
          where: { id: unit.id },
          data: {
            purchaseBatchItemId: item.id,
            receiptKind: 'EXTRA',
            extraNote: dto.note?.trim() || '+1 Fazlalık olarak irsaliyeye dahil edildi',
          },
        });
        if (dto.waybillNo?.trim()) {
          await tx.purchaseBatch.update({ where: { id: batchId }, data: { waybillNo: dto.waybillNo.trim() } });
        }
        await this.event(tx, {
          actorId: user.id,
          eventType: 'EXTRA_INCLUDED_IN_WAYBILL',
          batchId,
          note: dto.note?.trim() || `+1 fazlalık (${cleanCode}) irsaliye/siparişe dahil edildi`,
          data: { unitId, itemId: item.id, waybillNo: dto.waybillNo?.trim() || batch.waybillNo },
        });
        return { ok: true, action: dto.action, itemId: item.id };
      }

      if (!dto.targetItemId) {
        throw new BadRequestException('Bağlanacak hedef parti kalemi seçilmelidir');
      }
      const targetItem = await tx.purchaseBatchItem.findFirst({
        where: { id: dto.targetItemId, batchId },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!targetItem) throw new NotFoundException('Hedef parti kalemi bulunamadı');
      const remaining = Math.max(0, targetItem.expectedQty - targetItem.receivedQty);
      if (remaining <= 0) {
        throw new BadRequestException(`${targetItem.variant.product.name} kaleminde açık/eksik adet kalmamış`);
      }

      if (dto.action === 'LINK_AS_ALTERNATE') {
        const scanned = normalizeBarcode(unit.originalBarcodeCode ?? unit.barcodeCode ?? '');
        if (scanned.length >= 2) {
          const codeType = detectBarcodeType(scanned);
          const exists = await tx.productBarcode.findFirst({
            where: { variantId: targetItem.variantId, codeType, code: scanned },
          });
          if (!exists) {
            await tx.productBarcode.create({
              data: {
                variantId: targetItem.variantId,
                codeType,
                code: scanned,
                isPrimary: false,
                verified: false,
                supplierChannel: batch.supplierChannel !== 'OTHER' ? batch.supplierChannel : null,
                supplierName: batch.supplierName ?? null,
                note: 'Satın alma tarafından +1 fazlalıktan bağlanan alternatif barkod',
              },
            });
          }
        }
        await tx.unit.update({
          where: { id: unit.id },
          data: {
            variantId: targetItem.variantId,
            purchaseBatchItemId: targetItem.id,
            receiptKind: 'PLANNED',
            extraNote: `Alternatif barkod olarak ${targetItem.variant.product.name} kalemine bağlandı`,
          },
        });
        const nextReceived = targetItem.receivedQty + 1;
        await tx.purchaseBatchItem.update({
          where: { id: targetItem.id },
          data: {
            receivedQty: { increment: 1 },
            ...(unit.goodsReceivedAt ? { goodsReceivedQty: { increment: 1 } } : {}),
            ...(targetItem.shortageQty > 0 ? { shortageQty: Math.max(0, targetItem.shortageQty - 1) } : {}),
            ...(nextReceived >= targetItem.expectedQty ? { resolutionStatus: 'COMPLETED' } : {}),
          },
        });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'PRE_ACCEPT_ALT_BARCODE',
          batchId,
          note: `Fazlalık (${scanned}) eksik kaleme (${targetItem.variant.product.name}) alternatif barkod olarak bağlandı`,
          data: { unitId, itemId: targetItem.id, scanned },
        });
        return { ok: true, action: dto.action };
      }

      // LINK_AS_SUBSTITUTE
      const origPrice = targetItem.expectedUnitPrice ? Number(targetItem.expectedUnitPrice) : null;
      const offeredPrice = dto.costPrice !== undefined ? dto.costPrice : null;
      const priceDiff = origPrice !== null && offeredPrice !== null ? Number((offeredPrice - origPrice).toFixed(2)) : null;
      const cleanCode = normalizeBarcode(unit.barcodeCode ?? unit.originalBarcodeCode ?? unit.variant.sku);

      const subItem = await tx.purchaseBatchItem.upsert({
        where: {
          batchId_variantId_barcodeCode: {
            batchId,
            variantId: unit.variantId,
            barcodeCode: cleanCode,
          },
        },
        update: {
          expectedQty: { increment: 1 },
          receivedQty: { increment: 1 },
          ...(unit.goodsReceivedAt ? { goodsReceivedQty: { increment: 1 } } : {}),
        },
        create: {
          batchId,
          variantId: unit.variantId,
          barcodeCode: cleanCode,
          codeType: detectBarcodeType(cleanCode),
          expectedQty: 1,
          receivedQty: 1,
          goodsReceivedQty: unit.goodsReceivedAt ? 1 : 0,
          resolutionStatus: 'COMPLETED',
          replacesItemId: targetItem.id,
          needsProductCard: unit.variant.product.status === 'DRAFT',
          expectedUnitPrice: offeredPrice !== null ? new Prisma.Decimal(offeredPrice) : null,
          resolutionNote: `İkame (${targetItem.variant.product.name} yerine)`,
        },
      });
      await tx.purchaseBatchItem.update({
        where: { id: targetItem.id },
        data: {
          shortageQty: Math.max(0, targetItem.shortageQty - 1),
          resolutionStatus: 'SUBSTITUTED',
          resolutionNote: dto.note?.trim() || `Yerine ikame bağlandı: ${unit.variant.product.name}`,
        },
      });
      await tx.unit.update({
        where: { id: unit.id },
        data: {
          purchaseBatchItemId: subItem.id,
          receiptKind: 'SUBSTITUTE',
          extraNote: `İkame (${targetItem.variant.product.name} yerine)`,
        },
      });
      await tx.batchSubstitution.create({
        data: {
          batchId,
          tripId: unit.preAcceptTripId,
          originalItemId: targetItem.id,
          offeredVariantId: unit.variantId,
          offeredBarcode: cleanCode,
          offeredName: unit.variant.product.name,
          originalPrice: origPrice !== null ? new Prisma.Decimal(origPrice) : null,
          offeredPrice: offeredPrice !== null ? new Prisma.Decimal(offeredPrice) : null,
          priceDiff: priceDiff !== null ? new Prisma.Decimal(priceDiff) : null,
          qty: 1,
          decision: 'ACCEPTED',
          note: dto.note?.trim() || 'Satın alma tarafından fazlalıktan ikame olarak bağlandı',
          decidedById: user.id,
        },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_ITEM_SUBSTITUTED',
        batchId,
        note: `${targetItem.variant.product.name} yerine ${unit.variant.product.name} ikame olarak bağlandı`,
        data: { unitId, originalItemId: targetItem.id, substituteItemId: subItem.id },
      });
      return { ok: true, action: dto.action };
    });
  }

  /** Satın alma sorumlusu, eksik kalan kalem için dış kabulcünün okutacağı ikame (muadil) ürünü önceden onaylar. */
  async approveBatchSubstitution(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    itemId: string,
    dto: ApproveBatchSubstitutionDto,
  ) {
    const cleanBarcode = normalizeBarcode(dto.offeredBarcode);
    if (cleanBarcode.length < 2) throw new BadRequestException('Geçerli bir ikame barkodu giriniz');
    const qty = dto.qty ?? 1;

    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const orig = await tx.purchaseBatchItem.findFirst({
        where: { id: itemId, batchId },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!orig) throw new NotFoundException('Alım kalemi bulunamadı');

      const maxSubstitutable = orig.expectedQty - orig.receivedQty;
      if (qty > maxSubstitutable) {
        throw new BadRequestException(`İkame edilebilir en fazla adet ${maxSubstitutable}`);
      }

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

      const offeredPriceNum = dto.offeredPrice ?? (orig.expectedUnitPrice ? Number(orig.expectedUnitPrice) : null);
      const offeredName = dto.offeredName?.trim() || resolvedVariant?.product.name || `Onaylı İkame · ${cleanBarcode}`;
      let targetVariantId = resolvedVariant?.id;
      let hadExistingCard = Boolean(resolvedVariant);
      if (!targetVariantId) {
        const ensured = await this.ensureDraftVariantForBarcode(tx, {
          barcode: cleanBarcode,
          name: offeredName,
          price: offeredPriceNum,
          isExtra: false,
        });
        targetVariantId = ensured.variantId;
        hadExistingCard = ensured.hadExistingCard;
      }

      const origPrice = orig.expectedUnitPrice ? Number(orig.expectedUnitPrice) : null;
      const priceDiff =
        origPrice !== null && offeredPriceNum !== null ? Number((offeredPriceNum - origPrice).toFixed(2)) : null;

      await tx.purchaseBatchItem.update({
        where: { id: orig.id },
        data: {
          expectedQty: Math.max(orig.receivedQty, orig.expectedQty - qty),
          shortageQty: Math.max(0, orig.shortageQty - qty),
          resolutionStatus: 'SUBSTITUTED',
          resolutionNote: dto.note?.trim() || `Satın alma ikame onayladı: ${offeredName} (${cleanBarcode})`,
        },
      });

      const subItem = await tx.purchaseBatchItem.upsert({
        where: {
          batchId_variantId_barcodeCode: {
            batchId,
            variantId: targetVariantId,
            barcodeCode: cleanBarcode,
          },
        },
        update: {
          expectedQty: { increment: qty },
        },
        create: {
          batchId,
          variantId: targetVariantId,
          barcodeCode: cleanBarcode,
          codeType: detectBarcodeType(cleanBarcode),
          expectedQty: qty,
          receivedQty: 0,
          resolutionStatus: 'OPEN',
          replacesItemId: orig.id,
          needsProductCard: !hadExistingCard,
          expectedUnitPrice: offeredPriceNum !== null ? new Prisma.Decimal(offeredPriceNum) : null,
          resolutionNote: `Onaylı İkame (${orig.variant.product.name} yerine)`,
        },
      });

      await tx.batchSubstitution.create({
        data: {
          batchId,
          originalItemId: orig.id,
          offeredVariantId: targetVariantId,
          offeredBarcode: cleanBarcode,
          offeredName,
          originalPrice: origPrice !== null ? new Prisma.Decimal(origPrice) : null,
          offeredPrice: offeredPriceNum !== null ? new Prisma.Decimal(offeredPriceNum) : null,
          priceDiff: priceDiff !== null ? new Prisma.Decimal(priceDiff) : null,
          qty,
          decision: 'ACCEPTED',
          note: dto.note?.trim() || 'Satın alma tarafından dış kabul sırasında onaylandı',
          decidedById: user.id,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_ITEM_SUBSTITUTED',
        batchId,
        note: `Satın alma ikame onayladı: ${orig.variant.product.name} → ${offeredName} (${cleanBarcode}) · ${qty} adet`,
        data: { originalItemId: orig.id, substituteItemId: subItem.id, offeredBarcode: cleanBarcode, qty },
      });
      await this.audit.log(ctx, 'APPROVE_BATCH_SUBSTITUTION', 'PurchaseBatchItem', orig.id, undefined, { offeredBarcode: cleanBarcode, qty }, tx);

      return { ok: true, substituteItem: subItem };
    });
  }

  /** Beklenenden fazla gelen (örn. 7/6) ürünün fazla adedini partideki eksik bir kaleme ikame olarak atar. */
  async assignOverageAsSubstitute(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    sourceItemId: string,
    dto: { targetItemId: string; qty?: number; note?: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const sourceItem = await tx.purchaseBatchItem.findFirst({
        where: { id: sourceItemId, batchId },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!sourceItem) throw new NotFoundException('Kaynak kalem bulunamadı');

      const overage = sourceItem.receivedQty - sourceItem.expectedQty;
      if (overage <= 0) {
        throw new BadRequestException('Bu kalemde ikame olarak atanabilecek fazla adet bulunmuyor');
      }

      const targetItem = await tx.purchaseBatchItem.findFirst({
        where: { id: dto.targetItemId, batchId, isCancelled: false },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      if (!targetItem) throw new NotFoundException('Hedef eksik kalem bulunamadı');
      if (targetItem.id === sourceItem.id) {
        throw new BadRequestException('Kaynak ve hedef kalem aynı olamaz');
      }

      const targetRemaining = Math.max(0, targetItem.expectedQty - targetItem.receivedQty);
      if (targetRemaining <= 0) {
        throw new BadRequestException('Seçilen hedef kalemin tamamı zaten teslim alınmış');
      }

      const qty = Math.min(dto.qty ?? 1, overage, targetRemaining);
      const unitsToMove = await tx.unit.findMany({
        where: { purchaseBatchItemId: sourceItem.id, status: { not: 'CANCELLED' } },
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        take: qty,
        select: { id: true },
      });
      if (unitsToMove.length < qty) {
        throw new BadRequestException('Taşınacak yeterli ERP seri birimi bulunamadı');
      }

      await tx.purchaseBatchItem.update({
        where: { id: sourceItem.id },
        data: { receivedQty: { decrement: qty } },
      });

      const origPrice = targetItem.expectedUnitPrice ? Number(targetItem.expectedUnitPrice) : null;
      const srcPrice = sourceItem.expectedUnitPrice ? Number(sourceItem.expectedUnitPrice) : null;
      const priceDiff =
        origPrice !== null && srcPrice !== null ? Number((srcPrice - origPrice).toFixed(2)) : null;

      await tx.purchaseBatchItem.update({
        where: { id: targetItem.id },
        data: {
          expectedQty: Math.max(targetItem.receivedQty, targetItem.expectedQty - qty),
          shortageQty: Math.max(0, targetItem.shortageQty - qty),
          resolutionStatus: 'SUBSTITUTED',
          resolutionNote:
            dto.note?.trim() ||
            `Fazla gelen ürün ikame olarak atandı: ${sourceItem.variant.product.name} (${sourceItem.barcodeCode})`,
        },
      });

      const subBarcode = `${sourceItem.barcodeCode}-SUB`;
      const subItem = await tx.purchaseBatchItem.upsert({
        where: {
          batchId_variantId_barcodeCode: {
            batchId,
            variantId: sourceItem.variantId,
            barcodeCode: subBarcode,
          },
        },
        update: {
          expectedQty: { increment: qty },
          receivedQty: { increment: qty },
          resolutionStatus: 'COMPLETED',
        },
        create: {
          batchId,
          variantId: sourceItem.variantId,
          barcodeCode: subBarcode,
          codeType: sourceItem.codeType,
          expectedQty: qty,
          receivedQty: qty,
          resolutionStatus: 'COMPLETED',
          replacesItemId: targetItem.id,
          needsProductCard: sourceItem.needsProductCard,
          expectedUnitPrice: sourceItem.expectedUnitPrice,
          resolutionNote: `Onaylı İkame (${targetItem.variant.product.name} yerine fazladan gelen)`,
        },
      });

      await tx.unit.updateMany({
        where: { id: { in: unitsToMove.map((u) => u.id) } },
        data: {
          purchaseBatchItemId: subItem.id,
          receiptKind: 'SUBSTITUTE',
          extraNote: `İkame (${targetItem.variant.product.name} yerine fazladan gelen)`,
        },
      });

      await tx.batchSubstitution.create({
        data: {
          batchId,
          originalItemId: targetItem.id,
          offeredVariantId: sourceItem.variantId,
          offeredBarcode: sourceItem.barcodeCode,
          offeredName: sourceItem.variant.product.name,
          originalPrice: origPrice !== null ? new Prisma.Decimal(origPrice) : null,
          offeredPrice: srcPrice !== null ? new Prisma.Decimal(srcPrice) : null,
          priceDiff: priceDiff !== null ? new Prisma.Decimal(priceDiff) : null,
          qty,
          decision: 'ACCEPTED',
          note: dto.note?.trim() || 'Fazla gelen ürün satın alma tarafından ikame olarak atandı',
          decidedById: user.id,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'TRIP_ITEM_SUBSTITUTED',
        batchId,
        note: `Fazla gelen ürün ikame atandı: ${targetItem.variant.product.name} → ${sourceItem.variant.product.name} (${sourceItem.barcodeCode}) · ${qty} adet`,
        data: {
          originalItemId: targetItem.id,
          substituteItemId: subItem.id,
          sourceItemId: sourceItem.id,
          offeredBarcode: sourceItem.barcodeCode,
          qty,
        },
      });
      await this.audit.log(
        ctx,
        'ASSIGN_OVERAGE_SUBSTITUTE',
        'PurchaseBatchItem',
        targetItem.id,
        undefined,
        { sourceItemId: sourceItem.id, qty },
        tx,
      );

      return { ok: true, substituteItem: subItem };
    });
  }

  /** Satın alma sorumlusu, açık kalemin varyantına alternatif barkod ekler (dış kabulcünün sonraki okutmasında eşleşir). */
  async bindBatchItemBarcode(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    itemId: string,
    dto: BindBatchItemBarcodeDto,
  ) {
    const clean = normalizeBarcode(dto.barcode);
    if (clean.length < 2) throw new BadRequestException('Geçerli bir barkod giriniz');
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const item = await tx.purchaseBatchItem.findFirst({
        where: { id: itemId, batchId },
        include: { batch: true, variant: { include: { product: { select: { name: true } } } } },
      });
      if (!item) throw new NotFoundException('Alım kalemi bulunamadı');
      const codeType = detectBarcodeType(clean);
      const exists = await tx.productBarcode.findFirst({
        where: { variantId: item.variantId, codeType, code: clean },
      });
      if (!exists) {
        await tx.productBarcode.create({
          data: {
            variantId: item.variantId,
            codeType,
            code: clean,
            isPrimary: false,
            verified: false,
            supplierChannel: item.batch.supplierChannel !== 'OTHER' ? item.batch.supplierChannel : null,
            supplierName: item.batch.supplierName ?? null,
            note: dto.note?.trim() || 'Satın alma tarafından tanımlanan alternatif barkod',
          },
        });
      }
      await this.event(tx, {
        actorId: user.id,
        eventType: 'PRE_ACCEPT_ALT_BARCODE',
        batchId,
        note: `${item.variant.product.name} için alternatif barkod eklendi: ${clean}`,
        data: { itemId, barcode: clean },
      });
      await this.audit.log(ctx, 'BIND_BATCH_ITEM_BARCODE', 'PurchaseBatchItem', itemId, undefined, { barcode: clean }, tx);
      return { ok: true, barcode: clean };
    });
  }

  /**
   * Satın alma personelinin "Kenara Ayrılanlar" listesindeki bir ürünü fazlalık olarak değil,
   * normal sipariş kalemi olarak siparişe manuel eklemesini sağlar.
   */
  async addManualBatchItem(
    user: AuthUser,
    ctx: AuditContext,
    batchId: string,
    dto: AddManualBatchItemDto,
  ) {
    const canAssign = user.permissions.includes('batch.assign') || user.permissions.includes('user.manage');
    if (!canAssign) {
      throw new ForbiddenException('Siparişe manuel ürün eklemek için satın alma yetkisi gerekir');
    }

    const clean = normalizeBarcode(dto.barcode);
    if (!clean || clean.length < 2) {
      throw new BadRequestException('Geçerli bir barkod girilmelidir.');
    }
    const qty = Math.max(1, Math.floor(dto.qty ?? 1));

    return this.prisma.$transaction(async (tx) => {
      await this.lockBatch(tx, batchId);
      const batch = await tx.purchaseBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException('Alım partisi bulunamadı');
      if (batch.status === 'CANCELLED') {
        throw new BadRequestException('İptal edilmiş siparişe ürün eklenemez.');
      }

      const ensured = await this.ensureDraftVariantForBarcode(tx, {
        barcode: clean,
        price: dto.costPrice ?? null,
        isExtra: false,
      });

      const activeTrip = dto.tripId
        ? await tx.preAcceptTrip.findFirst({ where: { id: dto.tripId, batchId } })
        : await tx.preAcceptTrip.findFirst({
            where: { batchId, status: { not: 'CANCELLED' } },
            orderBy: { assignedAt: 'desc' },
          });

      const existingItem = await tx.purchaseBatchItem.findFirst({
        where: {
          batchId,
          variantId: ensured.variantId,
          isCancelled: false,
          replacesItemId: null,
        },
        orderBy: { id: 'asc' },
      });

      const manualNote = dto.note?.trim()
        ? `[MANUEL_EKLENDI] ${dto.note.trim()}`
        : '[MANUEL_EKLENDI]';
      const receivedIncrement = activeTrip ? qty : 0;
      let batchItemId: string;
      let mode: 'INCREMENTED' | 'CREATED';
      if (existingItem) {
        const updated = await tx.purchaseBatchItem.update({
          where: { id: existingItem.id },
          data: {
            expectedQty: { increment: qty },
            ...(receivedIncrement > 0 ? { receivedQty: { increment: receivedIncrement } } : {}),
            resolutionStatus: receivedIncrement >= qty ? 'COMPLETED' : 'OPEN',
            ...(dto.costPrice != null ? { expectedUnitPrice: dto.costPrice } : {}),
            resolutionNote: existingItem.resolutionNote?.includes('[MANUEL_EKLENDI]')
              ? (dto.note?.trim() ? manualNote : existingItem.resolutionNote)
              : manualNote,
          },
        });
        batchItemId = updated.id;
        mode = 'INCREMENTED';
      } else {
        const created = await tx.purchaseBatchItem.create({
          data: {
            batchId,
            variantId: ensured.variantId,
            barcodeCode: clean,
            codeType: detectBarcodeType(clean),
            expectedQty: qty,
            receivedQty: receivedIncrement,
            expectedUnitPrice: dto.costPrice ?? null,
            needsProductCard: !ensured.hadExistingCard,
            resolutionStatus: receivedIncrement >= qty ? 'COMPLETED' : 'OPEN',
            resolutionNote: manualNote,
          },
        });
        batchItemId = created.id;
        mode = 'CREATED';
      }

      let createdUnits: Array<{ id: string; erpSerial: string }> = [];
      if (activeTrip) {
        const transit = await this.ensureTransitLocation(tx);
        const now = new Date();
        const manualExtraNote = manualNote;

        createdUnits = await tx.unit.createManyAndReturn({
          data: Array.from({ length: qty }, () => ({
            variantId: ensured.variantId,
            purchaseBatchId: batchId,
            purchaseBatchItemId: batchItemId,
            originalBarcodeCode: clean,
            barcodeCode: clean,
            receiptKind: 'PLANNED' as const,
            extraNote: manualExtraNote,
            status: 'PRE_ACCEPTED' as const,
            locationId: transit.id,
            preAcceptedAt: now,
            preAcceptedById: user.id,
            preAcceptTripId: activeTrip.id,
          })),
          select: { id: true, erpSerial: true },
        });

        await tx.stockMovement.createMany({
          data: createdUnits.map((u) => ({
            unitId: u.id,
            type: 'RECEIPT' as const,
            toLocationId: transit.id,
            userId: user.id,
            refType: 'PRE_ACCEPT_TRIP',
            refId: activeTrip.id,
            note: `Satın alma manuel ekleme (${batch.referenceNo})`,
          })),
        });
      }

      await this.event(tx, {
        actorId: user.id,
        eventType: 'BATCH_MANUAL_ITEM_ADDED',
        batchId,
        tripId: activeTrip?.id,
        note: dto.note?.trim() || `${ensured.productName} (+${qty} adet) siparişe manuel eklendi`,
        data: {
          batchItemId,
          variantId: ensured.variantId,
          barcode: clean,
          qty,
          mode,
          costPrice: dto.costPrice ?? null,
          erpSerials: createdUnits.map((u) => u.erpSerial.trim()),
        },
      });
      await this.audit.log(
        ctx,
        'BATCH_MANUAL_ITEM_ADDED',
        'PurchaseBatchItem',
        batchItemId,
        undefined,
        {
          batchId,
          barcode: clean,
          qty,
          mode,
          erpSerials: createdUnits.map((u) => u.erpSerial.trim()),
        },
        tx,
      );

      return {
        ok: true,
        batchItemId,
        variantId: ensured.variantId,
        productId: ensured.productId,
        productName: ensured.productName,
        barcode: clean,
        addedQty: qty,
        mode,
        createdUnits: createdUnits.map((u) => ({ id: u.id, erpSerial: u.erpSerial.trim() })),
      };
    });
  }
}
