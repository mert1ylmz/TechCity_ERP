import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { AuditCtx, AuthUser, CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import { CatalogService } from './catalog.service';
import { EnrichmentService } from './enrichment.service';
import { EquivalenceService } from './equivalence.service';
import { HepsiburadaService } from './hepsiburada.service';
import { ProductIdentityService } from './product-identity.service';
import {
  AddBarcodeDto,
  AddEquivalenceMembersDto,
  BrandDto,
  ChangeStatusDto,
  CreateEquivalenceGroupDto,
  CreateProductDto,
  CreateVariantDto,
  DispatchByAltCodeDto,
  EnsureCategoryPathDto,
  FetchFromUrlDto,
  ListProductsQueryDto,
  LookupCodeDto,
  MergeEquivalenceGroupsDto,
  NameDto,
  UpdateBarcodeDto,
  UpdateBrandDto,
  UpdateEquivalenceGroupDto,
  UpdateProductDto,
  UpdateVariantDto,
  UpsertChannelMappingDto,
} from './dto';

@Controller('catalog')
export class CatalogController {
  constructor(
    private svc: CatalogService,
    private enrichment: EnrichmentService,
    private hb: HepsiburadaService,
    private equivalence: EquivalenceService,
    private identity: ProductIdentityService,
  ) {}

  // ── 3 Seviyeli Barkod Okuma & Çapraz Kanal Çıkış & Alternatif Kod Grupları ──
  @RequirePermissions('catalog.read')
  @Get('identity/scan')
  scanIdentity(@Query('code') code: string) {
    return this.identity.scanCode(code);
  }

  @RequirePermissions('catalog.read')
  @Post('identity/dispatch')
  dispatchByAltCode(
    @AuditCtx() c: AuditContext,
    @CurrentUser() u: AuthUser,
    @Body() d: DispatchByAltCodeDto,
  ) {
    return this.identity.dispatchByAltCode(c, u, d);
  }

  @RequirePermissions('catalog.read')
  @Get('equivalence')
  listEquivalenceGroups(
    @Query('search') search?: string,
    @Query('stockFilter') stockFilter?: 'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK',
  ) {
    return this.equivalence.listGroups({ search, stockFilter });
  }

  @RequirePermissions('catalog.read')
  @Get('equivalence/suggestions')
  suggestEquivalenceDuplicates() {
    return this.equivalence.suggestPotentialDuplicates();
  }

  @RequirePermissions('catalog.read')
  @Get('equivalence/:idOrCode')
  getEquivalenceGroup(@Param('idOrCode') idOrCode: string) {
    return this.equivalence.getGroupDetail(idOrCode);
  }

  @RequirePermissions('catalog.write')
  @Post('equivalence')
  createEquivalenceGroup(@AuditCtx() c: AuditContext, @Body() d: CreateEquivalenceGroupDto) {
    return this.equivalence.createGroup(c, d);
  }

  @RequirePermissions('catalog.write')
  @Patch('equivalence/:id')
  updateEquivalenceGroup(
    @AuditCtx() c: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() d: UpdateEquivalenceGroupDto,
  ) {
    return this.equivalence.updateGroup(c, id, d);
  }

  @RequirePermissions('catalog.write')
  @Post('equivalence/:id/members')
  addEquivalenceMembers(
    @AuditCtx() c: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() d: AddEquivalenceMembersDto,
  ) {
    return this.equivalence.addMembers(c, id, d.variantIds);
  }

  @RequirePermissions('catalog.write')
  @Delete('equivalence/:id/members/:variantId')
  removeEquivalenceMember(
    @AuditCtx() c: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Query('reason') reason?: string,
  ) {
    return this.equivalence.removeMember(c, id, variantId, reason);
  }

  @RequirePermissions('catalog.write')
  @Delete('equivalence/:id')
  deleteEquivalenceGroup(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.equivalence.deleteGroup(c, id);
  }

  @RequirePermissions('catalog.write')
  @Post('equivalence/:id/merge')
  mergeEquivalenceGroups(
    @AuditCtx() c: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() d: MergeEquivalenceGroupsDto,
  ) {
    return this.equivalence.mergeGroups(c, id, d.sourceGroupId);
  }

  @RequirePermissions('catalog.write')
  @Put('equivalence/:id/channels')
  upsertEquivalenceChannelMapping(
    @AuditCtx() c: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() d: UpsertChannelMappingDto,
  ) {
    return this.equivalence.upsertChannelMapping(c, id, d);
  }

  @RequirePermissions('catalog.read') @Get('brands') brands() { return this.svc.listBrands(); }
  @RequirePermissions('catalog.write') @Post('brands') addBrand(@AuditCtx() c: AuditContext, @Body() d: BrandDto) { return this.svc.createBrand(c, d); }
  @RequirePermissions('catalog.write') @Patch('brands/:id') updateBrand(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateBrandDto) { return this.svc.updateBrand(c, id, d); }
  @RequirePermissions('catalog.write') @Post('brands/:id/apply-to-products') applyBrandToProducts(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) { return this.svc.applyBrandToExistingProducts(c, id); }
  @RequirePermissions('catalog.write') @Post('brands/ensure') ensureBrand(@Body() d: NameDto) { return this.svc.ensureBrand(d.name); }

  @RequirePermissions('catalog.read') @Get('categories') categories() { return this.svc.listCategories(); }
  @RequirePermissions('catalog.read') @Get('categories/tree') categoryTree() { return this.svc.getCategoryTree(); }
  @RequirePermissions('catalog.write') @Post('categories') addCategory(@AuditCtx() c: AuditContext, @Body() d: NameDto) { return this.svc.createCategory(c, d.name, d.parentId); }
  @RequirePermissions('catalog.write') @Post('categories/ensure-path') ensureCategoryPath(@Body() d: EnsureCategoryPathDto) { return this.svc.ensureCategoryPath(d.segments); }
  @RequirePermissions('catalog.write') @Post('categories/sync-hb') syncHbCategories(@AuditCtx() c: AuditContext) { return this.svc.syncHepsiburadaCategoryTree(c); }
  @RequirePermissions('catalog.write') @Post('categories/assign-to-products') assignHbCategories(@AuditCtx() c: AuditContext, @Body() d?: { force?: boolean }) { return this.svc.assignHepsiburadaCategoriesToProducts(c, d?.force); }

  @RequirePermissions('catalog.read')
  @Get('products')
  list(@Query() query: ListProductsQueryDto) {
    return this.svc.listProducts(query);
  }

  @RequirePermissions('catalog.write')
  @Get('products/rescan-missing/candidates')
  listMissingImageCandidates() {
    return this.enrichment.listMissingImageProductIds();
  }

  @RequirePermissions('catalog.write')
  @Post('products/rescan-missing')
  rescanMissingProducts(
    @AuditCtx() c: AuditContext,
    @Body() body: { productIds: string[]; onlyPixa?: boolean },
  ) {
    return this.enrichment.rescanMissingCatalogProducts(c, body?.productIds ?? [], {
      onlyPixa: Boolean(body?.onlyPixa),
    });
  }

  @RequirePermissions('catalog.read')
  @Get('export')
  async exportCatalog(@Query('status') status: string | undefined, @Res({ passthrough: true }) res: Response) {
    const { buffer } = await this.svc.exportCatalogExcel(status);
    const stamp = new Date().toISOString().slice(0, 10);
    const fileName = `TechCity_Urun_Katalogu_${stamp}.xlsx`;
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    });
    return new StreamableFile(buffer);
  }

  @RequirePermissions('catalog.read')
  @Get('products/urgent-clearance-alerts')
  listUrgentClearanceAlerts() {
    return this.svc.listUrgentClearanceAlerts();
  }

  @RequirePermissions('catalog.write')
  @Post('products/:id/urgent-clearance')
  markUrgentClearance(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { note?: string },
    @AuditCtx() c: AuditContext,
  ) {
    return this.svc.setUrgentClearance(id, user.id, true, body?.note, c);
  }

  @RequirePermissions('catalog.write')
  @Delete('products/:id/urgent-clearance')
  withdrawUrgentClearance(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @AuditCtx() c: AuditContext,
  ) {
    return this.svc.setUrgentClearance(id, user.id, false, undefined, c);
  }

  @RequirePermissions('catalog.read')
  @Post('products/:id/urgent-clearance/ack')
  acknowledgeUrgentClearance(
    @Param('id', ParseUUIDPipe) id: string,
    @AuditCtx() c: AuditContext,
  ) {
    return this.svc.acknowledgeUrgentClearanceAlert(id, c);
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

  @RequirePermissions('catalog.write')
  @Delete('products/:id')
  deleteProduct(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteProduct(c, id);
  }

  @RequirePermissions('catalog.activate')
  @Post('products/:id/status')
  status(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: ChangeStatusDto) { return this.svc.changeStatus(c, id, d); }

  @RequirePermissions('catalog.write')
  @Post('products/:id/variants')
  addVariant(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: CreateVariantDto) { return this.svc.addVariant(c, id, d); }

  @RequirePermissions('catalog.write')
  @Patch('variants/:id')
  updateVariant(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateVariantDto) { return this.svc.updateVariant(c, id, d); }

  @RequirePermissions('catalog.write')
  @Post('variants/:id/barcodes')
  addBarcode(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: AddBarcodeDto) { return this.svc.addBarcode(c, id, d); }

  @RequirePermissions('catalog.write')
  @Patch('barcodes/:id')
  updateBarcode(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateBarcodeDto) {
    return this.svc.updateBarcode(c, id, d);
  }

  @RequirePermissions('catalog.write')
  @Delete('barcodes/:id')
  deleteBarcode(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteBarcode(c, id);
  }

  @RequirePermissions('catalog.activate')
  @Post('barcodes/:id/verify')
  verify(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) { return this.svc.verifyBarcode(c, id); }

  @RequirePermissions('catalog.write')
  @Post('products/:id/enrich')
  enrich(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.enrichment.enrichProduct(c, id);
  }

  @RequirePermissions('catalog.write')
  @Post('products/:id/approve-intel')
  approveIntelReview(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.approveIntelReview(c, id);
  }

  @RequirePermissions('catalog.write')
  @Post('products/:id/approve-pixa')
  approvePixaReview(@AuditCtx() c: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.approvePixaReview(c, id);
  }

  @RequirePermissions('catalog.read')
  @Get('integrations/status')
  integrationsStatus() {
    const hbId = (process.env.HB_MERCHANT_ID || process.env.HEPSIBURADA_MERCHANT_ID || '').trim();
    const tyId = (process.env.TRENDYOL_SUPPLIER_ID || process.env.TY_SUPPLIER_ID || '').trim();
    return {
      hepsiburada: {
        configured: this.hb.isConfigured(),
        merchantId: hbId ? `Tanımlı (***${hbId.slice(-4)})` : null,
      },
      trendyol: {
        configured: this.hb.isTrendyolConfigured(),
        supplierId: tyId ? `Tanımlı (***${tyId.slice(-4)})` : null,
      },
      icecat: {
        configured: Boolean(process.env.ICECAT_USERNAME?.trim()),
      },
      serper: {
        configured: Boolean(process.env.SERPER_API_KEY?.trim()),
      },
    };
  }

  @RequirePermissions('catalog.write')
  @Post('products/fetch-from-url')
  fetchFromUrl(@Body() body: FetchFromUrlDto) {
    return this.enrichment.fetchAndTranslateFromUrl(body.url);
  }

  @RequirePermissions('catalog.write')
  @Post('products/lookup-code')
  async lookupCode(@Body() body: LookupCodeDto) {
    const [existingMatch, res] = await Promise.all([
      this.enrichment.findExistingCatalogMatch([body.code]),
      this.enrichment.lookupCodes([body.code]),
    ]);
    return {
      found: res.matchedBy !== 'NONE',
      existingMatch,
      source: res.source,
      confidence: res.confidence,
      matchedVia: res.matchedVia,
      hbSku: res.hbSku,
      isForeignSource: res.isForeignSource,
      steps: res.steps,
      conflict: res.conflict,
      name: res.title,
      model: res.model,
      description: res.description,
      barcode: res.barcode,
      imageUrl: res.imageUrl,
      images: res.images,
      sourceUrl: res.sourceUrl,
      brandName: res.brand,
      categoryPath: res.categoryPath,
      attributes: res.attributes,
    };
  }

  @RequirePermissions('catalog.write')
  @Post('media/upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  uploadMedia(@UploadedFile() file: Express.Multer.File) {
    return this.svc.saveCatalogMedia(file);
  }

  @Public()
  @Get('media/:fileName')
  serveMedia(@Param('fileName') fileName: string, @Res({ passthrough: true }) res: Response) {
    const { mime, stream } = this.svc.openCatalogMedia(fileName);
    res.set({
      'Content-Type': mime,
      'Cache-Control': 'public, max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(stream);
  }

  @RequirePermissions('catalog.write')
  @Post('products/purge-all')
  purgeAll(@AuditCtx() c: AuditContext) {
    return this.svc.purgeAllProducts(c);
  }
}
