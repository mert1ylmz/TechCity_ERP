import { canonicalizeBrandName, normalizeBrandKey } from '../../catalog/brand-name';

/** Pazaryeri ürün açıklamasındaki HTML'i düz metne çevirir (ERP kartları düz metin tutar). */
export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<\/(p|div|li|h[1-6]|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Pazaryeri görsel listesi (string veya {url}) → yalnızca https adresleri. */
export function extractHttpsImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((i) => (typeof i === 'string' ? i : i && typeof i === 'object' ? String((i as Record<string, unknown>).url ?? '') : ''))
    .map((u) => u.trim())
    .filter((u, idx, arr) => /^https:\/\//i.test(u) && arr.indexOf(u) === idx);
}

/** Ürün başlığının başında/içinde geçen ERP markasını bulur (en uzun marka adı önceliklidir). */
export function findBrandInTitle(title: string, brands: Array<{ id: string; name: string }>): string | undefined {
  const normalizedTitle = ` ${normalizeBrandKey(title)} `;
  const sorted = [...brands].sort((a, b) => b.name.length - a.name.length);
  for (const b of sorted) {
    const key = normalizeBrandKey(b.name);
    if (key.length < 3) continue;
    if (normalizedTitle.includes(` ${key} `) || normalizedTitle.startsWith(` ${key}`)) return b.id;
  }
  return undefined;
}

export const IMPORT_FALLBACK_BRAND_NAME = canonicalizeBrandName('Pazaryerinden Aktarılan');
export const IMPORT_FALLBACK_CATEGORY_NAME = 'Pazaryerinden Aktarılan';
