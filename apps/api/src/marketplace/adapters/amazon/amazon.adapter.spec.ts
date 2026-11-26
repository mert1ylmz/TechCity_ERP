import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { AmazonAdapter } from './amazon.adapter';

describe('AmazonAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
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
    adapter = new AmazonAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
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
});
