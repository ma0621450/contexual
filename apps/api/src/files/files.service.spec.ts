import { ConflictException } from '@nestjs/common';
import { FileProcessingStatus, FileVisibility } from '@contexual/database';
import { FilesService } from './files.service';

describe('FilesService lifecycle gating', () => {
  const storage = {
    get: jest.fn(),
  };

  it('blocks downloads until the file is READY', async () => {
    const storedFile = {
      findFirst: jest.fn().mockResolvedValue({
        id: 'file-1',
        organizationId: 'org-1',
        storageKey: 'quarantine/org-1/file-1',
        processingStatus: FileProcessingStatus.SCANNING,
        visibility: FileVisibility.ORGANIZATION,
        ownerUserId: null,
      }),
    };
    const prisma = {
      withTenant: jest.fn(
        (_organizationId: string, operation: (tx: unknown) => unknown) =>
          operation({ storedFile }),
      ),
    };
    const access = {
      captureForUser: jest.fn().mockResolvedValue({ clientId: null }),
    };
    const service = new FilesService(
      prisma as never,
      storage as never,
      access as never,
    );

    await expect(
      service.download('org-1', 'user-1', 'file-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(storage.get).not.toHaveBeenCalled();
  });

  it('searches only the requested client library', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      withTenant: jest.fn(
        (_organizationId: string, operation: (tx: unknown) => unknown) =>
          operation({ storedFile: { findMany } }),
      ),
    };
    const service = new FilesService(
      prisma as never,
      storage as never,
      {
        captureForUser: jest.fn(),
      } as never,
    );

    await service.searchWorkspaceFiles(
      'org-1',
      'user-1',
      'brand guidelines',
      5,
      undefined,
      undefined,
      'nova',
    );

    expect(findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        clientId: 'nova',
        OR: [
          { visibility: FileVisibility.ORGANIZATION },
          { visibility: FileVisibility.USER, ownerUserId: 'user-1' },
        ],
        processingStatus: FileProcessingStatus.READY,
        extractedText: { not: null },
      },
      select: {
        id: true,
        filename: true,
        extractedText: true,
        embedding: true,
      },
      orderBy: { updatedAt: 'desc' },
      take: 80,
    });
  });

  it('queries chat attachments with READY and visibility constraints', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      withTenant: jest.fn(
        (_organizationId: string, operation: (tx: unknown) => unknown) =>
          operation({ storedFile: { findMany } }),
      ),
    };
    const service = new FilesService(
      prisma as never,
      storage as never,
      {
        captureForUser: jest.fn(),
      } as never,
    );

    await expect(
      service.getAttachments('org-1', 'user-1', ['file-1']),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        OR: [
          { visibility: FileVisibility.ORGANIZATION },
          { visibility: FileVisibility.USER, ownerUserId: 'user-1' },
        ],
        clientId: null,
        id: { in: ['file-1'] },
        processingStatus: FileProcessingStatus.READY,
      },
    });
  });
});
