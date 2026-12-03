import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  BarcodeType,
  MarketplaceChannel,
  MarketplaceListingStatus,
  MarketplacePublishMode,
  MarketplaceSyncJobStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplaceEventsService } from '../events/marketplace-events.service';
import {
  BatchSubmissionResult,
  ExternalCatalogMatch,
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
    const resolvedAttributes: Array<{ attributeId: string; valueId?: string; customValue?: string }> = [];

    if (catMapping) {
      for (const attrMap of catMapping.attributeMappings) {
        const rawVal = attrMap.erpAttributeKey ? variantAttrs[attrMap.erpAttributeKey] : undefined;
        const valueMap = (attrMap.valueMapJson ?? {}) as Record<string, string>;
        const rawStr = rawVal != null && String(rawVal).trim() ? String(rawVal).trim() : undefined;
        const valueFromMap = rawStr ? valueMap[rawStr] : undefined;
        const mappedVal = valueFromMap || rawStr || attrMap.defaultValue || undefined;

        if (attrMap.isRequired && !mappedVal) {
          blockers.push(`Zorunlu kategori özelliği eksik: ${attrMap.externalAttributeName}`);
        } else if (mappedVal) {
          const isNumericValueId = Boolean(valueFromMap && /^\d+$/.test(String(valueFromMap).trim()));
          resolvedAttributes.push(
            isNumericValueId
              ? {
                  attributeId: attrMap.externalAttributeId,
                  valueId: String(mappedVal).trim(),
                }
              : {
                  attributeId: attrMap.externalAttributeId,
                  customValue: mappedVal,
                },
          );
        }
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
}
