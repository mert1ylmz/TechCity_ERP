import { Body, Controller, Get, Optional, Param, ParseUUIDPipe, Patch, Post, Put, Query, Sse } from '@nestjs/common';
import { MarketplaceChannel, MarketplaceInvoiceStatus, MarketplacePublishMode, QcGrade } from '@prisma/client';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import {
  CancelMarketplaceOrderDto,
  CreateManualReturnDto,
  CreateMarketplaceAccountDto,
  ApprovePreMatchDto,
  CreateMarketplaceInvoiceDto,
  CreateMarketplaceListingDto,
  DecideReturnDto,
  ListMarketplaceJobsQueryDto,
  ListMarketplaceLogsQueryDto,
  ListMarketplaceOrdersQueryDto,
  ListMarketplaceReturnsQueryDto,
  PickOrderUnitDto,
  PrepareQuickPublishDto,
  PublishListingDto,
  QuickPublishDto,
  BulkQuickPublishDto,
  ReceiveReturnedUnitDto,
  ReconcileDriftDto,
  RemotePreviewQueryDto,
  PushPackageStatusDto,
  ShipPackageDto,
  SyncPriceDto,
  ToggleKillSwitchDto,
  UpdateMarketplaceAccountDto,
  UpdateMarketplaceListingDto,
  UpsertAttributeMappingsDto,
  UpsertBrandMappingDto,
  UpsertCategoryMappingDto,
} from './dto';
import { MarketplaceInvoiceService } from './invoicing/marketplace-invoice.service';
import { MarketplaceListingService } from './listings/marketplace-listing.service';
import { MarketplacePublishService } from './listings/marketplace-publish.service';
import { MarketplaceMappingService } from './mapping/marketplace-mapping.service';
import { MarketplaceEventsService } from './events/marketplace-events.service';
import { MarketplaceService } from './marketplace.service';
import { MarketplaceOrderService } from './orders/marketplace-order.service';
import { MarketplaceSchedulerService } from './queues/marketplace-scheduler.service';
import { MarketplaceReturnService } from './returns/marketplace-return.service';
import { MarketplacePricingService } from './sync/marketplace-pricing.service';
import { MarketplaceStockService } from './sync/marketplace-stock.service';

@Controller('marketplace')
export class MarketplaceController {
  constructor(
    private readonly svc: MarketplaceService,
    private readonly listings: MarketplaceListingService,
    private readonly publishSvc: MarketplacePublishService,
    private readonly mappingSvc: MarketplaceMappingService,
    private readonly stockSvc: MarketplaceStockService,
    private readonly pricingSvc: MarketplacePricingService,
    private readonly orders: MarketplaceOrderService,
    private readonly returnsSvc: MarketplaceReturnService,
    private readonly invoicesSvc: MarketplaceInvoiceService,
    private readonly schedulerSvc: MarketplaceSchedulerService,
    @Optional() private readonly eventsSvc?: MarketplaceEventsService,
  ) {}

  @RequirePermissions('marketplace.read')
  @Get('adapters')
  listAdapters() {
    return this.svc.listSupportedAdapters();
  }

  @RequirePermissions('marketplace.read')
  @Get('dashboard')
  getDashboard() {
    return this.svc.getDashboardSummary();
  }

