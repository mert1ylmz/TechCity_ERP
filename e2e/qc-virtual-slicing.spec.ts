import { expect, Page, test } from '@playwright/test';

const SCHEMA_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="0 0 900 600">' +
      '<rect width="900" height="600" fill="#f8fafc"/>' +
      '<rect x="20" y="20" width="410" height="260" rx="12" fill="#dbeafe" stroke="#1d4ed8" stroke-width="4"/>' +
      '<text x="225" y="155" text-anchor="middle" fill="#1e3a8a" font-family="sans-serif" font-size="22" font-weight="bold">C01 DIS KASA ON</text>' +
      '<rect x="470" y="20" width="410" height="260" rx="12" fill="#fef3c7" stroke="#d97706" stroke-width="4"/>' +
      '<text x="675" y="155" text-anchor="middle" fill="#92400e" font-family="sans-serif" font-size="22" font-weight="bold">C02 GUC KABLOSU</text>' +
      '<rect x="20" y="320" width="410" height="260" rx="12" fill="#dcfce7" stroke="#15803d" stroke-width="4"/>' +
      '<text x="225" y="455" text-anchor="middle" fill="#166534" font-family="sans-serif" font-size="22" font-weight="bold">C03 SU HAZNESI</text>' +
    '</svg>',
  );

class QcVirtualSlicingPage {
  constructor(private page: Page) {}

  async mockApi(capturedCompleteBodies: unknown[]) {
    await this.page.route('http://localhost:3000/api/**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();
      const json = (data: unknown) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

      if (url.endsWith('/health')) return json({ status: 'ok' });
      if (url.endsWith('/auth/login') && method === 'POST') {
        return json({ accessToken: 'mock-jwt', refreshToken: 'mock-rt' });
      }
      if (url.endsWith('/auth/me')) {
        return json({
          id: 'u-kk-1',
          email: 'kk@techcity.local',
          fullName: 'Ahmet Yılmaz',
          roles: ['KK Elemanı'],
          permissions: ['catalog.read', 'receiving.read', 'qc.read', 'qc.write'],
        });
      }
      if (url.endsWith('/qc/transfers')) return json([]);
      if (url.endsWith('/qc/queue')) {
        return json([
          {
            id: 'unit-1',
            erpSerial: '1000000001',
            barcodeCode: '6970995787788',
            status: 'QC_IN_PROGRESS',
            isPriorityQc: true,
            qcGrade: null,
            qcNotes: null,
            qcStartedAt: new Date(Date.now() - 120_000).toISOString(),
            warrantyRequired: false,
            inspectorName: 'Ahmet Yılmaz',
            categoryPath: ['Ev Elektroniği', 'Robot Süpürge'],
            variant: {
              sku: 'RBR-S8-WHT',
              product: { id: 'prod-1', name: 'Roborock S8 Beyaz', categoryId: 'cat-1', brandId: 'br-1' },
              barcodes: [{ code: '6970995787788' }],
            },
          },
        ]);
      }
      if (url.endsWith('/qc/releases') || url.endsWith('/qc/returns') || url.endsWith('/qc/checkpoints')) {
        return json([]);
      }
      if (url.includes('/workflow/staff')) return json([]);
      if (url.endsWith('/qc/my-benchmark')) {
        return json({ myAvgSeconds: 130, myCompletedCount: 12, teamAvgSeconds: 165, teamCompletedCount: 40 });
      }
      if (url.endsWith('/qc/scan')) {
        return json({
          unit: {
            id: 'unit-1',
            erpSerial: '1000000001',
            barcodeCode: '6970995787788',
            status: 'QC_IN_PROGRESS',
            isPriorityQc: true,
            qcGrade: null,
            qcNotes: null,
            qcStartedAt: new Date(Date.now() - 120_000).toISOString(),
            warrantyRequired: false,
            inspectorName: 'Ahmet Yılmaz',
            categoryPath: ['Ev Elektroniği', 'Robot Süpürge'],
            variant: {
              sku: 'RBR-S8-WHT',
              product: { id: 'prod-1', name: 'Roborock S8 Beyaz', categoryId: 'cat-1', brandId: 'br-1' },
              barcodes: [{ code: '6970995787788' }],
            },
          },
        });
      }
      if (url.includes('/qc/schemas/product/')) {
        return json({
          id: 'sch-1',
          productId: 'prod-1',
          version: 3,
          baseImageUrl: SCHEMA_SVG,
          status: 'VERIFIED',
          parts: [
            {
              id: 'part-chassis',
              sequenceOrder: 1,
              partCode: 'C01',
              partName: 'Ana Gövde Ön Görünüm',
              partType: 'CHASSIS_ANGLE',
              allowMissing: false,
              isSalvageable: false,
              coordX: 25,
              coordY: 25,
              bboxYmin: 20,
              bboxXmin: 20,
              bboxYmax: 470,
              bboxXmax: 480,
            },
            {
              id: 'part-cable',
              sequenceOrder: 2,
              partCode: 'C02',
              partName: 'Güç Kablosu',
              partType: 'ACCESSORY_CONSUMABLE',
              allowMissing: true,
              isSalvageable: false,
              coordX: 75,
              coordY: 25,
              bboxYmin: 20,
              bboxXmin: 520,
              bboxYmax: 470,
              bboxXmax: 980,
            },
            {
              id: 'part-tank',
              sequenceOrder: 3,
              partCode: 'C03',
              partName: 'Su Haznesi',
              partType: 'SPARE_PART',
              allowMissing: true,
              isSalvageable: true,
              coordX: 25,
              coordY: 75,
              bboxYmin: 520,
              bboxXmin: 20,
              bboxYmax: 970,
              bboxXmax: 480,
            },
          ],
        });
      }
      if (url.endsWith('/complete') && method === 'POST') {
        const body = route.request().postDataJSON();
        capturedCompleteBodies.push(body);
        return json({
          unit: { id: 'unit-1' },
          relabelRequired: true,
          labelPayload: {
            unitId: 'unit-1',
            erpSerial: '1000000001',
            barcodeCode: '6970995787788',
            productName: 'Roborock S8 Beyaz',
            grade: body.grade,
          },
        });
      }
      return json({});
    });
  }

  async loginAndOpenInspection() {
    await this.page.goto('http://localhost:5179/');
    await this.page.fill('#qc-login-email', 'kk@techcity.local');
    await this.page.fill('#qc-login-password', 'TechCity.2026!');
    await this.page.click('button[type="submit"]');
    await expect(this.page.locator('.stats-grid')).toBeVisible();
    await this.page.click('button:has-text("Devam Et")');
    await expect(this.page.locator('.card-active-inspection')).toBeVisible();
  }
}

