import { MarketplaceChannel } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceMappingService } from './marketplace-mapping.service';

describe('MarketplaceMappingService', () => {
  let prisma: {
    marketplaceAccount: { findUnique: jest.Mock };
    category: { findUnique: jest.Mock };
    marketplaceCategoryMapping: { upsert: jest.Mock; findUnique: jest.Mock };
    marketplaceAttributeMapping: { deleteMany: jest.Mock; createMany: jest.Mock; findMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let registry: { getAdapter: jest.Mock };
  let service: MarketplaceMappingService;

  beforeEach(() => {
    prisma = {
      marketplaceAccount: { findUnique: jest.fn() },
      category: { findUnique: jest.fn() },
      marketplaceCategoryMapping: { upsert: jest.fn(), findUnique: jest.fn() },
      marketplaceAttributeMapping: {
        deleteMany: jest.fn(),
        createMany: jest.fn(),
        findMany: jest.fn(),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    registry = { getAdapter: jest.fn() };
    service = new MarketplaceMappingService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  it('flattens and filters external category tree', async () => {
    prisma.marketplaceAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      channel: MarketplaceChannel.N11,
    });
    registry.getAdapter.mockReturnValue({
      getCategories: jest.fn().mockResolvedValue([
        {
          externalCategoryId: '10',
          name: 'Elektronik',
          children: [
            { externalCategoryId: '101', name: 'Cep Telefonu', children: [] },
            { externalCategoryId: '102', name: 'Kulaklık', children: [] },
          ],
        },
      ]),
    });

    const all = await service.fetchExternalCategories('acc-1');
    expect(all).toHaveLength(3);
    expect(all[1]).toEqual({
      externalCategoryId: '101',
      name: 'Cep Telefonu',
      path: 'Elektronik > Cep Telefonu',
      isLeaf: true,
    });

    const filtered = await service.fetchExternalCategories('acc-1', 'kulak');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].externalCategoryId).toBe('102');
  });

  it('upserts attribute mappings inside a transaction', async () => {
    prisma.marketplaceCategoryMapping.findUnique.mockResolvedValue({ id: 'cm-1' });
    prisma.marketplaceAttributeMapping.findMany.mockResolvedValue([
      { externalAttributeId: '452', externalAttributeName: 'Dahili Hafıza', isRequired: true },
    ]);

    const res = await service.upsertAttributeMappings(
      'cm-1',
      [{ externalAttributeId: '452', externalAttributeName: 'Dahili Hafıza', isRequired: true, erpAttributeKey: 'storage' }],
      {},
    );

    expect(prisma.marketplaceAttributeMapping.deleteMany).toHaveBeenCalledWith({ where: { categoryMappingId: 'cm-1' } });
    expect(prisma.marketplaceAttributeMapping.createMany).toHaveBeenCalledTimes(1);
    expect(res).toHaveLength(1);
  });
});
