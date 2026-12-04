import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
import { ConditionTag, LocationType, QcGrade, QcReleaseDecision, ServiceTicketStatus } from '@prisma/client';

export class CreateQcTransferDto {
  @IsUUID()
  handedOverToId: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  unitIds: string[];

  @IsOptional()
  @IsString()
  note?: string;
}

export class ScanQcUnitDto {
  @IsString()
  @MinLength(3)
  erpSerial: string;
}

export class CompleteQcDto {
  @IsEnum(QcGrade)
  grade: QcGrade;

  @IsString()
  notes: string;

  @IsOptional()
  @IsString()
  warrantyNumber?: string;

  @IsOptional()
  @IsArray()
  checkpoints?: { templateId?: string; label: string; passed: boolean }[];

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  missingSchemaPartIds?: string[];

  /** Ürünün derecesi önceki muayenedekinden farklıysa zorunlu (service tarafında doğrulanır) */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  gradeChangeReason?: string;
}

export class CorrectQcDto {
  @IsEnum(QcGrade)
  grade: QcGrade;

  @IsString()
  notes: string;

  @IsOptional()
  @IsString()
  warrantyNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  correctionReason?: string;
}

export class CreateQcReleaseItemDto {
  @IsUUID()
  unitId: string;

  @IsOptional()
  @IsEnum(QcReleaseDecision)
  decision?: QcReleaseDecision;

  @IsOptional()
  @IsString()
  issueDescription?: string;

  @IsOptional()
  @IsString()
  externalVendor?: string;
}

export class CreateQcReleaseDto {
  @IsUUID()
  receivedById: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateQcReleaseItemDto)
  items: CreateQcReleaseItemDto[];

  @IsOptional()
  @IsString()
  note?: string;
}

export class AcceptQcReleaseDecisionDto {
  @IsUUID()
  unitId: string;

  @IsEnum(QcReleaseDecision)
  decision: QcReleaseDecision;

  @IsOptional()
  @IsString()
  issueDescription?: string;

  @IsOptional()
  @IsString()
  externalVendor?: string;
}

export class AcceptQcReleaseDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AcceptQcReleaseDecisionDto)
  decisions?: AcceptQcReleaseDecisionDto[];

  @IsOptional()
  @IsString()
  note?: string;
}

export class PutawayDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  unitIds: string[];

  @IsUUID()
  targetLocationId: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class UpdateServiceTicketDto {
  @IsEnum(ServiceTicketStatus)
  status: ServiceTicketStatus;

  @IsOptional()
  @IsEnum(ConditionTag)
  conditionTag?: ConditionTag;

  @IsOptional()
  @IsString()
  externalVendor?: string;

  @IsOptional()
  @IsString()
  resolutionNotes?: string;
}

export class CreateWarehouseDto {
  @IsString()
  @MinLength(2)
  code: string;

  @IsString()
  @MinLength(2)
  name: string;

  @IsOptional()
  @IsString()
  category?: string;
}

export class CreateLocationDto {
  @IsString()
  @MinLength(2)
  code: string;

  @IsEnum(LocationType)
  type: LocationType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;

  @IsOptional()
  @IsString()
  targetGrade?: string;
}

export class UpdateLocationDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  code?: string;

  @IsOptional()
  @IsEnum(LocationType)
  type?: LocationType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  capacity?: number | null;

  @IsOptional()
  @IsString()
  targetGrade?: string | null;
}

export class ScanPutawayUnitDto {
  @IsUUID()
  targetLocationId: string;

  @IsString()
  @MinLength(1)
  barcode: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class UndoPutawayDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  unitIds: string[];

  @IsOptional()
  @IsString()
  note?: string;
}

export class CreateAuthorizedVendorDto {
  @IsString()
  @MinLength(2)
  name: string;

  @IsString()
  @MinLength(1)
  brand: string;

  @IsOptional()
  @IsString()
  contactName?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateAuthorizedVendorDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  brand?: string;

  @IsOptional()
  @IsString()
  contactName?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  isActive?: boolean;
}

export class CreateServiceDispatchDto {
  @IsUUID()
  vendorId: string;

  @IsOptional()
  @IsUUID()
  carrierId?: string;

  @IsOptional()
  @IsUUID()
  warehouseManagerId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  unitIds: string[];

  @IsOptional()
  @IsString()
  notes?: string;
}

export class HandoverServiceDispatchDto {
  @IsOptional()
  @IsUUID()
  carrierId?: string;

  @IsOptional()
  @IsUUID()
  warehouseManagerId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class DeliverServiceDispatchDto {
  @IsString()
  @MinLength(2)
  deliveredToPerson: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class ReturnServiceUnitDto {
  @IsUUID()
  unitId: string;

  @IsOptional()
  @IsString()
  resolutionNotes?: string;

  @IsOptional()
  isResolved?: boolean;
}

export class CreateQcRequestDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  variantId?: string;

  @IsOptional()
  @IsString()
  barcodeCode?: string;

  @IsString()
  @MinLength(1)
  productName: string;

  @IsOptional()
  requestedQty?: number;

  @IsOptional()
  @IsUUID()
  assignedWarehouseUserId?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export enum QcRequestDecision {
  ACCEPT = 'ACCEPT',
  NOT_AVAILABLE = 'NOT_AVAILABLE',
}

export class RespondQcRequestDto {
  @IsEnum(QcRequestDecision)
  decision: QcRequestDecision;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  unitIds?: string[];

  @IsOptional()
  @IsString()
  responseNote?: string;
}

export class ReassignQcUnitVariantDto {
  @IsOptional()
  @IsUUID()
  targetVariantId?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  targetCode?: string;

  @IsString()
  @MinLength(5, { message: 'Ürün/barkod değişikliği için en az 5 karakterlik zorunlu yorum girilmelidir' })
  @MaxLength(500)
  reason!: string;
}

export class UpdateCategoryQcTargetDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  qcTargetMinutes?: number | null;
}

