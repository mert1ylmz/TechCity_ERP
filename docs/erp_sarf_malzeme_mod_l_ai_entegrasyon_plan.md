# ERP Sarf Malzeme Modülü: AI Entegrasyon Mimarisi ve Uygulama Planı

Bu doküman; ERP sistemine kalite kontrol (KK) aşamasında giren ürünler için **otomatik patlatılmış parça şeması (exploded view) üretimi**, **interaktif koordinat çıkarımı** ve **vektör tabanlı ortak parça eşleştirmesi** süreçlerinin **NestJS + TypeScript + PostgreSQL 16 (`pgvector`)** yığını üzerinde nasıl entegre edileceğini detaylandırır.

---

## 1. Temel Mimari Yaklaşım: "Görsel + Veri Ayrımı"

AI görsel üretim modellerine doğrudan metin (`A1 - Su Haznesi`, `B2 - Mafsal` vb.) çizdirmek; Türkçe karakter bozulmalarına, okunaksız etiketlere ve sonradan düzenlenemeyen statik resimlere yol açar. Bu nedenle sistem **5 Aşamalı Asenkron AI Pipeline** üzerine kurulur:

1. **Aşama 1 - Akıllı Filtreleme (Triage):** Ürünün modüler olup olmadığının (şema gerekip gerekmediğinin) belirlenmesi.
2. **Aşama 2 - Bilgi ve Hiyerarşi Çıkarımı:** Üretici dokümanlarının taranması veya ürün bilgilerinden `A -> A1, A2` parça ağacının JSON olarak üretilmesi.
3. **Aşama 3 - Yazısız Görsel Üretimi (Clean Exploded View):** Referans ürün fotoğrafından, üzerinde hiçbir yazı/rakam bulunmayan izometrik patlatılmış görselin üretilmesi.
4. **Aşama 4 - Vision Grounding (Koordinat Tespiti):** Üretilen yazısız görsel üzerindeki parçaların merkez noktalarının `(x%, y%)` yüzdelik koordinatlarının çıkarılması.
5. **Aşama 5 - Vektör İndeksleme (`pgvector`):** Parçaların anlamsal vektörlerinin çıkarılarak diğer modellerdeki uyumlu parçalarla eşleştirilmesi.

---

## 2. Teknoloji Yığını ve Paket Gereksinimleri

Tüm AI süreçlerinin tek bir SDK ve faturalandırma üzerinden yönetilebilmesi için **Google Gemini API (`@google/genai`)** ekosistemi temel alınmıştır:

* **Backend Framework:** NestJS (TypeScript)
* **Asenkron Kuyruk Yönetimi:** `@nestjs/bullmq` + `bullmq` + Redis (Görsel üretim ve analiz işlemleri 10-25 sn sürebileceği için HTTP isteklerini bloklamamak adına zorunludur)
* **AI SDK:** `@google/genai`
  * *Metin, JSON Çıkarımı, Search Grounding & Vision Koordinat:* `gemini-2.5-flash` (Hız/maliyet dengesi) ve `gemini-2.5-pro` (Karmaşık PDF/şema analizleri için)
  * *Görsel Üretim (Image-to-Image):* `imagen-3.0-generate-002` veya Gemini Multimodal Image Generation
  * *Vektör Embedding:* `text-embedding-004` (768 boyutlu vektör)
* **Veritabanı Eklentisi:** PostgreSQL 16 üzerinde `pgvector` eklentisi (`CREATE EXTENSION IF NOT EXISTS vector;`)
* **Dosya Depolama:** AWS S3 / MinIO / Cloudflare R2 (Üretilen temiz şema görsellerinin saklanması için)
* **Gerçek Zamanlı Bildirim:** `@nestjs/websockets` (Socket.io) — Şema arka planda hazır olduğunda KK ekranını anında güncellemek için.

---

## 3. Adım Adım AI Pipeline Akışı ve Veri Sözleşmeleri

### Adım 1: Modülerlik Kontrolü (Triage Gate)
Kalite kontrol ekranında bir ürün okutulduğunda, ürün kartında henüz `is_modular` kararı verilmemişse hızlı bir LLM çağrısı yapılır.

