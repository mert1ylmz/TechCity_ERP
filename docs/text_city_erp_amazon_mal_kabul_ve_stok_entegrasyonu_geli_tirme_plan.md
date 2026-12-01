# Tech City ERP: Amazon Mal Kabul, Package ID & LPN Takibi, Fatura Mutabakatı ve Maliyet Kontrolü Planı (v2.1)

**Kapsam:** Amazon'dan gelen kargoların `Package ID` (koli) ve `LPN` (tekil ürün) bazlı iç kabulü, sorun takibi, ertesi gün gelen Amazon Excel'i / irsaliye belgesi ve faturanın fiziksel kabul ile karşılaştırılması, fiyat farkı denetimi.

**Bu sürümün dayanağı:** v2 planı + iş sahibinin son kararları (ürün bazlı LPN, koli bazlı Package ID, faturasız fazla ürün maliyeti = 0 TL). Mevcut ERP akışları (Belge 1 → Belge 2 → doğrudan iç kabul) korunur; plan sıfırdan sistem kurmaz, mevcut yapıyı genişletir.

---

## 1. Ana İş Kuralı (Her Şeyin Temeli)

> **Teslim alınmayan malın parası ödenmez. Faturadaki her kalem, depoda ERP seri numarası üretilmiş fiziksel ürünle eşleşmek zorundadır.**

Örnek: 5 koli bekleniyor, 5 koli geliyor, faturada 6 koli yazıyor.
- 6. kolinin (`Package ID`) ürünleri için depoda hiçbir seri / stok kaydı oluşmaz.
- Faturanın bu kısmı **ödemeye kapalı** işaretlenir, tutarı "itiraz edilen tutar" olarak ayrıca hesaplanır.
- Sistem otomatik **İtiraz Dosyası** açar: *"Faturada X adet var, fiziksel kabul edilen Y adet, fark Z adet = N TL"*.
- Ödeme ancak Amazon'dan iade/düzeltme faturası gelince veya sistem yöneticisi gerekçeli onay verince açılır.

---

## 2. Karar Kaydı (İş Sahibi ile Netleşenler)

| # | Konu | Karar |
|---|---|---|
| 1 | Amazon'dan alımın teknik yolu | Sistemi ilgilendirmiyor. Sistem yalnızca belge (Excel/irsaliye/fatura) ve fiziksel kabul ile çalışır. |
| 2 | Akış | Satın almaya belge gelir → ürün kartları kontrol edilir, yoksa açılır → belge **Belge 2 (sipariş)** olarak yüklenir → Amazon olduğu için **dış kabul yok, doğrudan iç kabul**. |
| 3 | İrsaliye & Koli Kimliği (`Package ID`) | İrsaliye belgesinde **ürün adeti, ürün adı, irsaliye numarası, `Package ID` ve `Package ID Barkodu`** gelir. İrsaliyesi eksik olan kolinin/ürünün tam gelip gelmediği `Package ID Barkodu` ve ürün adı/adet eşleştirmesiyle bulunur. |
| 4 | Ürün Bazlı `LPN` Akışı | `LPN` barkodu kolide değil **tekil ürünün üzerinde** (EAN barkodunun üzerine yapışık) yer alır. LPN sökülmeden altındaki EAN okutulamaz. Bu yüzden önce **LPN barkodu**, ardından altındaki **EAN barkodu** okutulup **ERP seri** basılır ve `ERP Seri ↔ LPN` eşleştirilir. |
| 5 | Hasarlı / eksik / boş kutu | Amazon ile iletişimde ilgili ürünün/kutunun **LPN kodu** (ve kolide **Package ID**) kullanılır; LPN ile sorun kaydı açılır. |
| 6 | Ertesi gün gelen Excel | Sütunları şimdilik bilinmiyor; ürüne ait EAN, SKU vb. tüm detaylar var. → **Esnek sütun eşleme** ile okunacak, ilk gerçek dosya ile netleşecek. |
| 7 | Fiyat farkı toleransı | Başlangıç **%1** (en fazla %2). Ayarlanabilir. Örn. 100 TL siparişe 110 TL fatura = %10 → **tolere edilemez**. |
| 8 | Fiyat farkı onayı | Tolere edilsin ya da edilmesin, **onayı sistem yöneticisi verir**. |
| 9 | Faturasız fazla ürün | Kabul edilir (bedava gönderilmiş), seri üretilir, **"faturasız fazla"** işaretlenir ve şirket için maliyeti **`0 TL`** olarak kaydedilir. |
| 10 | Faturalı fazla ürün (3000 → 3100 gibi) | **Sistem yöneticisi onaylarsa** alınır. Onaylanmazsa alınmaz / itiraz. |
| 11 | Maliyet görünürlüğü | Beklenen birim maliyet (örn. 1.000 TL) ile fatura birim maliyeti (örn. 1.500 TL) **yan yana, fark TL ve % olarak** görünür. |
| 12 | Karantinadaki ürünler | İç kabul yapıldığı için ürün şirkete girmiştir → **ERP seri hemen basılır.** |

