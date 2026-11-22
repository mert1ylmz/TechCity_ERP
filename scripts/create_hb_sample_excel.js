const path = require('path');
const ExcelJS = require('exceljs');

async function main() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Satın Alma Listesi');

  ws.columns = [
    { header: 'Ürün Adı', key: 'name', width: 42 },
    { header: 'Satıcı Stok Kodu', key: 'hbCode', width: 22 },
    { header: 'Barkod Numarası', key: 'barcode', width: 20 },
    { header: 'Stok Adedi', key: 'qty', width: 14 },
  ];

  const rows = [
    ['Apple iPhone 15 128GB Siyah', 'HBCV00004X9K01', '0195949035944', 5],
    ['Apple iPhone 15 Pro 256GB Natürel Titanyum', 'HBCV00004X9K02', '0195949018916', 3],
    ['Samsung Galaxy S24 256GB Gri', 'HBCV00004X9K03', '8806095384123', 6],
    ['Samsung Galaxy A55 5G 128GB Lacivert', 'HBCV00004X9K04', '8806095512341', 8],
    ['Xiaomi Redmi Note 13 Pro 256GB Siyah', 'HBCV00004X9K05', '6941812751234', 10],
    ['Xiaomi Redmi Watch 5 Active Black Akıllı Saat', 'HBCV00004X9K06', '6941812791585', 12],
    ['Apple AirPods Pro 2. Nesil USB-C', 'HBCV00004X9K07', '0195949052484', 7],
    ['JBL Tune 520BT Kablosuz Kulaklık Siyah', 'HBCV00004X9K08', '6925281964510', 15],
    ['Logitech MX Master 3S Kablosuz Mouse Grafit', 'HBCV00004X9K09', '5099206103726', 4],
    ['Anker Soundcore Q20i ANC Kulaklık', 'HBCV00004X9K10', '0194644157890', 9],
    ['Lenovo IdeaPad Slim 3 i5-12450H 16GB 512GB', 'HBCV00004X9K11', '0197532184329', 2],
    ['HP Victus 16 RTX 4060 Gaming Laptop', 'HBCV00004X9K12', '0197497852147', 2],
    ['Apple Watch Series 9 GPS 45mm Gece Yarısı', 'HBCV00004X9K13', '0194253945611', 5],
    ['Samsung Galaxy Tab S9 FE 128GB Gri', 'HBCV00004X9K14', '8806095239877', 4],
    ['Baseus Bipow 20000mAh 20W Powerbank Siyah', 'HBCV00004X9K15', '6932172612344', 20],
    ['Spigen 45W USB-C Hızlı Şarj Adaptörü', 'HBCV00004X9K16', '8809896741122', 18],
    ['TP-Link Archer AX55 Wi-Fi 6 Router', 'HBCV00004X9K17', '4897098687659', 6],
    ['Sony PlayStation 5 Slim 1TB Dijital Sürüm', 'HBCV00004X9K18', '0711719577294', 3],
    ['DualSense Kablosuz Oyun Kolu Beyaz', 'HBCV00004X9K19', '0711719573210', 8],
    ['Sandisk Extreme Pro 128GB MicroSD Kart', 'HBCV00004X9K20', '0619659188528', 25],
  ];

  for (const [name, hbCode, barcode, qty] of rows) {
    const row = ws.addRow({ name, hbCode, barcode, qty });
    row.getCell('barcode').numFmt = '@'; // Baştaki sıfırları metin olarak koru
    row.getCell('hbCode').numFmt = '@';
  }

  ws.getRow(1).font = { bold: true };
  const outPath = path.resolve(__dirname, '..', 'satinalma_hb_20_urun.xlsx');
  await wb.xlsx.writeFile(outPath);
  console.log('Oluşturuldu:', outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
