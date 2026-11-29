import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RetentionService } from './retention.service';

@Injectable()
export class RetentionWorkerService {
  private readonly logger = new Logger(RetentionWorkerService.name);
  private readonly pollIntervalMs: number;
  private stopping = false;

  constructor(
    private readonly retention: RetentionService,
    config: ConfigService,
  ) {
    this.pollIntervalMs = Number(
      config.get<string>('RETENTION_WORKER_POLL_MS') || 5_000,
    );
  }

  stop() {
    this.stopping = true;
  }

  async run(): Promise<void> {
    this.logger.log('Data retention worker started');
    while (!this.stopping) {
      const processed = await this.retention
        .processNext()
        .catch((error: unknown) => {
          this.logger.error(
            'Unexpected retention worker failure',
            error instanceof Error ? error.stack : String(error),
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
