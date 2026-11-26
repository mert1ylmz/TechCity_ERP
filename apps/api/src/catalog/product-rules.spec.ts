import { detectBarcodeType, isValidGs1, normalizeBarcode } from '@techcity/shared';
import { activationProblems, canTransition, checkMarketplaceReadiness } from './product-rules';

describe('product-rules', () => {
  it('geçerli durum geçişleri', () => {
    expect(canTransition('DRAFT', 'ACTIVE')).toBe(true);
    expect(canTransition('ACTIVE', 'PASSIVE')).toBe(true);
    expect(canTransition('PASSIVE', 'ACTIVE')).toBe(true);
  });
  it('geçersiz geçişler reddedilir', () => {
    expect(canTransition('DRAFT', 'PASSIVE')).toBe(false);
    expect(canTransition('ARCHIVED', 'ACTIVE')).toBe(false);
  });
  it('doğrulanmamış birincil barkod aktivasyonu engellemez, ancak birincil barkod yoksa engeller', () => {
    const ok = activationProblems({
      name: 'iPhone 15',
      brandId: 'b',
      categoryId: 'c',
      variants: [{ sku: 'IP15-128-BLK', barcodes: [{ isPrimary: true, verified: false }] }],
    });
    expect(ok).toEqual([]);

    const missing = activationProblems({
      name: 'iPhone 15',
      brandId: 'b',
      categoryId: 'c',
      variants: [{ sku: 'IP15-128-BLK', barcodes: [] }],
    });
    expect(missing).toHaveLength(1);
  });
  it('eksik bilgili (needsEnrichment) taslak ürün aktive edilemez', () => {
    const p = activationProblems({
      name: 'iPhone 15',
      brandId: 'b',
      categoryId: 'c',
      needsEnrichment: true,
      variants: [{ sku: 'IP15-128-BLK', barcodes: [{ isPrimary: true, verified: true }] }],
    });
    expect(p.length).toBe(1);
  });
  it('eksiksiz ürün aktive edilebilir', () => {
    const p = activationProblems({
      name: 'iPhone 15',
      brandId: 'b',
      categoryId: 'c',
      needsEnrichment: false,
      variants: [{ sku: 'X', barcodes: [{ isPrimary: true, verified: true }] }],
    });
    expect(p).toEqual([]);
  });
  it('varyantsız ürün aktive edilemez', () => {
    expect(activationProblems({ name: 'x', brandId: 'b', categoryId: 'c', variants: [] })).toHaveLength(1);
  });
  it('barkod ve mağaza kodu tiplerini doğru tahmin eder, baştaki sıfırı korur ve 0 ile başlayan 14 haneli EAN kodunu 13 haneye indirir', () => {
    expect(normalizeBarcode(' 0195949035944 ')).toBe('0195949035944');
    expect(normalizeBarcode(' 08691234567890 ')).toBe('8691234567890');
    expect(normalizeBarcode('00195949035944')).toBe('0195949035944');
    expect(normalizeBarcode('18691234567897')).toBe('18691234567897');
    expect(detectBarcodeType('0195949035944')).toBe('EAN');
    expect(detectBarcodeType('B0CHX1W1XY')).toBe('AMAZON_ASIN');
    expect(detectBarcodeType('X001ABC234')).toBe('AMAZON_FNSKU');
    expect(detectBarcodeType('HBCV00004X9K2A')).toBe('HB_SKU');
    expect(detectBarcodeType('TC-OZEL-01')).toBe('INTERNAL');
    expect(isValidGs1('0195949035944')).toBe(true);
  });
  it('açıklama 10 karakterden kısa ise uyarır ve karakter sayısını bildirir', () => {
    const rShort = checkMarketplaceReadiness({
      name: 'Örnek Telefon',
      brandName: 'Apple',
      categoryName: 'Akıllı Telefon',
      description: 'deneme123', // 9 karakter
      variants: [
        {
          sku: 'ORNEK-01',
          listPrice: 1000,
          salePrice: 1000,
          vatRate: 20,
          barcodes: [{ code: '0195949035944', isPrimary: true, verified: true }],
        },
      ],
    });
    const descCheck = rShort.checks.find((c) => c.id === 'description');
    expect(descCheck?.passed).toBe(false);
    expect(descCheck?.hint).toContain('9/10 karakter');

    const rValid = checkMarketplaceReadiness({
      name: 'Örnek Telefon',
      brandName: 'Apple',
      categoryName: 'Akıllı Telefon',
      description: '10 karakterlik açıklama', // > 10 karakter
      variants: [
        {
          sku: 'ORNEK-01',
          listPrice: 1000,
          salePrice: 1000,
          vatRate: 20,
          barcodes: [{ code: '0195949035944', isPrimary: true, verified: true }],
        },
      ],
    });
    const descCheckValid = rValid.checks.find((c) => c.id === 'description');
    expect(descCheckValid?.passed).toBe(true);
    expect(rValid.isReady).toBe(true);
    expect(rValid.score).toBe(100);
  });
});
