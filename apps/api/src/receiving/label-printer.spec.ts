import { formatLabelProductName, generateTsplLabels, generateZplLabels } from './label-printer';

describe('label-printer', () => {
  const sample = [
    {
      barcodeCode: '0195949035944',
      productName: 'Apple iPhone 15 128GB Siyah',
      erpSerial: '1000000001',
    },
  ];

  it('Zebra ZD421 (ZPL) 50x30mm geniş ortalı çift barkodlu (B ve S) şablon üretir', () => {
    const zpl = generateZplLabels(sample);
    expect(zpl).toContain('^PW400');
    expect(zpl).toContain('^LL240');
    expect(zpl).toContain('^A0N,22,22');
    expect(zpl).toContain('^FDApple iPhone 15 128GB Siyah^FS');
    expect(zpl).toContain('^BY3,2,54^BCN,54,N,N,N,A^FD0195949035944^FS');
    expect(zpl).toContain('^FD0195949035944^FS');
    expect(zpl).toContain('^BY3,2,54^BCN,54,N,N,N,A^FD1000000001^FS');
    expect(zpl).toContain('^FD1000000001^FS');
  });

  it('Zjiang POS-9210 (TSPL) 50x30mm geniş ortalı çift barkodlu şablon üretir', () => {
    const tspl = generateTsplLabels(sample);
    expect(tspl).toContain('SIZE 50 mm, 30 mm');
    expect(tspl).toContain(',96,"2",0,1,1,"Apple iPhone 15 128GB Siyah"');
    expect(tspl).toContain('"128",54,0,0,3,6,"0195949035944"');
    expect(tspl).toContain('"128",54,0,0,3,6,"1000000001"');
    expect(tspl).toContain('"1000000001"');
  });

  it('kalite derecesi (grade) verildiğinde TSPL de önce TEXT sonra REVERSE basarak siyah kutu içinde beyaz harf üretir', () => {
    const zpl = generateZplLabels([{ ...sample[0], grade: 'D2' }]);
    expect(zpl).toContain('^FO344,94^GB44,24,24,B,0^FS');
    expect(zpl).toContain('^FDD2^FS');
    const tspl = generateTsplLabels([{ ...sample[0], grade: 'A' }]);
    const textIdx = tspl.indexOf('TEXT 359,97,"2",0,1,1,"A"');
    const revIdx = tspl.indexOf('REVERSE 342,93,46,26');
    expect(textIdx).toBeGreaterThan(-1);
    expect(revIdx).toBeGreaterThan(textIdx);
    expect(tspl).not.toContain('BAR 344');
  });

  it('ürün adını Marka + Model + Renk formatında sadeleştirir ve gereksiz kulaklık/TWS/bluetooth kelimelerini eler', () => {
    expect(
      formatLabelProductName(
        {
          productName: 'Anker Soundcore R50i TWS Bluetooth Kulak İçi Kulaklık Siyah',
          brandName: 'Anker',
          model: 'R50i',
          color: 'Siyah',
        },
        44,
      ),
    ).toBe('Anker Soundcore R50i Siyah');

    expect(
      formatLabelProductName(
        {
          productName: 'Xiaomi Redmi Buds 6 Play Bluetooth Kablosuz Kulaklık',
          brandName: 'Xiaomi',
          color: 'Mavi',
        },
        44,
      ),
    ).toBe('Xiaomi Redmi Buds 6 Play Mavi');
  });

  it('altCode verilse bile 3. barkod basılmaz; yalnızca 2 barkod üretilir', () => {
    const zpl = generateZplLabels([{ ...sample[0], altCode: 'TCH-ALT-001', grade: 'B' }]);
    expect(zpl).not.toContain('TCH-ALT-001');
    expect(zpl).toContain('^FD0195949035944^FS');
    expect(zpl).toContain('^FD1000000001^FS');

    const tspl = generateTsplLabels([{ ...sample[0], altCode: 'TCH-ALT-001', grade: 'B' }]);
    expect(tspl).not.toContain('TCH-ALT-001');
    expect(tspl).toContain('"0195949035944"');
    expect(tspl).toContain('"1000000001"');
  });
});
