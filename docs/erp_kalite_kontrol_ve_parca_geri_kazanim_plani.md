# ERP Kalite Kontrol, Onarım ve Hurda Parça Geri Kazanım Sistemi

**Doküman türü:** Fonksiyonel ve teknik analiz / geliştirme planı\
**Kapsam:** Mevcut ERP sistemine entegre edilecek kalite kontrol,
onarım, hurda ayrıştırma ve geri kazanılmış parça stok yönetimi modülü\
**Durum:** Ön tasarım -- mevcut ERP şeması ve iş kurallarıyla
doğrulanmalı

------------------------------------------------------------------------

## 1. Amaç ve kapsam

Bu geliştirme ile ERP sistemine, ürünlerin kalite kontrolünü parça veya
fonksiyon bazında gerçekleştiren; gerekli durumlarda onarım için depodan
parça talep eden; tamir edilemeyen ürünleri ayrıştırarak kullanılabilir
parçalarını geri kazanan ve bu parçaları stokta izlenebilir şekilde
yöneten bir süreç kazandırılması amaçlanmaktadır.

Sistem üç ana iş ihtiyacını karşılamalıdır:

1.  **Kalite kontrol:** Ürünün genel durumu ve gerekiyorsa
    bileşenlerinin durumu değerlendirilir.
2.  **Onarım:** Değişmesi gereken parçalar depodan talep edilir, teslim
    ve kullanım işlemleri kaydedilir.
3.  **Parça geri kazanımı:** Hurda olarak ayrılan ürünlerden
    kullanılabilir parçalar sökülür, kontrol edilir ve uygun onaylardan
    sonra stoğa alınır.

Bu modül mevcut ERP'deki ürün kartları, kullanıcı/rol yönetimi, depo ve
stok hareketleriyle entegre çalışmalıdır. Mevcut altyapıda zaten bulunan
işlevler yeniden geliştirilmemeli; mümkün olduğunca mevcut servisler ve
tablolar kullanılmalıdır.

### 1.1 Kapsam dahilindeki işler

-   Ürün bazında kalite kontrol yöntemi tanımlama
-   Ürün kalite kontrol şema kartı oluşturma ve sürümleme
-   Mevcut ürün görsellerinden AI destekli şema taslağı oluşturma
-   Şema üzerinde numaralandırılmış parça alanları ve altta eşleşen
    parça listesi
-   Şema ve parça bilgilerinin yetkili personelce düzenlenmesi ve
    onaylanması
-   Barkod/SKU/EAN ile kalite kontrol kaydı açılması
-   Parça bazlı kusur işaretleme, fotoğraf ve açıklama ekleme
-   Fonksiyonel test sonuçlarının kaydı
-   Kalite derecesi ve ürünün yönlendirileceği raf/depo konumu
-   Onarım parçası talebi, stok rezervasyonu, teslim ve tüketim kaydı
-   Hurda ayrıştırma ve geri kazanılmış parça kaydı
-   Geri kazanılan parçaların kalite kontrolü, karantina/onay ve stok
    girişi
-   Ürün, parça, onarım ve stok geçmişinin izlenmesi
-   Raporlama ve denetim kayıtları

### 1.2 Kapsam dışı veya sonraki faza bırakılabilecek işler

-   AI'nın ürettiği şemayı insan onayı olmadan doğrudan kullanıma açması
-   AI'nın yalnızca dış fotoğrafa bakarak görünmeyen iç parçaları kesin
    bilgi gibi tanımlaması
-   İlk sürümde otomatik robotik söküm veya fiziksel cihaz kontrolü
-   ERP'nin mevcut ürün/depo/stok altyapısının baştan yazılması
-   Her küçük vida, somun veya bağlantı elemanının varsayılan olarak
    şemaya eklenmesi
-   AI'nın kalite derecesini tek başına ve denetimsiz biçimde
    belirlemesi

------------------------------------------------------------------------

## 2. Temel tasarım ilkeleri

1.  **Ürün kartı ile kalite kontrol şeması ayrı kavramlardır.** Ürün
    kartı ticari/ana ürün bilgisini; şema ise ürünün kontrol edilecek
    anlamlı bileşenlerini tanımlar.
2.  **Her ürün şemaya ihtiyaç duymaz.** Ürünün niteliğine göre parça
    bazlı, fonksiyonel veya karma kontrol yöntemi seçilir.
3.  **Şemadaki her bileşen stok kartı olmak zorunda değildir.** Kalite
    kontrol amacıyla gösterilen bileşen ile stokta miktarı takip edilen
    malzeme birbirinden ayrılmalıdır.
4.  **Şemadaki numara ile bileşen kimliği farklıdır.** Görseldeki numara
    sunum/yerleşim etiketidir; veritabanındaki değişmeyen bileşen
    kimliği ise gerçek referanstır.
5.  **AI taslak üretir, yetkili personel doğrular.** AI çıktısı gerçek
    teknik doküman veya doğrulanmış parça kataloğu olarak kabul
    edilmemelidir.
6.  **Stok hareketleri mevcut ERP stok mekanizmasından yapılır.** Geri
    kazanım için paralel ve bağımsız bir stok defteri
    oluşturulmamalıdır.
7.  **Her stok hareketi izlenebilir olmalıdır.** Kaynak ürün, kalite
    kontrol, hurda ayrıştırma veya onarım işlemiyle ilişki kurulmalıdır.
8.  **İşlemler denetlenebilir olmalıdır.** Kim, ne zaman, hangi parçayı
    değiştirdi, söktü, test etti, onayladı ve stoğa aldı bilgileri
    tutulmalıdır.
9.  **Şema sürümlenmelidir.** Yeni şema eski kalite kontrol kayıtlarının
    görsel ve bileşen anlamını değiştirmemelidir.
10. **Kritik stok işlemleri atomik ve idempotent olmalıdır.** Aynı onay
    isteğinin tekrar gönderilmesi çift stok hareketi oluşturmamalıdır.

------------------------------------------------------------------------

## 3. Ürün kalite kontrol yöntemleri

ERP ürün kartına veya onunla ilişkili kalite kontrol ayarına bir
`QualityControlMethod` alanı eklenmesi önerilir.

  -----------------------------------------------------------------------
  Yöntem                  Kullanım                Ekran davranışı
  ----------------------- ----------------------- -----------------------
  `COMPONENT_BASED`       Birden fazla anlamlı,   Numaralı ürün şeması ve
                          değiştirilebilir veya   parça kontrol listesi
                          geri kazanılabilir      
                          bileşeni bulunan        
                          ürünler                 

  `FUNCTIONAL`            RAM gibi tek parça      Fonksiyonel test ve
                          olarak değerlendirilen  fiziksel durum formu
                          veya parça bazında      
                          ayrıştırılması anlamlı  
                          olmayan ürünler         

  `HYBRID`                Hem genel fonksiyon     Test formu ve numaralı
                          testi hem de bileşen    şema birlikte
                          kontrolü gereken        
                          ürünler                 
  -----------------------------------------------------------------------

