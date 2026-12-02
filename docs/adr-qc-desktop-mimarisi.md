# ADR-002: Kalite Kontrol Masaüstü Uygulaması (`qc-desktop`) Mimari Denetimi ve Yeniden Yapılandırma

- **Durum:** Kabul Edildi & Uygulandı
- **Tarih:** 2026-12-02
- **Kapsam:** `apps/qc-desktop/` (Electron + React 18 + Vite + TypeScript + TanStack Query v5) ve `apps/api/src/qc/qc.controller.ts` sözleşme gözlemleri

## 1. Bağlam ve Denetim Amacı

`apps/qc-desktop`, TechCity ERP ekosisteminde Kalite Kontrol (KK) personelinin depodan ürün teslim alması, seri okutarak muayene başlatması, parça şeması ve 3 adımlı karar ağacıyla derece belirlemesi, 50×30 mm barkod etiketi basması, muayenesi biten ürünleri depoya çıkış yapması ve gün sonu kalan cihazları iade etmesi için geliştirilmiş Electron tabanlı masaüstü istasyonudur.

Yapılan `/senior-architect` incelemesinde uygulamanın işlevsel olarak web ERP'nin 2. sekmesiyle uyumlu olduğu, ancak mimari sürdürülebilirlik, Electron güvenliği, veri katmanı dayanıklılığı, monorepo tutarlılığı ve operatör UX/erişilebilirlik açılarından kritik borçlar biriktirdiği tespit edilmiştir.

## 2. Mevcut Durumda Tespit Edilen Sorunlar

### 2.1 Monolitik "God Component" ve Ölü Kod
- `apps/qc-desktop/src/App.tsx` **2.157 satır** ve 34+ `useState` çağrısı ile kimlik doğrulama, API veri çekme, tüm 4 operasyon sekmesi, varyant eşleştirme modalı ve durum yönetimini tek dosyada toplamıştır.
- `apps/qc-desktop/src/components/InteractivePartSchema.tsx` **1.030 satır** olup `App.tsx` üzerinden her zaman `canManage={false}` ile çağrılmasına rağmen ~400 satırlık yönetici şema düzenleme/AI üretme/silme kodunu ölü kod olarak taşımaktadır.
- `apps/qc-desktop/src/components/LabelPrintModal.tsx` **546 satır** ile baskı modalı, doğrudan yazıcı ayar paneli ve HTML baskı şablonunu tek dosyada barındırmaktadır.

### 2.2 Veri Katmanı & `@tanstack/react-query` İhmali
- `package.json` içinde `@tanstack/react-query` (`^5.59.0`) yüklü olmasına ve `main.tsx` içinde `QueryClientProvider` sarılı olmasına rağmen, `App.tsx` bunun yerine her mutasyon sonrasında 7 farklı API uç noktasına manuel `Promise.all` waterfall isteği atmakta (`loadData()`), önbellekleme, seçici geçersizleştirme (invalidation) ve arka plan senkronizasyonu (polling) yapmamaktadır.
- `src/api.ts` içinde paralel `401 Unauthorized` yanıtlarında `tryRefreshToken()` için bir kilitleme (single-flight lock) mekanizması bulunmamaktadır; aynı anda birden fazla istek 401 aldığında yarış koşulu (race condition) oluşur.
- `fetch` çağrılarında zaman aşımı (`AbortController`) yoktur; GET isteklerinde gereksiz `Content-Type: application/json` başlığı gönderilmekte, yenileme token'ı geçersiz kaldığında kullanıcı otomatik olarak oturum açma ekranına yönlendirilmemekte ve API URL girişinde protokol (`http://` / `https://`) doğrulaması yapılmamaktadır.

