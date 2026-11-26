import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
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
});