Bu sınıflandırma ürün kategorisine göre varsayılan değer alabilir; ancak
istisnalar ürün bazında yetkili kullanıcı tarafından
değiştirilebilmelidir.

### 3.1 Parça bazlı kontrol

Örnek: Kahve makinesi veya Kärcher SC 3 EasyFix.

-   Ürün barkodu okutulur.
-   Aktif ve onaylanmış kalite kontrol şeması açılır.
-   Personel görseldeki numaralı bileşene tıklar veya alt listedeki
    bileşeni seçer.
-   Bileşenin durumunu, kusurunu ve gerekiyorsa açıklama/fotoğrafını
    kaydeder.
-   Kontrol sonunda ürünün genel kalite kararı verilir.

### 3.2 Fonksiyonel kontrol

Örnek: RAM.

-   Barkod okutulur.
-   Ürüne tanımlanmış test adımları görüntülenir.
-   Çalışıyor/çalışmıyor gibi sonuçlar ve gerekiyorsa test değeri, test
    cihazı, test tarihi kaydedilir.
-   Ürünün fiziksel durumu ve genel kalite derecesi belirlenir.
-   Parça şeması gösterilmez.

### 3.3 Karma kontrol

Örnek: Laptop.

-   Açılma, ekran, bağlantı veya diğer fonksiyon testleri yürütülür.
-   Gerekli görülen değiştirilebilir bileşenler şema üzerinden
    değerlendirilir.
-   Fonksiyon testi ve bileşen sonuçları tek kalite kontrol kaydında
    birleştirilir.

------------------------------------------------------------------------

## 4. Ürün Kalite Kontrol Şema Kartı

### 4.1 Görsel formatı

Şema, kullanıcının sağladığı Kärcher SC 3 EasyFix örneğindeki düzene
uygun olmalıdır:

1.  Üst bölümde marka, ürün adı ve model bilgisi.
2.  Orta bölümde ana ürün ve/veya anlamlı bileşenlerin ayrıştırılmış
    görünüşü.
3.  Her bileşene bağlı, okunaklı bir numara/etiket ve işaretleme
    çizgisi.
4.  Alt bölümde aynı numaralarla eşleşen parça listesi.
5.  Ana bileşenler harf veya grup kodlarıyla; alt bileşenler `A1`, `A2`,
    `B1` gibi kodlarla gösterilebilir.
6.  Küçük vida ve benzeri elemanlar ancak işletme için ayrı takip değeri
    varsa dahil edilir.

Görsel numaraları yalnızca gösterim amaçlıdır. Örneğin `A1` etiketi,
veritabanında değişmeyen `ComponentId` ile eşleştirilir.

### 4.2 Şema kartı alanları

-   Şema kimliği
-   ERP ürün kimliği
-   Şema adı
-   Şema sürüm numarası
-   Şema durumu: Taslak / İncelemede / Onaylandı / Arşivlendi
-   Kontrol yöntemi
-   Kaynak ürün görseli veya görselleri
-   Oluşturulan şema görseli
-   AI üretim/analiz kaydı
-   Oluşturan kullanıcı ve tarih
-   Onaylayan kullanıcı ve tarih
-   Geçerlilik başlangıç/bitiş bilgileri (gerekiyorsa)

### 4.3 Bileşen kartı alanları

-   Değişmeyen bileşen kimliği
-   Bileşen adı
-   Bileşen kodu
-   Açıklama
-   Ürün-şema ilişkisi
-   Görseldeki etiket (ör. `A1`)
-   Görseldeki işaretleme alanı/koordinatları
-   Ayrılabilir/değiştirilebilir bilgisi
-   Geri kazanıma uygunluk
-   Stok takibi gerekip gerekmediği
-   İlişkili ERP stok kartı (varsa)
-   Test gerekliliği
-   Aktif/pasif durumu

Aynı bileşen birden fazla ürün modelinde kullanılabiliyorsa ortak
bileşen kartı kullanılabilir. Ancak ürün üzerindeki konum, şema etiketi
ve uyumluluk ilişkisi ürün/şema bazında tutulmalıdır.

### 4.4 Şema sürümleme

Onaylanmış bir şema doğrudan üzerine yazılarak değiştirilmemelidir.

-   Değişiklikte yeni taslak sürüm oluşturulur.
-   Eski kalite kontrol kayıtları kullandıkları şema sürümüne bağlı
    kalır.
-   Yeni sürüm yetkili personel tarafından onaylanır.
-   Yeni kontrollerde varsayılan olarak aktif sürüm kullanılır.
-   Eski sürüm gerektiğinde geçmiş kayıtları incelemek için erişilebilir
    kalır.

------------------------------------------------------------------------

## 5. AI destekli şema üretim süreci

### 5.1 Girdi

AI iş akışına mümkün olduğunca şu veriler sağlanır:

-   ERP ürün adı
-   Marka
-   Model
-   EAN/GTIN/SKU veya üretici ürün kodu
-   Ürün kategorisi
-   ERP'deki mevcut ürün fotoğrafı
-   Varsa ek ürün fotoğrafları
-   Varsa ürün açıklaması ve teknik özellikleri

Tek fotoğraf çoğu üründe yalnızca dış bileşenleri gösterir. Fotoğrafta
görünmeyen pompa, elektronik kart veya iç mekanizma gibi parçalar
yalnızca görüntüden güvenilir biçimde tespit edilemez.

### 5.2 AI iş akışı

**Adım 1 -- Kontrol yöntemi önerisi**

AI, ürünün parça bazlı, fonksiyonel veya karma kontrol için uygun
olduğuna dair öneri üretir. Nihai seçim yetkili kullanıcı tarafından
onaylanır.

**Adım 2 -- Görsel analiz**

AI fotoğrafta görülebilen ana bileşenleri tespit eder. Görünmeyen iç
bileşenleri kesin bilgi gibi sunmaz.

**Adım 3 -- Parça listesi taslağı**

AI, anlamlı ve kontrol/onarım/geri kazanım açısından faydalı bileşenleri
listeler. Her bileşen için: - Önerilen ad - Açıklama - Görselde
gözlemlenme durumu - Tahmin/güven bilgisi - Değiştirilebilirlik
önerisi - Geri kazanım önerisi - Stok takibi önerisi

üretir.

**Adım 4 -- Görsel üretimi**

Görsel üretim modeli, ürün fotoğrafı ve doğrulanmış/aday bileşen
listesiyle patlatılmış görünüş taslağı oluşturur. Gerçek ürüne ait
olmayan parçaları eklememesi açıkça istenir; ancak modelin bu talimata
her zaman uyacağı varsayılmaz.

**Adım 5 -- Görsel ile parça verisinin eşleştirilmesi**

