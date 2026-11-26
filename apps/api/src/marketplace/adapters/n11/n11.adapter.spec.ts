import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { N11Adapter } from './n11.adapter';

describe('N11Adapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: {
    enqueue: jest.Mock;
    markSubmitted: jest.Mock;
    recordFailure: jest.Mock;
  };
  let adapter: N11Adapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({ appKey: 'my-n11-key', appSecret: 'my-n11-secret' });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-n11',
          channel: MarketplaceChannel.N11,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };

    adapter = new N11Adapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection with appKey & appSecret headers (no Authorization header)', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ totalElements: 3, content: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-n11');
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.n11.com/rest/delivery/v1/shipmentPackages?page=0&size=1',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          appKey: 'my-n11-key',
          appSecret: 'my-n11-secret',
        }),
      }),
    );
    expect(logSvc.record).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: MarketplaceChannel.N11,
        httpStatus: 200,
      }),
    );
  });

  it('rejects price batch when listPrice is lower than salePrice', async () => {
    await expect(
      adapter.pushPriceBatch(
        'acc-n11',
        [{ externalSku: 'SKU-1', barcode: '123', salePrice: 200, listPrice: 150, currency: 'TRY' }],
        'idem-1',
      ),
    ).rejects.toThrow(/listPrice/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('submits stock batch and records taskId in outbox', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 987654 }),
    } as Response);

    const res = await adapter.pushStockBatch(
      'acc-n11',
      [{ externalSku: 'SKU-1', barcode: '123', quantity: 7 }],
      'idem-stock-1',
    );

    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('987654');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-1', '987654');
  });
});
