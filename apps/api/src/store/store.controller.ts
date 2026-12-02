import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import {
  CreateDiscountRequestDto,
  CreateStoreDto,
  CreateStoreLocationDto,
  CreateStoreSaleDto,
  CreateStoreTransferDto,
  MoveStoreUnitDto,
  ReceiveStoreTransferDto,
  ReviewDiscountRequestDto,
  SetUnitStorePriceDto,
} from './dto';
import { StoreService } from './store.service';

@Controller('stores')
export class StoreController {
  constructor(private svc: StoreService) {}

  @RequirePermissions('store.read')
  @Get()
  listStores() {
    return this.svc.listStores();
  }

  @RequirePermissions('store.manage')
  @Post()
  createStore(@AuditCtx() ctx: AuditContext, @Body() dto: CreateStoreDto) {
    return this.svc.createStore(dto, ctx);
  }

  @RequirePermissions('store.read')
  @Get('hq-available')
  getAvailableHqUnits(@Query('storeId') storeId?: string, @Query('search') search?: string) {
    return this.svc.getAvailableHqUnits(storeId, search);
  }

  @RequirePermissions('store.read')
  @Get('hq-stock')
  getHqStock(@Query('search') search?: string, @Query('grade') grade?: string) {
    return this.svc.getHqStock({ search, grade });
  }

  @RequirePermissions('store.read')
  @Get('hq-locations')
  listHqReturnLocations() {
    return this.svc.listHqReturnLocations();
  }

  @RequirePermissions('store.manage')
  @Post(':id/locations')
  addLocation(
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStoreLocationDto,
  ) {
    return this.svc.addLocation(id, dto, ctx);
  }

  @RequirePermissions('store.read')
  @Get(':id/stock-lookup')
  stockLookup(@Param('id', ParseUUIDPipe) id: string, @Query('q') q?: string) {
    return this.svc.stockLookup(id, q);
  }

  @RequirePermissions('store.read')
  @Get(':id/inventory')
  getInventory(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('locationType') locationType?: string,
    @Query('search') search?: string,
  ) {
    return this.svc.getInventory(id, { locationType, search });
  }

  @RequirePermissions('store.manage')
  @Post(':id/move')
  moveUnit(
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MoveStoreUnitDto,
  ) {
    return this.svc.moveUnit(id, dto, ctx);
  }

  @RequirePermissions('store.read')
  @Get(':id/transfers')
  listTransfers(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.listTransfers(id);
  }

  @RequirePermissions('store.manage')
  @Post(':id/transfers')
  createTransfer(
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStoreTransferDto,
  ) {
    return this.svc.createTransfer(id, dto, ctx);
  }

  @RequirePermissions('store.manage')
  @Post('transfers/:transferId/receive')
  receiveTransfer(
    @AuditCtx() ctx: AuditContext,
    @Param('transferId', ParseUUIDPipe) transferId: string,
    @Body() dto: ReceiveStoreTransferDto,
  ) {
    return this.svc.receiveTransfer(transferId, dto, ctx);
  }

  @RequirePermissions('store.manage')
  @Post('transfers/:transferId/cancel')
  cancelTransfer(
    @AuditCtx() ctx: AuditContext,
    @Param('transferId', ParseUUIDPipe) transferId: string,
  ) {
    return this.svc.cancelTransfer(transferId, ctx);
  }

  @RequirePermissions('store.discount_approve')
  @Patch(':id/units/:unitId/price')
  setUnitPrice(
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('unitId', ParseUUIDPipe) unitId: string,
    @Body() dto: SetUnitStorePriceDto,
  ) {
    return this.svc.setUnitPrice(id, unitId, dto, ctx);
  }

  @RequirePermissions('store.read')
  @Get(':id/discount-requests')
  listDiscountRequests(@Param('id', ParseUUIDPipe) id: string, @Query('status') status?: string) {
    return this.svc.listDiscountRequests(id, status);
  }

  @RequirePermissions('store.discount_request')
  @Post(':id/discount-requests')
  createDiscountRequest(
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDiscountRequestDto,
  ) {
    return this.svc.createDiscountRequest(id, dto, ctx);
  }

  @RequirePermissions('store.discount_approve')
  @Post('discount-requests/:requestId/review')
  reviewDiscountRequest(
    @AuditCtx() ctx: AuditContext,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: ReviewDiscountRequestDto,
  ) {
    return this.svc.reviewDiscountRequest(requestId, dto, ctx);
  }

  @RequirePermissions('store.read')
  @Get(':id/sales')
  listSales(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.listSales(id);
  }

  @RequirePermissions('store.sell')
  @Post(':id/sales')
  createSale(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStoreSaleDto,
  ) {
    return this.svc.createSale(id, dto, user, ctx);
  }
}
