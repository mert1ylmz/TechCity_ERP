import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  BarcodeType,
  LocationType,
  MarketplaceChannel,
  MarketplaceListingStatus,
  MarketplacePublishMode,
  MarketplaceSyncJobStatus,
  QcGrade,
  UnitStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceEventsService } from '../events/marketplace-events.service';
import {
  BatchSubmissionResult,
  ExternalAttributeDef,
  ExternalBrand,
  ExternalCatalogMatch,
  ExternalCategoryNode,
  NormalizedCatalogPayload,
  NormalizedOfferPayload,
} from '../interfaces/marketplace.interfaces';
import { MarketplaceOutboxService } from '../queues/marketplace-outbox.service';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';

export interface PublishValidationResult {
  ready: boolean;
  publishMode: MarketplacePublishMode;
  blockers: string[];
  warnings: string[];
  payloadPreview: NormalizedCatalogPayload | null;
  offerPreview: NormalizedOfferPayload | null;
}

const CHANNEL_BARCODE_TYPES: Record<MarketplaceChannel, BarcodeType[]> = {
  TRENDYOL: [BarcodeType.TRENDYOL_CODE],
  HEPSIBURADA: [BarcodeType.HB_SKU],
  N11: [BarcodeType.N11_CODE],
  IDEFIX: [BarcodeType.IDEFIX_CODE],
  AMAZON: [BarcodeType.AMAZON_ASIN, BarcodeType.AMAZON_FNSKU],
};

