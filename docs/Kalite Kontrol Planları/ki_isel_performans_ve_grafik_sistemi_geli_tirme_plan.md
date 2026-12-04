# Kalite Kontrol Masaüstü Uygulaması – Kişisel Performans ve Grafik Sistemi Geliştirme Planı

**Doküman Türü:** Ürün Gereksinimleri ve Geliştirme Planı  
**Sürüm:** 1.0  
**Tarih:** 04.12.2026  

---

## 1. Projenin Amacı

Kalite kontrol personelleri günlük işlemlerini masaüstü uygulaması üzerinden yürütmekte ve ERP yönetim paneline erişememektedir. Bu nedenle masaüstü uygulamasına **Kişisel Performansım** adlı yeni bir bölüm eklenmesi önerilmektedir.

Bu bölümün temel amacı personelin:
* Kendi tamamladığı ürünlerin ortalama yenileme / kontrol süresini görmesi,
* Aynı kategorideki diğer personellerin anonim ortalamasıyla karşılaştırma yapması,
* Kendi performansının haftalık veya aylık değişimini izlemesi,
* Hangi kategorilerde gelişim ihtiyacı olduğunu fark etmesi,
* Süre verilerini kalite sonuçlarıyla birlikte değerlendirmesi.

> **Önemli Not:** Bu ekran bir personel sıralaması veya rekabet panosu olarak tasarlanmamalıdır. Amaç personelin kendi performansını değerlendirmesi ve gelişim alanlarını fark etmesidir.
> 
> **Temel Prensip:** Daha kısa sürede ürün yenilemek her zaman daha başarılı çalışmak anlamına gelmez. Süre verileri kalite sonuçlarıyla birlikte değerlendirilmelidir.

---

## 2. Kullanıcı, Erişim ve Gizlilik

### 2.1. Personelin Görebileceği Bilgiler
* Kendi performans metrikleri,
* Aynı kategorideki diğer personellerin anonim ve toplulaştırılmış ortalaması,
* Tanımlanmışsa şirketin kategori hedef süresi,
* Kendi geçmiş dönem performans eğilimi,
* Veriler güvenilir biçimde tutuluyorsa kendi kalite ve tekrar işlem sonuçları.

### 2.2. Personelin Göremeyeceği Bilgiler
* Diğer personellerin adları,
* Diğer personellerin bireysel işlem süreleri,
* Diğer personellerin kişisel performans ekranları,
* Tüm personeli sıralayan liderlik tablosu,
* Yöneticiye özel iş yükü ve denetim bilgileri.

### 2.3. Yetkilendirme
* Kişisel veri kapsamı backend tarafından oturum açan kullanıcının kimliğine göre belirlenmelidir.
* İstemciden gönderilen personel kimliğine güvenilerek başka bir personelin verisi döndürülmemelidir.
* Anonim karşılaştırma, yalnızca yeterli örneklem koşullarını sağlayan toplulaştırılmış sonuçtan oluşmalıdır. Gizlilik yalnızca arayüzde isimleri saklayarak sağlanamaz; API ve backend tarafında da uygulanmalıdır.

---

## 3. Önerilen Ekran Yapısı

Masaüstü uygulamasının mevcut iş akışını bozmadan yeni bir **Kişisel Performansım** sekmesi veya menüsü eklenmelidir.

**Önerilen ekran sıralaması:**
1. Tarih aralığı filtresi
2. Genel kişisel özet kartları
3. Kategori bazlı süre karşılaştırma grafiği
4. Zaman içindeki gelişim grafiği
5. Kategori bazlı detay tablosu
6. Kişisel kalite göstergeleri (veri mevcutsa)

### 3.1. Tarih Filtreleri
* Varsayılan dönem **Son 30 gün** olmalıdır.
* Kullanıcı şu dönemler arasında geçiş yapabilmelidir:
  * Son 7 gün
  * Son 30 gün
  * Son 90 gün
  * Tüm zamanlar
* İhtiyaç halinde özel tarih aralığı da eklenebilir.
* Seçilen tarih aralığı tüm kart, grafik ve tabloları aynı kapsamda güncellemelidir. Dönemin başlangıç ve bitiş tarihleri açıkça gösterilmelidir.

