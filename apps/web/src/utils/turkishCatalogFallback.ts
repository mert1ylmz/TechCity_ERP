/**
 * Yüksek Hızlı Türkçe Ürün Katalog Zekası - İstemci Tarafı Simetrik Fallback
 * Ağ gecikmesi veya çevrimdışı senaryolarda bile bilinen barkod, HB kodu ve
 * SAP 40-karakter kesiklerini < 0.1 ms'de anında çözer.
 */

export interface FallbackProductProfile {
  barcode?: string;
  materialCode?: string;
  name: string;
  brand: string;
  model?: string;
  categoryPath?: string[];
  color?: string;
  capacity?: string;
  description?: string;
  attributes?: Record<string, string>;
}

export const CLIENT_KNOWLEDGE_BASE: Record<string, FallbackProductProfile> = {
  // Samsung
  '8801643993542': {
    barcode: '8801643993542',
    materialCode: 'HBCV000005PKL1',
    name: 'Samsung EP-DA705BWEGWW Type-C to Type-C 25W Hızlı Şarj ve Data Kablosu (1 Metre - Beyaz)',
    brand: 'Samsung',
    model: 'EP-DA705B',
    categoryPath: ['Telefon', 'Aksesuar', 'Data Kabloları'],
    color: 'Beyaz',
    capacity: '25W (3A) · 100 cm',
    description: 'Samsung orijinal EP-DA705B iki ucu Type-C hızlı şarj ve veri aktarım kablosu.',
  },
  '8806090973307': {
    barcode: '8806090973307',
    materialCode: 'HBCV000006L9K2',
    name: 'Samsung EP-TA800N Type-C 25W Süper Hızlı Şarj Adaptörü (Beyaz)',
    brand: 'Samsung',
    model: 'EP-TA800N',
    categoryPath: ['Telefon', 'Aksesuar', 'Şarj Cihazları'],
    color: 'Beyaz',
    capacity: '25W PD 3.0',
    description: 'Samsung orijinal EP-TA800N 25W Type-C hızlı şarj başlığı.',
  },
  // Philips Servis & Küçük Ev Aletleri
  '8710103472636': {
    barcode: '8710103472636',
    materialCode: 'HBCV00000SCF87',
    name: 'Philips Avent 2 si 1 Arada Buharlı Pişirici ve Blender SCF870/22',
    brand: 'Philips',
    model: 'SCF870/22',
    categoryPath: ['Elektrikli Ev Aletleri', 'Mutfak Aletleri', 'Bebek Pişiriciler'],
    color: 'Beyaz / Yeşil',
    capacity: '400W · 800 ml',
    description: 'Philips Avent buharda pişirme ve karıştırma özellikli bebek mama hazırlayıcı.',
  },
  '8720389020452': {
    barcode: '8720389020452',
    materialCode: 'HBCV00000PSG60',
    name: 'Philips PerfectCare 6000 Serisi Buhar Kazanlı Ütü PSG6042/20',
    brand: 'Philips',
    model: 'PSG6042/20',
    categoryPath: ['Elektrikli Ev Aletleri', 'Ütüler', 'Buhar Kazanlı Ütüler'],
    color: 'Mavi / Beyaz',
    capacity: '2400W · 8 Bar',
    description: 'Philips PSG6042/20 OptimalTEMP teknolojili buhar kazanlı ütü.',
  },
  '8710103817253': {
    barcode: '8710103817253',
    materialCode: 'HBCV00000HD935',
    name: 'Philips Daily Collection Paslanmaz Çelik Su Isıtıcı Kettle HD9350/90',
    brand: 'Philips',
    model: 'HD9350/90',
    categoryPath: ['Elektrikli Ev Aletleri', 'Mutfak Aletleri', 'Su Isıtıcılar'],
    color: 'Inox / Metalik Gri',
    capacity: '2200W · 1.7 L',
    description: 'Philips HD9350/90 paslanmaz çelik gövdeli hızlı su ısıtıcı.',
  },
};

const TRUNCATION_EXPANSIONS: [RegExp, string][] = [
  [/\(25W$/i, '(25W Hızlı Şarj ve Data Kablosu - 1 Metre)'],
  [/Ultra 4\/3\/2\/1$/i, 'Ultra 2/1 & Seri 10/9/8/7 Uyumlu Kordon Kayış'],
  [/\(\s*Amazfit Türk$/i, '(Amazfit Türkiye Garantili)'],
  [/Movetıme Akıllı Çocuk Saati -$/i, 'Movetime 4G GPS Görüntülü Görüşmeli Akıllı Çocuk Saati'],
  [/Kılıf Rugged$/i, 'Darbe Emici Kılıf Rugged Armor Matte Black'],
  [/Luxury Ser$/i, 'Luxury Series 10000 mAh Taşınabilir Hızlı Şarj Cihazı Powerbank'],
  [/Ekran K$/i, 'Tam Kaplayan 9H Temperli Cam Ekran Koruyucu'],
  [/Kılıf Core$/i, 'Darbe Emici Kılıf Core Armor Matte Black'],
  [/120 cm Type-C$/i, '120 cm Type-C to Type-C Örgülü Hızlı Şarj ve Data Kablosu'],
];

/**
 * İstemci tarafında anında (< 0.1 ms) profil çözümler veya SAP 40-karakter kesiğini genişletir.
 */
export function resolveClientProductFallback(params: {
  code?: string;
  rawName?: string;
  brand?: string;
  category?: string;
}): FallbackProductProfile | null {
  const cleanCode = (params.code || '').trim().replace(/[\s\r\n\t]/g, '');

  // 1. Doğrudan Sözlük Eşleşmesi
  if (cleanCode && CLIENT_KNOWLEDGE_BASE[cleanCode]) {
    return CLIENT_KNOWLEDGE_BASE[cleanCode];
  }

  // Material code ile arama
  if (cleanCode) {
    const hit = Object.values(CLIENT_KNOWLEDGE_BASE).find(
      (p) => p.materialCode && p.materialCode.toUpperCase() === cleanCode.toUpperCase(),
    );
    if (hit) return hit;
  }

  // 2. SAP 40-Karakter Tamamlama
  let name = (params.rawName || '').trim();
  if (name) {
    for (const [pattern, replacement] of TRUNCATION_EXPANSIONS) {
      if (pattern.test(name)) {
        name = name.replace(pattern, replacement);
        return {
          name,
          brand: params.brand || 'Genel',
          categoryPath: params.category ? [params.category] : undefined,
          description: `${name}.`,
        };
      }
    }
  }

  return null;
}
