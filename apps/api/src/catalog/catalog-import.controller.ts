import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsObject, IsOptional, IsString, Min, MinLength, ValidateNested } from 'class-validator';
import { BarcodeType, SerialPolicy, SupplierChannel } from '@prisma/client';
import { SUPPLIER_CHANNELS } from '@techcity/shared';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import { CatalogImportService, ColumnMapping, ImportMode } from './catalog-import.service';
import { EnrichmentService } from './enrichment.service';

function canViewPurchaseCost(user?: AuthUser): boolean {
  if (!user) return false;
  return user.permissions.includes('finance.view_cost') || user.permissions.includes('user.manage');
}

class ExtraBarcodeDto {
  @IsString() code: string;
  @IsEnum(BarcodeType) codeType: BarcodeType;
}

class CommitRowDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsString() variantName?: string;
  @IsOptional() @IsString() code: string;
  @IsOptional() @IsString() originalCode?: string;
  @IsEnum(BarcodeType) codeType: BarcodeType;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ExtraBarcodeDto) extraBarcodes?: ExtraBarcodeDto[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) costPrice?: number;
  @IsEnum(['USE_EXISTING', 'CREATE_DRAFT']) action: 'USE_EXISTING' | 'CREATE_DRAFT';
  @IsOptional() @IsString() targetVariantId?: string;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsString() sku2?: string;
  @IsOptional() @IsString() supplierCode?: string;
  @IsOptional() @IsEnum(SupplierChannel) sourceChannel?: SupplierChannel;
  @IsOptional() @IsNumber() @Min(0) listPrice?: number;
  @IsOptional() @IsNumber() @Min(0) salePrice?: number;
  @IsOptional() @IsInt() @Min(0) vatRate?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
  @IsOptional() @IsString() brandName?: string;
  @IsOptional() @IsBoolean() isNewBrand?: boolean;
  @IsOptional() @IsString() suggestedBrand?: string;
  @IsOptional() @IsString() categoryName?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) categoryPath?: string[];
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) images?: string[];
  @IsOptional() @IsString() sourceUrl?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsObject() attributes?: Record<string, string>;
  @IsOptional() @IsEnum(['DRAFT', 'ACTIVE', 'PASSIVE']) initialStatus?: 'DRAFT' | 'ACTIVE' | 'PASSIVE';
  @IsOptional() @IsEnum(SerialPolicy) serialPolicy?: SerialPolicy;
  @IsOptional() @IsString() altCode?: string;
  @IsOptional() @IsString() altCanonicalName?: string;
  @IsOptional() @IsString() enrichmentSource?: string;
  @IsOptional() @IsBoolean() intelReviewPending?: boolean;
  @IsOptional() @IsBoolean() pixaReviewPending?: boolean;
  @IsOptional() @IsString() linkToEquivalenceGroupId?: string;
  @IsOptional() @IsString() linkToEquivalenceVariantId?: string;
  @IsOptional() @Type(() => Number) @IsInt() rowNumber?: number;
  @IsOptional() @Type(() => Number) @IsInt() linkToEquivalenceRowNumber?: number;
}

class CommitImportBodyDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => CommitRowDto) rows: CommitRowDto[];
  @IsBoolean() createBatch: boolean;
  @IsOptional() @IsEnum(['CATALOG_ONLY', 'PURCHASE_ORDER']) importMode?: ImportMode;
  @IsOptional() @IsString() referenceNo?: string;
  @IsOptional() @IsString() supplierName?: string;
  @IsOptional() @IsEnum(SupplierChannel) supplierChannel?: SupplierChannel;
  @IsOptional() @IsString() waybillNo?: string;
  @IsOptional() @IsString() sourceFile?: string;
  @IsOptional() @IsEnum(SerialPolicy) defaultSerialPolicy?: SerialPolicy;
  @IsOptional() @IsEnum(['DRAFT', 'ACTIVE']) defaultNewStatus?: 'DRAFT' | 'ACTIVE';
}

class EnrichPreviewItemDto {
  @IsString() key: string;
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsString() sku2?: string;
  @IsOptional() @IsString() supplierCode?: string;
  @IsOptional() @IsString() hintName?: string;
  @IsOptional() @IsString() brand?: string;
  @IsOptional() @IsString() category?: string;
}

class EnrichPreviewBodyDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => EnrichPreviewItemDto) items: EnrichPreviewItemDto[];
  @IsOptional() @IsBoolean() onlyTrendyol?: boolean;
  @IsOptional() @IsBoolean() onlyAmazon?: boolean;
  @IsOptional() @IsBoolean() onlyHepsiburada?: boolean;
  @IsOptional() @IsBoolean() onlyWeb?: boolean;
  @IsOptional() @IsString() supplierChannel?: string;
}

class ExportComparisonRowDto {
  @IsOptional() @IsArray() rowNumbers?: number[];
  @IsOptional() @IsString() rawName?: string;
  @IsString() name: string;
  @IsOptional() @IsString() code?: string;
  @Type(() => Number) @IsInt() qty: number;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsString() brandName?: string;
  @IsOptional() @IsBoolean() isNewBrand?: boolean;
  @IsOptional() @IsString() suggestedBrand?: string;
  @IsOptional() @IsString() categoryName?: string;
  @IsOptional() @Type(() => Number) @IsNumber() listPrice?: number | null;
  @IsOptional() @Type(() => Number) @IsNumber() salePrice?: number | null;
  @IsString() status: string;
  @IsOptional() @IsString() action?: string;
  @IsOptional() @IsString() enrichmentSource?: string;
  @IsOptional() @IsArray() matches?: Array<{ sku?: string; productName?: string; productStatus?: string }>;
  @IsOptional() @IsArray() warnings?: string[];
  @IsOptional() @IsString() error?: string;
}

class ExportComparisonBodyDto {
  @IsOptional() @IsString() fileName?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ExportComparisonRowDto) rows: ExportComparisonRowDto[];
}

@Controller('catalog/import')
export class CatalogImportController {
  constructor(private svc: CatalogImportService, private enrichment: EnrichmentService) {}