### 3.2. Genel Özet Kartları

| Kart | Açıklama |
| :--- | :--- |
| **Tamamlanan ürün** | Seçili dönemde tamamlanan geçerli ürün sayısı |
| **Ortalama aktif işlem süresi** | Fiilen çalışılan sürelerin ürün başına ortalaması |
| **Medyan aktif işlem süresi** | Tipik işlem süresini gösterir |
| **Tekrar işlem oranı** | Veri güvenilir ise tekrar işlem gerektiren ürün oranı |

* Kartlarda örneklem sayısı da gösterilmelidir.
* **Örnek Gösterim:**
  * Tamamlanan ürün: `42`
  * Ortalama aktif işlem süresi: `12 dakika`
  * Medyan işlem süresi: `10 dakika`
  * Tekrar işlem oranı: `%4`
* Veri yoksa sıfır gösterilmemeli, **"Veri mevcut değil"** yazmalıdır.

---

## 4. Ana Grafik: Kategori Bazlı Süre Karşılaştırması
*(İlk sürümün en önemli özelliği)*

### 4.1. Amaç
Personelin her kategoride kendi ortalama aktif işlem süresini, aynı kategorideki diğer personellerin anonim ortalamasıyla karşılaştırmak.

**Örnek Veri Tablosu:**

| Kategori | Benim Ürün Sayım | Benim Ortalamam | Diğer Personeller |
| :--- | :---: | :---: | :---: |
| Bluetooth Kulaklık | 10 | 12 dk | 14 dk |
| USB Adaptör | 8 | 9 dk | 8 dk |
| Monitör | 5 | 32 dk | 35 dk |
| Kablo | 19 | 4 dk | 5 dk |

### 4.2. Grafik Biçimi
* **Yan yana sütun grafik (Grouped Bar Chart)** kullanılmalıdır.
* **Birinci seri:** Benim ortalama aktif işlem sürem.
* **İkinci seri:** Diğer personellerin aynı kategorideki ortalama aktif işlem süresi.
* **X ekseni:** Kategoriler.
* **Y ekseni:** Süre (dakika / saniye).
* **Ürün sayısı:** Grafik üzerinde veya bilgi balonunda (tooltip) gösterilmelidir.
* Kategori adları uzunsa kısa etiket, bilgi balonunda tam kategori yolu kullanılabilir.
* Çok sayıda kategori varsa ilk görünümde en çok işlem yapılan kategoriler gösterilip diğerlerine tablo veya filtreyle erişilebilir olmalıdır.
* Sıralama performans başarısına göre değil, tamamlanan ürün sayısı gibi tarafsız bir ölçüte göre yapılmalıdır.

### 4.3. Kategori Detay Görünümü
Bir kategori seçildiğinde şu bilgiler gösterilmelidir:
* Personelin tamamladığı ürün sayısı,
* Kişisel ortalama aktif işlem süresi,
* Diğer personellerin anonim ortalama aktif işlem süresi,
* Kişisel medyan süre,
* Diğer personellerin medyanı (yeterli veri varsa),
* Kategori hedef süresi (tanımlanmışsa),
* Süre farkı yüzdesi,
* Karşılaştırmanın tarih aralığı ve veri yeterliliği durumu.

### 4.4. Diğer Personeller Ortalamasının Hesaplanması
Personelin kendi kayıtları karşılaştırma grubuna dahil edilmemelidir. Örneğin aynı kategoride beş personel çalışıyorsa, ilgili personelin ekranındaki diğerleri ortalaması kalan dört personelin geçerli ürün kayıtlarından hesaplanmalıdır.

$$T_{\text{diğerleri}} = \frac{\text{Diğer personellerin geçerli aktif işlem süreleri toplamı}}{\text{Diğer personellerin geçerli tamamlanmış ürün sayısı}}$$

> **Önemli:** Personel ortalamalarının basit ortalaması alınmamalıdır. Ürün bazındaki geçerli süreler kullanılmalı, böylece farklı sayıda ürün tamamlayan personellerin katkısı doğru ağırlıklandırılmalıdır.

