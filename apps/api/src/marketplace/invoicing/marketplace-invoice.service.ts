import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  MarketplaceInvoiceStatus,
  MarketplaceInvoiceType,
  MarketplaceOrderStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { CreateMarketplaceInvoiceDto } from '../dto';
import { MarketplaceOrderService } from '../orders/marketplace-order.service';

@Injectable()
export class MarketplaceInvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly audit: AuditService,
    private readonly orderSvc: MarketplaceOrderService,
  ) {}

  listInvoices(status?: MarketplaceInvoiceStatus) {
    return this.prisma.marketplaceInvoice.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
      include: {
        order: {
          select: {
            id: true,
            externalOrderId: true,
            externalOrderNumber: true,
            totalAmount: true,
            account: { select: { id: true, channel: true, storeName: true } },
          },
        },
      },
    });
  }

  /** "Fatura Bekleyen Sevkiyatlar": PACKED/SHIPPED olmuş ancak SENT durumunda faturası olmayan siparişler */
  listShipmentsPendingInvoice() {
    return this.prisma.marketplaceOrder.findMany({
      where: {
        status: { in: [MarketplaceOrderStatus.PACKED, MarketplaceOrderStatus.SHIPPED] },
        invoices: { none: { status: MarketplaceInvoiceStatus.SENT } },
      },
      orderBy: [{ updatedAt: 'desc' }],
      take: 100,
      include: {
        account: { select: { id: true, channel: true, storeName: true } },
        packages: { select: { id: true, externalPackageId: true, status: true, trackingNumber: true } },
        invoices: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
  }

  async createInvoice(dto: CreateMarketplaceInvoiceDto, auditCtx: AuditContext) {
    const order = await this.prisma.marketplaceOrder.findUnique({
      where: { id: dto.orderId },
      include: { account: true, packages: true },
    });
    if (!order) {
      throw new NotFoundException(`Sipariş bulunamadı: ${dto.orderId}`);
    }

    const invoice = await this.prisma.marketplaceInvoice.create({
      data: {
        orderId: order.id,
        packageId: dto.packageId?.trim() || order.packages[0]?.id || null,
        invoiceType: dto.invoiceType ?? MarketplaceInvoiceType.E_ARSIV,
        invoiceNumber: dto.invoiceNumber.trim(),
        ettn: dto.ettn?.trim() || null,
        publicUrl: dto.publicUrl?.trim() || null,
        status: MarketplaceInvoiceStatus.ISSUED,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_INVOICE_CREATE', 'MarketplaceInvoice', invoice.id, undefined, {
      orderId: order.id,
      invoiceNumber: invoice.invoiceNumber,
      invoiceType: invoice.invoiceType,
    });

    if (dto.sendImmediately) {
      return this.sendInvoiceToMarketplace(invoice.id, auditCtx);
    }
    return invoice;
  }

  async sendInvoiceToMarketplace(invoiceId: string, auditCtx: AuditContext) {
    const invoice = await this.prisma.marketplaceInvoice.findUnique({
      where: { id: invoiceId },
      include: {
        order: {
          include: { account: true, packages: true },
        },
      },
    });
    if (!invoice) {
      throw new NotFoundException(`Fatura kaydı bulunamadı: ${invoiceId}`);
    }
    if (!invoice.publicUrl) {
      throw new BadRequestException('Pazaryerine göndermek için kalıcı HTTPS fatura linki (publicUrl) gereklidir.');
    }

    const adapter = this.registry.getAdapter(invoice.order.account.channel);
    if (!adapter.sendInvoiceLink) {
      throw new BadRequestException(
        `${invoice.order.account.channel} adapter'ı fatura linki gönderimini desteklemiyor.`,
      );
    }

    const targetPkg = invoice.packageId
      ? invoice.order.packages.find((p) => p.id === invoice.packageId)
      : invoice.order.packages[0];

    try {
      await adapter.sendInvoiceLink(invoice.order.accountId, {
        externalOrderId: invoice.order.externalOrderId,
        externalPackageId: targetPkg?.externalPackageId,
        invoiceNumber: invoice.invoiceNumber,
        invoiceUrl: invoice.publicUrl,
        invoiceDate: invoice.createdAt,
      });

      const updated = await this.prisma.marketplaceInvoice.update({
        where: { id: invoice.id },
        data: {
          status: MarketplaceInvoiceStatus.SENT,
          sentToMarketplaceAt: new Date(),
          lastError: null,
        },
      });

      // Fatura linki iletildikten sonra paket "Invoiced" (fatura kesildi) olarak bildirilir.
      // Bu bildirim başarısız olsa da fatura gönderimi başarılı sayılır; sonuç yanıtta ve denetim kaydında döner.
      const packageStatus = await this.orderSvc
        .pushPackageStatus(invoice.orderId, 'INVOICED', auditCtx, invoice.invoiceNumber)
        .catch((err: unknown) => ({
          pushed: false,
          message: err instanceof Error ? err.message : 'Invoiced bildirimi yapılamadı',
        }));

      await this.audit.log(auditCtx, 'MARKETPLACE_INVOICE_SENT', 'MarketplaceInvoice', invoice.id, undefined, {
        channel: invoice.order.account.channel,
        packageStatusPushed: packageStatus.pushed,
        packageStatusMessage: packageStatus.message,
      });

      return { ...updated, packageStatus };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fatura linki gönderim hatası';
      await this.prisma.marketplaceInvoice.update({
        where: { id: invoice.id },
        data: {
          status: MarketplaceInvoiceStatus.FAILED,
          lastError: msg,
        },
      });
      throw err;
    }
  }
}
