import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { ConditionTag, QcGrade, UnitStatus } from '@prisma/client';

export class ReceiveLineDto {
  @IsOptional() @IsUUID() batchItemId?: string;
  @IsOptional() @IsString() barcode?: string;
  @Type(() => Number) @IsInt() @Min(1) qty: number;
  @IsOptional() @IsArray() @IsString({ each: true }) manufacturerSerials?: string[];
}

export class ReceiveBatchDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) items: ReceiveLineDto[];
  @IsOptional() @IsString() note?: string;
}

export class ListUnitsQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(UnitStatus) status?: UnitStatus;
  @IsOptional() @IsUUID() purchaseBatchId?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsUUID() locationId?: string;
  @IsOptional() @IsEnum(QcGrade) qcGrade?: QcGrade;
  @IsOptional() @IsEnum(ConditionTag) conditionTag?: ConditionTag;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

export class PrintLabelsDto {
  @IsArray() @ArrayMinSize(1) @IsUUID('4', { each: true }) unitIds: string[];
}

export class SetSerialSequenceDto {
  @IsString() nextSerial: string;
}
