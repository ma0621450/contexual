import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { OrganizationArchiveWriter } from './organization-archive.writer';
import { OrganizationDataController } from './organization-data.controller';
import { OrganizationDataService } from './organization-data.service';
import { OrganizationExportService } from './organization-export.service';
import { OrganizationExportWorkerService } from './organization-export.worker';

@Module({
  imports: [FilesModule],
  controllers: [OrganizationDataController],
  providers: [
    OrganizationDataService,
    OrganizationArchiveWriter,
    OrganizationExportService,
    OrganizationExportWorkerService,
  ],
  exports: [OrganizationExportWorkerService],
})
export class OrganizationDataModule {}
