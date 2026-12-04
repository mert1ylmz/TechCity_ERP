import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { QcRequestStatus, ServiceDispatchStatus, ServiceTicketStatus } from '@prisma/client';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import {
  AcceptQcReleaseDto,
  AddCustomerReturnImageDto,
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
  CreateQcReworkDto,
  UpdateCategoryQcTargetDto,
  UpdateQcReworkDto,
  UpdateQcShiftScheduleDto,
  UpdateLocationDto,
  UpdateServiceTicketDto,
} from './dto';
import { MergePartIdsDto, SplitPartIdMergeDto } from './spare-part-ids.dto';
import { SparePartIdsService } from './spare-part-ids.service';
import { QcAnalyticsService } from './qc-analytics.service';
import { QcCustomerReturnsService } from './qc-customer-returns.service';
import { QcService } from './qc.service';

@Controller('qc')
export class QcController {
  constructor(
    private svc: QcService,
    private analytics: QcAnalyticsService,
    private partIds: SparePartIdsService,
    private customerReturns: QcCustomerReturnsService,
  ) {}

  /** Personelin muayene ettiği cihazlardan müşteri iadesi gelenler */
  @RequirePermissions('qc.read')
  @Get('my-customer-returns')
  listMyCustomerReturns(@CurrentUser() user: AuthUser) {
    return this.customerReturns.listMine(user);
  }

  @RequirePermissions('qc.write')
  @Post('customer-returns/:itemId/images')
  addCustomerReturnImage(
    @CurrentUser() user: AuthUser,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: AddCustomerReturnImageDto,
  ) {
    return this.customerReturns.addImage(user, itemId, body.imageBase64, body.mimeType ?? 'image/png');
  }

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

