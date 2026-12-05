import { BadRequestException } from '@nestjs/common';
import { MarketplaceChannel, MarketplaceListingStatus, MarketplacePublishMode } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceOutboxService } from '../queues/marketplace-outbox.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplacePublishService } from './marketplace-publish.service';

describe('MarketplacePublishService', () => {
  let prisma: {
    marketplaceListing: { findUnique: jest.Mock; findUniqueOrThrow: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
    marketplaceCategoryMapping: { findUnique: jest.Mock };
    marketplaceBrandMapping: { findUnique: jest.Mock };
    marketplaceAccount: { findUnique: jest.Mock };
    marketplaceSyncJob: { findMany: jest.Mock };
    productBarcode: { findMany: jest.Mock };
  };
  let registry: { getAdapter: jest.Mock };
  let stockSvc: { computeListingStock: jest.Mock };
  let pricingSvc: { computeListingPrice: jest.Mock };
  let outbox: { markCompleted: jest.Mock; recordFailure: jest.Mock };
  let service: MarketplacePublishService;

  beforeEach(() => {
    prisma = {
      marketplaceListing: {
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      marketplaceCategoryMapping: { findUnique: jest.fn() },
      marketplaceBrandMapping: { findUnique: jest.fn().mockResolvedValue(null) },
      marketplaceAccount: { findUnique: jest.fn() },
      marketplaceSyncJob: { findMany: jest.fn().mockResolvedValue([]) },
      productBarcode: { findMany: jest.fn().mockResolvedValue([]) },
    };
    registry = { getAdapter: jest.fn() };
    stockSvc = { computeListingStock: jest.fn().mockResolvedValue({ publishableQty: 4 }) };
    pricingSvc = {
      computeListingPrice: jest.fn().mockReturnValue({
        computedPrice: 1299,
        listPrice: 1499,
        guardrailStatus: 'OK',
      }),
    };
    outbox = {
      markCompleted: jest.fn(),
      recordFailure: jest.fn(),
    };

    service = new MarketplacePublishService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      pricingSvc as unknown as MarketplacePricingService,
      outbox as unknown as MarketplaceOutboxService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  const baseListing = {
    id: 'lst-1',
    accountId: 'acc-1',
    externalSku: 'SKU-1',
    externalBarcode: '8690000000012',
    stockVersion: 1,
    account: { id: 'acc-1', channel: MarketplaceChannel.N11 },
    variant: {
      id: 'var-1',
      sku: 'SKU-1',
      vatRate: 20,
      attributes: { renk: 'Siyah' },
      barcodes: [{ code: '8690000000012', verified: true }],
      product: {
        id: 'prod-1',
        name: 'Akıllı Saat X',
        description: 'Açıklama',
        status: 'ACTIVE',
        intelReviewPending: false,
        pixaReviewPending: false,
        imageUrl: 'https://cdn.example.com/1.jpg',
        images: [],
        categoryId: 'cat-1',
        category: { id: 'cat-1', name: 'Akıllı Saatler' },
        brand: { id: 'br-1', name: 'TechCity' },
      },
    },
    equivalenceGroup: null,
  };

  it('blocks publish when category mapping or required attributes are missing', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue(baseListing);
    prisma.marketplaceCategoryMapping.findUnique.mockResolvedValue(null);

    const res = await service.validateListingForPublish('lst-1');
    expect(res.ready).toBe(false);
    expect(res.blockers.some((b) => b.includes('eşleştirilmedi'))).toBe(true);
    await expect(service.publishListing('lst-1', {})).rejects.toThrow(BadRequestException);
  });

  it('publishes with softLaunchZeroStock=true setting quantity=0 and PENDING_APPROVAL', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue(baseListing);
    prisma.marketplaceListing.findUniqueOrThrow.mockResolvedValue(baseListing);
    prisma.marketplaceCategoryMapping.findUnique.mockResolvedValue({
      id: 'cm-1',
      externalCategoryId: '1000476',
      preparingDay: 2,
      shipmentTemplate: '1',
      attributeMappings: [
        {
          externalAttributeId: '12',
          externalAttributeName: 'Renk',
          isRequired: true,
          erpAttributeKey: 'renk',
          defaultValue: null,
          valueMapJson: null,
        },
      ],
    });
    const createProductsBatch = jest.fn().mockResolvedValue({
      syncJobId: 'job-1',
      externalBatchId: '555111',
      submittedCount: 1,
      status: 'SUBMITTED',
    });
    registry.getAdapter.mockReturnValue({ createProductsBatch });

    const res = await service.publishListing('lst-1', {}, { softLaunchZeroStock: true });
    expect(res.batchResult.externalBatchId).toBe('555111');
    expect(createProductsBatch).toHaveBeenCalledWith(
      'acc-1',
      [
        expect.objectContaining({
          externalCategoryId: '1000476',
          quantity: 0,
          attributes: [{ attributeId: '12', customValue: 'Siyah' }],
        }),
      ],
      expect.any(String),
    );
    expect(prisma.marketplaceListing.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'lst-1' },
        data: expect.objectContaining({
          listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
          isEnabled: true,
        }),
      }),
    );
  });

  it('publishes Mod A (CATALOG_MATCH) via attachOfferToCatalog without category mapping', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue({
      ...baseListing,
      publishMode: MarketplacePublishMode.CATALOG_MATCH,
      externalProductId: 'B0TEST1234',
      account: { id: 'acc-1', channel: MarketplaceChannel.IDEFIX },
    });
    prisma.marketplaceListing.findUniqueOrThrow.mockResolvedValue({
      ...baseListing,
      publishMode: MarketplacePublishMode.CATALOG_MATCH,
      externalProductId: 'B0TEST1234',
      account: { id: 'acc-1', channel: MarketplaceChannel.IDEFIX },
    });
    const attachOfferToCatalog = jest.fn().mockResolvedValue({
      syncJobId: 'job-offer-1',
      externalBatchId: 'batch-offer-99',
      submittedCount: 1,
      status: 'SUBMITTED',
    });
    registry.getAdapter.mockReturnValue({ attachOfferToCatalog });

    const res = await service.publishListing('lst-1', {});
    expect(res.publishMode).toBe(MarketplacePublishMode.CATALOG_MATCH);
    expect(res.batchResult.externalBatchId).toBe('batch-offer-99');
    expect(attachOfferToCatalog).toHaveBeenCalledWith(
      'acc-1',
      expect.objectContaining({
        externalProductId: 'B0TEST1234',
        externalSku: 'SKU-1',
        barcode: '8690000000012',
        quantity: 4,
      }),
      expect.any(String),
    );
    expect(prisma.marketplaceListing.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'lst-1' },
        data: expect.objectContaining({
          publishMode: MarketplacePublishMode.CATALOG_MATCH,
          listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
          isEnabled: true,
        }),
      }),
    );
  });

  it('lookupCatalogMatches merges ERP cache channel codes and adapter catalog search results', async () => {
    prisma.marketplaceAccount.findUnique.mockResolvedValue({
      id: 'acc-amz',
      channel: MarketplaceChannel.AMAZON,
    });
    prisma.productBarcode.findMany.mockResolvedValue([
      {
        code: '8690000000012',
        variant: {
          product: { name: 'Akıllı Saat X', imageUrl: null },
          barcodes: [{ code: 'B0LOCAL123', codeType: 'AMAZON_ASIN' }],
          equivalenceGroup: { channelMappings: [] },
        },
      },
    ]);
    registry.getAdapter.mockReturnValue({
      searchCatalogByBarcode: jest.fn().mockResolvedValue([
        { externalProductId: 'B0REMOTE99', barcode: '8690000000012', title: 'Akıllı Saat X Amazon' },
      ]),
      pushStockBatch: jest.fn(),
    });

    const res = await service.lookupCatalogMatches('acc-amz', '8690000000012');
    expect(res.suggestedPublishMode).toBe(MarketplacePublishMode.CATALOG_MATCH);
    expect(res.matches).toHaveLength(2);
    expect(res.matches[0]).toEqual(
      expect.objectContaining({ externalProductId: 'B0LOCAL123', source: 'ERP_CACHE' }),
    );
    expect(res.matches[1]).toEqual(
      expect.objectContaining({ externalProductId: 'B0REMOTE99', source: 'MARKETPLACE_API' }),
    );
  });

  it('blocks Mod A (CATALOG_MATCH) when adapter does not support catalog offer attach (e.g. Trendyol)', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue({
      ...baseListing,
      publishMode: MarketplacePublishMode.CATALOG_MATCH,
      account: { id: 'acc-ty', channel: MarketplaceChannel.TRENDYOL },
    });
    registry.getAdapter.mockReturnValue({
      getCapabilities: () => ({ supportsCatalogOfferMatch: false }),
    });

    const res = await service.validateListingForPublish('lst-1');
    expect(res.ready).toBe(false);
    expect(res.blockers.some((b) => b.includes('NEW_CATALOG'))).toBe(true);
  });

  it('resolves externalBrandId and numeric valueId for Trendyol NEW_CATALOG', async () => {
    prisma.marketplaceListing.findUnique.mockResolvedValue({
      ...baseListing,
      publishMode: MarketplacePublishMode.NEW_CATALOG,
      account: { id: 'acc-ty', channel: MarketplaceChannel.TRENDYOL },
      variant: {
        ...baseListing.variant,
        product: { ...baseListing.variant.product, brandId: 'br-1' },
      },
    });
    prisma.marketplaceCategoryMapping.findUnique.mockResolvedValue({
      id: 'cm-ty',
      externalCategoryId: '999',
      preparingDay: 2,
      shipmentTemplate: '10',
      attributeMappings: [
        {
          externalAttributeId: '338',
          externalAttributeName: 'Renk',
          isRequired: true,
          erpAttributeKey: 'renk',
          defaultValue: null,
          valueMapJson: { Siyah: '1045' },
        },
      ],
    });
    prisma.marketplaceBrandMapping.findUnique.mockResolvedValue({
      externalBrandId: '777',
    });

    const res = await service.validateListingForPublish('lst-1');
    expect(res.ready).toBe(true);
    expect(res.payloadPreview).toEqual(
      expect.objectContaining({
        externalBrandId: '777',
        attributes: [{ attributeId: '338', valueId: '1045' }],
      }),
    );
  });

  it('writes REJECTED status and lastError back to MarketplaceListing when batch items fail in pollSubmittedJobs', async () => {
    prisma.marketplaceSyncJob.findMany.mockResolvedValue([
      {
        id: 'job-1',
        accountId: 'acc-ty',
        externalBatchId: 'batch-1',
        payloadSummary: { barcodes: ['8690000000012'] },
        account: { channel: MarketplaceChannel.TRENDYOL },
      },
    ]);
    registry.getAdapter.mockReturnValue({
      getBatchStatus: jest.fn().mockResolvedValue({
        status: 'COMPLETED',
        itemResults: [
          {
            barcode: '8690000000012',
            success: false,
            errorMessage: 'barkod ile ürün bulunamadı.',
          },
        ],
      }),
    });

    const pollRes = await service.pollSubmittedJobs('acc-ty');
    expect(pollRes).toEqual({ checked: 1, completed: 1, failed: 0, inProgress: 0 });
    expect(prisma.marketplaceListing.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ accountId: 'acc-ty' }),
        data: {
          listingStatus: MarketplaceListingStatus.REJECTED,
          lastError: 'barkod ile ürün bulunamadı.',
        },
      }),
    );
  });

  describe('publish status honesty', () => {
    const modAListing = (extra: Record<string, unknown> = {}) => ({
      ...baseListing,
      publishMode: MarketplacePublishMode.CATALOG_MATCH,
      externalProductId: 'B0TEST1234',
      account: { id: 'acc-1', channel: MarketplaceChannel.IDEFIX },
      ...extra,
    });
    const submitted = {
      syncJobId: 'job-1',
      externalBatchId: 'batch-1',
      submittedCount: 1,
      status: 'SUBMITTED',
    };

    it('marks the listing REJECTED with the platform reason when the platform still rejects it after resubmission', async () => {
      prisma.marketplaceListing.findUnique.mockResolvedValue(modAListing());
      prisma.marketplaceListing.findUniqueOrThrow.mockResolvedValue(modAListing());
      registry.getAdapter.mockReturnValue({
        attachOfferToCatalog: jest.fn().mockResolvedValue(submitted),
        getProductStatus: jest
          .fn()
          .mockResolvedValue([{ barcode: '8690000000012', status: 'REJECTED', reason: 'Belge yüklenmedi' }]),
      });

      await service.publishListing('lst-1', {});

      expect(prisma.marketplaceListing.update).toHaveBeenLastCalledWith({
        where: { id: 'lst-1' },
        data: { listingStatus: MarketplaceListingStatus.REJECTED, lastError: 'Belge yüklenmedi' },
      });
    });

    it('does not turn a live listing into REJECTED when a publish attempt fails', async () => {
      const live = modAListing({ listingStatus: MarketplaceListingStatus.PENDING_APPROVAL });
      prisma.marketplaceListing.findUnique.mockResolvedValue(live);
      prisma.marketplaceListing.findUniqueOrThrow.mockResolvedValue(live);
      registry.getAdapter.mockReturnValue({
        attachOfferToCatalog: jest
          .fn()
          .mockResolvedValue({ ...submitted, status: 'FAILED', errorMessage: 'Aynı barkodlu ürün var' }),
      });

      await expect(service.publishListing('lst-1', {})).rejects.toThrow(BadRequestException);
      expect(prisma.marketplaceListing.update).toHaveBeenCalledWith({
        where: { id: 'lst-1' },
        data: { lastError: 'Aynı barkodlu ürün var' },
      });
    });

    it('does not re-create a product that is already live on the platform', async () => {
      const live = modAListing({ listingStatus: MarketplaceListingStatus.ACTIVE });
      const attachOfferToCatalog = jest.fn();
      prisma.marketplaceListing.findUnique.mockResolvedValue(live);
      prisma.marketplaceListing.findUniqueOrThrow.mockResolvedValue(live);
      registry.getAdapter.mockReturnValue({
        attachOfferToCatalog,
        getProductStatus: jest.fn().mockResolvedValue([{ barcode: '8690000000012', status: 'APPROVED' }]),
      });

      const res = await service.publishListing('lst-1', {});
      expect((res as { alreadyLive?: boolean }).alreadyLive).toBe(true);
      expect(attachOfferToCatalog).not.toHaveBeenCalled();
      expect(prisma.marketplaceListing.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ listingStatus: MarketplaceListingStatus.REJECTED }) }),
      );
    });
  });

  describe('reopening a product that already exists on the platform', () => {
    const mapping = {
      id: 'cm-1',
      externalCategoryId: '1000476',
      preparingDay: 2,
      shipmentTemplate: '1',
      attributeMappings: [
        {
          externalAttributeId: '12',
          externalAttributeName: 'Renk',
          isRequired: true,
          erpAttributeKey: 'renk',
          defaultValue: null,
          valueMapJson: null,
        },
      ],
    };
    const ok = { syncJobId: 'j', externalBatchId: 'b', submittedCount: 1, status: 'SUBMITTED' };

    beforeEach(() => {
      prisma.marketplaceListing.findUnique.mockResolvedValue(baseListing);
      prisma.marketplaceListing.findUniqueOrThrow.mockResolvedValue(baseListing);
      prisma.marketplaceCategoryMapping.findUnique.mockResolvedValue(mapping);
    });

    it('sends only stock and price (no create) when the product is already approved but closed', async () => {
      const createProductsBatch = jest.fn();
      const pushStockBatch = jest.fn().mockResolvedValue(ok);
      const pushPriceBatch = jest.fn().mockResolvedValue(ok);
      registry.getAdapter.mockReturnValue({
        createProductsBatch,
        pushStockBatch,
        pushPriceBatch,
        getProductStatus: jest.fn().mockResolvedValue([{ barcode: '8690000000012', status: 'PAUSED' }]),
      });

      const res = await service.publishListing('lst-1', {});
      expect(createProductsBatch).not.toHaveBeenCalled();
      expect(pushStockBatch).toHaveBeenCalledWith(
        'acc-1',
        [expect.objectContaining({ quantity: 4 })],
        expect.any(String),
      );
      expect(pushPriceBatch).toHaveBeenCalled();
      expect((res as { listingStatus?: string }).listingStatus).toBe('ACTIVE');
      expect(prisma.marketplaceListing.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isEnabled: true, listingStatus: MarketplaceListingStatus.ACTIVE, lastError: null }),
        }),
      );
    });

    it('does not re-create a product the platform rejected and reports the reason', async () => {
      const createProductsBatch = jest.fn();
      registry.getAdapter.mockReturnValue({
        createProductsBatch,
        pushStockBatch: jest.fn(),
        pushPriceBatch: jest.fn(),
        getProductStatus: jest
          .fn()
          .mockResolvedValue([{ barcode: '8690000000012', status: 'REJECTED', reason: 'ORIGINAL_SUSPECT' }]),
      });

      await expect(service.publishListing('lst-1', {})).rejects.toThrow(/ORIGINAL_SUSPECT/);
      expect(createProductsBatch).not.toHaveBeenCalled();
    });
  });

  describe('updateListingContent', () => {
    const listing = (extra: Record<string, unknown> = {}) => ({
      id: 'lst-1',
      accountId: 'acc-1',
      externalProductId: '1262202320',
      externalSku: 'SKU-1',
      externalBarcode: '8690000000012',
      customPayloadJson: null,
      account: { id: 'acc-1', channel: MarketplaceChannel.TRENDYOL },
      equivalenceGroup: null,
      variant: {
        id: 'var-1',
        barcodes: [{ code: '8690000000012', verified: true }],
        product: {
          name: 'Yeni Ürün Adı',
          description: 'Yeni açıklama',
          imageUrl: 'https://img.example/a.jpg',
          images: ['https://img.example/b.jpg', 'http://insecure.example/c.jpg'],
        },
      },
      ...extra,
    });

    it('sends the product card content (https images only) through the adapter', async () => {
      const updateProductsBatch = jest
        .fn()
        .mockResolvedValue({ syncJobId: 'j', externalBatchId: 'b', submittedCount: 1, status: 'SUBMITTED' });
      registry.getAdapter.mockReturnValue({ updateProductsBatch });
      prisma.marketplaceListing.findUnique.mockResolvedValue(listing());

      const res = await service.updateListingContent('lst-1', {});
      expect(updateProductsBatch).toHaveBeenCalledWith(
        'acc-1',
        [
          expect.objectContaining({
            externalProductId: '1262202320',
            title: 'Yeni Ürün Adı',
            description: 'Yeni açıklama',
            images: ['https://img.example/a.jpg', 'https://img.example/b.jpg'],
          }),
        ],
        expect.any(String),
      );
      expect(res.batchResult.externalBatchId).toBe('b');
    });

    it('prefers listing-level title/description/images over the product card', async () => {
      const updateProductsBatch = jest
        .fn()
        .mockResolvedValue({ syncJobId: 'j', externalBatchId: 'b', submittedCount: 1, status: 'SUBMITTED' });
      registry.getAdapter.mockReturnValue({ updateProductsBatch });
      prisma.marketplaceListing.findUnique.mockResolvedValue(
        listing({
          customPayloadJson: { title: 'Özel Başlık', description: 'Özel açıklama', images: ['https://img.example/x.jpg'] },
        }),
      );
      await service.updateListingContent('lst-1', {});
      expect(updateProductsBatch).toHaveBeenCalledWith(
        'acc-1',
        [expect.objectContaining({ title: 'Özel Başlık', description: 'Özel açıklama', images: ['https://img.example/x.jpg'] })],
        expect.any(String),
      );
    });

    it('fails clearly when the platform product id is unknown or the adapter has no content update', async () => {
      registry.getAdapter.mockReturnValue({
        updateProductsBatch: jest.fn().mockRejectedValue(new BadRequestException('Trendyol için sayısal contentId gerekli')),
      });
      prisma.marketplaceListing.findUnique.mockResolvedValue(listing({ externalProductId: null }));
      await expect(service.updateListingContent('lst-1', {})).rejects.toThrow(/contentId/);

      registry.getAdapter.mockReturnValue({});
      prisma.marketplaceListing.findUnique.mockResolvedValue(listing());
      await expect(service.updateListingContent('lst-1', {})).rejects.toThrow(/desteklenmiyor/);
    });

    it('records the error on the listing when the platform rejects the update', async () => {
      registry.getAdapter.mockReturnValue({
        updateProductsBatch: jest
          .fn()
          .mockResolvedValue({ syncJobId: 'j', externalBatchId: '', submittedCount: 1, status: 'FAILED', errorMessage: 'Başlık geçersiz' }),
      });
      prisma.marketplaceListing.findUnique.mockResolvedValue(listing());
      await expect(service.updateListingContent('lst-1', {})).rejects.toThrow(/Başlık geçersiz/);
      expect(prisma.marketplaceListing.update).toHaveBeenCalledWith({
        where: { id: 'lst-1' },
        data: { lastError: 'Başlık geçersiz' },
      });
    });
  });

  it('records content update rejections as errors without changing the listing status', async () => {
    prisma.marketplaceSyncJob.findMany.mockResolvedValue([
      {
        id: 'job-c',
        accountId: 'acc-1',
        jobType: 'TRENDYOL_CONTENT_UPDATE',
        externalBatchId: 'b-1',
        payloadSummary: { barcodes: ['8690000000012'] },
        account: { channel: MarketplaceChannel.TRENDYOL },
      },
    ]);
    registry.getAdapter.mockReturnValue({
      getBatchStatus: jest.fn().mockResolvedValue({
        status: 'COMPLETED',
        itemResults: [{ barcode: '8690000000012', success: false, errorMessage: 'Başlık çok uzun' }],
      }),
    });
    prisma.marketplaceListing.updateMany.mockResolvedValue({ count: 1 });

    await service.pollSubmittedJobs();

    expect(prisma.marketplaceListing.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.marketplaceListing.updateMany).toHaveBeenCalledWith({
      where: { accountId: 'acc-1', OR: [{ externalBarcode: '8690000000012' }, { externalSku: '8690000000012' }] },
      data: { lastError: 'İçerik güncellemesi reddedildi: Başlık çok uzun' },
    });
  });
});