AI tarafından üretilen görselin içindeki metin ve numaralara tek başına
güvenilmemelidir. Tercih edilen yaklaşım: - AI temiz, numarasız veya
minimum işaretli bileşen görseli üretir. - ERP, onaylanmış bileşen
verilerinden etiketleri ve bağlantı çizgilerini kendisi yerleştirir. -
Alt parça listesi veritabanından oluşturulur. - Her işaretleme alanı bir
`ComponentId` ile eşleştirilir.

Bu yöntem numara yazım hatalarını ve görsel/listedeki uyuşmazlıkları
azaltır.

**Adım 6 -- Yetkili incelemesi**

Yetkili personel: - Parça adlarını düzenler. - Eksik veya gereksiz
parçaları ekler/siler. - Parça kodlarını ve stok kartı ilişkilerini
belirler. - Görseldeki işaretleme noktalarını düzenler. - Geri kazanım
ve stok takibi seçeneklerini belirler. - Şemayı onaylar veya reddeder.

### 5.3 AI güvenlik ve doğruluk kuralları

-   AI'nın ürettiği bileşen listesi taslaktır.
-   Dış fotoğraftan görünmeyen iç parçalar doğrulanmadan
    kullanılmamalıdır.
-   Ürün modeli belirsizse AI bunu açıkça belirtmelidir.
-   Birbiriyle karıştırılabilecek model varyantları için otomatik şema
    eşleştirmesi yapılmamalıdır.
-   AI tarafından önerilen stok kodu doğrudan oluşturulmamalıdır.
-   Şema onaylanmadan kalite kontrol personelinin kullanımına
    açılmamalıdır.
-   AI sağlayıcısına gönderilen ürün verisi ve görseller için şirketin
    veri güvenliği kuralları uygulanmalıdır.
-   Model, prompt, girdi görseli, çıktı ve onay bilgileri gerektiği
    ölçüde denetim amacıyla saklanmalıdır.

------------------------------------------------------------------------

## 6. Kalite kontrol iş akışı

### 6.1 Kontrol kaydı açma

1.  Kalite kontrol personeli ürün barkodunu okutur.
2.  ERP barkod/SKU/EAN üzerinden ürün kartını bulur.
3.  Ürünün kontrol yöntemi belirlenir.
4.  Daha önce onaylanmış şema varsa ilgili sürüm açılır.
5.  Şema yoksa ürün, işletme kuralına göre şema hazırlama veya
    fonksiyonel kontrol akışına yönlendirilir. Onaysız AI taslağıyla
    kontrol tamamlanmaz.
6.  Yeni kalite kontrol kaydı oluşturulur.

### 6.2 Parça durumlarının kaydı

Her bileşen için bir veya birden fazla kusur seçilebilir. Örnek
durumlar:

-   Sağlam
-   Eksik
-   Kırık
-   Çizik
-   Deforme
-   Çalışmıyor
-   Değiştirilmeli
-   Kontrol edilemedi

Durum sözlüğü işletme tarafından yapılandırılabilir olmalıdır. Kusur
tipi ile işlem kararı birbirinden ayrı tutulmalıdır. Örneğin "çizik" bir
kusur; "onarım", "parça değişimi" veya "kabul" ise işlem kararıdır.

Her sonuçta gerektiğinde açıklama, fotoğraf, miktar ve kontrol notu
tutulur.

### 6.3 Genel kalite kararı

İşletme kalite derecelerini ve kurallarını kendisi tanımlamalıdır.
A/B/C/D örneği kullanılabilir; ancak derecelerin anlamı ve hangi işlemi
tetiklediği yönetilebilir olmalıdır.

Örnek kararlar: - Satışa/rafa uygun - Kozmetik kusurlu - Onarım
gerekli - Yeniden kontrol gerekli - Hurda ayrıştırmaya gönder - Doğrudan
hurda

Kalite derecesi, ürünün yönlendirileceği depo/raf konumuyla
ilişkilendirilebilir. Raf yerleşimi ancak gerekli onaylar
tamamlandığında yapılmalıdır.

------------------------------------------------------------------------

## 7. Onarım ve depodan parça talep süreci

### 7.1 Talep oluşturma

Kalite kontrol personeli değişmesi gereken bileşen için parça talebi
oluşturur.

Talep kalemlerinde: - İlgili kalite kontrol kaydı - Ürün - Bileşen
kimliği ve parça kodu - İstenen stok kartı - Miktar - Talep nedeni -
Öncelik - Talep eden kullanıcı - Talep tarihi

bulunmalıdır.

### 7.2 Depo süreci

1.  Depo personeli açık talepleri görür.
2.  İstenen stok kartının kullanılabilir miktarını kontrol eder.
3.  Uygunsa stok rezervasyonu oluşturulur.
4.  Parça hazırlanır ve kalite kontrol personeline teslim edilir.
5.  Teslim alan ve teslim eden bilgileri kaydedilir.
6.  Teslim onayında mevcut ERP stok çıkış mekanizması kullanılır.
7.  Talep karşılanamazsa kısmi karşılama, bekleme, alternatif parça veya
    iptal seçenekleri uygulanır.

**Stok ilkesi:** Talep açıldığında fiziksel stoktan çıkış yapılmaz.
Uygun sistem varsa miktar rezerve edilir. Gerçek stok çıkışı, ERP'nin
tanımlı teslim/çıkış onay noktasında yapılır. Rezervasyon ve çıkışın
kesin tetikleme anı mevcut ERP'nin stok politikasıyla uyumlu hale
getirilmelidir.

### 7.3 Onarımın tamamlanması

Kalite kontrol personeli: - Kullanılan parçayı ve miktarı kaydeder. -
Parçanın hangi stok hareketiyle karşılandığını ilişkilendirir. - Sökülen
eski parçanın durumunu belirler. - Onarım açıklamasını ekler. - Gerekli
testleri tekrar yapar. - Son kalite kararını verir.

Onarımda sökülen eski bileşen hurda veya geri kazanım sürecine
yönlendirilebilir.

------------------------------------------------------------------------

## 8. Hurda ayrıştırma ve parça geri kazanım süreci

Bir ürün hurda olarak değerlendirildiğinde doğrudan stok girişi
yapılmamalıdır. Önce ayrı bir hurda ayrıştırma kaydı açılmalıdır.

### 8.1 Ayrıştırma adımları

1.  Kalite kontrol kaydında hurda kararı verilir.
2.  Yetkili akışla hurda ayrıştırma emri açılır.
3.  Ürünün onaylı kalite kontrol şeması görüntülenir.
4.  Personel söktüğü bileşenleri tek tek seçer.
5.  Her bileşen için sökülen miktar ve fiziksel durum kaydedilir.
6.  Gerekli fonksiyon/sağlamlık testi yapılır.
7.  Parça kullanılabilir, test bekliyor veya kullanılamaz olarak
    sınıflandırılır.
