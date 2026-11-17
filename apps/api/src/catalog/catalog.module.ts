import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogImportController } from './catalog-import.controller';
import { CatalogImportService } from './catalog-import.service';

@Module({
  controllers: [CatalogController, CatalogImportController],
  providers: [CatalogService, CatalogImportService],
})
export class CatalogModule {}
