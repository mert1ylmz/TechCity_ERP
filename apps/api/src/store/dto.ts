import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { StoreSalePaymentMethod, StoreTransferDirection } from '@prisma/client';

export class CreateStoreDto {
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;
}

export enum StoreLocationKind {
  STORE_BACKROOM = 'STORE_BACKROOM',
  STORE_SHELF = 'STORE_SHELF',
}

export class CreateStoreLocationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  code: string;

  @IsEnum(StoreLocationKind)
  type: StoreLocationKind;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;
}

export class MoveStoreUnitDto {
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  erpSerial?: string;

  @IsUUID()
  targetLocationId: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string;
}

export class CreateStoreTransferDto {
  @IsEnum(StoreTransferDirection)
  direction: StoreTransferDirection;

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  erpSerials: string[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ReceiveStoreTransferDto {
  @IsUUID()
  targetLocationId: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  erpSerials?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class CreateStoreSaleDto {
  @IsString()
  @MinLength(2)
  erpSerial: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  salePrice?: number;

  @IsEnum(StoreSalePaymentMethod)
  paymentMethod: StoreSalePaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  customerPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class SetUnitStorePriceDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  storePrice: number;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  note?: string;
}

export class CreateDiscountRequestDto {
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  erpSerial?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  requestedPrice: number;

  @IsString()
  @MinLength(3)
  @MaxLength(400)
  reason: string;
}

export enum DiscountReviewDecision {
  APPROVE = 'APPROVE',
  COUNTER = 'COUNTER',
  REJECT = 'REJECT',
}

export class ReviewDiscountRequestDto {
  @IsEnum(DiscountReviewDecision)
  decision: DiscountReviewDecision;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  approvedPrice?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reviewNote?: string;
}
