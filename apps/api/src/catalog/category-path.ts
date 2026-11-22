export interface CategoryRow {
  id: string;
  name: string;
  parentId: string | null;
}

/**
 * Düz kategori listesinden her kategori için kökten yaprağa tam yolu üretir.
 * Örn. ["Elektronik", "Akıllı Cihazlar", "Akıllı Saatler"]. Döngü / bozuk veri durumunda sonsuz döngüye girmez.
 */
export function buildCategoryPathMap(rows: CategoryRow[]): Map<string, string[]> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const result = new Map<string, string[]>();
  for (const row of rows) {
    const path: string[] = [];
    const seen = new Set<string>();
    let cur: CategoryRow | undefined = row;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      path.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    result.set(row.id, path);
  }
  return result;
}

let cachedCategoryPathMap: Map<string, string[]> | null = null;
let categoryPathMapExpiresAt = 0;
const CATEGORY_PATH_CACHE_TTL_MS = 2 * 60 * 1000; // 2 dakika

/** Yeni kategori eklendiğinde veya güncellendiğinde önbelleği temizler */
export function invalidateCategoryCache(): void {
  cachedCategoryPathMap = null;
  categoryPathMapExpiresAt = 0;
}

/** Tüm kategori ağacını tek sorguda okuyup yol haritası çıkarır (ürün başına ayrı sorgu yok). 2 dk in-memory TTL önbelleklidir. */
export async function loadCategoryPathMap(
  prisma: { category: { findMany: (args: any) => Promise<CategoryRow[]> } },
  forceRefresh = false,
): Promise<Map<string, string[]>> {
  const now = Date.now();
  if (!forceRefresh && cachedCategoryPathMap && categoryPathMapExpiresAt > now) {
    return cachedCategoryPathMap;
  }
  const rows = await prisma.category.findMany({ select: { id: true, name: true, parentId: true } });
  cachedCategoryPathMap = buildCategoryPathMap(rows);
  categoryPathMapExpiresAt = now + CATEGORY_PATH_CACHE_TTL_MS;
  return cachedCategoryPathMap;
}

/** Kategori yolunu tek satırda gösterir: "Elektronik › Akıllı Cihazlar › Akıllı Saatler". */
export function formatCategoryPath(path: string[] | undefined | null): string {
  return path && path.length ? path.join(' › ') : '—';
}
