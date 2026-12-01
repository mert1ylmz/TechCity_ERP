# ERP Sarf Malzeme ve İnteraktif Parça Şeması Yönetim Sistemi (Mimari & Uygulama Planı)

## 1. Yönetici Özeti ve İş Akışı Mantığı

Bu modül, binlerce SKU barındıran ERP sisteminde yalnızca **parçalanabilir/modüler ürünlerin** (küçük ev aletleri, çevre birimleri, elektronik cihazlar vb.) kalite kontrol (KK) süreçlerinde parça bazlı yönetilmesini sağlar. RAM, kablo veya tek parça sarf ürünleri gibi modüler olmayan ürünler `is_modular = false` bayrağı ile bu akışın dışında tutulur.

### Temel Operasyonel Döngü (On-Demand & Closed-Loop)
1. **KK Girişi ve İsteğe Bağlı Şema Üretimi (On-Demand):** Bir ürün kalite kontrole ilk kez girdiğinde ve `is_modular = true` ise sistem ürüne ait aktif bir parça şeması olup olmadığını kontrol eder. Yoksa, arka planda AI servisi tetiklenerek ürünün patlatılmış (exploded-view) şeması ve hiyerarşik parça listesi (`A, A1, A2...`) oluşturulur.
2. **Eksik/Arızalı Parça Tespiti (Tamir Bekleyen Ürünler):** Ürün çalışıyor ancak fiziksel bir parçası eksik veya kırıksa (örneğin pil kapağı yok, kalite derecesi `E2` veya `E3`), KK personeli şema üzerinden `A2` parçasını **"Eksik/Hasarlı"** olarak işaretler.
   * Sarf malzeme deposunda `A2` (veya uyumlu bir ürünün eşdeğer parçası) varsa personel parçayı depodan talep eder, ürünü tamamlar ve kalite derecesini `E1/E2` seviyesine yükseltir.
   * Depoda parça yoksa ürün **"Parça Bekliyor" (`WAITING_FOR_PART`)** statüsüyle bekleme rafına alınır.
3. **E4 Hurda Ürünlerden Parça Kurtarma (Salvage):** Tamamen hurda (`E4`) statüsü alan bir ürün KK masasına geldiğinde personel şema üzerindeki sağlam parçaları (`A1`, `B2` vb.) seçerek **"Sarf Stoğuna Ekle"** der.
4. **Otomatik Eşleştirme ve Uyarı (Auto-Matching):** E4 üründen sökülen bir parça stoğa girdiği anda sistem, `WAITING_FOR_PART` statüsünde bekleyen ve bu parçaya (veya uyumlu muadiline) ihtiyaç duyan ürünleri tarar ve KK/Tamir ekibine bildirim gönderir.

---

## 2. Hibrit AI Şema Üretim Mimarisi

Binlerce ürün için görsel içine gömülü metinlerle (hardcoded text) AI görseli üretmek hem metin bozulmalarına yol açar hem de sonradan parça ekleme/çıkarma yapmayı imkânsız kılar. Bunun yerine **İki Katmanlı Hibrit Mimari** uygulanacaktır:

### Katman 1: Arka Plan Görseli (Base Exploded Image)
* **Aşama A (Üretici Dokümanı / Web Tarama):** NestJS servisi, ürünün marka, model ve SKU bilgisini kullanarak önce üretici servis kılavuzlarını / parça diyagramlarını (Multimodal LLM + Search Grounding ile) tarar. Uygun bir şema bulunursa görsel alınır ve üzerindeki mevcut etiketler OCR/Vision ile ayrıştırılır.
* **Aşama B (AI Görsel Üretimi - Fallback):** Üretici şeması bulunamayan ürünler için ürünün mevcut katalog görseli referans verilerek Image Generation API'ye şu kısıtlarla istek atılır:
  * *Prompt Kuralı:* Ürünün bileşenlerinin ayrıştırılmış (exploded view), izometrik açıda, temiz beyaz/açık gri arka plan üzerinde, **üzerinde kesinlikle hiçbir yazı, rakam, ok veya etiket bulunmayan** teknik illüstrasyonunu üret.

