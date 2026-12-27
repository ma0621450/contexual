import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { ActionPolicyRegistry } from './action-policy.registry';
import { ApprovalTokenService } from './approval-token.service';
import { ConnectorActionRunner } from './connector-action.runner';
import { ConnectorSupervisionController } from './connector-supervision.controller';
import { ConnectorSupervisionService } from './connector-supervision.service';

@Module({
  imports: [AuditModule, RateLimitModule],
  controllers: [ConnectorSupervisionController],
  providers: [
    ActionPolicyRegistry,
    ApprovalTokenService,
    ConnectorSupervisionService,
    ConnectorActionRunner,
  ],
  exports: [
    ActionPolicyRegistry,
    ApprovalTokenService,
    ConnectorSupervisionService,
    ConnectorActionRunner,
  ],
})
export class ConnectorSupervisionModule {}
