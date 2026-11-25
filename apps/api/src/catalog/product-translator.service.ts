import { Injectable } from '@nestjs/common';

/** Sadece Türkçeye özgü karakterler (Almanca/Fransızca'daki ö, ü, ç ile karışmaması için) */
const EXCLUSIVE_TURKISH_CHAR_REGEX = /[ğĞşŞıİ]/;
const TURKISH_COMMON_WORDS_REGEX = /\b(?:ve|ile|için|ürün|özellik|garantili|şarj|kulaklık|kablosuz|uyumlu|dayanıklı|tasarım|saat|akıllı)\b/i;

/** Yabancı e-ticaret dil belirteçleri (EN, DE, FR, IT, ES) */
const FOREIGN_TEXT_HINTS =
  /\b(?:wireless|headphones|earbuds|smartwatch|charging|charger|cable|adapter|compatible|stainless\s+steel|waterproof|noise\s+cancelling|battery\s+life|with|for|and|from|case|cover|screen\s+protector|black|white|silver|grey|gray|blue|mit|für|und|oder|kabellos|kopfhörer|ladegerät|hülle|schwarz|silber|weiß|wasserdicht|kompatibel|pour|avec|sans\s+fil|écouteurs|chargeur|noir|blanc|argent|para|con|inalámbrico|auriculares|cargador|funda|negro|blanco)\b/i;

/** Bilinen markalar (çeviri sırasında asla Türkçeye çevrilmemeli/bozulmamalı) */
const PROTECTED_BRANDS = [
  'Apple',
  'Samsung',
  'Sony',
  'Philips',
  'Xiaomi',
  'Huawei',
  'Amazfit',
  'Spigen',
  'Baseus',
  'Anker',
  'Soundcore',
  'JBL',
  'Logitech',
  'QCY',
  'Marshall',
  'Stanley',
  'Dyson',
  'DeLonghi',
  'Braun',
  'Tefal',
  'Bosch',
  'Siemens',
  'Asus',
  'Lenovo',
  'Ugreen',
  'Mcdodo',
  'TCL',
  'Honor',
  'Garmin',
  'Belkin',
  'Sennheiser',
  'Bose',
  'Beats',
  'Bang & Olufsen',
  'Razer',
  'Corsair',
  'SteelSeries',
  'HyperX',
  'SanDisk',
  'Kingston',
  'Western Digital',
  'Seagate',
  'TP-Link',
  'Nintendo',
  'PlayStation',
  'Xbox',
  'GoPro',
  'DJI',
  'Kindle',
  'Echo',
  'Fire TV',
];

