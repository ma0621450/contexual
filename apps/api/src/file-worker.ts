import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { validateRuntimeConfig } from './config/runtime-config';
import { ConnectorSyncWorkerService } from './connectors/connector-sync.worker';
import { FileProcessingWorkerService } from './files/file-processing-worker.service';
import { AuditOutboxService } from './audit/audit-outbox.service';
import { EmailOutboxProcessorService } from './mail/email-outbox-processor.service';
import { OrganizationExportWorkerService } from './organization-data/organization-export.worker';
import { RetentionWorkerService } from './retention/retention-worker.service';

async function bootstrap() {
  validateRuntimeConfig();
  const app = await NestFactory.createApplicationContext(AppModule);
  const fileWorker = app.get(FileProcessingWorkerService);
  const emailWorker = app.get(EmailOutboxProcessorService);
  const auditWorker = app.get(AuditOutboxService);
  const retentionWorker = app.get(RetentionWorkerService);
  const exportWorker = app.get(OrganizationExportWorkerService);
  const connectorWorker = app.get(ConnectorSyncWorkerService);
  const shutdown = () => {
    fileWorker.stop();
    emailWorker.stop();
    auditWorker.stop();
    retentionWorker.stop();
    exportWorker.stop();
    connectorWorker.stop();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    await Promise.all([
      fileWorker.run(),
      emailWorker.run(),
      auditWorker.run(),
      retentionWorker.run(),
      exportWorker.run(),
      connectorWorker.run(),
    ]);
  } finally {
    await app.close();
  }
}

void bootstrap();
