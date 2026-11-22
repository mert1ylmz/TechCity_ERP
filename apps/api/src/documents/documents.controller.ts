import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DocumentType } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';
import { Response } from 'express';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { DocumentsService } from './documents.service';

class UploadDocumentDto {
  @IsOptional() @IsEnum(DocumentType) type?: DocumentType;
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() note?: string;
  @IsOptional() @IsUUID() batchId?: string;
  @IsOptional() @IsUUID() tripId?: string;
}

class ListDocumentsQueryDto {
  @IsOptional() @IsEnum(DocumentType) type?: DocumentType;
  @IsOptional() @IsUUID() batchId?: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

@Controller('documents')
export class DocumentsController {
  constructor(private svc: DocumentsService) {}

  @RequirePermissions('document.write')
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }))
  upload(@AuditCtx() ctx: AuditContext, @UploadedFile() file: Express.Multer.File, @Body() dto: UploadDocumentDto) {
    return this.svc.upload(ctx, file, dto);
  }

  @RequirePermissions('document.read')
  @Get()
  list(@Query() q: ListDocumentsQueryDto) {
    return this.svc.list(q);
  }

  @RequirePermissions('document.read')
  @Get(':id/download')
  async download(@AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const { doc, stream } = await this.svc.openForDownload(ctx, id);
    res.set({
      'Content-Type': doc.mimeType,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.originalName)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(stream);
  }
}