/** Çok dilli teknik özellik anahtarı sözlüğü (EN/DE/FR/IT/ES -> TR) */
const ATTRIBUTE_KEY_MAP: Record<string, string> = {
  brand: 'Marka',
  marke: 'Marka',
  marque: 'Marka',
  marca: 'Marka',
  manufacturer: 'Üretici',
  hersteller: 'Üretici',
  fabricant: 'Üretici',
  produttore: 'Üretici',
  fabricante: 'Üretici',
  model: 'Model',
  modell: 'Model',
  'model name': 'Model Adı',
  modellname: 'Model Adı',
  'model number': 'Model Numarası',
  'item model number': 'Ürün Model Numarası',
  modellnummer: 'Ürün Model Numarası',
  'numéro du modèle': 'Ürün Model Numarası',
  'numero modello articolo': 'Ürün Model Numarası',
  'part number': 'Parça Numarası',
  colour: 'Renk',
  color: 'Renk',
  farbe: 'Renk',
  couleur: 'Renk',
  colore: 'Renk',
  size: 'Boyut',
  größe: 'Boyut',
  groesse: 'Boyut',
  taille: 'Boyut',
  dimensioni: 'Boyut',
  tamaño: 'Boyut',
  material: 'Malzeme',
  matériau: 'Malzeme',
  materiale: 'Malzeme',
  'item weight': 'Ürün Ağırlığı',
  artikelgewicht: 'Ürün Ağırlığı',
  weight: 'Ağırlık',
  gewicht: 'Ağırlık',
  poids: 'Ağırlık',
  peso: 'Ağırlık',
  'product dimensions': 'Ürün Boyutları',
  produktabmessungen: 'Ürün Boyutları',
  'dimensions du produit': 'Ürün Boyutları',
  'package dimensions': 'Paket Boyutları',
  verpackungsabmessungen: 'Paket Boyutları',
  'connectivity technology': 'Bağlantı Teknolojisi',
  konnektivitätstechnologie: 'Bağlantı Teknolojisi',
  'wireless communication technology': 'Kablosuz İletişim Teknolojisi',
  'drahtlose kommunikationstechnologie': 'Kablosuz İletişim Teknolojisi',
  'special feature': 'Özel Nitelik',
  'special features': 'Özel Nitelikler',
  'besonderes merkmal': 'Özel Nitelik',
  'compatible devices': 'Uyumlu Cihazlar',
  'kompatible geräte': 'Uyumlu Cihazlar',
  'appareils compatibles': 'Uyumlu Cihazlar',
  'compatible phone models': 'Uyumlu Telefon Modelleri',
  'batteries included': 'Pil Dahil mi',
  'batterien inbegriffen': 'Pil Dahil mi',
  'piles incluses': 'Pil Dahil mi',
  'batteries required': 'Pil Gerekli mi',
  'batterien erforderlich': 'Pil Gerekli mi',
  wattage: 'Güç (Watt)',
  wattzahl: 'Güç (Watt)',
  power: 'Güç',
  leistung: 'Güç',
  capacity: 'Kapasite',
  kapazität: 'Kapasite',
  capacité: 'Kapasite',
  capacità: 'Kapasite',
  'form factor': 'Form Faktörü',
  formfaktor: 'Form Faktörü',
  'noise control': 'Gürültü Kontrolü',
  geräuschkontrolle: 'Gürültü Kontrolü',
  'headphones jack': 'Kulaklık Girişi',
  kopfhöreranschluss: 'Kulaklık Girişi',
  'cable feature': 'Kablo Özelliği',
  kabelmerkmal: 'Kablo Özelliği',
  'connector type': 'Bağlantı Tipi',
  steckverbindertyp: 'Bağlantı Tipi',
  'type de connecteur': 'Bağlantı Tipi',
  'included components': 'Kutu İçeriği',
  'enthaltene komponenten': 'Kutu İçeriği',
  'composants inclus': 'Kutu İçeriği',
  'water resistance level': 'Suya Dayanıklılık',
  wasserbeständigkeitsgrad: 'Suya Dayanıklılık',
  'power source': 'Güç Kaynağı',
  stromquelle: 'Güç Kaynağı',
  voltage: 'Voltaj',
  spannung: 'Voltaj',
  'country of origin': 'Menşei',
  herkunftsland: 'Menşei',
  'battery life': 'Pil Ömrü',
  akkulaufzeit: 'Pil Ömrü',
  'charging time': 'Şarj Süresi',
  ladezeit: 'Şarj Süresi',
  'operating system': 'İşletim Sistemi',
  betriebssystem: 'İşletim Sistemi',
  'memory storage capacity': 'Depolama Kapasitesi',
  speicherkapazität: 'Depolama Kapasitesi',
  'screen size': 'Ekran Boyutu',
  bildschirmgröße: 'Ekran Boyutu',
  'display technology': 'Ekran Teknolojisi',
  'refresh rate': 'Yenileme Hızı',
  style: 'Stil / Tasarım',
  stil: 'Stil / Tasarım',
  pattern: 'Desen',
  muster: 'Desen',
  warranty: 'Garanti',
  garantie: 'Garanti',
};

