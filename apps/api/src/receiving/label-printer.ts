export interface LabelItem {
  barcodeCode: string;
  productName: string;
  erpSerial: string;
  grade?: string;
  brandName?: string;
  model?: string;
  color?: string;
  altCode?: string; // Geriye dönük uyumluluk için opsiyonel tutulur, etikette 3. barkod basılmaz
}

const PLACEHOLDER_BRAND_RE = /^(tanımsız|tanimsiz|bilinmiyor|unknown|none|yok|markasız|markasiz|genel|diğer|diger|-)$/i;

const COLOR_PHRASES = [
  'uzay grisi',
  'gece yarısı',
  'yıldız ışığı',
  'rose gold',
  'gül kurusu',
  'gümüş gri',
  'koyu mavi',
  'açık mavi',
  'buz mavisi',
  'gece mavisi',
  'lacivert',
  'titanyum',
  'şampanya',
  'sampanya',
  'turkuaz',
  'kırmızı',
  'kirmizi',
  'eflatun',
  'antrasit',
  'mercan',
  'füme',
  'fume',
  'siyah',
  'beyaz',
  'mavi',
  'yeşil',
  'yesil',
  'mor',
  'lila',
  'pembe',
  'sarı',
  'sari',
  'turuncu',
  'gümüş',
  'gumus',
  'altın',
  'altin',
  'bronz',
  'bakır',
  'bakir',
  'bej',
  'krem',
  'kahverengi',
  'bordo',
  'haki',
  'gri',
  'black',
  'white',
  'blue',
  'silver',
  'gold',
  'pink',
  'green',
  'red',
  'purple',
  'grey',
  'gray',
  'orange',
  'yellow',
  'navy',
  'beige',
  'brown',
  'titanium',
];

const COLOR_WORDS_SET = new Set(
  COLOR_PHRASES.flatMap((c) => c.split(/\s+/)),
);

const WB = '(?<![a-zA-Z0-9çğıöşüÇĞİÖŞÜ])';
const WE = '(?![a-zA-Z0-9çğıöşüÇĞİÖŞÜ])';

const FILLER_PHRASE_PATTERNS: RegExp[] = [
  /\(\s*(?:türkiye|tr|resmi|resmî|ithalatçı|distribütör)?\s*garantili\s*\)/gi,
  new RegExp(`${WB}türkiye\\s+distribütör\\s+garantili${WE}`, 'gi'),
  new RegExp(`${WB}resm[iî]\\s+distribütör\\s+garantili${WE}`, 'gi'),
  new RegExp(`${WB}türkiye\\s+garantili${WE}`, 'gi'),
  new RegExp(`${WB}ile\\s+uyumlu${WE}`, 'gi'),
  new RegExp(`${WB}kulak\\s*[iİı]ç[iİı]${WE}`, 'gi'),
  new RegExp(`${WB}kulak\\s*[üu]st[üu]${WE}`, 'gi'),
  new RegExp(`${WB}kulak[iİı]c[iİı]${WE}`, 'gi'),
  new RegExp(`${WB}kulak[üu]st[üu]${WE}`, 'gi'),
  new RegExp(`${WB}bluetooth${WE}`, 'gi'),
  new RegExp(`${WB}kablosuz${WE}`, 'gi'),
  new RegExp(`${WB}wir?eless${WE}`, 'gi'),
  new RegExp(`${WB}tws${WE}`, 'gi'),
  new RegExp(`${WB}kulakl[ıiİ]k${WE}`, 'gi'),
  new RegExp(`${WB}garantili${WE}`, 'gi'),
  new RegExp(`${WB}orijinal${WE}`, 'gi'),
  new RegExp(`${WB}orjinal${WE}`, 'gi'),
  new RegExp(`${WB}adet${WE}`, 'gi'),
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeCmp(s: string): string {
  return s.toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
}

function detectColorFromName(name: string): string {
  const lower = normalizeCmp(name);
  for (const phrase of COLOR_PHRASES) {
    const rx = new RegExp(`(?:^|[\\s\\-/(,+])${escapeRegExp(phrase)}(?:$|[\\s\\-/),+])`, 'i');
    if (rx.test(lower)) {
      return phrase
        .split(' ')
        .map((w) => w.charAt(0).toLocaleUpperCase('tr-TR') + w.slice(1))
        .join(' ');
    }
  }
  return '';
}

export function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/[\r\n]+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1).trimEnd() + '…';
}

/**
 * Etiket için ürün başlığını "Marka Model Renk" düzenine sadeleştirir ve
 * sığmazsa orta kısmı kırpıp rengi sonda korumaya çalışır.
 */
