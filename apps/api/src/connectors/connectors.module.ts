import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FilesModule } from '../files/files.module';
import { GoogleCalendarAdapter } from './adapters/google-calendar.adapter';
import { GoogleDriveAdapter } from './adapters/google-drive.adapter';
import { GoogleGmailAdapter } from './adapters/google-gmail.adapter';
import { GithubAdapter } from './adapters/github.adapter';
import { ConnectorSyncWorkerService } from './connector-sync.worker';
import { ConnectorsController } from './connectors.controller';
import { ConnectorsService } from './connectors.service';
import { GoogleOAuthClient } from './google-oauth.client';
import { GithubOAuthClient } from './github-oauth.client';
import { ConnectorOAuthService } from './oauth.service';
import { ConnectorRegistry } from './registry';

@Module({
  imports: [AuditModule, FilesModule],
  controllers: [ConnectorsController],
  providers: [
    GoogleOAuthClient,
    GithubOAuthClient,
    GoogleDriveAdapter,
    GoogleGmailAdapter,
    GoogleCalendarAdapter,
    GithubAdapter,
    ConnectorRegistry,
    ConnectorOAuthService,
    ConnectorsService,
    ConnectorSyncWorkerService,
  ],
  exports: [
    ConnectorsService,
    ConnectorSyncWorkerService,
    ConnectorRegistry,
    GoogleDriveAdapter,
    GoogleGmailAdapter,
    GoogleCalendarAdapter,
    GithubAdapter,
    GithubOAuthClient,
  ],
})
export class ConnectorsModule {}
