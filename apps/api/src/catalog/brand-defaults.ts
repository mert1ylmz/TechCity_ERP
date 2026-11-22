import { Brand } from '@prisma/client';

/**
 * Kayıtlı markanın varsayılan özelliklerini (Menşei, Garanti Süresi, Yetkili Servis, defaultAttributes, açıklama)
 * yeni oluşturulan ürün kartının niteliklerine ve açıklamasına otomatik olarak uygular.
 */
export function mergeBrandDefaultsIntoProduct(
  brand:
    | Pick<Brand, 'name' | 'originCountry' | 'warrantyMonths' | 'serviceInfo' | 'description' | 'defaultAttributes'>
    | null
    | undefined,
  currentDescription?: string | null,
  currentAttributes?: Record<string, string> | null,
): { description?: string; attributes: Record<string, string> } {
  const attrs: Record<string, string> = {};

  if (brand) {
    if (
      brand.defaultAttributes &&
      typeof brand.defaultAttributes === 'object' &&
      !Array.isArray(brand.defaultAttributes)
    ) {
      for (const [k, v] of Object.entries(brand.defaultAttributes as Record<string, unknown>)) {
        if (k && v !== undefined && v !== null && String(v).trim()) {
          attrs[k.trim()] = String(v).trim();
        }
      }
    }
    if (brand.originCountry?.trim() && !attrs['Menşei']) {
      attrs['Menşei'] = brand.originCountry.trim();
    }
    if (brand.warrantyMonths && !attrs['Garanti Süresi (Ay)']) {
      attrs['Garanti Süresi (Ay)'] = String(brand.warrantyMonths);
    }
    if (brand.serviceInfo?.trim() && !attrs['Yetkili Servis']) {
      attrs['Yetkili Servis'] = brand.serviceInfo.trim();
    }
  }

  // Ürünün kendi özellikleri marka varsayılanlarının üzerine yazabilir
  if (currentAttributes) {
    for (const [k, v] of Object.entries(currentAttributes)) {
      if (k && v !== undefined && v !== null && String(v).trim()) {
        attrs[k.trim()] = String(v).trim();
      }
    }
  }

  let description = currentDescription?.trim() || undefined;
  if (brand) {
    const brandNotes: string[] = [];
    if (brand.description?.trim() && (!description || !description.includes(brand.description.trim()))) {
      brandNotes.push(brand.description.trim());
    }
    if (brand.serviceInfo?.trim() && (!description || !description.includes(brand.serviceInfo.trim()))) {
      brandNotes.push(`Yetkili Servis Bilgisi: ${brand.serviceInfo.trim()}`);
    }
    if (!description && brandNotes.length > 0) {
      description = brandNotes.join('\n\n');
    } else if (description && brandNotes.length > 0 && description.length < 180) {
      description = `${description}\n\n${brandNotes.join('\n')}`;
    }
  }

  return { description, attributes: attrs };
}
