# ERP Kalite Kontrol -- Personel Performans ve Operasyon Analiz Paneli

**Doküman türü:** Ürün / analiz ve geliştirme planı\
**Kapsam:** Mevcut ERP Kalite Kontrol sayfasının ölçüm mantığının,
grafiklerinin ve yönetimsel analizlerinin geliştirilmesi\
**Sürüm:** 1.0\
**Tarih:** 04.12.2026

------------------------------------------------------------------------

## 1. Amaç ve hedef

Bu çalışmanın amacı, ERP sistemindeki Kalite Kontrol sayfasını yalnızca
tamamlanan ürün ve ortalama süre gösteren bir ekrandan çıkarıp
**personel performansını, işlem kalitesini ve operasyonel iş yükünü
birlikte değerlendiren bir yönetim paneline** dönüştürmektir.

Panel aşağıdaki sorulara cevap verebilmelidir:

-   Hangi kategorilerde ürün yenileme / kontrol işlemleri daha uzun
    sürüyor?
-   Aynı kategoride çalışan personellerin süreleri arasında ne kadar
    fark var?
-   Bir personelin kendi sorumlu olduğu kategorilerdeki performansı
    nasıl?
-   Personel hızlı çalışırken kaliteyi koruyabiliyor mu?
-   Tekrar işlem veya hatalı sınıflandırma oranları hangi personel,
    kategori veya ürün grubunda yoğunlaşıyor?
-   Personellerin iş yükü dengeli mi? Bekleyen ve geciken işler kimlerde
    birikiyor?
-   Bir ürünün tamamlanma süresini uzatan unsur aktif çalışma mı, yoksa
    parça / depo / başka işlem bekleme süresi mi?

### Temel tasarım ilkesi

**Hız tek başına başarı ölçütü değildir.** Personel performansı en az üç
boyutta ele alınmalıdır:

1.  **Verimlilik:** Aktif işlem süresi ve tamamlanan ürün hacmi.
2.  **Kalite:** İlk kontrolde doğru tamamlama, tekrar işlem ve personel
    kaynaklı hata oranları.
3.  **İş yükü ve operasyon:** Üzerindeki işler, bekleyen ürünler,
    gecikmeler ve bekleme nedenleri.

Bu üç boyut ayrı ayrı gösterilmeli; yeterli veri ve üzerinde uzlaşılmış
bir yöntem bulunmadan tek bir genel personel puanına
dönüştürülmemelidir.

------------------------------------------------------------------------

## 2. Kapsam ve mevcut ekranın değerlendirilmesi

Mevcut sayfada aşağıdaki alanlar bulunmaktadır:

-   Tarih aralığı, kategori ve kalite kontrol personeli filtreleri
-   Tamamlanan muayene sayısı
-   Ortalama yenileme süresi ve medyan
-   Şu an eldeki cihazlar
-   Süreyi aşan / geciken ürün sayısı
-   Günlük tamamlanan muayene trendi
-   Personel iş yükü dağılımı
-   Kategori bazlı performans
-   Personel bazlı performans
-   Personel ile kategori ortalamasının karşılaştırılması
-   Anlık denetim -- eldeki / geciken ürünler
-   Kategori bazlı ortalama yenileme süreleri ve hedef süre alanı
-   Personel bazlı ortalama yenileme süreleri
-   İade gelen ürünler ve personel sorumluluğu analizi

