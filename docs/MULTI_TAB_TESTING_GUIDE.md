# TechCity ERP – Çoklu Sekme ve Uçtan Uca Test Rehberi (Multi-Tab Testing Guide)

**Tarih:** 19 Kasım 2026  
**Hedef:** Tek bir test kullanıcısının, 5 farklı rolü tarayıcıda aynı anda açarak ERP süreçlerini birbirine karıştırmadan, oturum kaybı yaşamadan ve çakışmasız biçimde test edebilmesi.

---

## 1. Demo Kullanıcı Hesapları ve Giriş Bilgileri

Tüm demo kullanıcılar için standart parola: **`TechCity.2026!`**

| Rol / Pozisyon | Kullanıcı Adı | E-posta | Giriş Parolası | Süreçteki Temel Sorumluluğu & Yetkisi |
|---|---|---|---|---|
| **👑 Sistem Yöneticisi** | Sistem Yöneticisi | `admin@techcity.local` | `TechCity.2026!` | Tüm sistem ayarları, kullanıcı/rol izinleri, denetim izi (`user.manage`, `audit.read`). |
| **📑 Satın Alma** | Selin Satınalma | `satinalma@techcity.local` | `TechCity.2026!` | Excel içe aktarımı, alım partisi açma, partiyi ilgili personele yönlendirme (`batch.assign`, `catalog.write`). |
| **📦 Katalog Sorumlusu** | Kemal Katalog | `katalog@techcity.local` | `TechCity.2026!` | Ürün kartlarını inceleme, eksik bilgileri tamamlama, aktif etme (`catalog.activate`, `catalog.read`). |
| **🚚 Ön Kabul Görevlisi** | Ömer Önkabul | `onkabul@techcity.local` | `TechCity.2026!` | Tedarikçi deposuna gitme, ürünleri barkodla okutma, ERP serisi üretme ve sevkiyat (`preaccept.write`). |
| **📥 Mal Kabul / Depo** | Murat Malkabul | `malkabul@techcity.local` | `TechCity.2026!` | Depoda teslimatı onaylama, ERP serisi okutarak mal kabul yapma, raf yerleştirme (`goods_receipt.write`, `warehouse.manage`). |
| **🔬 Kalite Kontrol** | Kazım Kalite | `kalite@techcity.local` | `TechCity.2026!` | KK muayenesi (A/B/C/D derece), yorum girme, sağlam/hasarlı/outlet depolarına transfer fişi kesme (`qc.manage`, `qc.write`). |
| **🛠️ Teknik Servis** | Tarık Servis | `servis@techcity.local` | `TechCity.2026!` | Arıza kaydı açma, parça değişimi, servis formları (`service.read`, `service.write`). |

---

## 2. Sistemin 5 Farklı Sekmede Karışmasını Önleyen 5 Katmanlı Mimari

Tek bir bilgisayarda aynı anda 5 farklı sekme açıldığında ERP süreçlerinin karışmaması için sisteme şu korumalar entegre edilmiştir:

```mermaid
flowchart TD
    subgraph BrowserTabs["1. Tarayıcı Sekme İzolasyonu (sessionStorage)"]
        Tab1["Sekme 1: admin@techcity.local<br/>[👑 Yönetici] Görevlerim"]
        Tab2["Sekme 2: satinalma@techcity.local<br/>[📑 Satın Alma] Alım Partileri"]
        Tab3["Sekme 3: onkabul@techcity.local<br/>[🚚 Ön Kabul] Sefer Okutma"]
        Tab4["Sekme 4: malkabul@techcity.local<br/>[📥 Mal Kabul] Seri Okutma"]
        Tab5["Sekme 5: kalite@techcity.local<br/>[🔬 Kalite Kontrol] Muayene & Fiş"]
    end

    subgraph KeepAliveWorkspace["2. Keep-Alive Sekmeli Çalışma Alanı"]
        W1["Aktif Sekme (Görünür)"]
        W2["Arka Plan Sekmeler (display: none, DOM Canlı)"]
    end

    subgraph HardwareGuards["3. Donanım & Sensör Korumaları"]
        HG["isActiveTab Koruması: Arka plandaki sekmeler USB barkod okuyucu sinyallerini YAKALAYAMAZ"]
    end

    subgraph SyncEngine["4. Otomatik Sekme Senkronizasyonu"]
        SE["refetchOnWindowFocus: true -> Bir sekmede yapılan işlem diğer sekmede anında güncellenir"]
    end

    BrowserTabs --> KeepAliveWorkspace
    KeepAliveWorkspace --> HardwareGuards
    HardwareGuards --> SyncEngine
```

### A. Oturum İzolasyonu (`sessionStorage`)
* JWT Access ve Refresh token'ları `localStorage` yerine **`sessionStorage`** üzerinde saklanmaktadır.
* Web tarayıcısı standartları gereği her tarayıcı sekmesi kendi izole `sessionStorage` havuzuna sahiptir.
* Bu sayede Chrome veya Safari'de açılan 5 farklı sekmede 5 farklı kullanıcı (ör. Ön Kabulcü ve Mal Kabulcü) aynı anda oturum açık tutabilir; token'lar birbirini ezmez.

