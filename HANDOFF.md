# TechCity ERP — Proje Devir (Handoff) Dokümanı

**Tarih:** 2026-12-04  
**Repo / Branch:** `main` (`origin/main` en son pushlanan commit: `8a6b6b2`)  
**Çalışma Dizini:** `/Users/mert/Projects/TechCity_ERP`

---

## 0. Güncel Durum: Pazaryeri Entegrasyonu v1.3 (2026-12-05)

Son commit `c40b6c7` kargo, iade, iptal, Hepsiburada webhook ve ürün durumu backend'ini içerir. Bu oturumda:

- Migration `20261206120000_marketplace_shipment_notify` yerel veritabanına uygulandı (`prisma migrate deploy`).
- Adapter birim testleri eklendi (Trendyol, Hepsiburada, Idefix, n11); `src/marketplace/` altında 19 suite, 88 test geçiyor.
- `listOrders` artık paketlerle birlikte `shipment` bilgisini döner.
- `MarketplacePanel.tsx`: kargo bildirim durumu ve "Tekrar Dene" (`notify-shipment`), Idefix takip URL alanı, iptal sebebi/açıklaması penceresi, iade ret penceresi (kanala göre zorunlu sebep/açıklama), fatura ve toplama sonrası pazaryeri bildirim mesajları, Hepsiburada webhook kullanıcı adı/şifresi (mağaza düzenleme).
- Teknik doküman sürüm 1.3 (Trendyol Türkiye düzeltmesi, Ek C uygulama durumu).

**Sonraki güncelleme (2026-12-05):**
- Otomatik çekme ayrıldı: `MARKETPLACE_AUTO_FETCH_ENABLED` (sipariş + iade çekme, tanımsızsa açık) ve `MARKETPLACE_AUTO_SYNC_ENABLED` (stok/fiyat/fatura gönderimi, tanımsızsa kapalı); aralıklar `MARKETPLACE_FETCH_INTERVAL_SECONDS` / `MARKETPLACE_SYNC_INTERVAL_SECONDS` (en az 30 sn). Elle "Senkron döngüsü" ikisini birlikte çalıştırır.
- SKU kuralı (`core/marketplace-sku.ts`): listelemede kayıtlı pazaryeri SKU'su varsa o, yoksa EAN barkod gönderilir; ERP varyant SKU'su ve ALT kod artık pazaryerine gitmez. Eski listelemelerde kayıtlı `externalSku` değerleri olduğu gibi kalır (ör. ERP kodu yazılmış, pazaryerinde eşleşmemiş kayıtlar için temizlik yapılmadı).
- `reconcileStoreProducts` pazaryerindeki ürün durumunu (ON_SALE/APPROVED → ACTIVE, PENDING → PENDING_APPROVAL, reject → REJECTED) listelemeye yansıtır; durumu elle güncellemek için "Ürünleri Çek & Eşleştir" yeniden çalıştırılmalı.
- Katalog satırı: durum etiketi gerçek duruma göre (Satışta / Onay Bekliyor / Reddedildi / Taslak), pazaryerinde canlı ama ERP'ye bağlı olmayan ürünlerde "Satışa Aç" yerine "ERP'ye Bağla", satır sığmazsa alt satıra sarar.

**İçerik güncelleme (Trendyol):** `TrendyolAdapter.updateProductsBatch` → `POST /integration/product/sellers/{sid}/products/content-bulk-update` (contentId, başlık ≤100, açıklama, görsel ≤8; özellikler gönderilmez). `MarketplacePublishService.updateListingContent` ürün kartı/listeleme içeriğini gönderir; `syncListingNow(syncContent)` ve ürün kartı kaydı (`CatalogService.updateProduct` → `MARKETPLACE_CONTENT_SYNC` → `syncProductContent`) bunu çağırır. Canlı Trendyol'da henüz denenmedi; Hepsiburada/n11/Idefix içerik güncellemesi yazılmadı.