---

## 3. Süreç Akışı (Uçtan Uca)

```mermaid
flowchart TD
    A["Belge 1 Yükle (Kart Kontrolü / Eksik Kart Açılışı)"] --> B["Belge 2 Sipariş Yükle (PO: Adet + Beklenen Maliyet)"]
    B --> C["Amazon Kanalı -> Doğrudan İç Kabul Seferi (Dış Kabul Yok)"]
    C --> D["Koli Teslimi: Koli Üzerindeki Package ID Barkodunu Okut (Varsa İrsaliye No İle)"]
    D --> E["Tekil Ürün Kabulü: 1) Ürün Üzerindeki LPN Barkodunu Okut"]
    E --> F{"Ürün / Kutu Durumu?"}
    F -- "Normal Ürün" --> G["LPN Etiketini Kaldır -> Altındaki EAN Barkodunu Okut"]
    G --> H["ERP Seri Numarası Basılır & ERP Seri <-> LPN Eşleştirilir"]
    F -- "Hasarlı / Eksik / Boş / Yanlış" --> I["LPN (+ Package ID) İle Sorun Kaydı Aç + Fotoğraf/Açıklama"]
    I --> J["Amazon'a İletilecek LPN Sorun Raporu"]
    H --> K["Ertesi Gün: İrsaliye (Package ID, Adet, Ürün Adı) + Amazon Excel + Fatura"]
    I --> K
    K --> L["Mutabakat Motoru (PO <-> Package ID/Fiziksel Kabul <-> Fatura)"]

    L --> M{"Adet & Package ID Kontrolü"}
    M -- "Faturalı = Kabul" --> N["Adet Uyumlu"]
    M -- "İrsaliyesi Eksik Koli / Ürün" --> O["Package ID Barkodu + Ürün Adı/Adet İle Tamlık Eşleştirmesi"]
    M -- "Faturalı > Kabul (6. Koli)" --> P["Fark Tutara Ödeme Blokajı + İtiraz Dosyası (Stok Artmaz)"]
    M -- "Kabul > Faturalı (Faturasız Fazla)" --> Q["Bedava Kabul (Seri Var, Maliyet: 0 TL, Ödeme Etkisi Yok)"]
    M -- "Siparişten Fazla & Faturalı (3000 -> 3100)" --> R{"Sistem Yöneticisi Onayı"}
    R -- "Onay" --> S["PO Adedi Güncellenir & Ödemeye Alınır"]
    R -- "Red" --> P

    L --> T{"Fiyat Kontrolü (Beklenen vs Fatura)"}
    T -- "Fark <= %1-%2 Tolerans" --> U["Tolerans İçi Etiketi -> Sistem Yöneticisi Onayı"]
    T -- "Fark > Tolerans (Örn. 1000 -> 1500 TL)" --> V["Kritik Sapma: Ödeme Blokajı + İstisna Gelen Kutusu"]
    V -- "Yönetici Onaylar" --> W["Gerekçeli Onay + Maliyet Güncelleme"]
    V -- "Yönetici Reddeder" --> X["Fiyat Farkı İtirazı / İade Faturası Talebi"]
```

