import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MarketplaceSyncJobStatus } from '@prisma/client';
import { AuditContext } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceInvoiceService } from '../invoicing/marketplace-invoice.service';
import { MarketplacePublishService } from '../listings/marketplace-publish.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceOutboxService } from './marketplace-outbox.service';

@Injectable()
export class MarketplaceSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketplaceSchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly publishSvc: MarketplacePublishService,
    private readonly orderSvc: MarketplaceOrderService,
    private readonly outbox: MarketplaceOutboxService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly pricingSvc: MarketplacePricingService,
    private readonly invoiceSvc: MarketplaceInvoiceService,
  ) { }

  onModuleInit() {
    const enabled = (this.config.get<string>('MARKETPLACE_AUTO_SYNC_ENABLED') ?? 'false').trim().toLowerCase() === 'true';
    if (!enabled) {
      this.logger.log('Otomatik pazaryeri döngüsü pasif (MARKETPLACE_AUTO_SYNC_ENABLED=false).');
      return;
    }
    const rawSec = Number(this.config.get<string>('MARKETPLACE_SYNC_INTERVAL_SECONDS') ?? '60');
    const intervalSec = Number.isFinite(rawSec) ? Math.max(30, Math.floor(rawSec)) : 60;
    this.timer = setInterval(() => {
      void this.runCycle({ userId: undefined });
    }, intervalSec * 1000);
    this.logger.log(`Otomatik pazaryeri senkron döngüsü başlatıldı (${intervalSec} sn aralık).`);
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async drainQueuedOutboxJobs(auditCtx: AuditContext = {}) {
    const now = new Date();
    const dueJobs = await this.prisma.marketplaceSyncJob.findMany({
      where: {
        status: MarketplaceSyncJobStatus.QUEUED,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      take: 20,
    });

    let processed = 0;
    let completed = 0;
    let failed = 0;

    for (const job of dueJobs) {
      const payload = (job.payloadSummary ?? {}) as Record<string, unknown>;
      const listingId = typeof payload.listingId === 'string' ? payload.listingId : undefined;
      const invoiceId = typeof payload.invoiceId === 'string' ? payload.invoiceId : undefined;
      const upperType = job.jobType.toUpperCase();

      const actionable =
        (upperType.includes('STOCK') && Boolean(listingId)) ||
        (upperType.includes('PRICE') && Boolean(listingId)) ||
        (upperType.includes('INVOICE') && Boolean(invoiceId));

      if (!actionable) continue;
      processed += 1;

      try {
        if (upperType.includes('STOCK') && listingId) {
          await this.stockSvc.syncListingStock(listingId, auditCtx);
        } else if (upperType.includes('PRICE') && listingId) {
          await this.pricingSvc.syncListingPrice(listingId, auditCtx);
        } else if (upperType.includes('INVOICE') && invoiceId) {
          await this.invoiceSvc.sendInvoiceToMarketplace(invoiceId, auditCtx);
        }
        await this.outbox.markCompleted(job.id, { drainedByScheduler: true });
        completed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Outbox drain hatası';
        await this.outbox.recordFailure(job.id, msg);
        failed += 1;
      }
    }

    return { processed, completed, failed };
  }

  async runCycle(auditCtx: AuditContext = {}) {
    if (this.running) {
      return { skipped: true, reason: 'Halihazırda çalışan bir döngü var.' };
    }
    this.running = true;
    try {
      const drainedOutbox = await this.drainQueuedOutboxJobs(auditCtx);
      const batchSummary = await this.publishSvc.pollSubmittedJobs(undefined, auditCtx);

      const accounts = await this.prisma.marketplaceAccount.findMany({
        where: { isActive: true, isKillSwitchOn: false, lastValidationOk: true },
      });

      const syncedAccounts: Array<{ accountId: string; channel: string; createdOrders: number }> = [];
      const errors: Array<{ accountId: string; channel: string; error: string }> = [];

      for (const acc of accounts) {
        const adapter = this.registry.getAdapter(acc.channel);
        if (!adapter.fetchOrders) continue;
        try {
          const res = await this.orderSvc.syncOrdersFromAccount(acc.id, auditCtx);
          syncedAccounts.push({
            accountId: acc.id,
            channel: acc.channel,
            createdOrders: res.createdCount,
          });
        } catch (err) {
          errors.push({
            accountId: acc.id,
            channel: acc.channel,
            error: err instanceof Error ? err.message : 'Bilinmeyen senkron hatası',
          });
        }
      }

      return {
        skipped: false,
        drainedOutbox,
        polledBatches: batchSummary,
        syncedAccounts,
        errors,
      };
    } finally {
      this.running = false;
    }
  }

  async reconcileDrift(auditCtx: AuditContext = {}, options?: { autoFixStock?: boolean }) {
    const listings = await this.prisma.marketplaceListing.findMany({
      where: {
        isEnabled: true,
        account: { isActive: true, isKillSwitchOn: false },
      },
      include: {
        account: { select: { id: true, channel: true, storeName: true } },
        variant: { select: { id: true, sku: true, salePrice: true, listPrice: true } },
        equivalenceGroup: { select: { id: true, altCode: true, unifiedSalePrice: true } },
      },
      take: 200,
    });

    const stockDrifts: Array<{
      listingId: string;
      channel: string;
      storeName: string;
      sku: string;
      lastSyncedStock: number | null;
      expectedStock: number;
    }> = [];
    const priceDrifts: Array<{
      listingId: string;
      channel: string;
      storeName: string;
      sku: string;
      lastSyncedPrice: number | null;
      expectedPrice: number;
      guardrailStatus: string;
    }> = [];
    const errors: Array<{ listingId: string; error: string }> = [];
    let fixedStockCount = 0;

    for (const l of listings) {
      const sku = l.externalSku || l.variant?.sku || l.equivalenceGroup?.altCode || l.id;
      const stock = await this.stockSvc.computeListingStock(l.id);
      if (l.lastSyncedStock !== stock.publishableQty) {
        stockDrifts.push({
          listingId: l.id,
          channel: l.account.channel,
          storeName: l.account.storeName,
          sku,
          lastSyncedStock: l.lastSyncedStock ?? null,
          expectedStock: stock.publishableQty,
        });
        if (options?.autoFixStock) {
          try {
            await this.stockSvc.syncListingStock(l.id, auditCtx);
            fixedStockCount += 1;
          } catch (err) {
            errors.push({
              listingId: l.id,
              error: err instanceof Error ? err.message : 'Stok mutabakat hatası',
            });
          }
        }
      }

      const price = this.pricingSvc.computeListingPrice(l);
      const lastPrice = l.lastSyncedPrice == null ? null : Number(l.lastSyncedPrice);
      if (lastPrice !== price.computedPrice || price.guardrailStatus !== 'OK') {
        priceDrifts.push({
          listingId: l.id,
          channel: l.account.channel,
          storeName: l.account.storeName,
          sku,
          lastSyncedPrice: lastPrice,
          expectedPrice: price.computedPrice,
          guardrailStatus: price.guardrailStatus,
        });
      }
    }

    return {
      checked: listings.length,
      stockDriftCount: stockDrifts.length,
      fixedStockCount,
      priceDriftCount: priceDrifts.length,
      stockDrifts,
      priceDrifts,
      errors,
    };
  }
}
