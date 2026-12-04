import {
  Body,
  Controller,
  Headers,
  NotFoundException,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { Public } from '../../auth/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { CredentialCryptoService } from '../core/credential-crypto.service';
import { MarketplaceLogService } from '../logging/marketplace-log.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';
import { MarketplaceReturnService } from '../returns/marketplace-return.service';

@Controller('marketplace/webhooks')
export class MarketplaceWebhookController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CredentialCryptoService,
    private readonly logSvc: MarketplaceLogService,
    @Optional() private readonly orderSvc?: MarketplaceOrderService,
    @Optional() private readonly returnSvc?: MarketplaceReturnService,
  ) {}

  @Public()
  @Post(':channel/:accountId')
  async ingest(
    @Param('channel') rawChannel: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Headers() headers: Record<string, string>,
    @Body() body: unknown,
  ) {
    const channel = rawChannel.toUpperCase() as MarketplaceChannel;
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account || account.channel !== channel) {
      throw new NotFoundException('Webhook hedef mağaza hesabı bulunamadı.');
    }

    if (account.webhookSecretEncrypted) {
      const { secret } = this.cryptoSvc.decrypt<{ secret?: string }>(account.webhookSecretEncrypted);
      if (typeof secret !== 'string' || !secret) {
        // Basic Auth ile çalışan kanallar (Hepsiburada) kendi webhook uçlarını kullanır.
        throw new UnauthorizedException('Bu mağaza için imzalı genel webhook tanımlı değil.');
      }
      const provided =
        headers['x-webhook-secret'] ||
        headers['x-signature'] ||
        headers['x-trendyol-signature'] ||
        '';
      const a = Buffer.from(secret);
      const b = Buffer.from(String(provided));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new UnauthorizedException('Geçersiz webhook imzası.');
      }
    }

    const correlationId = crypto.randomUUID();
    await this.logSvc.record({
      accountId: account.id,
      correlationId,
      channel,
      method: 'WEBHOOK',
      endpoint: `/marketplace/webhooks/${channel}/${accountId}`,
      httpStatus: 202,
      requestHeaders: headers,
      requestBody: body,
      responseBody: { accepted: true },
      latencyMs: 0,
    });

    const payloadObj = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const eventHint = `${payloadObj.eventType ?? ''} ${payloadObj.type ?? ''} ${payloadObj.event ?? ''}`.toUpperCase();
    const isReturnEvent =
      eventHint.includes('RETURN') ||
      eventHint.includes('CLAIM') ||
      Boolean(payloadObj.claimId || payloadObj.externalClaimId);

    if (isReturnEvent && this.returnSvc) {
      void this.returnSvc.syncReturnsFromAccount(account.id, { userId: undefined }).catch(() => {});
    } else if (this.orderSvc) {
      void this.orderSvc.syncOrdersFromAccount(account.id, { userId: undefined }).catch(() => {});
    }

    return { accepted: true, correlationId };
  }
}
