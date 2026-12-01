import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const TRIP_ACTIONS = [
  'ACCEPT',
  'DEPART',
  'ARRIVE_SUPPLIER',
  'START_PRE_ACCEPT',
  'FINISH_PRE_ACCEPT',
  'LOAD_AND_LEAVE',
  'ARRIVE_WAREHOUSE',
  'RECEIVER_ACCEPT',
  'FINISH_GOODS_RECEIPT',
  'CANCEL',
] as const;

export class AssignBatchDto {
  @IsUUID() assigneeId: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class SetPurchaserDto {
  @IsUUID() purchasedById: string;
}

export class CompleteCardWorkDto {
  /** Taslak / bilgisi eksik kart varsa, bilerek tamamlamak için true gönderilir. */
  @IsOptional() @IsBoolean() confirmIncomplete?: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;

  /** Opsiyonel: Kart tamamlanırken doğrudan dış kabul seferi görevlendirmek için */
  @IsOptional() @IsUUID() tripAssigneeId?: string;
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) tripAssigneeIds?: string[];
  @IsOptional() @IsString() @MaxLength(200) destinationName?: string;
  @IsOptional() @IsString() @MaxLength(500) destinationNote?: string;
  @IsOptional() @IsString() @MaxLength(30) vehiclePlate?: string;
  @IsOptional() @IsString() @MaxLength(120) driverName?: string;
  @IsOptional() @IsString() deliveryMode?: 'SUPPLIER_PICKUP' | 'DIRECT_WAREHOUSE';
}

export class CreateTripDto {
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @IsUUID('4', { each: true }) assigneeIds?: string[];
  @IsString() @MinLength(2) @MaxLength(200) destinationName: string;
  @IsOptional() @IsString() @MaxLength(500) destinationNote?: string;
  @IsOptional() @IsString() @MaxLength(30) vehiclePlate?: string;
  @IsOptional() @IsString() @MaxLength(120) driverName?: string;
}

export class TripTransitionDto {
  @IsEnum(TRIP_ACTIONS) action: (typeof TRIP_ACTIONS)[number];
  /** ARRIVE_WAREHOUSE için zorunlu: ürünleri teslim alan depo elemanı(ları) */
  @IsOptional() @IsUUID() handedOverToId?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @IsUUID('4', { each: true }) receiverIds?: string[];
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class RejectTaskDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class PreAcceptLineDto {
  @IsOptional() @IsUUID() batchItemId?: string;
  @IsOptional() @IsString() barcode?: string;
  @Type(() => Number) @IsInt() @Min(1) qty: number;
  @IsOptional() @IsArray() @IsString({ each: true }) manufacturerSerials?: string[];
}

export class PreAcceptDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PreAcceptLineDto) items: PreAcceptLineDto[];
  @IsOptional() @IsString() note?: string;
}

export class GoodsReceiptScanDto {
  @IsString() @MinLength(3) erpSerial: string;
}

export class UpdateBatchItemDto {
  @IsOptional() @IsUUID() variantId?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(120) barcodeCode?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedQty?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) expectedUnitPrice?: number;
}

export class PreAcceptExtraDto {
  @IsString() @MinLength(2) @MaxLength(120) barcode: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsUUID() variantId?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) manufacturerSerials?: string[];
}

export class BindAlternateBarcodeDto {
  @IsUUID() batchItemId: string;
  @IsString() @MinLength(2) @MaxLength(120) scannedBarcode: string;
  @IsOptional() @IsBoolean() saveAlias?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) manufacturerSerials?: string[];
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class MarkShortageDto {
  @Type(() => Number) @IsInt() @Min(1) shortageQty: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class SubstituteBatchItemDto {
  @IsString() @MinLength(2) @MaxLength(120) offeredBarcode: string;
  @IsOptional() @IsString() @MaxLength(200) offeredName?: string;
  @IsOptional() @IsUUID() offeredVariantId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) offeredPrice?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsEnum(['REJECTED', 'ACCEPTED']) decision: 'REJECTED' | 'ACCEPTED';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ConfirmPurchaseItemQtyDto {
  @IsUUID() itemId: string;
  @Type(() => Number) @IsInt() @Min(1) expectedQty: number;
}

export class ConfirmPurchaseDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) cancelledItemIds?: string[];
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmPurchaseItemQtyDto)
  itemQuantities?: ConfirmPurchaseItemQtyDto[];
}