  @RequirePermissions('warehouse.handover')
  @Get('transfers/lookup-unit')
  lookupUnitForHandover(@Query('code') code: string) {
    return this.svc.lookupUnitForHandover(code);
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

  @RequirePermissions('qc.write')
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
  @Get('staff-holdings')
  getStaffHoldings() {
    return this.svc.getStaffHoldings();
  }

  @RequirePermissions('qc.manage')
  @Get('returns-analysis')
  getReturnsAnalysis() {
    return this.svc.getReturnsAnalysis();
  }

  @RequirePermissions('qc.manage')
  @Patch('returns-analysis/:unitId/classify')
  classifyReturnUnit(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() body: { blameType: 'CUSTOMER_PREFERENCE' | 'QC_OVERSIGHT' | 'OTHER'; reasonNote?: string },
  ) {
    return this.svc.classifyReturnUnit(user, ctx, unitId, body);
  }

  @RequirePermissions('qc.read')
  @Get('checkpoints')
  listCheckpoints(
    @Query('categoryId') categoryId?: string,
    @Query('brandId') brandId?: string,
    @Query('productId') productId?: string,
  ) {
    return this.svc.listCheckpoints(categoryId, brandId, productId);
  }

  @RequirePermissions('qc.manage')
  @Post('checkpoints')
  createCheckpoint(
    @Body()
    body: {
      title: string;
      productId?: string | null;
      categoryId?: string | null;
      brandId?: string | null;
      inputType?: string;
      isRequired?: boolean;
      sortOrder?: number;
      status?: string;
    },
  ) {
    return this.svc.createCheckpoint(body);
  }

  @RequirePermissions('qc.manage')
  @Patch('checkpoints/:id')
  updateCheckpoint(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { title?: string; isRequired?: boolean; isActive?: boolean; sortOrder?: number },
  ) {
    return this.svc.updateCheckpoint(id, body);
  }

  @RequirePermissions('qc.manage')
  @Delete('checkpoints/:id')
  deleteCheckpoint(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteCheckpoint(id);
  }

  @RequirePermissions('qc.manage')
  @Get('checkpoints/similar-products/:productId')
  getSimilarProductsForCheckpoints(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.svc.getSimilarProductsForCheckpoints(productId);
  }

  @RequirePermissions('qc.manage')
  @Post('checkpoints/copy-to-similar')
  copyCheckpointsToSimilar(
    @Body() body: { sourceProductId: string; targetProductIds: string[] },
  ) {
    return this.svc.copyCheckpointsToSimilar(body.sourceProductId, body.targetProductIds);
  }

  // ─── İnteraktif Parça Şeması, Sarf Stok & E4 Geri Kazanım ──────────────

  @RequirePermissions('qc.read')
  @Get('schemas/product/:productId')
  getProductSchema(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.svc.getProductSchema(productId);
  }

  @RequirePermissions('qc.manage')
  @Post('schemas')
  createProductSchema(
    @Body() body: { productId: string; baseImageUrl: string; sourceType?: string },
  ) {
    return this.svc.createProductSchema(body);
  }

  @RequirePermissions('qc.manage')
  @Post('schemas/generate-ai')
  generateAiProductSchema(@Body() body: { productId: string; forceNewVersion?: boolean }) {
    return this.svc.generateAiProductSchema(body.productId, body.forceNewVersion);
  }

  @RequirePermissions('qc.manage')
  @Post('schemas/upload')
  uploadAndAnalyzeProductSchema(
    @Body() body: { productId: string; imageBase64: string; mimeType?: string },
  ) {
    return this.svc.uploadAndAnalyzeProductSchema(body.productId, body.imageBase64, body.mimeType);
  }

  @RequirePermissions('qc.manage')
  @Post('schemas/:schemaId/verify')
  verifyProductSchema(@Param('schemaId', ParseUUIDPipe) schemaId: string) {
    return this.svc.verifyProductSchema(schemaId);
  }

  @RequirePermissions('qc.manage')
  @Delete('schemas/:schemaId')
  deleteProductSchema(@Param('schemaId', ParseUUIDPipe) schemaId: string) {
    return this.svc.deleteProductSchema(schemaId);
  }

  @RequirePermissions('qc.manage')
  @Post('schemas/:schemaId/parts')
  addSchemaPart(
    @Param('schemaId', ParseUUIDPipe) schemaId: string,
    @Body()
    body: {
      partCode: string;
      partName: string;
      coordX: number;
      coordY: number;
      targetX?: number | null;
      targetY?: number | null;
      viewLabel?: string | null;
      isSalvageable?: boolean;
      parentPartId?: string | null;
      sequenceOrder?: number;
      partType?: string;
      consumableSubType?: string | null;
      allowMissing?: boolean;
      bboxYmin?: number | null;
      bboxXmin?: number | null;
      bboxYmax?: number | null;
      bboxXmax?: number | null;
    },
  ) {
    return this.svc.addSchemaPart(schemaId, body);
  }

  @RequirePermissions('qc.manage')
  @Patch('schema-parts/:partId')
  updateSchemaPart(
    @Param('partId', ParseUUIDPipe) partId: string,
    @Body()
    body: {
      partCode?: string;
      partName?: string;
      coordX?: number;
      coordY?: number;
      targetX?: number | null;
      targetY?: number | null;
      viewLabel?: string | null;
      isSalvageable?: boolean;
      sequenceOrder?: number;
      partType?: string;
      consumableSubType?: string | null;
      allowMissing?: boolean;
      bboxYmin?: number | null;
      bboxXmin?: number | null;
      bboxYmax?: number | null;
      bboxXmax?: number | null;
    },
  ) {
    return this.svc.updateSchemaPart(partId, body);
  }

  @RequirePermissions('qc.manage')
  @Delete('schema-parts/:partId')
  deleteSchemaPart(@Param('partId', ParseUUIDPipe) partId: string) {
    return this.svc.deleteSchemaPart(partId);
  }

  @RequirePermissions('qc.read')
  @Get('schema-parts/:partId/suggest-compatible')
  suggestCompatibleParts(@Param('partId', ParseUUIDPipe) partId: string) {
    return this.svc.suggestCompatibleParts(partId);
  }

  @Get('spare-parts')
  listSparePartsAndDeficiencies(@CurrentUser() user: AuthUser) {
    return this.svc.listSparePartsAndDeficiencies(user);
  }

  @Get('spare-parts/by-product')
  sparePartStockByProduct(@CurrentUser() user: AuthUser) {
    return this.partIds.stockByProduct(user);
  }

  @Get('part-id-merges')
  listPartIdMerges(@CurrentUser() user: AuthUser) {
    return this.partIds.listMerges(user);
  }

  @Post('part-id-merges')
  mergePartIds(@CurrentUser() user: AuthUser, @AuditCtx() ctx: AuditContext, @Body() body: MergePartIdsDto) {
    return this.partIds.merge(user, ctx, body);
  }

  @Post('part-id-merges/:mergeId/split')
  splitPartIdMerge(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('mergeId', ParseUUIDPipe) mergeId: string,
    @Body() body: SplitPartIdMergeDto,
  ) {
    return this.partIds.split(user, ctx, mergeId, body);
  }

  @Get('e4-units')
  listE4UnitsForDisassembly(@CurrentUser() user: AuthUser) {
    return this.svc.listE4UnitsForDisassembly(user);
  }

  @Post('salvage')
  salvagePartsFromUnit(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() body: { unitId: string; schemaPartIds: string[]; warehouseLocation?: string; grade?: string },
  ) {
    return this.svc.salvagePartsFromUnit(user, ctx, body);
  }

  @RequirePermissions('qc.read')
  @Post('deficiencies')
  reportPartDeficiency(
    @Body() body: { unitId: string; productId: string; missingSchemaPartId: string; note?: string },
  ) {
    return this.svc.reportPartDeficiency(body);
  }

  @Post('deficiencies/:id/fulfill')
  fulfillPartDeficiency(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: { sendToQc?: boolean; externalPartArrived?: boolean; note?: string },
  ) {
    return this.svc.fulfillPartDeficiency(user, ctx, id, body);
  }

  @RequirePermissions('qc.read')
  @Get('compatibility-groups')
  listCompatibilityGroups() {
    return this.svc.listCompatibilityGroups();
  }

  @RequirePermissions('qc.manage')
  @Post('compatibility-groups')
  createCompatibilityGroup(@Body() body: { groupName: string }) {
    return this.svc.createCompatibilityGroup(body.groupName);
  }

  @RequirePermissions('qc.manage')
  @Post('compatibility-groups/:groupId/link-part')
  linkPartToCompatibilityGroup(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Body() body: { schemaPartId: string },
  ) {
    return this.svc.linkPartToCompatibilityGroup(groupId, body.schemaPartId);
  }

  @RequirePermissions('qc.manage')
  @Delete('compatibility-groups/:groupId/unlink-part/:schemaPartId')
  unlinkPartFromCompatibilityGroup(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Param('schemaPartId', ParseUUIDPipe) schemaPartId: string,
  ) {
    return this.svc.unlinkPartFromCompatibilityGroup(groupId, schemaPartId);
  }

  @RequirePermissions('qc.manage')
  @Patch('spare-parts/:stockId/cost')
  updateSparePartCost(
    @Param('stockId', ParseUUIDPipe) stockId: string,
    @Body() body: { unitValue: number },
  ) {
    return this.svc.updateSparePartCost(stockId, body.unitValue);
  }

  @RequirePermissions('qc.read')
  @Get('returns')
  listReturnsToWarehouse() {
    return this.svc.listReturnsToWarehouse();
  }

  @RequirePermissions('qc.read')
  @Post('returns')
  createReturnToWarehouse(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() body: { toUserId: string; unitIds: string[]; note?: string },
  ) {
    return this.svc.createReturnToWarehouse(user, ctx, body);
  }

  @RequirePermissions('warehouse.handover')
  @Post('returns/:id/accept')
  acceptReturnToWarehouse(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.acceptReturnToWarehouse(user, ctx, id);
  }

  /** Depo görevlileri: mesai bitimine 10 dk kala KK personelinin elinde kalan ürünler */
  @RequirePermissions('warehouse.handover')
  @Get('eod-pickup-alert')
  getEodPickupAlert() {
    return this.analytics.getEodPickupAlert();
  }

  /** KK masaüstü "Performansım": yalnızca oturum sahibinin verisi + anonim kategori ortalamaları. */
  @RequirePermissions('qc.read')
  @Get('my-performance')
  getMyPerformance(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.analytics.getMyPerformance(user.id, days !== undefined && days !== '' ? Number(days) : undefined);
  }

  @RequirePermissions('qc.read')
  @Get('my-benchmark')
  getMyBenchmark(@CurrentUser() user: AuthUser) {
    return this.svc.getMyQcBenchmark(user.id);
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

  @RequirePermissions('qc.write')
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
  @Get('analytics/shift-schedule')
  getShiftSchedule() {
    return this.analytics.getShiftSchedule();
  }

  @RequirePermissions('qc.manage')
  @Put('analytics/shift-schedule')
  updateShiftSchedule(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: UpdateQcShiftScheduleDto,
  ) {
    return this.analytics.updateShiftSchedule(user, ctx, dto);
  }

  @RequirePermissions('qc.manage')
  @Get('analytics/reworks')
  listReworks(@Query('days') days?: string) {
    return this.analytics.listReworks({ days: days !== undefined && days !== '' ? Number(days) : undefined });
  }

  @RequirePermissions('qc.manage')
  @Post('analytics/reworks')
  createRework(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Body() dto: CreateQcReworkDto,
  ) {
    return this.analytics.createManualRework(user, ctx, dto);
  }

  @RequirePermissions('qc.manage')
  @Patch('analytics/reworks/:id')
  updateRework(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateQcReworkDto,
  ) {
    return this.analytics.updateRework(user, ctx, id, dto);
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

  // ── Genel Sarf Malzeme & Personel Zimmet ──
  @RequirePermissions('qc.inspect')
  @Get('consumables')
  listConsumables() {
    return this.svc.listConsumables();
  }

  @RequirePermissions('qc.inspect')
  @Get('consumables/my')
  getMyConsumables(@CurrentUser() user: AuthUser) {
    return this.svc.getMyConsumables(user);
  }

  @RequirePermissions('qc.manage')
  @Post('consumables')
  createOrRestockConsumable(
    @CurrentUser() user: AuthUser,
    @Body() body: { consumableId?: string; code?: string; name?: string; unit?: string; quantity?: number; lowStockThreshold?: number; note?: string },
  ) {
    return this.svc.createOrRestockConsumable(user, body);
  }

  @RequirePermissions('qc.manage')
  @Post('consumables/assign')
  assignConsumableToStaff(
    @CurrentUser() user: AuthUser,
    @Body() body: { consumableId: string; targetUserId: string; quantity: number; note?: string },
  ) {
    return this.svc.assignConsumableToStaff(user, body);
  }

  @RequirePermissions('qc.inspect')
  @Post('consumables/use')
  useMyConsumables(
    @CurrentUser() user: AuthUser,
    @Body() body: { unitId?: string; items: Array<{ consumableId: string; quantity: number }> },
  ) {
    return this.svc.useMyConsumables(user, body);
  }
}