8.  Geri kazanıma uygun parçalar onay bekleyen alana/karantina
    lokasyonuna alınır.
9.  Yetkili onayından sonra uygun stok kartına stok girişi yapılır.
10. Kullanılamaz parçalar hurda/bertaraf sürecine yönlendirilir.

### 8.2 Geri kazanım durumları

  -----------------------------------------------------------------------
  Durum                   Açıklama                Stok etkisi
  ----------------------- ----------------------- -----------------------
  `REMOVED`               Üründen söküldü         Henüz kullanılabilir
                                                  stok değil

  `PENDING_TEST`          Test bekliyor           Karantina/bekleme
                                                  lokasyonu

  `APPROVED`              Test edildi ve          Stok girişine uygun
                          onaylandı               

  `REJECTED`              Kullanılamaz            Geri kazanım stoğuna
                                                  girmez

  `POSTED`                Stok girişi tamamlandı  Mevcut ERP stok
                                                  miktarına dahil

  `CANCELLED`             İşlem iptal edildi      İptal/ters kayıt
                                                  kuralları uygulanır
  -----------------------------------------------------------------------

### 8.3 Geri kazanılmış stok yaklaşımı

Tercih edilen yaklaşım, mevcut stok kartı ve stok hareketi altyapısını
kullanarak geri kazanım kaynağını ayrı izlemektir.

İlk seçenek: - Aynı fiziksel parça için mevcut stok kartı kullanılır. -
Stok hareketinde kaynak türü `RECOVERED` olarak işaretlenir. - Kaynak
hurda ürünü, kalite kontrol kaydı, ayrıştırma emri ve parça test kaydı
ilişkilendirilir. - Lot/seri takibi mevcut ERP destekliyorsa
kullanılır. - Satın alınmış ve geri kazanılmış miktarlar raporlarda
kaynak bazında ayrıştırılır.

Geri kazanılmış parçalar için ayrı depo veya lokasyon kullanılması
önerilir. Örneğin: - Normal sarf/depo lokasyonu - Geri kazanılmış parça
lokasyonu - Test bekleyen/karantina lokasyonu - Hurda/bertaraf lokasyonu

Bunların ayrı depo mu, aynı deponun ayrı lokasyonları mı olacağı mevcut
ERP'nin depo modeline göre kararlaştırılmalıdır.

### 8.4 Maliyet ve değerleme

Geri kazanılmış parçanın stok maliyeti otomatik olarak sıfır veya yeni
satın alma maliyeti kabul edilmemelidir. İşletmenin muhasebe ve maliyet
politikası belirlenmelidir. İlk sürümde maliyet değerlemesi mevcut ERP
politikasıyla uyumlu tutulmalı; geri kazanım işçiliği ve hurda ürün
maliyet dağıtımı ayrı bir fazda ele alınabilir.

------------------------------------------------------------------------

## 9. Kullanıcı rolleri ve yetkiler

  -----------------------------------------------------------------------
  Rol                                 Yetkiler
  ----------------------------------- -----------------------------------
  Kalite kontrol personeli            Barkodla kontrol açma, parça kusuru
                                      işaretleme, test sonucu girme,
                                      parça talep etme, onarım sonucu ve
                                      hurda ayrıştırma kaydı oluşturma

  Depo personeli                      Parça taleplerini görüntüleme,
                                      rezervasyon/teslim/çıkış
                                      işlemlerini yürütme, stok lokasyonu
                                      yönetme

  Şema yetkilisi                      Şema taslağı oluşturma, AI
                                      çıktısını inceleme, bileşenleri ve
                                      görsel işaretlerini düzenleme, şema
                                      sürümünü onaylama/yayınlama

  Kalite yöneticisi                   Kalite derecelerini ve kurallarını
                                      yönetme, kalite kayıtlarını
                                      inceleme, gerekli onayları verme

  Sistem yöneticisi                   Rol ve yetki yapılandırması,
                                      parametreler, entegrasyon ve hata
                                      kayıtları

  Stok/ERP yetkilisi                  Gerekli stok kartı ve stok hareketi
                                      kurallarını yönetme
  -----------------------------------------------------------------------

Şema düzenleme ve yayınlama yetkisi yalnızca yetkili personele
verilmelidir. Kalite kontrol personeli onaylanmış şemaları
görüntüleyebilir ancak şema içeriğini değiştiremez.

Yetkiler mevcut ERP'nin rol tabanlı yetkilendirme sistemi üzerinden
uygulanmalıdır.

------------------------------------------------------------------------

## 10. Önerilen ekranlar

### 10.1 Ürün kalite kontrol ayarları

-   Kontrol yöntemi
-   Şema var/yok durumu
-   Aktif şema sürümü
-   Fonksiyonel test şablonu
-   Ürün kalite sınıfı/kuralları

### 10.2 Şema yönetim ekranı

-   Ürün arama/seçme
-   Ürün görselini görüntüleme
-   AI şema taslağı oluşturma
-   Şema görselini önizleme
-   Bileşen listesi
-   Bileşen ekleme/silme/düzenleme
-   Görsel işaretleme alanı düzenleme
-   Bileşen-stok kartı eşleştirme
-   Stok takibi ve geri kazanım uygunluğu
-   Sürüm geçmişi
-   Onayla/yayınla/reddet

### 10.3 Kalite kontrol ekranı

-   Barkod/SKU ile ürün bulma
-   Ürün bilgileri
-   Şema ve numaralı bileşen listesi
-   Bileşen seçimi
-   Kusur ve durum seçimi
-   Fotoğraf/açıklama
-   Fonksiyonel testler
-   Parça talebi
-   Genel kalite kararı
-   Raf/depo yönlendirmesi

### 10.4 Depo talep ekranı

-   Bekleyen talepler
-   Talep kalemleri
-   Kullanılabilir stok
-   Rezervasyon
-   Kısmi/tam teslim
-   Teslim eden/alan
-   Stok hareketi referansı

### 10.5 Hurda ayrıştırma ekranı

-   Kaynak ürün ve kalite kontrol kaydı
-   Şema/parça listesi
-   Sökülen bileşenler
-   Miktar
-   Durum ve test sonucu
-   Fotoğraf/açıklama
-   Karantina/onay
-   Stok girişi
-   Kullanılamaz parça kaydı

### 10.6 Raporlama ekranları

-   Kalite derecesine göre ürün sayısı
-   Kusur türlerine göre dağılım
-   En sık değiştirilen parçalar
-   Onarım süresi ve parça tüketimi
-   Hurda ürün sayısı
-   Geri kazanılan parça miktarı
-   Geri kazanım kabul/red oranı
-   Geri kazanılmış stok miktarı ve kaynağı
-   Depo talep karşılama süresi
-   Ürün ve parça geçmişi

------------------------------------------------------------------------

## 11. Mantıksal veri modeli

