import { MarketplaceSyncJobStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MarketplaceOutboxService } from './marketplace-outbox.service';

describe('MarketplaceOutboxService', () => {
  let prisma: { marketplaceSyncJob: Record<string, jest.Mock> };
  let service: MarketplaceOutboxService;

  beforeEach(() => {
    prisma = {
      marketplaceSyncJob: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
      },
    };
    service = new MarketplaceOutboxService(prisma as unknown as PrismaService);
  });

  it('deduplicates jobs by idempotencyKey', async () => {
    const existing = { id: 'job-1', idempotencyKey: 'key-1', status: MarketplaceSyncJobStatus.QUEUED };
    prisma.marketplaceSyncJob.findUnique.mockResolvedValue(existing);

    const res = await service.enqueue({
      accountId: 'acc-1',
      jobType: 'N11_STOCK_UPDATE',
      idempotencyKey: 'key-1',
    });

    expect(res.deduplicated).toBe(true);
    expect(res.job).toEqual(existing);
    expect(prisma.marketplaceSyncJob.create).not.toHaveBeenCalled();
  });

  it('moves job to DLQ when retryCount reaches maxAttempts', async () => {
    prisma.marketplaceSyncJob.findUnique.mockResolvedValue({
      id: 'job-1',
      retryCount: 4,
      maxAttempts: 5,
    });
    prisma.marketplaceSyncJob.update.mockResolvedValue({
      id: 'job-1',
      status: MarketplaceSyncJobStatus.DLQ,
      retryCount: 5,
    });

    const res = await service.recordFailure('job-1', 'HTTP 503');
    expect(prisma.marketplaceSyncJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'job-1' },
        data: expect.objectContaining({
          status: MarketplaceSyncJobStatus.DLQ,
          retryCount: 5,
          nextAttemptAt: null,
        }),
      }),
    );
    expect(res.status).toBe(MarketplaceSyncJobStatus.DLQ);
  });

  it('resets job to QUEUED on replay', async () => {
    prisma.marketplaceSyncJob.findUnique.mockResolvedValue({ id: 'job-1', status: MarketplaceSyncJobStatus.DLQ });
    prisma.marketplaceSyncJob.update.mockResolvedValue({
      id: 'job-1',
      status: MarketplaceSyncJobStatus.QUEUED,
      retryCount: 0,
    });

    const res = await service.replayJob('job-1');
    expect(res.status).toBe(MarketplaceSyncJobStatus.QUEUED);
    expect(res.retryCount).toBe(0);
  });
});
