import * as ExcelJS from 'exceljs';
import * as fs from 'fs';
import * as path from 'path';
import {
  analyzeImportBrand,
  CatalogImportService,
  computeImportEquivalenceScore,
  tokenizeImportName,
} from './catalog-import.service';

describe('CatalogImportService — Alternatif Kod Çatısı & Dosya İçi Eşleştirme', () => {
  describe('computeImportEquivalenceScore (Uzun Amazon vs Kesik HB Başlıkları)', () => {
    it('Anker Soundcore V20i (farklı EAN) yüksek skorla eşleşir', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Anker Soundcore V20i Bluetooth Kulaklık,'),
        candTokens: tokenizeImportName('Anker Soundcore V20i TWS Kulaklık Siyah, A3876'),
        rowBrand: 'anker',
        candBrand: 'anker',
      });
      expect(score).not.toBeNull();
      expect(score!).toBeGreaterThanOrEqual(70);
    });

    it('Huawei FreeBuds SE 2 (20+ kelimelik Amazon vs kısa HB başlığı) eşleşir', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Huawei Freebuds Se 2 - Beyaz-Beyaz'),
        candTokens: tokenizeImportName(
          'HUAWEI FreeBuds SE 2, 40 Saatlik Pil Ömrü, Canlı Renkler ve Taşınabilir Tasarım, 10 Dakikalık Şarjla 3 Saat Müzik Keyfi, IP54 Toz ve Su Sıçramasına Dayanıklılık, Güçlü Bluetooth 5.3 Bağlantısı, Mavi',
        ),
      });
      expect(score).not.toBeNull();
      expect(score!).toBeGreaterThanOrEqual(70);
    });

    it('JBL Tune 520BT (40 karakter kesik "Bluetoot") prefix eşleşmesiyle yakalanır', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Jbl Tune 520BT Siyah Kulak Üstü Bluetoot'),
        candTokens: tokenizeImportName('JBL Tune 520BT Multi Connect Wireless Kulaklık, Siyah'),
      });
      expect(score).not.toBeNull();
      expect(score!).toBeGreaterThanOrEqual(55);
    });

    it('QCY HT08 MeloBuds Pro (kesik "Adapti") eşleşir', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Qcy HT08 Melobuds Pro Hi-Res Ldac Adapti'),
        candTokens: tokenizeImportName(
          'QCY HT08 MeloBuds Pro Hi-Res LDAC Adaptif ANC 6 mikrofon Bluetooth 5.3 Kablosuz Kulaklık Siyah',
        ),
      });
      expect(score).not.toBeNull();
      expect(score!).toBeGreaterThanOrEqual(70);
    });

    it('Aynı markanın farklı modelleri (QCY T13 ANC vs QCY HT08 MeloBuds Pro) yanlış eşleşmez', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Qcy T13 ANC 4 Mikrofon Bluetooth 5.3 Kab'),
        candTokens: tokenizeImportName(
          'QCY HT08 MeloBuds Pro Hi-Res LDAC Adaptif ANC 6 mikrofon Bluetooth 5.3 Kablosuz Kulaklık Siyah',
        ),
      });
      expect(score).toBeNull();
    });

    it('Farklı markalar (Samsung vs Amazfit) kesinlikle reddedilir', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Amazfit Bip U Akıllı Saat (Amazfit Türkiye Garantili)'),
        candTokens: tokenizeImportName('Samsung Galaxy Z Flip6 (Samsung Türkiye Garantili)'),
        rowBrand: 'amazfit',
        candBrand: 'samsung',
      });
      expect(score).toBeNull();
    });

    it('Aynı EAN (sameCode=true) her zaman yüksek skorla dosya içi aday döner', () => {
      const score = computeImportEquivalenceScore({
        rowTokens: tokenizeImportName('Qcy T13 ANC 4 Mikrofon Bluetooth 5.3 Kab'),
        candTokens: tokenizeImportName('QCY T13 Anc 4 Mikrofon Bluetooth 5.3 Kablosuz Kulaklık Siyah'),
        sameCode: true,
      });
      expect(score).toBe(99);
    });
  });

  describe('preview() — İsim Benzerliği Önerilerinin Kaldırılması & Kesin EAN/SKU Eşleştirmesi', () => {
    const mockPrisma: any = {
      productBarcode: { findMany: jest.fn().mockResolvedValue([]) },
      variant: { findMany: jest.fn().mockResolvedValue([]) },
      brand: { findMany: jest.fn().mockResolvedValue([{ name: 'Huawei' }, { name: 'JBL' }, { name: 'Anker' }, { name: 'QCY' }]) },
    };
    const mockAudit: any = { log: jest.fn() };
    const mockCatalog: any = {};
    const mockEquivalence: any = { linkVariantInTransaction: jest.fn().mockResolvedValue({ id: 'grp-1' }) };

    const service = new CatalogImportService(mockPrisma, mockAudit, mockEquivalence, mockCatalog);

    it('2_Alternatif_Kod_Catisi_Test.xlsx için isim bazlı potentialEquivalents önerisi üretmez; yalnızca aynı EAN/SKU çiftlerini otomatik bağlar', async () => {
      const xlsxPath = path.resolve(
        __dirname,
        '../../../../Sample Data/Test_Belgeleri/2_Alternatif_Kod_Catisi_Test.xlsx',
      );
      const buf = fs.readFileSync(xlsxPath);

      const res = await service.preview(
        { buffer: buf, originalname: '2_Alternatif_Kod_Catisi_Test.xlsx' } as any,
        {
          nameCol: 'Ürün Adı',
          codeCol: 'EAN',
          qtyCol: 'Adet',
          skuCol: 'SKU',
        },
      );

      expect(res.rows).toHaveLength(10);

      // Hiçbir satırda isim tahminine dayalı öneri (potentialEquivalents) olmamalı
      for (const row of res.rows) {
        expect((row as any).potentialEquivalents ?? []).toEqual([]);
      }

      // Farklı EAN & farklı SKU çiftlerinde (index 1, 3, 5) otomatik birleştirme yapılmamalı
      for (const diffPairIdx of [1, 3, 5]) {
        expect((res.rows[diffPairIdx] as any).linkToEquivalenceRowNumber).toBeUndefined();
      }

      // Aynı EAN çiftlerinde (index 7 ve 9) ilk satırla linkToEquivalenceRowNumber otomatik bağlanmalı
      expect((res.rows[7] as any).linkToEquivalenceRowNumber).toBe(res.rows[6].rowNumbers[0]);
      expect((res.rows[9] as any).linkToEquivalenceRowNumber).toBe(res.rows[8].rowNumbers[0]);
    });
  });

  describe('commit() — linkToEquivalenceRowNumber ile Tek İşlemde TCH-ALT Oluşturma', () => {
    it('İki yeni satırı linkToEquivalenceRowNumber üzerinden aynı transaction içinde TCH-ALT çatısına bağlar', async () => {
      let varCounter = 0;
      const txMock: any = {
        brand: {
          findFirst: jest.fn().mockResolvedValue({ id: 'brand-1', name: 'Tanımsız' }),
          findUnique: jest.fn().mockResolvedValue({ id: 'brand-1', name: 'Tanımsız' }),
        },
        category: {
          findFirst: jest.fn().mockResolvedValue({ id: 'cat-1', name: 'Tamamlanacak' }),
        },
        variant: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockImplementation(async ({ data }) => {
            varCounter += 1;
            return { id: `var-${varCounter}`, sku: data.sku };
          }),
        },
        product: {
          create: jest.fn().mockImplementation(async ({ data }) => ({ id: `prod-${varCounter + 1}`, name: data.name })),
        },
        productBarcode: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue({ id: 'bc-1' }),
        },
      };

      const prismaMock: any = {
        $transaction: jest.fn().mockImplementation(async (fn: any) => fn(txMock)),
      };
      const auditMock: any = { log: jest.fn().mockResolvedValue(undefined) };
      const equivalenceMock: any = {
        linkVariantInTransaction: jest.fn().mockResolvedValue({ id: 'grp-new', altCode: 'TCH-ALT-0001' }),
      };

      const service = new CatalogImportService(prismaMock, auditMock, equivalenceMock, undefined);

      const res = await service.commit(
        { userId: 'u-1', actorEmail: 'admin@test.local' } as any,
        {
          createBatch: false,
          rows: [
            {
              rowNumber: 2,
              name: 'JBL Tune 520BT Multi Connect Wireless Kulaklık, Siyah',
              code: '50036394963',
              codeType: 'EAN' as any,
              qty: 1,
              action: 'CREATE_DRAFT',
              sku: 'B0BYWMLVG1',
            },
            {
              rowNumber: 3,
              name: 'Jbl Tune 520BT Siyah Kulak Üstü Bluetoot',
              code: '6925281964725',
              codeType: 'EAN' as any,
              qty: 1,
              action: 'CREATE_DRAFT',
              sku: 'HBCV0000AHW5X3',
              linkToEquivalenceRowNumber: 2,
            },
          ],
        },
      );

      expect(res.createdProductsCount).toBe(2);
      expect(res.linkedGroupsCount).toBe(1);
      expect(equivalenceMock.linkVariantInTransaction).toHaveBeenCalledTimes(1);
      expect(equivalenceMock.linkVariantInTransaction).toHaveBeenCalledWith(txMock, expect.anything(), {
        newVariantId: 'var-2',
        targetVariantId: 'var-1',
        canonicalName: 'Jbl Tune 520BT Siyah Kulak Üstü Bluetoot',
      });
    });
  });

  describe('İki Belgeli Sistem (CATALOG_ONLY vs PURCHASE_ORDER)', () => {
    function makeTwoDocMocks() {
      let seq = 0;
      const txMock: any = {
        brand: {
          findFirst: jest.fn().mockResolvedValue({ id: 'brand-1', name: 'Tanımsız' }),
          findUnique: jest.fn().mockResolvedValue({ id: 'brand-1', name: 'Tanımsız' }),
          create: jest.fn().mockResolvedValue({ id: 'brand-1', name: 'Tanımsız' }),
        },
        category: {
          findFirst: jest.fn().mockResolvedValue({ id: 'cat-1', name: 'Tamamlanacak' }),
          create: jest.fn().mockResolvedValue({ id: 'cat-1', name: 'Tamamlanacak' }),
        },
        variant: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockImplementation(async ({ data }) => {
            seq += 1;
            return { id: `var-${seq}`, sku: data.sku };
          }),
        },
        product: {
          create: jest.fn().mockImplementation(async ({ data }) => ({
            id: `prod-${seq + 1}`,
            name: data.name,
            status: data.status,
            needsEnrichment: data.needsEnrichment,
          })),
        },
        productBarcode: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue({ id: 'bc-1' }),
        },
        purchaseBatch: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockImplementation(async ({ data }) => ({
            id: 'batch-1',
            ...data,
          })),
        },
        purchaseBatchItem: {
          create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'item-1', ...data })),
        },
        processEvent: {
          create: jest.fn().mockResolvedValue({ id: BigInt(1) }),
        },
      };
      const prismaMock: any = {
        $transaction: jest.fn().mockImplementation(async (fn: any) => fn(txMock)),
      };
      const auditMock: any = { log: jest.fn().mockResolvedValue(undefined) };
      const equivalenceMock: any = { linkVariantInTransaction: jest.fn() };
      const service = new CatalogImportService(prismaMock, auditMock, equivalenceMock, undefined);
      return { txMock, prismaMock, service };
    }

    it('Belge 1 (CATALOG_ONLY): tamamlanmış (ACTIVE) kart oluşturur ve createBatch=true gelse bile alım partisi açmaz', async () => {
      const { txMock, service } = makeTwoDocMocks();
      const res = await service.commit(
        { userId: 'u-cat', actorEmail: 'katalog@test.local' } as any,
        {
          importMode: 'CATALOG_ONLY',
          createBatch: true,
          rows: [
            {
              rowNumber: 2,
              name: 'Apple AirPods 4',
              code: '195949689529',
              codeType: 'EAN' as any,
              sku: 'AP-4-TEST',
              qty: 1,
              action: 'CREATE_DRAFT',
            },
          ],
        },
      );

      expect(res.importMode).toBe('CATALOG_ONLY');
      expect(res.batch).toBeUndefined();
      expect(txMock.purchaseBatch.create).not.toHaveBeenCalled();
      expect(txMock.product.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'ACTIVE',
            needsEnrichment: false,
          }),
        }),
      );
    });

    it('Belge 2 (PURCHASE_ORDER): maliyet yoksa reddeder; maliyet varsa isPurchased=true ve CARDS_DONE parti açar', async () => {
      const { txMock, service } = makeTwoDocMocks();

      await expect(
        service.commit(
          { userId: 'u-buy', actorEmail: 'satinalma@test.local' } as any,
          {
            importMode: 'PURCHASE_ORDER',
            createBatch: true,
            rows: [
              {
                rowNumber: 2,
                name: 'Anker Soundcore Liberty 4',
                code: '0194644155971',
                codeType: 'EAN' as any,
                sku: 'ANK-L4',
                qty: 5,
                action: 'CREATE_DRAFT',
              },
            ],
          },
        ),
      ).rejects.toThrow('maliyet bilgisi zorunludur');

      const okRes = await service.commit(
        { userId: 'u-buy', actorEmail: 'satinalma@test.local' } as any,
        {
          importMode: 'PURCHASE_ORDER',
          createBatch: true,
          supplierName: 'Arena Bilgisayar',
          rows: [
            {
              rowNumber: 2,
              name: 'Anker Soundcore Liberty 4',
              code: '0194644155971',
              codeType: 'EAN' as any,
              sku: 'ANK-L4',
              qty: 5,
              costPrice: 2450.5,
              action: 'CREATE_DRAFT',
            },
          ],
        },
      );

      expect(okRes.importMode).toBe('PURCHASE_ORDER');
      expect(okRes.batch).toBeTruthy();
      expect(txMock.purchaseBatch.create).toHaveBeenCalledTimes(1);
      const batchCreateArg = txMock.purchaseBatch.create.mock.calls[0][0];
      expect(batchCreateArg.data.isPurchased).toBe(true);
      expect(batchCreateArg.data.stage).toBe('CARDS_DONE');
      expect(batchCreateArg.data.items.create[0].expectedQty).toBe(5);
      expect(Number(batchCreateArg.data.items.create[0].expectedUnitPrice)).toBe(2450.5);
    });
  });

  describe('Yeni Marka / Satıcı Öneki Uyarısı ve Karşılaştırmalı Excel Renklendirme', () => {
    it('analyzeImportBrand: "Teknokapsül Huawei" gibi satıcı önekli markalarda ve kayıtlı olmayan markalarda Yeni Marka uyarısı üretir', () => {
      const dbBrands = new Map<string, string>([
        ['huawei', 'Huawei'],
        ['apple', 'Apple'],
      ]);

      const prefixedTitle = analyzeImportBrand({
        productName: 'Teknokapsül Huawei FreeBuds SE 2 Bluetooth Kulaklık',
        existingDbBrands: dbBrands,
      });
      expect(prefixedTitle.isNewBrand).toBe(true);
      expect(prefixedTitle.isSellerPrefixedBrand).toBe(true);
      expect(prefixedTitle.suggestedBrand).toBe('Huawei');
      expect(prefixedTitle.brandName).toBe('Teknokapsül Huawei');
      expect(prefixedTitle.warning).toContain('Yeni Marka');

      const prefixedCol = analyzeImportBrand({
        brandName: 'Teknokapsül Huawei',
        productName: 'Huawei FreeBuds SE 2',
        existingDbBrands: dbBrands,
      });
      expect(prefixedCol.isNewBrand).toBe(true);
      expect(prefixedCol.suggestedBrand).toBe('Huawei');

      const cleanKnown = analyzeImportBrand({
        brandName: 'huawei',
        productName: 'Huawei FreeBuds SE 2',
        existingDbBrands: dbBrands,
      });
      expect(cleanKnown.isNewBrand).toBe(false);
      expect(cleanKnown.brandName).toBe('Huawei');
      expect(cleanKnown.warning).toBeUndefined();

      const unknownBrand = analyzeImportBrand({
        brandName: 'YeniUltraMarka',
        productName: 'YeniUltraMarka Akıllı Saat',
        existingDbBrands: dbBrands,
      });
      expect(unknownBrand.isNewBrand).toBe(true);
      expect(unknownBrand.warning).toContain('Yeni Marka');
    });

    it('buildComparisonWorkbook: Yeni Marka tespit edilen satırın Marka hücresini dikkat çekici sarı/kırmızı ile vurgular', async () => {
      const prismaMock: any = {
        brand: { findMany: jest.fn().mockResolvedValue([{ name: 'Huawei' }]) },
      };
      const service = new CatalogImportService(prismaMock, { log: jest.fn() } as any, undefined, undefined);

      const buf = await service.buildComparisonWorkbook({
        fileName: 'tedarikci_listesi.xlsx',
        rows: [
          {
            rowNumbers: [2],
            rawName: 'Teknokapsül Huawei FreeBuds SE 2',
            name: 'Teknokapsül Huawei FreeBuds SE 2',
            code: '6942103109999',
            qty: 3,
            brandName: 'Teknokapsül Huawei',
            status: 'NEW_DRAFT',
            action: 'CREATE_DRAFT',
          },
          {
            rowNumbers: [3],
            rawName: 'Huawei Watch Fit 3',
            name: 'Huawei Watch Fit 3',
            code: '6942103108888',
            qty: 2,
            brandName: 'Huawei',
            status: 'MATCHED',
            action: 'USE_EXISTING',
          },
        ],
      });

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const ws = wb.getWorksheet('Karsilastirma_Raporu')!;
      const newBrandCell = ws.getRow(2).getCell(8); // Marka sütunu
      const cleanBrandCell = ws.getRow(3).getCell(8);

      expect(String(newBrandCell.value)).toContain('Teknokapsül Huawei');
      expect(String(newBrandCell.value)).toContain('YENİ MARKA');
      expect((newBrandCell.fill as any)?.fgColor?.argb).toBe('FFFFEB3B');
      expect(newBrandCell.font?.color?.argb).toBe('FF991B1B');

      expect(cleanBrandCell.value).toBe('Huawei');
      expect((cleanBrandCell.fill as any)?.fgColor?.argb).toBeUndefined();
    });
  });

  describe('Tam Katalog Excel Export & İnternetsiz Re-Import (Eksik Alan Tamamlama)', () => {
    it('Tam katalog sütunlarını inspect/preview aşamasında otomatik tanır ve tüm alanları ayrıştırır', async () => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Ürün Kataloğu');
      ws.addRow([
        'Ürün Adı',
        'Varyant Adı',
        'Birincil Barkod',
        'Barkod Tipi',
        'Tüm Barkodlar',
        'SKU',
        'SKU 2',
        'Tedarikçi Kodu',
        'Tedarikçi Kanalı',
        'Marka',
        'Model',
        'Kategori Yolu',
        'Açıklama',
        'Ana Görsel URL',
        'Ek Görseller',
        'Kaynak URL',
        'Teknik Özellikler',
        'Etiketler',
        'Liste Fiyatı',
        'Satış Fiyatı',
        'KDV (%)',
        'Durum',
        'Seri Takip Politikası',
        'Alternatif Çatı Kodu',
        'Alternatif Çatı Adı',
      ]);
      ws.addRow([
        'Anker Soundcore Q30 Bluetooth Kulaklık',
        'Siyah',
        '0194644058593',
        'EAN',
        'EAN:0194644058593 | AMAZON_ASIN:B08HMWZBXC | HB_SKU:HBV0000123ABC',
        'ANK-Q30-BLK',
        'ALT-Q30',
        'SUP-Q30',
        'AMAZON',
        'Anker',
        'A3028',
        'Elektronik > Ses Sistemleri > Kulaklık',
        'Aktif gürültü önleyici kablosuz kulaklık.',
        'https://example.com/q30-main.jpg',
        'https://example.com/q30-2.jpg | https://example.com/q30-3.jpg',
        'https://www.amazon.com.tr/dp/B08HMWZBXC',
        '{"Renk":"Siyah","Bağlantı":"Bluetooth 5.0"}',
        'Yeni, Çok Satan',
        2999.9,
        2499.9,
        20,
        'ACTIVE',
        'REQUIRED',
        'TCH-ALT-001',
        'Anker Q30 Ailesi',
      ]);
      const buf = Buffer.from(await wb.xlsx.writeBuffer());

      const prismaMock: any = {
        productBarcode: { findMany: jest.fn().mockResolvedValue([]) },
        variant: { findMany: jest.fn().mockResolvedValue([]) },
        brand: { findMany: jest.fn().mockResolvedValue([{ name: 'Anker' }]) },
        productEquivalenceGroup: {
          findMany: jest.fn().mockResolvedValue([{ id: 'eq-1', altCode: 'TCH-ALT-001' }]),
        },
      };
      const service = new CatalogImportService(prismaMock, { log: jest.fn() } as any);

      const inspected = await service.inspect({ buffer: buf, originalname: 'Tam_Katalog.xlsx' } as any, 'CATALOG_ONLY');
      expect(inspected.isStandardFormat).toBe(true);
      expect(inspected.suggestedMapping.descriptionCol).toBe('Açıklama');
      expect(inspected.suggestedMapping.imageUrlCol).toBe('Ana Görsel URL');
      expect(inspected.suggestedMapping.allBarcodesCol).toBe('Tüm Barkodlar');
      expect(inspected.suggestedMapping.altCodeCol).toBe('Alternatif Çatı Kodu');

      const previewed = await service.preview(
        { buffer: buf, originalname: 'Tam_Katalog.xlsx' } as any,
        inspected.suggestedMapping as any,
        { mode: 'CATALOG_ONLY' },
      );
      expect(previewed.rows).toHaveLength(1);
      const row: any = previewed.rows[0];
      expect(row.enrichmentSource).toBe('Excel Tam Katalog');
      expect(row.categoryPath).toEqual(['Elektronik', 'Ses Sistemleri', 'Kulaklık']);
      expect(row.attributes).toEqual({ Renk: 'Siyah', Bağlantı: 'Bluetooth 5.0' });
      expect(row.extraBarcodes).toHaveLength(3);
      expect(row.images).toEqual(['https://example.com/q30-2.jpg', 'https://example.com/q30-3.jpg']);
      expect(row.linkToEquivalenceGroupId).toBe('eq-1');
    });

    it('commit() USE_EXISTING satırında mevcut dolu verilere dokunmadan yalnızca boş alanları ve eksik barkodları tamamlar', async () => {
      const productUpdateMock = jest.fn();
      const variantUpdateMock = jest.fn();
      const barcodeCreateMock = jest.fn();
      const txMock: any = {
        variant: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'var-existing',
            sku: 'ANK-Q30-BLK',
            sku2: 'MEVCUT-SKU2',
            supplierCode: null,
            sourceChannel: null,
            listPrice: null,
            salePrice: null,
            attributes: { Renk: 'Siyah' },
            barcodes: [{ id: 'bc-1', codeType: 'EAN', code: '0194644058593', isPrimary: true }],
            product: {
              id: 'prod-existing',
              name: 'Mevcut Ürün Adı',
              model: null,
              description: 'Mevcut dolu açıklama korunmalı',
              imageUrl: null,
              images: [],
              sourceUrl: null,
              tags: [],
              brand: { id: 'b-1', name: 'Anker' },
              category: { id: 'c-1', name: 'Kulaklık' },
            },
          }),
          update: variantUpdateMock,
        },
        product: { update: productUpdateMock },
        productBarcode: { create: barcodeCreateMock },
      };
      const prismaMock: any = {
        $transaction: jest.fn().mockImplementation(async (fn: any) => fn(txMock)),
      };
      const service = new CatalogImportService(prismaMock, { log: jest.fn() } as any);

      const res = await service.commit({ userId: 'u-1' } as any, {
        importMode: 'CATALOG_ONLY',
        createBatch: false,
        rows: [
          {
            name: 'Anker Soundcore Q30',
            code: '0194644058593',
            codeType: 'EAN',
            extraBarcodes: [
              { code: '0194644058593', codeType: 'EAN' },
              { code: 'B08HMWZBXC', codeType: 'AMAZON_ASIN' },
            ],
            action: 'USE_EXISTING',
            targetVariantId: 'var-existing',
            sku2: 'YENI-SKU2-YAZILMAMALI',
            supplierCode: 'SUP-Q30',
            sourceChannel: 'AMAZON',
            model: 'A3028',
            description: 'Excel açıklaması mevcut olanı ezmemeli',
            imageUrl: 'https://example.com/q30-main.jpg',
            attributes: { Renk: 'Beyaz', Bağlantı: 'Bluetooth 5.0' },
          },
        ],
      });

      expect((res as any).enrichedExistingCount).toBe(1);
      // Mevcut dolu description ezilmemeli; sadece boş olan model ve imageUrl yazılmalı
      expect(productUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'prod-existing' },
          data: expect.objectContaining({
            model: 'A3028',
            imageUrl: 'https://example.com/q30-main.jpg',
          }),
        }),
      );
      expect(productUpdateMock.mock.calls[0][0].data.description).toBeUndefined();

      // Mevcut sku2 ve Renk korunmalı; sadece boş supplierCode/sourceChannel/Bağlantı eklenmeli
      expect(variantUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'var-existing' },
          data: expect.objectContaining({
            supplierCode: 'SUP-Q30',
            sourceChannel: 'AMAZON',
            attributes: { Renk: 'Siyah', Bağlantı: 'Bluetooth 5.0' },
          }),
        }),
      );
      expect(variantUpdateMock.mock.calls[0][0].data.sku2).toBeUndefined();

      // Yalnızca eksik barkod (AMAZON_ASIN:B08HMWZBXC) eklenmeli, mevcut EAN tekrar eklenmemeli
      expect(barcodeCreateMock).toHaveBeenCalledTimes(1);
      expect(barcodeCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variantId: 'var-existing',
            codeType: 'AMAZON_ASIN',
            code: 'B08HMWZBXC',
          }),
        }),
      );
    });

    it('Aynı barkoda sahip satırlar farklı birim maliyetle geldiğinde ağırlıklı ortalama hesaplar', async () => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sheet1');
      ws.addRow(['EAN', 'Ürün Adı', 'Adet', 'Birim Maliyet']);
      ws.addRow(['0029981', 'Jbl Tune 530BT Multi Connect', 1, 1499]);
      ws.addRow(['0029981', 'Jbl Tune 530BT Multi Connect', 1, 799]);
      const buf = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);

      const prismaMock: any = {
        productBarcode: { findMany: jest.fn().mockResolvedValue([]) },
        variant: { findMany: jest.fn().mockResolvedValue([]) },
        brand: { findMany: jest.fn().mockResolvedValue([]) },
        equivalenceGroup: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = new CatalogImportService(prismaMock, { log: jest.fn() } as any);
      const preview = await service.preview(
        {
          buffer: buf,
          originalname: 'test.xlsx',
          mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        } as any,
        {
          nameCol: 'Ürün Adı',
          codeCol: 'EAN',
          qtyCol: 'Adet',
          costCol: 'Birim Maliyet',
        },
        { mode: 'PURCHASE_ORDER' },
      );

      expect(preview.rows).toHaveLength(1);
      expect(preview.rows[0].qty).toBe(2);
      expect(preview.rows[0].costPrice).toBe(1149);
      expect(preview.rows[0].qty * preview.rows[0].costPrice!).toBe(2298);
      expect(preview.rows[0].warnings.some((w: string) => w.includes('ağırlıklı ortalama'))).toBe(true);
    });
  });
});
