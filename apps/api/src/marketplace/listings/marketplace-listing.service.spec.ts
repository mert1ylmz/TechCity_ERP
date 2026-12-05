import { ConflictException } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplacePublishService } from './marketplace-publish.service';
import { MarketplaceListingService, mapRemoteListingStatus } from './marketplace-listing.service';

describe('MarketplaceListingService', () => {
  let prisma: {
    marketplaceAccount: { findUnique: jest.Mock; findMany: jest.Mock };
    marketplaceListing: { findFirst: jest.Mock; findMany: jest.Mock; create: jest.Mock; update: jest.Mock };
    variant: { findUnique: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock };
    unit: { groupBy: jest.Mock; count: jest.Mock; findMany: jest.Mock };
  };
  let registry: { getAdapter: jest.Mock };
  let stockSvc: { computeListingStock: jest.Mock };
  let pricingSvc: { computeListingPrice: jest.Mock };
  let service: MarketplaceListingService;

  beforeEach(() => {
    prisma = {
      marketplaceAccount: { findUnique: jest.fn(), findMany: jest.fn() },
      marketplaceListing: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
      variant: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
      unit: { groupBy: jest.fn().mockResolvedValue([]), count: jest.fn(), findMany: jest.fn() },
    };
    registry = { getAdapter: jest.fn() };
    stockSvc = { computeListingStock: jest.fn() };
    pricingSvc = { computeListingPrice: jest.fn() };
    service = new MarketplaceListingService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      pricingSvc as unknown as MarketplacePricingService,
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

  it('excludes zero-stock listings from active platform catalog and surfaces them only in closed view', async () => {
    prisma.marketplaceAccount.findUnique.mockResolvedValue({
      id: 'acc-idefix',
      channel: MarketplaceChannel.IDEFIX,
      storeName: 'TechCity İdefix',
      isActive: true,
      isKillSwitchOn: false,
    });
    prisma.marketplaceListing.findMany.mockResolvedValue([
      {
        id: 'lst-in-stock',
        variantId: 'v-1',
        externalSku: 'SKU-IN',
        externalBarcode: '111',
        listingStatus: 'ACTIVE',
        isEnabled: true,
        autoSyncOnEdit: true,
        customPayloadJson: null,
        variant: { name: 'Stoklu', product: { id: 'p-1', name: 'Stoklu Ürün', images: [], brand: null, category: null }, barcodes: [] },
      },
      {
        id: 'lst-zero-stock',
        variantId: 'v-2',
        externalSku: 'SKU-OUT',
        externalBarcode: '222',
        listingStatus: 'PAUSED',
        isEnabled: false,
        autoSyncOnEdit: true,
        customPayloadJson: null,
        variant: { name: 'Stoksuz', product: { id: 'p-2', name: 'Stoksuz Ürün', images: [], brand: null, category: null }, barcodes: [] },
      },
    ]);
    stockSvc.computeListingStock.mockImplementation(async (id: string) =>
      id === 'lst-in-stock'
        ? { listingId: id, poolQty: 5, safetyStock: 0, publishableQty: 5 }
        : { listingId: id, poolQty: 0, safetyStock: 0, publishableQty: 0 },
    );
    pricingSvc.computeListingPrice.mockReturnValue({ listPrice: 1200, computedPrice: 1000, guardrailStatus: 'OK' });

    const activeCatalog = await service.getPixaCatalog({ view: 'acc-idefix', status: 'all' });
    expect(activeCatalog.items).toHaveLength(1);
    expect(activeCatalog.items[0].id).toBe('lst-in-stock');
    expect(activeCatalog.kpis.closedOutOfStockCount).toBe(1);

    const closedCatalog = await service.getPixaCatalog({ view: 'acc-idefix', status: 'closed' });
    expect(closedCatalog.items).toHaveLength(1);
    expect(closedCatalog.items[0].id).toBe('lst-zero-stock');
  });

  it('bulkTransferToCatalogs creates DRAFT listings with copied customPayloadJson', async () => {
    prisma.variant.findMany.mockResolvedValue([
      {
        id: 'var-1',
        sku: 'SKU-HB-1',
        salePrice: 1500,
        listPrice: 1800,
        product: { id: 'p-1', name: 'Espresso Makinesi', description: 'Detay', imageUrl: 'https://img/1.jpg', images: [] },
        barcodes: [{ code: '8691112223334', verified: true }],
      },
    ]);
    prisma.marketplaceAccount.findMany.mockResolvedValue([
      {
        id: 'acc-hb',
        channel: MarketplaceChannel.HEPSIBURADA,
        storeName: 'TechCity HB',
        defaultAllowedGrades: ['A', 'B'],
        defaultSafetyStock: 0,
      },
    ]);
    prisma.marketplaceListing.findFirst.mockResolvedValue(null);
    prisma.marketplaceListing.create.mockResolvedValue({ id: 'lst-hb-draft' });

    const res = await service.bulkTransferToCatalogs(
      {
        variantIds: ['var-1'],
        targetAccountIds: ['acc-hb'],
        options: { copyAll: true },
      },
      {},
    );

    expect(res.createdCount).toBe(1);
    expect(prisma.marketplaceListing.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: 'acc-hb',
          variantId: 'var-1',
          listingStatus: 'DRAFT',
          isEnabled: false,
          customPayloadJson: expect.objectContaining({
            title: 'Espresso Makinesi',
            description: 'Detay',
          }),
        }),
      }),
    );
  });
  it('shows per-grade stock breakdown and filters general catalog by grade', async () => {
    const variant = (id: string, sku: string) => ({
      id,
      productId: `p-${id}`,
      name: sku,
      sku,
      salePrice: 100,
      listPrice: 120,
      dummyStockBalance: 0,
      product: { id: `p-${id}`, name: `Ürün ${sku}`, description: '', imageUrl: null, images: [], status: 'ACTIVE', isUrgentClearance: false, brand: null, category: null },
      barcodes: [],
      marketplaceListings: [],
    });
    prisma.unit.groupBy.mockResolvedValue([
      { variantId: 'v1', qcGrade: 'A', _count: { _all: 2 } },
      { variantId: 'v1', qcGrade: 'B', _count: { _all: 1 } },
      { variantId: 'v2', qcGrade: 'B', _count: { _all: 3 } },
    ]);
    prisma.variant.findMany
      .mockResolvedValueOnce([]) // dummy stok varyantları
      .mockResolvedValue([variant('v1', 'SKU-1'), variant('v2', 'SKU-2')]);

    const all = await service.getPixaCatalog({ view: 'general' });
    expect(all.total).toBe(2);
    expect(all.availableGrades).toEqual(['A', 'B']);
    expect(all.items.find((i) => i.variantId === 'v1')?.gradeBreakdown).toEqual([
      { grade: 'A', qty: 2 },
      { grade: 'B', qty: 1 },
    ]);
    expect(all.items.find((i) => i.variantId === 'v1')?.sellableQty).toBe(3);

    prisma.unit.groupBy.mockResolvedValue([
      { variantId: 'v1', qcGrade: 'A', _count: { _all: 2 } },
      { variantId: 'v1', qcGrade: 'B', _count: { _all: 1 } },
      { variantId: 'v2', qcGrade: 'B', _count: { _all: 3 } },
    ]);
    prisma.variant.findMany.mockReset();
    prisma.variant.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValue([variant('v1', 'SKU-1'), variant('v2', 'SKU-2')]);

    const onlyA = await service.getPixaCatalog({ view: 'general', grade: 'a' });
    expect(onlyA.total).toBe(1);
    expect(onlyA.items.map((i) => i.variantId)).toEqual(['v1']);
  });

  it('adopts the remote product status when reconciling instead of leaving listings as drafts', async () => {
    prisma.marketplaceAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      channel: MarketplaceChannel.TRENDYOL,
      defaultAllowedGrades: ['A', 'B'],
      defaultSafetyStock: 1,
    });
    registry.getAdapter.mockReturnValue({
      fetchStoreProducts: jest.fn().mockResolvedValue({
        products: [
          { externalProductId: '1', stockCode: 'S1', barcode: '111', title: 'Canlı', status: 'ON_SALE' },
          { externalProductId: '2', stockCode: 'S2', barcode: '222', title: 'Kapalı', status: 'ON_SALE' },
        ],
      }),
    });
    prisma.variant.findFirst.mockResolvedValue({ id: 'var-1', equivalenceGroupId: null });
    prisma.marketplaceListing.findFirst
      .mockResolvedValueOnce({ id: 'lst-draft', listingStatus: 'DRAFT', externalProductId: null })
      .mockResolvedValueOnce({ id: 'lst-paused', listingStatus: 'PAUSED', externalProductId: null });

    await service.reconcileStoreProducts('acc-1', {});

    const updates = prisma.marketplaceListing.update.mock.calls.map((c) => c[0]);
    expect(updates[0].where).toEqual({ id: 'lst-draft' });
    expect(updates[0].data.listingStatus).toBe('ACTIVE');
    expect(updates[1].where).toEqual({ id: 'lst-paused' });
    expect(updates[1].data.listingStatus).toBeUndefined();
  });

  it('maps remote status strings to listing statuses', () => {
    expect(mapRemoteListingStatus('ON_SALE')).toBe('ACTIVE');
    expect(mapRemoteListingStatus('MATCHED')).toBe('ACTIVE');
    expect(mapRemoteListingStatus('Active')).toBe('ACTIVE');
    expect(mapRemoteListingStatus('PENDING')).toBe('PENDING_APPROVAL');
    expect(mapRemoteListingStatus('Prepared')).toBe('PENDING_APPROVAL');
    expect(mapRemoteListingStatus('CatalogRejected')).toBe('REJECTED');
    expect(mapRemoteListingStatus('whatever')).toBeUndefined();
    expect(mapRemoteListingStatus(undefined)).toBeUndefined();
  });

  it('syncProductContent sends content to every enabled auto-sync listing and isolates failures', async () => {
    const updateListingContent = jest
      .fn()
      .mockResolvedValueOnce({ listingId: 'l1' })
      .mockRejectedValueOnce(new Error('Trendyol reddetti'));
    const svc = new MarketplaceListingService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      pricingSvc as unknown as MarketplacePricingService,
      { log: jest.fn() } as unknown as AuditService,
      { updateListingContent } as unknown as MarketplacePublishService,
    );
    prisma.marketplaceListing.findMany.mockResolvedValue([
      { id: 'l1', account: { channel: MarketplaceChannel.TRENDYOL } },
      { id: 'l2', account: { channel: MarketplaceChannel.TRENDYOL } },
      { id: 'l3', account: { channel: MarketplaceChannel.IDEFIX } },
    ]);
    registry.getAdapter.mockImplementation((channel: MarketplaceChannel) =>
      channel === MarketplaceChannel.TRENDYOL ? { updateProductsBatch: jest.fn() } : {},
    );
    prisma.marketplaceListing.update.mockResolvedValue({});

    const res = await svc.syncProductContent('prod-1', {});
    expect(res).toEqual({ attempted: 3, succeeded: 1, errors: ['l2: Trendyol reddetti'] });
    expect(updateListingContent).toHaveBeenCalledTimes(2);
    expect(prisma.marketplaceListing.update).toHaveBeenCalledWith({
      where: { id: 'l2' },
      data: { lastError: 'İçerik güncellenemedi: Trendyol reddetti' },
    });
    expect(prisma.marketplaceListing.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isEnabled: true, autoSyncOnEdit: true, listingStatus: 'ACTIVE' }),
      }),
    );
  });

  it('syncProductContent drops stale listing copies of the fields edited on the product card', async () => {
    const updateListingContent = jest.fn().mockResolvedValue({});
    const svc = new MarketplaceListingService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      pricingSvc as unknown as MarketplacePricingService,
      { log: jest.fn() } as unknown as AuditService,
      { updateListingContent } as unknown as MarketplacePublishService,
    );
    prisma.marketplaceListing.findMany.mockResolvedValue([
      {
        id: 'l1',
        account: { channel: MarketplaceChannel.TRENDYOL },
        customPayloadJson: { title: 'Eski', description: 'Eski açıklama', images: ['https://x/y.jpg'], keep: 1 },
      },
    ]);
    registry.getAdapter.mockReturnValue({ updateProductsBatch: jest.fn() });
    prisma.marketplaceListing.update.mockResolvedValue({});

    await svc.syncProductContent('prod-1', {}, { title: true, images: true });
    expect(prisma.marketplaceListing.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { customPayloadJson: { description: 'Eski açıklama', keep: 1 } },
    });
    expect(updateListingContent).toHaveBeenCalledWith('l1', {});
  });
});