### 4.5. Fark Yüzdesi

$$\text{Fark (\%)} = \frac{\text{Benim ortalamam} - \text{Diğerleri ortalaması}}{\text{Diğerleri ortalaması}} \times 100$$

* **Negatif değer:** Personelin ortalama süresi daha kısa.
* **Pozitif değer:** Personelin ortalama süresi daha uzun.
* **Sıfıra yakın değer:** Süreler birbirine yakın.
* *Bu oran tek başına kalite veya başarı puanı değildir.*

---

## 5. İkinci Grafik: Zaman İçindeki Kişisel Gelişim

### 5.1. Amaç
Personelin yalnızca ekip ortalamasıyla kıyasını değil, kendi performansının zaman içinde nasıl değiştiğini de görmesini sağlamak.

### 5.2. Grafik Biçimi
* **Çizgi grafik (Line Chart)** kullanılmalıdır.
* **Birinci seri:** Personelin ilgili kategorideki haftalık / aylık ortalama aktif işlem süresi.
* **İkinci seri:** Aynı kategoride diğer personellerin aynı dönemlerdeki anonim ortalaması.
* **X ekseni:** Hafta veya ay.
* **Y ekseni:** Ortalama aktif işlem süresi.

**Örnek Veri Tablosu:**

| Hafta | Benim Ortalamam | Diğer Personeller |
| :--- | :---: | :---: |
| 1. hafta | 17 dk | 14 dk |
| 2. hafta | 15 dk | 14 dk |
| 3. hafta | 13 dk | 14 dk |
| 4. hafta | 12 dk | 14 dk |

### 5.3. Kullanım Kuralları
* Kullanıcı önce kategori seçmelidir.
* Varsayılan gruplama haftalık olmalıdır.
* Bir dönemde yeterli ürün yoksa sıfır değer çizilmemelidir.
* Veri noktası boş bırakılmalı ve nedeni açıklanmalıdır.
* Kişisel ve anonim seri aynı kategori ve aynı tarih aralığını kullanmalıdır.

---

## 6. Kategori Bazlı Detay Tablosu

Grafiklerin altında veya ayrı bir detay sekmesinde bulunmalıdır.

| Alan | Açıklama |
| :--- | :--- |
| **Kategori** | İşlem yapılan kategori |
| **Tamamlanan ürün** | Seçili dönemde tamamlanan ürün sayısı |
| **Benim ortalamam** | Kişisel ortalama aktif işlem süresi |
| **Diğerleri ortalaması** | Aynı kategoride diğer personellerin anonim ortalaması |
| **Fark (%)** | Kişisel ortalamanın diğerleri ortalamasından yüzde farkı |
| **Hedef süre** | Şirket hedefi; varsa |
| **Veri durumu** | Yeterli / yetersiz karşılaştırma verisi |

* Tablo personelin hangi kategorilerde daha fazla işlem yaptığını ve hangi kategorilerde süre farkı bulunduğunu anlamasını sağlamalıdır.
* Bireysel diğer personel verilerine erişim açılmamalıdır.

---

## 7. Kişisel Kalite Göstergeleri

Süre grafikleri tek başına yeterli değildir. Sistem güvenilir veri tutuyorsa aşağıdaki göstergeler eklenebilir:
* İlk kontrolde başarılı tamamlama oranı,
* Tekrar işlem oranı,
* Doğrulanmış personel kaynaklı hata sayısı,
* Tekrar işlem nedenlerinin kişisel dağılımı.

> **Not:** Bu bölüm ilk sürüm için zorunlu değildir. Veriler tanımlı ve güvenilir değilse gösterilmemelidir.

Her tekrar işlem personel hatası sayılmamalıdır. Örneğin:
* Müşteri kaynaklı iade,
* Yeni arıza,
* Parça eksikliği,
* Personel kaynaklı işlem hatası

birbirinden ayrıştırılmalıdır. Sorumluluğu belirlenmemiş kayıtlar personele hata olarak yazılmamalıdır.

