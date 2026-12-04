import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class MergePartIdsDto {
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  partIds: string[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class SplitPartIdMergeDto {
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}
