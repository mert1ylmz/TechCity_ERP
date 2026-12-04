import { BadRequestException } from '@nestjs/common';
import { MarketplaceChannel, MarketplaceInvoiceStatus } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';
import { MarketplaceInvoiceService } from './marketplace-invoice.service';

describe('MarketplaceInvoiceService', () => {
  let prisma: {
    marketplaceOrder: { findUnique: jest.Mock };
    marketplaceInvoice: { create: jest.Mock; findUnique: jest.Mock; update: jest.Mock };
  };
  let registry: { getAdapter: jest.Mock };
  let orderSvc: { pushPackageStatus: jest.Mock };
  let service: MarketplaceInvoiceService;

  beforeEach(() => {
    prisma = {
      marketplaceOrder: { findUnique: jest.fn() },
      marketplaceInvoice: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };
    registry = { getAdapter: jest.fn() };
    orderSvc = { pushPackageStatus: jest.fn().mockResolvedValue({ pushed: true }) };
    service = new MarketplaceInvoiceService(
      prisma as unknown as PrismaService,
      registry as unknown as AdapterRegistryService,
      { log: jest.fn() } as unknown as AuditService,
      orderSvc as unknown as MarketplaceOrderService,
    );
  });

  it('sends invoice link to marketplace and marks invoice SENT', async () => {
    const sendInvoiceLink = jest.fn().mockResolvedValue(undefined);
    registry.getAdapter.mockReturnValue({ sendInvoiceLink });
    prisma.marketplaceInvoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      packageId: 'pkg-1',
      invoiceNumber: 'EA202600001',
      publicUrl: 'https://cdn.techcity.local/invoices/ea202600001.pdf',
      createdAt: new Date('2026-11-26T10:00:00Z'),
      order: {
        accountId: 'acc-1',
        externalOrderId: 'ORD-100',
        account: { channel: MarketplaceChannel.TRENDYOL },
        packages: [{ id: 'pkg-1', externalPackageId: 'PKG-900' }],
      },
    });
    prisma.marketplaceInvoice.update.mockResolvedValue({
      id: 'inv-1',
      status: MarketplaceInvoiceStatus.SENT,
    });

    const res = await service.sendInvoiceToMarketplace('inv-1', { userId: 'usr-1' });
    expect(sendInvoiceLink).toHaveBeenCalledWith(
      'acc-1',
      expect.objectContaining({
        externalOrderId: 'ORD-100',
        externalPackageId: 'PKG-900',
        invoiceNumber: 'EA202600001',
      }),
    );
    expect(res.status).toBe(MarketplaceInvoiceStatus.SENT);
    expect(orderSvc.pushPackageStatus).toHaveBeenCalledWith(undefined, 'INVOICED', { userId: 'usr-1' }, 'EA202600001');
    expect(res.packageStatus).toEqual({ pushed: true });
  });

  it('keeps invoice SENT when the Invoiced package status push fails', async () => {
    registry.getAdapter.mockReturnValue({ sendInvoiceLink: jest.fn().mockResolvedValue(undefined) });
    orderSvc.pushPackageStatus.mockRejectedValue(new Error('Sipariş bulunamadı'));
    prisma.marketplaceInvoice.findUnique.mockResolvedValue({
      id: 'inv-3',
      orderId: 'ord-3',
      packageId: null,
      invoiceNumber: 'EA202600003',
      publicUrl: 'https://cdn.techcity.local/invoices/ea202600003.pdf',
      createdAt: new Date(),
      order: {
        accountId: 'acc-1',
        externalOrderId: 'ORD-103',
        account: { channel: MarketplaceChannel.TRENDYOL },
        packages: [{ id: 'pkg-3', externalPackageId: 'PKG-903' }],
      },
    });
    prisma.marketplaceInvoice.update.mockResolvedValue({ id: 'inv-3', status: MarketplaceInvoiceStatus.SENT });

    const res = await service.sendInvoiceToMarketplace('inv-3', {});
    expect(res.status).toBe(MarketplaceInvoiceStatus.SENT);
    expect(res.packageStatus).toEqual({ pushed: false, message: 'Sipariş bulunamadı' });
  });

  it('records FAILED status when adapter sendInvoiceLink throws', async () => {
    registry.getAdapter.mockReturnValue({
      sendInvoiceLink: jest.fn().mockRejectedValue(new BadRequestException('Upstream 503')),
    });
    prisma.marketplaceInvoice.findUnique.mockResolvedValue({
      id: 'inv-1',
      packageId: null,
      invoiceNumber: 'EA202600002',
      publicUrl: 'https://cdn.techcity.local/invoices/ea202600002.pdf',
      createdAt: new Date(),
      order: {
        accountId: 'acc-1',
        externalOrderId: 'ORD-101',
        account: { channel: MarketplaceChannel.HEPSIBURADA },
        packages: [{ id: 'pkg-2', externalPackageId: 'PKG-901' }],
      },
    });

    await expect(service.sendInvoiceToMarketplace('inv-1', {})).rejects.toThrow('Upstream 503');
    expect(prisma.marketplaceInvoice.update).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      data: { status: MarketplaceInvoiceStatus.FAILED, lastError: 'Upstream 503' },
    });
  });
});
