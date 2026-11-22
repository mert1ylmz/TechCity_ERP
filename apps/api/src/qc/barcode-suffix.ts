import { ConditionTag } from '@prisma/client';

/**
 * Sistemde artık barkod sonuna V/K soneki eklenmez.
 * Ürünün Sağlam / Outlet / Kutu Hasarlı olduğu KK derecesi ve atandığı raf kategorisiyle izlenir.
 */
export function applyConditionBarcodeSuffix(baseCode: string, _condition?: ConditionTag): string {
  return baseCode.trim();
}
