import { ConnectorLowRiskMode } from '@contexual/database';
import { IsEnum, IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateConnectorPreferenceDto {
  @IsEnum(ConnectorLowRiskMode)
  lowRiskMode!: ConnectorLowRiskMode;
}

export class ExecuteApprovedActionDto {
  @IsString()
  @MinLength(16)
  executionToken!: string;

  @IsOptional()
  @IsString()
  conversationId?: string;
}
