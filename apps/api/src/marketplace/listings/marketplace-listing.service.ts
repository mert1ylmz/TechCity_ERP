import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { LocationType, MarketplaceListingStatus, MarketplacePublishMode, Prisma, QcGrade, UnitStatus } from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { AuthUser } from '../../auth/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { assertMarketplaceGradeAuthorization, MARKETPLACE_BLOCKED_GRADES, marketplaceSellableGrades } from '../core/grade-policy';
import { CreateMarketplaceListingDto, UpdateMarketplaceListingDto } from '../dto';
import { MarketplaceEventsService } from '../events/marketplace-events.service';
import { MarketplacePricingService, PriceRuleConfig } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';
import { pickChannelCode, pickListingBarcode, resolveMarketplaceSku } from '../core/marketplace-sku';
import { BarcodeType } from '@prisma/client';
import { detectBarcodeType, normalizeBarcode } from '@techcity/shared';
import {
  extractHttpsImages,
  findBrandInTitle,
  htmlToPlainText,
  IMPORT_FALLBACK_BRAND_NAME,
  IMPORT_FALLBACK_CATEGORY_NAME,
} from './store-product-import';
import { MarketplacePublishService } from './marketplace-publish.service';

export type GradeQty = { grade: string; qty: number };

/** Derece → adet haritasını, QC derece sırasına göre diziye çevirir. */
function toGradeBreakdown(byGrade: Map<string, number> | undefined): GradeQty[] {
  if (!byGrade) return [];
  const order = Object.values(QcGrade) as string[];
  return Array.from(byGrade.entries())
    .filter(([, qty]) => qty > 0)
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([grade, qty]) => ({ grade, qty }));
}

