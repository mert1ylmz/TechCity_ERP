import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CredentialCryptoService } from '../core/credential-crypto.service';
import { MarketplaceLogService } from '../logging/marketplace-log.service';
import { MarketplaceWebhookController } from './marketplace-webhook.controller';

describe('MarketplaceWebhookController', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let controller: MarketplaceWebhookController;

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const webhookSecretEncrypted = cryptoSvc.encrypt({ secret: 'wh-secret-123' });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-ty',
          channel: MarketplaceChannel.TRENDYOL,
          webhookSecretEncrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    controller = new MarketplaceWebhookController(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
    );
  });

  it('rejects webhook with invalid secret', async () => {
    await expect(
      controller.ingest('trendyol', 'acc-ty', { 'x-webhook-secret': 'wrong' }, { event: 'ORDER' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('accepts webhook with valid secret and logs masked event', async () => {
    const res = await controller.ingest(
      'trendyol',
      'acc-ty',
      { 'x-webhook-secret': 'wh-secret-123' },
      { orderNumber: '12345' },
    );
    expect(res.accepted).toBe(true);
    expect(res.correlationId).toBeTruthy();
    expect(logSvc.record).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'WEBHOOK',
        httpStatus: 202,
      }),
    );
  });
});
