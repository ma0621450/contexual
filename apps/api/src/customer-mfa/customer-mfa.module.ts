import { Module } from '@nestjs/common';
import { CustomerMfaPolicyService } from './customer-mfa-policy.service';
import { CustomerMfaService } from './customer-mfa.service';

@Module({
  providers: [CustomerMfaPolicyService, CustomerMfaService],
  exports: [CustomerMfaPolicyService, CustomerMfaService],
})
export class CustomerMfaModule {}
