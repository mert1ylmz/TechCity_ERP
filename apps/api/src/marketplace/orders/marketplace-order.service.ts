import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { marketplaceSellableGrades } from '../core/grade-policy';
import {
  LocationType,
  MarketplaceOrderStatus,
  MarketplacePackageStatus,
  MovementType,
  Prisma,
  QcGrade,
  UnitStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceEventsService } from '../events/marketplace-events.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';

@Injectable()
export class MarketplaceOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly audit: AuditService,
    @Optional() private readonly events?: MarketplaceEventsService,
  ) {}

  async listOrders(filter?: { accountId?: string; status?: MarketplaceOrderStatus; limit?: number }) {
    const take = Math.min(Math.max(filter?.limit ?? 50, 1), 200);
    return this.prisma.marketplaceOrder.findMany({
      where: {
        accountId: filter?.accountId,
        status: filter?.status,
      },
      orderBy: [{ orderedAt: 'desc' }, { createdAt: 'desc' }],
      take,
      include: {
        account: { select: { id: true, channel: true, storeName: true } },
        packages: true,
        items: {
          include: {
            listing: { select: { id: true, allowedGrades: true, equivalenceGroupId: true } },
            variant: {
              select: {
                id: true,
                sku: true,
                name: true,
                product: { select: { id: true, name: true, imageUrl: true } },
              },
            },
            allocations: {
              where: { releasedAt: null },
              include: {
                unit: { select: { id: true, erpSerial: true, qcGrade: true, status: true } },
              },
            },
          },
        },
      },
    });
  }

  async syncOrdersFromAccount(accountId: string, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchOrders) {
      throw new BadRequestException(`${account.channel} adapter'ı sipariş çekmeyi desteklemiyor.`);
    }

    const remote = await adapter.fetchOrders(account.id, { page: 0, size: 50 });
    let createdCount = 0;
    let allocatedCount = 0;

    for (const o of remote.orders) {
      if (!o.externalOrderId) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { accountId_externalOrderId: { accountId: account.id, externalOrderId: o.externalOrderId } },
      });
      if (existing) {
        continue;
      }

      const order = await this.prisma.marketplaceOrder.create({
        data: {
          accountId: account.id,
          externalOrderId: o.externalOrderId,
          externalOrderNumber: o.externalOrderNumber ?? o.externalOrderId,
          status: MarketplaceOrderStatus.NEW,
          totalAmount: o.totalAmount ?? null,
          orderedAt: o.orderedAt ?? new Date(),
          cargoDeadlineAt: o.cargoDeadlineAt ?? null,
          rawPayloadJson: (o.raw as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        },
      });
      createdCount += 1;

      const pkg = await this.prisma.marketplacePackage.create({
        data: {
          orderId: order.id,
          externalPackageId: o.externalPackageId || `${o.externalOrderId}-PKG-1`,
          status: MarketplacePackageStatus.CREATED,
          cargoDeadlineAt: o.cargoDeadlineAt ?? null,
        },
      });

      for (const line of o.items) {
        const codes = [line.stockCode, line.barcode].filter((c): c is string => Boolean(c?.trim()));
        const listing =
          codes.length > 0
            ? await this.prisma.marketplaceListing.findFirst({
                where: {
                  accountId: account.id,
                  OR: [{ externalSku: { in: codes } }, { externalBarcode: { in: codes } }],
                },
              })
            : null;

        let variantId = listing?.variantId ?? null;
        if (!variantId && codes.length > 0) {
          const foundVar = await this.prisma.variant.findFirst({
            where: {
              OR: [
                { sku: { in: codes } },
                { barcodes: { some: { code: { in: codes } } } },
              ],
            },
            select: { id: true },
          });
          variantId = foundVar?.id ?? null;
        }

        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: order.id,
            packageId: pkg.id,
            listingId: listing?.id ?? null,
            variantId,
            externalLineId: line.externalLineId ?? null,
            externalSku: line.stockCode ?? null,
            externalBarcode: line.barcode ?? null,
            productName: line.productName ?? null,
            quantity: Math.max(1, line.quantity),
            unitPrice: line.unitPrice ?? null,
          },
        });
      }

      const allocRes = await this.allocateUnitsForOrder(order.id, auditCtx);
      if (allocRes.status === MarketplaceOrderStatus.RESERVED) {
        allocatedCount += 1;
      }

      const firstItem = o.items[0];
      this.events?.emit({
        type: 'ORDER_CREATED',
        channel: account.channel,
        accountId: account.id,
        storeName: account.storeName,
        orderId: order.id,
        title: `Yeni Sipariş (${account.channel})`,
        message: `${order.externalOrderNumber || order.externalOrderId} · ${firstItem?.productName || firstItem?.stockCode || 'Ürün'} (${o.items.reduce((s, x) => s + Math.max(1, x.quantity), 0)} adet satıldı)`,
      });
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_ORDERS_SYNC', 'MarketplaceAccount', account.id, undefined, {
      fetched: remote.orders.length,
      createdCount,
      allocatedCount,
    });

    return { fetched: remote.orders.length, createdCount, allocatedCount };
  }

  /**
   * PostgreSQL FOR UPDATE SKIP LOCKED ile atomik Unit rezervasyonu yapar ve diğer kanallara stok düşümü tetikler.
   */
  async allocateUnitsForOrder(orderId: string, auditCtx: AuditContext) {
    const order = await this.prisma.marketplaceOrder.findUnique({
      where: { id: orderId },
      include: {
        account: true,
        items: {
          include: {
            listing: {
              include: { equivalenceGroup: true },
            },
            allocations: { where: { releasedAt: null } },
          },
        },
      },
    });
    if (!order) {
      throw new NotFoundException(`Sipariş bulunamadı: ${orderId}`);
    }

    let shortage = false;
    let awaitingQc = false;
    const affectedTargets: Array<{ variantId?: string | null; equivalenceGroupId?: string | null }> = [];

    await this.prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        const needed = Math.max(0, item.quantity - item.cancelledQty - item.allocations.length);
        if (needed === 0) continue;

        const allowedGrades: QcGrade[] = marketplaceSellableGrades(
          item.listing?.allowedGrades && item.listing.allowedGrades.length > 0
            ? item.listing.allowedGrades
            : (order.account.defaultAllowedGrades as QcGrade[]),
        );
        const gradeStrings = allowedGrades.length > 0 ? allowedGrades : ['A', 'B'];

        const eqGroupId = item.listing?.equivalenceGroupId ?? null;
        const variantId = item.variantId ?? item.listing?.variantId ?? null;
        if (!eqGroupId && !variantId) {
          shortage = true;
          continue;
        }

        const strategy = item.listing?.equivalenceGroup?.allocationStrategy ?? 'FIFO';
        const lockedUnits = eqGroupId
          ? await tx.$queryRaw<Array<{ id: string }>>(
              strategy === 'PRIORITY_THEN_FIFO'
                ? Prisma.sql`
                    SELECT u.id
                    FROM "Unit" u
                    INNER JOIN "Variant" v ON v.id = u."variantId"
                    INNER JOIN "Location" l ON l.id = u."locationId"
                    WHERE v."equivalenceGroupId" = ${eqGroupId}
                      AND u.status = 'SELLABLE'::"UnitStatus"
                      AND l.type = 'SELLABLE_SHELF'::"LocationType"
                      AND u."qcGrade"::text = ANY(${gradeStrings}::text[])
                    ORDER BY v."equivalencePriority" ASC, u."createdAt" ASC
                    LIMIT ${needed}
                    FOR UPDATE OF u SKIP LOCKED
                  `
                : Prisma.sql`
                    SELECT u.id
                    FROM "Unit" u
                    INNER JOIN "Variant" v ON v.id = u."variantId"
                    INNER JOIN "Location" l ON l.id = u."locationId"
                    WHERE v."equivalenceGroupId" = ${eqGroupId}
                      AND u.status = 'SELLABLE'::"UnitStatus"
                      AND l.type = 'SELLABLE_SHELF'::"LocationType"
                      AND u."qcGrade"::text = ANY(${gradeStrings}::text[])
                    ORDER BY u."createdAt" ASC
                    LIMIT ${needed}
                    FOR UPDATE OF u SKIP LOCKED
                  `,
            )
          : await tx.$queryRaw<Array<{ id: string }>>(
              Prisma.sql`
                SELECT u.id
                FROM "Unit" u
                INNER JOIN "Location" l ON l.id = u."locationId"
                WHERE u."variantId" = ${variantId}
                  AND u.status = 'SELLABLE'::"UnitStatus"
                  AND l.type = 'SELLABLE_SHELF'::"LocationType"
                  AND u."qcGrade"::text = ANY(${gradeStrings}::text[])
                ORDER BY u."createdAt" ASC
                LIMIT ${needed}
                FOR UPDATE OF u SKIP LOCKED
              `,
            );

        if (lockedUnits.length > 0) {
          const unitIds = lockedUnits.map((u) => u.id);
          await tx.unit.updateMany({
            where: { id: { in: unitIds } },
            data: { status: UnitStatus.RESERVED },
          });
          await tx.orderUnitAllocation.createMany({
            data: unitIds.map((unitId) => ({
              orderItemId: item.id,
              unitId,
            })),
          });
          affectedTargets.push({ variantId, equivalenceGroupId: eqGroupId });
        }

        let remainingNeeded = needed - lockedUnits.length;
        if (remainingNeeded > 0) {
          const dummyVariants = eqGroupId
            ? await tx.$queryRaw<Array<{ id: string; dummyStockBalance: number }>>(
                Prisma.sql`
                  SELECT id, "dummyStockBalance"
                  FROM "Variant"
                  WHERE "equivalenceGroupId" = ${eqGroupId}
                    AND "dummyStockBalance" < 0
                  ORDER BY "dummyStockBalance" ASC
                  FOR UPDATE
                `,
              )
            : variantId
              ? await tx.$queryRaw<Array<{ id: string; dummyStockBalance: number }>>(
                  Prisma.sql`
                    SELECT id, "dummyStockBalance"
                    FROM "Variant"
                    WHERE id = ${variantId}
                      AND "dummyStockBalance" < 0
                    FOR UPDATE
                  `,
                )
              : [];

          for (const dv of dummyVariants) {
            if (remainingNeeded <= 0) break;
            const availableDummy = Math.abs(dv.dummyStockBalance);
            const take = Math.min(remainingNeeded, availableDummy);
            if (take <= 0) continue;

            await tx.variant.update({
              where: { id: dv.id },
              data: { dummyStockBalance: { increment: take } },
            });

            // Kalite derecesi olmayan (kk bekleyen) cihazları öncelikli KK kuyruğuna al
            const ungradedUnits = await tx.unit.findMany({
              where: {
                variantId: dv.id,
                qcGrade: null,
                isPriorityQc: false,
                status: { in: [UnitStatus.STAGING, UnitStatus.QC_PENDING, UnitStatus.QC_IN_PROGRESS, UnitStatus.SELLABLE] },
              },
              orderBy: { createdAt: 'asc' },
              take,
              select: { id: true },
            });

            if (ungradedUnits.length > 0) {
              await tx.unit.updateMany({
                where: { id: { in: ungradedUnits.map((u) => u.id) } },
                data: {
                  isPriorityQc: true,
                  priorityOrderId: order.id,
                },
              });
            }

            remainingNeeded -= take;
            awaitingQc = true;
            affectedTargets.push({ variantId: dv.id, equivalenceGroupId: eqGroupId });
          }
        }

        if (remainingNeeded > 0) {
          shortage = true;
        }
      }

      await tx.marketplaceOrder.update({
        where: { id: order.id },
        data: {
          status: shortage
            ? MarketplaceOrderStatus.STOCK_SHORTAGE
            : awaitingQc
              ? MarketplaceOrderStatus.NEW
              : MarketplaceOrderStatus.RESERVED,
          awaitingQcAllocation: !shortage && awaitingQc,
        },
      });
    });

    for (const target of affectedTargets) {
      await this.stockSvc.syncAffectedListings(target.variantId, target.equivalenceGroupId, auditCtx);
    }

    return {
      orderId: order.id,
      status: shortage
        ? MarketplaceOrderStatus.STOCK_SHORTAGE
        : awaitingQc
          ? MarketplaceOrderStatus.NEW
          : MarketplaceOrderStatus.RESERVED,
      awaitingQcAllocation: !shortage && awaitingQc,
    };
  }

  /**
   * Toplama (PICKED): Okutulan erpSerial bu siparişte rezerve ise PICKED yapar.
   * Rafta bulunan başka bir uyumlu SELLABLE cihaz okutulursa atomik Picker Swap uygular.
   */
  async pickUnit(orderId: string, erpSerial: string, auditCtx: AuditContext) {
    const cleanSerial = erpSerial.trim();
    if (!cleanSerial) {
      throw new BadRequestException('ERP seri numarası boş olamaz.');
    }

    const order = await this.prisma.marketplaceOrder.findUnique({
      where: { id: orderId },
      include: {
        account: true,
        items: {
          include: {
            listing: true,
            allocations: {
              where: { releasedAt: null },
              include: { unit: true },
            },
          },
        },
      },
    });
    if (!order) {
      throw new NotFoundException(`Sipariş bulunamadı: ${orderId}`);
    }

    const scannedUnit = await this.prisma.unit.findUnique({
      where: { erpSerial: cleanSerial },
      include: { variant: true, location: true },
    });
    if (!scannedUnit) {
      throw new NotFoundException(`ERP seri numarası bulunamadı: ${cleanSerial}`);
    }

    // 1) Doğrudan bu siparişin tahsis edilmiş kalemlerinden biri mi?
    for (const item of order.items) {
      const matchAlloc = item.allocations.find((a) => a.unitId === scannedUnit.id && !a.pickedAt);
      if (matchAlloc) {
        const allowedGrades = marketplaceSellableGrades(
          item.listing?.allowedGrades && item.listing.allowedGrades.length > 0
            ? item.listing.allowedGrades
            : (order.account.defaultAllowedGrades as QcGrade[]),
        );
        if (scannedUnit.qcGrade && !allowedGrades.includes(scannedUnit.qcGrade)) {
          throw new BadRequestException(
            `Kalite kontrol engeli: ${cleanSerial} (${scannedUnit.qcGrade}) bu listelemenin izin verdiği derecelerde (${allowedGrades.join(', ')}) değil.`,
          );
        }

        await this.prisma.$transaction([
          this.prisma.orderUnitAllocation.update({
            where: { id: matchAlloc.id },
            data: { pickedAt: new Date() },
          }),
          this.prisma.unit.update({
            where: { id: scannedUnit.id },
            data: { status: UnitStatus.PICKED },
          }),
          this.prisma.marketplaceOrder.update({
            where: { id: order.id },
            data: { status: MarketplaceOrderStatus.PICKING },
          }),
        ]);
        return { mode: 'DIRECT_PICK', erpSerial: cleanSerial, unitId: scannedUnit.id };
      }
    }

    // 2) Picker Swap: Okutulan cihaz başka uygun bir SELLABLE cihaz mı?
    if (
      scannedUnit.status !== UnitStatus.SELLABLE ||
      scannedUnit.location?.type !== LocationType.SELLABLE_SHELF
    ) {
      throw new BadRequestException(
        `Cihaz (${cleanSerial}) bu siparişe tahsisli değil ve satılabilir rafta (SELLABLE) bulunmuyor (durum: ${scannedUnit.status}).`,
      );
    }

    const candidateItem = order.items.find((item) => {
      const unpickedAlloc = item.allocations.find((a) => !a.pickedAt);
      if (!unpickedAlloc) return false;
      const eqMatch =
        item.listing?.equivalenceGroupId &&
        scannedUnit.variant.equivalenceGroupId === item.listing.equivalenceGroupId;
      const varMatch =
        (item.variantId || item.listing?.variantId) === scannedUnit.variantId;
      return Boolean(eqMatch || varMatch);
    });

    if (!candidateItem) {
      throw new BadRequestException(
        `Yanlış ürün: ${cleanSerial} (${scannedUnit.variant.sku}) bu siparişte beklenen hiçbir kalemle eşleşmiyor.`,
      );
    }

    const allowedGrades = marketplaceSellableGrades(
      candidateItem.listing?.allowedGrades && candidateItem.listing.allowedGrades.length > 0
        ? candidateItem.listing.allowedGrades
        : (order.account.defaultAllowedGrades as QcGrade[]),
    );
    if (!scannedUnit.qcGrade || !allowedGrades.includes(scannedUnit.qcGrade)) {
      throw new BadRequestException(
        `Kalite kontrol engeli: ${cleanSerial} (${scannedUnit.qcGrade ?? 'Yok'}) izin verilen derecelerde (${allowedGrades.join(', ')}) değil.`,
      );
    }

    const allocToSwap = candidateItem.allocations.find((a) => !a.pickedAt)!;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.orderUnitAllocation.update({
        where: { id: allocToSwap.id },
        data: { releasedAt: now },
      });
      await tx.unit.update({
        where: { id: allocToSwap.unitId },
        data: { status: UnitStatus.STAGING },
      });
      await tx.unit.update({
        where: { id: scannedUnit.id },
        data: { status: UnitStatus.PICKED },
      });
      await tx.orderUnitAllocation.create({
        data: {
          orderItemId: candidateItem.id,
          unitId: scannedUnit.id,
          pickedAt: now,
        },
      });
      await tx.marketplaceOrder.update({
        where: { id: order.id },
        data: { status: MarketplaceOrderStatus.PICKING },
      });
      await this.audit.log(
        auditCtx,
        'MARKETPLACE_PICKER_SWAP',
        'MarketplaceOrder',
        order.id,
        { previousUnitId: allocToSwap.unitId, previousSerial: allocToSwap.unit.erpSerial },
        { newUnitId: scannedUnit.id, newSerial: scannedUnit.erpSerial },
        tx,
      );
    });

    return {
      mode: 'PICKER_SWAP',
      swappedFromSerial: allocToSwap.unit.erpSerial,
      erpSerial: cleanSerial,
      unitId: scannedUnit.id,
    };
  }

  /**
   * %100 PICKED kapısı: Paketteki tüm kalemlerin seri doğrulaması tamamlanmadan paketleme yapılamaz.
   */
  async packPackage(packageId: string, auditCtx: AuditContext) {
    const pkg = await this.prisma.marketplacePackage.findUnique({
      where: { id: packageId },
      include: {
        order: true,
        items: {
          include: {
            allocations: { where: { releasedAt: null } },
          },
        },
      },
    });
    if (!pkg) {
      throw new NotFoundException(`Paket bulunamadı: ${packageId}`);
    }

    const activeAllocs = pkg.items.flatMap((i) => i.allocations);
    const requiredQty = pkg.items.reduce((acc, i) => acc + Math.max(0, i.quantity - i.cancelledQty), 0);
    if (requiredQty === 0 || activeAllocs.length < requiredQty) {
      throw new BadRequestException('Paketteki tüm adetler için aktif Unit tahsisi bulunmuyor.');
    }
    const unpicked = activeAllocs.filter((a) => !a.pickedAt);
    if (unpicked.length > 0) {
      throw new BadRequestException(
        `Paketleme engeli: ${unpicked.length} adet cihazın ERP seri okutması (PICKED) henüz tamamlanmadı.`,
      );
    }

    const now = new Date();
    const unitIds = activeAllocs.map((a) => a.unitId);

    await this.prisma.$transaction(async (tx) => {
      await tx.unit.updateMany({
        where: { id: { in: unitIds } },
        data: { status: UnitStatus.PACKED },
      });
      await tx.orderUnitAllocation.updateMany({
        where: { id: { in: activeAllocs.map((a) => a.id) } },
        data: { packedAt: now },
      });
      await tx.marketplacePackage.update({
        where: { id: pkg.id },
        data: { status: MarketplacePackageStatus.PACKED, packedAt: now },
      });
      const remainingUnpacked = await tx.marketplacePackage.count({
        where: {
          orderId: pkg.orderId,
          status: { notIn: [MarketplacePackageStatus.PACKED, MarketplacePackageStatus.SHIPPED, MarketplacePackageStatus.CANCELLED] },
        },
      });
      if (remainingUnpacked === 0) {
        await tx.marketplaceOrder.update({
          where: { id: pkg.orderId },
          data: { status: MarketplaceOrderStatus.PACKED },
        });
      }
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_PACKAGE_PACKED', 'MarketplacePackage', pkg.id, undefined, {
      unitCount: unitIds.length,
    });

    return { packageId: pkg.id, status: MarketplacePackageStatus.PACKED, unitCount: unitIds.length };
  }

  async shipPackage(
    packageId: string,
    dto: { carrierCode?: string; trackingNumber?: string },
    auditCtx: AuditContext,
  ) {
    const pkg = await this.prisma.marketplacePackage.findUnique({
      where: { id: packageId },
      include: {
        items: {
          include: {
            allocations: {
              where: { releasedAt: null },
              include: { unit: { select: { id: true, locationId: true } } },
            },
          },
        },
      },
    });
    if (!pkg) {
      throw new NotFoundException(`Paket bulunamadı: ${packageId}`);
    }
    if (pkg.status !== MarketplacePackageStatus.PACKED) {
      throw new BadRequestException('Kargolama için paketin önce PACKED durumuna geçmesi gerekir.');
    }

    const now = new Date();
    const allocs = pkg.items.flatMap((i) => i.allocations);

    await this.prisma.$transaction(async (tx) => {
      await tx.unit.updateMany({
        where: { id: { in: allocs.map((a) => a.unitId) } },
        data: { status: UnitStatus.SOLD, locationId: null },
      });
      await tx.orderUnitAllocation.updateMany({
        where: { id: { in: allocs.map((a) => a.id) } },
        data: { shippedAt: now },
      });
      for (const alloc of allocs) {
        await tx.stockMovement.create({
          data: {
            unitId: alloc.unitId,
            type: MovementType.SALE_OUT,
            fromLocationId: alloc.unit.locationId,
            userId: auditCtx.userId ?? null,
            refType: 'MARKETPLACE_PACKAGE',
            refId: pkg.id,
            note: dto.trackingNumber ? `Takip No: ${dto.trackingNumber}` : 'Pazaryeri sevkiyatı',
          },
        });
      }
      await tx.marketplacePackage.update({
        where: { id: pkg.id },
        data: {
          status: MarketplacePackageStatus.SHIPPED,
          carrierCode: dto.carrierCode?.trim() || pkg.carrierCode,
          trackingNumber: dto.trackingNumber?.trim() || pkg.trackingNumber,
          shippedAt: now,
        },
      });
      await tx.marketplaceShipment.upsert({
        where: { packageId: pkg.id },
        update: {
          carrierCode: dto.carrierCode?.trim() || pkg.carrierCode,
          trackingNumber: dto.trackingNumber?.trim() || pkg.trackingNumber,
          status: 'SHIPPED',
        },
        create: {
          packageId: pkg.id,
          orderId: pkg.orderId,
          carrierCode: dto.carrierCode?.trim() || pkg.carrierCode,
          trackingNumber: dto.trackingNumber?.trim() || pkg.trackingNumber,
          status: 'SHIPPED',
        },
      });
      await tx.marketplaceOrder.update({
        where: { id: pkg.orderId },
        data: { status: MarketplaceOrderStatus.SHIPPED },
      });
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_PACKAGE_SHIPPED', 'MarketplacePackage', pkg.id, undefined, dto);
    return { packageId: pkg.id, status: MarketplacePackageStatus.SHIPPED };
  }

  /**
   * İptal / Kısmi İptal: Zombi rezervasyonları çözer ve stoğu tekrar satışa/kanallara açar.
   */
  async cancelOrder(orderId: string, auditCtx: AuditContext, itemId?: string) {
    const order = await this.prisma.marketplaceOrder.findUnique({
      where: { id: orderId },
      include: {
        account: true,
        items: {
          include: {
            listing: true,
            allocations: { where: { releasedAt: null } },
          },
        },
      },
    });
    if (!order) {
      throw new NotFoundException(`Sipariş bulunamadı: ${orderId}`);
    }

    const targetItems = itemId ? order.items.filter((i) => i.id === itemId) : order.items;
    if (targetItems.length === 0) {
      throw new NotFoundException('İptal edilecek sipariş kalemi bulunamadı.');
    }

    const now = new Date();
    const affectedTargets: Array<{ variantId?: string | null; equivalenceGroupId?: string | null }> = [];

    await this.prisma.$transaction(async (tx) => {
      for (const item of targetItems) {
        if (item.allocations.length > 0) {
          await tx.orderUnitAllocation.updateMany({
            where: { id: { in: item.allocations.map((a) => a.id) } },
            data: { releasedAt: now },
          });
          await tx.unit.updateMany({
            where: {
              id: { in: item.allocations.map((a) => a.unitId) },
              status: { in: [UnitStatus.RESERVED, UnitStatus.PICKED, UnitStatus.PACKED] },
            },
            data: { status: UnitStatus.SELLABLE },
          });
          affectedTargets.push({
            variantId: item.variantId ?? item.listing?.variantId,
            equivalenceGroupId: item.listing?.equivalenceGroupId,
          });
        }
        await tx.marketplaceOrderItem.update({
          where: { id: item.id },
          data: { cancelledQty: item.quantity },
        });
      }

      const nextStatus =
        itemId && order.items.length > 1
          ? MarketplaceOrderStatus.PARTIAL_CANCELLED
          : MarketplaceOrderStatus.CANCELLED;

      await tx.marketplaceOrder.update({
        where: { id: order.id },
        data: { status: nextStatus },
      });
      if (!itemId) {
        await tx.marketplacePackage.updateMany({
          where: { orderId: order.id },
          data: { status: MarketplacePackageStatus.CANCELLED },
        });
      }
    });

    for (const target of affectedTargets) {
      await this.stockSvc.syncAffectedListings(target.variantId, target.equivalenceGroupId, auditCtx);
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_ORDER_CANCEL', 'MarketplaceOrder', order.id, undefined, {
      itemId: itemId ?? 'ALL',
    });

    this.events?.emit({
      type: 'ORDER_CANCELLED',
      channel: order.account.channel,
      accountId: order.accountId,
      storeName: order.account.storeName,
      orderId: order.id,
      title: `Sipariş İptal Edildi (${order.account.channel})`,
      message: `${order.externalOrderNumber || order.externalOrderId} siparişinde ${targetItems.length} kalem iptal edildi ve stok geri güncellendi.`,
    });

    return { orderId: order.id, cancelledItemCount: targetItems.length };
  }
}
