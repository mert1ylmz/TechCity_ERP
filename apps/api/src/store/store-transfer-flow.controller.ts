import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import { StoreTransferFlowService } from './store-transfer-flow.service';
import {
  CreateFlowTransferDto,
  TransferCancelDto,
  TransferCompleteReceiveDto,
  TransferHandoverDto,
  TransferNoteDto,
  TransferScanDto,
} from './transfer-flow.dto';

/**
 * Okutmalı sevkiyat süreci: hazırlık → sevkiyata hazır → personele teslim → personel teslim aldı
 * → yolda → vardı → okutarak teslim alındı. Adım yetkileri serviste yön bazlı kontrol edilir.
 */
@Controller('stores')
export class StoreTransferFlowController {
  constructor(private svc: StoreTransferFlowService) {}

  @RequirePermissions('store.read')
  @Get('transfers/mine')
  myCarrierTasks(@CurrentUser() user: AuthUser) {
    return this.svc.myCarrierTasks(user);
  }

  @RequirePermissions('store.read')
  @Get('transfers/carriers')
  listCarriers() {
    return this.svc.listCarriers();
  }

  @RequirePermissions('store.read')
  @Get(':id/flow-transfers')
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.listTransfers(id);
  }

  @RequirePermissions('store.read')
  @Post(':id/flow-transfers')
  create(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateFlowTransferDto) {
    return this.svc.createTransfer(id, dto, user, ctx);
  }

  @RequirePermissions('store.read')
  @Post('stock-requests/:requestId/start-transfer')
  startFromRequest(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('requestId', ParseUUIDPipe) requestId: string) {
    return this.svc.startFromRequest(requestId, user, ctx);
  }

  @RequirePermissions('store.read')
  @Get('transfers/:transferId/detail')
  detail(@Param('transferId', ParseUUIDPipe) transferId: string) {
    return this.svc.getTransfer(transferId);
  }

  @RequirePermissions('store.read')
  @Post('transfers/:transferId/scan')
  scan(@CurrentUser() user: AuthUser, @Param('transferId', ParseUUIDPipe) transferId: string, @Body() dto: TransferScanDto) {
    return this.svc.scan(transferId, dto, user);
  }

  @RequirePermissions('store.read')
  @Post('transfers/:transferId/items/:itemId/unscan')
  unscan(@CurrentUser() user: AuthUser, @Param('transferId', ParseUUIDPipe) transferId: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.svc.unscan(transferId, itemId, user);
  }

  @RequirePermissions('store.read')
  @Post('transfers/:transferId/ready')
  ready(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('transferId', ParseUUIDPipe) transferId: string, @Body() dto: TransferNoteDto) {
    return this.svc.markReady(transferId, dto, user, ctx);
  }

  @RequirePermissions('store.read')
  @Post('transfers/:transferId/handover')
  handover(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('transferId', ParseUUIDPipe) transferId: string, @Body() dto: TransferHandoverDto) {
    return this.svc.handover(transferId, dto, user, ctx);
  }

  @RequirePermissions('store.carry')
  @Post('transfers/:transferId/carrier-accept')
  carrierAccept(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('transferId', ParseUUIDPipe) transferId: string) {
    return this.svc.carrierAccept(transferId, user, ctx);
  }

  @RequirePermissions('store.carry')
  @Post('transfers/:transferId/depart')
  depart(@CurrentUser() user: AuthUser, @Param('transferId', ParseUUIDPipe) transferId: string) {
    return this.svc.depart(transferId, user);
  }

  @RequirePermissions('store.carry')
  @Post('transfers/:transferId/arrive')
  arrive(@CurrentUser() user: AuthUser, @Param('transferId', ParseUUIDPipe) transferId: string) {
    return this.svc.arrive(transferId, user);
  }

  @RequirePermissions('store.read')
  @Post('transfers/:transferId/complete-receive')
  completeReceive(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('transferId', ParseUUIDPipe) transferId: string, @Body() dto: TransferCompleteReceiveDto) {
    return this.svc.completeReceive(transferId, dto, user, ctx);
  }

  @RequirePermissions('store.read')
  @Post('transfers/:transferId/cancel-flow')
  cancel(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('transferId', ParseUUIDPipe) transferId: string, @Body() dto: TransferCancelDto) {
    return this.svc.cancel(transferId, dto, user, ctx);
  }
}
