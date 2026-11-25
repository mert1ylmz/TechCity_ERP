import { ProductTranslatorService } from './product-translator.service';

describe('ProductTranslatorService', () => {
  let service: ProductTranslatorService;

  beforeEach(() => {
    service = new ProductTranslatorService();
  });

  it('Yabancı pazaryeri URL lerini doğru tespit eder (amazon.de, amazon.com, amazon.co.uk vb.)', () => {
    expect(service.isForeignSourceUrl('https://www.amazon.de/dp/B09XS7JWHH')).toBe(true);
    expect(service.isForeignSourceUrl('https://www.amazon.com/dp/B09XS7JWHH')).toBe(true);
    expect(service.isForeignSourceUrl('https://www.amazon.co.uk/dp/B09XS7JWHH')).toBe(true);
    expect(service.isForeignSourceUrl('https://www.amazon.fr/dp/B09XS7JWHH')).toBe(true);

    // Yerel Türkçe kaynaklar yabancı sayılmaz
    expect(service.isForeignSourceUrl('https://www.amazon.com.tr/dp/B09XS7JWHH')).toBe(false);
    expect(service.isForeignSourceUrl('https://www.hepsiburada.com/urun-p-HBCV001')).toBe(false);
    expect(service.isForeignSourceUrl('https://www.trendyol.com/marka/urun-p-123')).toBe(false);
  });

  it('İngilizce ve Almanca teknik özellik anahtarlarını ve değerlerini Türkçeye çevirir', async () => {
    const translatedAttrs = await service.translateAttributes(
      {
        Brand: 'Sony',
        Colour: 'Silver',
        'Item model number': 'WH1000XM5',
        'Connectivity Technology': 'Wireless',
        Farbe: 'Schwarz',
        'Artikelgewicht': '250 g',
        'Batteries Included': 'Yes',
      },
      'Sony',
    );

    expect(translatedAttrs).toBeDefined();
    expect(translatedAttrs?.['Marka']).toBe('Sony');
    expect(translatedAttrs?.['Ürün Model Numarası']).toBe('WH1000XM5');
    expect(translatedAttrs?.['Bağlantı Teknolojisi']).toBe('Kablosuz');
    expect(translatedAttrs?.['Ürün Ağırlığı']).toBe('250 g');
    expect(translatedAttrs?.['Pil Dahil mi']).toBe('Evet');
    expect(['Gümüş', 'Siyah']).toContain(translatedAttrs?.['Renk']);
  });

  it('Kategori hiyerarşisini (EN/DE) Türkçe standart kategorilere çevirir', async () => {
    const trCats = await service.translateCategoryPath([
      'Electronics',
      'Headphones',
      'Over-Ear-Kopfhörer',
    ]);
    expect(trCats).toEqual(['Elektronik', 'Kulaklıklar', 'Kulak Üstü Kulaklıklar']);
  });

  it('Yabancı ürün bilgilerini (Başlık, Açıklama, Kategori, Özellikler) bütünsel olarak Türkçeye çevirir ve marka korumasını uygular', async () => {
    const result = await service.translateProductFields({
      name: 'Apple AirPods 4 Wireless Earbuds with Active Noise Cancelling, White',
      description: '• Active Noise Cancelling for immersive audio\n• Up to 30 Hours Battery Life with Charging Case',
      brandName: 'Apple',
      categoryPath: ['Electronics', 'Headphones'],
      attributes: {
        Brand: 'Apple',
        Color: 'White',
        'Water Resistance Level': 'Water Resistant',
      },
      sourceUrl: 'https://www.amazon.com/dp/B0DGJ7HYG1',
    });

    expect(result.wasTranslated).toBe(true);
    expect(result.sourceRegion).toBe('Amazon.com');
    expect(result.name).toContain('Apple');
    expect(result.name).not.toContain('Elma');
    expect(result.name).toContain('Kablosuz Kulak İçi Kulaklık');
    expect(result.name).toContain('Aktif Gürültü Engelleme');
    expect(result.name).toContain('Beyaz');
    expect(result.description).toContain('30 Saate Kadar Pil Ömrü');
    expect(result.description).toContain('Şarj Kutusu');
    expect(result.categoryPath).toEqual(['Elektronik', 'Kulaklıklar']);
    expect(result.attributes?.['Renk']).toBe('Beyaz');
    expect(result.attributes?.['Suya Dayanıklılık']).toBe('Suya Dayanıklı');
  });

  it('Türkçe ürünlerde gereksiz çeviri yapmaz', async () => {
    const result = await service.translateProductFields({
      name: 'Amazfit Bip U Akıllı Saat (Amazfit Türkiye Garantili)',
      description: '60+ spor modu, 5 ATM su geçirmezlik ve SpO2 ölçümü.',
      brandName: 'Amazfit',
      categoryPath: ['Giyilebilir Teknoloji', 'Akıllı Saatler'],
      sourceUrl: 'https://www.amazon.com.tr/dp/B08J7Q7Y7Y',
    });

    expect(result.wasTranslated).toBe(false);
    expect(result.name).toBe('Amazfit Bip U Akıllı Saat (Amazfit Türkiye Garantili)');
  });
});
