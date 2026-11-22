import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { AuditContext } from '../audit/audit.service';
import { ListUnitsQueryDto, PrintLabelsDto, SetSerialSequenceDto } from './dto';
import { generateTsplLabels, generateZplLabels } from './label-printer';
import { ReceivingService } from './receiving.service';

@Controller('receiving')
export class ReceivingController {
  constructor(private svc: ReceivingService) {}

  @RequirePermissions('receiving.read')
  @Get('units')
  listUnits(@Query() q: ListUnitsQueryDto) {
    return this.svc.listUnits(q);
  }

  @RequirePermissions('receiving.read')
  @Post('labels/zpl')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async printZpl(@Body() dto: PrintLabelsDto) {
    const items = await this.svc.getLabelPayloads(dto.unitIds);
    return generateZplLabels(items);
  }

  @RequirePermissions('receiving.read')
  @Post('labels/tspl')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async printTspl(@Body() dto: PrintLabelsDto) {
    const items = await this.svc.getLabelPayloads(dto.unitIds);
    return generateTsplLabels(items);
  }

  @RequirePermissions('receiving.read')
  @Get('serial-sequence')
  getSerialSequence() {
    return this.svc.getSerialSequence();
  }

  @RequirePermissions('receiving.write')
  @Post('serial-sequence')
  setSerialSequence(@AuditCtx() ctx: AuditContext, @Body() dto: SetSerialSequenceDto) {
    return this.svc.setSerialSequence(ctx, dto.nextSerial);
  }
}
