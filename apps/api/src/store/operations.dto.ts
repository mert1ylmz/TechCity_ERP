import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { StoreTransferDirection } from '@prisma/client';

export class CreateStoreServiceTicketDto {
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  erpSerial?: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  issueDescription: string;
}

/** Talep satırı yalnızca EAN barkodu veya ERP seri numarası ile yapılır. */
export class StockRequestItemDto {
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  code: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(999)
  quantity: number;
}

export class CreateStockRequestDto {
  @IsEnum(StoreTransferDirection)
  direction: StoreTransferDirection;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => StockRequestItemDto)
  items: StockRequestItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class RespondStockRequestDto {
  @IsString()
  @MinLength(2)
  @MaxLength(300)
  responseNote: string;
}

export class CreateStoreCountDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title: string;

  @IsDateString()
  startsAt: string;

  @IsDateString()
  endsAt: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('all', { each: true })
  assigneeIds: string[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ScanStoreCountDto {
  @IsString()
  @MinLength(2)
  erpSerial: string;
}