/** Çok dilli kategori sözlüğü */
const CATEGORY_MAP: Record<string, string> = {
  electronics: 'Elektronik',
  'elektronik & foto': 'Elektronik',
  'high-tech': 'Elektronik',
  elettronica: 'Elektronik',
  electrónica: 'Elektronik',
  'cell phones & accessories': 'Telefon ve Aksesuarları',
  'handys & zubehör': 'Telefon ve Aksesuarları',
  'téléphones portables et accessoires': 'Telefon ve Aksesuarları',
  'cellulari e accessori': 'Telefon ve Aksesuarları',
  'móviles y accesorios': 'Telefon ve Aksesuarları',
  accessories: 'Aksesuarlar',
  zubehör: 'Aksesuarlar',
  accessoires: 'Aksesuarlar',
  headphones: 'Kulaklıklar',
  kopfhörer: 'Kulaklıklar',
  'headphones, earbuds & accessories': 'Kulaklıklar ve Aksesuarları',
  'kopfhörer & ohrhörer': 'Kulaklıklar',
  'in-ear headphones': 'Kulak İçi Kulaklıklar',
  'in-ear-kopfhörer': 'Kulak İçi Kulaklıklar',
  'earbud headphones': 'Kulak İçi Kulaklıklar',
  'over-ear headphones': 'Kulak Üstü Kulaklıklar',
  'over-ear-kopfhörer': 'Kulak Üstü Kulaklıklar',
  'casques audio': 'Kulaklıklar',
  cuffie: 'Kulaklıklar',
  auriculares: 'Kulaklıklar',
  cases: 'Kılıflar',
  'cases, holsters & sleeves': 'Kılıf ve Kapaklar',
  schutzhüllen: 'Kılıflar',
  'hüllen & cases': 'Kılıflar',
  'screen protectors': 'Ekran Koruyucular',
  displayschutzfolien: 'Ekran Koruyucular',
  'chargers & power adapters': 'Şarj Cihazları ve Adaptörler',
  ladegeräte: 'Şarj Cihazları',
  'portable power banks': 'Taşınabilir Şarj Cihazları (Powerbank)',
  powerbanks: 'Powerbank',
  cables: 'Kablolar',
  'cables & adapters': 'Kablolar ve Adaptörler',
  kabel: 'Kablolar',
  'computers & accessories': 'Bilgisayar ve Aksesuarları',
  'computer & zubehör': 'Bilgisayar ve Aksesuarları',
  informatique: 'Bilgisayar ve Aksesuarları',
  mice: 'Mouse / Fare',
  mäuse: 'Mouse / Fare',
  keyboards: 'Klavyeler',
  tastaturen: 'Klavyeler',
  smartwatches: 'Akıllı Saatler',
  'wearable technology': 'Giyilebilir Teknoloji',
  'tragbare technologie': 'Giyilebilir Teknoloji',
  'home & kitchen': 'Ev ve Mutfak',
  'küche, haushalt & wohnen': 'Ev ve Mutfak',
  'kitchen & dining': 'Mutfak Gereçleri',
  'vacuum cleaners': 'Süpürgeler',
  staubsauger: 'Süpürgeler',
  'coffee makers': 'Kahve Makineleri',
  kaffeemaschinen: 'Kahve Makineleri',
  'personal care': 'Kişisel Bakım',
  'health & personal care': 'Sağlık ve Kişisel Bakım',
  'drogerie & körperpflege': 'Kişisel Bakım',
  'sports & outdoors': 'Spor ve Outdoor',
  'sport & freizeit': 'Spor ve Outdoor',
  'water bottles': 'Termos ve Mataralar',
  isolierflaschen: 'Termoslar',
  thermoses: 'Termoslar',
  audio: 'Ses Sistemleri',
  speakers: 'Hoparlörler',
  lautsprecher: 'Hoparlörler',
  cameras: 'Kamera ve Fotoğraf',
  gaming: 'Oyun ve Konsol',
};

