import { AuthUser } from '../auth/decorators';
import { WorkflowService } from './workflow.service';

describe('WorkflowService.myTasks (Yönetici Tüm Ekip Takibi vs Personel Görünümü)', () => {
  const managerUser: AuthUser = {
    id: 'user-admin',
    email: 'admin@techcity.local',
    fullName: 'Mert Yönetici',
    permissions: ['user.manage', 'batch.assign', 'catalog.read'],
  };

  const staffUser: AuthUser = {
    id: 'user-omer',
    email: 'onkabul@techcity.local',
    fullName: 'Ömer Önkabul',
    permissions: ['pre_accept.write'],
  };

  function makeMockPrisma() {
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const prisma: any = {
      purchaseBatch: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      preAcceptTrip: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      qcTransfer: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      qcRelease: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      qcRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      unit: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'user-admin', fullName: 'Mert Yönetici', roles: [{ role: { name: 'Yönetici' } }] },
          { id: 'user-omer', fullName: 'Ömer Önkabul', roles: [{ role: { name: 'Ön Kabul' } }] },
          { id: 'user-kemal', fullName: 'Kemal Katalog', roles: [{ role: { name: 'Katalog' } }] },
        ]),
      },
    };
    return { prisma, audit };
  }

  it('Normal personel yalnızca kendine atanan görevleri görür', async () => {
    const { prisma, audit } = makeMockPrisma();
    prisma.preAcceptTrip.findMany.mockImplementation((args: any) => {
      const isAssigneeQuery =
        args.where?.assignedToId === staffUser.id ||
        args.where?.OR?.some((c: any) => c.assignedToId === staffUser.id || c.assigneeIds?.has === staffUser.id);
      if (isAssigneeQuery) {
        return Promise.resolve([
          {
            id: 'trip-1',
            destinationName: 'Kadıköy Şube',
            status: 'ASSIGNED',
            assignedAt: new Date(),
            assignedToId: staffUser.id,
            batch: { referenceNo: 'ALM-2026-001', supplierName: 'Tedarikçi A' },
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const svc = new WorkflowService(prisma, audit as any);
    const tasks = await svc.myTasks(staffUser);

    expect(tasks).toHaveLength(1);
    expect(tasks[0].type).toBe('PRE_ACCEPT_TRIP');
    expect(tasks[0].id).toBe('trip-1');
    expect(tasks[0].assignee?.id).toBe(staffUser.id);
  });

  it('Yönetici scope="all" ile tüm ekibin görevlerini ve atanan personelleri görür', async () => {
    const { prisma, audit } = makeMockPrisma();

    // Katalog kart görevi (Kemal'e atanmış)
    prisma.purchaseBatch.findMany.mockImplementation((args: any) => {
      if (args.where?.stage?.in) {
        return Promise.resolve([
          {
            id: 'batch-101',
            referenceNo: 'ALM-2026-101',
            supplierName: 'Apple Dağıtım',
            stage: 'CARD_WORK',
            assignedAt: new Date(),
            assignedToId: 'user-kemal',
            items: [{ expectedQty: 5 }],
          },
        ]);
      }
      return Promise.resolve([]);
    });

    // Sefer görevi (Ömer'e atanmış)
    prisma.preAcceptTrip.findMany.mockImplementation((args: any) => {
      if (args.where?.status?.notIn) {
        return Promise.resolve([
          {
            id: 'trip-201',
            destinationName: 'Merkez Depo',
            status: 'ASSIGNED',
            assignedAt: new Date(),
            assignedToId: staffUser.id,
            batch: { referenceNo: 'ALM-2026-101', supplierName: 'Apple Dağıtım' },
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const svc = new WorkflowService(prisma, audit as any);
    const tasks = await svc.myTasks(managerUser, { scope: 'all' });

    expect(tasks.length).toBeGreaterThanOrEqual(2);

    const cardTask = tasks.find((t) => t.id === 'batch-101');
    expect(cardTask).toBeDefined();
    expect(cardTask?.assignee?.fullName).toBe('Kemal Katalog');

    const tripTask = tasks.find((t) => t.id === 'trip-201');
    expect(tripTask).toBeDefined();
    expect(tripTask?.assignee?.fullName).toBe('Ömer Önkabul');
  });

  it('Yönetici belirli bir personele göre filtreleme yapabilir (staffId)', async () => {
    const { prisma, audit } = makeMockPrisma();

    prisma.purchaseBatch.findMany.mockImplementation((args: any) => {
      if (args.where?.assignedToId === 'user-kemal') {
        return Promise.resolve([
          {
            id: 'batch-101',
            referenceNo: 'ALM-2026-101',
            supplierName: 'Apple Dağıtım',
            stage: 'CARD_WORK',
            assignedAt: new Date(),
            assignedToId: 'user-kemal',
            items: [{ expectedQty: 5 }],
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const svc = new WorkflowService(prisma, audit as any);
    const tasks = await svc.myTasks(managerUser, { scope: 'all', staffId: 'user-kemal' });

    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe('batch-101');
    expect(tasks[0].assignee?.id).toBe('user-kemal');
  });
});

describe('WorkflowService Dış Kabul Fazlalık / Alternatif Barkod / İkame / İç Kabul Kilidi', () => {
  const assigneeUser: AuthUser = {
    id: 'user-omer',
    email: 'onkabul@techcity.local',
    fullName: 'Ömer Dışkabul',
    permissions: ['preaccept.write', 'catalog.write'],
  };
  const ctx = { userId: 'user-omer', ip: '127.0.0.1', userAgent: 'jest' };

  function makeTxMock(overrides?: Partial<Record<string, any>>) {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      preAcceptTrip: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'trip-1',
          batchId: 'batch-1',
          status: 'PRE_ACCEPTING',
          assignedToId: 'user-omer',
          destinationName: 'Tedarikçi Deposu',
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      warehouse: { findFirst: jest.fn().mockResolvedValue({ id: 'wh-1' }), create: jest.fn() },
      location: { findFirst: jest.fn().mockResolvedValue({ id: 'loc-transit' }), create: jest.fn() },
      brand: { findFirst: jest.fn().mockResolvedValue({ id: 'brand-1' }), create: jest.fn() },
      category: { findFirst: jest.fn().mockResolvedValue({ id: 'cat-1' }), create: jest.fn() },
      product: { create: jest.fn().mockResolvedValue({ id: 'prod-draft', name: 'Kayıtsız Fazlalık Ürün · 999888777' }) },
      variant: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'var-draft', sku: 'EXT-999888777' }),
      },
      productBarcode: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'pb-1' }),
      },
      purchaseBatchItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'item-b',
          batchId: 'batch-1',
          variantId: 'var-b',
          barcodeCode: '1111111111111',
          expectedQty: 1,
          receivedQty: 0,
          goodsReceivedQty: 0,
          shortageQty: 0,
          resolutionStatus: 'OPEN',
          expectedUnitPrice: 2000,
          variant: { sku: 'SKU-B', salePrice: 2000, listPrice: 2200, product: { name: 'Ürün B' }, barcodes: [] },
        }),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'item-sub', variantId: 'var-draft' }),
        update: jest.fn().mockResolvedValue({ id: 'item-b' }),
      },
      batchSubstitution: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { qty: 0 } }),
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'sub-1', ...data })),
      },
      unit: {
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        createManyAndReturn: jest.fn().mockResolvedValue([
          { id: 'unit-1', erpSerial: '1000000041', barcodeCode: '999888777', status: 'PRE_ACCEPTED', createdAt: new Date() },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      processEvent: { create: jest.fn().mockResolvedValue({ id: BigInt(1) }) },
      ...overrides,
    };
    const prisma: any = {
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    return { tx, prisma, audit };
  }

  it('Fazlalık ürün (41. ürün) planlanan receivedQty sayacını artırmadan EXTRA olarak kaydedilir', async () => {
    const { tx, prisma, audit } = makeTxMock();
    const svc = new WorkflowService(prisma, audit as any);

    const res = await svc.preAcceptExtra(assigneeUser, ctx, 'trip-1', { barcode: '999888777', qty: 1 });

    expect(res.createdCount).toBe(1);
    expect(res.createdUnits[0].receiptKind).toBe('EXTRA');
    expect(res.createdUnits[0].erpSerial).toBe('1000000041');
    expect(tx.purchaseBatchItem.update).not.toHaveBeenCalled();
  });

  it('Farklı barkodlu A ürünü beklenen kaleme bağlanır, 40/40 içinde sayılır ve alias kaydedilir', async () => {
    const { tx, prisma, audit } = makeTxMock();
    const svc = new WorkflowService(prisma, audit as any);

    const res = await svc.bindAlternateBarcode(assigneeUser, ctx, 'trip-1', {
      batchItemId: 'item-b',
      scannedBarcode: '8880001112223',
      saveAlias: true,
      qty: 1,
    });

    expect(res.aliasSaved).toBe(true);
    expect(tx.productBarcode.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ variantId: 'var-b', code: '8880001112223', isPrimary: false }),
      }),
    );
    expect(tx.purchaseBatchItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'item-b' },
        data: expect.objectContaining({ receivedQty: { increment: 1 } }),
      }),
    );
  });

  it('B ürünü yerine C reddedilip D ikame kabul edildiğinde fiyat farkı hesaplanır ve kart yoksa Taslak açılır', async () => {
    const { tx, prisma, audit } = makeTxMock();
    const svc = new WorkflowService(prisma, audit as any);

    const rej = await svc.substituteBatchItem(assigneeUser, ctx, 'trip-1', 'item-b', {
      offeredBarcode: '333000111',
      offeredName: 'Ürün C',
      offeredPrice: 1200,
      decision: 'REJECTED',
      qty: 1,
    });
    expect(rej.decision).toBe('REJECTED');
    expect(Number(rej.substitution.priceDiff)).toBe(-800);

    const acc = await svc.substituteBatchItem(assigneeUser, ctx, 'trip-1', 'item-b', {
      offeredBarcode: '444000111',
      offeredName: 'Ürün D',
      offeredPrice: 2100,
      decision: 'ACCEPTED',
      qty: 1,
    });
    expect(acc.decision).toBe('ACCEPTED');
    expect(acc.needsProductCard).toBe(true);
    expect(Number(acc.substitution.priceDiff)).toBe(100);
    expect(acc.createdUnits).toHaveLength(1);
    expect(tx.purchaseBatchItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replacesItemId: 'item-b', needsProductCard: true }),
      }),
    );
  });

  it('İç kabul (goodsReceivedQty > 0) başlamış parti kaleminin değiştirilmesi engellenir', async () => {
    const { tx, prisma, audit } = makeTxMock();
    tx.purchaseBatchItem.findFirst.mockResolvedValue({
      id: 'item-b',
      batchId: 'batch-1',
      variantId: 'var-b',
      barcodeCode: '1111111111111',
      expectedQty: 2,
      receivedQty: 2,
      goodsReceivedQty: 1,
      shortageQty: 0,
      variant: { product: { id: 'prod-b', name: 'Ürün B' } },
    });
    const svc = new WorkflowService(prisma, audit as any);

    await expect(
      svc.updateBatchItem(assigneeUser, ctx, 'batch-1', 'item-b', { expectedQty: 3 }),
    ).rejects.toThrow('İç kabul aşamasına geçmiş parti kalemi değiştirilemez');
  });

  it('goodsReceiptScanAll: bekleyen tüm PRE_ACCEPTED ürünleri tek seferde STAGING yapar', async () => {
    const { tx, prisma, audit } = makeTxMock();
    tx.preAcceptTrip.findUnique.mockResolvedValue({
      id: 'trip-1',
      batchId: 'batch-1',
      status: 'RECEIVING',
      assignedToId: 'u-pre',
      assigneeIds: ['u-pre'],
      handedOverToId: 'u-rec',
      receiverIds: ['u-rec'],
      goodsReceiveStartedAt: null,
    });
    tx.unit = {
      findMany: jest.fn().mockResolvedValue([
        { id: 'u1', locationId: 'loc-transit', purchaseBatchItemId: 'item-1' },
        { id: 'u2', locationId: 'loc-transit', purchaseBatchItemId: 'item-1' },
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      count: jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(0),
    };
    tx.warehouse.upsert = jest.fn().mockResolvedValue({ id: 'wh-mk' });
    tx.location.upsert = jest.fn().mockResolvedValue({ id: 'loc-mk' });
    tx.stockMovement = { createMany: jest.fn().mockResolvedValue({ count: 2 }) };
    tx.purchaseBatchItem.update = jest.fn().mockResolvedValue({});

    const svc = new WorkflowService(prisma, audit as any);
    const receiverUser = { id: 'u-rec', permissions: ['goods_receipt.write'], roles: ['Depo'] } as any;
    const res = await svc.goodsReceiptScanAll(receiverUser, ctx, 'trip-1');

    expect(res.scannedCount).toBe(2);
    expect(res.progress).toEqual({ total: 2, received: 2, waiting: 0 });
    expect(tx.stockMovement.createMany).toHaveBeenCalledTimes(1);
    expect(tx.purchaseBatchItem.update).toHaveBeenCalledWith({
      where: { id: 'item-1' },
      data: { goodsReceivedQty: { increment: 2 } },
    });
  });

  it('rejectBatchAssignment & approveBatchRejection: zorunlu neden ve atayan onayı ile görevi sıfırlar', async () => {
    const { tx, prisma, audit } = makeTxMock();
    const svc = new WorkflowService(prisma, audit as any);

    await expect(svc.rejectBatchAssignment(assigneeUser, ctx, 'batch-1', 'ab')).rejects.toThrow(
      'Red nedeni en az 3 karakter olmalıdır',
    );

    tx.purchaseBatch = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'batch-1',
        assignedToId: assigneeUser.id,
        assignedById: 'u-assigner',
        stage: 'ASSIGNED',
        assignmentAcceptedAt: null,
        assignmentRejectionStatus: null,
        items: [],
      }),
      update: jest.fn().mockResolvedValue({ id: 'batch-1', assignmentRejectionStatus: 'PENDING_APPROVAL' }),
    };
    const rejected = await svc.rejectBatchAssignment(assigneeUser, ctx, 'batch-1', 'Katalog bilgisi eksik');
    expect(rejected.assignmentRejectionStatus).toBe('PENDING_APPROVAL');

    tx.purchaseBatch.findUnique.mockResolvedValue({
      id: 'batch-1',
      assignedToId: assigneeUser.id,
      assignedById: 'u-assigner',
      stage: 'ASSIGNED',
      assignmentRejectionStatus: 'PENDING_APPROVAL',
      assignmentRejectedById: assigneeUser.id,
      assignmentRejectionReason: 'Katalog bilgisi eksik',
      items: [],
    });
    tx.purchaseBatch.update.mockResolvedValue({ id: 'batch-1', assignedToId: null, stage: 'IMPORTED' });
    const assignerUser = { id: 'u-assigner', permissions: ['batch.assign'], roles: ['Satın Alma'] } as any;
    const approved = await svc.approveBatchRejection(assignerUser, ctx, 'batch-1');
    expect(approved.stage).toBe('IMPORTED');
    expect(approved.assignedToId).toBeNull();
  });

  it('rejectTripTask & approveTripRejection: 2 görevliden 1i reddederse diğer görevli ile sefer devam eder', async () => {
    const { tx, prisma, audit } = makeTxMock();
    const svc = new WorkflowService(prisma, audit as any);
    const assignerUser = { id: 'u-assigner', permissions: ['batch.assign'], roles: ['Yönetici'] } as any;

    tx.preAcceptTrip.findUnique.mockResolvedValue({
      id: 'trip-1',
      batchId: 'batch-1',
      status: 'ASSIGNED',
      assignedToId: 'u-1',
      assigneeIds: ['u-1', 'u-2'],
      assignedById: 'u-assigner',
      handedOverToId: null,
      receiverIds: [],
      rejectionStatus: 'PENDING_APPROVAL',
      rejectedById: 'u-1',
      rejectionReason: 'Araç arızası',
      rejectionTarget: 'PRE_ACCEPT',
    });
    tx.preAcceptTrip.update.mockResolvedValue({
      id: 'trip-1',
      assignedToId: 'u-2',
      assigneeIds: ['u-2'],
      rejectionStatus: null,
    });

    const updated = await svc.approveTripRejection(assignerUser, ctx, 'trip-1');
    expect(updated.assignedToId).toBe('u-2');
    expect(updated.assigneeIds).toEqual(['u-2']);
  });
});

