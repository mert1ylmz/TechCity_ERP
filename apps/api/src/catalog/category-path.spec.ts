import { buildCategoryPathMap, formatCategoryPath, invalidateCategoryCache, loadCategoryPathMap } from './category-path';

describe('kategori yolu', () => {
  const rows = [
    { id: 'a', name: 'Elektronik', parentId: null },
    { id: 'b', name: 'Akıllı Cihazlar', parentId: 'a' },
    { id: 'c', name: 'Akıllı Saatler', parentId: 'b' },
    { id: 'x', name: 'Döngü1', parentId: 'y' },
    { id: 'y', name: 'Döngü2', parentId: 'x' },
  ];
  const map = buildCategoryPathMap(rows);

  it('kökten yaprağa tam yol üretir', () => {
    expect(map.get('c')).toEqual(['Elektronik', 'Akıllı Cihazlar', 'Akıllı Saatler']);
    expect(map.get('a')).toEqual(['Elektronik']);
  });

  it('bozuk (döngülü) veride sonsuz döngüye girmez', () => {
    expect(map.get('x')!.length).toBeLessThanOrEqual(2);
  });

  it('tek satırda ok ile biçimler', () => {
    expect(formatCategoryPath(map.get('c'))).toBe('Elektronik › Akıllı Cihazlar › Akıllı Saatler');
    expect(formatCategoryPath(undefined)).toBe('—');
  });

  it('loadCategoryPathMap ikinci çağrıda DB sorgusu yapmadan önbellekten döner', async () => {
    invalidateCategoryCache();
    const findMany = jest.fn().mockResolvedValue([
      { id: '1', name: 'Moda', parentId: null },
      { id: '2', name: 'Ayakkabı', parentId: '1' },
    ]);
    const mockPrisma = { category: { findMany } };

    const map1 = await loadCategoryPathMap(mockPrisma);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(map1.get('2')).toEqual(['Moda', 'Ayakkabı']);

    const map2 = await loadCategoryPathMap(mockPrisma);
    expect(findMany).toHaveBeenCalledTimes(1); // Tekrar çağrılmadı
    expect(map2.get('2')).toEqual(['Moda', 'Ayakkabı']);

    invalidateCategoryCache();
    const map3 = await loadCategoryPathMap(mockPrisma);
    expect(findMany).toHaveBeenCalledTimes(2); // İptal sonrası tekrar sorgulandı
    expect(map3.get('2')).toEqual(['Moda', 'Ayakkabı']);
  });
});