@Injectable()
export class MarketplacePublishService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly pricingSvc: MarketplacePricingService,
    private readonly outbox: MarketplaceOutboxService,
    private readonly audit: AuditService,
    @Optional() private readonly events?: MarketplaceEventsService,
  ) {}

  async validateListingForPublish(
    listingId: string,
    softLaunchZeroStock = false,
  ): Promise<PublishValidationResult> {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: {
        account: true,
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
    if (!listing) {
      throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);
    }

    const publishMode = listing.publishMode ?? MarketplacePublishMode.NEW_CATALOG;
    const blockers: string[] = [];
    const warnings: string[] = [];

    const refVariant =
      listing.variant ??
      listing.equivalenceGroup?.variants.find((v) => v.id === listing.equivalenceGroup?.masterVariantId) ??
      listing.equivalenceGroup?.variants[0];

    if (!refVariant) {
      return {
        ready: false,
        publishMode,
        blockers: ['Listeleme için kaynak varyant bulunamadı.'],
        warnings,
        payloadPreview: null,
        offerPreview: null,
      };
    }

    const product = refVariant.product;
    if (product.status !== 'ACTIVE') {
      blockers.push(`Ürün kartı ACTIVE değil (durum: ${product.status}).`);
    }
    if (product.intelReviewPending || product.pixaReviewPending) {
      blockers.push('Ürün kartı katalog kontrol onayı bekliyor.');
    }

    const verifiedBarcode = refVariant.barcodes.find((b) => b.verified)?.code;
    const effectiveBarcode = listing.externalBarcode || verifiedBarcode || refVariant.barcodes[0]?.code;
    const effectiveSku =
      listing.externalSku || listing.equivalenceGroup?.altCode || refVariant.sku;

    if (!effectiveSku) blockers.push('Pazaryeri SKU (stockCode) tanımlı değil.');
    if (!effectiveBarcode) blockers.push('Barkod tanımlı değil.');
    if (!verifiedBarcode && !listing.externalBarcode) {
      warnings.push('Doğrulanmış (verified) barkod bulunamadı; ilk barkod kullanılacak.');
    }

    const priceCalc = this.pricingSvc.computeListingPrice(listing);
    if (priceCalc.guardrailStatus !== 'OK') {
      blockers.push(priceCalc.guardrailReason || `Fiyat guardrail engeli: ${priceCalc.guardrailStatus}`);
    }

    const stockCalc = await this.stockSvc.computeListingStock(listing.id);
    const quantity = softLaunchZeroStock ? 0 : stockCalc.publishableQty;
    if (!softLaunchZeroStock && quantity === 0) {
      warnings.push('Satılabilir stok 0 olduğu için ürün stoksuz (0) olarak açılacak.');
    }

    if (publishMode === MarketplacePublishMode.CATALOG_MATCH) {
      let adapter: ReturnType<AdapterRegistryService['getAdapter']> | undefined;
      try {
        adapter = this.registry.getAdapter(listing.account.channel);
      } catch {
        adapter = undefined;
      }
      if (
        adapter &&
        !adapter.attachOfferToCatalog &&
        typeof adapter.getCapabilities === 'function' &&
        !adapter.getCapabilities().supportsCatalogOfferMatch
      ) {
        blockers.push(
          `${listing.account.channel} kanalı Mod A (Mevcut Katalog Eşleştirme) desteklemez; ürünü satıcı panelinde açmak için Mod B (Yeni Katalog / NEW_CATALOG) kullanmalısınız.`,
        );
      }

      const offerPreview: NormalizedOfferPayload = {
        externalProductId: listing.externalProductId || effectiveBarcode || '',
        externalSku: effectiveSku || '',
        barcode: effectiveBarcode || '',
        salePrice: priceCalc.computedPrice,
        listPrice: priceCalc.listPrice,
        quantity,
      };

      if (!listing.externalProductId) {
        warnings.push('Harici katalog kodu (ASIN/HB SKU/Listing ID) girilmedi; barkod üzerinden teklif gönderilecek.');
      }

      return {
        ready: blockers.length === 0,
        publishMode,
        blockers,
        warnings,
        payloadPreview: null,
        offerPreview,
      };
    }

    const custom = ((listing as unknown as { customPayloadJson?: Record<string, unknown> | null }).customPayloadJson ?? {}) as Record<string, unknown>;
    const customImages = Array.isArray(custom.images)
      ? custom.images.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
      : [];
    const rawImages = (customImages.length > 0 ? customImages : [product.imageUrl, ...(product.images ?? [])])
      .filter((u): u is string => Boolean(u?.trim()))
      .filter((u, idx, arr) => arr.indexOf(u) === idx);
    const httpsImages = rawImages.filter((u) => /^https:\/\//i.test(u));
    if (httpsImages.length === 0) {
      blockers.push('Pazaryeri yayını için en az 1 adet kalıcı HTTPS ürün görseli gereklidir.');
    }

    const catMapping = await this.prisma.marketplaceCategoryMapping.findUnique({
      where: {
        channel_categoryId: {
          channel: listing.account.channel,
          categoryId: product.categoryId,
        },
      },
      include: { attributeMappings: true },
    });

    if (!catMapping) {
      blockers.push(
        `"${product.category.name}" ERP kategorisi ${listing.account.channel} kategorisine henüz eşleştirilmedi.`,
      );
    }

    const brandMapping =
      product.brandId &&
      typeof (this.prisma as { marketplaceBrandMapping?: { findUnique?: unknown } }).marketplaceBrandMapping?.findUnique ===
        'function'
        ? await this.prisma.marketplaceBrandMapping.findUnique({
            where: {
              channel_brandId: {
                channel: listing.account.channel,
                brandId: product.brandId,
              },
            },
          })
        : null;

    if (listing.account.channel === MarketplaceChannel.TRENDYOL && !brandMapping?.externalBrandId) {
      blockers.push(
        `"${product.brand?.name ?? 'Ürün'}" markası TRENDYOL markasına henüz eşleştirilmedi (brandId zorunludur).`,
      );
    }

    const variantAttrs = (refVariant.attributes ?? {}) as Record<string, unknown>;
    const rawOverrides =
      custom.attributeOverrides && typeof custom.attributeOverrides === 'object'
        ? (custom.attributeOverrides as Record<string, unknown>)
        : {};
    const resolvedAttributes: Array<{ attributeId: string; valueId?: string; customValue?: string }> = [];
    const handledAttrIds = new Set<string>();

    if (catMapping) {
      for (const attrMap of catMapping.attributeMappings) {
        handledAttrIds.add(attrMap.externalAttributeId);
        const overrideEntry = rawOverrides[attrMap.externalAttributeId];
        const overrideObj =
          overrideEntry && typeof overrideEntry === 'object'
            ? (overrideEntry as { value?: unknown; valueId?: unknown })
            : undefined;
        const overrideVal =
          typeof overrideEntry === 'string'
            ? overrideEntry.trim()
            : typeof overrideObj?.value === 'string'
              ? overrideObj.value.trim()
              : undefined;
        const overrideValId =
          overrideObj?.valueId != null && String(overrideObj.valueId).trim()
            ? String(overrideObj.valueId).trim()
            : undefined;

        const rawVal = attrMap.erpAttributeKey ? variantAttrs[attrMap.erpAttributeKey] : undefined;
        const valueMap = (attrMap.valueMapJson ?? {}) as Record<string, string>;
        const rawStr = rawVal != null && String(rawVal).trim() ? String(rawVal).trim() : undefined;
        const mappedVal = overrideVal || rawStr || attrMap.defaultValue || undefined;

        if (attrMap.isRequired && !mappedVal && !overrideValId) {
          blockers.push(`Zorunlu kategori özelliği eksik: ${attrMap.externalAttributeName}`);
        } else if (overrideValId && /^\d+$/.test(overrideValId)) {
          resolvedAttributes.push({
            attributeId: attrMap.externalAttributeId,
            valueId: overrideValId,
          });
        } else if (mappedVal) {
          const matchedMapKey = Object.keys(valueMap).find(
            (k) => k.trim().toLocaleLowerCase('tr-TR') === mappedVal.trim().toLocaleLowerCase('tr-TR'),
          );
          const valueFromMap = valueMap[mappedVal] ?? (matchedMapKey ? valueMap[matchedMapKey] : undefined);
          const isNumericValueId = Boolean(valueFromMap && /^\d+$/.test(String(valueFromMap).trim()));
          resolvedAttributes.push(
            isNumericValueId
              ? {
                  attributeId: attrMap.externalAttributeId,
                  valueId: String(valueFromMap).trim(),
                }
              : {
                  attributeId: attrMap.externalAttributeId,
                  customValue: mappedVal,
                },
          );
        }
      }
    }

    for (const [extAttrId, entry] of Object.entries(rawOverrides)) {
      if (handledAttrIds.has(extAttrId)) continue;
      const obj = entry && typeof entry === 'object' ? (entry as { value?: unknown; valueId?: unknown }) : undefined;
      const valStr = typeof entry === 'string' ? entry.trim() : typeof obj?.value === 'string' ? obj.value.trim() : '';
      const valId = obj?.valueId != null ? String(obj.valueId).trim() : '';
      if (valId && /^\d+$/.test(valId)) {
        resolvedAttributes.push({ attributeId: extAttrId, valueId: valId });
      } else if (valStr) {
        resolvedAttributes.push({ attributeId: extAttrId, customValue: valStr });
      }
    }

    const effectiveGrades =
      (listing.allowedGrades?.length ?? 0) > 0
        ? listing.allowedGrades
        : (listing.account?.defaultAllowedGrades ?? []);
    const isOutletListing = effectiveGrades.includes('C');

    const baseTitle =
      (typeof custom.title === 'string' && custom.title.trim()) ||
      listing.equivalenceGroup?.canonicalName ||
      product.name;
    const title =
      isOutletListing && !/\boutlet\b/i.test(baseTitle)
        ? `${baseTitle} - Outlet`
        : baseTitle;

    const baseDescription =
      (typeof custom.description === 'string' && custom.description.trim()) ||
      product.description ||
      title;
    const description =
      isOutletListing && !/\boutlet\b/i.test(baseDescription)
        ? `${baseDescription}\n\n[Outlet Ürün - C Kalite Derecesi]`
        : baseDescription;
    const payloadPreview: NormalizedCatalogPayload | null = catMapping
      ? {
          externalSku: effectiveSku || '',
          productMainId: product.id,
          barcode: effectiveBarcode || '',
          title,
          description,
          externalCategoryId: catMapping.externalCategoryId,
          externalBrandId: brandMapping?.externalBrandId ?? undefined,
          salePrice: priceCalc.computedPrice,
          listPrice: priceCalc.listPrice,
          quantity,
          vatRate: refVariant.vatRate ?? 20,
          preparingDay: catMapping.preparingDay,
          shipmentTemplate: catMapping.shipmentTemplate ?? undefined,
          images: httpsImages,
          attributes: resolvedAttributes,
        }
      : null;

    return {
      ready: blockers.length === 0,
      publishMode,
      blockers,
      warnings,
      payloadPreview,
      offerPreview: null,
    };
  }

  async lookupCatalogMatches(accountId: string, barcode: string) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const cleanBarcode = barcode.trim();
    const matches: Array<ExternalCatalogMatch & { source: 'ERP_CACHE' | 'MARKETPLACE_API' }> = [];

    if (cleanBarcode && typeof (this.prisma as { productBarcode?: { findMany?: unknown } }).productBarcode?.findMany === 'function') {
      const targetTypes = CHANNEL_BARCODE_TYPES[account.channel] ?? [];
      const foundBarcodes = await this.prisma.productBarcode.findMany({
        where: { code: cleanBarcode },
        include: {
          variant: {
            include: {
              product: { select: { name: true, imageUrl: true } },
              barcodes: true,
              equivalenceGroup: { include: { channelMappings: true } },
            },
          },
        },
        take: 10,
      });

      for (const fb of foundBarcodes) {
        for (const vb of fb.variant.barcodes) {
          if (targetTypes.includes(vb.codeType)) {
            matches.push({
              externalProductId: vb.code,
              barcode: cleanBarcode,
              title: fb.variant.product.name,
              imageUrl: fb.variant.product.imageUrl ?? undefined,
              source: 'ERP_CACHE',
            });
          }
        }
        for (const cm of fb.variant.equivalenceGroup?.channelMappings ?? []) {
          if (String(cm.channel) === String(account.channel)) {
            const extCode = cm.listingSku || cm.listingBarcode;
            if (extCode) {
              matches.push({
                externalProductId: extCode,
                barcode: cm.listingBarcode || cleanBarcode,
                title: fb.variant.product.name,
                imageUrl: fb.variant.product.imageUrl ?? undefined,
                source: 'ERP_CACHE',
              });
            }
          }
        }
      }
    }

    const adapter = this.registry.getAdapter(account.channel);
    if (cleanBarcode && adapter.searchCatalogByBarcode) {
      try {
        const remoteMatches = await adapter.searchCatalogByBarcode(account.id, cleanBarcode);
        for (const rm of remoteMatches) {
          matches.push({ ...rm, source: 'MARKETPLACE_API' });
        }
      } catch {
        // Katalog araması başarısız olursa mevcut ERP önbellek eşleşmeleri ve Mod B seçeneğiyle devam edilir
      }
    }

    const deduped: Array<ExternalCatalogMatch & { source: 'ERP_CACHE' | 'MARKETPLACE_API' }> = [];
    const seen = new Set<string>();
    for (const m of matches) {
      const key = `${m.externalProductId}:${m.barcode}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(m);
    }

    return {
      accountId: account.id,
      channel: account.channel,
      barcode: cleanBarcode,
      supportsOfferMatch: Boolean(
        adapter.attachOfferToCatalog || adapter.getCapabilities?.().supportsCatalogOfferMatch,
      ),
      matches: deduped,
      suggestedPublishMode:
        deduped.length > 0 ? MarketplacePublishMode.CATALOG_MATCH : MarketplacePublishMode.NEW_CATALOG,
    };
  }

  async publishListing(
    listingId: string,
    auditCtx: AuditContext,
    options?: { softLaunchZeroStock?: boolean },
  ) {
    const validation = await this.validateListingForPublish(
      listingId,
      Boolean(options?.softLaunchZeroStock),
    );
    if (!validation.ready) {
      throw new BadRequestException(validation.blockers.join(' | '));
    }

    const listing = await this.prisma.marketplaceListing.findUniqueOrThrow({
      where: { id: listingId },
      include: { account: true },
    });

    const adapter = this.registry.getAdapter(listing.account.channel);
    const idempotencyKey = `publish:${listing.id}:v${listing.stockVersion}:${Date.now()}`;

    if (validation.publishMode === MarketplacePublishMode.CATALOG_MATCH) {
      const offer = validation.offerPreview;
      if (!offer) {
        throw new BadRequestException('Mod A teklif önizlemesi oluşturulamadı.');
      }

      let res: BatchSubmissionResult;
      if (adapter.attachOfferToCatalog) {
        res = await adapter.attachOfferToCatalog(listing.accountId, offer, idempotencyKey);
      } else if (adapter.pushStockBatch && adapter.pushPriceBatch) {
        const stockRes = await adapter.pushStockBatch(
          listing.accountId,
          [{ externalSku: offer.externalSku, barcode: offer.barcode, quantity: offer.quantity }],
          `${idempotencyKey}:stock`,
        );
        const priceRes = await adapter.pushPriceBatch(
          listing.accountId,
          [
            {
              externalSku: offer.externalSku,
              barcode: offer.barcode,
              salePrice: offer.salePrice,
              listPrice: offer.listPrice,
              currency: 'TRY',
            },
          ],
          `${idempotencyKey}:price`,
        );
        res = {
          syncJobId: stockRes.syncJobId || priceRes.syncJobId,
          externalBatchId: stockRes.externalBatchId || priceRes.externalBatchId,
          submittedCount: 1,
          status:
            stockRes.status === 'FAILED' && priceRes.status === 'FAILED'
              ? 'FAILED'
              : stockRes.status === 'FAILED' || priceRes.status === 'FAILED'
                ? 'PARTIAL'
                : 'SUBMITTED',
        };
      } else {
        throw new BadRequestException(
          `${listing.account.channel} adapter'ı Mod A teklif bağlamayı desteklemiyor.`,
        );
      }

      if (res.status === 'FAILED') {
        const errMsg = res.errorMessage || 'Mod A teklif gönderimi başarısız oldu.';
        await this.prisma.marketplaceListing.update({
          where: { id: listing.id },
          data: {
            listingStatus: MarketplaceListingStatus.REJECTED,
            lastError: errMsg,
          },
        });
        throw new BadRequestException(`${errMsg} — API loglarını inceleyin.`);
      }

      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: {
          isEnabled: true,
          publishMode: MarketplacePublishMode.CATALOG_MATCH,
          listingStatus: MarketplaceListingStatus.ACTIVE,
          externalProductId: offer.externalProductId || listing.externalProductId,
          externalSku: offer.externalSku,
          externalBarcode: offer.barcode,
          lastSyncedStock: offer.quantity,
          lastSyncedPrice: offer.salePrice,
          lastSyncedAt: new Date(),
          lastError: null,
        },
      });

      await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_PUBLISH', 'MarketplaceListing', listing.id, undefined, {
        publishMode: MarketplacePublishMode.CATALOG_MATCH,
        softLaunchZeroStock: Boolean(options?.softLaunchZeroStock),
        externalBatchId: res.externalBatchId,
        syncJobId: res.syncJobId,
      });

      this.events?.emit({
        type: 'LISTING_PUBLISHED',
        channel: listing.account.channel,
        accountId: listing.accountId,
        storeName: listing.account.storeName,
        listingId: listing.id,
        remainingStock: offer.quantity,
        title: 'Ürün Satışa Açıldı',
        message: `${offer.externalSku} (${listing.account.storeName} · ${listing.account.channel}) satışa açıldı.`,
      });

      return {
        listingId: listing.id,
        publishMode: MarketplacePublishMode.CATALOG_MATCH,
        batchResult: res,
        warnings: validation.warnings,
      };
    }

    if (!validation.payloadPreview) {
      throw new BadRequestException(validation.blockers.join(' | '));
    }
    if (!adapter.createProductsBatch) {
      throw new BadRequestException(`${listing.account.channel} adapter'ı ürün oluşturmayı desteklemiyor.`);
    }

    const res = await adapter.createProductsBatch(
      listing.accountId,
      [validation.payloadPreview],
      idempotencyKey,
    );

    if (res.status === 'FAILED') {
      const errMsg = res.errorMessage || 'Ürün oluşturma batch gönderimi başarısız oldu.';
      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: {
          listingStatus: MarketplaceListingStatus.REJECTED,
          lastError: errMsg,
        },
      });
      throw new BadRequestException(`${errMsg} — API loglarını inceleyin.`);
    }

    await this.prisma.marketplaceListing.update({
      where: { id: listing.id },
      data: {
        isEnabled: true,
        listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
        externalSku: validation.payloadPreview.externalSku,
        externalBarcode: validation.payloadPreview.barcode,
        lastSyncedStock: validation.payloadPreview.quantity,
        lastSyncedPrice: validation.payloadPreview.salePrice,
        lastSyncedAt: new Date(),
        lastError: null,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_PUBLISH', 'MarketplaceListing', listing.id, undefined, {
      publishMode: MarketplacePublishMode.NEW_CATALOG,
      softLaunchZeroStock: Boolean(options?.softLaunchZeroStock),
      externalBatchId: res.externalBatchId,
      syncJobId: res.syncJobId,
    });

    this.events?.emit({
      type: 'LISTING_PUBLISHED',
      channel: listing.account.channel,
      accountId: listing.accountId,
      storeName: listing.account.storeName,
      listingId: listing.id,
      remainingStock: validation.payloadPreview.quantity,
      title: 'Ürün Kataloğa Gönderildi',
      message: `${validation.payloadPreview.externalSku} (${listing.account.storeName} · ${listing.account.channel}) katalog yayınına gönderildi.`,
    });

    return {
      listingId: listing.id,
      publishMode: MarketplacePublishMode.NEW_CATALOG,
      batchResult: res,
      warnings: validation.warnings,
    };
  }

  async pollSubmittedJobs(accountId?: string, auditCtx?: AuditContext) {
    const submitted = await this.prisma.marketplaceSyncJob.findMany({
      where: {
        status: MarketplaceSyncJobStatus.SUBMITTED,
        externalBatchId: { not: null },
        ...(accountId ? { accountId } : {}),
      },
      include: { account: true },
      take: 25,
    });

    let completed = 0;
    let failed = 0;
    let inProgress = 0;

    for (const job of submitted) {
      if (!job.externalBatchId) continue;
      const adapter = this.registry.getAdapter(job.account.channel);
      if (!adapter.getBatchStatus) continue;

      try {
        const st = await adapter.getBatchStatus(job.accountId, job.externalBatchId);
        const canUpdateListings =
          typeof (this.prisma.marketplaceListing as { updateMany?: unknown })?.updateMany === 'function';
        const summary = (job.payloadSummary ?? {}) as { barcodes?: string[]; skus?: string[] };
        const summaryBarcodes = Array.isArray(summary.barcodes) ? summary.barcodes.filter(Boolean) : [];
        const summarySkus = Array.isArray(summary.skus) ? summary.skus.filter(Boolean) : [];

        if (st.status === 'COMPLETED') {
          const hasItemError = st.itemResults.some((i) => !i.success);
          await this.outbox.markCompleted(job.id, { itemResults: st.itemResults }, hasItemError);

          if (canUpdateListings) {
            for (const item of st.itemResults) {
              const targetCode = item.barcode?.trim();
              if (!targetCode && !item.success && (summaryBarcodes.length > 0 || summarySkus.length > 0)) {
                await this.prisma.marketplaceListing.updateMany({
                  where: {
                    accountId: job.accountId,
                    OR: [
                      ...(summaryBarcodes.length > 0 ? [{ externalBarcode: { in: summaryBarcodes } }] : []),
                      ...(summarySkus.length > 0 ? [{ externalSku: { in: summarySkus } }] : []),
                    ],
                  },
                  data: {
                    listingStatus: MarketplaceListingStatus.REJECTED,
                    lastError: item.errorMessage || 'Pazaryeri batch doğrulamasından reddedildi.',
                  },
                });
                continue;
              }
              if (!targetCode) continue;
              if (!item.success) {
                await this.prisma.marketplaceListing.updateMany({
                  where: {
                    accountId: job.accountId,
                    OR: [{ externalBarcode: targetCode }, { externalSku: targetCode }],
                  },
                  data: {
                    listingStatus: MarketplaceListingStatus.REJECTED,
                    lastError: item.errorMessage || 'Pazaryeri batch doğrulamasından reddedildi.',
                  },
                });
              } else {
                await this.prisma.marketplaceListing.updateMany({
                  where: {
                    accountId: job.accountId,
                    listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
                    OR: [{ externalBarcode: targetCode }, { externalSku: targetCode }],
                  },
                  data: {
                    listingStatus: MarketplaceListingStatus.ACTIVE,
                    lastError: null,
                  },
                });
              }
            }
          }
          completed += 1;
        } else if (st.status === 'FAILED') {
          const errText = 'Pazaryeri batch görevi FAILED döndü.';
          await this.outbox.recordFailure(job.id, errText, {
            nonRetryable: true,
          });
          if (canUpdateListings && (summaryBarcodes.length > 0 || summarySkus.length > 0)) {
            await this.prisma.marketplaceListing.updateMany({
              where: {
                accountId: job.accountId,
                OR: [
                  ...(summaryBarcodes.length > 0 ? [{ externalBarcode: { in: summaryBarcodes } }] : []),
                  ...(summarySkus.length > 0 ? [{ externalSku: { in: summarySkus } }] : []),
                ],
              },
              data: {
                listingStatus: MarketplaceListingStatus.REJECTED,
                lastError: errText,
              },
            });
          }
          failed += 1;
        } else {
          inProgress += 1;
        }
      } catch (err) {
        inProgress += 1;
      }
    }

    if (auditCtx) {
      await this.audit.log(auditCtx, 'MARKETPLACE_JOBS_POLL', 'MarketplaceSyncJob', accountId || 'ALL', undefined, {
        checked: submitted.length,
        completed,
        failed,
        inProgress,
      });
    }

    return { checked: submitted.length, completed, failed, inProgress };
  }

  async prepareQuickPublish(
    accountId: string,
    params: {
      variantId?: string;
      equivalenceGroupId?: string;
      externalCategoryId?: string;
      externalCategoryPath?: string;
    },
  ) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    if (!params.variantId && !params.equivalenceGroupId) {
      throw new BadRequestException('variantId veya equivalenceGroupId zorunludur.');
    }

    const eqGroup = params.equivalenceGroupId
      ? await this.prisma.productEquivalenceGroup.findUnique({
          where: { id: params.equivalenceGroupId },
          include: {
            variants: {
              include: {
                product: { include: { brand: true, category: true } },
                barcodes: true,
              },
            },
          },
        })
      : null;

    const variant = params.variantId
      ? await this.prisma.variant.findUnique({
          where: { id: params.variantId },
          include: {
            product: { include: { brand: true, category: true } },
            barcodes: true,
          },
        })
      : eqGroup?.variants.find((v) => v.id === eqGroup.masterVariantId) ?? eqGroup?.variants[0] ?? null;

    if (!variant) {
      throw new NotFoundException('Ürün varyantı bulunamadı.');
    }

    const existingListing = await this.prisma.marketplaceListing.findFirst({
      where: {
        accountId,
        ...(params.equivalenceGroupId
          ? { equivalenceGroupId: params.equivalenceGroupId }
          : { variantId: variant.id }),
      },
    });

    const verifiedBarcode = variant.barcodes.find((b) => b.verified)?.code;
    const effectiveBarcode =
      existingListing?.externalBarcode ||
      verifiedBarcode ||
      variant.barcodes[0]?.code ||
      '';
    const effectiveSku = existingListing?.externalSku || eqGroup?.altCode || variant.sku;

    const allowedGrades: QcGrade[] =
      (existingListing?.allowedGrades?.length ?? 0) > 0
        ? existingListing!.allowedGrades
        : account.defaultAllowedGrades.length > 0
          ? account.defaultAllowedGrades
          : [QcGrade.A, QcGrade.B];

    const physicalPoolQty = await this.prisma.unit.count({
      where: {
        status: UnitStatus.SELLABLE,
        qcGrade: { in: allowedGrades },
        location: { type: LocationType.SELLABLE_SHELF },
        ...(params.equivalenceGroupId
          ? { variant: { equivalenceGroupId: params.equivalenceGroupId } }
          : { variantId: variant.id }),
      },
    });

    let dummyQty = 0;
    if (params.equivalenceGroupId) {
      const agg = await this.prisma.variant.aggregate({
        where: { equivalenceGroupId: params.equivalenceGroupId, dummyStockBalance: { lt: 0 } },
        _sum: { dummyStockBalance: true },
      });
      dummyQty = Math.abs(agg._sum.dummyStockBalance ?? 0);
    } else if (variant.dummyStockBalance < 0) {
      dummyQty = Math.abs(variant.dummyStockBalance);
    }
    const availableStock = physicalPoolQty + dummyQty;

    const adapter = this.registry.getAdapter(account.channel);
    const supportsCatalogOfferMatch = Boolean(
      adapter.attachOfferToCatalog || adapter.getCapabilities?.().supportsCatalogOfferMatch,
    );

    let catalogMatches: Array<ExternalCatalogMatch & { source: 'ERP_CACHE' | 'MARKETPLACE_API' }> = [];
    if (supportsCatalogOfferMatch && effectiveBarcode) {
      try {
        const lookup = await this.lookupCatalogMatches(accountId, effectiveBarcode);
        catalogMatches = lookup.matches;
      } catch {
        catalogMatches = [];
      }
    }

    const recommendedMode =
      supportsCatalogOfferMatch && catalogMatches.length > 0
        ? MarketplacePublishMode.CATALOG_MATCH
        : MarketplacePublishMode.NEW_CATALOG;

    // 1. Marka Otomatik Çözümleme
    const product = variant.product;
    let brandResolution: {
      status: 'RESOLVED' | 'NEEDS_SELECTION' | 'OPTIONAL';
      brandId: string | null;
      brandName: string;
      externalBrandId?: string;
      externalBrandName?: string;
      autoMatched: boolean;
      candidates: ExternalBrand[];
    } = {
      status: account.channel === MarketplaceChannel.TRENDYOL ? 'NEEDS_SELECTION' : 'OPTIONAL',
      brandId: product.brandId,
      brandName: product.brand?.name ?? '',
      autoMatched: false,
      candidates: [],
    };

    if (product.brandId) {
      const existingBrandMap = await this.prisma.marketplaceBrandMapping.findUnique({
        where: {
          channel_brandId: {
            channel: account.channel,
            brandId: product.brandId,
          },
        },
      });
      if (existingBrandMap) {
        brandResolution = {
          status: 'RESOLVED',
          brandId: product.brandId,
          brandName: product.brand?.name ?? '',
          externalBrandId: existingBrandMap.externalBrandId,
          externalBrandName: existingBrandMap.externalBrandName ?? undefined,
          autoMatched: false,
          candidates: [],
        };
      } else if (product.brand?.name && adapter.getBrands) {
        try {
          const candidates = await adapter.getBrands(accountId, product.brand.name);
          const targetName = product.brand.name.trim().toLocaleLowerCase('tr-TR');
          const exact = candidates.find((c) => c.name.trim().toLocaleLowerCase('tr-TR') === targetName);
          if (exact) {
            await this.prisma.marketplaceBrandMapping.upsert({
              where: {
                channel_brandId: {
                  channel: account.channel,
                  brandId: product.brandId,
                },
              },
              update: {
                externalBrandId: exact.externalBrandId,
                externalBrandName: exact.name,
              },
              create: {
                channel: account.channel,
                brandId: product.brandId,
                externalBrandId: exact.externalBrandId,
                externalBrandName: exact.name,
              },
            });
            brandResolution = {
              status: 'RESOLVED',
              brandId: product.brandId,
              brandName: product.brand.name,
              externalBrandId: exact.externalBrandId,
              externalBrandName: exact.name,
              autoMatched: true,
              candidates: candidates.slice(0, 8),
            };
          } else {
            brandResolution = {
              status: account.channel === MarketplaceChannel.TRENDYOL ? 'NEEDS_SELECTION' : 'OPTIONAL',
              brandId: product.brandId,
              brandName: product.brand.name,
              autoMatched: false,
              candidates: candidates.slice(0, 8),
            };
          }
        } catch {
          // API hata verirse seçim moduna düşer
        }
      }
    }

    // 2. Kategori Çözümleme & Öneri
    const existingCatMap = await this.prisma.marketplaceCategoryMapping.findUnique({
      where: {
        channel_categoryId: {
          channel: account.channel,
          categoryId: product.categoryId,
        },
      },
      include: { attributeMappings: true },
    });

    const overrideExtCatId = params.externalCategoryId?.trim() || undefined;
    let categoryResolution: {
      status: 'RESOLVED' | 'NEEDS_SELECTION';
      erpCategoryId: string;
      erpCategoryName: string;
      externalCategoryId?: string;
      externalCategoryPath?: string;
      suggestions: Array<{ externalCategoryId: string; name: string; path: string; isLeaf: boolean }>;
    } = {
      status: 'NEEDS_SELECTION',
      erpCategoryId: product.categoryId,
      erpCategoryName: product.category.name,
      suggestions: [],
    };

    if (overrideExtCatId) {
      categoryResolution = {
        status: 'RESOLVED',
        erpCategoryId: product.categoryId,
        erpCategoryName: product.category.name,
        externalCategoryId: overrideExtCatId,
        externalCategoryPath: params.externalCategoryPath?.trim() || overrideExtCatId,
        suggestions: [],
      };
    } else if (existingCatMap) {
      categoryResolution = {
        status: 'RESOLVED',
        erpCategoryId: product.categoryId,
        erpCategoryName: product.category.name,
        externalCategoryId: existingCatMap.externalCategoryId,
        externalCategoryPath: existingCatMap.externalCategoryPath,
        suggestions: [],
      };
    } else if (adapter.getCategories) {
      try {
        const tree = await adapter.getCategories(accountId);
        const flat: Array<{ externalCategoryId: string; name: string; path: string; isLeaf: boolean; score: number }> = [];
        const targetCat = product.category.name.trim().toLocaleLowerCase('tr-TR');
        const tokens = targetCat.split(/[\s/&,-]+/).filter((t) => t.length >= 2);

        const walk = (nodes: ExternalCategoryNode[], prefix: string) => {
          for (const node of nodes) {
            const path = prefix ? `${prefix} > ${node.name}` : node.name;
            const hasChildren = Boolean(node.children && node.children.length > 0);
            const isLeaf = !hasChildren;
            const nodeNameLow = node.name.toLocaleLowerCase('tr-TR');
            const pathLow = path.toLocaleLowerCase('tr-TR');

            let score = 0;
            if (nodeNameLow === targetCat) score += 100;
            else if (nodeNameLow.includes(targetCat)) score += 60;
            else if (pathLow.includes(targetCat)) score += 40;
            else {
              for (const tok of tokens) {
                if (nodeNameLow.includes(tok)) score += 20;
                else if (pathLow.includes(tok)) score += 10;
              }
            }
            if (score > 0 && isLeaf) score += 25;

            if (score > 0) {
              flat.push({ externalCategoryId: node.externalCategoryId, name: node.name, path, isLeaf, score });
            }
            if (hasChildren && node.children) {
              walk(node.children, path);
            }
          }
        };
        walk(tree, '');
        flat.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
        categoryResolution.suggestions = flat.slice(0, 8).map(({ score: _s, ...rest }) => rest);
      } catch {
        // Kategori ağacı çekilemezse boş öneri ile döner
      }
    }

    // 3. Özellik Çözümleme (3 Katman + Akıllı Başlık Çıkarımı)
    const targetExtCatId = categoryResolution.externalCategoryId;
    const requiredAttributes: Array<{
      externalAttributeId: string;
      name: string;
      isRequired: boolean;
      currentValue?: string;
      currentValueId?: string;
      source: 'LISTING_OVERRIDE' | 'VARIANT' | 'TITLE_INFERENCE' | 'CATEGORY_DEFAULT' | 'MISSING';
      allowCustomValue: boolean;
      values: Array<{ id: string; name: string }>;
    }> = [];

    if (targetExtCatId && adapter.getCategoryAttributes) {
      try {
        const extAttrs: ExternalAttributeDef[] = await adapter.getCategoryAttributes(accountId, targetExtCatId);
        const existingCustom =
          (existingListing?.customPayloadJson as Record<string, unknown> | null) ?? {};
        const existingOverrides =
          existingCustom.attributeOverrides && typeof existingCustom.attributeOverrides === 'object'
            ? (existingCustom.attributeOverrides as Record<string, unknown>)
            : {};
        const variantAttrs = (variant.attributes ?? {}) as Record<string, unknown>;
        const titleLower = `${product.name} ${variant.name ?? ''}`.toLocaleLowerCase('tr-TR');
        const mapByAttrId = new Map(
          (existingCatMap?.attributeMappings ?? []).map((m) => [m.externalAttributeId, m]),
        );

        for (const attr of extAttrs) {
          if (!attr.isRequired && !mapByAttrId.has(attr.externalAttributeId)) continue;

          const savedMap = mapByAttrId.get(attr.externalAttributeId);
          const ovRaw = existingOverrides[attr.externalAttributeId];
          const ovObj =
            ovRaw && typeof ovRaw === 'object'
              ? (ovRaw as { value?: unknown; valueId?: unknown })
              : undefined;
          const ovVal =
            typeof ovRaw === 'string'
              ? ovRaw.trim()
              : typeof ovObj?.value === 'string'
                ? ovObj.value.trim()
                : undefined;
          const ovValId =
            ovObj?.valueId != null && String(ovObj.valueId).trim()
              ? String(ovObj.valueId).trim()
              : undefined;

          let currentValue: string | undefined = ovVal;
          let currentValueId: string | undefined = ovValId;
          let source: 'LISTING_OVERRIDE' | 'VARIANT' | 'TITLE_INFERENCE' | 'CATEGORY_DEFAULT' | 'MISSING' =
            ovVal || ovValId ? 'LISTING_OVERRIDE' : 'MISSING';

          if (source === 'MISSING') {
            const erpValRaw =
              (savedMap?.erpAttributeKey ? variantAttrs[savedMap.erpAttributeKey] : undefined) ??
              variantAttrs[attr.name] ??
              variantAttrs[attr.name.toLocaleLowerCase('tr-TR')];
            const erpVal = erpValRaw != null && String(erpValRaw).trim() ? String(erpValRaw).trim() : undefined;
            if (erpVal) {
              currentValue = erpVal;
              source = 'VARIANT';
            }
          }

          if (source === 'MISSING' && attr.values && attr.values.length > 0) {
            const ignoredGeneric = new Set(['var', 'yok', 'standart', 'diğer', 'diger', 'belirtilmemiş', 'tek ebat']);
            const sortedVals = [...attr.values]
              .filter((v) => v.name.trim().length >= 3 && !ignoredGeneric.has(v.name.trim().toLocaleLowerCase('tr-TR')))
              .sort((a, b) => b.name.length - a.name.length);
            const inferred = sortedVals.find((v) => {
              const needle = v.name.trim().toLocaleLowerCase('tr-TR');
              const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              return new RegExp(`(^|[^a-zçğıöşü0-9])${escaped}([^a-zçğıöşü0-9]|$)`, 'i').test(titleLower);
            });
            if (inferred) {
              currentValue = inferred.name;
              currentValueId = inferred.id;
              source = 'TITLE_INFERENCE';
            }
          }

          if (source === 'MISSING' && savedMap?.defaultValue) {
            currentValue = savedMap.defaultValue;
            source = 'CATEGORY_DEFAULT';
          }

          if (currentValue && !currentValueId && attr.values && attr.values.length > 0) {
            const matchedVal = attr.values.find(
              (v) => v.name.trim().toLocaleLowerCase('tr-TR') === currentValue!.trim().toLocaleLowerCase('tr-TR'),
            );
            if (matchedVal) {
              currentValueId = matchedVal.id;
            }
          }

          requiredAttributes.push({
            externalAttributeId: attr.externalAttributeId,
            name: attr.name,
            isRequired: attr.isRequired,
            currentValue,
            currentValueId,
            source,
            allowCustomValue: Boolean(attr.allowCustomValue),
            values: (attr.values ?? []).slice(0, 150),
          });
        }
      } catch {
        // Özellikler alınamazsa boş döner
      }
    }

    const rawImages = [product.imageUrl, ...(product.images ?? [])]
      .filter((u): u is string => Boolean(u?.trim()))
      .filter((u, idx, arr) => arr.indexOf(u) === idx);
    const httpsImageCount = rawImages.filter((u) => /^https:\/\//i.test(u)).length;

    const existingPriceRule = (existingListing?.priceRuleJson ?? {}) as Record<string, unknown>;
    const suggestedSalePrice =
      typeof existingPriceRule.fixedPrice === 'number' && existingPriceRule.fixedPrice > 0
        ? existingPriceRule.fixedPrice
        : eqGroup?.unifiedSalePrice != null && Number(eqGroup.unifiedSalePrice) > 0
          ? Number(eqGroup.unifiedSalePrice)
          : variant.salePrice != null && Number(variant.salePrice) > 0
            ? Number(variant.salePrice)
            : 0;
    const suggestedListPrice =
      typeof existingPriceRule.listPrice === 'number' && existingPriceRule.listPrice > 0
        ? existingPriceRule.listPrice
        : undefined;

    return {
      account: {
        id: account.id,
        channel: account.channel,
        storeName: account.storeName,
      },
      variantId: variant.id,
      equivalenceGroupId: params.equivalenceGroupId ?? null,
      productName: product.name,
      effectiveSku,
      effectiveBarcode,
      availableStock,
      httpsImageCount,
      supportsCatalogOfferMatch,
      recommendedMode,
      catalogMatches,
      existingListingId: existingListing?.id ?? null,
      brand: brandResolution,
      category: categoryResolution,
      requiredAttributes,
      suggestedSalePrice,
      suggestedListPrice,
    };
  }

  async quickPublish(
    accountId: string,
    dto: {
      variantId?: string;
      equivalenceGroupId?: string;
      publishMode: MarketplacePublishMode;
      salePrice: number;
      listPrice?: number;
      externalProductId?: string;
      externalSku?: string;
      externalBarcode?: string;
      allowedGrades?: QcGrade[];
      safetyStock?: number;
      softLaunchZeroStock?: boolean;
      externalBrandId?: string;
      externalBrandName?: string;
      externalCategoryId?: string;
      externalCategoryPath?: string;
      shipmentTemplate?: string;
      preparingDay?: number;
      attributeOverrides?: Record<string, { value?: string; valueId?: string }>;
    },
    auditCtx: AuditContext,
  ) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    if (!dto.variantId && !dto.equivalenceGroupId) {
      throw new BadRequestException('variantId veya equivalenceGroupId zorunludur.');
    }

    const eqGroup = dto.equivalenceGroupId
      ? await this.prisma.productEquivalenceGroup.findUnique({
          where: { id: dto.equivalenceGroupId },
          include: { variants: { include: { product: true, barcodes: true } } },
        })
      : null;

    const variant = dto.variantId
      ? await this.prisma.variant.findUnique({
          where: { id: dto.variantId },
          include: { product: true, barcodes: true },
        })
      : eqGroup?.variants.find((v) => v.id === eqGroup.masterVariantId) ?? eqGroup?.variants[0] ?? null;

    if (!variant) {
      throw new NotFoundException('Ürün varyantı bulunamadı.');
    }

    if (dto.externalBrandId?.trim() && variant.product.brandId) {
      await this.prisma.marketplaceBrandMapping.upsert({
        where: {
          channel_brandId: {
            channel: account.channel,
            brandId: variant.product.brandId,
          },
        },
        update: {
          externalBrandId: dto.externalBrandId.trim(),
          externalBrandName: dto.externalBrandName?.trim() || null,
        },
        create: {
          channel: account.channel,
          brandId: variant.product.brandId,
          externalBrandId: dto.externalBrandId.trim(),
          externalBrandName: dto.externalBrandName?.trim() || null,
        },
      });
    }

    if (dto.externalCategoryId?.trim() && dto.externalCategoryPath?.trim()) {
      await this.prisma.marketplaceCategoryMapping.upsert({
        where: {
          channel_categoryId: {
            channel: account.channel,
            categoryId: variant.product.categoryId,
          },
        },
        update: {
          externalCategoryId: dto.externalCategoryId.trim(),
          externalCategoryPath: dto.externalCategoryPath.trim(),
          ...(dto.shipmentTemplate?.trim() ? { shipmentTemplate: dto.shipmentTemplate.trim() } : {}),
          ...(dto.preparingDay ? { preparingDay: dto.preparingDay } : {}),
        },
        create: {
          channel: account.channel,
          categoryId: variant.product.categoryId,
          externalCategoryId: dto.externalCategoryId.trim(),
          externalCategoryPath: dto.externalCategoryPath.trim(),
          shipmentTemplate: dto.shipmentTemplate?.trim() || null,
          preparingDay: dto.preparingDay ?? 3,
        },
      });
    }

    const existingListing = await this.prisma.marketplaceListing.findFirst({
      where: {
        accountId,
        ...(dto.equivalenceGroupId
          ? { equivalenceGroupId: dto.equivalenceGroupId }
          : { variantId: variant.id }),
      },
    });

    const verifiedBarcode = variant.barcodes.find((b) => b.verified)?.code;
    const effectiveBarcode =
      dto.externalBarcode?.trim() ||
      existingListing?.externalBarcode ||
      verifiedBarcode ||
      variant.barcodes[0]?.code ||
      undefined;
    const effectiveSku =
      dto.externalSku?.trim() || existingListing?.externalSku || eqGroup?.altCode || variant.sku;

    const prevCustom = ((existingListing?.customPayloadJson ?? {}) as Record<string, unknown>) || {};
    const prevOverrides =
      prevCustom.attributeOverrides && typeof prevCustom.attributeOverrides === 'object'
        ? (prevCustom.attributeOverrides as Record<string, unknown>)
        : {};
    const mergedCustom = {
      ...prevCustom,
      ...(dto.attributeOverrides
        ? {
            attributeOverrides: {
              ...prevOverrides,
              ...dto.attributeOverrides,
            },
          }
        : {}),
    };

    const priceRuleJson = {
      mode: 'FIXED',
      fixedPrice: Number(dto.salePrice),
      ...(dto.listPrice && Number(dto.listPrice) > 0 ? { listPrice: Number(dto.listPrice) } : {}),
    };

    const listing = existingListing
      ? await this.prisma.marketplaceListing.update({
          where: { id: existingListing.id },
          data: {
            publishMode: dto.publishMode,
            externalProductId: dto.externalProductId?.trim() || existingListing.externalProductId,
            externalSku: effectiveSku,
            externalBarcode: effectiveBarcode,
            allowedGrades:
              dto.allowedGrades && dto.allowedGrades.length > 0
                ? dto.allowedGrades
                : existingListing.allowedGrades,
            safetyStock: dto.safetyStock ?? existingListing.safetyStock,
            priceRuleJson,
            customPayloadJson: mergedCustom as never,
            isEnabled: true,
          },
        })
      : await this.prisma.marketplaceListing.create({
          data: {
            accountId,
            variantId: dto.equivalenceGroupId ? null : variant.id,
            equivalenceGroupId: dto.equivalenceGroupId ?? null,
            publishMode: dto.publishMode,
            externalProductId: dto.externalProductId?.trim() || null,
            externalSku: effectiveSku,
            externalBarcode: effectiveBarcode ?? null,
            allowedGrades:
              dto.allowedGrades && dto.allowedGrades.length > 0
                ? dto.allowedGrades
                : account.defaultAllowedGrades.length > 0
                  ? account.defaultAllowedGrades
                  : [QcGrade.A, QcGrade.B],
            safetyStock: dto.safetyStock ?? account.defaultSafetyStock,
            priceRuleJson,
            customPayloadJson: mergedCustom as never,
            isEnabled: true,
            listingStatus: MarketplaceListingStatus.DRAFT,
          },
        });

    const publishResult = await this.publishListing(listing.id, auditCtx, {
      softLaunchZeroStock: Boolean(dto.softLaunchZeroStock),
    });

    return {
      ...publishResult,
      listingId: listing.id,
    };
  }

  async bulkQuickPublish(
    accountId: string,
    dto: { variantIds: string[]; softLaunchZeroStock?: boolean },
    auditCtx: AuditContext,
  ) {
    const uniqueVariantIds = Array.from(
      new Set((dto.variantIds ?? []).map((id) => String(id).trim()).filter(Boolean)),
    ).slice(0, 100);

    if (uniqueVariantIds.length === 0) {
      throw new BadRequestException('Toplu yayın için en az 1 ürün seçilmelidir.');
    }

    const succeeded: Array<{ variantId: string; productName: string; sku: string; listingId: string; status?: string }> = [];
    const needsAttention: Array<{ variantId: string; productName: string; sku: string; reasons: string[] }> = [];

    for (const variantId of uniqueVariantIds) {
      try {
        const prep = await this.prepareQuickPublish(accountId, { variantId });
        const reasons: string[] = [];

        if (!prep.suggestedSalePrice || prep.suggestedSalePrice <= 0) {
          reasons.push('Satış fiyatı tanımsız (0 ₺)');
        }
        if (prep.recommendedMode === MarketplacePublishMode.NEW_CATALOG) {
          if (prep.httpsImageCount === 0) {
            reasons.push('HTTPS ürün görseli yok');
          }
          if (prep.brand.status === 'NEEDS_SELECTION') {
            reasons.push(`Marka eşleşmedi (${prep.brand.brandName || 'Tanımsız'})`);
          }
          if (prep.category.status !== 'RESOLVED') {
            reasons.push(`Kategori eşleşmedi (${prep.category.erpCategoryName})`);
          }
          const missingAttrs = prep.requiredAttributes.filter(
            (a) => a.isRequired && !a.currentValue?.trim() && !a.currentValueId?.trim(),
          );
          if (missingAttrs.length > 0) {
            reasons.push(`Eksik zorunlu özellik: ${missingAttrs.map((a) => a.name).join(', ')}`);
          }
        }

        if (reasons.length > 0) {
          needsAttention.push({
            variantId,
            productName: prep.productName,
            sku: prep.effectiveSku,
            reasons,
          });
          continue;
        }

        const attributeOverrides: Record<string, { value?: string; valueId?: string }> = {};
        for (const attr of prep.requiredAttributes) {
          if (attr.currentValue?.trim() || attr.currentValueId?.trim()) {
            attributeOverrides[attr.externalAttributeId] = {
              value: attr.currentValue?.trim() || undefined,
              valueId: attr.currentValueId?.trim() || undefined,
            };
          }
        }

        const pubRes = await this.quickPublish(
          accountId,
          {
            variantId,
            publishMode: prep.recommendedMode,
            salePrice: prep.suggestedSalePrice,
            listPrice: prep.suggestedListPrice,
            externalProductId: prep.catalogMatches[0]?.externalProductId,
            externalSku: prep.effectiveSku,
            externalBarcode: prep.effectiveBarcode || undefined,
            softLaunchZeroStock: dto.softLaunchZeroStock ?? prep.availableStock <= 0,
            externalBrandId: prep.brand.externalBrandId,
            externalBrandName: prep.brand.externalBrandName,
            externalCategoryId: prep.category.externalCategoryId,
            externalCategoryPath: prep.category.externalCategoryPath,
            attributeOverrides,
          },
          auditCtx,
        );

        succeeded.push({
          variantId,
          productName: prep.productName,
          sku: prep.effectiveSku,
          listingId: pubRes.listingId,
          status: (pubRes as { status?: string }).status,
        });
      } catch (err) {
        needsAttention.push({
          variantId,
          productName: variantId,
          sku: '',
          reasons: [err instanceof Error ? err.message : 'Yayınlama sırasında beklenmeyen hata oluştu.'],
        });
      }
    }

    return {
      total: uniqueVariantIds.length,
      succeededCount: succeeded.length,
      needsAttentionCount: needsAttention.length,
      succeeded,
      needsAttention,
    };
  }
}
