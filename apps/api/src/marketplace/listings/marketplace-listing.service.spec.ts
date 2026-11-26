import { ConflictException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceListingService } from './marketplace-listing.service';

describe('MarketplaceListingService', () => {
  let prisma: {
    marketplaceAccount: { findUnique: jest.Mock };
    marketplaceListing: { findFirst: jest.Mock; create: jest.Mock; update: jest.Mock };
    variant: { findUnique: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock };
  };
  let registry: { getAdapter: jest.Mock };
  let service: MarketplaceListingService;

  beforeEach(() => {
    prisma = {
      marketplaceAccount: { findUnique: jest.fn() },
      marketplaceListing: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
      variant: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
    };
    registry = { getAdapter: jest.fn() };
    service = new MarketplaceListingService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      {} as MarketplaceStockService,
      {} as MarketplacePricingService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  it('prevents double-listing a Variant when its equivalence group is already active on the same account', async () => {
    prisma.marketplaceAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      channel: MarketplaceChannel.N11,
      defaultAllowedGrades: ['A', 'B'],
      defaultSafetyStock: 0,
    });
    prisma.variant.findUnique.mockResolvedValue({ equivalenceGroupId: 'grp-1' });
    prisma.marketplaceListing.findFirst.mockResolvedValue({ id: 'existing-grp-listing' });

    await expect(
      service.createListing({ accountId: 'acc-1', variantId: 'var-1', isEnabled: true }, {}),
    ).rejects.toThrow(ConflictException);
  });

  it('reconciles store products matching ERP barcodes into MarketplaceListing', async () => {
    prisma.marketplaceAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      channel: MarketplaceChannel.N11,
      defaultAllowedGrades: ['A', 'B'],
      defaultSafetyStock: 1,
    });
    registry.getAdapter.mockReturnValue({
      fetchStoreProducts: jest.fn().mockResolvedValue({
        products: [
          {
            externalProductId: '9001',
            stockCode: 'SKU-100',
            barcode: '8690000000012',
            title: 'Test Ürünü',
            quantity: 3,
            salePrice: 499.9,
          },
        ],
      }),
    });
    prisma.variant.findFirst.mockResolvedValue({ id: 'var-100', equivalenceGroupId: null });
    prisma.marketplaceListing.findFirst.mockResolvedValue(null);
    prisma.marketplaceListing.create.mockResolvedValue({ id: 'lst-new' });

    const res = await service.reconcileStoreProducts('acc-1', {});
    expect(res.fetched).toBe(1);
    expect(res.matched).toBe(1);
    expect(res.unmatchedCount).toBe(0);
    expect(prisma.marketplaceListing.create).toHaveBeenCalledTimes(1);
  });
});