### Mevcut alanlar için kararlar

  -----------------------------------------------------------------------
  Mevcut bileşen          Karar                   Yapılacak çalışma
  ----------------------- ----------------------- -----------------------
  Tamamlanan muayene      Korunacak               İş hacmi göstergesi
                                                  olarak kullanılacak.

  Ortalama yenileme       Geliştirilecek          Ortalama, medyan ve
  süresi                                          örneklem sayısı
                                                  birlikte gösterilecek.

  Şu an eldeki cihazlar   Korunacak               Devam eden iş yükünü
                                                  gösterecek.

  Süreyi aşan / geciken   Korunacak               Geciken ürün sayısı ve
                                                  detay listesi
                                                  korunacak.

  Günlük tamamlanan       Geliştirilecek          Günlük görünümün
  muayene trendi                                  yanında haftalık trend
                                                  ve dönem
                                                  karşılaştırması
                                                  değerlendirilecek.

  Personel iş yükü        Yeniden tasarlanacak    Tamamlanan ürün
  dağılımı                                        sayısına ek olarak
                                                  aktif, bekleyen ve
                                                  geciken işler
                                                  gösterilecek.

  Kategori bazlı          Geliştirilecek          Kategori ortalaması ile
  performans                                      personel kırılımı aynı
                                                  analizde görülebilecek.

  Personel bazlı          Geliştirilecek          Personelin farklı
  performans                                      kategorilerdeki
                                                  sonuçları kategori
                                                  standardına göre
                                                  karşılaştırılacak.

  Personel vs kategori    Korunacak               Daha anlaşılır fark
  ortalaması                                      yüzdesi ve yeterli
                                                  örneklem bilgisi
                                                  eklenecek.

  Anlık denetim -- eldeki Korunacak               Operasyonel takip
  / geciken ürünler                               tablosu olarak devam
                                                  edecek.

  Kategori bazlı ortalama Korunacak               Hedef süre, gerçekleşen
  süre tablosu                                    süre, dağılım ve SLA
                                                  bilgileriyle
                                                  geliştirilecek.

  Personel bazlı ortalama Korunacak               Personel bazında
  süre tablosu                                    kategori sayısı, ürün
                                                  sayısı ve kalite
                                                  göstergeleri eklenecek.

  İade gelen ürünler      Geliştirilecek          İade / tekrar işlem
                                                  nedeni ve sorumluluk
                                                  ayrımı yapılacak.
  -----------------------------------------------------------------------

### Veri güvenilirliği uyarısı

Mevcut ekranda genel ortalama ile medyan arasında çok büyük bir fark
görülmektedir. Örneğin ortalama 1 saat 21 dakika, medyan 28 saniye
olarak görüntülenmiştir. Bu farkın gerçek uç değerlerden mi, bekleme
sürelerinin aktif süreye eklenmesinden mi, yoksa zaman damgası /
hesaplama hatasından mı kaynaklandığı araştırılmalıdır.

Bu kontrol yapılmadan mevcut ortalama üzerinden personel performansı
hakkında karar verilmemelidir.

------------------------------------------------------------------------

## 3. Ölçüm ve hesaplama kuralları

Grafiklerin doğru sonuç vermesi için öncelikle ölçümlerin ortak bir
tanıma bağlanması gerekir.

### 3.1. Zaman kavramları

Her ürün için mümkünse aşağıdaki olay zamanları tutulmalıdır:

  -----------------------------------------------------------------------
  Olay                                Açıklama
  ----------------------------------- -----------------------------------
  Personele atanma                    Ürün personelin sorumluluğuna
                                      verildi.

  İşlem başlangıcı                    Personel ürünü incelemeye fiilen
                                      başladı.

  Bekleme başlangıcı                  Parça, depo, onay veya başka bir
                                      nedenle işlem durdu.

  Beklemenin bitişi                   Beklemeye neden olan durum çözüldü.

  İşleme devam                        Personel aktif çalışmaya yeniden
                                      başladı.

  İşlem tamamlanma                    Kontrol / yenileme tamamlandı ve
                                      kayıt kapatıldı.
  -----------------------------------------------------------------------

İhtiyaca göre bir ürün için birden fazla bekleme aralığı
tutulabilmelidir.

### 3.2. Ayrı tutulması gereken süreler

**Aktif işlem süresi:** Personelin ürün üzerinde fiilen çalıştığı
sürelerin toplamı.

**Bekleme süresi:** Ürünün personel tarafından aktif olarak işlenmediği;
parça, depo, onay veya başka bir dış bağımlılık nedeniyle beklediği
süre.

**Toplam çevrim süresi:** Sürecin başlangıcından tamamlanmasına kadar
geçen toplam takvim süresi. İş akışında başlangıç noktası açıkça
tanımlanmalıdır; personel ataması veya fiilî işlem başlangıcı
seçilebilir. Raporlarda hangi başlangıcın kullanıldığı belirtilmelidir.

Örnek: Personel kulaklık üzerinde 10 dakika çalışmış, depodan parça
beklediği için ürün 2 saat sonra tamamlanmış olabilir. Bu durumda aktif
işlem süresi 10 dakika, toplam çevrim süresi ise tanımlanan başlangıç ve
bitişe göre 2 saate yakın olacaktır. Bu iki süre birbirinin yerine
kullanılmamalıdır.

### 3.3. Ortalama ve medyan

-   **Aritmetik ortalama:** Toplam geçerli aktif işlem süresi /
    tamamlanan ürün sayısı.
-   **Medyan:** İşlem süreleri küçükten büyüğe sıralandığında ortada
    kalan değer.
-   **P75:** İşlemlerin yüzde 75'inin tamamlandığı süre eşiği.
-   **Min--maks:** Geçerli kayıtlar içindeki en kısa ve en uzun süre.