---

## 4. İç Kabulde `Package ID` ve Ürün Bazlı `LPN` Akışı

### 4.1 İki Katmanlı Etiket Yapısı
1. **Koli Katmanı (`Package ID` / `Package ID Barkodu`):** Kargo kolisinin üzerinde bulunur. İrsaliye belgesindeki `irsaliye no`, `Package ID`, `Package ID Barkodu`, `ürün adı` ve `adet` bilgileriyle eşleşir.
2. **Ürün Katmanı (`LPN` → `EAN` → `ERP Seri`):** Amazon, her tekil ürünün üzerindeki **EAN barkodunun üzerine** ayrı bir **LPN etiketi** yapıştırır. LPN etiketi sökülmeden/kaldırılmadan altındaki EAN barkodu okutulamaz.

### 4.2 İç Kabul Adımları
1. **(Koli Açılışı):** Personel kolinin üzerindeki **Package ID Barkodu**'nu okutur (irsaliye yoksa "İrsaliyesiz / Geçici Koli" seçer; sistem yine `Package ID` ile koliyi açar).
2. **(1. Okutma — LPN):** Kutudan çıkan ürünün EAN'ı üzerindeki **LPN barkodu** okutulur. Sistem aktif ürün bağlamını `LPN-xxxx` olarak kilitler.
3. **(2. Okutma — EAN):** Personel LPN etiketini kaldırır ve altındaki **EAN barkodunu** okutur.
4. **(Eşleştirme & Seri Basımı):** Sistem anında **10 haneli ERP seri numarası** üretir, etiketi basar ve veritabanında **`ERP Seri ↔ LPN ↔ Package ID`** zincirini kaydeder.
5. Aynı işlem kolideki diğer ürünler için tekrarlanır (`LPN → EAN → ERP Seri`). Ekranda aktif `Package ID`, o kolide okutulan ürün adedi ve beklenen LPN bekleyişi canlı görünür.

### 4.3 Sorunlu Ürün / Kutu Kaydı (Amazon ile Yazışma İçin)
`LPN` okutulduktan sonra ürün hasarlı, eksik, yanlış veya boş kutu ise personel EAN okutmak yerine sorun kaydı açar:

| Sorun türü | Anlamı |
|---|---|
| `HASARLI` | Ürün hasarlı geldi (fotoğraf eklenebilir) |
| `EKSIK_URUN` | Kutudan/paketten eksik parça/ürün çıktı |
| `BOS_KUTU` | LPN okutuldu, ürün kutusu boş çıktı |
| `YANLIS_URUN` | Altından çıkan ürün siparişteki/beklenen üründen farklı |

Her sorun kaydı: `LPN`, `Package ID`, sorun türü, açıklama (zorunlu), fotoğraf, varsa üretilen/ilişkili ERP seri, kaydeden kişi, zaman. **LPN bazlı "Amazon'a İletilecek Sorun Raporu"** tek tıkla dışa aktarılabilir.

### 4.4 Uç Durumlar
- Aynı LPN ikinci kez okutulursa: sistem uyarı verir ("Bu LPN zaten `ERP Seri` ile eşleşmiş") ve mükerrer seri üretimini engeller.
- Ürün üzerinde LPN etiketi hiç yoksa veya yırtıksa: sistem yöneticisi onayıyla "LPN'siz Ürün" olarak EAN okutulup seri basılabilir ve kayıt işaretlenir.
- Boş kutu / hasarlı durumda altından EAN okutulamadığı için seri üretilmez (veya hasarlı karantina serisi opsiyonel açılır), sorun doğrudan `LPN` üzerine işlenir.
- İrsaliyesi eksik gelen kolide `Package ID Barkodu` varsa: ertesi gün yüklenen irsaliye belgesindeki `Package ID`, `ürün adı` ve `adet` ile otomatik eşleştirilip kolinin tam gelip gelmediği doğrulanır.