/** Kısa değer ve renk sözlüğü */
const VALUE_MAP: Record<string, string> = {
  black: 'Siyah',
  schwarz: 'Siyah',
  noir: 'Siyah',
  nero: 'Siyah',
  negro: 'Siyah',
  white: 'Beyaz',
  weiß: 'Beyaz',
  weiss: 'Beyaz',
  blanc: 'Beyaz',
  bianco: 'Beyaz',
  blanco: 'Beyaz',
  silver: 'Gümüş',
  silber: 'Gümüş',
  argent: 'Gümüş',
  argento: 'Gümüş',
  grey: 'Gri',
  gray: 'Gri',
  grau: 'Gri',
  gris: 'Gri',
  grigio: 'Gri',
  'space grey': 'Uzay Grisi',
  'space gray': 'Uzay Grisi',
  blue: 'Mavi',
  blau: 'Mavi',
  bleu: 'Mavi',
  blu: 'Mavi',
  azul: 'Mavi',
  navy: 'Lacivert',
  red: 'Kırmızı',
  rot: 'Kırmızı',
  rouge: 'Kırmızı',
  rosso: 'Kırmızı',
  rojo: 'Kırmızı',
  green: 'Yeşil',
  grün: 'Yeşil',
  vert: 'Yeşil',
  verde: 'Yeşil',
  pink: 'Pembe',
  rosa: 'Pembe',
  rose: 'Pembe',
  gold: 'Altın',
  or: 'Altın',
  oro: 'Altın',
  purple: 'Mor',
  lila: 'Mor',
  violet: 'Mor',
  viola: 'Mor',
  yellow: 'Sarı',
  gelb: 'Sarı',
  jaune: 'Sarı',
  giallo: 'Sarı',
  orange: 'Turuncu',
  yes: 'Evet',
  ja: 'Evet',
  oui: 'Evet',
  sì: 'Evet',
  sí: 'Evet',
  no: 'Hayır',
  nein: 'Hayır',
  non: 'Hayır',
  wireless: 'Kablosuz',
  kabellos: 'Kablosuz',
  'sans fil': 'Kablosuz',
  wired: 'Kablolu',
  kabelgebunden: 'Kablolu',
  'stainless steel': 'Paslanmaz Çelik',
  edelstahl: 'Paslanmaz Çelik',
  'acier inoxydable': 'Paslanmaz Çelik',
  silicone: 'Silikon',
  silikon: 'Silikon',
  plastic: 'Plastik',
  kunststoff: 'Plastik',
  plastique: 'Plastik',
  leather: 'Deri',
  leder: 'Deri',
  cuir: 'Deri',
  aluminum: 'Alüminyum',
  aluminium: 'Alüminyum',
  glass: 'Cam',
  glas: 'Cam',
  waterproof: 'Su Geçirmez',
  wasserdicht: 'Su Geçirmez',
  'water resistant': 'Suya Dayanıklı',
  in_ear: 'Kulak İçi',
  'in ear': 'Kulak İçi',
  'over ear': 'Kulak Üstü',
  'on ear': 'Kulak Üstü',
};