Ortalama uç değerlerden etkilenir. Medyan tipik işlemi, P75 ise daha
uzun süren işlemlerin seviyesini anlamaya yardımcı olur. Bu nedenle
kategori ve personel analizlerinde mümkün olduğunda ortalama, medyan,
P75 ve ürün sayısı birlikte sunulmalıdır.

### 3.4. Ağırlıklı ortalama

Personel veya kategori toplam ortalaması, personel ortalamalarının basit
ortalaması olarak hesaplanmamalıdır. Her ürünün geçerli işlem süresi
üzerinden hesaplanmalıdır.

\[ `\text{Genel ortalama}`{=tex} =
`\frac{\text{Geçerli ürünlerin aktif işlem süreleri toplamı}}`{=tex}
{`\text{Geçerli tamamlanmış ürün sayısı}`{=tex}} \]

Örneğin bir personel 10, diğeri 50 ürün tamamladıysa iki personelin
ortalamasını eşit ağırlıkla ortalamak yanıltıcı olabilir.

### 3.5. Kategori karşılaştırması

Bir personelin süresi yalnızca diğer kategorilerle
karşılaştırılmamalıdır. Öncelikle aynı kategorinin uygun referans
süresiyle karşılaştırılmalıdır.

\[ `\text{Süre farkı (\%)}`{=tex} =
`\frac{\text{Personel ortalaması} - \text{Kategori referansı}}`{=tex}
{`\text{Kategori referansı}`{=tex}} `\times 100`{=tex} \]

-   Negatif değer: Referans süreden daha kısa işlem süresi.
-   Pozitif değer: Referans süreden daha uzun işlem süresi.

Bu değer tek başına başarı veya başarısızlık kararı değildir. Ürünlerin
zorluk seviyesi, arıza türü, parça bekleme ve kalite sonuçları da
dikkate alınmalıdır.

### 3.6. Tekrar işlem ve hata oranları

Önerilen temel tanımlar:

-   **Tekrar işlem oranı:** Tanımlanan dönemde tekrar işlem gerektiren
    ürün sayısı / ilgili dönemde tamamlanan ürün sayısı.
-   **İlk kontrolde başarılı tamamlama oranı:** İlk kontrolde doğru
    şekilde tamamlanan ürün sayısı / ilk kontrolü tamamlanan ürün
    sayısı.
-   **Personel kaynaklı hata oranı:** İnceleme sonucunda açıkça personel
    işlemine bağlanan hata sayısı / ilgili personelin tamamladığı ürün
    sayısı.

Tekrar işlem nedenleri mutlaka sınıflandırılmalıdır. Müşteri kaynaklı
iade, yeni arıza, eksik parça, yanlış ürün bilgisi ve personel kaynaklı
işlem hatası birbirinden ayrılmalıdır. Her tekrar işlem personel hatası
kabul edilmemelidir.

### 3.7. Örneklem yeterliliği

Az sayıda ürünle hesaplanan ortalamalar kesin performans kararı için
kullanılmamalıdır.

-   Her grafik ve tabloda tamamlanan ürün sayısı gösterilmelidir.
-   Örneklem azsa "Yetersiz veri" veya "Ön değerlendirme" etiketi
    kullanılmalıdır.
-   Minimum örneklem eşiği yönetim tarafından belirlenmeli ve raporlarda
    tutarlı uygulanmalıdır.
-   Bir personelin yalnızca bir veya iki ürüne dayalı sonucu, çok sayıda
    ürün işleyen personelle aynı kesinlikte sunulmamalıdır.

------------------------------------------------------------------------

## 4. Önerilen panel yerleşimi

Sayfa, yöneticiye önce genel durumu, ardından nedenleri inceleme olanağı
verecek sırada düzenlenmelidir.

### 4.1. Filtre alanı

Mevcut filtreler korunmalı ve tüm analizlerde tutarlı çalışmalıdır:

-   Tarih aralığı: Bugün, 7 gün, 30 gün, 90 gün, tümü veya özel tarih
    aralığı.
-   Kategori: Tüm kategoriler veya seçilen kategori.
-   Personel: Tüm personeller veya seçilen personel.
-   Gerekirse işlem durumu ve ürün tipi.

Filtrelerin hangi kartları, grafikleri ve tabloları etkilediği kullanıcı
açısından açık olmalıdır. Filtre değiştiğinde ekrandaki tüm ilgili
bileşenler aynı kapsamı kullanmalıdır.

### 4.2. Üst özet kartları

