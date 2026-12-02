import { Module } from '@nestjs/common';
import { OrganizationMfaController } from '../customer-mfa/organization-mfa.controller';
import { OrganizationMfaPolicyService } from '../customer-mfa/organization-mfa-policy.service';
import { RetentionModule } from '../retention/retention.module';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';

@Module({
  imports: [RetentionModule],
  controllers: [MembersController, OrganizationMfaController],
  providers: [MembersService, OrganizationMfaPolicyService],
})
export class MembersModule {}