  @RequirePermissions('catalog.read')
  @Get('template')
  async downloadTemplate(
    @Query('type') type: 'catalog' | 'purchase' = 'catalog',
    @Res({ passthrough: true }) res: Response,
  ) {
    const templateType = type === 'purchase' ? 'purchase' : 'catalog';
    const buffer = await this.svc.buildStandardTemplateWorkbook(templateType);
    const outName =
      templateType === 'purchase'
        ? 'TechCity_Satin_Alma_Siparisi_Sablonu.xlsx'
        : 'TechCity_Katalog_Urun_Karti_Sablonu.xlsx';
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(outName)}`,
    });
    return new StreamableFile(buffer);
  }

  @RequirePermissions('catalog.write')
  @Post('inspect')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024 } }))
  inspect(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File,
    @Body('mode') modeRaw?: string,
  ) {
    const mode: ImportMode | undefined =
      modeRaw === 'CATALOG_ONLY' || modeRaw === 'PURCHASE_ORDER' ? modeRaw : undefined;
    if (mode === 'PURCHASE_ORDER' && !canViewPurchaseCost(user)) {
      throw new ForbiddenException('Satın alma sipariş belgesi yükleme ve maliyet görme yetkiniz yok');
    }
    return this.svc.inspect(file, mode);
  }

  @RequirePermissions('catalog.write')
  @Post('preview')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024 } }))
  preview(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File,
    @Body('mapping') rawMapping: string,
    @Body('supplierName') supplierName?: string,
    @Body('supplierChannel') supplierChannelRaw?: string,
    @Body('mode') modeRaw?: string,
  ) {
    let mapping: ColumnMapping;
    try {
      mapping = JSON.parse(rawMapping);
    } catch {
      throw new BadRequestException('Sütun eşleştirme verisi geçersiz');
    }
    const mode: ImportMode | undefined =
      modeRaw === 'CATALOG_ONLY' || modeRaw === 'PURCHASE_ORDER' ? modeRaw : undefined;
    if (mode === 'PURCHASE_ORDER' && !canViewPurchaseCost(user)) {
      throw new ForbiddenException('Satın alma sipariş belgesi yükleme ve maliyet görme yetkiniz yok');
    }
    const supplierChannel =
      supplierChannelRaw && (SUPPLIER_CHANNELS as readonly string[]).includes(supplierChannelRaw)
        ? (supplierChannelRaw as SupplierChannel)
        : undefined;
    return this.svc.preview(file, mapping, { supplierName, supplierChannel, mode });
  }

  @RequirePermissions('catalog.write')
  @Post('commit')
  commit(@AuditCtx() ctx: AuditContext, @CurrentUser() user: AuthUser, @Body() body: CommitImportBodyDto) {
    if (body.importMode === 'PURCHASE_ORDER' && !canViewPurchaseCost(user)) {
      throw new ForbiddenException('Satın alma sipariş belgesi oluşturma ve maliyet kaydetme yetkiniz yok');
    }
    return this.svc.commit(ctx, body);
  }

  @RequirePermissions('catalog.write')
  @Post('enrich-preview')
  async enrichPreview(@Body() body: EnrichPreviewBodyDto) {
    const results: Record<
      string,
      {
        found: boolean;
        source: string;
        confidence?: string;
        matchedVia?: 'BARCODE' | 'SELLER_CODE';
        matchedByName?: boolean;
        hbSku?: string;
        isForeignSource?: boolean;
        steps?: string[];
        conflict?: {
          reason: string;
          eanTitle?: string;
          eanSource?: string;
          hbTitle?: string;
          hbSource?: string;
          hbBarcode?: string;
        };
        name?: string;
        model?: string;
        description?: string;
        barcode?: string;
        imageUrl?: string;
        images?: string[];
        sourceUrl?: string;
        brandName?: string;
        categoryPath?: string[];
        attributes?: Record<string, string>;
        existingMatch?: {
          productId: string;
          productName: string;
          productStatus: string;
          variantId: string;
          sku: string;
          matchedCode: string;
        } | null;
      }
    > = {};

    const items = (body.items ?? []).slice(0, 100);
    const chunkSize = 5;
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (item) => {
          const codes = [item.code, item.sku, item.sku2, item.supplierCode].filter(
            (x): x is string => Boolean(x),
          );
          const res = await this.enrichment.lookupCodes(codes, {
            hintName: item.hintName,
            brand: item.brand,
            category: item.category,
            onlyTrendyol: body.onlyTrendyol,
            onlyAmazon: body.onlyAmazon,
            onlyHepsiburada: body.onlyHepsiburada,
            onlyWeb: body.onlyWeb,
            supplierChannel: body.supplierChannel,
          });
          const lookupMatchCodes = res.matchedByName
            ? codes
            : [...codes, res.barcode, res.hbSku].filter((x): x is string => Boolean(x));
          const existingMatch =
            body.onlyTrendyol || body.onlyAmazon || body.onlyHepsiburada || body.onlyWeb
              ? null
              : await this.enrichment.findExistingCatalogMatch(lookupMatchCodes);
          results[item.key] = {
            found: res.matchedBy !== 'NONE' || Boolean(existingMatch),
            source: existingMatch ? `Katalogda Mevcut (${existingMatch.matchedCode})` : res.source,
            confidence: res.confidence,
            matchedVia: res.matchedVia,
            matchedByName: res.matchedByName,
            hbSku: res.hbSku,
            isForeignSource: res.isForeignSource,
            steps: res.steps,
            conflict: res.conflict,
            name: res.title ?? existingMatch?.productName,
            model: res.model,
            description: res.description,
            barcode: res.barcode,
            imageUrl: res.imageUrl,
            images: res.images,
            sourceUrl: res.sourceUrl,
            brandName: res.brand,
            categoryPath: res.categoryPath,
            attributes: res.attributes,
            existingMatch,
          };
        }),
      );
    }
    return { results };
  }

  @RequirePermissions('catalog.read')
  @Post('export-comparison')
  async exportComparison(
    @AuditCtx() ctx: AuditContext,
    @Body() body: ExportComparisonBodyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const buffer = await this.svc.buildComparisonWorkbook(body);
    const baseName = (body.fileName || 'satin_alim_listesi').replace(/\.[^.]+$/, '');
    const outName = `${baseName}_karsilastirma.xlsx`;
    await this.svc.logExportComparison(ctx, body, outName);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(outName)}`,
    });
    return new StreamableFile(buffer);
  }

  @RequirePermissions('catalog.read')
  @Get('batches')
  listBatches(@CurrentUser() user: AuthUser) {
    return this.svc.listBatches(canViewPurchaseCost(user));
  }

  @RequirePermissions('catalog.read')
  @Get('batches/:id')
  getBatch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getBatch(id, canViewPurchaseCost(user));
  }
}