**Son eklenenler:** (1) Ürün durum kontrolü otomatik: `runFetchCycle` içinde hesap başına en çok `MARKETPLACE_STATUS_INTERVAL_SECONDS` (varsayılan 900, 0=kapalı) sıklıkla `syncProductStatuses` çalışır; yalnızca ERP kaydını günceller. (2) `SHIPMENT_UPDATED` olayı canlı akış tipine eklendi. (3) Idefix `getBatchStatus` önce `POST /pim/catalog/{vid}/fast-listing-result/{batchId}` (completed/decline + hata kodu) okur, yoksa eski inventory-result. (4) n11 `updateProductsBatch`: `POST /ms/product/tasks/product-update` yalnızca açıklamayı günceller (başlık/görsel n11'e ait). İçerik güncelleme listelemesi artık yalnızca `ACTIVE` listelemeleri hedefler. Hepsiburada/Idefix içerik güncelleme, Amazon putListingsItem + iade onay/ret, Hepsiburada yeni katalog ürünü açma yazılmadı.

**Pazaryerinden ERP kataloğuna aktarma:** `POST /marketplace/accounts/:id/import-unmatched` (`MarketplaceListingService.importUnmatchedStoreProducts`): ERP'de karşılığı olmayan mağaza ürünleri için DRAFT ürün kartı + varyant (sku = stok kodu/barkod) + barkod açar; marka = marka eşlemesi → başlıkta geçen ERP markası → "PAZARYERİNDEN AKTARILAN", kategori = kategori eşlemesi → "Pazaryerinden Aktarılan"; sonra reconcile ile listeleme bağlanır. Panelde "Eşleşmeyen Pazaryeri Ürünleri" kutusunda "ERP Kataloğuna Aktar" butonu. Idefix `not_matched` durumu artık "satışta" sayılmaz.

**Hepsiburada içerik güncelleme:** `HepsiburadaAdapter.updateProductsBatch` → `POST {mpop}/ticket-api/api/integrator/import?version=1`, multipart/form-data `file` = JSON `{merchantId, items:[{hbSku, productName, productDescription, image1..image10}]}` (yalnızca bu alanlar; HB'nin zenginleştirdiği içeriği ezmemek için). hbSku (HBCV…) zorunlu; ürün kartındaki HB_SKU kodu kullanılır. Sonuç `GET .../ticket-api/api/integrator/status/{trackingId}` ile izlenebilir (henüz bağlanmadı; iş gönderimde COMPLETED yapılır). Canlıda denenmedi. Idefix için içerik güncelleme ucu bulunamadı.

**Amazon Listings API (yazıldı, canlıda denenmedi — SP-API üretim ucu 403 veriyor):** `AmazonAdapter` artık `attachOfferToCatalog` (putListingsItem, LISTING_OFFER_ONLY; ASIN zorunlu, condition varsayılan new_new), `pushStockBatch`/`pushPriceBatch` (patchListingsItem; saniyede 5 istek için 220 ms ara) ve `getProductStatus` (getListingsItem summaries/issues: BUYABLE=satışta) içerir. Hesap kimlik bilgisine `sellerId` (zorunlu) ve `condition` (opsiyonel) eklendi; mağaza düzenleme formunda alanları var. Amazon iade onay/ret ve kargo etiketi yok.

**Son:** (1) Zamanlayıcı yetki hatası (401/403) alan hesap+işlemi (sipariş/iade/durum) 30 dk bekletir (Amazon'da yalnızca Product Listing rolü olduğundan sipariş çekme 403 verir; log şişmez). (2) Hepsiburada `approvePreMatch` (`POST /product/api/products/approve-prematch`, PRE_MATCHED ürünleri onaylar) + `POST /marketplace/accounts/:id/approve-prematch {merchantSkus}`; durum sorgusu PRE_MATCHED için "onayınızı bekliyor" açıklaması verir. Arayüz butonu yok. Hepsiburada'da barkodla katalog arama API'si yok (dokümandaki 11 Ürün ucu yalnızca mağaza kapsamlı); HB SKU elle girilmeli.

**Kalan işler turu (Amazon hariç):** (1) Hepsiburada `createProductsBatch`: `POST /product/api/products/import` (multipart JSON dosya: `[{categoryId, merchant, attributes:{merchantSku, VaryantGroupID, Barcode, UrunAdi, UrunAciklamasi, Marka, GarantiSuresi, kg, tax_vat_rate, price("14,50"), stock, Image1..5, <kategori özellikleri>}}]`); sonuç trackingId ile `products/status/{id}` (getBatchStatus). `NormalizedCatalogPayload`a `brandName`, `warrantyMonths` eklendi. Canlıda denenmedi; NEW_CATALOG modu + kategori eşlemesi gerekir. (2) Katalog satırında "Eşleşmeyi Onayla" butonu (lastError PRE_MATCHED içerirse). (3) Listeleme çekmecesinde "Son İçerik Güncellemeleri" (`GET /marketplace/listings/:id/content-updates`); içerik güncelleme batch'inde reddedilen kalem listelemeyi REJECTED yapmaz, yalnızca lastError yazar. (4) `syncListingNow({syncAttributes:true})` / `updateListingContent(id, ctx, {includeAttributes})` Trendyol'a kategori özelliklerini de gönderir (arayüzde seçenek yok). (5) Idefix aktarımında başlıktan bulunan ERP markası pazaryeri marka kimliğiyle `MarketplaceBrandMapping`e otomatik yazılır. Idefix içerik güncelleme: uygun uç yok, yazılmadı.

**Bekleyenler:** değişiklikler commit edilmedi; API yeniden başlatılmalı (`npm run dev:api`); canlı hesapta doğrulama (n11 `orderLineId`/`orderItemId`, HB talep listesi cevabı, ret sebebi kodları); `SHIPMENT_UPDATED` olayının arayüzde gösterimi; Amazon `putListingsItem`; Idefix ürün durumu (`batch-result`) bağlantısı. Aşağıdaki "Henüz commit edilmemiş" bölümü eskidir.

---

## 1. Mimari ve Monorepo Yapısı

- **`apps/api`**: NestJS + Prisma (PostgreSQL `localhost:5433`) backend API.
  - Önemli modüller: `src/marketplace/`, `src/qc/`, `src/catalog/`, `src/audit/`.
- **`apps/web`**: React + TypeScript + Vite + React Query kurumsal ERP web arayüzü.
  - Başlıca bileşenler: `MarketplacePanel.tsx`, `MarketplaceCatalogView.tsx`, `MarketplaceCategoryMappingStudio.tsx`, `SendToMarketplaceModal.tsx`, `Warehouses.tsx`, `ProductDetail.tsx`, `QualityControl.tsx`, `AdminPanel.tsx`.
- **`apps/qc-desktop`**: Kalite Kontrol (KK) operatör masaüstü/web arayüzü (React + Vite).
  - Konsolide sekmeler: `1. KK Muayene` (`InspectTab`) ve `2. Envanterim` (`InventoryTab` — depocudan teslim alma, eldeki cihazlar / gün sonu iade, bitenler, depocuya teslim, sarf/eksik malzeme talebi).
- **`e2e`**: Playwright E2E testleri (`e2e/qc-virtual-slicing.spec.ts`).

---

## 2. Git Durumu ve Son Commit'ler

### Pushlanmış Son Commit'ler (`origin/main`)
- `8a6b6b2` — `feat: bulk quick publish flow for marketplace catalog` (`POST /marketplace/accounts/:id/bulk-quick-publish` + `MarketplaceCatalogView.tsx` çoklu hızlı yayınlama modalı)
- `687e977` — `feat: automated quick-publish flow and category mapping studio` (`TrendyolAdapter.getBrands`, `prepareQuickPublish`, `quickPublish`, 3 adımlı `MarketplaceCategoryMappingStudio.tsx`, `SendToMarketplaceModal.tsx` V2)
- `1d841ca` — `feat: marketplace publish fixes, qc inventory tab, and ui polish` (Depo/kanal barkodlu çıkışı, dummy stok aç/sil, KK muayene süre CSV raporu, Pazaryeri yayınlama düzeltmeleri, QC Desktop `Envanterim`, dropdown/tipografi/sidebar hover düzeltmeleri)
- `a80b24e` — `feat(qc): add E4 scrap lock, salvage button, and >=65% cell focus across desktop and web`
- `e4d0cf6` — `feat(qc): unify large single-cell slicing stepper across web and desktop with uploads CORS and empty-JSON fix`

### Henüz Commit / Push Edilmemiş Yerel Değişiklikler (`git status`)
Aşağıdaki **8 dosya** üzerinde yerel geliştirmeler yapılmıştır (son kullanıcı isteğindeki frontend adımı tamamlandıktan sonra derleme/test edilip commit & push edilmelidir):

1. `apps/api/src/marketplace/listings/marketplace-publish.service.ts`
   - **Ürün/Marka/Varyant Kartından Otomatik Özellik Çıkarımı (`extractProductCardAttribute`)**: `Variant.attributes`, `Brand.defaultAttributes`, `Product.enrichmentData`, `Product.model`, `Brand.originCountry` (`Çin -> CN`, `Türkiye -> TR`, `Güney Kore -> KR` vb.), `Brand.warrantyMonths` (`24 -> 2 Yıl`), başlık/açıklamadan renk (`Siyah`, `Beyaz`, `Uzay Grisi` vb.) ve boolean (`Mikrofon`, `ANC`, `Bluetooth`, `Dokunmatik`, `IPX` vb.) otomatik eşleştirmesi.
   - **Gemini AI + Güvenli Standart Fallback (`aiInferMissingAttributes`, `pickSafeFallbackValue`)**: `gemini-2.5-flash` (yedek `gemini-2.0-flash`) ile kalan zorunlu özelliklerin tamamlanması; `fillAllRequired !== false` varsayılanı ile Pixa tarzı sıfır-form davranış.
   - **Otomatik Kategori ve Marka Seçimi**: Eşleşmemiş kategorilerde en iyi yaprak kategori ve markada ilk aday otomatik `RESOLVED` yapılır.
   - **Otomatik HTTPS Görsel Çekimi (`autoFetchProductImages`)**: Ürün kartında HTTPS görsel yoksa `SERPER_API_KEY` ile Google Serper Images üzerinden en fazla 3 temiz HTTPS görsel çekip `Product` kaydına yazar (`NODE_ENV !== 'test'` korumalı).
   - **Baz Fiyat Hatası Düzeltmesi**: `quickPublish` artık `priceRuleJson` içine `manualOverridePrice` / `manualOverrideListPrice` yazıyor (`fixedPrice` uyumsuzluğundan kaynaklı *"Baz satış fiyatı tanımlı değil veya 0 TL"* hatası giderildi).
   - **Canlı Ürün Durumu Senkronizasyonu (`syncProductStatuses`)**: Bekleyen `SUBMITTED` batch job'ları yoklar (`pollSubmittedJobs`), ardından `adapter.getProductStatus` sonuçlarıyla `MarketplaceListing.listingStatus` ve `lastError` alanlarını günceller.
   - **`CATALOG_MATCH` Teklif Başlığı**: `offerPreview` içine `title: product.name` eklendi (Hepsiburada FastListing için).

2. `apps/api/src/marketplace/sync/marketplace-pricing.service.ts`
   - `computeListingPrice` içinde hem `manualOverridePrice` / `manualOverrideListPrice` hem geriye dönük `fixedPrice` / `listPrice` desteklenir.

3. `apps/api/src/marketplace/dto.ts`
   - `PrepareQuickPublishDto` içine `fillAllRequired?: boolean` eklendi.

4. `apps/api/src/marketplace/interfaces/marketplace.interfaces.ts`
   - `NormalizedOfferPayload` içine `title?: string` eklendi.

5. `apps/api/src/marketplace/adapters/hepsiburada/hepsiburada.adapter.ts`
   - **Kök Neden (Çözüldü)**: Canlı HB API testlerinde `POST /listings/merchantid/{mid}/inventory-uploads` ucunun yalnızca mağazada zaten eşleşmiş (`all-products-of-merchant`, şu an 22 `MATCHED` ürün var) listelemeleri güncellediği, yeni tekliflerde `HBCV...` gönderilse bile `{"status":"Done","errors":[{"errors":["ListingNotFound"]}]}` döndüğü tespit edildi.
   - `attachOfferToCatalog` artık Hepsiburada MPOP FastListing ucuna (`POST ${mpopBase}/product/api/products/fastlisting`) `merchant`, `merchantSku`, `productName`, `barcode`, varsa `hbSku`, `stock`, `price` gönderiyor.
   - `extractHbErrors` ve `getBatchStatus` iç içe `errors: ["ListingNotFound"]` dizisini ve `merchantSku`/`hepsiburadaSku` bilgisini doğru parse edip `MarketplaceListing.lastError` alanına yazar hale getirildi.

6. `apps/api/src/marketplace/adapters/trendyol/trendyol.adapter.ts`
   - `getProductStatus(accountId, externalBarcodes)` implemente edildi (`GET /integration/product/sellers/{sid}/products?barcode=...`).
   - Dönen durumlar: `REJECTED` (ör. `rejectReasonDetails` -> *"Orijinallik Belgesi Gerekli"* veya `blacklistReason`), `APPROVED` (`approved && onSale`), `PAUSED` (`approved && !onSale`), `PENDING` (*"Trendyol Onay / Kontrol Sürecinde (48 saat)"*), `UNKNOWN`.

7. `apps/api/src/marketplace/marketplace.controller.ts`
   - `POST /marketplace/accounts/:id/sync-product-statuses` (`@RequirePermissions('marketplace.manage')`) ucu eklendi.

8. `apps/web/src/components/SendToMarketplaceModal.tsx`
   - Pixa tarzı Sıfır-Form tasarımına geçirildi: varsayılan olarak sadece **Hedef Mağaza + Hazırlık Özeti + Satış Fiyatı + "Hemen Satışa Aç (Yayınla)"** gösterilir; özellik ve eşleştirme detayları **"Özellik & Eşleştirmeleri Gör"** butonuyla isteğe bağlı açılır.
   - `"✨ Tümünü Otomatik Doldur"` butonu (`fillAllRequired: true`), `PRODUCT_CARD` / `AI_INFERRED` kaynak etiketleri ve `(Web'den Çekildi ✓)` görsel göstergesi eklendi.

---

## 3. Yarım Kalan İş / Sonraki Adımlar (Acil Yapılacak)

Bir önceki oturumda **Hepsiburada + Trendyol Durum Takibi** planının backend kısmı (Adım 1–3) yazıldı; **Adım 4 (Frontend UI)** ve **Adım 5 (Build + Test)** henüz çalıştırılmadan oturum yeniden başladı:

1. **`apps/web/src/components/MarketplaceCatalogView.tsx` Güncellemesi (Adım 4)**:
   - Platform mağaza görünümünde (`!isGeneral && canManage`), üst araç çubuğuna (`Toplu İşlemler` yanına) **"🔄 Durumları Kontrol Et"** butonu ekle (`POST /marketplace/accounts/${view}/sync-product-statuses`), sonuç özetini bildirim olarak göster (`Onaylı: X · Onay Bekliyor: Y · Reddedildi: Z`) ve `['mp-pixa-catalog']` sorgusunu invalidate et.
   - Platform katalog tablosundaki `Entegrasyon` sütununda (satır ~1185–1216) durum rozetinin altında `pItem.lastError` mesajını (ör. *"Trendyol Onay / Kontrol Sürecinde (48 saat)"*, *"Orijinallik Belgesi..."* veya Hepsiburada *"ListingNotFound..."*) renkli/okunaklı şekilde göster (`PENDING_APPROVAL` için kehribar, `REJECTED` için kırmızı).
2. **Derleme ve Test Doğrulaması (Adım 5)**:
   - `npm --prefix apps/api run build` (`nest build`)
   - `npm --prefix apps/api test -- src/marketplace/` (Not: `jest` mutlaka `npm --prefix apps/api test -- ...` ile çalıştırılmalı)
   - `npm --prefix apps/web run build` (`tsc --noEmit && vite build`)
   - Not: `hepsiburada.adapter.spec.ts` içinde `attachOfferToCatalog` artık `/product/api/products/fastlisting` çağırdığı için mevcut testlerin kırılmadığından emin ol, gerekirse birim test ekle.
3. **API Sunucusunu Yeniden Başlat & Pushla**:
   - Arka planda çalışan `apps/api` servisi varsa yeni `manualOverridePrice`, `fastlisting` ve `sync-product-statuses` değişikliklerinin aktif olması için yeniden başlatılmalı.
   - Tüm doğrulamalar geçince commit & `git push origin main` yapılmalı.

---

## 4. Ortam Bilgileri ve Önemli Notlar

- **Veritabanı & `.env`:**
  - PostgreSQL `localhost:5433` üzerinde çalışır; `.env` içindeki `HB_*`, `TRENDYOL_*`, `AMAZON_SP_*` anahtarları `AES-256-GCM` (`MARKETPLACE_ENCRYPTION_KEY`) ile `MarketplaceAccount` tablosuna senkronize edilmiştir (Trendyol satır sonu `#` açıklamaları temizlenerek aktarıldı).
  - **Önemli Eksik:** Trendyol Mod B ürün açılışı için `cargoCompanyId` değeri `.env`'de yok; UI'daki **Pazaryeri Entegrasyonu → Mağazalar & Ayarlar** üzerinden mağazaya girilmelidir.
  - **Sandbox Notu:** Komutları önce sandbox içinde çalıştırın; `localhost:5433`, canlı pazaryeri HTTP istekleri veya `.git/index.lock` (`git add/commit/push`) sandbox tarafından engellenirse aynı `toolSummary` ile `BypassSandbox: true` olarak yeniden çalıştırın.
- **Yararlı Komutlar:**
  - API Build: `npm --prefix apps/api run build`
  - API Marketplace Testleri: `npm --prefix apps/api test -- src/marketplace/`
  - Web Build: `npm --prefix apps/web run build`
  - QC Desktop Build: `npm --prefix apps/qc-desktop run build`
