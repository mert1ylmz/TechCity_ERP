import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { StoreTransferDirection } from '@prisma/client';

export class CreateFlowTransferDto {
  @IsEnum(StoreTransferDirection)
  direction: StoreTransferDirection;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class TransferScanDto {
  @IsIn(['PREPARE', 'CARRIER', 'RECEIVE'])
  stage: 'PREPARE' | 'CARRIER' | 'RECEIVE';

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  code: string;
}

export class TransferNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class TransferHandoverDto {
  @IsUUID()
  carrierId: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class TransferCompleteReceiveDto {
  @IsUUID()
  targetLocationId: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class TransferCancelDto {
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}
