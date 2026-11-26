import { BadRequestException } from '@nestjs/common';
import { LocationType, MarketplacePackageStatus, QcGrade, UnitStatus } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceOrderService } from './marketplace-order.service';

describe('MarketplaceOrderService', () => {
  let prisma: Record<string, any>;
  let stockSvc: { syncAffectedListings: jest.Mock };
  let service: MarketplaceOrderService;

  beforeEach(() => {
    prisma = {
      marketplaceOrder: { findUnique: jest.fn(), update: jest.fn() },
      marketplacePackage: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn() },
      marketplaceShipment: { upsert: jest.fn() },
      marketplaceOrderItem: { update: jest.fn() },
      orderUnitAllocation: { update: jest.fn(), updateMany: jest.fn(), create: jest.fn() },
      unit: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
      stockMovement: { create: jest.fn() },
      $transaction: jest.fn(async (arg: any) => {
        if (typeof arg === 'function') {
          return arg(prisma);
        }
        return Promise.all(arg);
      }),
    };
    stockSvc = { syncAffectedListings: jest.fn().mockResolvedValue([]) };
    service = new MarketplaceOrderService(
      prisma as unknown as PrismaService,
      {} as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  it('blocks packing when not all allocated units are PICKED', async () => {
    prisma.marketplacePackage.findUnique.mockResolvedValue({
      id: 'pkg-1',
      orderId: 'ord-1',
      items: [
        {
          quantity: 1,
          cancelledQty: 0,
          allocations: [{ id: 'alloc-1', unitId: 'u-1', pickedAt: null }],
        },
      ],
    });

    await expect(service.packPackage('pkg-1', {})).rejects.toThrow(BadRequestException);
  });

  it('blocks picking a unit with disallowed QcGrade', async () => {
    prisma.marketplaceOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      account: { defaultAllowedGrades: [QcGrade.A] },
      items: [
        {
          id: 'item-1',
          variantId: 'var-1',
          listing: { allowedGrades: [QcGrade.A] },
          allocations: [{ id: 'alloc-1', unitId: 'u-c', pickedAt: null }],
        },
      ],
    });
    prisma.unit.findUnique.mockResolvedValue({
      id: 'u-c',
      erpSerial: '10001',
      qcGrade: QcGrade.C,
      status: UnitStatus.RESERVED,
      variantId: 'var-1',
      variant: { id: 'var-1', sku: 'SKU-1' },
      location: { type: LocationType.SELLABLE_SHELF },
    });

    await expect(service.pickUnit('ord-1', '10001', {})).rejects.toThrow(/Kalite kontrol engeli/);
  });

  it('performs atomic Picker Swap when scanning another SELLABLE unit of the same variant', async () => {
    prisma.marketplaceOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      account: { defaultAllowedGrades: [QcGrade.A, QcGrade.B] },
      items: [
        {
          id: 'item-1',
          variantId: 'var-1',
          listing: { variantId: 'var-1', allowedGrades: [QcGrade.A, QcGrade.B] },
          allocations: [
            { id: 'alloc-old', unitId: 'u-old', pickedAt: null, unit: { erpSerial: '10001' } },
          ],
        },
      ],
    });
    prisma.unit.findUnique.mockResolvedValue({
      id: 'u-new',
      erpSerial: '10002',
      qcGrade: QcGrade.A,
      status: UnitStatus.SELLABLE,
      variantId: 'var-1',
      variant: { id: 'var-1', sku: 'SKU-1', equivalenceGroupId: null },
      location: { type: LocationType.SELLABLE_SHELF },
    });

    const res = await service.pickUnit('ord-1', '10002', { userId: 'usr-1' });
    expect(res.mode).toBe('PICKER_SWAP');
    expect(res.swappedFromSerial).toBe('10001');
    expect(res.erpSerial).toBe('10002');
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-old' },
      data: { status: UnitStatus.STAGING },
    });
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-new' },
      data: { status: UnitStatus.PICKED },
    });
  });

  it('ships a PACKED package and creates SALE_OUT StockMovement', async () => {
    prisma.marketplacePackage.findUnique.mockResolvedValue({
      id: 'pkg-1',
      orderId: 'ord-1',
      status: MarketplacePackageStatus.PACKED,
      carrierCode: null,
      trackingNumber: null,
      items: [
        {
          allocations: [{ id: 'alloc-1', unitId: 'u-1', unit: { id: 'u-1', locationId: 'loc-1' } }],
        },
      ],
    });

    const res = await service.shipPackage(
      'pkg-1',
      { carrierCode: 'ARAS', trackingNumber: 'TRK-999' },
      { userId: 'usr-1' },
    );
    expect(res.status).toBe(MarketplacePackageStatus.SHIPPED);
    expect(prisma.stockMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          unitId: 'u-1',
          type: 'SALE_OUT',
          refType: 'MARKETPLACE_PACKAGE',
          refId: 'pkg-1',
        }),
      }),
    );
  });
});
