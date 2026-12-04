# KK Performans Analizi — Denetim Raporu ve Metrik Sözlüğü

**İlgili plan:** `ERP_Kalite_Kontrol_Performans_Analiz_Plani.md` (Aşama 1 ve Aşama 2 çıktısı)\
**Tarih:** 04.12.2026

---

## 1. Aşama 1 — Mevcut hesaplamanın denetimi

| Konu | Bulgu |
|---|---|
| Süre kaynağı | `QcInspection.durationSeconds = completedAt − startedAt` (takvim süresi). `startedAt`, personelin ERP seriyi okuttuğu an (`scanForQc`). |
| Bekleme / mola | Hiç ayrıştırılmıyor. Mola, mesai dışı ve gece süreleri aktif süreye ekleniyor. |
| Ortalama–medyan farkı | Yerel veride 14 tamamlanmış muayene var. 13'ü 2 sn–7 dk arası; **tek kayıt** 02.12 18:14 → 03.12 12:53 (18,6 sa, gece personelde kalmış test kaydı). Bu kayıt ortalamayı 28 sn medyandan **1 sa 21 dk**'ya çıkarıyor. Hesaplama hatası değil; süre tanımı hatası. |
| Gün sonu iade | Depocu iade fişini onaylayınca açık muayene kaydı **siliniyor** → o gün yapılan çalışma süresi kayboluyor. |
| Kategori | Muayene anındaki kategori saklanmıyor; ürünün güncel kategorisi kullanılıyor. |
| Hedef süre | `Category.qcTargetMinutes` tek değer; geçmişi yok, değişiklik geçmiş raporları geriye dönük değiştiriyor (audit log var). |
| İade sorumluluğu | `StockMovement.note` içine `[QC_OVERSIGHT]` etiketi + metin regex'i ile tahmin. Doğrulama adımı yok. |
| Filtreler | Personel filtresi aktif cihazlarda ve tamamlananlarda uygulanıyor; iade analizi hiçbir filtreye bağlı değil. |
| Örneklem | Hiçbir tabloda yeterlilik etiketi yok. |

---

## 2. Aşama 2 — Onaylanan kurallar (Mert, 04.12.2026)

### 2.1. Mesai ve mola takvimi
- Tüm KK personeli için **ortak vardiya**, KK yöneticisi panelden değiştirir. Her değişiklik yeni bir **sürüm** olarak kaydedilir (`effectiveFrom`); geçmiş günler kendi tarihindeki sürümle hesaplanır.
- Saat dilimi: Europe/Istanbul (UTC+3, sabit).
- Varsayılan:

| Gün | Mesai | Molalar |
|---|---|---|
| Pzt–Cuma | 09:00 – 18:05 | 11:00–11:10 çay · 12:30–13:00 öğle · 15:00–15:10 çay · 16:45–16:55 çay |
| Cumartesi | 09:00 – 14:00 | 10:30–10:40 çay · 12:30–12:40 çay |
| Pazar | — | — |

> Mesai başlangıç saati belirtilmediği için **09:00 varsayıldı**; panelden düzeltilmelidir.

### 2.2. Süre tanımları
- **Aktif işlem süresi:** Muayenenin açık olduğu (okutma → tamamlama) süre.
  - Mesai içi kısım aktif sayılır.
  - Mola sırasında veya mesai sonrasında (fazla mesai) geçen kısım da aktif sayılır, ancak **ayrı gösterilir** ("molada çalışma", "mesai dışı çalışma").
  - Ürün gece personelde kalmışsa (başlangıç ve bitiş farklı günlerde) yalnızca **mesai içi** kısımlar sayılır; mola/mesai dışı kısımlar sayılmaz ve kayıt veri kalitesi ihlali olarak işaretlenir.
  - Personel aynı anda birden fazla ürünü açık tutuyorsa çakışan süre bu ürünler arasında **eşit bölünür** (personelin toplam aktif süresi şişmez). Gece kalan (önceki günden açık) ürün, o gün açılan ürünlerle süre paylaşmaz.
  - Açık ürünlerde gecikme uyarısı da takvim süresine göre değil, aktif süreye göre hesaplanır; gece kalan ürün her zaman "Gecikti" sayılır.
- **Toplam çevrim süresi:** KK giriş fişinin onaylanması (personele teslim) → muayene tamamlanması, takvim süresi. Bilgi amaçlıdır.
- **Boşta kalma süresi:** Personelin o gün mesai içinde (molalar hariç) **elinde açık muayene olmadan** geçirdiği süre. Üçe ayrılır:
  - *Gün başı:* Mesai başlangıcı → ilk okutma.
  - *Ürünler arası:* Bir muayenenin bitişi → sonrakinin başlangıcı (aradaki mola düşülür).
  - *Gün sonu:* Son tamamlama → paydos.
  - Yalnızca personelin en az bir muayene hareketi olan günler hesaplanır (izin/yok günleri boşta sayılmaz). Bugün için hesaplama "şu an"a kadar yapılır.
  - Boşta kalma kişi bazlı bir ölçüdür; **kategori filtresinden etkilenmez**.
