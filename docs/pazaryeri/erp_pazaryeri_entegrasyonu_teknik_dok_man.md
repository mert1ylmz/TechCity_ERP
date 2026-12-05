# ERP Pazaryeri Entegrasyonu
## Teknik Analiz, Resmî API Kuralları ve Uygulama Tasarım Dokümanı

**Sürüm:** 1.3 (20 Bölümlük Yapılandırılmış Sürüm + Ek B doğrulama bulguları + Ek C uygulama durumu)  
**Araştırma tarihi:** 4 Aralık 2026 · **Sürüm 1.2 doğrulaması:** 4 Aralık 2026 (resmî dokümanlar, yerleşik tarayıcı ile okundu)  
**Kapsam:** Trendyol, Hepsiburada, Amazon Selling Partner API (SP-API), n11, idefix  
**Hedef:** Mevcut ERP'ye merkezi, güvenilir, izlenebilir ve mümkün olduğunca otomatik çalışan pazaryeri yönetim katmanı eklemek.

> **Önemli kullanım notu:** Bu doküman teknik tasarım ve geliştirme başlangıç dokümanıdır; pazaryerlerinin resmî API dokümantasyonunun yerine geçmez. API sözleşmeleri, limitler, erişim izinleri ve satıcı hesabına özel kurallar değişebilir. Canlıya çıkmadan önce ilgili endpoint'in güncel resmî sayfası, satıcı hesabı ve test ortamı üzerinden tekrar doğrulanmalıdır. Aşağıdaki limitler yalnızca kaynakta açıkça belirtilen ilgili servis/işlem için geçerlidir; platformun bütün API'lerine genellenmemelidir.

---

# 1. Sistem mimarisi ve genel yaklaşım

Bu çalışmanın amacı ERP'deki satılabilir ürünlerin pazaryerlerine aktarılması, kanallardaki ilanların yönetilmesi, stok/fiyat senkronizasyonu, siparişlerin merkezi olarak alınması, sevkiyat ve fatura bilgilerinin gönderilmesi, iptal/iade süreçlerinin izlenmesi ve finansal mutabakatın yapılmasıdır.

## 1.1 Ana tasarım ilkeleri

1. **ERP ana veri kaynağıdır.** Ürün kimliği, depo stoğu, maliyet ve kalite durumu ERP'den yönetilir.
2. **Pazaryeri ilanı, ERP ürün kartından ayrıdır.** Aynı ERP ürünü her kanalda farklı başlık, kategori, açıklama, fiyat, varyant veya ilan kimliğine sahip olabilir.
3. **Ortak çekirdek + pazaryeri adaptörleri kullanılır.** İş süreçleri tek bir ortak modelle çalışır; her adaptör ilgili platformun API sözleşmesine çeviri yapar.
4. **Harici API çağrıları asenkron yürütülür.** Kullanıcı işlemi kuyruğa alınır; sonuç, batch/task sorgusu veya webhook ile tamamlanır.
5. **Her dış işlem izlenebilir ve tekrar çalıştırılabilir olmalıdır.**
6. **Stok doğruluğu önceliklidir.** Sipariş geldiğinde yerel rezervasyon atomik yapılır; kanal stokları gecikmeden güncellenir.
7. **Webhook tek başına yeterli değildir.** Webhook desteklenmeyen olaylar polling ile alınır; periyodik mutabakat yapılır.
8. **Otomasyon kontrollüdür.** Fiyat, stok, ürün yayınlama ve iade kararları kural motoruyla yönetilir; riskli işlemlerde insan onayı istenir.

## 1.2 Kapsam ve mevcut ERP ile entegrasyon yaklaşımı

Mevcut ürün, depo, stok, sipariş, kalite kontrol ve finans altyapısı korunmalıdır. Pazaryeri modülü mevcut iş kurallarını tekrar yazmamalı; mevcut servisleri çağırmalı veya domain event'leri dinlemelidir.

**Kapsam içi modüller:**
- Mağaza/hesap bağlantıları ve yetkilendirme
- Ürün kataloğu, kategori ve özellik eşleştirme
- Ürün yayınlama, güncelleme, pasife alma
- Stok havuzu, kanal tahsisi, güvenlik stoğu
- Kanal bazlı fiyat ve fiyat kuralları
- Sipariş, sipariş kalemi, paket ve teslimat durumları
- Depo toplama, paketleme, kargo ve fatura
- İptal, iade, iade kabul ve kalite kontrol
- Komisyon, hakediş, ödeme ve mutabakat
- Müşteri/ürün soruları (API ve hesap yetkisi varsa)
- Log, hata kuyruğu, alarm ve raporlama

**Kapsam dışı / ayrı faz konuları:** Reklam kampanyası yönetimi, buybox/rekabetçi fiyat otomasyonu, FBA/fulfillment operasyonlarının tüm ayrıntıları, muhasebe/ERP genel defter entegrasyonu ve çok şirketli konsolidasyon.

## 1.3 Merkezi veri ve olay akışı

```text
ERP Ürün / Depo / Kalite Kontrol
              |
              v
       Satılabilir Ürün Havuzu
              |
              v
        Marketplace Core
  Ürün | Stok | Fiyat | Sipariş | İade
              |
              v
      Marketplace Adapter Layer
   Trendyol | HB | Amazon | n11 | idefix
              |
              v
      Pazaryeri hesapları / ilanları
              |
              v
  Sipariş / Kargo / İade / Finans olayları
              |
              v
       ERP operasyon servisleri
```

---

# 2. Ortak Marketplace Core ve adapter yapısı

## 2.1 Bileşenler

### Marketplace Core
Platformdan bağımsız iş kurallarını içerir:
- Ürün yayınlama uygunluğu
- Kanal ürün eşleştirme
- Stok tahsisi ve kullanılabilir stok
- Fiyat politikası ve minimum kâr kontrolü
- Sipariş içe aktarma ve rezervasyon
- İade durum makinesi
- Mutabakat ve hata yönetimi

### Marketplace Adapter
Her platform için ayrı implementasyon:
- Kimlik doğrulama
- Endpoint ve payload eşleştirmesi
- Platform durum kodlarını ortak statülere dönüştürme
- Sayfalama ve tarih filtreleri
- Rate-limit yönetimi
- Batch/task sonucu sorgulama
- Webhook imza/kimlik doğrulama ve event parse etme

### Job Queue / Worker
Ürün, stok, fiyat, sipariş ve iade işlemlerini arka planda yürütür. Redis/BullMQ, RabbitMQ veya mevcut altyapının desteklediği kuyruk teknolojisi seçilebilir. Birden fazla kuyruk teknolojisi aynı anda kullanılmamalıdır; mevcut operasyonel yetkinlik ve backend yapısına göre seçim yapılmalıdır.

Önerilen kuyruklar:
- `marketplace.product.publish`
- `marketplace.product.update`
- `marketplace.inventory.sync`
- `marketplace.price.sync`
- `marketplace.orders.pull`
- `marketplace.shipment.update`
- `marketplace.returns.pull`
- `marketplace.reconciliation`
- `marketplace.dead-letter`

## 2.2 Adapter sözleşmesi

Aşağıdaki arayüz kavramsal örnektir. Platformların tümü aynı operasyonu desteklemediğinden capability kontrolü ayrıca zorunludur.

```typescript
type Capability =
  | "PRODUCT_CREATE"
  | "PRODUCT_UPDATE"
  | "PRODUCT_ARCHIVE"
  | "INVENTORY_UPDATE"
  | "PRICE_UPDATE"
  | "ORDER_PULL"
  | "ORDER_CANCEL"
  | "SHIPMENT_UPDATE"
  | "INVOICE_SUBMIT"
  | "RETURN_PULL"
  | "RETURN_DECISION"
  | "WEBHOOK";

interface MarketplaceAdapter {
  getCapabilities(): Capability[];

  testConnection(): Promise<ConnectionTestResult>;

  getCategories(): Promise<MarketplaceCategory[]>;
  getCategoryAttributes(categoryId: string): Promise<MarketplaceAttribute[]>;

  createOrPublishProduct(
    product: ChannelProduct
  ): Promise<ExternalOperationResult>;

  updateProduct(
    product: ChannelProduct
  ): Promise<ExternalOperationResult>;

  updateInventory(
    items: ChannelInventory[]
  ): Promise<ExternalOperationResult>;

  updatePrices(
    items: ChannelPrice[]
  ): Promise<ExternalOperationResult>;

  pullOrders(cursor?: string): Promise<PullResult<MarketplaceOrder>>;
  pullReturns(cursor?: string): Promise<PullResult<MarketplaceReturn>>;

  getOperationStatus(
    externalOperationId: string
  ): Promise<ExternalOperationStatus>;
}
```

`ExternalOperationResult` en az şu alanları taşımalıdır:
- `accepted`: istek kabul edildi mi?
- `externalOperationId`: batch/task ID
- `status`: queued, processing, completed, failed, partial
- `itemResults`: ürün/kalem bazlı sonuç
- `retryAfter`: platformun bildirdiği bekleme süresi
- `rawResponseReference`: ham yanıtın güvenli log referansı

## 2.3 Capability matrix ve platformlar arası farklar

Her mağaza/hesap ve API sürümü için yetenekler kayıt altında tutulmalıdır:

| Konu / Capability | Trendyol | Hepsiburada | Amazon | n11 | idefix |
|---|---|---|---|---|---|
| **Kimlik doğrulama** | Basic Auth + User-Agent | Servise göre güncel token/Basic | LWA OAuth 2.0, role | REST header appKey/appSecret; SOAP body auth | Base64 vendor token, X-API-KEY |
| **Ürün oluşturma** | Evet, V2 | Katalog akışı | Listings/Feeds | Evet | Evet |
| **Katalog eşleştirme** | Barkod/kategori servisleri | Katalog akışı | Catalog Items (ASIN) | SearchCatalog | Hızlı yükleme/match |
| **Stok / Fiyat** | Evet | Listing | Listings/Feeds | Evet | Evet |
| **Sipariş ana modeli** | Shipment package | Sipariş/paket | Order | Shipment package | Order + shipment |
| **İade** | Claim/return servisleri | İade akışına göre | Returns API | İade/iptal | İade listesi |
| **Asenkron işlem** | Batch request | Feed/işlem süreçleri | Feeds processing | taskId/TaskDetails | batchRequestId |
| **Rate limit** | Endpoint/ilan limiti | IP/servis bazlı | Usage plan, rate + burst | Servis bazlı | Header ile dinamik |
| **Bildirim / Webhook** | Sipariş webhook | Sipariş webhook modeli | Notifications API | Hesap/servis kapsamına göre kontrol | Dokümana göre kontrol |

Tablo başlangıç niteliğindedir. Canlı hesap, API sürümü, bölge ve rol yetkileri üzerinden doğrulanmadan "destekleniyor" varsayılmamalıdır.

---

# 3. Veritabanı modelleri ve ilişkiler

Aşağıdaki şema ilişkisel veritabanı için mantıksal taslaktır. Mevcut ERP tablolarına göre uyarlanmalıdır.

## 3.1 İlişki özeti (ER yapısı)

- `marketplace_connections` (1) $\rightarrow$ (N) `marketplace_listings`, `marketplace_orders`, `marketplace_returns`, `marketplace_sync_jobs`, `marketplace_settlements`
- `marketplace_listings` (1) $\rightarrow$ (1..N) `marketplace_inventory`, `marketplace_prices`
- `marketplace_orders` (1) $\rightarrow$ (N) `marketplace_order_items`
- `marketplace_sync_jobs` (1) $\rightarrow$ (N) `marketplace_sync_logs`

## 3.2 Temel tablolar

### `marketplace_connections`
- `id`
- `marketplace` (TRENDYOL, HEPSIBURADA, AMAZON, N11, IDEFIX)
- `store_name`
- `seller_account_id`
- `environment` (STAGE, PRODUCTION)
- `credential_secret_ref`
- `status`
- `last_successful_sync_at`
- `created_at`, `updated_at`

Kimlik bilgileri tabloda açık metin olarak saklanmamalı; secret manager/KMS veya şifreli secret alanı kullanılmalıdır.

### `marketplace_listings`
- `id`
- `connection_id`
- `erp_product_id`
- `erp_variant_id`
- `external_product_id`
- `external_listing_id`
- `external_sku`
- `external_barcode`
- `external_status`
- `internal_status`
- `channel_title`
- `channel_category_id`
- `last_published_at`
- `last_synced_at`
- `last_error_code`
- `last_error_message`

Unique constraint önerisi: `(connection_id, erp_variant_id, external_listing_id)` ve ayrıca platformun gerçek tekillik anahtarına göre uygun unique indeks.

### `marketplace_category_mappings`
- `connection_id`
- `erp_category_id`
- `external_category_id`
- `mapping_status`
- `approved_by`
- `approved_at`

### `marketplace_attribute_mappings`
- `connection_id`
- `erp_attribute_id`
- `external_attribute_id`
- `external_value_id`
- `transform_rule`

### `marketplace_inventory`
- `connection_id`
- `listing_id`
- `warehouse_id`
- `allocated_quantity`
- `last_sent_quantity`
- `last_confirmed_quantity`
- `last_synced_at`
- `sync_status`

### `marketplace_prices`
- `connection_id`
- `listing_id`
- `currency`
- `base_price`
- `sale_price`
- `minimum_price`
- `maximum_price`
- `commission_rate`
- `shipping_cost`
- `other_costs`
- `price_rule_id`
- `last_sent_price`
- `last_confirmed_price`

### `marketplace_orders`
- `id`
- `connection_id`
- `external_order_id`
- `external_package_id`
- `order_status`
- `payment_status`
- `order_created_at`
- `external_updated_at`
- `imported_at`
- `billing_address_snapshot`
- `shipping_address_snapshot`
- `currency`
- `gross_total`
- `discount_total`
- `shipping_total`
- `raw_payload_ref`

Unique constraint: `(connection_id, external_order_id, external_package_id)`; platformın sipariş/paket ayrımına göre doğru anahtar belirlenmelidir.

### `marketplace_order_items`
- `id`
- `marketplace_order_id`
- `external_line_id`
- `erp_product_id`
- `erp_variant_id`
- `external_sku`
- `barcode`
- `quantity`
- `unit_price`
- `seller_discount`
- `marketplace_discount`
- `commission_amount`
- `tax_amount`
- `item_status`

### `marketplace_returns`
- `id`
- `connection_id`
- `external_return_id`
- `external_order_id`
- `external_line_id`
- `reason_code`
- `return_status`
- `requested_quantity`
- `received_quantity`
- `decision`
- `inspection_status`
- `refund_amount`
- `created_at`, `updated_at`

### `marketplace_sync_jobs`
- `id`
- `connection_id`
- `operation_type`
- `entity_type`
- `entity_id`
- `idempotency_key`
- `payload_hash`
- `status`
- `attempt_count`
- `next_attempt_at`
- `external_operation_id`
- `correlation_id`
- `last_error_code`
- `last_error_message`
- `created_at`, `completed_at`

### `marketplace_sync_logs`
- `id`
- `job_id`
- `request_method`
- `endpoint_template`
- `http_status`
- `duration_ms`
- `response_summary`
- `created_at`

PII ve token içeren ham istek/yanıtlar loglanmamalı. Gerekli ham payload'lar şifreli, erişimi kısıtlı ve saklama politikası tanımlı depoda tutulmalıdır.

### `marketplace_settlements`
- `connection_id`
- `external_transaction_id`
- `order_id`
- `transaction_type`
- `gross_amount`
- `commission_amount`
- `shipping_amount`
- `refund_amount`
- `net_amount`
- `currency`
- `transaction_date`
- `payout_date`
- `reconciliation_status`

---

# 4. Trendyol API teknik incelemesi

Resmî dokümantasyon:
- https://developers.trendyol.com/
- https://developers.trendyol.com/v2.0/
- https://developers.trendyol.com/docs/ürün-v2-api-endpoint
- https://developers.trendyol.com/v2.0/docs/authorization
- https://developers.trendyol.com/v2.0/docs/1-service-limitations
- https://developers.trendyol.com/v2.0/docs/webhook-model

## 4.1 Kapsam
Trendyol Partner API; ürün aktarımı, ürün/kategori bilgileri, stok-fiyat güncelleme, sipariş paketleri, fatura, müşteri soruları ve ilgili satıcı operasyonlarını destekler.

## 4.2 Kimlik doğrulama ve güvenlik
- Basic Authentication kullanılır.
- `supplierId`, API Key ve API Secret satıcı panelindeki Entegrasyon Bilgileri bölümünden alınır.
- Stage ve production bilgileri farklıdır; ortam başına ayrı credential saklanmalıdır.
- Bütün isteklerde `User-Agent` zorunludur. Eksik olduğunda 403 dönebilir.
- User-Agent örüntüsü: `{SellerId} - {IntegratorName}` veya `{SellerId} - SelfIntegration`.
- Entegratör adı alfanümerik ve dokümanda belirtilen uzunluk sınırına uygun olmalıdır.

## 4.3 Rate limit
Trendyol yetkilendirme/limit dokümanında aynı endpoint'e 10 saniyede en fazla 50 istek kuralı belirtilir. Aşımda 429 `too.many.requests` görülebilir. Bunun yanında servis limitleri tablosunda servis/operasyon ve satıcının ilan limitine göre farklı dakikalık sınırlar da bulunur:
- Ürün oluşturma: 1000 request/min
- Ürün güncelleme: 1000 request/min
- Batch sonuç kontrolü: 1000 request/min
- Ürün filtreleme: 2000 request/min
- Ürün silme: 100 request/min
- Marka/kategori listeleri: 50 request/min

Sipariş servislerinde `Get Shipment Packages` limiti satıcının ilan limitine göre farklılaşabilir (50.000 ilan limitinde 30 request/min, 75.000'de 40, 150.000'de 50, 500.000 veya limitsiz hesaplarda 100 request/min).

**ERP uygulaması:** Trendyol adaptöründe hem endpoint bazlı token bucket hem de 10 saniyelik ortak pencere limiti uygulanmalıdır.

