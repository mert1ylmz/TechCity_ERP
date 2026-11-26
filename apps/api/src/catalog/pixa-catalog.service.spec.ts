import { EnrichmentService } from './enrichment.service';
import { resolveVerifiedBrand } from './brand-name';
import {
  cleanPixaHtmlDescription,
  combinePixaDescriptions,
  normalizePixaCode,
  PixaCatalogService,
} from './pixa-catalog.service';
import { KNOWN_BRANDS, TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';

describe('PixaCatalogService & Enrichment Priority', () => {
  it('Satıcı önekli veya ürün adıyla uyuşmayan yanlış markaları temizleyip ürün adındaki gerçek markayı döner', () => {
    expect(resolveVerifiedBrand('TeknoKapsül Huawei GT 5 Akıllı Saat', 'TeknoKapsül', KNOWN_BRANDS)).toBe('HUAWEI');
    expect(resolveVerifiedBrand("Arzum AR4087 Gırgır 2'si 1 Arada", 'Baseus', KNOWN_BRANDS)).toBe('ARZUM');
    expect(resolveVerifiedBrand('Apple AirPods (3. nesil)', 'Ttec', KNOWN_BRANDS)).toBe('APPLE');
    expect(resolveVerifiedBrand('Babyliss 6613DE 2200 W Saç Kurutma Makinesi', 'xiaomi', [...KNOWN_BRANDS, 'BABYLISS'])).toBe('BABYLISS');
    expect(resolveVerifiedBrand('Bilinmeyen Ürün X', 'xiaomi', KNOWN_BRANDS)).toBeNull();
  });
  it('Barkod ve SKU başındaki 0 ve sonundaki K/V/H eklerini temizler', () => {
    expect(normalizePixaCode('0815301001164H')).toBe('815301001164');
    expect(normalizePixaCode('4548736131132K')).toBe('4548736131132');
    expect(normalizePixaCode('8692341522123V')).toBe('8692341522123');
    expect(normalizePixaCode('0043917000176')).toBe('43917000176');
    expect(normalizePixaCode('6941812777558')).toBe('6941812777558');
  });
  it('HTML açıklamasını temiz metne çevirir ve geçerli <img> etiketlerini korur (Seçenek A)', () => {
    const raw =
      '<h3 style="background-color:rgb(255,255,255);color:#333"><span>Ürün Açıklaması</span></h3>' +
      '<p style="font-size:small">NVR 7016 &amp; kayıt cihazı&nbsp;1080P</p>' +
      '<ul><li>Özellik 1</li><li>Özellik 2</li></ul>' +
      '<img src="https://cdn.example.com/a.jpg" width="500" />' +
      '<script>alert(1)</script>';
    const cleaned = cleanPixaHtmlDescription(raw);
    expect(cleaned).toContain('Ürün Açıklaması');
    expect(cleaned).toContain('NVR 7016 & kayıt cihazı 1080P');
    expect(cleaned).toContain('• Özellik 1');
    expect(cleaned).toContain('<img src="https://cdn.example.com/a.jpg" />');
    expect(cleaned).not.toContain('<h3');
    expect(cleaned).not.toContain('alert(1)');
    expect(cleaned).not.toContain('rgb(255');
  });

  it('Kısa açıklama uzun açıklamanın içinde zaten geçiyorsa tekrarlamaz', () => {
    const combined = combinePixaDescriptions(
      '24 AY GARANTİLİ',
      '<div><p><strong>24 AY GARANTİLİ</strong></p><p>Detaylı bilgi</p></div>',
    );
    expect(combined).toBe('24 AY GARANTİLİ\nDetaylı bilgi');
  });

  it('EnrichmentService: Pazaryerleri boş döndüğünde İnternet ve Katalog Zekasından ÖNCE Pixa dahili kaynağını kullanır ve fiyat döndürmez', async () => {
    const hbMock = {
      lookupInMerchantApi: jest.fn().mockResolvedValue(null),
      searchByBarcodeWeb: jest.fn().mockResolvedValue(null),
      lookupByBarcodeOrSellerCode: jest.fn().mockResolvedValue(null),
      lookupByBarcode: jest.fn().mockResolvedValue(null),
      lookupBySellerCode: jest.fn().mockResolvedValue(null),
      searchByProductNameWeb: jest.fn().mockResolvedValue(null),
      isTrendyolConfigured: jest.fn().mockReturnValue(false),
    } as any;

    const pixaMock = {
      lookupByCodes: jest.fn().mockResolvedValue({
        id: 'pixa-1',
        pixaProductId: '93761',
        barcode: '6941812777558',
        sku: '6941812777558',
        sku2: '6941812777558',
        name: 'Xiaomi Redmi Buds 6 Active TWS Mavi Kulak İçi Bluetooth Kulaklık',
        brand: 'Xiaomi',
        description: 'RESMİ DİSTRİBÜTÖR GARANTİLİ',
        imageUrl: 'https://storage.googleapis.com/cdn.pixasoftwebservices.com/sample.jpg',
        matchedVia: 'BARCODE',
      }),
    } as unknown as PixaCatalogService;

    const svc = new EnrichmentService(
      {} as any,
      { log: jest.fn() } as any,
      hbMock,
      new TurkishCatalogIntelligenceService(),
      undefined,
      undefined,
      pixaMock,
    );

    const prevIcecat = process.env.ICECAT_USERNAME;
    process.env.ICECAT_USERNAME = 'mert.yilmaz1';
    try {
      const icecatSpy = jest.spyOn(svc as any, 'lookupIcecatByBarcode').mockResolvedValue(null);
      const webSpy = jest.spyOn(svc as any, 'searchWebByBarcode').mockResolvedValue(null);
      const extSpy = jest.spyOn(svc as any, 'lookupExternalBarcode').mockResolvedValue(null);

      const result = await svc.lookupCodes(['6941812777558']);

      expect(icecatSpy).toHaveBeenCalledTimes(1);
      expect(webSpy).toHaveBeenCalledTimes(1);
      expect(extSpy).toHaveBeenCalledTimes(1);
      expect(pixaMock.lookupByCodes).toHaveBeenCalledTimes(1);
      expect(result.source).toBe('Pixa Dahili Kataloğu');
      expect(result.title).toContain('Xiaomi Redmi Buds 6 Active');
      expect(result.brand?.toUpperCase()).toBe('XIAOMI');
      expect(result.imageUrl).toBe('https://storage.googleapis.com/cdn.pixasoftwebservices.com/sample.jpg');
      expect((result as any).listPrice).toBeUndefined();
      expect((result as any).salePrice).toBeUndefined();
    } finally {
      if (prevIcecat === undefined) delete process.env.ICECAT_USERNAME;
      else process.env.ICECAT_USERNAME = prevIcecat;
    }
  });

  it('rescanMissingCatalogProducts: daha önce Katalog Zekası ile açılmış ürünü yeniden tararken Pixa deposundan çeker ve pixaReviewPending=true işaretler', async () => {
    const productUpdateMock = jest.fn().mockResolvedValue({});
    const localPrisma: any = {
      product: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'prod-intel-1',
            name: 'Redmi Buds 6 Active Mavi Kulaklık (Zeka)',
            description: 'katalog standartlarına uygun orijinal stok kartı',
            imageUrl: 'data:image/svg+xml;utf8,<svg/>',
            images: [],
            sourceUrl: null,
            model: null,
            intelReviewPending: true,
            needsEnrichment: false,
            brand: { id: 'b-0', name: 'Tanımsız' },
            category: { id: 'c-0', name: 'Tamamlanacak' },
            variants: [
              {
                id: 'v-1',
                sku: '6941812777558',
                sku2: null,
                supplierCode: null,
                sourceChannel: null,
                attributes: {},
                barcodes: [{ code: '6941812777558', codeType: 'EAN13' }],
              },
            ],
          },
        ]),
        update: productUpdateMock,
      },
      brand: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b-xiaomi', name: 'XIAOMI' }),
        create: jest.fn(),
      },
      category: {
        findFirst: jest.fn().mockResolvedValue({ id: 'c-1', name: 'Kulaklık' }),
        create: jest.fn(),
      },
      variant: { update: jest.fn().mockResolvedValue({}) },
    };

    const hbMock = {
      lookupInMerchantApi: jest.fn().mockResolvedValue(null),
      searchByBarcodeWeb: jest.fn().mockResolvedValue(null),
      lookupByBarcodeOrSellerCode: jest.fn().mockResolvedValue(null),
      lookupByBarcode: jest.fn().mockResolvedValue(null),
      lookupBySellerCode: jest.fn().mockResolvedValue(null),
      searchByProductNameWeb: jest.fn().mockResolvedValue(null),
      isTrendyolConfigured: jest.fn().mockReturnValue(false),
    } as any;

    const pixaMock = {
      lookupByCodes: jest.fn().mockResolvedValue({
        id: 'pixa-1',
        pixaProductId: '93761',
        barcode: '6941812777558',
        sku: '6941812777558',
        sku2: '6941812777558',
        name: 'Xiaomi Redmi Buds 6 Active TWS Mavi Kulak İçi Bluetooth Kulaklık',
        brand: 'Xiaomi',
        description: 'RESMİ DİSTRİBÜTÖR GARANTİLİ - KAPALI KUTU',
        imageUrl: 'https://storage.googleapis.com/cdn.pixasoftwebservices.com/sample.jpg',
        matchedVia: 'BARCODE',
      }),
    } as unknown as PixaCatalogService;

    const svc = new EnrichmentService(
      localPrisma,
      { log: jest.fn().mockResolvedValue({}) } as any,
      hbMock,
      new TurkishCatalogIntelligenceService(),
      undefined,
      undefined,
      pixaMock,
    );

    const res = await svc.rescanMissingCatalogProducts({ userId: 'u-1' } as any, ['prod-intel-1']);

    expect(pixaMock.lookupByCodes).toHaveBeenCalledTimes(1);
    expect(res.updated).toBe(1);
    expect(res.notFound).toBe(0);
    expect(res.details[0]?.source).toBe('Pixa Dahili Kataloğu');
    expect(productUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'prod-intel-1' },
        data: expect.objectContaining({
          intelReviewPending: false,
          pixaReviewPending: true,
          imageUrl: 'https://storage.googleapis.com/cdn.pixasoftwebservices.com/sample.jpg',
          description: expect.stringContaining('RESMİ DİSTRİBÜTÖR GARANTİLİ - KAPALI KUTU'),
        }),
      }),
    );
  });

  it('onlyPixa=true olduğunda pazaryerlerine veya internete çıkmadan sadece Pixa deposunda arar', async () => {
    const hbMock = {
      lookupInMerchantApi: jest.fn(),
      searchByBarcodeWeb: jest.fn(),
      lookupByBarcodeOrSellerCode: jest.fn(),
      lookupByBarcode: jest.fn(),
      lookupBySellerCode: jest.fn(),
      searchByProductNameWeb: jest.fn(),
      isTrendyolConfigured: jest.fn().mockReturnValue(true),
    } as any;

    const pixaMock = {
      lookupByCodes: jest.fn().mockResolvedValue(null),
    } as unknown as PixaCatalogService;

    const svc = new EnrichmentService(
      {} as any,
      { log: jest.fn() } as any,
      hbMock,
      new TurkishCatalogIntelligenceService(),
      undefined,
      undefined,
      pixaMock,
    );

    const res = await svc.lookupCodes(['6941812777558'], { onlyPixa: true });
    expect(pixaMock.lookupByCodes).toHaveBeenCalledTimes(1);
    expect(hbMock.lookupInMerchantApi).not.toHaveBeenCalled();
    expect(hbMock.searchByBarcodeWeb).not.toHaveBeenCalled();
    expect(res.matchedBy).toBe('NONE');
  });

  it('EnrichmentService Step 5: ICECAT_USERNAME tanımlıysa Web ve Pixa öncesinde Icecat JSON verisini çeker', async () => {
    const prevIcecat = process.env.ICECAT_USERNAME;
    const prevFetch = global.fetch;
    process.env.ICECAT_USERNAME = 'mert.yilmaz1';

    const hbMock = {
      lookupInMerchantApi: jest.fn().mockResolvedValue(null),
      searchByBarcodeWeb: jest.fn().mockResolvedValue(null),
      lookupByBarcodeOrSellerCode: jest.fn().mockResolvedValue(null),
      lookupByBarcode: jest.fn().mockResolvedValue(null),
      lookupBySellerCode: jest.fn().mockResolvedValue(null),
      searchByProductNameWeb: jest.fn().mockResolvedValue(null),
      isTrendyolConfigured: jest.fn().mockReturnValue(false),
    } as any;

    const pixaMock = {
      lookupByCodes: jest.fn().mockResolvedValue(null),
    } as unknown as PixaCatalogService;

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          GeneralInfo: {
            Title: 'Philips Sonicare HX6830/44 Elektrikli Diş Fırçası',
            ProductName: 'Sonicare ProtectiveClean 4500',
            Brand: 'Philips',
            BrandPartCode: 'HX6830/44',
            Category: { Name: { Value: 'Ağız Bakım Cihazları' } },
            Description: {
              LongDesc: '<p>Basınç sensörlü <b>sonik</b> teknoloji.</p><img src="https://images.icecat.biz/desc.jpg" />',
              URL: 'https://icecat.biz/p/philips/hx6830-44',
            },
          },
          Image: {
            HighPic: 'https://images.icecat.biz/img/gallery/high.jpg',
          },
          Gallery: [{ Pic: 'https://images.icecat.biz/img/gallery/2.jpg' }],
          FeaturesGroups: [
            {
              Features: [
                { Feature: { Name: { Value: 'Mod Sayısı' } }, PresentationValue: '2' },
                { Feature: { Name: { Value: 'Renk' } }, PresentationValue: 'Siyah' },
              ],
            },
          ],
        },
      }),
    });
    (global as any).fetch = fetchMock;

    try {
      const svc = new EnrichmentService(
        {} as any,
        { log: jest.fn() } as any,
        hbMock,
        new TurkishCatalogIntelligenceService(),
        undefined,
        undefined,
        pixaMock,
      );
      const webSpy = jest.spyOn(svc as any, 'searchWebByBarcode').mockResolvedValue(null);

      const res = await svc.lookupCodes(['8710103836209']);

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('live.icecat.biz/api/?UserName=mert.yilmaz1&Language=tr&GTIN=8710103836209'),
        expect.any(Object),
      );
      expect(webSpy).not.toHaveBeenCalled();
      expect(pixaMock.lookupByCodes).not.toHaveBeenCalled();
      expect(res.source).toBe('Icecat Open Catalog');
      expect(res.title).toContain('Philips Sonicare');
      expect(res.brand?.toUpperCase()).toBe('PHILIPS');
      expect(res.imageUrl).toBe('https://images.icecat.biz/img/gallery/high.jpg');
      expect(res.description).toContain('Basınç sensörlü sonik teknoloji.');
      expect(res.attributes?.['Mod Sayısı']).toBe('2');
    } finally {
      global.fetch = prevFetch;
      if (prevIcecat === undefined) delete process.env.ICECAT_USERNAME;
      else process.env.ICECAT_USERNAME = prevIcecat;
    }
  });

  it('searchWebByBarcode: SERPER_API_KEY tanımlıysa Serper.dev kullanır ve Türk teknoloji sitelerini önceliklendirir', async () => {
    const prevSerper = process.env.SERPER_API_KEY;
    const prevFetch = global.fetch;
    process.env.SERPER_API_KEY = 'test-serper-key';

    const fetchedUrls: string[] = [];
    const hbMock = {
      fetchPublicProductPage: jest.fn().mockImplementation(async (url: string) => {
        fetchedUrls.push(url);
        if (url.includes('epey.com')) {
          return {
            name: 'Logitech G305 Lightspeed Siyah Kablosuz Oyuncu Mouse',
            brandName: 'Logitech',
            imageUrl: 'https://cdn.epey.com/g305.jpg',
            sourceUrl: url,
            source: 'epey.com',
          };
        }
        return null;
      }),
    } as any;

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        organic: [
          { title: 'Random Forum', link: 'https://example-forum.org/post/1', snippet: '5099206077782' },
          { title: 'Generic Shop', link: 'https://randomshop.example.com/p/1', snippet: 'Logitech' },
          { title: 'Blog Review', link: 'https://techblog.example.net/g305', snippet: 'Mouse' },
          { title: 'Epey Logitech G305', link: 'https://www.epey.com/fare-mouse/logitech-g305.html', snippet: 'Logitech G305' },
        ],
      }),
    });
    (global as any).fetch = fetchMock;

    try {
      const svc = new EnrichmentService(
        {} as any,
        { log: jest.fn() } as any,
        hbMock,
        new TurkishCatalogIntelligenceService(),
      );

      const res = await (svc as any).searchWebByBarcode('5099206077782', 'Logitech G305');

      expect(fetchMock).toHaveBeenCalledWith(
        'https://google.serper.dev/search',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'X-API-KEY': 'test-serper-key' }),
        }),
      );
      expect(fetchedUrls[0]).toContain('epey.com');
      expect(res?.title).toContain('Logitech G305');
      expect(res?.sourceUrl).toContain('epey.com');
    } finally {
      global.fetch = prevFetch;
      if (prevSerper === undefined) delete process.env.SERPER_API_KEY;
      else process.env.SERPER_API_KEY = prevSerper;
    }
  });

  it('onlyHepsiburada=true olduğunda Merchant API boş dönerse searchByBarcodeWeb dener ve Trendyol API ye sızmaz', async () => {
    const hbMock = {
      lookupInMerchantApi: jest.fn().mockResolvedValue(null),
      searchByBarcodeWeb: jest.fn().mockResolvedValue({
        name: 'Baseus 100W Type-C Kablo',
        brandName: 'Baseus',
        barcode: '6932172612345',
        imageUrl: 'https://productimages.hepsiburada.net/s/1/500/kablo.jpg',
        source: 'Hepsiburada Barkod Arama (6932172612345)',
      }),
      lookupByBarcodeOrSellerCode: jest.fn().mockResolvedValue(null),
      lookupTrendyol: jest.fn(),
      searchByProductNameWeb: jest.fn().mockResolvedValue(null),
    } as any;

    const svc = new EnrichmentService(
      {} as any,
      { log: jest.fn() } as any,
      hbMock,
      new TurkishCatalogIntelligenceService(),
    );

    const res = await svc.lookupCodes(['6932172612345'], {
      onlyHepsiburada: true,
      hintName: 'Baseus 100W Kablo',
    });

    expect(hbMock.lookupInMerchantApi).toHaveBeenCalledTimes(1);
    expect(hbMock.searchByBarcodeWeb).toHaveBeenCalledWith('6932172612345', 'Baseus 100W Kablo');
    expect(hbMock.lookupByBarcodeOrSellerCode).not.toHaveBeenCalled();
    expect(hbMock.lookupTrendyol).not.toHaveBeenCalled();
    expect(res.matchedBy).toBe('HEPSIBURADA_API');
    expect(res.title).toContain('Baseus 100W Type-C Kablo');
  });

  it('searchWebByBarcode: SERPER_API_KEY + geçerli EAN varken barkodsuz 3. isim sorgusu için ekstra Serper kredisi harcamaz', async () => {
    const prevSerper = process.env.SERPER_API_KEY;
    const prevFetch = global.fetch;
    process.env.SERPER_API_KEY = 'test-serper-key';

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ organic: [] }),
    });
    (global as any).fetch = fetchMock;

    try {
      const svc = new EnrichmentService(
        {} as any,
        { log: jest.fn() } as any,
        {} as any,
        new TurkishCatalogIntelligenceService(),
      );

      const res = await (svc as any).searchWebByBarcode('8690000123456', 'Bilinmeyen Tekno Cihaz');
      expect(res).toBeNull();
      // Yalnızca 1. barkod + 2. (barkod + ürün adı) sorguları atılmalı; barkodsuz isim sorgusuyla 3. kredi yakılmamalı
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = prevFetch;
      if (prevSerper === undefined) delete process.env.SERPER_API_KEY;
      else process.env.SERPER_API_KEY = prevSerper;
    }
  });

  it('searchWebByBarcode: eBay, Sahibinden, Letgo, Dolap gibi 2. el / C2C sitelerine asla istek atmaz ve sonuçlarını atlar', async () => {
    const prevSerper = process.env.SERPER_API_KEY;
    const prevFetch = global.fetch;
    process.env.SERPER_API_KEY = 'test-serper-key';

    const hbMock = {
      fetchPublicProductPage: jest.fn(),
    } as any;

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        organic: [
          { title: 'Az kullanılmış temiz ürün', link: 'https://www.ebay.com/itm/123456', snippet: 'Kendi kullandığım cihaz' },
          { title: 'Satılık 2. el kutulu', link: 'https://www.ebay.de/itm/789012', snippet: 'Privatverkauf' },
          { title: 'Sahibinden tertemiz', link: 'https://www.sahibinden.com/ilan/123', snippet: 'Pazarlık olur' },
          { title: 'Letgo fırsat', link: 'https://www.letgo.com/item/123', snippet: 'Acil satılık' },
          { title: 'Dolap ilan', link: 'https://dolap.com/urun/abc', snippet: '1 kere denendi' },
        ],
      }),
    });
    (global as any).fetch = fetchMock;

    try {
      const svc = new EnrichmentService(
        {} as any,
        { log: jest.fn() } as any,
        hbMock,
        new TurkishCatalogIntelligenceService(),
      );

      const res = await (svc as any).searchWebByBarcode('8690000999888', 'Örnek Ürün');
      expect(hbMock.fetchPublicProductPage).not.toHaveBeenCalled();
      expect(res).toBeNull();
    } finally {
      global.fetch = prevFetch;
      if (prevSerper === undefined) delete process.env.SERPER_API_KEY;
      else process.env.SERPER_API_KEY = prevSerper;
    }
  });
});