Aşağıdaki tablolar yeni modül için önerilen mantıksal varlıklardır.
Mevcut ERP'de karşılığı olan ürün, kullanıcı, depo, stok kartı ve stok
hareketi tabloları yeniden oluşturulmamalıdır. İsimler örnektir; gerçek
şemaya göre uyarlanmalıdır.

### 11.1 Ana tablolar

#### `QualityControlSchemes`

-   `Id`
-   `ProductId` -- mevcut ERP ürün kartına FK
-   `Name`
-   `ControlMethod`
-   `Status`
-   `ActiveVersionId`
-   `CreatedBy`
-   `CreatedAt`

#### `QualityControlSchemeVersions`

-   `Id`
-   `SchemeId`
-   `VersionNumber`
-   `SourceProductImageId` veya mevcut dosya referansı
-   `GeneratedImageId` veya dosya referansı
-   `AiJobId`
-   `Status`
-   `CreatedBy`
-   `ApprovedBy`
-   `ApprovedAt`
-   `CreatedAt`

#### `ComponentMaster`

-   `Id`
-   `ComponentCode`
-   `Name`
-   `Description`
-   `DefaultStockTracked`
-   `IsActive`

#### `ProductComponents`

-   `Id`
-   `SchemeVersionId`
-   `ComponentMasterId`
-   `DisplayCode` -- ör. A1
-   `DisplayName`
-   `IsReplaceable`
-   `IsRecoverable`
-   `RequiresTest`
-   `StockTracked`
-   `RelatedInventoryItemId` -- mevcut stok kartına FK, nullable
-   `SortOrder`

#### `ComponentVisualMappings`

-   `Id`
-   `ProductComponentId`
-   `ImageAssetId`
-   `HotspotGeometry` -- koordinat/poligon verisi
-   `LabelPosition`
-   `LeaderLineGeometry`
-   `CreatedAt`

Görsel koordinatları orijinal görsel boyutuna göre normalize edilmiş
olarak saklanmalıdır. Böylece farklı ekran boyutlarında işaretler doğru
yerde kalır. Görselin kendisi ile işaretleme verisi ayrı tutulmalıdır.

#### `QualityInspections`

-   `Id`
-   `ProductId`
-   `ProductBarcode` veya işlem anındaki tanımlayıcı
-   `SchemeVersionId` -- fonksiyonel kontrolde nullable
-   `ControlMethodSnapshot`
-   `Status`
-   `OverallGrade`
-   `Decision`
-   `WarehouseLocationId` -- mevcut ERP lokasyonu
-   `InspectorUserId`
-   `StartedAt`
-   `CompletedAt`
-   `Notes`

#### `InspectionComponentResults`

-   `Id`
-   `InspectionId`
-   `ProductComponentId`
-   `Condition`
-   `DefectTypes`
-   `ActionDecision`
-   `QuantityAffected`
-   `Notes`
-   `EvidenceImageId`
-   `CreatedAt`

Bir bileşende birden fazla kusur tutulacaksa `DefectTypes` JSON alanı
yerine ilişkisel `InspectionDefects` tablosu tercih edilebilir.

#### `FunctionalTestResults`

-   `Id`
-   `InspectionId`
-   `TestDefinitionId`
-   `Result`
-   `MeasuredValue`
-   `Unit`
-   `TestedBy`
-   `TestedAt`
-   `Notes`

#### `RepairRequests`

-   `Id`
-   `InspectionId`
-   `RequestedBy`
-   `Status`
-   `Priority`
-   `CreatedAt`
-   `CompletedAt`

#### `RepairRequestItems`

-   `Id`
-   `RepairRequestId`
-   `ProductComponentId`
-   `InventoryItemId`
-   `RequestedQuantity`
-   `ReservedQuantity`
-   `DeliveredQuantity`
-   `ConsumedQuantity`
-   `InventoryReservationId` -- mevcut ERP rezervasyon referansı
-   `InventoryIssueTransactionId` -- mevcut ERP stok çıkış referansı
-   `Status`

#### `RepairRecords`

-   `Id`
-   `InspectionId`
-   `RepairRequestId`
-   `PerformedBy`
-   `CompletedAt`
-   `Result`
-   `Notes`

Kullanılan ve sökülen parçalar için ayrıca `RepairRecordItems` tablosu
önerilir. Böylece hangi eski parçanın söküldüğü ve hangi yeni parçanın
takıldığı ayrı ayrı izlenir.

#### `ScrapDisassemblyRecords`

-   `Id`
-   `InspectionId`
-   `ProductId`
-   `Status`
-   `StartedBy`
-   `ApprovedBy`
-   `StartedAt`
-   `CompletedAt`
-   `Notes`

#### `RecoveredComponents`

-   `Id`
-   `DisassemblyRecordId`
-   `ProductComponentId`
-   `InventoryItemId`
-   `RemovedQuantity`
-   `Condition`
-   `TestStatus`
-   `ApprovedQuantity`
-   `RejectedQuantity`
-   `InventoryReceiptTransactionId` -- mevcut ERP stok giriş referansı
-   `Status`
-   `TestedBy`
-   `ApprovedBy`
-   `CreatedAt`

#### `AiSchemaGenerationJobs`

-   `Id`
-   `ProductId`
-   `InputImageReference`
-   `InputMetadata`
-   `ModelProvider`
-   `ModelName`
-   `PromptVersion`
-   `Status`
-   `OutputData`
-   `OutputImageReference`
-   `ErrorMessage`
-   `CreatedBy`
-   `CreatedAt`
-   `CompletedAt`

#### `QualityAuditLogs`

-   `Id`
-   `EntityType`
-   `EntityId`
-   `Action`
-   `OldValue`
-   `NewValue`
-   `PerformedBy`
-   `PerformedAt`

### 11.2 Temel ilişkiler

-   Bir ürünün bir veya daha fazla kalite kontrol şeması/sürümü
    olabilir.
-   Bir şema sürümünde birden fazla ürün bileşeni bulunur.
-   Bir ürün bileşeni bir ortak bileşen kartına bağlanabilir.
-   Bir ürün bileşeni opsiyonel olarak mevcut stok kartına bağlanır.
-   Bir kalite kontrol kaydı kullanılan şema sürümünü saklar.
-   Bir kalite kontrol kaydında çok sayıda bileşen sonucu ve fonksiyon
    testi bulunabilir.
-   Bir kontrol kaydı bir veya daha fazla onarım talebi veya hurda
    ayrıştırma kaydıyla ilişkilendirilebilir.
-   Geri kazanılan her parça kaydı kaynak ayrıştırma kaydına ve stok
    giriş hareketine bağlanır.

### 11.3 Önemli veri bütünlüğü kuralları

-   Onaylanmış şema sürümündeki bileşenler değiştirilmemelidir.
-   Aynı şema sürümünde `DisplayCode` benzersiz olmalıdır.
-   Aynı stok giriş işlemi tekrar gönderildiğinde çift kayıt
    oluşmamalıdır.
