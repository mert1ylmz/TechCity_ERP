import {
  Body,
  Controller,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UnauthorizedException,
} from '@nestjs/common';
import { MarketplaceAccount, MarketplaceChannel } from '@prisma/client';
import * as crypto from 'crypto';
import { Public } from '../../auth/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { CredentialCryptoService } from '../core/credential-crypto.service';
import { NormalizedOrder } from '../interfaces/marketplace.interfaces';
import { MarketplaceLogService } from '../logging/marketplace-log.service';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';

type Json = Record<string, unknown>;

const SYSTEM_CTX = { userId: undefined };

const str = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : undefined);
const amount = (v: unknown) => {
  const n = Number((v as Json | undefined)?.amount ?? v);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Hepsiburada sipariş webhook modeli: HB, mağazaya tanımlanan BaseURL'e
 * (`/api/marketplace/webhooks/hepsiburada/:accountId`) sipariş yaşam döngüsü olaylarını gönderir.
 * Güvenlik Basic Auth iledir; 2xx dışı yanıtlar HB tarafından tekrar denenir, bu yüzden tüm uçlar idempotenttir.
 * Satıcının kendi API çağrılarıyla yaptığı işlemler HB tarafından geri gönderilmez.
 */
@Public()
@Controller('marketplace/webhooks/hepsiburada/:accountId')
export class HepsiburadaWebhookController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CredentialCryptoService,
    private readonly logSvc: MarketplaceLogService,
    private readonly orderSvc: MarketplaceOrderService,
  ) {}

  /** Create Order: kalemler sipariş numarasına göre gruplanıp içe aktarılır. */
  @Post('orders')
  @HttpCode(201)
  async createOrder(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, 'orders', body);
    const items = Array.isArray(body.items) ? (body.items as Json[]) : [];
    const byOrder = new Map<string, Json[]>();
    for (const item of items) {
      const orderNumber = str(item.orderNumber);
      if (!orderNumber) continue;
      byOrder.set(orderNumber, [...(byOrder.get(orderNumber) ?? []), item]);
    }

    const results = [];
    for (const [orderNumber, lines] of byOrder) {
      const first = lines[0];
      const order: NormalizedOrder = {
        externalOrderId: orderNumber,
        externalOrderNumber: orderNumber,
        status: str(first.status) ?? 'Open',
        totalAmount: lines.reduce((sum, l) => sum + (amount(l.totalPrice) ?? 0), 0) || undefined,
        orderedAt: str(first.orderDate) ? new Date(String(first.orderDate)) : undefined,
        cargoDeadlineAt: str(first.dueDate) ? new Date(String(first.dueDate)) : undefined,
        items: lines.map((l) => ({
          externalLineId: str(l.id),
          stockCode: str(l.merchantSku),
          barcode: str(l.sku),
          productName: str(l.name),
          quantity: Number(l.quantity) || 1,
          unitPrice: amount(l.unitPrice),
        })),
        raw: { items: lines },
      };
      results.push(await this.orderSvc.ingestRemoteOrder(account, order, SYSTEM_CTX));
    }
    return { accepted: true, orders: results.length };
  }

  /** Create Packages: HB paket numarası ve kargo firması yer tutucu pakete işlenir. */
  @Post('packages')
  @HttpCode(201)
  async createPackage(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, 'packages', body);
    const packageNumber = str(body.packageNumber);
    const lineItemIds = (Array.isArray(body.items) ? (body.items as Json[]) : [])
      .map((i) => str(i.lineItemId))
      .filter((id): id is string => Boolean(id));
    if (!packageNumber || lineItemIds.length === 0) {
      return { accepted: true, linked: 0 };
    }
    const linked = await this.orderSvc.linkMarketplacePackage(account.id, {
      externalPackageId: packageNumber,
      externalLineIds: lineItemIds,
      carrierCode: str(body.cargoCompany),
      trackingNumber: str(body.barcode),
    });
    return { accepted: true, linked };
  }

  /** Order Cancel: kalem bazında iptal; HB'ye geri bildirilmez. */
  @Put('lineitems/:lineItemId/cancel')
  @HttpCode(204)
  async cancelLine(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('lineItemId') lineItemId: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, `lineitems/${lineItemId}/cancel`, body);
    const item = await this.prisma.marketplaceOrderItem.findFirst({
      where: { externalLineId: lineItemId, order: { accountId: account.id } },
      select: { id: true, orderId: true, quantity: true, cancelledQty: true },
    });
    if (item && item.cancelledQty < item.quantity) {
      await this.orderSvc.cancelOrder(item.orderId, SYSTEM_CTX, item.id, { notifyPlatform: false });
    }
  }

  @Put('packages/:packageNumber/intransit')
  @HttpCode(204)
  async intransit(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('packageNumber') packageNumber: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, `packages/${packageNumber}/intransit`, body);
    await this.orderSvc.applyPackageEvent(account.id, packageNumber, 'IN_TRANSIT', {
      trackingNumber: str(body.trackingInfoCode) ?? str(body.barcode),
      trackingUrl: str(body.trackingInfoUrl),
    });
  }

  @Put('packages/:packageNumber/deliver')
  @HttpCode(204)
  async deliver(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('packageNumber') packageNumber: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, `packages/${packageNumber}/deliver`, body);
    await this.orderSvc.applyPackageEvent(account.id, packageNumber, 'DELIVERED', {});
  }

  @Put('packages/:packageNumber/undeliver')
  @HttpCode(204)
  async undeliver(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('packageNumber') packageNumber: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, `packages/${packageNumber}/undeliver`, body);
    await this.orderSvc.applyPackageEvent(account.id, packageNumber, 'UNDELIVERED', {
      note: str(body.undeliveredReason),
    });
  }

  /** Unpack: paket HB tarafında bozuldu; yeni paket "Create Packages" ile gelir. */
  @Put('packages/:packageNumber/unpack')
  @HttpCode(204)
  async unpack(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('packageNumber') packageNumber: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    const account = await this.authorize(accountId, headers, `packages/${packageNumber}/unpack`, body);
    await this.orderSvc.applyPackageEvent(account.id, packageNumber, 'UNPACKED', {});
  }

  /** Change Shipping Address: yalnızca kayıt altına alınır (ham olay API loglarında). */
  @Put('orders/:orderNumber/shippingaddress')
  @HttpCode(204)
  async changeShippingAddress(
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('orderNumber') orderNumber: string,
    @Headers() headers: Record<string, string>,
    @Body() body: Json,
  ) {
    await this.authorize(accountId, headers, `orders/${orderNumber}/shippingaddress`, body);
  }

  /** Basic Auth doğrulaması + ham olayın API loguna yazılması. */
  private async authorize(
    accountId: string,
    headers: Record<string, string>,
    eventPath: string,
    body: unknown,
  ): Promise<MarketplaceAccount> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account || account.channel !== MarketplaceChannel.HEPSIBURADA) {
      throw new NotFoundException('Webhook hedef Hepsiburada mağazası bulunamadı.');
    }
    if (!account.webhookSecretEncrypted) {
      throw new UnauthorizedException('Bu mağaza için webhook kullanıcı adı/şifresi tanımlı değil.');
    }
    const expected = this.cryptoSvc.decrypt<{ username?: string; password?: string }>(
      account.webhookSecretEncrypted,
    );
    const header = headers.authorization ?? '';
    const provided = header.startsWith('Basic ') ? Buffer.from(header.slice(6), 'base64').toString('utf8') : '';
    const want = `${expected.username ?? ''}:${expected.password ?? ''}`;
    const a = Buffer.from(want);
    const b = Buffer.from(provided);
    if (!expected.username || !expected.password || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Geçersiz webhook kimlik bilgisi.');
    }

    await this.logSvc.record({
      accountId: account.id,
      correlationId: crypto.randomUUID(),
      channel: MarketplaceChannel.HEPSIBURADA,
      method: 'WEBHOOK',
      endpoint: `/marketplace/webhooks/hepsiburada/${account.id}/${eventPath}`,
      httpStatus: 200,
      requestHeaders: headers,
      requestBody: body,
      responseBody: { accepted: true },
      latencyMs: 0,
    });
    return account;
  }
}
