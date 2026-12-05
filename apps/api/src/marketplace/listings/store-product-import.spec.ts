import { extractHttpsImages, findBrandInTitle, htmlToPlainText } from './store-product-import';

describe('store-product-import helpers', () => {
  it('turns marketplace HTML descriptions into plain text', () => {
    const html = '<p>⌚ <strong>APPLE WATCH</strong></p><p>&nbsp;</p><p>Ürün&nbsp;Durumu &amp; Garanti</p><ul><li>Faturalı</li></ul>';
    const text = htmlToPlainText(html);
    expect(text).not.toMatch(/<|&nbsp;|&amp;/);
    expect(text).toContain('APPLE WATCH');
    expect(text).toContain('Ürün Durumu & Garanti');
    expect(text).toContain('Faturalı');
    expect(htmlToPlainText(null)).toBe('');
  });

  it('keeps only unique https images from strings or {url} objects', () => {
    expect(
      extractHttpsImages([
        'https://a/1.jpg',
        { url: 'https://a/2.jpg' },
        'http://insecure/3.jpg',
        'https://a/1.jpg',
        { nope: true },
      ]),
    ).toEqual(['https://a/1.jpg', 'https://a/2.jpg']);
    expect(extractHttpsImages(undefined)).toEqual([]);
  });

  it('finds the longest ERP brand that appears in the title', () => {
    const brands = [
      { id: 'b1', name: 'Apple' },
      { id: 'b2', name: 'Apple Watch' },
      { id: 'b3', name: 'Ak' },
      { id: 'b4', name: 'SAMSUNG' },
    ];
    expect(findBrandInTitle('Apple Watch SE 2 GPS 40mm', brands)).toBe('b2');
    expect(findBrandInTitle('Yeni Samsung Galaxy Watch', brands)).toBe('b4');
    expect(findBrandInTitle('Akıllı saat', brands)).toBeUndefined();
    expect(findBrandInTitle('Bilinmeyen ürün', brands)).toBeUndefined();
  });
});