export function formatLabelProductName(
  item: Pick<LabelItem, 'productName' | 'brandName' | 'model' | 'color'>,
  maxLen: number,
): string {
  const rawName = (item.productName || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const brandRaw = (item.brandName || '').trim();
  const brand = brandRaw && !PLACEHOLDER_BRAND_RE.test(brandRaw) ? brandRaw : '';
  const model = (item.model || '').trim();
  const explicitColor = (item.color || '').trim();
  const detectedColor = explicitColor || detectColorFromName(rawName);

  let core = rawName;
  for (const rx of FILLER_PHRASE_PATTERNS) {
    core = core.replace(rx, ' ');
  }
  core = core.replace(/\(\s*\)/g, ' ').replace(/\s*[-–—|/+,]+\s*$/g, '').replace(/\s+/g, ' ').trim();

  // Temizleme sonrası anlamlı metin kalmadıysa ham adı koru
  if (core.length < 3) {
    core = rawName;
  }

  // Rengi gövdeden çıkarıp sona tek seferde temizçe ekleyeceğiz
  if (detectedColor) {
    const colorRx = new RegExp(`(?:^|\\s|[-(/])${escapeRegExp(detectedColor)}(?=$|\\s|[)-/])`, 'gi');
    core = core.replace(colorRx, ' ').replace(/\s+/g, ' ').replace(/\s*[-–—|/+,]+\s*$/g, '').trim();
  }

  // Marka başta eksikse başa ekle
  if (brand && !normalizeCmp(core).includes(normalizeCmp(brand))) {
    core = core ? `${brand} ${core}` : brand;
  }

  // Model bilgisi gövdede geçmiyorsa ekle
  if (model && !normalizeCmp(core).includes(normalizeCmp(model))) {
    core = core ? `${core} ${model}` : model;
  }

  // Kalan tekil renk kırıntılarını temizlemeden tam başlığı oluştur
  if (!detectedColor) {
    // Eğer core içinde zaten tek renk kelimesi sonda kaldıysa koru
    return truncateText(core, maxLen);
  }

  const full = core ? `${core} ${detectedColor}` : detectedColor;
  if (full.length <= maxLen) return full;

  // Rengi koruyarak sadece gövdeyi kısalt
  const colorSuffix = ` ${detectedColor}`;
  if (colorSuffix.length + 6 <= maxLen) {
    const trimmedCore = truncateText(core, maxLen - colorSuffix.length).replace(/…$/, '').trimEnd();
    return `${trimmedCore}${colorSuffix}`;
  }
  return truncateText(full, maxLen);
}

/** Code 128 Auto için tahmini modül genişliği, ideal bar kalınlığı (narrow) ve ortalı X konumu hesaplar. */
export function computeCode128Layout(value: string, labelDots = 400): { narrow: number; x: number; modules: number } {
  const clean = value || '-';
  let modules = 35; // Start + Checksum + Stop (quiet zone dahil değil)
  let i = 0;
  let inCodeC = /^\d{4,}/.test(clean);
  while (i < clean.length) {
    const twoDigits = /^\d\d/.test(clean.slice(i, i + 2));
    if (inCodeC && twoDigits) {
      modules += 11;
      i += 2;
    } else if (!inCodeC && /^\d{4}/.test(clean.slice(i, i + 4))) {
      modules += 11; // Code C switch
      inCodeC = true;
    } else {
      if (inCodeC) {
        modules += 11; // Code B switch
        inCodeC = false;
      }
      modules += 11;
      i += 1;
    }
  }

  // Zjiang & Zebra 50mm (400 dot) etikette en geniş okunabilir bar kalınlığını seç
  let narrow = 1;
  if (modules * 3 <= labelDots - 24) narrow = 3;
  else if (modules * 2 <= labelDots - 20) narrow = 2;

  const width = modules * narrow;
  const x = Math.max(10, Math.floor((labelDots - width) / 2));
  return { narrow, x, modules };
}

function escapeZpl(text: string): string {
  return text.replace(/[\^~]/g, ' ');
}

function transliterateTurkishAscii(text: string): string {
  return text
    .replace(/ğ/g, 'g')
    .replace(/Ğ/g, 'G')
    .replace(/ü/g, 'u')
    .replace(/Ü/g, 'U')
    .replace(/ş/g, 's')
    .replace(/Ş/g, 'S')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/ö/g, 'o')
    .replace(/Ö/g, 'O')
    .replace(/ç/g, 'c')
    .replace(/Ç/g, 'C')
    .replace(/…/g, '...');
}