### Katman 2: İnteraktif Veri ve Koordinat Katmanı (SVG / Canvas Overlay)
* Multimodal Vision AI, üretilen (veya üreticiden alınan) görseli analiz ederek her bir parçanın görsel üzerindeki merkez koordinatlarını (`x%`, `y%`), grup kodunu (`A`, `B`) ve alt parça kodunu (`A1`, `A2`) JSON formatında çıkarır.
* React arayüzünde bu JSON verisi, görselin üzerine **tıklanabilir interaktif pinler** olarak çizilir.
* **İnsan Doğrulaması (Human-in-the-Loop):** AI'ın atladığı veya yanlış etiketlediği bir parça olursa KK personeli görsel üzerinde herhangi bir noktaya tıklayıp manuel pin ekleyebilir (`C1 - Scroll Tekerleği`) veya mevcut pinin koordinatını sürükleyip düzeltebilir.

---

## 3. Veritabanı Tasarımı (PostgreSQL 16)

Farklı renk/model ürünlerin (ör. Beyaz ve Siyah Kahve Makinesi) aynı su haznesini paylaşabilmesi ve maliyetlerin sonradan satın alma tarafından güncellenebilmesi için ilişkisel şema şu şekilde kurgulanmıştır:

```sql
-- 1. Ürün Kartları Uzantısı (Mevcut products tablosuna eklenecek alanlar)
ALTER TABLE products 
ADD COLUMN is_modular BOOLEAN DEFAULT FALSE,
ADD COLUMN unit_cost NUMERIC(12, 2) NULL; -- Satın almacı sonradan girebilir

-- 2. Ürün Parça Şemaları (Her modüler ürün için 1 ana şema)
CREATE TABLE product_schemas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    base_image_url TEXT NOT NULL,
    source_type VARCHAR(30) NOT NULL, -- 'MANUFACTURER_DOC', 'AI_GENERATED', 'MANUAL'
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT', -- 'PROCESSING', 'DRAFT', 'VERIFIED'
    ai_metadata JSONB, -- Ham AI çıktısı ve prompt logları
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(product_id)
);

-- 3. Şema Parçaları (A, A1, A2 hiyerarşik yapısı ve görsel koordinatları)
CREATE TABLE schema_parts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    schema_id UUID NOT NULL REFERENCES product_schemas(id) ON DELETE CASCADE,
    parent_part_id UUID NULL REFERENCES schema_parts(id), -- 'A' ana grubu, 'A1' alt parçası için
    part_code VARCHAR(10) NOT NULL, -- Örn: 'A', 'A1', 'A2', 'B1'
    part_name VARCHAR(150) NOT NULL, -- Örn: 'Su Haznesi', 'Pil Kapağı'
    is_salvageable BOOLEAN DEFAULT TRUE, -- E4'ten sökülebilir mi?
    coord_x NUMERIC(5, 2) NOT NULL, -- Görsel üzerindeki X yüzdesi (0.00 - 100.00)
    coord_y NUMERIC(5, 2) NOT NULL, -- Görsel üzerindeki Y yüzdesi (0.00 - 100.00)
    cost_weight_ratio NUMERIC(5, 4) DEFAULT 0.0000, -- Ana ürün maliyetinden alacağı pay (Örn: 0.1500 = %15)
    manual_override_cost NUMERIC(12, 2) NULL, -- Satın alma bu parçaya özel sabit değer girerse
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(schema_id, part_code)
);

-- 4. Ortak / Uyumlu Parça Havuzu (Çapraz Uyumluluk Matrisi)
-- Beyaz kahve makinesinin A1'i ile Siyah kahve makinesinin A1'i aynı compatibility_group_id'ye bağlanır.
CREATE TABLE part_compatibility_groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_name VARCHAR(150) NOT NULL, -- Örn: 'Karcher SC3 Standart Su Kapağı Grubu'
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE schema_part_compatibilities (
    schema_part_id UUID NOT NULL REFERENCES schema_parts(id) ON DELETE CASCADE,
    compatibility_group_id UUID NOT NULL REFERENCES part_compatibility_groups(id) ON DELETE CASCADE,
    PRIMARY KEY (schema_part_id, compatibility_group_id)
);

-- 5. Sarf Malzeme Stoğu (Fiziksel Depo Bakiyesi)
CREATE TABLE spare_part_inventory (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    schema_part_id UUID NOT NULL REFERENCES schema_parts(id),
    warehouse_location VARCHAR(50), -- Raf / Kutu kodu (Örn: 'SARF-R12-B4')
    quantity_available INT NOT NULL DEFAULT 0 CHECK (quantity_available >= 0),
    quantity_reserved INT NOT NULL DEFAULT 0 CHECK (quantity_reserved >= 0),
    average_unit_value NUMERIC(12, 2) DEFAULT 0.00,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(schema_part_id, warehouse_location)
);

-- 6. Eksik Parça Bekleyen Fiziksel Ürünler (Seri/Barkod Bazlı)
CREATE TABLE unit_part_deficiencies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    inventory_unit_id UUID NOT NULL, -- ERP'deki tekil ürün/seri no kaydı
    product_id UUID NOT NULL REFERENCES products(id),
    missing_schema_part_id UUID NOT NULL REFERENCES schema_parts(id),
    status VARCHAR(20) NOT NULL DEFAULT 'WAITING', -- 'WAITING', 'RESERVED', 'FULFILLED', 'CANCELLED'
    created_at TIMESTAMPTZ DEFAULT NOW(),
    fulfilled_at TIMESTAMPTZ NULL
);

-- 7. Sarf Malzeme Hareket Logları (Denetim ve Maliyet İzlenebilirliği)
CREATE TABLE spare_part_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    schema_part_id UUID NOT NULL REFERENCES schema_parts(id),
    transaction_type VARCHAR(30) NOT NULL, -- 'SALVAGE_IN', 'REPAIR_OUT', 'ADJUSTMENT'
    quantity INT NOT NULL,
    source_unit_id UUID NULL, -- Hangi E4 üründen söküldü?
    target_unit_id UUID NULL, -- Hangi ürünün tamirinde kullanıldı?
    unit_value_at_time NUMERIC(12, 2) NULL,
    valuation_status VARCHAR(20) NOT NULL DEFAULT 'PENDING_COST', -- 'PENDING_COST', 'VALUED'
    performed_by UUID NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
```

