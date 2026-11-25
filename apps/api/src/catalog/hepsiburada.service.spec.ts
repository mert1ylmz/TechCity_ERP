import {
  doesProductMatchQuery,
  extractAmazonSearchAsins,
  isAllowedMarketplaceUrl,
  isAmazonAsin,
  parseHtmlMarketplaceProduct,
  repairTurkishMojibake,
} from './hepsiburada.service';

describe('hepsiburada parser', () => {
  it('JSON-LD Product ve BreadcrumbList üzerinden ad, açıklama, görsel, marka ve en alt kategoriye kadar yolu çıkarır', () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
          [
            {
              "@type": "Product",
              "name": "QCY T13 ANC Bluetooth 5.3 Kulaklık",
              "description": "4 mikrofonlu aktif gürültü engelleyici kablosuz kulaklık.",
              "image": ["https://cdn.example.com/qcy1.jpg", "https://cdn.example.com/qcy2.jpg"],
              "brand": { "@type": "Brand", "name": "Qcy" },
              "gtin13": "6957141407882"
            },
            {
              "@type": "BreadcrumbList",
              "itemListElement": [
                { "name": "Anasayfa" },
                { "name": "Telefon" },
                { "name": "Telefon Aksesuarları" },
                { "name": "Bluetooth Kulaklıklar" },
                { "name": "QCY T13 ANC Bluetooth 5.3 Kulaklık" }
              ]
            }
          ]
          </script>
        </head>
      </html>
    `;

    const res = parseHtmlMarketplaceProduct(html, 'https://www.hepsiburada.com/qcy-t13-anc-p-HBCV000047WC98');
    expect(res).not.toBeNull();
    expect(res?.name).toBe('QCY T13 ANC Bluetooth 5.3 Kulaklık');
    expect(res?.description).toContain('aktif gürültü engelleyici');
    expect(res?.imageUrl).toBe('https://cdn.example.com/qcy1.jpg');
    expect(res?.images).toHaveLength(2);
    expect(res?.brandName).toBe('Qcy');
    expect(res?.hbSku).toBe('HBCV000047WC98');
    expect(res?.categoryPath).toEqual(['Telefon', 'Telefon Aksesuarları', 'Bluetooth Kulaklıklar']);
  });

  it('Tam ürün adı, zengin açıklama ve Ürün özellikleri / Diğer teknik detayları çıkarır', () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Samsung EP-DA705B TypeC TypeC Kablo (25W) - Siyah - Hepsiburada" />
          <script type="application/ld+json">
          {
            "@type": "Product",
            "name": "Samsung EP-DA705B TypeC TypeC Kablo (25W) - ",
            "description": "Kısa özet.",
            "brand": { "@type": "Brand", "name": "Samsung" }
          }
          </script>
          <script>
            window.__STATE__ = {
              "productDescription": "<p>Samsung EP-DA705 Type-C Kablo Siyah, teknoloji ve tasarımın mükemmel bir birleşimi olarak karşınıza çıkıyor.</p><p>Öne Çıkan Özellikler: Kullanım Tipi: Hem veri aktarımı hem de şarj işlemleri için ideal.</p>",
              "specs": [
                { "displayName": "Garanti Süresi (Ay)", "value": 24 },
                { "value": "Yok", "propertyName": "MFI" }
              ]
            };
          </script>
        </head>
        <body>
          <h1>Samsung EP-DA705B TypeC TypeC Kablo (25W) - Siyah</h1>
          <section>
            <h3>Ürün özellikleri</h3>
            <div><div>Bağlantı Tipi</div><div>Type-C</div></div>
            <div><div>Kullanım Tipi</div><div>Data ve Şarj Kablosu</div></div>
            <div><div>Stok Adedi</div><div>20 adetten az</div></div>
          </section>
        </body>
      </html>
    `;

    const res = parseHtmlMarketplaceProduct(html, 'https://www.hepsiburada.com/samsung-ep-da705b-type-c-25w-p-HBCV000005PKL3');
    expect(res).not.toBeNull();
    expect(res?.name).toBe('Samsung EP-DA705B TypeC TypeC Kablo (25W) - Siyah');
    expect(res?.description).toContain('teknoloji ve tasarımın mükemmel bir birleşimi');
    expect(res?.attributes).toEqual({
      'Garanti Süresi (Ay)': '24',
      MFI: 'Yok',
      'Bağlantı Tipi': 'Type-C',
      'Kullanım Tipi': 'Data ve Şarj Kablosu',
    });
  });

  it('Amazon Türkiye ürün sayfasından (#productTitle, bylineInfo, feature-bullets, breadcrumbs, dynamic image) tüm alanları ayrıştırır', () => {
    const html = `
      <html>
        <head>
          <title>Spigen Apple Watch 49/46mm Ultra ile Uyumlu Kordon Kayış Band : Amazon.com.tr: Elektronik</title>
          <meta property="og:title" content="Spigen Apple Watch 49/46mm Ultra 4/3/2/1 / Seri 12/11/10 ile Uyumlu Kordon Kayış Band WBF0 Navy - AMP10143" />
        </head>
        <body>
          <div id="wayfinding-breadcrumbs_container">
            <ul>
              <li><a class="a-color-tertiary" href="#">Elektronik</a></li>
              <li><a class="a-color-tertiary" href="#">Giyilebilir Teknoloji</a></li>
              <li><a class="a-color-tertiary" href="#">Akıllı Saat Aksesuarları</a></li>
              <li><a class="a-color-tertiary" href="#">Kordonlar</a></li>
            </ul>
          </div>
          <h1>
            <span id="productTitle" class="a-size-large product-title-word-break">
              Spigen Apple Watch 49/46mm Ultra 4/3/2/1 / Seri 12/11/10 ile Uyumlu Kordon Kayış Band WBF0 Navy - AMP10143
            </span>
          </h1>
          <a id="bylineInfo" href="/stores/Spigen">Spigen Store’u ziyaret edin</a>
          <div id="imgTagWrapperId">
            <img id="landingImage"
              data-old-hires="https://m.media-amazon.com/images/I/61HF8usJUBL._AC_SL1200_.jpg"
              data-a-dynamic-image='{"https://m.media-amazon.com/images/I/61HF8usJUBL._AC_SL1200_.jpg":[1200,1200],"https://m.media-amazon.com/images/I/61HF8usJUBL._AC_SL1500_.jpg":[1500,1500]}'
              src="https://m.media-amazon.com/images/I/61HF8usJUBL._AC_SL1200_.jpg" />
          </div>
          <div id="feature-bullets">
            <ul class="a-unordered-list">
              <li><span class="a-list-item">Apple Watch Ultra 2/1 (49mm) ve Seri 10/9/8 (46mm/45mm) ile tam uyumlu.</span></li>
              <li><span class="a-list-item">Yüksek kaliteli nefes alabilir naylon örgü dokuma malzeme.</span></li>
            </ul>
          </div>
          <div id="productOverview_feature_div">
            <table class="a-normal">
              <tr class="po-brand"><td class="a-span3">Marka</td><td class="a-span9"><span class="po-break-word">Spigen</span></td></tr>
              <tr class="po-color"><td class="a-span3">Renk</td><td class="a-span9"><span class="po-break-word">Navy</span></td></tr>
              <tr class="po-model"><td class="a-span3">Model Numarası</td><td class="a-span9"><span class="po-break-word">AMP10143</span></td></tr>
            </table>
          </div>
        </body>
      </html>
    `;

    const res = parseHtmlMarketplaceProduct(html, 'https://www.amazon.com.tr/Spigen-Apple-Watch-Uyumlu-Kordon/dp/B0FF7Q37MR');
    expect(res).not.toBeNull();
    expect(res?.name).toBe('Spigen Apple Watch 49/46mm Ultra 4/3/2/1 / Seri 12/11/10 ile Uyumlu Kordon Kayış Band WBF0 Navy - AMP10143');
    expect(res?.brandName).toBe('Spigen');
    expect(res?.model).toBe('AMP10143');
    expect(res?.hbSku).toBe('B0FF7Q37MR');
    expect(res?.imageUrl).toContain('m.media-amazon.com');
    expect(res?.categoryPath).toEqual(['Elektronik', 'Giyilebilir Teknoloji', 'Akıllı Saat Aksesuarları', 'Kordonlar']);
    expect(res?.description).toContain('Apple Watch Ultra 2/1');
    expect(res?.attributes).toHaveProperty('Renk', 'Navy');
    expect(res?.attributes).toHaveProperty('Marka', 'Spigen');
  });

  it('Gerçek Amazon TR HTML yapısında başlık ekini keser, store&rsquo;u ve wayfinding-breadcrumbs_feature_div ayıklar, sayfa dışı kargo tarihlerini özelliklere almaz ve yetişkin kapısını reddeder', () => {
    const html = `
      <html>
        <head>
          <title>xDrive XD-1010 Fileli Başlıklı Çalışma Koltuğu Gri : Amazon.com.tr: Ev ve Yaşam</title>
        </head>
        <body>
          <div id="wayfinding-breadcrumbs_feature_div">
            <ul>
              <li><a class="a-color-tertiary">Ev ve Yaşam</a></li>
              <li><a class="a-color-tertiary">Mobilya</a></li>
              <li><a class="a-color-tertiary">Çalışma Koltukları</a></li>
            </ul>
          </div>
          <span id="productTitle">xDrive XD-1010 Fileli Başlıklı Çalışma Koltuğu Gri</span>
          <a id="bylineInfo">xDrive Store&rsquo;u ziyaret edin</a>
          <div id="feature-bullets">
            <ul>
              <li><span class="a-list-item">Geniş oturak ve sırt tasarımı, ergonomik bel desteği sunar.</span></li>
            </ul>
          </div>
          <div id="productOverview_feature_div">
            <table>
              <tr class="po-brand"><td class="a-span3">Marka</td><td class="a-span9">xDrive</td></tr>
              <tr class="po-color"><td class="a-span3">Renk</td><td class="a-span9">Gri</td></tr>
            </table>
          </div>
          <div id="prodDetails">
            <table>
              <tr><th>Model Numarası</th><td>xd-it-6230ahs</td></tr>
              <tr><th>Müşteri Yorumları</th><td>4.7 üzerinden 5 yıldız</td></tr>
              <tr><th>En Çok Satanlar Sıralaması</th><td>#120</td></tr>
            </table>
          </div>
          <!-- Sayfa genelindeki kargo ve yorum gürültüsü -->
          <table>
            <tr><th>23 Kas Pzt</th><td>Ücretsiz teslimat</td></tr>
            <tr><th>Doğrulanmış Satın Alma</th><td>Çok rahat koltuk</td></tr>
          </table>
        </body>
      </html>
    `;

    const res = parseHtmlMarketplaceProduct(html, 'https://www.amazon.com.tr/dp/B0DHCCHHXZ');
    expect(res).not.toBeNull();
    expect(res?.name).toBe('xDrive XD-1010 Fileli Başlıklı Çalışma Koltuğu Gri');
    expect(res?.brandName).toBe('xDrive');
    expect(res?.model).toBe('xd-it-6230ahs');
    expect(res?.categoryPath).toEqual(['Ev ve Yaşam', 'Mobilya', 'Çalışma Koltukları']);
    expect(res?.attributes).toEqual({
      Marka: 'xDrive',
      Renk: 'Gri',
      'Model Numarası': 'xd-it-6230ahs',
    });

    const blackCurtainHtml = `<html><head><title>Uyarı: Yetişkinlere Yönelik İçerik</title></head><body><div>Uyarı: Yetişkinlere Yönelik İçerik</div></body></html>`;
    expect(
      parseHtmlMarketplaceProduct(
        blackCurtainHtml,
        'https://www.amazon.com.tr/black-curtain/black-curtain?ie=UTF8&returnUrl=%2Fdp%2FB09R15KH46',
      ),
    ).toBeNull();

    expect(isAmazonAsin('B0DHCCHHXZ')).toBe(true);
    expect(isAmazonAsin('B1ABC12345')).toBe(true);
    expect(isAmazonAsin('X002EXBT8V')).toBe(false);
    expect(isAmazonAsin('HBCV00000MLPXS')).toBe(false);
  });

  it('extractAmazonSearchAsins: "sonuç bulunamadı" sayfasında banner reklam ASINlerini almaz, s-search-result kartlarını ayıklar ve sorgu doğrulaması yapar', () => {
    const noResultsHtml = `
      <div>6957141409152 için sonuç bulunamadı.</div>
      <div class="banner"><a href="/asus-rog-strix/dp/B09T9P4MSL">ASUS ROG Strix 1200W</a></div>
    `;
    expect(extractAmazonSearchAsins(noResultsHtml)).toEqual([]);

    const cardsHtml = `
      <div class="s-result-item AdHolder" data-asin="B09SPONS01" data-component-type="s-search-result">
        <a href="/sponsorlu-urun/dp/B09SPONS01">Sponsor</a>
      </div>
      <div class="s-result-item" data-component-type="s-search-result" data-asin="B0F28M95BP">
        <a href="/QCY-HT08-MeloBuds-Pro-Kulaklik/dp/B0F28M95BP/ref=sr_1_1">QCY HT08</a>
      </div>
      <div class="other-recommendation-carousel">
        <a href="/ilgisiz-guc-kaynagi/dp/B09T9P4MSL">Alakasız PSU</a>
      </div>
    `;
    expect(extractAmazonSearchAsins(cardsHtml)).toEqual([
      { asin: 'B0F28M95BP', slug: 'QCY-HT08-MeloBuds-Pro-Kulaklik' },
      { asin: 'B09SPONS01', slug: 'sponsorlu-urun' },
    ]);

    expect(
      doesProductMatchQuery(
        { name: 'Samsung Galaxy Z Flip6 512 GB 12 GB Ram (Samsung Türkiye Garantili) Gümüş', brandName: 'Samsung', source: 'Hepsiburada' },
        'Amazfit Bip U Akıllı Saat (Amazfit Türkiye Garantili)',
        '6972596102175',
      ),
    ).toBe(false);
    expect(
      doesProductMatchQuery(
        { name: 'Amazfit Bip U Akıllı Saat Siyah', brandName: 'Amazfit', source: 'Hepsiburada' },
        'Amazfit Bip U Akıllı Saat (Amazfit Türkiye Garantili)',
        '6972596102175',
      ),
    ).toBe(true);
    expect(
      doesProductMatchQuery(
        { name: 'ROG-STRIX-1200P-GAMING Güç Kaynağı', brandName: 'ASUS', source: 'Amazon' },
        'QCY HT08 MeloBuds Pro Bluetooth 5.3 Kulaklık',
        '6957141409152',
      ),
    ).toBe(false);
    expect(
      doesProductMatchQuery(
        { name: 'QCY HT08 MeloBuds Pro Hi-Res Kulaklık Beyaz', brandName: 'QCY', source: 'Amazon' },
        'QCY HT08 MeloBuds Pro Bluetooth 5.3 Kulaklık Siyah',
        '6957141409152',
      ),
    ).toBe(true);
    expect(repairTurkishMojibake('BaÅŸlÄ±klÄ± Çalışma KoltuÄŸu')).toBe('Başlıklı Çalışma Koltuğu');
  });

  describe('SSRF ve URL güvenlik doğrulaması', () => {
    it('Onaylı pazaryeri domainlerine izin verir', () => {
      expect(isAllowedMarketplaceUrl(new URL('https://www.hepsiburada.com/urun-p-123'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://hepsiburada.com/urun'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.trendyol.com/marka/urun-p-456'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.amazon.com.tr/dp/B001'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.amazon.com/dp/B001'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.amazon.de/dp/B001'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.amazon.co.uk/dp/B001'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.amazon.fr/dp/B001'))).toBe(true);
      expect(isAllowedMarketplaceUrl(new URL('https://www.idefix.com/kitap'))).toBe(true);
    });

    it('İç IP, localhost, cloud metadata ve rastgele domainleri engeller (SSRF koruması)', () => {
      expect(isAllowedMarketplaceUrl(new URL('http://localhost:3000'))).toBe(false);
      expect(isAllowedMarketplaceUrl(new URL('http://127.0.0.1:5432'))).toBe(false);
      expect(isAllowedMarketplaceUrl(new URL('http://169.254.169.254/latest/meta-data/'))).toBe(false);
      expect(isAllowedMarketplaceUrl(new URL('http://192.168.1.100'))).toBe(false);
      expect(isAllowedMarketplaceUrl(new URL('http://10.0.0.1'))).toBe(false);
      expect(isAllowedMarketplaceUrl(new URL('https://evil-attacker.com'))).toBe(false);
      expect(isAllowedMarketplaceUrl(new URL('http://postgres.internal'))).toBe(false);
    });
  });
});