---

## 5. Mutabakat Kuralları (İrsaliye + Ertesi Gün Excel + Fatura)

### 5.1 İrsaliye (`Package ID`) ve Adet Kontrolü
İrsaliye belgesi (`irsaliye no`, `Package ID`, `Package ID Barkodu`, `ürün adı`, `ürün adeti`) ile fiziksel kabul ve fatura eşleştirilir:

| Durum | Sonuç |
|---|---|
| Faturalı adet = fiziksel kabul adedi | Uyumlu, ödemeye açılabilir |
| İrsaliyesi eksik gelen ürün/koli | `Package ID Barkodu` + `ürün adı` + `adet` eşleştirmesiyle tam gelip gelmediği otomatik doğrulanır |
| Faturalı adet > fiziksel kabul (6. koli) | **Fark kadar tutar ödeme blokajı + İtiraz Dosyası.** Stok artışı yapılmaz. |
| Fiziksel kabul > faturalı adet (faturasız fazla) | Fazla ürünler kabul edilmiş kalır (bedava), "faturasız fazla" etiketi, **maliyeti `0 TL`**. |
| Siparişten fazla gelen ve faturaya da yansıyan (3000 → 3100) | **Sistem yöneticisi onayı** gerekir. Onaylanırsa PO adedi güncellenir; onaylanmazsa itiraz. |

### 5.2 Fiyat Kontrolü
- Hesap: `fark_tl = fatura_birim - beklenen_birim`, `fark_yüzde = fark_tl / beklenen_birim`.
- `fark_yüzde ≤ tolerans (%1, en çok %2)` → "Tolerans İçi" etiketi; **yine de sistem yöneticisi onayı** ile geçer.
- `fark_yüzde > tolerans` → **ödeme blokajı** + "Kritik Maliyet Sapması" uyarısı.
- Yönetici kararları: **Onayla** (gerekçe zorunlu) veya **Reddet ve İtiraz Aç** (fiyat farkı iade/düzeltme faturası talebi).
- Ekranda her kalem için gösterilir: *Beklenen: 1.000 TL · Fatura: 1.500 TL · Fark: +500 TL (+%50) · Etkilenen adet: N · Toplam fark: N TL.*

### 5.3 Eşleşme Güvenliği
- İrsaliye/Excel/fatura kalemleri önce **`Package ID` / `Package ID Barkodu`**, ardından **EAN / SKU** ve **ürün adı** üzerinden eşleştirilir.
- Eşleşemeyen kalem sessizce atlanmaz; "Eşleşmeyen Kalemler" listesinde insan kararı bekler.
- Aynı dosya tekrar yüklenirse çift kayıt oluşmaz (dosya parmak izi ile engellenir).
- Hiçbir mutabakat kararı geri alınamaz şekilde silinmez; her karar kim/ne zaman/neden ile kayıt altında tutulur.

---

## 6. Maliyet Yaklaşımı (Sade Anlatım)

İş sahibinin ihtiyacı: *"Beklediğim maliyet 1.000 TL ise faturadaki 1.500 TL'yi neden kestiklerini görmek istiyorum."*

