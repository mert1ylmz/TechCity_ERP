export const BARCODE_TYPES = [
  'EAN',
  'AMAZON_ASIN',
  'AMAZON_FNSKU',
  'HB_SKU',
  'TRENDYOL_CODE',
  'IDEFIX_CODE',
  'PTTAVM_CODE',
  'INTERNAL',
] as const;

export type BarcodeType = (typeof BARCODE_TYPES)[number];

export const BARCODE_TYPE_TR: Record<BarcodeType, string> = {
  EAN: 'EAN / GTIN Barkod',
  AMAZON_ASIN: 'Amazon ASIN',
  AMAZON_FNSKU: 'Amazon FNSKU',
  HB_SKU: 'Hepsiburada Kodu',
  TRENDYOL_CODE: 'Trendyol Kodu',
  IDEFIX_CODE: 'idefix Kodu',
  PTTAVM_CODE: 'PTTAVM Kodu',
  INTERNAL: 'İç / Mağaza Kodu',
};

/** Barkodlar daima string olarak işlenir; baştaki sıfırlar korunur. */
export function normalizeBarcode(raw: string): string {
  return raw.replace(/[\s\r\n\t]/g, '');
}

/** Girilen kod formatından olası kod tipini tahmin eder (kullanıcı onay/değişiklik yapabilir). */
export function detectBarcodeType(raw: string): BarcodeType {
  const code = normalizeBarcode(raw).toUpperCase();
  if (/^B0[A-Z0-9]{8}$/.test(code)) return 'AMAZON_ASIN';
  if (/^X00[A-Z0-9]{7}$/.test(code)) return 'AMAZON_FNSKU';
  if (/^(HBCV|HBV0)[A-Z0-9]+$/.test(code)) return 'HB_SKU';
  if (/^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length)) return 'EAN';
  if (/^\d+$/.test(code)) return 'EAN';
  return 'INTERNAL';
}

/** GS1 kontrol hanesi (EAN-8, UPC-A/12, EAN-13, GTIN-14). */
export function isValidGs1(code: string): boolean {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop() as number;
  let sum = 0;
  digits.reverse().forEach((d, i) => (sum += d * (i % 2 === 0 ? 3 : 1)));
  return (10 - (sum % 10)) % 10 === check;
}

/** IMEI için Luhn doğrulaması (15 hane). */
export function isValidImei(code: string): boolean {
  if (!/^\d{15}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let d = Number(code[14 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}
