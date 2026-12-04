type Num = { toString(): string } | number | string | null | undefined;

export interface EanSourceUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  originalBarcodeCode: string | null;
  qcGrade: string | null;
  qcNotes: string | null;
  storePrice: Num;
  location: { code: string; warehouse: { name: string } } | null;
  variant: {
    id: string;
    sku: string;
    salePrice: Num;
    listPrice: Num;
    product: { name: string };
    barcodes: Array<{ code: string; codeType: string; isPrimary: boolean }>;
  };
}

export interface EanGroupUnit {
  id: string;
  erpSerial: string;
  qcGrade: string | null;
  qcNotes: string | null;
  locationCode: string | null;
  warehouseName: string | null;
  effectivePrice: number | null;
}

export interface EanGroup {
  ean: string;
  /** EAN bulunamadığında SKU ile gruplanır. */
  isSkuFallback: boolean;
  productName: string;
  sku: string;
  variantId: string;
  otherProductCount: number;
  count: number;
  grades: Array<{ grade: string; count: number }>;
  minPrice: number | null;
  maxPrice: number | null;
  units: EanGroupUnit[];
}

const toNum = (v: Num): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v.toString());
  return Number.isFinite(n) ? n : null;
};

/** Cihazın EAN'ı: operasyonel barkod → kutudan okutulan orijinal barkod → varyantın (birincil) EAN'ı. */
export function resolveUnitEan(u: {
  barcodeCode: string | null;
  originalBarcodeCode: string | null;
  variant: { sku: string; barcodes: Array<{ code: string; codeType: string; isPrimary: boolean }> };
}): { ean: string; isSkuFallback: boolean } {
  const own = u.barcodeCode?.trim() || u.originalBarcodeCode?.trim();
  if (own) return { ean: own, isSkuFallback: false };
  const eans = u.variant.barcodes.filter((b) => b.codeType === 'EAN');
  const variantEan = (eans.find((b) => b.isPrimary) ?? eans[0])?.code?.trim();
  if (variantEan) return { ean: variantEan, isSkuFallback: false };
  return { ean: u.variant.sku, isSkuFallback: true };
}

/** Cihazları EAN barkoduna göre gruplar; her grup altında ERP seri numaralı adetler listelenir. */
export function groupUnitsByEan(units: EanSourceUnit[]): EanGroup[] {
  const groups = new Map<string, EanGroup & { variantIds: Set<string> }>();
  for (const u of units) {
    const { ean, isSkuFallback } = resolveUnitEan(u);
    const key = `${isSkuFallback ? 'SKU' : 'EAN'}:${ean}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        ean,
        isSkuFallback,
        productName: u.variant.product.name,
        sku: u.variant.sku,
        variantId: u.variant.id,
        otherProductCount: 0,
        count: 0,
        grades: [],
        minPrice: null,
        maxPrice: null,
        units: [],
        variantIds: new Set(),
      };
      groups.set(key, g);
    }
    g.variantIds.add(u.variant.id);
    const price = toNum(u.storePrice) ?? toNum(u.variant.salePrice) ?? toNum(u.variant.listPrice);
    if (price !== null) {
      g.minPrice = g.minPrice === null ? price : Math.min(g.minPrice, price);
      g.maxPrice = g.maxPrice === null ? price : Math.max(g.maxPrice, price);
    }
    g.units.push({
      id: u.id,
      erpSerial: u.erpSerial,
      qcGrade: u.qcGrade,
      qcNotes: u.qcNotes,
      locationCode: u.location?.code ?? null,
      warehouseName: u.location?.warehouse.name ?? null,
      effectivePrice: price,
    });
  }

  return Array.from(groups.values())
    .map(({ variantIds, ...g }) => {
      const gradeCounts = new Map<string, number>();
      for (const unit of g.units) {
        const grade = unit.qcGrade ?? '—';
        gradeCounts.set(grade, (gradeCounts.get(grade) ?? 0) + 1);
      }
      return {
        ...g,
        count: g.units.length,
        otherProductCount: variantIds.size - 1,
        grades: Array.from(gradeCounts, ([grade, count]) => ({ grade, count })).sort((a, b) => a.grade.localeCompare(b.grade, 'tr')),
        units: g.units.sort((a, b) => a.erpSerial.localeCompare(b.erpSerial, 'tr', { numeric: true })),
      };
    })
    .sort((a, b) => b.count - a.count || a.productName.localeCompare(b.productName, 'tr'));
}

/** Cihazla eşleşen tüm EAN kodları (talep satırı eşleştirmesi için). */
export function unitEanCodes(u: {
  barcodeCode: string | null;
  originalBarcodeCode: string | null;
  variant: { barcodes: Array<{ code: string; codeType: string }> };
}): Set<string> {
  const codes = new Set<string>();
  for (const c of [u.barcodeCode, u.originalBarcodeCode]) if (c?.trim()) codes.add(c.trim());
  for (const b of u.variant.barcodes) if (b.codeType === 'EAN' && b.code.trim()) codes.add(b.code.trim());
  return codes;
}
