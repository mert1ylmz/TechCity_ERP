# Tech City ERP — Kapsamlı Uygulama Planı

## ▶ İlerleme Durumu (son güncelleme: 2026-11-17)

**Şu an: Faz 1 kodu yazıldı, kurumsal tema uygulandı; yerel doğrulama ve tespit edilen küçük düzeltmeler bekliyor.** Sıradaki iş: Faz 2.

| Faz | Durum | Not |
|---|---|---|
| 0 Hazırlık | 🟡 Kısmen | Monorepo, tasarım temeli ve veri modeli tamam. Açık sorular (§13), sunucu bilgisi (§12) ve pazaryeri başvuruları bekliyor. |
| 1 Temel | 🟡 Kod hazır, doğrulanıyor | Kimlik/yetki, denetim izi, katalog (Aşama 1), lokasyon/Unit/StockMovement şeması yazıldı. API/web derleniyor, 5 birim testi geçiyor. **Gerçek PostgreSQL üzerinde migrasyon, seed ve giriş henüz doğrulanmadı.** |
| 2 Giriş | ⬜ Başlamadı | Etiket yazıcısı modeli gerekli. |
| 3 Kalite & Servis | ⬜ | |
| 4 Satış hazırlığı | ⬜ | |
| 5 Lojistik | ⬜ | |
| 6 Pazaryeri-A | ⬜ | |
| 7 Pazaryeri-B | ⬜ | |
| 8 POS | ⬜ | |
| 9 Sertleştirme | ⬜ | |

### Faz 1 ayrıntı
- [x] Monorepo iskeleti (`apps/api`, `apps/web`, `packages/shared`)
- [x] Prisma şeması ve migrasyonlar (ERP seri sequence'i, append-only trigger'lar)
- [x] Kimlik doğrulama (Argon2, kilitleme, refresh döndürme) ve izin tabanlı yetki
- [x] Denetim izi (iş kaydıyla aynı transaction)
- [x] Katalog: marka, kategori, ürün, varyant, barkod/mağaza kodu (`codeType`), ortak barkod uyarısı, durum akışı, sürüm kontrolü
- [x] Excel / CSV içe aktarım: esnek sütun eşleştirme, önizleme, otomatik taslak kart + alım partisi (`PurchaseBatch`) açılışı
- [x] Web: kurumsal tema, giriş, ürün listesi (sayfalama + eksik bilgi filtresi), ürün detay (düzenleme + ortak barkod bağlantıları), Excel sihirbazı, alım partileri
- [x] Yerel doğrulama: `db:migrate`, `db:seed`, giriş (PostgreSQL 16 / port 5433 üzerinde doğrulandı)
- [ ] Yeni migrasyonu uygulama: `20261117000003_catalog_import_shared_barcode` (`npm run db:migrate`)
- [ ] Pazaryeri API'lerinden asenkron/manuel katalog zenginleştirme işçisi (Hepsiburada, idefix, PTTAVM API bilgileri bağlandığında)
- [ ] Kullanıcı/rol yönetimi ekranı
- [ ] Entegrasyon testleri (gerçek PostgreSQL)
- [ ] Etiket altyapısı (yazıcı modeline bağlı, Faz 2 ile birlikte)
- [ ] Tasarım sistemi dokümantasyonu (Storybook)
- [ ] Token'ları `sessionStorage`'dan httpOnly cookie'ye taşıma (üretim öncesi)

### Ortam notları
- Geliştirme makinesinde Docker yok. PostgreSQL 16 (Homebrew) **5433** portunda çalışıyor, çünkü 5432'yi PostgreSQL 18 (EnterpriseDB) tutuyor. `.env` içindeki `DATABASE_URL` 5433'e ayarlı.
- Redis ve MinIO henüz kullanılmıyor; Faz 2 ve sonrasında gerekecek.
- Çalıştırma: `npm run db:migrate`, `npm run db:seed`, `npm run dev:api`, `npm run dev:web`.

---

## 0. Kararlar ve Varsayımlar

| Konu | Karar |
|---|---|
| Backend | TypeScript, **NestJS** (modüler monolit), **PostgreSQL 16**, **Prisma** |
| Frontend | **React + TypeScript (Vite)**, TanStack Query/Table, özel sade tasarım sistemi |
| Kuyruk/Önbellek | **Redis + BullMQ** (pazaryeri senkronu, etiket/rapor işleri) |
| Dosya depolama | **MinIO** (S3 uyumlu, on-premise): irsaliye PDF/foto, ürün görselleri |
| POS | Tarayıcı tabanlı **PWA** + IndexedDB çevrimdışı kuyruk |
| Dağıtım | Linux + **Docker Compose**, tek sunucu, otomatik yedekleme (sunucu bilgisi yok; bkz. §12) |
| Pazaryeri | Hepsiburada, idefix, PTTAVM: API hazır. Amazon TR, N11, Trendyol: hesap/API başvurusu gerekli |
| Muhasebe | İlk fazda kapsam dışı; sadece **dışa aktarım noktaları** (CSV/XLSX/JSON) |
| Migrasyon | Pixa verisi için içe aktarma aracı (ürün, eşleştirme, açık siparişler) |

> [!IMPORTANT]
> Mimari "modüler monolit"tir. Tek sunucu ve küçük ekip için mikroservisten çok daha güvenli ve bakımı kolaydır. Modül sınırları net tutulur, ileride ayrıştırılabilir.

