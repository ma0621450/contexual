import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { AiProvider } from '@contexual/database';
import { SUPPORTED_MODEL_IDS } from '../../chat/model-catalog';

export class ConnectProviderDto {
  @IsEnum(AiProvider, { message: 'Invalid provider' })
  provider!: AiProvider;

  /** Required for cloud providers; optional for Ollama (local). */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf((dto: ConnectProviderDto) => dto.provider !== AiProvider.OLLAMA)
  @IsString()
  @MinLength(20, { message: 'The API key looks too short' })
  apiKey!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsIn(SUPPORTED_MODEL_IDS)
  defaultModel?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Enable at least one model' })
  @ArrayUnique()
  @IsString({ each: true })
  @IsIn(SUPPORTED_MODEL_IDS, { each: true })
  enabledModels?: string[];

  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  @IsOptional()
  @IsUrl(
    { require_tld: false, protocols: ['http', 'https'] },
    { message: 'Base URL must be a valid http(s) URL' },
  )
  baseUrl?: string;
}

export class UpdateProviderModelsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Enable at least one model' })
  @ArrayUnique()
  @IsString({ each: true })
  @IsIn(SUPPORTED_MODEL_IDS, { each: true })
  enabledModels!: string[];

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsIn(SUPPORTED_MODEL_IDS)
  defaultModel!: string;
}
