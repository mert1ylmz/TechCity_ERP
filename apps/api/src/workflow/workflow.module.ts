import { Module } from '@nestjs/common';
import { AmazonReconciliationController } from './amazon-reconciliation.controller';
import { AmazonReconciliationService } from './amazon-reconciliation.service';
import { WorkflowController } from './workflow.controller';
import { WorkflowService } from './workflow.service';

@Module({
  controllers: [WorkflowController, AmazonReconciliationController],
  providers: [WorkflowService, AmazonReconciliationService],
  exports: [WorkflowService, AmazonReconciliationService],
})
export class WorkflowModule {}