---

## 1. Mimari

```mermaid
flowchart LR
  subgraph İstemciler
    W[Web Panel - React]
    P[POS PWA - çevrimdışı]
    H[El Terminali / Barkod okuyucu - web]
  end
  N[Nginx - TLS, reverse proxy]
  subgraph Sunucu
    API[NestJS API]
    WK[Worker - BullMQ]
    DB[(PostgreSQL)]
    R[(Redis)]
    S[(MinIO)]
  end
  W & P & H --> N --> API
  API --> DB & R & S
  WK --> DB & R
  WK --> MP[Pazaryeri API'leri]
  MP -. webhook/polling .-> WK
```

**Modüller:** `kimlik-yetki`, `katalog`, `satin-alma`, `mal-kabul`, `envanter` (cihaz + lokasyon + hareket), `kalite-kontrol`, `servis`, `satis-lojistik`, `iade`, `fiyat`, `pazaryeri`, `pos`, `denetim-izi`, `raporlama`, `etiket-yazdirma`, `dis-aktarim`.

**Temel mühendislik ilkeleri**
- **Olay kaynaklı stok defteri:** Bakiye hiçbir zaman doğrudan düzenlenmez; `StockMovement` kayıtları *append-only* tutulur, durum bu hareketlerden türetilir.
- **Durum makineleri:** Her varlık (cihaz, QC, iş emri, sipariş, koli) açık durum makinesine sahiptir. Geçersiz geçiş sunucuda reddedilir, istemciye güvenilmez.
- **Değiştirilemezlik:** Tamamlanan mal kabul, QC kaydı, fiyat geçmişi DB seviyesinde (trigger + yetki) değiştirilemez. Düzeltme yalnızca ters kayıtla yapılır.
- **Denetim izi:** Her yazma işlemi `kim / ne zaman / eski değer / yeni değer / IP / cihaz` ile kaydedilir.
- **Eşzamanlılık:** Kritik işlemler `SELECT ... FOR UPDATE` veya optimistic locking ile korunur. Her mutasyon için **idempotency key** kullanılır.
- **Alan düzeyinde yetki (field-level):** Alış fiyatı, fatura tutarı, kâr marjı yalnızca API serializer seviyesinde yetkisi olan role döner. Sadece UI'da gizlemek yeterli sayılmaz.

---

## 2. Dört Kimliğin Veri Modeli

| Kimlik | Alan | Kural |
|---|---|---|
| Barkod / Ürün Kodu | `ProductBarcode.code` **TEXT** + `codeType` | Baştaki sıfırlar korunur, asla sayı tipinde tutulmaz. Tip ayrımı vardır (`EAN`, `AMAZON_ASIN`, `AMAZON_FNSKU`, `HB_SKU`, `TRENDYOL_CODE`, `IDEFIX_CODE`, `PTTAVM_CODE`, `INTERNAL`). Aynı varyanta aynı kod iki kez eklenemez; **ancak iki farklı ürüne/varyanta aynı barkod atanabilir** (sistem kayda izin verir ve ortak barkod taşıyan diğer ürünleri uyarı olarak gösterir). EAN için uzunluk + GS1 kontrol hanesi uyarısı yapılır |
| SKU | `Variant.sku` UNIQUE | Model/renk/kapasite varyantına özel, büyük harf normalize |
| ERP Seri | `Unit.erpSerial` CHAR(10) UNIQUE | `1000000000`'dan başlar, DB **sequence** ile üretilir (yarışa kapalı, boşluk olabilir ama tekrar olmaz), değişmez (trigger) |
| Üretici Seri/IMEI | `Unit.manufacturerSerial` | Ürün bazında benzersizlik uyarısı, IMEI için Luhn doğrulaması, çift kayıtta engel/uyarı |

### Çekirdek varlıklar
`Product` → `Variant` (SKU) → `ProductBarcode` (`codeType` ile) + `CatalogEnrichmentSuggestion` (dış API önerileri); `Unit` (fiziksel cihaz); `Location` (tip: STAGING, RETURN_QUARANTINE, SELLABLE_SHELF, SERVICE, EXTERNAL_SERVICE, IN_TRANSIT, SCRAP, SOLD); `StockMovement`; `PurchaseRequest/Order/Receipt`; `Batch` (toplu alım partisi); `QCSession`; `ServiceOrder`; `AuthorizedServiceCase/Shipment`; `SalesOrder/Reservation/PickTask/Package/Shipment`; `ReturnCase`; `PriceHistory`; `Listing` (pazaryeri); `AuditLog`.

### Cihaz durum makinesi
```mermaid
stateDiagram-v2
  [*] --> STAGING: Fiziksel kabul + ERP seri
  STAGING --> QC_PENDING
  QC_PENDING --> QC_IN_PROGRESS: Üstlen
  QC_IN_PROGRESS --> SELLABLE_PENDING_PUTAWAY: Karar A
  QC_IN_PROGRESS --> IN_SERVICE: Karar B (iç)
  QC_IN_PROGRESS --> AWAITING_PART: Eksik parça (5B)
  QC_IN_PROGRESS --> EXTERNAL_SERVICE: Dış servis (5C)
  IN_SERVICE --> QC_PENDING: Onarım bitti
  AWAITING_PART --> IN_SERVICE: Parça takıldı
  EXTERNAL_SERVICE --> QC_PENDING: Dönüş kontrolü
  SELLABLE_PENDING_PUTAWAY --> SELLABLE: Putaway
  SELLABLE --> RESERVED
  RESERVED --> PICKED --> PACKED --> SOLD: Kargo teslimi
  RESERVED --> SELLABLE: İptal
  SOLD --> RETURN_QUARANTINE: İade
  RETURN_QUARANTINE --> QC_PENDING
  QC_IN_PROGRESS --> SCRAP
  SCRAP --> [*]
```

