import { Module } from '@nestjs/common';
import { MarketplaceModule } from '../marketplace/marketplace.module';
import { QcAnalyticsService } from './qc-analytics.service';
import { QcCustomerReturnsService } from './qc-customer-returns.service';
import { QcController } from './qc.controller';
import { QcService } from './qc.service';
import { SparePartIdsService } from './spare-part-ids.service';

@Module({
  imports: [MarketplaceModule],
  controllers: [QcController],
  providers: [QcService, QcAnalyticsService, SparePartIdsService, QcCustomerReturnsService],
  exports: [QcService, QcAnalyticsService],
})
export class QcModule {}