### 2.3 Electron Güvenliği ve Masaüstü Yaşam Döngüsü
- `electron/main.cjs` içinde `sandbox: true` belirtilmemiş, `setWindowOpenHandler` ile yeni pencere/popup açılışı engellenmemiş ve `will-navigate` ile harici URL'lere gezinme kısıtlanmamıştır.
- `app.requestSingleInstanceLock()` bulunmadığı için kullanıcı kısayola iki kez tıkladığında birden fazla istasyon penceresi açılabilmektedir.
- Pencere boyutu/konumu kalıcı değildir (`1280×840` sabit başlar) ve `did-fail-load` yükleme hatası kurtarma işleyicisi yoktur.
- *Not (Gelecek Faz Önerisi):* Erişim ve yenileme token'ları şu anda `localStorage` üzerinde düz metin olarak tutulmaktadır. Electron `safeStorage` API'si üzerinden şifreli yerel anahtarlık saklamasına geçilmesi sonraki güvenlik sertleştirmesi fazında önerilir.

### 2.4 Monorepo Kod Çoğaltması ve Drift
- `QcCardModal.tsx`, `LabelPrintModal.tsx`, `InteractivePartSchema.tsx`, `directPrint.ts`, `scanSound.ts`, `code128.ts` ve `qcTypes.ts` dosyaları `apps/web` içinden kopyalanarak çoğaltılmıştır.
- Bunun sonucunda `apps/web/src/components/QcCardModal.tsx` erişilebilirlik (`role="dialog"`, `aria-modal="true"`, `aria-label`) iyileştirmeleri alırken `qc-desktop` sürümü geride kalmıştır.
- `QcCardModal.tsx` içindeki `GRADE_COLORS` haritası yalnızca `A, B, C, D1–D3, E1–E3` derecelerini kapsamakta; `D, D4, D5, E, E4, E5, E6` dereceleri için renk tanımı bulunmamaktadır.

### 2.5 Backend İzin Drift Bulgusu (`apps/api`)
- `apps/api/src/qc/qc.controller.ts` satır **713, 719 ve 743**'te genel sarf malzeme uç noktaları (`GET /qc/consumables`, `GET /qc/consumables/my`, `POST /qc/consumables/use`) `@RequirePermissions('qc.inspect')` dekoratörü ile korunmaktadır.
- Ancak merkezi yetki sözleşmesi olan `packages/shared/src/permissions.ts` içinde `'qc.inspect'` izni **tanımlı değildir** (mevcut izinler: `qc.read`, `qc.write`, `qc.manage`). Bu uyumsuzluk `Yönetici` (`ALL_PERMISSIONS` / bypass varsa hariç) dışındaki `KK Elemanı` ve `KK Yöneticisi` rollerinin sarf malzeme API'lerinde `403 Forbidden` almasına yol açabilecek bir backend açığıdır ve `apps/api` tarafında `qc.write` veya `qc.read` olarak düzeltilmesi önerilir.

### 2.6 Tasarım, UX ve Erişilebilirlik Açıkları
- **ERP Tasarım Uyumsuzluğu:** `apps/qc-desktop/src/styles.css`, genel ERP (`apps/web/src/styles.css`) tasarım dilinden ayrışmıştır (solid mavi sidebar aktif öğesi yerine ERP'nin `--nav-surface` + sol `3px` mavi vurgu standardı, `brand-mark` eksikliği, tutarsız `150+` inline stil, `0.01ms` `prefers-reduced-motion` global kill anti-pattern'i ve koyu gradient login ekranı).
- **Erişilebilirlik (WCAG 2.1/2.2):** Modallarda (`QcCardModal`, `LabelPrintModal`, `DirectPrinterSettingsModal`, `ReassignVariantModal`) `Escape` ile kapatma, odak tuzağı (focus trap) ve kapanışta önceki odağa dönüş yoktur. UI genelinde 15+ emoji ikon yerine erişilebilir SVG ikon seti kullanılmamıştır.
- **Saha Operatör UX'i:**
  - `InteractivePartSchema` içinde parça işaretleme butonları `8.5px` yazı tipi ve `1px 4px` iç boşlukla görselin üzerine bindirilmiş grid'de yer almakta, dokunma/hızlı tıklama ve okunabilirlik açısından hata riskini artırmaktadır.
  - Adım 1 (`boxStatus`) seçilmeden muayene tamamlanabilmektedir.
  - İşlem veya hata sonrasında barkod okutma alanına otomatik odak dönüşü (`F2` / `Ctrl+K` kısayolu) bulunmamaktadır.
  - Sekme 3'te (`Depocuya Teslim Et`) seri okutarak hızlı seçim ve "Tümünü Seç" yoktur.
  - Sekme 2 kuyruğunda `isPriorityQc` öncelikli sıralama ve arama/filtre yoktur.
  - `ReassignVariantModal` aramasında debounce ve istek sıra koruması (race guard) yoktur.

