import {
  MarketplaceChannel,
  MarketplaceInvoiceStatus,
  MarketplaceInvoiceType,
  MarketplaceOrderStatus,
  MarketplacePublishMode,
  MarketplaceReturnStatus,
  MarketplaceSyncJobStatus,
  QcGrade,
} from '@prisma/client';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class CreateMarketplaceAccountDto {
  @IsEnum(MarketplaceChannel)
  channel!: MarketplaceChannel;

  @IsString()
  @IsNotEmpty()
  storeName!: string;

  @IsObject()
  credentials!: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  defaultSafetyStock?: number;

  @IsOptional()
  @IsArray()
  @IsEnum(QcGrade, { each: true })
  defaultAllowedGrades?: QcGrade[];
}

export class UpdateMarketplaceAccountDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  storeName?: string;

  @IsOptional()
  @IsObject()
  credentials?: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  defaultSafetyStock?: number;

  @IsOptional()
  @IsArray()
  @IsEnum(QcGrade, { each: true })
  defaultAllowedGrades?: QcGrade[];

  /** Pazaryerinin bize gönderdiği webhook'lar için Basic Auth kullanıcı adı (Hepsiburada). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  webhookUsername?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  webhookPassword?: string;
}

export class ToggleKillSwitchDto {
  @IsBoolean()
  enabled!: boolean;
}

export class ListMarketplaceJobsQueryDto {
  @IsOptional()
  @IsString()
  accountId?: string;

  @IsOptional()
  @IsEnum(MarketplaceSyncJobStatus)
  status?: MarketplaceSyncJobStatus;

  @IsOptional()
  limit?: string;
}

export class ListMarketplaceLogsQueryDto {
  @IsOptional()
  @IsEnum(MarketplaceChannel)
  channel?: MarketplaceChannel;

  @IsOptional()
  @IsString()
  accountId?: string;

  @IsOptional()
  httpStatus?: string;

  @IsOptional()
  @IsString()
  errorCategory?: string;

  @IsOptional()
  limit?: string;
}

export class RemotePreviewQueryDto {
  @IsOptional()
  page?: string;

  @IsOptional()
  size?: string;

  @IsOptional()
  @IsString()
  status?: string;
}


export class CreateMarketplaceListingDto {
  @IsString()
  @IsNotEmpty()
  accountId!: string;

  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  equivalenceGroupId?: string;

  @IsOptional()
  @IsEnum(MarketplacePublishMode)
  publishMode?: MarketplacePublishMode;

  @IsOptional()
  @IsString()
  externalProductId?: string;

  @IsOptional()
  @IsString()
  externalSku?: string;

  @IsOptional()
  @IsString()
  externalBarcode?: string;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @IsOptional()
  @IsArray()
  @IsEnum(QcGrade, { each: true })
  allowedGrades?: QcGrade[];

  @IsOptional()
  @IsInt()
  @Min(0)
  safetyStock?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minAllowedPrice?: number;

  @IsOptional()
  @IsObject()
  priceRuleJson?: Record<string, unknown>;
}

export class UpdateMarketplaceListingDto {
  @IsOptional()
  @IsEnum(MarketplacePublishMode)
  publishMode?: MarketplacePublishMode;

  @IsOptional()
  @IsString()
  externalProductId?: string;

  @IsOptional()
  @IsString()
  externalSku?: string;

  @IsOptional()
  @IsString()
  externalBarcode?: string;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @IsOptional()
  @IsArray()
  @IsEnum(QcGrade, { each: true })
  allowedGrades?: QcGrade[];

  @IsOptional()
  @IsInt()
  @Min(0)
  safetyStock?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minAllowedPrice?: number | null;

  @IsOptional()
  @IsObject()
  priceRuleJson?: Record<string, unknown> | null;
}

export class SyncPriceDto {
  @IsOptional()
  @IsBoolean()
  forceApprove?: boolean;
}

export class ListMarketplaceOrdersQueryDto {
  @IsOptional()
  @IsString()
  accountId?: string;

  @IsOptional()
  @IsEnum(MarketplaceOrderStatus)
  status?: MarketplaceOrderStatus;

  @IsOptional()
  limit?: string;
}

export class PickOrderUnitDto {
  @IsString()
  @IsNotEmpty()
  erpSerial!: string;
}

export class ShipPackageDto {
  @IsOptional()
  @IsString()
  carrierCode?: string;

  @IsOptional()
  @IsString()
  trackingNumber?: string;

  /** Kendi kargo anlaşmasıyla gönderimde pazaryerine bildirilecek takip linki (ör. idefix). */
  @IsOptional()
  @IsString()
  trackingUrl?: string;
}

export class CancelMarketplaceOrderDto {
  @IsOptional()
  @IsString()
  itemId?: string;

  /** Pazaryerinin tedarik edememe / iptal sebep kodu (ör. Trendyol 500 = Stok tükendi). */
  @IsOptional()
  @IsString()
  reasonCode?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class PushPackageStatusDto {
  @IsIn(['PICKING', 'INVOICED'])
  status!: 'PICKING' | 'INVOICED';

  @IsOptional()
  @IsString()
  invoiceNumber?: string;
}


export class UpsertCategoryMappingDto {
  @IsEnum(MarketplaceChannel)
  channel!: MarketplaceChannel;

