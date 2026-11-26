import { LocationType, MarketplaceChannel, MarketplaceReturnStatus, QcGrade, UnitStatus } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceReturnService } from './marketplace-return.service';

describe('MarketplaceReturnService', () => {
  let prisma: Record<string, any>;
  let registry: { getAdapter: jest.Mock };
  let stockSvc: { syncAffectedListings: jest.Mock };
  let service: MarketplaceReturnService;

  beforeEach(() => {
    prisma = {
      marketplaceReturn: { findUnique: jest.fn(), update: jest.fn() },
      marketplaceReturnItem: { findUnique: jest.fn(), update: jest.fn() },
      unit: { findUnique: jest.fn(), update: jest.fn() },
      location: { findFirst: jest.fn() },
      stockMovement: { create: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    registry = { getAdapter: jest.fn() };
    stockSvc = { syncAffectedListings: jest.fn().mockResolvedValue([]) };
    service = new MarketplaceReturnService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  it('places returned unit into RETURN_QUARANTINE and creates RETURN_IN movement', async () => {
    prisma.marketplaceReturnItem.findUnique.mockResolvedValue({
      id: 'ri-1',
      returnId: 'ret-1',
      unitId: null,
      return: { externalClaimId: 'CLM-100' },
    });
    prisma.unit.findUnique.mockResolvedValue({
      id: 'u-1',
      erpSerial: '50001',
      locationId: null,
    });
    prisma.location.findFirst.mockResolvedValue({
      id: 'loc-q',
      code: 'IADE-01',
      type: LocationType.RETURN_QUARANTINE,
    });

    const res = await service.receiveReturnedUnit('ri-1', '50001', { userId: 'usr-1' });
    expect(res.status).toBe(UnitStatus.RETURN_QUARANTINE);
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { status: UnitStatus.RETURN_QUARANTINE, locationId: 'loc-q' },
    });
    expect(prisma.stockMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'RETURN_IN',
          refType: 'MARKETPLACE_RETURN',
          refId: 'ret-1',
        }),
      }),
    );
  });

  it('approves return and triggers restock sync when unit is SELLABLE after QC', async () => {
    prisma.marketplaceReturn.findUnique.mockResolvedValue({
      id: 'ret-1',
      accountId: 'acc-1',
      externalClaimId: 'CLM-100',
      account: { channel: MarketplaceChannel.N11 },
      items: [
        {
          id: 'ri-1',
          externalClaimItemId: null,
          unit: {
            id: 'u-1',
            status: UnitStatus.SELLABLE,
            qcGrade: QcGrade.A,
            variantId: 'var-1',
            variant: { equivalenceGroupId: 'grp-1' },
          },
        },
      ],
    });
    registry.getAdapter.mockReturnValue({});

    const res = await service.decideReturn('ret-1', { decision: 'APPROVED', note: 'Sağlam' }, {});
    expect(res.status).toBe(MarketplaceReturnStatus.DECIDED_APPROVED);
    expect(stockSvc.syncAffectedListings).toHaveBeenCalledWith('var-1', 'grp-1', {});
  });

  it('rejects return via adapter when adapter supports rejectReturn', async () => {
    const rejectReturn = jest.fn().mockResolvedValue(undefined);
    prisma.marketplaceReturn.findUnique.mockResolvedValue({
      id: 'ret-2',
      accountId: 'acc-1',
      externalClaimId: 'CLM-200',
      account: { channel: MarketplaceChannel.TRENDYOL },
      items: [{ id: 'ri-2', externalClaimItemId: 'ext-item-2', unit: null }],
    });
    registry.getAdapter.mockReturnValue({ rejectReturn });

    const res = await service.decideReturn(
      'ret-2',
      { decision: 'REJECTED', reasonCode: 'USED', note: 'Kutu açılmış ve hasarlı' },
      {},
    );
    expect(res.status).toBe(MarketplaceReturnStatus.DECIDED_REJECTED);
    expect(rejectReturn).toHaveBeenCalledWith(
      'acc-1',
      'CLM-200',
      ['ext-item-2'],
      'USED',
      'Kutu açılmış ve hasarlı',
    );
  });
});