- **Ürünün stok maliyeti, yönetici onaylamadıkça fatura fiyatına çıkmaz.** Sipariş maliyeti (1.000 TL) korunur; yüksek fatura fiyatı yalnızca uyarı olarak görünür.
- **Faturasız fazla (bedava) ürünlerin maliyeti şirket için `0 TL`'dir.**
- Yönetici fiyat farkını onaylarsa o partinin maliyeti güncellenir, fark kaydı (neden/kim) tutulur.
- Birden fazla alım üzerinden stok maliyetinin hesaplanması için **ağırlıklı ortalama** önerilir (aynı ürünü farklı fiyatlardan veya 0 TL bedava olarak alınca toplam maliyet / toplam adet ile ortalama maliyet bulunur). Bu, muhasebe birimiyle teyit edilecektir.
- Satılmış ürünlerin maliyeti geriye dönük değiştirilmez; sonradan çıkan fark ayrı bir düzeltme kaydı olarak tutulur.

---

## 7. Veri Modeli (Mevcut Yapıya Eklemeler)

Mevcut yapılar korunur ve genişletilir:

| Yeni / değişen | Açıklama |
|---|---|
| `Unit.lpn` (tekil / indekslenen) | Her ERP seri, altındaki ürünün üzerindeki `LPN` koduna birebir bağlanır. |
| `Unit.packageId` | Ürünün içinden çıktığı kolinin `InboundPackage` kaydına bağlanır. |
| `InboundPackage` | `packageId`, `packageBarcode`, `waybillNo`, `batchId`, `tripId`, durum, açılış/kapanış zamanı, okutulan adet. |
| `PackageIssue` | `lpn`, `packageId`, tür (`HASARLI`/`EKSIK_URUN`/`BOS_KUTU`/`YANLIS_URUN`), açıklama, fotoğraflar, ilgili seriler, kaydeden, zaman. |
| `SupplierInvoice` + `SupplierInvoiceItem` | Fatura başlığı ve satırları: EAN/SKU, faturalı adet, fatura birim fiyatı. |
| `AmazonWaybillImport` / `AmazonReportImport` | İrsaliye (`irsaliye no`, `Package ID`, `Package ID Barkodu`, `ürün adı`, `adet`) ve ertesi gün Excel verisi, dosya parmak izi, sütun eşleme. |
| `ReconciliationCase` | Uyuşmazlık dosyası: tür (`EKSIK_TESLIM`, `FIYAT_FARKI`, `FAZLA_FATURALI`, `FAZLA_FATURASIZ`, `ESLESMEYEN_KALEM`), tutar, durum (`AÇIK`/`ONAYLANDI`/`İTİRAZ`/`KAPANDI`), karar veren, gerekçe. |
| Ayar: `priceTolerancePercent` | Varsayılan %1, üst sınır %2. |

Sipariş/PO tarafı mevcut `PurchaseBatch` / `PurchaseBatchItem` üzerinden yürür; beklenen birim maliyet mevcut `expectedUnitPrice` alanından okunur.

---

## 8. Roller ve Yetkiler

| İşlem | Yetkili |
|---|---|
| Package ID + LPN → EAN okutma, ERP seri basma, sorun kaydı açma | İç kabul personeli |
| LPN'siz ürün / başka siparişe ait LPN ile devam | Sistem yöneticisi |
| Fiyat farkı kararı (tolere edilen dahil) | **Sistem yöneticisi** |
| Faturalı fazla ürün kabulü | **Sistem yöneticisi** |
| İtiraz dosyası takibi / Amazon yazışması | Satın alma + sistem yöneticisi |
| İrsaliye / Excel / Fatura yükleme | Satın alma |

---

## 9. Faz Planı

### Faz 1 — `Package ID` + `LPN → EAN → ERP Seri` ile İç Kabul (öncelik)
- Amazon kanalı siparişte doğrudan iç kabul akışının sadeleştirilmesi.
- Koli açılışında `Package ID Barkodu` okutma, ürün okutmada **önce LPN → sonra EAN → ERP Seri basımı** ve `ERP Seri ↔ LPN` bağlantısı.
- Sorun kaydı (hasarlı/eksik/boş/yanlış) ve LPN bazlı Amazon sorun raporu.

