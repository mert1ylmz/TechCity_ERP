import { BadRequestException } from '@nestjs/common';
import {
  LocationType,
  MovementType,
  QcGrade,
  StoreDiscountStatus,
  StoreSalePaymentMethod,
  StoreTransferDirection,
  StoreTransferStatus,
  UnitStatus,
} from '@prisma/client';
import { AuthUser } from '../auth/decorators';
import { DiscountReviewDecision } from './dto';
import { StoreService } from './store.service';

describe('StoreService (Fiziksel Mağaza Yönetimi)', () => {
  const auditCtx = { userId: 'user-admin', ip: '127.0.0.1', userAgent: 'jest' };
  const adminUser: AuthUser = {
    id: 'user-admin',
    email: 'admin@techcity.local',
    fullName: 'Sistem Yöneticisi',
    roles: ['Yönetici'],
    permissions: ['store.read', 'store.manage', 'store.sell', 'store.discount_request', 'store.discount_approve'],
  };
  const storeStaffUser: AuthUser = {
    id: 'user-store',
    email: 'magaza@techcity.local',
    fullName: 'Merve Mağaza',
    roles: ['Mağaza Personeli'],
    permissions: ['store.read', 'store.sell', 'store.discount_request'],
  };

  let svc: StoreService;
  let prisma: any;
  let audit: any;

  beforeEach(() => {
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    prisma = {
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
      physicalStore: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
      },
      warehouse: {
        findFirst: jest.fn(),
        create: jest.fn(),
        upsert: jest.fn(),
      },
      location: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        createMany: jest.fn(),
        create: jest.fn(),
        upsert: jest.fn(),
      },
      unit: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      storeTransfer: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      storeTransferItem: {
        update: jest.fn(),
      },
      storeSale: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
      },
      storeDiscountRequest: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      stockMovement: {
        create: jest.fn(),
      },
    };

    svc = new StoreService(prisma, audit);
  });

  it('creates a physical store with dedicated warehouse and STORE_BACKROOM + STORE_SHELF locations', async () => {
    prisma.physicalStore.findFirst.mockResolvedValue(null);
    prisma.warehouse.findFirst.mockResolvedValue(null);
    prisma.warehouse.create.mockResolvedValue({ id: 'wh-mag2', code: 'MAG-02', name: 'Kadıköy Şube Deposu' });
    prisma.physicalStore.create.mockResolvedValue({
      id: 'store-2',
      code: 'MAG-02',
      name: 'Kadıköy Şube',
      warehouseId: 'wh-mag2',
    });

    const result = await svc.createStore({ code: 'mag-02', name: 'Kadıköy Şube' }, auditCtx);

    expect(prisma.warehouse.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ code: 'MAG-02', category: 'PHYSICAL_STORE' }),
    });
    expect(prisma.location.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ warehouseId: 'wh-mag2', code: 'MAG02-DEPO', type: LocationType.STORE_BACKROOM }),
        expect.objectContaining({ warehouseId: 'wh-mag2', code: 'MAG02-VITRIN', type: LocationType.STORE_SHELF }),
      ],
    });
    expect(result.id).toBe('store-2');
    expect(audit.log).toHaveBeenCalled();
  });

  it('rejects HQ_TO_STORE transfer if unit is not on SELLABLE_SHELF in main warehouse', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({ id: 'store-1', warehouseId: 'wh-store-1' });
    prisma.unit.findMany.mockResolvedValue([
      {
        id: 'u-1',
        erpSerial: 'TC-1001',
        status: UnitStatus.SELLABLE,
        qcGrade: QcGrade.C,
        locationId: 'loc-store-backroom',
        location: {
          id: 'loc-store-backroom',
          type: LocationType.STORE_BACKROOM,
          warehouse: { category: 'PHYSICAL_STORE' },
        },
      },
    ]);

    await expect(
      svc.createTransfer(
        'store-1',
        { direction: StoreTransferDirection.HQ_TO_STORE, erpSerials: ['TC-1001'] },
        auditCtx,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects HQ_TO_STORE transfer if unit QC grade is A or B (not allowed in store)', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({
      id: 'store-1',
      warehouseId: 'wh-store-1',
      allowedGrades: ['C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5'],
    });
    prisma.unit.findMany.mockResolvedValue([
      {
        id: 'u-a',
        erpSerial: 'TC-A001',
        status: UnitStatus.SELLABLE,
        qcGrade: QcGrade.A,
        locationId: 'loc-hq-1',
        location: {
          id: 'loc-hq-1',
          type: LocationType.SELLABLE_SHELF,
          warehouse: { category: 'SELLABLE' },
        },
      },
    ]);

    await expect(
      svc.createTransfer(
        'store-1',
        { direction: StoreTransferDirection.HQ_TO_STORE, erpSerials: ['TC-A001'] },
        auditCtx,
      ),
    ).rejects.toThrow(/kalite derecesi/i);
  });

  it('dispatches HQ_TO_STORE transfer for Grade C unit and moves unit to IN_TRANSIT', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({
      id: 'store-1',
      warehouseId: 'wh-store-1',
      allowedGrades: ['C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5'],
    });
    prisma.unit.findMany.mockResolvedValue([
      {
        id: 'u-1',
        erpSerial: 'TC-1001',
        status: UnitStatus.SELLABLE,
        qcGrade: QcGrade.C,
        locationId: 'loc-hq-1',
        location: {
          id: 'loc-hq-1',
          type: LocationType.SELLABLE_SHELF,
          warehouse: { category: 'SELLABLE' },
        },
      },
    ]);
    prisma.location.findFirst.mockResolvedValue({ id: 'loc-transit', type: LocationType.IN_TRANSIT });
    prisma.storeTransfer.create.mockResolvedValue({
      id: 'trf-1',
      transferNo: 'TRF-20261202-00100',
      status: StoreTransferStatus.DISPATCHED,
      items: [{ unitId: 'u-1' }],
    });

    const trf = await svc.createTransfer(
      'store-1',
      { direction: StoreTransferDirection.HQ_TO_STORE, erpSerials: ['TC-1001'] },
      auditCtx,
    );

    expect(trf.status).toBe(StoreTransferStatus.DISPATCHED);
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { locationId: 'loc-transit' },
    });
    expect(prisma.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        unitId: 'u-1',
        type: MovementType.TRANSFER,
        fromLocationId: 'loc-hq-1',
        toLocationId: 'loc-transit',
      }),
    });
  });

  it('receives HQ_TO_STORE transfer into STORE_SHELF and marks transfer RECEIVED', async () => {
    prisma.storeTransfer.findUnique.mockResolvedValue({
      id: 'trf-1',
      transferNo: 'TRF-20261202-00100',
      direction: StoreTransferDirection.HQ_TO_STORE,
      status: StoreTransferStatus.DISPATCHED,
      store: { id: 'store-1', warehouseId: 'wh-store-1' },
      items: [
        {
          id: 'item-1',
          unitId: 'u-1',
          receivedAt: null,
          unit: { id: 'u-1', erpSerial: 'TC-1001', locationId: 'loc-transit' },
        },
      ],
    });
    prisma.location.findUnique.mockResolvedValue({
      id: 'loc-shelf',
      code: 'MAG01-VITRIN',
      warehouseId: 'wh-store-1',
      type: LocationType.STORE_SHELF,
      isActive: true,
      warehouse: { category: 'PHYSICAL_STORE' },
    });
    prisma.storeTransfer.update.mockResolvedValue({ id: 'trf-1', status: StoreTransferStatus.RECEIVED });

    const res = await svc.receiveTransfer('trf-1', { targetLocationId: 'loc-shelf' }, auditCtx);

    expect(res.status).toBe(StoreTransferStatus.RECEIVED);
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { locationId: 'loc-shelf' },
    });
    expect(prisma.storeTransferItem.update).toHaveBeenCalledWith({
      where: { id: 'item-1' },
      data: expect.objectContaining({ toLocationId: 'loc-shelf' }),
    });
  });

  it('blocks store staff from overriding approved price during sale', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({ id: 'store-1', warehouseId: 'wh-store-1' });
    prisma.unit.findUnique.mockResolvedValue({
      id: 'u-1',
      erpSerial: 'TC-1001',
      status: UnitStatus.SELLABLE,
      storePrice: 12000,
      locationId: 'loc-shelf',
      location: { id: 'loc-shelf', warehouseId: 'wh-store-1' },
      variant: { salePrice: 12500, listPrice: 13000 },
    });

    await expect(
      svc.createSale(
        'store-1',
        { erpSerial: 'TC-1001', salePrice: 9500, paymentMethod: StoreSalePaymentMethod.CARD },
        storeStaffUser,
        auditCtx,
      ),
    ).rejects.toThrow(/fiyatını değiştiremez/i);
  });

  it('allows store staff to sell at exact approved price and marks unit SOLD', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({ id: 'store-1', warehouseId: 'wh-store-1' });
    prisma.unit.findUnique.mockResolvedValue({
      id: 'u-1',
      erpSerial: 'TC-1001',
      status: UnitStatus.SELLABLE,
      storePrice: 11500,
      locationId: 'loc-shelf',
      location: { id: 'loc-shelf', warehouseId: 'wh-store-1' },
      variant: { salePrice: 12500, listPrice: 13000 },
    });
    prisma.storeSale.create.mockResolvedValue({ id: 'sale-1', saleNo: 'SAT-20261202-00100' });

    const sale = await svc.createSale(
      'store-1',
      { erpSerial: 'TC-1001', paymentMethod: StoreSalePaymentMethod.CARD },
      storeStaffUser,
      auditCtx,
    );

    expect(sale.id).toBe('sale-1');
    expect(prisma.storeSale.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ salePrice: expect.anything() }),
      }),
    );
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { status: UnitStatus.SOLD },
    });
    expect(prisma.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        unitId: 'u-1',
        type: MovementType.SALE_OUT,
        fromLocationId: 'loc-shelf',
        toLocationId: null,
      }),
    });
  });

  it('creates discount request and applies COUNTER_APPROVED price to unit.storePrice', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({ id: 'store-1', warehouseId: 'wh-store-1' });
    prisma.unit.findFirst.mockResolvedValue({
      id: 'u-1',
      erpSerial: 'TC-1001',
      status: UnitStatus.SELLABLE,
      storePrice: null,
      location: { warehouseId: 'wh-store-1' },
      variant: { salePrice: 10000, listPrice: 11000 },
    });
    prisma.storeDiscountRequest.findFirst.mockResolvedValue(null);
    prisma.storeDiscountRequest.create.mockResolvedValue({
      id: 'disc-1',
      requestNo: 'IND-20261202-00100',
      currentPrice: 10000,
      requestedPrice: 8000,
      status: StoreDiscountStatus.PENDING,
    });

    const created = await svc.createDiscountRequest(
      'store-1',
      { erpSerial: 'TC-1001', requestedPrice: 8000, reason: 'Kutu köşesinde çizik mevcut' },
      auditCtx,
    );
    expect(created.status).toBe(StoreDiscountStatus.PENDING);

    prisma.storeDiscountRequest.findUnique.mockResolvedValue({
      id: 'disc-1',
      requestNo: 'IND-20261202-00100',
      unitId: 'u-1',
      requestedPrice: 8000,
      status: StoreDiscountStatus.PENDING,
      unit: { id: 'u-1' },
    });
    prisma.storeDiscountRequest.update.mockResolvedValue({
      id: 'disc-1',
      status: StoreDiscountStatus.COUNTER_APPROVED,
      approvedPrice: 8750,
    });

    const reviewed = await svc.reviewDiscountRequest(
      'disc-1',
      { decision: DiscountReviewDecision.COUNTER, approvedPrice: 8750, reviewNote: 'En fazla 8750 TL onaylanır' },
      { userId: adminUser.id },
    );

    expect(reviewed.status).toBe(StoreDiscountStatus.COUNTER_APPROVED);
    expect(prisma.unit.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { storePrice: expect.anything() },
    });
  });

  it('rejects store sale if unit is not in the store warehouse', async () => {
    prisma.physicalStore.findUnique.mockResolvedValue({ id: 'store-1', warehouseId: 'wh-store-1' });
    prisma.unit.findUnique.mockResolvedValue({
      id: 'u-2',
      erpSerial: 'TC-2002',
      status: UnitStatus.SELLABLE,
      locationId: 'loc-hq',
      location: { id: 'loc-hq', warehouseId: 'wh-hq' },
      variant: { salePrice: 9000, listPrice: 9500 },
    });

    await expect(
      svc.createSale(
        'store-1',
        { erpSerial: 'TC-2002', salePrice: 9000, paymentMethod: StoreSalePaymentMethod.CASH },
        adminUser,
        auditCtx,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