test.describe('QC Desktop Virtual Slicing & Mandatory 2-Stage Stepper', () => {
  test('enforces cell locks, CHASSIS_ANGLE no-missing rule, missing part skipping & canvas rendering', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    const capturedCompleteBodies: unknown[] = [];
    const pom = new QcVirtualSlicingPage(page);
    await pom.mockApi(capturedCompleteBodies);
    await pom.loginAndOpenInspection();

    // Adım 1: Kutu Sağlam -> otomatik Adım 2 (Sanal Dilimleme) açılır
    await page.click('button:has-text("Kutu Sağlam")');
    await expect(page.locator('.cell-stepper')).toBeVisible();

    // Canvas boyutu > 300 olmalı (büyük tek hücre odağı) ve yatay taşma olmamalı
    const canvas = page.locator('.cell-focus-canvas');
    await expect(canvas).toBeVisible();
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox?.width ?? 0).toBeGreaterThan(300);
    expect(canvasBox?.height ?? 0).toBeGreaterThan(350);

    // Hücre 1 (CHASSIS_ANGLE): "Eksik" seçeneği devre dışı olmalı, Sonraki kilitli olmalı
    await expect(page.locator('text=Hücre 1 / 3')).toBeVisible();
    await expect(page.locator('button:has-text("(5) Eksik")')).toBeDisabled();
    await expect(page.locator('button:has-text("Sonraki Hücre")')).toBeDisabled();
    await expect(page.locator('button:has-text("Fonksiyon Testine Geç")')).toBeDisabled();

    // Anti-rush 250ms kilit geçtikten sonra (2) Çizik seç -> alt soru açılmalı, Sonraki hala kilitli olmalı
    await page.waitForTimeout(300);
    await page.click('button:has-text("(2) Çizik")');
    await expect(page.locator('text=Çizik seviyesi nedir?')).toBeVisible();
    await expect(page.locator('button:has-text("Sonraki Hücre")')).toBeDisabled();

    // Alt soru cevabı: Derin / Belirgin Çizik (D) -> otomatik Hücre 2'ye geçer
    await page.click('button:has-text("(B) Derin / Belirgin Çizik (D)")');
    await expect(page.locator('text=Hücre 2 / 3')).toBeVisible();

    // Hücre 2 (ACCESSORY_CONSUMABLE): (5) Eksik seç -> Eksik alt sorusu açılmalı
    await page.waitForTimeout(300);
    await page.click('button:has-text("(5) Eksik")');
    await expect(page.locator('text=Eksik parça ürünün kullanımını / çalışmasını engelliyor mu?')).toBeVisible();
    await expect(page.locator('button:has-text("Sonraki Hücre")')).toBeDisabled();

    // Alt soru cevabı: Evet, Kullanıma Engel (E3) -> otomatik Hücre 3'e geçer
    await page.click('button:has-text("(B) Evet, Kullanıma Engel (E3)")');
    await expect(page.locator('text=Hücre 3 / 3')).toBeVisible();

    // Hücre 3 (SPARE_PART): (1) Sağlam seç -> tüm hücreler tamamlanır
    await page.waitForTimeout(300);
    await page.click('button:has-text("(1) Sağlam")');

    // Tüm hücreler tamamlandı -> Fonksiyon Testine Geç açılmalı ve E3 önerilmeli
    await expect(page.locator('button:has-text("Fonksiyon Testine Geç")')).toBeEnabled();
    await expect(page.locator('text=Önerilen Derece: E3')).toBeVisible();
    await expect(page.locator('text=Hücre Alt Soru Özeti:')).toBeVisible();

    await page.screenshot({
      path: '/Users/mert/.gemini/antigravity/brain/a502d8bd-a230-4446-ae97-8df27fff0cc5/scratch/screenshots/virtual-slicing-1440.png',
      fullPage: true,
    });

    // 1024x700 minimum Electron penceresinde yatay taşma olmamalı
    await page.setViewportSize({ width: 1024, height: 700 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    // QC notu girip tamamla ve payload içinde missingSchemaPartIds doğrula
    await page.fill('#qc-notes-input', 'Güç kablosu kutudan çıkmadı, su haznesinde çatlak mevcut.');
    await page.click('button[type="submit"]:has-text("QC Tamamla")');
    await expect.poll(() => capturedCompleteBodies.length).toBe(1);
    const submitted = capturedCompleteBodies[0] as { missingSchemaPartIds?: string[]; grade: string };
    expect(submitted.missingSchemaPartIds).toEqual(['part-cable']);
    expect(errors).toEqual([]);
  });
});
