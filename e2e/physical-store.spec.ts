import { expect, test } from '@playwright/test';
import { PhysicalStorePage } from './pages/physical-store.page';

test.describe('Fiziksel Mağaza Yönetimi E2E', () => {
  test('renders store dashboard, KPI strip, and all 6 admin tabs without console/page errors', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const storePage = new PhysicalStorePage(page);
    await storePage.loginAsAdmin();
    await storePage.goto();

    await expect(storePage.storeSelect).toBeVisible();
    await expect(storePage.kpiRegion).toBeVisible();
    await expect(storePage.kpiRegion).toContainText('Vitrin / Satış Alanı');
    await expect(storePage.kpiRegion).toContainText('Mağaza Arka Depo');
    await expect(storePage.kpiRegion).toContainText('Bekleyen İndirim Talebi');
    await expect(storePage.kpiRegion).toContainText('Bugünkü Kasa Satışı');

    await expect(storePage.inventoryTab).toHaveAttribute('aria-selected', 'true');

    await storePage.lookupTab.click();
    await expect(storePage.lookupTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: /Çift Depo Stok Sorgulama/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /TechCity Depo Güncel Stok Durumu/i })).toBeVisible();

    await storePage.discountsTab.click();
    await expect(storePage.discountsTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: /İndirim ve Fiyat Onay Talepleri/i })).toBeVisible();

    await storePage.transfersTab.click();
    await expect(storePage.transfersTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(/Kalite Derecesi Kısıtı/i)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Yeni Sevkiyat Başlat' })).toBeVisible();

    await storePage.posTab.click();
    await expect(storePage.posTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Kasa Satış İşlemi' })).toBeVisible();

    await storePage.locationsTab.click();
    await expect(storePage.locationsTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Mağaza Deposuna Raf Ekle' })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('store staff sees ONLY physical store page, cannot see Sevkiyatlar, can query HQ stock, and price is locked', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const storePage = new PhysicalStorePage(page);
    await storePage.loginAs('magaza@techcity.local');

    // Automatically isolated to /fiziksel-magaza
    await expect(page).toHaveURL(/\/fiziksel-magaza/);
    await expect(storePage.heading).toBeVisible();

    // Sidebar only shows Fiziksel Mağaza (no Görevlerim, Ürün Kataloğu, Pazaryeri)
    await expect(page.getByRole('link', { name: 'Fiziksel Mağaza' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Görevlerim' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Ürün Kataloğu' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Pazaryeri Entegrasyonu' })).toHaveCount(0);

    // Sevkiyatlar and Depo & Raflar tabs are completely hidden from store staff
    await expect(storePage.transfersTab).toHaveCount(0);
    await expect(storePage.locationsTab).toHaveCount(0);
    await expect(storePage.newStoreButton).toHaveCount(0);

    // Dual-warehouse stock lookup works
    await storePage.lookupTab.click();
    await page.getByLabel('ERP Seri veya EAN Barkod').fill('TC-');
    await page.getByRole('button', { name: 'Stok Kontrol Et' }).click();
    await expect(page.getByRole('heading', { name: /Fiziksel Mağaza Deposu/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /TechCity Ana Depo/i })).toBeVisible();

    // POS price input is readOnly (locked) for store staff
    await storePage.posTab.click();
    await expect(page.getByLabel(/Satış Fiyatı/i)).toHaveAttribute('readonly', '');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('validates empty forms with actionable errors and allows adding a new store shelf', async ({ page }) => {
    const storePage = new PhysicalStorePage(page);
    await storePage.loginAsAdmin();
    await storePage.goto();

    // Transfer validation
    await storePage.transfersTab.click();
    await page.getByRole('button', { name: 'Sevkiyatı Başlat' }).click();
    await expect(page.getByRole('alert')).toContainText('en az bir ERP seri numarası');

    // POS validation
    await storePage.posTab.click();
    await page.getByRole('button', { name: 'Satışı Tamamla' }).click();
    await expect(page.getByRole('alert')).toContainText('ERP seri numarasını girin');

    // Add new shelf in Depo & Raflar tab
    const shelfCode = `E2E-RAF-${Date.now().toString().slice(-4)}`;
    await storePage.locationsTab.click();
    await page.getByLabel('Raf / Alan Kodu').fill(shelfCode);
    await page.getByLabel('Alan Tipi').selectOption('STORE_SHELF');
    await page.getByLabel('Kapasite (Adet)').fill('15');
    await page.getByRole('button', { name: 'Rafı Ekle' }).click();

    await expect(page.getByText(shelfCode)).toBeVisible();
  });

  test('displays cleanly on 390px mobile viewport without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const storePage = new PhysicalStorePage(page);
    await storePage.loginAsAdmin();

    const menuBtn = page.getByRole('button', { name: 'Menüyü aç' });
    if (await menuBtn.isVisible()) {
      await menuBtn.click();
    }
    await storePage.goto();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });
});