-   Geri kazanım onayı olmadan kullanılabilir stok girişi
    yapılmamalıdır.
-   Onarım tüketimi teslim edilen miktarı aşmamalıdır.
-   Geri kazanılan miktar sökülen miktarı aşmamalıdır.
-   Stok hareketi referansı tekil ve izlenebilir olmalıdır.
-   Silme yerine mümkün olduğunca iptal/pasife alma ve ters stok
    hareketi kullanılmalıdır.

------------------------------------------------------------------------

## 12. API taslağı

Endpoint adları örnektir. Mevcut ERP'nin API standardı, kimlik doğrulama
ve versiyonlama yaklaşımına uyarlanmalıdır.

### 12.1 Şema yönetimi

  -----------------------------------------------------------------------------------------------------
  Method                  Endpoint                                              Amaç
  ----------------------- ----------------------------------------------------- -----------------------
  `GET`                   `/api/quality/schemes/by-product/{productId}`         Ürünün şemasını ve
                                                                                aktif sürümünü getir

  `GET`                   `/api/quality/schemes/{schemeId}/versions`            Şema sürümlerini
                                                                                listele

  `POST`                  `/api/quality/schemes/{schemeId}/versions`            Yeni taslak sürüm
                                                                                oluştur

  `POST`                  `/api/quality/ai/schema-generation`                   AI şema üretim işi
                                                                                başlat

  `GET`                   `/api/quality/ai/schema-generation/{jobId}`           AI işinin
                                                                                durumunu/çıktısını
                                                                                getir

  `PUT`                   `/api/quality/schemes/versions/{versionId}`           Taslak şema bilgilerini
                                                                                güncelle

  `POST`                  `/api/quality/schemes/versions/{versionId}/approve`   Yetkili onayı

  `POST`                  `/api/quality/schemes/versions/{versionId}/publish`   Şemayı kullanıma aç
  -----------------------------------------------------------------------------------------------------

### 12.2 Kalite kontrol

  --------------------------------------------------------------------------------------------------------------------
  Method                  Endpoint                                                             Amaç
  ----------------------- -------------------------------------------------------------------- -----------------------
  `POST`                  `/api/quality/inspections`                                           Barkod/ürün üzerinden
                                                                                               kontrol kaydı aç

  `GET`                   `/api/quality/inspections/{inspectionId}`                            Kontrol kaydını getir

  `PUT`                   `/api/quality/inspections/{inspectionId}/components/{componentId}`   Bileşen sonucunu kaydet

  `POST`                  `/api/quality/inspections/{inspectionId}/functional-tests`           Fonksiyon testi sonucu
                                                                                               ekle

  `POST`                  `/api/quality/inspections/{inspectionId}/complete`                   Kontrolü tamamla ve
                                                                                               karar ver
  --------------------------------------------------------------------------------------------------------------------

### 12.3 Onarım ve depo

  ---------------------------------------------------------------------------------------------
  Method                  Endpoint                                      Amaç
  ----------------------- --------------------------------------------- -----------------------
  `POST`                  `/api/quality/repair-requests`                Parça talebi oluştur

  `GET`                   `/api/quality/repair-requests`                Talepleri
                                                                        listele/filtrele

  `POST`                  `/api/quality/repair-requests/{id}/reserve`   Mevcut stok sistemi
                                                                        üzerinden rezervasyon

  `POST`                  `/api/quality/repair-requests/{id}/deliver`   Teslimi ve ilgili stok
                                                                        çıkışını onayla

  `POST`                  `/api/quality/repair-records`                 Onarım kaydı oluştur

  `POST`                  `/api/quality/repair-records/{id}/complete`   Onarımı tamamla
  ---------------------------------------------------------------------------------------------

### 12.4 Hurda ve geri kazanım

  ---------------------------------------------------------------------------------------------------------
  Method                  Endpoint                                                  Amaç
  ----------------------- --------------------------------------------------------- -----------------------
  `POST`                  `/api/quality/disassembly`                                Hurda ayrıştırma kaydı
                                                                                    aç

  `GET`                   `/api/quality/disassembly/{id}`                           Ayrıştırma kaydını
                                                                                    getir

  `POST`                  `/api/quality/disassembly/{id}/components`                Sökülen parçayı kaydet

  `PUT`                   `/api/quality/recovered-components/{id}/test`             Parça test sonucunu
                                                                                    kaydet

  `POST`                  `/api/quality/recovered-components/{id}/approve`          Geri kazanım onayı

  `POST`                  `/api/quality/recovered-components/{id}/post-inventory`   Mevcut ERP stok sistemi
                                                                                    üzerinden giriş

  `POST`                  `/api/quality/disassembly/{id}/complete`                  Ayrıştırmayı tamamla
  ---------------------------------------------------------------------------------------------------------

### 12.5 API tasarım kuralları

-   Tüm yazma işlemleri kullanıcı yetkisi kontrolünden geçmelidir.
-   Stok hareketi oluşturan endpoint'ler idempotency anahtarı veya
    eşdeğer tekilleştirme mekanizması kullanmalıdır.
-   Stok hareketleri kalite modülünün kendi tablolarına yazılmamalı;
    mevcut ERP stok servisinden yürütülmelidir.
-   Uzun süren AI üretimi senkron HTTP isteği olarak bekletilmemeli; iş
    kuyruğu ve durum sorgulama yaklaşımı kullanılmalıdır.
-   Dosya/görsel depolama mevcut ERP dosya altyapısı üzerinden
    yapılmalıdır.
-   Hata yanıtları standartlaştırılmalı; kullanıcıya anlaşılır hata,
    loglara teknik detay verilmelidir.

------------------------------------------------------------------------

## 13. Durum makineleri

### 13.1 Kalite kontrol

Örnek durumlar:

`CREATED → IN_PROGRESS → WAITING_FOR_PARTS → REINSPECTION → COMPLETED`

Alternatif kararlar: - `SENT_TO_REPAIR` - `SENT_TO_DISASSEMBLY` -
`REJECTED` - `CANCELLED`

Gerçek geçişler işletmenin kalite prosedürüne göre tanımlanmalıdır.

### 13.2 Onarım talebi

`CREATED → APPROVED/RESERVED → PARTIALLY_DELIVERED or DELIVERED → CONSUMED → COMPLETED`

Alternatifler: - `WAITING_FOR_STOCK` - `CANCELLED` - `REJECTED`

### 13.3 Şema

`DRAFT → UNDER_REVIEW → APPROVED → PUBLISHED → ARCHIVED`

### 13.4 Geri kazanım

`REMOVED → PENDING_TEST → APPROVED → POSTED`

Alternatif: - `REJECTED` - `CANCELLED`

------------------------------------------------------------------------