* **Girdi:** Ürün Adı, Kategori, Marka, Teknik Açıklama.
* **Structured Output (JSON Schema):**
  ```json
  {
    "is_modular": true,
    "confidence_score": 0.96,
    "reasoning": "Ürün birden fazla mekanik ve çıkarılabilir yedek parçaya (su haznesi, başlık, boru) sahiptir."
  }
  ```
* `is_modular: false` dönerse (ör. RAM, kablo, adaptör) pipeline durdurulur ve veritabanına işlenir; bir daha bu ürün için AI maliyeti oluşmaz.

### Adım 2: Üretici Dokümanı Arama & Parça Ağacı Üretimi
Ürünün gerçek servis şemasını yakalamak için **Google Search Grounding** aktif edilmiş Gemini modeli kullanılır.

* **Sorgu Stratejisi:** `"{Marka} {Model} exploded view spare parts diagram service manual"`
* **Çıktı (Katı JSON Şeması):**
  Model, bulduğu dokümanlardan veya ürün bilgisinden E4 hurdadan kurtarılabilecek parçaları hiyerarşik olarak çıkarır:
  ```json
  {
    "source_found": true,
    "reference_doc_url": "https://...",
    "groups": [
      {
        "group_code": "A",
        "group_name": "Ana Gövde",
        "parts": [
          { "part_code": "A1", "part_name": "Üst Gövde Kapağı", "is_salvageable": true, "estimated_cost_weight": 0.25 },
          { "part_code": "A2", "part_name": "Su Doldurma Kapağı", "is_salvageable": true, "estimated_cost_weight": 0.05 }
        ]
      }
    ]
  }
  ```

### Adım 3: Yazısız Patlatılmış Görsel Üretimi (Image-to-Image)
Eğer üreticiden doğrudan kullanılabilir temiz bir diyagram bulunamadıysa, ERP'deki mevcut ürün kataloğu görseli referans alınarak patlatılmış teknik illüstrasyon üretilir.

* **Prompt Mühendisliği Kuralları:**
  > *"Create a clean, isometric exploded-view technical illustration of the product shown in the reference image. Separate all main components and detachable spare parts floating neatly in alignment on a solid light-gray (#F4F5F7) studio background. CRITICAL RULE: Do NOT include any text, letters, numbers, labels, arrows, dashed lines, or watermarks anywhere in the image. Purely visual components only."*
* **Görsel İşleme:** Üretilen görsel `sharp` kütüphanesi ile optimize edilip `.webp` formatında S3/MinIO'ya yüklenir (`base_image_url`).

### Adım 4: Vision Grounding ile Pin Koordinat Tespiti
Üretilen temiz görsel ile Adım 2'deki JSON parça listesi tekrar Vision modeline verilir. Modelden görsel üzerindeki her bir parçanın tam merkez noktasını `(0-100)` skalasında döndürmesi istenir.

* **Prompt Talimatı:**
  > *"Analyze the provided exploded-view image and match each part from the JSON list to its exact visual component. Return the center coordinates (x, y) as percentages from 0.0 to 100.0 relative to the top-left corner of the image."*
* **Dönen Veri:**
  ```json
  {
    "coordinates": [
      { "part_code": "A1", "coord_x": 48.5, "coord_y": 32.0, "found_in_image": true },
      { "part_code": "A2", "coord_x": 62.1, "coord_y": 14.8, "found_in_image": true }
    ]
  }
  ```
* `found_in_image: false` olan parçalar varsa sistem bunları görselin sol alt köşesine varsayılan koordinatla dizer ve KK ekranında *"Doğrulama Bekliyor"* rozetiyle işaretler.

### Adım 5: `pgvector` ile Ortak Parça (Çapraz Uyumluluk) Önerisi
Yeni şema kaydedildiği anda her bir alt parça için embedding oluşturulur:
* **Embedding Metni:** `"{Marka} | {Ürün Serisi} | {Parça Adı} | {Fiziksel Özellikler}"`
* **PostgreSQL Sorgusu:**
  ```sql
  -- Yeni eklenen parçaya en çok benzeyen diğer ürün parçalarını bul (Eşik değer > 0.88)
  SELECT 
      sp.id AS candidate_part_id,
      p.name AS product_name,
      sp.part_code,
      sp.part_name,
      1 - (sp.embedding <=> $1::vector) AS similarity
  FROM schema_parts sp
  JOIN product_schemas ps ON sp.schema_id = ps.id
  JOIN products p ON ps.product_id = p.id
  WHERE p.brand_id = $2 
    AND ps.product_id != $3
    AND 1 - (sp.embedding <=> $1::vector) > 0.88
  ORDER BY similarity DESC
  LIMIT 5;
  ```
