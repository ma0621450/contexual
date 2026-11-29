import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateBy,
} from 'class-validator';
import {
  MembershipRole,
  PlanTier,
  PublicShareMaxExpiry,
  PublicSharingPolicy,
} from '@contexual/database';

export class CreateInviteDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'Enter a valid email address' })
  email!: string;

  @IsOptional()
  @IsEnum(MembershipRole, { message: 'Invalid role' })
  role?: MembershipRole;
}

export class UpdateMemberRoleDto {
  @IsEnum(MembershipRole, { message: 'Invalid role' })
  role!: MembershipRole;
}

export class SuspendMemberDto {
  @IsBoolean({ message: 'suspended must be a boolean' })
  suspended!: boolean;
}

export class ChangePlanDto {
  @IsEnum(PlanTier, { message: 'Invalid plan' })
  planTier!: PlanTier;
}

export class SetSpendLimitDto {
  @IsInt({ message: 'Limit must be a whole number of cents' })
  @Min(0, { message: 'Limit cannot be negative' })
  limitCents!: number;
}

export class SetTokenLimitDto {
  @IsInt({ message: 'Token limit must be a whole number' })
  @Min(0, { message: 'Token limit cannot be negative' })
  @Max(1_000_000_000)
  tokenLimit!: number;
}

export class SetOrganizationLimitsDto {
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  monthlySpendLimitCents!: number;

  @IsInt()
  @Min(0)
  @Max(2_000_000_000)
  monthlyTokenLimit!: number;
}

function IsRetentionDays() {
  return ValidateBy({
    name: 'isRetentionDays',
    validator: {
      validate: (value: unknown) =>
        value === null ||
        value === 30 ||
        value === 60 ||
        value === 90 ||
        value === 180 ||
        value === 365,
      defaultMessage: () =>
        'Retention must be never or one of 30, 60, 90, 180, or 365 days',
    },
  });
}

export class UpdateRetentionPolicyDto {
  @IsRetentionDays()
  conversationRetentionDays!: number | null;

  @IsRetentionDays()
  fileRetentionDays!: number | null;
}

export class UpdateSharingPolicyDto {
  @IsEnum(PublicSharingPolicy, { message: 'Invalid sharing policy' })
  policy!: PublicSharingPolicy;

  @IsOptional()
  @IsEnum(PublicShareMaxExpiry, { message: 'Invalid share expiry limit' })
  maxExpiry?: PublicShareMaxExpiry;
}
