import { Global, Module } from '@nestjs/common';
import { AuditOutboxService } from './audit-outbox.service';
import { AuditService } from './audit.service';

@Global()
@Module({
  providers: [AuditService, AuditOutboxService],
  exports: [AuditService, AuditOutboxService],
})
export class AuditModule {}
