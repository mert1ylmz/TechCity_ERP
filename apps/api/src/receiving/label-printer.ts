export interface LabelItem {
  barcodeCode: string;
  productName: string;
  erpSerial: string;
  grade?: string;
  altCode?: string; // Geriye dönük uyumluluk için opsiyonel tutulur, etikette 3. barkod basılmaz
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/[\r\n]+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen - 1) + '…';
}

function escapeZpl(text: string): string {
  return text.replace(/[\^~]/g, ' ');
}

function escapeTspl(text: string): string {
  return text.replace(/"/g, "'");
}

/**
 * Zebra ZD421 (Ribonlu, ZPL, 50x30 mm @ 203 DPI => 400x240 dot)
 * - Tüm ürünler: 2 barkod (B: Ürün Barkodu, S: ERP Seri No)
 */
export function generateZplLabels(items: LabelItem[]): string {
  return items
    .map((item) => {
      const barcode = escapeZpl(truncateText(item.barcodeCode || '-', 28));
      const grade = item.grade ? escapeZpl(item.grade.trim().toUpperCase()) : '';
      const serial = escapeZpl(item.erpSerial.trim());

      const name = escapeZpl(truncateText(item.productName, grade ? 48 : 64));
      const headerLines = grade
        ? [
            `^FO8,4^A0N,15,15^FB330,2,1,L^FD${name}^FS`,
            '^FO344,4^GB50,30,30,B,0^FS',
            `^FO344,9^A0N,22,22^FR^FB50,1,0,C^FD${grade}^FS`,
          ]
        : [`^FO8,4^A0N,15,15^FB384,2,1,C^FD${name}^FS`];

      return [
        '^XA',
        '^CI28',
        '^PW400',
        '^LL240',
        '^LH0,0',
        ...headerLines,
        `^FO20,40^BY2,2,46^BCN,46,N,N,N,A^FD${barcode}^FS`,
        '^FO368,50^A0N,24,24^FDB^FS',
        `^FO12,92^A0N,17,17^FB376,1,0,C^FD${barcode}^FS`,
        `^FO20,114^BY2,2,46^BCN,46,N,N,N,A^FD${serial}^FS`,
        '^FO368,124^A0N,24,24^FDS^FS',
        `^FO12,170^A0N,22,22^FB376,1,0,C^FD${serial}^FS`,
        '^XZ',
      ].join('\n');
    })
    .join('\n');
}

/**
 * Zjiang POS-9210 (TSPL, 50x30 mm @ 203 DPI)
 * - Tüm ürünler: 2 barkodlu (B / S)
 */
export function generateTsplLabels(items: LabelItem[]): string {
  return items
    .map((item) => {
      const barcode = escapeTspl(truncateText(item.barcodeCode || '-', 28));
      const grade = item.grade ? escapeTspl(item.grade.trim().toUpperCase()) : '';
      const serial = escapeTspl(item.erpSerial.trim());

      const name = escapeTspl(truncateText(item.productName, grade ? 26 : 32));
      const gradeCmds = grade
        ? ['BAR 344,4,50,28', `REVERSE 344,4,50,28`, `TEXT 352,8,"2",0,1,1,"${grade}"`]
        : [];

      return [
        'SIZE 50 mm, 30 mm',
        'GAP 2 mm, 0 mm',
        'DIRECTION 1',
        'CODEPAGE UTF-8',
        'CLS',
        `TEXT 16,8,"2",0,1,1,"${name}"`,
        ...gradeCmds,
        `BARCODE 24,34,"128",48,0,0,2,4,"${barcode}"`,
        'TEXT 360,44,"3",0,1,1,"B"',
        `TEXT 16,86,"1",0,1,1,"${barcode}"`,
        `BARCODE 24,108,"128",48,0,0,2,4,"${serial}"`,
        'TEXT 360,122,"3",0,1,1,"S"',
        `TEXT 115,170,"2",0,1,1,"${serial}"`,
        'PRINT 1,1',
      ].join('\n');
    })
    .join('\n');
}
