import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { HepsiburadaAdapter } from './hepsiburada.adapter';

describe('HepsiburadaAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markSubmitted: jest.Mock; recordFailure: jest.Mock };
  let adapter: HepsiburadaAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      merchantId: 'hb-merch-1',
      serviceKey: 'hb-secret-1',
      userAgent: 'usersdot_dev',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-hb',
          channel: MarketplaceChannel.HEPSIBURADA,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-hb-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new HepsiburadaAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection against MPOP with Basic Auth and User-Agent', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ totalElements: 18, data: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-hb');
    expect(res.ok).toBe(true);
    expect(res.message).toContain('18');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://mpop.hepsiburada.com/product/api/products/all-products-of-merchant/hb-merch-1?page=0&size=1',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('hb-merch-1:hb-secret-1').toString('base64')}`,
          'User-Agent': 'usersdot_dev',
        }),
      }),
    );
  });

  it('pushes stock batch to Hepsiburada listing inventory-uploads', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 'hb-up-55' }),
    } as Response);

    const res = await adapter.pushStockBatch(
      'acc-hb',
      [{ externalSku: 'HB-SKU-1', barcode: '8690002', quantity: 9 }],
      'idem-hb-1',
    );
    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('hb-up-55');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-hb-1', 'hb-up-55');
  });

  it('parses Turkish comma-decimal prices and baseAttributes stock from MPOP products', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          totalElements: 1,
          data: [
            {
              merchantSku: 'SKU-HB-1',
              barcode: '8690001',
              hbSku: 'HBCV001',
              productName: 'Örnek Cihaz',
              price: '175999,00',
              status: 'MATCHED',
              baseAttributes: [{ name: 'stock', value: '3' }],
            },
          ],
        }),
    } as Response);

    const res = await adapter.fetchStoreProducts('acc-hb', { page: 0, size: 1 });
    expect(res.products[0]).toEqual(
      expect.objectContaining({
        externalProductId: 'HBCV001',
        salePrice: 175999,
        quantity: 3,
        status: 'MATCHED',
      }),
    );
  });
});