/** Çevrimdışı / Hızlı kural tabanlı e-ticaret ifade çevirileri (EN/DE -> TR) */
const OFFLINE_PHRASE_REPLACEMENTS: [RegExp, string][] = [
  [/\bactive noise cancell?(?:ing|ation)\b/gi, 'Aktif Gürültü Engelleme'],
  [/\baktive geräuschunterdrückung\b/gi, 'Aktif Gürültü Engelleme'],
  [/\bnoise cancell?(?:ing|ation)\b/gi, 'Gürültü Engelleme'],
  [/\bwireless\s+(?:earbuds|earphones)\b/gi, 'Kablosuz Kulak İçi Kulaklık'],
  [/\bwireless\s+headphones\b/gi, 'Kablosuz Kulaklık'],
  [/\bkabellose\s+kopfhörer\b/gi, 'Kablosuz Kulaklık'],
  [/\bover-ear\s+headphones\b/gi, 'Kulak Üstü Kulaklık'],
  [/\bin-ear\s+headphones\b/gi, 'Kulak İçi Kulaklık'],
  [/\bheadphones\b/gi, 'Kulaklık'],
  [/\bkopfhörer\b/gi, 'Kulaklık'],
  [/\bearbuds\b/gi, 'Kulak İçi Kulaklık'],
  [/\bsmartwatch\b/gi, 'Akıllı Saat'],
  [/\bfitness tracker\b/gi, 'Aktivite Takipçisi'],
  [/\bcharging case\b/gi, 'Şarj Kutusu'],
  [/\bladestation\b/gi, 'Şarj İstasyonu'],
  [/\bfast charging\b/gi, 'Hızlı Şarj'],
  [/\bschnellladen\b/gi, 'Hızlı Şarj'],
  [/\bcharger\b/gi, 'Şarj Cihazı'],
  [/\bladegerät\b/gi, 'Şarj Cihazı'],
  [/\bpower adapter\b/gi, 'Güç Adaptörü'],
  [/\bcharging cable\b/gi, 'Şarj Kablosu'],
  [/\bladekabel\b/gi, 'Şarj Kablosu'],
  [/\bdata cable\b/gi, 'Veri Kablosu'],
  [/\bscreen protector\b/gi, 'Ekran Koruyucu'],
  [/\btempered glass\b/gi, 'Temperli Cam'],
  [/\bprotective case\b/gi, 'Koruyucu Kılıf'],
  [/\bschutzhülle\b/gi, 'Koruyucu Kılıf'],
  [/\bstainless steel\b/gi, 'Paslanmaz Çelik'],
  [/\bedelstahl\b/gi, 'Paslanmaz Çelik'],
  [/\bvacuum insulated\b/gi, 'Vakum Yalıtımlı'],
  [/\btravel mug\b/gi, 'Termos Bardak'],
  [/\bthermos\b/gi, 'Termos'],
  [/\bisolierflasche\b/gi, 'Termos'],
  [/\bwaterproof\b/gi, 'Su Geçirmez'],
  [/\bwasserdicht\b/gi, 'Su Geçirmez'],
  [/\bwater resistant\b/gi, 'Suya Dayanıklı'],
  [/\bup to (\d+) hours? battery life\b/gi, '$1 Saate Kadar Pil Ömrü'],
  [/\b(\d+) hours? battery life\b/gi, '$1 Saat Pil Ömrü'],
  [/\bwith microphone\b/gi, 'Mikrofonlu'],
  [/\bmit mikrofon\b/gi, 'Mikrofonlu'],
  [/\bhands-free calling\b/gi, 'Eller Serbest Görüşme'],
  [/\bcompatible with\b/gi, 'ile Uyumlu'],
  [/\bkompatibel mit\b/gi, 'ile Uyumlu'],
  [/\bwireless\b/gi, 'Kablosuz'],
  [/\bkabellos\b/gi, 'Kablosuz'],
  [/\bblack\b/gi, 'Siyah'],
  [/\bschwarz\b/gi, 'Siyah'],
  [/\bwhite\b/gi, 'Beyaz'],
  [/\bweiß\b/gi, 'Beyaz'],
  [/\bsilver\b/gi, 'Gümüş'],
  [/\bsilber\b/gi, 'Gümüş'],
  [/\bgrey\b|\bgray\b/gi, 'Gri'],
  [/\bgrau\b/gi, 'Gri'],
  [/\bblue\b/gi, 'Mavi'],
  [/\bblau\b/gi, 'Mavi'],
  [/\bred\b/gi, 'Kırmızı'],
  [/\bgreen\b/gi, 'Yeşil'],
  [/\bpink\b/gi, 'Pembe'],
  [/\bgold\b/gi, 'Altın'],
  [/\bwith\b/gi, 'ile'],
  [/\bmit\b/gi, 'ile'],
  [/\bfor\b/gi, 'için'],
  [/\bfür\b/gi, 'için'],
];

@Injectable()
export class ProductTranslatorService {
  // 24 saatlik çeviri önbelleği (aynı cümleler tekrar ağa çıkmasın)
  private cache = new Map<string, { at: number; value: string }>();

