import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { BarcodeType, Prisma, ProductStatus } from '@prisma/client';
import { BARCODE_TYPE_TR, detectBarcodeType, isValidGs1, normalizeBarcode } from '@techcity/shared';
import * as ExcelJS from 'exceljs';
import { randomUUID } from 'crypto';
import { createReadStream, existsSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { basename, extname, join, resolve } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { AuditContext, AuditService } from '../audit/audit.service';
import { loadCategoryPathMap, invalidateCategoryCache } from './category-path';
import { canonicalizeBrandName, normalizeBrandKey } from './brand-name';
import { EquivalenceService } from './equivalence.service';
import { HepsiburadaService } from './hepsiburada.service';
import { mergeBrandDefaultsIntoProduct } from './brand-defaults';
import { activationProblems, canTransition, checkMarketplaceReadiness } from './product-rules';
import {
  AddBarcodeDto,
  BrandDto,
  ChangeStatusDto,
  CreateProductDto,
  CreateVariantDto,
  ListProductsQueryDto,
  UpdateBarcodeDto,
  UpdateBrandDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './dto';

const productInclude = {
  brand: true,
  category: {
    include: {
      parent: true,
    },
  },
  variants: {
    include: {
      barcodes: true,
      equivalenceGroup: {
        include: {
          channelMappings: true,
          aliases: true,
        },
      },
      batchItems: {
        select: {
          expectedQty: true,
          receivedQty: true,
          shortageQty: true,
          isCancelled: true,
          resolutionStatus: true,
          replacesItemId: true,
          needsProductCard: true,
          batch: { select: { status: true, isPurchased: true } },
        },
      },
    },
    orderBy: { sku: 'asc' as const },
  },
};

export interface SharedBarcodeRef {
  barcodeId: string;
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  codeType: BarcodeType;
}

export interface StockSummary {
  physical: number; // Depoda kabul edilmiş fiziksel adet (satılmamış, hurda değil)
  sellable: number; // Satılabilir rafta olan adet
  expected: number; // Alım partisinden beklenen adet
  total: number;    // Fiziksel + Beklenen
}

function computeStockFromCounts(
  statusCounts: Record<string, number> = {},
  batchItems: {
    expectedQty: number;
    receivedQty: number;
    shortageQty?: number;
    isCancelled?: boolean;
    batch: { status: string; isPurchased?: boolean };
  }[] = [],
): StockSummary {
  // Dış kabul edilip yolda olan (PRE_ACCEPTED) cihazlar henüz Tech City deposunda değildir: "beklenen"e yazılır.
  const inTransit = statusCounts['PRE_ACCEPTED'] || 0;
  const sellable = statusCounts['SELLABLE'] || 0;
  let physical = 0;
  for (const [status, count] of Object.entries(statusCounts)) {
    if (status !== 'SOLD' && status !== 'SCRAP' && status !== 'PRE_ACCEPTED' && status !== 'CANCELLED') {
      physical += count;
    }
  }
  const expected =
    batchItems
      .filter((b) => b.batch.status !== 'CANCELLED' && b.batch.isPurchased !== false && !b.isCancelled)
      .reduce((sum, b) => sum + Math.max(0, b.expectedQty - b.receivedQty - (b.shortageQty ?? 0)), 0) + inTransit;
  return { physical, sellable, expected, total: physical + expected };
}

function computeStock(
  units: { status: string }[] = [],
  batchItems: {
    expectedQty: number;
    receivedQty: number;
    shortageQty?: number;
    isCancelled?: boolean;
    batch: { status: string; isPurchased?: boolean };
  }[] = [],
): StockSummary {
  const counts: Record<string, number> = {};
  for (const u of units) {
    counts[u.status] = (counts[u.status] || 0) + 1;
  }
  return computeStockFromCounts(counts, batchItems);
}

@Injectable()
export class CatalogService {
  private readonly listBadgeCountsCache = new Map<
    string,
    { value: [number, number, number, number, number, number]; expiresAt: number }
  >();

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private hb: HepsiburadaService,
    @Optional() private equivalence?: EquivalenceService,
    @Optional() private moduleRef?: ModuleRef,
  ) {}

  private readonly logger = new Logger(CatalogService.name);

  /**
   * Ürün kartı içeriği (ad, açıklama, görseller) değişince pazaryeri listelemelerini arka planda günceller.
   * Pazaryeri modülü kayıtlı değilse veya hata olursa kart kaydı etkilenmez.
   */
  private notifyMarketplaceContentChanged(
    ctx: AuditContext,
    productId: string,
    changed: { title?: boolean; description?: boolean; images?: boolean },
  ) {
    if (process.env.NODE_ENV === 'test' || !this.moduleRef) return;
    type ChangedContent = { title?: boolean; description?: boolean; images?: boolean };
    let svc:
      | { syncProductContent?: (id: string, ctx: AuditContext, changed?: ChangedContent) => Promise<unknown> }
      | undefined;
    try {
      svc = this.moduleRef.get('MARKETPLACE_CONTENT_SYNC', { strict: false });
    } catch {
      return;
    }
    if (!svc?.syncProductContent) return;
    void svc.syncProductContent(productId, ctx, changed).catch((err: unknown) => {
      this.logger.warn(
        `Pazaryeri içerik güncellemesi başarısız (${productId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  // ── Marka / Kategori ──
  listBrands() {
    return this.prisma.brand.findMany({
      include: { _count: { select: { products: true } } },
      orderBy: { name: 'asc' },
    });
  }
  listCategories() {
    return this.prisma.category.findMany({ orderBy: { name: 'asc' } });
  }

  async createBrand(ctx: AuditContext, dto: BrandDto | string) {
    const payload: BrandDto = typeof dto === 'string' ? { name: dto } : dto;
    const clean = canonicalizeBrandName(payload.name);
    const key = normalizeBrandKey(clean);
    const allBrands = await this.prisma.brand.findMany({ select: { id: true, name: true } });
    const dup = allBrands.find((b) => normalizeBrandKey(b.name) === key);
    if (dup) throw new ConflictException('Bu marka zaten var');
    return this.prisma.$transaction(async (tx) => {
      const b = await tx.brand.create({
        data: {
          name: clean,
          logoUrl: payload.logoUrl?.trim() || null,
          originCountry: payload.originCountry?.trim() || null,
          warrantyMonths: payload.warrantyMonths ?? null,
          serviceInfo: payload.serviceInfo?.trim() || null,
          website: payload.website?.trim() || null,
          description: payload.description?.trim() || null,
          defaultAttributes: (payload.defaultAttributes ?? undefined) as Prisma.InputJsonValue | undefined,
          isActive: payload.isActive ?? true,
        },
        include: { _count: { select: { products: true } } },
      });
      await this.audit.log(ctx, 'CREATE', 'Brand', b.id, undefined, b, tx);
      return b;
    });
  }

  async updateBrand(ctx: AuditContext, id: string, dto: UpdateBrandDto) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.brand.findUnique({ where: { id } });
      if (!old) throw new NotFoundException('Marka bulunamadı');

      const nextName = dto.name !== undefined ? canonicalizeBrandName(dto.name) : undefined;
      if (nextName && normalizeBrandKey(nextName) !== normalizeBrandKey(old.name)) {
        const allBrands = await tx.brand.findMany({ where: { id: { not: id } }, select: { id: true, name: true } });
        const dup = allBrands.find((b) => normalizeBrandKey(b.name) === normalizeBrandKey(nextName));
        if (dup) throw new ConflictException('Bu isimde başka bir marka zaten var');
      }

      const updated = await tx.brand.update({
        where: { id },
        data: {
          ...(nextName !== undefined && { name: nextName }),
          ...(dto.logoUrl !== undefined && { logoUrl: dto.logoUrl.trim() || null }),
          ...(dto.originCountry !== undefined && { originCountry: dto.originCountry.trim() || null }),
          ...(dto.warrantyMonths !== undefined && { warrantyMonths: dto.warrantyMonths }),
          ...(dto.serviceInfo !== undefined && { serviceInfo: dto.serviceInfo.trim() || null }),
          ...(dto.website !== undefined && { website: dto.website.trim() || null }),
          ...(dto.description !== undefined && { description: dto.description.trim() || null }),
          ...(dto.defaultAttributes !== undefined && {
            defaultAttributes: dto.defaultAttributes as Prisma.InputJsonValue,
          }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        },
        include: { _count: { select: { products: true } } },
      });
      await this.audit.log(ctx, 'UPDATE', 'Brand', id, old, updated, tx);
      return updated;
    });
  }

  async applyBrandToExistingProducts(ctx: AuditContext, brandId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException('Marka bulunamadı');

    const products = await this.prisma.product.findMany({
      where: { brandId },
      include: { variants: true },
    });

    let updatedCount = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const p of products) {
        const merged = mergeBrandDefaultsIntoProduct(brand, p.description, undefined);
        if (merged.description && merged.description !== (p.description ?? undefined)) {
          await tx.product.update({
            where: { id: p.id },
            data: { description: merged.description, version: { increment: 1 } },
          });
        }
        for (const v of p.variants) {
          const curAttrs =
            v.attributes && typeof v.attributes === 'object' && !Array.isArray(v.attributes)
              ? (v.attributes as Record<string, string>)
              : {};
          const vMerged = mergeBrandDefaultsIntoProduct(brand, undefined, curAttrs);
          await tx.variant.update({
            where: { id: v.id },
            data: { attributes: vMerged.attributes as Prisma.InputJsonValue },
          });
        }
        updatedCount += 1;
      }
      await this.audit.log(ctx, 'APPLY_BRAND_DEFAULTS', 'Brand', brandId, undefined, { updatedCount }, tx);
    });

    return { updatedProducts: updatedCount };
  }

  async createCategory(ctx: AuditContext, name: string, parentId?: string) {
    const clean = name.trim();
    if (parentId) {
      const parent = await this.prisma.category.findUnique({ where: { id: parentId } });
      if (!parent) throw new BadRequestException('Üst kategori bulunamadı');
    }
    const dup = await this.prisma.category.findFirst({
      where: { parentId: parentId ?? null, name: { equals: clean, mode: 'insensitive' } },
    });
    if (dup) throw new ConflictException('Bu kategori zaten var');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.category.create({ data: { name: clean, parentId: parentId ?? null } });
      await this.audit.log(ctx, 'CREATE', 'Category', c.id, undefined, c, tx);
      invalidateCategoryCache();
      return c;
    });
  }

  async ensureBrand(name: string) {
    const clean = canonicalizeBrandName(name);
    const key = normalizeBrandKey(clean);
    const allBrands = await this.prisma.brand.findMany({ select: { id: true, name: true } });
    const existing = allBrands.find((b) => normalizeBrandKey(b.name) === key);
    if (existing) return existing;
    return this.prisma.brand.create({ data: { name: clean } });
  }

  async ensureCategoryPath(segments: string[]) {
    const clean = segments.map((s) => s.trim()).filter(Boolean);
    if (clean.length === 0) return { id: null };
    let parentId: string | null = null;
    let lastId: string | null = null;
    for (const name of clean) {
      const found: { id: string } | null = await this.prisma.category.findFirst({
        where: { parentId, name: { equals: name, mode: 'insensitive' } },
        select: { id: true },
      });
      if (found) {
        parentId = found.id;
        lastId = found.id;
      } else {
        const created: { id: string } = await this.prisma.category.create({
          data: { name, parentId },
          select: { id: true },
        });
        invalidateCategoryCache();
        parentId = created.id;
        lastId = created.id;
      }
    }
    return { id: lastId };
  }

  /**
   * Hepsiburada kategori ağacını MPOP API'den çeker ve veritabanına hiyerarşik (parentId ile) kaydeder.
   */
  async syncHepsiburadaCategoryTree(ctx: AuditContext) {
    const hbCategories = await this.hb.fetchCategoryTreeFromHepsiburada();
    if (!hbCategories || hbCategories.length === 0) {
      throw new BadRequestException('Hepsiburada kategori listesi boş döndü');
    }

    // 1. Mevcut kategorileri belleğe yükle
    const existingRows = await this.prisma.category.findMany({
      select: { id: true, name: true, parentId: true },
    });
    const mapKey = (parentId: string | null, name: string) =>
      `${parentId || 'ROOT'}::${name.trim().toLowerCase()}`;

    const idMap = new Map<string, string>();
    for (const c of existingRows) {
      idMap.set(mapKey(c.parentId, c.name), c.id);
    }

    // 2. Ağaç derinliğine (level) göre grupla
    const levels: Array<Array<{ id: string; name: string; parentId: string | null }>> = [];
    let newCategoriesCount = 0;

    for (const item of hbCategories) {
      if (!item.paths || !Array.isArray(item.paths) || item.paths.length === 0) continue;
      let parentId: string | null = null;

      for (let depth = 0; depth < item.paths.length; depth++) {
        const segName = item.paths[depth].trim();
        if (!segName) continue;

        const key = mapKey(parentId, segName);
        let existingId = idMap.get(key);

        if (!existingId) {
          existingId = randomUUID();
          idMap.set(key, existingId);
          if (!levels[depth]) levels[depth] = [];
          levels[depth].push({ id: existingId, name: segName, parentId });
          newCategoriesCount++;
        }
        parentId = existingId;
      }
    }

    // 3. Seviye seviye veritabanına ekle (Level 0 -> Level 1 -> Level 2 ...)
    for (let depth = 0; depth < levels.length; depth++) {
      const batch = levels[depth];
      if (!batch || batch.length === 0) continue;

      for (let i = 0; i < batch.length; i += 500) {
        const slice = batch.slice(i, i + 500);
        await this.prisma.category.createMany({
          data: slice,
          skipDuplicates: true,
        });
      }
    }

    invalidateCategoryCache();

    const totalDbCategories = await this.prisma.category.count();
    const rootCount = await this.prisma.category.count({ where: { parentId: null } });

    const summary = {
      totalFromHb: hbCategories.length,
      newCreated: newCategoriesCount,
      totalDbCategories,
      rootCategoriesCount: rootCount,
    };

    await this.audit.log(ctx, 'SYNC_HB_CATEGORIES', 'Category', 'ALL', undefined, summary);

    return {
      success: true,
      message: `Hepsiburada kategori ağacı senkronize edildi. ${hbCategories.length} kategori tarandı, ${newCategoriesCount} yeni kategori eklendi (Toplam ${totalDbCategories} kategori, ${rootCount} ana kategori).`,
      ...summary,
    };
  }

  /**
   * Sistemdeki ürünlere Hepsiburada kategori ağacından uygun kategoriyi atar.
   */
  async assignHepsiburadaCategoriesToProducts(ctx: AuditContext, forceReassign = false) {
    const allCategories = await this.prisma.category.findMany({
      select: { id: true, name: true, parentId: true },
    });
    const pathMap = await loadCategoryPathMap(this.prisma, true);

    // Yaprak (leaf) kategorileri belirle: Başka bir kategorinin parentId'si olmayanlar
    const parentIdSet = new Set(allCategories.map((c) => c.parentId).filter(Boolean));
    const leafCategories = allCategories.filter((c) => !parentIdSet.has(c.id));

    // Hızlı arama için leaf kategorilerin normalleştirilmiş ad haritası
    const leafByName = new Map<string, (typeof allCategories)[0]>();
    for (const leaf of leafCategories) {
      leafByName.set(leaf.name.trim().toLowerCase(), leaf);
    }

    // İşlenecek ürünleri getir
    const products = await this.prisma.product.findMany({
      include: {
        category: { select: { id: true, name: true } },
        brand: { select: { name: true } },
        variants: { select: { sku: true, barcodes: { select: { code: true } } } },
      },
    });

    let assignedCount = 0;
    let alreadyAssignedCount = 0;
    const assignments: Array<{
      productId: string;
      productName: string;
      categoryName: string;
      categoryPath: string;
      matchedBy: string;
    }> = [];

    for (const product of products) {
      const isGenericOrRoot = !product.category?.name ||
        ['genel', 'diğer', 'diger', 'tanımsız', 'elektronik'].includes(product.category.name.trim().toLowerCase()) ||
        !leafByName.has(product.category.name.trim().toLowerCase());

      if (!forceReassign && !isGenericOrRoot) {
        alreadyAssignedCount++;
        continue;
      }

      let targetCatId: string | null = null;
      let matchReason = '';

      // A) Ürünün mevcut kategorisi varsa ve HB ağacındaki yaprak kategoriyle örtüşüyorsa
      if (product.category?.name) {
        const exactLeaf = leafByName.get(product.category.name.trim().toLowerCase());
        if (exactLeaf) {
          targetCatId = exactLeaf.id;
          matchReason = 'Mevcut Kategori Eşleşmesi';
        }
      }

      // B) Ürünün adından / modelinden / markasından yaprak kategori tespiti
      if (!targetCatId) {
        const rawText = `${product.name} ${product.model || ''} ${product.brand?.name || ''}`.toLowerCase();
        // Türkçe çoğul ve iyelik eklerini yumuşat: "cihazları" -> "cihaz", "kulaklıklar" -> "kulaklık"
        const stem = (s: string) =>
          s.toLowerCase().replace(/(\w+)(?:lar|ler|ları|leri)\b/g, '$1').replace(/\s+/g, ' ').trim();
        const stemmedText = stem(rawText);

        let bestScore = 0;
        let bestLeaf: (typeof allCategories)[0] | null = null;

        for (const leaf of leafCategories) {
          const leafRaw = leaf.name.trim().toLowerCase();
          const leafStemmed = stem(leafRaw);
          if (leafRaw.length < 3) continue;

          // 1. Doğrudan veya kök seviyesinde kapsama
          if (rawText.includes(leafRaw) || stemmedText.includes(leafStemmed)) {
            const score = Math.max(leafRaw.length, leafStemmed.length) * 2;
            if (score > bestScore) {
              bestScore = score;
              bestLeaf = leaf;
            }
            continue;
          }

          // 2. Kelime bazlı örtüşme
          const words = leafStemmed.split(/\s+/).filter((w) => w.length >= 3);
          if (words.length > 0) {
            const matchCount = words.filter((w) => stemmedText.includes(w)).length;
            if (matchCount === words.length) {
              const score = words.length * 6;
              if (score > bestScore) {
                bestScore = score;
                bestLeaf = leaf;
              }
            }
          }
        }

        if (bestLeaf && bestScore >= 5) {
          targetCatId = bestLeaf.id;
          matchReason = `Akıllı İsim Eşleşmesi (${bestLeaf.name})`;
        }
      }

      // C) Eğer kategori bulunduysa güncelle
      if (targetCatId && targetCatId !== product.categoryId) {
        await this.prisma.product.update({
          where: { id: product.id },
          data: { categoryId: targetCatId },
        });
        assignedCount++;

        const pPath = pathMap.get(targetCatId) || [];
        const catObj = allCategories.find((c) => c.id === targetCatId);
        assignments.push({
          productId: product.id,
          productName: product.name,
          categoryName: catObj?.name || 'Kategori',
          categoryPath: pPath.join(' › ') || catObj?.name || '',
          matchedBy: matchReason,
        });
      } else if (product.categoryId) {
        alreadyAssignedCount++;
      }
    }

    const result = {
      success: true,
      totalProducts: products.length,
      assignedCount,
      alreadyAssignedCount,
      assignments,
      message: `${assignedCount} ürüne Hepsiburada kategori ağacından kategori atandı.`,
    };

    await this.audit.log(ctx, 'ASSIGN_HB_CATEGORIES', 'Product', 'ALL', undefined, {
      assignedCount,
      alreadyAssignedCount,
      totalProducts: products.length,
    });

    return result;
  }

  /**
   * Kategori ağacını UI gösterimi için hiyerarşik (nested tree) döndürür.
   */
  async getCategoryTree() {
    const rows = await this.prisma.category.findMany({
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        parentId: true,
        _count: { select: { products: true } },
      },
    });

    const nodeMap = new Map<string, any>();
    const roots: any[] = [];

    for (const r of rows) {
      nodeMap.set(r.id, { ...r, children: [] });
    }

    for (const r of rows) {
      const node = nodeMap.get(r.id);
      if (r.parentId && nodeMap.has(r.parentId)) {
        nodeMap.get(r.parentId).children.push(node);
      } else {
        roots.push(node);
      }
    }

    return roots;
  }

  // ── Ürün ──
  async listProducts(q?: ListProductsQueryDto) {
    const search = q?.search?.trim();
    const needsEnrichment = q?.needsEnrichment === 'true' ? true : undefined;
    const intelReviewPending = q?.intelReviewPending === 'true' ? true : undefined;

    // Seçilen kategorinin tüm alt kategorilerini de kapsa (dallanmış filtreleme)
    let categoryIds: string[] | undefined;
    if (q?.categoryId) {
      const allCats = await this.prisma.category.findMany({ select: { id: true, parentId: true } });
      const childrenByParent = new Map<string, string[]>();
      for (const c of allCats) {
        if (!c.parentId) continue;
        const arr = childrenByParent.get(c.parentId) ?? [];
        arr.push(c.id);
        childrenByParent.set(c.parentId, arr);
      }
      const collected = new Set<string>([q.categoryId]);
      const stack = [q.categoryId];
      while (stack.length) {
        const cur = stack.pop()!;
        for (const child of childrenByParent.get(cur) ?? []) {
          if (!collected.has(child)) {
            collected.add(child);
            stack.push(child);
          }
        }
      }
      categoryIds = [...collected];
    }

    const where: Prisma.ProductWhereInput = {
      status: q?.status,
      needsEnrichment,
      intelReviewPending,
      ...(categoryIds && { categoryId: { in: categoryIds } }),
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { model: { contains: search, mode: 'insensitive' } },
          { tags: { has: search } },
          { variants: { some: { sku: { contains: search, mode: 'insensitive' } } } },
          { variants: { some: { sku2: { contains: search, mode: 'insensitive' } } } },
          { variants: { some: { supplierCode: { contains: search, mode: 'insensitive' } } } },
          { variants: { some: { barcodes: { some: { code: { contains: search, mode: 'insensitive' } } } } } },
          { variants: { some: { equivalenceGroup: { altCode: { contains: search, mode: 'insensitive' } } } } },
          { variants: { some: { equivalenceGroup: { aliases: { some: { oldCode: { contains: search, mode: 'insensitive' } } } } } } },
        ],
      }),
    };
    const page = q?.page ?? 1;
    const dir: 'asc' | 'desc' = q?.sortDir === 'asc' ? 'asc' : 'desc';
    const orderByMap: Record<string, Prisma.ProductOrderByWithRelationInput | Prisma.ProductOrderByWithRelationInput[]> = {
      createdAt: { createdAt: dir },
      updatedAt: { updatedAt: dir },
      name: { name: dir },
      brand: { brand: { name: dir } },
      category: { category: { name: dir } },
      status: { status: dir },
      needsEnrichment: [{ needsEnrichment: dir }, { createdAt: 'desc' }],
      intelReviewPending: [{ intelReviewPending: dir }, { createdAt: 'desc' }],
    };
    const orderBy = orderByMap[q?.sortBy ?? ''] ?? { createdAt: 'desc' };

    const cachedBadges = this.listBadgeCountsCache.get('global');
    const nowMs = Date.now();
    const shouldRefreshBadges = !cachedBadges || cachedBadges.expiresAt <= nowMs;

    const [rawItems, total, badgeCounts] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: productInclude,
        orderBy,
        take: 50,
        skip: (page - 1) * 50,
      }),
      this.prisma.product.count({ where }),
      shouldRefreshBadges
        ? Promise.all([
            this.prisma.product.count({ where: { needsEnrichment: true, status: { not: 'ARCHIVED' } } }),
            this.prisma.product.count({ where: { intelReviewPending: true, status: { not: 'ARCHIVED' } } }),
            this.prisma.product.count({ where: { status: 'ACTIVE' } }),
            this.prisma.product.count({ where: { status: 'DRAFT' } }),
            this.prisma.product.count({ where: { status: 'ARCHIVED' } }),
            this.prisma.variant.count(),
          ])
        : Promise.resolve(cachedBadges.value),
    ]);

    if (shouldRefreshBadges) {
      this.listBadgeCountsCache.set('global', { value: badgeCounts, expiresAt: nowMs + 30_000 });
    }
    const [needsEnrichmentCount, intelReviewPendingCount, activeCount, draftCount, archivedCount, totalVariants] =
      badgeCounts;

    const allVariantIds = rawItems.flatMap((p) => p.variants.map((v) => v.id));
    const [categoryPaths, unitCounts, receiptKindCounts] = await Promise.all([
      loadCategoryPathMap(this.prisma),
      allVariantIds.length
        ? this.prisma.unit.groupBy({
            by: ['variantId', 'status'],
            where: { variantId: { in: allVariantIds } },
            _count: { _all: true },
          })
        : [],
      allVariantIds.length
        ? this.prisma.unit.groupBy({
            by: ['variantId', 'receiptKind'],
            where: { variantId: { in: allVariantIds }, status: { not: 'CANCELLED' }, receiptKind: { in: ['EXTRA', 'SUBSTITUTE'] } },
            _count: { _all: true },
          })
        : [],
    ]);

    const receiptKindsByVariant = new Map<string, { extra: number; substitute: number }>();
    for (const row of receiptKindCounts) {
      const cur = receiptKindsByVariant.get(row.variantId) ?? { extra: 0, substitute: 0 };
      if (row.receiptKind === 'EXTRA') cur.extra += row._count._all;
      if (row.receiptKind === 'SUBSTITUTE') cur.substitute += row._count._all;
      receiptKindsByVariant.set(row.variantId, cur);
    }

    const countsByVariant = new Map<string, Record<string, number>>();
    for (const row of unitCounts) {
      let m = countsByVariant.get(row.variantId);
      if (!m) {
        m = {};
        countsByVariant.set(row.variantId, m);
      }
      m[row.status] = row._count._all;
    }

    // Ürünlerin bağlı olduğu Alternatif Kod Grupları için toplam grup stoğu & üye sayısı hesapla
    const activeGroupIds = [
      ...new Set(
        rawItems
          .flatMap((p) => p.variants.map((v) => v.equivalenceGroup))
          .filter((g): g is NonNullable<typeof g> => Boolean(g && g.status === 'ACTIVE'))
          .map((g) => g.id),
      ),
    ];
    const groupSummaryById = new Map<
      string,
      { id: string; altCode: string; canonicalName: string; memberCount: number; totalPhysical: number; totalSellable: number; isOutOfStock: boolean }
    >();
    if (activeGroupIds.length > 0) {
      const groupVariants = await this.prisma.variant.findMany({
        where: { equivalenceGroupId: { in: activeGroupIds } },
        select: { id: true, equivalenceGroupId: true },
      });
      const grpVarIds = groupVariants.map((gv) => gv.id);
      const grpUnitGroups = grpVarIds.length
        ? await this.prisma.unit.groupBy({
            by: ['variantId', 'status'],
            where: { variantId: { in: grpVarIds }, status: { not: 'CANCELLED' } },
            _count: { _all: true },
          })
        : [];
      const grpVarToGroup = new Map(groupVariants.map((gv) => [gv.id, gv.equivalenceGroupId!]));
      const memberCountByGroup = new Map<string, number>();
      for (const gv of groupVariants) {
        if (gv.equivalenceGroupId) {
          memberCountByGroup.set(gv.equivalenceGroupId, (memberCountByGroup.get(gv.equivalenceGroupId) ?? 0) + 1);
        }
      }
      const stockByGroup = new Map<string, { physical: number; sellable: number }>();
      for (const row of grpUnitGroups) {
        const gid = grpVarToGroup.get(row.variantId);
        if (!gid) continue;
        const cur = stockByGroup.get(gid) ?? { physical: 0, sellable: 0 };
        if (row.status === 'SELLABLE') cur.sellable += row._count._all;
        if (row.status !== 'SOLD' && row.status !== 'SCRAP' && row.status !== 'PRE_ACCEPTED') {
          cur.physical += row._count._all;
        }
        stockByGroup.set(gid, cur);
      }
      for (const p of rawItems) {
        for (const v of p.variants) {
          const g = v.equivalenceGroup;
          if (!g || g.status !== 'ACTIVE' || groupSummaryById.has(g.id)) continue;
          const st = stockByGroup.get(g.id) ?? { physical: 0, sellable: 0 };
          groupSummaryById.set(g.id, {
            id: g.id,
            altCode: g.altCode,
            canonicalName: g.canonicalName,
            memberCount: memberCountByGroup.get(g.id) ?? 1,
            totalPhysical: st.physical,
            totalSellable: st.sellable,
            isOutOfStock: st.physical === 0,
          });
        }
      }
    }

    const items = rawItems.map((p) => {
      let physical = 0;
      let sellable = 0;
      let expected = 0;
      let extraCount = 0;
      let substituteCount = 0;
      let shortageCount = 0;
      let needsProductCard = false;

      const variants = p.variants.map((v) => {
        const stock = computeStockFromCounts(countsByVariant.get(v.id), v.batchItems);
        physical += stock.physical;
        sellable += stock.sellable;
        expected += stock.expected;
        const rk = receiptKindsByVariant.get(v.id);
        if (rk) {
          extraCount += rk.extra;
          substituteCount += rk.substitute;
        }
        for (const bi of v.batchItems) {
          shortageCount += bi.shortageQty ?? 0;
          if (bi.replacesItemId && (rk?.substitute ?? 0) === 0) {
            substituteCount += bi.receivedQty ?? 0;
          }
          if (bi.needsProductCard) needsProductCard = true;
        }
        const { batchItems, ...rest } = v;
        return { ...rest, stock };
      });

      const primaryGroup = p.variants.find((v) => v.equivalenceGroup?.status === 'ACTIVE')?.equivalenceGroup;
      const equivalenceGroupSummary = primaryGroup ? groupSummaryById.get(primaryGroup.id) ?? null : null;

      return {
        ...p,
        categoryPath: categoryPaths.get(p.categoryId) ?? [p.category.name],
        variants,
        stock: { physical, sellable, expected, total: physical + expected },
        equivalenceGroupSummary,
        intakeSummary: {
          extraCount,
          substituteCount,
          shortageCount,
          needsProductCard,
        },
      };
    });

    return {
      items,
      total,
      page,
      pageSize: 50,
      needsEnrichmentCount,
      intelReviewPendingCount,
      summary: {
        totalProducts: activeCount + draftCount + archivedCount,
        activeCount,
        draftCount,
        archivedCount,
        totalVariants,
      },
    };
  }

  async getProduct(id: string) {
    const p = await this.prisma.product.findUnique({ where: { id }, include: productInclude });
    if (!p) throw new NotFoundException('Ürün bulunamadı');

    const variantIds = p.variants.map((v) => v.id);
    const codes = [...new Set(p.variants.flatMap((v) => v.barcodes.map((b) => b.code)))];
    const [others, unitCounts] = await Promise.all([
      codes.length
        ? this.prisma.productBarcode.findMany({
            where: { code: { in: codes }, variantId: { notIn: variantIds } },
            include: { variant: { include: { product: { select: { id: true, name: true } } } } },
          })
        : [],
      variantIds.length
        ? this.prisma.unit.groupBy({
            by: ['variantId', 'status'],
            where: { variantId: { in: variantIds } },
            _count: { _all: true },
          })
        : [],
    ]);

    const countsByVariant = new Map<string, Record<string, number>>();
    for (const row of unitCounts) {
      let m = countsByVariant.get(row.variantId);
      if (!m) {
        m = {};
        countsByVariant.set(row.variantId, m);
      }
      m[row.status] = row._count._all;
    }

    const byCode = new Map<string, SharedBarcodeRef[]>();
    for (const o of others) {
      const list = byCode.get(o.code) ?? [];
      list.push({
        barcodeId: o.id,
        variantId: o.variantId,
        sku: o.variant.sku,
        productId: o.variant.product.id,
        productName: o.variant.product.name,
        codeType: o.codeType,
      });
      byCode.set(o.code, list);
    }

    let physical = 0;
    let sellable = 0;
    let expected = 0;

    const variants = p.variants.map((v) => {
      const stock = computeStockFromCounts(countsByVariant.get(v.id), v.batchItems);
      physical += stock.physical;
      sellable += stock.sellable;
      expected += stock.expected;
      const { batchItems, ...rest } = v;
      return {
        ...rest,
        stock,
        barcodes: v.barcodes.map((b) => ({ ...b, sharedWith: byCode.get(b.code) ?? [] })),
      };
    });

    const readiness = checkMarketplaceReadiness({
      name: p.name,
      brandName: p.brand.name,
      categoryName: p.category.name,
      description: p.description,
      tags: p.tags,
      variants: variants.map((v) => ({
        sku: v.sku,
        listPrice: v.listPrice ? Number(v.listPrice) : null,
        salePrice: v.salePrice ? Number(v.salePrice) : null,
        vatRate: v.vatRate,
        barcodes: v.barcodes.map((b) => ({ code: b.code, isPrimary: b.isPrimary, verified: b.verified })),
      })),
    });

    const goodsReceivedCount = await this.prisma.unit.count({
      where: {
        variant: { productId: id },
        OR: [{ goodsReceivedAt: { not: null } }, { status: { notIn: ['PRE_ACCEPTED', 'CANCELLED'] } }],
      },
    });
    const hasGoodsReceivedUnits = goodsReceivedCount > 0;

    // Dış kabul / İç kabul fazlalık, ikame ve eksik (alınamadı) kayıtlarını ürün kartına bağla
    const [specialUnits, specialBatchItems] = variantIds.length
      ? await Promise.all([
          this.prisma.unit.findMany({
            where: {
              variantId: { in: variantIds },
              status: { not: 'CANCELLED' },
              receiptKind: { in: ['EXTRA', 'SUBSTITUTE'] },
            },
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: {
              id: true,
              erpSerial: true,
              barcodeCode: true,
              receiptKind: true,
              extraNote: true,
              status: true,
              purchaseBatchId: true,
              preAcceptTripId: true,
              preAcceptedAt: true,
              goodsReceivedAt: true,
            },
          }),
          this.prisma.purchaseBatchItem.findMany({
            where: {
              variantId: { in: variantIds },
              OR: [
                { shortageQty: { gt: 0 } },
                { replacesItemId: { not: null } },
                { needsProductCard: true },
              ],
            },
            include: {
              batch: { select: { id: true, referenceNo: true } },
              substitutions: {
                orderBy: { createdAt: 'desc' },
                select: {
                  id: true,
                  offeredBarcode: true,
                  offeredName: true,
                  originalPrice: true,
                  offeredPrice: true,
                  priceDiff: true,
                  qty: true,
                  decision: true,
                  note: true,
                },
              },
            },
          }),
        ])
      : [[], []];

    const batchIdsForUnits = [
      ...new Set(specialUnits.map((u) => u.purchaseBatchId).filter((x): x is string => Boolean(x))),
    ];
    const unitBatches = batchIdsForUnits.length
      ? await this.prisma.purchaseBatch.findMany({
          where: { id: { in: batchIdsForUnits } },
          select: { id: true, referenceNo: true },
        })
      : [];
    const batchRefMap = new Map(unitBatches.map((b) => [b.id, b.referenceNo]));

    const extraUnits = specialUnits
      .filter((u) => u.receiptKind === 'EXTRA')
      .map((u) => ({
        ...u,
        erpSerial: u.erpSerial.trim(),
        referenceNo: u.purchaseBatchId ? batchRefMap.get(u.purchaseBatchId) ?? null : null,
      }));
    const substituteUnits = specialUnits
      .filter((u) => u.receiptKind === 'SUBSTITUTE')
      .map((u) => ({
        ...u,
        erpSerial: u.erpSerial.trim(),
        referenceNo: u.purchaseBatchId ? batchRefMap.get(u.purchaseBatchId) ?? null : null,
      }));
    const batchNotes = specialBatchItems.map((bi) => ({
      id: bi.id,
      batchId: bi.batch.id,
      referenceNo: bi.batch.referenceNo,
      expectedQty: bi.expectedQty,
      receivedQty: bi.receivedQty,
      goodsReceivedQty: bi.goodsReceivedQty,
      shortageQty: bi.shortageQty,
      resolutionStatus: bi.resolutionStatus,
      resolutionNote: bi.resolutionNote,
      replacesItemId: bi.replacesItemId,
      needsProductCard: bi.needsProductCard,
      substitutions: bi.substitutions.map((s) => ({
        ...s,
        originalPrice: s.originalPrice ? Number(s.originalPrice) : null,
        offeredPrice: s.offeredPrice ? Number(s.offeredPrice) : null,
        priceDiff: s.priceDiff ? Number(s.priceDiff) : null,
      })),
    }));

    const intakeSummary = {
      extraCount: extraUnits.length,
      substituteCount: substituteUnits.length,
      shortageCount: specialBatchItems.reduce((s, bi) => s + (bi.shortageQty ?? 0), 0),
      needsProductCard: specialBatchItems.some((bi) => bi.needsProductCard),
      extraUnits,
      substituteUnits,
      batchNotes,
    };

    const activeGroup = p.variants.find((v) => v.equivalenceGroup?.status === 'ACTIVE')?.equivalenceGroup ?? null;
    const equivalenceDetail =
      activeGroup && this.equivalence ? await this.equivalence.getGroupDetail(activeGroup.id).catch(() => null) : null;

    const categoryPaths = await loadCategoryPathMap(this.prisma);
    return {
      ...p,
      categoryPath: categoryPaths.get(p.categoryId) ?? [p.category.name],
      variants,
      stock: { physical, sellable, expected, total: physical + expected },
      readiness,
      hasGoodsReceivedUnits,
      canDeleteBeforeGoodsReceipt: !hasGoodsReceivedUnits,
      equivalenceDetail,
      intakeSummary,
    };
  }

  async createProduct(ctx: AuditContext, dto: CreateProductDto) {
    await this.ensureBrandAndCategory(dto.brandId, dto.categoryId);
    const {
      initialSku,
      initialBarcode,
      initialCodeType,
      initialStatus,
      initialVatRate,
      initialAttributes,
      createPurchaseBatch,
      initialQty,
      serialPolicy: _ignoredSerialPolicy,
      ...productData
    } = dto;
    const targetStatus = initialStatus === 'ACTIVE' ? 'ACTIVE' : 'DRAFT';

    return this.prisma.$transaction(async (tx) => {
      const brand = await tx.brand.findUnique({ where: { id: dto.brandId } });
      const brandMerged = mergeBrandDefaultsIntoProduct(brand, productData.description, initialAttributes);

      const p = await tx.product.create({
        data: {
          ...productData,
          description: brandMerged.description ?? productData.description,
          tags: productData.tags ?? [],
          serialPolicy: 'REQUIRED', // Tüm ürünler zorunlu seri takipli olmak zorundadır
          status: targetStatus,
          needsEnrichment: targetStatus === 'ACTIVE' ? false : undefined,
        },
        include: productInclude,
      });

      const needsVariant =
        Boolean(initialBarcode?.trim()) ||
        Boolean(initialSku?.trim()) ||
        Boolean(createPurchaseBatch) ||
        Object.keys(brandMerged.attributes).length > 0;

      if (needsVariant) {
        const cleanCode = initialBarcode ? normalizeBarcode(initialBarcode) : '';
        const baseSku = (initialSku?.trim() || cleanCode || String(Date.now()))
          .toUpperCase()
          .replace(/[^A-Z0-9._-]/g, '-')
          .slice(0, 48);
        let sku = baseSku;
        let n = 1;
        while (await tx.variant.findUnique({ where: { sku } })) {
          n += 1;
          sku = `${baseSku.slice(0, 42)}-${n}`;
        }

        const variant = await tx.variant.create({
          data: {
            productId: p.id,
            sku,
            name: 'Standart',
            status: targetStatus,
            vatRate: initialVatRate ?? 20,
            attributes: brandMerged.attributes as Prisma.InputJsonValue,
          },
        });

        let resolvedCode = cleanCode;
        let resolvedType = initialCodeType;
        if (cleanCode.length >= 3) {
          resolvedType = initialCodeType ?? detectBarcodeType(cleanCode);
          await tx.productBarcode.create({
            data: {
              variantId: variant.id,
              code: cleanCode,
              codeType: resolvedType,
              isPrimary: true,
              verified: false,
            },
          });
        } else {
          resolvedCode = sku;
          resolvedType = 'INTERNAL';
        }

        if (createPurchaseBatch) {
          const qty = initialQty && initialQty >= 1 ? initialQty : 1;
          const refNo = `TEKLI-${Date.now().toString().slice(-6)}`;
          await tx.purchaseBatch.create({
            data: {
              referenceNo: refNo,
              status: 'OPEN',
              createdById: ctx.userId,
              items: {
                create: [
                  {
                    variantId: variant.id,
                    barcodeCode: resolvedCode,
                    codeType: resolvedType ?? 'INTERNAL',
                    expectedQty: qty,
                  },
                ],
              },
            },
          });
        }
      }

      const fresh = await tx.product.findUniqueOrThrow({ where: { id: p.id }, include: productInclude });
      await this.audit.log(ctx, 'CREATE', 'Product', p.id, undefined, fresh, tx);
      return fresh;
    });
  }

  async updateProduct(ctx: AuditContext, id: string, dto: UpdateProductDto) {
    const { version, serialPolicy: _ignoredSerialPolicy, ...changes } = dto;
    await this.ensureBrandAndCategory(changes.brandId, changes.categoryId);

    const updatedProduct = await this.prisma.$transaction(async (tx) => {
      const old = await tx.product.findUnique({ where: { id }, include: productInclude });
      if (!old) throw new NotFoundException('Ürün bulunamadı');
      if (old.status === 'ARCHIVED') throw new BadRequestException('Arşivlenmiş ürün düzenlenemez');

      const enrichmentPatch =
        changes.needsEnrichment === false
          ? {
              needsEnrichment: false,
              enrichmentStatus: old.enrichmentStatus === 'NONE' ? ('NONE' as const) : ('APPLIED' as const),
            }
          : {};

      // Durum değişikliği talep edildiyse yeni değerlerle birlikte kuralları denetle
      if (changes.status && changes.status !== old.status) {
        if (!canTransition(old.status, changes.status)) {
          throw new BadRequestException(`${old.status} durumundan ${changes.status} durumuna geçilemez`);
        }
        if (changes.status === 'ACTIVE') {
          const candidate = {
            ...old,
            name: changes.name ?? old.name,
            brandId: changes.brandId ?? old.brandId,
            categoryId: changes.categoryId ?? old.categoryId,
            needsEnrichment: enrichmentPatch.needsEnrichment ?? old.needsEnrichment,
          };
          const problems = activationProblems(candidate);
          if (problems.length) throw new BadRequestException({ message: 'Ürün aktive edilemez', problems });
        }
      }

      const res = await tx.product.updateMany({
        where: { id, version },
        data: { ...changes, ...enrichmentPatch, version: { increment: 1 } },
      });
      if (res.count === 0) throw new ConflictException('Kayıt başka biri tarafından değiştirildi. Sayfayı yenileyin.');

      if (changes.status && changes.status !== old.status) {
        await tx.variant.updateMany({
          where: { productId: id, status: { not: 'ARCHIVED' } },
          data: { status: changes.status },
        });
      }

      const fresh = await tx.product.findUniqueOrThrow({ where: { id }, include: productInclude });
      await this.audit.log(ctx, 'UPDATE', 'Product', id, old, fresh, tx);
      return fresh;
    });

    if (
      changes.name !== undefined ||
      changes.description !== undefined ||
      changes.imageUrl !== undefined ||
      changes.images !== undefined
    ) {
      this.notifyMarketplaceContentChanged(ctx, id, {
        title: changes.name !== undefined,
        description: changes.description !== undefined,
        images: changes.imageUrl !== undefined || changes.images !== undefined,
      });
    }
    return updatedProduct;
  }

  /** Türkçe Katalog Zekası ile doldurulan ürün kartının kullanıcı tarafından kontrol edilip onaylanmasını kaydeder. */
  async approveIntelReview(ctx: AuditContext, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.product.findUnique({ where: { id } });
      if (!old) throw new NotFoundException('Ürün bulunamadı');

      const reviewer = ctx.userId
        ? await tx.user.findUnique({ where: { id: ctx.userId }, select: { fullName: true } })
        : null;

      const updated = await tx.product.update({
        where: { id },
        data: {
          intelReviewPending: false,
          intelReviewedAt: new Date(),
          intelReviewedById: ctx.userId ?? null,
          intelReviewedByName: reviewer?.fullName ?? null,
          version: { increment: 1 },
        },
        include: productInclude,
      });

      await this.audit.log(ctx, 'APPROVE_INTEL_REVIEW', 'Product', id, old, updated, tx);
      this.listBadgeCountsCache.clear();
      return updated;
    });
  }

  /** Pixa dahili veri kaynağından çekilen ürün kartının kullanıcı tarafından kontrol edilip onaylanmasını kaydeder. */
  async approvePixaReview(ctx: AuditContext, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.product.findUnique({ where: { id } });
      if (!old) throw new NotFoundException('Ürün bulunamadı');

      const reviewer = ctx.userId
        ? await tx.user.findUnique({ where: { id: ctx.userId }, select: { fullName: true } })
        : null;

      const updated = await tx.product.update({
        where: { id },
        data: {
          pixaReviewPending: false,
          pixaReviewedAt: new Date(),
          pixaReviewedById: ctx.userId ?? null,
          pixaReviewedByName: reviewer?.fullName ?? null,
          version: { increment: 1 },
        },
        include: productInclude,
      });

      await this.audit.log(ctx, 'APPROVE_PIXA_REVIEW', 'Product', id, old, updated, tx);
      this.listBadgeCountsCache.clear();
      return updated;
    });
  }

  async changeStatus(ctx: AuditContext, id: string, dto: ChangeStatusDto) {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.findUnique({ where: { id }, include: productInclude });
      if (!p) throw new NotFoundException('Ürün bulunamadı');
      if (!canTransition(p.status, dto.status)) {
        throw new BadRequestException(`${p.status} durumundan ${dto.status} durumuna geçilemez`);
      }
      if (dto.status === 'ACTIVE') {
        const problems = activationProblems(p);
        if (problems.length) throw new BadRequestException({ message: 'Ürün aktive edilemez', problems });
      }
      if (dto.status === 'ARCHIVED') {
        if (!dto.reason?.trim()) throw new BadRequestException('Arşivleme için gerekçe zorunludur');
        const live = await tx.unit.count({
          where: { variant: { productId: id }, status: { notIn: ['SOLD', 'SCRAP'] } },
        });
        if (live > 0) throw new BadRequestException(`Stokta ${live} fiziksel birim var; arşivlenemez`);
      }
      const updated = await tx.product.update({
        where: { id },
        data: {
          status: dto.status,
          archiveReason: dto.status === 'ARCHIVED' ? dto.reason?.trim() || null : null,
          version: { increment: 1 },
        },
      });
      await tx.variant.updateMany({
        where: { productId: id, status: { not: 'ARCHIVED' } },
        data: { status: dto.status },
      });
      await this.audit.log(ctx, 'STATUS_CHANGE', 'Product', id, { status: p.status }, { status: dto.status, reason: dto.reason }, tx);
      return updated;
    });
  }

  // ── Varyant ──
  async addVariant(ctx: AuditContext, productId: string, dto: CreateVariantDto) {
    const sku = dto.sku.trim().toUpperCase();
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.findUnique({ where: { id: productId } });
      if (!p) throw new NotFoundException('Ürün bulunamadı');
      if (p.status === 'ARCHIVED') throw new BadRequestException('Arşivlenmiş ürüne varyant eklenemez');
      if (await tx.variant.findUnique({ where: { sku } })) throw new ConflictException(`SKU zaten kullanımda: ${sku}`);

      // Fiyat kuralı: liste fiyatı girilip satış fiyatı boşsa otomatik aynı yapılır
      const listPrice = dto.listPrice !== undefined && dto.listPrice !== null ? new Prisma.Decimal(dto.listPrice) : null;
      const salePrice =
        dto.salePrice !== undefined && dto.salePrice !== null ? new Prisma.Decimal(dto.salePrice) : listPrice;

      const v = await tx.variant.create({
        data: {
          productId,
          sku,
          sku2: dto.sku2?.trim() || null,
          supplierCode: dto.supplierCode?.trim() || null,
          name: dto.name.trim(),
          listPrice,
          salePrice,
          vatRate: dto.vatRate ?? 20,
          attributes: dto.attributes ?? {},
          status: p.status === 'ACTIVE' ? 'DRAFT' : p.status,
        },
      });
      await this.audit.log(ctx, 'CREATE', 'Variant', v.id, undefined, v, tx);
      return v;
    });
  }

  async updateVariant(ctx: AuditContext, variantId: string, dto: UpdateVariantDto) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.variant.findUnique({ where: { id: variantId }, include: { product: true } });
      if (!old) throw new NotFoundException('Varyant bulunamadı');
      if (old.product.status === 'ARCHIVED') throw new BadRequestException('Arşivlenmiş ürünün varyantı düzenlenemez');

      const data: Prisma.VariantUpdateInput = {};
      if (dto.name !== undefined) data.name = dto.name.trim();
      if (dto.sku !== undefined) {
        const sku = dto.sku.trim().toUpperCase();
        if (sku !== old.sku) {
          const dup = await tx.variant.findUnique({ where: { sku } });
          if (dup) throw new ConflictException(`SKU zaten kullanımda: ${sku}`);
          data.sku = sku;
        }
      }
      if (dto.sku2 !== undefined) data.sku2 = dto.sku2?.trim() || null;
      if (dto.supplierCode !== undefined) data.supplierCode = dto.supplierCode?.trim() || null;
      if (dto.vatRate !== undefined) data.vatRate = dto.vatRate;
      if (dto.attributes !== undefined) data.attributes = dto.attributes;

      // Fiyat otomatik eşitleme kuralı
      if (dto.listPrice !== undefined) {
        const lp = dto.listPrice !== null ? new Prisma.Decimal(dto.listPrice) : null;
        data.listPrice = lp;
        if (dto.salePrice !== undefined) {
          data.salePrice = dto.salePrice !== null ? new Prisma.Decimal(dto.salePrice) : null;
        } else if (lp !== null && (old.salePrice === null || old.salePrice.equals(old.listPrice ?? 0))) {
          data.salePrice = lp;
        }
      } else if (dto.salePrice !== undefined) {
        data.salePrice = dto.salePrice !== null ? new Prisma.Decimal(dto.salePrice) : null;
      }

      const updated = await tx.variant.update({ where: { id: variantId }, data });
      await this.audit.log(ctx, 'UPDATE', 'Variant', variantId, old, updated, tx);
      return updated;
    });
  }

  // ── Barkod / Mağaza Kodu ──
  async addBarcode(ctx: AuditContext, variantId: string, dto: AddBarcodeDto) {
    const code = normalizeBarcode(dto.code);
    if (code.length < 3) throw new BadRequestException('Barkod / kod en az 3 karakter olmalıdır');
    const codeType = (dto.codeType ?? detectBarcodeType(code)) as BarcodeType;

    return this.prisma.$transaction(async (tx) => {
      const variant = await tx.variant.findUnique({ where: { id: variantId }, include: { barcodes: true } });
      if (!variant) throw new NotFoundException('Varyant bulunamadı');

      const sameOnVariant = variant.barcodes.find((b) => b.codeType === codeType && b.code === code);
      if (sameOnVariant) {
        throw new ConflictException(`Bu ${BARCODE_TYPE_TR[codeType]} zaten bu varyanta tanımlı`);
      }

      const sharedRows = await tx.productBarcode.findMany({
        where: { code, variantId: { not: variantId } },
        include: { variant: { include: { product: { select: { id: true, name: true } } } } },
      });
      const sharedWith: SharedBarcodeRef[] = sharedRows.map((o) => ({
        barcodeId: o.id,
        variantId: o.variantId,
        sku: o.variant.sku,
        productId: o.variant.product.id,
        productName: o.variant.product.name,
        codeType: o.codeType,
      }));

      const makePrimary = dto.isPrimary === true || variant.barcodes.length === 0;
      if (makePrimary) await tx.productBarcode.updateMany({ where: { variantId }, data: { isPrimary: false } });
      const b = await tx.productBarcode.create({ data: { variantId, codeType, code, isPrimary: makePrimary, verified: true } });
      await this.audit.log(ctx, 'CREATE', 'ProductBarcode', b.id, undefined, { ...b, sharedCount: sharedWith.length }, tx);

      const warnings: string[] = [];
      if (sharedWith.length > 0) {
        const names = sharedWith.map((s) => `${s.productName} (${s.sku})`).join(', ');
        warnings.push(`Bu barkod/kod başka ürünlerle ortak kullanılıyor: ${names}`);
      }
      if (codeType === 'EAN' && !isValidGs1(code)) {
        warnings.push('EAN kontrol hanesi doğrulamasından geçmedi; lütfen elle kontrol edin');
      }
      return { ...b, sharedWith, warning: warnings.length ? warnings.join(' · ') : undefined };
    });
  }

  /** İnsan onayı: doğrulanmamış barkod aktivasyonda geçerli sayılmaz. */
  async verifyBarcode(ctx: AuditContext, barcodeId: string) {
    return this.prisma.$transaction(async (tx) => {
      const b = await tx.productBarcode.findUnique({ where: { id: barcodeId } });
      if (!b) throw new NotFoundException('Barkod bulunamadı');
      const updated = await tx.productBarcode.update({ where: { id: barcodeId }, data: { verified: true } });
      await this.audit.log(ctx, 'VERIFY', 'ProductBarcode', barcodeId, b, updated, tx);
      return updated;
    });
  }

  async updateBarcode(ctx: AuditContext, barcodeId: string, dto: UpdateBarcodeDto) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.productBarcode.findUnique({
        where: { id: barcodeId },
        include: { variant: { include: { product: true } } },
      });
      if (!old) throw new NotFoundException('Barkod bulunamadı');
      if (old.variant.product.status === 'ARCHIVED') {
        throw new BadRequestException('Arşivlenmiş ürünün barkodu düzenlenemez');
      }

      const nextCode = dto.code !== undefined ? normalizeBarcode(dto.code) : old.code;
      if (nextCode.length < 3) throw new BadRequestException('Barkod / kod en az 3 karakter olmalı');

      const nextType = dto.codeType ?? (dto.code !== undefined ? detectBarcodeType(nextCode) : old.codeType);

      if (nextCode !== old.code || nextType !== old.codeType) {
        const dup = await tx.productBarcode.findUnique({
          where: { variantId_codeType_code: { variantId: old.variantId, codeType: nextType, code: nextCode } },
        });
        if (dup && dup.id !== old.id) {
          throw new ConflictException(`Bu ${BARCODE_TYPE_TR[nextType]} zaten bu varyanta tanımlı`);
        }
      }

      if (dto.isPrimary === true) {
        await tx.productBarcode.updateMany({
          where: { variantId: old.variantId, id: { not: old.id } },
          data: { isPrimary: false },
        });
      }

      const updated = await tx.productBarcode.update({
        where: { id: barcodeId },
        data: {
          code: nextCode,
          codeType: nextType,
          ...(dto.isPrimary !== undefined && { isPrimary: dto.isPrimary }),
          verified: true,
        },
      });

      await this.audit.log(ctx, 'UPDATE', 'ProductBarcode', barcodeId, old, updated, tx);

      const sharedRows = await tx.productBarcode.findMany({
        where: { code: nextCode, variantId: { not: old.variantId } },
        include: { variant: { include: { product: { select: { name: true } } } } },
      });
      const warnings: string[] = [];
      if (sharedRows.length > 0) {
        warnings.push(`Ortak barkod uyarısı: ${sharedRows.map((s) => s.variant.product.name).join(', ')}`);
      }
      if (nextType === 'EAN' && !isValidGs1(nextCode)) {
        warnings.push('EAN kontrol hanesi doğrulamasından geçmedi; lütfen kontrol edin');
      }

      return { ...updated, warning: warnings.length ? warnings.join(' · ') : undefined };
    });
  }

  async deleteBarcode(ctx: AuditContext, barcodeId: string) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.productBarcode.findUnique({
        where: { id: barcodeId },
        include: { variant: { include: { product: true } } },
      });
      if (!old) throw new NotFoundException('Barkod bulunamadı');
      if (old.variant.product.status === 'ARCHIVED') {
        throw new BadRequestException('Arşivlenmiş ürünün barkodu silinemez');
      }

      await tx.productBarcode.delete({ where: { id: barcodeId } });

      if (old.isPrimary) {
        const another = await tx.productBarcode.findFirst({ where: { variantId: old.variantId } });
        if (another) {
          await tx.productBarcode.update({ where: { id: another.id }, data: { isPrimary: true } });
        }
      }

      await this.audit.log(ctx, 'DELETE', 'ProductBarcode', barcodeId, old, undefined, tx);
      return { deleted: true };
    });
  }

  /**
   * İç kabul aşamasına gelmemiş (goodsReceivedAt = null ve stokta olmayan) ürünleri
   * yetkili kullanıcı için siler veya PRE_ACCEPTED birimleri iptal ederek temizler.
   */
  async deleteProduct(ctx: AuditContext, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.product.findUnique({
        where: { id },
        include: { variants: { include: { barcodes: true } } },
      });
      if (!old) throw new NotFoundException('Ürün bulunamadı');

      const variantIds = old.variants.map((v) => v.id);
      if (variantIds.length > 0) {
        const lockedCount = await tx.unit.count({
          where: {
            variantId: { in: variantIds },
            OR: [{ goodsReceivedAt: { not: null } }, { status: { notIn: ['PRE_ACCEPTED', 'CANCELLED'] } }],
          },
        });
        if (lockedCount > 0) {
          throw new BadRequestException(
            'Bu ürüne ait cihazlar İç Kabul aşamasına geçtiği için silinemez; gerekirse Arşivleyebilirsiniz.',
          );
        }

        const totalUnits = await tx.unit.count({ where: { variantId: { in: variantIds } } });
        if (totalUnits === 0) {
          await tx.purchaseBatchItem.deleteMany({ where: { variantId: { in: variantIds } } });
          await tx.productBarcode.deleteMany({ where: { variantId: { in: variantIds } } });
          await tx.variant.deleteMany({ where: { productId: id } });
          await tx.product.delete({ where: { id } });
          await this.audit.log(ctx, 'DELETE_PRODUCT', 'Product', id, old, undefined, tx);
          return { deleted: true, mode: 'HARD' as const };
        }

        // PRE_ACCEPTED birimleri varsa StockMovement salt-eklemeli olduğundan birimler CANCELLED yapılır,
        // parti satırları ve barkodlar temizlenerek ürün arşivlenir.
        await tx.unit.updateMany({
          where: { variantId: { in: variantIds }, status: 'PRE_ACCEPTED' },
          data: { status: 'CANCELLED', purchaseBatchItemId: null },
        });
        await tx.purchaseBatchItem.deleteMany({ where: { variantId: { in: variantIds } } });
        await tx.productBarcode.deleteMany({ where: { variantId: { in: variantIds } } });
        await tx.variant.updateMany({ where: { productId: id }, data: { status: 'ARCHIVED' } });
        await tx.product.update({
          where: { id },
          data: { status: 'ARCHIVED', archiveReason: 'İç kabul öncesi silindi / iptal edildi' },
        });
        await this.audit.log(ctx, 'CANCEL_AND_ARCHIVE_PRODUCT', 'Product', id, old, { mode: 'SOFT_PRE_ACCEPT' }, tx);
        return { deleted: true, mode: 'SOFT_PRE_ACCEPT' as const };
      }

      await tx.product.delete({ where: { id } });
      await this.audit.log(ctx, 'DELETE_PRODUCT', 'Product', id, old, undefined, tx);
      this.listBadgeCountsCache.clear();
      return { deleted: true, mode: 'HARD' as const };
    });
  }

  /** Geliştirme / test ortamı için tüm ürün, varyant, barkod, alım partisi ve stok ünitelerini temizler. */
  async purgeAllProducts(ctx: AuditContext) {
    return this.prisma.$transaction(
      async (tx) => {
        const productCount = await tx.product.count();
        const unitCount = await tx.unit.count();
        const batchCount = await tx.purchaseBatch.count();

        // TRUNCATE TABLE ... CASCADE row-level DELETE trigger'larını tetiklemez (ProcessEvent, Document ve StockMovement salt-eklemeli korumalarını güvenle aşar)
        await tx.$executeRawUnsafe(`
          TRUNCATE TABLE
            "Document",
            "ProcessEvent",
            "ServiceDispatchItem",
            "ServiceDispatch",
            "ServiceTicket",
            "QcReleaseItem",
            "QcRelease",
            "QcTransferItem",
            "QcTransfer",
            "QcInspection",
            "StockMovement",
            "Unit",
            "PreAcceptTrip",
            "PurchaseBatchItem",
            "PurchaseBatch",
            "ProductBarcode",
            "Variant",
            "EquivalenceCodeAlias",
            "EquivalenceChannelMapping",
            "ProductEquivalenceGroup",
            "Product"
          CASCADE;
        `);

        // Sayaçları ve sekansları sıfırla
        await tx.$executeRawUnsafe('ALTER SEQUENCE IF EXISTS erp_serial_seq RESTART WITH 1000000000');
        await tx.$executeRawUnsafe('ALTER SEQUENCE IF EXISTS alt_code_seq RESTART WITH 1');
        await tx.$executeRawUnsafe('ALTER SEQUENCE IF EXISTS service_dispatch_seq RESTART WITH 1');
        await tx.$executeRawUnsafe('ALTER SEQUENCE IF EXISTS service_ticket_seq RESTART WITH 1');
        this.listBadgeCountsCache.clear();

        await this.audit.log(
          ctx,
          'PURGE_ALL_PRODUCTS',
          'Product',
          'ALL',
          undefined,
          { deletedProducts: productCount, deletedUnits: unitCount, deletedBatches: batchCount },
          tx,
        );

        return {
          deletedProducts: productCount,
          deletedUnits: unitCount,
          deletedBatches: batchCount,
        };
      },
      { timeout: 30000 },
    );
  }

  private async ensureBrandAndCategory(brandId?: string, categoryId?: string) {
    if (brandId) {
      const b = await this.prisma.brand.findUnique({ where: { id: brandId } });
      if (!b) throw new BadRequestException('Seçilen marka bulunamadı');
    }
    if (categoryId) {
      const c = await this.prisma.category.findUnique({ where: { id: categoryId } });
      if (!c) throw new BadRequestException('Seçilen kategori bulunamadı');
    }
  }

  private catalogMediaRoot(): string {
    return resolve(process.env.CATALOG_MEDIA_DIR ?? join(process.cwd(), 'storage', 'catalog-media'));
  }

  async saveCatalogMedia(file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Görsel dosyası seçilmedi');
    const ALLOWED_IMG: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
    };
    const ext = extname(file.originalname || '').toLowerCase();
    if (!(ext in ALLOWED_IMG)) {
      throw new BadRequestException('Yalnızca PNG, JPG, JPEG, WEBP veya GIF görselleri yüklenebilir');
    }
    if (file.size <= 0) throw new BadRequestException('Dosya boş');

    const root = this.catalogMediaRoot();
    await mkdir(root, { recursive: true });
    const fileName = `${randomUUID()}${ext}`;
    await writeFile(join(root, fileName), file.buffer);
    return {
      fileName,
      url: `/api/catalog/media/${fileName}`,
      mimeType: ALLOWED_IMG[ext],
      sizeBytes: file.size,
    };
  }

  openCatalogMedia(rawFileName: string) {
    const cleanName = basename(rawFileName);
    if (!/^[a-f0-9-]+\.(png|jpg|jpeg|webp|gif)$/i.test(cleanName)) {
      throw new NotFoundException('Görsel bulunamadı');
    }
    const fullPath = join(this.catalogMediaRoot(), cleanName);
    if (!existsSync(fullPath)) throw new NotFoundException('Görsel bulunamadı');
    const ext = extname(cleanName).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : 'image/jpeg';
    return { mime, stream: createReadStream(fullPath) };
  }

  /**
   * Tüm ürün kataloğunu (ACTIVE + DRAFT + PASSIVE; ARCHIVED hariç) her varyant bir satır olacak şekilde
   * tüm teknik, görsel, barkod ve eşdeğerlik çatı bilgileriyle .xlsx olarak dışa aktarır.
   * Bu dosya daha sonra Excel İçe Aktarım ekranından internetsiz tam katalog kurulumu/güncellemesi için kullanılabilir.
   */
  async exportCatalogExcel(statusFilter?: string) {
    const allowedStatuses: ProductStatus[] = ['ACTIVE', 'DRAFT', 'PASSIVE'];
    const requestedStatus = statusFilter && allowedStatuses.includes(statusFilter as ProductStatus)
      ? (statusFilter as ProductStatus)
      : null;

    const [variants, catPathMap] = await Promise.all([
      this.prisma.variant.findMany({
        where: {
          status: { not: 'ARCHIVED' },
          product: {
            status: requestedStatus ?? { not: 'ARCHIVED' },
          },
        },
        include: {
          product: {
            include: {
              brand: true,
              category: true,
            },
          },
          barcodes: {
            orderBy: [{ isPrimary: 'desc' }, { codeType: 'asc' }, { code: 'asc' }],
          },
          equivalenceGroup: {
            select: {
              altCode: true,
              canonicalName: true,
              status: true,
            },
          },
        },
        orderBy: [{ product: { createdAt: 'asc' } }, { sku: 'asc' }],
      }),
      loadCategoryPathMap(this.prisma, true),
    ]);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'TechCity ERP';
    wb.created = new Date();

    const ws = wb.addWorksheet('Ürün Kataloğu');
    const headers = [
      'Ürün Adı',
      'Varyant Adı',
      'Birincil Barkod',
      'Barkod Tipi',
      'Tüm Barkodlar',
      'SKU',
      'SKU 2',
      'Tedarikçi Kodu',
      'Tedarikçi Kanalı',
      'Marka',
      'Model',
      'Kategori Yolu',
      'Açıklama',
      'Ana Görsel URL',
      'Ek Görseller',
      'Kaynak URL',
      'Teknik Özellikler',
      'Etiketler',
      'Liste Fiyatı',
      'Satış Fiyatı',
      'KDV (%)',
      'Durum',
      'Seri Takip Politikası',
      'Alternatif Çatı Kodu',
      'Alternatif Çatı Adı',
    ];
    ws.addRow(headers);
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    const headerRow = ws.getRow(1);
    headerRow.font = { bold: true };
    headerRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF0FA' } };
    });

    const clip = (val?: string | null) => {
      if (!val) return '';
      return val.length > 32700 ? val.slice(0, 32700) : val;
    };

    const productIds = new Set<string>();
    let totalBarcodes = 0;

    for (const v of variants) {
      productIds.add(v.productId);
      totalBarcodes += v.barcodes.length;

      const primaryBc = v.barcodes.find((b) => b.isPrimary) ?? v.barcodes[0];
      const allBarcodesStr = v.barcodes.map((b) => `${b.codeType}:${b.code}`).join(' | ');
      const catSegments = catPathMap.get(v.product.categoryId) ?? [v.product.category.name];
      const attrsObj =
        v.attributes && typeof v.attributes === 'object' && !Array.isArray(v.attributes)
          ? (v.attributes as Record<string, unknown>)
          : {};
      const attrsStr = Object.keys(attrsObj).length > 0 ? JSON.stringify(attrsObj) : '';
      const extraImagesStr = (v.product.images ?? []).filter(Boolean).join(' | ');
      const tagsStr = (v.product.tags ?? []).filter(Boolean).join(', ');
      const eqGroup = v.equivalenceGroup?.status === 'ACTIVE' ? v.equivalenceGroup : null;

      const row = ws.addRow([
        clip(v.product.name),
        clip(v.name),
        primaryBc?.code ?? '',
        primaryBc?.codeType ?? 'EAN',
        clip(allBarcodesStr),
        v.sku,
        v.sku2 ?? '',
        v.supplierCode ?? '',
        v.sourceChannel ?? '',
        clip(v.product.brand.name),
        clip(v.product.model),
        clip(catSegments.join(' > ')),
        clip(v.product.description),
        clip(v.product.imageUrl),
        clip(extraImagesStr),
        clip(v.product.sourceUrl),
        clip(attrsStr),
        clip(tagsStr),
        v.listPrice != null ? Number(v.listPrice) : '',
        v.salePrice != null ? Number(v.salePrice) : '',
        v.vatRate,
        v.product.status,
        v.product.serialPolicy,
        eqGroup?.altCode ?? '',
        clip(eqGroup?.canonicalName),
      ]);

      // Barkod ve SKU hücrelerini metin olarak biçimlendir (baştaki sıfırlar ve bilimsel gösterim korunur)
      for (const colIdx of [3, 5, 6, 7, 8]) {
        const c = row.getCell(colIdx);
        c.numFmt = '@';
      }
    }

    const widths = [38, 16, 18, 15, 34, 22, 18, 18, 16, 18, 18, 32, 45, 38, 38, 34, 40, 22, 14, 14, 10, 12, 18, 18, 30];
    ws.columns.forEach((col, i) => {
      col.width = widths[i] ?? 20;
    });

    const infoWs = wb.addWorksheet('Bilgi');
    infoWs.addRow(['TechCity ERP — Tam Ürün Kataloğu Yedeği']);
    infoWs.getRow(1).font = { bold: true };
    infoWs.addRow(['Dışa Aktarım Tarihi', new Date().toISOString()]);
    infoWs.addRow(['Durum Filtresi', requestedStatus ?? 'TÜMÜ (Arşiv Hariç)']);
    infoWs.addRow(['Toplam Ürün Kartı', productIds.size]);
    infoWs.addRow(['Toplam Varyant Satırı', variants.length]);
    infoWs.addRow(['Toplam Barkod Kaydı', totalBarcodes]);
    infoWs.addRow([
      'Kullanım Notu',
      'Bu dosyayı Excel İçe Aktarım > Sadece Ürün Kataloğu modunda yükleyerek internetsiz doğrudan içeri aktarabilirsiniz.',
    ]);
    infoWs.columns.forEach((c, idx) => {
      c.width = idx === 0 ? 28 : 75;
    });

    const out = await wb.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(out),
      productCount: productIds.size,
      variantCount: variants.length,
    };
  }

  // ── Acil Elden Çıkarılacak Ürünler (15 Günlük Hatırlatma & Yetkili Geri Çekme) ──

  async setUrgentClearance(
    productId: string,
    userId: string,
    enable: boolean,
    note?: string,
    ctx?: AuditContext,
  ) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException(`Ürün bulunamadı: ${productId}`);

    const now = new Date();
    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: enable
        ? {
            isUrgentClearance: true,
            urgentClearanceMarkedAt: product.isUrgentClearance && product.urgentClearanceMarkedAt ? product.urgentClearanceMarkedAt : now,
            urgentClearanceMarkedById: userId,
            urgentClearanceNote: note?.trim() || product.urgentClearanceNote || null,
            urgentClearanceLastAlertAt: product.isUrgentClearance && product.urgentClearanceLastAlertAt ? product.urgentClearanceLastAlertAt : now,
          }
        : {
            isUrgentClearance: false,
            urgentClearanceMarkedAt: null,
            urgentClearanceMarkedById: null,
            urgentClearanceNote: null,
            urgentClearanceLastAlertAt: null,
          },
    });

    if (ctx) {
      await this.audit.log(
        ctx,
        enable ? 'PRODUCT_URGENT_CLEARANCE_MARK' : 'PRODUCT_URGENT_CLEARANCE_WITHDRAW',
        'Product',
        product.id,
        { isUrgentClearance: product.isUrgentClearance },
        { isUrgentClearance: enable, note: note?.trim() || null },
      );
    }

    return updated;
  }

  async acknowledgeUrgentClearanceAlert(productId: string, ctx?: AuditContext) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException(`Ürün bulunamadı: ${productId}`);
    if (!product.isUrgentClearance) {
      throw new BadRequestException('Bu ürün elden çıkarılacak olarak işaretli değil.');
    }

    const updated = await this.prisma.product.update({
      where: { id: productId },
      data: { urgentClearanceLastAlertAt: new Date() },
    });

    if (ctx) {
      await this.audit.log(ctx, 'PRODUCT_URGENT_CLEARANCE_ACK', 'Product', product.id, undefined, {
        urgentClearanceLastAlertAt: updated.urgentClearanceLastAlertAt,
      });
    }
    return updated;
  }

  async listUrgentClearanceAlerts() {
    const products = await this.prisma.product.findMany({
      where: { isUrgentClearance: true },
      include: {
        brand: { select: { name: true } },
        category: { select: { name: true } },
        variants: {
          select: {
            id: true,
            sku: true,
            salePrice: true,
            units: {
              where: { status: { notIn: ['SOLD', 'SCRAP'] } },
              select: { id: true, status: true },
            },
          },
        },
      },
      orderBy: [{ urgentClearanceMarkedAt: 'asc' }],
    });

    const userIds = Array.from(
      new Set(products.map((p) => p.urgentClearanceMarkedById).filter((x): x is string => Boolean(x))),
    );
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u.fullName]));

    const nowMs = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;

    return products.map((p) => {
      const markedAt = p.urgentClearanceMarkedAt ?? p.createdAt;
      const lastAlertAt = p.urgentClearanceLastAlertAt ?? markedAt;
      const daysSinceMarked = Math.max(0, Math.floor((nowMs - markedAt.getTime()) / DAY_MS));
      const daysSinceLastAlert = Math.max(0, Math.floor((nowMs - lastAlertAt.getTime()) / DAY_MS));
      const nextAlertAt = new Date(lastAlertAt.getTime() + 15 * DAY_MS).toISOString();
      const isAlertDue = daysSinceLastAlert >= 15;
      const stockCount = p.variants.reduce((s, v) => s + v.units.length, 0);
      const sellableCount = p.variants.reduce(
        (s, v) => s + v.units.filter((u) => u.status === 'SELLABLE').length,
        0,
      );

      return {
        id: p.id,
        name: p.name,
        imageUrl: p.imageUrl,
        brandName: p.brand?.name ?? null,
        categoryName: p.category?.name ?? null,
        sku: p.variants[0]?.sku ?? null,
        stockCount,
        sellableCount,
        note: p.urgentClearanceNote,
        markedAt: markedAt.toISOString(),
        markedByName: p.urgentClearanceMarkedById ? (userMap.get(p.urgentClearanceMarkedById) ?? 'Yetkili') : null,
        lastAlertAt: lastAlertAt.toISOString(),
        nextAlertAt,
        daysSinceMarked,
        daysSinceLastAlert,
        daysRemainingForNextAlert: Math.max(0, 15 - daysSinceLastAlert),
        isAlertDue,
      };
    });
  }
}
