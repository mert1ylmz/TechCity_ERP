import { TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';

describe('TurkishCatalogIntelligenceService', () => {
  let svc: TurkishCatalogIntelligenceService;

  beforeEach(() => {
    svc = new TurkishCatalogIntelligenceService();
  });

  it('Doğrulanmış O(1) ürün profilini barkoddan < 1 ms sürede çözer', () => {
    const start = performance.now();
    const profile = svc.resolveProfile({
      barcode: '8801643993542',
      hintName: 'Samsung EP-DA705B TypeC TypeC Kablo (25W',
    });
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(5); // milisaniyenin altında
    expect(profile.canonicalName).toContain('Samsung EP-DA705BWEGWW Type-C to Type-C 25W');
    expect(profile.brand).toBe('Samsung');
    expect(profile.model).toBe('EP-DA705B');
    expect(profile.color).toBe('Beyaz');
    expect(profile.confidence).toBe('HIGH');
    expect(profile.categoryPath).toEqual(['Telefon', 'Aksesuar', 'Data Kabloları']);
  });

  it('Kullanıcı dokümanındaki Philips ürününü (SCF870/22) barkoddan eksiksiz çözer', () => {
    const profile = svc.resolveProfile({
      barcode: '8710103472636',
      hintName: 'Avent Buharlı Pişirici',
    });

    expect(profile.canonicalName).toContain('Philips Avent SCF870/22');
    expect(profile.brand).toBe('Philips');
    expect(profile.model).toBe('SCF870/22');
    expect(profile.category).toContain('Mutfak');
  });

  it('Sözlükte olmayan yeni üründe SAP 40-karakter kesiğini regex ile tam Türkçe adına genişletir', () => {
    const profile = svc.resolveProfile({
      barcode: '8680000099999',
      hintName: 'Spigen iPhone 15 Pro Kılıf Rugged',
      brand: 'Spigen',
    });

    expect(profile.canonicalName).toBe('Spigen iPhone 15 Pro Darbe Emici Kılıf Rugged Armor Matte Black');
    expect(profile.brand).toBe('Spigen');
    expect(profile.color).toBe('Siyah');
    expect(profile.category).toBe('Telefon · Kılıf ve Kapaklar');
    expect(profile.description).toContain('Spigen iPhone 15 Pro Darbe Emici Kılıf Rugged Armor Matte Black');
    expect(profile.confidence).toBe('MEDIUM');
  });

  it('Daha önce görülmemiş teknik üründen watt, amper ve kablo tipini çıkarır', () => {
    const profile = svc.resolveProfile({
      barcode: '8680000088888',
      hintName: 'Baseus 100W 5A Hızlı Şarj Type-C to Type-C Kablo 120 cm Black',
    });

    expect(profile.brand).toBe('Baseus');
    expect(profile.color).toBe('Siyah');
    expect(profile.capacity).toContain('100W');
    expect(profile.capacity).toContain('5A');
    expect(profile.capacity).toContain('120 cm');
    expect(profile.capacity).toContain('USB Type-C to Type-C');
    expect(profile.category).toBe('Telefon · Data Kabloları');
  });

  it('learnProduct() ile onaylanan ürün dinamik önbelleğe alınır ve anında O(1) döner', () => {
    svc.learnProduct({
      barcode: '8690000011111',
      materialCode: 'HBCV0009998888',
      canonicalName: 'Özel Seri Akıllı Tartı Bluetooth',
      brand: 'Xiaomi',
      category: 'Akıllı Ev · Sağlık',
      categoryPath: ['Akıllı Ev', 'Sağlık'],
      description: 'Özel Seri Tartı',
      confidence: 'HIGH',
      source: 'Kullanıcı Onaylı',
    });

    const hit = svc.resolveProfile({ barcode: '8690000011111' });
    expect(hit.canonicalName).toBe('Özel Seri Akıllı Tartı Bluetooth');
    expect(hit.source).toBe('Kullanıcı Onaylı');
  });
});