- Gün sonu iade edilen (tamamlanmadan depoya geri verilen) muayeneler artık silinmez; iade fişinin oluşturulduğu anda `cancelledAt` ile kapatılır. Çalışma süresi zaman çizelgesine yazılır, tamamlanan ürün istatistiklerine girmez.

### 2.3. İstatistikler
- Ortalama = geçerli ürünlerin aktif süreleri toplamı / ürün sayısı (ürün ağırlıklı; personel ortalamalarının ortalaması alınmaz).
- Her kırılımda: adet, ortalama, medyan, P75, min, maks.
- **Örneklem:** `< 5` → "Yetersiz veri", `5–19` → "Ön değerlendirme", `≥ 20` → "Güvenilir".
- Personel süre farkı (%) = (personel ort. − kategori referansı) / kategori referansı × 100. Referans: o kategorinin o dönemdeki tüm personel ortalaması. Kategori örneklemi yetersizse fark gösterilir ama "kesin değil" işaretlenir.

### 2.4. Hedef süre
- Hedef **aktif işlem süresine** uygulanır.
- Hedef değişiklikleri `QcCategoryTargetHistory` tablosunda kullanıcı ve zaman ile tutulur. Tamamlanmış her muayene, **tamamlandığı andaki** hedefe göre değerlendirilir. Alt kategori hedefi yoksa en yakın üst kategorinin hedefi kullanılır.

### 2.5. Tekrar işlem ve sorumluluk
- Yeni `QcRework` kaydı: kaynak (pazaryeri iadesi, derece düzeltmesi, manuel), neden kodu, sorumluluk sınıfı, aday sorumlu personel, doğrulama durumu.
- **Personel kaynaklı hata** yalnızca `sorumluluk = Personel` **ve** KK yöneticisi tarafından **doğrulanmış** kayıtlardan hesaplanır.
- Derece düzeltmesi (derece değişmişse) otomatik "Hatalı derece" tekrar işlem kaydı açar (sorumluluk: belirsiz, doğrulama bekliyor).
- Oranlar (dönemde tamamlanan muayeneler üzerinden):
  - Tekrar işlem oranı = tekrar işleme konu olan muayene / tamamlanan muayene
  - İlk kontrolde başarı = 1 − tekrar işlem oranı
  - Personel kaynaklı hata oranı = doğrulanmış personel hatası / tamamlanan muayene
- Sistemde hiç tekrar işlem kaydı yoksa oranlar **"Veri yok"** gösterilir, %0 varsayılmaz.

### 2.6. Veri kalitesi uyarıları
- Gece personelde kalan ürün (gün sonu iade edilmedi) — personele yazılır.
- 30 sn altı muayene ("çok kısa — doğrulanmalı").
- Eksik zaman damgası / negatif süre.
- Kayıtlar otomatik silinmez veya düzeltilmez; yalnızca işaretlenir.

---

## 3. KK Masaüstü — "Performansım" (kişisel ekran) kuralları

Onay: Mert, 04.12.2026. Plan: `ki_isel_performans_ve_grafik_sistemi_geli_tirme_plan.md`.

- Uç: `GET /api/qc/my-performance?days=7|30|90|0`. Personel kimliği **yalnızca oturumdan** alınır; istemciden personel kimliği kabul edilmez. Başka bir dönem değeri gelirse 30 gün kullanılır. Özel tarih aralığı bilerek yok (dar aralıkla dolaylı kimlik tespitini önlemek için).
- Süre tanımları ERP paneliyle **aynı motordan** gelir (aktif işlem süresi, mesai/mola kuralları, gece kalan ürün).
- **Diğer personeller ortalaması:** Oturum sahibi hariç tutulur, ürün ağırlıklıdır. Yalnızca kategoride **en az 3 farklı diğer personel ve en az 10 ürün** varsa gösterilir; aksi hâlde "Karşılaştırma için yeterli veri yok". Yanıtta başka personelin adı, kimliği veya bireysel süresi bulunmaz.
- Sıralama tarafsızdır (personelin o kategoride tamamladığı ürün sayısı). Liderlik tablosu yoktur.
- Kısa süre "daha kısa" (nötr), uzun süre "daha uzun" (uyarı tonu, suçlayıcı değil) olarak yazılır; kalite sonucuyla karıştırılmaz.
- Kalite: Tekrar işlem kaydı yoksa "Veri mevcut değil".
- Boşta kalma / mesai analizi masaüstünde **gösterilmez** (yöneticiye özel).
- Panel her sekmenin üstünde sürekli görünür. Kapatılınca tek satırlık özet kalır (tercih cihazda hatırlanır). İçerik: özet değerler, en çok çalışılan 3 kategoride ben / diğerleri karşılaştırması, son 12 haftanın haftalık ortalama aktif süresi (ürün olmayan haftada sıfır çizilmez).
- Gün sonu kuralı: Önceki günden elinde ürün kalan personele kırmızı uyarı; paydosa 30 dk kala elinde açık ürün varsa hatırlatma gösterilir.