## 4.4 Ürün ve katalog API'leri
Güncel ürün V2 servis listesinde örnek operasyonlar:
- Marka listesi: `GET /integration/product/brands`
- Kategori listesi: `GET /integration/product/product-categories`
- Kategori özellikleri: `GET /integration/product/categories/{categoryId}/attributes`
- Özellik değerleri: `GET /integration/product/categories/{categoryId}/attributes/{attributeId}/values`
- Ürün oluşturma V2: `POST /integration/product/sellers/{sellerId}/v2/products`
- Onaysız ürün güncelleme: `POST /integration/product/sellers/{sellerId}/products/unapproved-bulk-update`
- Onaylı ürün içerik güncelleme: `POST /integration/product/sellers/{sellerId}/products/content-bulk-update`
- Onaylı varyant güncelleme: `POST /integration/product/sellers/{sellerId}/products/variant-bulk-update`
- Teslimat bilgisi güncelleme: `POST /integration/product/sellers/{sellerId}/products/delivery-info-bulk-update`
- Stok/fiyat: `POST /integration/inventory/sellers/{sellerId}/products/price-and-inventory`
- Batch sonuç: `GET /integration/product/sellers/{sellerId}/products/batch-requests/{batchRequestId}`
- **Paket statüsü (Türkiye, doğrulandı, sürüm 1.3 düzeltmesi):** `PUT /integration/order/sellers/{sellerId}/shipment-packages/{packageId}`. Gövde: `{lines:[{lineId,quantity}], params:{invoiceNumber?}, status:"Picking"|"Invoiced"}`. `Invoiced` için fatura numarası zorunludur. Satıcı takip numarası göndermez; gönderim `getShipmentPackages` içindeki `cargoTrackingNumber` ile yapılır.
- **Tedarik edememe (iptal):** `PUT .../shipment-packages/{packageId}/items/unsupplied`. Gövde: `{lines:[{lineId,quantity}], reasonId}`; sebepler 500–506 (500 = stok tükendi). Paket bozulur, aynı orderNumber altında yeni paket oluşur.
- **Not (sürüm 1.3):** Önceki sürümlerde Türkiye için yazılan `.../tracking-details` (v3) ucu uluslararası pazaryeri dokümanına aittir; Türkiye entegrasyonunda kullanılmaz. Kodda Trendyol adaptörü takip numarası göndermez.
- **Model uyarısı:** Mayıs 2025 duyurusuna göre Aras Cargo satıcı ödemeli akışta takip no servisi kapatılmış ve `getShipmentPackages` içindeki `cargoTrackingNumber` kullanılmaya başlanmıştır. Kargo firmasına göre hangi modelin geçerli olduğu canlı hesapta doğrulanmadan kodlanmamalıdır.
- **Seller-pays kargo kodları (doğrulandı, Avrupa):** DHL=`DHLMP`, Hermes=`HERMESMP`, DHL Express=`DHLEXPMP`, DPD=`DPDMP`. Aras Cargo bu tabloda yer almıyor. Trendyol changelog'u (08.05.2025): Aras Kargo satıcı öder modelinde `updateTrackingNumber` kapatıldı; paketler `getShipmentPackages` içindeki `cargoTrackingNumber` ile kargo firmasına teslim edilir, entegrasyon 30.06.2025 itibarıyla bu modele geçirilmelidir. Sendeo, 30.12.2024 itibarıyla Kolay Gelsin ile değiştirildi.
- **Ek v3 uçları (doğrulandı, başlık düzeyinde):** Change Cargo Provider, Notify Deci and Box Quantity, Webhook (Shipment Packages), Getting Common Label, Rejected Package Update Tracking Number.

**Sürüm uyarısı:** Resmî doküman, Product V1 ve Order V1 servislerinin 15 Ekim 2026 itibarıyla kapatılacağını duyurmuştur. Araştırma tarihi 4 Aralık 2026 olduğundan tüm geliştirmeler V2'ye göre yapılmalıdır.

## 4.5 Stok, fiyat, sipariş ve webhook
- **Stok/fiyat:** Ayrı servis ailesindedir. Batch sonucu takip edilmeden başarılı kabul edilmemelidir.
- **Sipariş:** Paket bazında yönetilmelidir. Tek sipariş birden fazla shipment package'a bölünebilir. `getShipmentPackages` V2 için tek istekte en fazla `size=200`, sıfır tabanlı sayfalama ve erişilebilir sorgu penceresinde en fazla 10.000 shipment package kuralı vardır.
- **Webhook:** `POST https://apigw.trendyol.com/integration/webhook/sellers/{sellerId}/webhooks` üzerinden kurulur. Örnek durumlar: `CREATED`, `PICKING`, `INVOICED`, `SHIPPED`, `CANCELLED`, `DELIVERED`, `UNDELIVERED`, `RETURNED`, `UNSUPPLIED`, `AWAITING`, `UNPACKED`, `AT_COLLECTION_POINT`, `VERIFIED`.

---

# 5. Hepsiburada API teknik incelemesi

Resmî dokümantasyon:
- https://developers.hepsiburada.com/tr/
- https://developers.hepsiburada.com/en/companies/hepsiburada
- https://developers.hepsiburada.com/tr/search

## 5.1 Kapsam ve entegrasyon modeli
Hepsiburada Developer Portal; katalog ürün entegrasyonu, listing entegrasyonu, sipariş entegrasyonu, fatura/muhasebe ve lojistik/HepsiJet/Hepsilojistik servislerini ayrı alanlar olarak sunar:
- **Catalog Product Integration:** Ürün bilgisinin kataloğa gönderilmesi
- **Listing Integration:** Satıcının kendi teklif/ilanındaki stok, fiyat ve kargo hazırlık süresi
- **Order Integration:** Siparişlerin satıcının kendi sisteminden görüntülenmesi ve yönetilmesi
- **Accounting/Billing:** Fatura ve finansal operasyonlar

## 5.2 Authentication
Yeni portal başlangıç örneğinde token almak için:
`POST https://api.hepsiburada.com/v3/auth`

Body:
```json
{
  "client_id": "YOUR_CLIENT_ID",
  "client_secret": "YOUR_CLIENT_SECRET",
  "grant_type": "client_credentials"
}
```

Bazı katalog ve ayrı servis kılavuzlarında HTTP Basic Auth da belirtilmektedir. Bu nedenle **bütün Hepsiburada endpoint'lerinin tek bir auth yöntemini kullandığı varsayılmamalıdır**.

## 5.3 Rate limit ve pagination
- Katalog servisleri için `page` 0'dan başlar, `size` en fazla 100'dür, `merchantId` zorunludur ve IP başına 180 istek/dakika belirtilmektedir.
- Ürün güncelleme rehberinde IP başına 100 istek/dakika; sipariş servisleri için saniyede 1.000 istek limit notu yer alır.
- **Listing güncelleme kuralları:**
  - Aynı anda devam eden/bekleyen update işlemi en fazla 5
  - Tek istekte en fazla 4.000 SKU
  - Satışı kapatmak için stok veya fiyatın sıfır gönderilmesi
  - Satışı açmak için stok ve fiyatın sıfırdan farklı olması
  - Kategori bazlı fiyat threshold kontrolü (eşik dışı fiyat değişikliğinde SKU kilitlenebilir)

## 5.4 Ürün katalog girişi, listing ve sipariş
- **Katalog:** Kategori zorunludur. Ürün bilgileri `.json` dosya formatında form-data ile yüklenir. Görsel URL erişilebilir ve PNG/JPG olmalıdır. Varyantlı ürünlerde ortak `VaryantGroupID` kullanılır.
- **Listing:** ERP `hbSku`/merchant SKU ve `merchantId` eşleşmesini tutmalıdır. Sıfır stok göndermek ile ilanı arşivlemek ayrı iç durumlar olarak modellenmelidir.
- **Sipariş:** Test endpoint'lerinde `-sit` ibaresi bulunur. Kargoya verilmiş siparişler rehberinde yalnızca son bir aylık veriye erişilebildiği ve maksimum limitin 50 olduğu belirtilen servis bulunmaktadır; bu nedenle düzenli incremental pull şarttır.
- **Sipariş yaşam döngüsü webhook'tur (Sürüm 1.2, doğrulandı):** Create Order, Create Packages, Order Cancel, Unpack, Intransit, Deliver, Undeliver ve Change Shipping Address olayları HB tarafından satıcının endpoint'ine `PUT` ile gönderilir. 2xx dışı yanıtlarda HB yeniden dener; idempotent alıcı ve inbox kaydı gerekir. Polling yalnızca yedek olarak kalır.
- **Kargo bildirimi (doğrulandı):** `POST /packages/merchantid/{merchantId}/packagenumber/{packagenumber}/intransit` — zorunlu `shippedDate`; opsiyonel `trackingNumber`, `trackingUrl`, `trackingPhoneNumber`, `cost`, `deci`, `tax`, `estimatedArrivalDate`.
- **Kargo firması değiştirme (doğrulandı):** paketlenmemiş ve paketli sipariş için GET (uygun firmalar) ve PUT (firma değiştirme) uçları.
- **İptal bilgisi gönderme (doğrulandı):** satıcının HB'ye bildirdiği iptal için POST ucu; "İptal Siparis Bilgileri Listeleme" GET ucu.
- **Talep (claim) (kısmen doğrulandı):** `POST https://claim-stub-external-sit.hepsiburada.com/claims/merchant/{merchantid}/create` (type: change, missingitem, missingpart, missinginvoice, extraproduct, return, renewproduct) ve `GET https://oms-external-sit.hepsiburada.com/claims/merchantId/{merchantId}` (beginDate, endDate, offset, limit). Kabul: `POST https://oms-external-sit.hepsiburada.com/claims/number/{claimNumber}/accept` (`FinalizedWith`, `InvoiceLink`, `AcceptionReason` opsiyonel). Ret: `POST .../claims/number/{claimNumber}/reject` (`ClaimRejectionReason` ve `MerchantStatement` zorunlu; `Reports`, `UploadedReportsUrls` opsiyonel).
- **Limit:** Sipariş servisleri 1 saniyede 1000 istek; aşımda 429 ve `X-RateLimit-Remaining/Limit/Reset` header'ları.

---

# 6. Amazon SP-API teknik incelemesi

Resmî dokümantasyon:
- https://developer-docs.amazon.com/sp-api/
- https://developer-docs.amazon.com/sp-api/docs/onboarding-overview
- https://developer-docs.amazon.com/sp-api/reference/welcome-to-api-references
- https://developer-docs.amazon.com/sp-api/docs/usage-plans-and-rate-limits

## 6.1 Amazon'ın model farkı
Amazon'da katalog ürünü (`ASIN`), satıcı teklifi (`Seller SKU`), `Seller ID`, `Marketplace ID` ve gönderim kanalı (`MFN` veya `FBA`) kavramları ayrıdır. Bir ürünün Amazon kataloğunda bulunması, satıcının o üründe aktif teklifi olduğu anlamına gelmez.

## 6.2 Onboarding ve kimlik doğrulama
- Login with Amazon (LWA) OAuth 2.0 kullanılır.
- Refresh token'ın yıllık yenilenmesi gerekir.
- Private application için self-authorization kullanılabilir (uygulama başına en fazla 10 authorization notu bulunur).
- Kişisel veriye (PII) erişen Restricted Data kapsamları (RDT) ek güvenlik ve uygun rol yetkisi gerektirir.
- Bölge (region) ve marketplace ID eşleştirmesi kritik öneme sahiptir.

