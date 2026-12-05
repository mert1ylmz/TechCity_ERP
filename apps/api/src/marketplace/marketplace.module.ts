import { Module } from '@nestjs/common';
import { AmazonAdapter } from './adapters/amazon/amazon.adapter';
import { HepsiburadaAdapter } from './adapters/hepsiburada/hepsiburada.adapter';
import { IdefixAdapter } from './adapters/idefix/idefix.adapter';
import { N11Adapter } from './adapters/n11/n11.adapter';
import { TrendyolAdapter } from './adapters/trendyol/trendyol.adapter';
import { AdapterRegistryService } from './core/adapter-registry.service';
import { CredentialCryptoService } from './core/credential-crypto.service';
import { MarketplaceEventsService } from './events/marketplace-events.service';
import { MarketplaceInvoiceService } from './invoicing/marketplace-invoice.service';
import { MarketplaceListingService } from './listings/marketplace-listing.service';
import { MarketplacePublishService } from './listings/marketplace-publish.service';
import { MarketplaceLogService } from './logging/marketplace-log.service';
import { MarketplaceMappingService } from './mapping/marketplace-mapping.service';
import { MarketplaceController } from './marketplace.controller';
import { MarketplaceService } from './marketplace.service';
import { MarketplaceOrderService } from './orders/marketplace-order.service';
import { MarketplaceOutboxService } from './queues/marketplace-outbox.service';
import { MarketplaceSchedulerService } from './queues/marketplace-scheduler.service';
import { MarketplaceReturnService } from './returns/marketplace-return.service';
import { MarketplacePricingService } from './sync/marketplace-pricing.service';
import { MarketplaceStockService } from './sync/marketplace-stock.service';
import { HepsiburadaWebhookController } from './webhooks/hepsiburada-webhook.controller';
import { MarketplaceWebhookController } from './webhooks/marketplace-webhook.controller';

@Module({
  controllers: [MarketplaceController, MarketplaceWebhookController, HepsiburadaWebhookController],
  providers: [
    CredentialCryptoService,
    MarketplaceEventsService,
    MarketplaceLogService,
    MarketplaceOutboxService,
    N11Adapter,
    TrendyolAdapter,
    HepsiburadaAdapter,
    AmazonAdapter,
    IdefixAdapter,
    AdapterRegistryService,
    MarketplacePricingService,
    MarketplaceStockService,
    MarketplaceMappingService,
    MarketplacePublishService,
    MarketplaceListingService,
    MarketplaceOrderService,
    MarketplaceReturnService,
    MarketplaceInvoiceService,
    MarketplaceSchedulerService,
    MarketplaceService,
    { provide: 'MARKETPLACE_CONTENT_SYNC', useExisting: MarketplaceListingService },
  ],
  exports: [
    CredentialCryptoService,
    MarketplaceEventsService,
    MarketplaceLogService,
    MarketplaceOutboxService,
    AdapterRegistryService,
    MarketplacePricingService,
    MarketplaceStockService,
    MarketplaceMappingService,
    MarketplacePublishService,
    MarketplaceListingService,
    MarketplaceOrderService,
    MarketplaceReturnService,
    MarketplaceInvoiceService,
    MarketplaceSchedulerService,
    MarketplaceService,
  ],
})
export class MarketplaceModule {}
