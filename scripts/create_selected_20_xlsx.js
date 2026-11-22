const path = require('path');
const ExcelJS = require('exceljs');

async function main() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Seçilen 20 Ürün');

  const headers = [
    'Ean Barkod',
    'İhale Türü',
    'Malzeme',
    'Malzeme kısa metni',
    'Adet',
    'Dp.adresi',
    'Ürün Tipi',
    'Marka',
    'Mal grubu',
    'Kategori Tanım',
  ];

  ws.addRow(headers);
  ws.getRow(1).font = { bold: true };

  const rows = [
    ['5099206051805', 'Telefon Aksesuar', 'BD501403', 'Logitech Bluetooth Adaptör / Ses Alıcısı', 1, 'TLFN-AKS37', 'Çevirici ve Adaptörler', 'Logitech', '6802', 'Bilgisayar'],
    ['8801643993542', 'Telefon Aksesuar', 'HBCV000005PKL1', 'Samsung EP-DA705B TypeC TypeC Kablo (25W', 1, 'TLFN-AKS34', 'Data Kabloları', 'Samsung', '6804', 'Telefon'],
    ['TYFA5207', 'Telefon Aksesuar', 'HBCV000005PKL3', 'Samsung EP-DA705B TypeC TypeC Kablo (25W', 1, 'TLFN-AKS36', 'Data Kabloları', 'Samsung', '6804', 'Telefon'],
    ['8809756641541', 'Telefon Aksesuar', 'HBCV000007JXHG', 'Spigen Apple Watch 49/46mm Ultra 4/3/2/1', 1, 'TLFN-AKS37', 'Giyilebilir Teknoloji Aksesuarları', 'Spigen', '6804', 'Telefon'],
    ['6972596102175', 'Telefon Aksesuar', 'HBCV00000CTW16', 'Amazfit Bip U Akıllı Saat ( Amazfit Türk', 4, 'TLFN-AKS35', 'Giyilebilir Teknoloji Aksesuarları', 'Amazfit', '6804', 'Telefon'],
    ['4894461901138', 'Telefon Aksesuar', 'HBCV00000MLVV9', 'TCL MT42X Movetıme Akıllı Çocuk Saati -', 1, 'TLFN-AKS35', 'Akıllı Saatler', 'TCL', '6804', 'Telefon'],
    ['Şen-iletişimc22debef-74b', 'Telefon Aksesuar', 'HBCV00000MLVVA', 'TCL MT42 Movetıme Akıllı Çocuk Saati - P', 1, 'TLFN-AKS36', 'Akıllı Saatler', 'TCL', '6804', 'Telefon'],
    ['8809710758605', 'Telefon Aksesuar', 'HBCV00000U8FQQ', 'Spigen AirPods 3 ile Uyumlu Kılıf Rugged', 2, 'TLFN-AKS37', 'Bluetooth Kulaklık Aksesuarları', 'Spigen', '6804', 'Telefon'],
    ['8681900418663', 'Telefon Aksesuar', 'HBCV00000XMV6B', 'Robor Taşınabilir Şarj Cihazı Luxury Ser', 1, 'TLFN-AKS34', 'Pilli Şarj Cihazı', 'Robor', '6804', 'Telefon'],
    ['6932172602819', 'Telefon Aksesuar', 'HBCV000028JLY3', 'Baseus Crystal Shine 100W 120 cm Type-C', 1, 'TLFN-AKS35', 'Data Kabloları', 'Baseus', '6804', 'Telefon'],
    ['8806094524239', 'Telefon Aksesuar', 'HBCV00002QNCNQ', 'Samsung Galaxy Watch 5 Akıllı Saat Sapph', 1, 'TLFN-AKS37', 'Akıllı Saatler', 'Samsung', '6804', 'Telefon'],
    ['6957141407882', 'Telefon Aksesuar', 'HBCV000047WC98', 'Qcy T13 ANC 4 Mikrofon Bluetooth 5.3 Kab', 10, 'TLFN-AKS35', 'Bluetooth Kulaklıklar', 'Qcy', '6804', 'Telefon'],
    ['194644199562', 'Telefon Aksesuar', 'HBCV000049D0S5', 'Anker Soundcore R50i TWS Bluetooth Kablo', 2, 'TLFN-AKS34', 'Bluetooth Kulaklıklar', 'Anker', '6804', 'Telefon'],
    ['6942103101359', 'Telefon Aksesuar', 'HBCV00004SANT8', 'Huawei Freebuds Se 2 - Beyaz-Beyaz', 3, 'TLFN-AKS35', 'Bluetooth Kulaklıklar', 'Huawei', '6804', 'Telefon'],
    ['195949052590', 'Telefon Aksesuar', 'HBCV00004XM0O8', 'Apple MTJV3TU/A AirPods Pro 2. Nesil Mag', 2, 'TLFN-AKS37', 'Bluetooth Kulaklıklar', 'Apple', '6804', 'Telefon'],
    ['7340055401104', 'Telefon Aksesuar', 'HBCV00006IS1EP', 'MARSHALL Major V Siyah Bluetooth Kulaklı', 1, 'TLFN-AKS37', 'Bluetooth Kulaklıklar', 'Marshall', '6804', 'Telefon'],
    ['6942103132001', 'Telefon Aksesuar', 'HBCV00006XHFVV', 'Huawei Watch GT 5 46MM Siyah', 1, 'TLFN-AKS37', 'Akıllı Saatler', 'Huawei', '6804', 'Telefon'],
    ['HB3200E9E01687', 'Telefon Aksesuar', 'HBCV000079UXT4', 'DJI Osmo Action 5 Pro Standard Combo | D', 1, 'TLFN-AKS34', 'Aksiyon Kameralar', 'DJI', '6831', 'Outdoor Deniz'],
    ['X000XTAPVX', 'Telefon Aksesuar', 'HBV0000029IJM', 'Spigen H12 Manyetik Araç içi Havalandırm', 1, 'TLFN-AKS36', 'Araç İçi Tutucular', 'Spigen', '6804', 'Telefon'],
    ['8806090270031', 'Telefon Aksesuar', 'HBCV0000GF3ZL5', 'Samsung EO-IC100B Type C Kablolu Kulaklı', 1, 'TLFN-AKS37', 'Cep Telefonu Kulaklıkları', 'Samsung', '6804', 'Telefon'],
  ];

  for (const r of rows) {
    const row = ws.addRow(r);
    row.getCell(1).numFmt = '@'; // Ean Barkod metin olarak korunsun
    row.getCell(3).numFmt = '@'; // Malzeme kodu metin olarak korunsun
  }

  ws.columns.forEach((col, i) => {
    col.width = i === 3 ? 44 : i === 0 ? 26 : 20;
  });

  const outPath = path.resolve(__dirname, '..', 'secilen_20_urun.xlsx');
  await wb.xlsx.writeFile(outPath);
  console.log('Oluşturuldu:', outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
