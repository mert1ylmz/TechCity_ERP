import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import {
  CreateStockRequestDto,
  CreateStoreCountDto,
  CreateStoreServiceTicketDto,
  RespondStockRequestDto,
  ScanStoreCountDto,
} from './operations.dto';
import { StoreOperationsService } from './store-operations.service';

@Controller('stores')
export class StoreOperationsController {
  constructor(private svc: StoreOperationsService) {}

  // EAN gruplu stok (side: STORE | HQ | BOTH)
  @RequirePermissions('store.read')
  @Get(':id/ean-stock')
  getEanStock(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('side') side?: string,
    @Query('search') search?: string,
    @Query('grade') grade?: string,
    @Query('storeEligible') storeEligible?: string,
  ) {
    return this.svc.getEanStock(id, { side, search, grade, storeEligible: storeEligible === '1' });
  }

  // Servis kaydı
  @RequirePermissions('store.read')
  @Get(':id/service-tickets')
  listServiceTickets(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.listServiceTickets(id);
  }

  @RequirePermissions('store.service_request')
  @Post(':id/service-tickets')
  createServiceTicket(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStoreServiceTicketDto,
  ) {
    return this.svc.createServiceTicket(id, dto, user, ctx);
  }

  // Ürün talebi (statik rota önce)
  @RequirePermissions('store.read')
  @Get('stock-requests')
  listStockRequests(@Query('storeId') storeId?: string, @Query('status') status?: string, @Query('direction') direction?: string) {
    return this.svc.listStockRequests({ storeId, status, direction });
  }

  @RequirePermissions('store.stock_request')
  @Post(':id/stock-requests')
  createStockRequest(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStockRequestDto,
  ) {
    return this.svc.createStockRequest(id, dto, user, ctx);
  }


  @RequirePermissions('store.read')
  @Post('stock-requests/:requestId/reject')
  rejectStockRequest(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: RespondStockRequestDto,
  ) {
    return this.svc.rejectStockRequest(requestId, dto, user, ctx);
  }

  @RequirePermissions('store.stock_request')
  @Post('stock-requests/:requestId/cancel')
  cancelStockRequest(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return this.svc.cancelStockRequest(requestId, user, ctx);
  }

  // Stok sayımı
  @RequirePermissions('store.count')
  @Get('counts/mine')
  myCountTasks(@CurrentUser() user: AuthUser) {
    return this.svc.myCountTasks(user);
  }

  @RequirePermissions('store.count_manage')
  @Get('counts/staff')
  listCountStaff() {
    return this.svc.listCountStaff();
  }

  @RequirePermissions('store.read')
  @Get(':id/counts')
  listCounts(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.listCounts(id);
  }

  @RequirePermissions('store.count_manage')
  @Post(':id/counts')
  createCount(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStoreCountDto,
  ) {
    return this.svc.createCount(id, dto, user, ctx);
  }

  @RequirePermissions('store.count')
  @Get('counts/:countId')
  getCount(@Param('countId', ParseUUIDPipe) countId: string) {
    return this.svc.getCount(countId);
  }

  @RequirePermissions('store.count')
  @Post('counts/:countId/scan')
  scanCount(
    @CurrentUser() user: AuthUser,
    @Param('countId', ParseUUIDPipe) countId: string,
    @Body() dto: ScanStoreCountDto,
  ) {
    return this.svc.scanCount(countId, dto, user);
  }

  @RequirePermissions('store.count_manage')
  @Post('counts/:countId/close')
  closeCount(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('countId', ParseUUIDPipe) countId: string,
  ) {
    return this.svc.closeCount(countId, user, ctx);
  }

  @RequirePermissions('store.count_manage')
  @Post('counts/:countId/cancel')
  cancelCount(@AuditCtx() ctx: AuditContext, @Param('countId', ParseUUIDPipe) countId: string) {
    return this.svc.cancelCount(countId, ctx);
  }
}
