import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { AmazonAdapter } from './amazon.adapter';

describe('AmazonAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markCompleted: jest.Mock; recordFailure: jest.Mock };
  let adapter: AmazonAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      clientId: 'amzn-cid',
      clientSecret: 'amzn-csec',
      refreshToken: 'Atzr|refresh-xyz',
      marketplaceId: 'A33AVAJ2PDY3EV',
      sellerId: 'SELLER123',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-amz',
          channel: MarketplaceChannel.AMAZON,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-amz-1' }, deduplicated: false }),
      markCompleted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new AmazonAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('returns clear diagnostic message without throwing when SP-API returns 401 Unauthorized', async () => {
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ access_token: 'Atza|live-token', expires_in: 3600 }),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () =>
          JSON.stringify({ errors: [{ code: 'Unauthorized', message: 'Access to requested resource is denied.' }] }),
      } as Response);

    const res = await adapter.validateConnection('acc-amz');
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Unauthorized');
    expect(logSvc.record).toHaveBeenCalledTimes(2);
  });

  it('validates connection when LWA and marketplaceParticipations both succeed', async () => {
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ access_token: 'Atza|live-token', expires_in: 3600 }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ payload: [{ marketplace: { id: 'A33AVAJ2PDY3EV' } }] }),
      } as Response);

    const res = await adapter.validateConnection('acc-amz');
    expect(res.ok).toBe(true);
    expect(res.message).toContain('1');
  });

  it('searches catalog items by EAN barcode', async () => {
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ access_token: 'Atza|live-token', expires_in: 3600 }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            items: [
              {
                asin: 'B0TEST1234',
                summaries: [{ itemName: 'Amazon Test Ürün', brand: 'Sony' }],
                images: [{ images: [{ link: 'https://m.media-amazon.com/test.jpg' }] }],
              },
            ],
          }),
      } as Response);

    const matches = await adapter.searchCatalogByBarcode('acc-amz', '8690001234567');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual({
      externalProductId: 'B0TEST1234',
      barcode: '8690001234567',
      title: 'Amazon Test Ürün',
      brand: 'Sony',
      imageUrl: 'https://m.media-amazon.com/test.jpg',
    });
  });

  describe('Listings Items API', () => {
    const tokenResponse = {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ access_token: 'Atza|live-token', expires_in: 3600 }),
    } as Response;
    const api = (status: number, body: unknown) =>
      ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;
    const apiCall = (index: number) => {
      const [url, init] = fetchSpy.mock.calls[index] as [string, RequestInit];
      return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined };
    };

    it('attaches an offer to an existing ASIN with putListingsItem (LISTING_OFFER_ONLY)', async () => {
      fetchSpy.mockResolvedValueOnce(tokenResponse).mockResolvedValueOnce(api(200, { status: 'ACCEPTED', submissionId: 'sub-1' }));
      const res = await adapter.attachOfferToCatalog(
        'acc-amz',
        {
          externalProductId: 'b0ckbz21gy',
          externalSku: 'SKU 1/A',
          barcode: '8054945010282',
          title: 'Kask',
          salePrice: 25999.456,
          quantity: 3,
        },
        'idem-1',
      );
      expect(res).toEqual(expect.objectContaining({ status: 'SUBMITTED', syncJobId: 'job-amz-1' }));
      const call = apiCall(1);
      expect(call.method).toBe('PUT');
      expect(call.url).toContain('/listings/2021-08-01/items/SELLER123/SKU%201%2FA?');
      expect(call.url).toContain('marketplaceIds=A33AVAJ2PDY3EV');
      expect(call.body.requirements).toBe('LISTING_OFFER_ONLY');
      expect(call.body.attributes.merchant_suggested_asin[0].value).toBe('B0CKBZ21GY');
      expect(call.body.attributes.condition_type[0].value).toBe('new_new');
      expect(call.body.attributes.purchasable_offer[0].our_price[0].schedule[0].value_with_tax).toBe(25999.46);
      expect(call.body.attributes.fulfillment_availability[0]).toEqual({ fulfillment_channel_code: 'DEFAULT', quantity: 3 });
      expect(outbox.markCompleted).toHaveBeenCalled();
    });

    it('requires an ASIN and reports INVALID responses with their error issues', async () => {
      await expect(
        adapter.attachOfferToCatalog(
          'acc-amz',
          { externalProductId: '8054945010282', externalSku: 'S', barcode: 'B', title: 'T', salePrice: 1, quantity: 1 },
          'k',
        ),
      ).rejects.toThrow(/ASIN/);

      fetchSpy
        .mockResolvedValueOnce(tokenResponse)
        .mockResolvedValueOnce(
          api(200, { status: 'INVALID', issues: [{ severity: 'ERROR', code: '8560', message: 'Kategori kısıtlı' }, { severity: 'WARNING', code: 'W1' }] }),
        );
      const res = await adapter.attachOfferToCatalog(
        'acc-amz',
        { externalProductId: 'B0CKBZ21GY', externalSku: 'S', barcode: 'B', title: 'T', salePrice: 10, quantity: 1 },
        'k2',
      );
      expect(res).toEqual(expect.objectContaining({ status: 'FAILED', errorMessage: '8560: Kategori kısıtlı' }));
      expect(outbox.recordFailure).toHaveBeenCalledWith('job-amz-1', '8560: Kategori kısıtlı', { nonRetryable: true });
    });

    it('needs a seller id and patches stock and price per SKU', async () => {
      fetchSpy.mockResolvedValue(api(200, { status: 'ACCEPTED' }));
      fetchSpy.mockResolvedValueOnce(tokenResponse);
      await adapter.pushStockBatch('acc-amz', [{ externalSku: 'S1', barcode: 'B1', quantity: 4 }], 'k');
      const stock = apiCall(1);
      expect(stock.method).toBe('PATCH');
      expect(stock.body.patches[0]).toEqual({
        op: 'replace',
        path: '/attributes/fulfillment_availability',
        value: [{ fulfillment_channel_code: 'DEFAULT', quantity: 4 }],
      });

      await adapter.pushPriceBatch('acc-amz', [{ externalSku: 'S1', barcode: 'B1', salePrice: 99.5, currency: 'TRY' }], 'k2');
      const price = apiCall(2);
      expect(price.body.patches[0].path).toBe('/attributes/purchasable_offer');
      expect(price.body.patches[0].value[0].our_price[0].schedule[0].value_with_tax).toBe(99.5);

      const noSeller = cryptoSvc.encrypt({ clientId: 'a', clientSecret: 'b', refreshToken: 'c' });
      prisma.marketplaceAccount.findUnique.mockResolvedValue({ id: 'acc-amz', credentialsEncrypted: noSeller });
      await expect(adapter.pushStockBatch('acc-amz', [{ externalSku: 'S1', barcode: 'B1', quantity: 1 }], 'k3')).rejects.toThrow(/sellerId/);
    });

    it('maps listing summaries and issues to publish statuses', async () => {
      fetchSpy
        .mockResolvedValueOnce(tokenResponse)
        .mockResolvedValueOnce(api(200, { summaries: [{ status: ['BUYABLE', 'DISCOVERABLE'] }] }))
        .mockResolvedValueOnce(api(200, { summaries: [{ status: ['DISCOVERABLE'] }] }))
        .mockResolvedValueOnce(api(200, { summaries: [], issues: [{ severity: 'ERROR', code: 'X', message: 'Eksik özellik' }] }))
        .mockResolvedValueOnce(api(404, { errors: [{ code: 'NOT_FOUND', message: 'yok' }] }));
      const res = await adapter.getProductStatus('acc-amz', [
        { barcode: 'B1', externalSku: 'S1' },
        { barcode: 'B2', externalSku: 'S2' },
        { barcode: 'B3', externalSku: 'S3' },
        { barcode: 'B4', externalSku: 'S4' },
      ]);
      expect(res.map((r) => r.status)).toEqual(['APPROVED', 'PAUSED', 'REJECTED', 'UNKNOWN']);
      expect(res[2].reason).toBe('X: Eksik özellik');
    });
  });
});
