import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { QcRequestStatus, ServiceDispatchStatus, ServiceTicketStatus } from '@prisma/client';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import {
  AcceptQcReleaseDto,
  CompleteQcDto,
  CorrectQcDto,
  CreateAuthorizedVendorDto,
  CreateLocationDto,
  CreateQcReleaseDto,
  CreateQcRequestDto,
  CreateQcTransferDto,
  CreateServiceDispatchDto,
  CreateWarehouseDto,
  DeliverServiceDispatchDto,
  HandoverServiceDispatchDto,
  PutawayDto,
  ReassignQcUnitVariantDto,
  RespondQcRequestDto,
  ReturnServiceUnitDto,
  ScanPutawayUnitDto,
  ScanQcUnitDto,
  UndoPutawayDto,
  UpdateAuthorizedVendorDto,
  UpdateCategoryQcTargetDto,
  UpdateLocationDto,
  UpdateServiceTicketDto,
} from './dto';
import { QcAnalyticsService } from './qc-analytics.service';
import { QcService } from './qc.service';

@Controller('qc')
export class QcController {
  constructor(
    private svc: QcService,
    private analytics: QcAnalyticsService,
  ) {}

  @RequirePermissions('qc.read')
  @Get('warehouses')
  listWarehouses() {
    return this.svc.listWarehouses();
  }

  @RequirePermissions('warehouse.manage')
  @Post('warehouses')
  createWarehouse(@AuditCtx() ctx: AuditContext, @Body() dto: CreateWarehouseDto) {
    return this.svc.createWarehouse(ctx, dto);
  }

  @RequirePermissions('warehouse.manage')
  @Post('warehouses/:id/locations')
  createLocation(@AuditCtx() ctx: AuditContext, @Param('id') id: string, @Body() dto: CreateLocationDto) {
    return this.svc.createLocation(ctx, id, dto);
  }

  @RequirePermissions('warehouse.manage')
  @Patch('locations/:id')
  updateLocation(
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLocationDto,
  ) {
    return this.svc.updateLocation(ctx, id, dto);
  }

  // ── 1. Depo Yöneticisi → KK Yöneticisi Teslim Fişleri ──
  @RequirePermissions('warehouse.handover')
  @Get('transfers/candidates')
  listHandoverCandidates() {
    return this.svc.listHandoverCandidates();
  }

  @RequirePermissions('qc.read')
  @Get('transfers')
  listTransfers() {
    return this.svc.listTransfers();
  }

  @RequirePermissions('warehouse.handover')
  @Post('transfers')
  createTransfer(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: CreateQcTransferDto,
  ) {
    return this.svc.createTransfer(user, ctx, dto);
  }

  @RequirePermissions('qc.manage')
  @Post('transfers/:id/accept')
  acceptTransfer(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.acceptTransfer(user, ctx, id);
  }

  @RequirePermissions('warehouse.handover')
  @Post('transfers/:id/cancel')
  cancelTransfer(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.cancelTransfer(user, ctx, id);
  }

  // ── 2. KK Elemanı Muayenesi + KK Yöneticisi Düzeltme ──
  @RequirePermissions('qc.read')
  @Get('queue')
  listQueue() {
    return this.svc.listQcQueue();
  }

  @RequirePermissions('qc.read')
  @Get('inspections')
  listInspections() {
    return this.svc.listInspections();
  }

  @RequirePermissions('qc.read')
  @Get('units/:identifier/card')
  getUnitQcCard(@Param('identifier') identifier: string) {
    return this.svc.getUnitQcCard(identifier);
  }

  @RequirePermissions('qc.write')
  @Post('scan')
  scan(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Body() dto: ScanQcUnitDto) {
    return this.svc.scanForQc(user, ctx, dto.erpSerial);
  }

  @RequirePermissions('qc.write')
  @Get('variants/search')
  searchVariants(@Query('q') q?: string) {
    return this.svc.searchCatalogVariantsForQc(q ?? '');
  }

