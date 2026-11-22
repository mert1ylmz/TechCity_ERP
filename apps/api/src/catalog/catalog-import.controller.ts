import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import { CatalogImportService, ColumnMapping } from './catalog-import.service';
import { EnrichmentService } from './enrichment.service';

class CommitRowDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsString() code: string;
  @IsEnum(BarcodeType) codeType: BarcodeType;
  @Type(() => Number) @IsInt() @Min(1) qty: number;
  @IsEnum(['USE_EXISTING', 'CREATE_DRAFT']) action: 'USE_EXISTING' | 'CREATE_DRAFT';
  @IsOptional() @IsString() targetVariantId?: string;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsString() sku2?: string;
  @IsOptional() @IsString() supplierCode?: string;
  @IsOptional() @IsNumber() @Min(0) listPrice?: number;
  @IsOptional() @IsNumber() @Min(0) salePrice?: number;
  @IsOptional() @IsInt() @Min(0) vatRate?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
  @IsOptional() @IsString() brandName?: string;
  @IsOptional() @IsString() categoryName?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) categoryPath?: string[];
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) images?: string[];
  @IsOptional() @IsString() sourceUrl?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsObject() attributes?: Record<string, string>;
  @IsOptional() @IsEnum(['DRAFT', 'ACTIVE']) initialStatus?: 'DRAFT' | 'ACTIVE';
  @IsOptional() @IsString() enrichmentSource?: string;
  @IsOptional() @IsBoolean() intelReviewPending?: boolean;
  @IsOptional() @IsString() linkToEquivalenceGroupId?: string;
  @IsOptional() @IsString() linkToEquivalenceVariantId?: string;
}

class CommitImportBodyDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => CommitRowDto) rows: CommitRowDto[];
  @IsBoolean() createBatch: boolean;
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

  @RequirePermissions('catalog.write')
  @Post('inspect')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }))
  inspect(@UploadedFile() file: Express.Multer.File) {
    return this.svc.inspect(file);
  }

  @RequirePermissions('catalog.write')
  @Post('preview')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }))
  preview(
    @UploadedFile() file: Express.Multer.File,
    @Body('mapping') rawMapping: string,
    @Body('supplierName') supplierName?: string,
    @Body('supplierChannel') supplierChannelRaw?: string,
  ) {
    let mapping: ColumnMapping;
    try {
      mapping = JSON.parse(rawMapping);
    } catch {
      throw new BadRequestException('Sütun eşleştirme verisi geçersiz');
    }
    const supplierChannel =
      supplierChannelRaw && (SUPPLIER_CHANNELS as readonly string[]).includes(supplierChannelRaw)
        ? (supplierChannelRaw as SupplierChannel)
        : undefined;
    return this.svc.preview(file, mapping, { supplierName, supplierChannel });
  }

  @RequirePermissions('catalog.write')
  @Post('commit')
  commit(@AuditCtx() ctx: AuditContext, @Body() body: CommitImportBodyDto) {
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
    const chunkSize = 4;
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
            supplierChannel: body.supplierChannel,
          });
          const existingMatch = body.onlyTrendyol
            ? null
            : await this.enrichment.findExistingCatalogMatch(
                [...codes, res.barcode, res.hbSku].filter((x): x is string => Boolean(x)),
              );
          results[item.key] = {
            found: res.matchedBy !== 'NONE' || Boolean(existingMatch),
            source: existingMatch ? `Katalogda Mevcut (${existingMatch.matchedCode})` : res.source,
            confidence: res.confidence,
            matchedVia: res.matchedVia,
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
  listBatches() {
    return this.svc.listBatches();
  }

  @RequirePermissions('catalog.read')
  @Get('batches/:id')
  getBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getBatch(id);
  }
}
