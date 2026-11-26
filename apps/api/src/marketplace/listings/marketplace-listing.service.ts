import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MarketplaceListingStatus, MarketplacePublishMode, Prisma, QcGrade } from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { CreateMarketplaceListingDto, UpdateMarketplaceListingDto } from '../dto';
import { MarketplacePricingService } from '../sync/marketplace-pricing.service';
import { MarketplaceStockService } from '../sync/marketplace-stock.service';

@Injectable()
export class MarketplaceListingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly pricingSvc: MarketplacePricingService,
    private readonly audit: AuditService,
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

  async createListing(dto: CreateMarketplaceListingDto, auditCtx: AuditContext) {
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

  async updateListing(id: string, dto: UpdateMarketplaceListingDto, auditCtx: AuditContext) {
    const existing = await this.prisma.marketplaceListing.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Listeleme bulunamadı: ${id}`);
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
              ? MarketplaceListingStatus.ACTIVE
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
  async reconcileStoreProducts(accountId: string, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchStoreProducts) {
      throw new BadRequestException(`${account.channel} adapter'ı mağaza ürün sorgulamayı desteklemiyor.`);
    }

    const remote = await adapter.fetchStoreProducts(account.id, { page: 0, size: 100 });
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

      if (existing) {
        await this.prisma.marketplaceListing.update({
          where: { id: existing.id },
          data: {
            externalProductId: item.externalProductId ?? existing.externalProductId,
            externalSku: item.stockCode ?? existing.externalSku,
            externalBarcode: item.barcode ?? existing.externalBarcode,
            lastSyncedStock: item.quantity ?? existing.lastSyncedStock,
            lastSyncedPrice: item.salePrice ?? existing.lastSyncedPrice,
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
            listingStatus: MarketplaceListingStatus.DRAFT,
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
}