## 14. Hata ve istisna senaryoları

  -----------------------------------------------------------------------
  Senaryo                             Beklenen davranış
  ----------------------------------- -----------------------------------
  Barkod bulunamadı                   Ürün bulunamadı mesajı; yetkili
                                      manuel arama/ürün eşleştirme

  Aynı barkod birden fazla ürüne      Otomatik seçim yapma; kullanıcıya
  bağlı                               çakışma göster

  Şema bulunamadı                     Şema oluşturma/inceleme akışına
                                      yönlendir

  Şema taslak veya onaysız            Kalite kontrol kullanımına açma

  AI görsel üretimi başarısız         Hata kaydı, yeniden deneme veya
                                      manuel şema oluşturma

  AI parça listesi ile görsel         Yetkili incelemesi olmadan
  eşleşmiyor                          yayınlama

  Depoda yeterli stok yok             Kısmi talep, bekleme veya
                                      alternatif parça süreci

  Teslim iptal edildi                 Rezervasyonu serbest bırak;
                                      gerçekleşmemiş çıkışı oluşturma

  Onarım başarısız                    Yeniden kontrol veya hurda
                                      ayrıştırma kararı

  Geri kazanılan parça testten        Kullanılabilir stoğa alma
  geçmedi                             

  Aynı stok giriş isteği tekrarlandı  İkinci stok hareketi oluşturma

  Onaylanmış şema değiştirilecek      Yeni sürüm oluştur

  Ürün daha önce kontrol edilmiş      Yeni kontrol kaydı aç; geçmiş
                                      kayıtları ezme
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 15. Güvenlik, denetim ve operasyonel gereksinimler

-   Rol bazlı erişim kontrolü uygulanmalıdır.
-   Şema düzenleme, yayınlama, kalite kararı ve stok onayı ayrı yetkiler
    olarak tanımlanabilmelidir.
-   Kritik işlemlerde kullanıcı ve zaman bilgisi saklanmalıdır.
-   Görseller güvenli dosya depolama ve erişim yetkisiyle sunulmalıdır.
-   AI servis anahtarları frontend'e gönderilmemelidir.
-   AI istekleri backend üzerinden yapılmalıdır.
-   AI iş kuyruğunda timeout, retry ve hata yönetimi olmalıdır.
-   Stok hareketi ile ilgili kalite işlemi arasında tutarlılık
    sağlanmalıdır. Dağıtık servis varsa outbox/event veya mevcut
    mimariye uygun güvenilir mesajlaşma kullanılmalıdır.
-   Büyük görseller için boyut, format ve yükleme doğrulaması
    yapılmalıdır.
-   Kullanıcıların yetkisi olmayan şema sürümlerini değiştirmesi
    engellenmelidir.
-   Denetim kayıtları sıradan kullanıcılar tarafından
    değiştirilememelidir.

------------------------------------------------------------------------

## 16. Sprint bazlı geliştirme planı

Sprint uzunluğu ekip kapasitesine göre belirlenmelidir. Aşağıdaki sıra,
iş bağımlılıklarını dikkate alan önerilen geliştirme planıdır.

### Sprint 0 -- Mevcut ERP analizi ve entegrasyon keşfi

-   Mevcut ürün kartı ve görsel depolama yapısını incele.
-   Barkod/SKU/EAN arama mekanizmasını belirle.
-   Mevcut stok kartı, depo, lokasyon, rezervasyon ve stok hareketi
    servislerini incele.
-   Kullanıcı/rol altyapısını incele.
-   Ürün kalite derecelerini ve raf kurallarını işletmeyle netleştir.
-   Mevcut API ve frontend mimarisini belgeleyerek entegrasyon
    noktalarını çıkar.

**Çıktı:** Onaylanmış entegrasyon haritası ve teknik karar kaydı.

### Sprint 1 -- Ürün kalite kontrol ayarları ve bileşen modeli

-   Kontrol yöntemi alanını ekle.
-   Fonksiyonel test şablonu için temel modeli oluştur.
-   Bileşen kartı ve ürün-bileşen ilişkisini oluştur.
-   Stok kartı ile opsiyonel bileşen eşleştirmesini yap.
-   Rol/yetki tanımlarını ekle.

**Çıktı:** Ürünler için kontrol yöntemi ve bileşen tanımlama altyapısı.

### Sprint 2 -- Şema kartı ve sürümleme

-   Şema kartı CRUD işlemleri.
-   Şema sürümleri.
-   Bileşen listesi yönetimi.
-   Görsel dosya referansları.
-   Görsel koordinat/işaretleme modeli.
-   Taslak, inceleme, onay ve yayınlama akışı.

**Çıktı:** AI olmadan da elle oluşturulup onaylanabilen çalışan şema
yönetimi.

### Sprint 3 -- AI şema üretim prototipi

-   Ürün kartından görsel ve metadata alma.
-   AI iş kuyruğu ve durum takibi.
-   Görsel analiz ve bileşen listesi taslağı.
-   Patlatılmış görünüş üretimi.
-   AI çıktısının ERP şema modeline dönüştürülmesi.
-   Görsel işaretlerinin ve alt listenin ERP tarafından oluşturulması.
-   Başarısız üretim ve yeniden deneme yönetimi.

**Çıktı:** Yetkili onayına sunulabilen AI destekli şema taslağı.

### Sprint 4 -- Kalite kontrol ekranı

-   Barkodla ürün bulma.
-   Kontrol yöntemi bazında ekran yönlendirme.
-   Şema görüntüleme.
-   Görsel hotspot ve parça listesi etkileşimi.
-   Parça kusur kaydı.
-   Fotoğraf/açıklama ekleme.
-   Fonksiyonel test sonucu kaydı.
-   Genel kalite kararı ve kontrol tamamlama.

**Çıktı:** Uçtan uca kalite kontrol kaydı.

### Sprint 5 -- Onarım ve depo entegrasyonu

-   Parça talebi oluşturma.
-   Depo talep listesi.
-   Stok uygunluk kontrolü.
-   Rezervasyon entegrasyonu.
-   Teslim onayı.
-   Stok çıkışı.
-   Onarım ve değişen parça kaydı.
-   Yeniden test ve kalite kararının güncellenmesi.

**Çıktı:** Kalite kontrol--depo--onarım akışı.

### Sprint 6 -- Hurda ayrıştırma ve geri kazanım

-   Hurda ayrıştırma emri.
-   Şema üzerinden sökülen parça seçimi.
-   Miktar ve durum kaydı.
-   Test bekleyen/karantina akışı.
-   Geri kazanım onayı.
-   Mevcut stok sistemine geri kazanım giriş hareketi.
-   Kaynak ürün ve lot/seri izlenebilirliği.
-   Kullanılamayan parçaların hurda süreci.

**Çıktı:** Hurda üründen kontrollü geri kazanım ve stok girişi.

### Sprint 7 -- Raporlama, test ve canlıya hazırlık