---

## 4. Maliyetlendirme ve Değerleme Modeli (Satın Alma Entegrasyonu)

Satın alma departmanı ana ürünün maliyetini sonradan sisteme girdiğinde, o üründen daha önce sökülmüş veya tamirde kullanılmış sarf malzemelerin değerinin geriye dönük hesaplanabilmesi gerekir:

1. **Ağırlık Oranı Ataması (`cost_weight_ratio`):** AI şemayı oluştururken her parçanın fiziksel büyüklüğüne ve işlevsel önemine göre tahmini bir ağırlık oranı önerir (ör. Ana Gövde `%45`, Su Haznesi `%15`, Pil Kapağı `%5`). Toplam oran `%100`'ü geçmeyecek şekilde (hurda fire payı bırakılarak, ör. toplam `%70`) ayarlanır. Satın alma veya KK yöneticisi bu oranları veya doğrudan sabit parça fiyatını (`manual_override_cost`) güncelleyebilir.
2. **Bekleyen Maliyet (`PENDING_COST`) Akışı:**
   * Ürün maliyeti henüz girilmemişken E4 üründen parça sökülürse `spare_part_transactions` tablosuna `valuation_status = 'PENDING_COST'` olarak kaydedilir.
   * Satın almacı `products.unit_cost` değerini güncellediği anda NestJS tarafında bir `ProductCostUpdatedEvent` tetiklenir.
   * Event listener, o ürüne ait `PENDING_COST` statüsündeki tüm geçmiş sarf hareketlerini bulur, `unit_cost * cost_weight_ratio` formülüyle birim değerlerini hesaplar, `spare_part_inventory.average_unit_value` ortalamasını günceller ve kayıtları `VALUED` statüsüne çeker.
3. **Kalite Derecesi Yükseltme Maliyeti:** Eksik parçalı (`E3`) bir ürüne sarf deposundan parça takılıp `E1` yapıldığında, kullanılan sarf parçanın değeri o tekil ürünün toplam maliyetine (`refurbishment_cost`) eklenir ve satış fiyatı kârlılık marjı korunarak hesaplanır.

---

## 5. NestJS Backend Modül Yapısı

Backend tarafında `SparePartsModule` altında sorumluluklar şu servislere ayrılacaktır:

* **`SchemaGeneratorService` (BullMQ Worker):**
  * KK ekranında modüler bir ürün okutulduğunda şema yoksa kuyruğa (Queue) iş atar.
  * Önce üretici dokümanlarını arar; bulamazsa görsel üretim + vision koordinat tespiti pipeline'ını çalıştırır.
  * İşlem bittiğinde WebSocket (Socket.io) üzerinden KK personeline *"Şema Hazır"* bildirimi gönderir.
* **`CompatibilityService`:**
  * KK personelinin *"Bu parçayı şu modelin şu parçasıyla eşleştir"* diyebilmesini ve aynı zamanda AI'ın benzer ürün isimleri/görselleri üzerinden *"Bu iki parça aynı olabilir mi?"* önerileri sunmasını yönetir.