Önerilen kartlar:

  -----------------------------------------------------------------------
  Kart                                Açıklama
  ----------------------------------- -----------------------------------
  Tamamlanan ürün                     Seçili dönemde tamamlanan muayene /
                                      yenileme sayısı.

  Ortalama aktif işlem süresi         Tamamlanan ürünlerin ortalama fiilî
                                      işlem süresi.

  Tekrar işlem oranı                  Tanımlı tekrar işlem kapsamındaki
                                      ürünlerin oranı.

  Geciken ürün                        SLA veya hedef süreyi aşan açık
                                      ürün sayısı.
  -----------------------------------------------------------------------

İhtiyaç halinde eldeki / devam eden ürün sayısı ayrı bir operasyon kartı
olarak korunabilir. Ortalama kartında medyan veya P75 ikincil bilgi
olarak gösterilebilir.

### 4.3. Kategori bazlı performans

Kategori bazında aşağıdaki veriler sunulmalıdır:

-   Tamamlanan ürün sayısı
-   Ortalama aktif işlem süresi
-   Medyan aktif işlem süresi
-   P75 süre
-   Min--maks süre
-   Hedef / referans süre
-   Açık ve geciken ürün sayısı
-   Tekrar işlem oranı

Grafikte kategori ortalaması ile hedef süre yan yana
karşılaştırılabilir. Kategori seçildiğinde o kategoride işlem yapan
personellerin ortalamaları ve örneklem sayıları detay olarak
açılmalıdır.

### 4.4. Personel bazlı performans

Her personel için:

-   Tamamlanan ürün sayısı
-   Ortalama aktif işlem süresi
-   Medyan ve P75
-   Çalıştığı kategori sayısı
-   Kategori referanslarına göre süre farkı
-   Tekrar işlem oranı
-   Personel kaynaklı hata oranı
-   Üzerindeki aktif, bekleyen ve geciken ürün sayısı

Personel seçildiğinde o kişinin kategorilere göre performans ayrıntısı
görüntülenebilmelidir.

### 4.5. Kalite ve tekrar işlem analizi

Bu bölüm hız ile kaliteyi birlikte değerlendirmek için kullanılmalıdır.

Önerilen göstergeler:

-   İlk kontrolde başarılı tamamlama oranı
-   Tekrar işlem oranı
-   Personel kaynaklı hata oranı
-   Tekrar işlem nedenlerinin dağılımı
-   Kategori ve personel bazında tekrar işlem sayısı

Tekrar işlem verisi yoksa veya sorumluluk nedeni belirlenmemişse bu
değerler sıfır varsayılmamalı; "Veri yok" olarak gösterilmelidir.

### 4.6. İş yükü ve operasyon analizi

Personel başına aşağıdaki durumlar birlikte gösterilmelidir:

-   Üzerinde çalıştığı ürün sayısı
-   Henüz başlamadığı atanmış ürün sayısı
-   Beklemedeki ürün sayısı
-   Parça / depo bekleyen ürün sayısı
-   Tamamlanan ürün sayısı
-   Geciken ürün sayısı

Böylece yalnızca tamamlanan ürün adedine bakılarak iş yükü dengesi
hakkında yanlış çıkarım yapılması önlenir.

### 4.7. Anlık denetim tablosu

Mevcut "Eldeki / Geciken Ürünler" tablosu korunmalıdır. Önerilen
alanlar:

-   Durum
-   ERP seri numarası
-   Ürün adı ve kategorisi
-   Sorumlu personel
-   Atanma / başlangıç zamanı
-   Geçen toplam süre
-   Aktif işlem süresi
-   Bekleme süresi
-   Hedef / referans eşik
-   Gecikme nedeni
-   İşlem / kayıt detayına git

Tablo geciken ürünleri öne çıkarmalı; ancak gecikmenin personelden mi,
parça beklemesinden mi veya başka bir süreçten mi kaynaklandığını
göstermelidir.

### 4.8. İade ve sorumluluk analizi

İade gelen veya tekrar incelemeye alınan ürünlerde şu bilgiler
tutulmalıdır:

-   ERP seri numarası ve ürün
-   İlk işlemi yapan personel
-   Yeniden kontrolü yapan personel
-   İade / tekrar işlem nedeni
-   Hatanın sorumluluk sınıfı
-   Kalite sonucu
-   Açıklama ve kanıt / not
-   Tekrar işlem tarihi

Sorumluluk belirlenmemiş kayıtlar doğrudan personele atfedilmemelidir.

------------------------------------------------------------------------

