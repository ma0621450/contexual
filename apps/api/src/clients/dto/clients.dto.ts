import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsHexColor,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ClientAssetKind, ClientAssignmentRole, ClientBudgetEnforcement, ClientWorkspaceStatus } from '@contexual/database';

function trim(value: unknown) {
  return typeof value === 'string' ? value.trim() : value;
}

export class CreateClientDto {
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @Transform(({ value }) => trim(value))
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @Transform(({ value }) => trim(value))
  @IsString()
  @MaxLength(64)
  referenceCode?: string;
}

export class UpdateClientDto {
  @IsOptional()
  @Transform(({ value }) => trim(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(64)
  referenceCode?: string | null;
}

export class ListClientsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsEnum(ClientWorkspaceStatus)
  status?: ClientWorkspaceStatus;
}

export class SetActiveClientDto {
  @ValidateIf((_, value) => value !== null)
  @IsString()
  clientId!: string | null;
}

export class AssignClientDto {
  @IsString()
  userId!: string;

  @IsEnum(ClientAssignmentRole)
  role!: ClientAssignmentRole;
}

export class UpdateBrandDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  displayName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  website?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsHexColor()
  primaryColor?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsHexColor()
  secondaryColor?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  typeface?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  tone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  writingStyle?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  preferredVocabulary?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  phrasesToAvoid?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  audience?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  customInstructions?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  goodExamples?: string | null;
}

export class UpdateModelPolicyDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  allowedModelIds!: string[];

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  defaultModel?: string | null;
}

export class UpdateBudgetDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  monthlyLimitCents?: number | null;

  @IsOptional()
  @IsEnum(ClientBudgetEnforcement)
  enforcement?: ClientBudgetEnforcement;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  warningPercentages?: number[];
}

export class UsageRangeDto {
  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  to?: string;
}

export class UploadAssetDto {
  @IsOptional()
  @IsEnum(ClientAssetKind)
  kind?: ClientAssetKind;
}