## 6.3 Rate limit
Amazon'da tek bir sabit limit yoktur; operasyon, satıcı/uygulama çifti, bölge ve dynamic usage plan'a göre belirlenir. Yanıt başlığındaki `x-amzn-RateLimit-Limit` değeri gözlemlenmeli, 429 yanıtlarında `Retry-After` ve exponential backoff + jitter uygulanmalıdır.

## 6.4 Temel API aileleri ve Sandbox
- **Catalog Items API:** ASIN ve GTIN/EAN üzerinden katalog arama.
- **Listings Items API:** Seller SKU bazlı ilan oluşturma/güncelleme.
- **Product Type Definitions API:** Kategori/ürün tipine göre zorunlu/opsiyonel attribute şemalarını dinamik alma.
- **Feeds API:** Toplu ürün, fiyat ve envanter gönderimleri (feed ID ile processing report takibi).
- **Orders API:** Sipariş ve kalem verileri (PII rolüne göre adres/alıcı alanları kısıtlı olabilir).
- **Notifications API:** SQS veya EventBridge üzerinden olay bildirimleri.
- **Returns / Finances / Reports API:** İade ve finansal mutabakat verileri.
- **Sandbox:** Static sandbox (pattern matching ile mock yanıtlar) ve Dynamic sandbox (sınırlı operasyonlarda gerçekçi davranış) ayrımı dikkate alınmalıdır.
- **putListingsItem (Sürüm 1.2, doğrulandı):** Yeni ilan oluşturur veya mevcut içeriği tamamen değiştirir. Ürün tipi (Product Type Definitions) şemasına uygun JSON gerekir; gönderilmeyen alanlar mevcut ilanda silinebilir. Rate limit (Listings Items API v2021-08-01): hesap-uygulama çifti başına 5 istek/sn, uygulama başına 100 istek/sn, burst 5. Eski v2020-09-01 sürümünde burst 10 (legacy).
- **getListingsItem / searchListingsItems:** ilan durumu sorgusu için; her biri hesap-uygulama çifti başına 5 istek/sn.
- **Merchant Fulfillment API:** kargo etiketi üretme, sevkiyat iptali, sipariş karşılama. **Notifications:** shipment tracking bildirimleri. **Orders:** "Confirm the shipment status" ucu ile kargo durumu onaylanır. Merchant Fulfillment `Direct-to-Consumer Shipping (Restricted)` rolü ve uygulama kaydında aynı rolün seçilmesini gerektirir; akış: Orders API ile MFN siparişlerin tespiti → `getEligibleShipmentServices` → `createShipment`. Restricted roller PII içerdiği için veri kullanımı ve güvenlik kontrolleri hakkında ek bilgi ister. Rol geliştirici profilinden talep edilir; Amazon onaylarsa uygulama yapılandırmasına eklenir ve yeni refresh token için yeniden yetkilendirme gerekir. Rol yoksa operasyon 403 döner.

---

# 7. n11 API teknik incelemesi

Resmî dokümantasyon:
- https://developer.n11.com/documentation/
- https://developer.n11.com/documentation/n11-marketplace-entegrasyonu/hizli-urun-yukleme/
- https://developer.n11.com/documentation/n11-siparis-entegrasyonu/siparis-listeleme-servisi/

## 7.1 API aileleri ve Authentication
- **Authentication:** Yeni REST servislerinde header içinde `appKey` ve `appSecret` gönderilir. Eski SOAP katalog servisinde (`https://api.n11.com/ws/CatalogService.wsdl`) ise request body içinde `auth.appKey` ve `auth.appSecret` yer alır. İki yöntem ayrı implemente edilmelidir.

## 7.2 Katalog ve hızlı ürün yükleme
- **SearchCatalog (SOAP):** Kategori ID girilirse marka veya ürün adı zorunludur. Ürün adı aramasında 10 karakter ve üzeri adlar desteklenir. Catalog ID veya GTIN öncelik sırası uygulanır.
- **Hızlı ürün yükleme:** `POST https://api.n11.com/ms/product/tasks/product-create`
  - Tek istekte maksimum 1.000 SKU gönderilebilir.
  - Başarılı istek `taskId` döndürür; sonuç `TaskDetails` ile izlenir.
  - `barcode` veya `catalogId` zorunludur (ikisi doluysa `catalogId` önceliklidir).
  - Ürün bazında `shipmentTemplate` ve en alt seviye `categoryId` zorunludur.

## 7.3 Sipariş listeleme ve toplama talebi
- **Sipariş listeleme:** `GET https://api.n11.com/rest/delivery/v1/shipmentPackages`
  - Dakikada en fazla 1.000 istek limiti vardır.
  - `status` her istekte tek değer alır (`Created`, `Picking`, `Shipped`, `Cancelled`, `Delivered`, `Unpacked`, `UnSupplied`).
  - `page=0` ile başlar, `size` en fazla 100'dür.
  - Tarih parametreleri millisecond timestamp (GMT+3) formatındadır; yalnızca tek tarih verilirse 15 günlük pencere döner.
  - Kasım 2024 öncesi siparişler bu servisten dönmez.
  - `micro=true` e-ihracat siparişlerini, `deliveryAddressType` teslimat noktası siparişlerini işaretler.
  - Satıcıya fatura edilecek tutar için satır bazındaki `sellerInvoiceAmount` toplamı esas alınmalıdır.
- **Toplama talebi:** `PUT https://api.n11.com/rest/delivery/v1/collectionRequest` (`Picking` statüsündeki paketin tüm kalemleri eksiksiz gönderilmelidir).
- **Sipariş kalemi onayı (doğrulandı):** `PUT https://api.n11.com/rest/order/v1/update`, gövdede `lines[].lineId` ve tek `status: "Picking"`. Yalnızca `Created` statüsündeki kalemler onaylanabilir.
- **İade (doğrulandı, SOAP `https://api.n11.com/ws/ReturnService.wsdl`):** ClaimReturnList (sayfa başına 20 kayıt; `searchData.status`: REQUESTED, CANCELLED, DENIED, PENDING, PENDED, APPROVED, MANUAL_REFUND, APPROVAL_WAITING, ALL), ClaimReturnApprove, ClaimReturnDeny, ClaimReturnPending ve ret/erteleme sebep listeleri.
- **Parçalı iptal (doğrulandı, `https://api.n11.com/ws/ClaimCancelService.wsdl`):** ClaimCancelPartial — yalnızca Onaylandı ve Geciken Kargolama statüsündeki sipariş kalemleri için kalem ve adet bazlı iptal. Yeni sipariş iptali satıcı panelinin "Reddet" akışıyla yapılır.
- **Ürün durumu sorgulama (doğrulandı):** `GET https://api.n11.com/ms/product-query` — `productStatus` (Active, InCatalogApproval, Suspended, CatalogRejected, Prohibited, Unlisted, InApproval), `saleStatus`, `quantity`, `rejectInfo`. Yayın doğrulaması için kullanılabilir.
- **Kargo bildirimi (doğrulandı):** `PUT https://api.n11.com/rest/delivery/v1/collectionRequest` ile firma kodu (`HLZ`, `CEVA`, `BL`), koli adedi ve desi bildirilir; takip no bu uçta değil, n11 tarafında oluşur ve sipariş listesinde (`cargoTrackingNumber`, `cargoTrackingLink`) okunur. Paket bölme (`POST .../splitCombinePackage`) yeni paket ve yeni `cargoTrackingNumber` üretir; yalnızca Picking statüsündeki siparişlerde çalışır. Miktar bazlı bölme (`POST .../splitPackageByQuantity`) da yeni `cargoTrackingNumber` üretir. Sipariş, kalem, toplama, paket bölme ve iptal sayfaları tarandı; takip güncelleme ucu bulunmadı.

---

# 8. idefix API teknik incelemesi

Resmî dokümantasyon:
- https://developer.idefix.com/
- https://developer.idefix.com/authorization
- https://developer.idefix.com/api
- https://developer.idefix.com/api/urun-entegrasyonu
- https://developer.idefix.com/api/siparis-entegrasyonu/siparislerin-alinmasi

## 8.1 Authentication ve Rate limit
- **Authentication:** `VENDOR TOKEN = base64_encode(ApiKEY:ApiSecret)` üretilir ve header'da `X-API-KEY` olarak gönderilir. Hatalı yetkide 401 `VENDOR_TOKEN_NOT_EXIST` döner.
- **Rate limit:** 429 yanıtında `X-Api-Call-Limit` ve `Retry-After` header'ları okunarak dinamik bekleme uygulanmalıdır.

## 8.2 Ürün/katalog ve stok/fiyat akışı
- **Hızlı ürün yükleme:** Kataloğunda bulunan ve global barkodu olan ürünler mapping sürecine girmeden aktarılabilir.
- **Yeni ürün yükleme:** Marka/kategori/attribute doldurulur, `batch-result` ile sorgulanır. Katalogda eşleşme varsa `matchedProduct` döner ve satıcı onayı/reddi beklenir. Ürün gönderiminden itibaren 24 saat içinde onaylanırsa ilk gönderimdeki satış bilgileriyle envantere eklenir; 24 saat geçerse stok/fiyat yeniden gönderilmelidir.
  - Durum makinesi: `SUBMITTED -> MATCHED_PENDING_DECISION -> APPROVED/REJECTED -> INVENTORY_PENDING -> ACTIVE`
- **Stok ve fiyat:** `POST https://merchantapi.idefix.com/pim/catalog/{vendorId}/inventory-upload`
  - Yalnızca onaylı ürünlere gönderilir; `barcode` zorunludur. `batchRequestId` ile `inventory-result` üzerinden takip edilir.

