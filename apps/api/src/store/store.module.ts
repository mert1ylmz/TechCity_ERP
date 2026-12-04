import { Module } from '@nestjs/common';
import { StoreController } from './store.controller';
import { StoreOperationsController } from './store-operations.controller';
import { StoreOperationsService } from './store-operations.service';
import { StoreTransferFlowController } from './store-transfer-flow.controller';
import { StoreTransferFlowService } from './store-transfer-flow.service';
import { StoreService } from './store.service';

@Module({
  controllers: [StoreController, StoreOperationsController, StoreTransferFlowController],
  providers: [StoreService, StoreOperationsService, StoreTransferFlowService],
  exports: [StoreService, StoreOperationsService, StoreTransferFlowService],
})
export class StoreModule {}
