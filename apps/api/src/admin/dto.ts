import { ArrayUnique, IsArray, IsBoolean, IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateUserDto {
  @IsEmail() email: string;
  @IsString() @MinLength(2) @MaxLength(120) fullName: string;
  @IsString() @MinLength(12, { message: 'Parola en az 12 karakter olmalıdır' }) @MaxLength(200) password: string;
  @IsArray() @ArrayUnique() @IsUUID('4', { each: true }) roleIds: string[];
}

export class UpdateUserDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) fullName?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @ArrayUnique() @IsUUID('4', { each: true }) roleIds?: string[];
  @IsOptional() @IsString() @MinLength(12, { message: 'Parola en az 12 karakter olmalıdır' }) @MaxLength(200) newPassword?: string;
}

export class CreateRoleDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsArray() @ArrayUnique() @IsString({ each: true }) permissions: string[];
}

export class UpdateRoleDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsArray() @ArrayUnique() @IsString({ each: true }) permissions: string[];
}
