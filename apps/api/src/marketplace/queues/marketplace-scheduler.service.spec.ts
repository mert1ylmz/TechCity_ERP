import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel, MarketplaceSyncJobStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceInvoiceService } from '../invoicing/marketplace-invoice.service';
import { MarketplacePublishService } from '../listings/marketplace-publish.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';
import { MarketplaceReturnService } from '../returns/marketplace-return.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceOutboxService } from './marketplace-outbox.service';
import { MarketplaceSchedulerService } from './marketplace-scheduler.service';

describe('MarketplaceSchedulerService', () => {
  let prisma: {
    marketplaceSyncJob: { findMany: jest.Mock };
    marketplaceListing: { findMany: jest.Mock };
    marketplaceAccount: { findMany: jest.Mock };
  };
  let outbox: { markCompleted: jest.Mock; recordFailure: jest.Mock };
  let stockSvc: { computeListingStock: jest.Mock; syncListingStock: jest.Mock };
  let pricingSvc: { computeListingPrice: jest.Mock; syncListingPrice: jest.Mock };
  let invoiceSvc: { sendInvoiceToMarketplace: jest.Mock };
  let returnSvc: { syncReturnsFromAccount: jest.Mock };
  let orderSvc: { syncOrdersFromAccount: jest.Mock };
  let registry: { getAdapter: jest.Mock };
  let service: MarketplaceSchedulerService;

  beforeEach(() => {
    prisma = {
      marketplaceSyncJob: { findMany: jest.fn().mockResolvedValue([]) },
      marketplaceListing: { findMany: jest.fn().mockResolvedValue([]) },
      marketplaceAccount: { findMany: jest.fn().mockResolvedValue([]) },
    };
    outbox = {
      markCompleted: jest.fn().mockResolvedValue({}),
      recordFailure: jest.fn().mockResolvedValue({}),
    };
    stockSvc = {
      computeListingStock: jest.fn(),
      syncListingStock: jest.fn().mockResolvedValue({}),
    };
    pricingSvc = {
      computeListingPrice: jest.fn(),
      syncListingPrice: jest.fn().mockResolvedValue({}),
    };
    invoiceSvc = {
      sendInvoiceToMarketplace: jest.fn().mockResolvedValue({}),
    };
    returnSvc = { syncReturnsFromAccount: jest.fn().mockResolvedValue({ createdCount: 0 }) };
    orderSvc = { syncOrdersFromAccount: jest.fn().mockResolvedValue({ createdCount: 0 }) };
    registry = { getAdapter: jest.fn() };

    service = new MarketplaceSchedulerService(
      { get: jest.fn().mockReturnValue('false') } as unknown as ConfigService,
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      { pollSubmittedJobs: jest.fn().mockResolvedValue({ checked: 0, completed: 0, failed: 0, inProgress: 0 }) } as unknown as MarketplacePublishService,
      orderSvc as unknown as MarketplaceOrderService,
      outbox as unknown as MarketplaceOutboxService,
      stockSvc as unknown as MarketplaceStockService,
      pricingSvc as unknown as MarketplacePricingService,
      invoiceSvc as unknown as MarketplaceInvoiceService,
      returnSvc as unknown as MarketplaceReturnService,
    );
  });

  it('reconcileDrift detects stock & price drift and auto-fixes stock when enabled', async () => {
    prisma.marketplaceListing.findMany.mockResolvedValue([
      {
        id: 'lst-1',
        externalSku: 'SKU-1',
        lastSyncedStock: 5,
        lastSyncedPrice: 999,
        account: { id: 'acc-1', channel: MarketplaceChannel.TRENDYOL, storeName: 'TY' },
        variant: { id: 'var-1', sku: 'SKU-1', salePrice: 1200, listPrice: 1300 },
        equivalenceGroup: null,
      },
    ]);
    stockSvc.computeListingStock.mockResolvedValue({ publishableQty: 3 });
    pricingSvc.computeListingPrice.mockReturnValue({
      computedPrice: 1200,
      guardrailStatus: 'OK',
    });

    const res = await service.reconcileDrift({}, { autoFixStock: true });
    expect(res.checked).toBe(1);
    expect(res.stockDriftCount).toBe(1);
    expect(res.fixedStockCount).toBe(1);
    expect(res.priceDriftCount).toBe(1);
    expect(stockSvc.syncListingStock).toHaveBeenCalledWith('lst-1', {});
  });

  it('drainQueuedOutboxJobs processes due stock jobs and records failures safely', async () => {
    prisma.marketplaceSyncJob.findMany.mockResolvedValue([
      {
        id: 'job-1',
        jobType: 'STOCK_SYNC',
        status: MarketplaceSyncJobStatus.QUEUED,
        payloadSummary: { listingId: 'lst-ok' },
      },
      {
        id: 'job-2',
        jobType: 'INVOICE_SEND',
        status: MarketplaceSyncJobStatus.QUEUED,
        payloadSummary: { invoiceId: 'inv-fail' },
      },
    ]);
    invoiceSvc.sendInvoiceToMarketplace.mockRejectedValue(new Error('GIB timeout'));

    const res = await service.drainQueuedOutboxJobs({});
    expect(res).toEqual({ processed: 2, completed: 1, failed: 1 });
    expect(stockSvc.syncListingStock).toHaveBeenCalledWith('lst-ok', {});
    expect(outbox.markCompleted).toHaveBeenCalledWith('job-1', { drainedByScheduler: true });
    expect(outbox.recordFailure).toHaveBeenCalledWith('job-2', 'GIB timeout');
  });

  it('runCycle syncs orders and returns per account and keeps going when one fails', async () => {
    prisma.marketplaceAccount.findMany.mockResolvedValue([
      { id: 'acc-1', channel: MarketplaceChannel.HEPSIBURADA },
      { id: 'acc-2', channel: MarketplaceChannel.AMAZON },
    ]);
    registry.getAdapter.mockImplementation((channel: MarketplaceChannel) =>
      channel === MarketplaceChannel.AMAZON
        ? { fetchOrders: jest.fn() }
        : { fetchOrders: jest.fn(), fetchReturns: jest.fn() },
    );
    orderSvc.syncOrdersFromAccount
      .mockRejectedValueOnce(new Error('HB sipariş hatası'))
      .mockResolvedValueOnce({ createdCount: 2 });
    returnSvc.syncReturnsFromAccount.mockResolvedValue({ createdCount: 3 });

    const res = await service.runFetchCycle({});
    if (!('syncedReturns' in res)) throw new Error('Döngü atlandı');
    expect(res.skipped).toBe(false);
    expect(stockSvc.syncListingStock).not.toHaveBeenCalled();
    expect(outbox.markCompleted).not.toHaveBeenCalled();
    expect(returnSvc.syncReturnsFromAccount).toHaveBeenCalledTimes(1);
    expect(returnSvc.syncReturnsFromAccount).toHaveBeenCalledWith('acc-1', {});
    expect(res.syncedReturns).toEqual([{ accountId: 'acc-1', channel: 'HEPSIBURADA', createdReturns: 3 }]);
    expect(res.syncedAccounts).toEqual([{ accountId: 'acc-2', channel: 'AMAZON', createdOrders: 2 }]);
    expect(res.errors).toEqual([{ accountId: 'acc-1', channel: 'HEPSIBURADA', error: 'HB sipariş hatası' }]);
  });

  describe('automatic timers', () => {
    const makeService = (values: Record<string, string | undefined>) =>
      new MarketplaceSchedulerService(
        { get: jest.fn((key: string) => values[key]) } as unknown as ConfigService,
        prisma as unknown as PrismaService,
        registry as unknown as AdapterRegistryService,
        { pollSubmittedJobs: jest.fn().mockResolvedValue({ checked: 0, completed: 0, failed: 0, inProgress: 0 }) } as unknown as MarketplacePublishService,
        orderSvc as unknown as MarketplaceOrderService,
        outbox as unknown as MarketplaceOutboxService,
        stockSvc as unknown as MarketplaceStockService,
        pricingSvc as unknown as MarketplacePricingService,
        invoiceSvc as unknown as MarketplaceInvoiceService,
        returnSvc as unknown as MarketplaceReturnService,
      );

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('fetches orders and returns by default without pushing stock or price', async () => {
      const svc = makeService({});
      const fetchSpy = jest.spyOn(svc, 'runFetchCycle').mockResolvedValue({ skipped: false } as never);
      const pushSpy = jest.spyOn(svc, 'runPushCycle').mockResolvedValue({ skipped: false } as never);
      svc.onModuleInit();
      jest.advanceTimersByTime(61_000);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(pushSpy).not.toHaveBeenCalled();
      svc.onModuleDestroy();
    });

    it('starts the push cycle only when MARKETPLACE_AUTO_SYNC_ENABLED is true', () => {
      const svc = makeService({ MARKETPLACE_AUTO_FETCH_ENABLED: 'false', MARKETPLACE_AUTO_SYNC_ENABLED: 'true' });
      const fetchSpy = jest.spyOn(svc, 'runFetchCycle').mockResolvedValue({ skipped: false } as never);
      const pushSpy = jest.spyOn(svc, 'runPushCycle').mockResolvedValue({ skipped: false } as never);
      svc.onModuleInit();
      jest.advanceTimersByTime(61_000);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      svc.onModuleDestroy();
    });
  });

  describe('automatic product status check', () => {
    const build = (values: Record<string, string | undefined>, syncProductStatuses: jest.Mock) =>
      new MarketplaceSchedulerService(
        { get: jest.fn((key: string) => values[key]) } as unknown as ConfigService,
        prisma as unknown as PrismaService,
        registry as unknown as AdapterRegistryService,
        { pollSubmittedJobs: jest.fn(), syncProductStatuses } as unknown as MarketplacePublishService,
        orderSvc as unknown as MarketplaceOrderService,
        outbox as unknown as MarketplaceOutboxService,
        stockSvc as unknown as MarketplaceStockService,
        pricingSvc as unknown as MarketplacePricingService,
        invoiceSvc as unknown as MarketplaceInvoiceService,
        returnSvc as unknown as MarketplaceReturnService,
      );

    beforeEach(() => {
      prisma.marketplaceAccount.findMany.mockResolvedValue([{ id: 'acc-1', channel: MarketplaceChannel.TRENDYOL }]);
      registry.getAdapter.mockReturnValue({});
    });

    it('checks product statuses once per interval and only reads (no stock/price push)', async () => {
      const syncProductStatuses = jest.fn().mockResolvedValue({});
      const svc = build({}, syncProductStatuses);
      await svc.runFetchCycle({});
      await svc.runFetchCycle({});
      expect(syncProductStatuses).toHaveBeenCalledTimes(1);
      expect(syncProductStatuses).toHaveBeenCalledWith('acc-1', {});
      expect(stockSvc.syncListingStock).not.toHaveBeenCalled();
    });

    it('pauses an account/task for a while after an authorization error instead of retrying every minute', async () => {
      const failing = jest.fn().mockRejectedValue(new Error('Amazon yetkilendirme reddedildi (HTTP 403)'));
      const svc = build({ MARKETPLACE_STATUS_INTERVAL_SECONDS: '300' }, failing);
      registry.getAdapter.mockReturnValue({ fetchOrders: jest.fn() });
      orderSvc.syncOrdersFromAccount.mockRejectedValue(new Error('Amazon yetkilendirme reddedildi (HTTP 403)'));

      const first = await svc.runFetchCycle({});
      if (!('errors' in first)) throw new Error('Döngü atlandı');
      expect(first.errors.some((e) => /30 dk sonra/.test(e.error))).toBe(true);

      await svc.runFetchCycle({});
      await svc.runFetchCycle({});
      expect(orderSvc.syncOrdersFromAccount).toHaveBeenCalledTimes(1);
    });

    it('can be switched off and reports failures without stopping the cycle', async () => {
      const off = jest.fn();
      await build({ MARKETPLACE_STATUS_INTERVAL_SECONDS: '0' }, off).runFetchCycle({});
      expect(off).not.toHaveBeenCalled();

      const failing = jest.fn().mockRejectedValue(new Error('Trendyol 429'));
      const res = await build({}, failing).runFetchCycle({});
      if (!('errors' in res)) throw new Error('Döngü atlandı');
      expect(res.errors).toEqual([{ accountId: 'acc-1', channel: 'TRENDYOL', error: 'Durum kontrolü: Trendyol 429' }]);
    });
  });
});
