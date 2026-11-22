const ExcelJS = require('exceljs');
const path = require('path');

async function main() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Ürün Listesi');

  ws.columns = [
    { header: 'Ürün Adı', key: 'name', width: 38 },
    { header: 'Barkod / Ürün Kodu', key: 'code', width: 22 },
    { header: 'Stok Adedi', key: 'qty', width: 14 },
    { header: 'Kod Tipi (Opsiyonel)', key: 'codeType', width: 20 },
    { header: 'Marka (Opsiyonel)', key: 'brand', width: 18 },
    { header: 'Kategori (Opsiyonel)', key: 'category', width: 18 },
    { header: 'SKU (Opsiyonel)', key: 'sku', width: 20 },
  ];

  // Başlık stili
  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
  headerRow.height = 24;

  const sampleProducts = [
    {
      name: 'Apple iPhone 15 128 GB Siyah',
      code: '0195949035944', // Başında 0 olan EAN (baştaki sıfır koruma testi)
      qty: 15,
      codeType: 'EAN',
      brand: 'Apple',
      category: 'Akıllı Telefon',
      sku: 'IPH15-128-BLK',
    },
    {
      name: 'Apple iPhone 15 256 GB Mavi',
      code: '0195949036002',
      qty: 8,
      codeType: 'EAN',
      brand: 'Apple',
      category: 'Akıllı Telefon',
      sku: 'IPH15-256-BLU',
    },
    {
      name: 'Sony WH-1000XM5 Kablosuz Kulaklık Gümüş',
      code: 'B09XS7JWHH', // Amazon ASIN (Barkodsuz ürün örneği)
      qty: 5,
      codeType: 'AMAZON_ASIN',
      brand: 'Sony',
      category: 'Kulaklık',
      sku: 'SONY-WH1000XM5-SLV',
    },
    {
      name: 'Samsung Galaxy S24 256 GB Gri',
      code: 'HBCV00005N0H78', // Hepsiburada Mağaza Kodu
      qty: 12,
      codeType: 'HB_SKU',
      brand: 'Samsung',
      category: 'Akıllı Telefon',
      sku: '',
    },
    {
      name: 'Logitech MX Master 3S Kablosuz Mouse',
      code: '5099206103764', // Standart EAN, marka ve kategori boş (Otomatik 'Tanımsız' ve 'Tamamlanacak' testi)
      qty: 20,
      codeType: '',
      brand: '',
      category: '',
      sku: '',
    },
    {
      name: 'TechCity USB-C Hızlı Şarj Kablosu 1m (Paket A)',
      code: '8680001234567', // Ortak barkod örneği - 1. ürün
      qty: 50,
      codeType: 'EAN',
      brand: 'TechCity',
      category: 'Aksesuar',
      sku: 'TC-USBC-1M-A',
    },
    {
      name: 'TechCity USB-C Şarj Seti Kutulu (Paket B)',
      code: '8680001234567', // Aynı barkodu paylaşan 2. ürün (Ortak barkod testi!)
      qty: 30,
      codeType: 'EAN',
      brand: 'TechCity',
      category: 'Aksesuar',
      sku: 'TC-USBC-SET-B',
    },
  ];

  sampleProducts.forEach((item) => {
    const row = ws.addRow(item);
    // Barkod hücresini string/metin olarak formatla
    const codeCell = row.getCell('code');
    codeCell.numFmt = '@';
  });

  const outPath = path.resolve(process.cwd(), 'ornek_urun_listesi.xlsx');
  await wb.xlsx.writeFile(outPath);
  console.log('Oluşturuldu:', outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
