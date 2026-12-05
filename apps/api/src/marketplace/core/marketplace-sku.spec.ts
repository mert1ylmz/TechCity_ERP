import { pickChannelCode, pickListingBarcode, resolveMarketplaceSku } from './marketplace-sku';

describe('marketplace-sku', () => {
  it('uses the stored marketplace SKU when present', () => {
    expect(resolveMarketplaceSku({ externalSku: ' HB-SKU-1 ' }, '8690001')).toBe('HB-SKU-1');
  });

  it('falls back to the EAN barcode instead of ERP codes', () => {
    expect(resolveMarketplaceSku({ externalSku: null }, ' 8690001 ')).toBe('8690001');
    expect(resolveMarketplaceSku(null, '8690001')).toBe('8690001');
    expect(resolveMarketplaceSku({ externalSku: '  ' }, undefined)).toBe('');
  });

  it('picks listing barcode, then verified, then first barcode', () => {
    const barcodes = [
      { code: 'B1', verified: false },
      { code: 'B2', verified: true },
    ];
    expect(pickListingBarcode(' X ', barcodes)).toBe('X');
    expect(pickListingBarcode(null, barcodes)).toBe('B2');
    expect(pickListingBarcode(undefined, [{ code: 'B1', verified: false }])).toBe('B1');
    expect(pickListingBarcode(undefined, [])).toBe('');
  });

  it('picks the code stored on the product card for the given marketplace', () => {
    const barcodes = [
      { code: '8054945010282', codeType: 'EAN', verified: false },
      { code: 'HBCV000065MNN5', codeType: 'HB_SKU', verified: true },
      { code: 'B0CKBZ21GY', codeType: 'AMAZON_ASIN', verified: true },
    ];
    expect(pickChannelCode('HEPSIBURADA', barcodes)).toBe('HBCV000065MNN5');
    expect(pickChannelCode('AMAZON', barcodes)).toBe('B0CKBZ21GY');
    expect(pickChannelCode('TRENDYOL', barcodes)).toBe('');
    expect(pickChannelCode(undefined, barcodes)).toBe('');
  });
});
