import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  IsUUID,
  Min,
  MinLength,
} from 'class-validator';
import { BarcodeType, ProductStatus, QcGrade, SerialPolicy, SupplierChannel } from '@prisma/client';

export class CreateProductDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) images?: string[];
  @IsOptional() @IsString() sourceUrl?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
  @IsUUID() brandId: string;
  @IsUUID() categoryId: string;
  @IsOptional() @IsEnum(SerialPolicy) serialPolicy?: SerialPolicy;
  @IsOptional() @IsString() initialSku?: string;
  @IsOptional() @IsString() initialBarcode?: string;
  @IsOptional() @IsEnum(BarcodeType) initialCodeType?: BarcodeType;
  @IsOptional() @IsEnum(['DRAFT', 'ACTIVE']) initialStatus?: 'DRAFT' | 'ACTIVE';
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) initialVatRate?: number;
  @IsOptional() @IsObject() initialAttributes?: Record<string, string>;
  @IsOptional() @IsBoolean() createPurchaseBatch?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) initialQty?: number;
}

export class UpdateProductDto {
  @Type(() => Number) @IsInt() version: number; // iyimser kilit
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) images?: string[];
  @IsOptional() @IsString() sourceUrl?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
  @IsOptional() @IsUUID() brandId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsEnum(SerialPolicy) serialPolicy?: SerialPolicy;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @IsOptional() @IsBoolean() needsEnrichment?: boolean;
}

export class ChangeStatusDto {
  @IsEnum(ProductStatus) status: ProductStatus;
  @IsOptional() @IsString() reason?: string;
}

export class CreateVariantDto {
  @IsString() @MinLength(2) sku: string;
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() sku2?: string;
  @IsOptional() @IsString() supplierCode?: string;
  @IsOptional() @IsNumber() @Min(0) listPrice?: number;
  @IsOptional() @IsNumber() @Min(0) salePrice?: number;
  @IsOptional() @IsInt() @Min(0) vatRate?: number;
  @IsOptional() @IsObject() attributes?: Record<string, string>;
}

export class UpdateVariantDto {
  @IsOptional() @IsString() @MinLength(1) name?: string;
  @IsOptional() @IsString() @MinLength(2) sku?: string;
  @IsOptional() @IsString() sku2?: string;
  @IsOptional() @IsString() supplierCode?: string;
  @IsOptional() @IsNumber() @Min(0) listPrice?: number;
  @IsOptional() @IsNumber() @Min(0) salePrice?: number;
  @IsOptional() @IsInt() @Min(0) vatRate?: number;
  @IsOptional() @IsObject() attributes?: Record<string, string>;
}

export class AddBarcodeDto {
  @IsString() @MinLength(3) code: string;
  @IsOptional() @IsEnum(BarcodeType) codeType?: BarcodeType;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class UpdateBarcodeDto {
  @IsOptional() @IsString() @MinLength(3) code?: string;
  @IsOptional() @IsEnum(BarcodeType) codeType?: BarcodeType;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class NameDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsUUID() parentId?: string;
}

export class BrandDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() logoUrl?: string;
  @IsOptional() @IsString() originCountry?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) warrantyMonths?: number;
  @IsOptional() @IsString() serviceInfo?: string;
  @IsOptional() @IsString() website?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsObject() defaultAttributes?: Record<string, string>;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateBrandDto {
  @IsOptional() @IsString() @MinLength(1) name?: string;
  @IsOptional() @IsString() logoUrl?: string;
  @IsOptional() @IsString() originCountry?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) warrantyMonths?: number;
  @IsOptional() @IsString() serviceInfo?: string;
  @IsOptional() @IsString() website?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsObject() defaultAttributes?: Record<string, string>;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class FetchFromUrlDto {
  @IsString() @MinLength(5) url: string;
}

export class LookupCodeDto {
  @IsString() @MinLength(3) code: string;
}

export class EnsureCategoryPathDto {
  @IsArray() @IsString({ each: true }) segments: string[];
}

export class ListProductsQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @IsOptional() @IsString() needsEnrichment?: string;
  @IsOptional() @IsString() intelReviewPending?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() sortBy?: string;
  @IsOptional() @IsEnum(['asc', 'desc']) sortDir?: 'asc' | 'desc';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

export class CreateEquivalenceGroupDto {
  @IsOptional() @IsString() canonicalName?: string;
  @IsArray() @IsUUID('4', { each: true }) variantIds: string[];
  @IsOptional() @IsUUID() masterVariantId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) unifiedSalePrice?: number | null;
  @IsOptional() @IsEnum(['FIFO', 'PRIORITY_THEN_FIFO']) allocationStrategy?: 'FIFO' | 'PRIORITY_THEN_FIFO';
  @IsOptional() @IsString() note?: string;
}

export class UpdateEquivalenceGroupDto {
  @IsOptional() @IsString() @MinLength(2) canonicalName?: string;
  @IsOptional() @IsUUID() masterVariantId?: string | null;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) unifiedSalePrice?: number | null;
  @IsOptional() @IsEnum(['FIFO', 'PRIORITY_THEN_FIFO']) allocationStrategy?: 'FIFO' | 'PRIORITY_THEN_FIFO';
  @IsOptional() @IsString() note?: string | null;
}

export class AddEquivalenceMembersDto {
  @IsArray() @IsUUID('4', { each: true }) variantIds: string[];
}

export class MergeEquivalenceGroupsDto {
  @IsUUID() sourceGroupId: string;
}

export class UpsertChannelMappingDto {
  @IsEnum(SupplierChannel) channel: SupplierChannel;
  @IsOptional() @IsString() listingBarcode?: string | null;
  @IsOptional() @IsString() listingSku?: string | null;
  @IsOptional() @IsUUID() sourceVariantId?: string | null;
  @IsOptional() @IsString() note?: string | null;
}

export class DispatchByAltCodeDto {
  @IsString() @MinLength(2) code: string;
  @IsEnum(SupplierChannel) salesChannel: SupplierChannel;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @IsString() warehouseCategory?: string;
  @IsOptional() @IsEnum(QcGrade) qcGrade?: QcGrade;
  @IsOptional() @IsString() erpSerial?: string;
  @IsEnum(['RESERVE', 'SELL']) mode: 'RESERVE' | 'SELL';
  @IsOptional() @IsString() orderRef?: string;
  @IsOptional() @IsString() note?: string;
}
