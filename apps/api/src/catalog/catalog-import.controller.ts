import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Min, MinLength, ValidateNested } from 'class-validator';
import { BarcodeType, SerialPolicy } from '@prisma/client';
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import { CatalogImportService, ColumnMapping } from './catalog-import.service';

class CommitRowDto {
  @IsString() @MinLength(2) name: string;
  @IsString() @MinLength(3) code: string;
  @IsEnum(BarcodeType) codeType: BarcodeType;
  @Type(() => Number) @IsInt() @Min(1) qty: number;
  @IsEnum(['USE_EXISTING', 'CREATE_DRAFT']) action: 'USE_EXISTING' | 'CREATE_DRAFT';
  @IsOptional() @IsString() targetVariantId?: string;
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @IsString() brandName?: string;
  @IsOptional() @IsString() categoryName?: string;
}

class CommitImportBodyDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => CommitRowDto) rows: CommitRowDto[];
  @IsBoolean() createBatch: boolean;
  @IsOptional() @IsString() referenceNo?: string;
  @IsOptional() @IsString() supplierName?: string;
  @IsOptional() @IsString() waybillNo?: string;
  @IsOptional() @IsString() sourceFile?: string;
  @IsOptional() @IsEnum(SerialPolicy) defaultSerialPolicy?: SerialPolicy;
}

@Controller('catalog/import')
export class CatalogImportController {
  constructor(private svc: CatalogImportService) {}

  @RequirePermissions('catalog.write')
  @Post('inspect')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  inspect(@UploadedFile() file: Express.Multer.File) {
    return this.svc.inspect(file);
  }

  @RequirePermissions('catalog.write')
  @Post('preview')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  preview(@UploadedFile() file: Express.Multer.File, @Body('mapping') rawMapping: string) {
    let mapping: ColumnMapping;
    try {
      mapping = JSON.parse(rawMapping);
    } catch {
      throw new BadRequestException('Sütun eşleştirme verisi geçersiz');
    }
    return this.svc.preview(file, mapping);
  }

  @RequirePermissions('catalog.write')
  @Post('commit')
  commit(@AuditCtx() ctx: AuditContext, @Body() body: CommitImportBodyDto) {
    return this.svc.commit(ctx, body);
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
