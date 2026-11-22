import * as ExcelJS from 'exceljs';
import { AuthUser } from '../auth/decorators';
import { CatalogImportService } from './catalog-import.service';
import { EquivalenceService } from './equivalence.service';
import { ProductIdentityService } from './product-identity.service';

describe('Alternatif Kod Grubu (TCH-ALT) & Çoklu Tedarikçi Kimlik Mimarisi', () => {
  const ctx = { userId: 'u-admin' };
  const whUser: AuthUser = {
    id: 'u-wh',
    email: 'depo@techcity.local',
    fullName: 'İbrahim (Depo Yöneticisi)',
    permissions: ['warehouse.manage', 'catalog.read', 'catalog.write'],
  };

  function makeGroupFixtures() {
    const groupRow = {
      id: 'grp-1',
      altCode: 'TCH-ALT-001',
      canonicalName: 'Logitech M185 Kablosuz Mouse',
      masterVariantId: 'var-hb',
      unifiedSalePrice: 699,
      allocationStrategy: 'FIFO',
      status: 'ACTIVE',
      note: null,
      createdAt: new Date('2026-11-20T09:00:00Z'),
      updatedAt: new Date('2026-11-20T09:00:00Z'),
      aliases: [],
      channelMappings: [
        {
          id: 'cm-hb',
          groupId: 'grp-1',
          channel: 'HEPSIBURADA',
          listingBarcode: '8690000000123',
          listingSku: 'HBCV000111',
          sourceVariantId: 'var-hb',
          note: 'Hepsiburada kataloğu',
        },
        {
          id: 'cm-amz',
          groupId: 'grp-1',
          channel: 'AMAZON',
          listingBarcode: '8880000000125',
          listingSku: 'B00AMZ125',
          sourceVariantId: 'var-amz',
          note: 'Amazon kataloğu',
        },
      ],
      variants: [
        {
          id: 'var-amz',
          sku: 'AMZ-M185',
          sourceChannel: 'AMAZON',
          equivalenceGroupId: 'grp-1',
          equivalencePriority: 1,
          product: {
            id: 'prod-amz',
            name: 'Logitech M185 Kablosuz Mouse Siyah (Amazon)',
            model: 'M185',
            imageUrl: null,
            status: 'ACTIVE',
            brand: { name: 'Logitech' },
          },
          barcodes: [
            { id: 'bc-amz-1', code: '8880000000125', codeType: 'EAN', isPrimary: true, verified: true, supplierChannel: 'AMAZON', isAutoAbsorbed: false },
            { id: 'bc-amz-2', code: 'B00AMZ125', codeType: 'AMAZON_ASIN', isPrimary: false, verified: true, supplierChannel: 'AMAZON', isAutoAbsorbed: false },
          ],
        },
        {
          id: 'var-hb',
          sku: 'HBCV000111',
          sourceChannel: 'HEPSIBURADA',
          equivalenceGroupId: 'grp-1',
          equivalencePriority: 2,
          product: {
            id: 'prod-hb',
            name: 'Logitech M185 Kablosuz Mouse (Hepsiburada)',
            model: 'M185',
            imageUrl: null,
            status: 'ACTIVE',
            brand: { name: 'Logitech' },
          },
          barcodes: [
            { id: 'bc-hb-1', code: '8690000000123', codeType: 'EAN', isPrimary: true, verified: true, supplierChannel: 'HEPSIBURADA', isAutoAbsorbed: false },
            { id: 'bc-hb-2', code: 'HBCV000111', codeType: 'HB_SKU', isPrimary: false, verified: true, supplierChannel: 'HEPSIBURADA', isAutoAbsorbed: false },
          ],
        },
        {
          id: 'var-ty',
          sku: 'TY-999',
          sourceChannel: 'TRENDYOL',
          equivalenceGroupId: 'grp-1',
          equivalencePriority: 3,
          product: {
            id: 'prod-ty',
            name: 'Logitech M185 Mouse (Trendyol)',
            model: 'M185',
            imageUrl: null,
            status: 'ACTIVE',
            brand: { name: 'Logitech' },
          },
          barcodes: [
            { id: 'bc-ty-1', code: '8680000000999', codeType: 'EAN', isPrimary: true, verified: true, supplierChannel: 'TRENDYOL', isAutoAbsorbed: false },
            { id: 'bc-ty-2', code: 'TY-999', codeType: 'TRENDYOL_CODE', isPrimary: false, verified: true, supplierChannel: 'TRENDYOL', isAutoAbsorbed: false },
          ],
        },
      ],
    };

    const makeUnit = (idx: number, variantId: string, status: string, origEan: string, whName: string, whCat: string, locCode: string, qcGrade: string | null) => ({
      id: `unit-${idx}`,
      erpSerial: `100000${String(idx).padStart(4, '0')}`,
      variantId,
      status,
      qcGrade,
      qcNotes: null,
      originalBarcodeCode: origEan,
      barcodeCode: origEan,
      receiptKind: 'PLANNED',
      extraNote: null,
      purchaseBatchId: `batch-${variantId}`,
      goodsReceivedAt: new Date('2026-11-18T10:00:00Z'),
      qcCompletedAt: qcGrade ? new Date('2026-11-19T12:00:00Z') : null,
      createdAt: new Date('2026-11-18T08:00:00Z'),
      locationId: `loc-${locCode}`,
      location: {
        code: locCode,
        type: status === 'SELLABLE' ? 'SELLABLE_SHELF' : 'STAGING',
        warehouse: { id: `wh-${whCat}`, name: whName, code: whCat, category: whCat },
      },
    });

    const thirtyUnits = [
      // Amazon: 6 SELLABLE + 4 QC_PENDING = 10
      ...Array.from({ length: 6 }, (_, i) => makeUnit(i + 1, 'var-amz', 'SELLABLE', '8880000000125', 'Sağlam Depo', 'SELLABLE', 'RAF-A1', 'A')),
      ...Array.from({ length: 4 }, (_, i) => makeUnit(i + 7, 'var-amz', 'QC_PENDING', '8880000000125', 'KK Alanı', 'GENERAL', 'QC-01', null)),
      // Hepsiburada: 5 SELLABLE (rafta) + 5 STAGING (mal kabul) = 10
      ...Array.from({ length: 5 }, (_, i) => makeUnit(i + 11, 'var-hb', 'SELLABLE', '8690000000123', 'Sağlam Depo', 'SELLABLE', 'RAF-B2', 'A')),
      ...Array.from({ length: 5 }, (_, i) => makeUnit(i + 16, 'var-hb', 'STAGING', '8690000000123', 'Mal Kabul Deposu', 'GENERAL', 'STAGING-01', null)),
      // Trendyol: 8 SELLABLE_PENDING_PUTAWAY + 2 IN_SERVICE = 10
      ...Array.from({ length: 8 }, (_, i) => makeUnit(i + 21, 'var-ty', 'SELLABLE_PENDING_PUTAWAY', '8680000000999', 'Mal Kabul Deposu', 'GENERAL', 'PUTAWAY-01', 'B')),
      ...Array.from({ length: 2 }, (_, i) => makeUnit(i + 29, 'var-ty', 'IN_SERVICE', '8680000000999', 'Servis Deposu', 'SERVICE', 'SRV-01', 'E1')),
    ];

    return { groupRow, thirtyUnits };
  }

  it('1) Aynı tedarikçiden (HEPSIBURADA) aynı HB_SKU ama farklı EAN geldiğinde otomatik absorbe eder', async () => {
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const existingBarcodeRecord = {
      id: 'bc-anchor-1',
      variantId: 'var-hb-1',
      code: 'HBCV0000123ABC',
      codeType: 'HB_SKU',
      isPrimary: false,
      supplierChannel: 'HEPSIBURADA',
      variant: {
        id: 'var-hb-1',
        sku: 'HBCV0000123ABC',
        sku2: null,
        supplierCode: 'HBCV0000123ABC',
        sourceChannel: 'HEPSIBURADA',
        product: { id: 'prod-hb-1', name: 'Logitech M185 Mouse (HB)', status: 'ACTIVE' },
        equivalenceGroup: { id: 'grp-1', altCode: 'TCH-ALT-001', status: 'ACTIVE' },
      },
    };

    const tx: any = {
      variant: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'var-hb-1',
          sku: 'HBCV0000123ABC',
          sourceChannel: 'HEPSIBURADA',
          salePrice: null,
          listPrice: null,
          barcodes: [{ id: 'bc-old', code: '8690000000123', codeType: 'EAN', isPrimary: true }],
        }),
        update: jest.fn(),
        create: jest.fn(),
      },
      product: { create: jest.fn() },
      productBarcode: { create: jest.fn().mockResolvedValue({ id: 'bc-new' }) },
    };

    const prisma: any = {
      productBarcode: {
        findMany: jest.fn().mockResolvedValue([existingBarcodeRecord]),
      },
      variant: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'var-hb-1',
              sku: 'HBCV0000123ABC',
              sku2: null,
              supplierCode: 'HBCV0000123ABC',
              sourceChannel: 'HEPSIBURADA',
              product: { id: 'prod-hb-1', name: 'Logitech M185 Mouse (HB)', status: 'ACTIVE' },
              equivalenceGroup: { id: 'grp-1', altCode: 'TCH-ALT-001', status: 'ACTIVE' },
            },
          ])
          .mockResolvedValueOnce([]),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };

    const importSvc = new CatalogImportService(prisma, audit);
    const csvBuffer = Buffer.from('Urun Adi;Barkod;SKU;Adet\nLogitech M185 Mouse;8690000000125;HBCV0000123ABC;4\n', 'utf8');
    const previewRes = await importSvc.preview(
      { originalname: 'hb-alim.csv', mimetype: 'text/csv', buffer: csvBuffer } as Express.Multer.File,
      { nameCol: 'Urun Adi', codeCol: 'Barkod', skuCol: 'SKU', qtyCol: 'Adet' },
      { supplierName: 'Hepsiburada', supplierChannel: 'HEPSIBURADA' },
    );

    expect(previewRes.rows).toHaveLength(1);
    const firstRow = previewRes.rows[0];
    expect(firstRow.status).toBe('MATCHED');
    if (firstRow.status !== 'INVALID') {
      expect(firstRow.matchReason).toBe('SUPPLIER_ANCHOR');
      expect(firstRow.autoAbsorbNewBarcode).toBe(true);
      expect(firstRow.matches[0].variantId).toBe('var-hb-1');
    }

    const commitRes = await importSvc.commit(ctx, {
      supplierName: 'Hepsiburada',
      supplierChannel: 'HEPSIBURADA',
      createBatch: false,
      rows: [
        {
          name: 'Logitech M185 Mouse',
          code: '8690000000125',
          codeType: 'EAN',
          qty: 4,
          sku: 'HBCV0000123ABC',
          action: 'USE_EXISTING',
          targetVariantId: 'var-hb-1',
        },
      ],
    });

    expect(commitRes.createdProductsCount).toBe(0);
    expect(commitRes.absorbedBarcodesCount).toBe(1);
    expect(tx.product.create).not.toHaveBeenCalled();
    expect(tx.variant.create).not.toHaveBeenCalled();
    expect(tx.productBarcode.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          variantId: 'var-hb-1',
          code: '8690000000125',
          codeType: 'EAN',
          supplierChannel: 'HEPSIBURADA',
          isAutoAbsorbed: true,
        }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      ctx,
      'AUTO_ABSORB_SUPPLIER_EAN',
      'Variant',
      'var-hb-1',
      undefined,
      expect.objectContaining({ absorbedCode: '8690000000125', supplierChannel: 'HEPSIBURADA' }),
      tx,
    );
  });

  it('2) TCH-ALT-001 altında 3 kaynaktan 30 ürünün (10 Amazon + 10 HB + 10 TY) aşama ve ERP seri dökümünü doğrular', async () => {
    const { groupRow, thirtyUnits } = makeGroupFixtures();
    const audit: any = { log: jest.fn() };
    const prisma: any = {
      productEquivalenceGroup: {
        findFirst: jest.fn().mockResolvedValue(groupRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(groupRow),
      },
      unit: {
        findMany: jest.fn().mockResolvedValue(thirtyUnits),
      },
      purchaseBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'batch-var-amz', referenceNo: 'ALIM-AMZ-01', supplierChannel: 'AMAZON', supplierName: 'Amazon TR' },
          { id: 'batch-var-hb', referenceNo: 'ALIM-HB-01', supplierChannel: 'HEPSIBURADA', supplierName: 'Hepsiburada' },
          { id: 'batch-var-ty', referenceNo: 'ALIM-TY-01', supplierChannel: 'TRENDYOL', supplierName: 'Trendyol' },
        ]),
      },
    };

    const eqSvc = new EquivalenceService(prisma, audit);
    const detail = await eqSvc.getGroupDetail('TCH-ALT-001');

    expect(detail.group.altCode).toBe('TCH-ALT-001');
    expect(detail.totalsByStage.total).toBe(30);
    expect(detail.totalsByStage.sellable).toBe(11);
    expect(detail.totalsByStage.staging).toBe(5);
    expect(detail.totalsByStage.qc).toBe(4);
    expect(detail.totalsByStage.pendingPutaway).toBe(8);
    expect(detail.totalsByStage.service).toBe(2);
    expect(detail.totalPhysical).toBe(30);
    expect(detail.isOutOfStock).toBe(false);

    const hbMember = detail.members.find((m) => m.sourceChannel === 'HEPSIBURADA')!;
    expect(hbMember.stageCounts.total).toBe(10);
    expect(hbMember.stageCounts.sellable).toBe(5);
    expect(hbMember.stageCounts.staging).toBe(5);
    expect(hbMember.units).toHaveLength(10);
    expect(hbMember.shelfBreakdown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ locationCode: 'RAF-B2', count: 5, warehouseCategory: 'SELLABLE' }),
        expect.objectContaining({ locationCode: 'STAGING-01', count: 5 }),
      ]),
    );
  });

  it('3) Çapraz kanal satışta Hepsiburada listeleme kodu + müşteriye giden fiziksel Amazon EAN yazdırılır (V/K soneksiz)', async () => {
    const { groupRow } = makeGroupFixtures();
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };

    const tx: any = {
      productEquivalenceGroup: {
        findFirst: jest.fn().mockResolvedValue(groupRow),
      },
      equivalenceCodeAlias: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'unit-1' }]),
      unit: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'unit-1',
            erpSerial: '1000000001',
            variantId: 'var-amz',
            status: 'SELLABLE',
            qcGrade: 'A',
            originalBarcodeCode: '8880000000125',
            barcodeCode: '8880000000125',
            locationId: 'loc-RAF-A1',
            location: { code: 'RAF-A1', warehouse: { name: 'Sağlam Depo', category: 'SELLABLE' } },
            variant: groupRow.variants[0],
          },
        ]),
        update: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
      },
      stockMovement: { create: jest.fn().mockResolvedValue({}) },
      processEvent: { create: jest.fn().mockResolvedValue({}) },
    };

    const prisma: any = {
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    const eqSvc = new EquivalenceService(prisma, audit);
    const idSvc = new ProductIdentityService(prisma, audit, eqSvc);

    const dispatchRes = await idSvc.dispatchByAltCode(ctx, whUser, {
      code: 'TCH-ALT-001',
      salesChannel: 'HEPSIBURADA',
      qty: 1,
      warehouseCategory: 'SELLABLE',
      qcGrade: 'A',
      mode: 'SELL',
      orderRef: 'HB-SIP-4455',
    });

    expect(dispatchRes.altCode).toBe('TCH-ALT-001');
    expect(dispatchRes.channelListing).toMatchObject({
      channel: 'HEPSIBURADA',
      listingBarcode: '8690000000123',
      listingSku: 'HBCV000111',
      hasExplicitChannelListing: true,
    });
    expect(dispatchRes.dispatchedUnits).toHaveLength(1);
    expect(dispatchRes.dispatchedUnits[0]).toMatchObject({
      erpSerial: '1000000001',
      sourceChannel: 'AMAZON',
      customerShippedBarcode: '8880000000125',
      channelListingBarcode: '8690000000123',
      warehouseCategory: 'SELLABLE',
      qcGrade: 'A',
      newStatus: 'SOLD',
    });
    expect(dispatchRes.dispatchedUnits[0].customerShippedBarcode).not.toMatch(/[VK]$/);
    expect(dispatchRes.groupRetainedActive).toBe(true);
    expect(tx.unit.update).toHaveBeenCalledWith({
      where: { id: 'unit-1' },
      data: { status: 'SOLD', locationId: null },
    });
    expect(tx.stockMovement.create).toHaveBeenCalledTimes(1);
    expect(tx.processEvent.create).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      ctx,
      'DISPATCH_BY_ALT_CODE',
      'ProductEquivalenceGroup',
      'grp-1',
      undefined,
      expect.objectContaining({
        altCode: 'TCH-ALT-001',
        salesChannel: 'HEPSIBURADA',
        remainingGroupSellable: 0,
        groupRetainedActive: true,
      }),
      tx,
    );
  });

  it('4) Stok 0a düştüğünde TCH-ALT-001 grubu silinmez, ACTIVE kalır ve isOutOfStock=true döner', async () => {
    const { groupRow } = makeGroupFixtures();
    const audit: any = { log: jest.fn() };
    const prisma: any = {
      productEquivalenceGroup: {
        findFirst: jest.fn().mockResolvedValue(groupRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(groupRow),
        findMany: jest.fn().mockResolvedValue([groupRow]),
      },
      unit: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'u-sold',
            erpSerial: '1000000001',
            variantId: 'var-amz',
            status: 'SOLD',
            qcGrade: 'A',
            originalBarcodeCode: '8880000000125',
            barcodeCode: '8880000000125',
            purchaseBatchId: null,
            goodsReceivedAt: null,
            qcCompletedAt: null,
            createdAt: new Date(),
            location: null,
          },
        ]),
        groupBy: jest.fn().mockResolvedValue([{ variantId: 'var-amz', status: 'SOLD', _count: { _all: 1 } }]),
      },
      purchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const eqSvc = new EquivalenceService(prisma, audit);
    const detail = await eqSvc.getGroupDetail('TCH-ALT-001');
    expect(detail.group.status).toBe('ACTIVE');
    expect(detail.totalPhysical).toBe(0);
    expect(detail.totalSellable).toBe(0);
    expect(detail.totalsByStage.sold).toBe(1);
    expect(detail.isOutOfStock).toBe(true);

    const outOfStockList = await eqSvc.listGroups({ stockFilter: 'OUT_OF_STOCK' });
    expect(outOfStockList).toHaveLength(1);
    expect(outOfStockList[0].altCode).toBe('TCH-ALT-001');
    expect(outOfStockList[0].status).toBe('ACTIVE');
    expect(outOfStockList[0].isOutOfStock).toBe(true);
  });

  it('5) 3 seviyeli barkod/seri okuma (TCH-ALT-001 -> GROUP, EAN -> VARIANT_EAN, ERP Seri -> UNIT_SERIAL) çalışır', async () => {
    const { groupRow, thirtyUnits } = makeGroupFixtures();
    const audit: any = { log: jest.fn() };

    // Seviye 1: TCH-ALT-001 -> GROUP
    const prismaLvl1: any = {
      productEquivalenceGroup: {
        findFirst: jest.fn().mockResolvedValue(groupRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(groupRow),
      },
      unit: { findMany: jest.fn().mockResolvedValue(thirtyUnits) },
      purchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const idSvc1 = new ProductIdentityService(prismaLvl1, audit, new EquivalenceService(prismaLvl1, audit));
    const res1 = await idSvc1.scanCode('TCH-ALT-001');
    expect(res1.scanLevel).toBe('GROUP');
    if (res1.scanLevel === 'GROUP') {
      expect(res1.group.group.altCode).toBe('TCH-ALT-001');
      expect(res1.group.members).toHaveLength(3);
    }

    // Seviye 2: EAN -> VARIANT_EAN (Grup & kardeşler görünür)
    const amzVariantWithUnits = {
      ...groupRow.variants[0],
      product: { ...groupRow.variants[0].product, category: { id: 'cat-1', name: 'Mouse' }, brand: { name: 'Logitech' } },
      equivalenceGroup: { ...groupRow, variants: groupRow.variants },
      units: thirtyUnits.filter((u) => u.variantId === 'var-amz'),
    };
    const prismaLvl2: any = {
      productEquivalenceGroup: { findFirst: jest.fn().mockResolvedValue(null) },
      equivalenceCodeAlias: { findFirst: jest.fn().mockResolvedValue(null) },
      unit: { findUnique: jest.fn().mockResolvedValue(null) },
      productBarcode: { findMany: jest.fn().mockResolvedValue([{ variantId: 'var-amz' }]) },
      variant: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([amzVariantWithUnits]),
      },
    };
    const idSvc2 = new ProductIdentityService(prismaLvl2, audit, new EquivalenceService(prismaLvl2, audit));
    const res2 = await idSvc2.scanCode('8880000000125');
    expect(res2.scanLevel).toBe('VARIANT_EAN');
    if (res2.scanLevel === 'VARIANT_EAN') {
      expect(res2.matches[0].equivalenceGroup?.altCode).toBe('TCH-ALT-001');
      expect(res2.matches[0].equivalenceGroup?.siblings).toHaveLength(2);
    }

    // Seviye 3: ERP Seri -> UNIT_SERIAL (Grup > EAN > Fiziksel Stoktaki Cihaz)
    const prismaLvl3: any = {
      productEquivalenceGroup: { findFirst: jest.fn().mockResolvedValue(null) },
      equivalenceCodeAlias: { findFirst: jest.fn().mockResolvedValue(null) },
      unit: {
        findUnique: jest.fn().mockResolvedValue({
          ...thirtyUnits[0],
          variant: {
            ...groupRow.variants[0],
            product: { ...groupRow.variants[0].product, category: { id: 'cat-1', name: 'Mouse' }, brand: { id: 'b-1', name: 'Logitech' } },
            equivalenceGroup: groupRow,
          },
          movements: [],
          inspections: [],
        }),
      },
      purchaseBatch: {
        findUnique: jest.fn().mockResolvedValue({ id: 'batch-var-amz', referenceNo: 'ALIM-AMZ-01', supplierName: 'Amazon', supplierChannel: 'AMAZON' }),
      },
    };
    const idSvc3 = new ProductIdentityService(prismaLvl3, audit, new EquivalenceService(prismaLvl3, audit));
    const res3 = await idSvc3.scanCode('1000000001');
    expect(res3.scanLevel).toBe('UNIT_SERIAL');
    if (res3.scanLevel === 'UNIT_SERIAL') {
      expect(res3.breadcrumb.group?.altCode).toBe('TCH-ALT-001');
      expect(res3.breadcrumb.variant.sourceChannel).toBe('AMAZON');
      expect(res3.unit.erpSerial).toBe('1000000001');
      expect(res3.unit.customerShippedBarcode).toBe('8880000000125');
      expect(res3.unit.locationCode).toBe('RAF-A1');
    }
  });

  it('6) İki grup birleştirildiğinde (TCH-ALT-002 -> TCH-ALT-001) alias kaydedilir ve eski kod okutulunca hedef grup açılır', async () => {
    const { groupRow, thirtyUnits } = makeGroupFixtures();
    const sourceGroup = {
      id: 'grp-2',
      altCode: 'TCH-ALT-002',
      status: 'ACTIVE',
      aliases: [],
      variants: [{ id: 'var-ty' }],
      channelMappings: [],
    };
    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };

    const tx: any = {
      productEquivalenceGroup: {
        findUnique: jest.fn().mockImplementation(({ where }: any) => {
          if (where.id === 'grp-1') return Promise.resolve(groupRow);
          if (where.id === 'grp-2') return Promise.resolve(sourceGroup);
          return Promise.resolve(null);
        }),
        update: jest.fn().mockResolvedValue({ ...sourceGroup, status: 'MERGED' }),
      },
      variant: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue(groupRow.variants),
      },
      equivalenceChannelMapping: {
        findMany: jest.fn().mockResolvedValue(groupRow.channelMappings),
        create: jest.fn(),
        update: jest.fn(),
      },
      equivalenceCodeAlias: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        upsert: jest.fn().mockResolvedValue({ oldCode: 'TCH-ALT-002', groupId: 'grp-1' }),
      },
    };

    const prisma: any = {
      $transaction: jest.fn((fn: any) => fn(tx)),
      productEquivalenceGroup: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(groupRow) // getGroupDetail after merge
          .mockResolvedValueOnce({ id: 'grp-2', altCode: 'TCH-ALT-002', status: 'MERGED' }), // scanCode alias hit
        findUniqueOrThrow: jest.fn().mockResolvedValue(groupRow),
      },
      equivalenceCodeAlias: {
        findFirst: jest.fn().mockResolvedValue({ oldCode: 'TCH-ALT-002', groupId: 'grp-1', group: groupRow }),
      },
      unit: { findMany: jest.fn().mockResolvedValue(thirtyUnits) },
      purchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const eqSvc = new EquivalenceService(prisma, audit);
    const merged = await eqSvc.mergeGroups(ctx, 'grp-1', 'grp-2');
    expect(merged.group.altCode).toBe('TCH-ALT-001');
    expect(tx.equivalenceCodeAlias.upsert).toHaveBeenCalledWith({
      where: { oldCode: 'TCH-ALT-002' },
      update: { groupId: 'grp-1' },
      create: { oldCode: 'TCH-ALT-002', groupId: 'grp-1' },
    });
    expect(tx.productEquivalenceGroup.update).toHaveBeenCalledWith({
      where: { id: 'grp-2' },
      data: { status: 'MERGED' },
    });

    const idSvc = new ProductIdentityService(prisma, audit, eqSvc);
    const aliasScan = await idSvc.scanCode('TCH-ALT-002');
    expect(aliasScan.scanLevel).toBe('GROUP');
    if (aliasScan.scanLevel === 'GROUP') {
      expect(aliasScan.resolvedFromAlias).toBe('TCH-ALT-002');
      expect(aliasScan.group.group.altCode).toBe('TCH-ALT-001');
    }
  });

  it('7) CatalogImportService Amazon (EAN/FCSku/ItemDesc/Units) ve HB Excel sütunlarını otomatik eşler ve ASIN/FNSKU yakalar', async () => {
    const prismaMock: any = {
      productBarcode: { findMany: jest.fn().mockResolvedValue([]) },
      variant: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const importSvc = new CatalogImportService(prismaMock, { log: jest.fn() } as any);

    const buildXlsxFile = async (originalname: string, headers: string[], rowValues: any[][]) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sayfa1');
      ws.addRow(headers);
      rowValues.forEach((rv) => ws.addRow(rv));
      const buffer = Buffer.from(await wb.xlsx.writeBuffer());
      return { originalname, mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer } as any;
    };

    const amazonFile = await buildXlsxFile(
      'amazon_liste_1.xlsx',
      ['EAN', 'FCSku', 'ItemDesc', 'Units'],
      [
        ['8682076352348', 'B0DHCCHHXZ', 'xDrive XD-1010 Fileli Çalışma Koltuğu', 1],
        ['6957141409152', 'X002EXBT8V', 'QCY HT08 MeloBuds Pro', 2],
      ],
    );
    const amzInspect = await importSvc.inspect(amazonFile);
    expect(amzInspect.suggestedMapping.codeCol).toBe('EAN');
    expect(amzInspect.suggestedMapping.skuCol).toBe('FCSku');
    expect(amzInspect.suggestedMapping.nameCol).toBe('ItemDesc');
    expect(amzInspect.suggestedMapping.qtyCol).toBe('Units');
    expect(amzInspect.suggestedSupplierChannel).toBe('AMAZON');

    // Kullanıcı skuCol seçmese dahi B0... / X00... otomatik yakalanmalı
    const amzPreview = await importSvc.preview(amazonFile, {
      nameCol: 'ItemDesc',
      codeCol: 'EAN',
      qtyCol: 'Units',
    });
    expect(amzPreview.rows[0].sku).toBe('B0DHCCHHXZ');
    expect(amzPreview.rows[1].sku).toBe('X002EXBT8V');

    const hbFile = await buildXlsxFile(
      'hb_ekim-1_liste.xlsx',
      ['Ean Barkod', 'İhale Türü', 'Malzeme', 'Malzeme kısa metni', 'Adet', 'Dp.adresi', 'Ürün Tipi', 'Marka', 'Mal grubu', 'Kategori Tanım'],
      [['194644037581', 'Telefon Aksesuar', 'HBCV00007LWMZP', 'Anker Soundcore V20i', 2, 'TLFN-AKS34', 'Kulaklık', 'Anker', '6804', 'Telefon']],
    );
    const hbInspect = await importSvc.inspect(hbFile);
    expect(hbInspect.suggestedMapping.codeCol).toBe('Ean Barkod');
    expect(hbInspect.suggestedMapping.skuCol).toBe('Malzeme');
    expect(hbInspect.suggestedMapping.nameCol).toBe('Malzeme kısa metni');
    expect(hbInspect.suggestedMapping.qtyCol).toBe('Adet');
    expect(hbInspect.suggestedMapping.brandCol).toBe('Marka');
    expect(hbInspect.suggestedMapping.categoryCol).toBe('Kategori Tanım');
    expect(hbInspect.suggestedSupplierChannel).toBe('HEPSIBURADA');
  });
});