**Satılabilirlik** tek bir SQL view / domain servisi (`isSellable(unit)`) ile hesaplanır ve §6'daki 5 şartı birlikte denetler. Tüm kanallar (pazaryeri stok miktarı, POS, sipariş) yalnızca bu tek kaynağı kullanır.

---

## 3. Aşama Bazlı Kapsam, Kurallar ve Uç Durumlar

### Aşama 1 — Katalog
- Durumlar: Taslak → Aktif → Pasif → Arşiv. Aktif için zorunlu alan denetimi.
- Seri takip politikası: Takipsiz / İsteğe bağlı / Zorunlu. **Aktif ürünlerde politika, hareket başladıktan sonra** yalnızca yetkili ve kontrollü geçişle değişir.
- Dış kaynaktan barkod önerisi yalnızca **öneri**; insan onayı olmadan kaydedilmez.
- **Mağaza Kodları ve Zenginleştirme (ERP/PIM Standardı):**
  - Barkodu olmayan ürünler için Hepsiburada (`HB_SKU`), Amazon (`AMAZON_ASIN`, `AMAZON_FNSKU`) ve diğer platform kodları `codeType` ayrımıyla ürün kartına kaydedilir; aynı ürün kartına sonradan gerçek EAN da eklenebilir.
  - Excel'den yeni açılan Taslak ürünler sistemde *"Bilgi Tamamlanmalı"* uyarısıyla işaretlenir.
  - **Hibrit Zenginleştirme:** Arka planda kuyruk (BullMQ) ile pazaryeri API'lerinden barkod/kod üzerinden marka, kategori, başlık, görsel bilgisi asenkron çekilir; ayrıca ürün kartında **"Pazaryerinden Bilgi Getir"** ile manuel tetikleme bulunur. Gelen veriler asıl alanların üzerine yazılmaz, **öneri (Suggestion)** olarak kaydedilir ve kullanıcı inceleyip onayladığında uygulanır.
- *Uç durumlar:* Aynı barkod iki farklı ürüne atanmak istenirse kayıt **engellenmez**, izin verilir; ancak sistem ürün kartında ve kabul sırasında **"Ortak barkod — şu ürünlerle paylaşılıyor"** bilgisini gösterir. Barkod okutulduğunda birden fazla ürünle eşleşirse sistem rastgele seçim yapmaz, kullanıcıya seçim ekranı açar. Arşivlenen üründe stok varsa engel. Varyant silinmez, yalnızca arşivlenir. Farklı barkodla ayrı açılan ürünler istenirse aynı marka/kategori altında gruplanabilir. Kategori/özellik şablonları pazaryeri eşlemesine bağlanır.

### Aşama 2 — Giriş
**Temel Kural:** Ürün kartı oluşmadan satın alınan ürünlerin kaydı yapılamaz. Excel içe aktarımında sistemde bulunmayan kodlar için önce **Taslak** ürün kartı otomatik açılır, ardından satın alma / alım partisi bu kartlara bağlanır. (Taslak ürün kartı depoya mal kabul/STAGING için yeterlidir; ancak kart tamamlanıp `ACTIVE` edilmeden ürün satış rafına ve pazaryerine çıkamaz.)

**Yol 1 (Standart):** Talep → Onay → Tedarikçi seçimi (varsayılan yok, açık seçim) → 1 talep = 1 tedarikçi = 1 sipariş → Sipariş onayı → Mal kabul.
- Alış fiyatı `PriceHistory` içinde silinemez. Onay sonrası fiyat/kritik şart değişirse durum `ONAY_BEKLİYOR`'a döner.
- Fazla kabul: yalnızca özel izin + yazılı gerekçe. Kısmi teslimat, çoklu irsaliye, sipariş kapatma (kalan iptal) desteklenir.
- Kendi talebini kendi onaylayamaz (görev ayrılığı).

**Yol 2 (Toplu/Karma & Excel İçe Aktarımı):** Alım partisi (referans, kaynak, irsaliye no/tarih, tahmini adet/koli, irsaliye kanıtı yükleme) → Excel/CSV yükleme (**esnek sütun eşleştirme** → **önizle → doğrula → onayla**) → barkod okutma (veya ekrandan **"Hepsini Teslim Al"** toplu kabul onayı).
- **Excel Akışı:** Dosyadan yalnızca `Ürün Adı`, `Barkod / Mağaza Kodu` ve `Stok Adedi` (varsa opsiyonel SKU/marka/kategori/alış fiyatı) okunur. Eşleşmeyen kodlar için Taslak ürün kartı oluşturulur ve stok adedi **Beklenen Liste** olarak partiye yazılır. Fiziksel birimler ve 10 haneli ERP serileri kabul/teslim alma anında üretilip `STAGING` alanına alınır.
- **Tanımsız barkod:** Fiziksel okutma sırasında sistemde hâlâ kayıtlı olmayan bir kutu çıkarsa `TANIMSIZ_BEKLİYOR` olarak ayrılır, okutma kesintisiz sürer. Ürün kartı bağlandığında/oluşturulduğunda toplu "kaldığı yerden kabul et" yapılır.
- *Uç durumlar:* Excel'de baştaki sıfırların kaybolması (hücreler ham metin olarak okunur, uyarı verilir); aynı kutu iki kez okutma (çift okuma engeli, sesli/görsel uyarı); beklenenden fazla/az; irsaliye ile fiziksel sayım farkı raporu; yarım kalan parti devam ettirilebilir; barkod okuyucunun satır sonu/klavye düzeni sorunları; parti iptali (hiç kabul yoksa).

