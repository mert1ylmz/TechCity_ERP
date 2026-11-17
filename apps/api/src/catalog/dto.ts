import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsObject, IsOptional, IsString, IsUUID, Min, MinLength } from 'class-validator';
import { BarcodeType, ProductStatus, SerialPolicy } from '@prisma/client';

export class CreateProductDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsString() description?: string;
  @IsUUID() brandId: string;
  @IsUUID() categoryId: string;
  @IsOptional() @IsEnum(SerialPolicy) serialPolicy?: SerialPolicy;
}

export class UpdateProductDto {
  @Type(() => Number) @IsInt() version: number; // iyimser kilit
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsUUID() brandId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsEnum(SerialPolicy) serialPolicy?: SerialPolicy;
  @IsOptional() @IsBoolean() needsEnrichment?: boolean;
}

export class ChangeStatusDto {
  @IsEnum(ProductStatus) status: ProductStatus;
  @IsOptional() @IsString() reason?: string;
}

export class CreateVariantDto {
  @IsString() @MinLength(2) sku: string;
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsObject() attributes?: Record<string, string>;
}

export class AddBarcodeDto {
  @IsString() @MinLength(3) code: string;
  @IsOptional() @IsEnum(BarcodeType) codeType?: BarcodeType;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class NameDto {
  @IsString() @MinLength(2) name: string;
  @IsOptional() @IsUUID() parentId?: string;
}

export class ListProductsQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @IsOptional() @IsString() needsEnrichment?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}
