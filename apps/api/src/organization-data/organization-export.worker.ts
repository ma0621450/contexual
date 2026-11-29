import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationExportService } from './organization-export.service';

@Injectable()
export class OrganizationExportWorkerService {
  private readonly logger = new Logger(OrganizationExportWorkerService.name);
  private readonly pollIntervalMs: number;
  private stopping = false;

  constructor(
    private readonly exports: OrganizationExportService,
    config: ConfigService,
  ) {
    this.pollIntervalMs = positive(
      config.get<string>('EXPORT_WORKER_POLL_MS'),
      5_000,
    );
  }

  stop() {
    this.stopping = true;
  }

  async run(): Promise<void> {
    this.logger.log('Organization export worker started');
    while (!this.stopping) {
      const processed = await this.exports
        .processNext()
        .catch((error: unknown) => {
          this.logger.error(
            `Unexpected export worker failure error=${error instanceof Error ? error.name : 'Error'}`,
          );
          return false;
        });
      if (!processed && !this.stopping) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.pollIntervalMs),
        );
      }
    }
  }
}

function positive(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
