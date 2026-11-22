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

  it('altCode verildiğinde ZPL ve TSPL şablonlarında 3 barkod (A: TCH-ALT, B: EAN, S: ERP Seri) üretir', () => {
    const zpl = generateZplLabels([{ ...sample[0], altCode: 'TCH-ALT-001', grade: 'B' }]);
    expect(zpl).toContain('^FO16,28^BY2,2,30^BCN,30,N,N,N,A^FDTCH-ALT-001^FS');
    expect(zpl).toContain('^FO368,32^A0N,20,20^FDA^FS');
    expect(zpl).toContain('^FO368,82^A0N,20,20^FDB^FS');
    expect(zpl).toContain('^FO368,136^A0N,20,20^FDS^FS');
    expect(zpl).toContain('^FD0195949035944^FS');
    expect(zpl).toContain('^FD1000000001^FS');

    const tspl = generateTsplLabels([{ ...sample[0], altCode: 'TCH-ALT-001', grade: 'B' }]);
    expect(tspl).toContain('BARCODE 24,28,"128",28,0,0,2,4,"TCH-ALT-001"');
    expect(tspl).toContain('TEXT 368,32,"2",0,1,1,"A"');
    expect(tspl).toContain('TEXT 368,82,"2",0,1,1,"B"');
    expect(tspl).toContain('TEXT 368,134,"2",0,1,1,"S"');
    expect(tspl).toContain('"0195949035944"');
    expect(tspl).toContain('"1000000001"');
  });
});
