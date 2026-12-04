import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { AuthUser } from '../auth/decorators';
import { StoreTransferFlowService } from './store-transfer-flow.service';

describe('StoreTransferFlowService (okutmalı sevkiyat süreci)', () => {
  const ctx = { userId: 'x', ip: '127.0.0.1', userAgent: 'jest' };
  const depocu: AuthUser = { id: 'u-depo', email: 'd@t', fullName: 'Depocu', permissions: ['store.read', 'store.manage', 'store.carry'] };
  const carrier: AuthUser = { id: 'u-carrier', email: 'c@t', fullName: 'Şoför', permissions: ['store.read', 'store.carry'] };
  const magaza: AuthUser = { id: 'u-store', email: 's@t', fullName: 'Mağaza', permissions: ['store.read', 'store.transfer'] };
  const store = { id: 's1', warehouseId: 'w-store', allowedGrades: ['C', 'D'] };

  let svc: StoreTransferFlowService;
  let prisma: any;
  let transfer: any;

  const hqUnit = (over: any = {}) => ({
    id: 'u1',
    erpSerial: '1000000229',
    status: 'SELLABLE',
    qcGrade: 'C',
    locationId: 'loc-hq',
    barcodeCode: '194644199555',
    originalBarcodeCode: null,
    location: { id: 'loc-hq', code: 'RAF', type: 'SELLABLE_SHELF', warehouseId: 'w-hq', warehouse: { category: 'SELLABLE' } },
    variant: { sku: 'SKU', product: { name: 'Anker' }, barcodes: [] },
    ...over,
  });

  beforeEach(() => {
    transfer = {
      id: 't1',
      transferNo: 'TRF-1',
      storeId: 's1',
      direction: 'HQ_TO_STORE',
      status: 'PREPARING',
      carrierId: null,
      arrivedAt: null,
      requestId: null,
      request: null,
      store,
      items: [],
    };
    prisma = {
      storeTransfer: { findUnique: jest.fn(async () => transfer), update: jest.fn(async (a: any) => ({ ...transfer, ...a.data })), count: jest.fn() },
      storeTransferItem: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
      storeTransferEvent: { create: jest.fn() },
      storeStockRequest: { update: jest.fn() },
      unit: { findFirst: jest.fn(), count: jest.fn().mockResolvedValue(0), findMany: jest.fn(), findUnique: jest.fn().mockResolvedValue({ locationId: 'transit' }), update: jest.fn() },
      stockMovement: { create: jest.fn() },
      location: { findUnique: jest.fn() },
      user: { findFirst: jest.fn() },
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
    };
    const storeSvc = { ensureTransitLocation: jest.fn().mockResolvedValue({ id: 'transit' }) };
    svc = new StoreTransferFlowService(prisma, { log: jest.fn() } as any, storeSvc as any);
  });

  const events = () => prisma.storeTransferEvent.create.mock.calls.map((c: any[]) => c[0].data.eventType);

  describe('hazırlık okutma', () => {
    it('mağazaya giden sevkiyatı mağaza personeli hazırlayamaz', async () => {
      await expect(svc.scan('t1', { stage: 'PREPARE', code: '1000000229' }, magaza)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('EAN okutulursa ERP seri etiketi istenir', async () => {
      prisma.unit.findFirst.mockResolvedValue(null);
      prisma.unit.count.mockResolvedValue(4);
      await expect(svc.scan('t1', { stage: 'PREPARE', code: '194644199555' }, depocu)).rejects.toThrow('ERP seri etiketini');
    });

    it('talepteki EAN ile eşleşen ürünü talep satırına bağlar ve olay kaydı yazar', async () => {
      transfer.requestId = 'r1';
      transfer.request = { items: [{ id: 'line1', ean: '194644199555', unitId: null, quantity: 1 }] };
      prisma.unit.findFirst.mockResolvedValue(hqUnit());
      await svc.scan('t1', { stage: 'PREPARE', code: '1000000229' }, depocu);
      expect(prisma.storeTransferItem.create.mock.calls[0][0].data).toMatchObject({ unitId: 'u1', requestItemId: 'line1', preparedById: 'u-depo', fromLocationId: 'loc-hq' });
      expect(events()).toEqual(['PREPARE_SCAN']);
    });

    it('talepte olmayan ürün reddedilir', async () => {
      transfer.request = { items: [{ id: 'line1', ean: '999', unitId: null, quantity: 1 }] };
      prisma.unit.findFirst.mockResolvedValue(hqUnit());
      await expect(svc.scan('t1', { stage: 'PREPARE', code: '1000000229' }, depocu)).rejects.toThrow('talepte yok');
    });

    it('mağazaya uygun olmayan kalite derecesi reddedilir', async () => {
      prisma.unit.findFirst.mockResolvedValue(hqUnit({ qcGrade: 'A' }));
      await expect(svc.scan('t1', { stage: 'PREPARE', code: '1000000229' }, depocu)).rejects.toThrow('kalite derecesi');
    });

    it('başka aktif sevkiyattaki ürün reddedilir', async () => {
      prisma.unit.findFirst.mockResolvedValue(hqUnit());
      prisma.storeTransferItem.findFirst.mockResolvedValue({ transfer: { transferNo: 'TRF-9' } });
      await expect(svc.scan('t1', { stage: 'PREPARE', code: '1000000229' }, depocu)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  it('talepten eksik hazırlanan sevkiyat açıklamasız hazır işaretlenemez', async () => {
    transfer.request = { items: [{ id: 'line1', quantity: 3 }] };
    transfer.items = [{ id: 'i1', unitId: 'u1' }];
    await expect(svc.markReady('t1', {}, depocu, ctx)).rejects.toThrow('2 adet eksik');
    await svc.markReady('t1', { note: 'Depoda 1 adet kaldı' }, depocu, ctx);
    expect(prisma.storeTransfer.update.mock.calls[0][0].data).toMatchObject({ status: 'READY', preparedById: 'u-depo' });
  });

  describe('taşıyıcı personel', () => {
    beforeEach(() => {
      transfer.status = 'HANDOVER_PENDING';
      transfer.carrierId = 'u-carrier';
      transfer.items = [
        { id: 'i1', unitId: 'u1', fromLocationId: 'loc-hq', carrierScannedAt: new Date() },
        { id: 'i2', unitId: 'u2', fromLocationId: 'loc-hq', carrierScannedAt: null },
      ];
    });

    it('atanmamış personel okutamaz', async () => {
      prisma.unit.findFirst.mockResolvedValue(hqUnit({ id: 'u2' }));
      await expect(svc.scan('t1', { stage: 'CARRIER', code: 'x' }, { ...carrier, id: 'baska' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('tüm ürünler okutulmadan teslim alamaz', async () => {
      await expect(svc.carrierAccept('t1', carrier, ctx)).rejects.toThrow('1 ürün okutulmadı');
    });

    it('teslim alınca ürünler yola (transit) taşınır ve stok hareketi yazılır', async () => {
      transfer.items[1].carrierScannedAt = new Date();
      prisma.unit.findMany.mockResolvedValue([
        { id: 'u1', erpSerial: 'A', status: 'SELLABLE', locationId: 'loc-hq' },
        { id: 'u2', erpSerial: 'B', status: 'SELLABLE', locationId: 'loc-hq' },
      ]);
      await svc.carrierAccept('t1', carrier, ctx);
      expect(prisma.unit.update).toHaveBeenCalledTimes(2);
      expect(prisma.unit.update.mock.calls[0][0].data.locationId).toBe('transit');
      expect(prisma.stockMovement.create).toHaveBeenCalledTimes(2);
      expect(prisma.storeTransfer.update.mock.calls[0][0].data.status).toBe('CARRIER_ACCEPTED');
      expect(events()).toEqual(['CARRIER_ACCEPTED']);
    });

    it('hazırlıktan sonra satılan ürün varsa teslim alma engellenir', async () => {
      transfer.items[1].carrierScannedAt = new Date();
      prisma.unit.findMany.mockResolvedValue([
        { id: 'u1', erpSerial: 'A', status: 'SELLABLE', locationId: 'loc-hq' },
        { id: 'u2', erpSerial: 'B', status: 'SOLD', locationId: 'loc-hq' },
      ]);
      await expect(svc.carrierAccept('t1', carrier, ctx)).rejects.toThrow('B');
    });
  });

  describe('mağazada teslim alma', () => {
    beforeEach(() => {
      transfer.status = 'ARRIVED';
      transfer.requestId = 'r1';
      transfer.items = [
        { id: 'i1', unitId: 'u1', receiveScannedAt: new Date(), receivedAt: null },
        { id: 'i2', unitId: 'u2', receiveScannedAt: null, receivedAt: null },
      ];
      prisma.location.findUnique.mockResolvedValue({ id: 'shelf', code: 'VTR-1', isActive: true, type: 'STORE_SHELF', warehouseId: 'w-store', warehouse: { category: 'PHYSICAL_STORE' } });
    });

    it('depocu mağazaya gelen sevkiyatı teslim alamaz (varış tarafı yetkisi)', async () => {
      await expect(svc.completeReceive('t1', { targetLocationId: 'shelf' }, depocu, ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('eksik ürün varsa açıklama ister; açıklamayla kısmi teslim alır', async () => {
      await expect(svc.completeReceive('t1', { targetLocationId: 'shelf' }, magaza, ctx)).rejects.toThrow('1 ürün okutulmadı');
      await svc.completeReceive('t1', { targetLocationId: 'shelf', note: 'Kutu hasarlı geldi' }, magaza, ctx);
      expect(prisma.storeTransfer.update.mock.calls[0][0].data.status).toBe('PARTIALLY_RECEIVED');
      expect(prisma.storeStockRequest.update).not.toHaveBeenCalled();
    });

    it('tamamı okutulunca RECEIVED olur ve talep karşılandı işaretlenir', async () => {
      transfer.items[1].receiveScannedAt = new Date();
      await svc.completeReceive('t1', { targetLocationId: 'shelf' }, magaza, ctx);
      expect(prisma.storeTransfer.update.mock.calls[0][0].data).toMatchObject({ status: 'RECEIVED', receivedById: 'u-store' });
      expect(prisma.storeStockRequest.update.mock.calls[0][0].data.status).toBe('FULFILLED');
      expect(events()).toEqual(['RECEIVED']);
    });
  });

  it('yola çıkmış sevkiyat iptal edilemez', async () => {
    transfer.status = 'DISPATCHED';
    transfer.carrierId = 'u-carrier';
    await expect(svc.cancel('t1', { reason: 'vazgeçildi' }, depocu, ctx)).rejects.toBeInstanceOf(ConflictException);
  });

  it('personele teslimde taşıma yetkisi olmayan kullanıcı seçilemez', async () => {
    transfer.status = 'READY';
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(svc.handover('t1', { carrierId: '00000000-0000-0000-0000-000000000000' }, depocu, ctx)).rejects.toBeInstanceOf(BadRequestException);
  });
});