---

## 8. Karşılaştırma Verisinin Yeterliliği ve Gizlilik

Karşılaştırma sisteminin güvenilir ve adil olması için belirli koşullar sağlanmalıdır.

**Önerilen başlangıç kuralları:**
* Karşılaştırma grubunda oturum açan personel hariç **en az üç farklı personel** bulunmalı.
* Diğer personellerin toplam ürün sayısı yönetim tarafından belirlenecek minimum eşiği karşılamalı.
* Kişinin kendi ürün sayısı düşükse sonuç **“Ön değerlendirme”** olarak işaretlenmeli.
* Veri yetersizse anonim karşılaştırma değeri gösterilmemeli.
* Eşikler yapılandırılabilir olmalı; arayüz koduna sabitlenmemelidir.
* Dar tarih aralığı ve filtre kombinasyonlarıyla başka personelin verisinin dolaylı olarak anlaşılması engellenmelidir.

---

## 9. Süre Hesaplama Standardı

Masaüstü uygulaması ERP ile aynı metrik tanımlarını kullanmalıdır.

### 9.1. Süre Türleri
* **Aktif işlem süresi:** Personelin ürün üzerinde fiilen çalıştığı süre.
* **Bekleme süresi:** Parça, depo, onay veya başka bir dış bağımlılık nedeniyle işlem yapılmadan geçen süre.
* **Toplam çevrim süresi:** Tanımlı süreç başlangıcından tamamlanmaya kadar geçen süre.

Personel karşılaştırmasının ana metriği, işin niteliğine göre kararlaştırılmış **aktif işlem süresi** olmalıdır. Bekleme süresi aktif süreye eklenmemelidir.

### 9.2. Kullanılacak İstatistikler

| İstatistik | Açıklama |
| :--- | :--- |
| **Ortalama** | Geçerli aktif işlem süreleri toplamı / tamamlanan ürün sayısı |
| **Medyan** | Süre dağılımının ortasındaki değer |
| **P75** | İşlemlerin %75'inin altında tamamlandığı süre eşiği |
| **Min–maks** | Geçerli kayıtlar içindeki en kısa ve en uzun süre |

*İlk sürümde ana grafikte ortalama kullanılabilir. Medyan ve P75 detay alanına veya sonraki sürüme bırakılabilir.*

### 9.3. Kayıt Kapsamı
* İptal ve tamamlanmamış kayıtlar tamamlanan ürün ortalamasına dahil edilmemelidir.
* Eksik veya tutarsız zaman damgaları sessizce düzeltilmemeli, veri kalitesi sorunu olarak ele alınmalıdır.
* Personel devri ve tekrar açılan ürünler için ERP ile aynı sayım ve süre sahipliği kuralları uygulanmalıdır.

---

## 10. Backend ve API Yaklaşımı

Masaüstü uygulaması ERP veritabanına doğrudan bağlanmamalıdır. Veriler mevcut backend üzerinden, oturum açan kullanıcının yetkisine göre sunulmalıdır.

### 10.1. Önerilen Mimari
1. ERP ve masaüstü uygulaması aynı merkezi kalite kontrol kayıtlarını kullanır.
2. Ortak performans hesaplama servisi kategori ve personel metriklerini üretir.
3. ERP yönetim paneli yetkili kullanıcılara tüm personellerin analizlerini sunar.
4. Masaüstü uygulaması yalnızca giriş yapan personelin kişisel metriklerini ve izin verilen anonim karşılaştırmaları alır.

### 10.2. Gerekli API İşlevleri

| İşlev | Girdi | Dönen Veri |
| :--- | :--- | :--- |
| **Kişisel özet** | Tarih aralığı | Ürün sayısı, ortalama, medyan, kalite metrikleri |
| **Kategori karşılaştırması** | Tarih aralığı | Kategori bazında kişisel ve anonim ortalama |
| **Gelişim trendi** | Kategori ve tarih aralığı | Haftalık / aylık kişisel ve anonim seriler |
| **Kategori detayları** | Tarih aralığı | Ürün sayısı, ortalama, medyan, fark, hedef ve veri yeterliliği |

