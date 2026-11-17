import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BarcodeType, Prisma } from '@prisma/client';
import { BARCODE_TYPE_TR, detectBarcodeType, isValidGs1, normalizeBarcode } from '@techcity/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditContext, AuditService } from '../audit/audit.service';
import { activationProblems, canTransition } from './product-rules';
import { AddBarcodeDto, ChangeStatusDto, CreateProductDto, CreateVariantDto, ListProductsQueryDto, UpdateProductDto } from './dto';

const productInclude = {
  brand: true,
  category: true,
  variants: { include: { barcodes: true }, orderBy: { sku: 'asc' as const } },
};

export interface SharedBarcodeRef {
  barcodeId: string;
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  codeType: BarcodeType;
}

@Injectable()
export class CatalogService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  // ── Marka / Kategori ──
  listBrands() { return this.prisma.brand.findMany({ orderBy: { name: 'asc' } }); }
  listCategories() { return this.prisma.category.findMany({ orderBy: { name: 'asc' } }); }

  async createBrand(ctx: AuditContext, name: string) {
    const clean = name.trim();
    const dup = await this.prisma.brand.findFirst({ where: { name: { equals: clean, mode: 'insensitive' } } });
    if (dup) throw new ConflictException('Bu marka zaten var');
    return this.prisma.$transaction(async (tx) => {
      const b = await tx.brand.create({ data: { name: clean } });
      await this.audit.log(ctx, 'CREATE', 'Brand', b.id, undefined, b, tx);
      return b;
    });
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
      return c;
    });
  }

  // ── Ürün ──
  async listProducts(q?: ListProductsQueryDto) {
    const search = q?.search?.trim();
    const needsEnrichment = q?.needsEnrichment === 'true' ? true : undefined;
    const where: Prisma.ProductWhereInput = {
      status: q?.status,
      needsEnrichment,
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { model: { contains: search, mode: 'insensitive' } },
          { variants: { some: { sku: { contains: search, mode: 'insensitive' } } } },
          { variants: { some: { barcodes: { some: { code: { contains: search, mode: 'insensitive' } } } } } },
        ],
      }),
    };
    const page = q?.page ?? 1;
    const [items, total, needsEnrichmentCount] = await Promise.all([
      this.prisma.product.findMany({ where, include: productInclude, orderBy: { createdAt: 'desc' }, take: 50, skip: (page - 1) * 50 }),
      this.prisma.product.count({ where }),
      this.prisma.product.count({ where: { needsEnrichment: true, status: { not: 'ARCHIVED' } } }),
    ]);
    return { items, total, page, pageSize: 50, needsEnrichmentCount };
  }

  async getProduct(id: string) {
    const p = await this.prisma.product.findUnique({ where: { id }, include: productInclude });
    if (!p) throw new NotFoundException('Ürün bulunamadı');

    const variantIds = p.variants.map((v) => v.id);
    const codes = [...new Set(p.variants.flatMap((v) => v.barcodes.map((b) => b.code)))];
    const others = codes.length
      ? await this.prisma.productBarcode.findMany({
          where: { code: { in: codes }, variantId: { notIn: variantIds } },
          include: { variant: { include: { product: { select: { id: true, name: true } } } } },
        })
      : [];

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

    return {
      ...p,
      variants: p.variants.map((v) => ({
        ...v,
        barcodes: v.barcodes.map((b) => ({ ...b, sharedWith: byCode.get(b.code) ?? [] })),
      })),
    };
  }

  async createProduct(ctx: AuditContext, dto: CreateProductDto) {
    await this.ensureBrandAndCategory(dto.brandId, dto.categoryId);
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.create({ data: { ...dto, status: 'DRAFT' }, include: productInclude });
      await this.audit.log(ctx, 'CREATE', 'Product', p.id, undefined, p, tx);
      return p;
    });
  }

  async updateProduct(ctx: AuditContext, id: string, dto: UpdateProductDto) {
    const { version, ...changes } = dto;
    await this.ensureBrandAndCategory(changes.brandId, changes.categoryId);
    return this.prisma.$transaction(async (tx) => {
      const old = await tx.product.findUnique({ where: { id } });
      if (!old) throw new NotFoundException('Ürün bulunamadı');
      if (old.status === 'ARCHIVED') throw new BadRequestException('Arşivlenmiş ürün düzenlenemez');
      if (changes.serialPolicy && changes.serialPolicy !== old.serialPolicy) {
        const units = await tx.unit.count({ where: { variant: { productId: id } } });
        if (units > 0) throw new BadRequestException('Fiziksel birimi olan ürünün seri takip politikası değiştirilemez');
      }
      const enrichmentPatch =
        changes.needsEnrichment === false
          ? { needsEnrichment: false, enrichmentStatus: old.enrichmentStatus === 'NONE' ? ('NONE' as const) : ('APPLIED' as const) }
          : {};
      const res = await tx.product.updateMany({
        where: { id, version },
        data: { ...changes, ...enrichmentPatch, version: { increment: 1 } },
      });
      if (res.count === 0) throw new ConflictException('Kayıt başka biri tarafından değiştirildi. Sayfayı yenileyin.');
      const fresh = await tx.product.findUniqueOrThrow({ where: { id }, include: productInclude });
      await this.audit.log(ctx, 'UPDATE', 'Product', id, old, fresh, tx);
      return fresh;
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
        data: { status: dto.status, version: { increment: 1 } },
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
      const v = await tx.variant.create({
        data: { productId, sku, name: dto.name.trim(), attributes: dto.attributes ?? {}, status: p.status === 'ACTIVE' ? 'DRAFT' : p.status },
      });
      await this.audit.log(ctx, 'CREATE', 'Variant', v.id, undefined, v, tx);
      return v;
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

      // Farklı ürün/varyantlarda aynı kodun bulunması ENGELLENMEZ; kayıt yapılır ve bilgi verilir.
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
      const b = await tx.productBarcode.create({ data: { variantId, codeType, code, isPrimary: makePrimary, verified: false } });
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
}
