import { readFileSync } from 'fs';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Readable } from 'stream';
import { fromBuffer, type Entry } from 'yauzl';
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiProvider,
  FileProcessingStatus,
  MembershipRole,
  MemoryScope,
  MessageRole,
  OrganizationDeletionStatus,
  OrganizationExportJobStatus,
  createPrismaClient,
} from '@contexual/database';
import { StorageService } from '../files/storage.service';
import { exportObjectKey } from './export-key';
import { OrganizationArchiveWriter } from './organization-archive.writer';
import { OrganizationDataService } from './organization-data.service';
import { OrganizationExportService } from './organization-export.service';

const databaseUrl = loadDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('organization export worker against PostgreSQL', () => {
  jest.setTimeout(120_000);
  const client = createPrismaClient();
  const prisma = Object.assign(client, {
    withTenant<T>(
      organizationId: string,
      operation: (tx: typeof client) => Promise<T>,
    ) {
      return client.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT set_config('app.organization_id', ${organizationId}, true)
        `;
        return operation(tx as typeof client);
      });
    },
  });
  const suffix = `${Date.now().toString(36)}${Math.random().toString(16).slice(2, 8)}`;
  const orgA = `expora${suffix}`;
  const orgB = `exporb${suffix}`;
  const orgMissing = `exporm${suffix}`;
  const orgStale = `expors${suffix}`;
  const orgPending = `exporp${suffix}`;
  const adminA = `expadmina${suffix}`;
  const memberA = `expmembera${suffix}`;
  const adminB = `expadminb${suffix}`;
  const jobA = `expjoba${suffix}`;
  const jobB = `expjobb${suffix}`;
  const jobMissing = `expjobm${suffix}`;
  const jobStale = `expjobs${suffix}`;
  const jobPending = `expjobp${suffix}`;
  const fileReady = `expfilea${suffix}`;
  const fileSkipped = `expfiles${suffix}`;
  const fileMissing = `expfilem${suffix}`;
  const conversationA = `expconva${suffix}`;
  const conversationMember = `expconvm${suffix}`;
  const conversationB = `expconvb${suffix}`;
  const messageParent = `expmsgp${suffix}`;
  const messageChild = `expmsgc${suffix}`;
  const orgIds = [orgA, orgB, orgMissing, orgStale, orgPending];
  const userIds = [adminA, memberA, adminB];
  const secret = (name: string) => `${name}_${suffix}`;
  const readyBytes = Buffer.from(`READY_FILE_BYTES_${suffix}`);
  let uploadDir = '';
  let storage: StorageService;
  let exports: OrganizationExportService;
  let requests: OrganizationDataService;

  beforeAll(async () => {
    uploadDir = await fs.mkdtemp(join(tmpdir(), 'contexual-export-pg-'));
    storage = new StorageService({
      get: (key: string) =>
        key === 'LOCAL_UPLOAD_DIR' ? uploadDir : undefined,
    } as ConfigService);
    const archives = new OrganizationArchiveWriter(prisma as never, storage);
    exports = new OrganizationExportService(
      prisma as never,
      storage,
      archives,
      { get: () => undefined } as unknown as ConfigService,
    );
    requests = new OrganizationDataService(prisma as never);
    const now = Date.now();
    await prisma.user.createMany({
      data: [
        {
          id: adminA,
          email: `${adminA}@export.test`,
          name: 'Admin A',
          passwordHash: secret('SECRET_PASSWORD_HASH'),
        },
        {
          id: memberA,
          email: `${memberA}@export.test`,
          name: 'Member A',
          passwordHash: secret('SECRET_MEMBER_PASSWORD'),
        },
        {
          id: adminB,
          email: `${adminB}@export.test`,
          name: 'Admin B',
          passwordHash: secret('SECRET_OTHER_PASSWORD'),
        },
      ],
    });
    await prisma.organization.createMany({
      data: [
        {
          id: orgA,
          name: `Organization A ${suffix}`,
          slug: orgA,
          conversationRetentionDays: 30,
          fileRetentionDays: 90,
          stripeCustomerId: secret('SECRET_STRIPE'),
        },
        { id: orgB, name: `Organization B ${suffix}`, slug: orgB },
        {
          id: orgMissing,
          name: `Organization Missing ${suffix}`,
          slug: orgMissing,
        },
        { id: orgStale, name: `Organization Stale ${suffix}`, slug: orgStale },
        {
          id: orgPending,
          name: `Organization Pending ${suffix}`,
          slug: orgPending,
        },
      ],
    });
    await prisma.membership.createMany({
      data: [
        { userId: adminA, organizationId: orgA, role: MembershipRole.ADMIN },
        { userId: memberA, organizationId: orgA, role: MembershipRole.MEMBER },
        {
          userId: adminA,
          organizationId: orgMissing,
          role: MembershipRole.ADMIN,
        },
        {
          userId: adminA,
          organizationId: orgStale,
          role: MembershipRole.ADMIN,
        },
        {
          userId: adminA,
          organizationId: orgPending,
          role: MembershipRole.ADMIN,
        },
        { userId: adminB, organizationId: orgB, role: MembershipRole.ADMIN },
      ],
    });
    await prisma.refreshToken.create({
      data: {
        userId: adminA,
        tokenHash: secret('SECRET_REFRESH_TOKEN'),
        expiresAt: new Date(now + 86_400_000),
      },
    });
    await prisma.organizationProvider.create({
      data: {
        organizationId: orgA,
        provider: AiProvider.OPENAI,
        apiKeyCiphertext: secret('SECRET_CIPHERTEXT'),
        apiKeyIv: secret('SECRET_IV'),
        defaultModel: 'gpt-test',
        enabledModels: ['gpt-test'],
        connectedById: adminA,
      },
    });
    await prisma.invite.create({
      data: {
        organizationId: orgA,
        email: `invited-${suffix}@export.test`,
        role: MembershipRole.MEMBER,
        token: secret('SECRET_INVITE_TOKEN'),
        emailProofHash: secret('SECRET_EMAIL_PROOF'),
        invitedById: adminA,
        expiresAt: new Date(now + 86_400_000),
      },
    });
    const folder = await prisma.chatFolder.create({
      data: {
        organizationId: orgA,
        userId: adminA,
        name: `Folder ${suffix}`,
      },
    });
    await prisma.conversation.createMany({
      data: [
        {
          id: conversationA,
          organizationId: orgA,
          userId: adminA,
          title: `Admin conversation ${suffix}`,
          provider: AiProvider.OPENAI,
          model: 'gpt-test',
          folderId: folder.id,
          instructions: `Instructions ${suffix}`,
          isShared: true,
          shareToken: secret('SECRET_SHARE_TOKEN'),
        },
        {
          id: conversationMember,
          organizationId: orgA,
          userId: memberA,
          title: `Member conversation ${suffix}`,
          provider: AiProvider.OPENAI,
          model: 'gpt-test',
        },
        {
          id: conversationB,
          organizationId: orgB,
          userId: adminB,
          title: `OTHER_ORG_CONVERSATION_${suffix}`,
          provider: AiProvider.OPENAI,
          model: 'gpt-test',
        },
      ],
    });
    await prisma.message.create({
      data: {
        id: messageParent,
        conversationId: conversationA,
        role: MessageRole.USER,
        content: `Parent message ${suffix}`,
      },
    });
    await prisma.message.create({
      data: {
        id: messageChild,
        conversationId: conversationA,
        parentId: messageParent,
        role: MessageRole.ASSISTANT,
        content: `Child message ${suffix}`,
        metadata: {
          feedback: 'up',
          shareToken: secret('SECRET_MESSAGE_TOKEN'),
        },
      },
    });
    await prisma.memory.createMany({
      data: [
        {
          organizationId: orgA,
          userId: null,
          scope: MemoryScope.ORGANIZATION,
          title: 'Org memory',
          content: `ORG_MEMORY_OK_${suffix}`,
        },
        {
          organizationId: orgA,
          userId: memberA,
          scope: MemoryScope.USER,
          title: 'User memory',
          content: secret('SECRET_USER_MEMORY'),
        },
      ],
    });
    await prisma.storedFile.createMany({
      data: [
        {
          id: fileReady,
          organizationId: orgA,
          uploadedById: adminA,
          filename: `brief-${suffix}.txt`,
          mimeType: 'text/plain',
          sizeBytes: readyBytes.length,
          storageKey: `clean/${orgA}/${fileReady}`,
          processingStatus: FileProcessingStatus.READY,
          extractedText: secret('SECRET_EXTRACTED_TEXT'),
          embedding: { vector: secret('SECRET_EMBEDDING') },
        },
        {
          id: fileSkipped,
          organizationId: orgA,
          uploadedById: adminA,
          filename: `skipped-${suffix}.txt`,
          mimeType: 'text/plain',
          sizeBytes: 4,
          storageKey: `quarantine/${orgA}/${fileSkipped}`,
          processingStatus: FileProcessingStatus.PENDING_SCAN,
          failureMessage: secret('SECRET_FAILURE'),
        },
        {
          id: fileMissing,
          organizationId: orgMissing,
          uploadedById: adminA,
          filename: 'missing.txt',
          mimeType: 'text/plain',
          sizeBytes: 4,
          storageKey: `clean/${orgMissing}/${fileMissing}`,
          processingStatus: FileProcessingStatus.READY,
        },
      ],
    });
    await storage.put(`clean/${orgA}/${fileReady}`, readyBytes, 'text/plain');
    await prisma.usageLog.create({
      data: {
        organizationId: orgA,
        userId: adminA,
        conversationId: conversationA,
        provider: AiProvider.OPENAI,
        model: `usage-model-${suffix}`,
        promptTokens: 11,
        completionTokens: 7,
        estimatedCostCents: 3,
      },
    });
    await prisma.auditLog.create({
      data: {
        organizationId: orgA,
        actorId: adminA,
        action: 'member.invited',
        details: {
          note: `visible-audit-${suffix}`,
          shareToken: secret('SECRET_AUDIT_TOKEN'),
        },
      },
    });
    const scheduledFor = new Date(now + 7 * 86_400_000);
    await prisma.organizationDeletionRequest.create({
      data: {
        organizationId: orgA,
        requestedById: adminA,
        status: OrganizationDeletionStatus.SCHEDULED,
        scheduledFor,
        runAfter: scheduledFor,
        confirmationHash: secret('SECRET_DELETION_HASH'),
      },
    });
    await prisma.organizationExportJob.createMany({
      data: [
        {
          id: jobA,
          organizationId: orgA,
          requestedById: adminA,
          createdAt: new Date(now - 40_000),
          runAfter: new Date(now - 60_000),
        },
        {
          id: jobMissing,
          organizationId: orgMissing,
          requestedById: adminA,
          maxAttempts: 1,
          createdAt: new Date(now - 30_000),
          runAfter: new Date(now - 60_000),
        },
        {
          id: jobB,
          organizationId: orgB,
          requestedById: adminB,
          createdAt: new Date(now - 20_000),
          runAfter: new Date(now - 60_000),
        },
        {
          id: jobStale,
          organizationId: orgStale,
          requestedById: adminA,
          status: OrganizationExportJobStatus.PROCESSING,
          attempts: 1,
          lockedAt: new Date(now - 11 * 60_000),
          lockedBy: 'dead-worker',
          createdAt: new Date(now - 10_000),
          runAfter: new Date(now - 60_000),
        },
        {
          id: jobPending,
          organizationId: orgPending,
          requestedById: adminA,
          runAfter: new Date(now + 86_400_000),
        },
      ],
    });
    await prisma.$executeRawUnsafe(`
      DO $$ BEGIN
        CREATE ROLE contexual_org_data_rls_tester NOLOGIN NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await prisma.$executeRawUnsafe(
      'GRANT USAGE ON SCHEMA public TO contexual_org_data_rls_tester',
    );
    await prisma.$executeRawUnsafe(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "OrganizationExportJob" TO contexual_org_data_rls_tester',
    );

    // Discovery reads the whole queue. Scope it to this fixture so a worker
    // test cannot claim export jobs that already exist in the development
    // database. Mutations still run through withTenant and include organizationId.
    const originalFindMany = prisma.organizationExportJob.findMany.bind(
      prisma.organizationExportJob,
    ) as typeof prisma.organizationExportJob.findMany;
    const originalFindFirst = prisma.organizationExportJob.findFirst.bind(
      prisma.organizationExportJob,
    ) as typeof prisma.organizationExportJob.findFirst;
    jest
      .spyOn(prisma.organizationExportJob, 'findMany')
      .mockImplementation((args) =>
        originalFindMany({
          ...args,
          where: {
            AND: [args?.where ?? {}, { organizationId: { in: orgIds } }],
          },
        }),
      );
    jest
      .spyOn(prisma.organizationExportJob, 'findFirst')
      .mockImplementation((args) =>
        originalFindFirst({
          ...args,
          where: {
            AND: [args?.where ?? {}, { organizationId: { in: orgIds } }],
          },
        }),
      );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    if (uploadDir) await fs.rm(uploadDir, { recursive: true, force: true });
  });

  it('does not treat the superuser connection as proof of row level security', async () => {
    const configured = await prisma.$queryRaw<
      Array<{ rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname = current_user
    `;
    expect(configured[0]?.rolbypassrls).toBe(true);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'SET LOCAL ROLE contexual_org_data_rls_tester',
      );
      await tx.$executeRaw`
        SELECT set_config('app.organization_id', ${orgA}, true)
      `;
      const acting = await tx.$queryRaw<
        Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
      >`
        SELECT rolname, rolsuper, rolbypassrls
        FROM pg_roles
        WHERE rolname = current_user
      `;
      expect(acting[0]).toMatchObject({
        rolname: 'contexual_org_data_rls_tester',
        rolsuper: false,
        rolbypassrls: false,
      });
      const visible = await tx.organizationExportJob.findMany({
        where: { id: { in: [jobA, jobB] } },
      });
      expect(visible.map((job) => job.id)).toEqual([jobA]);
      const crossed = await tx.organizationExportJob.updateMany({
        where: { id: jobB },
        data: { lastError: 'crossed tenants' },
      });
      expect(crossed.count).toBe(0);
      await tx.$executeRawUnsafe('SAVEPOINT export_rls_insert');
      await expect(
        tx.organizationExportJob.create({
          data: {
            organizationId: orgB,
            requestedById: adminB,
            status: OrganizationExportJobStatus.FAILED,
            runAfter: new Date(),
          },
        }),
      ).rejects.toThrow(/row-level security/i);
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT export_rls_insert');
    });

    const untouched = await prisma.organizationExportJob.findUnique({
      where: { id: jobB },
    });
    expect(untouched?.lastError).toBeNull();
    expect(untouched?.status).toBe(OrganizationExportJobStatus.PENDING);
  });

  it('exports one organization, recovers failures, and expires the archive', async () => {
    expect(await exports.processNext()).toBe(true);
    const ready = await prisma.organizationExportJob.findUniqueOrThrow({
      where: { id: jobA },
    });
    expect(ready.status).toBe(OrganizationExportJobStatus.READY);
    expect(ready.storageKey).toBe(exportObjectKey(orgA, jobA));
    expect(ready.completedAt).toBeTruthy();
    const ttl =
      (ready.expiresAt?.getTime() ?? 0) - (ready.completedAt?.getTime() ?? 0);
    expect(ttl).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(ttl).toBeLessThan(25 * 60 * 60 * 1000);
    const zip = await storage.get(ready.storageKey ?? '');
    expect(ready.byteSize).toBe(BigInt(zip.length));
    const entries = await unzip(zip);
    const packed = [...entries.values()].join('\n');
    expect(entries.get('README.txt')).toContain('User-scoped memories');
    expect(entries.get('organization.json')).toContain(
      `Organization A ${suffix}`,
    );
    expect(entries.get('settings/sharing-and-retention.json')).toContain(
      '"conversationRetentionDays":30',
    );
    expect(entries.get('members.json')).toContain(`${memberA}@export.test`);
    expect(entries.get('invites.json')).toContain(
      `invited-${suffix}@export.test`,
    );
    expect(entries.get('settings/providers.json')).toContain('OPENAI');
    expect(entries.get('settings/sharing-and-retention.json')).toContain(
      '"fileRetentionDays":90',
    );
    expect(entries.get('folders/folders.json')).toContain(`Folder ${suffix}`);
    const conversation = JSON.parse(
      entries.get(`conversations/${conversationA}.json`) ?? '{}',
    ) as {
      conversation: { isShared: boolean };
      messages: Array<{ id: string; parentId: string | null; content: string }>;
    };
    expect(conversation.conversation.isShared).toBe(true);
    expect(conversation.messages.map((message) => message.id)).toEqual([
      messageParent,
      messageChild,
    ]);
    expect(conversation.messages[1]?.parentId).toBe(messageParent);
    expect(entries.get('conversations/index.json')).toContain(
      conversationMember,
    );
    expect(entries.get('memories/organization-memories.json')).toContain(
      `ORG_MEMORY_OK_${suffix}`,
    );
    expect(entries.get(`files/objects/${fileReady}/brief-${suffix}.txt`)).toBe(
      readyBytes.toString('utf8'),
    );
    const files = JSON.parse(entries.get('files/index.json') ?? '{}') as {
      skipped: Array<{ id: string; reason: string }>;
    };
    expect(files.skipped).toEqual([
      expect.objectContaining({ id: fileSkipped, reason: 'not_ready' }),
    ]);
    expect(entries.get('usage/logs.jsonl')).toContain(`usage-model-${suffix}`);
    expect(entries.get('usage/summary.json')).toContain('"promptTokens":11');
    expect(entries.get('audit/logs.jsonl')).toContain(
      `visible-audit-${suffix}`,
    );
    for (const hidden of [
      'SECRET_PASSWORD_HASH',
      'SECRET_REFRESH_TOKEN',
      'SECRET_CIPHERTEXT',
      'SECRET_IV',
      'SECRET_INVITE_TOKEN',
      'SECRET_EMAIL_PROOF',
      'SECRET_SHARE_TOKEN',
      'SECRET_MESSAGE_TOKEN',
      'SECRET_USER_MEMORY',
      'SECRET_EXTRACTED_TEXT',
      'SECRET_EMBEDDING',
      'SECRET_FAILURE',
      'SECRET_AUDIT_TOKEN',
      'SECRET_STRIPE',
      'SECRET_DELETION_HASH',
      'OTHER_ORG_CONVERSATION',
      `clean/${orgA}`,
      `quarantine/${orgA}`,
    ]) {
      expect(packed).not.toContain(hidden);
    }
    const view = await requests.getExport(orgA, adminA);
    expect(JSON.stringify(view)).not.toContain('exports/');
    const deletion = await prisma.organizationDeletionRequest.findFirst({
      where: { organizationId: orgA },
    });
    expect(deletion?.status).toBe(OrganizationDeletionStatus.SCHEDULED);

    expect(await exports.processNext()).toBe(true);
    const missing = await prisma.organizationExportJob.findUniqueOrThrow({
      where: { id: jobMissing },
    });
    expect(missing.status).toBe(OrganizationExportJobStatus.FAILED);
    expect(missing.lastError).toBe('source_file_unreadable');
    await expect(
      storage.exists(exportObjectKey(orgMissing, jobMissing)),
    ).resolves.toBe(false);

    expect(await exports.processNext()).toBe(true);
    const other = await prisma.organizationExportJob.findUniqueOrThrow({
      where: { id: jobB },
    });
    expect(other.status).toBe(OrganizationExportJobStatus.READY);
    const otherZip = await unzip(await storage.get(other.storageKey ?? ''));
    const otherPacked = [...otherZip.values()].join('\n');
    expect(otherPacked).toContain(`OTHER_ORG_CONVERSATION_${suffix}`);
    expect(otherPacked).not.toContain(`Organization A ${suffix}`);
    expect(otherPacked).not.toContain(`ORG_MEMORY_OK_${suffix}`);

    expect(await exports.processNext()).toBe(true);
    const recovered = await prisma.organizationExportJob.findUniqueOrThrow({
      where: { id: jobStale },
    });
    expect(recovered.status).toBe(OrganizationExportJobStatus.READY);
    expect(recovered.attempts).toBe(2);
    expect(recovered.lastError).toBeNull();

    const download = await exports.openDownload(orgA, adminA, jobA);
    expect(download.headers['Content-Disposition']).toBe(
      'attachment; filename="organization-export.zip"',
    );
    expect(download.headers['Content-Type']).toBe('application/zip');
    expect(JSON.stringify(download.headers)).not.toContain(
      ready.storageKey ?? '',
    );
    const streamed = await readStream(download.stream);
    expect(streamed.length).toBe(zip.length);
    await expect(
      exports.openDownload(orgA, memberA, jobA),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      exports.openDownload(orgB, adminB, jobA),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      exports.openDownload(orgPending, adminA, jobPending),
    ).rejects.toBeInstanceOf(ConflictException);
    await prisma.membership.update({
      where: {
        userId_organizationId: { userId: adminA, organizationId: orgA },
      },
      data: { role: MembershipRole.MEMBER },
    });
    await expect(
      exports.openDownload(orgA, adminA, jobA),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await prisma.membership.update({
      where: {
        userId_organizationId: { userId: adminA, organizationId: orgA },
      },
      data: { role: MembershipRole.ADMIN, suspended: true },
    });
    await expect(
      exports.openDownload(orgA, adminA, jobA),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await prisma.membership.update({
      where: {
        userId_organizationId: { userId: adminA, organizationId: orgA },
      },
      data: { suspended: false },
    });
    expect(
      await prisma.auditLog.count({
        where: {
          organizationId: orgA,
          action: 'organization.export_downloaded',
        },
      }),
    ).toBe(1);

    await prisma.organizationExportJob.update({
      where: { id: jobA },
      data: {
        expiresAt: new Date(Date.now() - 1000),
        runAfter: new Date(Date.now() - 1000),
      },
    });
    await expect(
      exports.openDownload(orgA, adminA, jobA),
    ).rejects.toBeInstanceOf(GoneException);
    expect(await exports.processNext()).toBe(true);
    const expired = await prisma.organizationExportJob.findUniqueOrThrow({
      where: { id: jobA },
    });
    expect(expired.status).toBe(OrganizationExportJobStatus.EXPIRED);
    expect(expired.storageKey).toBeNull();
    expect(expired.byteSize).toBe(ready.byteSize);
    await expect(storage.exists(exportObjectKey(orgA, jobA))).resolves.toBe(
      false,
    );
    await expect(
      exports.openDownload(orgA, adminA, jobA),
    ).rejects.toBeInstanceOf(ConflictException);

    await storage.remove(other.storageKey ?? '');
    await prisma.organizationExportJob.update({
      where: { id: jobB },
      data: {
        expiresAt: new Date(Date.now() - 1000),
        runAfter: new Date(Date.now() - 1000),
      },
    });
    expect(await exports.processNext()).toBe(true);
    expect(
      (
        await prisma.organizationExportJob.findUniqueOrThrow({
          where: { id: jobB },
        })
      ).status,
    ).toBe(OrganizationExportJobStatus.EXPIRED);

    await prisma.organizationExportJob.update({
      where: { id: jobStale },
      data: {
        expiresAt: new Date(Date.now() - 1000),
        runAfter: new Date(Date.now() - 1000),
      },
    });
    jest.spyOn(storage, 'remove').mockRejectedValueOnce(new Error('disk'));
    expect(await exports.processNext()).toBe(true);
    const blocked = await prisma.organizationExportJob.findUniqueOrThrow({
      where: { id: jobStale },
    });
    expect(blocked.status).toBe(OrganizationExportJobStatus.READY);
    expect(blocked.storageKey).toBe(exportObjectKey(orgStale, jobStale));
    expect(blocked.lastError).toBe('storage_cleanup_failed');
    await prisma.organizationExportJob.update({
      where: { id: jobStale },
      data: { runAfter: new Date(Date.now() - 1000) },
    });
    expect(await exports.processNext()).toBe(true);
    expect(
      (
        await prisma.organizationExportJob.findUniqueOrThrow({
          where: { id: jobStale },
        })
      ).status,
    ).toBe(OrganizationExportJobStatus.EXPIRED);
    expect(
      await prisma.organizationDeletionRequest.count({
        where: {
          organizationId: orgA,
          status: OrganizationDeletionStatus.SCHEDULED,
        },
      }),
    ).toBe(1);
  });
});

function readStream(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function unzip(buffer: Buffer): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zipfile) => {
      if (error || !zipfile) {
        reject(error ?? new Error('zip missing'));
        return;
      }
      const entries = new Map<string, string>();
      zipfile.on('entry', (entry: Entry) => {
        if (entry.fileName.endsWith('/')) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            reject(streamError ?? new Error('entry stream missing'));
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
            zipfile.readEntry();
          });
          stream.on('error', reject);
        });
      });
      zipfile.on('end', () => resolve(entries));
      zipfile.on('error', reject);
      zipfile.readEntry();
    });
  });
}

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const envFile = readFileSync(
      join(__dirname, '../../../../packages/database/.env'),
      'utf8',
    );
    const match = envFile.match(/^DATABASE_URL="?([^"\r\n]+)"?/m);
    if (match?.[1]) {
      process.env.DATABASE_URL = match[1];
      return match[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}
