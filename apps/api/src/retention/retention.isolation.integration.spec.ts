import { readFileSync } from 'fs';
import { join } from 'path';
import { AiProvider, createPrismaClient } from '@contexual/database';
import { RetentionService } from './retention.service';

const databaseUrl = loadDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('retention isolation against PostgreSQL', () => {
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
  const service = new RetentionService(
    prisma as never,
    {
      remove: () => undefined,
    } as never,
  );
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const userId = `ret-user-${suffix}`;
  const orgA = `ret-org-a-${suffix}`;
  const orgB = `ret-org-b-${suffix}`;
  const conversationA = `ret-chat-a-${suffix}`;
  const conversationB = `ret-chat-b-${suffix}`;
  const crossedJobId = `ret-job-${suffix}`;
  const orgBJobId = `ret-job-b-${suffix}`;

  beforeAll(async () => {
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await prisma.user.create({
      data: {
        id: userId,
        email: `${suffix}@retention.test`,
        passwordHash: 'not-a-real-hash',
        name: 'Retention test',
      },
    });
    await prisma.organization.create({
      data: {
        id: orgA,
        name: 'Retention A',
        slug: `retention-a-${suffix}`,
        conversationRetentionDays: 30,
      },
    });
    await prisma.organization.create({
      data: {
        id: orgB,
        name: 'Retention B',
        slug: `retention-b-${suffix}`,
      },
    });
    await prisma.conversation.createMany({
      data: [
        {
          id: conversationA,
          organizationId: orgA,
          userId,
          provider: AiProvider.OPENAI,
          model: 'test-model',
          lastActivityAt: old,
        },
        {
          id: conversationB,
          organizationId: orgB,
          userId,
          provider: AiProvider.OPENAI,
          model: 'test-model',
          lastActivityAt: old,
        },
      ],
    });
    await prisma.dataRetentionJob.createMany({
      data: [
        {
          id: crossedJobId,
          organizationId: orgA,
          targetType: 'CONVERSATION',
          targetId: conversationB,
          status: 'PENDING',
        },
        {
          id: orgBJobId,
          organizationId: orgB,
          targetType: 'CONVERSATION',
          targetId: conversationB,
          status: 'PENDING',
        },
      ],
    });
    await prisma.$executeRawUnsafe(`
      DO $$ BEGIN
        CREATE ROLE contexual_retention_rls_tester NOLOGIN NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await prisma.$executeRawUnsafe(
      'GRANT USAGE ON SCHEMA public TO contexual_retention_rls_tester',
    );
    await prisma.$executeRawUnsafe(
      'GRANT SELECT, UPDATE, DELETE ON TABLE "DataRetentionJob" TO contexual_retention_rls_tester',
    );

    const original = prisma.organization.findMany.bind(
      prisma.organization,
    ) as typeof prisma.organization.findMany;
    jest
      .spyOn(prisma.organization, 'findMany')
      .mockImplementation((args: Parameters<typeof original>[0]) =>
        original({
          ...args,
          where: {
            AND: [args?.where ?? {}, { id: { in: [orgA, orgB] } }],
          },
        }),
      );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.organization.deleteMany({
      where: { id: { in: [orgA, orgB] } },
    });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it('hides another organization job when the database role cannot bypass RLS', async () => {
    const configured = await prisma.$queryRaw<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT rolname, rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname = current_user
    `;
    expect(configured[0]?.rolname).toBeTruthy();

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'SET LOCAL ROLE contexual_retention_rls_tester',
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
        rolname: 'contexual_retention_rls_tester',
        rolsuper: false,
        rolbypassrls: false,
      });
      const visible = await tx.dataRetentionJob.findMany({
        where: { id: { in: [crossedJobId, orgBJobId] } },
      });
      expect(visible.map((job) => job.id)).toEqual([crossedJobId]);
      const crossed = await tx.dataRetentionJob.updateMany({
        where: { id: orgBJobId },
        data: { lastError: 'crossed tenants' },
      });
      expect(crossed.count).toBe(0);
    });

    const protectedJob = await prisma.dataRetentionJob.findUnique({
      where: { id: orgBJobId },
    });
    expect(protectedJob?.lastError).toBeNull();
  });

  it('does not delete another organization conversation from the configured role', async () => {
    for (let step = 0; step < 5; step += 1) {
      const worked = await service.processNext();
      if (!worked) break;
    }

    const surviving = await prisma.conversation.findUnique({
      where: { id: conversationB },
    });
    const removed = await prisma.conversation.findUnique({
      where: { id: conversationA },
    });
    const crossed = await prisma.dataRetentionJob.findUnique({
      where: { id: crossedJobId },
    });
    expect(surviving?.organizationId).toBe(orgB);
    expect(removed).toBeNull();
    expect(crossed).toBeNull();
  });
});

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
