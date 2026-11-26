import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { IdefixAdapter } from './idefix.adapter';

describe('IdefixAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markSubmitted: jest.Mock; recordFailure: jest.Mock };
  let adapter: IdefixAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      vendorId: '4001',
      apiKey: 'idx-key',
      apiSecret: 'idx-secret',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-idx',
          channel: MarketplaceChannel.IDEFIX,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-idx-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new IdefixAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection with X-API-KEY Base64 token', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ products: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-idx');
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://merchantapi.idefix.com/pim/pool/4001/list?page=0&limit=1',
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-API-KEY': Buffer.from('idx-key:idx-secret').toString('base64'),
        }),
      }),
    );
  });

  it('submits Mod A fast-listing offer via attachOfferToCatalog', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ batchRequestId: 'idx-fast-77' }),
    } as Response);

    const res = await adapter.attachOfferToCatalog(
      'acc-idx',
      {
        externalProductId: '10',
        externalSku: 'SKU-IDX-1',
        barcode: '8690001234567',
        salePrice: 1299.9,
        listPrice: 1499.9,
        quantity: 4,
      },
      'idem-idx-1',
    );
    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('idx-fast-77');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-idx-1', 'idx-fast-77');
  });
});