*Personel kimliği mümkün olduğunca doğrulanmış oturum bilgisinden alınmalıdır. İstemcinin gönderdiği kullanıcı kimliğine güvenilerek kişisel veri döndürülmemelidir.*

### 10.3. Kavramsal API Yanıt Örneği
*(Bu örnek mevcut API sözleşmesi değildir; backend mimarisine göre uyarlanmalıdır.)*

```json
{
  "period": {
    "from": "2026-11-04",
    "to": "2026-12-04"
  },
  "categories": [
    {
      "categoryId": "bluetooth",
      "categoryName": "Bluetooth Kulaklık",
      "myCompletedCount": 10,
      "myAverageActiveSeconds": 720,
      "othersAverageActiveSeconds": 840,
      "differencePercent": -14.29,
      "comparisonAvailable": true,
      "comparisonStatus": "SUFFICIENT"
    }
  ]
}
```

*Süre birimi, tarih dilimi, boş değerler, hata kodları ve veri yeterliliği durumu API genelinde standartlaştırılmalıdır.*

---

## 11. Kullanıcı Deneyimi ve Açıklayıcı Metinler

Grafikler yalnızca renkle yorumlanmamalı; açıklayıcı metinler de kullanılmalıdır.

**Örnek Mesajlar:**
* *“Bu kategorideki ortalama işlem süren, diğer personellerin ortalamasından daha kısa.”*
* *“Bu kategorideki işlem süren diğer personellerin ortalamasından daha uzun. Ürün türü ve işlem koşullarını da dikkate al.”*
* *“Karşılaştırma yapmak için yeterli veri bulunmuyor.”*
* *“Bu dönemde tamamladığın ürün sayısı düşük. Sonuçlar ön değerlendirme niteliğindedir.”*
* *“Süre karşılaştırması kalite sonucunu tek başına göstermez.”*

**Renk Yaklaşımı:**
* **Daha kısa süre:** Nötr olumlu gösterim; doğrudan kalite başarısı anlamına gelmemeli.
* **Daha uzun süre:** Uyarı niteliğinde, suçlayıcı olmayan gösterim.
* **Yetersiz veri:** Nötr gri.
* **Kalite sonucu:** Süre göstergesinden ayrı bir gösterim.

> **Uyarı:** “En kötü performans” gibi etiketler ve personel sıralaması kullanılmamalıdır.

---

## 12. Geliştirme Aşamaları

### Aşama 1 – Masaüstü Uygulamasını İnceleme
* **Amaç:** Yeni ekranı mevcut uygulama mimarisine uygun tasarlamak.
* **Görevler:**
  * Kullanılan teknoloji ve UI mimarisini incele.
  * Oturum açma ve kullanıcı kimliği mekanizmasını doğrula.
  * Backend bağlantı biçimini incele.
  * Navigasyonda yeni ekranın yerini belirle.
  * Grafik kütüphanesi ve tasarım bileşenlerini değerlendir.
  * İşlem başlangıç, duraklatma, devam ve bitiş olaylarının kaydedilip kaydedilmediğini doğrula.
* **Çıktı:** Teknik entegrasyon kararı ve mevcut veri eksikleri.

### Aşama 2 – Metrik ve Gizlilik Kurallarını Netleştirme
* **Amaç:** Personelin göreceği metrikleri ve anonim karşılaştırma koşullarını kesinleştirmek.
* **Görevler:**
  * Aktif ve bekleme süresi tanımlarını ERP ile eşleştir.
  * Kategori eşleştirme kuralını belirle.
  * Diğerleri ortalamasında kişinin kendi kayıtlarını hariç tut.
  * Minimum personel ve ürün sayısı eşiklerini belirle.
  * Tarih aralığı ve dönem gruplama kurallarını tanımla.
  * Kişisel kalite metriklerinin gösterim koşullarını belirle.
* **Çıktı:** Onaylanmış metrik sözlüğü ve erişim kuralları.

