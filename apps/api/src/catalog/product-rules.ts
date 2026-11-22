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
