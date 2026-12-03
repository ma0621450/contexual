import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { OrganizationJoinRequestStatus } from '@contexual/database';

export class AddOrganizationDomainDto {
  @IsString()
  @MaxLength(253)
  domain!: string;
}

export class SetDomainJoinEnabledDto {
  @IsBoolean()
  joinEnabled!: boolean;
}

export class CreateDomainJoinRequestDto {
  @IsString()
  @MinLength(1)
  organizationId!: string;
}

export class RejectDomainJoinRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListDomainJoinRequestsQueryDto {
  @IsOptional()
  @IsEnum(OrganizationJoinRequestStatus)
  status?: OrganizationJoinRequestStatus;
}