### Aşama 3 – Backend Performans Servisleri
* **Amaç:** Masaüstü uygulamasının güvenli ve ortak hesaplanmış veriyi almasını sağlamak.
* **Görevler:**
  * Kişisel özet servisini hazırla.
  * Kategori bazlı kişisel / anonim karşılaştırma servisini hazırla.
  * Haftalık / aylık gelişim trendi servisini hazırla.
  * Veri yeterliliği ve gizlilik kontrollerini backend'e ekle.
  * Oturum kullanıcısına göre yetkilendirmeyi doğrula.
  * ERP ve masaüstü uygulamasında aynı hesaplama kurallarını test et.
* **Çıktı:** Yetkilendirilmiş performans API'leri.

### Aşama 4 – Masaüstü Arayüzü
* **Amaç:** Personelin kolayca anlayabileceği kişisel analiz ekranını oluşturmak.
* **Görevler:**
  * “Kişisel Performansım” sekmesini ekle.
  * Tarih aralığı filtresini oluştur.
  * Genel özet kartlarını geliştir.
  * Kategori bazlı karşılaştırma grafiğini ekle.
  * Kategori detay görünümünü oluştur.
  * Haftalık / aylık gelişim grafiğini ekle.
  * Kategori detay tablosunu oluştur.
  * Yükleniyor, boş veri ve hata durumlarını tasarla.
  * Farklı masaüstü ekran boyutlarında görünümü kontrol et.
* **Çıktı:** Çalışan kişisel performans ekranı.

### Aşama 5 – Kalite Göstergeleri ve Kullanıcı Geri Bildirimi
* **Amaç:** Süre verilerinin kalite sonuçlarıyla birlikte anlaşılmasını sağlamak.
* **Görevler:**
  * Veri uygunsa kişisel tekrar işlem oranını ekle.
  * İlk kontrolde başarı oranını ekle.
  * Doğrulanmış personel kaynaklı hata bilgisini ekle.
  * Personellerden ekranın anlaşılırlığı hakkında geri bildirim al.
  * Açıklama metinlerini ve grafik kullanımını iyileştir.
* **Çıktı:** Geri bildirimle iyileştirilmiş ekran.

### Aşama 6 – Test ve Canlıya Geçiş
* **Amaç:** Verilerin doğruluğunu, gizliliği ve kullanılabilirliği doğrulamak.
* **Görevler:**
  * Kişisel ortalamaları bilinen kayıtlarla karşılaştır.
  * Diğerleri ortalamasında oturum kullanıcısının hariç tutulduğunu doğrula.
  * Farklı ürün adetleriyle ağırlıklı ortalama testleri yap.
  * Yetersiz örneklem senaryolarını test et.
  * Başka personelin verisine erişim denemelerini test et.
  * Tarih filtrelerinin tüm bileşenlerde aynı çalıştığını doğrula.
  * Bekleme süresinin aktif süreyi bozmadığını test et.
  * API hatası, boş veri ve bağlantı kesintisi durumlarını test et.
* **Çıktı:** Kabul testleri tamamlanmış canlıya geçiş paketi.

---

## 13. Kabul Kriterleri

- [ ] Personel masaüstü uygulamasında Kişisel Performansım alanına erişebiliyor.
- [ ] Varsayılan dönem son 30 gün.
- [ ] Tarih filtresi kart, grafik ve tabloyu birlikte güncelliyor.
- [ ] Kişisel ortalama aktif işlem süresi doğru hesaplanıyor.
- [ ] Kategori bazında kendi süresi ve diğerlerinin anonim ortalaması gösteriliyor.
- [ ] Diğerleri ortalamasında oturum açan personelin kayıtları hariç tutuluyor.
- [ ] Ortalamalar ürün bazında ağırlıklı hesaplanıyor.
- [ ] Kategori seçildiğinde detay bilgiler görüntüleniyor.
- [ ] Gelişim grafiği aynı kategori ve dönemleri karşılaştırıyor.
- [ ] Yetersiz örneklemde karşılaştırma değeri gizleniyor veya geçersiz olarak işaretleniyor.
- [ ] Diğer personellerin isimleri ve bireysel süreleri gösterilmiyor.
- [ ] Başka personelin kişisel verisine API üzerinden erişim engelleniyor.
- [ ] Aktif işlem süresi ile bekleme süresi ayrılıyor.
- [ ] Kalite verisi yoksa yanıltıcı başarı / hata oranı gösterilmiyor.
- [ ] Grafikler süre farkını doğrudan kalite başarısı olarak yorumlamıyor.
- [ ] Yükleniyor, boş veri ve hata durumları anlaşılır biçimde gösteriliyor.
- [ ] Masaüstü uygulaması ERP ile aynı metrik tanımlarını kullanıyor.