## 5. Öncelikli grafik ve analiz listesi

  -----------------------------------------------------------------------
  Öncelik           Analiz            Amaç              Karar
  ----------------- ----------------- ----------------- -----------------
  P0                Kategori bazlı    Aynı kategoride   İlk sürümde
                    personel          personellerin     yapılmalı
                    karşılaştırması   sürelerini        
                                      kıyaslamak        

  P0                Personel bazlı    Bir personelin    İlk sürümde
                    kategori          farklı            yapılmalı
                    karşılaştırması   kategorilerdeki   
                                      performansını     
                                      görmek            

  P0                Aktif işlem /     Sürelerin neden   Grafiklerden önce
                    bekleme / toplam  uzadığını ayırmak veri temeli
                    çevrim süresi                       kurulmalı

  P0                Tekrar işlem ve   Hızın kalite      Veri alanları ve
                    hata oranı        pahasına olup     neden kodlarıyla
                                      olmadığını görmek geliştirilmeli

  P1                Medyan ve P75     Süre dağılımını   P0 sonrasında
                    analizi           ve uzun işlemleri 
                                      anlamak           

  P1                İş yükü ve        Personel          P0 sonrasında
                    bekleyen ürün     kapasitesi ve     
                    analizi           darboğazları      
                                      görmek            

  P2                Haftalık / aylık  Zaman içindeki    Veri hacmine göre
                    trend             gelişimi takip    
                                      etmek             

  P2                Kategori süre     Aynı ortalamaya   Veri hacmine göre
                    dağılımı          sahip farklı      
                                      dağılımları       
                                      ayırmak           
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 6. Kullanıcı etkileşimi ve detay inceleme akışı

Panel yalnızca statik grafiklerden oluşmamalıdır. Grafikler, ilgili
kayıtların ayrıntısına ulaşmayı sağlamalıdır.

### Önerilen etkileşimler

1.  **Kategori seçimi:** Seçilen kategoriye ait personel
    karşılaştırması, süre istatistikleri ve geciken ürünler filtrelenir.
2.  **Personel seçimi:** Seçilen personelin kategori bazlı süreleri,
    kalite sonuçları ve iş yükü gösterilir.
3.  **Grafik sütununa tıklama:** İlgili kategori / personel / tarih
    kapsamındaki ürün kayıtları açılır.
4.  **Geciken ürün sayısına tıklama:** Gecikmiş ürünlerin detay
    tablosuna gidilir.
5.  **Tekrar işlem oranına tıklama:** Tekrar işlem kayıtları ve
    nedenleri listelenir.
6.  **Tarih aralığı değiştirme:** Tüm ilişkili metrikler aynı tarih
    aralığına göre yeniden hesaplanır.
7.  **Düşük örneklem:** Yetersiz örneklem uyarısı ve ürün sayısı
    gösterilir.

### Hedef süre yönetimi

Mevcut kategori bazlı hedef süre girişi korunabilir. Ancak:

-   Hedef süre kategori bazında tanımlanmalıdır.
-   Hedefin aktif işlem süresine mi yoksa toplam çevrim süresine mi
    uygulandığı açıkça belirtilmelidir.
-   Hedef değişiklikleri yetkili kullanıcılarla sınırlandırılmalıdır.
-   Hedefin kim tarafından, ne zaman değiştirildiği kayıt altına
    alınmalıdır.
-   Hedef değişikliği geçmiş raporları geriye dönük değiştirmemelidir;
    raporun hangi hedef sürümünü kullandığı izlenebilmelidir.

------------------------------------------------------------------------

## 7. Veri modeli ve kayıt gereksinimleri

Bu bölüm mevcut backend'in yeniden yazılmasını değil, analizlerin
güvenilir çalışması için mevcut kayıtlarda bulunması gereken veri
alanlarını tarif eder. Alanlar mevcut sistemde varsa yeniden
oluşturulmamalı; eksik olanlar mevcut mimariye uygun şekilde
eklenmelidir.

### 7.1. Ürün kalite kontrol kaydı

  -----------------------------------------------------------------------
  Alan                                Açıklama
  ----------------------------------- -----------------------------------
  Product / Serial ID                 Ürün veya seri numarası referansı

  Category ID                         Ürünün işlem anındaki kategorisi

  Assigned User ID                    Sorumlu personel

  Assigned At                         Atanma zamanı

  Started At                          Fiilî işlem başlangıcı

  Completed At                        Tamamlanma zamanı

  Status                              Atandı, işlemde, beklemede,
                                      tamamlandı, iptal vb.

  Active Duration                     Hesaplanan aktif işlem süresi

  Waiting Duration                    Hesaplanan bekleme süresi

  Total Cycle Duration                Tanımlı başlangıç ve bitiş
                                      arasındaki süre

  Quality Result                      Kontrol / kalite sonucu

  Rework Required                     Tekrar işlem gerekip gerekmediği

  Rework Reason                       Tekrar işlem nedeni

  Responsibility Type                 Personel, müşteri, ürün, parça /
                                      depo, belirsiz vb.
  -----------------------------------------------------------------------