  /** Verilen URL'nin Türkiye dışındaki yabancı bir pazaryeri/kaynak olup olmadığını tespit eder. */
  isForeignSourceUrl(url?: string): boolean {
    if (!url) return false;
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (
        host.endsWith('.com.tr') ||
        host.includes('hepsiburada.com') ||
        host.includes('trendyol.com') ||
        host.includes('n11.com') ||
        host.includes('idefix.com') ||
        host.includes('pttavm.com')
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /** URL'den okunaklı pazaryeri bölge adı çıkarır (ör. Amazon.de, Amazon.com, Amazon.co.uk) */
  getSourceRegionLabel(url?: string): string {
    if (!url) return 'Yabancı Kaynak';
    try {
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
      const parts = host.split('.');
      if (parts[0] === 'amazon') {
        return `Amazon.${parts.slice(1).join('.')}`;
      }
      return host;
    } catch {
      return 'Yabancı Kaynak';
    }
  }

  /** Metnin gerçekten Türkçe olup olmadığını (yalnızca Türkçeye özgü ğ,ş,ı,İ karakterleri veya Türkçe kelimelerle) kontrol eder. */
  isAlreadyTurkishText(text?: string): boolean {
    if (!text) return false;
    return EXCLUSIVE_TURKISH_CHAR_REGEX.test(text) || TURKISH_COMMON_WORDS_REGEX.test(text);
  }

  /** Metnin yabancı dilde (İngilizce/Almanca/Fransızca vb.) olup olmadığını sezgiselleştirir. */
  isLikelyForeignText(text?: string): boolean {
    if (!text || text.trim().length < 4) return false;
    if (this.isAlreadyTurkishText(text)) {
      const hasStrongForeignSentence =
        /\b(?:active noise cancelling|hours battery life|compatible with|stainless steel|info zu diesem artikel|about this item)\b/i.test(
          text,
        );
      return hasStrongForeignSentence;
    }
    return FOREIGN_TEXT_HINTS.test(text);
  }

  /** Çevrimdışı / kurallı e-ticaret metni Türkçeleştirme (fallback & test modu) */
  offlineTranslateText(text: string): string {
    if (!text) return '';
    let out = text;
    for (const [regex, replacement] of OFFLINE_PHRASE_REPLACEMENTS) {
      out = out.replace(regex, replacement);
    }
    return out.replace(/\s{2,}/g, ' ').trim();
  }

  /** Çeviri sonrası marka koruma ve e-ticaret Türkçe doğallık iyileştirmesi */
  private postProcessTurkishEcommerceText(translated: string, original: string, brandName?: string): string {
    let out = translated.trim();

    // Marka adı koruma (ör. makine çevirisi "Apple" yerine "Elma" dediyse geri düzelt)
    if (brandName && brandName.toLowerCase() === 'apple') {
      out = out.replace(/\bElma\b/gi, 'Apple');
    }
    for (const brand of PROTECTED_BRANDS) {
      if (new RegExp(`\\b${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(original)) {
        if (brand === 'Apple') out = out.replace(/\bElma\b/gi, 'Apple');
        if (brand === 'Marshall') out = out.replace(/\bMareşal\b/gi, 'Marshall');
      }
    }

    // E-ticaret terminoloji düzeltmeleri
    out = out
      .replace(/\bkulak tomurcukları\b/gi, 'kulak içi kulaklık')
      .replace(/\bkulak tomurcuğu\b/gi, 'kulak içi kulaklık')
      .replace(/\bakıllı saat izle\b/gi, 'akıllı saat')
      .replace(/\bgerçek kablosuz\b/gi, 'kablosuz TWS')
      .replace(/\bkulak üstü kulaklık kulaklık\b/gi, 'kulak üstü kulaklık')
      .replace(/\s+,/g, ',')
      .replace(/\s+\./g, '.')
      .replace(/\s{2,}/g, ' ')
      .trim();

    return out;
  }

  /** Tek bir metni otomatik dil algılama ile Türkçeye çevirir (TTL önbellekli + çevrimdışı fallback). */
  async translateText(text: string, brandName?: string, forceTranslate = false): Promise<string> {
    const clean = (text || '').trim();
    if (!clean) return '';

    // Salt sayı, barkod, model kodu veya birim ise çevirme
    if (/^[\d.,\s/%+-]+(?:g|kg|ml|l|cm|mm|m|w|v|a|mah|gb|tb|mb|hz|ghz)?$/i.test(clean)) {
      return clean;
    }

    // Kısa değer sözlüğünde doğrudan varsa çevir
    const dictHit = VALUE_MAP[clean.toLowerCase()];
    if (dictHit) return dictHit;

    // Zaten tamamen Türkçe ise çevirme (Almanca/Fransızca ö, ü, ç karakterlerini yanlışlıkla Türkçe sanma!)
    if (!forceTranslate && this.isAlreadyTurkishText(clean) && !this.isLikelyForeignText(clean)) {
      return clean;
    }
    if (forceTranslate && EXCLUSIVE_TURKISH_CHAR_REGEX.test(clean) && !this.isLikelyForeignText(clean)) {
      return clean;
    }

    const cacheKey = `${brandName || ''}:${clean}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) {
      return cached.value;
    }

    // Test ortamında gerçek dış ağa çıkma; hızlı deterministik kural tabanlı çeviri kullan
    if (process.env.NODE_ENV === 'test' && process.env.ALLOW_LIVE_TRANSLATE_IN_TEST !== 'true') {
      const offline = this.postProcessTurkishEcommerceText(this.offlineTranslateText(clean), clean, brandName);
      this.setCache(cacheKey, offline);
      return offline;
    }

    // 1. Öncelik: Yapılandırılmış DeepL API varsa kullan
    const deeplKey = process.env.DEEPL_API_KEY?.trim();
    if (deeplKey) {
      try {
        const endpoint = deeplKey.endsWith(':fx')
          ? 'https://api-free.deepl.com/v2/translate'
          : 'https://api.deepl.com/v2/translate';
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `DeepL-Auth-Key ${deeplKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text: [clean], target_lang: 'TR' }),
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          const data = (await res.json()) as { translations?: { text?: string }[] };
          const tr = data.translations?.[0]?.text;
          if (tr) {
            const polished = this.postProcessTurkishEcommerceText(tr, clean, brandName);
            this.setCache(cacheKey, polished);
            return polished;
          }
        }
      } catch {
        // Sonraki çeviri katmanına geç
      }
    }

    // 2. Öncelik: Ücretsiz / Key-siz Google Translate Nöral Çeviri uç noktası
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=tr&dt=t&q=${encodeURIComponent(
        clean.slice(0, 3000),
      )}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = (await res.json()) as unknown[];
        if (Array.isArray(data) && Array.isArray(data[0])) {
          const joined = (data[0] as unknown[])
            .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
            .join('');
          if (joined.trim()) {
            const polished = this.postProcessTurkishEcommerceText(joined, clean, brandName);
            this.setCache(cacheKey, polished);
            return polished;
          }
        }
      }
    } catch {
      // Ağ erişimi yoksa veya zaman aşımı olursa çevrimdışı katmana düş
    }

    // 3. Fallback: Kural tabanlı e-ticaret sözlüğü
    const offline = this.postProcessTurkishEcommerceText(this.offlineTranslateText(clean), clean, brandName);
    this.setCache(cacheKey, offline);
    return offline;
  }

  private setCache(key: string, value: string) {
    if (this.cache.size >= 2000) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
    this.cache.set(key, { at: Date.now(), value });
  }

  /** Kategori hiyerarşisini Türkçeye çevirir. */
  async translateCategoryPath(segments?: string[]): Promise<string[] | undefined> {
    if (!segments || segments.length === 0) return undefined;
    const translated: string[] = [];
    for (const raw of segments) {
      const clean = raw.trim();
      if (!clean) continue;
      const mapped = CATEGORY_MAP[clean.toLowerCase()];
      if (mapped) {
        translated.push(mapped);
      } else if (this.isLikelyForeignText(clean)) {
        translated.push(await this.translateText(clean));
      } else {
        translated.push(clean);
      }
    }
    return translated.length > 0 ? translated : undefined;
  }

  /** Teknik özellik tablosunun hem anahtarlarını hem de değerlerini Türkçeye çevirir. */
  async translateAttributes(
    attributes?: Record<string, string>,
    brandName?: string,
  ): Promise<Record<string, string> | undefined> {
    if (!attributes || Object.keys(attributes).length === 0) return undefined;

    const out: Record<string, string> = {};
    const entries = Object.entries(attributes).slice(0, 25);

    await Promise.all(
      entries.map(async ([rawKey, rawVal]) => {
        const keyClean = rawKey.trim();
        const valClean = String(rawVal ?? '').trim();
        if (!keyClean || !valClean) return;

        // Anahtar çevirisi
        const mappedKey = ATTRIBUTE_KEY_MAP[keyClean.toLowerCase()];
        const trKey =
          mappedKey ||
          (this.isLikelyForeignText(keyClean) ? await this.translateText(keyClean) : keyClean);

        // Değer çevirisi (barkod, ASIN, model kodu ve salt sayısal ölçüleri bozma)
        let trVal = valClean;
        const isModelOrCodeKey = /^(?:asin|ean|upc|gtin|barkod|model|ürün model numarası|model numarası|parça numarası)$/i.test(
          trKey,
        );
        if (!isModelOrCodeKey) {
          const valMapped = VALUE_MAP[valClean.toLowerCase()];
          if (valMapped) {
            trVal = valMapped;
          } else if (this.isLikelyForeignText(valClean)) {
            trVal = await this.translateText(valClean, brandName);
          }
        }

        if (!out[trKey]) {
          out[trKey] = trVal;
        }
      }),
    );

    return Object.keys(out).length > 0 ? out : undefined;
  }

  /** Yabancı kaynaktan gelen tüm ürün kartı alanlarını (Başlık, Açıklama, Kategori, Özellikler) Türkçeye çevirir. */
  async translateProductFields(input: {
    name?: string;
    description?: string;
    brandName?: string;
    categoryPath?: string[];
    attributes?: Record<string, string>;
    sourceUrl?: string;
  }): Promise<{
    name?: string;
    description?: string;
    categoryPath?: string[];
    attributes?: Record<string, string>;
    wasTranslated: boolean;
    sourceRegion?: string;
  }> {
    const isForeignUrl = this.isForeignSourceUrl(input.sourceUrl);
    const hasForeignText =
      this.isLikelyForeignText(input.name) ||
      this.isLikelyForeignText(input.description) ||
      Boolean(input.categoryPath?.some((c) => this.isLikelyForeignText(c)));

    if (!isForeignUrl && !hasForeignText) {
      return {
        name: input.name,
        description: input.description,
        categoryPath: input.categoryPath,
        attributes: input.attributes,
        wasTranslated: false,
      };
    }

    const [trName, trDesc, trCat, trAttrs] = await Promise.all([
      input.name ? this.translateText(input.name, input.brandName, isForeignUrl) : Promise.resolve(undefined),
      input.description
        ? this.translateDescriptionPreservingBullets(input.description, input.brandName, isForeignUrl)
        : Promise.resolve(undefined),
      this.translateCategoryPath(input.categoryPath),
      this.translateAttributes(input.attributes, input.brandName),
    ]);

    return {
      name: trName || input.name,
      description: trDesc || input.description,
      categoryPath: trCat || input.categoryPath,
      attributes: trAttrs || input.attributes,
      wasTranslated: true,
      sourceRegion: this.getSourceRegionLabel(input.sourceUrl),
    };
  }

  /** Madde işaretli ürün açıklamalarını paragraf/satır yapısını bozmadan Türkçeye çevirir. */
  private async translateDescriptionPreservingBullets(
    desc: string,
    brandName?: string,
    forceTranslate = false,
  ): Promise<string> {
    const lines = desc.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return '';

    const translatedLines = await Promise.all(
      lines.slice(0, 12).map(async (line) => {
        const hasBullet = line.startsWith('•') || line.startsWith('- ');
        const body = line.replace(/^[•-]\s*/, '').trim();
        if (!body) return '';
        const tr = await this.translateText(body, brandName, forceTranslate);
        return hasBullet ? `• ${tr}` : tr;
      }),
    );

    return translatedLines.filter(Boolean).join('\n\n');
  }
}