## 8.3 Sipariş ve iade
- **Sipariş çekme:** `GET https://merchantapi.idefix.com/oms/{vendorId}/list` (`orderNumber` ana sipariş, `id` shipment kaydıdır; `lastUpdatedAt` ile incremental çekim yapılmalıdır).
- **İade:** `GET https://merchantapi.idefix.com/oms/{vendorId}/claim-list` (İade onaylama, ret sebebi ve fiziksel teslim bildirim servisleri ayrıdır).
- **İade onayı (doğrulandı):** `POST https://merchantapi.idefix.com/oms/{vendorId}/{claimId}/claim-approve`, gövde `{"claimLineIds": [...]}`.
- **İade reddi (doğrulandı):** `POST https://merchantapi.idefix.com/oms/{vendorId}/{claimId}/claim-decline-request` — `id` (kalem), `claimDeclineReasonId` (zorunlu), `description`, `images`. Sebepler `claim-decline-reasons` ile alınır.
- **Kargo takip bildirimi (doğrulandı):** `POST https://merchantapi.idefix.com/oms/{vendorId}/{shipmentId}/update-tracking-number` (`trackingUrl`, `trackingNumber` zorunlu). Statü: `POST .../{shipmentId}/update-shipment-status` (`picking` veya `invoiced`).
- **Ürün durumu (doğrulandı):** `GET https://merchantapi.idefix.com/pim/pool/{vendorId}/batch-result/{batchId}` (ürün oluşturma batchRequestId'si ile). Hızlı ürün yüklemede ayrı durum sorgulama ucu mevcut.
- **Satıcı iptali (doğrulandı):** `POST https://merchantapi.idefix.com/oms/{vendorId}/{shipmentId}/unsupplied` (gövde: `items[].id`, `items[].reasonId`); sebepler `GET .../reasons/noship`. Shipment'taki ürünler iptal edilir; kalan ürünler yeni bir shipmentId ile oluşur, bu yüzden iptalden sonra shipment listesi yeniden çekilmelidir.
- **Müşteri iptalleri:** `GET https://merchantapi.idefix.com/oms/{vendorId}/reasons/cancel` iptal sebeplerini verir.

---

# 9. Ürün ve katalog yönetimi

Ürün ve katalog yönetimi, ERP'deki ana ürün kartlarının (Master Product) her pazaryerinin kendi katalog ve ilan kurallarına uygun olarak hazırlanması, eşleştirilmesi ve yaşam döngüsünün yönetilmesi sürecidir.

## 9.1 Satılabilir ürün havuzu ve yayınlama kriterleri

Bir ürünün depoda bulunması tek başına pazaryerine yayınlanabileceği anlamına gelmez. Ürünün "Satılabilir Ürün Havuzu"na girebilmesi için aşağıdaki kurallardan geçmesi gerekir:

- Fiziksel stoğun satılabilir raf/konumda bulunması
- Kalite kontrol durumunun satışa uygun olması
- Bloke, hasarlı, iade incelemesinde veya rezerve stok olmaması
- EAN/GTIN/SKU ve ana ürün-varyant hiyerarşisinin doğrulanması
- Marka, hedef kanal kategorisi ve zorunlu kategori özelliklerinin (attribute) tamamlanması
- Görsel URL'lerinin HTTPS üzerinden erişilebilir, filigransız ve platform çözünürlük/format (JPG/PNG) şartlarına uygun olması
- Satış fiyatının ve minimum kâr marjı kuralının sağlanması
- Ürünün ilgili kanalda satışa uygun olması (yasaklı kategori/marka kontrolü)
- Ürün için kanal bazlı yayınlama izninin aktif olması

## 9.2 Katalog eşleştirme (Catalog Matching) vs. Yeni ürün oluşturma

Pazaryerleri temel olarak iki farklı ürün kabul modeli uygular:

1. **Katalog Bazlı Eşleştirme (Amazon ASIN, Hepsiburada Katalog, idefix Match, n11 SearchCatalog):**
   - Platformun ortak kataloğunda aynı barkod/GTIN ile ürün zaten varsa yeni ürün kartı açılmaz; mevcut katalog kaydına satıcı teklifi (offer/listing) bağlanır.
   - **Risk:** Barkod eşleşmesi yanlış katalog ürününe işaret edebilir (örneğin farklı renk/adet). Bu nedenle ilk eşleşmelerde veya kategori uyuşmazlıklarında satıcı/operasyon onayı (`MATCHED_PENDING_DECISION`) mekanizması çalıştırılmalıdır.
2. **Satıcı Bazlı İlan Oluşturma (Trendyol V2, Hepsiburada Yeni Katalog Girişi):**
   - Satıcı marka, kategori, varyant grup ID ve tüm zorunlu özellikleri göndererek yeni ürün/içerik oluşturur. Platform içerik ve görsel moderasyonu sonrası ilanı yayına alır.

## 9.3 Kategori, marka ve özellik (attribute) eşleştirme motoru

- **Kategori ağacı senkronizasyonu:** Platformların yaprak (en alt seviye) kategorileri periyodik çekilir ve ERP kategorileriyle `marketplace_category_mappings` tablosunda eşleştirilir.
- **Dinamik özellik şeması:** Seçilen yaprak kategoriye ait zorunlu ve opsiyonel özellikler (Renk, Beden, Materyal, Menşei vb.) API'den çekilir.
- **Değer dönüşüm kuralları (`transform_rule`):** ERP'deki serbest metin veya farklı kodlanmış değerler (örn. ERP: `KRMZ` $\rightarrow$ Trendyol Attribute Value ID: `345` / "Kırmızı") otomatik eşleştirilir. Eksik zorunlu özelliği olan ürünler API'ye gönderilmeden `VALIDATION_FAILED` statüsüne alınır.

## 9.4 Varyant yönetimi ve görsel kuralları

- **Varyant gruplama:** Renk/beden kırılımlı ürünlerde ERP'deki ana ürün kodu (Parent SKU), platformun beklediği grup anahtarına (`productMainId`, `VaryantGroupID`, `parent_asin`) dönüştürülür. Varyant kırılım özellikleri (örn. beden) tüm alt varyantlarda tutarlı olmalıdır.
- **Barkod hijyeni:** Başında sıfır (`0`) bulunan EAN-13/UPC barkodların Excel/JSON dönüşümlerinde kırpılması engellenmeli; barkodlar daima `string` olarak işlenmelidir. Aynı barkodun birden fazla varyanta atanması sistem seviyesinde engellenmelidir.
- **Görsel yönetimi:** Görseller CDN üzerinden yüksek hızda yanıt vermelidir. Platform görseli indiremezse (timeout/403) ürün reddedilir veya askıda kalır; görsel URL'si düzeltilmeden tekrar batch gönderimi yapılmamalıdır.

## 9.5 Ürün yaşam döngüsü durum makinesi

```text
DRAFT
  |
  v
READY_FOR_MARKETPLACE  ---> (Eksik alan/görsel) ---> VALIDATION_FAILED
  |
  v
PUBLISH_QUEUED
  |
  v
SUBMITTED (Batch/Task ID alındı)
  |
  +---> MATCHED_PENDING_DECISION (Katalog eşleşme onayı bekleniyor)
  +---> REJECTED (Platform içerik/barkod reddi)
  |
  v
APPROVED / INVENTORY_PENDING
  |
  v
PUBLISHED (Aktif satışta) <---> PAUSED (Stok 0 / Manuel durdurma)
  |
  v
ARCHIVED / DELISTED
```

---

# 10. Stok ve fiyat senkronizasyonu

## 10.1 Stok kavramları ve hesaplama formülü

- **Fiziksel stok:** Depoda sayılan miktar.
- **Satılabilir stok:** Kalite/konum/bloke kontrollerinden geçmiş miktar.
- **Rezerve stok:** Sipariş nedeniyle başka siparişe satılamayacak miktar.
- **Güvenlik stoğu:** Operasyonel gecikme ve stok tutarsızlığına karşı saklanan miktar.
- **Kanal tahsisi:** Bir satış kanalına ayrılan azami/planlanan miktar.

Temel hesap:
```text
ERP Available = Sellable Physical - ERP Reserved - Safety Stock
```

Kanal bazlı tahsis kullanılıyorsa:
```text
Channel Available = min(Channel Allocation Remaining, ERP Available)
```

Tahsislerin toplamı satılabilir stoktan fazla olamaz. Ortak havuz modelinde kanal tahsisi uygulanmayabilir; ancak sipariş rezervasyonu yine atomik yapılmalıdır.

## 10.2 Overselling önleme ve atomik rezervasyon

1. Sipariş webhook/polling ile alınır.
2. Dış sipariş ve paket kimliğiyle idempotency kontrolü yapılır.
3. Ürün/variant eşleştirilir.
4. Veritabanı transaction/row lock veya atomik koşullu update ile stok rezerve edilir.
5. Rezervasyon başarısızsa sipariş `MANUAL_REVIEW` durumuna alınır ve platformun tedarik edememe/iptal akışı değerlendirilir.
6. Diğer kanalların kullanılabilir stokları yeniden hesaplanır ve `marketplace.inventory.sync` kuyruğuna atılır.

## 10.3 Fiyat yönetimi ve güvenlik eşikleri

Kanal fiyatı ERP maliyetiyle aynı alan olmamalıdır. Önerilen minimum satış fiyatı hesabı:

$$
\text{Minimum Sale Price} = \frac{\text{Product Cost} + \text{Packaging} + \text{Expected Shipping} + \text{Other Variable Cost}}{1 - \text{Commission Rate} - \text{Payment/Service Fee Rate} - \text{Target Margin}}
$$

*(Not: Vergi, komisyonun KDV'si, komisyon matrahı ve kampanya katkısı finans ekibiyle doğrulanmalıdır.)*

**Fiyat koruma kuralları:**
- Minimum ve maksimum fiyat sınırları
- Kâr marjı alt sınırı kontrolü
- Manuel fiyat kilidi (`price_locked`)
- Ani fiyat değişim eşiği (örn. %20'den fazla düşüş veya artışta otomatik gönderimi durdurup çift onay isteme; Hepsiburada gibi platformlarda SKU kilitlenmesini önler)
- Son gönderilen (`last_sent_price`) ve platformdan teyit edilen (`last_confirmed_price`) fiyatın ayrı izlenmesi

---

# 11. Sipariş ve kargo yönetimi

## 11.1 Sipariş alma akışı

```text
Webhook / Polling
       |
       v
Raw event kaydı (Inbox)
       |
       v
Duplicate / idempotency kontrolü
       |
       v
Ortak sipariş modeline dönüştür
       |
       v
ERP ürün/variant eşleştir
       |
       v
Atomik stok rezervasyonu
       |
       v
ERP sipariş kaydı -> Depo toplama görevi
```

> **Sürüm 1.2 notu:** Hepsiburada sipariş yaşam döngüsünü satıcıya webhook olarak gönderir (§5.4). Bu nedenle sipariş alımı webhook alıcısı + idempotent inbox + polling yedeği olarak tasarlanmalıdır. Webhook alıcısında secret/imza doğrulaması zorunludur (§15).

## 11.2 Ortak sipariş durumları

- `NEW`, `PAYMENT_CONFIRMED`, `ALLOCATED`, `PICKING`, `PACKED`, `INVOICED`, `READY_TO_SHIP`, `SHIPPED`, `IN_TRANSIT`, `DELIVERED`, `CANCEL_REQUESTED`, `CANCELLED`, `RETURN_REQUESTED`, `RETURN_IN_TRANSIT`, `RETURN_RECEIVED`, `CLOSED`, `MANUAL_REVIEW`.

Bilinmeyen dış statüler kaybolmamalı; ham statü saklanmalı ve manuel inceleme alarmı oluşturulmalıdır.

## 11.3 Depo toplama, paketleme, kargo ve fatura

- **Toplama/Paketleme:** Sipariş kalemleri için depo toplama listesi oluşturulur. Ürün barkodu okutularak doğrulanır, paket/desi/koli bilgisi girilir.
- **Kargo adaptörü ayrımı:** Kargo adaptörü ile pazaryeri adaptörü ayrı olmalıdır. Kargo etiketi platformun anlaşmalı kargo servisinden (örn. Trendyol/HB ortak barkod) veya firmanın kendi kargo API'sinden alınabilir. Takip numarası ve kargo firması kodu ilgili platforma bildirilir.
- **Fatura:** Fatura oluşturma ERP/e-belge servisinin sorumluluğudur; pazaryerine fatura linki veya e-belge UUID/numarası iletmek ayrı bir entegrasyon adımıdır. E-ihracat (mikro ihracat) ve teslimat noktası siparişleri ayrı fatura kurallarıyla işlenmelidir.

---

## 11.4 Pazaryeri kargo ve iptal bildirimleri (Sürüm 1.2)

| Pazaryeri | Kargo takip bildirimi | Sipariş/paket statü bildirimi | İptal |
|---|---|---|---|
| Trendyol | Takip numarası gönderilmez (`cargoTrackingNumber` Trendyol'dan okunur) | `PUT .../shipment-packages/{packageId}` (Picking, Invoiced) | `PUT .../items/unsupplied` (sebep 500–506) |
| Hepsiburada | `POST .../packages/merchantid/{id}/packagenumber/{no}/intransit` | Webhook (HB → satıcı): Packages, Intransit, Deliver, Undeliver, Unpack | Webhook (Order Cancel) + satıcı "İptal Bilgisi Gönderme" |
| Idefix | `POST .../{shipmentId}/update-tracking-number` (yalnızca satıcının kendi kargo anlaşması) | `update-shipment-status` (picking, invoiced) | `POST .../{shipmentId}/unsupplied` (`reasons/noship`, 500 = stok tükendi) |
| n11 | Güncelleme ucu bulunamadı (yalnızca okuma) | `PUT /rest/order/v1/update` (Picking) | ClaimCancelPartial (kalem/adet bazlı) |
| Amazon | Merchant Fulfillment (kısıtlı rol gerekli) + shipment tracking notifications | Orders "Confirm the shipment status" | Merchant Fulfillment "Cancel a shipment" |

# 12. İade ve kalite kontrol

İade, yalnızca sipariş durumunu `RETURNED` yapmak değildir. Fiziksel ürünün depoya dönmesi ve kalite kontrolü ayrı bir süreçtir.

## 12.1 İade durum makinesi

```text
RETURN_REQUESTED
      |
      v
RETURN_APPROVED / RETURN_REJECTED
      |
      v
RETURN_LABEL_CREATED -> RETURN_IN_TRANSIT -> RETURN_RECEIVED
                                                    |
                                                    v
                                           QUALITY_INSPECTION
                                                    |
                    +---------------+---------------+---------------+
                    |               |               |               |
                    v               v               v               v
            RESTOCK_SELLABLE  RESTOCK_DAMAGED  REPAIR_REQUIRED  SCRAP / WRITE_OFF
                    |               |               |               |
                    +---------------+---------------+---------------+
                                                    |
                                                    v
                                    REFUND / FINANCIAL_RECONCILIATION
```

## 12.2 Kalite kontrol ve kısmi iade kuralları

- **Kalite kontrol bağlantısı:** İade depoya ulaştığında kalite kontrol modülünde görev açılır (ambalaj, aksesuar, eksik parça, fiziksel hasar, fotoğraf kanıtı). İade kabulü otomatik olarak satılabilir stok artışı yaratmamalı; kalite sınıfı onaylandıktan sonra stok hareketi üretilmelidir.
- **Kısmi iade ve iptal:** Sipariş seviyesi ile sipariş kalemi seviyesi durum ayrı tutulmalıdır. Çok kalemli bir siparişte tek kalemin iadesi tüm siparişi iade statüsüne çekmemelidir. Para iadesi (refund) ile fiziksel iade kabulü ayrı olaylar olarak izlenmelidir.

---

# 13. Finansal mutabakat

Satış fiyatı, sipariş tutarı, hakediş ve bankaya geçen ödeme farklı kavramlardır.

## 13.1 Saklanması gereken finansal kalemler

- Ürün brüt satış tutarı
- Satıcı indirimi ve pazaryeri kupon/kampanya katkısı
- Komisyon tutarı ve komisyon KDV'si
- Kargo/fulfillment maliyeti
- Hizmet/pazarlama/ceza kesintileri
- Stopaj/vergi kesintileri (uygulanıyorsa)
- İade/iptal kesintileri
- Net hakediş tutarı ve banka ödeme tarihi

## 13.2 Mutabakat akışı

1. Pazaryeri finans/hakediş hareketlerini API veya rapor servislerinden çek.
2. Sipariş ve iade referanslarıyla eşleştir.
3. ERP'nin hesapladığı beklenen net hakediş tutarı ile platformun bildirdiği net tutarı karşılaştır.
4. Kurus/yuvarlama farkı dışındaki sapmaları neden koduna göre sınıflandır (eksik komisyon iadesi, beklenmeyen kargo desi farkı, ceza kesintisi vb.).
5. Eşleşmeyen kayıtları finans ekibinin onay/inceleme ekranına düşür.

---

# 14. Rate limit, retry ve hata yönetimi

## 14.1 HTTP hata sınıflandırması

| HTTP Kodu | Anlamı | Sistem Davranışı |
|---|---|---|
| **400** | Payload / iş kuralı hatası | Otomatik retry yapma; hata merkezine düşür |
| **401** | Credential / token hatası | Token yenilemeyi dene; başarısızsa bağlantıyı durdur ve alarm üret |
| **403** | Yetki, User-Agent, role veya mağaza erişimi | Otomatik retry yapma; yapılandırma/yetki kontrolü uyarısı ver |
| **404** | Kaynak veya endpoint bulunamadı | Otomatik retry yapma; dış kayıt eşleşmesini kontrol et |
| **409** | Çakışma / mükerrer işlem | Mevcut dış durumu sorgula ve senkronize et |
| **422** | Alan / şema validasyon hatası | Payload düzeltmesi için hata merkezine aktar |
| **429** | Rate limit aşımı | `Retry-After` veya header değerine uyarak kuyruğu beklet |
| **500–599** | Sunucu / ağ geçici hatası | Sınırlı sayıda exponential backoff + jitter ile retry yap |

## 14.2 Retry, Idempotency ve Outbox/Inbox deseni

- **Backoff formülü:**
  $$\text{delay} = \min(\text{baseDelay} \times 2^{\text{attempt}} + \text{randomJitter}, \text{maxDelay})$$
  Platformun döndürdüğü `Retry-After` süresi daha uzunsa o süre esas alınır. Maksimum deneme sayısına ulaşan işler `marketplace.dead-letter` kuyruğuna aktarılır.
- **Idempotency:** Her dış işlem `idempotency_key` ve `payload_hash` ile izlenir. Timeout sonrası tekrar gönderim yapılmadan önce platformdan mevcut işlem durumu (`batchRequestId`, `taskId`) sorgulanır.
- **Outbox / Inbox:** ERP veritabanı transaction'ı içinde iş değişikliği ve outbox kaydı atomik yazılır. Gelen webhook'lar ise inbox tablosunda event ID/hash kontrolünden geçirilerek mükerrer işlenmesi önlenir.

---

# 15. Güvenlik ve KVKK

- **Gizli anahtar yönetimi:** API Key, Secret, LWA Refresh Token ve sertifikalar veritabanında açık metin tutulmaz; KMS / Secret Manager üzerinde saklanır ve periyodik rotation uygulanır.
- **En az ayrıcalık (Least Privilege):** Her pazaryeri uygulaması için yalnızca kapsam dahilindeki API rollerine izin verilir (Amazon Restricted Data/PII gereksinimleri dahil).
- **Kişisel verilerin korunması (KVKK / PII):** Müşteri adı, teslimat/fatura adresi, telefon, e-posta ve TCKN/VKN bilgileri PII kabul edilir. Uygulama loglarında maskelenir; ham sipariş payload'ları şifreli alanda tutulur ve yasal saklama süresi dolduğunda anonimleştirilir/silinir.
- **Webhook güvenliği:** Webhook endpoint'lerinde imza/secret doğrulaması ve mümkünse kaynak IP kısıtlaması uygulanır; tüm iletişim TLS üzerinden yürütülür.
- **Audit log:** Manuel fiyat değişiklikleri, ürün yayından kaldırma, iade reddi ve finansal düzeltmeler kullanıcı ve zaman damgasıyla denetim günlüğüne kaydedilir.

---

# 16. Otomasyon kuralları

| ERP Olayı | Otomatik İşlem | Güvenlik / Kontrol Kapısı |
|---|---|---|
| Ürün satılabilir rafa alındı | Yayınlanabilir havuza aday ekle | Ürün uygunluk ve kalite kontrolü |
| Ürün alanları tamamlandı | Kanal yayınlama işi oluştur | Zorunlu kategori/attribute validasyonu |
| Ürün yayına gönderildi | Batch/task sonucu sorgula | Ürün bazlı hata ayrıştırma |
| Depo stoğu değişti | Kanal stoklarını güncelle | Tahsis ve güvenlik stoğu hesabı |
| Fiyat değişti | Kanal fiyatını güncelle | Minimum kâr marjı ve ani değişim eşiği |
| Sipariş geldi | Siparişi içe aktar ve rezerve et | Idempotency ve atomik stok kilidi |
| Sipariş iptal edildi | Rezervasyonu serbest bırak | İptal edilen kalem miktarı |
| Paket hazırlandı | Kargo/fatura akışını başlat | Barkod ve paket doğrulama |
| Kargo bilgisi oluştu | Pazaryerine takip no gönder | Dış API kabul teyidi |
| İade talebi geldi | İade kaydı oluştur | Sipariş/kalem eşleştirme |
| İade depoya ulaştı | Kalite kontrol görevi oluştur | Fiziksel teslim alma onayı |
| Kalite kontrol tamamlandı | Stok sınıfını güncelle | Yetkili kalite onayı |
| Hakediş oluştu | Finansal mutabakat başlat | Sapma/fark eşik kontrolü |

## 16.1 Manuel onay gerektiren işlemler
- İlk defa yapılan ürün–katalog eşleştirmeleri ve belirsiz barkod eşleşmeleri
- Minimum fiyat altına inen veya belirlenen yüzdeyi aşan ani fiyat değişiklikleri
- Olağandışı yüksek stok artışları
- Aktif bir ilanın yayından kaldırılması / arşivlenmesi
- Müşteri iade talebinin reddedilmesi
- İade ürünün hurdaya (`SCRAP`) ayrılması
- Eşleşmeyen hakediş/finansal fark düzeltmeleri

---

# 17. UI/UX tasarımı

ERP sol menüsünde **Pazaryeri Yönetimi** ana modülü altında operasyonel ekranlar konumlandırılmalıdır.

## 17.1 Menü mimarisi
1. **Genel Bakış (Dashboard)**
2. **Mağazalar ve Bağlantılar** (API anahtarları, bağlantı testi, capability görünümü)
3. **Ürünler / İlanlar** (ERP ürün – kanal ilan eşleşme matrisi, toplu yayınlama)
4. **Kategori ve Özellik Eşleştirme** (Ağaç eşleştirme ve değer dönüşüm kuralları)
5. **Stok Yönetimi** (Fiziksel, rezerve, güvenlik stoğu ve kanal tahsis ekranı)
6. **Fiyat Yönetimi** (Maliyet/komisyon simülatörü, kanal fiyat listesi, kilit yönetimi)
7. **Siparişler** (Birleşik sipariş ve paket görünümü)
8. **Paketleme ve Kargo** (Barkod okutma, etiket ve fatura gönderim ekranı)
9. **İadeler** (İade talepleri ve kalite kontrol sonuç ekranı)
10. **Finans / Hakediş** (Mutabakat ve kârlılık analiz ekranı)
11. **Senkronizasyon İşlemleri** (Aktif kuyruk ve batch takip ekranı)
12. **Hata Merkezi**
13. **Raporlar**
14. **Otomasyon Kuralları**

## 17.2 Genel bakış KPI'ları ve Hata Merkezi UX tasarımı

- **Dashboard KPI kartları:** Aktif ilan sayısı, yayınlama bekleyen ürün, yayınlama hatası, günlük sipariş sayısı, hazırlanmayı bekleyen sipariş, geciken sevkiyat, bekleyen iade, stok senkronizasyon hatası, son başarılı senkronizasyon zamanı, kanal bazlı ciro ve net kâr.
- **Hata Merkezi aksiyonları:** Kullanıcı teknik JSON logları okumak zorunda kalmamalıdır. Her hata satırında; pazaryeri/mağaza, işlem türü, ERP ve dış kayıt referansı, normalize edilmiş hata kodu, insan tarafından okunabilir açıklama, önerilen çözüm aksiyonu, **Tekrar Dene** ve **Kaydı Düzenle** butonları bulunmalıdır.

---

# 18. Test senaryoları

## 18.1 Authentication ve bağlantı testleri
- Yanlış API key/secret veya süresi dolmuş token ile istek
- Stage credential ile production endpoint çağrısı
- Eksik `User-Agent` (Trendyol), eksik role/RDT (Amazon), yanlış `X-API-KEY` (idefix), REST/SOAP auth ayrımı (n11)

## 18.2 Ürün ve katalog testleri
- Yeni ürün oluşturma vs. mevcut katalog ürününe eşleşme
- Başında sıfır (`0`) olan barkodların korunması ve mükerrer barkod engeli
- Eksik zorunlu kategori özelliği, geçersiz veya erişilemeyen görsel URL'si
- Katalog eşleşmesinin reddedilmesi ve batch içinde kısmi başarısızlık

## 18.3 Stok ve fiyat testleri
- Stoğun sıfıra düşmesi ve yeniden artması
- **Eşzamanlılık testi:** Son 1 adet stok varken iki farklı kanaldan aynı milisaniyede sipariş gelmesi (overselling kontrolü)
- Kanal tahsis toplamının satılabilir stoğu aşmasının engellenmesi
- Minimum fiyat altı ve ani fiyat artış eşiğinin tetiklenmesi

## 18.4 Sipariş, kargo ve iade testleri
- Aynı siparişin hem webhook hem polling ile aynı anda gelmesi (idempotency)
- Çok paketli sipariş, paket bölme, teslimat noktası ve e-ihracat siparişleri
- ERP'de eşleşmeyen SKU/barkod veya yetersiz stokla sipariş düşmesi
- Tam iade, kısmi iade, eksik aksesuar/hasarlı ürün iadesi ve kalite kontrol sonrası stok sınıfı güncellemesi
- Fiziksel ürün depoya ulaşmadan platformun erken refund oluşturması senaryosu

## 18.5 Dayanıklılık (Resilience) testleri
- Platform API kesintisi, yoğun 429 rate limit ve 5xx yanıtları
- İşlem ortasında worker yeniden başlatılması ve kuyrukta mükerrer job oluşması
- Veritabanı transaction rollback ve credential rotation testleri

---

# 19. Sprint planı

Süreler ekip büyüklüğü ve mevcut kod tabanına göre uyarlanabilir; sıralama önce kritik stok/sipariş doğruluğunu güvenceye alacak şekilde kurgulanmıştır:

| Sprint | Odak Alanı | Temel Teslimatlar |
|---|---|---|
| **Sprint 0** | Mevcut sistem analizi | Mevcut entegrasyon envanteri, API sürüm denetimi, gap analysis, capability matrix |
| **Sprint 1** | Ortak domain ve bağlantı | `marketplace_connections`, Secret Manager, adapter arayüzü, sync job/log altyapısı |
| **Sprint 2** | Ürün katalog ve eşleştirme | Ürün/variant, kategori ve attribute mapping, validasyon motoru, ilk pilot kanalda yayın |
| **Sprint 3** | Ürün yayınlama ve batch | 5 adaptörün ürün akışı, batch/task takip ekranı, hata düzeltme ve yeniden gönderim |
| **Sprint 4** | Stok ve fiyat motoru | Satılabilir stok havuzu, kanal tahsisi, güvenlik stoğu, atomik rezervasyon, fiyat koruma eşikleri |
| **Sprint 5** | Sipariş merkezi | Webhook + incremental polling, idempotency, paket/kalem modeli, sipariş yönetim ekranı |
| **Sprint 6** | Depo, kargo ve fatura | Toplama listesi, barkod doğrulama, kargo etiketi, e-belge/fatura linki iletimi |
| **Sprint 7** | İade ve kalite kontrol | İade/claim çekme, kısmi iade, kalite kontrol modülü entegrasyonu, stok sınıflandırma |
| **Sprint 8** | Finans ve mutabakat | Komisyon/masraf ayrıştırma, hakediş çekimi, banka mutabakatı ve kârlılık raporları |
| **Sprint 9** | Stabilizasyon ve geçiş | Yük ve rate-limit testleri, reconciliation job'ları, alarmlar, canlıya geçiş |

---

# 20. Canlıya geçiş kontrol listesi

## Bağlantı ve Güvenlik
- [ ] Her mağaza için canlı (production) kimlik bilgileri Secret Manager'da tanımlı
- [ ] Stage ve production endpoint ayrımı doğrulandı
- [ ] Trendyol V2 ve Order V2 geçişleri tamamlandı (V1 endpoint kalmadı)
- [ ] Amazon LWA refresh token yenileme takvimi ve PII/RDT rolleri onaylandı
- [ ] Loglarda PII ve token maskelemesi doğrulandı

## Ürün ve Katalog
- [ ] Ürün/varyant ve barkod eşleştirmeleri doğrulandı (sıfır ile başlayan barkodlar kontrol edildi)
- [ ] Kategori ve zorunlu özellik eşleştirmeleri tamamlandı
- [ ] Görsel URL'lerinin dış erişimi ve format uyumluluğu test edildi
- [ ] Batch/task sonuç sorgulama worker'ları aktif

## Stok ve Fiyat
- [ ] Satılabilir stok, güvenlik stoğu ve kanal tahsis formülleri doğrulandı
- [ ] Atomik stok rezervasyonu eşzamanlı sipariş yükü altında test edildi
- [ ] Minimum kâr marjı ve ani fiyat değişim kilitleri aktif
- [ ] Platform bazlı rate limiter'lar (10 sn/50 istek, listing max 5 eşzamanlı işlem vb.) devrede
- [ ] Periyodik stok/fiyat mutabakat (reconciliation) görevi zamanlandı

## Sipariş, Kargo, İade ve Finans
- [ ] Webhook alıcıları ve yedek polling cursor/checkpoint mekanizmaları çalışıyor
- [ ] Mükerrer sipariş ve mükerrer fatura engelleri doğrulandı
- [ ] Kısmi iptal ve kısmi iade senaryoları test edildi
- [ ] İade kalite kontrol onayı olmadan satılabilir stok artışı engellendi
- [ ] Hakediş ve komisyon mutabakat raporları finans ekibiyle doğrulandı

## Operasyon ve İzleme
- [ ] Hata Merkezi, Dead-Letter Queue (DLQ) ve yeniden deneme aksiyonları aktif
- [ ] Kritik hata (401/403, yüksek 429, stok negatifleşmesi, geciken sevkiyat) alarmları tanımlı
- [ ] Audit log kayıtları doğrulanmış ve geri alma (rollback) prosedürü hazır

---

## Ek B: Sürüm 1.2 doğrulama bulguları (4 Aralık 2026)

Bu ek, sürüm 1.1'de "destekleniyor/desteklenmiyor" olarak yazılan ya da varsayılan maddelerin resmî dokümanla karşılaştırmasıdır. Doğrulama, resmî sayfalar yerleşik tarayıcıda açılarak yapıldı.

| Konu | Platform | Durum | Not |
|---|---|---|---|
| Kargo takip güncelleme | Trendyol | Düzeltildi (sürüm 1.3) | Türkiye'de takip numarası gönderilmez; Picking/Invoiced statüsü bildirilir. v3 `tracking-details` uluslararası pazaryerine aittir |
| Kargo takip bildirimi | Hepsiburada | Doğrulandı | `intransit` ucu; sürüm 1.1'deki "yok" ifadesi hatalıydı |
| Kargo takip bildirimi | Idefix | Doğrulandı | `update-tracking-number` ve statü ucu |
| Kargo bildirimi | n11 | Doğrulandı (takip güncelleme ucu yok) | Toplama talebi (`collectionRequest`) ile firma kodu, koli ve desi |
| Kargo bildirimi | Amazon | Doğrulandı (kısıtlı rol) | Merchant Fulfillment: `Direct-to-Consumer Shipping (Restricted)` rolü gerekli; geliştirici profilinden talep edilir, PII için ek veri kullanım bilgisi ister |
| İade listesi/onay | n11 | Doğrulandı | ReturnService SOAP, 6 işlem |
| İade listesi/onay/red | Idefix | Doğrulandı | claim-list, claim-approve, claim-decline-request |
| İade listesi/onay/red | Hepsiburada | Doğrulandı | Liste, talep oluşturma, kabul (`/claims/number/{claimNumber}/accept`), ret (`/reject`) |
| İade | Trendyol | Doğrulandı (sürüm 1.1'de) | Claim uçları mevcut |
| Sipariş iptali | Hepsiburada | Doğrulandı (webhook) | HB satıcıya gönderir; satıcı ayrıca iptal bilgisi gönderebilir |
| Parçalı iptal | n11 | Doğrulandı | ClaimCancelPartial (yalnızca Onaylı/Geciken Kargolama) |
| Yeni ilan oluşturma | Amazon | Doğrulandı | putListingsItem; ürün tipi şeması gerekli; v2021-08-01: 5 istek/sn, burst 5 |
| Yayın durumu sorgulama | n11 | Doğrulandı | product-query: productStatus, saleStatus, quantity, rejectInfo |
| Yayın durumu sorgulama | Idefix | Doğrulandı | `GET /pim/pool/{vendorId}/batch-result/{batchId}` |
| Sipariş alma | Hepsiburada | Webhook | Polling yedek |
| Kargo firma kodu | Trendyol | Doğrulandı | Seller-pays: DHLMP, HERMESMP, DHLEXPMP, DPDMP (Avrupa) |
| Sipariş iptali (satıcıdan) | n11 | Doğrulandı | ClaimCancelPartial; yeni sipariş iptali panelden |
| Sipariş iptali (satıcıdan) | Idefix | Doğrulandı | `POST .../{shipmentId}/unsupplied` + `reasons/noship` |
| Kargo kapsamı (Aras) | Trendyol | Doğrulandı (changelog 08.05.2025) | `updateTrackingNumber` kapalı; `cargoTrackingNumber` ile teslim |

**Plan değişiklikleri (sürüm 1.2, kullanıcı onayı 4 Aralık 2026):**
1. Kargo: HB `intransit` ve Idefix tracking ucu ile kargo bildirim adaptörü; Trendyol ve Idefix için Picking/Invoiced, n11 için Picking onayı (sürüm 1.3: Trendyol v3 ucu kapsam dışı).
2. İade: n11 ReturnService, Idefix decline ve HB kabul/ret akışları adaptörlerde uygulandı (sürüm 1.3).
3. İptal: HB webhook (gelen) ve n11 parçalı iptal (giden) ayrı modellenir.
4. Sipariş: HB için webhook alıcısı; polling yedek.
5. Amazon: onaylandı — putListingsItem ve Merchant Fulfillment değerlendirme kapsamında. Merchant Fulfillment için `Direct-to-Consumer Shipping (Restricted)` rolü başvurusu gerekir; başvuru sonucu beklenirken yalnızca ilan oluşturma ilerletilebilir.
6. Yayın doğrulaması: n11 product-query ve Idefix durum ucu, Trendyol getProductStatus ile birlikte genel doğrulama katmanı.

**Kalan belirsizlikler:** Amazon Merchant Fulfillment rol onayının süresi (resmî sayfalarda belirtilmiyor) ve Amazon'un PII veri kullanım formunun içeriği. Bu iki madde yalnızca Amazon hesabınızda başvuru yapılarak kapanır.

## Ek C: Uygulama Durumu (sürüm 1.3, 5 Aralık 2026)

Backend adaptörlerde uygulananlar (`apps/api/src/marketplace/adapters`):

| Konu | Trendyol | Hepsiburada | Idefix | n11 |
|---|---|---|---|---|
| Hazırlanıyor / Faturalandı | `updatePackageStatus` | Yok | `update-shipment-status` | Yalnızca Picking (`PUT /rest/order/v1/update`) |
| Kargo bildirimi | Yok (Trendyol takip numarasını verir) | `intransit` | `update-tracking-number` (kendi kargo) | Yok |
| Satıcıdan iptal | `unsupplied` | `cancelbymerchant` | `unsupplied` | SOAP `ClaimCancelPartial` |
| İade listesi | `getClaims` (`claimItems`) | `claims/merchantId` | `claim-list` | SOAP `ClaimReturnList` |
| İade onay / ret | `approve` / `issue` | `accept` / `reject` (açıklama zorunlu) | `claim-approve` / `claim-decline-request` (sayısal sebep) | SOAP `ClaimReturnApprove` / `ClaimReturnDeny` (sayısal sebep ve açıklama zorunlu) |
| Ürün durumu | Barkod sorgusu (10 sn'de 45 istek) | Mevcut | Henüz bağlı değil | `product-query` |

Ayrıca: Hepsiburada webhook alıcısı (`/api/marketplace/webhooks/hepsiburada/:accountId`, Basic Auth), sayfalı sipariş çekme, `MarketplaceShipment.notifyError` ve `trackingUrl`, `POST /marketplace/packages/:id/notify-shipment` ve `POST /marketplace/orders/:id/push-status` uçları.

**Canlı hesapta doğrulanacaklar:** n11 REST `orderLineId` ile SOAP `orderItemId` aynı değer mi; Hepsiburada talep listesi cevap yapısı (resmî örnek yok); n11 iade onayında doküman örneği `claimCancelId`, WSDL `claimReturnId` gösteriyor (kod WSDL'e göre yazıldı). Amazon `putListingsItem` ve Idefix ürün durumu bağlantısı henüz uygulanmadı.

## Ek: Resmî Dokümantasyon Referansları

- **Trendyol:** https://developers.trendyol.com/ | https://developers.trendyol.com/v2.0/ | https://developers.trendyol.com/docs/ürün-v2-api-endpoint | https://developers.trendyol.com/v2.0/docs/authorization | https://developers.trendyol.com/v2.0/docs/1-service-limitations | https://developers.trendyol.com/v2.0/docs/webhook-model
- **Hepsiburada:** https://developers.hepsiburada.com/tr/ | https://developers.hepsiburada.com/en/companies/hepsiburada | https://developers.hepsiburada.com/tr/search
- **Amazon SP-API:** https://developer-docs.amazon.com/sp-api/ | https://developer-docs.amazon.com/sp-api/docs/onboarding-overview | https://developer-docs.amazon.com/sp-api/reference/welcome-to-api-references | https://developer-docs.amazon.com/sp-api/docs/usage-plans-and-rate-limits
- **n11:** https://developer.n11.com/documentation/ | https://developer.n11.com/documentation/n11-marketplace-entegrasyonu/hizli-urun-yukleme/ | https://developer.n11.com/documentation/n11-siparis-entegrasyonu/siparis-listeleme-servisi/
- **idefix:** https://developer.idefix.com/ | https://developer.idefix.com/authorization | https://developer.idefix.com/api | https://developer.idefix.com/api/urun-entegrasyonu | https://developer.idefix.com/api/siparis-entegrasyonu/siparislerin-alinmasi