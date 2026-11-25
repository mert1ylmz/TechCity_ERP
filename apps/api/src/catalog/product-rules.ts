import { ProductStatus } from '@prisma/client';

const ALLOWED: Record<ProductStatus, ProductStatus[]> = {
  DRAFT: ['ACTIVE', 'ARCHIVED'],
  ACTIVE: ['PASSIVE', 'ARCHIVED'],
  PASSIVE: ['ACTIVE', 'ARCHIVED'],
  ARCHIVED: [],
};

export function canTransition(from: ProductStatus, to: ProductStatus): boolean {
  return ALLOWED[from].includes(to);
}

export interface ActivationCheckInput {
  name: string;
  brandId?: string | null;
  categoryId?: string | null;
  needsEnrichment?: boolean;
  variants: { sku: string; barcodes: { isPrimary: boolean; verified: boolean }[] }[];
}

/** Aktif yapmadan önce eksikleri Türkçe mesajlarla döndürür. */
export function activationProblems(p: ActivationCheckInput): string[] {
  const problems: string[] = [];
  if (!p.name?.trim()) problems.push('Ürün adı zorunludur');
  if (!p.brandId) problems.push('Marka seçilmelidir');
  if (!p.categoryId) problems.push('Kategori seçilmelidir');
  if (p.needsEnrichment) problems.push('Excel içe aktarımından gelen eksik bilgiler henüz tamamlanıp onaylanmadı');
  if (p.variants.length === 0) problems.push('En az bir varyant gerekir');
  for (const v of p.variants) {
    const primary = v.barcodes.find((b) => b.isPrimary);
    if (!primary) problems.push(`${v.sku}: birincil barkod/ürün kodu tanımlı değil`);
    else if (!primary.verified) problems.push(`${v.sku}: birincil barkod/ürün kodu insan tarafından doğrulanmamış`);
  }
  return problems;
}

export interface MarketplaceReadinessInput {
  name: string;
  brandName?: string | null;
  categoryName?: string | null;
  description?: string | null;
  tags?: string[];
  variants: {
    sku: string;
    listPrice?: number | string | null;
    salePrice?: number | string | null;
    vatRate?: number | null;
    barcodes: { code: string; isPrimary: boolean; verified: boolean }[];
  }[];
}

export interface ReadinessCheckItem {
  id: string;
  label: string;
  passed: boolean;
  hint?: string;
}

export interface MarketplaceReadinessResult {
  score: number; // 0 - 100
  isReady: boolean;
  checks: ReadinessCheckItem[];
  missingCount: number;
}

/** E-Ticaret / Pazaryeri Satışına Uygunluk Denetimi */
export function checkMarketplaceReadiness(p: MarketplaceReadinessInput): MarketplaceReadinessResult {
  const checks: ReadinessCheckItem[] = [];

  // 1. Ürün Adı
  const hasName = Boolean(p.name && p.name.trim().length >= 3);
  checks.push({
    id: 'name',
    label: 'Ürün Adı Belirlenmiş',
    passed: hasName,
    hint: hasName ? undefined : 'Ürün adı en az 3 karakter olmalıdır',
  });

  // 2. Marka
  const hasBrand = Boolean(p.brandName && p.brandName.trim().toLowerCase() !== 'tanımsız');
  checks.push({
    id: 'brand',
    label: 'Marka Tanımlı',
    passed: hasBrand,
    hint: hasBrand ? undefined : 'Ürüne geçerli bir marka atanmalıdır',
  });

  // 3. Kategori
  const hasCategory = Boolean(p.categoryName && p.categoryName.trim().toLowerCase() !== 'tamamlanacak');
  checks.push({
    id: 'category',
    label: 'Ürün Kategorisi Seçilmiş',
    passed: hasCategory,
    hint: hasCategory ? undefined : 'Ürüne e-ticaret kategorisi atanmalıdır',
  });

  // 4. Açıklama
  const descLen = p.description ? p.description.trim().length : 0;
  const hasDesc = descLen >= 10;
  checks.push({
    id: 'description',
    label: 'Ürün Açıklaması Girilmiş',
    passed: hasDesc,
    hint: hasDesc
      ? undefined
      : descLen > 0
      ? `Açıklama en az 10 karakter olmalıdır (şu an: ${descLen}/10 karakter)`
      : 'En az 10 karakterlik ürün açıklaması girilmelidir',
  });

  // 5. En az 1 Varyant ve SKU
  const hasVariants = Boolean(p.variants.length > 0 && p.variants.every((v) => Boolean(v.sku && v.sku.trim())));
  checks.push({
    id: 'variants',
    label: 'Stok Kodu (SKU) Tanımlı',
    passed: hasVariants,
    hint: hasVariants ? undefined : 'Her varyantın benzersiz bir SKU kodu olmalıdır',
  });

  // 6. Doğrulanmış Birincil Barkod / Mağaza Kodu
  const hasVerifiedBarcode =
    p.variants.length > 0 &&
    p.variants.every((v) => v.barcodes.some((b) => b.isPrimary && (b.verified || b.code.length >= 4)));
  checks.push({
    id: 'barcode',
    label: 'Barkod / Mağaza Kodu Doğrulanmış',
    passed: hasVerifiedBarcode,
    hint: hasVerifiedBarcode ? undefined : 'Varyantların birincil barkodu tanımlanıp onaylanmalıdır',
  });

  // 7. Liste Fiyatı ve Satış Fiyatı
  const hasPrices =
    p.variants.length > 0 &&
    p.variants.every((v) => {
      const sp = Number(v.salePrice);
      const lp = Number(v.listPrice);
      return (Number.isFinite(sp) && sp > 0) || (Number.isFinite(lp) && lp > 0);
    });
  checks.push({
    id: 'pricing',
    label: 'Satış / Liste Fiyatı Girilmiş',
    passed: hasPrices,
    hint: hasPrices ? undefined : 'E-ticarette satış için fiyat belirlenmelidir',
  });

  // 8. KDV Oranı
  const hasVat =
    p.variants.length > 0 &&
    p.variants.every((v) => v.vatRate !== null && v.vatRate !== undefined && v.vatRate >= 0);
  checks.push({
    id: 'vatRate',
    label: 'KDV Oranı Belirlenmiş',
    passed: hasVat,
    hint: hasVat ? undefined : 'KDV oranı (%20 vb.) tanımlanmalıdır',
  });

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  const isReady = passedCount === checks.length;
  const missingCount = checks.length - passedCount;

  return { score, isReady, checks, missingCount };
}