### Faz 2 — İrsaliye (`Package ID`), Fatura ve Excel İçeri Aktarma
- İrsaliye belgesinden `irsaliye no`, `Package ID`, `Package ID Barkodu`, `ürün adı`, `adet` okuma ve irsaliyesi eksik ürün/kolinin tamlık eşleştirmesi.
- Esnek sütun eşlemeli Excel okuma + fatura kalemlerinin EAN/SKU ile eşleşmesi.

### Faz 3 — Mutabakat Motoru
- 5/6 koli kuralı: faturalı > kabul → ödeme blokajı + itiraz dosyası.
- Fiyat farkı hesabı, tolerans, yönetici onay ekranı, kalem bazlı fark gösterimi.
- Faturalı fazla ürün onay akışı; faturasız fazla ürün otomatik kabulü (`0 TL` maliyet).

### Faz 4 — İstisna Gelen Kutusu ve Raporlama
- Tek ekranda tüm açık uyuşmazlıklar, yaşlandırma, karar geçmişi.
- Ödemeye hazır / bloke / itirazda olan tutarların özeti.

---

## 10. Mevcut Sistemle Dikkat Edilecek Çakışma

Şu an dış kabul onayında fazla gelen adet sipariş adedi olarak kesinleştiriliyor. **Amazon kanalında bu davranış değişmelidir:** fazla ürün seri alır ve kabul edilir, ancak sipariş adedine/ödemeye **sistem yöneticisi onayı olmadan** yansıtılmaz (Bölüm 5.1).

---

## 11. Test Senaryoları (UAT)

1. **5/6 koli:** 5 koli kabul, faturada 6 koli → 6. kolinin tutarı bloke, itiraz dosyası açık, stok artmamış.
2. **İrsaliyesi eksik koli (`Package ID`):** İrsaliyesiz gelen kolinin `Package ID Barkodu` okutulup ertesi gün irsaliye/Excel yüklenince ürün adı ve adet ile tam geldiğinin otomatik doğrulanması.
3. **LPN → EAN → ERP Seri zinciri:** LPN okutulmadan EAN okutulamıyor; LPN ardından EAN okutulunca ERP seri basılıyor ve `ERP Seri ↔ LPN` bağlanıyor; aynı LPN ikinci kez okutulamıyor.
4. **Boş kutu / hasarlı / yanlış ürün:** LPN okutulduktan sonra sorun kaydı açılıyor, Amazon LPN raporu alınabiliyor.
5. **Fiyat farkı %10:** 100 TL sipariş, 110 TL fatura → tolerans dışı, bloke, yönetici onayı/itiraz.
6. **Fiyat farkı %1 (tolerans içi):** Etiketlenir ama yine yönetici onayı gerekir.
7. **Faturasız fazla ürün:** Seri üretilir, "faturasız fazla" etiketli, maliyeti `0 TL`, ödeme etkisi yok.
8. **Faturalı fazla (3000 → 3100):** Yönetici onayı olmadan PO/ödeme değişmez.
9. **Aynı Excel/irsaliye iki kez yüklenirse:** Çift kayıt oluşmuyor.
10. **Bileşik senaryo:** Aynı sevkiyatta hem eksik koli, hem fiyat farkı, hem LPN sorunlu ürün, hem fazla ürün → her kalem doğru uyuşmazlık türüne düşüyor.

---

## 12. Netleşmesi Gereken Açık Noktalar

1. **Karantina / satış durumu:** Seri hemen basılsa da uyuşmazlığı bulunan ürünler uyuşmazlık çözülene kadar **satışa kapalı** mı kalsın?
2. **Amazon Excel'inin ve irsaliyesinin gerçek sütunları** (ilk örnek dosyalar ile).
3. **Ağırlıklı ortalama maliyet yöntemi** için muhasebe teyidi (0 TL'lik faturasız ürünlerin ortalamaya etkisi).
4. **İtiraz için süre sınırı** (Amazon'a başvuru için kaç gün içinde işlem yapılmalı?) ve hatırlatma gerekiyor mu?
