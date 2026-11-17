import { Controller, Get, Query } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RequirePermissions } from '../auth/decorators';

@Controller('audit')
export class AuditController {
  constructor(private prisma: PrismaService) {}

  @RequirePermissions('audit.read')
  @Get()
  async list(@Query('entityType') entityType?: string, @Query('entityId') entityId?: string) {
    const rows = await this.prisma.auditLog.findMany({
      where: { entityType, entityId },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }
}
