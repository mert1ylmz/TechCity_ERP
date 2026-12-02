import { expect, Locator, Page } from '@playwright/test';

export class PhysicalStorePage {
  readonly page: Page;
  readonly heading: Locator;
  readonly storeSelect: Locator;
  readonly newStoreButton: Locator;
  readonly kpiRegion: Locator;
  readonly inventoryTab: Locator;
  readonly lookupTab: Locator;
  readonly posTab: Locator;
  readonly discountsTab: Locator;
  readonly transfersTab: Locator;
  readonly locationsTab: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Fiziksel Mağaza Yönetimi' });
    this.storeSelect = page.getByLabel('Aktif Mağaza');
    this.newStoreButton = page.getByRole('button', { name: 'Yeni Mağaza Ekle' });
    this.kpiRegion = page.getByLabel('Mağaza Özet Metrikleri');
    this.inventoryTab = page.getByRole('tab', { name: /Mağaza Stoğu/i });
    this.lookupTab = page.getByRole('tab', { name: /Stok Sorgula & TechCity Depo/i });
    this.posTab = page.getByRole('tab', { name: /Kasa \/ Hızlı Satış/i });
    this.discountsTab = page.getByRole('tab', { name: /İndirim Talepleri/i });
    this.transfersTab = page.getByRole('tab', { name: /Sevkiyatlar/i });
    this.locationsTab = page.getByRole('tab', { name: /Depo & Raflar/i });
  }

  async loginAs(email: string, password = 'TechCity.2026!') {
    await this.page.goto('/');
    const emailInput = this.page.getByLabel('Kurumsal E-posta');
    if (await emailInput.isVisible()) {
      await emailInput.fill(email);
      await this.page.getByRole('textbox', { name: 'Parola' }).fill(password);
      await this.page.getByRole('button', { name: 'Oturum Aç' }).click();
    }
    const navLink = this.page.getByRole('link', { name: 'Fiziksel Mağaza' });
    const mobileMenuBtn = this.page.getByRole('button', { name: 'Menüyü aç' });
    await expect(navLink.or(mobileMenuBtn).first()).toBeVisible();
  }

  async loginAsAdmin() {
    await this.loginAs('admin@techcity.local');
  }

  async goto() {
    await this.page.getByRole('link', { name: 'Fiziksel Mağaza' }).click();
    await expect(this.heading).toBeVisible();
  }
}