---

## 14. İlk Sürüm ve Sonraki Sürüm Kapsamı

Geliştirmeyi kontrollü tutmak için özellikleri iki aşamada sunmak önerilir.

### İlk Sürüm (MVP)
* Kişisel Performansım ekranı
* Son 7 / 30 / 90 gün filtreleri
* Tamamlanan ürün sayısı
* Ortalama aktif işlem süresi
* Kategori bazlı kişisel ve anonim karşılaştırma
* Kategori detay tablosu
* Yeterli veri kontrolü
* Backend yetkilendirmesi ve anonimleştirme

### İkinci Sürüm
* Haftalık / aylık kişisel gelişim grafiği
* Medyan ve P75 göstergeleri
* Hedef süre karşılaştırması
* Kişisel kalite ve tekrar işlem göstergeleri
* Daha ayrıntılı kategori filtreleri
* Gelişim eğilimine ilişkin açıklayıcı metinler

*İkinci sürüme geçiş, gerekli verilerin güvenilir biçimde toplanmasına bağlı olmalıdır.*

---

## 15. ERP Yönetim Paneliyle Ortak Çalışma İlkesi

Masaüstü uygulaması ve ERP yönetim paneli aynı metrik tanımlarını ve merkezi performans hesaplama mantığını kullanmalıdır.

| Özellik | ERP Yönetim Paneli | KK Masaüstü Uygulaması |
| :--- | :--- | :--- |
| **Tüm kategorilerin genel ortalaması** | Yetkiye göre | Anonim referans olarak |
| **Tüm personellerin bireysel karşılaştırması** | Yöneticiye açık | Gösterilmez |
| **Kişinin kendi kategori ortalaması** | Gösterilir | Gösterilir |
| **Diğer personellerin anonim kategori ortalaması** | Gösterilir | Gösterilir |
| **Kişisel gelişim trendi** | İstenirse | Ana özellik |
| **Tüm personellerin iş yükü** | Yöneticiye açık | Gösterilmez |
| **Kişisel kalite sonuçları** | Yöneticiye açık | Veri uygunsa gösterilir |
| **Kategori hedefi** | Yönetilir | Yalnızca görüntülenir |

*Aynı dönem ve kapsam için iki uygulamada hesaplanan metrikler tutarlı olmalıdır.*

---

## 16. Sonuç ve Öneri

Masaüstü uygulamasına eklenecek kişisel performans modülü, personelin kendi çalışma verisini anlamasına ve zaman içindeki gelişimini takip etmesine yardımcı olmalıdır.

İlk sürümün temel özelliği, personelin kategori bazında kendi ortalama aktif işlem süresini aynı kategorideki diğer personellerin anonim ortalamasıyla karşılaştırabilmesi olmalıdır. İkinci aşamada gelişim grafiği ve kalite göstergeleri eklenebilir.

**Bu yaklaşım sayesinde:**
* Personel kendi performansını düzenli takip edebilir.
* Kategoriler arasındaki işlem zorluğu farkı dikkate alınabilir.
* Diğer personellerin gizliliği korunabilir.
* Hız tek başına başarı kabul edilmez.
* ERP ve masaüstü uygulamasında tutarlı performans verisi kullanılır.

> **Nihai Hedef:** Personelin kendisini başkalarıyla yarıştırmadan, anonim ekip standardını ve kendi geçmiş performansını görerek gelişim sağlayabileceği, güvenilir ve anlaşılır bir kişisel performans ekranı oluşturmaktır.