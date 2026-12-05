import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MarketplaceSyncJobStatus } from '@prisma/client';
import { AuditContext } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceInvoiceService } from '../invoicing/marketplace-invoice.service';
import { MarketplacePublishService } from '../listings/marketplace-publish.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';
import { MarketplaceReturnService } from '../returns/marketplace-return.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceOutboxService } from './marketplace-outbox.service';

@Injectable()
export class MarketplaceSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketplaceSchedulerService.name);
  private pushTimer: NodeJS.Timeout | null = null;
  private fetchTimer: NodeJS.Timeout | null = null;
  private running = false;
  private pushRunning = false;
  private fetchRunning = false;
  private readonly lastStatusSyncAt = new Map<string, number>();
  /** Yetki hatası (401/403) alan hesap+işlem çifti bu süre boyunca yeniden denenmez; API loguna ve hata listesine yük bindirmez. */
  private readonly authBackoffUntil = new Map<string, number>();
  private static readonly AUTH_BACKOFF_MS = 30 * 60 * 1000;

  private inAuthBackoff(accountId: string, task: string): boolean {
    return (this.authBackoffUntil.get(`${accountId}:${task}`) ?? 0) > Date.now();
  }

  /** Hata yetkiyle ilgiliyse bekleme süresi başlatır; yeniden yetkilendirme/rol onayından sonra otomatik devam eder. */
  private noteFailure(accountId: string, task: string, err: unknown): string {
    const message = err instanceof Error ? err.message : 'Bilinmeyen hata';
    if (/\b(401|403)\b|unauthorized|yetkilendirme|access to requested resource is denied/i.test(message)) {
      this.authBackoffUntil.set(`${accountId}:${task}`, Date.now() + MarketplaceSchedulerService.AUTH_BACKOFF_MS);
      return `${message} (yetki hatası: 30 dk sonra yeniden denenecek)`;
    }
    return message;
  }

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
    private readonly returnSvc: MarketplaceReturnService,
  ) { }

  /** "true" / "false" metni; ayar tanımsızsa varsayılan değer döner. */
  private flag(key: string, defaultValue: boolean): boolean {
    const raw = this.config.get<string>(key);
    if (raw == null || String(raw).trim() === '') return defaultValue;
    return String(raw).trim().toLowerCase() === 'true';
  }

  private intervalSeconds(key: string): number {
    const raw = Number(this.config.get<string>(key) ?? '60');
    return Number.isFinite(raw) ? Math.max(30, Math.floor(raw)) : 60;
  }

  onModuleInit() {
    // Pazaryerinden okuma (sipariş + iade çekme): yalnızca veri alır, pazaryerine stok/fiyat yazmaz.
    if (this.flag('MARKETPLACE_AUTO_FETCH_ENABLED', true)) {
      const sec = this.intervalSeconds('MARKETPLACE_FETCH_INTERVAL_SECONDS');
      this.fetchTimer = setInterval(() => {
        void this.runFetchCycle({ userId: undefined });
      }, sec * 1000);
      this.logger.log(`Otomatik sipariş/iade çekme başlatıldı (${sec} sn aralık).`);
    } else {
      this.logger.log('Otomatik sipariş/iade çekme pasif (MARKETPLACE_AUTO_FETCH_ENABLED=false).');
    }

    // Pazaryerine yazma: kuyruktaki stok/fiyat/fatura işleri ve toplu işlem sonuç yoklaması.
    if (this.flag('MARKETPLACE_AUTO_SYNC_ENABLED', false)) {
      const sec = this.intervalSeconds('MARKETPLACE_SYNC_INTERVAL_SECONDS');
      this.pushTimer = setInterval(() => {
        void this.runPushCycle({ userId: undefined });
      }, sec * 1000);
      this.logger.log(`Otomatik stok/fiyat gönderim döngüsü başlatıldı (${sec} sn aralık).`);
    } else {
      this.logger.log('Otomatik stok/fiyat gönderim döngüsü pasif (MARKETPLACE_AUTO_SYNC_ENABLED=false).');
    }
  }

  onModuleDestroy() {
    for (const timer of [this.pushTimer, this.fetchTimer]) {
      if (timer) clearInterval(timer);
    }
    this.pushTimer = null;
    this.fetchTimer = null;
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

  /** Kuyruktaki stok/fiyat/fatura işlerini gönderir ve bekleyen toplu işlem sonuçlarını yoklar. */
  private async pushPending(auditCtx: AuditContext) {
    const drainedOutbox = await this.drainQueuedOutboxJobs(auditCtx);
    const polledBatches = await this.publishSvc.pollSubmittedJobs(undefined, auditCtx);
    return { drainedOutbox, polledBatches };
  }

  /** Aktif ve doğrulanmış hesaplar için siparişleri ve iade taleplerini çeker. */
  private async fetchOrdersAndReturns(auditCtx: AuditContext) {
    const accounts = await this.prisma.marketplaceAccount.findMany({
      where: { isActive: true, isKillSwitchOn: false, lastValidationOk: true },
    });

    const syncedAccounts: Array<{ accountId: string; channel: string; createdOrders: number }> = [];
    const syncedReturns: Array<{ accountId: string; channel: string; createdReturns: number }> = [];
    const statusChecked: string[] = [];
    const statusIntervalMs = this.statusIntervalMs();
    const errors: Array<{ accountId: string; channel: string; error: string }> = [];

    for (const acc of accounts) {
      const adapter = this.registry.getAdapter(acc.channel);
      if (adapter.fetchOrders && !this.inAuthBackoff(acc.id, 'orders')) {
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
            error: this.noteFailure(acc.id, 'orders', err),
          });
        }
      }
      // Sipariş senkronu hata verse bile iade talepleri ayrıca denenir.
      if (adapter.fetchReturns && !this.inAuthBackoff(acc.id, 'returns')) {
        try {
          const res = await this.returnSvc.syncReturnsFromAccount(acc.id, auditCtx);
          syncedReturns.push({
            accountId: acc.id,
            channel: acc.channel,
            createdReturns: res.createdCount,
          });
        } catch (err) {
          errors.push({
            accountId: acc.id,
            channel: acc.channel,
            error: `İade senkronu: ${this.noteFailure(acc.id, 'returns', err)}`,
          });
        }
      }
    }

    // Ürün durumları (onay/red/satışta) pazaryerinden okunur; yalnızca ERP kaydı güncellenir, pazaryerine yazılmaz.
    if (statusIntervalMs > 0 && typeof this.publishSvc.syncProductStatuses === 'function') {
      for (const acc of accounts) {
        const last = this.lastStatusSyncAt.get(acc.id) ?? 0;
        if (Date.now() - last < statusIntervalMs || this.inAuthBackoff(acc.id, 'status')) continue;
        this.lastStatusSyncAt.set(acc.id, Date.now());
        try {
          await this.publishSvc.syncProductStatuses(acc.id, auditCtx);
          statusChecked.push(acc.id);
        } catch (err) {
          errors.push({
            accountId: acc.id,
            channel: acc.channel,
            error: `Durum kontrolü: ${this.noteFailure(acc.id, 'status', err)}`,
          });
        }
      }
    }

    return { syncedAccounts, syncedReturns, statusChecked, errors };
  }

  /** Ürün durum kontrol aralığı (ms); MARKETPLACE_STATUS_INTERVAL_SECONDS, varsayılan 900 sn, 0 = kapalı, en az 300 sn. */
  private statusIntervalMs(): number {
    const raw = this.config.get<string>('MARKETPLACE_STATUS_INTERVAL_SECONDS');
    if (raw == null || String(raw).trim() === '') return 900_000;
    const sec = Number(raw);
    if (!Number.isFinite(sec)) return 900_000;
    if (sec <= 0) return 0;
    return Math.max(300, Math.floor(sec)) * 1000;
  }

  /** Yalnızca okuma: sipariş ve iade çekme (otomatik zamanlayıcı bunu kullanır). */
  async runFetchCycle(auditCtx: AuditContext = {}) {
    if (this.fetchRunning) {
      return { skipped: true, reason: 'Halihazırda çalışan bir çekme döngüsü var.' };
    }
    this.fetchRunning = true;
    try {
      return { skipped: false, ...(await this.fetchOrdersAndReturns(auditCtx)) };
    } finally {
      this.fetchRunning = false;
    }
  }

  /** Pazaryerine yazma: kuyruktaki stok/fiyat/fatura işleri ve batch yoklama. */
  async runPushCycle(auditCtx: AuditContext = {}) {
    if (this.pushRunning) {
      return { skipped: true, reason: 'Halihazırda çalışan bir gönderim döngüsü var.' };
    }
    this.pushRunning = true;
    try {
      return { skipped: false, ...(await this.pushPending(auditCtx)) };
    } finally {
      this.pushRunning = false;
    }
  }

  /** Elle tetiklenen tam döngü: gönderim + çekme birlikte. */
  async runCycle(auditCtx: AuditContext = {}) {
    if (this.running) {
      return { skipped: true, reason: 'Halihazırda çalışan bir döngü var.' };
    }
    this.running = true;
    try {
      const { drainedOutbox, polledBatches } = await this.pushPending(auditCtx);
      const fetched = await this.fetchOrdersAndReturns(auditCtx);
      return {
        skipped: false,
        drainedOutbox,
        polledBatches,
        ...fetched,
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
