# Yapılan Geliştirmeler — Kalite Kontrol, İnteraktif Parça Şeması, Sarf Stok & Dış/İç Kabul

Bu doküman, TechCity ERP üzerinde tamamlanan geliştirmelerin özetini ve ilgili dosya/endpoint referanslarını içerir.

---

## 1. Dış Kabul, Satın Alma ve İç Kabul İyileştirmeleri
- **Dış Kabul Yazıcı Doğrulaması (`PreAccept.tsx`, `directPrint.ts`):**
  - Barkod okutmaya başlamadan önce **Test Etiketi Yazdır** ve onay checkbox'ı zorunlu hale getirildi.
  - Test etiketi barkod yerine büyük puntolu **TEST ETİKETİ** (ZPL/TSPL) basacak şekilde güncellendi.
- **Satın Alma Eksik Kabul & Belge 2 Maliyet Karşılaştırması (`PurchaseBatchDetail.tsx`, `workflow.controller.ts`, `workflow.service.ts`):**
  - `POST /workflow/trips/:id/short-close-pre-accept` ve **⚠️ Eksik Kabul Et** butonu eklendi (`shortageQty` güncellenir).
  - Eksik ürün maliyeti ve Belge 2 karşılaştırma kartı eklendi.
  - `Sil` butonu yalnızca beklenenden fazla gelen (`receivedQty > expectedQty`) ürünlerde aktif olup fazla adeti 1 azaltacak şekilde güncellendi.
- **İç Kabul Kısmi Parti (Batch) Sistemi (`GoodsReceipt.tsx`, `workflow.controller.ts`, `workflow.service.ts`):**
  - `POST /workflow/trips/:id/goods-receipt/commit-batch` ve **📦 Okutulanları Batch Yap** kartı eklendi.
- **KK Bekleyen Raf Kuralı (`qc-rules.ts`):**
  - Kalite derecesi olmayan (`QC_PENDING`) ürünlerin genel/KK bekleyen raflara alınabilmesi, ancak belirli bir kalite derecesine ayrılmış raflara (`A01`, `B01` vb.) alınmasının engellenmesi sağlandı.

---

## 2. KK Personel Takip, Teslim Alma ve Gün Sonu Depoya İade
- **KK Personel Takip Sayfası (`QcStaffTracking.tsx`, `/kk-personel-takip`):**
  - `GET /qc/staff-holdings` ile KK personellerinin elindeki ürünler ve aşamaları canlı izlenebilir hale getirildi.
- **Okutarak Otomatik Teslim Alma & Personel Kısıtı (`QualityControl.tsx`, `qc.service.ts`):**
  - Fişteki tüm ürünlerin ERP serileri okutulduğu anda otomatik teslim alma tetiklenir; ürün yalnızca teslim edildiği personel tarafından KK sürecinden geçirilebilir.
- **Gün Sonu Depoya İade (`QualityControl.tsx`, `qc.controller.ts`, `qc.service.ts`):**
  - `GET /qc/returns`, `POST /qc/returns`, `POST /qc/returns/:id/accept` ile KK personelinin iade fişi açması ve Depo Yöneticisinin okutarak ürünleri eski raflarına geri alması sağlandı.

---

## 3. Dinamik KK Checkpointleri & Güncellenmiş Kalite Dereceleri
- **Kategori & Marka Bazlı Checkpoint Sistemi (`schema.prisma`, `qc.controller.ts`, `qc.service.ts`, `QualityControl.tsx`):**
  - `QcCheckpointTemplate` ve `QcInspectionCheckpoint` modelleri eklendi.
  - **7. ✅ Kontrol Listeleri** sekmesinde kategori/marka adlarıyla listeleme, ekleme, düzenleme ve silme; muayene ekranında ise varsayılan olarak seçili checkboxlar eklendi.
- **Güncellenmiş Kalite Dereceleri (`schema.prisma`, `qc-rules.ts`, `types.ts`, `QualityControl.tsx`):**
  - `A, B, C, D, D1, D2, D3, D4, D5, E, E1, E2, E3, E4, E5, E6` dereceleri ve Türkçe açıklamaları tanımlandı.