### 7.2. İşlem ve bekleme olayları

Tek bir başlangıç ve bitiş alanı, ara beklemeleri doğru hesaplamak için
yeterli olmayabilir. Bu nedenle olay geçmişi veya eşdeğer bir mekanizma
önerilir.

  Alan            Açıklama
  --------------- -----------------------------------------------------
  Event ID        Olay kimliği
  QC Record ID    İlgili kalite kontrol kaydı
  Event Type      Başlangıç, duraklatma, devam, tamamlanma, atama vb.
  Event At        Olay zamanı
  Reason Code     Bekleme / duraklatma nedeni
  Actor User ID   Olayı gerçekleştiren kullanıcı
  Note            İsteğe bağlı açıklama

Bekleme nedenleri standart kodlarla tutulmalıdır. Örnek: parça
bekleniyor, depo onayı bekleniyor, yönetici onayı bekleniyor, teknik
inceleme bekleniyor, diğer.

### 7.3. Hedef süre kaydı

  Alan              Açıklama
  ----------------- ---------------------------------------
  Category ID       Hedefin ait olduğu kategori
  Target Duration   Hedef süre
  Duration Type     Aktif işlem veya toplam çevrim süresi
  Effective From    Geçerlilik başlangıcı
  Effective To      Geçerlilik bitişi
  Updated By        Değişikliği yapan kullanıcı
  Updated At        Değişiklik zamanı

Hedef süre geçmişi saklanmalıdır. Yeni hedef belirlenmesi geçmişte
tamamlanmış işlemlerin değerlendirme standardını sessizce
değiştirmemelidir.

### 7.4. Tekrar işlem kaydı

  Alan                  Açıklama
  --------------------- -----------------------------------------
  QC Record ID          İlk kalite kontrol kaydı
  Rework At             Tekrar işlem tarihi
  Rework Reason         Tekrar işlem nedeni
  Responsibility Type   Sorumluluk sınıfı
  Responsible User ID   Yalnızca doğrulanmışsa sorumlu personel
  Outcome               Tekrar işlem sonucu
  Note                  Açıklama

------------------------------------------------------------------------

## 8. İş kuralları ve dikkat edilmesi gereken durumlar

1.  İptal edilen veya tamamlanmamış kayıtlar tamamlanan ürün
    ortalamasına dahil edilmemelidir.
2.  Bekleme süresi aktif işlem süresine eklenmemelidir.
3.  Aynı ürünün tekrar açılması, iş kuralı belirlenmeden yeni ve
    bağımsız ürün gibi sayılmamalıdır.
4.  Tekrar işlem oranının pay ve paydası açıkça tanımlanmalıdır. Dönem
    içinde tamamlanan ürünlerden hangilerinin takip edildiği raporda
    tutarlı olmalıdır.
5.  Kategori değişmişse işlem anındaki kategori mi yoksa güncel kategori
    mi kullanılacağı belirlenmelidir. Performans raporlarında işlem
    anındaki kategori genellikle daha tutarlı bir referanstır.
6.  Personel değişikliği veya iş devri varsa aktif sürelerin hangi
    personele yazılacağı açıkça tanımlanmalıdır. Mümkünse aktif süre
    personel bazında olaylardan hesaplanmalıdır.
7.  Birden fazla personelin birlikte çalıştığı ürünlerde süre ve
    sorumluluk dağıtımı için ayrı kural belirlenmelidir.
8.  Eksik zaman damgaları veya negatif süreler sessizce düzeltilmemeli;
    veri kalitesi uyarısı oluşturulmalıdır.
9.  Çok uzun veya çok kısa süreli kayıtlar otomatik silinmemelidir. Önce
    doğrulama ve istisna incelemesi yapılmalıdır.
10. Personel karşılaştırmaları kategori zorluğu ve ürün tipi farklarını
    dikkate almalıdır.
11. Düşük örneklemli veriler kesin sıralama veya performans kararı için
    kullanılmamalıdır.
12. Personel kaynaklı hata, yalnızca incelenip doğrulanmış sorumluluk
    kaydı varsa personele yazılmalıdır.

