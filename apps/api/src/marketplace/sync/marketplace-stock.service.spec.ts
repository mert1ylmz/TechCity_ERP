import { MarketplaceChannel, MarketplaceListingStatus } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceEventsService } from '../events/marketplace-events.service';
import { MarketplacePricingService } from './marketplace-pricing.service';
import { MarketplaceStockService } from './marketplace-stock.service';

describe('MarketplaceStockService', () => {
  let prisma: {
    marketplaceListing: { findUnique: jest.Mock; update: jest.Mock };
    unit: { count: jest.Mock };
  };
  let registry: { getAdapter: jest.Mock };
  let pricing: MarketplacePricingService;
  let service: MarketplaceStockService;

  beforeEach(() => {
    prisma = {
      marketplaceListing: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      unit: {
        count: jest.fn(),
      },
    };
    registry = { getAdapter: jest.fn() };
    pricing = new MarketplacePricingService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      { log: jest.fn() } as unknown as AuditService,
    );
    service = new MarketplaceStockService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      pricing,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  it('calculates publishableQty subtracting safetyStock', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue({
      id: 'lst-1',
      variantId: 'var-1',
      equivalenceGroupId: null,
      allowedGrades: ['A', 'B'],
      safetyStock: 2,
      account: { isActive: true, isKillSwitchOn: false },
      variant: { salePrice: 500 },
    });
    prisma.unit.count.mockResolvedValue(7);

    const res = await service.computeListingStock('lst-1');
    expect(res.poolQty).toBe(7);
    expect(res.publishableQty).toBe(5);
  });

  it('forces publishableQty to 0 when Kill Switch is active', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue({
      id: 'lst-1',
      variantId: 'var-1',
      allowedGrades: ['A', 'B'],
      safetyStock: 0,
      account: { isActive: true, isKillSwitchOn: true },
      variant: { salePrice: 500 },
    });
    prisma.unit.count.mockResolvedValue(10);

    const res = await service.computeListingStock('lst-1');
    expect(res.publishableQty).toBe(0);
    expect(res.blockedReason).toContain('Kill Switch');
  });

  it('forces publishableQty to 0 when price is missing/zero', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue({
      id: 'lst-1',
      variantId: 'var-1',
      allowedGrades: ['A'],
      safetyStock: 0,
      account: { isActive: true, isKillSwitchOn: false },
      variant: { salePrice: 0 },
    });
    prisma.unit.count.mockResolvedValue(4);

    const res = await service.computeListingStock('lst-1');
    expect(res.publishableQty).toBe(0);
    expect(res.blockedReason).toContain('Fiyatı 0');
  });

  it('auto-closes listing (PAUSED, isEnabled=false) and emits AUTO_CLOSED_OUT_OF_STOCK when publishableQty drops to 0', async () => {
    const events = new MarketplaceEventsService();
    const svcWithEvents = new MarketplaceStockService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      pricing,
      { log: jest.fn() } as unknown as AuditService,
      events,
    );
    const pushStockBatch = jest.fn().mockResolvedValue({ status: 'SUBMITTED', syncJobId: 'job-1', submittedCount: 1 });
    registry.getAdapter.mockReturnValue({ pushStockBatch });

    prisma.marketplaceListing.findUnique.mockResolvedValue({
      id: 'lst-1',
      accountId: 'acc-1',
      variantId: 'var-1',
      isEnabled: true,
      allowedGrades: ['A', 'B'],
      safetyStock: 0,
      externalSku: 'SKU-ZERO',
      externalBarcode: '8690000000001',
      account: { id: 'acc-1', channel: MarketplaceChannel.HEPSIBURADA, storeName: 'TechCity HB', isActive: true, isKillSwitchOn: false },
      variant: { sku: 'SKU-ZERO', salePrice: 500 },
    });
    prisma.unit.count.mockResolvedValue(0);
    prisma.marketplaceListing.update.mockResolvedValue({ stockVersion: 2 });

    const res = await svcWithEvents.syncListingStock('lst-1', {});
    expect(res.publishableQty).toBe(0);
    expect((res as { autoClosed?: boolean }).autoClosed).toBe(true);
    expect(pushStockBatch).toHaveBeenCalledWith(
      'acc-1',
      [{ externalSku: 'SKU-ZERO', barcode: '8690000000001', quantity: 0 }],
      'stock:lst-1:v2',
    );
    expect(prisma.marketplaceListing.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'lst-1' },
        data: expect.objectContaining({
          lastSyncedStock: 0,
          listingStatus: MarketplaceListingStatus.PAUSED,
          isEnabled: false,
        }),
      }),
    );
    const recent = events.getRecent(5);
    expect(recent[0]?.type).toBe('AUTO_CLOSED_OUT_OF_STOCK');
  });
});