describe('WorkflowService — Kör Dış Kabul, Maliyet Yetkisi & Doğrudan İç Kabul', () => {
  const ctx = { userId: 'u-1', actorEmail: 'test@techcity.local' };

  it('getTrip: Dış kabul görevlisi (preaccept.write) ürün listesini ve maliyetleri göremez (blindMode: true)', async () => {
    const prisma: any = {
      preAcceptTrip: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'trip-blind',
          batchId: 'batch-1',
          deliveryMode: 'SUPPLIER_PICKUP',
          status: 'AT_SUPPLIER',
          assignedToId: 'u-dis',
          assigneeIds: ['u-dis'],
          assignedById: 'u-buy',
          handedOverToId: null,
          receiverIds: [],
          handedOverById: null,
          rejectedById: null,
          batch: {
            id: 'batch-1',
            referenceNo: 'ALM-2026-BLIND',
            supplierName: 'Arena',
            items: [
              {
                id: 'item-1',
                variantId: 'var-1',
                barcodeCode: '8690001112223',
                expectedQty: 5,
                receivedQty: 1,
                shortageQty: 0,
                expectedUnitPrice: 1250,
                isCancelled: false,
                replacesItemId: null,
                substitutions: [
                  {
                    id: 'sub-1',
                    offeredBarcode: '869999',
                    offeredName: 'İkame',
                    originalPrice: 1250,
                    offeredPrice: 1300,
                    priceDiff: 50,
                    offeredVariant: null,
                  },
                ],
                variant: {
                  id: 'var-1',
                  sku: 'SKU-1',
                  listPrice: 1500,
                  salePrice: 1400,
                  product: { id: 'p-1', name: 'Gizli Ürün', status: 'ACTIVE', categoryId: 'c-1', imageUrl: null },
                  barcodes: [],
                  equivalenceGroup: null,
                },
              },
            ],
          },
        }),
      },
      unit: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      category: { findMany: jest.fn().mockResolvedValue([]) },
      processEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const audit: any = { log: jest.fn() };
    const svc = new WorkflowService(prisma, audit);

    const disKabulUser: AuthUser = {
      id: 'u-dis',
      email: 'diskabul@techcity.local',
      fullName: 'Dış Kabulcü',
      permissions: ['preaccept.write'],
    };
    const blindRes = await svc.getTrip(disKabulUser, 'trip-blind');
    expect(blindRes.blindMode).toBe(true);
    expect(blindRes.canViewCost).toBe(false);
    expect(blindRes.batch.items).toEqual([]);
    expect((blindRes.counts as any).plannedExpected).toBeUndefined();

    const buyerUser: AuthUser = {
      id: 'u-buy',
      email: 'satinalma@techcity.local',
      fullName: 'Satın Alma',
      permissions: ['batch.assign', 'finance.view_cost', 'catalog.read'],
    };
    const buyerRes = await svc.getTrip(buyerUser, 'trip-blind');
    expect(buyerRes.blindMode).toBe(false);
    expect(buyerRes.canViewCost).toBe(true);
    expect(buyerRes.batch.items).toHaveLength(1);
    expect(buyerRes.batch.items[0].expectedUnitPrice).toBe(1250);
  });

  it('blindScan: Eşleşen ürün bulundu+seri üretir; bilinmeyen ürün bulunamadı uyarısı verir; confirmExtra=true +1 ekler', async () => {
    const mockItem = {
      id: 'item-1',
      variantId: 'var-1',
      barcodeCode: '8690001112223',
      expectedQty: 2,
      receivedQty: 0,
      shortageQty: 0,
      isCancelled: false,
      replacesItemId: null,
      resolutionStatus: 'OPEN',
      resolutionNote: null,
      variant: {
        id: 'var-1',
        sku: 'SKU-1',
        sku2: null,
        supplierCode: null,
        product: { id: 'p-1', name: 'Kulaklık X' },
        barcodes: [{ code: '8690001112223' }],
        equivalenceGroup: null,
      },
    };

    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRawUnsafe: jest.fn(),
      preAcceptTrip: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'trip-1',
          batchId: 'batch-1',
          status: 'AT_SUPPLIER',
          assignedToId: 'u-dis',
          assigneeIds: ['u-dis'],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'batch-1',
          referenceNo: 'ALM-2026-009',
          status: 'IN_PROGRESS',
          stage: 'CARDS_DONE',
          items: [mockItem],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      purchaseBatchItem: { update: jest.fn().mockResolvedValue({}) },
      warehouse: {
        findFirst: jest.fn().mockResolvedValue({ id: 'wh-t' }),
        upsert: jest.fn().mockResolvedValue({ id: 'wh-t' }),
        create: jest.fn(),
      },
      location: {
        findFirst: jest.fn().mockResolvedValue({ id: 'loc-t' }),
        upsert: jest.fn().mockResolvedValue({ id: 'loc-t' }),
        create: jest.fn(),
      },
      unit: {
        findFirst: jest.fn().mockResolvedValue(null),
        createManyAndReturn: jest
          .fn()
          .mockResolvedValueOnce([
            { id: 'u-1', erpSerial: '1000000001', barcodeCode: '8690001112223', status: 'PRE_ACCEPTED', createdAt: new Date() },
          ])
          .mockResolvedValueOnce([
            { id: 'u-2', erpSerial: '1000000002', barcodeCode: '999000111', status: 'PRE_ACCEPTED', createdAt: new Date() },
          ]),
      },
      productBarcode: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'bc-extra' }),
      },
      brand: { findFirst: jest.fn().mockResolvedValue({ id: 'br-1' }), create: jest.fn() },
      category: { findFirst: jest.fn().mockResolvedValue({ id: 'cat-1' }), create: jest.fn() },
      variant: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'var-extra', sku: 'EXTRA-999' }) },
      product: { create: jest.fn().mockResolvedValue({ id: 'prod-extra', name: 'Ekstra' }) },
      stockMovement: { create: jest.fn().mockResolvedValue({}) },
      processEvent: { create: jest.fn().mockResolvedValue({ id: BigInt(1) }) },
    };

    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new WorkflowService(prisma, audit);
    const disUser: AuthUser = { id: 'u-dis', email: 'd@t.local', fullName: 'Dış', permissions: ['preaccept.write'] };

    // 1. Doğru barkod -> FOUND + ERP seri
    const found = await svc.blindScan(disUser, ctx, 'trip-1', { barcode: '8690001112223' });
    expect(found.outcome).toBe('FOUND');
    expect((found as any).createdUnit.erpSerial).toBe('1000000001');
    expect(tx.purchaseBatchItem.update).toHaveBeenCalledTimes(1);

    // 2. Yanlış / tanımsız barkod -> ilk denemede NOT_FOUND + savedToNotFound: false (hemen kenara eklenmez)
    const notFound = await svc.blindScan(disUser, ctx, 'trip-1', { barcode: '999000111' });
    expect(notFound.outcome).toBe('NOT_FOUND');
    expect((notFound as any).savedToNotFound).toBe(false);
    expect(tx.unit.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(tx.processEvent.create).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'PRE_ACCEPT_SCAN_NOT_FOUND' }),
      }),
    );

    // 2b. Kullanıcı barkodun doğru olduğunu onaylarsa (confirmNotFound: true) -> kenara ayrılanlara kaydedilir
    const confirmedNotFound = await svc.blindScan(disUser, ctx, 'trip-1', {
      barcode: '999000111',
      confirmNotFound: true,
    });
    expect(confirmedNotFound.outcome).toBe('NOT_FOUND');
    expect((confirmedNotFound as any).savedToNotFound).toBe(true);
    expect(tx.processEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'PRE_ACCEPT_SCAN_NOT_FOUND' }),
      }),
    );

    // 3. Kenara ayrılan +1 olarak onaylanırsa -> EXTRA_CREATED
    const extraRes = await svc.blindScan(disUser, ctx, 'trip-1', { barcode: '999000111', confirmExtra: true });
    expect((extraRes as any).outcome).toBe('EXTRA_CREATED');
    expect((extraRes as any).createdUnit.receiptKind).toBe('EXTRA');
    expect((extraRes as any).createdUnit.erpSerial).toBe('1000000002');
  });

  it('createDirectReceipt: DIRECT_WAREHOUSE seferi açar ve prepareSerialsNow=true ile ERP serilerini hazırlar', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRawUnsafe: jest.fn(),
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'batch-1',
          referenceNo: 'ALM-DIRECT-1',
          status: 'OPEN',
          isPurchased: true,
          stage: 'CARDS_DONE',
          items: [
            {
              id: 'item-1',
              variantId: 'var-1',
              barcodeCode: '869111',
              expectedQty: 2,
              receivedQty: 0,
              shortageQty: 0,
              isCancelled: false,
              replacesItemId: null,
              variant: {
                sku: 'SKU-D1',
                product: { id: 'p-1', name: 'Ürün D1' },
                equivalenceGroup: null,
              },
            },
          ],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      preAcceptTrip: {
        create: jest.fn().mockResolvedValue({ id: 'trip-direct', status: 'HANDED_OVER', deliveryMode: 'DIRECT_WAREHOUSE' }),
      },
      warehouse: {
        findFirst: jest.fn().mockResolvedValue({ id: 'wh-t' }),
        upsert: jest.fn().mockResolvedValue({ id: 'wh-t' }),
      },
      location: {
        findFirst: jest.fn().mockResolvedValue({ id: 'loc-t' }),
        upsert: jest.fn().mockResolvedValue({ id: 'loc-t' }),
      },
      unit: {
        findFirst: jest.fn().mockResolvedValue(null),
        createManyAndReturn: jest.fn().mockResolvedValue([
          { id: 'u-1', erpSerial: '2000000001', barcodeCode: '869111', variantId: 'var-1', purchaseBatchItemId: 'item-1', status: 'PRE_ACCEPTED', createdAt: new Date() },
          { id: 'u-2', erpSerial: '2000000002', barcodeCode: '869111', variantId: 'var-1', purchaseBatchItemId: 'item-1', status: 'PRE_ACCEPTED', createdAt: new Date() },
        ]),
      },
      purchaseBatchItem: { update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({}) },
      stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
      processEvent: { create: jest.fn().mockResolvedValue({ id: BigInt(1) }) },
    };
    const prisma: any = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'u-depo',
          fullName: 'Depo Personeli',
          isActive: true,
          roles: [{ role: { name: 'Depo', permissions: ['goods_receipt.write'] } }],
        }),
        findMany: jest.fn().mockResolvedValue([{ id: 'u-depo' }]),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new WorkflowService(prisma, audit);
    const buyer: AuthUser = { id: 'u-buy', email: 'buy@t.local', fullName: 'Satın Alma', permissions: ['batch.assign'] };

    const res = await svc.createDirectReceipt(buyer, ctx, 'batch-1', {
      receiverIds: ['u-depo'],
      prepareSerialsNow: true,
    });

    expect(res.preparedSerialCount).toBe(2);
    expect(res.createdUnits).toHaveLength(2);
    expect(tx.preAcceptTrip.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deliveryMode: 'DIRECT_WAREHOUSE',
          status: 'HANDED_OVER',
          receiverIds: ['u-depo'],
        }),
      }),
    );
  });

  it('blindScan: üretilmiş bir ERP seri numarası tekrar okutulursa BadRequestException fırlatır ve fazlalık (EXTRA) oluşturmaz', async () => {
    const createManySpy = jest.fn();
    const tx: any = {
      preAcceptTrip: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'trip-1',
          batchId: 'batch-1',
          status: 'PRE_ACCEPTING',
          assignedToId: 'u-dis',
          assigneeIds: ['u-dis'],
        }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn(),
      unit: {
        findFirst: jest.fn().mockResolvedValueOnce({
          id: 'u-1',
          erpSerial: '1000000070',
          variant: { product: { name: 'Anker Soundcore R50i Siyah' } },
        }),
        createManyAndReturn: createManySpy,
      },
    };
    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const svc = new WorkflowService(prisma, { log: jest.fn() } as any);
    const disUser: AuthUser = { id: 'u-dis', email: 'd@t.local', fullName: 'Dış', permissions: ['preaccept.write'] };

    await expect(svc.blindScan(disUser, ctx, 'trip-1', { barcode: '1000000070', confirmExtra: true })).rejects.toThrow(
      'ERP seri etiketi okutuldu',
    );
    expect(createManySpy).not.toHaveBeenCalled();
  });

  it('resolveExtraUnit (INCLUDE_IN_WAYBILL): geçici Kayıtsız Fazlalık kartı yerine gerçek ACTIVE ürün kartını bulup bağlar ve +1 Fazlalık notu düşer', async () => {
    const batchItemCreate = jest.fn().mockResolvedValue({ id: 'pbi-extra-1' });
    const unitUpdate = jest.fn().mockResolvedValue({});
    const productUpdate = jest.fn().mockResolvedValue({});
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'batch-1',
          referenceNo: 'ALM-2026-011',
          waybillNo: null,
          supplierChannel: 'OTHER',
          supplierName: 'Tedarikçi',
        }),
      },
      unit: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'unit-extra-1',
          erpSerial: '1000000088',
          barcodeCode: '8690001112223',
          originalBarcodeCode: '8690001112223',
          variantId: 'var-temp',
          goodsReceivedAt: null,
          variant: {
            id: 'var-temp',
            sku: 'EXT-8690001112223',
            productId: 'prod-temp',
            product: { id: 'prod-temp', name: 'Kayıtsız Fazlalık Ürün · 8690001112223', status: 'DRAFT' },
          },
        }),
        update: unitUpdate,
      },
      productBarcode: {
        findMany: jest.fn().mockResolvedValue([
          {
            variantId: 'var-temp',
            variant: {
              id: 'var-temp',
              sku: 'EXT-8690001112223',
              status: 'DRAFT',
              product: { id: 'prod-temp', name: 'Kayıtsız Fazlalık Ürün · 8690001112223', status: 'DRAFT' },
              equivalenceGroup: null,
            },
          },
          {
            variantId: 'var-real',
            variant: {
              id: 'var-real',
              sku: 'ANK-R50I-SYH',
              status: 'ACTIVE',
              product: {
                id: 'prod-real',
                name: 'Anker Soundcore R50i Siyah',
                status: 'ACTIVE',
                brandId: 'br-anker',
                categoryId: 'cat-tws',
                model: 'R50i',
                imageUrl: 'https://cdn.example.com/r50i.jpg',
                description: 'Detaylı açıklama',
              },
              equivalenceGroup: null,
            },
          },
        ]),
      },
      variant: { findMany: jest.fn().mockResolvedValue([]) },
      product: { update: productUpdate },
      purchaseBatchItem: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: batchItemCreate,
      },
      processEvent: { create: jest.fn().mockResolvedValue({ id: BigInt(1) }) },
    };

    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const svc = new WorkflowService(prisma, { log: jest.fn() } as any);
    const buyer: AuthUser = { id: 'u-buy', email: 'buy@t.local', fullName: 'Satın Alma', permissions: ['batch.assign'] };

    const res = await svc.resolveExtraUnit(buyer, ctx, 'batch-1', 'unit-extra-1', {
      action: 'INCLUDE_IN_WAYBILL',
      costPrice: 899,
    });

    expect(res.ok).toBe(true);
    expect(batchItemCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          variantId: 'var-real',
          needsProductCard: false,
          resolutionNote: '+1 Fazlalık (İrsaliyeye Eklendi)',
        }),
      }),
    );
    expect(productUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'prod-temp' },
        data: expect.objectContaining({ name: 'Anker Soundcore R50i Siyah', needsEnrichment: false }),
      }),
    );
    // unit_identity_guard tetikleyicisine dokunulmamalı (variantId güncellenmemeli) ve receiptKind EXTRA korunmalı
    expect(unitUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ receiptKind: 'EXTRA', purchaseBatchItemId: 'pbi-extra-1' }),
      }),
    );
    expect(unitUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ variantId: expect.anything() }),
      }),
    );
  });

  it('preAccept ilk ürün okutmasında EN_ROUTE seferin arrivedAtSupplierAt zamanını damgalar', async () => {
    const preAcceptTripUpdate = jest.fn().mockResolvedValue({});
    const tx: any = {
      preAcceptTrip: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'trip-1',
          batchId: 'batch-1',
          status: 'EN_ROUTE',
          assignedToId: 'user-omer',
          assigneeIds: ['user-omer'],
          handedOverToId: null,
          receiverIds: [],
          arrivedAtSupplierAt: null,
          preAcceptStartedAt: null,
        }),
        update: preAcceptTripUpdate,
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $executeRawUnsafe: jest.fn(),
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ seq: 1 }]),
      warehouse: {
        findFirst: jest.fn().mockResolvedValue({ id: 'wh-t' }),
        upsert: jest.fn().mockResolvedValue({ id: 'wh-t' }),
      },
      unit: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        createManyAndReturn: jest.fn().mockResolvedValue([
          {
            id: 'unit-1',
            erpSerial: 'TC000001',
            barcodeCode: '8690001234567',
            status: 'PRE_ACCEPTED',
            createdAt: new Date(),
          },
        ]),
      },
      location: {
        findFirst: jest.fn().mockResolvedValue({ id: 'loc-transit', code: 'TRANSIT', type: 'TRANSIT' }),
        upsert: jest.fn().mockResolvedValue({ id: 'loc-transit', code: 'TRANSIT', type: 'TRANSIT' }),
      },
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'batch-1',
          status: 'OPEN',
          stage: 'PRE_ACCEPT',
          items: [
            {
              id: 'pbi-1',
              variantId: 'var-1',
              barcodeCode: '8690001234567',
              expectedQty: 5,
              receivedQty: 0,
              shortageQty: 0,
              isCancelled: false,
              replacesItemId: null,
              variant: {
                id: 'var-1',
                sku: 'SKU-1',
                product: { id: 'prod-1', name: 'Test Ürün', imageUrl: null },
                barcodes: [{ code: '8690001234567' }],
                equivalenceGroup: null,
              },
            },
          ],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      purchaseBatchItem: {
        update: jest.fn().mockResolvedValue({}),
      },
      stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      processEvent: { create: jest.fn().mockResolvedValue({ id: BigInt(1) }) },
    };

    const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const svc = new WorkflowService(prisma, { log: jest.fn() } as any);
    const staff: AuthUser = {
      id: 'user-omer',
      email: 'omer@t.local',
      fullName: 'Ömer',
      permissions: ['preaccept.write'],
    };

    const res = await svc.preAccept(staff, { userId: staff.id }, 'trip-1', {
      items: [{ batchItemId: 'pbi-1', qty: 1, barcode: '8690001234567' }],
    });

    expect(res.createdCount).toBe(1);
    expect(preAcceptTripUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'trip-1' },
        data: expect.objectContaining({
          status: 'PRE_ACCEPTING',
          arrivedAtSupplierAt: expect.any(Date),
          preAcceptStartedAt: expect.any(Date),
        }),
      }),
    );
  });
});
