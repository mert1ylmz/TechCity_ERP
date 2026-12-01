import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Sse } from '@nestjs/common';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import {
  AddManualBatchItemDto,
  AmazonLpnScanDto,
  ApproveBatchSubstitutionDto,
  AssignBatchDto,
  AssignOverageSubstituteDto,
  BindAlternateBarcodeDto,
  BindBatchItemBarcodeDto,
  BlindScanDto,
  CompleteCardWorkDto,
  ConfirmPurchaseDto,
  CreateDirectReceiptDto,
  CreateTripDto,
  GoodsReceiptScanDto,
  MarkShortageDto,
  OpenInboundPackageDto,
  PreAcceptDto,
  PreAcceptExtraDto,
  RejectTaskDto,
  ReportPackageIssueDto,
  ResolveExtraUnitDto,
  SetPurchaserDto,
  SubstituteBatchItemDto,
  ToggleBatchItemCancelDto,
  TripTransitionDto,
  UpdateBatchItemDto,
  UpdateBatchWaybillDto,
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

  @RequirePermissions('user.manage')
  @Delete('tasks/:type/:id')
  deleteTask(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('type') type: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.deleteTask(user, ctx, type, id);
  }

  /** Görev atama listeleri (kullanıcı seçicileri). Yalnızca ad ve rol döner. */
  @Get('staff')
  staff(@Query('permission') permission?: string) {
    return this.svc.listStaff(permission);
  }

  // ── Alım partisi (satın alma belgesi) ──
  @RequirePermissions('receiving.read')
  @Get('batches')
  listBatches(@CurrentUser() user: AuthUser) {
    return this.svc.listBatches(user);
  }

  @RequirePermissions('receiving.read')
  @Get('batches/:id')
  getBatch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getBatch(user, id);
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

  // ── Satın alma onayı & kısmi kalem iptali ──
  @RequirePermissions('batch.assign')
  @Post('batches/:id/confirm-purchase')
  confirmBatchPurchased(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmPurchaseDto,
  ) {
    return this.svc.confirmBatchPurchased(user, ctx, id, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/items/:itemId/cancel')
  toggleBatchItemCancel(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: ToggleBatchItemCancelDto,
  ) {
    return this.svc.toggleBatchItemCancel(user, ctx, id, itemId, dto);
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

  @RequirePermissions('batch.assign')
  @Post('batches/:id/direct-receipt')
  createDirectReceipt(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDirectReceiptDto,
  ) {
    return this.svc.createDirectReceipt(user, ctx, id, dto);
  }

  @RequirePermissions('batch.assign')
  @Patch('batches/:id/waybill')
  updateBatchWaybill(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBatchWaybillDto,
  ) {
    return this.svc.updateBatchWaybill(user, ctx, id, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/extra-units/:unitId/resolve')
  resolveExtraUnit(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() dto: ResolveExtraUnitDto,
  ) {
    return this.svc.resolveExtraUnit(user, ctx, id, unitId, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/items/:itemId/approve-substitution')
  approveBatchSubstitution(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: ApproveBatchSubstitutionDto,
  ) {
    return this.svc.approveBatchSubstitution(user, ctx, id, itemId, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/items/:itemId/assign-overage-substitute')
  assignOverageAsSubstitute(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: AssignOverageSubstituteDto,
  ) {
    return this.svc.assignOverageAsSubstitute(user, ctx, id, itemId, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/manual-add-item')
  addManualBatchItem(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddManualBatchItemDto,
  ) {
    return this.svc.addManualBatchItem(user, ctx, id, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/items/:itemId/bind-barcode')
  bindBatchItemBarcode(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: BindBatchItemBarcodeDto,
  ) {
    return this.svc.bindBatchItemBarcode(user, ctx, id, itemId, dto);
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
  getTrip(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getTrip(user, id);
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

  @Public()
  @Sse('trips/:id/events')
  streamTripEvents(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.streamTripEvents(id);
  }

  @RequirePermissions('warehouse.manage')
  @Post('trips/:id/receivers')
  updateTripReceivers(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { receiverIds: string[] },
  ) {
    return this.svc.updateTripReceivers(user, ctx, id, body?.receiverIds ?? []);
  }

  @RequirePermissions('goods_receipt.write')
  @Post('batches/:id/start-partial-receipt')
  startPartialReceipt(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.startPartialReceipt(user, ctx, id);
  }

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/packages/open')
  openInboundPackage(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenInboundPackageDto,
  ) {
    return this.svc.openInboundPackage(user, ctx, id, dto);
  }

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/packages/:packageId/close')
  closeInboundPackage(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('packageId', ParseUUIDPipe) packageId: string,
    @Body()
    body: {
      waybillNo?: string;
      waybillMissing?: boolean;
      waybillRows?: Array<{
        materialDesc?: string;
        sku?: string;
        asin?: string;
        quantity: number;
      }>;
    },
  ) {
    return this.svc.closeInboundPackage(user, ctx, id, packageId, body || {});
  }

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/amazon-lpn-scan')
  amazonLpnScan(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AmazonLpnScanDto,
  ) {
    return this.svc.amazonLpnScan(user, ctx, id, dto);
  }

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/package-issues')
  reportPackageIssue(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportPackageIssueDto,
  ) {
    return this.svc.reportPackageIssue(user, ctx, id, dto);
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

  @RequirePermissions('batch.assign')
  @Post('trips/:id/approve-pre-accept')
  approvePreAccept(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.approvePreAccept(user, ctx, id);
  }

  @RequirePermissions('batch.assign')
  @Post('trips/:id/short-close-pre-accept')
  shortClosePreAccept(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.shortClosePreAccept(user, ctx, id);
  }

  @RequirePermissions('batch.assign')
  @Post('trips/:id/reject-pre-accept')
  rejectPreAccept(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { note?: string },
  ) {
    return this.svc.rejectPreAccept(user, ctx, id, body?.note);
  }

  @RequirePermissions('preaccept.write')
  @Post('trips/:id/blind-scan')
  blindScan(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BlindScanDto,
  ) {
    return this.svc.blindScan(user, ctx, id, dto);
  }

  @RequirePermissions('preaccept.write')
  @Get('trips/:id/lookup-barcode')
  lookupBarcodeForTrip(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('code') code: string,
  ) {
    return this.svc.lookupBarcodeForTrip(user, id, code ?? '');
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
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('originalItemId') originalItemId: string,
    @Query('code') code: string,
  ) {
    return this.svc.lookupSubstitutionCandidate(user, id, originalItemId ?? '', code ?? '');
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
  @Post('trips/:id/direct-prepare-serials')
  directPrepareSerials(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.directPrepareSerials(user, ctx, id);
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

  @RequirePermissions('goods_receipt.write')
  @Post('trips/:id/goods-receipt/commit-batch')
  commitGoodsReceiptBatch(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.commitGoodsReceiptBatch(user, ctx, id);
  }
}
