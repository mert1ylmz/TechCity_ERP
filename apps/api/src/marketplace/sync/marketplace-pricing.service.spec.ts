import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { MarketplacePricingService } from './marketplace-pricing.service';

describe('MarketplacePricingService', () => {
  let service: MarketplacePricingService;

  beforeEach(() => {
    service = new MarketplacePricingService(
      {} as PrismaService,
      {} as AdapterRegistryService,
      { log: jest.fn() } as unknown as AuditService,
    );
  });

  it('computes commission + cargo price correctly', () => {
    const res = service.computeListingPrice({
      variant: { salePrice: 800, listPrice: 1000 },
      priceRuleJson: { commissionRatePct: 20, fixedCargoCost: 40 },
    });
    // (800 + 40) / (1 - 0.20) = 840 / 0.8 = 1050
    expect(res.computedPrice).toBe(1050);
    expect(res.listPrice).toBe(1050);
    expect(res.guardrailStatus).toBe('OK');
  });

  it('blocks price below minAllowedPrice', () => {
    const res = service.computeListingPrice({
      variant: { salePrice: 500 },
      minAllowedPrice: 600,
    });
    expect(res.guardrailStatus).toBe('BLOCKED_BELOW_MIN_PRICE');
  });

  it('holds price when drop exceeds maxDropPercent', () => {
    const res = service.computeListingPrice({
      variant: { salePrice: 700 },
      lastSyncedPrice: 1000,
      priceRuleJson: { maxDropPercent: 20 },
    });
    expect(res.dropPct).toBe(30);
    expect(res.guardrailStatus).toBe('PRICE_GUARDRAIL_HOLD');
  });
});