  @RequirePermissions('qc.write')
  @Post('units/:id/reassign-variant')
  reassignVariant(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReassignQcUnitVariantDto,
  ) {
    return this.svc.reassignUnitVariant(user, ctx, id, dto);
  }

  @RequirePermissions('qc.write')
  @Post('units/:id/complete')
  complete(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteQcDto,
  ) {
    return this.svc.completeQc(user, ctx, id, dto);
  }

  @RequirePermissions('qc.manage')
  @Post('units/:id/correct')
  correct(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CorrectQcDto,
  ) {
    return this.svc.correctQc(user, ctx, id, dto);
  }

  // ── 3. KK Yöneticisi → Depo Yöneticisi Çıkış Fişleri ──
  @RequirePermissions('qc.read')
  @Get('releases')
  listReleases() {
    return this.svc.listReleases();
  }

  @RequirePermissions('qc.manage')
  @Post('releases')
  createRelease(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: CreateQcReleaseDto,
  ) {
    return this.svc.createRelease(user, ctx, dto);
  }

  @RequirePermissions('warehouse.handover')
  @Post('releases/:id/accept')
  acceptRelease(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptQcReleaseDto,
  ) {
    return this.svc.acceptRelease(user, ctx, id, dto);
  }

  @RequirePermissions('qc.manage')
  @Post('releases/:id/cancel')
  cancelRelease(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.cancelRelease(user, ctx, id);
  }

  // ── 4. Depo Personeli → Rafa Yerleştirme (Putaway) ──
  @RequirePermissions('receiving.read')
  @Get('putaway/queue')
  listPutawayQueue() {
    return this.svc.listPutawayQueue();
  }

  @RequirePermissions('receiving.read')
  @Post('putaway')
  putaway(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: PutawayDto,
  ) {
    return this.svc.putawayUnits(user, ctx, dto);
  }

  @RequirePermissions('receiving.read')
  @Post('putaway/scan')
  scanPutaway(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: ScanPutawayUnitDto,
  ) {
    return this.svc.scanPutawayUnit(user, ctx, dto);
  }

  @RequirePermissions('receiving.read')
  @Post('putaway/undo')
  undoPutaway(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: UndoPutawayDto,
  ) {
    return this.svc.undoPutawayUnits(user, ctx, dto);
  }

  @RequirePermissions('receiving.read')
  @Get('putaway/lookup')
  lookupUnitForShelfAudit(@Query('code') code: string) {
    return this.svc.lookupUnitForShelfAudit(code);
  }

  // ── Teknik Servis ──
  @RequirePermissions('service.read')
  @Get('service-tickets')
  listTickets(@Query('status') status?: ServiceTicketStatus) {
    return this.svc.listServiceTickets(status);
  }

  @RequirePermissions('service.write')
  @Patch('service-tickets/:id')
  updateTicket(@AuditCtx() ctx: AuditContext, @Param('id') id: string, @Body() dto: UpdateServiceTicketDto) {
    return this.svc.updateServiceTicket(ctx, id, dto);
  }

  // ── Yetkili Servisler (Authorized Vendors) ──
  @RequirePermissions('service.read')
  @Get('authorized-vendors')
  listAuthorizedVendors(@Query('brand') brand?: string) {
    return this.svc.listAuthorizedVendors(brand);
  }

  @RequirePermissions('service.write')
  @Post('authorized-vendors')
  createAuthorizedVendor(@AuditCtx() ctx: AuditContext, @Body() dto: CreateAuthorizedVendorDto) {
    return this.svc.createAuthorizedVendor(ctx, dto);
  }

  @RequirePermissions('service.write')
  @Patch('authorized-vendors/:id')
  updateAuthorizedVendor(
    @AuditCtx() ctx: AuditContext,
    @Param('id') id: string,
    @Body() dto: UpdateAuthorizedVendorDto,
  ) {
    return this.svc.updateAuthorizedVendor(ctx, id, dto);
  }

  // ── Servis Rafı (Sevk Bekleyenler) ──
  @RequirePermissions('service.read')
  @Get('service-shelf')
  listServiceShelf(@Query('brand') brand?: string) {
    return this.svc.listServiceShelfUnits(brand);
  }

