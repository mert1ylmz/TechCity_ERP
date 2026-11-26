import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel, MarketplaceSyncJobStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceInvoiceService } from '../invoicing/marketplace-invoice.service';
import { MarketplacePublishService } from '../listings/marketplace-publish.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';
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

    service = new MarketplaceSchedulerService(
      { get: jest.fn().mockReturnValue('false') } as unknown as ConfigService,
      prisma as unknown as PrismaService,
      { getAdapter: jest.fn() } as unknown as AdapterRegistryService,
      { pollSubmittedJobs: jest.fn().mockResolvedValue({ checked: 0, completed: 0, failed: 0, inProgress: 0 }) } as unknown as MarketplacePublishService,
      { syncOrdersFromAccount: jest.fn() } as unknown as MarketplaceOrderService,
      outbox as unknown as MarketplaceOutboxService,
      stockSvc as unknown as MarketplaceStockService,
      pricingSvc as unknown as MarketplacePricingService,
      invoiceSvc as unknown as MarketplaceInvoiceService,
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
});
