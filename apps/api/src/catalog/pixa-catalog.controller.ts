import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { PixaCatalogService, PixaColumnMapping } from './pixa-catalog.service';

@RequirePermissions('user.manage')
@Controller('catalog/pixa-source')
export class PixaCatalogController {
  constructor(private svc: PixaCatalogService) {}

  @Get('stats')
  getStats() {
    return this.svc.getStats();
  }

  @Get('export')
  async exportExcel(@Res({ passthrough: true }) res: Response) {
    const { buffer } = await this.svc.exportExcel();
    const stamp = new Date().toISOString().slice(0, 10);
    const outName = `Pixa_Dahili_Depo_${stamp}.xlsx`;
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(outName)}`,
    });
    return new StreamableFile(buffer);
  }

  @Get('items')
  listItems(
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.svc.listItems(search, page ? Number(page) : 1, limit ? Number(limit) : 50);
  }

  @Post('inspect')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'primaryFile', maxCount: 1 },
        { name: 'secondaryFile', maxCount: 1 },
      ],
      { limits: { fileSize: 35 * 1024 * 1024 } },
    ),
  )
  inspectFiles(
    @UploadedFiles()
    files: { primaryFile?: Express.Multer.File[]; secondaryFile?: Express.Multer.File[] },
  ) {
    const primaryFile = files?.primaryFile?.[0];
    if (!primaryFile) {
      throw new BadRequestException('Ana katalog dosyası (XLSX veya CSV) zorunludur');
    }
    const secondaryFile = files?.secondaryFile?.[0];
    return this.svc.inspectFiles(primaryFile, secondaryFile);
  }

  @Post('import')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'primaryFile', maxCount: 1 },
        { name: 'secondaryFile', maxCount: 1 },
      ],
      { limits: { fileSize: 35 * 1024 * 1024 } },
    ),
  )
  importFiles(
    @AuditCtx() ctx: AuditContext,
    @UploadedFiles()
    files: { primaryFile?: Express.Multer.File[]; secondaryFile?: Express.Multer.File[] },
    @Body('mapping') mappingRaw?: string,
  ) {
    const primaryFile = files?.primaryFile?.[0];
    if (!primaryFile) {
      throw new BadRequestException('Ana katalog dosyası (XLSX veya CSV) zorunludur');
    }
    const secondaryFile = files?.secondaryFile?.[0];
    let mapping: PixaColumnMapping | undefined;
    if (mappingRaw) {
      try {
        mapping = JSON.parse(mappingRaw);
      } catch {
        throw new BadRequestException('Geçersiz sütun eşleştirme JSON verisi');
      }
    }
    return this.svc.importFiles(ctx, primaryFile, secondaryFile, mapping);
  }

  @Delete('items')
  clearAll(@AuditCtx() ctx: AuditContext) {
    return this.svc.clearAll(ctx);
  }
}
