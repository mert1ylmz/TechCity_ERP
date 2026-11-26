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

const KNOWN_SELLER_PREFIX_KEYS = new Set([
  'teknokapsul',
  'aslan store',
  'brf store',
  'diyar-i firsat',
  'diyari firsat',
  'global bayi',
  'k-yonlineticaret',
  'belirtilmemis',
]);

export function isLikelySellerBrandName(raw?: string | null): boolean {
  if (!raw?.trim()) return false;
  const k = normalizeBrandKey(raw)
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
  if (KNOWN_SELLER_PREFIX_KEYS.has(k)) return true;
  if (/\b(?:store|magaza|magazasi|ticaret|iletisim|pazarlama|elektronik|avm)\b/i.test(k)) return true;
  return false;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findBrandMentionedInName(
  productName: string,
  knownBrands: Iterable<string>,
): string | null {
  const normName = normalizeBrandKey(productName);
  if (!normName) return null;

  // En uzun çok kelimeli markaları önce dene, sonra en erken geçen markayı seç
  const unique = Array.from(
    new Map(
      Array.from(knownBrands)
        .filter((b) => b && !isPlaceholderBrandName(b) && !isLikelySellerBrandName(b))
        .map((b) => [normalizeBrandKey(b), b.trim()]),
    ).entries(),
  ).sort((a, b) => b[0].length - a[0].length);

  let best: { brand: string; pos: number; len: number } | null = null;
  for (const [normBrand, original] of unique) {
    if (normBrand.length < 2) continue;
    const re = new RegExp(`(?:^|[^a-z0-9çğıöşü])${escapeRegex(normBrand)}(?:$|[^a-z0-9çğıöşü])`, 'i');
    const m = re.exec(normName);
    if (m) {
      const pos = m.index;
      if (!best || pos < best.pos || (pos === best.pos && normBrand.length > best.len)) {
        best = { brand: original, pos, len: normBrand.length };
      }
    }
  }
  return best ? canonicalizeBrandName(best.brand) : null;
}

/**
 * Ürün adı içinde gerçek bir marka geçiyorsa ve gelen marka bununla eşleşmiyorsa
 * (ör. "TeknoKapsül Huawei GT 5" -> gelen: "TeknoKapsül" veya Pixa'da "Baseus" / Ürün Adı "Arzum ..."),
 * gelen yanlış/satıcı markasını reddedip ürün adındaki gerçek markayı döner.
 */
export function resolveVerifiedBrand(
  productName: string,
  incomingBrand: string | null | undefined,
  knownBrands: Iterable<string>,
): string | null {
  const cleanIncoming = incomingBrand?.trim() || '';
  const validIncoming =
    cleanIncoming && !isPlaceholderBrandName(cleanIncoming) && !isLikelySellerBrandName(cleanIncoming)
      ? canonicalizeBrandName(cleanIncoming)
      : null;

  const brandInName = findBrandMentionedInName(productName, knownBrands);

  if (brandInName) {
    if (!validIncoming) return brandInName;
    if (normalizeBrandKey(validIncoming) === normalizeBrandKey(brandInName)) {
      return canonicalizeBrandName(validIncoming);
    }
    // Gelen marka ürün adında hiç geçmiyorsa kesinlikle yanlıştır -> adındaki gerçek markayı kullan
    const normName = normalizeBrandKey(productName);
    const normIncoming = normalizeBrandKey(validIncoming);
    const incomingInName = new RegExp(
      `(?:^|[^a-z0-9çğıöşü])${escapeRegex(normIncoming)}(?:$|[^a-z0-9çğıöşü])`,
      'i',
    ).test(normName);
    if (!incomingInName) {
      return brandInName;
    }
    // İkisi de adın içinde geçiyorsa, daha bilinen/öncelikli olan gerçek markayı tercih et
    return brandInName;
  }

  if (!validIncoming) return null;

  // Bilinen marka havuzunda eşleşme bulunamadıysa bile gelen marka ürün adında geçmiyorsa reddet
  const normName = normalizeBrandKey(productName);
  const normIncoming = normalizeBrandKey(validIncoming);
  const incomingInName = new RegExp(
    `(?:^|[^a-z0-9çğıöşü])${escapeRegex(normIncoming)}(?:$|[^a-z0-9çğıöşü])`,
    'i',
  ).test(normName);
  return incomingInName ? validIncoming : null;
}
