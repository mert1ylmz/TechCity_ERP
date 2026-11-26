# TechCity ERP — Marketplace Entegrasyon Teknik Tasarımı ve Geliştirme Yol Haritası (v3.0)

**Doküman Versiyonu:** 3.0  
**Durum:** Onaylı Tasarım / Yol Haritası  
**Öncelik:** Yüksek  
**Teknoloji Yığını:** NestJS 10 + TypeScript + Prisma 6 + PostgreSQL 16 + Redis 7 (BullMQ) + MinIO (S3)  
**Önceki Sürüm:** [Marketplace_Entegrasyon_Gelistirme_Yol_Haritasi_v2.md](file:///Users/mert/Projects/TechCity_ERP/docs/Marketplace_Entegrasyon_Gelistirme_Yol_Haritasi_v2.md) (tarihsel referans olarak korunmaktadır)

---

## 1. Amaç, Kapsam ve Temel İlkeler

Bu doküman, TechCity ERP sistemini tüm pazaryeri ve e-ticaret operasyonları için **tek ürün, stok, fiyat, sipariş, fatura ve iade yönetim merkezi** haline getirecek uçtan uca teknik mimariyi ve fazlandırılmış geliştirme yol haritasını tanımlar.

### Temel Prensipler

1. **Single Source of Truth (SSOT):** Ürün kataloğu, stok miktarı, kalite durumu, fiyatlandırma ve sipariş yaşam döngüsü için tek doğruluk kaynağı TechCity ERP'dir. Pazaryerleri yalnızca yayın ve satış kanalıdır; paneller üzerinden doğrudan ürün/stok/sipariş müdahalesi yapılmaz.
2. **Seçici Yayınlama (Opt-in):** ERP'deki her ürün otomatik olarak pazaryerlerine açılmaz. Bir ürünün veya eşdeğerlik grubunun hangi mağazada, hangi kalite dereceleri (`QcGrade`) ve hangi fiyat kuralıyla yayınlanacağı açık kanal izni (`MarketplaceListing.isEnabled`) üzerinden kontrol edilir.
3. **Asenkron & Event-Driven Mimari:** Tüm pazaryeri yazma işlemleri (stok, fiyat, ürün açma, kargo/fatura bildirimi) Redis tabanlı kuyruklar (BullMQ) üzerinden asenkron yürütülür; kanal bazlı rate-limit, idempotency, retry/backoff ve Dead-Letter Queue (DLQ) standarttır.
4. **Yetenek Bazlı Adapter Ayrışması:** Pazaryeri entegrasyonları tek bir monolitik arayüz yerine yetenek bazlı TypeScript sözleşmelerine ayrılır (`Core`, `InventoryPrice`, `Order`, `Shipment`, `Invoice`, `Return`, `Catalog`).

### Hedef Platformlar

- **İlk Dalga:**
  - **Trendyol** *(mevcut pilot adayı — Faz 0 tamamen kanal-bağımsız tasarlandığı için pilot kanal kararı daha sonra Hepsiburada, idefix veya n11 olarak değiştirilebilir)*
  - **Hepsiburada**
  - **n11**
  - **idefix**
  - **Amazon TR (SP-API)** *(kendi feed/report ve ASIN karmaşıklığı nedeniyle ayrı fazda ele alınır)*
- **İleriki Dalga:** ÇiçekSepeti, Pazarama, Shopify, WooCommerce, Magento, eBay, Etsy.

### Mevcut Kod Tabanıyla Süreklilik

Sıfırdan ayrı bir PIM veya stok veritabanı yazılmayacak; mevcut modüller ve veri modelleri üzerine inşa edilecektir:

- **Katalog ve Eşdeğerlik (`apps/api/src/catalog`):** `Product`, `Variant`, `ProductBarcode`, `Brand`, `Category`, `ProductEquivalenceGroup` (`TCH-ALT-XXX`), `EquivalenceChannelMapping`.
- **Kalite Kontrol (`apps/api/src/qc/qc-rules.ts`):** V/K/H sonekleri kaldırılmış olup ürünün durumu yalnızca `Unit.qcGrade` (`A`, `B`, `C`, `D1–D3`, `E1–E3`) ve `Location.type` üzerinden belirlenir.
- **Birim/Seri Stok Yaşam Döngüsü (`Unit` & `UnitStatus`):** `SELLABLE` → `RESERVED` → `PICKED` → `PACKED` → `SOLD` ve iade durumunda `RETURN_QUARANTINE`.
- **İzlenebilirlik (`StockMovement`, `AuditLog`, `ProcessEvent`):** Her stok hareketi ve sipariş/iade durum geçişi denetim izine bağlanır.
- **Mevcut Dış Servisler:** `HepsiburadaService` (`apps/api/src/catalog/hepsiburada.service.ts`) ve `AmazonSpApiService` (`apps/api/src/catalog/amazon-sp-api.service.ts`) içindeki HTTP istemci ve kimlik doğrulama mantıkları yeni adapter katmanına taşınarak ortaklaştırılır.

### Kapsam Dışı (Bu Plandan Sonra)

- **AI Entegrasyonları:** Otomatik kategori/attribute eşleştirme önerisi, SEO uyumlu ürün başlığı/açıklaması üretimi ve AI destekli katalog zenginleştirme özellikleri bu yol haritasının kapsamı dışındadır; bu plandaki tüm fazlar tamamlandıktan sonra ayrı bir faz/yol haritası olarak ele alınacaktır.

---

## 2. Sistem Mimarisi ve NestJS Modül Yapısı

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                           TECHCITY ERP CORE                                │
│  Catalog (Product/Variant/Equivalence) │ Inventory (Unit) │ QC (QcGrade)   │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ Domain Events & Transactions
                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                       MARKETPLACE MODULE (NestJS)                          │
│  Listings & Reconciliation │ Stock & Price Engine │ OMS │ Shipment │ Inv.  │
│  Category/Attribute Mapping │ Return/Claim Manager │ Webhook Ingress       │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ BullMQ Jobs (Per-Channel Rate Limited)
                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                        REDIS 7 + BULLMQ WORKERS                            │
│  mp:<channel>:stock  │ mp:<channel>:price │ mp:<channel>:orders │ mp:dlq   │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ Segmented Adapter Interfaces
                                   ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                         MARKETPLACE ADAPTERS                               │
│   Trendyol   │   Hepsiburada   │     n11     │    idefix    │  Amazon SP   │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ HTTPS REST / Webhook / Feed
                                   ▼
                     Harici Pazaryeri API'leri & Kargo / E-Fatura
```

### NestJS Klasör Yapısı (`apps/api/src/marketplace/`)

```text
apps/api/src/marketplace/
├── marketplace.module.ts
├── core/
│   ├── adapter-registry.service.ts    # Kanal -> Adapter çözümlemesi ve yetenek kontrolü
│   ├── credential-crypto.service.ts   # AES-256-GCM şifreleme / çözme
│   ├── rate-limiter.service.ts        # Kanal/mağaza bazlı kota yönetimi
│   └── idempotency.service.ts         # Tekrarlanan iş/webhook koruması
├── interfaces/
│   ├── marketplace-core.interface.ts
│   ├── inventory-price.interface.ts
│   ├── order.interface.ts
│   ├── shipment.interface.ts
│   ├── invoice.interface.ts
│   ├── return.interface.ts
│   └── catalog.interface.ts
├── adapters/
│   ├── trendyol/
│   ├── hepsiburada/
│   ├── n11/
│   ├── idefix/
│   └── amazon/
├── listings/                          # Opt-in kanal listeleme & mevcut ürün reconciliation
├── mapping/                           # Kategori, marka, attribute ve değer eşleştirme
├── sync/                              # Stok hesaplama, fiyat/marj guardrail, batch/feed takipçisi
├── orders/                            # OMS, sipariş çekme, atomik Unit rezervasyonu, picking/packing
├── shipments/                         # Kargo etiketi (ZPL/PDF) & takip no bildirimi
├── invoicing/                         # E-Fatura / E-Arşiv kesimi ve fatura linki gönderimi
├── returns/                           # İade / hak talebi (claim) çekme, onay/red, RETURN_QUARANTINE
├── queues/                            # BullMQ producer/worker tanımları, exponential backoff, DLQ
├── webhooks/                          # İmza doğrulama, hızlı doğrulama ve kuyruğa aktarım
└── logging/                           # MarketplaceApiLog, correlationId, secret/PII maskeleme
```

---

## 3. Yetenek Bazlı Adapter Sözleşmeleri (TypeScript Interfaces)

Tek bir "God Interface" yerine her pazaryerinin desteklediği yeteneklere göre ayrıştırılmış TypeScript sözleşmeleri kullanılır. Tüm yazma işlemleri senkron başarı yerine **`BatchSubmissionResult`** (`batchRequestId` / `feedId` + iç `syncJobId`) döndürür ve nihai durum webhook veya polling worker ile güncellenir.

```typescript
export type MarketplaceChannel =
  | 'TRENDYOL'
  | 'HEPSIBURADA'
  | 'N11'
  | 'IDEFIX'
  | 'AMAZON';

export interface MarketplaceCapabilities {
  supportsWebhooks: boolean;
  supportsBatchStockPrice: boolean;
  supportsInvoiceLink: boolean;
  supportsShippingLabel: boolean;
  supportsReturnsApi: boolean;
  supportsCatalogOfferMatch: boolean;
  supportsProductCreation: boolean;
}

export interface BatchSubmissionResult {
  syncJobId: string;
  externalBatchId: string;
  submittedCount: number;
  status: 'SUBMITTED' | 'PARTIAL' | 'FAILED';
}

export interface IMarketplaceCoreAdapter {
  readonly channel: MarketplaceChannel;
  getCapabilities(): MarketplaceCapabilities;
  validateConnection(accountId: string): Promise<{ ok: boolean; message?: string }>;
}

export interface IInventoryPriceAdapter {
  pushStockBatch(
    accountId: string,
    items: Array<{ externalSku: string; barcode: string; quantity: number }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;

  pushPriceBatch(
    accountId: string,
    items: Array<{
      externalSku: string;
      barcode: string;
      salePrice: number;
      listPrice?: number;
      currency: 'TRY';
    }>,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;

  getBatchStatus(accountId: string, externalBatchId: string): Promise<{
    status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
    itemResults: Array<{ barcode: string; success: boolean; errorMessage?: string }>;
  }>;
}

export interface IOrderAdapter {
  fetchOrders(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ orders: NormalizedOrder[]; nextCursor?: string }>;

  acknowledgeOrder(accountId: string, externalOrderId: string): Promise<void>;
  cancelOrder(accountId: string, externalOrderId: string, reasonCode: string): Promise<void>;
  parseWebhook(headers: Record<string, string>, rawBody: Buffer): NormalizedWebhookEvent;
}

export interface IShipmentAdapter {
  getShippingLabel(
    accountId: string,
    externalPackageId: string,
  ): Promise<{ format: 'PDF' | 'ZPL'; content: Buffer }>;

  notifyShipment(
    accountId: string,
    payload: { externalPackageId: string; carrierCode: string; trackingNumber: string },
  ): Promise<void>;
}

export interface IInvoiceAdapter {
  sendInvoiceLink(
    accountId: string,
    payload: {
      externalOrderId: string;
      externalPackageId?: string;
      invoiceNumber: string;
      invoiceUrl: string;
      invoiceDate: Date;
    },
  ): Promise<void>;
}

export interface IReturnAdapter {
  fetchReturns(
    accountId: string,
    params: { updatedAfter: Date; cursor?: string },
  ): Promise<{ returns: NormalizedReturn[]; nextCursor?: string }>;

  approveReturn(accountId: string, externalClaimId: string, itemIds: string[]): Promise<void>;
  rejectReturn(
    accountId: string,
    externalClaimId: string,
    itemIds: string[],
    reasonCode: string,
    note?: string,
  ): Promise<void>;
}

export interface ICatalogAdapter {
  searchCatalogByBarcode(accountId: string, barcode: string): Promise<ExternalCatalogMatch[]>;
  attachOfferToCatalog(
    accountId: string,
    payload: NormalizedOfferPayload,
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;
  getCategories(accountId: string): Promise<ExternalCategoryNode[]>;
  getCategoryAttributes(accountId: string, externalCategoryId: string): Promise<ExternalAttributeDef[]>;
  getBrands(accountId: string, query?: string): Promise<ExternalBrand[]>;
  createProductsBatch(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;
  updateProductsBatch(
    accountId: string,
    products: NormalizedCatalogPayload[],
    idempotencyKey: string,
  ): Promise<BatchSubmissionResult>;
  getProductStatus(accountId: string, externalBarcodes: string[]): Promise<ExternalProductStatus[]>;
  unpublishProduct(accountId: string, externalSku: string): Promise<void>;
}
```

---

## 4. Stok, Kalite Derecesi (QC Grade) ve Eşdeğerlik Grubu Entegrasyonu

### 4.1 Kalite Kontrol Derecesine (`QcGrade`) Göre Satılabilirlik

Eski V/K/H barkod soneki yaklaşımı kaldırılmıştır. Mevcut sistemde (`apps/api/src/qc/qc-rules.ts`) cihazın durumu yalnızca `Unit.qcGrade` ve depo rafı (`Location.type`) üzerinden izlenir:

- `A` ve `B` dereceleri → `SELLABLE` (Sağlam raf kategorisi)
- `C` ve `D1–D3` dereceleri → `OUTLET` (Outlet raf kategorisi)
- `E1–E3` dereceleri → `SERVICE` / teknik işlem (pazaryerine **hiçbir zaman** otomatik açılmaz)

Bir `MarketplaceListing` kaydında **`allowedGrades: QcGrade[]`** alanı bulunur (varsayılan: `['A', 'B']`). Böylece her ürün değil, yalnızca açıkça izin verilen ürünler ve seçilen kalite dereceleri yayına çıkar.

### 4.2 Satılabilir Stok Hesaplama Formülü

Bir `MarketplaceListing` ya tekil bir `Variant`'a ya da bir `ProductEquivalenceGroup`'a (`TCH-ALT-XXX`) bağlanır.

1. **Havuz Stoğu (`poolQty`):**
   - `Unit.status = 'SELLABLE'`
   - `Location.type = 'SELLABLE_SHELF'`
   - `Unit.qcGrade IN listing.allowedGrades`
   - Tekil varyant listelemesinde `Unit.variantId = listing.variantId`; eşdeğerlik grubu listelemesinde `Unit.variant.equivalenceGroupId = listing.equivalenceGroupId`.
2. **Yayınlanacak Stok (`publishableQty`):**
   ```text
   publishableQty = max(0, poolQty - listing.safetyStock - activeUnallocatedReservedQty)
   ```
   *(Opsiyonel: kanal bazlı maksimum tavan `maxPublishQty` veya yüzde paylaştırma kuralı uygulanabilir.)*

### 4.3 Overselling Koruması, Atomik Rezervasyon ve Dayanıklılık Kuralları

Aynı stok havuzu birden fazla pazaryerine açıkken eşzamanlı siparişlerde fazla satışı (overselling) ve depo kilitlenmelerini önlemek için:

1. **Veritabanı Kilidi:** Sipariş ERP'ye düştüğünde PostgreSQL transaction içinde `SELECT ... FROM "Unit" ... FOR UPDATE SKIP LOCKED` ile uygun fiziksel `Unit` kayıtları kilitlenir.
2. **Tahsis Sırası (`allocationStrategy`):** `ProductEquivalenceGroup` kullanılıyorsa mevcut `allocationStrategy` kuralına uyulur:
   - `FIFO`: En eski girişli (`createdAt ASC`) `Unit` seçilir.
   - `PRIORITY_THEN_FIFO`: Önce `Variant.equivalencePriority ASC`, eşitlikte `createdAt ASC` seçilir.
3. **Durum Geçişi & Latest-State Pull (Sırasız Retry Koruması):**
   - Seçilen `Unit` kayıtları `SELLABLE` → `RESERVED` durumuna geçer ve `OrderUnitAllocation` kaydı oluşturulur.
   - `Order` transaction'ı commit olduktan sonra `stock.changed` domain event'i yayınlanır.
   - **Kritik Kural (Latest-State Pull & Job Deduplication):** Kuyruk işine sabit `qty` anlık görüntüsü yazılmaz. Worker işi yürüttüğü **o anda** PostgreSQL'den güncel `publishableQty` değerini yeniden hesaplar, `listingId` bazında tek aktif stok işi (job deduplication) uygular ve monotonik `stockVersion` ile sırasız/eski retry'ların güncel stoğu ezmesini engeller.
4. **Çift Listeleme Engeli (`Variant` vs. `ProductEquivalenceGroup`):**
   - Aynı `MarketplaceAccount` üzerinde bir `Variant` ile onun bağlı olduğu `ProductEquivalenceGroup` aynı anda `isEnabled = true` olamaz (servis doğrulaması + DB kısıtı).
   - Grup birleştirme (`MERGED`) veya varyant ayırma işlemlerinde otomatik `stock.changed` tetiklenir ve etkilenen listelemeler için operasyon uyarısı üretilir.
5. **Depoda Seri Takası (Picker Swap):**
   - Sipariş anında atanan `Unit` rafta hasarlı çıkarsa veya bulunamazsa, depocu `PICKED` aşamasında aynı `Variant` / `ProductEquivalenceGroup` ve `allowedGrades` şartını sağlayan başka bir `SELLABLE` `erpSerial` okuttuğunda sistem atomik olarak `OrderUnitAllocation` kaydını yeni seriyle takas eder; eski `Unit`'i "sayım farkı / inceleme" durumuna alır.
6. **İptal / Kısmi İptal Çözülmesi (Zombi Rezervasyon Koruması):**
   - Kargo çıkışı öncesinde tam veya kısmi iptal geldiğinde, iptal edilen satıra ait `OrderUnitAllocation` kaydı otomatik çözülür (`Unit`: `RESERVED` → `SELLABLE`) ve diğer tüm kanallara `stock.changed` tetiklenir.
7. **Yetersiz Stok Durumu:** Aynı anda iki kanaldan gelen son adet siparişlerden biri fiziksel `Unit` bulamazsa `MarketplaceOrder` kaydı `STOCK_SHORTAGE` uyarı durumuna alınır, kritik bildirim üretilir ve operasyon ekibine düşer.

### 4.4 Depo & Sevkiyat Yaşam Döngüsü

```text
Sipariş Alındı (RESERVED)
   │  El terminali / ERP Seri Okutma (Gerekirse Picker Swap)
   ▼
Toplama Tamamlandı (PICKED)
   │  Kargo Etiketi Basımı (ZPL/PDF) — E-Fatura'dan bağımsız
   ▼
Paketleme Tamamlandı (PACKED) ──▶ [Asenkron Kuyruk] E-Fatura / E-Arşiv Kesimi & Link Bildirimi
   │  Kargo Teslimi + Pazaryerine Takip No Bildirimi
   ▼
Satış Tamamlandı (SOLD) + StockMovement Kaydı
```

> **Sevkiyat – E-Fatura Ayrışması:** GİB veya e-Fatura entegratöründe yaşanabilecek geçici yavaşlamaların depo çıkışını durdurmaması için fiziksel paketleme ve kargo etiketi basımı **asla e-Fatura API'sine senkron bloklanmaz**. E-Fatura kesimi ve pazaryerine fatura linki gönderimi ayrı asenkron kuyrukta (`mp:{channel}:post-order`) retry ile yürütülür; gecikenler **"Fatura Bekleyen Sevkiyatlar"** ekranında izlenir.

### 4.5 Ürün Yayınlama Modları ve Tek Ekranlık "Pazaryerine Gönder" Akışı

Pazaryerine ürün açma operasyonu, harici satıcı paneline gidip kod kopyalama ihtiyacını ortadan kaldıracak şekilde **iki net yayınlama modu** (`publishMode`) üzerine kurulur:

1. **Mod A — Mevcut Pazaryeri Kartına Bağlanma (`CATALOG_MATCH` / Offer):**
   - *Ne zaman kullanılır?* Ürün barkodu pazaryeri kataloğunda (ör. idefix, Hepsiburada, Amazon) zaten mevcut olduğunda.
   - *Nasıl çalışır?* ERP önce kendi veritabanında kayıtlı kanal kodu (`BarcodeType.IDEFIX_CODE`, `HB_SKU`, `AMAZON_ASIN`, `TRENDYOL_CODE` veya `EquivalenceChannelMapping`) olup olmadığını kontrol eder. Yoksa `ICatalogAdapter.searchCatalogByBarcode()` ile pazaryeri API'sinden barkodla eşleşen kartı ve kanal özel kodunu doğrudan ERP ekranına çeker (API'de bulunamazsa manuel kod girişi fallback olarak açıktır).
   - Kullanıcı kartı onayladığında `externalProductId` / kanal kodu `MarketplaceListing`'e bağlanır; `attachOfferToCatalog()` üzerinden hesaplanan fiyat ve `QcGrade` tabanlı stok gönderilerek ürün kategori/görsel onayı beklemeden satışa açılır.
2. **Mod B — Sıfırdan Yeni Ürün Kartı Açma (`NEW_CATALOG`):**
   - *Ne zaman kullanılır?* Barkod ilgili pazaryerinin kataloğunda hiç bulunmadığında.
   - *Nasıl çalışır?* ERP kategorisi daha önce `MarketplaceCategoryMapping` ile pazaryeri kategori ağacına **bir kez** eşleştirildiği için ürün ekranında hedef kategori otomatik dolu gelir (ürün bazında değiştirilebilir). Zorunlu `MarketplaceAttributeMapping` alanları ve MinIO → public HTTPS görseller doğrulandıktan sonra `createProductsBatch()` ile gönderilir ve onay süreci (`PENDING_APPROVAL` → `ACTIVE`) ERP üzerinden izlenir.

#### Tek Ekranlık "Pazaryerine Gönder" Akışı

1. **Seçim:** ERP Katalog ekranında ürün (veya `TCH-ALT` eşdeğerlik grubu) seçilir → **"Pazaryerine Ekle"** butonuna basılır.
2. **Hedef Kanal Seçimi:** Yayına açılacak mağaza/kanallar işaretlenir (`idefix`, `Trendyol`, `Hepsiburada` vb.). ERP tek doğruluk kaynağı olduğu için ayrıca "hangi veri türü aktarılsın" sorusu sorulmaz.
3. **Otomatik Katalog Kontrolü:** Sistem barkodla pazaryerini sorgular; eşleşen kart varsa **Mod A** (mevcut karta teklif bağlama), yoksa **Mod B** (yeni kart açma) otomatik önerilir.
4. **Önizleme ve Doğrulama:** `MarketplaceCategoryMapping` üzerinden gelen kategori, fiyat guardrail kontrolünden geçmiş satış fiyatı ve `allowedGrades` (`A`/`B` vb.) kuralına göre hesaplanan stok ekranda tek bakışta gösterilir.
5. **Yayınla:** Kullanıcı **"Yayınla"** dediğinde iş BullMQ kuyruğuna girer; onay/red durumu ve varsa hata detayları harici panele geçmeden doğrudan ERP'de izlenir.

---

## 5. Fiyatlandırma ve Güvenlik Kuralları (Guardrails)

### Kanal Bazlı Fiyat Hesabı

Baz fiyat (`Variant.salePrice` veya `ProductEquivalenceGroup.unifiedSalePrice`) üzerine mağaza/kategori bazlı fiyat kuralı uygulanır:

- Pazaryeri komisyon oranı (`%`)
- Kargo barem maliyeti (fiyat aralığına göre sabit/değişken)
- KDV (`Variant.vatRate`, varsayılan `%20`)
- Hedef kâr marjı veya sabit kanal farkı

### Zorunlu Fiyat Koruma (Guardrails)

Yanlış fiyatla satışa açılmayı önlemek için `pushPriceBatch` öncesinde iki koruma kontrolü zorunludur:

1. **Alt Sınır / Zarar Koruması:** Hesaplanan veya manuel girilen fiyat, tanımlı `minAllowedPrice` veya minimum kâr marjı eşiğinin altındaysa gönderim **bloklanır**.
2. **Ani Düşüş Limiti:** Yeni fiyat, pazaryerindeki son senkronize fiyattan belirlenen orandan (ör. `%25`) daha fazla düşükse iş otomatik gönderilmez, `PRICE_GUARDRAIL_HOLD` durumuna çekilerek yönetici onayına düşer.

---

## 6. Önerilen Veri Modeli Eklemeleri (Prisma / PostgreSQL)

Mevcut [schema.prisma](file:///Users/mert/Projects/TechCity_ERP/apps/api/prisma/schema.prisma) yapısını bozmadan aşağıdaki modellerin eklenmesi planlanır:

| Model | Amacı ve Temel Alanları |
|---|---|
| `MarketplaceAccount` | Kanal (`SupplierChannel` / `MarketplaceChannel`), mağaza adı, `isActive`, AES-256-GCM şifreli `credentialsEncrypted`, webhook secret, varsayılan `safetyStock` ve fiyat kuralları. Çoklu mağaza desteği baştan sağlanır. |
| `MarketplaceListing` | `accountId`, `variantId?`, `equivalenceGroupId?`, `publishMode` (`CATALOG_MATCH \| NEW_CATALOG`), `externalProductId`, `externalSku`, `externalBarcode`, `listingStatus` (`DRAFT \| PENDING_APPROVAL \| ACTIVE \| PAUSED \| REJECTED`), `isEnabled` (opt-in bayrağı), `allowedGrades` (`QcGrade[]`), `safetyStock`, `stockVersion` (monotonik sayaç), `priceRuleJson`, `minAllowedPrice`, `lastSyncedStock`, `lastSyncedPrice`, `lastSyncedAt`. |
| `MarketplaceCategoryMapping` | ERP `Category.id` ↔ `channel` + `externalCategoryId` + `externalCategoryPath`. |
| `MarketplaceBrandMapping` | ERP `Brand.id` ↔ `channel` + `externalBrandId`. |
| `MarketplaceAttributeMapping` | `categoryMappingId`, ERP `Variant.attributes` anahtarı ↔ `externalAttributeId`, zorunluluk (`isRequired`), değer eşleştirme tablosu (`valueMapJson`). |
| `MarketplaceOrder` | `accountId`, `externalOrderId`, `externalOrderNumber`, `status` (`NEW \| RESERVED \| PICKING \| PACKED \| SHIPPED \| DELIVERED \| CANCELLED \| PARTIAL_CANCELLED \| STOCK_SHORTAGE`), müşteri teslimat özeti (maskelenebilir), toplam tutar, `orderedAt`, `cargoDeadlineAt`. |
| `MarketplacePackage` | `orderId` (1-N ilişki; bölünmüş paket ve kısmi iptal desteği), `externalPackageId`, `packageStatus`, `cargoDeadlineAt`. |
| `MarketplaceOrderItem` | `orderId`, `packageId?`, `listingId?`, `variantId?`, `externalLineId`, `externalSku`, `quantity`, `cancelledQty`, `unitPrice`, `vatRate`, `discountAmount`. |
| `OrderUnitAllocation` | `orderItemId`, `unitId` (benzersiz aktif tahsis), `allocatedAt`, `pickedAt`, `packedAt`, `shippedAt`, `releasedAt?`. Sipariş satırını fiziksel `Unit.erpSerial` ile bağlar (Picker Swap ile güncellenebilir). |
| `MarketplaceShipment` | `packageId`, `orderId`, `carrierCode`, `carrierName`, `trackingNumber`, `labelStorageKey` (MinIO), `labelFormat` (`PDF \| ZPL`), `notifiedAt`, `status`. |
| `MarketplaceInvoice` | `orderId`, `invoiceType` (`E_ARSIV \| E_FATURA`), `invoiceNumber`, `ettn`, `pdfStorageKey` (MinIO), `publicUrl`, `sentToMarketplaceAt`, `status`. |
| `MarketplaceReturn` & `MarketplaceReturnItem` | `accountId`, `orderId?`, `externalClaimId`, `claimStatus`, `reasonCode`, `reasonText`, `decision` (`PENDING \| APPROVED \| REJECTED`), fiziksel kabul sonrası ilişkili `unitId` (`Unit.status = RETURN_QUARANTINE`) ve `QcInspection` bağlantısı. |
| `MarketplaceSyncJob` | `accountId`, `jobType`, `direction` (`OUTBOUND \| INBOUND`), `idempotencyKey` (unique), `externalBatchId`, `status` (`QUEUED \| SUBMITTED \| COMPLETED \| PARTIAL \| FAILED \| DLQ`), `payloadSummary`, `errorSummary`, `retryCount`. |
| `MarketplaceApiLog` | `accountId?`, `syncJobId?`, `correlationId`, `channel`, `method`, `endpoint`, `httpStatus`, `requestMaskedJson`, `responseMaskedJson`, `latencyMs`, `errorCategory`, `createdAt`. |

---

## 7. Altyapı, Kuyruk, Medya ve Gözlemlenebilirlik

### 7.1 Kuyruk, Worker ve Dayanıklılık Mimarisi (BullMQ + Redis 7 + Transactional Outbox)

Mevcut [docker-compose.yml](file:///Users/mert/Projects/TechCity_ERP/docker-compose.yml) içindeki **Redis 7** servisi üzerinde **BullMQ** çalıştırılır:

- **Transactional Outbox & Redis Persistence:** İşlerin dayanıklı (durable) kaynağı Redis değil PostgreSQL `MarketplaceSyncJob` tablosudur (Transactional Outbox). Redis'te `appendonly yes` (AOF) açılır; buna rağmen Redis sıfırlansa bile DB'de `QUEUED` durumunda kalan işler outbox tarayıcısı tarafından otomatik olarak tekrar kuyruğa beslenir.
- **Kanal Bazlı İzole Kuyruklar ve İş Önceliği:** Bir kanaldaki yavaşlık veya API kesintisi diğer kanalları kilitlemez; yüksek öncelikli stok düşümleri her zaman toplu işlemlerin önüne geçer:
  - `mp:{channel}:stock` (Öncelik 1 — sipariş kaynaklı stok düşümü, debounce + latest-state pull)
  - `mp:{channel}:orders` (webhook + fallback polling)
  - `mp:{channel}:post-order` (etiket, kargo bildirimi, asenkron e-Fatura linki, iade)
  - `mp:{channel}:price` (Öncelik 5)
  - `mp:{channel}:catalog` (Öncelik 10 — ağır toplu ürün açma/güncelleme işleri)
  - `mp:dlq` (Dead-Letter Queue — tüm denemeler tükendiğinde)
- **Overlapping Polling & Günlük Mutabakat (Reconciliation):** Kaçan webhook'lara karşı her 5–10 dakikada bir `now - 30 dk` geriye örtüşen güvenlik polling'i çalıştırılır. Ayrıca günde 1 kez **Otomatik Mutabakat (Reconciliation) Job'ı** aktif listelemelerin stok/fiyat ve açık sipariş durumlarını ERP ile karşılaştırıp sapma (drift) varsa düzeltir veya alarm üretir.
- **Rate Limiting:** Her kanal için BullMQ limiter ve adapter token-bucket yapılandırması (429 yanıtında `Retry-After` başlığına saygı).
- **Retry Politikası:** Ağ/5xx/429 hatalarında exponential backoff + jitter; 4xx doğrulama/şema hatalarında anında başarısızlığa düşüp kullanıcı aksiyonu bekleme (gereksiz retry yapılmaz).
- **Idempotency:** Giden işlerde deterministik `idempotencyKey`, gelen webhook/siparişlerde `(accountId, externalOrderId, eventType)` benzersizlik kontrolü.

### 7.2 Görsel ve Fatura PDF Yayınlama (MinIO + Public HTTPS)

- Pazaryerleri ürün görselleri ve fatura linkleri için dışarıdan doğrudan indirilebilir **kalıcı public HTTPS URL** ister; süresi dolan (expiring signed) URL'ler zamanla kırıldığı için kullanılmaz.
- Mevcut **MinIO** (S3 uyumlu) altyapısı ürün görselleri, kargo etiketleri ve fatura PDF'leri için saklama katmanı olarak kullanılır.
- Ürün görselleri için kalıcı public HTTPS uç noktası (reverse proxy / CDN / public bucket), fatura PDF'leri için ise süresi dolmayan ancak tahmin edilemez (unguessable) token'lı HTTPS endpoint veya pazaryerinin doğrudan fatura yükleme API'si kullanılır; dahili depo belgeleri dış erişime kapalı kalır.

### 7.3 Güvenlik, Maskeleme ve RBAC

- **Credential Güvenliği:** API Key, Secret, Refresh Token ve Seller ID bilgileri DB'de `AES-256-GCM` ile şifreli tutulur; şifreleme anahtarı ortam değişkeninden (`MARKETPLACE_ENCRYPTION_KEY`) okunur.
- **Log Maskeleme:** `MarketplaceApiLog` kayıtlarında `Authorization`, `x-api-key`, `client_secret` başlıkları ve müşteri telefon/TCKN/adres gibi PII alanları otomatik maskelenir.
- **Yetkilendirme (RBAC):** Mevcut `Role.permissions` yapısına entegre edilecek izinler:
  - `marketplace:read` (listeleme, sipariş ve log görüntüleme)
  - `marketplace:manage` (hesap ayarları, eşleştirme, opt-in açma/kapama, fiyat kuralı, DLQ replay)
  - `marketplace:fulfill` (sipariş toplama, paketleme, kargo etiketi, fatura gönderimi)
  - `marketplace:returns_decide` (iade onay / red kararı)

---

## 8. Fazlandırılmış Geliştirme Yol Haritası ve Kabul Kriterleri (DoD)

### Faz 0 — Çekirdek Altyapı & Gözlemlenebilirlik *(Kanal-Bağımsız)*
- **Kapsam:**
  - `apps/api` içine BullMQ + Redis bağlantısının kurulması, kanal bazlı kuyruk/worker şablonları, exponential backoff ve DLQ mekanizması.
  - `MarketplaceAccount`, `MarketplaceSyncJob`, `MarketplaceApiLog` modellerinin Prisma migration'ı.
  - AES-256-GCM credential yönetimi, `AdapterRegistryService`, `IdempotencyService`, payload maskeleme.
  - API logları ve başarısız işler (DLQ) için yönetim ekranı (filtreleme + tek tıkla replay).
  - RBAC izinlerinin tanımlanması.
- **Kabul Kriteri (DoD):** Dummy/mock adapter ile kuyruk üzerinden iş gönderimi, 429/5xx simülasyonunda otomatik retry, max deneme sonrası DLQ'ya düşme, logların maskeli şekilde UI'da görüntülenmesi ve replay işleminin çalışması.

### Faz 1 — Pilot Kanal *(Mevcut Aday: Trendyol)* | Eşleştirme + Stok/Fiyat + Sipariş/Kargo + E-Fatura
> *Not: Faz 0 kanal-bağımsız kurulduğu için pilot kanal kararı başlangıçta değişirse (ör. Hepsiburada veya idefix), yalnızca bu fazdaki adapter sınıfı değiştirilir; çekirdek stok ve OMS motoru aynı kalır.*
- **Kapsam:**
  - **İlk Geçiş Eşleştirmesi (Reconciliation):** Halihazırda pilot pazaryerinde yayında olan ürünlerin barkod/SKU/`EquivalenceChannelMapping` üzerinden ERP'ye bağlanması ve `MarketplaceListing` (`isEnabled`, `allowedGrades`) oluşturulması.
  - **Stok & Fiyat Motoru:** `UnitStatus.SELLABLE` + `QcGrade` tabanlı stok hesabı, güvenlik stoğu, fiyat formülü ve fiyat guardrail kontrolleri; batch durum takip worker'ı.
  - **OMS & Atomik Rezervasyon:** Webhook alıcısı + güvenlik polling'i, `FOR UPDATE SKIP LOCKED` ile `Unit` rezervasyonu (`allocationStrategy` uyumlu), `RESERVED` → `PICKED` → `PACKED` → `SOLD` depo akışı.
  - **Kargo & E-Fatura:** Kargo etiketi (PDF/ZPL) çekme ve yazdırma, takip numarası bildirimi; e-Fatura / e-Arşiv kesim entegrasyonu (ETTN/PDF üretimi) ve pazaryerine fatura linki gönderimi.
- **Kabul Kriteri (DoD):**
  - Pilot kanalda (sandbox veya kontrollü canlı test ürünü) gelen siparişin ERP'de `Unit` rezerve etmesi ve aynı anda stoğun yeniden hesaplanıp yayınlanması.
  - Eşzamanlı 2 sipariş senaryosunda son 1 adet stok için overselling oluşmaması.
  - Paketlenen sipariş için kargo etiketinin basılması ve e-Fatura/e-Arşiv linkinin pazaryerine başarıyla iletilmesi.

### Faz 2 — PIM Genişletme, Görsel CDN, Kategori/Attribute Mapping ve Ürün Yayınlama (Mod A & Mod B)
- **Kapsam:**
  - Mevcut `Product` / `Variant` modellerinin pazaryeri yayınlama gereksinimleri için kontrol/zenginleştirme akışları (zorunlu başlık, açıklama, desi/kargo bilgisi, MinIO → public HTTPS görsel doğrulama).
  - Pazaryeri kategori ağacı, marka listesi ve kategori bazlı attribute/değer sözlüklerinin ERP'ye senkronizasyonu (`MarketplaceCategoryMapping`, `MarketplaceBrandMapping`, `MarketplaceAttributeMapping` — bir kez eşleştirilen kategorinin sonraki ürünlerde otomatik gelmesi).
  - **Mod A (`CATALOG_MATCH` / Offer):** `searchCatalogByBarcode()` ile pazaryeri kataloğundaki mevcut kartı ERP içinden bulma, özel kodu bağlama ve `attachOfferToCatalog()` ile fiyat/stok gönderme (fallback manuel kod girişi dahil).
  - **Mod B (`NEW_CATALOG`):** Taslak oluşturma → ön doğrulama (`validateListing`) → `createProductsBatch()` ile asenkron yeni kart açma/güncelleme → onay/red nedenlerinin UI'da izlenmesi.
- **Kabul Kriteri (DoD):** Harici pazaryeri satıcı paneline hiç girilmeden ERP'deki tek "Pazaryerine Gönder" akışından; hem katalogda zaten var olan bir ürünün Mod A ile özel kod bağlanarak teklife açılması, hem de katalogda olmayan bir ürünün Mod B ile kategori/attribute eşleştirmesi yapılarak onaylı satışa çıkması.

### Faz 3 — İade ve Hak Talebi Yönetimi (Returns / Claims)
- **Kapsam:**
  - Pazaryeri iade/claim taleplerinin otomatik çekilmesi (`MarketplaceReturn`).
  - İade kargosu depoya ulaştığında barkod/ERP seri okutularak ilgili `Unit`'in `RETURN_QUARANTINE` durumuna alınması ve mevcut KK akışına (`canHandoverToQc` → `QcInspection`) bağlanması.
  - KK sonucuna göre operasyon/yönetici kararıyla pazaryerine otomatik **Onay** veya kanıtlı/gerekçeli **Red** bildirimi gönderilmesi.
  - Yeniden satılabilir çıkan (`A`/`B` veya listeleme kuralına uygun) ürünlerin tekrar `SELLABLE` rafa alınıp tüm kanallarda stoğunun artırılması; kusurlu ürünlerin `OUTLET` veya `SERVICE`/`SCRAP` akışına yönlendirilmesi.
- **Kabul Kriteri (DoD):** İade gelen seri numaralı bir `Unit`'in depo kabulünden KK kararının verilmesine, pazaryeri claim durumunun kapanmasına ve uygun ise tekrar satış stoğuna dönmesine kadar uçtan uca izlenebilmesi.

### Faz 4 — Çoklu Kanal Yaygınlaştırma *(Hepsiburada, n11, idefix)*
- **Kapsam:**
  - Mevcut `HepsiburadaService` API istemci mantığının yeni segmented adapter sözleşmelerine taşınması ve OMS/stok/iade yeteneklerinin eklenmesi.
  - `n11` ve `idefix` adapter'larının geliştirilmesi (`IInventoryPriceAdapter`, `IOrderAdapter`, `IShipmentAdapter`, `IInvoiceAdapter`, `IReturnAdapter`, `ICatalogAdapter`).
  - Çoklu kanal çapraz stok senkronizasyonu (bir kanalda satış olduğunda diğer tüm aktif kanallara stok düşümü) stres testi.
- **Kabul Kriteri (DoD):** En az 3 pazaryerinde aynı anda yayında olan ortak bir `ProductEquivalenceGroup` veya `Variant` stoğunun, bir kanaldan sipariş düştüğünde diğer kanallara hedef SLA içinde yansıması.

### Faz 5 — Amazon TR (SP-API) Entegrasyonu
- **Kapsam:**
  - Mevcut `AmazonSpApiService` altyapısının yeni adapter mimarisine uyarlanması (LWA token yenileme + katı rate-limit profili).
  - ASIN / FNSKU eşleştirme (`BarcodeType.AMAZON_ASIN`, `AMAZON_FNSKU`), Catalog Items API, Feeds API (stok/fiyat/ürün) ve Reports API asenkron iş akışı.
  - Amazon sipariş, kargo ve fatura yükleme akışları.
- **Kabul Kriteri (DoD):** Amazon SP-API Feeds asenkron sonuç döngüsünün ve sipariş/stok senkronunun diğer kanallarla aynı OMS çekirdeği üzerinden sorunsuz çalışması.

### Faz 6 — Dashboard ve Kârlılık Raporlaması
- **Kapsam:**
  - Kanal ve mağaza bazlı operasyon panosu: bekleyen siparişler, kargo termin uyarıları, senkron sağlık skoru, DLQ alarmı, fiyat guardrail blokajları.
  - Finansal/kârlılık raporları: brüt satış, kanal komisyonu, kargo maliyeti, iade oranı, net kâr analizi.
- **Kabul Kriteri (DoD):** Operasyon ve finans panolarının gerçek sipariş, komisyon, kargo ve iade verileriyle tutarlı çalışması ve kritik senkron/DLQ alarmlarının görünür olması.

> *Sonraki Adım (Bu Plan Sonrası):* Sistemin AI entegrasyonu (otomatik kategori/attribute eşleştirme, içerik/SEO optimizasyonu vb.) bu yol haritası tamamlandıktan sonra ayrı bir çalışma olarak planlanacaktır.

---

## 9. Riskler, Önlemler ve Başarı Kriterleri

### Risk Matrisi

| Risk | Etki | Önlem |
|---|---|---|
| **Overselling (Fazla Satış)** | Yüksek | `FOR UPDATE SKIP LOCKED` atomik `Unit` kilitleme, kanal bazlı `safetyStock`, sipariş sonrası anlık diğer kanallara stok düşüm event'i. |
| **Hatalı / Çok Düşük Fiyat** | Yüksek | Minimum kâr marjı/fiyat alt sınırı + ani düşüş yüzdesi guardrail'i (`PRICE_GUARDRAIL_HOLD`). |
| **API Kesintisi / 429 Rate Limit** | Orta | Kanal bazlı izole BullMQ kuyrukları, token-bucket limiter, exponential backoff + jitter, DLQ ve manuel replay. |
| **E-Fatura Kesim / Link Gecikmesi** | Orta | Kargo/paketleme aşamasında asenkron fatura kesimi, fatura hazır olunca pazaryerine otomatik link gönderen retry'lı job. |
| **Pilot Kanal Kararının Değişmesi** | Düşük | Faz 0 tamamen kanal-bağımsızdır; pilot değişikliği yalnızca Faz 1 adapter implementasyonunu etkiler. |
| **Görsel / PDF Link Erişim Sorunu** | Orta | MinIO üzerinde public asset bucket + HTTPS reverse proxy/CDN doğrulaması (`validateListing` içinde URL erişim kontrolü). |

### Ölçülebilir Başarı Kriterleri

- ERP, tüm aktif kanallar için tek ürün, stok ve sipariş doğruluk kaynağıdır (`MarketplaceListing` ile kontrollü yayınlama).
- Sipariş kaynaklı stok değişimi diğer aktif kanallara **< 60 saniye** içinde yansır; eşzamanlı siparişlerde **0 overselling** hedeflenir.
- Tüm giden/gelen pazaryeri API çağrıları `MarketplaceApiLog` altında maskeli ve `correlationId` ile izlenir.
- Hiçbir senkron hatası sessizce kaybolmaz; başarısız işler retry sonrası DLQ'da görünür ve tek tıkla yeniden çalıştırılabilir.
- Yeni bir pazaryeri (örn. ÇiçekSepeti, Pazarama, Shopify) mevcut çekirdek OMS/stok motoruna dokunulmadan yeni bir adapter paketi olarak eklenebilir.

---

## 10. Onay Bekleyen Kararlar

Aşağıdaki operasyonel ve güvenlik kuralları, yanlış ürün/fiyat/stok/kalite satışını önlemek amacıyla tasarlanmış olup geliştirme veya canlıya geçiş öncesinde yönetim ve operasyon ekibinin netleştirmesi için **"Onay Bekliyor"** statüsünde tutulmaktadır.

| Kod | Karar Başlığı | Karar Sorusu / Kapsam | Önerilen Yaklaşım | Durum |
|---|---|---|---|---|
| **K-01** | **Yayınlama Ön Koşulu & İnsan Onayı** | `ProductBarcode.verified = true`, `Product.status = ACTIVE`, `intelReviewPending = false`, `pixaReviewPending = false` şartları sağlanmadan yayına alma bloklansın mı? Mod A'da pazaryeri kartı (görsel + başlık + varyant) ERP kartıyla yan yana onaylatılsın mı? | Zorunlu blokaj uygulansın; onaylayan kullanıcı `AuditLog`'a kaydedilsin. | ⏳ Onay Bekliyor |
| **K-02** | **İlk Yayın Stratejisi (Soft Launch)** | Yeni açılan/bağlanan bir `MarketplaceListing` ilk etapta `stok = 0` ile yayınlanıp canlı sayfa kontrolünden sonra mı stoğa açılsın, yoksa doğrudan gerçek stokla mı yayınlansın? | İlk fazda `stok = 0` (Soft Launch) opsiyonu varsayılan veya seçilebilir olsun; canlı kontrol sonrası tek tıkla stok açılsın. | ⏳ Onay Bekliyor |
| **K-03** | **Varsayılan `QcGrade` İzinleri & Toplama Kapısı** | Sağlam listelemelerde varsayılan `allowedGrades` yalnızca `['A']` mi yoksa `['A', 'B']` mi olacak? Depoda `PICKED` aşamasında yanlış varyant veya izin dışı `QcGrade` okutulursa işlem sert şekilde bloklansın mı? | Varsayılan `['A', 'B']` (listeleme bazında değiştirilebilir) ve toplama ekranında sert `erpSerial` blokajı uygulansın. | ⏳ Onay Bekliyor |
| **K-04** | **Fiyat Koruma (Guardrail) Eşikleri** | Minimum kâr marjı / alt fiyat kilidi kuralı ne olacak? Ani fiyat düşüş freni yüzdesi (`%15` / `%20` / `%25`) kaç belirlenecek ve `PRICE_GUARDRAIL_HOLD` onayını hangi rol verecek? | `%20` üzeri düşüşte otomatik gönderim durdurulsun; yalnızca yönetici rolü onaylayabilsin. | ⏳ Onay Bekliyor |
| **K-05** | **Güvenlik Stoğu (`safetyStock`) & "Son 1 Adet" Kuralı** | Kanallara gönderilecek stokta varsayılan tampon (`safetyStock`) adedi kaç olacak? Toplam satılabilir stok `1` adede düştüğünde tüm kanallar yerine yalnızca öncelikli tek kanalda açık kalma kuralı uygulansın mı? | İlk aşamada varsayılan `safetyStock = 0` veya `1`; kritik ürünlerde "Son 1 Adet Tek Kanalda" kuralı opsiyonel açılsın. | ⏳ Onay Bekliyor |
| **K-06** | **Kargo Etiketi Kapısı & Acil Durdurma (Kill Switch)** | Kargo etiketi (`MarketplaceShipment`) yalnızca siparişteki tüm adetlerin `erpSerial` (`PICKED`) doğrulaması tamamlandıktan sonra mı basılabilsin? Mağaza/tüm kanallar için tek tıkla "stokları 0'a çek" (Kill Switch) yetkisi kimde olacak? | Etiket basımı için `%100 PICKED` zorunlu olsun; Kill Switch yalnızca yönetici yetkisinde bulunsun. | ⏳ Onay Bekliyor |
| **K-07** | **Pilot Kanal & E-Fatura Entegratör Seçimi** | Faz 1 pilot kanalı olarak Trendyol kararı kesinleştirilecek mi (yoksa Hepsiburada/idefix mi öne alınacak) ve e-Fatura/e-Arşiv kesimi için hangi entegratör API'si kullanılacak? | Faz 0 bitimine kadar pilot kanal ve e-Fatura entegratör API bilgileri netleştirilsin. | ⏳ Onay Bekliyor |
