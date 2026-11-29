import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { RetentionService } from './retention.service';
import { RetentionWorkerService } from './retention-worker.service';

@Module({
  imports: [FilesModule],
  providers: [RetentionService, RetentionWorkerService],
  exports: [RetentionService, RetentionWorkerService],
})
export class RetentionModule {}