/**
 * Türkiye KDV mevzuatına göre kategori yolu ve ürün adından otomatik KDV oranı tahmin eder:
 * - E-Kitap, sesli kitap, dijital kitap, poşetli muzır neşriyat, basım hizmeti, kitap aksesuarları: %20
 * - Dijital gazete ve dijital dergiler (e-dergi, e-gazete): %1
 * - Boyama defteri/kitabı, yaprak test, kırtasiye (defter, kalem) ve tekstil/giyim/ayakkabı: %10
 * - Basılı kitaplar (roman, ders kitabı, ansiklopedi, dini kitap, ikinci el kitap) ve basılı gazete/dergi (Md. 13/n - İstisna 350): %0
 * - Elektronik ve genel ürünler: %20
 */
export function inferVatRateFromCategoryAndName(categoryPath?: string[] | null, name?: string | null): number {
  const catText = (categoryPath ?? []).join(' ').toLocaleLowerCase('tr-TR');
  const nameText = (name ?? '').toLocaleLowerCase('tr-TR');
  const combined = `${catText} ${nameText}`.trim();

  if (!combined) return 20;

  // 1) E-Kitap / Sesli Kitap / Kitap Basım / Poşetli yayın / Kitap aksesuarı -> %20
  if (
    /(?:e-?kitap|e-?book|sesli\s*kitap|dijital\s*kitap|kitap\s*basım|poşetli\s*yayın|kitaplık|kitap\s*ayracı|kitap\s*okuma\s*lambası|kitap\s*standı|kitap\s*kılıfı)/i.test(
      combined,
    )
  ) {
    return 20;
  }

  // 2) Dijital Gazete ve Dergiler -> %1
  if (/(?:e-?dergi|e-?gazete|dijital\s*dergi|dijital\s*gazete)/i.test(combined)) {
    return 1;
  }

  // 3) Boyama Defterleri, Yaprak Testler, Kırtasiye ve Tekstil/Giyim -> %10
  if (
    /(?:boyama\s*defteri|boyama\s*kitabı|yaprak\s*test|kırtasiye|defter|tükenmez\s*kalem|kurşun\s*kalem|dolma\s*kalem)/i.test(
      combined,
    ) ||
    /(?:giyim|tekstil|ayakkabı|çanta|tişört|pantolon|elbise|mont|ceket|gömlek)/i.test(catText)
  ) {
    return 10;
  }

  // 4) Basılı Kitaplar ve Süreli Yayınlar (KDV Kanunu Md. 13/n - Tam İstisna 350) -> %0
  if (
    /(?:^|[\s›>/])(?:kitap|kitaplar|dergi|gazete|roman|hikaye|öykü|şiir|ansiklopedi|sözlük|test\s*kitabı|ders\s*kitabı|çocuk\s*kitabı)(?:$|[\s›>/])/i.test(
      combined,
    ) ||
    catText.includes('kitap')
  ) {
    return 0;
  }

  return 20;
}