  @IsString()
  @IsNotEmpty()
  categoryId!: string;

  @IsString()
  @IsNotEmpty()
  externalCategoryId!: string;

  @IsString()
  @IsNotEmpty()
  externalCategoryPath!: string;

  @IsOptional()
  @IsString()
  shipmentTemplate?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  preparingDay?: number;
}

export class UpsertAttributeMappingItemDto {
  @IsString()
  @IsNotEmpty()
  externalAttributeId!: string;

  @IsString()
  @IsNotEmpty()
  externalAttributeName!: string;

  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @IsOptional()
  @IsString()
  erpAttributeKey?: string;

  @IsOptional()
  @IsString()
  defaultValue?: string;

  @IsOptional()
  @IsObject()
  valueMapJson?: Record<string, string> | null;
}

export class UpsertAttributeMappingsDto {
  @IsArray()
  items!: UpsertAttributeMappingItemDto[];
}

export class UpsertBrandMappingDto {
  @IsEnum(MarketplaceChannel)
  channel!: MarketplaceChannel;

  @IsString()
  @IsNotEmpty()
  brandId!: string;

  @IsString()
  @IsNotEmpty()
  externalBrandId!: string;

  @IsOptional()
  @IsString()
  externalBrandName?: string;
}

export class PublishListingDto {
  @IsOptional()
  @IsBoolean()
  softLaunchZeroStock?: boolean;
}


export class ListMarketplaceReturnsQueryDto {
  @IsOptional()
  @IsString()
  accountId?: string;

  @IsOptional()
  @IsEnum(MarketplaceReturnStatus)
  status?: MarketplaceReturnStatus;

  @IsOptional()
  limit?: string;
}

export class CreateManualReturnDto {
  @IsString()
  @IsNotEmpty()
  accountId!: string;

  @IsString()
  @IsNotEmpty()
  externalClaimId!: string;

  @IsOptional()
  @IsString()
  externalOrderId?: string;

  @IsOptional()
  @IsString()
  reasonCode?: string;

  @IsOptional()
  @IsString()
  reasonText?: string;

  @IsOptional()
  @IsString()
  externalSku?: string;

  @IsOptional()
  @IsString()
  externalBarcode?: string;

  @IsOptional()
  @IsString()
  productName?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;
}

export class ReceiveReturnedUnitDto {
  @IsString()
  @IsNotEmpty()
  erpSerial!: string;
}

export class DecideReturnDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  reasonCode?: string;

  @IsOptional()
  @IsString()
  note?: string;
}


export class ReconcileDriftDto {
  @IsOptional()
  @IsBoolean()
  autoFixStock?: boolean;
}

export class ApprovePreMatchDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  merchantSkus!: string[];
}

export class CreateMarketplaceInvoiceDto {
  @IsString()
  @IsNotEmpty()
  orderId!: string;

  @IsOptional()
  @IsString()
  packageId?: string;

  @IsOptional()
  @IsEnum(MarketplaceInvoiceType)
  invoiceType?: MarketplaceInvoiceType;

  @IsString()
  @IsNotEmpty()
  invoiceNumber!: string;

  @IsOptional()
  @IsString()
  ettn?: string;

  @IsOptional()
  @IsString()
  publicUrl?: string;

  @IsOptional()
  @IsBoolean()
  sendImmediately?: boolean;
}

export class PrepareQuickPublishDto {
  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  equivalenceGroupId?: string;

  @IsOptional()
  @IsString()
  externalCategoryId?: string;

  @IsOptional()
  @IsString()
  externalCategoryPath?: string;

  @IsOptional()
  @IsBoolean()
  fillAllRequired?: boolean;
}

export class QuickPublishDto {
  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  equivalenceGroupId?: string;

  @IsEnum(MarketplacePublishMode)
  publishMode!: MarketplacePublishMode;

  @IsNumber()
  @Min(0.01)
  salePrice!: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  listPrice?: number;

  @IsOptional()
  @IsString()
  externalProductId?: string;

  @IsOptional()
  @IsString()
  externalSku?: string;

  @IsOptional()
  @IsString()
  externalBarcode?: string;

  @IsOptional()
  @IsArray()
  @IsEnum(QcGrade, { each: true })
  allowedGrades?: QcGrade[];

  @IsOptional()
  @IsInt()
  @Min(0)
  safetyStock?: number;

  @IsOptional()
  @IsBoolean()
  softLaunchZeroStock?: boolean;

  @IsOptional()
  @IsString()
  externalBrandId?: string;

  @IsOptional()
  @IsString()
  externalBrandName?: string;

  @IsOptional()
  @IsString()
  externalCategoryId?: string;

  @IsOptional()
  @IsString()
  externalCategoryPath?: string;

  @IsOptional()
  @IsString()
  shipmentTemplate?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  preparingDay?: number;

  @IsOptional()
  @IsObject()
  attributeOverrides?: Record<string, { value?: string; valueId?: string }>;
}

export class BulkQuickPublishDto {
  @IsArray()
  @IsString({ each: true })
  variantIds!: string[];

  @IsOptional()
  @IsBoolean()
  softLaunchZeroStock?: boolean;
}