  // ── Servis Sevk Formları ──
  @RequirePermissions('service.read')
  @Get('service-dispatches')
  listServiceDispatches(
    @Query('brand') brand?: string,
    @Query('status') status?: ServiceDispatchStatus,
  ) {
    return this.svc.listServiceDispatches(brand, status);
  }

  @RequirePermissions('service.read')
  @Get('service-dispatches/:id')
  getServiceDispatch(@Param('id') id: string) {
    return this.svc.getServiceDispatch(id);
  }

  @RequirePermissions('service.write')
  @Post('service-dispatches')
  createServiceDispatch(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: CreateServiceDispatchDto,
  ) {
    return this.svc.createServiceDispatch(user, ctx, dto);
  }

  @RequirePermissions('service.write')
  @Post('service-dispatches/:id/handover')
  handoverServiceDispatch(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id') id: string,
    @Body() dto: HandoverServiceDispatchDto,
  ) {
    return this.svc.handoverServiceDispatch(user, ctx, id, dto);
  }

  @RequirePermissions('service.write')
  @Post('service-dispatches/:id/deliver')
  deliverServiceDispatch(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id') id: string,
    @Body() dto: DeliverServiceDispatchDto,
  ) {
    return this.svc.deliverServiceDispatch(user, ctx, id, dto);
  }

  @RequirePermissions('service.write')
  @Post('service-dispatches/return-unit')
  returnServiceUnit(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: ReturnServiceUnitDto,
  ) {
    return this.svc.returnServiceUnit(user, ctx, dto);
  }

  // ── Kalite Kontrol Ürün Talepleri ──
  @RequirePermissions('qc.read')
  @Get('requests')
  listRequests(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: QcRequestStatus,
    @Query('scope') scope?: 'all' | 'me',
  ) {
    return this.svc.listRequests(user, { status, scope });
  }

  @RequirePermissions('qc.manage')
  @Post('requests')
  createRequest(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: CreateQcRequestDto,
  ) {
    return this.svc.createRequest(user, ctx, dto);
  }

  @RequirePermissions('warehouse.handover')
  @Get('requests/:id/candidates')
  getRequestCandidates(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getRequestCandidates(id);
  }

  @RequirePermissions('warehouse.handover')
  @Post('requests/:id/respond')
  respondRequest(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RespondQcRequestDto,
  ) {
    return this.svc.respondRequest(user, ctx, id, dto);
  }

  @RequirePermissions('qc.read')
  @Post('requests/:id/dismiss')
  dismissRequestAlert(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.dismissRequestAlert(user, ctx, id);
  }

  @RequirePermissions('qc.manage')
  @Post('requests/:id/cancel')
  cancelRequest(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.cancelRequest(user, ctx, id);
  }

  // ── Kalite Kontrol Süre & Performans Analitiği ──
  @RequirePermissions('qc.manage')
  @Get('analytics/performance')
  getPerformanceDashboard(
    @Query('days') days?: string,
    @Query('categoryId') categoryId?: string,
    @Query('inspectorId') inspectorId?: string,
    @Query('defaultThresholdMinutes') defaultThresholdMinutes?: string,
  ) {
    return this.analytics.getPerformanceDashboard({
      days: days !== undefined && days !== '' ? Number(days) : undefined,
      categoryId: categoryId || undefined,
      inspectorId: inspectorId || undefined,
      defaultThresholdMinutes:
        defaultThresholdMinutes !== undefined && defaultThresholdMinutes !== ''
          ? Number(defaultThresholdMinutes)
          : undefined,
    });
  }

  @RequirePermissions('qc.manage')
  @Patch('analytics/category-targets/:categoryId')
  updateCategoryTarget(
    @AuditCtx() ctx: AuditContext,
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @Body() dto: UpdateCategoryQcTargetDto,
  ) {
    return this.analytics.updateCategoryTarget(ctx, categoryId, dto.qcTargetMinutes ?? null);
  }
}