-   Kalite ve geri kazanım raporları.
-   Uçtan uca entegrasyon testleri.
-   Yetki testleri.
-   Stok tutarlılığı ve eşzamanlılık testleri.
-   AI görsel doğruluk değerlendirmesi.
-   Performans ve hata senaryoları.
-   Kullanıcı kabul testi.
-   Kullanıcı eğitimi ve canlıya geçiş kontrol listesi.

**Çıktı:** Pilot kullanıma hazır modül.

------------------------------------------------------------------------

## 17. Test stratejisi ve kabul kriterleri

### 17.1 Şema testleri

-   Şema sürümü olmadan yayınlama engellenmeli.
-   Yetkisiz kullanıcı şemayı düzenleyememeli.
-   Görseldeki her işaretleme alanı doğru bileşene bağlanmalı.
-   Alt liste ve görsel etiketleri aynı bileşen kimliğine dayanmalı.
-   Şema sürümü değiştiğinde eski kalite kontrol kayıtları değişmemeli.
-   AI başarısız olduğunda manuel şema oluşturma devam edebilmeli.

### 17.2 Kalite kontrol testleri

-   Barkod doğru ürünü bulmalı.
-   Fonksiyonel ürünlerde parça şeması zorunlu olmamalı.
-   Parça bazlı ürünlerde aktif onaylı şema gösterilmeli.
-   Bir bileşene birden fazla kusur girilebilmeli.
-   Kontrol tamamlanmadan gerekli alanlar doğrulanmalı.
-   Genel kalite kararı tanımlı iş kurallarına uymalı.

### 17.3 Onarım/stok testleri

-   Talep oluşturmak tek başına stok çıkışı oluşturmamalı.
-   Rezervasyon miktarı kullanılabilir stoktan fazla olmamalı.
-   Kısmi teslim desteklenmeli.
-   Tüketim teslim edilen miktarı aşmamalı.
-   Aynı teslim isteğinin tekrar gönderilmesi çift stok çıkışı
    oluşturmamalı.
-   Onarım kaydı kullanılan stok hareketiyle ilişkilendirilmeli.

### 17.4 Geri kazanım testleri

-   Sökülen fakat test edilmemiş parça kullanılabilir stoğa girmemeli.
-   Reddedilen parça geri kazanım stoğuna girmemeli.
-   Onaylanan miktar sökülen miktarı aşmamalı.
-   Stok girişi kaynak ürün ve ayrıştırma kaydına bağlanmalı.
-   Aynı onay iki kez işlendiğinde çift stok girişi olmamalı.
-   Geri kazanılmış parçanın kaynağı ve kalite durumu raporlanabilmeli.

### 17.5 Pilot kabul senaryoları

1.  **Parça bazlı ürün:** Kahve makinesi barkodu okutulur, onaylı şema
    açılır, su haznesi kırık işaretlenir, depodan yeni parça istenir,
    teslim alınır, onarım yapılır ve kalite kararı tamamlanır.
2.  **Fonksiyonel ürün:** RAM barkodu okutulur, test sonucu kaydedilir,
    şema olmadan kontrol tamamlanır.
3.  **Karma ürün:** Laptop fonksiyon testleri yapılır ve gerekli bileşen
    kusurları şema üzerinden kaydedilir.
4.  **Hurda ürün:** Kahve makinesi hurda kararı alır, sağlam pompa
    sökülür, test edilir, onaylanır ve geri kazanım kaynağıyla stoğa
    girer.
5.  **Hatalı AI çıktısı:** Yetkili kişi şemayı düzeltir veya reddeder;
    onaysız şema kalite kontrol personeline açılmaz.

------------------------------------------------------------------------

## 18. İlk sürüm için önerilen öncelik

Tüm modülü tek seferde AI bağımlı biçimde geliştirmek risklidir.
Önerilen MVP sırası:

**MVP-1** - Kontrol yöntemi - Manuel şema oluşturma ve düzenleme - Şema
sürümleme/onay - Barkodla kalite kontrol - Parça ve fonksiyonel test
kayıtları

**MVP-2** - AI ile şema taslağı üretimi - Görsel etiketleme ve parça
listesi eşleştirmesi - Yetkili onay akışı

**MVP-3** - Depo talebi ve onarım - Stok rezervasyon/teslim entegrasyonu

**MVP-4** - Hurda ayrıştırma - Parça test ve onay - Geri kazanılmış stok
girişi

Bu sıra, AI görsel üretimindeki belirsizliklerin temel kalite kontrol ve
stok işlevlerini bloke etmesini önler.

------------------------------------------------------------------------

## 19. Geliştirmeye başlamadan önce cevaplanması gereken işletme kararları

Aşağıdaki konular mevcut görüşmede kesinleşmemiştir. Kodlama öncesinde
işletme ve ERP sahipleriyle netleştirilmelidir.

1.  Kalite dereceleri kaç adet olacak ve her derecenin
    satış/raf/onarım/hurda karşılığı ne olacak?
2.  Ürünün kalite derecesini kim onaylayacak?
3.  Parça talebinde depo personelinin onayı mı, doğrudan rezervasyon mu
    kullanılacak?
4.  Stok çıkışının kesinleştiği an teslim onayı mı, teslim alanın onayı
    mı olacak?
5.  Geri kazanılmış parçaları kim test edecek ve kim stok girişini
    onaylayacak?
6.  Geri kazanılmış parçalar ayrı depo mu, aynı deponun ayrı lokasyonu
    mu kullanacak?
7.  Geri kazanılmış parçaların maliyetlendirmesi nasıl yapılacak?
8.  Bir parçanın farklı ürün modellerinde ortak kullanımı ve uyumluluğu
    nasıl doğrulanacak?
9.  Kalite kontrol şeması olmayan ürünlerde geçici kontrol veya manuel
    istisna süreci olacak mı?
10. Ürün fotoğraflarının AI servisine gönderilmesi için şirketin veri ve
    güvenlik politikası nedir?
11. Kalite kontrol sırasında ürünün seri numarası/lot numarası zorunlu
    mu?
12. Onarım sonrası kalite derecesi ilk karardan farklıysa eski karar
    nasıl saklanacak?

------------------------------------------------------------------------

## 20. Nihai öneri

Bu modülün başarısı yalnızca AI'nın güzel bir patlatılmış görünüş
oluşturmasına bağlı değildir. Asıl değer, görseldeki her anlamlı
bileşenin ERP'de tanımlı bir kimliğe sahip olması ve kalite kontrol,
onarım, depo ve geri kazanım işlemlerinin aynı kimlik üzerinden
izlenebilmesidir.

Bu nedenle geliştirme sırası şu temel prensibi izlemelidir:

**Önce güvenilir ürün/bileşen/şema veri modeli ve stok entegrasyonu;
ardından AI ile görsel üretimi ve otomasyon.**

Böylece AI çıktısı değişse veya farklı bir görsel modeli kullanılsa bile
kalite kontrol ve stok süreçleri sağlam kalır.
