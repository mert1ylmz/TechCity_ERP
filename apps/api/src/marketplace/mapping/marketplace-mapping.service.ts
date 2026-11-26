import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MarketplaceChannel, Prisma } from '@prisma/client';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AdapterRegistryService } from '../core/adapter-registry.service';
import { ExternalCategoryNode } from '../interfaces/marketplace.interfaces';
import {
  UpsertAttributeMappingItemDto,
  UpsertBrandMappingDto,
  UpsertCategoryMappingDto,
} from '../dto';

export interface FlattenedExternalCategory {
  externalCategoryId: string;
  name: string;
  path: string;
  isLeaf: boolean;
}

@Injectable()
export class MarketplaceMappingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: AdapterRegistryService,
    private readonly audit: AuditService,
  ) {}

  async fetchExternalCategories(
    accountId: string,
    search?: string,
  ): Promise<FlattenedExternalCategory[]> {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }

    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.getCategories) {
      throw new BadRequestException(`${account.channel} adapter'ı kategori ağacını desteklemiyor.`);
    }

    const tree = await adapter.getCategories(account.id);
    const flat: FlattenedExternalCategory[] = [];

    const walk = (nodes: ExternalCategoryNode[], prefix: string) => {
      for (const node of nodes) {
        const path = prefix ? `${prefix} > ${node.name}` : node.name;
        const hasChildren = Boolean(node.children && node.children.length > 0);
        flat.push({
          externalCategoryId: node.externalCategoryId,
          name: node.name,
          path,
          isLeaf: !hasChildren,
        });
        if (hasChildren && node.children) {
          walk(node.children, path);
        }
      }
    };

    walk(tree, '');

    const q = (search ?? '').trim().toLowerCase();
    const filtered = q
      ? flat.filter(
          (c) =>
            c.path.toLowerCase().includes(q) ||
            c.externalCategoryId.toLowerCase().includes(q),
        )
      : flat;

    return filtered.slice(0, 200);
  }

  async fetchExternalCategoryAttributes(accountId: string, externalCategoryId: string) {
    const account = await this.prisma.marketplaceAccount.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new NotFoundException(`Pazaryeri hesabı bulunamadı: ${accountId}`);
    }
    const adapter = this.registry.getAdapter(account.channel);
    if (!adapter.getCategoryAttributes) {
      throw new BadRequestException(`${account.channel} adapter'ı kategori özelliklerini desteklemiyor.`);
    }
    return adapter.getCategoryAttributes(account.id, externalCategoryId);
  }

  listCategoryMappings(channel?: MarketplaceChannel) {
    return this.prisma.marketplaceCategoryMapping.findMany({
      where: channel ? { channel } : undefined,
      orderBy: [{ channel: 'asc' }, { externalCategoryPath: 'asc' }],
      include: {
        category: { select: { id: true, name: true, parentId: true } },
        attributeMappings: { orderBy: [{ isRequired: 'desc' }, { externalAttributeName: 'asc' }] },
      },
    });
  }

  async upsertCategoryMapping(dto: UpsertCategoryMappingDto, auditCtx: AuditContext) {
    const category = await this.prisma.category.findUnique({ where: { id: dto.categoryId } });
    if (!category) {
      throw new NotFoundException(`ERP kategorisi bulunamadı: ${dto.categoryId}`);
    }

    const saved = await this.prisma.marketplaceCategoryMapping.upsert({
      where: {
        channel_categoryId: {
          channel: dto.channel,
          categoryId: dto.categoryId,
        },
      },
      update: {
        externalCategoryId: dto.externalCategoryId.trim(),
        externalCategoryPath: dto.externalCategoryPath.trim(),
        shipmentTemplate: dto.shipmentTemplate?.trim() || null,
        preparingDay: dto.preparingDay ?? 3,
      },
      create: {
        channel: dto.channel,
        categoryId: dto.categoryId,
        externalCategoryId: dto.externalCategoryId.trim(),
        externalCategoryPath: dto.externalCategoryPath.trim(),
        shipmentTemplate: dto.shipmentTemplate?.trim() || null,
        preparingDay: dto.preparingDay ?? 3,
      },
      include: {
        category: { select: { id: true, name: true } },
        attributeMappings: true,
      },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_CATEGORY_MAP', 'MarketplaceCategoryMapping', saved.id, undefined, {
      channel: saved.channel,
      categoryId: saved.categoryId,
      externalCategoryId: saved.externalCategoryId,
    });

    return saved;
  }

  async upsertAttributeMappings(
    categoryMappingId: string,
    items: UpsertAttributeMappingItemDto[],
    auditCtx: AuditContext,
  ) {
    const mapping = await this.prisma.marketplaceCategoryMapping.findUnique({
      where: { id: categoryMappingId },
    });
    if (!mapping) {
      throw new NotFoundException(`Kategori eşleştirmesi bulunamadı: ${categoryMappingId}`);
    }

    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.marketplaceAttributeMapping.deleteMany({ where: { categoryMappingId } });
      if (items.length > 0) {
        await tx.marketplaceAttributeMapping.createMany({
          data: items.map((item) => ({
            categoryMappingId,
            externalAttributeId: item.externalAttributeId.trim(),
            externalAttributeName: item.externalAttributeName.trim(),
            isRequired: Boolean(item.isRequired),
            erpAttributeKey: item.erpAttributeKey?.trim() || null,
            defaultValue: item.defaultValue?.trim() || null,
            valueMapJson:
              item.valueMapJson !== undefined
                ? ((item.valueMapJson as Prisma.InputJsonValue) ?? Prisma.JsonNull)
                : Prisma.JsonNull,
          })),
        });
      }
      return tx.marketplaceAttributeMapping.findMany({
        where: { categoryMappingId },
        orderBy: [{ isRequired: 'desc' }, { externalAttributeName: 'asc' }],
      });
    });

    await this.audit.log(
      auditCtx,
      'MARKETPLACE_ATTRIBUTE_MAP',
      'MarketplaceCategoryMapping',
      categoryMappingId,
      undefined,
      { count: saved.length },
    );

    return saved;
  }

  listBrandMappings(channel?: MarketplaceChannel) {
    return this.prisma.marketplaceBrandMapping.findMany({
      where: channel ? { channel } : undefined,
      orderBy: [{ channel: 'asc' }, { createdAt: 'desc' }],
      include: {
        brand: { select: { id: true, name: true } },
      },
    });
  }

  async upsertBrandMapping(dto: UpsertBrandMappingDto, auditCtx: AuditContext) {
    const brand = await this.prisma.brand.findUnique({ where: { id: dto.brandId } });
    if (!brand) {
      throw new NotFoundException(`Marka bulunamadı: ${dto.brandId}`);
    }

    const saved = await this.prisma.marketplaceBrandMapping.upsert({
      where: { channel_brandId: { channel: dto.channel, brandId: dto.brandId } },
      update: {
        externalBrandId: dto.externalBrandId.trim(),
        externalBrandName: dto.externalBrandName?.trim() || null,
      },
      create: {
        channel: dto.channel,
        brandId: dto.brandId,
        externalBrandId: dto.externalBrandId.trim(),
        externalBrandName: dto.externalBrandName?.trim() || null,
      },
      include: { brand: { select: { id: true, name: true } } },
    });

    await this.audit.log(auditCtx, 'MARKETPLACE_BRAND_MAP', 'MarketplaceBrandMapping', saved.id, undefined, {
      channel: saved.channel,
      brandId: saved.brandId,
      externalBrandId: saved.externalBrandId,
    });

    return saved;
  }
}
