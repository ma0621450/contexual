import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { GoogleDriveAdapter } from './adapters/google-drive.adapter';
import { ConnectorSyncWorkerService } from './connector-sync.worker';
import { ConnectorsController } from './connectors.controller';
import { ConnectorsService } from './connectors.service';
import { ConnectorOAuthService } from './oauth.service';
import { ConnectorRegistry } from './registry';

@Module({
  imports: [AuditModule, FilesModule],
  controllers: [ConnectorsController],
  providers: [
    GoogleDriveAdapter,
    ConnectorRegistry,
    ConnectorOAuthService,
    ConnectorsService,
    ConnectorSyncWorkerService,
  ],
  exports: [ConnectorsService, ConnectorSyncWorkerService, ConnectorRegistry],
})
export class ConnectorsModule {}