------------------------------------------------------------------------

## 9. Geliştirme aşamaları

Mevcut ERP altyapısının kullanılacağı varsayımıyla geliştirme, ölçüm
temelinden başlayarak aşamalı yürütülmelidir.

### Aşama 1 -- Mevcut veri ve hesaplamaların denetlenmesi

**Amaç:** Şu an ekranda görülen metriklerin nasıl üretildiğini anlamak.

Görevler: - Ortalama ve medyan hesaplarının mevcut sorgu / kodlarını
incele. - Sürelerin hangi başlangıç ve bitiş zamanlarından
hesaplandığını doğrula. - Bekleme sürelerinin aktif süreye dahil edilip
edilmediğini kontrol et. - İptal, tekrar açılma ve personel devri
durumlarını incele. - Örnek kayıtları ham zaman damgalarıyla
karşılaştır. - Ortalama ile medyan arasındaki büyük farkın nedenini
bul. - Mevcut filtrelerin tüm kart ve grafiklerde aynı şekilde uygulanıp
uygulanmadığını doğrula.

**Çıktı:** Mevcut veri alanları, hesaplama kuralları, eksikler ve veri
kalitesi sorunlarını içeren kısa denetim raporu.

### Aşama 2 -- Ölçüm modelinin netleştirilmesi

**Amaç:** Aktif süre, bekleme süresi, toplam çevrim süresi ve tekrar
işlem tanımlarını kesinleştirmek.

Görevler: - İşlem başlangıç / duraklatma / devam / tamamlanma olaylarını
tanımla. - Bekleme nedenlerini standartlaştır. - Personel değişiminde
süre sahipliğini belirle. - Tekrar işlem ve sorumluluk nedenlerini
sınıflandır. - Kategori hedef süresinin hangi süre türüne uygulanacağını
kararlaştır. - Minimum örneklem kuralını yönetimle belirle.

**Çıktı:** Onaylanmış metrik sözlüğü ve iş kuralları.

### Aşama 3 -- Veri altyapısı ve hesaplamalar

**Amaç:** Panelin güvenilir veriyle beslenmesini sağlamak.

Görevler: - Eksik olay / zaman kayıtlarını mevcut backend mimarisine
uygun biçimde ekle. - Aktif ve bekleme sürelerini hesapla. - Ortalama,
medyan, P75, min--maks değerlerini üret. - Kategori ve personel
kırılımlarında ağırlıklı ortalamaları doğrula. - Tekrar işlem ve hata
oranlarının hesaplamalarını ekle. - Hedef süre geçmişini ve değişiklik
kaydını oluştur. - Veri tutarsızlıkları için kontrol mekanizmaları ekle.

**Çıktı:** Test edilmiş metrik servisleri / sorguları ve doğrulanmış
örnek raporlar.

### Aşama 4 -- Öncelikli analizlerin geliştirilmesi

**Amaç:** Yönetim için en önemli karşılaştırmaları sunmak.

Görevler: - Kategori bazlı personel karşılaştırma grafiğini geliştir. -
Personel bazlı kategori karşılaştırma görünümünü geliştir. - Kategori
ortalaması ile hedef süreyi karşılaştır. - Personel süre farkı yüzdesini
göster. - Grafiklerde tamamlanan ürün sayısını göster. - Düşük örneklem
uyarısı ekle. - Grafiklerden detay kayıtlarına geçişi sağla.

**Çıktı:** Kategori ve personel performans analizleri.

### Aşama 5 -- Kalite ve operasyon analizleri

**Amaç:** Süre performansını kalite ve iş yükü ile birlikte
değerlendirmek.

Görevler: - Tekrar işlem oranı ve neden dağılımını ekle. - İlk kontrolde
başarılı tamamlama oranını ekle. - Personel kaynaklı hata oranını
yalnızca doğrulanmış kayıtlardan hesapla. - Personel başına aktif,
bekleyen ve geciken ürün sayılarını göster. - Parça / depo bekleyen
ürünleri ayrı göster. - Anlık denetim tablosunu yeni süre alanlarıyla
geliştir.

**Çıktı:** Kalite ve operasyon yönetim bölümleri.

### Aşama 6 -- Doğrulama ve kullanıcı kabulü

**Amaç:** Raporların gerçek operasyonu doğru temsil ettiğini doğrulamak.

