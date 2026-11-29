import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class RequestOrganizationDeletionDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1, { message: 'Enter the organization slug' })
  @MaxLength(64)
  slug!: string;

  @IsString()
  @MinLength(1, { message: 'Enter your current password' })
  @MaxLength(128)
  currentPassword!: string;
}
