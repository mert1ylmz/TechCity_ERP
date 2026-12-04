import { EanSourceUnit, groupUnitsByEan, resolveUnitEan } from './ean-grouping';

const unit = (over: Partial<EanSourceUnit> & { id: string }): EanSourceUnit => ({
  erpSerial: over.id.toUpperCase(),
  barcodeCode: null,
  originalBarcodeCode: null,
  qcGrade: 'C',
  qcNotes: null,
  storePrice: null,
  location: { code: 'RAF-1', warehouse: { name: 'Ana Depo' } },
  variant: { id: 'v1', sku: 'SKU-1', salePrice: '1000', listPrice: null, product: { name: 'Kulaklık' }, barcodes: [] },
  ...over,
});

describe('EAN gruplama', () => {
  it('EAN önceliği: cihaz barkodu → orijinal barkod → varyant birincil EAN → SKU', () => {
    expect(resolveUnitEan(unit({ id: 'a', barcodeCode: '111', originalBarcodeCode: '222' })).ean).toBe('111');
    expect(resolveUnitEan(unit({ id: 'a', originalBarcodeCode: '222' })).ean).toBe('222');
    const variant = {
      id: 'v1', sku: 'SKU-1', salePrice: null, listPrice: null, product: { name: 'X' },
      barcodes: [
        { code: 'ASIN1', codeType: 'AMAZON_ASIN', isPrimary: true },
        { code: '333', codeType: 'EAN', isPrimary: false },
        { code: '444', codeType: 'EAN', isPrimary: true },
      ],
    };
    expect(resolveUnitEan(unit({ id: 'a', variant })).ean).toBe('444');
    expect(resolveUnitEan(unit({ id: 'a' }))).toEqual({ ean: 'SKU-1', isSkuFallback: true });
  });

  it('aynı EAN altındaki seri numaralarını toplar, adet/derece/fiyat aralığını hesaplar', () => {
    const groups = groupUnitsByEan([
      unit({ id: 's2', barcodeCode: '10000000', qcGrade: 'D', storePrice: '800' }),
      unit({ id: 's1', barcodeCode: '10000000', qcGrade: 'C' }),
      unit({ id: 's3', barcodeCode: '10000000', qcGrade: 'C' }),
      unit({ id: 'x1', barcodeCode: '20000000' }),
    ]);
    expect(groups).toHaveLength(2);
    const g = groups[0];
    expect(g.ean).toBe('10000000');
    expect(g.count).toBe(3);
    expect(g.units.map((u) => u.erpSerial)).toEqual(['S1', 'S2', 'S3']);
    expect(g.grades).toEqual([{ grade: 'C', count: 2 }, { grade: 'D', count: 1 }]);
    expect([g.minPrice, g.maxPrice]).toEqual([800, 1000]);
  });

  it('SKU yedeği ile gerçek EAN aynı metin olsa da ayrı gruplanır', () => {
    const groups = groupUnitsByEan([unit({ id: 'a', barcodeCode: 'SKU-1' }), unit({ id: 'b' })]);
    expect(groups).toHaveLength(2);
  });
});
