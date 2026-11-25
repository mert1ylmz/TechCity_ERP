# İki Belgeli Katalog & Satın Alma + Kör Dış Kabul İş Akışı Planı

> [!IMPORTANT]
> Bu plan, **Belge 1 (Katalog Kartı Oluşturma)**, **Belge 2 (Maliyetli Satın Alma Siparişi)**, **Maliyet/Fiyat Yetki İzolasyonu**, **Doğrudan İç Kabulde ERP Seri Hazırlığı** ve **Kör Dış Kabul (Ürün Listesi Gizli)** mimarisini tanımlar.

---

## Genel Mimari Özeti

1. **Maliyet / Fiyat Görünürlük Yetkisi (`finance.view_cost`):**
   * Satın alma sipariş belgesindeki ürünlerin maliyet ve alış fiyatları yalnızca yetkili kullanıcılar tarafından görülebilir.
   * Varsayılan olarak yalnızca **Yönetici** ve **Satın Alma** rollerine bu yetki verilir (Yönetim Paneli'nden sonradan düzenlenebilir).
   * Dış Kabul personeli ve yetkisi olmayan diğer roller maliyet/fiyat verisini ne ekranda ne de API yanıtlarında **kesinlikle göremez**.

2. **Belge 1 — Katalog / Ürün Kartı Oluşturma Belgesi (`CATALOG_ONLY`):**
   * **Sütunlar:** `EAN` · `SKU` · `Ürün Adı` *(3 sütunlu standart format; adet ve maliyet gerekmez).*
   * **Davranış:** Kullanıcı belgeyi yükler, ürün kartlarını tamamlanmış (`ACTIVE`) olarak oluşturur ve doğrudan kataloğa kaydeder.
   * **Yönlendirme Yok:** Bu belgeden sonra hiçbir `PurchaseBatch` (alım partisi) oluşmaz ve **hiçbir departmana (Kemal Katalog vb.) yönlendirme yapılamaz**.

3. **Belge 2 — Satın Alma Sipariş Belgesi (`PURCHASE_ORDER`):**
   * **Sütunlar:** `EAN` · `SKU` · `Ürün Adı` · `Adet` · **`Birim Maliyet` (zorunlu)** *(opsiyonel: KDV, Marka, Kategori).*
   * **Eşleştirme ve Otomatik Kart Açma:**
     * Katalogda bulunan ürünler mevcut ürün kartlarıyla eşleşir.
     * Katalogda bulunmayan ürünler için sistem otomatik olarak yeni ürün kartı açar.
   * **Sonraki Adım:** Belge kontrolleri tamamlandıktan sonra (`isPurchased = true`, `CARDS_DONE`) Satın Alma veya Yönetici:
     * **Dış Kabul Seferi** görevlendirir (tedarikçi deposundan teslim alma), **veya**
     * Tedarikçi ürünleri doğrudan Tech City deposuna getiriyorsa **Doğrudan İç Kabul** başlatır ve ERP seri numaralarını bu aşamada hazırlar.

---

## Kör Dış Kabul (Tedarikçi Deposu) İşleyişi

1. **Liste ve Maliyet Gizliliği (`blindMode = true`):**
   * Dış kabul personeli alınacak ürünlerin listesini, beklenen adetleri ve ürün maliyetlerini **görmez** (`batch.items = []`, fiyat alanları `null`).
   * Yalnızca Satın Alma tarafından verilen sefer bilgilerini (Tedarikçi/Depo adı, adres/not, araç/şoför) görür.
2. **Barkod Okutma ve Anlık Geri Bildirim:**
   * Doğru barkod okutulduğunda: **"Ürün bulundu"** mesajı verilir, 10 haneli ERP seri numarası üretilir ve etiket yazdırılır.
   * Yanlış/listede olmayan veya beklenen adedi dolmuş barkod okutulduğunda: **"Ürün bulunamadı"** uyarısı verilir; ürün **"Kenara Ayrılanlar"** listesine alınır.
3. **Kenara Ayrılanlar & Fazlalık (+1) Yönetimi:**
   * Kutu bittiğinde dış kabulcü kenara ayırdığı ürünleri tekrar okutur. Satın alma eksik ürünü bağlamışsa veya ilk okuma hatalıysa ürün eşleşip sayılır; hâlâ fazla ise **"+1 Fazlalık"** olarak ERP seri basılıp kaydedilir.
4. **Satın Alma Canlı Takibi & Karar Merkezi (`PurchaseBatchDetail`):**
   * Dış kabulcü kutu bittiğinde Satın Alma'yı arar.
   * Satın Alma hangi ürünlerin okutulup hangilerinin okutulmadığını canlı görür (`49/50`, `50/50`, `51 (+1 Fazlalık)`):
     * **50/50 ise:** Dış kabulcüye bitirip ürünleri getirmesini söyler.
     * **49/50 ise:** Okutulmayan ürünün EAN, SKU ve adını görüp tedarikçiye sorar; gerekirse alternatif barkod bağlar veya ikame (muadil) ürün alımını onaylar.
     * **51 (+1) ise:** Fazlalık için irsaliye/parti düzenlemesi yapar, eksik kaleme bağlar veya yeni ürün kartı açılması için katalog personeline yönlendirir.
5. **Sevkiyat ve İç Kabul:**
   * Dış kabulcü onaydan sonra Tech City deposuna doğru yola çıkar ve mevcut İç Kabul → Kalite Kontrol → Raf/Servis akışı devam eder.

---

## Uygulama Kontrol Listesi

- [x] `packages/shared/src/permissions.ts`: `Satın Alma` rolüne `finance.view_cost` tanımlanması ve maliyet yetki izolasyonu.
- [x] `CatalogImportService` & `CatalogImportController` & `CatalogImport.tsx`: Belge 1 (`CATALOG_ONLY` — 3 sütun, partisiz/yönlendirmesiz) ve Belge 2 (`PURCHASE_ORDER` — zorunlu maliyet, eşleştirme + yeni kart açma, anında kabule hazır).
- [x] `WorkflowService` & `WorkflowController`: API düzeyinde `canViewCost` maliyet gizleme, Kör Dış Kabul (`blindMode`, `POST /workflow/trips/:id/blind-scan`), `DIRECT_WAREHOUSE` Doğrudan İç Kabul ve ERP seri hazırlama, Satın Alma canlı takip ve `+1 Fazlalık` çözümleme aksiyonları.
- [x] `PreAccept.tsx`, `PurchaseBatchDetail.tsx`, `GoodsReceipt.tsx`, `App.tsx`, `MyTasks.tsx`: Arayüzlerin yeni iş akışına tam uyarlanması ve birim testlerinin yazılması.
