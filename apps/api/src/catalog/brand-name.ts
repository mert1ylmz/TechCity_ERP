/**
 * Tüm marka adlarını tek tip BÜYÜK HARF biçimine (örn. "SAMSUNG", "APPLE", "SPIGEN", "XIAOMI") dönüştürür.
 * Uluslararası teknoloji markalarında İ/I karmaşasını önlemek için i ve İ harfleri I olarak standartlaştırılır;
 * Türkçe Ğ, Ü, Ş, Ö, Ç harfleri korunur.
 */
export function canonicalizeBrandName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[iİ]/g, 'I')
    .toLocaleUpperCase('tr-TR');
}

/**
 * Marka karşılaştırması için harf büyüklüğü ve Türkçe i/ı/İ/I farklarını yok sayan anahtar üretir.
 */
export function normalizeBrandKey(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[İIı]/g, 'i')
    .toLocaleLowerCase('tr-TR');
}

const PLACEHOLDER_BRAND_KEYS = new Set(['tanimsiz', 'genel', 'diger']);

export function isPlaceholderBrandName(raw?: string | null): boolean {
  if (!raw?.trim()) return true;
  const k = normalizeBrandKey(raw)
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
  return PLACEHOLDER_BRAND_KEYS.has(k);
}
