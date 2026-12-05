import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { pickListingBarcode, resolveMarketplaceSku } from '../core/marketplace-sku';

export type PriceGuardrailStatus =
  | 'OK'
  | 'BLOCKED_ZERO_PRICE'
  | 'BLOCKED_BELOW_MIN_PRICE'
  | 'PRICE_GUARDRAIL_HOLD';

export interface PriceRuleConfig {
  commissionRatePct?: number;
  fixedCargoCost?: number;
  extraMarkupPct?: number;
  manualOverridePrice?: number;
  manualOverrideListPrice?: number;
  maxDropPercent?: number;
}

export interface ComputedListingPrice {
  basePrice: number;
  computedPrice: number;
  listPrice: number;
  guardrailStatus: PriceGuardrailStatus;
  guardrailReason?: string;
  dropPct?: number;
}

@Injectable()
export class MarketplacePricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly audit: AuditService,
  ) { }

  computeListingPrice(listing: {
    priceRuleJson?: Prisma.JsonValue | null;
    minAllowedPrice?: Prisma.Decimal | number | string | null;
    lastSyncedPrice?: Prisma.Decimal | number | string | null;
    variant?: { salePrice?: Prisma.Decimal | number | string | null; listPrice?: Prisma.Decimal | number | string | null } | null;
    equivalenceGroup?: { unifiedSalePrice?: Prisma.Decimal | number | string | null } | null;
  }): ComputedListingPrice {
    const rule = (listing.priceRuleJson ?? {}) as PriceRuleConfig & {
      fixedPrice?: number;
      listPrice?: number;
    };
    const rawBase =
      listing.equivalenceGroup?.unifiedSalePrice ?? listing.variant?.salePrice ?? 0;
    const basePrice = Number(rawBase) || 0;

    let computedPrice = basePrice;
    const overrideSale =
      typeof rule.manualOverridePrice === 'number' && rule.manualOverridePrice > 0
        ? rule.manualOverridePrice
        : typeof rule.fixedPrice === 'number' && rule.fixedPrice > 0
          ? rule.fixedPrice
          : 0;
    if (overrideSale > 0) {
      computedPrice = overrideSale;
    } else if (basePrice > 0) {
      const cargo = Number(rule.fixedCargoCost ?? 0) || 0;
      const markupPct = Number(rule.extraMarkupPct ?? 0) || 0;
      const commissionPct = Number(rule.commissionRatePct ?? 0) || 0;

      const withMarkupAndCargo = basePrice * (1 + markupPct / 100) + cargo;
      if (commissionPct > 0 && commissionPct < 95) {
        computedPrice = withMarkupAndCargo / (1 - commissionPct / 100);
      } else {
        computedPrice = withMarkupAndCargo;
      }
    }

    computedPrice = Number(Math.max(0, computedPrice).toFixed(2));
    const overrideList =
      typeof rule.manualOverrideListPrice === 'number' && rule.manualOverrideListPrice > 0
        ? rule.manualOverrideListPrice
        : typeof rule.listPrice === 'number' && rule.listPrice > 0
          ? rule.listPrice
          : 0;
    const rawListPrice =
      (overrideList > 0 ? overrideList : Number(listing.variant?.listPrice ?? 0)) || computedPrice;
    const listPrice = Number(Math.max(computedPrice, rawListPrice).toFixed(2));

    if (computedPrice <= 0) {
      return {
        basePrice,
        computedPrice: 0,
        listPrice: 0,
        guardrailStatus: 'BLOCKED_ZERO_PRICE',
        guardrailReason: 'Baz satış fiyatı tanımlı değil veya 0 TL.',
      };
    }

    const minAllowed = listing.minAllowedPrice != null ? Number(listing.minAllowedPrice) : null;
    if (minAllowed !== null && computedPrice < minAllowed) {
      return {
        basePrice,
        computedPrice,
        listPrice,
        guardrailStatus: 'BLOCKED_BELOW_MIN_PRICE',
        guardrailReason: `Hesaplanan fiyat (${computedPrice} TL), alt sınır (${minAllowed} TL) altında.`,
      };
    }

    const lastSynced = listing.lastSyncedPrice != null ? Number(listing.lastSyncedPrice) : null;
    const maxDrop = Number(rule.maxDropPercent ?? 20);
    if (lastSynced !== null && lastSynced > 0 && computedPrice < lastSynced) {
      const dropPct = Number((((lastSynced - computedPrice) / lastSynced) * 100).toFixed(2));
      if (dropPct > maxDrop) {
        return {
          basePrice,
          computedPrice,
          listPrice,
          guardrailStatus: 'PRICE_GUARDRAIL_HOLD',
          guardrailReason: `Fiyat düşüşü (%${dropPct}) belirlenen eşiği (%${maxDrop}) aşıyor; yönetici onayı gerekli.`,
          dropPct,
        };
      }
      return { basePrice, computedPrice, listPrice, guardrailStatus: 'OK', dropPct };
    }

    return { basePrice, computedPrice, listPrice, guardrailStatus: 'OK' };
  }

  async syncListingPrice(
    listingId: string,
    auditCtx: AuditContext,
    options?: { forceApprove?: boolean },
  ) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
      include: {
        account: true,
        variant: { include: { barcodes: true } },
        equivalenceGroup: true,
      },
    });
    if (!listing) {
      throw new NotFoundException(`Listeleme bulunamadı: ${listingId}`);
    }
    if (!listing.isEnabled) {
      throw new BadRequestException('Listeleme yayına açık değil (isEnabled=false).');
    }

    const barcode = pickListingBarcode(listing.externalBarcode, listing.variant?.barcodes);
    const sku = resolveMarketplaceSku(listing, barcode);
    if (!sku) {
      throw new BadRequestException('Pazaryeri SKU bilgisi eksik; fiyat gönderilemez.');
    }

    const calc = this.computeListingPrice(listing);
    if (calc.guardrailStatus === 'BLOCKED_ZERO_PRICE' || calc.guardrailStatus === 'BLOCKED_BELOW_MIN_PRICE') {
      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: { lastError: calc.guardrailReason },
      });
      throw new BadRequestException(calc.guardrailReason);
    }

    if (calc.guardrailStatus === 'PRICE_GUARDRAIL_HOLD' && !options?.forceApprove) {
      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: { lastError: calc.guardrailReason },
      });
      throw new BadRequestException(calc.guardrailReason);
    }

    const adapter = this.registry.getAdapter(listing.account.channel);
    if (!adapter.pushPriceBatch) {
      throw new BadRequestException(`${listing.account.channel} adapter'ı fiyat gönderimini desteklemiyor.`);
    }

    const idempotencyKey = `price:${listing.id}:${Date.now()}`;
    const res = await adapter.pushPriceBatch(
      listing.accountId,
      [
        {
          externalSku: sku,
          barcode,
          salePrice: calc.computedPrice,
          listPrice: calc.listPrice,
          currency: 'TRY',
        },
      ],
      idempotencyKey,
    );

    if (res.status === 'FAILED') {
      await this.prisma.marketplaceListing.update({
        where: { id: listing.id },
        data: { lastError: 'Fiyat batch gönderimi başarısız oldu.' },
      });
      throw new BadRequestException('Fiyat batch gönderimi başarısız oldu; API loglarını inceleyin.');
    }

    await this.prisma.marketplaceListing.update({
      where: { id: listing.id },
      data: {
        lastSyncedPrice: calc.computedPrice,
        lastSyncedAt: new Date(),
        lastError: null,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_PRICE_SYNC', 'MarketplaceListing', listing.id, undefined, {
      computedPrice: calc.computedPrice,
      listPrice: calc.listPrice,
      forceApprove: Boolean(options?.forceApprove),
      syncJobId: res.syncJobId,
    });

    return {
      listingId: listing.id,
      price: calc.computedPrice,
      listPrice: calc.listPrice,
      batchResult: res,
    };
  }
}