## 3. Hedef Katmanlı Mimari

```mermaid
flowchart TB
    subgraph Electron["Electron Main & Preload (Sandbox)"]
        MAIN["electron/main.cjs<br/>SingleInstance · WindowState · Navigation Guard"]
        PRELOAD["electron/preload.cjs<br/>contextBridge (qcDesktop)"]
    end

    subgraph Core["Veri, Ağ & Hata Altyapısı"]
        API["src/api.ts<br/>URL Doğrulama · Single-Flight 401 Refresh · Timeout"]
        RQ["src/hooks/useQcQueries.ts<br/>TanStack Query Cache & 30sn Polling"]
        FB["src/context/UiFeedbackContext.tsx<br/>Toast Yığını & Modal Confirm"]
        ERR["src/components/ErrorBoundary.tsx"]
    end

    subgraph Shell["ERP Kabuk & Ortak Bileşenler"]
        APP["src/App.tsx (İnce Orkestratör)"]
        SHELL["src/components/AppShell.tsx<br/>ERP Sidebar · Topbar · Bağlantı/Yazıcı Durumu · Yoğunluk"]
        KPI["src/components/KpiStrip.tsx"]
        MODAL["src/components/Modal.tsx (Focus Trap · Escape · ARIA)"]
        ICONS["src/components/Icons.tsx (Sıfır Bağımlılıklı SVG)"]
    end

    subgraph Tabs["Operasyon Sekmeleri & Modallar"]
        T1["HandoverTab (Teslim Al)"]
        T2["InspectTab (Muayene + 3 Adım + Kuyruk Filtresi)"]
        T3["ReleaseTab (Barkodla Seçim + Sticky Bulk Bar)"]
        T4["EodReturnTab (Gün Sonu İade + Depo Kabul)"]
        SCHEMA["InteractivePartSchema (Görsel + Büyüteç + Yan Kontrol Listesi)"]
        QCCARD["QcCardModal"]
        PRINT["LabelPrintModal & DirectPrinterSettingsModal"]
        REASSIGN["ReassignVariantModal (Debounced)"]
    end

    MAIN --> PRELOAD --> APP
    APP --> API
    APP --> RQ
    APP --> FB
    ERR --> APP
    APP --> SHELL
    SHELL --> KPI
    SHELL --> T1 & T2 & T3 & T4
    T2 --> SCHEMA & REASSIGN & QCCARD & PRINT
    MODAL --> QCCARD & PRINT & REASSIGN & FB
```

## 4. Alınan Mimari Kararlar ve Değişmezler
1. **Electron Güvenlik Kısıtı:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, harici pencere/navigasyon reddi ve tekil örnek kilidi zorunludur.
2. **Mevcut Backend Sözleşmelerine Tam Uyum:** Tüm `/qc/*`, `/auth/*` ve `/workflow/staff` API çağrıları mevcut DTO ve yanıt şemalarıyla birebir uyumludur; yerel `tools/print-agent` (`127.0.0.1:9191`) TSPL/ZPL köprü protokolü korunur.
3. **Sıfır Harici İkon/CSS Bağımlılığı:** Çevrimdışı ve hafif bundle (`< 350 KB`) hedefini korumak için ikonlar `src/components/Icons.tsx` altında saf React SVG olarak, tema ise `apps/web/src/styles.css` CSS tokenlarıyla birebir hizalı tek stil sisteminde tutulur.
4. **Gelecek Monorepo Paylaşım Yolu:** `qcTypes`, `code128`, `directPrint` ve `scanSound` modüllerinin ileride `packages/shared` altına alınması için tip sınırları ayrıştırılmıştır.
