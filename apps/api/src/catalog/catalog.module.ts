import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogImportController } from './catalog-import.controller';
import { CatalogImportService } from './catalog-import.service';
import { EnrichmentService } from './enrichment.service';
import { EquivalenceService } from './equivalence.service';
import { HepsiburadaService } from './hepsiburada.service';
import { ProductIdentityService } from './product-identity.service';
import { TurkishCatalogIntelligenceService } from './turkish-catalog-intelligence.service';

@Module({
  controllers: [CatalogController, CatalogImportController],
  providers: [
    CatalogService,
    CatalogImportService,
    EnrichmentService,
    EquivalenceService,
    HepsiburadaService,
    ProductIdentityService,
    TurkishCatalogIntelligenceService,
  ],
  exports: [TurkishCatalogIntelligenceService, EquivalenceService, ProductIdentityService],
})
export class CatalogModule {}
