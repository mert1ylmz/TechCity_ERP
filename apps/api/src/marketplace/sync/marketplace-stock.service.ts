import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LocationType, QcGrade, UnitStatus } from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplacePricingService } from './marketplace-pricing.service';

export interface ComputedListingStock {
  listingId: string;
  poolQty: number;
  safetyStock: number;
  publishableQty: number;
  blockedReason?: string;
}

@Injectable()
export class MarketplaceStockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly pricing: MarketplacePricingService,
    private readonly audit: AuditService,
  ) {}

  async computeListingStock(listingId: string): Promise<ComputedListingStock> {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: {
        account: true,
        variant: true,
        equivalenceGroup: true,
      },
    });
    if (!listing) {
      throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);
    }

    const allowedGrades: QcGrade[] =
      listing.allowedGrades.length > 0 ? listing.allowedGrades : ['A', 'B'];

    const poolQty = await this.prisma.unit.count({
      where: {
        status: UnitStatus.SELLABLE,
        qcGrade: { in: allowedGrades },
        location: { type: LocationType.SELLABLE_SHELF },
        ...(listing.equivalenceGroupId
          ? { variant: { equivalenceGroupId: listing.equivalenceGroupId } }
          : { variantId: listing.variantId ?? '__none__' }),
      },
    });

    if (listing.account.isKillSwitchOn || !listing.account.isActive) {
      return {
        listingId: listing.id,
        poolQty,
        safetyStock: listing.safetyStock,
        publishableQty: 0,
        blockedReason: listing.account.isKillSwitchOn
          ? 'Mağaza Kill Switch aktif (stok 0).'
          : 'Mağaza pasif (stok 0).',
      };
    }

    const priceCalc = this.pricing.computeListingPrice(listing);
    if (priceCalc.guardrailStatus === 'BLOCKED_ZERO_PRICE') {
      return {
        listingId: listing.id,
        poolQty,
        safetyStock: listing.safetyStock,
        publishableQty: 0,
        blockedReason: 'Fiyatı 0/tanımsız olduğu için stok 0 olarak kilitlendi.',
      };
    }

    const publishableQty = Math.max(0, poolQty - listing.safetyStock);
    return {
      listingId: listing.id,
      poolQty,
      safetyStock: listing.safetyStock,
      publishableQty,
    };
  }

  /**
   * Latest-state pull: İş yürütüldüğü anda DB'den güncel stok hesaplanır ve monotonik stockVersion ile gönderilir.
   */
  async syncListingStock(listingId: string, auditCtx: AuditContext) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: {
        account: true,
        variant: true,
        equivalenceGroup: true,
      },
    });
    if (!listing) {
      throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);
    }
    if (!listing.isEnabled) {
      throw new BadRequestException('Listeleme yayına açık değil (isEnabled=false).');
    }

    const sku = listing.externalSku || listing.variant?.sku || listing.equivalenceGroup?.altCode;
    const barcode = listing.externalBarcode || sku || '';
    if (!sku) {
      throw new BadRequestException('Pazaryeri SKU bilgisi eksik; stok gönderilemez.');
    }

    const stock = await this.computeListingStock(listing.id);
    const updatedVersion = await this.prisma.marketplaceListing.update({
      where: { id: listing.id },
      data: { stockVersion: { increment: 1 } },
      select: { stockVersion: true },
    });

    const adapter = this.registry.getAdapter(listing.account.channel);
    if (!adapter.pushStockBatch) {
      throw new BadRequestException(`${listing.account.channel} adapter'ı stok gönderimini desteklemiyor.`);
    }

    const idempotencyKey = `stock:${listing.id}:v${updatedVersion.stockVersion}`;
    const res = await adapter.pushStockBatch(
      listing.accountId,
      [{ externalSku: sku, barcode, quantity: stock.publishableQty }],
      idempotencyKey,
    );

    if (res.status === 'FAILED') {
      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: { lastError: 'Stok batch gönderimi başarısız oldu.' },
      });
      throw new BadRequestException('Stok batch gönderimi başarısız oldu; API loglarını inceleyin.');
    }

    await this.prisma.marketplaceListing.update({
      where: { id: listing.id },
      data: {
        lastSyncedStock: stock.publishableQty,
        lastSyncedAt: new Date(),
        lastError: stock.blockedReason ?? null,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_STOCK_SYNC', 'MarketplaceListing', listing.id, undefined, {
      poolQty: stock.poolQty,
      publishableQty: stock.publishableQty,
      stockVersion: updatedVersion.stockVersion,
      syncJobId: res.syncJobId,
    });

    return { ...stock, stockVersion: updatedVersion.stockVersion, batchResult: res };
  }

  /** Bir varyant veya eşdeğerlik grubundaki stok değiştiğinde tüm aktif listelemeleri günceller. */
  async syncAffectedListings(
    variantId: string | null | undefined,
    equivalenceGroupId: string | null | undefined,
    auditCtx: AuditContext,
  ) {
    if (!variantId && !equivalenceGroupId) return [];

    const listings = await this.prisma.marketplaceListing.findMany({
      where: {
        isEnabled: true,
        OR: [
          ...(variantId ? [{ variantId }] : []),
          ...(equivalenceGroupId ? [{ equivalenceGroupId }] : []),
        ],
      },
      select: { id: true },
    });

    const results: Array<{ listingId: string; ok: boolean; error?: string }> = [];
    for (const l of listings) {
      try {
        await this.syncListingStock(l.id, auditCtx);
        results.push({ listingId: l.id, ok: true });
      } catch (err) {
        results.push({
          listingId: l.id,
          ok: false,
          error: err instanceof Error ? err.message : 'Stok senkron hatası',
        });
      }
    }
    return results;
  }
}
