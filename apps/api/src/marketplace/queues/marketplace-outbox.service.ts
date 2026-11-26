import { Injectable, NotFoundException } from '@nestjs/common';
import {
  MarketplaceSyncDirection,
  MarketplaceSyncJob,
  MarketplaceSyncJobStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface EnqueueOutboxInput {
  accountId: string;
  jobType: string;
  direction?: MarketplaceSyncDirection;
  priority?: number;
  idempotencyKey: string;
  payloadSummary?: Prisma.InputJsonValue;
  maxAttempts?: number;
}

export interface ListSyncJobsFilter {
  accountId?: string;
  status?: MarketplaceSyncJobStatus;
  limit?: number;
}

@Injectable()
export class MarketplaceOutboxService {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue(input: EnqueueOutboxInput): Promise<{ job: MarketplaceSyncJob; deduplicated: boolean }> {
    const existing = await this.prisma.marketplaceSyncJob.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      return { job: existing, deduplicated: true };
    }

    const job = await this.prisma.marketplaceSyncJob.create({
      data: {
        accountId: input.accountId,
        jobType: input.jobType,
        direction: input.direction ?? MarketplaceSyncDirection.OUTBOUND,
        priority: input.priority ?? 5,
        idempotencyKey: input.idempotencyKey,
        status: MarketplaceSyncJobStatus.QUEUED,
        payloadSummary: input.payloadSummary ?? Prisma.JsonNull,
        maxAttempts: input.maxAttempts ?? 5,
        nextAttemptAt: new Date(),
      },
    });
    return { job, deduplicated: false };
  }

  async markSubmitted(jobId: string, externalBatchId?: string): Promise<MarketplaceSyncJob> {
    return this.prisma.marketplaceSyncJob.update({
      where: { id: jobId },
      data: {
        status: MarketplaceSyncJobStatus.SUBMITTED,
        externalBatchId: externalBatchId ?? undefined,
      },
    });
  }

  async markCompleted(
    jobId: string,
    resultSummary?: Prisma.InputJsonValue,
    partial = false,
  ): Promise<MarketplaceSyncJob> {
    return this.prisma.marketplaceSyncJob.update({
      where: { id: jobId },
      data: {
        status: partial ? MarketplaceSyncJobStatus.PARTIAL : MarketplaceSyncJobStatus.COMPLETED,
        resultSummary: resultSummary ?? Prisma.JsonNull,
        errorSummary: null,
        nextAttemptAt: null,
      },
    });
  }

  /**
   * Geçici hatalarda exponential backoff + jitter uygular; maxAttempts dolunca DLQ'ya alır.
   * 4xx şema/doğrulama hatalarında nonRetryable=true ile anında FAILED durumuna çeker.
   */
  async recordFailure(
    jobId: string,
    errorSummary: string,
    options?: { nonRetryable?: boolean; baseDelayMs?: number },
  ): Promise<MarketplaceSyncJob> {
    const current = await this.prisma.marketplaceSyncJob.findUnique({ where: { id: jobId } });
    if (!current) {
      throw new NotFoundException(`Senkron işi bulunamadı: ${jobId}`);
    }

    const nextRetryCount = current.retryCount + 1;
    if (options?.nonRetryable) {
      return this.prisma.marketplaceSyncJob.update({
        where: { id: jobId },
        data: {
          status: MarketplaceSyncJobStatus.FAILED,
          retryCount: nextRetryCount,
          errorSummary,
          nextAttemptAt: null,
        },
      });
    }

    if (nextRetryCount >= current.maxAttempts) {
      return this.prisma.marketplaceSyncJob.update({
        where: { id: jobId },
        data: {
          status: MarketplaceSyncJobStatus.DLQ,
          retryCount: nextRetryCount,
          errorSummary,
          nextAttemptAt: null,
        },
      });
    }

    const baseDelay = options?.baseDelayMs ?? 15_000;
    const backoff = baseDelay * Math.pow(2, nextRetryCount - 1);
    const jitter = Math.floor(Math.random() * 3_000);
    const nextAttemptAt = new Date(Date.now() + backoff + jitter);

    return this.prisma.marketplaceSyncJob.update({
      where: { id: jobId },
      data: {
        status: MarketplaceSyncJobStatus.QUEUED,
        retryCount: nextRetryCount,
        errorSummary,
        nextAttemptAt,
      },
    });
  }

  async replayJob(jobId: string): Promise<MarketplaceSyncJob> {
    const existing = await this.prisma.marketplaceSyncJob.findUnique({ where: { id: jobId } });
    if (!existing) {
      throw new NotFoundException(`Senkron işi bulunamadı: ${jobId}`);
    }
    return this.prisma.marketplaceSyncJob.update({
      where: { id: jobId },
      data: {
        status: MarketplaceSyncJobStatus.QUEUED,
        retryCount: 0,
        errorSummary: null,
        nextAttemptAt: new Date(),
      },
    });
  }

  async listJobs(filter: ListSyncJobsFilter) {
    const take = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return this.prisma.marketplaceSyncJob.findMany({
      where: {
        accountId: filter.accountId,
        status: filter.status,
      },
      orderBy: [{ status: 'asc' }, { priority: 'asc' }, { createdAt: 'desc' }],
      take,
      include: {
        account: { select: { id: true, storeName: true, channel: true } },
      },
    });
  }
}
