import { BadRequestException } from '@nestjs/common';
import {
  LocationType,
  MarketplaceChannel,
  MarketplaceOrderStatus,
  MarketplacePackageStatus,
  QcGrade,
  UnitStatus,
} from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { MarketplaceOrderService } from './marketplace-order.service';

describe('MarketplaceOrderService', () => {
  let prisma: Record<string, any>;
  let stockSvc: { syncAffectedListings: jest.Mock };
  let registry: { getAdapter: jest.Mock };
  let service: MarketplaceOrderService;

  beforeEach(() => {
    prisma = {
      marketplaceOrder: { findUnique: jest.fn(), update: jest.fn() },
      marketplacePackage: {
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        count: jest.fn(),
      },
      marketplaceShipment: { upsert: jest.fn(), updateMany: jest.fn() },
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
    registry = { getAdapter: jest.fn().mockReturnValue({}) };
    service = new MarketplaceOrderService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      stockSvc as unknown as MarketplaceStockService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  const packedPackage = (overrides: Record<string, unknown> = {}) => ({
    id: 'pkg-1',
    orderId: 'ord-1',
    externalPackageId: 'HB-PKG-777',
    status: MarketplacePackageStatus.PACKED,
    carrierCode: null,
    trackingNumber: 'TRK-999',
    shipment: null,
    order: { accountId: 'acc-1', externalOrderId: 'EXT-1', account: { channel: MarketplaceChannel.HEPSIBURADA } },
    items: [
      {
        allocations: [{ id: 'alloc-1', unitId: 'u-1', unit: { id: 'u-1', locationId: 'loc-1' } }],
      },
    ],
    ...overrides,
  });

  const orderWithLines = (channel: MarketplaceChannel) => ({
    id: 'ord-1',
    accountId: 'acc-1',
    externalOrderId: 'EXT-1',
    externalOrderNumber: 'EXT-1',
    account: { channel, storeName: 'Mağaza' },
    items: [
      {
        id: 'item-1',
        productName: 'Telefon',
        quantity: 2,
        cancelledQty: 0,
        externalLineId: '9001',
        variantId: 'var-1',
        listing: null,
        package: { externalPackageId: 'PKG-55' },
        allocations: [],
      },
    ],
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
    prisma.marketplacePackage.findUnique.mockResolvedValue(packedPackage());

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

  it('notifies the marketplace after shipping and marks the shipment NOTIFIED', async () => {
    const notifyShipment = jest.fn().mockResolvedValue({ notified: true });
    registry.getAdapter.mockReturnValue({ notifyShipment });
    prisma.marketplacePackage.findUnique.mockResolvedValue(packedPackage());

    const res = await service.shipPackage('pkg-1', { trackingNumber: 'TRK-999' }, { userId: 'usr-1' });

    expect(notifyShipment).toHaveBeenCalledWith(
      'acc-1',
      expect.objectContaining({ externalPackageId: 'HB-PKG-777', trackingNumber: 'TRK-999' }),
    );
    expect(prisma.marketplaceShipment.updateMany).toHaveBeenCalledWith({
      where: { packageId: 'pkg-1' },
      data: expect.objectContaining({ status: 'NOTIFIED', notifyError: null }),
    });
    expect(res.platformNotified).toBe(true);
  });

  it('keeps the local shipment when the marketplace notification fails', async () => {
    registry.getAdapter.mockReturnValue({
      notifyShipment: jest.fn().mockRejectedValue(new BadRequestException('HTTP 500')),
    });
    prisma.marketplacePackage.findUnique.mockResolvedValue(packedPackage());

    const res = await service.shipPackage('pkg-1', {}, { userId: 'usr-1' });

    expect(res.status).toBe(MarketplacePackageStatus.SHIPPED);
    expect(res.platformNotified).toBe(false);
    expect(prisma.marketplaceShipment.updateMany).toHaveBeenCalledWith({
      where: { packageId: 'pkg-1' },
      data: { status: 'NOTIFY_FAILED', notifyError: 'HTTP 500' },
    });
  });

  it('does not notify the marketplace for placeholder package ids', async () => {
    const notifyShipment = jest.fn();
    registry.getAdapter.mockReturnValue({ notifyShipment });
    prisma.marketplacePackage.findUnique.mockResolvedValue(packedPackage({ externalPackageId: 'EXT-1-PKG-1' }));

    const res = await service.shipPackage('pkg-1', {}, { userId: 'usr-1' });
    expect(notifyShipment).not.toHaveBeenCalled();
    expect(res.platformNotified).toBe(false);
  });

  it('sends seller cancellation to the marketplace grouped by package before cancelling locally', async () => {
    const cancelOrderLines = jest.fn().mockResolvedValue(undefined);
    registry.getAdapter.mockReturnValue({ cancelOrderLines });
    prisma.marketplaceOrder.findUnique.mockResolvedValue(orderWithLines(MarketplaceChannel.TRENDYOL));

    const res = await service.cancelOrder('ord-1', { userId: 'usr-1' }, undefined, { reasonCode: '500' });

    expect(cancelOrderLines).toHaveBeenCalledWith('acc-1', {
      externalOrderId: 'EXT-1',
      externalPackageId: 'PKG-55',
      lines: [{ externalLineId: '9001', quantity: 2 }],
      reasonCode: '500',
      note: undefined,
    });
    expect(res.platformNotified).toBe(true);
    expect(prisma.marketplaceOrder.update).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: MarketplaceOrderStatus.CANCELLED },
    });
  });

  it('aborts the local cancel when the marketplace rejects it', async () => {
    registry.getAdapter.mockReturnValue({
      cancelOrderLines: jest.fn().mockRejectedValue(new BadRequestException('Paket kargoda')),
    });
    prisma.marketplaceOrder.findUnique.mockResolvedValue(orderWithLines(MarketplaceChannel.TRENDYOL));

    await expect(service.cancelOrder('ord-1', { userId: 'usr-1' })).rejects.toThrow('Paket kargoda');
    expect(prisma.marketplaceOrder.update).not.toHaveBeenCalled();
  });

  it('does not echo marketplace-originated cancellations back to the marketplace', async () => {
    const cancelOrderLines = jest.fn();
    registry.getAdapter.mockReturnValue({ cancelOrderLines });
    prisma.marketplaceOrder.findUnique.mockResolvedValue(orderWithLines(MarketplaceChannel.HEPSIBURADA));

    await service.cancelOrder('ord-1', {}, 'item-1', { notifyPlatform: false });

    expect(cancelOrderLines).not.toHaveBeenCalled();
    expect(prisma.marketplaceOrderItem.update).toHaveBeenCalledWith({
      where: { id: 'item-1' },
      data: { cancelledQty: 2 },
    });
  });

  it('pushes PICKING with remaining line quantities and skips placeholder packages', async () => {
    const updatePackageStatus = jest.fn().mockResolvedValue(undefined);
    registry.getAdapter.mockReturnValue({ updatePackageStatus });
    prisma.marketplaceOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      accountId: 'acc-1',
      externalOrderId: 'EXT-1',
      account: { channel: MarketplaceChannel.TRENDYOL },
      packages: [
        {
          externalPackageId: 'PKG-55',
          status: MarketplacePackageStatus.CREATED,
          items: [
            { externalLineId: '9001', quantity: 3, cancelledQty: 1 },
            { externalLineId: '9002', quantity: 1, cancelledQty: 1 },
          ],
        },
        {
          externalPackageId: 'EXT-1-PKG-1',
          status: MarketplacePackageStatus.CREATED,
          items: [{ externalLineId: '9003', quantity: 1, cancelledQty: 0 }],
        },
      ],
    });

    const res = await service.pushPackageStatus('ord-1', 'PICKING', {});

    expect(updatePackageStatus).toHaveBeenCalledTimes(1);
    expect(updatePackageStatus).toHaveBeenCalledWith('acc-1', {
      externalPackageId: 'PKG-55',
      status: 'PICKING',
      lines: [{ externalLineId: '9001', quantity: 2 }],
      invoiceNumber: undefined,
    });
    expect(res).toEqual({ pushed: true });
  });
});
