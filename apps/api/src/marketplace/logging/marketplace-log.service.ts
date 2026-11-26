import { Injectable } from '@nestjs/common';
import { MarketplaceChannel, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { maskSensitiveData } from '../core/log-masker';

export interface RecordApiLogInput {
  accountId?: string;
  syncJobId?: string;
  correlationId: string;
  channel: MarketplaceChannel;
  method: string;
  endpoint: string;
  httpStatus?: number;
  requestHeaders?: Record<string, unknown>;
  requestBody?: unknown;
  responseBody?: unknown;
  latencyMs: number;
  errorCategory?: string;
}

export interface ListApiLogsFilter {
  channel?: MarketplaceChannel;
  accountId?: string;
  httpStatus?: number;
  errorCategory?: string;
  limit?: number;
}

@Injectable()
export class MarketplaceLogService {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: RecordApiLogInput): Promise<void> {
    const requestPayload = maskSensitiveData({
      headers: input.requestHeaders ?? {},
      body: input.requestBody ?? null,
    }) as Prisma.InputJsonValue;

    const responsePayload =
      input.responseBody !== undefined
        ? (maskSensitiveData(input.responseBody) as Prisma.InputJsonValue)
        : undefined;

    await this.prisma.marketplaceApiLog.create({
      data: {
        accountId: input.accountId ?? null,
        syncJobId: input.syncJobId ?? null,
        correlationId: input.correlationId,
        channel: input.channel,
        method: input.method,
        endpoint: input.endpoint,
        httpStatus: input.httpStatus ?? null,
        requestMaskedJson: requestPayload,
        responseMaskedJson: responsePayload ?? Prisma.JsonNull,
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        errorCategory: input.errorCategory ?? null,
      },
    });
  }

  async list(filter: ListApiLogsFilter) {
    const take = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const rows = await this.prisma.marketplaceApiLog.findMany({
      where: {
        channel: filter.channel,
        accountId: filter.accountId,
        httpStatus: filter.httpStatus,
        errorCategory: filter.errorCategory,
      },
      orderBy: { createdAt: 'desc' },
      take,
      include: {
        account: { select: { id: true, storeName: true, channel: true } },
      },
    });

    return rows.map((row) => ({
      ...row,
      id: row.id.toString(),
    }));
  }
}
