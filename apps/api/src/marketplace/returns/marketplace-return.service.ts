import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  LocationType,
  MarketplaceReturnDecision,
  MarketplaceReturnStatus,
  MovementType,
  Prisma,
  UnitStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { CreateManualReturnDto, DecideReturnDto } from '../dto';
import { MarketplaceEventsService } from '../events/marketplace-events.service';
import { NormalizedReturn } from '../interfaces/marketplace.interfaces';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';

@Injectable()
export class MarketplaceReturnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly audit: AuditService,
    @Optional() private readonly events?: MarketplaceEventsService,
  ) {}

  listReturns(filter?: { accountId?: string; status?: MarketplaceReturnStatus; limit?: number }) {
    const take = Math.min(Math.max(filter?.limit ?? 50, 1), 200);
    return this.prisma.marketplaceReturn.findMany({
      where: {
        accountId: filter?.accountId,
        status: filter?.status,
      },
      orderBy: [{ createdAt: 'desc' }],
      take,
      include: {
        account: { select: { id: true, channel: true, storeName: true } },
        order: { select: { id: true, externalOrderId: true, externalOrderNumber: true } },
        items: {
          include: {
            unit: {
              select: {
                id: true,
                erpSerial: true,
                status: true,
                qcGrade: true,
                variantId: true,
                variant: { select: { id: true, sku: true, name: true, equivalenceGroupId: true } },
              },
            },
          },
        },
      },
    });
  }

  async syncReturnsFromAccount(accountId: string, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchReturns) {
      throw new BadRequestException(`${account.channel} adapter'ı otomatik iade çekmeyi desteklemiyor.`);
    }

    const updatedAfter = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const remoteReturns: NormalizedReturn[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const remotePage = await adapter.fetchReturns(account.id, { updatedAfter, cursor });
      remoteReturns.push(...remotePage.returns);
      if (!remotePage.nextCursor || remotePage.nextCursor === cursor) break;
      cursor = remotePage.nextCursor;
    }
    const remote = { returns: remoteReturns };

    let createdCount = 0;
    for (const r of remote.returns) {
      if (!r.externalClaimId) continue;
      const existing = await this.prisma.marketplaceReturn.findUnique({
        where: {
          accountId_externalClaimId: {
            accountId: account.id,
            externalClaimId: r.externalClaimId,
          },
        },
      });
      if (existing) continue;

      const linkedOrder = r.externalOrderId
        ? await this.prisma.marketplaceOrder.findFirst({
            where: { accountId: account.id, externalOrderId: r.externalOrderId },
            select: { id: true },
          })
        : null;

      const createdReturn = await this.prisma.marketplaceReturn.create({
        data: {
          accountId: account.id,
          orderId: linkedOrder?.id ?? null,
          externalClaimId: r.externalClaimId,
          externalOrderId: r.externalOrderId ?? null,
          claimStatus: r.status,
          reasonText: r.reason ?? null,
          rawPayloadJson: (r.raw as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          items: {
            create:
              r.items && r.items.length > 0
                ? r.items.map((item) => ({
                    externalClaimItemId: item.externalClaimItemId ?? null,
                    externalSku: item.externalSku ?? null,
                    externalBarcode: item.barcode ?? null,
                    productName: item.productName ?? r.reason ?? 'İade Kalemi',
                    quantity: Math.max(1, item.quantity),
                  }))
                : [{ productName: r.reason || 'İade Kalemi', quantity: 1 }],
          },
        },
      });
      createdCount += 1;
      this.events?.emit({
        type: 'RETURN_CREATED',
        channel: account.channel,
        accountId: account.id,
        storeName: account.storeName,
        returnId: createdReturn.id,
        title: `Yeni İade Talebi (${account.channel})`,
        message: `${r.externalOrderId || r.externalClaimId} · ${r.reason || 'İade talebi açıldı'}`,
      });
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_RETURNS_SYNC', 'MarketplaceAccount', account.id, undefined, {
      fetched: remote.returns.length,
      createdCount,
    });

    return { fetched: remote.returns.length, createdCount };
  }

  async createManualReturn(dto: CreateManualReturnDto, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: dto.accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${dto.accountId}`);
    }

    const linkedOrder = dto.externalOrderId
      ? await this.prisma.marketplaceOrder.findFirst({
          where: { accountId: account.id, externalOrderId: dto.externalOrderId.trim() },
          select: { id: true },
        })
      : null;

    const created = await this.prisma.marketplaceReturn.create({
      data: {
        accountId: account.id,
        orderId: linkedOrder?.id ?? null,
        externalClaimId: dto.externalClaimId.trim(),
        externalOrderId: dto.externalOrderId?.trim() || null,
        reasonCode: dto.reasonCode?.trim() || null,
        reasonText: dto.reasonText?.trim() || null,
        items: {
          create: [
            {
              externalSku: dto.externalSku?.trim() || null,
              externalBarcode: dto.externalBarcode?.trim() || null,
              productName: dto.productName?.trim() || 'İade Edilen Ürün',
              quantity: dto.quantity ?? 1,
            },
          ],
        },
      },
      include: { items: true },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_RETURN_CREATE', 'MarketplaceReturn', created.id, undefined, {
      externalClaimId: created.externalClaimId,
    });

    this.events?.emit({
      type: 'RETURN_CREATED',
      channel: account.channel,
      accountId: account.id,
      storeName: account.storeName,
      returnId: created.id,
      title: `İade Kaydı Oluşturuldu (${account.channel})`,
      message: `${created.externalOrderId || created.externalClaimId} · ${dto.productName || dto.reasonText || 'İade'}`,
    });

    return created;
  }

  /**
   * Depo fiziksel iade kabulü: Unit RETURN_QUARANTINE durumuna alınır, İade Karantina rafına yerleşir
   * ve StockMovement (RETURN_IN) kaydı oluşturulur.
   */
  async receiveReturnedUnit(returnItemId: string, erpSerial: string, auditCtx: AuditContext) {
    const cleanSerial = erpSerial.trim();
    if (!cleanSerial) {
      throw new BadRequestException('ERP seri numarası boş olamaz.');
    }

    const item = await this.prisma.marketplaceReturnItem.findUnique({
      where: { id: returnItemId },
      include: { return: true },
    });
    if (!item) {
      throw new NotFoundException(`İade kalemi bulunamadı: ${returnItemId}`);
    }
    if (item.unitId) {
      throw new BadRequestException('Bu iade kalemi için zaten bir cihaz kabul edilmiş.');
    }

    const unit = await this.prisma.unit.findUnique({ where: { erpSerial: cleanSerial } });
    if (!unit) {
      throw new NotFoundException(`ERP seri numarası bulunamadı: ${cleanSerial}`);
    }

    const quarantineLoc = await this.prisma.location.findFirst({
      where: { type: LocationType.RETURN_QUARANTINE, isActive: true },
    });
    if (!quarantineLoc) {
      throw new BadRequestException('Sistemde aktif RETURN_QUARANTINE rafı tanımlı değil.');
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.unit.update({
        where: { id: unit.id },
        data: {
          status: UnitStatus.RETURN_QUARANTINE,
          locationId: quarantineLoc.id,
        },
      });
      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: MovementType.RETURN_IN,
          fromLocationId: unit.locationId,
          toLocationId: quarantineLoc.id,
          userId: auditCtx.userId ?? null,
          refType: 'MARKETPLACE_RETURN',
          refId: item.returnId,
          note: `İade kabul (${item.return.externalClaimId})`,
        },
      });
      await tx.marketplaceReturnItem.update({
        where: { id: item.id },
        data: {
          unitId: unit.id,
          receivedAt: now,
          receivedById: auditCtx.userId ?? null,
        },
      });
      await tx.marketplaceReturn.update({
        where: { id: item.returnId },
        data: { status: MarketplaceReturnStatus.RECEIVED_AT_WAREHOUSE },
      });
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_RETURN_RECEIVE', 'MarketplaceReturn', item.returnId, undefined, {
      returnItemId: item.id,
      unitId: unit.id,
      erpSerial: cleanSerial,
      locationCode: quarantineLoc.code,
    });

    return {
      returnId: item.returnId,
      returnItemId: item.id,
      unitId: unit.id,
      erpSerial: cleanSerial,
      status: UnitStatus.RETURN_QUARANTINE,
    };
  }

  async decideReturn(returnId: string, dto: DecideReturnDto, auditCtx: AuditContext) {
    const ret = await this.prisma.marketplaceReturn.findUnique({
      where: { id: returnId },
      include: {
        account: true,
        items: {
          include: {
            unit: {
              select: {
                id: true,
                status: true,
                qcGrade: true,
                variantId: true,
                variant: { select: { equivalenceGroupId: true } },
              },
            },
          },
        },
      },
    });
    if (!ret) {
      throw new NotFoundException(`İade talebi bulunamadı: ${returnId}`);
    }

    const adapter = this.registry.getAdapter(ret.account.channel);
    // Yalnızca pazaryerinin iade kalem kimlikleri gönderilir (yerel kayıt ID'leri platformda geçersizdir).
    const claimItemIds = ret.items
      .map((i) => i.externalClaimItemId)
      .filter((id): id is string => Boolean(id));

    if (dto.decision === 'APPROVED' && adapter.approveReturn) {
      await adapter.approveReturn(ret.accountId, ret.externalClaimId, claimItemIds);
    } else if (dto.decision === 'REJECTED' && adapter.rejectReturn) {
      await adapter.rejectReturn(
        ret.accountId,
        ret.externalClaimId,
        claimItemIds,
        dto.reasonCode || 'DAMAGED_BY_CUSTOMER',
        dto.note,
      );
    }

    const now = new Date();
    const nextStatus =
      dto.decision === 'APPROVED'
        ? MarketplaceReturnStatus.DECIDED_APPROVED
        : MarketplaceReturnStatus.DECIDED_REJECTED;

    await this.prisma.$transaction(async (tx) => {
      for (const item of ret.items) {
        if (item.unit?.qcGrade) {
          await tx.marketplaceReturnItem.update({
            where: { id: item.id },
            data: { qcGradeAfterReturn: item.unit.qcGrade },
          });
        }
      }
      await tx.marketplaceReturn.update({
        where: { id: ret.id },
        data: {
          decision:
            dto.decision === 'APPROVED'
              ? MarketplaceReturnDecision.APPROVED
              : MarketplaceReturnDecision.REJECTED,
          status: nextStatus,
          decisionNote: dto.note?.trim() || null,
          decidedById: auditCtx.userId ?? null,
          decidedAt: now,
        },
      });
    });

    // İade sonrası KK'dan SELLABLE olarak rafa dönmüş cihaz varsa tüm kanallara stok artışını yansıt
    for (const item of ret.items) {
      if (item.unit?.status === UnitStatus.SELLABLE) {
        await this.stockSvc.syncAffectedListings(
          item.unit.variantId,
          item.unit.variant?.equivalenceGroupId,
          auditCtx,
        );
      }
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_RETURN_DECIDE', 'MarketplaceReturn', ret.id, undefined, {
      decision: dto.decision,
      note: dto.note,
    });

    return { returnId: ret.id, decision: dto.decision, status: nextStatus };
  }
}
