import { CategoryNode } from '../types';

/**
 * Backend'in gönderdiği `categoryPath` dizisini veya `category.parent` zincirini
 * "Elektronik › Akıllı Cihazlar › Akıllı Saatler" biçimine çevirir.
 */
export function resolveCategoryPath(
  categoryPath?: string[] | null,
  category?: CategoryNode | null,
): string[] {
  if (categoryPath && categoryPath.length > 0) return categoryPath;
  const names: string[] = [];
  const seen = new Set<string>();
  let cur: CategoryNode | null | undefined = category;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(cur.name);
    cur = cur.parent;
  }
  return names;
}

export function formatCategorySegments(segments: string[]): string {
  return segments.length > 0 ? segments.join(' › ') : '—';
}

/** Düz kategori listesini (`parentId` içeren) tam dallanmış yollarıyla birlikte alfabetik sıralar. */
export function buildCategorySelectOptions(
  categories: { id: string; name: string; parentId?: string | null }[],
): { id: string; label: string }[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  return categories
    .map((c) => {
      const segs: string[] = [];
      const seen = new Set<string>();
      let cur: { id: string; name: string; parentId?: string | null } | undefined = c;
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        segs.unshift(cur.name);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
      return { id: c.id, label: segs.join(' › ') };
    })
    .sort((a, b) => a.label.localeCompare(b.label, 'tr-TR'));
}

export function CategoryPath({
  categoryPath,
  category,
  className = '',
  style,
}: {
  categoryPath?: string[] | null;
  category?: CategoryNode | null;
  className?: string;
  style?: React.CSSProperties;
}) {
  const segs = resolveCategoryPath(categoryPath, category);
  const full = formatCategorySegments(segs);
  return (
    <span className={`category-path ${className}`.trim()} title={full} style={style}>
      {full}
    </span>
  );
}
