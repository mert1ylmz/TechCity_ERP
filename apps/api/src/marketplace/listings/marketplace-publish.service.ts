import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { marketplaceSellableGrades } from '../core/grade-policy';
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
  ContentUpdatePayload,
} from '../interfaces/marketplace.interfaces';
import { pickChannelCode, resolveMarketplaceSku } from '../core/marketplace-sku';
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
    const effectiveSku = resolveMarketplaceSku(listing, effectiveBarcode);

    if (!effectiveSku) blockers.push('Pazaryeri SKU (stockCode) veya barkod tanımlı değil.');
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

      // Hepsiburada'da teklifin satıcı stok kodu ERP/Amazon kodu olmaz: kayıtlı pazaryeri kodu yoksa EAN kullanılır.
      const offerSku =
        listing.account.channel === MarketplaceChannel.HEPSIBURADA &&
        [refVariant.sku, listing.equivalenceGroup?.altCode].some((c) => c && c === effectiveSku)
          ? effectiveBarcode || effectiveSku
          : effectiveSku;

      const offerPreview: NormalizedOfferPayload = {
        // Kart üzerinde bu pazaryeri için kod girilmişse (ör. Hepsiburada SKU) teklif o koda bağlanır.
        externalProductId:
          (listing.externalProductId && listing.externalProductId !== effectiveBarcode ? listing.externalProductId : '') ||
          pickChannelCode(listing.account.channel, refVariant.barcodes) ||
          listing.externalProductId ||
          effectiveBarcode ||
          '',
        externalSku: offerSku || '',
        barcode: effectiveBarcode || '',
        title: product.name,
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
          brandName: product.brand?.name ?? undefined,
          warrantyMonths: product.brand?.warrantyMonths ?? undefined,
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

    // Pazaryerinde zaten satıştaki ürün yeniden oluşturulmaz (aynı barkod hatası ürünü "reddedildi" yapıyordu).
    if (
      listing.listingStatus === MarketplaceListingStatus.ACTIVE &&
      listing.externalProductId &&
      !(await this.isStaleActive(listing.id))
    ) {
      await this.prisma.marketplaceListing.update({ where: { id: listing.id }, data: { isEnabled: true } });
      return {
        listingId: listing.id,
        publishMode: validation.publishMode,
        alreadyLive: true,
        listingStatus: MarketplaceListingStatus.ACTIVE,
        statusReason: undefined as string | undefined,
        batchResult: { syncJobId: '', externalBatchId: '', submittedCount: 0, status: 'SUBMITTED' as const },
        warnings: [...validation.warnings, 'Ürün pazaryerinde zaten satışta; yeniden yayınlanmadı. Stok/fiyat için "Şimdi Güncelle" kullanın.'],
      };
    }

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
        await this.recordPublishFailure(listing, errMsg);
        throw new BadRequestException(`${errMsg} — API loglarını inceleyin.`);
      }

      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: {
          isEnabled: true,
          publishMode: MarketplacePublishMode.CATALOG_MATCH,
          // Teklif toplu işlemle iletilir; canlı olduğu pazaryerinden doğrulanana kadar onay bekliyor sayılır.
          listingStatus: res.externalBatchId
            ? MarketplaceListingStatus.PENDING_APPROVAL
            : MarketplaceListingStatus.ACTIVE,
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

      const verified = await this.verifyListingWithPlatform(listing.id, res.externalBatchId || undefined);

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
        listingStatus: verified?.listingStatus ?? (res.externalBatchId ? MarketplaceListingStatus.PENDING_APPROVAL : MarketplaceListingStatus.ACTIVE),
        statusReason: verified?.reason,
      };
    }

    if (!validation.payloadPreview) {
      throw new BadRequestException(validation.blockers.join(' | '));
    }
    // Ürün pazaryerinde zaten varsa yeniden oluşturulmaz (Trendyol: "tekrarlı ürün oluşturma isteği atılamaz").
    // Stoğu bitip kapanan ürün yeniden açılırken yalnızca stok ve fiyat gönderilir.
    const onPlatform = await this.fetchPlatformStatus(listing.id);
    if (onPlatform && onPlatform.status !== 'UNKNOWN') {
      const payload = validation.payloadPreview;
      if (onPlatform.status === 'REJECTED') {
        const reason = onPlatform.reason || 'Pazaryeri ürünü reddetti (belge/onay gerekli olabilir)';
        await this.prisma.marketplaceListing.update({
          where: { id: listing.id },
          data: { listingStatus: MarketplaceListingStatus.REJECTED, lastError: reason },
        });
        throw new BadRequestException(
          `Ürün pazaryerinde reddedilmiş durumda: ${reason}. Sorun giderilmeden yeniden gönderilemez.`,
        );
      }
      if (onPlatform.status === 'PENDING') {
        await this.prisma.marketplaceListing.update({
          where: { id: listing.id },
          data: {
            isEnabled: true,
            listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
            lastError: onPlatform.reason ?? null,
          },
        });
        return {
          listingId: listing.id,
          publishMode: MarketplacePublishMode.NEW_CATALOG,
          batchResult: { syncJobId: '', externalBatchId: '', submittedCount: 0, status: 'SUBMITTED' as const },
          warnings: [...validation.warnings, 'Ürün pazaryerinde onay sürecinde; yeniden gönderilmedi.'],
          listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
          statusReason: onPlatform.reason,
        };
      }
      if (!adapter.pushStockBatch || !adapter.pushPriceBatch) {
        throw new BadRequestException(
          `${listing.account.channel} pazaryerinde ürün zaten var; adapter stok/fiyat güncellemeyi desteklemediği için yeniden açılamadı.`,
        );
      }
      const stockRes = await adapter.pushStockBatch(
        listing.accountId,
        [{ externalSku: payload.externalSku, barcode: payload.barcode, quantity: payload.quantity }],
        `${idempotencyKey}:stock`,
      );
      const priceRes = await adapter.pushPriceBatch(
        listing.accountId,
        [
          {
            externalSku: payload.externalSku,
            barcode: payload.barcode,
            salePrice: payload.salePrice,
            listPrice: payload.listPrice,
            currency: 'TRY',
          },
        ],
        `${idempotencyKey}:price`,
      );
      if (stockRes.status === 'FAILED' || priceRes.status === 'FAILED') {
        const errMsg = stockRes.errorMessage || priceRes.errorMessage || 'Stok/fiyat güncellemesi başarısız oldu.';
        await this.recordPublishFailure(listing, errMsg);
        throw new BadRequestException(`${errMsg} — API loglarını inceleyin.`);
      }
      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: {
          isEnabled: true,
          listingStatus: MarketplaceListingStatus.ACTIVE,
          externalSku: payload.externalSku,
          externalBarcode: payload.barcode,
          lastSyncedStock: payload.quantity,
          lastSyncedPrice: payload.salePrice,
          lastSyncedAt: new Date(),
          lastError: null,
        },
      });
      await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_REOPEN', 'MarketplaceListing', listing.id, undefined, {
        publishMode: MarketplacePublishMode.NEW_CATALOG,
        quantity: payload.quantity,
        syncJobIds: [stockRes.syncJobId, priceRes.syncJobId],
      });
      this.events?.emit({
        type: 'LISTING_PUBLISHED',
        channel: listing.account.channel,
        accountId: listing.accountId,
        storeName: listing.account.storeName,
        listingId: listing.id,
        remainingStock: payload.quantity,
        title: 'Ürün Yeniden Satışa Açıldı',
        message: `${payload.externalSku} (${listing.account.storeName} · ${listing.account.channel}) stok ve fiyat güncellenerek yeniden satışa açıldı.`,
      });
      return {
        listingId: listing.id,
        publishMode: MarketplacePublishMode.NEW_CATALOG,
        batchResult: stockRes,
        warnings: validation.warnings,
        listingStatus: MarketplaceListingStatus.ACTIVE,
        statusReason: undefined as string | undefined,
      };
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
      await this.recordPublishFailure(listing, errMsg);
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

    const verified = await this.verifyListingWithPlatform(listing.id, res.externalBatchId || undefined);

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
      listingStatus: verified?.listingStatus ?? MarketplaceListingStatus.PENDING_APPROVAL,
      statusReason: verified?.reason,
    };
  }

  /**
   * Ürün kartındaki (veya listeleme düzenlemesindeki) başlık, açıklama ve görselleri pazaryerindeki mevcut ürüne gönderir.
   * Kategori eşleştirmesi/özellik gerektirmez; ürün pazaryerinde zaten var olmalıdır (externalProductId dolu).
   */
  async updateListingContent(listingId: string, auditCtx: AuditContext, options?: { includeAttributes?: boolean }) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: {
        account: true,
        variant: { include: { product: true, barcodes: true } },
        equivalenceGroup: {
          include: { variants: { include: { product: true, barcodes: true } } },
        },
      },
    });
    if (!listing) throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);

    const adapter = this.registry.getAdapter(listing.account.channel);
    if (!adapter.updateProductsBatch) {
      throw new BadRequestException(
        `${listing.account.channel} için içerik güncelleme henüz desteklenmiyor; içeriği satıcı panelinden güncelleyin.`,
      );
    }
    const refVariant =
      listing.variant ??
      listing.equivalenceGroup?.variants.find((v) => v.id === listing.equivalenceGroup?.masterVariantId) ??
      listing.equivalenceGroup?.variants[0];
    if (!refVariant) throw new BadRequestException('Listeleme için kaynak varyant bulunamadı.');

    const product = refVariant.product;
    const custom = ((listing.customPayloadJson ?? {}) as Record<string, unknown>) || {};
    const customTitle = typeof custom.title === 'string' ? custom.title.trim() : '';
    const customDescription = typeof custom.description === 'string' ? custom.description.trim() : '';
    const customImages = Array.isArray(custom.images)
      ? custom.images.filter((u): u is string => typeof u === 'string' && Boolean(u.trim()))
      : [];
    const images = (customImages.length > 0 ? customImages : [product.imageUrl, ...(product.images ?? [])])
      .filter((u): u is string => Boolean(u?.trim()))
      .filter((u, idx, arr) => arr.indexOf(u) === idx)
      .filter((u) => /^https:\/\//i.test(u))
      .slice(0, 8);

    // Özellikler isteğe bağlıdır: kategori eşlemesinden çözülen tam liste gönderilir (Trendyol tümünü birlikte ister).
    let attributes: ContentUpdatePayload['attributes'];
    if (options?.includeAttributes) {
      const validation = await this.validateListingForPublish(listingId);
      const attrBlockers = validation.blockers.filter((b) => /özellik|kategori/i.test(b));
      if (!validation.payloadPreview || attrBlockers.length > 0) {
        throw new BadRequestException(
          `Özellikler gönderilemedi: ${attrBlockers.join(' | ') || 'kategori eşlemesi bulunamadı'}.`,
        );
      }
      attributes = validation.payloadPreview.attributes;
    }

    const title = customTitle || product.name;
    const barcode = listing.externalBarcode || refVariant.barcodes.find((b) => b.verified)?.code || refVariant.barcodes[0]?.code || '';
    const idempotencyKey = `content:${listing.id}:${Date.now()}`;
    const res = await adapter.updateProductsBatch(
      listing.accountId,
      [
        {
          // Barkodla aynı olan kimlik pazaryeri kodu değildir; kartta bu pazaryeri için kod varsa (ör. HB SKU) o kullanılır.
          externalProductId:
            (listing.externalProductId && listing.externalProductId !== barcode ? listing.externalProductId : '') ||
            pickChannelCode(listing.account.channel, refVariant.barcodes) ||
            listing.externalProductId ||
            '',
          externalSku: listing.externalSku || barcode,
          barcode,
          title,
          description: customDescription || product.description || title,
          images,
          ...(attributes ? { attributes } : {}),
        },
      ],
      idempotencyKey,
    );

    if (res.status === 'FAILED') {
      const errMsg = res.errorMessage || 'İçerik güncelleme isteği başarısız oldu.';
      await this.prisma.marketplaceListing.update({ where: { id: listing.id }, data: { lastError: errMsg } });
      throw new BadRequestException(`${errMsg} — API loglarını inceleyin.`);
    }

    await this.prisma.marketplaceListing.update({
      where: { id: listing.id },
      data: { lastError: null, lastSyncedAt: new Date() },
    });
    await this.audit.log(auditCtx, 'MARKETPLACE_LISTING_CONTENT_UPDATE', 'MarketplaceListing', listing.id, undefined, {
      channel: listing.account.channel,
      externalBatchId: res.externalBatchId,
      imageCount: images.length,
    });
    return { listingId: listing.id, batchResult: res };
  }

  /** Başarısız yayın denemesi, zaten satışta/onay bekleyen ürünü "reddedildi"ye çevirmez; yalnızca hatayı kaydeder. */
  private async recordPublishFailure(
    listing: { id: string; listingStatus: MarketplaceListingStatus },
    errMsg: string,
  ) {
    const keepStatus =
      listing.listingStatus === MarketplaceListingStatus.ACTIVE ||
      listing.listingStatus === MarketplaceListingStatus.PENDING_APPROVAL;
    await this.prisma.marketplaceListing.update({
      where: { id: listing.id },
      data: {
        ...(keepStatus ? {} : { listingStatus: MarketplaceListingStatus.REJECTED }),
        lastError: errMsg,
      },
    });
  }

  /** Gönderim takip sonucu hemen başarısız çıktıysa (ör. HB: barkod katalogda yok) ürün reddedildi olarak işaretlenir. */
  private async verifyBatchResult(
    listingId: string,
    batchId: string,
  ): Promise<{ listingStatus: MarketplaceListingStatus; reason?: string } | null> {
    try {
      const l = await this.prisma.marketplaceListing.findUnique({
        where: { id: listingId },
        include: { account: true },
      });
      if (!l) return null;
      const adapter = this.registry.getAdapter(l.account.channel);
      if (!adapter.getBatchStatus) return null;
      const st = await adapter.getBatchStatus(l.accountId, batchId);
      if (st.status !== 'COMPLETED') return null;
      const failed = st.itemResults.find((i) => !i.success);
      if (!failed) return null;
      const reason = failed.errorMessage || 'Pazaryeri aktarımı başarısız oldu';
      await this.prisma.marketplaceListing.update({
        where: { id: listingId },
        data: { listingStatus: MarketplaceListingStatus.REJECTED, lastError: reason },
      });
      return { listingStatus: MarketplaceListingStatus.REJECTED, reason };
    } catch {
      return null;
    }
  }

  /** ACTIVE kaydın pazaryerinde gerçekten reddedilmiş/kapalı olup olmadığını sorar (yalnızca doğrulanabiliyorsa). */
  private async isStaleActive(listingId: string): Promise<boolean> {
    const status = await this.fetchPlatformStatus(listingId);
    return status?.status === 'REJECTED' || status?.status === 'PAUSED' || status?.status === 'NOT_LISTED';
  }

  private async fetchPlatformStatus(listingId: string) {
    try {
      const l = await this.prisma.marketplaceListing.findUnique({
        where: { id: listingId },
        include: { account: true },
      });
      const barcode = l?.externalBarcode?.trim();
      if (!l || !barcode) return null;
      const adapter = this.registry.getAdapter(l.account.channel);
      if (!adapter.getProductStatus) return null;
      const [st] = await adapter.getProductStatus(l.accountId, [
        { barcode, externalSku: l.externalSku?.trim() || undefined },
      ]);
      return st ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Yayından hemen sonra pazaryerindeki gerçek durumu sorar: onaylıysa ACTIVE, reddedilmişse (ör. belge istendi)
   * REJECTED + sebep yazılır. Durum sorgulanamıyorsa (henüz görünmüyor) onay bekliyor olarak kalır.
   */
  private async verifyListingWithPlatform(
    listingId: string,
    batchId?: string,
  ): Promise<{ listingStatus: MarketplaceListingStatus; reason?: string } | null> {
    const st = await this.fetchPlatformStatus(listingId);
    if (!st || st.status === 'UNKNOWN' || st.status === 'NOT_LISTED') {
      return batchId ? this.verifyBatchResult(listingId, batchId) : null;
    }
    if (st.status === 'APPROVED') {
      await this.prisma.marketplaceListing.update({
        where: { id: listingId },
        data: { listingStatus: MarketplaceListingStatus.ACTIVE, lastError: null },
      });
      return { listingStatus: MarketplaceListingStatus.ACTIVE };
    }
    if (st.status === 'REJECTED') {
      const reason = st.reason || 'Pazaryeri tarafından reddedildi (belge/onay gerekli olabilir)';
      await this.prisma.marketplaceListing.update({
        where: { id: listingId },
        data: { listingStatus: MarketplaceListingStatus.REJECTED, lastError: reason },
      });
      return { listingStatus: MarketplaceListingStatus.REJECTED, reason };
    }
    return null;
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

          // İçerik güncelleme işleri ürünün satış durumunu değiştirmez; reddedilen kalemler yalnızca hata olarak işlenir.
          const isContentJob = /CONTENT_UPDATE|PRODUCT_UPDATE/.test(job.jobType);
          if (canUpdateListings && isContentJob) {
            for (const item of st.itemResults.filter((i) => !i.success)) {
              const code = item.barcode?.trim();
              if (!code) continue;
              await this.prisma.marketplaceListing.updateMany({
                where: { accountId: job.accountId, OR: [{ externalBarcode: code }, { externalSku: code }] },
                data: { lastError: `İçerik güncellemesi reddedildi: ${item.errorMessage || 'pazaryeri hatası'}` },
              });
            }
          } else if (canUpdateListings) {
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

  async syncProductStatuses(accountId: string, auditCtx?: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const polledJobs = await this.pollSubmittedJobs(accountId, auditCtx);
    const adapter = this.registry.getAdapter(account.channel);

    let checkedCount = 0;
    let updatedCount = 0;
    const summary = { active: 0, pending: 0, rejected: 0, paused: 0 };

    if (adapter.getProductStatus) {
      const listings = await this.prisma.marketplaceListing.findMany({
        where: {
          accountId,
          externalBarcode: { not: null },
        },
        orderBy: { updatedAt: 'desc' },
      });

      // Tüm listelemeler sorgulanır; platform limitleri adapter içinde (ör. Trendyol 10 sn'de 45 istek) uygulanır.
      const queries = new Map<string, { barcode: string; externalSku?: string; externalProductId?: string }>();
      for (const l of listings) {
        const barcode = l.externalBarcode?.trim();
        if (barcode && !queries.has(barcode)) {
          queries.set(barcode, {
            barcode,
            externalSku: l.externalSku?.trim() || undefined,
            externalProductId: l.externalProductId?.trim() || undefined,
          });
        }
      }

      if (queries.size > 0) {
        const statuses = await adapter.getProductStatus(accountId, Array.from(queries.values()));
        checkedCount = statuses.length;
        const statusByBarcode = new Map(statuses.map((s) => [s.barcode.trim(), s]));

        for (const l of listings) {
          const bc = l.externalBarcode?.trim();
          if (!bc) continue;
          const st = statusByBarcode.get(bc);
          if (!st) continue;

          if (st.status === 'APPROVED') {
            summary.active += 1;
            await this.prisma.marketplaceListing.update({
              where: { id: l.id },
              data: { listingStatus: MarketplaceListingStatus.ACTIVE, lastError: null },
            });
            updatedCount += 1;
          } else if (st.status === 'PENDING') {
            summary.pending += 1;
            await this.prisma.marketplaceListing.update({
              where: { id: l.id },
              data: {
                listingStatus: MarketplaceListingStatus.PENDING_APPROVAL,
                lastError: st.reason || 'Pazaryeri onay / kontrol sürecinde (48 saat)',
              },
            });
            updatedCount += 1;
          } else if (st.status === 'REJECTED') {
            summary.rejected += 1;
            await this.prisma.marketplaceListing.update({
              where: { id: l.id },
              data: {
                listingStatus: MarketplaceListingStatus.REJECTED,
                lastError: st.reason || 'Pazaryeri tarafından reddedildi',
              },
            });
            updatedCount += 1;
          } else if (st.status === 'NOT_LISTED') {
            // Katalogda var ama envanterde satış teklifi yok: "satışta/bağlı" kalmamalı.
            if (
              l.listingStatus === MarketplaceListingStatus.ACTIVE ||
              l.listingStatus === MarketplaceListingStatus.PENDING_APPROVAL ||
              l.listingStatus === MarketplaceListingStatus.REJECTED // eski toplu işlem hatasından kalmış red
            ) {
              await this.prisma.marketplaceListing.update({
                where: { id: l.id },
                data: { listingStatus: MarketplaceListingStatus.DRAFT, lastError: st.reason || null },
              });
              updatedCount += 1;
            } else if (st.reason && l.lastError !== st.reason) {
              // Taslak kayıtta da sebep görünsün (ör. eşleşme onayı bekliyor).
              await this.prisma.marketplaceListing.update({ where: { id: l.id }, data: { lastError: st.reason } });
              updatedCount += 1;
            }
          } else if (st.status === 'PAUSED') {
            summary.paused += 1;
            await this.prisma.marketplaceListing.update({
              where: { id: l.id },
              data: {
                listingStatus: MarketplaceListingStatus.PAUSED,
                lastError: st.reason || null,
              },
            });
            updatedCount += 1;
          } else if (st.reason && l.listingStatus === MarketplaceListingStatus.PENDING_APPROVAL) {
            await this.prisma.marketplaceListing.update({
              where: { id: l.id },
              data: { lastError: st.reason },
            });
            updatedCount += 1;
          }
        }
      }
    }

    if (auditCtx) {
      await this.audit.log(auditCtx, 'MARKETPLACE_PRODUCT_STATUS_SYNC', 'MarketplaceAccount', accountId, undefined, {
        polledJobs,
        checkedCount,
        updatedCount,
        summary,
      });
    }

    return {
      polledJobs,
      checkedCount,
      updatedCount,
      summary,
    };
  }

  async prepareQuickPublish(
    accountId: string,
    params: {
      variantId?: string;
      equivalenceGroupId?: string;
      externalCategoryId?: string;
      externalCategoryPath?: string;
      fillAllRequired?: boolean;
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
    const effectiveSku = resolveMarketplaceSku(existingListing, effectiveBarcode);

    const allowedGrades: QcGrade[] = marketplaceSellableGrades(
      (existingListing?.allowedGrades?.length ?? 0) > 0
        ? existingListing!.allowedGrades
        : account.defaultAllowedGrades.length > 0
          ? account.defaultAllowedGrades
          : [QcGrade.A, QcGrade.B],
    );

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
          } else if (candidates.length > 0 && account.channel === MarketplaceChannel.TRENDYOL) {
            brandResolution = {
              status: 'RESOLVED',
              brandId: product.brandId,
              brandName: product.brand.name,
              externalBrandId: candidates[0].externalBrandId,
              externalBrandName: candidates[0].name,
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
        if (categoryResolution.suggestions.length > 0) {
          const bestCat =
            categoryResolution.suggestions.find((s) => s.isLeaf) ??
            categoryResolution.suggestions[0];
          categoryResolution.status = 'RESOLVED';
          categoryResolution.externalCategoryId = bestCat.externalCategoryId;
          categoryResolution.externalCategoryPath = bestCat.path;
        }
      } catch {
        // Kategori ağacı çekilemezse boş öneri ile döner
      }
    }

    // 3. Özellik Çözümleme (3 Katman + Ürün/Marka Kartı + Akıllı Başlık Çıkarımı + AI)
    const targetExtCatId = categoryResolution.externalCategoryId;
    const requiredAttributes: Array<{
      externalAttributeId: string;
      name: string;
      isRequired: boolean;
      currentValue?: string;
      currentValueId?: string;
      source:
        | 'LISTING_OVERRIDE'
        | 'VARIANT'
        | 'PRODUCT_CARD'
        | 'TITLE_INFERENCE'
        | 'CATEGORY_DEFAULT'
        | 'AI_INFERRED'
        | 'MISSING';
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
          let source:
            | 'LISTING_OVERRIDE'
            | 'VARIANT'
            | 'PRODUCT_CARD'
            | 'TITLE_INFERENCE'
            | 'CATEGORY_DEFAULT'
            | 'AI_INFERRED'
            | 'MISSING' = ovVal || ovValId ? 'LISTING_OVERRIDE' : 'MISSING';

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

          if (source === 'MISSING') {
            const extracted = this.extractProductCardAttribute(
              attr,
              {
                name: product.name,
                model: product.model,
                description: product.description,
                enrichmentData: product.enrichmentData,
              },
              { name: variant.name, attributes: variant.attributes },
              product.brand
                ? {
                    originCountry: product.brand.originCountry,
                    warrantyMonths: product.brand.warrantyMonths,
                    defaultAttributes: product.brand.defaultAttributes,
                  }
                : null,
            );
            if (extracted?.value) {
              currentValue = extracted.value;
              currentValueId = extracted.valueId;
              source = 'PRODUCT_CARD';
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

        // Eksik kalan zorunlu özellikleri Gemini AI ile otomatik tamamla
        const missingForAi = requiredAttributes.filter(
          (a) => a.isRequired && a.source === 'MISSING',
        );
        if (missingForAi.length > 0 && process.env.NODE_ENV !== 'test') {
          const aiFilled = await this.aiInferMissingAttributes(
            {
              name: product.name,
              brandName: product.brand?.name,
              model: product.model,
              description: product.description,
              barcode: effectiveBarcode,
            },
            missingForAi,
          );
          for (const ra of requiredAttributes) {
            const hit = aiFilled[ra.externalAttributeId];
            if (hit?.value) {
              ra.currentValue = hit.value;
              ra.currentValueId = hit.valueId;
              ra.source = 'AI_INFERRED';
            }
          }
        }

        if (params.fillAllRequired !== false) {
          for (const ra of requiredAttributes) {
            if (ra.isRequired && (!ra.currentValue?.trim() && !ra.currentValueId?.trim())) {
              const fb = this.pickSafeFallbackValue(ra, product.model);
              if (fb) {
                ra.currentValue = fb.value;
                ra.currentValueId = fb.valueId;
                ra.source = 'AI_INFERRED';
              }
            }
          }
        }
      } catch {
        // Özellikler alınamazsa boş döner
      }
    }

    const rawImages = [product.imageUrl, ...(product.images ?? [])]
      .filter((u): u is string => Boolean(u?.trim()))
      .filter((u, idx, arr) => arr.indexOf(u) === idx);
    let httpsImages = rawImages.filter((u) => /^https:\/\//i.test(u));
    let autoFetchedImages: string[] = [];

    if (httpsImages.length === 0 && process.env.NODE_ENV !== 'test') {
      autoFetchedImages = await this.autoFetchProductImages(
        product.id,
        `${product.brand?.name ?? ''} ${product.name} ${effectiveBarcode}`.trim(),
      );
      if (autoFetchedImages.length > 0) {
        httpsImages = autoFetchedImages;
      }
    }

    const httpsImageCount = httpsImages.length;

    const existingPriceRule = (existingListing?.priceRuleJson ?? {}) as Record<string, unknown>;
    const existingFixed =
      typeof existingPriceRule.manualOverridePrice === 'number' && existingPriceRule.manualOverridePrice > 0
        ? existingPriceRule.manualOverridePrice
        : typeof existingPriceRule.fixedPrice === 'number' && existingPriceRule.fixedPrice > 0
          ? existingPriceRule.fixedPrice
          : 0;
    const suggestedSalePrice =
      existingFixed > 0
        ? existingFixed
        : eqGroup?.unifiedSalePrice != null && Number(eqGroup.unifiedSalePrice) > 0
          ? Number(eqGroup.unifiedSalePrice)
          : variant.salePrice != null && Number(variant.salePrice) > 0
            ? Number(variant.salePrice)
            : 0;
    const existingList =
      typeof existingPriceRule.manualOverrideListPrice === 'number' && existingPriceRule.manualOverrideListPrice > 0
        ? existingPriceRule.manualOverrideListPrice
        : typeof existingPriceRule.listPrice === 'number' && existingPriceRule.listPrice > 0
          ? existingPriceRule.listPrice
          : undefined;
    const suggestedListPrice = existingList;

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
      autoFetchedImages,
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
      dto.externalSku?.trim() ||
      resolveMarketplaceSku(existingListing, effectiveBarcode);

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
      ...(existingListing?.priceRuleJson && typeof existingListing.priceRuleJson === 'object'
        ? (existingListing.priceRuleJson as Record<string, unknown>)
        : {}),
      manualOverridePrice: Number(dto.salePrice),
      ...(dto.listPrice && Number(dto.listPrice) > 0
        ? { manualOverrideListPrice: Number(dto.listPrice) }
        : {}),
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

  private normalizeTrKey(raw: string): string {
    return raw
      .toLocaleLowerCase('tr-TR')
      .replace(/ğ/g, 'g')
      .replace(/ü/g, 'u')
      .replace(/ş/g, 's')
      .replace(/ı/g, 'i')
      .replace(/ö/g, 'o')
      .replace(/ç/g, 'c')
      .replace(/[^a-z0-9]/g, '');
  }

  private matchAllowedAttributeValue(
    attr: ExternalAttributeDef,
    candidate: string,
  ): { value: string; valueId?: string } {
    const clean = candidate.trim();
    if (!attr.values || attr.values.length === 0) {
      return { value: clean };
    }
    const cleanLow = clean.toLocaleLowerCase('tr-TR');
    const cleanFold = this.normalizeTrKey(clean);
    const exact = attr.values.find(
      (v) => v.name.trim().toLocaleLowerCase('tr-TR') === cleanLow || this.normalizeTrKey(v.name) === cleanFold,
    );
    if (exact) return { value: exact.name, valueId: exact.id };
    return { value: clean };
  }

  private extractProductCardAttribute(
    attr: ExternalAttributeDef,
    product: {
      name: string;
      model?: string | null;
      description?: string | null;
      enrichmentData?: unknown;
    },
    variant: {
      name?: string | null;
      attributes?: unknown;
    },
    brand: {
      originCountry?: string | null;
      warrantyMonths?: number | null;
      defaultAttributes?: unknown;
    } | null,
  ): { value: string; valueId?: string } | null {
    const attrKey = this.normalizeTrKey(attr.name);

    // 1. Variant.attributes + Brand.defaultAttributes + Product.enrichmentData düzleştirilmiş anahtar havuzu
    const flatMap = new Map<string, string>();
    const absorbObj = (obj: unknown) => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (v == null) continue;
        if (typeof v === 'object' && !Array.isArray(v)) {
          absorbObj(v);
        } else if (!Array.isArray(v)) {
          const s = String(v).trim();
          if (s) flatMap.set(this.normalizeTrKey(k), s);
        }
      }
    };
    absorbObj(brand?.defaultAttributes);
    absorbObj(product.enrichmentData);
    absorbObj(variant.attributes);

    const directHit = flatMap.get(attrKey);
    if (directHit) {
      return this.matchAllowedAttributeValue(attr, directHit);
    }

    // 2. Eş Anlamlı Alanlar (Renk, Menşei, Garanti Süresi, Model)
    const lookupAliases = (aliases: string[]): string | undefined => {
      for (const al of aliases) {
        const val = flatMap.get(this.normalizeTrKey(al));
        if (val) return val;
      }
      return undefined;
    };

    if (attrKey === 'renk' || attrKey === 'webcolor' || attrKey === 'color') {
      const fromMap = lookupAliases(['renk', 'color', 'colour', 'webcolor', 'urununrengi']);
      if (fromMap) return this.matchAllowedAttributeValue(attr, fromMap);

      const textLow = `${product.name} ${variant.name ?? ''} ${product.description ?? ''}`.toLocaleLowerCase('tr-TR');
      const colorTable: Array<[RegExp, string[]]> = [
        [/\b(siyah|black|midnight|uzay grisi)\b/i, ['Siyah', 'Black']],
        [/\b(beyaz|white|starlight)\b/i, ['Beyaz', 'White']],
        [/\b(gri|gray|grey|antrasit)\b/i, ['Gri', 'Gray']],
        [/\b(mavi|blue|gök mavisi|açık mavi)\b/i, ['Mavi', 'Blue']],
        [/\b(lacivert|navy)\b/i, ['Lacivert', 'Navy']],
        [/\b(kırmızı|kirmizi|red)\b/i, ['Kırmızı', 'Red']],
        [/\b(yeşil|yesil|green|mint)\b/i, ['Yeşil', 'Green']],
        [/\b(pembe|pink|rose|rosegold)\b/i, ['Pembe', 'Pink']],
        [/\b(mor|purple|violet|lila)\b/i, ['Mor', 'Purple']],
        [/\b(sarı|sari|yellow)\b/i, ['Sarı', 'Yellow']],
        [/\b(turuncu|orange)\b/i, ['Turuncu', 'Orange']],
        [/\b(altın|altin|gold)\b/i, ['Altın', 'Gold']],
        [/\b(gümüş|gumus|silver)\b/i, ['Gümüş', 'Silver']],
        [/\b(bej|beige|krem)\b/i, ['Bej', 'Beige']],
        [/\b(kahverengi|brown)\b/i, ['Kahverengi', 'Brown']],
      ];
      for (const [rx, candidates] of colorTable) {
        if (!rx.test(textLow)) continue;
        if (attr.values && attr.values.length > 0) {
          for (const c of candidates) {
            const matched = attr.values.find(
              (v) => v.name.trim().toLocaleLowerCase('tr-TR') === c.toLocaleLowerCase('tr-TR'),
            );
            if (matched) return { value: matched.name, valueId: matched.id };
          }
        }
        return { value: candidates[0] };
      }
    }

    if (attrKey.includes('mensei') || attrKey === 'origin' || attrKey === 'origincountry') {
      const rawOrigin = lookupAliases(['mensei', 'origin', 'origincountry', 'uretimyeri']) ?? brand?.originCountry?.trim();
      if (rawOrigin) {
        const originNorm = this.normalizeTrKey(rawOrigin);
        const countryCodeMap: Record<string, string[]> = {
          cin: ['CN', 'Çin'],
          china: ['CN', 'Çin'],
          cn: ['CN', 'Çin'],
          turkiye: ['TR', 'Türkiye'],
          turkey: ['TR', 'Türkiye'],
          tr: ['TR', 'Türkiye'],
          guneykore: ['KR', 'Güney Kore'],
          kore: ['KR', 'Güney Kore'],
          southkorea: ['KR', 'Güney Kore'],
          kr: ['KR', 'Güney Kore'],
          almanya: ['DE', 'Almanya'],
          germany: ['DE', 'Almanya'],
          de: ['DE', 'Almanya'],
          abd: ['US', 'Amerika', 'ABD'],
          usa: ['US', 'Amerika', 'ABD'],
          us: ['US', 'Amerika', 'ABD'],
          japonya: ['JP', 'Japonya'],
          japan: ['JP', 'Japonya'],
          jp: ['JP', 'Japonya'],
          vietnam: ['VN', 'Vietnam'],
          vn: ['VN', 'Vietnam'],
          tayvan: ['TW', 'Tayvan'],
          taiwan: ['TW', 'Tayvan'],
          tw: ['TW', 'Tayvan'],
          hindistan: ['IN', 'Hindistan'],
          india: ['IN', 'Hindistan'],
          in: ['IN', 'Hindistan'],
        };
        const aliases = countryCodeMap[originNorm] ?? [rawOrigin];
        if (attr.values && attr.values.length > 0) {
          for (const al of aliases) {
            const matched = attr.values.find(
              (v) =>
                v.name.trim().toLocaleLowerCase('tr-TR') === al.toLocaleLowerCase('tr-TR') ||
                this.normalizeTrKey(v.name) === this.normalizeTrKey(al),
            );
            if (matched) return { value: matched.name, valueId: matched.id };
          }
        }
        return { value: aliases[0] };
      }
    }

    if (attrKey.includes('garantisuresi') || attrKey === 'garanti' || attrKey === 'warranty') {
      const rawWarranty = lookupAliases(['garantisuresi', 'garanti', 'warranty', 'warrantymonths']);
      const months =
        rawWarranty && /^\d+$/.test(rawWarranty)
          ? Number(rawWarranty)
          : brand?.warrantyMonths && brand.warrantyMonths > 0
            ? brand.warrantyMonths
            : undefined;
      if (months) {
        const candidates =
          months % 12 === 0
            ? [`${months / 12} Yıl`, `${months} Ay`]
            : [`${months} Ay`];
        if (attr.values && attr.values.length > 0) {
          for (const c of candidates) {
            const matched = attr.values.find(
              (v) => this.normalizeTrKey(v.name) === this.normalizeTrKey(c),
            );
            if (matched) return { value: matched.name, valueId: matched.id };
          }
        }
        return { value: candidates[0] };
      }
      if (rawWarranty) return this.matchAllowedAttributeValue(attr, rawWarranty);
    }

    if (attrKey === 'model' && product.model?.trim()) {
      return this.matchAllowedAttributeValue(attr, product.model.trim());
    }

    // 3. Var / Yok (Boolean) Özelliklerin Ürün Adı ve Açıklamadan Çıkarımı
    const hasVar = attr.values?.some((v) => v.name.trim().toLocaleLowerCase('tr-TR') === 'var');
    if (hasVar) {
      const fullText = `${product.name} ${variant.name ?? ''} ${product.description ?? ''}`.toLocaleLowerCase('tr-TR');
      const boolRules: Array<[string, RegExp]> = [
        ['mikrofon', /\b(mikrofon|mikrofonlu|mic|handsfree|tws|görüşme)\b/i],
        ['aktifgurultuonleme', /\b(anc|aktif gürültü|noise cancel|gürültü engelleme)\b/i],
        ['bluetooth', /\b(bluetooth|tws|kablosuz|bt\s*5)\b/i],
        ['dokunmatik', /\b(dokunmatik|touch|touchscreen|touch control|dokunarak)\b/i],
        ['suyadayanikli', /\b(ipx\d|ip6\d|ip5\d|suya dayanıklı|su geçirmez|waterproof)\b/i],
        ['kablosuzsarj', /\b(kablosuz şarj|wireless charg|magsafe|\bqi\b)\b/i],
      ];
      for (const [ruleKey, rx] of boolRules) {
        if (attrKey.includes(ruleKey) && rx.test(fullText)) {
          return this.matchAllowedAttributeValue(attr, 'Var');
        }
      }
    }

    return null;
  }

  private async aiInferMissingAttributes(
    product: {
      name: string;
      brandName?: string | null;
      model?: string | null;
      description?: string | null;
      barcode?: string;
    },
    missingAttrs: Array<{
      externalAttributeId: string;
      name: string;
      allowCustomValue: boolean;
      values: Array<{ id: string; name: string }>;
    }>,
  ): Promise<Record<string, { value: string; valueId?: string }>> {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey || missingAttrs.length === 0) return {};

    try {
      const promptSpec = missingAttrs.map((a) => ({
        id: a.externalAttributeId,
        name: a.name,
        allowCustomValue: a.allowCustomValue,
        allowedValues: a.values.slice(0, 120).map((v) => v.name),
      }));

      const prompt = [
        'Sen uzman bir e-ticaret katalog yöneticisisin. Verilen marka, model, ürün adı, açıklama ve kendi ürün bilgin ile listedeki TÜM eksik pazaryeri özelliklerini eksiksiz doldur.',
        `Ürün Adı: ${product.name}`,
        product.brandName ? `Marka: ${product.brandName}` : '',
        product.model ? `Model: ${product.model}` : '',
        product.barcode ? `Barkod: ${product.barcode}` : '',
        product.description ? `Açıklama: ${product.description.slice(0, 800)}` : '',
        'Doldurulacak zorunlu özellikler:',
        JSON.stringify(promptSpec),
        'Kesin Kurallar:',
        '1. Çıktı SADECE geçerli bir JSON objesi olsun: { "<id>": "<değer>" }.',
        '2. Listedeki HER id için mutlaka bir değer döndür, hiçbir zorunlu alanı boş bırakma.',
        '3. Bir özelliğin allowedValues dizisi boş değilse ve allowCustomValue false ise MUTLAKA allowedValues içinden birebir eşleşen en uygun değeri seç. Kesin bilgi yoksa allowedValues içindeki en güvenli standart seçeneği (ör. "Belirtilmemiş", "Standart", "Yok", "2 Yıl", "CN", "Siyah" vb.) seç.',
      ]
        .filter(Boolean)
        .join('\n');

      let parsed: Record<string, unknown> | null = null;
      for (const modelName of ['gemini-2.5-flash', 'gemini-2.0-flash']) {
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                  temperature: 0.1,
                  responseMimeType: 'application/json',
                },
              }),
              signal: AbortSignal.timeout(12_000),
            },
          );
          if (!res.ok) continue;
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
          if (!rawText) continue;
          const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
          parsed = JSON.parse(cleanJson) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') break;
        } catch {
          // sonraki modele geç
        }
      }
      if (!parsed) return {};

      const out: Record<string, { value: string; valueId?: string }> = {};

      for (const attr of missingAttrs) {
        const val = parsed[attr.externalAttributeId];
        if (val == null) continue;
        const valStr = String(val).trim();
        if (!valStr) continue;

        if (attr.values.length > 0) {
          const valLow = valStr.toLocaleLowerCase('tr-TR');
          const valNorm = this.normalizeTrKey(valStr);
          const exact =
            attr.values.find(
              (v) =>
                v.name.trim().toLocaleLowerCase('tr-TR') === valLow ||
                this.normalizeTrKey(v.name) === valNorm,
            ) ??
            attr.values.find((v) => {
              const vn = this.normalizeTrKey(v.name);
              return vn.length >= 2 && (vn.includes(valNorm) || valNorm.includes(vn));
            });
          if (exact) {
            out[attr.externalAttributeId] = { value: exact.name, valueId: exact.id };
          } else if (attr.allowCustomValue) {
            out[attr.externalAttributeId] = { value: valStr };
          }
        } else {
          out[attr.externalAttributeId] = { value: valStr };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private pickSafeFallbackValue(
    attr: {
      name: string;
      allowCustomValue: boolean;
      values: Array<{ id: string; name: string }>;
    },
    model?: string | null,
  ): { value: string; valueId?: string } | null {
    if (attr.values.length > 0) {
      const preferredOrder = ['belirtilmemis', 'standart', 'yok', 'diger', '2yil', 'cn', 'siyah'];
      for (const pref of preferredOrder) {
        const hit = attr.values.find((v) => this.normalizeTrKey(v.name) === pref);
        if (hit) return { value: hit.name, valueId: hit.id };
      }
      return { value: attr.values[0].name, valueId: attr.values[0].id };
    }
    if (attr.allowCustomValue) {
      const key = this.normalizeTrKey(attr.name);
      if (key === 'model' && model?.trim()) return { value: model.trim() };
      return { value: 'Standart' };
    }
    return null;
  }

  private async autoFetchProductImages(productId: string, query: string): Promise<string[]> {
    const serperKey = process.env.SERPER_API_KEY?.trim();
    if (!serperKey || !query.trim()) return [];

    try {
      const res = await fetch('https://google.serper.dev/images', {
        method: 'POST',
        headers: {
          'X-API-KEY': serperKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ q: query.trim(), gl: 'tr', hl: 'tr', num: 8 }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { images?: Array<{ imageUrl?: string }> };
      const urls = (data.images ?? [])
        .map((img) => img.imageUrl?.trim() ?? '')
        .filter((u) => /^https:\/\//i.test(u) && !/\.svg(\?|$)/i.test(u) && !u.includes('gstatic.com'))
        .filter((u, idx, arr) => arr.indexOf(u) === idx)
        .slice(0, 3);

      if (urls.length > 0 && typeof this.prisma.product?.update === 'function') {
        await this.prisma.product.update({
          where: { id: productId },
          data: {
            imageUrl: urls[0],
            images: urls,
          },
        });
      }
      return urls;
    } catch {
      return [];
    }
  }
}
