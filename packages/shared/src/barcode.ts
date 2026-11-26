export const BARCODE_TYPES = [
  'EAN',
  'AMAZON_ASIN',
  'AMAZON_FNSKU',
  'HB_SKU',
  'TRENDYOL_CODE',
  'IDEFIX_CODE',
  'N11_CODE',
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
  N11_CODE: 'n11 Kodu',
  PTTAVM_CODE: 'PTTAVM Kodu',
  INTERNAL: 'İç / Mağaza Kodu',
};

/**
 * Barkodlar daima string olarak işlenir; baştaki sıfırlar korunur.
 * Ancak başında ekstra 0 bulunan 14 haneli EAN/GTIN-14 kodlarında baştaki 0 kesilerek 13 haneli EAN'a dönüştürülür.
 */
export function normalizeBarcode(raw: string): string {
  const cleaned = raw.replace(/[\s\r\n\t]/g, '');
  if (/^0\d{13}$/.test(cleaned)) {
    return cleaned.slice(1);
  }
  return cleaned;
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

export const SUPPLIER_CHANNELS = [
  'HEPSIBURADA',
  'AMAZON',
  'TRENDYOL',
  'IDEFIX',
  'N11',
  'PTTAVM',
  'DIRECT_BRAND',
  'OTHER',
] as const;

export type SupplierChannel = (typeof SUPPLIER_CHANNELS)[number];

export const SUPPLIER_CHANNEL_TR: Record<SupplierChannel, string> = {
  HEPSIBURADA: 'Hepsiburada',
  AMAZON: 'Amazon',
  TRENDYOL: 'Trendyol',
  IDEFIX: 'idefix',
  N11: 'n11',
  PTTAVM: 'PTTAVM',
  DIRECT_BRAND: 'Marka / Distribütör',
  OTHER: 'Diğer Tedarikçi',
};

/** Tedarikçi adından veya koddan tedarikçi kanalını tahmin eder. */
export function detectSupplierChannel(raw?: string | null): SupplierChannel {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return 'OTHER';
  if (/hepsi|\bhb\b|hbcv|hbv0/i.test(s)) return 'HEPSIBURADA';
  if (/amazon|amzn|\bb0[a-z0-9]{8}\b|\bx00[a-z0-9]{7}\b/i.test(s)) return 'AMAZON';
  if (/trendyol|\bty\b/i.test(s)) return 'TRENDYOL';
  if (/idefix/i.test(s)) return 'IDEFIX';
  if (/\bn11\b/i.test(s)) return 'N11';
  if (/ptt/i.test(s)) return 'PTTAVM';
  if (/distrib|yetkili|resmi|marka/i.test(s)) return 'DIRECT_BRAND';
  return 'OTHER';
}

/** Verilen kodun TCH-ALT-XXX alternatif kod grubu formatında olup olmadığını kontrol eder. */
export function isAltGroupCode(raw?: string | null): boolean {
  const clean = normalizeBarcode(raw ?? '').toUpperCase();
  return /^TCH-ALT-\d+$/.test(clean);
}

/** Alternatif kod grubu kodunu normalize eder (boşlukları temizler ve büyütür). */
export function normalizeAltCode(raw: string): string {
  return normalizeBarcode(raw).toUpperCase();
}
