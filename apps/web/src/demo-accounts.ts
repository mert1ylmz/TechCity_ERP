export interface DemoAccount {
  role: string;
  badge: string;
  name: string;
  email: string;
  desc: string;
  color: string;
  icon: string;
}

export const DEMO_PASSWORD = 'TechCity.2026!';

export const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    role: 'Yönetici',
    badge: 'Yönetici',
    name: 'Sistem Yöneticisi',
    email: 'admin@techcity.local',
    desc: 'Tüm sistem yetkileri, kullanıcı & rol tanımları, denetim izi ve ayarlar',
    color: '#7c3aed',
    icon: '👑',
  },
  {
    role: 'Satın Alma',
    badge: 'Satın Alma',
    name: 'Selin Satınalma',
    email: 'satinalma@techcity.local',
    desc: 'Excel içe aktarım, alım partisi açma ve sorumlu personele yönlendirme',
    color: '#2563eb',
    icon: '📑',
  },
  {
    role: 'Katalog Sorumlusu',
    badge: 'Katalog',
    name: 'Kemal Katalog',
    email: 'katalog@techcity.local',
    desc: 'Ürün kartı tamamlama, aktif etme, barkod & varyant yönetimi',
    color: '#0891b2',
    icon: '📦',
  },
  {
    role: 'Dış Kabul Görevlisi',
    badge: 'Dış Kabulcü',
    name: 'Ömer Önkabul',
    email: 'onkabul@techcity.local',
    desc: 'Saha/Kurye: Tedarikçide ürün okutma, ERP seri üretimi, sevkiyat',
    color: '#d97706',
    icon: '🚚',
  },
  {
    role: 'Depo Yöneticisi',
    badge: 'İç Kabulcü',
    name: 'Murat Malkabul',
    email: 'malkabul@techcity.local',
    desc: 'Tech City deposunda karşılama, ERP seri iç kabulü, raf yerleştirme',
    color: '#059669',
    icon: '📥',
  },
  {
    role: 'İç Kabul Görevlisi',
    badge: 'İç Kabulcü 2',
    name: 'Mert İçkabul 2',
    email: 'malkabul2@techcity.local',
    desc: 'İç kabulde eş zamanlı ERP seri okutma ve depo teslim alma',
    color: '#0d9488',
    icon: '📦',
  },
  {
    role: 'KK Yöneticisi',
    badge: 'Kalite Kontrol',
    name: 'Kazım Kalite',
    email: 'kalite@techcity.local',
    desc: 'Kalite kontrol muayenesi (A/B/C/D), derece/yorum ve transfer fişi',
    color: '#db2777',
    icon: '🔬',
  },
  {
    role: 'Teknik Servis',
    badge: 'Teknik Servis',
    name: 'Tarık Servis',
    email: 'servis@techcity.local',
    desc: 'Teknik servis arıza kaydı, parça değişimi ve onarım işlemleri',
    color: '#475569',
    icon: '🛠️',
  },
  {
    role: 'Mağaza Personeli',
    badge: 'Mağaza',
    name: 'Merve Mağaza',
    email: 'magaza@techcity.local',
    desc: 'Fiziksel mağaza stoğu, TechCity stok sorgulama, indirim talebi ve kasa satışı',
    color: '#ea580c',
    icon: '🏪',
  },
];
