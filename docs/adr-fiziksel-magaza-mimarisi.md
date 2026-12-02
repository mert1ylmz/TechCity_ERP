# ADR-001: Fiziksel Mağaza Yönetimi ve Stok İzolasyonu Mimarisi

- **Durum:** Kabul Edildi
- **Tarih:** 2026-12-02
- **Kapsam:** TechCity ERP — `StoreModule` (`apps/api/src/store/`), Prisma şeması, `@techcity/shared` yetkileri ve `PhysicalStore` web modülü

## 1. Bağlam ve Problem

TechCity ERP, mevcut durumda merkezi depolar (İç Kabul, Kalite Kontrol, Sağlam Ürün, Outlet, Kutu Hasarlı, Servis) ile çevrimiçi pazaryeri kanallarını (Trendyol, Hepsiburada, n11, Amazon vb.) yönetmektedir. Fiziksel perakende mağazasının (ve ileride açılabilecek yeni şubelerin) da:

1. Kendi deposuna (Arka Depo + Vitrin/Satış Alanı) sahip olması,
2. TechCity Ana Depo'dan mağazaya ürün sevkiyatı yapılabilmesi ve mağazadan merkeze iade gönderilebilmesi,
3. Mağaza içinde ürünlerin Arka Depo ile Vitrin arasında taşınabilmesi,
4. Mağaza kasasından seri/barkod bazlı satış (`SOLD`) yapılabilmesi,
5. **Kritik Kısıt:** Mağazaya gönderilen veya mağazada bulunan ürünlerin, çevrimiçi pazaryerleri (Trendyol/Hepsiburada/n11) tarafından satılabilir stok olarak **kesinlikle görülmemesi** gerekmektedir.

## 2. Mimari Karar

### 2.1 Modüler Monolit İçinde Yeni `StoreModule`

Mevcut NestJS + Prisma + PostgreSQL modüler monolit yapısı korunarak `apps/api/src/store/` altında izole bir `StoreModule` oluşturulur. Her fiziksel mağaza (`PhysicalStore`), `Warehouse` tablosunda birebir (`1:1`) `category = 'PHYSICAL_STORE'` olan özel bir depoya bağlanır. Böylece mevcut `Location` ve `StockMovement` altyapısı yeniden kullanılır.

### 2.2 Stok İzolasyonu Değişmezi (Stock Isolation Invariant)

`LocationType` enum'ına iki yeni konum tipi eklenir:
- `STORE_BACKROOM` — Mağaza Arka Depo
- `STORE_SHELF` — Mağaza Vitrin / Satış Alanı