### Aşama 3 — Fiziksel Kabul ve Etiket
- Eşleşme anında transaction içinde: `Unit` + ERP seri (sequence) + `StockMovement(GİRİŞ → STAGING)` + etiket işi.
- **50×30 mm etiket:** barkod + 10 haneli seri (Code128/DataMatrix), ZPL/TSPL ile ağ yazıcısına. Yeniden basımda **aynı seri**, basım sayısı ve nedeni kaydedilir.
- Yazıcı hatası yeni seri üretmez, etiket işi yeniden denenir. Yazıcı çevrimdışıysa iş kuyrukta bekler.
- STAGING stoku mevcut ama **satışa kapalı**.
- *Uç durumlar:* Seri takipsiz üründe tekil kayıt yerine yalnızca adet hareketi; isteğe bağlı üründe toplu kabulde tekil seri üretme seçeneği; üretici seri çift ise uyarı ve yetkili onayı.

### Aşama 4 — Kalite Kontrol
- Cihaz başına **tek açık oturum** (DB'de kısmi unique index: `WHERE status='OPEN'`).
- Üstlenmede başlangıç saati sunucu saatiyle kilitlenir. Not sadece üstlenen kişi tarafından yazılır, sürümlü kayıt tutulur.
- Tamamlamada bitiş saati ve süre hesaplanır, kayıt mühürlenir.
- Karar A: Derece (A–E, D1–D3, E1–E3) + statü (Normal/Outlet/Yenilenmiş). Karar B: gerekçe zorunlu + yönlendirme (iç servis / eksik parça / dış servis).
- *Uç durumlar:* Personel oturumu bırakırsa (terk edilmiş oturum): yönetici devri, süre kaydı korunur; işlem yarıda kapanırsa zaman aşımı uyarısı; mühürlü kayıt yanlışsa **yeni QC oturumu** açılır, eskisi silinmez; sunucu saati kaynak kabul edilir.
- Kontrol listesi şablonları (ürün kategorisine göre) opsiyonel.

### Aşama 5 — Servis döngüleri
- **5A İç servis:** Açık → Teşhis → Parça Bekliyor → Onarımda → Test → QC Bekliyor → Tamamlandı. Tamamlanan iş emri **otomatik QC'ye** düşer, doğrudan satışa gitmez. Parça/işçilik kaydı, parça stoğundan düşüm.
- **5B Eksik parça:** Cihaza (ERP seri) bağlı iç ihtiyaç talebi → alım → depoya giriş (cihaz hâlâ satışa kapalı) → teknisyen iş emriyle eşleştirir → test → QC.
- **5C Dış servis:** Vaka + sevkiyat partisi, çıkış tutanağı (kargo/elden) → durum "Serviste" → parçalı dönüş desteği → servis raporu → **otomatik "Servis Dönüşü Kontrolü" QC'si**. Bu QC geçilmeden vaka kapanmaz.
- *Uç durumlar:* Serviste kaybolan cihaz (zaman aşımı alarmı, kayıp süreci); değişim cihazı verilirse (yeni cihaz = yeni ERP seri, eski cihaz kayıtlı kalır); onarılamaz karar → Hurda; parça beklerken öncelik/SLA; garanti süresi takibi; servis ücreti alış maliyetine etkisi (yalnızca finans yetkisi görür).

### Aşama 6 — Putaway ve Fiyat
- Okutma sırası: kaynak lokasyon → ERP seri → hedef raf. Hedef raf `SELLABLE_SHELF` tipinde olmalı, kapasite ve ürün uyumu kontrol edilir.
- Fiyat: kanal × kalite derecesi × KDV. Taban fiyat (maliyet + komisyon + kargo altında satışı engelleyen **minimum fiyat koruması**; maliyeti yalnızca yetkili görür, diğerleri "güvenli değil" uyarısı alır).
- *Uç durumlar:* Raflar arası sayım farkı için döngüsel sayım ve düzeltme hareketi; kayıp cihaz süreci; QC derecesi değişince fiyat ve ilanların otomatik güncellenmesi.

### Aşama 7 — Satış ve Sevkiyat
**Kanal 1 (5 adım):** Rezervasyon (spesifik cihaz) → Toplama (raf barkodu, sonra seri; yanlışsa anında engel) → Paketleme (yalnızca siparişe ait ve toplanmış cihaz) → Kargo teslimi (rezervasyon düşer, satış hareketi, cihaz `SOLD`) → Teslimat takibi.
- *Uç durumlar:* Müşteri sipariş iptali (rezervasyon serbest, her aşamada kurallı geri alma); aynı anda iki siparişe aynı cihaz (kilitle engellenir); pazaryeri siparişi geldiğinde satılabilir stok yok (**oversell** işlemi: siparişi "stok yok" olarak işaretle, pazaryerinde iptal akışını başlat); eksik/hasarlı koli; kargo firması entegrasyon hatası (manuel takip no girişi); koliden cihaz çıkarma; bölünmüş sevkiyat; rezervasyon zaman aşımı (sipariş gecikmesi); aynı siparişte çoklu cihaz ve çoklu koli; kargo kabul sonrası iptal → iade akışı.
- Kargo entegrasyonu için adaptör arayüzü (Yurtiçi, Aras, MNG, PTT, Sürat…): hangi firmalarla çalışıldığı §13'te soruludur.

**Kanal 2 (POS, çevrimdışı):**
- PWA + Service Worker + IndexedDB. Kasa, açılışta merkezden "satılabilir cihaz önbelleği" alır.
- Çevrimdışı satış: cihaz yerel olarak "satıldı" işaretlenir, fiş numarası kasa-önekli aralıktan üretilir (çakışma önlemi).
- Senkronizasyonda **çakışma çözümü:** Aynı cihaz merkezde zaten rezerve/satılmışsa kasa satışı "çakışma" olarak yönetici ekranına düşer (varsayılan olarak mağaza satışı önceliklidir, çünkü ürün fiziksel olarak müşteride). Pazaryeri tarafı iptal/telafi akışına girer.
- Mağaza satışı için **ayrı rezerve raf/mağaza stoğu** önerilir (örn. "Mağaza Rafı" lokasyonu), pazaryeri stokları ayrılarak çakışma azaltılır.
- Kasa kapanışı (Z raporu), iade/değişim, kısmi ödeme, nakit/kart.
- **Fiş/fatura:** Yasal mali cihaz (ÖKC/yazarkasa) entegrasyonu ilk fazda kapsam dışıdır. Planlanan: kasa yazılımı ile ÖKC/mali fiş yükümlülüğünün nasıl sağlanacağı muhasebe/mali müşavirle teyit edilmeli (bkz. §13).

### Aşama 8 — İade
- İade yalnızca ERP seri üzerinden açılır, **yeni seri yok**. Zorunlu giriş: `İade/Karantina` lokasyonu → otomatik QC → yeniden derece / servis / hurda.
- Pazaryeri iade bildirimleri (Trendyol/Hepsiburada vb. iade talepleri) API'den çekilir ve ilgili cihaza eşlenir.
- *Uç durumlar:* Müşteri **başka cihaz** gönderirse (seri uyuşmazlığı, üretici seri/IMEI kıyas alarmı, ayrı "dolandırıcılık şüphesi" bayrağı); eksik aksesuar; iade sebebi sınıflandırması; kısmi iade; kargoda hasar sorumluluğu; iade süresi (pazaryeri kural süreleri); hurda cihazın stoktan çıkışı ve onay.

### Aşama 9 — 360° Zaman Tüneli
- `Unit` etrafında tüm olaylar `AuditLog` + domain olaylarından birleşik zaman çizelgesi olarak üretilir (arama: ERP seri, üretici seri, barkod).
- **Gizlilik:** Alış fiyatı, fatura tutarı ve marj alanları API yanıtından yetkisiz rol için **çıkarılır**. Zaman tüneli olayları rol bazlı filtrelenir. Raporlar, dışa aktarımlar, etiketler ve loglar da bu kurala tabidir (sızıntı kanalları testi).

---

## 4. Pixa Yerine Pazaryeri Yönetim Sistemi

**Hedef:** Tech City, ürünleri bir kez tanımlayıp altı kanala listeleyebilmeli, stok/fiyat/sipariş/iade akışını tek yerden yönetmeli.

### 4.1 Genel tasarım
- **Kanal adaptörü deseni:** `MarketplaceAdapter` arayüzü: `createListing`, `updateListing`, `updatePriceStock`, `fetchOrders`, `acknowledgeOrder`, `shipOrder` (takip no), `fetchReturns`, `fetchCategories/Attributes`, `fetchBrands`, `getBatchStatus`.
- Her kanal için ayrı adaptör, ortak çekirdek: kuyruk, oran sınırlama (rate limit), tekrar deneme (üstel geri çekilme), hata sınıflandırma, devre kesici (circuit breaker).
- **Kanal bazlı ürün yayını:** `Listing` = Varyant × Kanal. Kendi başlık, açıklama, görsel seti, fiyat, kategori ve özellik eşlemesi, durum (Taslak → Hazır → Gönderiliyor → Yayında → Reddedildi → Pasif).
- **Merkezi ürün içeriği + kanal geçersiz kılma:** Ortak başlık/açıklama/görseller; kanal özelinde farklılaşma (karakter limiti, yasaklı ifade, görsel boyutu).
- **Kategori ve özellik eşleme:** Her pazaryerinin kategori ağacı ve zorunlu özellikleri çekilir; eşleme sihirbazı + eksik zorunlu alan raporu.
- **Toplu işlemler:** Çoklu seçimle yayınla/durdur/fiyat değiştir; Excel ile toplu yükleme, önizleme ve hata raporu.

### 4.2 Stok modeli (kritik)
- Pazaryerine bildirilen miktar = `satılabilir cihaz sayısı` (§6) − `kanal tamponu (güvenlik stoğu)` − diğer kanallara ayrılan pay.
- Kalite derecesine göre **ayrı ilan** (örn. A-grade yeni, Outlet ayrı ilan). Seri takipli, derece farklı cihazlar tek varyantta karışmaz. Her ilan kendi stok havuzundan beslenir.
- **Kanal paylaşım stratejisi** (ayarlanabilir): tüm kanallar ortak havuz, kanala sabit kota veya öncelik sırası.
- Stok güncellemeleri olay tetiklemeli (rezerve/iptal/QC/putaway) + periyodik **mutabakat (reconciliation)** işi ile pazaryeri değerleriyle kıyaslanır, sapmalar düzeltilir.
- Fiyat güncellemelerinde alt/üst sınır korumaları, ani büyük değişimde onay isteme.

### 4.3 Sipariş akışı
Pazaryeri siparişi (webhook varsa webhook, yoksa polling) → `SalesOrder` (idempotent: kanal+sipariş no benzersiz) → otomatik cihaz rezervasyonu → toplama/paketleme/sevkiyat (Aşama 7) → takip numarası ve kargo firmasını pazaryerine bildirme → teslim/iade durumları.
- **Çift sipariş / tekrarlayan webhook:** idempotency.
- **Pazaryeri iptal talepleri** sevkiyat öncesi/sonrası ayrı akışlar.
- Pazaryeri komisyon/kargo kesintileri gelirse yalnızca finans yetkisine görünür.
- Pazaryeri sipariş durum eşleşmesi, kanala özgü kural tablosu ile (hangi durumda iptal edilebilir vb.).

### 4.4 Kanal bazlı notlar (doğrulanacak)
| Kanal | Durum | Not |
|---|---|---|
| Hepsiburada | API hazır | Listing/stok/fiyat/sipariş entegrasyonu ilk dalga |
| idefix | API hazır | İlk dalga |
| PTTAVM | API hazır | İlk dalga |
| Trendyol | Hesap/başvuru gerekli | Olgun API, ikinci dalga |
| N11 | Hesap/başvuru gerekli | İkinci dalga |
| Amazon TR | SP-API başvurusu gerekli | En karmaşık, son dalga (OAuth/LWA, rol onayları, ürün tipi şemaları) |

> [!WARNING]
> Pazaryeri API özellikleri, limitler ve zorunlu alanlar zamanla değişir. Her entegrasyondan önce güncel resmi dokümantasyon okunacak ve **sandbox/test ortamı** varsa önce orada doğrulanacak. Bu plandaki kanal ayrıntıları kesin API sözleşmesi değildir.

### 4.5 Pazaryeri uç durumları
- Ürün reddi / kategori uyumsuzluğu / yasaklı marka onayı → "Reddedilenler" kuyruğu, neden ve düzeltme önerisi.
- API kesintisi → kuyrukta bekleyen işlemler, yeniden deneme, panelde kanal sağlık göstergesi.
- Rate limit aşımı → kanal bazlı token bucket.
- Token/anahtar süresi dolması → uyarı ve yenileme akışı, anahtarlar şifreli saklanır (AES-GCM, `.env` değil secret store/şifreli kolon).
- Pazaryerinde manuel yapılmış değişiklikler (kopukluk) → mutabakatta "drift" olarak işaretlenir.
- İlan ve ERP ürün eşleşmesi kaybolursa → "Eşlenmemiş ilanlar" ekranı.
- Aynı barkodun farklı pazaryeri ürün ID'leri ile eşlenmesi, katalog çakışmaları.
- Stok sıfıra düşünce ilanı otomatik pasifleştirme/yeniden etkinleştirme (ayarlanabilir).
- Çoklu satıcı hesabı (aynı kanal 2 mağaza) için `ChannelAccount` soyutlaması.
- Pixa'dan geçiş: **gölge mod** (paralel çalışma) → ürün/ilan eşleştirmesi içe aktarma → kanal bazlı kesme. Çift güncellemeyi önlemek için kanal başına tek "yetkili sistem" kuralı.

---

## 5. Roller ve Yetki Matrisi (özet)

| Rol | Kapsam |
|---|---|
| Yönetici | Tüm sistem, kullanıcı/rol yönetimi |
| Finans/Ticari | Alış fiyatı, fatura, marj, fiyatlandırma onayı |
| Satın Alma | Talep, sipariş, tedarikçi |
| Depo / Mal Kabul | Kabul, etiket, putaway, sayım |
| Kalite Kontrol | QC oturumları |
| Teknik Servis | İş emirleri, parça kullanımı |
| Satış/Pazaryeri | İlan, fiyat (maliyet görmeden), sipariş |
| Paketleme/Sevkiyat | Toplama, paketleme, kargo |
| Mağaza Kasiyeri | POS |
| Denetçi (salt okunur) | Raporlar ve denetim izi |

- RBAC + izin bazlı (permission) yapı, kullanıcıya birden fazla rol, **alan düzeyinde** maliyet gizliliği.
- Görev ayrılığı: talep eden ≠ onaylayan; sipariş onaylayan ≠ mal kabul eden (ayarlanabilir).
- Kimlik doğrulama: Argon2 parola, kısa ömürlü JWT + yenileme belirteci, oturum iptali, yönetici için 2FA (TOTP), hesap kilitleme.
- Depo terminallerinde hızlı giriş için kart/PIN opsiyonu (sonraki faz).

---

## 6. UI/UX Tasarım İlkeleri

**Hedef his:** Sakin, net, profesyonel; "AI ürünü" estetiğinden uzak.

- **Kaçınılacaklar:** mor/mavi gradyanlar, parıltı efektleri, ✨ ikonları, aşırı yuvarlak "cam" kartlar, yapay zeka dili ("akıllı asistan" vb.), gereksiz animasyon.
- **Renk:** Sıcak nötr zemin (`#F7F6F3` civarı), koyu gri metin (`#1F2328`), tek vurgu rengi (ör. koyu petrol/ yeşilimsi mavi `#1F5F6B`), durum renkleri yumuşatılmış (yeşil/amber/kırmızı), WCAG AA kontrast. Koyu tema opsiyonel.
- **Tipografi:** Inter veya IBM Plex Sans, tablo sayıları için tabular-nums, 14–15px taban.
- **Yoğunluk:** Veri ağırlıklı ekranlarda sıkı ama nefes alan tablolar; filtre/sıralama/sütun gizleme, kaydedilmiş görünümler.
- **Depo ekranları (terminal/dokunmatik):** Büyük yazı, tek amaçlı akış, **tek odak alanı**; okutulunca otomatik ilerleme, başarı/hata için **sesli ve renkli geri bildirim** (yeşil/kırmızı tam ekran flaş), net hata cümleleri ("Bu raf yanlış: A-03 bekleniyordu").
- **Klavye öncelikli:** Barkod okuyucu klavye gibi çalışır; odak yönetimi, kısayollar.
- **Türkçe öncelikli** metinler, sade dil, tarih/para biçimi `tr-TR`. i18n altyapısı hazır.
- **Zaman tüneli:** Dikey, olay türüne göre simge ve kısa özet, genişletilebilir ayrıntı.
- **Erişilebilirlik:** Klavye gezinmesi, odak halkaları, renk dışı ek durum göstergesi (ikon/metin).
- Tasarım sistemi (token'lar, bileşen kitaplığı) ilk fazda oluşturulur; Storybook ile belgelenir.

---

## 7. Güvenlik ve Uyumluluk

- TLS (şirket içi CA veya Let's Encrypt/dahili alan adı), HSTS, güvenlik başlıkları, CORS kısıtı, rate limit.
- OWASP Top 10: girdi doğrulama (class-validator/Zod), parametreli sorgu, XSS/CSRF koruması.
- Sırlar (pazaryeri anahtarları): şifreli saklama, rotasyon, loglarda maskeleme.
- **KVKK:** Müşteri kişisel verisi (ad, adres, telefon) için erişim logu, saklama süresi, anonimleştirme, rol bazlı gizleme. Pazaryeri kaynaklı verinin kullanım sınırları.
- Denetim izi silinemez (append-only, kısmi hash zinciri opsiyonu).
- Yedekleme: PostgreSQL WAL arşivleme + günlük tam yedek, MinIO yedeği, **harici/ayrı diske veya ağ paylaşımına** kopya, şifreli, **aylık geri yükleme tatbikatı**.

---

## 8. Raporlama

Stok durumu (lokasyon × durum × derece), bekleme/karantina yaşlandırma, QC süreleri ve personel verimi, servis dönüş süresi, ilan sağlığı, kanal bazlı satış, iade nedenleri/oranları, cihaz tarihçesi, sayım farkları. Finans raporları (maliyet/marj) yalnızca yetkiliye. Dışa aktarım: CSV/XLSX, muhasebe için "dışa aktarım noktaları" (satış, iade, alım hareketleri).

---

## 9. Test ve Kalite Stratejisi

- **Birim testler:** durum makineleri, satılabilirlik kuralı, yetkiler.
- **Entegrasyon testleri:** gerçek PostgreSQL (Testcontainers), eşzamanlılık yarışı senaryoları (iki kişi aynı cihazı üstlenir/rezerve eder).
- **E2E:** Playwright ile 9 aşamanın tamamı "altın yol" + istisna senaryoları.
- **Pazaryeri adaptörleri:** kayıtlı yanıtlarla sözleşme testleri + sandbox testleri.
- **POS çevrimdışı:** ağ kopması/sıralama/çakışma testleri.
- **Güvenlik testi:** yetkisiz alış fiyatı sızıntısı (API, export, log, etiket) otomatik testi.
- **Veri bütünlüğü:** invariant sorguları (örn. "SOLD cihazın raf lokasyonu yok", "aynı anda 2 açık QC yok") periyodik çalışır.
- CI: lint, tip denetimi, test, migrasyon dry-run.

---

## 10. Dağıtım (On-Premise)

- Docker Compose: `nginx`, `api`, `worker`, `web`, `postgres`, `redis`, `minio`, `prometheus + grafana` (izleme), `loki` (opsiyonel log).
- Ortamlar: `dev` (yerel), `staging` (aynı sunucuda ayrı compose proje veya ayrı makine), `production`.
- Sürüm yönetimi: Git, semantik sürümleme, migrasyonlar Prisma ile, geri alma planı (rollback) ve veritabanı yedeği ile **dağıtım öncesi anlık yedek**.
- Etiket yazıcıları ve barkod okuyucular için ağ ve cihaz gereksinim listesi (§13).
- Sağlık kontrolleri, otomatik yeniden başlatma, disk/CPU/RAM alarmları, log rotasyonu.
- Çevrimdışı/kesinti: Sunucu elektrik kesintisi için UPS önerisi, açılışta otomatik servis başlatma.
- Önerilen minimum donanım (başlangıç; kullanım hacmine göre revize edilir): 8 çekirdek, 32 GB RAM, NVMe SSD (RAID 1), ayrı yedek diski, UPS.

---

## 11. Fazlı Yol Haritası

| Faz | İçerik | Çıktı |
|---|---|---|
| **0 Hazırlık** | Gereksinim netleştirme, sunucu/ağ bilgisi, pazaryeri hesap başvuruları, tasarım sistemi, repo ve CI, veri modeli onayı | Onaylı mimari ve tasarım |
| **1 Temel** | Kimlik/yetki, denetim izi, katalog (Aşama 1), lokasyonlar, etiket altyapısı | Ürün kartı yönetimi |
| **2 Giriş** | Satın alma, toplu alım partisi, mal kabul, ERP seri, etiket basımı, staging (Aşama 2–3) | Depoya giriş canlı |
| **3 Kalite & Servis** | QC, iç servis, eksik parça, dış servis (Aşama 4–5) | Satışa uygun cihaz üretimi |
| **4 Satış hazırlığı** | Putaway, fiyat, satılabilirlik (Aşama 6) | Satılabilir stok |
| **5 Lojistik** | Sipariş, rezervasyon, toplama, paketleme, kargo (Aşama 7 Kanal 1), iade (Aşama 8), 360° tarihçe (Aşama 9) | Uçtan uca döngü |
| **6 Pazaryeri-A** | Adaptör çekirdeği + Hepsiburada, idefix, PTTAVM, Pixa gölge mod | İlk kanallarda Pixa'sız çalışma |
| **7 Pazaryeri-B** | Trendyol, N11, Amazon TR | Tüm 6 kanal |
| **8 POS** | PWA kasa, çevrimdışı senkron | Mağaza satışı |
| **9 Sertleştirme** | Performans, güvenlik testi, yedek tatbikatı, eğitim, Pixa'dan kesin geçiş, dışa aktarım noktaları | Üretime tam geçiş |

> [!NOTE]
> Kesin takvim, ekip büyüklüğü ve donanım bilgisi gelince belirlenir. Faz 1–5 çekirdek ERP'dir; pazaryeri fazları, hesap/API onaylarının ne kadar hızlı geleceğine bağlıdır. Bu yüzden başvurular **Faz 0'da hemen** başlatılmalıdır.

---

## 12. Sunucu Hakkında (ilk iş günü için kontrol listesi)

Sunucu bilginiz olmadığı için varsayılan olarak **Linux (Ubuntu LTS) + Docker Compose** önerdim. BT ekibinize şunları sormanız yeterli:
1. Mevcut bir fiziksel/sanal sunucu var mı? (CPU, RAM, disk, işletim sistemi)
2. Sanallaştırma kullanılıyor mu? (VMware, Hyper-V, Proxmox)
3. Dışarıdan erişim (pazaryeri webhook'ları için) mümkün mü? Statik IP / port yönlendirme / ters proxy var mı? Yoksa polling ile devam ederiz.
4. Mevcut yedekleme çözümü ve UPS var mı?
5. Ağ: depoda Wi-Fi kapsaması, VLAN, etiket yazıcısı ağ erişimi.
6. Güvenlik duvarı politikası: dış API'lere (pazaryeri) çıkış izni.
7. Şirket alan adı / iç DNS / sertifika yönetimi.

---

## 13. Açık Sorular (Faz 0'da cevaplanmalı)

1. **Etiket yazıcısı** modeli (Zebra, TSC, Brother vb.) ve ağ/USB bağlantısı? 50×30 mm ısıl etiket.
2. **El terminali/okuyucu:** USB barkod okuyucu mu, Android el terminali mi?
3. **Kargo firmaları:** Hangileriyle çalışıyorsunuz? Pazaryeri anlaşmalı kargo mu, kendi anlaşmanız mı?
4. **Fatura/fiş:** Faturalar şu an hangi sistemle kesiliyor? Mağaza kasasında yasal yazarkasa gerekliliği nasıl karşılanacak?
5. **Pixa:** Hangi verileri dışa aktarabiliyorsunuz (ürün, eşleştirme, açık sipariş)? Kullanım sözleşmesi ne zaman bitiyor?
6. **Ölçek:** Günlük sipariş, toplam ürün/varyant sayısı, kaç depo/mağaza, eşzamanlı kullanıcı?
7. **Lokasyon yapısı:** Depo/koridor/raf/göz adlandırma standardı var mı?
8. **Kalite derecelendirme kriterleri** (A–E, D1–D3, E1–E3 tanımları) yazılı dokümana sahip mi?
9. **Çoklu para birimi** (tedarikçi USD/EUR?) gerekir mi?
10. **Amazon TR, N11, Trendyol** için satıcı hesabı ve API başvurusu durumu?

---

## 14. Sonraki Adım

Onayınızla birlikte **Faz 0 + Faz 1**'e başlarım:
1. Monorepo iskeleti (`apps/api`, `apps/web`, `packages/shared`), Docker Compose geliştirme ortamı, CI.
2. Prisma şeması (çekirdek varlıklar, ERP seri sequence'i, değiştirilemezlik trigger'ları).
3. Kimlik/yetki, denetim izi, tasarım sistemi ve katalog modülü (Aşama 1).