/** Tüm ürünlerdeki derece dağılımlarından, sıralı ve tekil derece listesi üretir (filtre menüsü için). */
function collectGrades(breakdowns: GradeQty[][]): string[] {
  const seen = new Set<string>();
  for (const list of breakdowns) for (const g of list) seen.add(g.grade);
  const order = Object.values(QcGrade) as string[];
  return Array.from(seen).sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** Pazaryerinin ürün durumu metnini ERP listeleme durumuna çevirir; tanınmayan değer için undefined döner. */
export function mapRemoteListingStatus(status?: string | null): MarketplaceListingStatus | undefined {
  const s = (status ?? '').trim().toUpperCase();
  if (!s) return undefined;
  // Katalogda eşleşmiş ama satış teklifi (envanter kaydı) olmayan ürün satışta değildir.
  if (s === 'NOT_LISTED' || /NOT[_ ]?MATCHED|UNMATCHED/.test(s)) return MarketplaceListingStatus.DRAFT;
  if (/REJECT|BANNED|BLACKLIST|PROHIBIT|REDDED/.test(s)) return MarketplaceListingStatus.REJECTED;
  if (/PENDING|WAIT|PREPAR|PROCESS|REVIEW|CREATED|BEKLE/.test(s)) return MarketplaceListingStatus.PENDING_APPROVAL;
  if (/ON_SALE|ONSALE|APPROVED|ACTIVE|MATCHED|SATI/.test(s)) return MarketplaceListingStatus.ACTIVE;
  return undefined;
}

@Injectable()
export class MarketplaceListingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly pricingSvc: MarketplacePricingService,
    private readonly audit: AuditService,
    @Optional() private readonly publishSvc?: MarketplacePublishService,
    @Optional() private readonly events?: MarketplaceEventsService,
  ) {}

  async listListings(accountId?: string) {
    const rows = await this.prisma.marketplaceListing.findMany({
      where: accountId ? { accountId } : undefined,
      orderBy: [{ isEnabled: 'desc' }, { updatedAt: 'desc' }],
      include: {
        account: { select: { id: true, channel: true, storeName: true, isKillSwitchOn: true } },
        variant: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                status: true,
                intelReviewPending: true,
                pixaReviewPending: true,
              },
            },
            barcodes: { select: { code: true, codeType: true, verified: true } },
          },
        },
        equivalenceGroup: {
          include: {
            variants: {
              select: { id: true, sku: true, salePrice: true, listPrice: true },
            },
          },
        },
      },
    });

    const enriched = await Promise.all(
      rows.map(async (row) => {
        const stock = await this.stockSvc.computeListingStock(row.id);
        const price = this.pricingSvc.computeListingPrice(row);
        const product = row.variant?.product;
        const readinessIssues: string[] = [];
        if (product) {
          if (product.status !== 'ACTIVE') readinessIssues.push('Ürün kartı ACTIVE değil');
          if (product.intelReviewPending || product.pixaReviewPending) {
            readinessIssues.push('Katalog kontrolü bekliyor');
          }
          if (!row.variant?.barcodes.some((b) => b.verified)) {
            readinessIssues.push('Onaylı barkod yok');
          }
        }
        return {
          ...row,
          poolQty: stock.poolQty,
          publishableQty: stock.publishableQty,
          stockBlockedReason: stock.blockedReason,
          computedPrice: price.computedPrice,
          computedListPrice: price.listPrice,
          guardrailStatus: price.guardrailStatus,
          guardrailReason: price.guardrailReason,
          readinessIssues,
        };
      }),
    );

    return enriched;
  }

  async createListing(dto: CreateMarketplaceListingDto, auditCtx: AuditContext, user?: AuthUser) {
    assertMarketplaceGradeAuthorization(dto.allowedGrades, user);
    const hasVariant = Boolean(dto.variantId);
    const hasGroup = Boolean(dto.equivalenceGroupId);
    if (hasVariant === hasGroup) {
      throw new BadRequestException('variantId veya equivalenceGroupId alanlarından tam olarak biri verilmelidir.');
    }

    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: dto.accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${dto.accountId}`);
    }

    if (dto.isEnabled) {
      await this.assertNoDoubleListingConflict(dto.accountId, dto.variantId, dto.equivalenceGroupId);
    }

    const created = await this.prisma.marketplaceListing.create({
      data: {
        accountId: dto.accountId,
        variantId: dto.variantId ?? null,
        equivalenceGroupId: dto.equivalenceGroupId ?? null,
        publishMode: dto.publishMode ?? MarketplacePublishMode.CATALOG_MATCH,
        externalProductId: dto.externalProductId?.trim() || null,
        externalSku: dto.externalSku?.trim() || null,
        externalBarcode: dto.externalBarcode?.trim() || null,
        isEnabled: dto.isEnabled ?? false,
        listingStatus: dto.isEnabled ? MarketplaceListingStatus.ACTIVE : MarketplaceListingStatus.DRAFT,
        allowedGrades:
          dto.allowedGrades && dto.allowedGrades.length > 0
            ? dto.allowedGrades
            : (account.defaultAllowedGrades as QcGrade[]),
        safetyStock: dto.safetyStock ?? account.defaultSafetyStock,
        minAllowedPrice: dto.minAllowedPrice ?? null,
        priceRuleJson: (dto.priceRuleJson as Prisma.InputJsonValue) ?? Prisma.JsonNull,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_CREATE', 'MarketplaceListing', created.id, undefined, {
      accountId: created.accountId,
      variantId: created.variantId,
      equivalenceGroupId: created.equivalenceGroupId,
      isEnabled: created.isEnabled,
    });

    return created;
  }

  async updateListing(id: string, dto: UpdateMarketplaceListingDto, auditCtx: AuditContext, user?: AuthUser) {
    const existing = await this.prisma.marketplaceListing.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Listeleme bulunamadı: ${id}`);
    }
    if (dto.allowedGrades) {
      const addedD = dto.allowedGrades.some(
        (g) => ['D', 'D1', 'D2', 'D3', 'D4', 'D5'].includes(g) && !existing.allowedGrades.includes(g),
      );
      if (addedD || dto.allowedGrades.some((g) => g.startsWith('E'))) {
        assertMarketplaceGradeAuthorization(dto.allowedGrades, user);
      }
    }

    const nextEnabled = dto.isEnabled ?? existing.isEnabled;
    if (nextEnabled) {
      await this.assertNoDoubleListingConflict(
        existing.accountId,
        existing.variantId ?? undefined,
        existing.equivalenceGroupId ?? undefined,
        existing.id,
      );
    }

    const updated = await this.prisma.marketplaceListing.update({
      where: { id },
      data: {
        publishMode: dto.publishMode ?? undefined,
        externalProductId: dto.externalProductId !== undefined ? dto.externalProductId?.trim() || null : undefined,
        externalSku: dto.externalSku !== undefined ? dto.externalSku?.trim() || null : undefined,
        externalBarcode: dto.externalBarcode !== undefined ? dto.externalBarcode?.trim() || null : undefined,
        isEnabled: dto.isEnabled ?? undefined,
        listingStatus:
          dto.isEnabled !== undefined
            ? dto.isEnabled
              ? existing.listingStatus === MarketplaceListingStatus.PENDING_APPROVAL
                ? MarketplaceListingStatus.PENDING_APPROVAL
                : MarketplaceListingStatus.ACTIVE
              : MarketplaceListingStatus.PAUSED
            : undefined,
        allowedGrades: dto.allowedGrades ?? undefined,
        safetyStock: dto.safetyStock ?? undefined,
        minAllowedPrice: dto.minAllowedPrice !== undefined ? dto.minAllowedPrice : undefined,
        priceRuleJson:
          dto.priceRuleJson !== undefined
            ? ((dto.priceRuleJson as Prisma.InputJsonValue) ?? Prisma.JsonNull)
            : undefined,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_UPDATE', 'MarketplaceListing', id, existing, updated);
    return updated;
  }

  /**
   * İlk geçiş eşleştirmesi: Pazaryerindeki mevcut ürünleri barkod / stockCode üzerinden ERP varyant veya
   * TCH-ALT grubuna bağlar.
   */
  /**
   * Bu listelemenin son içerik güncelleme işleri (Trendyol/Hepsiburada/n11): gönderildi mi, pazaryeri kabul etti mi, hata var mı.
   * İşler barkod veya stok kodu ile eşlenir.
   */
  async getContentSyncHistory(listingId: string) {
    const listing = await this.prisma.marketplaceListing.findUnique({ where: { id: listingId } });
    if (!listing) throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);
    const codes = new Set(
      [listing.externalBarcode, listing.externalSku, listing.externalProductId]
        .map((c) => c?.trim().toUpperCase())
        .filter((c): c is string => Boolean(c)),
    );
    const jobs = await this.prisma.marketplaceSyncJob.findMany({
      where: {
        accountId: listing.accountId,
        jobType: { in: ['TRENDYOL_CONTENT_UPDATE', 'HB_PRODUCT_UPDATE', 'N11_PRODUCT_UPDATE'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 60,
    });
    return jobs
      .filter((j) => {
        const summary = (j.payloadSummary ?? {}) as { barcodes?: unknown; skus?: unknown };
        const list = [...(Array.isArray(summary.barcodes) ? summary.barcodes : []), ...(Array.isArray(summary.skus) ? summary.skus : [])];
        return list.some((c) => codes.has(String(c).trim().toUpperCase()));
      })
      .slice(0, 5)
      .map((j) => ({
        id: j.id,
        jobType: j.jobType,
        status: j.status,
        createdAt: j.createdAt,
        externalBatchId: j.externalBatchId,
        error: j.errorSummary,
      }));
  }

  /** Pazaryerinin önerdiği katalog eşleşmesini (ör. Hepsiburada PRE_MATCHED) onaylar ve ilgili listelemelerin durumunu yeniler. */
  async approvePreMatch(accountId: string, merchantSkus: string[], auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.approvePreMatch) {
      throw new BadRequestException(`${account.channel} için katalog eşleşme onayı desteklenmiyor.`);
    }
    const res = await adapter.approvePreMatch(account.id, merchantSkus);
    await this.audit.log(auditCtx, 'MARKETPLACE_PREMATCH_APPROVE', 'MarketplaceAccount', account.id, undefined, {
      merchantSkus,
      approved: res.approved,
    });
    return res;
  }

  /** Mağaza ürünlerinin tamamı sayfa sayfa alınır (en fazla 20 sayfa); aynı sayfa tekrar dönerse durulur. */
  private async fetchAllRemoteProducts(
    accountId: string,
    adapter: ReturnType<AdapterRegistryService['getAdapter']>,
  ) {
    type RemoteProducts = Awaited<ReturnType<NonNullable<typeof adapter.fetchStoreProducts>>>['products'];
    const remoteProducts: RemoteProducts = [];
    let previousKey = '';
    for (let page = 0; page < 20; page += 1) {
      const res = await adapter.fetchStoreProducts!(accountId, { page, size: 100 });
      if (res.products.length === 0) break;
      const first = res.products[0];
      const key = `${first.externalProductId ?? ''}|${first.barcode ?? ''}|${first.stockCode ?? ''}`;
      if (page > 0 && key === previousKey) break;
      previousKey = key;
      remoteProducts.push(...res.products);
      if (res.totalCount != null && remoteProducts.length >= res.totalCount) break;
    }
    return remoteProducts;
  }

  /**
   * ERP kataloğunda karşılığı olmayan pazaryeri ürünlerini taslak ürün kartı olarak ERP'ye aktarır, ardından eşleştirir.
   * Marka: pazaryeri marka eşlemesi → başlıktaki ERP markası → "Pazaryerinden Aktarılan"; kategori: kategori eşlemesi →
   * "Pazaryerinden Aktarılan". Kartlar DRAFT ve zenginleştirme bekliyor işaretlidir; stok ve seri bilgisi oluşturulmaz.
   */
  async importUnmatchedStoreProducts(accountId: string, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchStoreProducts) {
      throw new BadRequestException(`${account.channel} adapter'ı mağaza ürün sorgulamayı desteklemiyor.`);
    }

    const remoteProducts = await this.fetchAllRemoteProducts(account.id, adapter);
    const brands = await this.prisma.brand.findMany({ select: { id: true, name: true } });
    const brandMappings = await this.prisma.marketplaceBrandMapping.findMany({ where: { channel: account.channel } });
    const categoryMappings = await this.prisma.marketplaceCategoryMapping.findMany({ where: { channel: account.channel } });

    let fallbackBrandId: string | undefined;
    let fallbackCategoryId: string | undefined;
    const getFallbackBrand = async () => {
      if (fallbackBrandId) return fallbackBrandId;
      const existing = await this.prisma.brand.findUnique({ where: { name: IMPORT_FALLBACK_BRAND_NAME } });
      fallbackBrandId =
        existing?.id ??
        (await this.prisma.brand.create({ data: { name: IMPORT_FALLBACK_BRAND_NAME, isActive: true } })).id;
      return fallbackBrandId;
    };
    const getFallbackCategory = async () => {
      if (fallbackCategoryId) return fallbackCategoryId;
      const existing = await this.prisma.category.findFirst({
        where: { parentId: null, name: IMPORT_FALLBACK_CATEGORY_NAME },
      });
      fallbackCategoryId =
        existing?.id ?? (await this.prisma.category.create({ data: { name: IMPORT_FALLBACK_CATEGORY_NAME } })).id;
      return fallbackCategoryId;
    };

    const imported: Array<{ title: string; sku: string; barcode: string | null }> = [];
    const skipped: Array<{ title: string; reason: string }> = [];
    let alreadyMatched = 0;
    let learnedBrandMappings = 0;

    for (const item of remoteProducts) {
      const codes = [item.barcode, item.stockCode].filter((v): v is string => Boolean(v?.trim())).map((v) => v.trim());
      if (codes.length === 0) {
        skipped.push({ title: item.title, reason: 'Barkod ve stok kodu yok' });
        continue;
      }
      const matched = await this.prisma.variant.findFirst({
        where: {
          OR: [
            { sku: { in: codes } },
            { sku2: { in: codes } },
            { barcodes: { some: { code: { in: codes } } } },
          ],
        },
        select: { id: true },
      });
      if (matched) {
        alreadyMatched += 1;
        continue;
      }

      const raw = (item.raw ?? {}) as Record<string, unknown>;
      const externalBrandId = raw.brandId != null ? String(raw.brandId) : undefined;
      const externalCategoryId = raw.categoryId != null ? String(raw.categoryId) : undefined;
      const mappedBrandId = externalBrandId
        ? brandMappings.find((m) => m.externalBrandId === externalBrandId)?.brandId
        : undefined;
      const titleBrandId = mappedBrandId ? undefined : findBrandInTitle(item.title, brands);
      const brandId = mappedBrandId ?? titleBrandId ?? (await getFallbackBrand());

      // Başlıktan bulunan ERP markası pazaryeri marka kimliğiyle eşleştirilir; sonraki aktarımlar ve yayınlar bu eşlemeyi kullanır.
      if (titleBrandId && externalBrandId && !brandMappings.some((m) => m.brandId === titleBrandId)) {
        try {
          const created = await this.prisma.marketplaceBrandMapping.create({
            data: { channel: account.channel, brandId: titleBrandId, externalBrandId },
          });
          brandMappings.push(created);
          learnedBrandMappings += 1;
        } catch {
          // Eşzamanlı bir eşleme varsa yoksayılır.
        }
      }
      const categoryId =
        (externalCategoryId
          ? categoryMappings.find((m) => m.externalCategoryId === externalCategoryId)?.categoryId
          : undefined) ?? (await getFallbackCategory());

      const sku = (item.stockCode?.trim() || item.barcode?.trim() || '').slice(0, 100);
      const barcode = item.barcode?.trim() ? normalizeBarcode(item.barcode) : null;
      const images = extractHttpsImages(raw.images);
      const description = htmlToPlainText(typeof raw.description === 'string' ? raw.description : '');
      const vatRate = [0, 1, 10, 20].includes(Number(raw.vatRate)) ? Number(raw.vatRate) : 20;

      try {
        await this.prisma.$transaction(async (tx) => {
          const product = await tx.product.create({
            data: {
              name: item.title,
              description: description || null,
              imageUrl: images[0] ?? null,
              images: images.slice(1),
              brandId,
              categoryId,
              status: 'DRAFT',
              serialPolicy: 'REQUIRED',
              needsEnrichment: true,
              tags: ['pazaryerinden-aktarildi', account.channel.toLowerCase()],
            },
          });
          const variant = await tx.variant.create({
            data: {
              productId: product.id,
              sku,
              name: item.title,
              status: 'DRAFT',
              vatRate,
              salePrice: item.salePrice && item.salePrice > 0 ? item.salePrice : undefined,
              listPrice: item.listPrice && item.listPrice > 0 ? item.listPrice : undefined,
            },
          });
          if (barcode) {
            await tx.productBarcode.create({
              data: {
                variantId: variant.id,
                code: barcode,
                codeType: detectBarcodeType(barcode) as BarcodeType,
                verified: false,
                note: `${account.channel} mağazasından aktarıldı`,
              },
            });
          }
        });
        imported.push({ title: item.title, sku, barcode });
      } catch (err) {
        skipped.push({ title: item.title, reason: err instanceof Error ? err.message : 'Kayıt oluşturulamadı' });
      }
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_IMPORT_UNMATCHED', 'MarketplaceAccount', account.id, undefined, {
      fetched: remoteProducts.length,
      imported: imported.length,
      alreadyMatched,
      skipped: skipped.length,
      learnedBrandMappings,
    });

    // Yeni kartlar artık eşleşir: listelemeler oluşturulur ve pazaryeri durumları yansıtılır.
    const reconcile = imported.length > 0 ? await this.reconcileStoreProducts(accountId, auditCtx) : null;

    return {
      fetched: remoteProducts.length,
      imported: imported.length,
      alreadyMatched,
      skipped,
      importedItems: imported.slice(0, 50),
      learnedBrandMappings,
      linked: reconcile?.matched ?? 0,
    };
  }

  async reconcileStoreProducts(accountId: string, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchStoreProducts) {
      throw new BadRequestException(`${account.channel} adapter'ı mağaza ürün sorgulamayı desteklemiyor.`);
    }

    const remote = { products: await this.fetchAllRemoteProducts(account.id, adapter) };
    let matched = 0;
    const unmatched: Array<{ stockCode?: string; barcode?: string; title: string }> = [];

    for (const item of remote.products) {
      const codeCandidates = [item.barcode, item.stockCode].filter((v): v is string => Boolean(v?.trim()));
      if (codeCandidates.length === 0) {
        unmatched.push({ stockCode: item.stockCode, barcode: item.barcode, title: item.title });
        continue;
      }

      const variant = await this.prisma.variant.findFirst({
        where: {
          OR: [
            { sku: { in: codeCandidates } },
            { sku2: { in: codeCandidates } },
            { barcodes: { some: { code: { in: codeCandidates } } } },
          ],
        },
        select: { id: true, equivalenceGroupId: true },
      });

      if (!variant) {
        unmatched.push({ stockCode: item.stockCode, barcode: item.barcode, title: item.title });
        continue;
      }

      const existing = await this.prisma.marketplaceListing.findFirst({
        where: {
          accountId: account.id,
          ...(variant.equivalenceGroupId
            ? { equivalenceGroupId: variant.equivalenceGroupId }
            : { variantId: variant.id }),
        },
      });

      const remoteStatus = mapRemoteListingStatus(item.status);

      if (existing) {
        // Pazaryerinde görünen ürün ERP'de "Taslak" kalmamalı; ERP'nin bilinçli kapattığı (PAUSED) kayıt ezilmez.
        const adoptRemoteStatus =
          remoteStatus !== undefined && existing.listingStatus !== MarketplaceListingStatus.PAUSED;
        await this.prisma.marketplaceListing.update({
          where: { id: existing.id },
          data: {
            externalProductId: item.externalProductId ?? existing.externalProductId,
            externalSku: item.stockCode ?? existing.externalSku,
            externalBarcode: item.barcode ?? existing.externalBarcode,
            lastSyncedStock: item.quantity ?? existing.lastSyncedStock,
            lastSyncedPrice: item.salePrice ?? existing.lastSyncedPrice,
            ...(adoptRemoteStatus ? { listingStatus: remoteStatus } : {}),
          },
        });
      } else {
        await this.prisma.marketplaceListing.create({
          data: {
            accountId: account.id,
            variantId: variant.equivalenceGroupId ? null : variant.id,
            equivalenceGroupId: variant.equivalenceGroupId ?? null,
            publishMode: MarketplacePublishMode.CATALOG_MATCH,
            externalProductId: item.externalProductId ?? null,
            externalSku: item.stockCode ?? null,
            externalBarcode: item.barcode ?? null,
            listingStatus: remoteStatus ?? MarketplaceListingStatus.DRAFT,
            isEnabled: false,
            allowedGrades: account.defaultAllowedGrades,
            safetyStock: account.defaultSafetyStock,
            lastSyncedStock: item.quantity ?? null,
            lastSyncedPrice: item.salePrice ?? null,
          },
        });
      }
      matched += 1;
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_RECONCILE', 'MarketplaceAccount', account.id, undefined, {
      fetched: remote.products.length,
      matched,
      unmatchedCount: unmatched.length,
    });

    return {
      fetched: remote.products.length,
      matched,
      unmatchedCount: unmatched.length,
      unmatched,
    };
  }

  /**
   * Aynı mağazada bir Variant ile onun bağlı olduğu ProductEquivalenceGroup'un
   * aynı anda aktif (isEnabled=true) olmasını engeller.
   */
  private async assertNoDoubleListingConflict(
    accountId: string,
    variantId?: string,
    equivalenceGroupId?: string,
    excludeListingId?: string,
  ) {
    if (variantId) {
      const variant = await this.prisma.variant.findUnique({
        where: { id: variantId },
        select: { equivalenceGroupId: true },
      });
      const conflict = await this.prisma.marketplaceListing.findFirst({
        where: {
          accountId,
          isEnabled: true,
          id: excludeListingId ? { not: excludeListingId } : undefined,
          OR: [
            { variantId },
            ...(variant?.equivalenceGroupId ? [{ equivalenceGroupId: variant.equivalenceGroupId }] : []),
          ],
        },
      });
      if (conflict) {
        throw new ConflictException(
          'Bu mağazada aynı varyant veya bağlı olduğu TCH-ALT eşdeğerlik grubu zaten aktif olarak yayında (çift listeleme engeli).',
        );
      }
    }

    if (equivalenceGroupId) {
      const groupVariants = await this.prisma.variant.findMany({
        where: { equivalenceGroupId },
        select: { id: true },
      });
      const vIds = groupVariants.map((v) => v.id);
      const conflict = await this.prisma.marketplaceListing.findFirst({
        where: {
          accountId,
          isEnabled: true,
          id: excludeListingId ? { not: excludeListingId } : undefined,
          OR: [
            { equivalenceGroupId },
            ...(vIds.length > 0 ? [{ variantId: { in: vIds } }] : []),
          ],
        },
      });
      if (conflict) {
        throw new ConflictException(
          'Bu mağazada aynı TCH-ALT eşdeğerlik grubu veya grubun bir üye varyantı zaten aktif yayında (çift listeleme engeli).',
        );
      }
    }
  }

  // ── Pixa Tarzı Katalog Yönetimi, Aktarım, Düzenleme Çekmecesi & Manuel/Otomatik Sync ──

  async getPixaCatalog(query: {
    view?: string;
    status?: string;
    search?: string;
    grade?: string;
    page?: number;
    limit?: number;
  }) {
    const view = (query.view || 'general').trim();
    const status = (query.status || 'all').trim();
    const search = (query.search || '').trim().toLowerCase();
    const gradeFilter = query.grade?.trim().toUpperCase() || null;
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(10, Number(query.limit) || 50));

    if (view === 'general') {
      const groupedUnits = await this.prisma.unit.groupBy({
        by: ['variantId', 'qcGrade'],
        where: {
          status: UnitStatus.SELLABLE,
          location: { type: LocationType.SELLABLE_SHELF },
          qcGrade: { notIn: MARKETPLACE_BLOCKED_GRADES },
        },
        _count: { _all: true },
      });

      const qtyByVariant = new Map<string, number>();
      const gradeQtyByVariant = new Map<string, Map<string, number>>();
      for (const g of groupedUnits) {
        if (!g.variantId || g._count._all <= 0 || !g.qcGrade) continue;
        qtyByVariant.set(g.variantId, (qtyByVariant.get(g.variantId) ?? 0) + g._count._all);
        const byGrade = gradeQtyByVariant.get(g.variantId) ?? new Map<string, number>();
        byGrade.set(g.qcGrade, g._count._all);
        gradeQtyByVariant.set(g.variantId, byGrade);
      }

      const sellableVariantIds = Array.from(qtyByVariant.keys());
      const dummyVariants = await this.prisma.variant.findMany({
        where: { dummyStockBalance: { lt: 0 } },
        select: { id: true },
      });
      const targetVariantIds = Array.from(new Set([...sellableVariantIds, ...dummyVariants.map((d) => d.id)]));

      if (targetVariantIds.length === 0) {
        return {
          view: 'general',
          account: null,
          kpis: { totalCatalog: 0, linkedCount: 0, unlinkedCount: 0, closedOutOfStockCount: 0 },
          items: [],
          total: 0,
        };
      }

      const variants = await this.prisma.variant.findMany({
        where: {
          id: { in: targetVariantIds },
          ...(search
            ? {
                OR: [
                  { sku: { contains: search, mode: 'insensitive' } },
                  { name: { contains: search, mode: 'insensitive' } },
                  { product: { name: { contains: search, mode: 'insensitive' } } },
                  { barcodes: { some: { code: { contains: search, mode: 'insensitive' } } } },
                ],
              }
            : {}),
        },
        include: {
          product: {
            select: {
              id: true,
              name: true,
              description: true,
              imageUrl: true,
              images: true,
              status: true,
              isUrgentClearance: true,
              brand: { select: { name: true } },
              category: { select: { id: true, name: true } },
            },
          },
          barcodes: { select: { code: true, codeType: true, verified: true } },
          marketplaceListings: {
            include: {
              account: { select: { id: true, channel: true, storeName: true, isActive: true, isKillSwitchOn: true } },
            },
          },
        },
        orderBy: [{ updatedAt: 'desc' }],
      });

      const items = variants
        .map((v, idx) => {
          const physicalQty = qtyByVariant.get(v.id) ?? 0;
          const dummyQty = v.dummyStockBalance < 0 ? Math.abs(v.dummyStockBalance) : 0;
          const sellableQty = physicalQty + dummyQty;
          const verifiedBarcode = v.barcodes.find((b) => b.verified)?.code ?? v.barcodes[0]?.code ?? null;
          const activeChannels = v.marketplaceListings.map((l) => ({
            listingId: l.id,
            accountId: l.accountId,
            channel: l.account.channel,
            storeName: l.account.storeName,
            listingStatus: l.listingStatus,
            isEnabled: l.isEnabled,
            externalProductId: l.externalProductId,
          }));
          const connectedChannelCount = activeChannels.filter(
            (ch) => ch.isEnabled && (ch.listingStatus === MarketplaceListingStatus.ACTIVE || ch.listingStatus === MarketplaceListingStatus.PENDING_APPROVAL),
          ).length;

          return {
            id: v.id,
            variantId: v.id,
            listingId: null as string | null,
            shortId: String(100000 + idx + 1),
            productId: v.productId,
            isUrgentClearance: Boolean(v.product.isUrgentClearance),
            productName: v.product.name,
            variantName: v.name,
            brandName: v.product.brand?.name ?? null,
            categoryName: v.product.category?.name ?? null,
            description: v.product.description ?? '',
            imageUrl: v.product.imageUrl || v.product.images?.[0] || null,
            images: [v.product.imageUrl, ...(v.product.images ?? [])].filter((u): u is string => Boolean(u?.trim())),
            sku: v.sku,
            barcode: verifiedBarcode,
            sellableQty,
            physicalQty,
            gradeBreakdown: toGradeBreakdown(gradeQtyByVariant.get(v.id)),
            dummyStockBalance: v.dummyStockBalance,
            listPrice: Number(v.listPrice ?? v.salePrice ?? 0),
            salePrice: Number(v.salePrice ?? v.listPrice ?? 0),
            activeChannels,
            connectedChannelCount,
          };
        })
        .filter((it) => it.sellableQty > 0);

      const availableGrades = collectGrades(items.map((it) => it.gradeBreakdown));
      const filteredItems = gradeFilter
        ? items.filter((it) => it.gradeBreakdown.some((g) => g.grade === gradeFilter))
        : items;

      const start = (page - 1) * limit;
      return {
        view: 'general',
        account: null,
        availableGrades,
        kpis: {
          totalCatalog: filteredItems.length,
          linkedCount: filteredItems.filter((i) => i.connectedChannelCount > 0).length,
          unlinkedCount: filteredItems.filter((i) => i.connectedChannelCount === 0).length,
          closedOutOfStockCount: 0,
        },
        items: filteredItems.slice(start, start + limit),
        total: filteredItems.length,
      };
    }

    // Platform Kataloğu (view = accountId)
    const account = await this.prisma.marketplaceAccount.findUnique({
      where: { id: view },
      select: { id: true, channel: true, storeName: true, isActive: true, isKillSwitchOn: true },
    });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${view}`);
    }

    const listings = await this.prisma.marketplaceListing.findMany({
      where: { accountId: account.id },
      orderBy: [{ isEnabled: 'desc' }, { updatedAt: 'desc' }],
      include: {
        account: { select: { id: true, channel: true, storeName: true, isActive: true, isKillSwitchOn: true } },
        variant: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                description: true,
                imageUrl: true,
                images: true,
                status: true,
                isUrgentClearance: true,
                brand: { select: { name: true } },
                category: { select: { id: true, name: true } },
              },
            },
            barcodes: { select: { code: true, codeType: true, verified: true } },
          },
        },
        equivalenceGroup: {
          include: {
            variants: { select: { id: true, sku: true, salePrice: true, listPrice: true } },
          },
        },
      },
    });

    const computedAll = await Promise.all(
      listings.map(async (row, idx) => {
        const stock = await this.stockSvc.computeListingStock(row.id);
        const gradeBreakdown = await this.listingGradeBreakdown(row);
        const price = this.pricingSvc.computeListingPrice(row);
        const custom = (row.customPayloadJson ?? {}) as Record<string, unknown>;
        const product = row.variant?.product;
        const verifiedBarcode = row.variant?.barcodes.find((b) => b.verified)?.code ?? row.variant?.barcodes[0]?.code ?? null;
        const effectiveTitle = (typeof custom.title === 'string' && custom.title.trim()) || product?.name || row.equivalenceGroup?.canonicalName || 'Ürün';
        const effectiveImages = Array.isArray(custom.images) && custom.images.length > 0
          ? custom.images.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
          : [product?.imageUrl, ...(product?.images ?? [])].filter((u): u is string => Boolean(u?.trim()));
        const isClosed = stock.publishableQty === 0 || row.listingStatus === MarketplaceListingStatus.PAUSED;
        // Yalnızca pazaryerinde canlı doğrulanmış (ACTIVE) ürün "bağlı" sayılır; onay bekleyen/reddedilen sayılmaz.
        const isLinked =
          stock.publishableQty > 0 && row.isEnabled && row.listingStatus === MarketplaceListingStatus.ACTIVE;

        return {
          id: row.id,
          listingId: row.id,
          variantId: row.variantId,
          shortId: String(90000 + idx + 1),
          productId: product?.id ?? null,
          isUrgentClearance: Boolean(product?.isUrgentClearance),
          productName: effectiveTitle,
          variantName: row.variant?.name ?? '',
          brandName: product?.brand?.name ?? null,
          categoryName: product?.category?.name ?? null,
          description: (typeof custom.description === 'string' && custom.description.trim()) || product?.description || '',
          imageUrl: effectiveImages[0] ?? null,
          images: effectiveImages,
          sku:
            pickChannelCode(row.account?.channel, row.variant?.barcodes) ||
            row.externalSku ||
            row.variant?.sku ||
            row.equivalenceGroup?.altCode ||
            '—',
          barcode: row.externalBarcode || verifiedBarcode,
          externalProductId: row.externalProductId,
          externalSku: row.externalSku,
          sellableQty: stock.publishableQty,
          poolQty: stock.poolQty,
          gradeBreakdown,
          dummyStockBalance: row.variant?.dummyStockBalance ?? 0,
          listPrice: price.listPrice,
          salePrice: price.computedPrice,
          listingStatus: row.listingStatus,
          isEnabled: row.isEnabled,
          autoSyncOnEdit: row.autoSyncOnEdit,
          lastSyncedStock: row.lastSyncedStock,
          lastSyncedPrice: row.lastSyncedPrice != null ? Number(row.lastSyncedPrice) : null,
          lastSyncedAt: row.lastSyncedAt,
          lastError: row.lastError,
          isClosed,
          isLinked,
        };
      }),
    );

    const kpis = {
      totalCatalog: computedAll.filter((it) => it.sellableQty > 0 && !it.isClosed).length,
      linkedCount: computedAll.filter((it) => it.isLinked).length,
      unlinkedCount: computedAll.filter((it) => it.sellableQty > 0 && !it.isLinked && !it.isClosed).length,
      closedOutOfStockCount: computedAll.filter((it) => it.isClosed).length,
    };

    const availableGrades = collectGrades(computedAll.map((it) => it.gradeBreakdown));
    const filtered = computedAll.filter((it) => {
      if (status === 'closed') {
        if (!it.isClosed) return false;
      } else {
        // KRİTİK KURAL: Stok 0 olan veya kapatılan ürünler aktif platform kataloğunda GÖZÜKMEZ!
        if (it.sellableQty <= 0 || it.isClosed) return false;
        if (status === 'linked' && !it.isLinked) return false;
        if (status === 'unlinked' && it.isLinked) return false;
      }
      if (gradeFilter && !it.gradeBreakdown.some((g) => g.grade === gradeFilter)) return false;
      if (search) {
        const hay = `${it.productName} ${it.sku} ${it.barcode ?? ''} ${it.externalProductId ?? ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const start = (page - 1) * limit;
    return {
      view: account.id,
      account,
      availableGrades,
      kpis,
      items: filtered.slice(start, start + limit),
      total: filtered.length,
    };
  }

  /** Bir platform listesinin, izin verilen derecelerdeki fiziksel stok dağılımı (derece → adet). */
  private async listingGradeBreakdown(listing: {
    variantId: string | null;
    equivalenceGroupId: string | null;
    allowedGrades?: QcGrade[];
  }): Promise<GradeQty[]> {
    const allowed = listing.allowedGrades ?? [];
    const grades = marketplaceSellableGrades(allowed.length > 0 ? allowed : ['A', 'B']);
    const rows = await this.prisma.unit.groupBy({
      by: ['qcGrade'],
      where: {
        status: UnitStatus.SELLABLE,
        qcGrade: { in: grades },
        location: { type: LocationType.SELLABLE_SHELF },
        ...(listing.equivalenceGroupId
          ? { variant: { equivalenceGroupId: listing.equivalenceGroupId } }
          : { variantId: listing.variantId ?? '__none__' }),
      },
      _count: { _all: true },
    });
    const byGrade = new Map<string, number>();
    for (const r of rows) {
      if (r.qcGrade) byGrade.set(r.qcGrade, r._count._all);
    }
    return toGradeBreakdown(byGrade);
  }

  /** Bir varyantın ya da platform listesinin, kalite derecesine göre seri numaralı stok kalemlerini döner. */
  async getCatalogStockUnits(query: { variantId?: string; listingId?: string; grade?: string }) {
    let scope: Prisma.UnitWhereInput;
    let grades: QcGrade[];

    if (query.listingId) {
      const listing = await this.prisma.marketplaceListing.findUnique({
        where: { id: query.listingId },
        select: { variantId: true, equivalenceGroupId: true, allowedGrades: true },
      });
      if (!listing) {
        throw new NotFoundException(`Listeleme bulunamadı: ${query.listingId}`);
      }
      grades = marketplaceSellableGrades(listing.allowedGrades.length > 0 ? listing.allowedGrades : ['A', 'B']);
      scope = listing.equivalenceGroupId
        ? { variant: { equivalenceGroupId: listing.equivalenceGroupId } }
        : { variantId: listing.variantId ?? '__none__' };
    } else if (query.variantId) {
      grades = marketplaceSellableGrades(Object.values(QcGrade));
      scope = { variantId: query.variantId };
    } else {
      throw new BadRequestException('variantId veya listingId zorunludur.');
    }

    const gradeFilter = query.grade?.trim().toUpperCase();
    const where: Prisma.UnitWhereInput = {
      ...scope,
      status: UnitStatus.SELLABLE,
      location: { type: LocationType.SELLABLE_SHELF },
      qcGrade: { in: gradeFilter ? grades.filter((g) => g === gradeFilter) : grades },
    };

    const [total, units] = await Promise.all([
      this.prisma.unit.count({ where }),
      this.prisma.unit.findMany({
        where,
        take: 500,
        orderBy: [{ qcGrade: 'asc' }, { erpSerial: 'asc' }],
        select: {
          id: true,
          erpSerial: true,
          barcodeCode: true,
          qcGrade: true,
          conditionTag: true,
          qcCompletedAt: true,
          location: { select: { code: true } },
          variant: { select: { sku: true, name: true } },
        },
      }),
    ]);

    return {
      total,
      items: units.map((u) => ({
        unitId: u.id,
        erpSerial: u.erpSerial,
        barcode: u.barcodeCode,
        grade: u.qcGrade,
        conditionTag: u.conditionTag,
        locationCode: u.location?.code ?? null,
        variantSku: u.variant?.sku ?? null,
        variantName: u.variant?.name ?? null,
        qcCompletedAt: u.qcCompletedAt,
      })),
    };
  }

  async bulkTransferToCatalogs(
    dto: {
      variantIds: string[];
      targetAccountIds: string[];
      options?: {
        copyAll?: boolean;
        copyTitle?: boolean;
        copyPrices?: boolean;
        copyDescription?: boolean;
        copyImages?: boolean;
      };
    },
    auditCtx: AuditContext,
  ) {
    const variantIds = Array.from(new Set(dto.variantIds ?? [])).filter(Boolean);
    const targetAccountIds = Array.from(new Set(dto.targetAccountIds ?? [])).filter(Boolean);
    if (variantIds.length === 0 || targetAccountIds.length === 0) {
      throw new BadRequestException('En az bir ürün ve en az bir hedef platform seçilmelidir.');
    }

    const opts = dto.options ?? {};
    const copyTitle = Boolean(opts.copyAll || opts.copyTitle);
    const copyPrices = Boolean(opts.copyAll || opts.copyPrices);
    const copyDescription = Boolean(opts.copyAll || opts.copyDescription);
    const copyImages = Boolean(opts.copyAll || opts.copyImages);
    if (!copyTitle && !copyPrices && !copyDescription && !copyImages) {
      throw new BadRequestException('Aktarılacak en az bir ürün verisi seçilmelidir.');
    }

    const [variants, accounts] = await Promise.all([
      this.prisma.variant.findMany({
        where: { id: { in: variantIds } },
        include: {
          product: { select: { id: true, name: true, description: true, imageUrl: true, images: true } },
          barcodes: { select: { code: true, verified: true } },
        },
      }),
      this.prisma.marketplaceAccount.findMany({
        where: { id: { in: targetAccountIds } },
      }),
    ]);

    let createdCount = 0;
    let updatedCount = 0;
    const affectedListingIds: string[] = [];

    for (const variant of variants) {
      const verifiedBarcode = variant.barcodes.find((b) => b.verified)?.code ?? variant.barcodes[0]?.code ?? null;
      const allImages = [variant.product.imageUrl, ...(variant.product.images ?? [])].filter((u): u is string => Boolean(u?.trim()));

      for (const account of accounts) {
        const existing = await this.prisma.marketplaceListing.findFirst({
          where: { accountId: account.id, variantId: variant.id },
        });

        const existingCustom = ((existing?.customPayloadJson ?? {}) as Record<string, unknown>) || {};
        const nextCustom: Record<string, unknown> = { ...existingCustom };
        if (copyTitle) nextCustom.title = variant.product.name;
        if (copyDescription) nextCustom.description = variant.product.description || variant.product.name;
        if (copyImages) nextCustom.images = allImages;

        const existingPriceRule = ((existing?.priceRuleJson ?? {}) as PriceRuleConfig) || {};
        const nextPriceRule: PriceRuleConfig = { ...existingPriceRule };
        if (copyPrices) {
          if (variant.salePrice != null && Number(variant.salePrice) > 0) {
            nextPriceRule.manualOverridePrice = Number(variant.salePrice);
          }
          if (variant.listPrice != null && Number(variant.listPrice) > 0) {
            nextPriceRule.manualOverrideListPrice = Number(variant.listPrice);
          }
        }

        if (existing) {
          const updated = await this.prisma.marketplaceListing.update({
            where: { id: existing.id },
            data: {
              customPayloadJson: nextCustom as Prisma.InputJsonValue,
              priceRuleJson: nextPriceRule as Prisma.InputJsonValue,
              externalBarcode: existing.externalBarcode || verifiedBarcode,
              ...(existing.listingStatus === MarketplaceListingStatus.PAUSED
                ? { listingStatus: MarketplaceListingStatus.DRAFT, isEnabled: false }
                : {}),
            },
          });
          updatedCount += 1;
          affectedListingIds.push(updated.id);
        } else {
          const created = await this.prisma.marketplaceListing.create({
            data: {
              accountId: account.id,
              variantId: variant.id,
              publishMode: MarketplacePublishMode.CATALOG_MATCH,
              externalBarcode: verifiedBarcode,
              isEnabled: false,
              listingStatus: MarketplaceListingStatus.DRAFT,
              allowedGrades: account.defaultAllowedGrades as QcGrade[],
              safetyStock: account.defaultSafetyStock,
              customPayloadJson: nextCustom as Prisma.InputJsonValue,
              priceRuleJson: nextPriceRule as Prisma.InputJsonValue,
            },
          });
          createdCount += 1;
          affectedListingIds.push(created.id);
        }
      }
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_CATALOG_BULK_TRANSFER', 'MarketplaceListing', 'BULK', undefined, {
      variantCount: variants.length,
      accountCount: accounts.length,
      createdCount,
      updatedCount,
    });

    return { createdCount, updatedCount, listingIds: affectedListingIds };
  }

  async bulkPublishListings(
    dto: { listingIds: string[]; softLaunchZeroStock?: boolean },
    auditCtx: AuditContext,
  ) {
    const listingIds = Array.from(new Set(dto.listingIds ?? [])).filter(Boolean);
    if (listingIds.length === 0) {
      throw new BadRequestException('Satışa açılacak en az bir listeleme seçilmelidir.');
    }

    const succeeded: string[] = [];
    const failed: Array<{ listingId: string; error: string }> = [];

    for (const id of listingIds) {
      try {
        if (!this.publishSvc) {
          throw new BadRequestException('Yayın servisi hazır değil.');
        }
        await this.publishSvc.publishListing(id, auditCtx, {
          softLaunchZeroStock: Boolean(dto.softLaunchZeroStock),
        });
        succeeded.push(id);
      } catch (err) {
        failed.push({
          listingId: id,
          error: err instanceof Error ? err.message : 'Satışa açma başarısız',
        });
      }
    }

    return { succeeded, failed };
  }

  async bulkPauseListings(dto: { listingIds: string[] }, auditCtx: AuditContext) {
    const listingIds = Array.from(new Set(dto.listingIds ?? [])).filter(Boolean);
    if (listingIds.length === 0) {
      throw new BadRequestException('Satışa kapatılacak en az bir listeleme seçilmelidir.');
    }

    const paused: string[] = [];
    for (const id of listingIds) {
      const listing = await this.prisma.marketplaceListing.findUnique({
        where: { id },
        include: { account: true, variant: { include: { barcodes: true } }, equivalenceGroup: true },
      });
      if (!listing) continue;

      const barcode = pickListingBarcode(listing.externalBarcode, listing.variant?.barcodes);
      const sku = resolveMarketplaceSku(listing, barcode);
      if (sku) {
        try {
          const adapter = this.registry.getAdapter(listing.account.channel);
          if (adapter.pushStockBatch) {
            await adapter.pushStockBatch(
              listing.accountId,
              [{ externalSku: sku, barcode, quantity: 0 }],
              `pause:${listing.id}:${Date.now()}`,
            );
          }
        } catch {
          // Adaptör hatası olsa bile yerel katalogda kapatılır
        }
      }

      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: {
          isEnabled: false,
          listingStatus: MarketplaceListingStatus.PAUSED,
          lastSyncedStock: 0,
          lastSyncedAt: new Date(),
        },
      });
      paused.push(id);
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_CATALOG_BULK_PAUSE', 'MarketplaceListing', 'BULK', undefined, {
      pausedCount: paused.length,
    });

    return { pausedCount: paused.length, listingIds: paused };
  }

  async updateInlinePrice(
    dto: { variantId?: string; listingId?: string; listPrice?: number; salePrice?: number; syncNow?: boolean },
    auditCtx: AuditContext,
  ) {
    if (dto.listingId) {
      const listing = await this.prisma.marketplaceListing.findUnique({ where: { id: dto.listingId } });
      if (!listing) throw new NotFoundException(`Listeleme bulunamadı: ${dto.listingId}`);

      const rule = ((listing.priceRuleJson ?? {}) as PriceRuleConfig) || {};
      const nextRule: PriceRuleConfig = {
        ...rule,
        ...(typeof dto.salePrice === 'number' && dto.salePrice > 0 ? { manualOverridePrice: dto.salePrice } : {}),
        ...(typeof dto.listPrice === 'number' && dto.listPrice > 0 ? { manualOverrideListPrice: dto.listPrice } : {}),
      };

      const updated = await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: { priceRuleJson: nextRule as Prisma.InputJsonValue },
      });

      let synced = false;
      let syncError: string | null = null;
      if ((dto.syncNow ?? updated.autoSyncOnEdit) && updated.isEnabled) {
        try {
          await this.pricingSvc.syncListingPrice(updated.id, auditCtx, { forceApprove: true });
          synced = true;
        } catch (err) {
          syncError = err instanceof Error ? err.message : 'Fiyat senkronizasyon hatası';
        }
      }

      return { ok: true, listingId: updated.id, synced, syncError };
    }

    if (dto.variantId) {
      const variant = await this.prisma.variant.findUnique({ where: { id: dto.variantId } });
      if (!variant) throw new NotFoundException(`Varyant bulunamadı: ${dto.variantId}`);

      await this.prisma.variant.update({
        where: { id: variant.id },
        data: {
          ...(typeof dto.salePrice === 'number' && dto.salePrice > 0 ? { salePrice: dto.salePrice } : {}),
          ...(typeof dto.listPrice === 'number' && dto.listPrice > 0 ? { listPrice: dto.listPrice } : {}),
        },
      });

      const activeListings = await this.prisma.marketplaceListing.findMany({
        where: { variantId: variant.id, isEnabled: true, autoSyncOnEdit: true },
        select: { id: true },
      });
      for (const al of activeListings) {
        try {
          await this.pricingSvc.syncListingPrice(al.id, auditCtx, { forceApprove: true });
        } catch {
          // Lokal fiyat güncellemesi korunur; adaptör hatası listing.lastError'a düşer
        }
      }
      return { ok: true, variantId: variant.id, syncedListings: activeListings.length };
    }

    throw new BadRequestException('listingId veya variantId zorunludur.');
  }

  async getListingPayloadDetails(listingId: string) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: {
        account: { select: { id: true, channel: true, storeName: true, isActive: true, isKillSwitchOn: true } },
        variant: {
          include: {
            product: { include: { brand: true, category: true } },
            barcodes: true,
          },
        },
        equivalenceGroup: {
          include: {
            variants: {
              include: {
                product: { include: { brand: true, category: true } },
                barcodes: true,
              },
            },
          },
        },
      },
    });
    if (!listing) throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);

    const refVariant = listing.variant ?? listing.equivalenceGroup?.variants[0];
    const product = refVariant?.product;
    const custom = (listing.customPayloadJson ?? {}) as Record<string, unknown>;
    const price = this.pricingSvc.computeListingPrice(listing);
    const stock = await this.stockSvc.computeListingStock(listing.id);
    const verifiedBarcode = refVariant?.barcodes.find((b) => b.verified)?.code ?? refVariant?.barcodes[0]?.code ?? '';
    const defaultImages = [product?.imageUrl, ...(product?.images ?? [])].filter((u): u is string => Boolean(u?.trim()));
    const effectiveImages = Array.isArray(custom.images)
      ? custom.images.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
      : defaultImages;

    const validation = this.publishSvc ? await this.publishSvc.validateListingForPublish(listing.id) : null;

    return {
      id: listing.id,
      account: listing.account,
      listingStatus: listing.listingStatus,
      isEnabled: listing.isEnabled,
      publishMode: listing.publishMode,
      autoSyncOnEdit: listing.autoSyncOnEdit,
      title: (typeof custom.title === 'string' && custom.title) || product?.name || '',
      shortDescription: (typeof custom.shortDescription === 'string' && custom.shortDescription) || '',
      description: (typeof custom.description === 'string' && custom.description) || product?.description || '',
      images: effectiveImages,
      externalSku: listing.externalSku || refVariant?.sku || '',
      externalBarcode: listing.externalBarcode || verifiedBarcode,
      externalProductId: listing.externalProductId || '',
      listPrice: price.listPrice,
      salePrice: price.computedPrice,
      minAllowedPrice: listing.minAllowedPrice != null ? Number(listing.minAllowedPrice) : null,
      safetyStock: listing.safetyStock,
      allowedGrades: listing.allowedGrades,
      poolQty: stock.poolQty,
      publishableQty: stock.publishableQty,
      lastSyncedStock: listing.lastSyncedStock,
      lastSyncedPrice: listing.lastSyncedPrice != null ? Number(listing.lastSyncedPrice) : null,
      lastSyncedAt: listing.lastSyncedAt,
      lastError: listing.lastError,
      brandName: product?.brand?.name ?? null,
      categoryName: product?.category?.name ?? null,
      validation,
    };
  }

  async updateListingPayload(
    listingId: string,
    dto: {
      title?: string;
      shortDescription?: string;
      description?: string;
      images?: string[];
      externalSku?: string;
      externalBarcode?: string;
      externalProductId?: string;
      listPrice?: number;
      salePrice?: number;
      minAllowedPrice?: number | null;
      safetyStock?: number;
      allowedGrades?: QcGrade[];
      publishMode?: MarketplacePublishMode;
      autoSyncOnEdit?: boolean;
    },
    auditCtx: AuditContext,
    user?: AuthUser,
  ) {
    const existing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: { account: true },
    });
    if (!existing) throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);

    if (Array.isArray(dto.allowedGrades) && dto.allowedGrades.length > 0) {
      const addedD = dto.allowedGrades.some(
        (g) => ['D', 'D1', 'D2', 'D3', 'D4', 'D5'].includes(g) && !existing.allowedGrades.includes(g),
      );
      if (addedD || dto.allowedGrades.some((g) => g.startsWith('E'))) {
        assertMarketplaceGradeAuthorization(dto.allowedGrades, user);
      }
    }

    const prevCustom = ((existing.customPayloadJson ?? {}) as Record<string, unknown>) || {};
    const nextCustom: Record<string, unknown> = {
      ...prevCustom,
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.shortDescription !== undefined ? { shortDescription: dto.shortDescription.trim() } : {}),
      ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
      ...(Array.isArray(dto.images) ? { images: dto.images.map((u) => u.trim()).filter(Boolean) } : {}),
    };

    const prevRule = ((existing.priceRuleJson ?? {}) as PriceRuleConfig) || {};
    const nextRule: PriceRuleConfig = {
      ...prevRule,
      ...(typeof dto.salePrice === 'number' && dto.salePrice > 0 ? { manualOverridePrice: dto.salePrice } : {}),
      ...(typeof dto.listPrice === 'number' && dto.listPrice > 0 ? { manualOverrideListPrice: dto.listPrice } : {}),
    };

    const updated = await this.prisma.marketplaceListing.update({
      where: { id: existing.id },
      data: {
        customPayloadJson: nextCustom as Prisma.InputJsonValue,
        priceRuleJson: nextRule as Prisma.InputJsonValue,
        ...(dto.externalSku !== undefined ? { externalSku: dto.externalSku.trim() || null } : {}),
        ...(dto.externalBarcode !== undefined ? { externalBarcode: dto.externalBarcode.trim() || null } : {}),
        ...(dto.externalProductId !== undefined ? { externalProductId: dto.externalProductId.trim() || null } : {}),
        ...(dto.minAllowedPrice !== undefined ? { minAllowedPrice: dto.minAllowedPrice } : {}),
        ...(dto.safetyStock !== undefined ? { safetyStock: Math.max(0, Math.floor(Number(dto.safetyStock))) } : {}),
        ...(Array.isArray(dto.allowedGrades) && dto.allowedGrades.length > 0 ? { allowedGrades: dto.allowedGrades } : {}),
        ...(dto.publishMode !== undefined ? { publishMode: dto.publishMode } : {}),
        ...(dto.autoSyncOnEdit !== undefined ? { autoSyncOnEdit: dto.autoSyncOnEdit } : {}),
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_PAYLOAD_UPDATE', 'MarketplaceListing', updated.id, undefined, {
      autoSyncOnEdit: updated.autoSyncOnEdit,
      isEnabled: updated.isEnabled,
    });

    let syncResults: Record<string, unknown> | null = null;
    if (updated.isEnabled && updated.autoSyncOnEdit) {
      syncResults = await this.syncListingNow(updated.id, { syncStock: true, syncPrice: true, syncContent: true }, auditCtx);
    }

    return { listing: updated, autoSynced: Boolean(syncResults), syncResults };
  }

  /**
   * Ürün kartı değişince (başlık, açıklama, görsel) bu ürünün açık ve "düzenlemede otomatik güncelle" işaretli
   * listelemelerine içerik gönderir. Bir listelemedeki hata diğerlerini ve kart kaydını etkilemez.
   */
  async syncProductContent(
    productId: string,
    auditCtx: AuditContext,
    changed?: { title?: boolean; description?: boolean; images?: boolean },
  ) {
    if (!this.publishSvc) return { attempted: 0, succeeded: 0, errors: [] as string[] };
    const listings = await this.prisma.marketplaceListing.findMany({
      where: {
        isEnabled: true,
        autoSyncOnEdit: true,
        listingStatus: MarketplaceListingStatus.ACTIVE,
        account: { isActive: true, isKillSwitchOn: false },
        OR: [
          { variant: { productId } },
          { equivalenceGroup: { variants: { some: { productId } } } },
        ],
      },
      include: { account: { select: { channel: true } } },
    });

    let succeeded = 0;
    const errors: string[] = [];
    for (const l of listings) {
      // Ürün kartında yeni düzenlenen alanlar, listelemede daha önce kopyalanmış eski değerlerin yerine geçer.
      if (changed && (changed.title || changed.description || changed.images)) {
        const custom = { ...(((l.customPayloadJson ?? {}) as Record<string, unknown>) || {}) };
        let dirty = false;
        for (const [flag, key] of [['title', 'title'], ['description', 'description'], ['images', 'images']] as const) {
          if (changed[flag] && key in custom) {
            delete custom[key];
            dirty = true;
          }
        }
        if (dirty) {
          await this.prisma.marketplaceListing.update({
            where: { id: l.id },
            data: { customPayloadJson: custom as Prisma.InputJsonValue },
          });
        }
      }
      let adapter: ReturnType<AdapterRegistryService['getAdapter']>;
      try {
        adapter = this.registry.getAdapter(l.account.channel);
      } catch {
        continue;
      }
      if (!adapter.updateProductsBatch) continue;
      try {
        await this.publishSvc.updateListingContent(l.id, auditCtx);
        succeeded += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'İçerik güncelleme hatası';
        errors.push(`${l.id}: ${msg}`);
        await this.prisma.marketplaceListing
          .update({ where: { id: l.id }, data: { lastError: `İçerik güncellenemedi: ${msg}` } })
          .catch(() => undefined);
      }
    }
    return { attempted: listings.length, succeeded, errors };
  }

  async syncListingNow(
    listingId: string,
    opts: { syncStock?: boolean; syncPrice?: boolean; syncContent?: boolean; syncAttributes?: boolean },
    auditCtx: AuditContext,
  ) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: { account: true, variant: { include: { product: true } } },
    });
    if (!listing) throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);

    const doStock = opts.syncStock !== false;
    const doPrice = opts.syncPrice !== false;
    const doContent = Boolean(opts.syncContent);

    const results: Record<string, unknown> = {};
    if (doStock && listing.isEnabled) {
      try {
        results.stock = await this.stockSvc.syncListingStock(listing.id, auditCtx);
      } catch (err) {
        results.stockError = err instanceof Error ? err.message : 'Stok senkron hatası';
      }
    }
    if (doPrice && listing.isEnabled) {
      try {
        results.price = await this.pricingSvc.syncListingPrice(listing.id, auditCtx, { forceApprove: true });
      } catch (err) {
        results.priceError = err instanceof Error ? err.message : 'Fiyat senkron hatası';
      }
    }
    if (doContent && listing.isEnabled && this.publishSvc) {
      try {
        const adapter = this.registry.getAdapter(listing.account.channel);
        // Pazaryerinde var olan ürünün içeriği güncellenir; destek yoksa eski yayın akışı denenir.
        results.content = adapter.updateProductsBatch
          ? await this.publishSvc.updateListingContent(listing.id, auditCtx, { includeAttributes: Boolean(opts.syncAttributes) })
          : await this.publishSvc.publishListing(listing.id, auditCtx);
      } catch (err) {
        results.contentError = err instanceof Error ? err.message : 'İçerik güncelleme hatası';
      }
    }

    const sku = listing.externalSku || listing.variant?.sku || listing.id;
    this.events?.emit({
      type: 'LISTING_SYNCED',
      channel: listing.account.channel,
      accountId: listing.accountId,
      storeName: listing.account.storeName,
      listingId: listing.id,
      title: 'Pazaryeri Güncellendi',
      message: `${sku} (${listing.account.storeName} · ${listing.account.channel}) stok/fiyat/içerik bilgileri senkronize edildi.`,
    });

    return { ok: true, listingId: listing.id, results };
  }

  async updateGeneralProductContent(
    variantId: string,
    dto: {
      title?: string;
      description?: string;
      images?: string[];
      listPrice?: number;
      salePrice?: number;
      syncActiveListings?: boolean;
    },
    auditCtx: AuditContext,
  ) {
    const variant = await this.prisma.variant.findUnique({
      where: { id: variantId },
      include: { product: true },
    });
    if (!variant) {
      throw new NotFoundException(`Varyant bulunamadı: ${variantId}`);
    }

    const cleanImages = Array.isArray(dto.images)
      ? dto.images.map((u) => u.trim()).filter(Boolean)
      : undefined;

    await this.prisma.product.update({
      where: { id: variant.productId },
      data: {
        ...(dto.title !== undefined && dto.title.trim() ? { name: dto.title.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
        ...(cleanImages !== undefined
          ? {
              imageUrl: cleanImages[0] ?? null,
              images: cleanImages.slice(1),
            }
          : {}),
      },
    });

    if ((typeof dto.salePrice === 'number' && dto.salePrice > 0) || (typeof dto.listPrice === 'number' && dto.listPrice > 0)) {
      await this.prisma.variant.update({
        where: { id: variant.id },
        data: {
          ...(typeof dto.salePrice === 'number' && dto.salePrice > 0 ? { salePrice: dto.salePrice } : {}),
          ...(typeof dto.listPrice === 'number' && dto.listPrice > 0 ? { listPrice: dto.listPrice } : {}),
        },
      });
    }

    await this.audit.log(auditCtx, 'MARKETPLACE_GENERAL_PRODUCT_UPDATE', 'Variant', variant.id, undefined, {
      productId: variant.productId,
      syncActiveListings: dto.syncActiveListings !== false,
    });

    let syncedListings = 0;
    if (dto.syncActiveListings !== false) {
      const activeListings = await this.prisma.marketplaceListing.findMany({
        where: { variantId: variant.id, isEnabled: true, autoSyncOnEdit: true },
        select: { id: true },
      });
      for (const al of activeListings) {
        try {
          await this.syncListingNow(al.id, { syncStock: false, syncPrice: true, syncContent: true }, auditCtx);
          syncedListings += 1;
        } catch {
          // Yerel güncelleme korunur; adaptör hataları listing üzerinde loglanır
        }
      }
    }

    return { ok: true, variantId: variant.id, productId: variant.productId, syncedListings };
  }

  /**
   * Dummy stok bakiyesi ayarlar.
   * Örnek: quantity = 5 verildiğinde variant.dummyStockBalance = -5 olur ve pazaryerlerine +5 satışa açık stok olarak yansır.
   */
  async setDummyStock(
    variantId: string,
    quantity: number,
    userId: string | undefined,
    auditCtx: AuditContext,
  ) {
    if (!variantId) {
      throw new BadRequestException('variantId zorunludur.');
    }
    const parsedQty = Number(quantity);
    if (!Number.isInteger(parsedQty) || parsedQty < 0 || parsedQty > 10000) {
      throw new BadRequestException('Dummy stok adedi 0 ile 10000 arasında tam sayı olmalıdır.');
    }

    const variant = await this.prisma.variant.findUnique({
      where: { id: variantId },
      select: { id: true, sku: true, equivalenceGroupId: true, dummyStockBalance: true },
    });
    if (!variant) {
      throw new NotFoundException(`Varyant bulunamadı: ${variantId}`);
    }

    const nextBalance = parsedQty > 0 ? -parsedQty : 0;
    const updated = await this.prisma.variant.update({
      where: { id: variant.id },
      data: {
        dummyStockBalance: nextBalance,
        dummyStockUpdatedAt: new Date(),
        dummyStockUpdatedById: userId ?? null,
      },
      select: {
        id: true,
        sku: true,
        dummyStockBalance: true,
        dummyStockUpdatedAt: true,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_DUMMY_STOCK_SET', 'Variant', variant.id, {
      previousBalance: variant.dummyStockBalance,
    }, {
      nextBalance: updated.dummyStockBalance,
      publishableDummyQty: parsedQty,
    });

    await this.stockSvc.syncAffectedListings(variant.id, variant.equivalenceGroupId, auditCtx);

    let removedListingsCount = 0;
    if (parsedQty === 0) {
      const physicalSellableCount = await this.prisma.unit.count({
        where: { variantId: variant.id, status: 'SELLABLE' },
      });
      if (physicalSellableCount === 0) {
        const deleted = await this.prisma.marketplaceListing.deleteMany({
          where: { variantId: variant.id },
        });
        removedListingsCount = deleted.count;
      }
    }

    return {
      ok: true,
      variantId: updated.id,
      sku: updated.sku,
      dummyStockBalance: updated.dummyStockBalance,
      publishableDummyQty: parsedQty,
      removedListingsCount,
    };
  }
}