Mevcut pazaryeri stok ve sipariş tahsis sorguları ([marketplace-listing.service.ts](file:///Users/mert/Projects/TechCity_ERP/apps/api/src/marketplace/listings/marketplace-listing.service.ts#L369-L370) ve [marketplace-order.service.ts](file:///Users/mert/Projects/TechCity_ERP/apps/api/src/marketplace/orders/marketplace-order.service.ts#L232-L260)) yalnızca `status = UnitStatus.SELLABLE` **ve** `location.type = LocationType.SELLABLE_SHELF` koşulunu sağlayan cihazları satılabilir kabul eder.

Fiziksel mağaza depolarında yalnızca `STORE_BACKROOM` ve `STORE_SHELF` konum tipleri kullanıldığı için, bir cihaz TechCity Ana Depo'dan (`SELLABLE_SHELF`) mağaza sevkiyatına (`IN_TRANSIT`) çıktığı anda pazaryeri stok havuzundan otomatik olarak düşer; mağaza deposuna kabul edildiğinde de `SELLABLE` statüsünü korumasına rağmen `STORE_BACKROOM` / `STORE_SHELF` tipinde olduğu için çevrimiçi pazaryerlerine asla tahsis edilmez (overselling riski sıfırdır).

## 3. Ürün ve Stok Akış Diyagramı

```mermaid
flowchart LR
    HQ["TechCity Ana Depo<br/>(LocationType: SELLABLE_SHELF)"]
    TRANSIT["Sevkiyat / Yolda<br/>(LocationType: IN_TRANSIT)"]
    BACKROOM["Mağaza Arka Depo<br/>(LocationType: STORE_BACKROOM)"]
    SHELF["Mağaza Vitrin / Satış Alanı<br/>(LocationType: STORE_SHELF)"]
    SOLD["Kasa Satışı<br/>(UnitStatus: SOLD · SALE_OUT)"]

    HQ -- "HQ_TO_STORE Sevkiyat Başlat" --> TRANSIT
    TRANSIT -- "Mağaza Teslim Al (Depo/Vitrin)" --> BACKROOM
    TRANSIT -- "Doğrudan Vitrine Al" --> SHELF
    BACKROOM <-- "Mağaza İçi Raf Transferi" --> SHELF
    SHELF -- "STORE_TO_HQ Merkeze İade" --> TRANSIT
    BACKROOM -- "STORE_TO_HQ Merkeze İade" --> TRANSIT
    TRANSIT -- "Merkez Depo Kabul (SELLABLE_SHELF)" --> HQ
    SHELF -- "POS Satışı" --> SOLD
    BACKROOM -- "POS Satışı" --> SOLD
```

## 4. Veri Modeli Özeti

| Model / Enum | Görevi | Temel Alanlar |
| :--- | :--- | :--- |
| `LocationType` | Konum tipi ayrımı | `STORE_BACKROOM`, `STORE_SHELF` eklendi |
| `PhysicalStore` | Mağaza ana kaydı | `id`, `code`, `name`, `address`, `phone`, `warehouseId` (`@unique`), `isActive` |
| `StoreTransfer` | Merkez ↔ Mağaza sevkiyat fişi | `transferNo`, `storeId`, `direction` (`HQ_TO_STORE` / `STORE_TO_HQ`), `status` |
| `StoreTransferItem` | Sevkiyattaki seri kalemleri | `transferId`, `unitId`, `fromLocationId`, `toLocationId`, `receivedAt` |
| `StoreSale` | Mağaza kasa satışı | `saleNo`, `storeId`, `unitId`, `salePrice`, `paymentMethod`, `customerName`, `soldAt` |

## 5. Yetkilendirme (RBAC)

`@techcity/shared` içinde üç yeni izin tanımlanmıştır:
- `store.read`: Fiziksel mağaza stoğu, sevkiyat ve satış geçmişini görüntüleme
- `store.manage`: Mağaza/raf tanımlama, sevkiyat başlatma/teslim alma/iptal ve mağaza içi transfer
- `store.sell`: Mağaza kasasından satış yapma

`Yönetici` tüm izinlere, `Depo Yöneticisi` `store.read` + `store.manage` izinlerine sahiptir. Ayrıca mağaza personeli için `Mağaza Sorumlusu` rolü tanımlanmıştır.

## 6. API Sözleşmesi (`/api/stores`)

| Metot & Yol | Yetki | Açıklama |
| :--- | :--- | :--- |
| `GET /stores` | `store.read` | Mağazaları depo, raf ve anlık KPI metrikleriyle listeler |
| `POST /stores` | `store.manage` | Yeni mağaza + özel depo + varsayılan Arka Depo ve Vitrin raflarını oluşturur |
| `POST /stores/:id/locations` | `store.manage` | Mağaza deposuna yeni `STORE_BACKROOM` veya `STORE_SHELF` rafı ekler |
| `GET /stores/hq-available` | `store.read` | TechCity ana depolarından sevke hazır `SELLABLE_SHELF` cihazlarını arar |
| `GET /stores/:id/inventory` | `store.read` | Mağazadaki satılabilir cihazları listeler (`locationType`, `search` filtreli) |
| `POST /stores/:id/move` | `store.manage` | Mağaza içi raf hareketi (Arka Depo ↔ Vitrin) yapar |
| `GET /stores/:id/transfers` | `store.read` | Mağaza sevkiyatlarını ve kalemlerini listeler |
| `POST /stores/:id/transfers` | `store.manage` | `HQ_TO_STORE` veya `STORE_TO_HQ` sevkiyat başlatır (`IN_TRANSIT`) |
| `POST /stores/transfers/:transferId/receive` | `store.manage` | Sevkiyattaki cihazları kısmi veya tam olarak hedef rafa kabul eder |
| `POST /stores/transfers/:transferId/cancel` | `store.manage` | Henüz teslim alınmamış sevkiyatı iptal edip cihazları eski rafına döndürür |
| `GET /stores/:id/sales` | `store.read` | Mağaza satış geçmişini listeler |
| `POST /stores/:id/sales` | `store.sell` | Mağaza içi cihazı satar (`UnitStatus.SOLD`, `MovementType.SALE_OUT`) |
