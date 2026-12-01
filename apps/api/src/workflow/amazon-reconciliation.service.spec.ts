import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AmazonReconciliationService } from './amazon-reconciliation.service';

describe('AmazonReconciliationService', () => {
  const ctx: any = { ip: '127.0.0.1', userAgent: 'jest' };
  const adminUser: any = { id: 'u-admin', email: 'a@t.local', fullName: 'Admin', permissions: ['batch.assign', 'user.manage'] };
  const purchaserUser: any = { id: 'u-sat', email: 's@t.local', fullName: 'Satınalma', permissions: ['batch.assign'] };

  it('5/6 koli senaryosu: teslim alınmayan mal faturada yer alırsa ödeme bloke edilir ve UNRECEIVED_BILLED davası açılır', async () => {
    const createdCases: any[] = [];
    const tx: any = {
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'batch-1',
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              barcodeCode: '8690001112223',
              expectedQty: 6,
              expectedUnitPrice: 1000,
              variant: { sku: 'SKU-1', product: { name: 'Test Ürün' }, barcodes: [] },
            },
          ],
        }),
      },
      supplierInvoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'inv-1' }),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'inv-1', ...data, items: [] })),
      },
      unit: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'u1', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
          { id: 'u2', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
          { id: 'u3', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
          { id: 'u4', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
          { id: 'u5', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
        ]),
        updateMany: jest.fn(),
      },
      supplierInvoiceItem: { create: jest.fn().mockResolvedValue({ id: 'ii-1' }) },
      reconciliationCase: {
        create: jest.fn().mockImplementation(({ data }: any) => {
          createdCases.push(data);
          return Promise.resolve({ id: `case-${createdCases.length}`, ...data });
        }),
      },
    };
    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new AmazonReconciliationService(prisma, audit);

    const res: any = await svc.reconcileInvoice(purchaserUser, ctx, 'batch-1', {
      invoiceNo: 'AMZ-INV-001',
      items: [{ barcodeCode: '8690001112223', productName: 'Test Ürün', billedQty: 6, billedUnitCost: 1000 }],
    });

    expect(res.paymentStatus).toBe('BLOCKED_UNRECEIVED_GOODS');
    expect(Number(res.disputedAmount)).toBe(1000);
    expect(createdCases.some((c) => c.caseType === 'UNRECEIVED_BILLED')).toBe(true);
  });

  it('Fiyat farkı %10 (100 -> 110 TL) ve Sistem Yöneticisi olmayan kullanıcı onaylayamaz', async () => {
    const createdCases: any[] = [];
    const tx: any = {
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'batch-1',
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              barcodeCode: '8690001112223',
              expectedQty: 2,
              expectedUnitPrice: 100,
              variant: { sku: 'SKU-1', product: { name: 'Test Ürün' }, barcodes: [] },
            },
          ],
        }),
      },
      supplierInvoice: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'inv-2' }),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'inv-2', ...data, items: [] })),
      },
      unit: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'u1', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
          { id: 'u2', purchaseBatchItemId: 'item-1', variantId: 'var-1', barcodeCode: '8690001112223' },
        ]),
        updateMany: jest.fn(),
      },
      supplierInvoiceItem: { create: jest.fn().mockResolvedValue({ id: 'ii-2' }) },
      reconciliationCase: {
        create: jest.fn().mockImplementation(({ data }: any) => {
          createdCases.push(data);
          return Promise.resolve({ id: 'case-pv', ...data });
        }),
        findUnique: jest.fn().mockResolvedValue({ id: 'case-pv', caseType: 'PRICE_VARIANCE', invoiceId: 'inv-2' }),
      },
    };
    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new AmazonReconciliationService(prisma, audit);

    const res: any = await svc.reconcileInvoice(adminUser, ctx, 'batch-1', {
      invoiceNo: 'AMZ-INV-002',
      tolerancePercent: 1,
      items: [{ barcodeCode: '8690001112223', productName: 'Test Ürün', billedQty: 2, billedUnitCost: 110 }],
    });

    expect(res.paymentStatus).toBe('BLOCKED_PRICE_VARIANCE');
    expect(Number(res.disputedAmount)).toBe(20);
    expect(createdCases[0].caseType).toBe('PRICE_VARIANCE');

    await expect(
      svc.resolveCase(purchaserUser, ctx, 'case-pv', { decision: 'APPROVE', note: 'Onay' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('Aynı Amazon raporu iki kez yüklenirse çift kayıt engellenir', async () => {
    const tx: any = {
      purchaseBatch: { findUnique: jest.fn().mockResolvedValue({ id: 'batch-1', items: [] }) },
      amazonReportImport: { findUnique: jest.fn().mockResolvedValue({ id: 'existing-rep' }) },
    };
    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const audit: any = { log: jest.fn() };
    const svc = new AmazonReconciliationService(prisma, audit);

    await expect(
      svc.importReport(purchaserUser, ctx, 'batch-1', {
        reportType: 'WAYBILL',
        fileName: 'irsaliye.csv',
        rows: [{ packageBarcode: 'PKG-1', qty: 5 }],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
