import { Test, TestingModule } from '@nestjs/testing';
import { EnrichmentService } from './enrichment.service';
import { TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';
import { HepsiburadaService } from './hepsiburada.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

describe('EnrichmentService - High-Speed Multi-Layer Intelligence', () => {
  let service: EnrichmentService;
  let turkishIntel: TurkishCatalogIntelligenceService;
  let hbService: Partial<HepsiburadaService>;

  beforeEach(async () => {
    hbService = {
      lookupInMerchantApi: jest.fn().mockResolvedValue(null),
      searchByBarcodeWeb: jest.fn().mockResolvedValue(null),
      lookupHbBySellerCode: jest.fn().mockResolvedValue(null),
      lookupTrendyol: jest.fn().mockResolvedValue(null),
      searchAmazonByBarcodeWeb: jest.fn().mockResolvedValue(null),
      searchAmazonByNameWeb: jest.fn().mockResolvedValue(null),
      lookupAmazon: jest.fn().mockResolvedValue(null),
      fetchAmazonByAsin: jest.fn().mockResolvedValue(null),
      searchByProductNameWeb: jest.fn().mockResolvedValue(null),
      lookupByBarcodeOrSellerCode: jest.fn().mockResolvedValue(null),
      fetchPublicProductPage: jest.fn().mockResolvedValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EnrichmentService,
        TurkishCatalogIntelligenceService,
        { provide: HepsiburadaService, useValue: hbService },
        {
          provide: PrismaService,
          useValue: {
            category: { findFirst: jest.fn(), create: jest.fn() },
            barcode: { findFirst: jest.fn() },
            variant: { findFirst: jest.fn() },
          },
        },
        {
          provide: AuditService,
          useValue: { log: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<EnrichmentService>(EnrichmentService);
    turkishIntel = module.get<TurkishCatalogIntelligenceService>(TurkishCatalogIntelligenceService);
  });

  it('Sıra 1 -> 2 -> 3 -> 4: HB ve Trendyol sonuç vermezse Türkçe Ürün Zekası + Görsel Garantisi devreye girer', async () => {
    // 8710103472636: Philips Buharlı Pişirici ve Blender SCF870/22
    const res = await service.lookupCodes(['8710103472636']);

    expect(res.confidence).toBe('HIGH');
    expect(res.title).toContain('Philips');
    expect(res.model).toBe('SCF870/22');
    expect(res.brand).toBe('PHILIPS');
    expect(res.categoryPath).toContain('Mutfak Aletleri');
    expect(res.imageUrl).toBeTruthy();
    expect(res.images?.length).toBeGreaterThan(0);
    // Sıralama kontrolü: Önce HB Barkod, sonra Trendyol denenmiş olmalı
    expect(hbService.lookupInMerchantApi).toHaveBeenCalledWith(['8710103472636']);
    expect(hbService.lookupTrendyol).toHaveBeenCalledWith('8710103472636');
  });

  it('HB Barkod bulunamazsa HB Satıcı Stok Kodu (HBCV...) üzerinden arar', async () => {
    (hbService.lookupHbBySellerCode as jest.Mock).mockResolvedValueOnce({
      name: 'Samsung EP-DA705B TypeC TypeC Kablo (25W) - Siyah',
      brandName: 'Samsung',
      imageUrl: 'https://productimages.hepsiburada.net/s/74/375/110000016331641.jpg',
      hbSku: 'HBCV000005PKL3',
      source: 'Hepsiburada Satıcı/HB Kodu (HBCV000005PKL3)',
    });

    const res = await service.lookupCodes(['8801643993566', 'HBCV000005PKL3']);
    expect(res.confidence).toBe('HIGH');
    expect(res.title).toContain('Samsung EP-DA705B');
    expect(res.imageUrl).toContain('hepsiburada.net');
    expect(res.matchedVia).toBe('SELLER_CODE');
    expect(hbService.lookupInMerchantApi).toHaveBeenCalled();
    expect(hbService.lookupHbBySellerCode).toHaveBeenCalledWith(['HBCV000005PKL3'], undefined);
    expect(hbService.lookupTrendyol).not.toHaveBeenCalled();
  });

  it('Satıcı stok kodundan bulunduğunda Excel EAN barkodunu (ör. 194644037819) kesinlikle korur', async () => {
    (hbService.lookupHbBySellerCode as jest.Mock).mockResolvedValueOnce({
      name: 'Anker Soundcore Örnek Ürün',
      brandName: 'Anker',
      barcode: '0194644999999', // Pazaryerindeki barkod farklı olsa bile
      imageUrl: 'https://productimages.hepsiburada.net/anker.jpg',
      hbSku: 'HBCV00006NHP8E',
      source: 'Hepsiburada Satıcı/HB Kodu (HBCV00006NHP8E)',
    });

    const res = await service.lookupCodes(['194644037819', 'HBCV00006NHP8E']);
    expect(res.confidence).toBe('HIGH');
    expect(res.matchedVia).toBe('SELLER_CODE');
    expect(res.barcode).toBe('194644037819');
  });

  it('HB Barkod ve HB Satıcı Kodu bulunamazsa Trendyol API üzerinden barkod ile arar', async () => {
    (hbService.lookupTrendyol as jest.Mock).mockResolvedValueOnce({
      name: 'Spigen iPhone Cam Ekran Koruyucu',
      brandName: 'Spigen',
      model: 'AGL03385',
      imageUrl: 'https://cdn.dsmcdn.com/ty1626/prod/QC/test.jpg',
      barcode: '8809811851229',
      attributes: { Renk: 'Şeffaf' },
      source: 'Trendyol Satıcı API',
    });

    const res = await service.lookupCodes(['8809811851229', 'STOK123']);
    expect(res.confidence).toBe('HIGH');
    expect(res.source).toBe('Trendyol Satıcı API');
    expect(res.imageUrl).toBe('https://cdn.dsmcdn.com/ty1626/prod/QC/test.jpg');
    expect(res.attributes).toHaveProperty('Renk', 'Şeffaf');
    expect(hbService.lookupTrendyol).toHaveBeenCalledWith('8809811851229');
  });

  it('Katman 4: Bilinmeyen EAN + SAP 40-karakter kesik metni regex ile tamamlar ve görsel garantisi sağlar', async () => {
    const res = await service.lookupCodes(['8806091234567'], {
      hintName: 'Samsung EP-DA705B TypeC TypeC Kablo (25W',
    });

    expect(res.confidence).toBe('MEDIUM');
    expect(res.title).toBe('Samsung EP-DA705B TypeC TypeC Kablo (25W Hızlı Şarj ve Data Kablosu - 1 Metre)');
    expect(res.brand).toBe('SAMSUNG');
    expect(res.model).toBe('EP-DA705B');
    expect(res.categoryPath).toEqual(['Telefon', 'Data Kabloları']);
    expect(res.attributes).toHaveProperty('Model', 'EP-DA705B');
    expect(res.attributes?.['Teknik Kapasite / Varyant']).toContain('25W');
    expect(res.imageUrl).toBeTruthy();
  });

  it('Sıra 1: HB Barkod API eşleşmesi bulunduğunda sonraki adımlara geçmeden doğru candidate üretir', async () => {
    (hbService.lookupInMerchantApi as jest.Mock).mockResolvedValueOnce({
      name: 'Spigen Ultra Hybrid Siyah Kılıf',
      model: 'ACS05001',
      brandName: 'Spigen',
      imageUrl: 'https://productimages.hepsiburada.net/test.jpg',
      categoryPath: ['Elektronik', 'Kılıflar'],
      barcode: '8809811860001',
      source: 'Hepsiburada Merchant API',
    });

    const res = await service.lookupCodes(['8809811860001']);
    expect(res.confidence).toBe('HIGH');
    expect(res.title).toBe('Spigen Ultra Hybrid Siyah Kılıf');
    expect(res.brand).toBe('SPIGEN');
    expect(res.matchedBy).toBe('HEPSIBURADA_API');
    expect(hbService.lookupTrendyol).not.toHaveBeenCalled();
  });

  it('Sıra 4: HB ve Trendyol bulunamazsa Amazon Türkiye araması üzerinden EAN barkod ile ürünü bulur', async () => {
    (hbService.searchAmazonByBarcodeWeb as jest.Mock).mockResolvedValueOnce({
      name: 'Spigen Apple Watch 49/46mm Ultra 4/3/2/1 / Seri 12/11/10 ile Uyumlu Kordon Kayış Band Rugged Band Matte Black - AMP02854',
      brandName: 'Spigen',
      model: 'AMP02854',
      imageUrl: 'https://m.media-amazon.com/images/I/61ht6gC4CfL._AC_SL1200_.jpg',
      categoryPath: ['Elektronik', 'Giyilebilir Teknoloji', 'Akıllı Saat Aksesuarları', 'Kordonlar'],
      barcode: '8809756646454',
      attributes: { Renk: 'Matte Black', 'Model Numarası': 'AMP02854' },
      source: 'Amazon.com.tr Barkod Arama (8809756646454)',
    });

    const res = await service.lookupCodes(['8809756646454', 'HBCV00000MLPXS']);
    expect(res.confidence).toBe('HIGH');
    expect(res.title).toContain('Spigen Apple Watch');
    expect(res.brand).toBe('SPIGEN');
    expect(res.model).toBe('AMP02854');
    expect(res.imageUrl).toContain('m.media-amazon.com');
    expect(res.matchedBy).toBe('AMAZON_MARKETPLACE');
    expect(hbService.searchAmazonByBarcodeWeb).toHaveBeenCalledWith('8809756646454', undefined);
  });

  it('Sıra 4b: Amazon barkod araması sonuç vermezse ürün adı ile Amazon araması YAPILMAZ (yanlış ürün eşleşmesi önlenir)', async () => {
    const hint = 'Nascita 3D Terapi Masaj Aleti - 07';
    const res = await service.lookupCodes(['8680742427581'], { hintName: hint, supplierChannel: 'AMAZON' });

    expect(hbService.searchAmazonByBarcodeWeb).toHaveBeenCalledWith('8680742427581', hint);
    expect(hbService.searchAmazonByNameWeb).not.toHaveBeenCalled();
    expect(res.matchedBy).not.toBe('AMAZON_MARKETPLACE');
  });

  it('Sıra 0 (Öncelikli Amazon ASIN): B0... ASIN kodu varsa HB/Trendyol beklemeden doğrudan fetchAmazonByAsin ile çeker ve EAN barkodunu korur', async () => {
    (hbService.fetchAmazonByAsin as jest.Mock).mockResolvedValueOnce({
      name: 'xDrive XD-1010 Fileli Başlıklı Çalışma Koltuğu Gri',
      brandName: 'xDrive',
      model: 'xd-it-6230ahs',
      hbSku: 'B0DHCCHHXZ',
      imageUrl: 'https://m.media-amazon.com/images/I/518wx4nBnyL._AC_SL1500_.jpg',
      categoryPath: ['Ev ve Yaşam', 'Mobilya', 'Çalışma Koltukları'],
      attributes: { Marka: 'xDrive', Renk: 'Gri', ASIN: 'B0DHCCHHXZ' },
      sourceUrl: 'https://www.amazon.com.tr/dp/B0DHCCHHXZ',
      source: 'Amazon.com.tr ASIN (B0DHCCHHXZ)',
    });

    const res = await service.lookupCodes(['8682076352348', 'B0DHCCHHXZ'], {
      hintName: 'xDrive XD-1010',
      supplierChannel: 'AMAZON',
    });

    expect(hbService.fetchAmazonByAsin).toHaveBeenCalledWith('B0DHCCHHXZ');
    expect(hbService.lookupInMerchantApi).not.toHaveBeenCalled();
    expect(hbService.lookupHbBySellerCode).not.toHaveBeenCalled();
    expect(hbService.lookupTrendyol).not.toHaveBeenCalled();
    expect(res.confidence).toBe('HIGH');
    expect(res.title).toBe('xDrive XD-1010 Fileli Başlıklı Çalışma Koltuğu Gri');
    expect(res.barcode).toBe('8682076352348');
    expect(res.matchedBy).toBe('AMAZON_MARKETPLACE');
    expect(res.hbSku).toBe('B0DHCCHHXZ');
  });

  it('Amazon ASIN yetişkin kapısı / bulunamadı (null) döndüğünde ürün adına düşmeden sadece barkod/alternatif kanalları dener', async () => {
    (hbService.fetchAmazonByAsin as jest.Mock).mockResolvedValueOnce(null);

    const res = await service.lookupCodes(['8680742427581', 'B09R15KH46'], {
      hintName: 'Nascita 3D Terapi Masaj Aleti - 07',
      supplierChannel: 'AMAZON',
    });

    expect(hbService.fetchAmazonByAsin).toHaveBeenCalledWith('B09R15KH46');
    expect(hbService.searchAmazonByBarcodeWeb).toHaveBeenCalledWith('8680742427581', 'Nascita 3D Terapi Masaj Aleti - 07');
    expect(hbService.searchAmazonByNameWeb).not.toHaveBeenCalled();
    expect(res.matchedBy).not.toBe('AMAZON_MARKETPLACE');
  });

  it('FNSKU (X00...) verildiğinde /dp/X00... ve ürün adı araması yapılmaz, AMAZON kanalıyla yalnızca Amazon barkod araması önceliklendirilir', async () => {
    (hbService.searchAmazonByBarcodeWeb as jest.Mock).mockResolvedValueOnce({
      name: 'HUAWEI FreeBuds SE 2, 40 Saatlik Pil Ömrü, Bluetooth 5.3, Mavi',
      brandName: 'HUAWEI',
      imageUrl: 'https://m.media-amazon.com/images/I/61gP3AMqy2L._AC_SL1500_.jpg',
      barcode: '6942103104046',
      source: 'Amazon.com.tr Barkod Arama (6942103104046)',
    });

    const res = await service.lookupCodes(['6942103104046', 'X0026FC7HJ'], {
      hintName: 'HUAWEI FreeBuds SE 2',
      supplierChannel: 'AMAZON',
    });

    expect(hbService.fetchAmazonByAsin).not.toHaveBeenCalled();
    expect(hbService.lookupHbBySellerCode).not.toHaveBeenCalled();
    expect(hbService.lookupInMerchantApi).not.toHaveBeenCalled();
    expect(hbService.searchAmazonByBarcodeWeb).toHaveBeenCalledWith('6942103104046', 'HUAWEI FreeBuds SE 2');
    expect(hbService.searchAmazonByNameWeb).not.toHaveBeenCalled();
    expect(res.confidence).toBe('HIGH');
    expect(res.barcode).toBe('6942103104046');
    expect(res.matchedBy).toBe('AMAZON_MARKETPLACE');
  });

  it('Amazon TR de olmayan ürün yabancı Amazon (amazon.de) üzerinden bulunduğunda başlık, açıklama, kategori ve özellikleri otomatik Türkçeye çevirir', async () => {
    (hbService.fetchAmazonByAsin as jest.Mock).mockResolvedValueOnce({
      name: 'Sony WH-1000XM5 Wireless Headphones with Active Noise Cancelling, Silver',
      brandName: 'Sony',
      description: '• Active Noise Cancelling\n• Up to 30 Hours Battery Life',
      imageUrl: 'https://m.media-amazon.com/images/I/61+btxzpfDL._AC_SL1500_.jpg',
      sourceUrl: 'https://www.amazon.de/dp/B09XS7JWHH',
      categoryPath: ['Electronics', 'Over-Ear-Kopfhörer'],
      attributes: {
        Brand: 'Sony',
        Farbe: 'Silber',
        'Connectivity Technology': 'Wireless',
      },
      source: 'Amazon.de ASIN (B09XS7JWHH)',
    });

    const res = await service.lookupCodes(['4548736132610', 'B09XS7JWHH'], {
      supplierChannel: 'AMAZON',
    });

    expect(res.isForeignSource).toBe(true);
    expect(res.source).toContain('TR Çeviri');
    expect(res.title).toContain('Kablosuz Kulaklık');
    expect(res.title).toContain('Aktif Gürültü Engelleme');
    expect(res.title).toContain('Gümüş');
    expect(res.categoryPath).toEqual(['Elektronik', 'Kulak Üstü Kulaklıklar']);
    expect(res.attributes?.['Marka']).toBe('Sony');
    expect(res.attributes?.['Renk']).toBe('Gümüş');
    expect(res.attributes?.['Bağlantı Teknolojisi']).toBe('Kablosuz');
    expect(res.steps?.some((s) => s.includes('otomatik Türkçeye çevrildi'))).toBe(true);
  });

  it('Pazaryerleri boş döndüğünde ve bilgi bankasında HIGH profil yoksa, Katalog Zekasından ÖNCE internette arayıp çıkan web sitesinden veri çeker', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      text: async () =>
        `<h2 class="result__title"><a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example-tech.com%2Famazfit-bip-u">Amazfit Bip U Smartwatch 6972596102175</a></h2>`,
    } as unknown as Response);

    (hbService.fetchPublicProductPage as jest.Mock).mockResolvedValueOnce({
      name: 'Amazfit Bip U Smartwatch Black',
      brandName: 'Amazfit',
      description: 'Waterproof smartwatch with 60+ sports modes.',
      imageUrl: 'https://www.example-tech.com/img/bip-u.jpg',
      sourceUrl: 'https://www.example-tech.com/amazfit-bip-u',
      categoryPath: ['Smartwatches'],
      attributes: { Color: 'Black' },
      source: 'Web (example-tech.com)',
    });

    try {
      const res = await service.lookupCodes(['6972596102175', 'HBCV00000CTW16'], {
        hintName: 'Amazfit Bip U Akıllı Saat ( Amazfit Türk',
      });

      expect(hbService.fetchPublicProductPage).toHaveBeenCalledWith('https://www.example-tech.com/amazfit-bip-u');
      expect(res.source).toContain('İnternet Web Araması');
      expect(res.imageUrl).toBe('https://www.example-tech.com/img/bip-u.jpg');
      expect(res.isForeignSource).toBe(true);
      expect(res.title).toContain('Akıllı Saat');
      expect(res.title).toContain('Siyah');
      expect(res.attributes?.['Renk']).toBe('Siyah');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rescanMissingCatalogProducts: gerçek görseli olan kartlara KESİNLİKLE dokunmaz; yalnızca görselsiz/SVG kartları gerçek pazaryeri verisiyle günceller', async () => {
    const productUpdateMock = jest.fn().mockResolvedValue({});
    const variantUpdateMock = jest.fn().mockResolvedValue({});
    const auditLogMock = jest.fn().mockResolvedValue({});
    const localPrisma: any = {
      product: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'prod-complete',
            name: 'Hazırda Dolu Ürün',
            imageUrl: 'https://productimages.hepsiburada.net/s/1/500/real.jpg',
            images: [],
            description: 'Doğru pazaryeri açıklaması',
            sourceUrl: 'https://www.hepsiburada.com/urun',
            model: 'M1',
            intelReviewPending: false,
            needsEnrichment: false,
            brand: { id: 'b1', name: 'Samsung' },
            category: { id: 'c1', name: 'Aksesuar' },
            variants: [{ id: 'v1', sku: 'S1', sku2: null, supplierCode: null, sourceChannel: 'HEPSIBURADA', attributes: {}, barcodes: [{ codeType: 'EAN', code: '8801643993566' }] }],
          },
          {
            id: 'prod-svg-missing',
            name: 'Arzum AR596 İmaj Saç Kurutma Makinesi',
            imageUrl: 'data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E',
            images: [],
            description: 'Arzum AR596 katalog standartlarına uygun orijinal stok kartı.',
            sourceUrl: null,
            model: null,
            intelReviewPending: true,
            needsEnrichment: false,
            brand: { id: 'b2', name: 'Arzum' },
            category: { id: 'c2', name: 'Tamamlanacak' },
            variants: [{ id: 'v2', sku: 'B079945W61', sku2: null, supplierCode: null, sourceChannel: 'AMAZON', attributes: {}, barcodes: [{ codeType: 'EAN', code: '8693184950753' }] }],
          },
        ]),
        update: productUpdateMock,
      },
      variant: { update: variantUpdateMock },
      brand: { upsert: jest.fn().mockResolvedValue({ id: 'b2' }) },
    };

    const localService = new EnrichmentService(
      localPrisma,
      { log: auditLogMock } as any,
      hbService as any,
      new TurkishCatalogIntelligenceService(),
    );

    jest.spyOn(localService, 'lookupCodes').mockResolvedValueOnce({
      title: 'Arzum AR596 İmaj İyonlu Saç Kurutma Makinesi, Siyah',
      description: '2200W profesyonel iyonlu saç kurutma makinesi.',
      imageUrl: 'https://m.media-amazon.com/images/I/real-arzum.jpg',
      images: ['https://m.media-amazon.com/images/I/real-arzum.jpg'],
      sourceUrl: 'https://www.amazon.com.tr/dp/B079945W61',
      model: 'AR596',
      brand: 'Arzum',
      attributes: { Güç: '2200W' },
      source: 'Amazon.com.tr SP-API (B079945W61)',
      matchedBy: 'AMAZON_MARKETPLACE',
    });

    const res = await localService.rescanMissingCatalogProducts({ userId: 'u-1' } as any, [
      'prod-complete',
      'prod-svg-missing',
    ]);

    expect(res.skippedHasImage).toBe(1);
    expect(res.updated).toBe(1);
    expect(res.notFound).toBe(0);
    // Gerçek görselli ürüne asla update çağrısı yapılmamalı
    expect(productUpdateMock).toHaveBeenCalledTimes(1);
    expect(productUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'prod-svg-missing' },
        data: expect.objectContaining({
          imageUrl: 'https://m.media-amazon.com/images/I/real-arzum.jpg',
          intelReviewPending: false,
          needsEnrichment: false,
        }),
      }),
    );
  });
});