export class ToggleBatchItemCancelDto {
  @IsBoolean() isCancelled: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CreateDirectReceiptDto {
  @IsArray() @ArrayMinSize(1) @IsUUID('4', { each: true }) receiverIds: string[];
  @IsOptional() @IsBoolean() prepareSerialsNow?: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class BlindScanDto {
  @IsString() @MinLength(2) @MaxLength(120) barcode: string;
  @IsOptional() @IsBoolean() confirmExtra?: boolean;
  @IsOptional() @IsBoolean() confirmNotFound?: boolean;
  @IsOptional() @IsString() @MaxLength(120) correctedFromBarcode?: string;
  @IsOptional() @IsString() @MaxLength(60) wrongBarcodeType?: string;
  @IsOptional() @IsString() @MaxLength(500) correctionReason?: string;
}

export class UpdateBatchWaybillDto {
  @IsOptional() @IsString() @MaxLength(120) waybillNo?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ResolveExtraUnitDto {
  @IsEnum(['INCLUDE_IN_WAYBILL', 'LINK_AS_ALTERNATE', 'LINK_AS_SUBSTITUTE', 'ASSIGN_CARD_WORK'])
  action: 'INCLUDE_IN_WAYBILL' | 'LINK_AS_ALTERNATE' | 'LINK_AS_SUBSTITUTE' | 'ASSIGN_CARD_WORK';

  @IsOptional() @IsUUID() targetItemId?: string;
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @IsString() @MaxLength(120) waybillNo?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) costPrice?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class ApproveBatchSubstitutionDto {
  @IsString() @MinLength(2) @MaxLength(120) offeredBarcode: string;
  @IsOptional() @IsString() @MaxLength(200) offeredName?: string;
  @IsOptional() @IsUUID() offeredVariantId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) offeredPrice?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class BindBatchItemBarcodeDto {
  @IsString() @MinLength(2) @MaxLength(120) barcode: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class AddManualBatchItemDto {
  @IsString() @MinLength(2) @MaxLength(120) barcode: string;
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) costPrice?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class AssignOverageSubstituteDto {
  @IsUUID() targetItemId: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class OpenInboundPackageDto {
  @IsString() @MinLength(2) @MaxLength(160) packageBarcode: string;
  @IsOptional() @IsString() @MaxLength(120) packageId?: string;
  @IsOptional() @IsString() @MaxLength(120) waybillNo?: string;
  @IsOptional() @IsBoolean() isWaybillMissing?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) expectedQty?: number;
}

export class AmazonLpnScanDto {
  @IsUUID() inboundPackageId: string;
  @IsOptional() @IsString() @MaxLength(120) lpn?: string;
  @IsOptional() @IsBoolean() withoutLpn?: boolean;
  @IsString() @MinLength(2) @MaxLength(120) barcode: string;
}

export class ReportPackageIssueDto {
  @IsOptional() @IsUUID() inboundPackageId?: string;
  @IsString() @MinLength(2) @MaxLength(120) lpn: string;
  @IsEnum(['DAMAGED', 'MISSING_ITEM', 'EMPTY_BOX', 'WRONG_ITEM'])
  issueType: 'DAMAGED' | 'MISSING_ITEM' | 'EMPTY_BOX' | 'WRONG_ITEM';
  @IsString() @MinLength(2) @MaxLength(500) description: string;
  @IsOptional() @IsArray() @IsString({ each: true }) photoUrls?: string[];
  @IsOptional() @IsUUID() unitId?: string;
}
