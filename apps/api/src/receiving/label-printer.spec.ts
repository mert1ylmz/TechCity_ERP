import { generateTsplLabels, generateZplLabels } from './label-printer';

describe('label-printer', () => {
  const sample = [
    {
      barcodeCode: '0195949035944',
      productName: 'Apple iPhone 15 128GB Siyah',
      erpSerial: '1000000001',
    },
  ];

  it('Zebra ZD421 (ZPL) 50x30mm çift barkodlu (B ve S) şablonu üretir', () => {
    const zpl = generateZplLabels(sample);
    expect(zpl).toContain('^PW400');
    expect(zpl).toContain('^LL240');
    expect(zpl).toContain('^FDApple iPhone 15 128GB Siyah^FS');
    expect(zpl).toContain('^BCN,46,N,N,N,A^FD0195949035944^FS');
    expect(zpl).toContain('^FDB^FS');
    expect(zpl).toContain('^FD0195949035944^FS');
    expect(zpl).toContain('^BCN,46,N,N,N,A^FD1000000001^FS');
    expect(zpl).toContain('^FDS^FS');
    expect(zpl).toContain('^FD1000000001^FS');
  });

  it('Zjiang POS-9210 (TSPL) 50x30mm çift barkodlu (B ve S) şablonu üretir', () => {
    const tspl = generateTsplLabels(sample);
    expect(tspl).toContain('SIZE 50 mm, 30 mm');
    expect(tspl).toContain('"Apple iPhone 15 128GB Siyah"');
    expect(tspl).toContain('BARCODE 24,34,"128",48,0,0,2,4,"0195949035944"');
    expect(tspl).toContain('"B"');
    expect(tspl).toContain('BARCODE 24,108,"128",48,0,0,2,4,"1000000001"');
    expect(tspl).toContain('"S"');
    expect(tspl).toContain('"1000000001"');
  });

  it('kalite derecesi (grade) verildiğinde sağ üst köşeye derece kutusu ekler ve altCode olmadan A barkodu basmaz', () => {
    const zpl = generateZplLabels([{ ...sample[0], grade: 'D2' }]);
    expect(zpl).toContain('^FO344,4^GB50,30,30,B,0^FS');
    expect(zpl).toContain('^FD D2^FS'.replace(' ', ''));
    expect(zpl).not.toContain('^FDA^FS');
    const tspl = generateTsplLabels([{ ...sample[0], grade: 'D2' }]);
    expect(tspl).toContain('BAR 344,4,50,28');
    expect(tspl).toContain('"D2"');
    expect(tspl).not.toContain(',"A"');
  });

  it('altCode verilse bile 3. barkod (A: TCH-ALT) basılmaz; yalnızca 2 barkod (B ve S) üretilir', () => {
    const zpl = generateZplLabels([{ ...sample[0], altCode: 'TCH-ALT-001', grade: 'B' }]);
    expect(zpl).not.toContain('TCH-ALT-001');
    expect(zpl).not.toContain('^FDA^FS');
    expect(zpl).toContain('^FDB^FS');
    expect(zpl).toContain('^FDS^FS');
    expect(zpl).toContain('^FD0195949035944^FS');
    expect(zpl).toContain('^FD1000000001^FS');

    const tspl = generateTsplLabels([{ ...sample[0], altCode: 'TCH-ALT-001', grade: 'B' }]);
    expect(tspl).not.toContain('TCH-ALT-001');
    expect(tspl).not.toContain(',"A"');
    expect(tspl).toContain('"B"');
    expect(tspl).toContain('"S"');
    expect(tspl).toContain('"0195949035944"');
    expect(tspl).toContain('"1000000001"');
  });
});