### B. Tarayıcı Sekme Başlığı & Rol Etiketi (`document.title`)
* Çoklu sekme açıkken hangi sekmenin kime ait olduğunu görebilmeniz için tarayıcı başlığı dinamik hale getirilmiştir:
  - `[🚚 Ön Kabulcü] Ön Kabul · Tech City ERP`
  - `[📥 Mal Kabulcü] Mal Kabul · Tech City ERP`
  - `[🔬 Kalite Kontrol] Kalite Kontrol · Tech City ERP`
* Tarayıcınızın üst sekme çubuğuna baktığınız anda her sekmenin sahibini ve açık sayfasını anında ayırt edebilirsiniz.

### C. Donanım Klavye / Barkod Okuyucu (HID) İzolasyonu (`isActiveTab`)
* Ön Kabul ve Mal Kabul sayfalarında global USB barkod okuyucu dinleyicileri bulunur.
* Eğer siz Mal Kabul sayfasında barkod okuturken arka planda Ön Kabul sekmesi de açıksa, arka plandaki sekmenin barkodu yakalayıp yanlış işlem yapmasını engelleyen `isActiveTab` koruyucusu devrededir. Sadece ekranda aktif olan sekme barkod okumasını işler.

### D. Otomatik Sekme Senkronizasyonu (`refetchOnWindowFocus: true`)
* Birinci sekmede (Ön Kabul) ürünleri okutup seferi tamamladığınızda, ikinci sekmeye (Mal Kabul) tıkladığınız anda React Query veritabanını otomatik olarak sorgular ve yeni seferi önünüze getirir. Sayfayı manuel F5 ile yenilemenize gerek kalmaz.
* Ayrıca üst bardaki **🔄 Yenile** butonuna tıklayarak anlık güncellemeleri tek tıkla zorlayabilirsiniz.

### E. Tek Tıkla Rol Değiştirici (Persona Switcher)
* Farklı bir tarayıcı penceresi açmak istemediğiniz durumlarda; üst bardaki kullanıcı rozetine tıklayarak mevcut sekmenin kimliğini 1 saniyede başka bir role (ör. Ön Kabulcüden Mal Kabulcüye) aktarabilirsiniz.

---

## 3. Uçtan Uca 5 Adımlı Test Senaryosu

Aşağıdaki adımları uygulayarak Tech City ERP'nin tüm zincirini 5 dakikada test edebilirsiniz:

1. **Adım 1 (Sekme 1 - Satın Alma & Katalog Hazırlığı):**
   - Tarayıcınızda `http://localhost:5173` adresine gidin.
   - Giriş ekranında **`📑 Satın Alma`** butonuna tıklayın.
   - *Alım Partileri* -> Yeni alım partisi oluşturun veya Excel aktarımı yapın. Partiyi *Kemal Katalog* kullanıcısına yönlendirin.
   - Katalog Görevlisi (*Kemal Katalog*) sekmesinde: "Görevi Kabul Et" -> "Kart Hazırlığını Başlat" -> "Kartları Tamamladım & Sonraki Adım" butonuna tıklanır.
   - **Açılan pencerede teslimat tercihi belirlenir:**
     - **Seçenek A (Ön Kabul Seferi):** Personel olarak *Ömer Önkabul* seçilir. Butona basıldığı an **Ömer Önkabul'ün "Görevlerim" ekranına bildirim/görev anında düşer!**
     - **Seçenek B (Doğrudan Mal Kabul):** Tedarikçi depomuza kendisi getiriyorsa bu seçilir; saha seferi açılmaz, görev doğrudan depodaki *Murat Malkabul* personeline iletilir.
     - **Seçenek C (Satın Alma Planlasın):** Sefer planlaması Satın Alma'ya bırakılır; *Selin Satınalma*'nın görev listesine "Sefer / Teslimat Bekliyor" görevi anında düşer.

2. **Adım 2 (Sekme 2 - Ön Kabul):**
   - Yeni bir tarayıcı sekmesi açın (`Cmd+T` veya `Ctrl+T`).
   - Giriş ekranında **`🚚 Ön Kabulcü`** butonuna tıklayın.
   - *Görevlerim* sekmesinde yönlendirilen seferi görün (`Ön kabul · Tedarikçi Deposu`).
   - "Görevi Kabul Et" -> "Yola Çık" -> "Tedarikçiye Vardım" diyerek barkodları okutun.
   - ERP serileri otomatik üretilir. "Ön Kabulü Bitir" -> "Depoya Yola Çık" deyin.

3. **Adım 3 (Sekme 3 - Mal Kabul):**
   - Üçüncü sekmede **`📥 Mal Kabulcü`** olarak oturum açın.
   - Gelen seferi teslim alın. Üretilen ERP serilerini okutarak Tech City ana deposuna mal kabulünü tamamlayın.

4. **Adım 4 (Sekme 4 - Kalite Kontrol):**
   - Dördüncü sekmede **`🔬 Kalite Kontrol`** olarak oturum açın.
   - Depodan KK'ya teslim edilen cihazları teslim alın.
   - Cihaz serisini okutup derece (A, B, C, D) ve test yorumu girin.
   - "Sağlam Ürün Deposu" veya "Outlet Deposu" raflarına transfer fişi kesin.

5. **Adım 5 (Sekme 5 - Yönetim & Denetim):**
   - Beşinci sekmede **`👑 Yönetici`** olarak oturum açın.
   - *Cihazlar (Seri)* menüsünden üretilen tüm serilerin durum tarihçesini ve denetim loglarını (`AuditLog`) inceleyin.