Görevler: - Bilinen örnek kayıtlarla süre hesaplarını elle
karşılaştır. - Farklı ürün adetlerine sahip personellerde ağırlıklı
ortalamayı test et. - Bekleme süresi bulunan ürünleri test et. - Birden
fazla bekleme aralığı olan ürünleri test et. - Personel devri ve tekrar
işlem senaryolarını test et. - Filtrelerin tüm bileşenlere etkisini test
et. - Düşük örneklem ve veri eksikliği durumlarını test et. - Kalite
kontrol yöneticisi ve ilgili personellerden ekran geri bildirimi al.

**Çıktı:** Kabul testleri, bulunan sorunlar ve canlıya geçiş onayı.

------------------------------------------------------------------------

## 10. Kabul kriterleri

Geliştirme tamamlandığında aşağıdaki koşullar sağlanmalıdır:

-   [ ] Kategori bazlı ortalama, medyan ve P75 değerleri doğru
    hesaplanıyor.
-   [ ] Kategori ortalaması, ürün adetleri dikkate alınarak
    hesaplanıyor.
-   [ ] Seçilen kategoride personel bazlı süreler ve ürün sayıları
    görülebiliyor.
-   [ ] Seçilen personelin kategori bazlı performansı görülebiliyor.
-   [ ] Personel süre farkı doğru referans kategoriye göre hesaplanıyor.
-   [ ] Aktif işlem süresi ile bekleme süresi birbirinden ayrılıyor.
-   [ ] Toplam çevrim süresinin başlangıç ve bitiş tanımı açık.
-   [ ] Tekrar işlem nedenleri sınıflandırılabiliyor.
-   [ ] Personel kaynaklı hata oranı doğrulanmamış kayıtlardan
    üretilmiyor.
-   [ ] Aktif, bekleyen, parça bekleyen ve geciken ürünler
    ayrıştırılabiliyor.
-   [ ] Tüm kart, grafik ve tablolar aynı filtre kapsamını kullanıyor.
-   [ ] Her performans metriğinde örneklem sayısı görülebiliyor.
-   [ ] Yetersiz örneklem durumunda kesin performans yorumu yapılmıyor.
-   [ ] Grafiklerden ilgili ürün / işlem detaylarına ulaşılabiliyor.
-   [ ] Hedef süre değişiklikleri kullanıcı ve zaman bilgisiyle kayıt
    altına alınıyor.
-   [ ] Geçmiş raporların hedef süre değişiminden etkilenmesi önleniyor.
-   [ ] Mevcut ortalama--medyan tutarsızlığının nedeni açıklanmış ve
    düzeltilmiş.

------------------------------------------------------------------------

## 11. Önerilen nihai sayfa hiyerarşisi

1.  **Filtreler:** Tarih, kategori, personel.
2.  **Genel özet:** Tamamlanan ürün, ortalama aktif süre, tekrar işlem
    oranı, geciken ürün.
3.  **Kategori performansı:** Kategori ortalaması, hedef, dağılım ve
    personel karşılaştırması.
4.  **Personel performansı:** Personel bazında süre, kategori farkı,
    kalite ve örneklem bilgisi.
5.  **Kalite analizi:** İlk kontrolde başarı, tekrar işlem, hata
    nedenleri.
6.  **Operasyon analizi:** Aktif iş, bekleyen iş, gecikme ve parça
    bekleme.
7.  **Anlık denetim:** Ürün bazında gecikme ve sorumluluk detayları.
8.  **Hedef süre yönetimi:** Kategori hedefleri ve değişiklik geçmişi.
9.  **İade / tekrar işlem kayıtları:** Neden ve sorumluluk analizi.

------------------------------------------------------------------------

## 12. Sonuç ve yönetimsel öneri

Bu geliştirmede öncelik daha fazla grafik eklemek değil, mevcut verinin
doğru ölçülmesini ve doğru yorumlanmasını sağlamaktır.

İlk olarak aktif işlem ve bekleme süreleri ayrıştırılmalı; ardından
kategori ve personel karşılaştırmaları güvenilir metriklerle
oluşturulmalıdır. Sonraki aşamada tekrar işlem, kalite sonucu ve iş yükü
analizleri eklenmelidir.

**Nihai hedef:** Yönetici, paneli açtığında yalnızca kimin hızlı
çalıştığını değil; kimin hangi kategoride, hangi iş yükü altında, ne
kadar sürede ve hangi kalite sonucuyla çalıştığını görebilmelidir.

Bu yaklaşım personelleri yalnızca hız üzerinden sıralamayı önler;
operasyonel darboğazları, eğitim ihtiyaçlarını, süreç iyileştirme
fırsatlarını ve gerçek performans farklılıklarını daha sağlıklı biçimde
ortaya çıkarır.
