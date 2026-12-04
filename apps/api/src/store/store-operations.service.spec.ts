import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { StoreTransferDirection } from '@prisma/client';
import { AuthUser } from '../auth/decorators';
import { StoreOperationsService } from './store-operations.service';

describe('StoreOperationsService', () => {
  const ctx = { userId: 'u1', ip: '127.0.0.1', userAgent: 'jest' };
  const staff: AuthUser = { id: 'u-store', email: 's@t', fullName: 'Mağaza', permissions: ['store.read', 'store.stock_request', 'store.count'] };
  const hq: AuthUser = { id: 'u-hq', email: 'h@t', fullName: 'Depo', permissions: ['store.read', 'store.manage', 'store.stock_request', 'store.count_manage'] };
  const store = { id: 's1', warehouseId: 'w1' };

  let svc: StoreOperationsService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      physicalStore: { findUnique: jest.fn().mockResolvedValue(store) },
      storeStockRequest: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn().mockResolvedValue(0), create: jest.fn() },
      storeStockCount: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn(), create: jest.fn(), count: jest.fn().mockResolvedValue(0) },
      storeStockCountEntry: { findUnique: jest.fn(), create: jest.fn() },
      user: { count: jest.fn().mockResolvedValue(1) },
      unit: { findFirst: jest.fn(), count: jest.fn() },
      productBarcode: { count: jest.fn().mockResolvedValue(0) },
      storeStockCountScan: { create: jest.fn() },
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
    };
    svc = new StoreOperationsService(prisma, { log: jest.fn() } as any);
  });

  describe('ürün talebi (EAN / ERP seri)', () => {
    it('mağaza personeli depo→mağaza yönünde (STORE_TO_HQ) talep açamaz', async () => {
      await expect(
        svc.createStockRequest('s1', { direction: StoreTransferDirection.STORE_TO_HQ, items: [{ code: '869000', quantity: 1 }] }, staff, ctx),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('EAN satırını kaynak stoktaki adetle doğrular', async () => {
      prisma.unit.findFirst.mockImplementation(async (args: any) =>
        args.where.erpSerial ? null : { variantId: 'v1', variant: { product: { name: 'Kulaklık' } } },
      );
      prisma.unit.count.mockResolvedValue(2);
      await expect(
        svc.createStockRequest('s1', { direction: StoreTransferDirection.HQ_TO_STORE, items: [{ code: '869000', quantity: 3 }] }, staff, ctx),
      ).rejects.toThrow('2 adet var, 3 adet talep edildi');
    });

    it('bilinmeyen kod reddedilir (serbest metin kabul edilmez)', async () => {
      prisma.unit.findFirst.mockResolvedValue(null);
      prisma.unit.count.mockResolvedValue(0);
      await expect(
        svc.createStockRequest('s1', { direction: StoreTransferDirection.HQ_TO_STORE, items: [{ code: 'Siyah kulaklık', quantity: 1 }] }, staff, ctx),
      ).rejects.toThrow('geçerli bir EAN barkodu veya ERP seri numarası değil');
    });

    it('EAN ve ERP seri satırlarıyla çoklu talep oluşturur; aynı EAN birleştirilir', async () => {
      prisma.unit.findFirst.mockImplementation(async (args: any) => {
        if (args.where.erpSerial) {
          return args.where.erpSerial.equals === '1000000243'
            ? { id: 'u243', erpSerial: '1000000243', variantId: 'v2', variant: { product: { name: 'Buds' } } }
            : null;
        }
        return { variantId: 'v1', variant: { product: { name: 'Kulaklık' } } };
      });
      prisma.unit.count.mockResolvedValue(5);
      prisma.storeStockRequest.create.mockResolvedValue({ id: 'r1', requestNo: 'TLP-1', items: [] });
      await svc.createStockRequest(
        's1',
        {
          direction: StoreTransferDirection.HQ_TO_STORE,
          items: [{ code: '869000', quantity: 1 }, { code: '1000000243', quantity: 1 }, { code: '869000', quantity: 2 }],
        },
        staff,
        ctx,
      );
      const lines = prisma.storeStockRequest.create.mock.calls[0][0].data.items.create;
      expect(lines).toEqual([
        expect.objectContaining({ ean: '869000', unitId: null, quantity: 3, description: 'Kulaklık · EAN 869000' }),
        expect.objectContaining({ ean: null, unitId: 'u243', quantity: 1 }),
      ]);
    });

    it('depodan mağazaya talepte yalnızca mağazanın kabul ettiği kalite dereceleri sayılır', async () => {
      prisma.physicalStore.findUnique.mockResolvedValue({ ...store, allowedGrades: ['C', 'D'] });
      prisma.unit.findFirst.mockResolvedValue(null);
      prisma.unit.count.mockResolvedValue(0);
      await expect(
        svc.createStockRequest('s1', { direction: StoreTransferDirection.HQ_TO_STORE, items: [{ code: '869000', quantity: 1 }] }, staff, ctx),
      ).rejects.toBeInstanceOf(BadRequestException);
      const where = prisma.unit.count.mock.calls[0][0].where.AND[0];
      expect(where.qcGrade).toEqual({ in: ['C', 'D'] });
    });

    it('mağazanın depodan talebini mağaza personeli reddedemez', async () => {
      prisma.storeStockRequest.findUnique.mockResolvedValue({ id: 'r1', status: 'OPEN', direction: 'HQ_TO_STORE' });
      await expect(svc.rejectStockRequest('r1', { responseNote: 'yok' }, staff, ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('stok sayımı', () => {
    const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

    it('bitiş başlangıçtan önce ise reddeder', async () => {
      await expect(
        svc.createCount('s1', { title: 'Aylık', startsAt: future(48), endsAt: future(24), assigneeIds: ['u-store'] }, hq, ctx),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('çakışan sayımı reddeder', async () => {
      prisma.storeStockCount.findFirst.mockResolvedValue({ countNo: 'SYM-1' });
      await expect(
        svc.createCount('s1', { title: 'Aylık', startsAt: future(24), endsAt: future(48), assigneeIds: ['u-store'] }, hq, ctx),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('atanmamış personel okutamaz', async () => {
      prisma.storeStockCount.findUnique.mockResolvedValue({ id: 'c1', status: 'SCHEDULED', assigneeIds: ['baska'], store, startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 1e6) });
      await expect(svc.scanCount('c1', { erpSerial: 'X1' }, staff)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('süre dışında okutma reddedilir', async () => {
      prisma.storeStockCount.findUnique.mockResolvedValue({ id: 'c1', status: 'SCHEDULED', assigneeIds: ['u-store'], store, startsAt: new Date(Date.now() + 1e7), endsAt: new Date(Date.now() + 2e7) });
      await expect(svc.scanCount('c1', { erpSerial: 'X1' }, staff)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('mağaza stoğundaki ürünü beklenen, dışarıdakini fazla olarak işaretler; tekrar okutmada duplicate döner', async () => {
      prisma.storeStockCount.findUnique.mockResolvedValue({ id: 'c1', status: 'SCHEDULED', assigneeIds: ['u-store'], store, startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 1e6) });
      prisma.storeStockCountEntry.findUnique.mockResolvedValue(null);
      prisma.unit.findFirst.mockResolvedValueOnce({ id: 'un1', erpSerial: 'X1', status: 'SELLABLE', locationId: 'l1', location: { warehouseId: 'w1', type: 'STORE_SHELF' }, variant: null });
      expect(await svc.scanCount('c1', { erpSerial: 'X1' }, staff)).toMatchObject({ duplicate: false, isExpected: true });
      prisma.unit.findFirst.mockResolvedValueOnce({ id: 'un2', erpSerial: 'X2', status: 'SELLABLE', locationId: 'l9', location: { warehouseId: 'w-hq', type: 'SELLABLE_SHELF' }, variant: null });
      expect(await svc.scanCount('c1', { erpSerial: 'X2' }, staff)).toMatchObject({ isExpected: false });
      prisma.storeStockCountEntry.findUnique.mockResolvedValue({ isExpected: true });
      prisma.unit.findFirst.mockResolvedValueOnce({ id: 'un1', erpSerial: 'X1', status: 'SELLABLE', location: null, variant: null });
      expect(await svc.scanCount('c1', { erpSerial: 'X1' }, staff)).toMatchObject({ duplicate: true });
      prisma.unit.findFirst.mockResolvedValueOnce(null);
      await expect(svc.scanCount('c1', { erpSerial: 'YOK' }, staff)).rejects.toThrow('bulunamayan');
      expect(prisma.storeStockCountScan.create.mock.calls.map((c: any[]) => c[0].data.result)).toEqual(['COUNTED', 'EXTRA', 'DUPLICATE', 'NOT_FOUND']);
    });
  });
});
