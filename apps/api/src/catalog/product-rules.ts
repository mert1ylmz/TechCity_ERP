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
