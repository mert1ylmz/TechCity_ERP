# TechCity ERP — Birleşik Kalite Kontrol, İnteraktif Şema, Onarım ve Parça Geri Kazanım Planı

**Amaç:** İki taslak plandaki en güçlü ve TechCity ERP mimarisine en uygun parçaları birleştirerek; mevcut stok/depo altyapısını bozmadan parça bazlı kalite kontrol, onarım, E4 hurda parça kurtarma ve otomatik parça eşleştirme sistemini kurmak.

---

## 1. Temel Mimari İlkeler (Birleşik Yaklaşım)
1. **Tek Stok Defteri (1. Plan):** Paralel stok defteri açılmaz; geri kazanılan ve tüketilen tüm parçalar mevcut ERP `Warehouse` / `Location` / `Unit` (veya sarf stok kartı) ve `AuditLog` altyapısı üzerinden izlenir.
2. **Modülerlik & Kontrol Yöntemi (1. & 2. Plan):** Ürün kartına `qcMethod` (`FUNCTIONAL` | `COMPONENT_BASED` | `HYBRID`) eklenir. RAM/kablo gibi ürünler yalnızca fonksiyonel/checkpoint kontrolünden geçer; modüler ürünler için parça şeması açılır.
3. **Sürümleme & İnsan Onayı (1. Plan):** Şemalar sürümlenir (`version`), eski muayene kayıtları bozulmaz. AI yalnızca taslak üretir; yetkili personel onaylamadan (`VERIFIED`) üretime alınmaz.
4. **İnteraktif Görsel Katman & Ortak Parça Havuzu (2. Plan):** Şema görseli üzerinde yazısız arka plan + tıklanabilir SVG/Canvas pinleri (`coordX`, `coordY`) kullanılır ve farklı renk/modellerin aynı parçayı paylaşabilmesi için **Uyumluluk Grubu (`PartCompatibilityGroup`)** tanımlanır.

---

## 2. Veri Modeli (Prisma Özeti)
Mevcut `Unit`, `Product`, `QcInspection`, `QcCheckpointTemplate` yapılarının üzerine eklenecek ana modeller:
- **`ProductSchema`:** `productId`, `version`, `baseImageUrl`, `sourceType` (`MANUFACTURER_DOC` | `AI_GENERATED` | `MANUAL`), `status` (`DRAFT` | `VERIFIED`), `isActive`.
- **`SchemaPart`:** `schemaId`, `parentPartId`, `partCode` (`A`, `A1`, `A2`...), `partName`, `coordX`, `coordY`, `isSalvageable`, `costWeightRatio`.
- **`PartCompatibilityGroup` & `SchemaPartCompatibility`:** Farklı ürün/renk varyantlarındaki eşdeğer parçaları (ör. *Karcher Su Kapağı*) tek grupta birleştirir.
- **`UnitPartDeficiency`:** `unitId`, `missingSchemaPartId`, `status` (`WAITING` | `RESERVED` | `FULFILLED` | `CANCELLED`) — `D3` / `E3` eksik parçalı ürünleri takip eder.
- **`SalvageRecord` / `PartTransaction`:** `E4` hurda üründen sökülen sağlam parçaların stoğa girişini ve tamirde tüketimini atomik/idempotent olarak kaydeder.

---

## 3. Operasyonel Akış (Kapalı Döngü)
1. **KK Muayene & Checkpointler:** Personel ERP seriyi okutur; kategori/marka bazlı checkbox checkpointler + modülerse interaktif parça şeması açılır.
2. **Eksik / Hasarlı Parça (`D3`, `E2`, `E3`):**
   - Şema üzerinden eksik/kırık parça (`A2`) seçilir.
   - Sarf/parça rafında uyumlu parça varsa talep edilir, ürün tamamlanır ve kalite derecesi yükseltilir.
   - Yoksa ürün `WAITING_FOR_PART` olarak bekleme rafına alınır (`UnitPartDeficiency`).
3. **E4 Hurda Parça Kurtarma (Salvage):**
   - `E4` (hurda) ürünün sağlam parçaları şema üzerinden seçilip **Sarf / Parça Stoğuna Ekle** denir.
4. **Otomatik Eşleştirme & Bildirim:**
   - Kurtarılan parça stoğa girdiği anda sistem `WAITING_FOR_PART` bekleyen ürünleri (uyumluluk grubu dahil) tarar ve KK/Tamir ekibine bildirim gönderir.

---

## 4. Uygulama Fazları
- **Faz 1 (Altyapı & Veri Modeli):** `ProductSchema`, `SchemaPart`, `PartCompatibilityGroup`, `UnitPartDeficiency` modellerinin `schema.prisma`ya eklenmesi ve CRUD API'lerinin yazılması.
- **Faz 2 (İnteraktif Şema & Eksik Parça Takibi):** `QualityControl.tsx` içinde tıklanabilir pinli şema bileşeni, `E4` parça kurtarma ve `WAITING_FOR_PART` otomatik eşleştirme bildirimi.
- **Faz 3 (Hibrit AI Şema Üretici):** Üretici dokümanı / yazısız exploded-view görsel üretimi ve otomatik pin koordinatı çıkarımı (insan onaylı `DRAFT -> VERIFIED`).

---

## 5. AI Entegrasyon Mimarisi (5 Aşamalı Asenkron Pipeline)
`erp_sarf_malzeme_mod_l_ai_entegrasyon_plan.md` doğrultusunda, AI şema üretimi HTTP isteklerini bloklamamak için **NestJS + BullMQ (Redis) + `@google/genai` + `pgvector` + WebSocket** altyapısıyla asenkron çalışır:

1. **Adım 1 — Modülerlik Filtresi (Triage Gate):** Ürün ilk kez KK'ya girdiğinde `gemini-2.5-flash` ile `is_modular` kararı verilir (`false` ise pipeline durdurulur, maliyet oluşmaz).
2. **Adım 2 — Üretici Dokümanı & Parça Ağacı:** Google Search Grounding ile üretici servis şeması taranır; `A -> A1, A2` parça ağacı katı JSON şemasıyla çıkarılır.
3. **Adım 3 — Yazısız Patlatılmış Görsel Üretimi:** Temiz şema bulunamazsa ürün görseli referans alınarak üzerinde **hiçbir yazı/rakam/ok olmayan** izometrik exploded-view illüstrasyon üretilir ve `.webp` olarak depolanır.
4. **Adım 4 — Vision Grounding (Pin Koordinatı):** Üretilen görsel + JSON parça listesi Vision modeline verilerek her parçanın `(coordX%, coordY%)` merkez koordinatı çıkarılır; bulunamayanlar *"Doğrulama Bekliyor"* rozetiyle sol alt köşeye dizilir.
5. **Adım 5 — `pgvector` ile Ortak Parça Önerisi:** `text-embedding-004` ile 768 boyutlu vektör üretilir; aynı markadaki diğer ürünlerde benzerlik `> 0.88` ise KK ekranında *"Ortak parça grubuna bağlansın mı?"* önerisi sunulur.
