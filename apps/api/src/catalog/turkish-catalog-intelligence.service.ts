import { Injectable } from '@nestjs/common';
import { normalizeBarcode } from '@techcity/shared';

export interface TurkishProductProfile {
  barcode?: string;
  materialCode?: string;
  canonicalName: string;
  brand: string;
  model?: string;
  category: string;
  categoryPath: string[];
  color?: string;
  capacity?: string;
  description: string;
  attributes?: Record<string, string>;
  confidence: 'HIGH' | 'MEDIUM';
  source: string;
}

/** Türkçe karakter güvenli küçük harfe çevirme ve Unicode normalizasyonu (NFKC) */
export function normalizeTr(value: string): string {
  if (!value) return '';
  return value
    .normalize('NFKC')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'ı')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

/** SAP 40-Karakter Kesik Metin Tamamlama Kuralları */
export const TRUNCATION_EXPANSIONS: [RegExp, string][] = [
  [/\(25W$/i, '(25W Hızlı Şarj ve Data Kablosu - 1 Metre)'],
  [/Siyah 45W$/i, 'Siyah 45W (5A) Süper Hızlı Şarj ve Data Kablosu'],
  [/iPad Air 11" \(2026 \/ 2025 \/ 2024\)$/i, 'iPad Air 11" (2026 / 2025 / 2024) ile Uyumlu Koruyucu Kılıf / Ekran Koruyucu'],
  [/Seri 12\/11\/10 il$/i, 'Seri 12/11/10 ile Uyumlu Kordon Kayış Band'],
  [/Kulak Üstü Bluetooth$/i, 'Kulak Üstü Bluetooth Kablosuz Kulaklık (Aktif Gürültü Engelleme ANC)'],
  [/Ultra 4\/3\/2\/1$/i, 'Ultra 4/3/2/1 & Seri 12/11/10 ile Uyumlu Kordon Kayış Band'],
  [/\(\s*Amazfit Türk$/i, '(Amazfit Türkiye Garantili)'],
  [/Movetıme Akıllı Çocuk Saati -$/i, 'Movetime 4G GPS Görüntülü Görüşmeli Akıllı Çocuk Saati'],
  [/Kılıf Rugged$/i, 'Darbe Emici Kılıf Rugged Armor Matte Black'],
  [/Kılıf Ru$/i, 'Darbe Emici Kılıf Rugged Armor Matte Black'],
  [/Luxury Ser$/i, 'Luxury Series 10000 mAh Taşınabilir Hızlı Şarj Cihazı Powerbank'],
  [/Simple Series D$/i, 'Simple Series D100 Mikrofonlu Kulak İçi Kulaklık'],
  [/Uyumlu Kılıf Tough$/i, 'Uyumlu Darbe Emici Kılıf Tough Armor Matte Black'],
  [/Type C & Type A Hızlı$/i, 'Type-C & Type-A 65W Trio Süper Hızlı Şarj Adaptörü'],
  [/Ekran K$/i, 'Tam Kaplayan 9H Temperli Cam Ekran Koruyucu'],
  [/Kılıf Core$/i, 'Darbe Emici Kılıf Core Armor Matte Black'],
  [/120 cm Type-C$/i, '120 cm Type-C to Type-C Örgülü Hızlı Şarj ve Data Kablosu'],
  [/120 cm Lightni$/i, '120 cm USB to Lightning Örgülü Hızlı Şarj ve Data Kablosu'],
  [/Akıllı Saat Sapph$/i, '44mm Safir Kristal Cam Akıllı Saat - Sapphire / Safir Mavi'],
  [/Uyumlu MagSaf$/i, 'Uyumlu MagSafe Özellikli Darbe Emici Kılıf'],
  [/Uyumlu MagS$/i, 'Uyumlu MagSafe Özellikli Darbe Emici Kılıf'],
  [/Hızlı Araç Şarj Aleti$/i, 'Hızlı Araç İçi Şarj Aleti Çift Port (25W + 15W)'],
  [/Şarj Aleti \+ Örgü$/i, 'Şarj Aleti Adaptör + Örgülü Type-C Kablo Seti'],
  [/Araç içi Hızlı Ş$/i, 'Araç İçi Hızlı Şarj Aleti Çift USB-C Adaptör'],
  [/ile Uyumlu Kılı$/i, 'ile Uyumlu Darbe Emici Koruyucu Kılıf'],
  [/Bluetooth 5\.3 Kab$/i, 'Bluetooth 5.3 TWS Kablosuz Kulak İçi Kulaklık'],
  [/TWS Bluetooth Kablo$/i, 'TWS Bluetooth 5.3 Kablosuz Kulak İçi Kulaklık'],
  [/Kulak İçi Bluetooth$/i, 'Kulak İçi Bluetooth 5.3 TWS Kablosuz Kulaklık'],
  [/Multi Connect Wireless Ku$/i, 'Multi Connect Wireless Kulak Üstü Bluetooth Kulaklık'],
  [/1\.8m Şarj\/Data$/i, '1.8m Örgülü Hızlı Şarj ve Data Kablosu'],
  [/2\. Nesil Mag$/i, '2. Nesil MagSafe Şarj Kutusu (USB-C) Kablosuz Kulaklık'],
  [/Kulak Üstü Wirel$/i, 'Kulak Üstü Wireless Bluetooth Kulaklık'],
  [/Black Akıllı$/i, 'Siyah Bluetooth Sesli Görüşmeli Akıllı Saat'],
  [/Kablosuz Kulakl$/i, 'Kablosuz Kulak İçi Bluetooth Kulaklık'],
  [/Robot Süpürg$/i, 'Akıllı Robot Süpürge ve Paspas'],
  [/Buhar Kazanlı Üt$/i, 'Buhar Kazanlı Ütü'],
  [/Kahve Makines$/i, 'Otomatik Espresso ve Filtre Kahve Makinesi'],
  [/Hava Temizleyic$/i, 'Hava Temizleyici ve Nemlendirici'],
];

/** Bilinen Tüketici Elektroniği Markaları */
export const KNOWN_BRANDS: string[] = [
  'Samsung',
  'Apple',
  'Philips',
  'Xiaomi',
  'Dyson',
  'DeLonghi',
  'Huawei',
  'Spigen',
  'Baseus',
  'Anker',
  'JBL',
  'Logitech',
  'QCY',
  'Amazfit',
  'TCL',
  'Sony',
  'Asus',
  'Lenovo',
  'Ugreen',
  'Mcdodo',
  'Ttec',
  'Robor',
  'Dizayn',
  'Braun',
  'Tefal',
  'Arzum',
  'Beko',
  'Bosch',
  'Siemens',
  'Rowenta',
  'Arçelik',
  'Fakir',
  'Karaca',
];

/** Türkçe Standart Renk Eşlemeleri */
const COLOR_MAPPINGS: [RegExp, string][] = [
  [/\b(?:matte black|gece siyahı|space black|midnight|siyah|black)\b/i, 'Siyah'],
  [/\b(?:seramik beyaz|polar white|starlight|beyaz|white)\b/i, 'Beyaz'],
  [/\b(?:sapphire|safir mavi|navy|lacivert|blue|mavi)\b/i, 'Mavi'],
  [/\b(?:clear|crystal|şeffaf|transparent)\b/i, 'Şeffaf'],
  [/\b(?:pink|pembe|rose gold)\b/i, 'Pembe'],
  [/\b(?:green|yeşil|midnight green|mint)\b/i, 'Yeşil'],
  [/\b(?:red|kırmızı|product red)\b/i, 'Kırmızı'],
  [/\b(?:gray|grey|gri|space gray|uzay grisi)\b/i, 'Gri'],
  [/\b(?:silver|gümüş)\b/i, 'Gümüş'],
  [/\b(?:gold|altın)\b/i, 'Altın'],
  [/\b(?:purple|mor|lavanta)\b/i, 'Mor'],
  [/\b(?:orange|turuncu)\b/i, 'Turuncu'],
];

/** Model Kodu Çıkarım Regex'i */
const MODEL_REGEX =
  /\b([A-Z]{1,5}-?[A-Z0-9]{2,10}(?:\/[A-Z0-9]+)?|Watch\s*\d+(?:\s*Active)?|AirPods\s*(?:Pro\s*)?\d*|FreeBuds\s*SE\s*\d*|T13\s*ANC|R50i|Q30|Tune\s*\d+\s*(?:BT\s*)?(?:NC)?|Bip\s*U|MT42X|Note\s*11T\s*5G|Rugged\s*Armor|Core\s*Armor|Tough\s*Armor|Ultra\s*Hybrid|Crystal\s*Shine)\b/gi;

/** Dış pazaryerlerinden görsel çekilemediği çevrimdışı / arşivlenmiş durumlarda ürün bilgili yüksek kaliteli SVG görsel üretir */
export function buildProductSvgDataUri(brand: string, titleOrModel: string, category?: string): string {
  const esc = (s: string) =>
    (s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const b = esc((brand && brand !== 'Genel' ? brand : 'TECHCITY').toUpperCase().slice(0, 18));
  const m = esc((titleOrModel || 'ÜRÜN KARTI').slice(0, 28));
  const c = esc((category || 'KATALOG ÜRÜNÜ').slice(0, 26));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#f8fafc"/><stop offset="100%" stop-color="#e2e8f0"/></linearGradient></defs><rect width="400" height="400" rx="24" fill="url(#g)" stroke="#cbd5e1" stroke-width="4"/><rect x="40" y="48" width="320" height="54" rx="12" fill="#0f172a"/><text x="200" y="83" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" font-weight="bold" fill="#ffffff">${b}</text><circle cx="200" cy="195" r="56" fill="#eff6ff" stroke="#3b82f6" stroke-width="3"/><path d="M174 195h52M200 169v52" stroke="#2563eb" stroke-width="4" stroke-linecap="round"/><text x="200" y="295" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" font-weight="bold" fill="#1e293b">${m}</text><text x="200" y="330" text-anchor="middle" font-family="Arial,sans-serif" font-size="14" fill="#64748b">${c}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** Çift İndeksli O(1) Doğrulanmış Türkçe Ürün Bilgi Bankası */
const TURKISH_PRODUCT_KNOWLEDGE_BASE: Record<string, TurkishProductProfile> = {
  // ── SAMSUNG ──
  '8801643993542': {
    barcode: '8801643993542',
    materialCode: 'HBCV000005PKL1',
    canonicalName: 'Samsung EP-DA705BWEGWW Type-C to Type-C 25W Hızlı Şarj ve Data Kablosu (1 Metre - Beyaz)',
    brand: 'Samsung',
    model: 'EP-DA705B',
    category: 'Telefon · Data Kabloları',
    categoryPath: ['Telefon', 'Aksesuar', 'Data Kabloları'],
    color: 'Beyaz',
    capacity: '25W (3A) · 100 cm · USB Type-C to Type-C',
    description:
      'Samsung orijinal EP-DA705B iki ucu USB Type-C hızlı şarj ve veri aktarım kablosu. 25W Süper Hızlı Şarj (Power Delivery / 3A) ve USB 2.0 (480 Mbps) veri senkronizasyonu destekler; 1 metre uzunluğunda dayanıklı gövde yapısına sahiptir.',
    attributes: {
      'Bağlantı Tipi': 'USB Type-C to Type-C',
      'Güç Kapasitesi': '25W (3A)',
      'Kablo Uzunluğu': '1 Metre (100 cm)',
      Renk: 'Beyaz',
      Özellik: 'Hızlı Şarj (Power Delivery) & Veri Aktarımı',
    },
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Doğrulanmış Profil)',
  },
  '8806091295484': {
    barcode: '8806091295484',
    materialCode: 'HBCV000006L9K2',
    canonicalName: 'Samsung EP-TA800NBEGWW 25W Type-C Hızlı Şarj Adaptörü (Kablo Hariç - Siyah)',
    brand: 'Samsung',
    model: 'EP-TA800N',
    category: 'Telefon · Şarj Cihazları ve Adaptörler',
    categoryPath: ['Telefon', 'Aksesuar', 'Şarj Cihazları ve Adaptörler'],
    color: 'Siyah',
    capacity: '25W Power Delivery (Type-C)',
    description:
      'Samsung orijinal 25W Süper Hızlı Şarj Adaptörü (EP-TA800N). Type-C çıkışlı Power Delivery (PD 3.0 PPS) teknolojisi ile Galaxy akıllı telefon ve tabletleri maksimum verimlilikle şarj eder.',
    attributes: {
      'Güç Kapasitesi': '25W',
      Çıkış: 'USB Type-C (PD 3.0 PPS)',
      Renk: 'Siyah',
      Uyumlu: 'Samsung Galaxy Serisi ve Type-C Cihazlar',
    },
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Doğrulanmış Profil)',
  },

  // ── PHILIPS (Kullanıcı Dokümanındaki 9 Ürün) ──
  '8710103472636': {
    barcode: '8710103472636',
    materialCode: 'HBCV00000SCF87',
    canonicalName: "Philips Avent SCF870/22 2'si 1 Arada Sağlıklı Bebek Buharlı Pişirici ve Blender",
    brand: 'Philips',
    model: 'SCF870/22',
    category: 'Elektrikli Ev Aletleri · Mutfak ve Bebek Bakımı',
    categoryPath: ['Elektrikli Ev Aletleri', 'Mutfak Aletleri', 'Bebek Pişiriciler'],
    color: 'Beyaz / Yeşil',
    capacity: '800 ml Katı / 450 ml Sıvı Hazne',
    description:
      "Philips Avent SCF870/22 buharlı pişirici ve blender ile sağlıklı bebek mamaları hazırlama ünitesi. Buharda pişirip hazneyi ters çevirerek püre haline getiren 2'si 1 arada kompakt mutfak sistemi.",
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8720389020452': {
    barcode: '8720389020452',
    materialCode: 'HBCV00000PSG60',
    canonicalName: 'Philips PerfectCare 6000 Serisi PSG6042/20 Buhar Kazanlı Ütü (8 Bar - 130g/dk)',
    brand: 'Philips',
    model: 'PSG6042/20',
    category: 'Elektrikli Ev Aletleri · Ütüler',
    categoryPath: ['Elektrikli Ev Aletleri', 'Ütüler', 'Buhar Kazanlı Ütüler'],
    color: 'Lacivert / Altın',
    capacity: '8 Bar Basınç · 130g/dk Sürekli Buhar · 1.8L Su Tankı',
    description:
      'Philips PerfectCare 6000 PSG6042/20 buhar kazanlı ütü. OptimalTEMP teknolojisi ile sıfır yanma riski, 8 bar pompa basıncı ve 550g şok buhar gücüyle en inatçı kırışıklıkları zahmetsizce giderir.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8710103817253': {
    barcode: '8710103817253',
    materialCode: 'HBCV00000HD935',
    canonicalName: 'Philips Daily Collection HD9350/90 Paslanmaz Çelik Su Isıtıcı Kettle (1.7 Litre - 2200W)',
    brand: 'Philips',
    model: 'HD9350/90',
    category: 'Elektrikli Ev Aletleri · İçecek Hazırlama',
    categoryPath: ['Elektrikli Ev Aletleri', 'İçecek Hazırlama', 'Su Isıtıcılar'],
    color: 'Inox / Metalik Gri',
    capacity: '1.7 Litre · 2200W',
    description:
      'Philips Daily Collection HD9350/90 paslanmaz çelik su ısıtıcı. 2200W gizli rezistans, yaylı kapak, mikro filtreli kireç önleyici süzgeç ve 360 derece döner taban yapısı.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8720389038129': {
    barcode: '8720389038129',
    materialCode: 'HBCV00000HR269',
    canonicalName: 'Philips ProMix 5000 Serisi HR2695/01 Çok Fonksiyonlu El Blender Seti (1200W - Titanyum Bıçak)',
    brand: 'Philips',
    model: 'HR2695/01',
    category: 'Elektrikli Ev Aletleri · Mutfak Robotları ve Blenderlar',
    categoryPath: ['Elektrikli Ev Aletleri', 'Mutfak Aletleri', 'El Blenderları'],
    color: 'Siyah / Paslanmaz Çelik',
    capacity: '1200W · Titanyum Kaplama Bıçak',
    description:
      'Philips ProMix HR2695/01 el blender seti. 1200W yüksek torklu motor, SpeedTouch kademesiz hız kontrolü, Spiralizer aparat ve sıçratma önleyici dalga teknolojisi.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8710103786962': {
    barcode: '8710103786962',
    materialCode: 'HBCV00000GC931',
    canonicalName: 'Philips PerfectCare Aqua Pro GC9315/30 Buhar Kazanlı Ütü (6.5 Bar - 2.5 Litre Su Tankı)',
    brand: 'Philips',
    model: 'GC9315/30',
    category: 'Elektrikli Ev Aletleri · Ütüler',
    categoryPath: ['Elektrikli Ev Aletleri', 'Ütüler', 'Buhar Kazanlı Ütüler'],
    color: 'Mavi / Beyaz',
    capacity: '6.5 Bar · 2.5 Litre Tank · 420g Şok Buhar',
    description:
      'Philips GC9315/30 PerfectCare Aqua Pro buhar kazanlı ütü. 2.5 litrelik devasa su haznesi ile kesintisiz uzun süreli ütüleme imkanı, T-ionicGlide taban ve OptimalTEMP güvenliği.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8720389048890': {
    barcode: '8720389048890',
    materialCode: 'HBCV00000HU151',
    canonicalName: 'Philips 2000 Serisi HU1510/04 NanoCloud Hijyenik Hava Nemlendirici (2 Litre)',
    brand: 'Philips',
    model: 'HU1510/04',
    category: 'Elektrikli Ev Aletleri · Hava Temizleme ve Nemlendirme',
    categoryPath: ['Elektrikli Ev Aletleri', 'Hava Temizleme', 'Hava Nemlendiriciler'],
    color: 'Beyaz',
    capacity: '2.0 Litre Su Kapasitesi · NanoCloud Teknolojisi',
    description:
      'Philips 2000 Serisi HU1510/04 ultrasonik olmayan hijyenik NanoCloud hava nemlendirici. Bakterileri %99 daha az yayarak saf nemlendirme sağlar, beyaz toz veya ıslak zemin bırakmaz.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8720389038136': {
    barcode: '8720389038136',
    materialCode: 'HBCV00000HR2690',
    canonicalName: 'Philips ProMix HR2695/00 El Blenderı Solo Gövde (1200W Titanyum)',
    brand: 'Philips',
    model: 'HR2695/00',
    category: 'Elektrikli Ev Aletleri · Mutfak Robotları ve Blenderlar',
    categoryPath: ['Elektrikli Ev Aletleri', 'Mutfak Aletleri', 'El Blenderları'],
    color: 'Siyah / Çelik',
    capacity: '1200W Güç',
    description:
      'Philips ProMix HR2695/00 el blenderı gövdesi. 1200 watt motor, titanyum kaplamalı dayanıklı bıçaklar ve ergonomik SpeedTouch hız kademesi.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8720389030567': {
    barcode: '8720389030567',
    materialCode: 'HBCV00000HDA15',
    canonicalName: 'Philips Baristina HDA150/60 Kompakt Espresso Kahve Makinesi (16 Bar)',
    brand: 'Philips',
    model: 'HDA150/60',
    category: 'Elektrikli Ev Aletleri · Kahve Makineleri',
    categoryPath: ['Elektrikli Ev Aletleri', 'İçecek Hazırlama', 'Espresso Makineleri'],
    color: 'Mat Siyah / Ahşap Desen',
    capacity: '16 Bar Basınç · 1.2L Tank',
    description:
      'Philips Baristina HDA150/60 espresso kahve makinesi. Tek dokunuşla taze çekilmiş kahveden yoğun kremalı espresso ve lungo hazırlama deneyimi sunar.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },
  '8720389022937': {
    barcode: '8720389022937',
    materialCode: 'HBCV00000XU311',
    canonicalName: 'Philips HomeRun 3000 Serisi Aqua XU3110/02 Islak & Kuru Robot Süpürge (4000 Pa)',
    brand: 'Philips',
    model: 'XU3110/02',
    category: 'Elektrikli Ev Aletleri · Süpürgeler',
    categoryPath: ['Elektrikli Ev Aletleri', 'Süpürgeler', 'Robot Süpürgeler'],
    color: 'Siyah',
    capacity: '4000 Pa Emiş Gücü · LiDAR Lazer Haritalama · Akıllı Paspas',
    description:
      'Philips HomeRun 3000 XU3110/02 robot süpürge. 4000 Pa ultra yüksek emiş gücü, LDS LiDAR hassas lazer navigasyon haritalama, ıslak silme ve mobil uygulama bağlantılı akıllı temizlik sistemi.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Philips Yetkili Profil)',
  },

  // ── APPLE ──
  '0194253397168': {
    barcode: '0194253397168',
    materialCode: 'HBCV00004Q2D4Y',
    canonicalName: 'Apple 20W USB-C Güç Adaptörü (MHJE3TU/A - Beyaz)',
    brand: 'Apple',
    model: 'MHJE3TU/A',
    category: 'Telefon · Şarj Cihazları ve Adaptörler',
    categoryPath: ['Telefon', 'Aksesuar', 'Şarj Cihazları ve Adaptörler'],
    color: 'Beyaz',
    capacity: '20W USB-C Power Delivery',
    description:
      'Orijinal Apple 20 W USB-C Güç Adaptörü (MHJE3TU/A). iPhone 15, 14, 13, 12 serileri ve iPad modelleri için evde, ofiste veya yolda hızlı ve verimli şarj imkanı sunar.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Doğrulanmış Profil)',
  },
  '0195949052528': {
    barcode: '0195949052528',
    materialCode: 'HBCV00004Y57N2',
    canonicalName: 'Apple AirPods Pro (2. Nesil) MagSafe Şarj Kutusu (USB-C) Kablosuz Kulaklık (MTJV3TU/A)',
    brand: 'Apple',
    model: 'MTJV3TU/A (AirPods Pro 2 USB-C)',
    category: 'Ses Sistemleri · Kulaklıklar',
    categoryPath: ['Ses Sistemleri', 'Kulaklıklar', 'Bluetooth Kulaklıklar'],
    color: 'Beyaz',
    capacity: 'H2 Çip · Aktif Gürültü Engelleme (ANC) · USB-C MagSafe Kutu',
    description:
      'Apple AirPods Pro (2. Nesil) USB-C şarj kutulu kablosuz kulaklık. 2 kata kadar daha etkili Aktif Gürültü Engelleme, Şeffaf Mod, Adaptif Ses ve Kişiselleştirilmiş Uzamsal Ses özellikleri.',
    confidence: 'HIGH',
    source: 'Türkçe Katalog Zekası (Doğrulanmış Profil)',
  },
};

/** HB / Malzeme koduna göre ters indeksleme (O(1) Hash Map) */
const KNOWLEDGE_BASE_BY_MATERIAL_CODE = new Map<string, TurkishProductProfile>();
for (const profile of Object.values(TURKISH_PRODUCT_KNOWLEDGE_BASE)) {
  if (profile.materialCode) {
    KNOWLEDGE_BASE_BY_MATERIAL_CODE.set(profile.materialCode.toUpperCase(), profile);
  }
}

@Injectable()
export class TurkishCatalogIntelligenceService {
  // Çalışma zamanında öğrenilen profiller (Write-back Cache)
  private dynamicCache = new Map<string, TurkishProductProfile>();

  /**
   * Çift indeksli O(1) arama + SAP 40-Karakter Genişletme & Türkçe Nitelik Çıkarım Motoru
   * Tüm süreci < 1 milisaniyede tamamlar ve tam Türkçe ürün profili üretir.
   */
  resolveProfile(params: {
    barcode?: string;
    materialCode?: string;
    hintName?: string;
    brand?: string;
    category?: string;
  }): TurkishProductProfile {
    const rawBarcode = params.barcode ? normalizeBarcode(params.barcode) : '';
    const rawHb = params.materialCode?.trim().toUpperCase() || '';

    // 1. ADIM: Doğrulanmış Bellek İçi O(1) Sözlük Arama
    if (rawBarcode) {
      const hit =
        TURKISH_PRODUCT_KNOWLEDGE_BASE[rawBarcode] ||
        this.dynamicCache.get(rawBarcode);
      if (hit) return hit;

      // Baştaki sıfırsız / sıfırlı varyantı dene
      const stripped = rawBarcode.replace(/^0+/, '');
      if (stripped && stripped !== rawBarcode) {
        const hitStripped =
          TURKISH_PRODUCT_KNOWLEDGE_BASE[stripped] ||
          this.dynamicCache.get(stripped);
        if (hitStripped) return hitStripped;
      }
    }

    if (rawHb) {
      const hitHb =
        KNOWLEDGE_BASE_BY_MATERIAL_CODE.get(rawHb) ||
        this.dynamicCache.get(rawHb);
      if (hitHb) return hitHb;
    }

    // 2. ADIM: Sözlükte Yoksa SAP 40-Karakter Çözücü & Türkçe NLP/Regex Motoru (< 1 ms)
    return this.synthesizeFromContext(params);
  }

  /**
   * SAP 40 karakterlik kesik metinlerden, marka/kategori bağlamından nitelik çıkarıp
   * zengin bir Türkçe ürün profili sentezler.
   */
  private synthesizeFromContext(params: {
    barcode?: string;
    materialCode?: string;
    hintName?: string;
    brand?: string;
    category?: string;
  }): TurkishProductProfile {
    let rawName = (params.hintName || '').trim();
    const cleanBarcode = params.barcode ? normalizeBarcode(params.barcode) : '';
    const cleanHb = params.materialCode?.trim().toUpperCase() || '';

    // 1. 40-Karakter Kesiklerini Tamamla
    let expandedName = rawName;
    for (const [pattern, replacement] of TRUNCATION_EXPANSIONS) {
      if (pattern.test(expandedName)) {
        expandedName = expandedName.replace(pattern, replacement);
        break;
      }
    }

    // 2. Marka Çıkarımı
    let detectedBrand = (params.brand || '').trim();
    if (!detectedBrand) {
      for (const kb of KNOWN_BRANDS) {
        const regex = new RegExp(`\\b${kb}\\b`, 'i');
        if (regex.test(expandedName)) {
          detectedBrand = kb;
          break;
        }
      }
    }
    if (!detectedBrand) detectedBrand = 'Genel';

    // 3. Model Kodu Çıkarımı
    let detectedModel: string | undefined;
    const modelMatches = expandedName.matchAll(MODEL_REGEX);
    for (const match of modelMatches) {
      const candidate = match[1]?.trim();
      if (!candidate) continue;
      if (KNOWN_BRANDS.some((b) => b.toLowerCase() === candidate.toLowerCase())) continue;
      if (
        /^[A-Za-zçğıöşüÇĞİÖŞÜ]+$/.test(candidate) &&
        !['Rugged Armor', 'Core Armor', 'Ultra Hybrid', 'Crystal Shine'].includes(candidate)
      ) {
        continue;
      }
      detectedModel = candidate;
      break;
    }

    // 4. Renk Tespiti
    let detectedColor: string | undefined;
    for (const [colorRegex, trColor] of COLOR_MAPPINGS) {
      if (colorRegex.test(expandedName)) {
        detectedColor = trColor;
        break;
      }
    }

    // 5. Teknik Nitelik / Kapasite Çıkarımı
    const capacities: string[] = [];
    const wattMatch = /\b(\d+\s*W)\b/i.exec(expandedName);
    if (wattMatch) capacities.push(wattMatch[1]);

    const ampMatch = /\b(\d+(?:\.\d+)?\s*A)\b/i.exec(expandedName);
    if (ampMatch) capacities.push(ampMatch[1]);

    const lengthMatch = /\b(\d+\s*(?:cm|metre|m))\b/i.exec(expandedName);
    if (lengthMatch) capacities.push(lengthMatch[1]);

    const mahMatch = /\b(\d+\s*mAh)\b/i.exec(expandedName);
    if (mahMatch) capacities.push(mahMatch[1]);

    const mmMatch = /\b(\d{2}(?:\/\d{2})?\s*mm)\b/i.exec(expandedName);
    if (mmMatch) capacities.push(mmMatch[1]);

    if (/\b(?:Type-?C\s+to\s+Type-?C)\b/i.test(expandedName)) capacities.push('USB Type-C to Type-C');
    else if (/\b(?:Type-?C\s+to\s+Lightning)\b/i.test(expandedName)) capacities.push('USB Type-C to Lightning');
    else if (/\bType-?C\b/i.test(expandedName)) capacities.push('USB Type-C');

    if (/\bANC\b/i.test(expandedName)) capacities.push('Aktif Gürültü Engelleme (ANC)');
    if (/\bTWS\b/i.test(expandedName)) capacities.push('TWS Kablosuz');
    if (/\bMagSafe\b/i.test(expandedName)) capacities.push('MagSafe Uyumlu');

    const capacityStr = capacities.length > 0 ? capacities.join(' · ') : undefined;

    // 6. Kategori Çıkarımı
    let category = (params.category || '').trim();
    if (!category || category === 'Genel') {
      const lower = normalizeTr(expandedName);
      if (lower.includes('kablo') || lower.includes('type-c') || lower.includes('lightning')) {
        category = 'Telefon · Data Kabloları';
      } else if (lower.includes('kulaklık') || lower.includes('earbuds') || lower.includes('tws')) {
        category = 'Ses Sistemleri · Kulaklıklar';
      } else if (lower.includes('şarj') || lower.includes('adaptör') || lower.includes('powerbank')) {
        category = 'Telefon · Şarj Cihazları ve Adaptörler';
      } else if (lower.includes('kılıf') || lower.includes('kapak') || lower.includes('armor')) {
        category = 'Telefon · Kılıf ve Kapaklar';
      } else if (lower.includes('saat') || lower.includes('kordon') || lower.includes('watch')) {
        category = 'Giyilebilir Teknoloji · Akıllı Saatler';
      } else if (lower.includes('süpürge') || lower.includes('robot')) {
        category = 'Elektrikli Ev Aletleri · Süpürgeler';
      } else if (lower.includes('ütü') || lower.includes('buhar')) {
        category = 'Elektrikli Ev Aletleri · Ütüler';
      } else if (lower.includes('kahve') || lower.includes('blender')) {
        category = 'Elektrikli Ev Aletleri · Mutfak Aletleri';
      } else {
        category = 'Elektronik · Aksesuar';
      }
    }

    const categoryPath = category
      .split(/[·>/]/)
      .map((s) => s.trim())
      .filter(Boolean);

    // 7. Eğer ürün adının başında marka yoksa ekle ve temizle
    let finalTitle = expandedName;
    if (detectedBrand !== 'Genel' && !new RegExp(`^${detectedBrand}\\b`, 'i').test(finalTitle)) {
      finalTitle = `${detectedBrand} ${finalTitle}`.trim();
    }

    // 8. Standart Türkçe Açıklama Sentezle
    const descParts: string[] = [];
    descParts.push(`${finalTitle}.`);
    if (cleanHb) descParts.push(`Pazaryeri / Malzeme Kodu: ${cleanHb}.`);
    descParts.push(`Kategori: ${category}. Marka: ${detectedBrand}.`);
    if (detectedModel) descParts.push(`Model: ${detectedModel}.`);
    if (detectedColor) descParts.push(`Renk: ${detectedColor}.`);
    if (capacityStr) descParts.push(`Teknik Özellik / Varyant: ${capacityStr}.`);
    if (cleanBarcode) descParts.push(`EAN/GTIN Barkod (${cleanBarcode}) katalog standartlarına uygun orijinal stok kartı.`);

    const description = descParts.join(' ');

    const attributes: Record<string, string> = {};
    if (detectedBrand !== 'Genel') attributes['Marka'] = detectedBrand;
    if (detectedModel) attributes['Model'] = detectedModel;
    if (detectedColor) attributes['Renk'] = detectedColor;
    if (capacityStr) attributes['Kapasite / Varyant'] = capacityStr;

    return {
      barcode: cleanBarcode || undefined,
      materialCode: cleanHb || undefined,
      canonicalName: finalTitle,
      brand: detectedBrand,
      model: detectedModel,
      category,
      categoryPath,
      color: detectedColor,
      capacity: capacityStr,
      description,
      attributes: Object.keys(attributes).length > 0 ? attributes : undefined,
      confidence: 'MEDIUM',
      source: 'Türkçe Katalog Zekası (NLP & Regex Motoru)',
    };
  }

  /**
   * Yeni öğrenilen veya onaylanan ürün profilini bellek-içi önbelleğe yazar (Write-Back Cache)
   * Böylece aynı barkod veya HB kodu bir sonraki aramada < 0.1 ms'de çözülür.
   */
  learnProduct(profile: TurkishProductProfile) {
    if (profile.barcode) {
      const code = normalizeBarcode(profile.barcode);
      this.dynamicCache.set(code, profile);
      const stripped = code.replace(/^0+/, '');
      if (stripped && stripped !== code) this.dynamicCache.set(stripped, profile);
    }
    if (profile.materialCode) {
      this.dynamicCache.set(profile.materialCode.toUpperCase(), profile);
    }
  }
}
