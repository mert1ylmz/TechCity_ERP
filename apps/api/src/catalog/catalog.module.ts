import { Module } from '@nestjs/common';
import { AmazonSpApiService } from './amazon-sp-api.service';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogImportController } from './catalog-import.controller';
import { CatalogImportService } from './catalog-import.service';
import { EnrichmentService } from './enrichment.service';
import { EquivalenceService } from './equivalence.service';
import { HepsiburadaService } from './hepsiburada.service';
import { ProductIdentityService } from './product-identity.service';
import { ProductTranslatorService } from './product-translator.service';
import { TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';

@Module({
  controllers: [CatalogController, CatalogImportController],
  providers: [
    AmazonSpApiService,
    CatalogService,
    CatalogImportService,
    EnrichmentService,
    EquivalenceService,
    HepsiburadaService,
    ProductIdentityService,
    ProductTranslatorService,
    TurkishCatalogIntelligenceService,
  ],
  exports: [TurkishCatalogIntelligenceService, EquivalenceService, ProductIdentityService, ProductTranslatorService],
})
export class CatalogModule {}
