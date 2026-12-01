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
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import {
  AmazonReconciliationService,
  ImportAmazonReportDto,
  ReconcileInvoiceDto,
  ResolveReconciliationCaseDto,
} from './amazon-reconciliation.service';

@Controller('workflow')
export class AmazonReconciliationController {
  constructor(private svc: AmazonReconciliationService) {}

  @RequirePermissions('receiving.read')
  @Get('batches/:id/reconciliation')
  getBatchReconciliation(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getBatchReconciliation(id);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/reconciliation/import-report')
  importReport(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportAmazonReportDto,
  ) {
    return this.svc.importReport(user, ctx, id, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/reconciliation/import-manifest-excel')
  @UseInterceptors(FileInterceptor('file'))
  importManifestExcel(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('bolNo') bolNo?: string,
  ) {
    if (!file) throw new BadRequestException('Lütfen bir .xlsx E-İrsaliye (Manifest) dosyası seçin');
    return this.svc.importManifestExcel(user, ctx, id, file, bolNo);
  }

  @RequirePermissions('batch.assign')
  @Post('batches/:id/reconciliation/invoice')
  reconcileInvoice(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReconcileInvoiceDto,
  ) {
    return this.svc.reconcileInvoice(user, ctx, id, dto);
  }

  @RequirePermissions('batch.assign')
  @Post('reconciliation/cases/:caseId/resolve')
  resolveCase(
    @CurrentUser() user: AuthUser,
    @AuditCtx() ctx: AuditContext,
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Body() dto: ResolveReconciliationCaseDto,
  ) {
    return this.svc.resolveCase(user, ctx, caseId, dto);
  }
}
