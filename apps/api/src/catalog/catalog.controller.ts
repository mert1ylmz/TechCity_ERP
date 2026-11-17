import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import { CatalogService } from './catalog.service';
import { AddBarcodeDto, ChangeStatusDto, CreateProductDto, CreateVariantDto, ListProductsQueryDto, NameDto, UpdateProductDto } from './dto';

@Controller('catalog')
export class CatalogController {
  constructor(private svc: CatalogService) {}

  @RequirePermissions('catalog.read') @Get('brands') brands() { return this.svc.listBrands(); }
  @RequirePermissions('catalog.write') @Post('brands') addBrand(@AuditCtx() c: AuditContext, @Body() d: NameDto) { return this.svc.createBrand(c, d.name); }

  @RequirePermissions('catalog.read') @Get('categories') categories() { return this.svc.listCategories(); }
  @RequirePermissions('catalog.write') @Post('categories') addCategory(@AuditCtx() c: AuditContext, @Body() d: NameDto) { return this.svc.createCategory(c, d.name, d.parentId); }

  @RequirePermissions('catalog.read')
  @Get('products')
  list(@Query() query: ListProductsQueryDto) {
    return this.svc.listProducts(query);
  }

  @RequirePermissions('catalog.read')
  @Get('products/:id')
  get(@Param('id', ParseUUIDPipe) id: string) { return this.svc.getProduct(id); }

  @RequirePermissions('catalog.write')
  @Post('products')
  create(@AuditCtx() c: AuditContext, @Body() d: CreateProductDto) { return this.svc.createProduct(c, d); }

  @RequirePermissions('catalog.write')
  @Patch('products/:id')
  update(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateProductDto) { return this.svc.updateProduct(c, id, d); }

  @RequirePermissions('catalog.activate')
  @Post('products/:id/status')
  status(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: ChangeStatusDto) { return this.svc.changeStatus(c, id, d); }

  @RequirePermissions('catalog.write')
  @Post('products/:id/variants')
  addVariant(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: CreateVariantDto) { return this.svc.addVariant(c, id, d); }

  @RequirePermissions('catalog.write')
  @Post('variants/:id/barcodes')
  addBarcode(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: AddBarcodeDto) { return this.svc.addBarcode(c, id, d); }

  @RequirePermissions('catalog.activate')
  @Post('barcodes/:id/verify')
  verify(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) { return this.svc.verifyBarcode(c, id); }
}