* **`SalvageAndRepairService` (ACID Transactions):**
  * **Söküm (`harvestPartsFromScrap`):** E4 üründen seçilen parçaları stoğa ekler, hareket logu oluşturur ve anında `MatchingEngineService`'i tetikler.
  * **Tamir (`consumePartForUnit`):** Stoktan (veya uyumlu grup stoğundan) parçayı düşer, `unit_part_deficiencies` kaydını `FULFILLED` yapar ve ana ürünün kalite derecesini yükseltir.
* **`MatchingEngineService`:**
  * Stoğa yeni bir parça girdiğinde, hem doğrudan o `schema_part_id` için hem de bağlı olduğu `compatibility_group_id` içindeki diğer ürünlerin parçaları için `WAITING` statüsündeki ürünleri sorgular (FIFO - ilk bekleyen ürüne öncelik verir) ve otomatik rezervasyon (`RESERVED`) oluşturur.

---

## 6. React Frontend UX/UI Tasarımı

Kalite kontrol personelinin hızını kesmemek için tek ekranda çalışan **İnteraktif Şema Bileşeni (`ExplodedViewInspector`)** geliştirilecektir:

### Ekran Modları
1. **Şema Doğrulama / Düzenleme Modu (İlk Kurulum):**
   * Sol tarafta AI tarafından üretilmiş patlatılmış görsel ve üzerinde sürüklenebilir `A1, A2, B1` rozetleri.
   * Sağ tarafta Kärcher örneğindeki gibi gruplanmış **Parça Listesi (Kutu İçeriği)**.
   * Personel görselde boş bir yere tıklayarak yeni pin ekleyebilir, var olan pinin adını düzeltebilir veya *"Uyumlu Parça Bağla"* butonuyla başka bir ürünün parçasıyla eşleştirebilir.
2. **E4 Hurda Parça Söküm Modu (Salvage Mode):**
   * Ürün statüsü `E4` seçildiğinde açılır.
   * Personel şema üzerindeki sağlam parçalara tıklar (seçilen pinler yeşil yanar, alttaki listede checkbox işaretlenir).
   * Tek tıkla **"Seçili Parçaları Sarf Stoğuna Aktar"** butonuna basar. Sistem her parça için raf etiketi/kodu önerir ve varsa bekleyen tamir iş emirlerini ekranda gösterir.
3. **Eksik Parça & Tamir Modu (Deficiency & Repair Mode):**
   * Çalışan ama eksiği olan (`E2/E3`) ürünlerde personel eksik parçaya tıklar (pin kırmızı yanar).
   * Sistem anında sağ panelde stok durumunu gösterir:
     * *Stokta Var (Kendi Stoğu veya Uyumlu Model Stoğu):* **"Depodan Getir & Tamir Et"** butonu aktif olur.
     * *Stokta Yok:* **"Eksik Olarak İşaretle ve Beklemeye Al"** butonu ile ürün bekleme listesine alınır.

---

## 7. Aşamalı Uygulama Yol Haritası

| Faz | Kapsam | Tahmini Süre | Çıktı |
| :--- | :--- | :--- | :--- |
| **Faz 1: Temel Veri ve Manuel Şema** | PostgreSQL tabloları, NestJS CRUD API'leri, React üzerinde görsel yükleme + manuel pinleme + stok giriş/çıkış akışı. | 2 Hafta | AI olmadan da manuel şema yüklenip E4 söküm/tamir yapılabilir MVP. |
| **Faz 2: AI Şema Üretim Pipeline'ı** | BullMQ kuyruk yapısı, üretici doküman tarama, yazısız görsel üretimi ve Vision koordinat çıkarma entegrasyonu. | 2 Hafta | KK girişinde otomatik şema üretimi ve koordinat yerleşimi. |
| **Faz 3: Çapraz Uyumluluk & Eşleştirme** | `part_compatibility_groups` yapısı, `WAITING_FOR_PART` kuyruğu ve E4 sökümünde otomatik eşleştirme/bildirim motoru. | 1.5 Hafta | Farklı modeller arası parça paylaşımı ve otomatik tamir tetikleme. |
| **Faz 4: Maliyetlendirme & Raporlama** | Satın alma maliyet güncelleme event'leri, `PENDING_COST` geriye dönük değerleme ve kurtarılan parça kârlılık raporları. | 1 Hafta | Muhasebe/maliyet entegrasyonu ve yönetim panelleri. |