* Sistem, yüksek benzerlik skoru (`> 0.88`) yakaladığında KK ekranında *"Bu parça [Siyah Kahve Makinesi - A2] ile aynı olabilir. Ortak parça grubuna bağlansın mı?"* önerisini sunar.

---

## 4. NestJS Modül ve Klasör Mimarisi

```text
src/
└── modules/
    └── ai-schema/
        ├── ai-schema.module.ts
        ├── ai-schema.controller.ts       # Manuel yeniden tetikleme ve pin düzeltme endpoint'leri
        ├── processors/
        │   └── schema-generation.processor.ts  # BullMQ Worker (5 adımlı pipeline yöneticisi)
        ├── services/
        │   ├── gemini-client.service.ts        # @google/genai wrapper ve retry mekanizması
        │   ├── triage.service.ts               # Adım 1: Modülerlik analizi
        │   ├── parts-extractor.service.ts      # Adım 2: Search Grounding + JSON parça ağacı
        │   ├── exploded-image.service.ts       # Adım 3: Image-to-Image + S3 yükleme
        │   ├── vision-grounding.service.ts     # Adım 4: Koordinat tespiti
        │   └── part-similarity.service.ts      # Adım 5: pgvector embedding ve eşleştirme
        └── dto/
            └── schema-pipeline.dto.ts
```

---

## 5. Hata Yönetimi, Maliyet Kontrolü ve Güvenlik Önlemleri

| Risk / Senaryo | Çözüm Stratejisi |
| :--- | :--- |
| **Aynı Ürün İçin Çift İstek (Race Condition)** | Kalite kontrolde aynı anda 5 adet aynı model ürün okutulursa BullMQ'da `jobId: "schema-gen-${productId}"` parametresi kullanılarak mükerrer AI çağrısı engellenir. |
| **AI Görsel Üretim Servisi Zaman Aşımı** | Exponential backoff ile 3 deneme yapılır. Başarısız olursa sistem kilitlenmez; `status = 'MANUAL_REQUIRED'` olarak işaretlenir ve personel standart ürün fotoğrafı üzerine manuel pin atarak devam edebilir. |
| **Yanlış Koordinat Yerleşimi** | Her AI çıktısı ilk aşamada `DRAFT` statüsünde oluşur. KK personeli pinleri sürükleyip **"Şemayı Onayla"** butonuna bastığında `VERIFIED` olur ve bir daha AI yeniden çalıştırılmaz. |
| **Token & API Maliyet Optimizasyonu** | Tek parça ürünler (kablo, RAM, kılıf) kategori bazlı kural motoru + Triage servisi ile elenir. Görseller S3'te ömür boyu önbelleklenir (cache); her SKU için hayatı boyunca yalnızca **1 kez** şema üretim maliyeti oluşur. |

---

## 6. Uygulama Adımları (Sprint Planı)

1. **Altyapı Hazırlığı (Gün 1-2):**
   * PostgreSQL 16 üzerinde `pgvector` eklentisinin aktifleştirilmesi ve `schema_parts` tablosuna `embedding vector(768)` kolonunun eklenmesi.
   * Redis ve BullMQ kuyruk altyapısının NestJS'e entegre edilmesi.
2. **Gemini Servis Katmanı ve Triage/Extraction (Gün 3-5):**
   * `@google/genai` SDK kurulumu, Structured Outputs (JSON Schema) ile parça ağacı çıkarım servisinin yazılması.
3. **Görsel Üretim ve Vision Grounding Pipeline'ı (Gün 6-9):**
   * Yazısız patlatılmış görsel üretimi, S3/MinIO entegrasyonu ve görsel üzerinden `(x%, y%)` koordinat döndüren Vision servisinin kodlanması.
4. **Vektör Eşleştirme ve WebSocket Bildirimleri (Gün 10-12):**
   * `pgvector` kosinüs benzerliği sorgularının yazılması ve şema hazır olduğunda React arayüzüne canlı bildirim gönderilmesi.