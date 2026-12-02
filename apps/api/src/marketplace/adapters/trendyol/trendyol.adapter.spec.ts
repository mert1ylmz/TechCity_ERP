import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { TrendyolAdapter } from './trendyol.adapter';

describe('TrendyolAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markSubmitted: jest.Mock; recordFailure: jest.Mock };
  let adapter: TrendyolAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      supplierId: '123456',
      apiKey: 'ty-key',
      apiSecret: 'ty-secret',
      userAgent: 'özel entegratör # comment',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-ty',
          channel: MarketplaceChannel.TRENDYOL,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-ty-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new TrendyolAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection with Basic Auth and ASCII-sanitized User-Agent', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ totalElements: 42, content: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-ty');
    expect(res.ok).toBe(true);
    expect(res.message).toContain('42');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://apigw.trendyol.com/integration/product/sellers/123456/products/approved?page=0&size=1',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('ty-key:ty-secret').toString('base64')}`,
          'User-Agent': '123456 - ozel entegrator',
        }),
      }),
    );
  });

  it('pushes stock batch to Trendyol inventory endpoint', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ batchRequestId: 'ty-batch-99' }),
    } as Response);

    const res = await adapter.pushStockBatch(
      'acc-ty',
      [{ externalSku: 'SKU-1', barcode: '8690001', quantity: 5 }],
      'idem-ty-1',
    );
    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('ty-batch-99');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-ty-1', 'ty-batch-99');
  });
});
