import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../files/storage.service';
import { writeOrganizationArchive } from './export-archive';
import { PrismaOrganizationExportReader } from './organization-export.source';

@Injectable()
export class OrganizationArchiveWriter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  write(
    job: { id: string; organizationId: string },
    signal?: AbortSignal,
  ): Promise<number> {
    return writeOrganizationArchive(
      this.storage,
      job.organizationId,
      job.id,
      new PrismaOrganizationExportReader(
        this.prisma,
        this.storage,
        job.organizationId,
      ),
      signal,
    );
  }
}