---

## 4. İnteraktif Parça Şeması, Sarf Stok & E4 Parça Geri Kazanımı (Faz 1 & 2)
- **Veritabanı Modelleri (`schema.prisma`):** `ProductSchema`, `SchemaPart`, `PartCompatibilityGroup`, `SchemaPartCompatibility`, `SparePartInventory`, `UnitPartDeficiency`, `SparePartTransaction`.
- **Backend API (`qc.controller.ts`, `qc.service.ts`):**
  - Şema & pin yönetimi (`GET /qc/schemas/product/:productId`, `POST /qc/schemas`, `POST /qc/schemas/:schemaId/verify`, `POST /qc/schemas/:schemaId/parts`, `PATCH/DELETE /qc/schema-parts/:partId`).
  - `POST /qc/salvage`: E4 hurda üründen parça kurtarıp sarf stoğuna ekler ve `WAITING` eksik parça kayıtlarıyla otomatik eşleştirir.
- **Faz 3 (AI Pipeline & Benzer Parça Önerisi):**
  - `POST /qc/schemas/generate-ai`: Google Search Grounding (`gemini-2.5-flash`) ile parça ağacı çıkarımı, `imagen-3.0-generate-002` ile yazısız exploded-view görsel üretimi (`/api/uploads/schemas/` üzerinden sunulan yerel depolama) ve Vision Grounding ile kesin `(coordX, coordY)` pin koordinat tespiti.
- **Üretim Sağlamlığı & Testler (`qc.service.ts`, `ProductDetail.tsx`, `qc-rules.spec.ts`):**
  - `salvagePartsFromUnit` (aynı `unitId` + `schemaPartId` için çift kurtarma engeli) ve `generateAiProductSchema` için eşzamanlılık/idempotency koruması eklendi.
  - `ProductDetail.tsx` ürün kartına `InteractivePartSchema` entegre edildi.
  - `qc-rules.spec.ts` içine `QC_PENDING` raf kısıtı ve yeni `D4`/`E6` kalite dereceleri için birim testleri eklendi.
  - `POST /qc/deficiencies`, `POST /qc/deficiencies/:id/fulfill`, `GET /qc/spare-parts` (stoklar, ERP serili bekleyenler, çapraz uyumlu muadil stok dahil tamamlama ve son 30 hareket geçmişi).
  - `GET /qc/compatibility-groups`, `POST /qc/compatibility-groups`, `POST /qc/compatibility-groups/:groupId/link-part` (ortak parça uyumluluk grupları).
  - `PATCH /qc/spare-parts/:stockId/cost`: Kurtarılan sarf parçaların birim maliyetini (`averageUnitValue`) güncelleme.
- **Frontend (`InteractivePartSchema.tsx`, `QualityControl.tsx`):**
  - Muayene ekranında manuel görsel URL alanı kaldırıldı; şema yoksa AI otomatik olarak şemayı oluşturup ürün kartına bağlar. Yöneticiler **🔄 Yeni Sürüm Üret** ile yeni taslak sürüm (`v2`, `v3`...) oluşturabilir ve **📍 Konumu Taşı** ile pin koordinatlarını görsel üzerinde yeniden konumlandırabilir.
  - Tıklanabilir pinli görsel şema, pin ekleme/silme, parçayı ortak uyumluluk grubuna bağlama (`🔗 Bağla`), eksik parça bildirme (`D3`/`E3`) ve `E4` parça kurtarma butonları.
  - **8. ♻️ Sarf Parça & Eksik Bekleyenler** sekmesi ile sarf parça stoğu (birim değerleme dahil), parça bekleyen ürünlerin tek tıkla tamamlanması (`Tamamla / Kullan`), **📋 Sarf Parça Hareket Geçmişi** ve **🔗 Ortak Parça Uyumluluk Grupları** (bağlı parça listesiyle) yönetimi.
