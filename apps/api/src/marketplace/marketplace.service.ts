import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  MarketplaceChannel,
  MarketplaceOrderStatus,
  MarketplaceReturnDecision,
  MarketplaceSyncJobStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { AdapterRegistryService } from './core/adapter-registry.service';
import { CredentialCryptoService } from './core/credential-crypto.service';
import { assertMarketplaceGradeAuthorization } from './core/grade-policy';
import {
  CreateMarketplaceAccountDto,
  ListMarketplaceJobsQueryDto,
  ListMarketplaceLogsQueryDto,
  ToggleKillSwitchDto,
  UpdateMarketplaceAccountDto,
} from './dto';
import { MarketplaceLogService } from './logging/marketplace-log.service';
import { MarketplaceOutboxService } from './queues/marketplace-outbox.service';

@Injectable()
export class MarketplaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CredentialCryptoService,
    private readonly registry: AdapterRegistryService,
    private readonly outbox: MarketplaceOutboxService,
    private readonly logs: MarketplaceLogService,
    private readonly audit: AuditService,
  ) {}

  listSupportedAdapters() {
    return this.registry.listSupportedChannels();
  }

  async getDashboardSummary() {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      accounts,
      listingsTotal,
      listingsEnabled,
      listingsWithErrors,
      ordersTotal,
      ordersPending,
      ordersShortage,
      ordersShipped,
      ordersCancelled,
      revenueAgg,
      returnsTotal,
      returnsPending,
      returnsApproved,
      returnsRejected,
      jobsQueued,
      jobsSubmitted,
      jobsFailed,
      jobsDlq,
      jobsCompleted24h,
      apiTotal24h,
      apiError24h,
      apiLatencyAgg,
    ] = await Promise.all([
      this.prisma.marketplaceAccount.findMany({
        select: { isActive: true, isKillSwitchOn: true, lastValidationOk: true },
      }),
      this.prisma.marketplaceListing.count(),
      this.prisma.marketplaceListing.count({ where: { isEnabled: true } }),
      this.prisma.marketplaceListing.count({ where: { lastError: { not: null } } }),
      this.prisma.marketplaceOrder.count(),
      this.prisma.marketplaceOrder.count({
        where: {
          status: {
            in: [
              MarketplaceOrderStatus.NEW,
              MarketplaceOrderStatus.RESERVED,
              MarketplaceOrderStatus.PICKING,
              MarketplaceOrderStatus.PACKED,
            ],
          },
        },
      }),
      this.prisma.marketplaceOrder.count({ where: { status: MarketplaceOrderStatus.STOCK_SHORTAGE } }),
      this.prisma.marketplaceOrder.count({ where: { status: MarketplaceOrderStatus.SHIPPED } }),
      this.prisma.marketplaceOrder.count({
        where: { status: { in: [MarketplaceOrderStatus.CANCELLED, MarketplaceOrderStatus.PARTIAL_CANCELLED] } },
      }),
      this.prisma.marketplaceOrder.aggregate({
        where: { status: { notIn: [MarketplaceOrderStatus.CANCELLED] } },
        _sum: { totalAmount: true },
      }),
      this.prisma.marketplaceReturn.count(),
      this.prisma.marketplaceReturn.count({ where: { decision: MarketplaceReturnDecision.PENDING } }),
      this.prisma.marketplaceReturn.count({ where: { decision: MarketplaceReturnDecision.APPROVED } }),
      this.prisma.marketplaceReturn.count({ where: { decision: MarketplaceReturnDecision.REJECTED } }),
      this.prisma.marketplaceSyncJob.count({ where: { status: MarketplaceSyncJobStatus.QUEUED } }),
      this.prisma.marketplaceSyncJob.count({ where: { status: MarketplaceSyncJobStatus.SUBMITTED } }),
      this.prisma.marketplaceSyncJob.count({ where: { status: MarketplaceSyncJobStatus.FAILED } }),
      this.prisma.marketplaceSyncJob.count({ where: { status: MarketplaceSyncJobStatus.DLQ } }),
      this.prisma.marketplaceSyncJob.count({
        where: { status: MarketplaceSyncJobStatus.COMPLETED, updatedAt: { gte: since24h } },
      }),
      this.prisma.marketplaceApiLog.count({ where: { createdAt: { gte: since24h } } }),
      this.prisma.marketplaceApiLog.count({
        where: { createdAt: { gte: since24h }, errorCategory: { not: null } },
      }),
      this.prisma.marketplaceApiLog.aggregate({
        where: { createdAt: { gte: since24h } },
        _avg: { latencyMs: true },
      }),
    ]);

    return {
      accounts: {
        total: accounts.length,
        active: accounts.filter((a) => a.isActive).length,
        validatedOk: accounts.filter((a) => a.lastValidationOk === true).length,
        killSwitchOn: accounts.filter((a) => a.isKillSwitchOn).length,
      },
      listings: {
        total: listingsTotal,
        enabled: listingsEnabled,
        paused: Math.max(0, listingsTotal - listingsEnabled),
        withErrors: listingsWithErrors,
      },
      orders: {
        total: ordersTotal,
        pendingFulfillment: ordersPending,
        stockShortage: ordersShortage,
        shipped: ordersShipped,
        cancelled: ordersCancelled,
        totalRevenueTry: Number(revenueAgg._sum.totalAmount ?? 0),
      },
      returns: {
        total: returnsTotal,
        pendingDecision: returnsPending,
        approved: returnsApproved,
        rejected: returnsRejected,
      },
      jobs: {
        queued: jobsQueued,
        submitted: jobsSubmitted,
        failed: jobsFailed,
        dlq: jobsDlq,
        completed24h: jobsCompleted24h,
      },
      apiHealth24h: {
        totalCalls: apiTotal24h,
        errorCalls: apiError24h,
        avgLatencyMs: Math.round(Number(apiLatencyAgg._avg.latencyMs ?? 0)),
      },
    };
  }

  async listAccounts() {
    const accounts = await this.prisma.marketplaceAccount.findMany({
      orderBy: [{ channel: 'asc' }, { storeName: 'asc' }],
      include: {
        _count: {
          select: { listings: true, syncJobs: true, apiLogs: true },
        },
      },
    });
    return accounts.map(({ credentialsEncrypted: _enc, webhookSecretEncrypted: _wh, ...safe }) => safe);
  }

  async createAccount(dto: CreateMarketplaceAccountDto, auditCtx: AuditContext, user?: AuthUser) {
    assertMarketplaceGradeAuthorization(dto.defaultAllowedGrades, user);
    this.validateCredentialsForChannel(dto.channel, dto.credentials);
    const encrypted = this.cryptoSvc.encrypt(dto.credentials);
    const hint = this.cryptoSvc.buildCredentialHint(dto.credentials);

    const created = await this.prisma.marketplaceAccount.create({
      data: {
        channel: dto.channel,
        storeName: dto.storeName.trim(),
        isActive: dto.isActive ?? true,
        credentialsEncrypted: encrypted,
        credentialsHint: hint,
        defaultSafetyStock: dto.defaultSafetyStock ?? 0,
        defaultAllowedGrades: dto.defaultAllowedGrades ?? ['A', 'B'],
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_ACCOUNT_CREATE', 'MarketplaceAccount', created.id, undefined, {
      channel: created.channel,
      storeName: created.storeName,
      credentialsHint: created.credentialsHint,
    });

    const { credentialsEncrypted: _enc, webhookSecretEncrypted: _wh, ...safe } = created;
    return safe;
  }

  async updateAccount(id: string, dto: UpdateMarketplaceAccountDto, auditCtx: AuditContext, user?: AuthUser) {
    const existing = await this.prisma.marketplaceAccount.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${id}`);
    }
    if (dto.defaultAllowedGrades) {
      const addedD = dto.defaultAllowedGrades.some(
        (g) => ['D', 'D1', 'D2', 'D3', 'D4', 'D5'].includes(g) && !existing.defaultAllowedGrades.includes(g),
      );
      if (addedD || dto.defaultAllowedGrades.some((g) => g.startsWith('E'))) {
        assertMarketplaceGradeAuthorization(dto.defaultAllowedGrades, user);
      }
    }

    let encrypted: string | undefined;
    let hint: string | undefined;
    if (dto.credentials && Object.keys(dto.credentials).length > 0) {
      this.validateCredentialsForChannel(existing.channel, dto.credentials);
      encrypted = this.cryptoSvc.encrypt(dto.credentials);
      hint = this.cryptoSvc.buildCredentialHint(dto.credentials);
    }

    let webhookEncrypted: string | undefined;
    if (dto.webhookUsername !== undefined || dto.webhookPassword !== undefined) {
      if (!dto.webhookUsername?.trim() || !dto.webhookPassword?.trim()) {
        throw new BadRequestException('Webhook kullanıcı adı ve şifresi birlikte girilmelidir.');
      }
      webhookEncrypted = this.cryptoSvc.encrypt({
        username: dto.webhookUsername.trim(),
        password: dto.webhookPassword.trim(),
      });
    }

    const updated = await this.prisma.marketplaceAccount.update({
      where: { id },
      data: {
        storeName: dto.storeName?.trim() ?? undefined,
        isActive: dto.isActive ?? undefined,
        credentialsEncrypted: encrypted ?? undefined,
        credentialsHint: hint ?? undefined,
        webhookSecretEncrypted: webhookEncrypted ?? undefined,
        defaultSafetyStock: dto.defaultSafetyStock ?? undefined,
        defaultAllowedGrades: dto.defaultAllowedGrades ?? undefined,
      },
    });

    await this.audit.log(
      auditCtx,
      'MARKETPLACE_ACCOUNT_UPDATE',
      'MarketplaceAccount',
      id,
      { storeName: existing.storeName, isActive: existing.isActive, credentialsHint: existing.credentialsHint },
      { storeName: updated.storeName, isActive: updated.isActive, credentialsHint: updated.credentialsHint },
    );

    const { credentialsEncrypted: _enc, webhookSecretEncrypted: _wh, ...safe } = updated;
    return safe;
  }

  async validateAccountConnection(id: string, auditCtx: AuditContext) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${id}`);
    }

    const adapter = this.registry.getAdapter(account.channel);
    const result = await adapter.validateConnection(account.id);

    const updated = await this.prisma.marketplaceAccount.update({
      where: { id: account.id },
      data: {
        lastValidatedAt: new Date(),
        lastValidationOk: result.ok,
        lastValidationMessage: result.message ?? null,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_ACCOUNT_VALIDATE', 'MarketplaceAccount', id, undefined, result);

    const { credentialsEncrypted: _enc, webhookSecretEncrypted: _wh, ...safe } = updated;
    return { account: safe, result };
  }

  async toggleKillSwitch(id: string, dto: ToggleKillSwitchDto, auditCtx: AuditContext) {
    const existing = await this.prisma.marketplaceAccount.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${id}`);
    }

    const updated = await this.prisma.marketplaceAccount.update({
      where: { id },
      data: { isKillSwitchOn: dto.enabled },
    });

    await this.audit.log(
      auditCtx,
      'MARKETPLACE_KILL_SWITCH',
      'MarketplaceAccount',
      id,
      { isKillSwitchOn: existing.isKillSwitchOn },
      { isKillSwitchOn: updated.isKillSwitchOn },
    );

    const { credentialsEncrypted: _enc, webhookSecretEncrypted: _wh, ...safe } = updated;
    return safe;
  }

  async previewRemoteProducts(id: string, page = 0, size = 20) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${id}`);
    }
    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchStoreProducts) {
      throw new BadRequestException(`${account.channel} adapter'ı mağaza ürün sorgulamayı desteklemiyor.`);
    }
    return adapter.fetchStoreProducts(account.id, { page, size });
  }

  async previewRemoteOrders(id: string, page = 0, size = 20, status?: string) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${id}`);
    }
    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.fetchOrders) {
      throw new BadRequestException(`${account.channel} adapter'ı sipariş çekmeyi desteklemiyor.`);
    }
    return adapter.fetchOrders(account.id, { page, size, status });
  }

  listJobs(query: ListMarketplaceJobsQueryDto) {
    return this.outbox.listJobs({
      accountId: query.accountId,
      status: query.status as MarketplaceSyncJobStatus | undefined,
      limit: query.limit ? Number(query.limit) : 50,
    });
  }

  async replayJob(jobId: string, auditCtx: AuditContext) {
    const replayed = await this.outbox.replayJob(jobId);
    await this.audit.log(auditCtx, 'MARKETPLACE_JOB_REPLAY', 'MarketplaceSyncJob', jobId, undefined, {
      status: replayed.status,
    });
    return replayed;
  }

  listLogs(query: ListMarketplaceLogsQueryDto) {
    return this.logs.list({
      channel: query.channel,
      accountId: query.accountId,
      httpStatus: query.httpStatus ? Number(query.httpStatus) : undefined,
      errorCategory: query.errorCategory,
      limit: query.limit ? Number(query.limit) : 50,
    });
  }

  async getProfitabilityReport() {
    const accounts = await this.prisma.marketplaceAccount.findMany({
      orderBy: [{ channel: 'asc' }, { storeName: 'asc' }],
      include: {
        orders: {
          select: { status: true, totalAmount: true },
        },
        returns: {
          select: { decision: true },
        },
        listings: {
          where: { isEnabled: true },
          select: { priceRuleJson: true },
        },
      },
    });

    return accounts.map((acc) => {
      const ordersCount = acc.orders.length;
      const shippedCount = acc.orders.filter((o) => o.status === MarketplaceOrderStatus.SHIPPED || o.status === MarketplaceOrderStatus.DELIVERED).length;
      const cancelledCount = acc.orders.filter((o) => o.status === MarketplaceOrderStatus.CANCELLED || o.status === MarketplaceOrderStatus.PARTIAL_CANCELLED).length;
      const returnsCount = acc.returns.length;
      const grossRevenueTry = acc.orders
        .filter((o) => o.status !== MarketplaceOrderStatus.CANCELLED)
        .reduce((sum, o) => sum + (Number(o.totalAmount ?? 0) || 0), 0);

      const commissionRates = acc.listings
        .map((l) => Number((l.priceRuleJson as Record<string, unknown> | null)?.commissionRatePct ?? 0))
        .filter((r) => r > 0);
      const avgCommissionPct =
        commissionRates.length > 0
          ? commissionRates.reduce((a, b) => a + b, 0) / commissionRates.length
          : 15;

      const estimatedCommissionTry = Number(((grossRevenueTry * avgCommissionPct) / 100).toFixed(2));
      const estimatedNetTry = Number((grossRevenueTry - estimatedCommissionTry).toFixed(2));
      const returnRatePct = ordersCount > 0 ? Number(((returnsCount / ordersCount) * 100).toFixed(1)) : 0;

      return {
        accountId: acc.id,
        channel: acc.channel,
        storeName: acc.storeName,
        ordersCount,
        shippedCount,
        cancelledCount,
        returnsCount,
        returnRatePct,
        grossRevenueTry: Number(grossRevenueTry.toFixed(2)),
        avgCommissionPct: Number(avgCommissionPct.toFixed(1)),
        estimatedCommissionTry,
        estimatedNetTry,
      };
    });
  }

  private validateCredentialsForChannel(channel: MarketplaceChannel, credentials: Record<string, string>) {
    if (channel === MarketplaceChannel.N11) {
      if (!credentials.appKey?.trim() || !credentials.appSecret?.trim()) {
        throw new BadRequestException('n11 hesabı için appKey ve appSecret alanları zorunludur.');
      }
    } else if (channel === MarketplaceChannel.TRENDYOL) {
      if (!credentials.supplierId?.trim() || !credentials.apiKey?.trim() || !credentials.apiSecret?.trim()) {
        throw new BadRequestException(
          'Trendyol hesabı için supplierId, apiKey ve apiSecret alanları zorunludur.',
        );
      }
    } else if (channel === MarketplaceChannel.HEPSIBURADA) {
      if (!credentials.merchantId?.trim() || !credentials.serviceKey?.trim()) {
        throw new BadRequestException(
          'Hepsiburada hesabı için merchantId ve serviceKey alanları zorunludur.',
        );
      }
    } else if (channel === MarketplaceChannel.IDEFIX) {
      if (!credentials.vendorId?.trim() || !credentials.apiKey?.trim() || !credentials.apiSecret?.trim()) {
        throw new BadRequestException(
          'idefix hesabı için vendorId, apiKey ve apiSecret alanları zorunludur.',
        );
      }
    } else if (channel === MarketplaceChannel.AMAZON) {
      if (
        !credentials.clientId?.trim() ||
        !credentials.clientSecret?.trim() ||
        !credentials.refreshToken?.trim()
      ) {
        throw new BadRequestException(
          'Amazon SP-API hesabı için clientId, clientSecret ve refreshToken alanları zorunludur.',
        );
      }
    }
  }
}