function escapeTspl(text: string): string {
  return transliterateTurkishAscii(text).replace(/"/g, "'");
}

/**
 * Zebra ZD421 (Ribonlu, ZPL, 50x30 mm @ 203 DPI => 400x240 dot)
 * Düzen:
 *   1. Ürün Barkod Numarası (ortalı)
 *   2. Ürün Barkodu (Code 128 - geniş & ortalı)
 *   3. Marka Model Renk (+ varsa Grade siyah kutu rozeti)
 *   4. ERP Seri Barkodu (Code 128 - geniş & ortalı)
 *   5. ERP Seri Numarası (ortalı)
 */
export function generateZplLabels(items: LabelItem[]): string {
  return items
    .map((item) => {
      const barcode = escapeZpl(truncateText(item.barcodeCode || '-', 28));
      const grade = item.grade ? escapeZpl(item.grade.trim().toUpperCase()) : '';
      const serial = escapeZpl(item.erpSerial.trim());

      const name = escapeZpl(formatLabelProductName(item, grade ? 28 : 34));
      const bcLayout = computeCode128Layout(barcode);
      const serLayout = computeCode128Layout(serial);

      const nameRow = grade
        ? [
            `^FO12,96^A0N,22,22^FB324,1,0,L^FD${name}^FS`,
            '^FO344,94^GB44,24,24,B,0^FS',
            `^FO344,98^A0N,17,17^FR^FB44,1,0,C^FD${grade}^FS`,
          ]
        : [`^FO10,96^A0N,22,22^FB380,1,0,C^FD${name}^FS`];

      return (
        [
          '^XA',
          '^CI28',
          '^PW400',
          '^LL240',
          '^LH0,0',
          `^FO10,8^A0N,20,20^FB380,1,0,C^FD${barcode}^FS`,
          `^FO${bcLayout.x},32^BY${bcLayout.narrow},2,54^BCN,54,N,N,N,A^FD${barcode}^FS`,
          ...nameRow,
          `^FO${serLayout.x},130^BY${serLayout.narrow},2,54^BCN,54,N,N,N,A^FD${serial}^FS`,
          `^FO10,194^A0N,26,26^FB380,1,0,C^FD${serial}^FS`,
          '^XZ',
        ].join('\r\n') + '\r\n'
      );
    })
    .join('');
}

/**
 * Zjiang POS-9210 (TSPL, 50x30 mm @ 203 DPI => 400x240 dot)
 * Düzen:
 *   1. Ürün Barkod Numarası (font "2" = 12 dot/karakter, tam ortalı)
 *   2. Ürün Barkodu (Code 128 - geniş & ortalı)
 *   3. Marka Model Renk (+ varsa TEXT -> REVERSE ile siyah kutuda beyaz Grade)
 *   4. ERP Seri Barkodu (Code 128 - geniş & ortalı)
 *   5. ERP Seri Numarası (font "3" = 16 dot/karakter, tam ortalı)
 */
export function generateTsplLabels(items: LabelItem[]): string {
  return items
    .map((item) => {
      const barcode = escapeTspl(truncateText(item.barcodeCode || '-', 28));
      const grade = item.grade ? escapeTspl(item.grade.trim().toUpperCase()) : '';
      const serial = escapeTspl(item.erpSerial.trim());

      const name = escapeTspl(formatLabelProductName(item, grade ? 27 : 31));
      const bcLayout = computeCode128Layout(barcode);
      const serLayout = computeCode128Layout(serial);

      const barcodeNumX = Math.max(10, Math.floor((400 - barcode.length * 12) / 2));
      const serialNumX = Math.max(10, Math.floor((400 - serial.length * 16) / 2));
      const nameX = grade ? 12 : Math.max(10, Math.floor((400 - name.length * 12) / 2));

      const gradeBoxW = 46;
      const gradeBoxX = 342;
      const gradeTextX = gradeBoxX + Math.max(4, Math.floor((gradeBoxW - grade.length * 12) / 2));
      const gradeCmds = grade
        ? [
            `TEXT ${gradeTextX},97,"2",0,1,1,"${grade}"`,
            `REVERSE ${gradeBoxX},93,${gradeBoxW},26`,
          ]
        : [];

      return (
        [
          'SIZE 50 mm, 30 mm',
          'GAP 2 mm, 0 mm',
          'DIRECTION 1',
          'CLS',
          `TEXT ${barcodeNumX},8,"2",0,1,1,"${barcode}"`,
          `BARCODE ${bcLayout.x},32,"128",54,0,0,${bcLayout.narrow},${bcLayout.narrow * 2},"${barcode}"`,
          `TEXT ${nameX},96,"2",0,1,1,"${name}"`,
          ...gradeCmds,
          `BARCODE ${serLayout.x},130,"128",54,0,0,${serLayout.narrow},${serLayout.narrow * 2},"${serial}"`,
          `TEXT ${serialNumX},194,"3",0,1,1,"${serial}"`,
          'PRINT 1,1',
        ].join('\r\n') + '\r\n'
      );
    })
    .join('');
}

export { COLOR_WORDS_SET };