  @RequirePermissions('marketplace.read')
  @Get('accounts')
  listAccounts() {
    return this.svc.listAccounts();
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts')
  createAccount(@Body() dto: CreateMarketplaceAccountDto, @AuditCtx() ctx: AuditContext, @CurrentUser() user: AuthUser) {
    return this.svc.createAccount(dto, ctx, user);
  }

  @RequirePermissions('marketplace.manage')
  @Patch('accounts/:id')
  updateAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMarketplaceAccountDto,
    @AuditCtx() ctx: AuditContext,
    @CurrentUser() user: AuthUser,
  ) {
    return this.svc.updateAccount(id, dto, ctx, user);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/validate')
  validateConnection(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.svc.validateAccountConnection(id, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/kill-switch')
  toggleKillSwitch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ToggleKillSwitchDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.svc.toggleKillSwitch(id, dto, ctx);
  }

  @RequirePermissions('marketplace.read')
  @Get('accounts/:id/remote-products')
  previewRemoteProducts(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RemotePreviewQueryDto,
  ) {
    return this.svc.previewRemoteProducts(
      id,
      query.page ? Number(query.page) : 0,
      query.size ? Number(query.size) : 20,
    );
  }

  @RequirePermissions('marketplace.read')
  @Get('accounts/:id/remote-orders')
  previewRemoteOrders(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RemotePreviewQueryDto,
  ) {
    return this.svc.previewRemoteOrders(
      id,
      query.page ? Number(query.page) : 0,
      query.size ? Number(query.size) : 20,
      query.status,
    );
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/reconcile')
  reconcileStoreProducts(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.listings.reconcileStoreProducts(id, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/approve-prematch')
  approvePreMatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApprovePreMatchDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.approvePreMatch(id, dto.merchantSkus, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/import-unmatched')
  importUnmatchedStoreProducts(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.listings.importUnmatchedStoreProducts(id, ctx);
  }

  @RequirePermissions('marketplace.read')
  @Get('accounts/:id/catalog-search')
  lookupCatalogMatches(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('barcode') barcode = '',
  ) {
    return this.publishSvc.lookupCatalogMatches(id, barcode);
  }

  // ── Listelemeler, Stok & Fiyat Senkronizasyonu ──
  @RequirePermissions('marketplace.read')
  @Get('listings')
  listListings(@Query('accountId') accountId?: string) {
    return this.listings.listListings(accountId);
  }

  @RequirePermissions('marketplace.manage')
  @Post('listings')
  createListing(@Body() dto: CreateMarketplaceListingDto, @AuditCtx() ctx: AuditContext, @CurrentUser() user: AuthUser) {
    return this.listings.createListing(dto, ctx, user);
  }

  @RequirePermissions('marketplace.manage')
  @Patch('listings/:id')
  updateListing(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMarketplaceListingDto,
    @AuditCtx() ctx: AuditContext,
    @CurrentUser() user: AuthUser,
  ) {
    return this.listings.updateListing(id, dto, ctx, user);
  }

  @RequirePermissions('marketplace.manage')
  @Post('listings/:id/sync-stock')
  syncListingStock(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.stockSvc.syncListingStock(id, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('listings/:id/sync-price')
  syncListingPrice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SyncPriceDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.pricingSvc.syncListingPrice(id, ctx, { forceApprove: dto.forceApprove });
  }

  @RequirePermissions('marketplace.read')
  @Get('listings/:id/validate-publish')
  validatePublish(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('softLaunchZeroStock') softLaunchZeroStock?: string,
  ) {
    return this.publishSvc.validateListingForPublish(id, softLaunchZeroStock === 'true');
  }

  @RequirePermissions('marketplace.manage')
  @Post('listings/:id/publish')
  publishListing(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishListingDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.publishSvc.publishListing(id, ctx, { softLaunchZeroStock: dto.softLaunchZeroStock });
  }

  @RequirePermissions('marketplace.read')
  @Post('accounts/:id/prepare-publish')
  prepareQuickPublish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrepareQuickPublishDto,
  ) {
    return this.publishSvc.prepareQuickPublish(id, dto);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/quick-publish')
  quickPublish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QuickPublishDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.publishSvc.quickPublish(id, dto, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/bulk-quick-publish')
  bulkQuickPublish(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BulkQuickPublishDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.publishSvc.bulkQuickPublish(id, dto, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/sync-product-statuses')
  syncProductStatuses(
    @Param('id', ParseUUIDPipe) id: string,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.publishSvc.syncProductStatuses(id, ctx);
  }

  // ── Kategori, Marka ve Özellik Eşleştirme (Faz 2) ──
  @RequirePermissions('marketplace.read')
  @Get('accounts/:id/external-categories')
  fetchExternalCategories(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('search') search?: string,
  ) {
    return this.mappingSvc.fetchExternalCategories(id, search);
  }

  @RequirePermissions('marketplace.read')
  @Get('accounts/:id/external-categories/:externalCategoryId/attributes')
  fetchExternalCategoryAttributes(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('externalCategoryId') externalCategoryId: string,
  ) {
    return this.mappingSvc.fetchExternalCategoryAttributes(id, externalCategoryId);
  }

  @RequirePermissions('marketplace.read')
  @Get('mappings/categories')
  listCategoryMappings(@Query('channel') channel?: MarketplaceChannel) {
    return this.mappingSvc.listCategoryMappings(channel);
  }

  @RequirePermissions('marketplace.manage')
  @Post('mappings/categories')
  upsertCategoryMapping(@Body() dto: UpsertCategoryMappingDto, @AuditCtx() ctx: AuditContext) {
    return this.mappingSvc.upsertCategoryMapping(dto, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Put('mappings/categories/:id/attributes')
  upsertAttributeMappings(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpsertAttributeMappingsDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.mappingSvc.upsertAttributeMappings(id, dto.items, ctx);
  }

  @RequirePermissions('marketplace.read')
  @Get('mappings/brands')
  listBrandMappings(@Query('channel') channel?: MarketplaceChannel) {
    return this.mappingSvc.listBrandMappings(channel);
  }

  @RequirePermissions('marketplace.manage')
  @Post('mappings/brands')
  upsertBrandMapping(@Body() dto: UpsertBrandMappingDto, @AuditCtx() ctx: AuditContext) {
    return this.mappingSvc.upsertBrandMapping(dto, ctx);
  }

  // ── Sipariş Yönetimi (OMS) & Depo Toplama / Paketleme ──
  @RequirePermissions('marketplace.read')
  @Get('orders')
  listOrders(@Query() query: ListMarketplaceOrdersQueryDto) {
    return this.orders.listOrders({
      accountId: query.accountId,
      status: query.status,
      limit: query.limit ? Number(query.limit) : 50,
    });
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/sync-orders')
  syncOrders(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.orders.syncOrdersFromAccount(id, ctx);
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('orders/:id/pick')
  pickOrderUnit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PickOrderUnitDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.orders.pickUnit(id, dto.erpSerial, ctx);
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('packages/:id/pack')
  packPackage(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.orders.packPackage(id, ctx);
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('packages/:id/ship')
  shipPackage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShipPackageDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.orders.shipPackage(id, dto, ctx);
  }

  /** Başarısız "kargoya verildi" bildirimini yeniden dener (MarketplaceShipment.status = NOTIFY_FAILED). */
  @RequirePermissions('marketplace.fulfill')
  @Post('packages/:id/notify-shipment')
  retryShipmentNotification(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.orders.notifyPlatformShipment(id, new Date(), ctx);
  }

  /** Paket statüsünü (Picking / Invoiced) pazaryerine elle yeniden bildirir. */
  @RequirePermissions('marketplace.fulfill')
  @Post('orders/:id/push-status')
  pushOrderPackageStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PushPackageStatusDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.orders.pushPackageStatus(id, dto.status, ctx, dto.invoiceNumber);
  }

  @RequirePermissions('marketplace.manage')
  @Post('orders/:id/cancel')
  cancelOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelMarketplaceOrderDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.orders.cancelOrder(id, ctx, dto.itemId, {
      notifyPlatform: true,
      reasonCode: dto.reasonCode,
      note: dto.note,
    });
  }

  // ── İade ve Hak Talepleri (Faz 3) ──
  @RequirePermissions('marketplace.read')
  @Get('returns')
  listReturns(@Query() query: ListMarketplaceReturnsQueryDto) {
    return this.returnsSvc.listReturns({
      accountId: query.accountId,
      status: query.status,
      limit: query.limit ? Number(query.limit) : 50,
    });
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('returns')
  createManualReturn(@Body() dto: CreateManualReturnDto, @AuditCtx() ctx: AuditContext) {
    return this.returnsSvc.createManualReturn(dto, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('accounts/:id/sync-returns')
  syncReturns(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.returnsSvc.syncReturnsFromAccount(id, ctx);
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('return-items/:id/receive-unit')
  receiveReturnedUnit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReceiveReturnedUnitDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.returnsSvc.receiveReturnedUnit(id, dto.erpSerial, ctx);
  }

  @RequirePermissions('marketplace.returns_decide')
  @Post('returns/:id/decide')
  decideReturn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideReturnDto,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.returnsSvc.decideReturn(id, dto, ctx);
  }

  // ── Kuyruk İşleri (Outbox/DLQ) & Loglar ──
  @RequirePermissions('marketplace.read')
  @Get('jobs')
  listJobs(@Query() query: ListMarketplaceJobsQueryDto) {
    return this.svc.listJobs(query);
  }

  @RequirePermissions('marketplace.manage')
  @Post('jobs/:id/replay')
  replayJob(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.svc.replayJob(id, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('jobs/poll-submitted')
  pollSubmittedJobs(@Query('accountId') accountId: string | undefined, @AuditCtx() ctx: AuditContext) {
    return this.publishSvc.pollSubmittedJobs(accountId, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('scheduler/run-cycle')
  runSchedulerCycle(@AuditCtx() ctx: AuditContext) {
    return this.schedulerSvc.runCycle(ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('scheduler/reconcile-drift')
  reconcileDrift(@Body() dto: ReconcileDriftDto, @AuditCtx() ctx: AuditContext) {
    return this.schedulerSvc.reconcileDrift(ctx, { autoFixStock: dto.autoFixStock });
  }

  // ── E-Fatura / E-Arşiv & Kârlılık Raporlaması (Faz 6) ──
  @RequirePermissions('marketplace.read')
  @Get('invoices')
  listInvoices(@Query('status') status?: MarketplaceInvoiceStatus) {
    return this.invoicesSvc.listInvoices(status);
  }

  @RequirePermissions('marketplace.read')
  @Get('invoices/pending-shipments')
  listShipmentsPendingInvoice() {
    return this.invoicesSvc.listShipmentsPendingInvoice();
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('invoices')
  createInvoice(@Body() dto: CreateMarketplaceInvoiceDto, @AuditCtx() ctx: AuditContext) {
    return this.invoicesSvc.createInvoice(dto, ctx);
  }

  @RequirePermissions('marketplace.fulfill')
  @Post('invoices/:id/send')
  sendInvoice(@Param('id', ParseUUIDPipe) id: string, @AuditCtx() ctx: AuditContext) {
    return this.invoicesSvc.sendInvoiceToMarketplace(id, ctx);
  }

  @RequirePermissions('marketplace.read')
  @Get('reports/profitability')
  getProfitabilityReport() {
    return this.svc.getProfitabilityReport();
  }

  @RequirePermissions('marketplace.read')
  @Get('logs')
  listLogs(@Query() query: ListMarketplaceLogsQueryDto) {
    return this.svc.listLogs(query);
  }

  // ── Pixa Tarzı Katalog Yönetimi, Düzenleme Çekmecesi & Canlı Olaylar ──
  @RequirePermissions('marketplace.read')
  @Get('catalog')
  getPixaCatalog(
    @Query('view') view?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('grade') grade?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.listings.getPixaCatalog({
      view,
      status,
      search,
      grade,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @RequirePermissions('marketplace.read')
  @Get('catalog/stock-units')
  getCatalogStockUnits(
    @Query('variantId') variantId?: string,
    @Query('listingId') listingId?: string,
    @Query('grade') grade?: string,
  ) {
    return this.listings.getCatalogStockUnits({ variantId, listingId, grade });
  }

  @RequirePermissions('marketplace.manage')
  @Post('catalog/bulk-transfer')
  bulkTransferToCatalogs(
    @Body()
    body: {
      variantIds: string[];
      targetAccountIds: string[];
      options?: {
        copyAll?: boolean;
        copyTitle?: boolean;
        copyPrices?: boolean;
        copyDescription?: boolean;
        copyImages?: boolean;
      };
    },
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.bulkTransferToCatalogs(body, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('catalog/bulk-publish')
  bulkPublishListings(
    @Body() body: { listingIds: string[]; softLaunchZeroStock?: boolean },
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.bulkPublishListings(body, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('catalog/bulk-pause')
  bulkPauseListings(@Body() body: { listingIds: string[] }, @AuditCtx() ctx: AuditContext) {
    return this.listings.bulkPauseListings(body, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Patch('catalog/inline-price')
  updateInlinePrice(
    @Body() body: { variantId?: string; listingId?: string; listPrice?: number; salePrice?: number; syncNow?: boolean },
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.updateInlinePrice(body, ctx);
  }

  @RequirePermissions('marketplace.read')
  @Get('listings/:id/content-updates')
  getContentSyncHistory(@Param('id', ParseUUIDPipe) id: string) {
    return this.listings.getContentSyncHistory(id);
  }

  @RequirePermissions('marketplace.read')
  @Get('listings/:id/payload')
  getListingPayloadDetails(@Param('id', ParseUUIDPipe) id: string) {
    return this.listings.getListingPayloadDetails(id);
  }

  @RequirePermissions('marketplace.manage')
  @Patch('listings/:id/payload')
  updateListingPayload(
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body: {
      title?: string;
      shortDescription?: string;
      description?: string;
      images?: string[];
      externalSku?: string;
      externalBarcode?: string;
      externalProductId?: string;
      listPrice?: number;
      salePrice?: number;
      minAllowedPrice?: number | null;
      safetyStock?: number;
      allowedGrades?: QcGrade[];
      publishMode?: MarketplacePublishMode;
      autoSyncOnEdit?: boolean;
    },
    @AuditCtx() ctx: AuditContext,
    @CurrentUser() user: AuthUser,
  ) {
    return this.listings.updateListingPayload(id, body, ctx, user);
  }

  @RequirePermissions('marketplace.manage')
  @Post('listings/:id/sync-now')
  syncListingNow(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { syncStock?: boolean; syncPrice?: boolean; syncContent?: boolean; syncAttributes?: boolean },
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.syncListingNow(id, body ?? {}, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Patch('catalog/general-product/:variantId')
  updateGeneralProductContent(
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body()
    body: {
      title?: string;
      description?: string;
      images?: string[];
      listPrice?: number;
      salePrice?: number;
      syncActiveListings?: boolean;
    },
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.updateGeneralProductContent(variantId, body, ctx);
  }

  @RequirePermissions('marketplace.manage')
  @Post('catalog/dummy-stock')
  setDummyStock(
    @Body() body: { variantId: string; quantity: number },
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
  ) {
    return this.listings.setDummyStock(body.variantId, body.quantity, user?.id, ctx);
  }

  @RequirePermissions('marketplace.read')
  @Get('events/recent')
  getRecentEvents(@Query('limit') limit?: string) {
    return this.eventsSvc?.getRecent(limit ? Number(limit) : 25) ?? [];
  }

  @RequirePermissions('marketplace.read')
  @Sse('events/stream')
  streamEvents() {
    if (!this.eventsSvc) {
      throw new Error('Canlı olay servisi aktif değil.');
    }
    return this.eventsSvc.stream();
  }
}
