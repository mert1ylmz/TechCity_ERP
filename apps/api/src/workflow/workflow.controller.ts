import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import {
  AssignBatchDto,
  BindAlternateBarcodeDto,
  CompleteCardWorkDto,
  CreateTripDto,
  GoodsReceiptScanDto,
  MarkShortageDto,
  PreAcceptDto,
  PreAcceptExtraDto,
  RejectTaskDto,
  SetPurchaserDto,
  SubstituteBatchItemDto,
  TripTransitionDto,
  UpdateBatchItemDto,
} from './dto';
import { WorkflowService } from './workflow.service';

@Controller('workflow')
export class WorkflowController {
  constructor(private svc: WorkflowService) {}

  /** Giriş yapmış kullanıcı görevlerini görür. Yöneticiler scope='all' ile tüm ekibin görevlerini takip edebilir. */
  @Get('tasks')
  myTasks(
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: 'all' | 'me',
    @Query('staffId') staffId?: string,
  ) {
    return this.svc.myTasks(user, { scope, staffId });
  }

  /** Görev atama listeleri (kullanıcı seçicileri). Yalnızca ad ve rol döner. */
  @Get('staff')
  staff(@Query('permission') permission?: string) {
    return this.svc.listStaff(permission);
  }

  // ── Alım partisi (satın alma belgesi) ──
  @RequirePermissions('catalog.read')
  @Get('batches')
  listBatches() {
    return this.svc.listBatches();
  }

  @RequirePermissions('catalog.read')
  @Get('batches/:id')
  getBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getBatch(id);
  }

  @RequirePermissions('batch.assign')
  @Put('batches/:id/purchaser')
  setPurchaser(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetPurchaserDto,
  ) {
    return this.svc.setPurchaser(user, ctx, id, dto.purchasedById);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/assign')
  assign(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignBatchDto,
  ) {
    return this.svc.assignBatch(user, ctx, id, dto);
  }

  @Post('batches/:id/accept-assignment')
  accept(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.acceptAssignment(user, ctx, id);
  }

  @Post('batches/:id/reject-assignment')
  rejectAssignment(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectTaskDto,
  ) {
    return this.svc.rejectBatchAssignment(user, ctx, id, dto.reason);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/approve-rejection')
  approveBatchRejection(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.approveBatchRejection(user, ctx, id);
  }

  @RequirePermissions('catalog.write')
  @Post('batches/:id/card-work/start')
  startCardWork(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.startCardWork(user, ctx, id);
  }

  @RequirePermissions('catalog.write')
  @Post('batches/:id/card-work/complete')
  completeCardWork(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteCardWorkDto,
  ) {
    return this.svc.completeCardWork(user, ctx, id, dto);
  }

  // ── Dış kabul seferleri ──
  @RequirePermissions('batch.assign')
  @Post('batches/:id/trips')
  createTrip(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTripDto,
  ) {
    return this.svc.createTrip(user, ctx, id, dto);
  }

  @RequirePermissions('receiving.read')
  @Get('trips/pre-accept')
  listPreAccept(@CurrentUser() user: AuthUser) {
    return this.svc.listPreAcceptTrips(user);
  }

  @RequirePermissions('receiving.read')
  @Get('trips/goods-receipt')
  listGoodsReceipt(@CurrentUser() user: AuthUser) {
    return this.svc.listGoodsReceiptTrips(user);
  }

  @RequirePermissions('receiving.read')
  @Get('trips/:id')
  getTrip(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getTrip(id);
  }

  /** Sefer adımları (yola çıktım, vardım, dış kabulü bitirdim, teslim ettim, teslim aldım…). */
  @Post('trips/:id/transition')
  transition(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TripTransitionDto,
  ) {
    return this.svc.transitionTrip(user, ctx, id, dto);
  }

  @Post('trips/:id/reject')
  rejectTripTask(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectTaskDto,
  ) {
    return this.svc.rejectTripTask(user, ctx, id, dto.reason);
  }

  @Post('trips/:id/approve-rejection')
  approveTripRejection(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.approveTripRejection(user, ctx, id);
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/pre-accept')
  preAccept(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PreAcceptDto,
  ) {
    return this.svc.preAccept(user, ctx, id, dto);
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/pre-accept-remaining')
  preAcceptRemaining(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.preAcceptRemaining(user, ctx, id);
  }

  @RequirePermissions('catalog.write')
  @Patch('batches/:batchId/items/:itemId')
  updateBatchItem(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateBatchItemDto,
  ) {
    return this.svc.updateBatchItem(user, ctx, batchId, itemId, dto);
  }

  @RequirePermissions('catalog.write')
  @Delete('batches/:batchId/items/:itemId')
  deleteBatchItem(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.svc.deleteBatchItem(user, ctx, batchId, itemId);
  }

  @RequirePermissions('batch.assign')
  @Delete('batches/:id')
  deleteBatch(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.deleteBatch(user, ctx, id);
  }

  @RequirePermissions('preaccept.write')
  @Get('trips/:id/lookup-barcode')
  lookupBarcodeForTrip(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('code') code: string,
  ) {
    return this.svc.lookupBarcodeForTrip(id, code ?? '');
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/pre-accept-extra')
  preAcceptExtra(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PreAcceptExtraDto,
  ) {
    return this.svc.preAcceptExtra(user, ctx, id, dto);
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/bind-alternate-barcode')
  bindAlternateBarcode(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BindAlternateBarcodeDto,
  ) {
    return this.svc.bindAlternateBarcode(user, ctx, id, dto);
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/items/:itemId/mark-shortage')
  markShortage(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: MarkShortageDto,
  ) {
    return this.svc.markShortage(user, ctx, id, itemId, dto);
  }

  @RequirePermissions('preaccept.write')
  @Get('trips/:id/substitution-lookup')
  lookupSubstitutionCandidate(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('originalItemId') originalItemId: string,
    @Query('code') code: string,
  ) {
    return this.svc.lookupSubstitutionCandidate(id, originalItemId ?? '', code ?? '');
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/items/:itemId/substitute')
  substituteBatchItem(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: SubstituteBatchItemDto,
  ) {
    return this.svc.substituteBatchItem(user, ctx, id, itemId, dto);
  }

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/goods-receipt/scan')
  goodsReceiptScan(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GoodsReceiptScanDto,
  ) {
    return this.svc.goodsReceiptScan(user, ctx, id, dto);
  }

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/goods-receipt/scan-all')
  goodsReceiptScanAll(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.goodsReceiptScanAll(user, ctx, id);
  }
}
