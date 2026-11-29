import { Transform, Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

function trimString({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim() : value;
}

function emptyToUndefined({ value }: { value: unknown }) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export class CreateMcpServerDto {
  @Transform(trimString)
  @IsString()
  @MinLength(2, { message: 'Name must be at least 2 characters' })
  @MaxLength(80, { message: 'Name must be at most 80 characters' })
  name!: string;

  @Transform(trimString)
  @IsUrl(
    { require_tld: false, protocols: ['http', 'https'] },
    { message: 'URL must be a valid http(s) address' },
  )
  url!: string;

  @IsOptional()
  @IsObject({ message: 'Headers must be an object of string values' })
  headers?: Record<string, string>;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  enabledTools?: string[];

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateMcpServerDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(2, { message: 'Name must be at least 2 characters' })
  @MaxLength(80, { message: 'Name must be at most 80 characters' })
  name?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @ValidateIf((_, value) => value !== undefined)
  @IsUrl(
    { require_tld: false, protocols: ['http', 'https'] },
    { message: 'URL must be a valid http(s) address' },
  )
  url?: string;

  /** Pass null to clear stored headers; omit to leave unchanged. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject({ message: 'Headers must be an object of string values' })
  headers?: Record<string, string> | null;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  enabledTools?: string[];

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  enabled?: boolean;
}
