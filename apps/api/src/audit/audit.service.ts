import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditContext {
  userId?: string;
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class AuditService {
  constructor(private prisma: PrismaService) {}

  /** tx verilirse işlem aynı transaction içinde yazılır (iş + denetim kaydı atomik). */
  log(
    ctx: AuditContext,
    action: string,
    entityType: string,
    entityId: string,
    oldValue?: unknown,
    newValue?: unknown,
    tx?: Prisma.TransactionClient,
  ) {
    return (tx ?? this.prisma).auditLog.create({
      data: {
        userId: ctx.userId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        action,
        entityType,
        entityId,
        oldValue: oldValue === undefined ? undefined : (JSON.parse(JSON.stringify(oldValue)) as Prisma.InputJsonValue),
        newValue: newValue === undefined ? undefined : (JSON.parse(JSON.stringify(newValue)) as Prisma.InputJsonValue),
      },
    });
  }
}
