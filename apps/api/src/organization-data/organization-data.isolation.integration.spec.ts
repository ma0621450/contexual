import { readFileSync } from 'fs';
import { join } from 'path';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  MembershipRole,
  OrganizationDeletionStatus,
  createPrismaClient,
} from '@contexual/database';
import { hashPassword } from '../auth/auth.utils';
import {
  ORGANIZATION_DELETION_GRACE_MS,
  OrganizationDataService,
} from './organization-data.service';

const databaseUrl = loadDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const PASSWORD = 'correct-horse-battery';

describeWithDatabase('organization data requests against PostgreSQL', () => {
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
  const service = new OrganizationDataService(prisma as never);
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const adminA = `org-data-admin-a-${suffix}`;
  const adminB = `org-data-admin-b-${suffix}`;
  const orgA = `org-data-a-${suffix}`;
  const orgB = `org-data-b-${suffix}`;
  const orgC = `org-data-c-${suffix}`;
  const slugA = `org-data-a-${suffix}`;
  const exportA = `org-data-export-a-${suffix}`;
  const exportB = `org-data-export-b-${suffix}`;
  const deletionA = `org-data-deletion-a-${suffix}`;
  const deletionB = `org-data-deletion-b-${suffix}`;
  let passwordHash = '';

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
    const scheduledFor = new Date(Date.now() + ORGANIZATION_DELETION_GRACE_MS);
    await prisma.user.createMany({
      data: [
        {
          id: adminA,
          email: `${adminA}@organization-data.test`,
          passwordHash,
          name: 'Admin A',
        },
        {
          id: adminB,
          email: `${adminB}@organization-data.test`,
          passwordHash,
          name: 'Admin B',
        },
      ],
    });
    await prisma.organization.createMany({
      data: [
        { id: orgA, name: 'Organization A', slug: slugA },
        { id: orgB, name: 'Organization B', slug: `org-data-b-${suffix}` },
      ],
    });
    await prisma.membership.createMany({
      data: [
        {
          userId: adminA,
          organizationId: orgA,
          role: MembershipRole.ADMIN,
        },
        {
          userId: adminB,
          organizationId: orgB,
          role: MembershipRole.ADMIN,
        },
      ],
    });
    await prisma.organizationExportJob.createMany({
      data: [
        {
          id: exportA,
          organizationId: orgA,
          requestedById: adminA,
          status: 'PENDING',
        },
        {
          id: exportB,
          organizationId: orgB,
          requestedById: adminB,
          status: 'PENDING',
          storageKey: 'exports/other-org/secret.zip',
        },
      ],
    });
    await prisma.organizationDeletionRequest.createMany({
      data: [
        {
          id: deletionA,
          organizationId: orgA,
          requestedById: adminA,
          status: 'SCHEDULED',
          scheduledFor,
          runAfter: scheduledFor,
          confirmationHash: 'a'.repeat(64),
        },
        {
          id: deletionB,
          organizationId: orgB,
          requestedById: adminB,
          status: 'SCHEDULED',
          scheduledFor,
          runAfter: scheduledFor,
          confirmationHash: 'b'.repeat(64),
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
    await prisma.$executeRawUnsafe(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "OrganizationDeletionRequest" TO contexual_org_data_rls_tester',
    );
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({
      where: { id: { in: [orgA, orgB, orgC] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [adminA, adminB] } },
    });
    await prisma.$disconnect();
  });

  it('hides the other organization when the role cannot bypass RLS', async () => {
    const configured = await prisma.$queryRaw<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT rolname, rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname = current_user
    `;
    expect(configured[0]?.rolbypassrls).toBe(true);

    const policies = await prisma.$queryRaw<
      Array<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>
    >`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname IN ('OrganizationExportJob', 'OrganizationDeletionRequest')
    `;
    expect(policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relname: 'OrganizationExportJob',
          relrowsecurity: true,
          relforcerowsecurity: true,
        }),
        expect.objectContaining({
          relname: 'OrganizationDeletionRequest',
          relrowsecurity: true,
          relforcerowsecurity: true,
        }),
      ]),
    );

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

      const exports = await tx.organizationExportJob.findMany({
        where: { id: { in: [exportA, exportB] } },
      });
      expect(exports.map((job) => job.id)).toEqual([exportA]);
      const crossedExport = await tx.organizationExportJob.updateMany({
        where: { id: exportB },
        data: { lastError: 'crossed tenants' },
      });
      expect(crossedExport.count).toBe(0);

      const deletions = await tx.organizationDeletionRequest.findMany({
        where: { id: { in: [deletionA, deletionB] } },
      });
      expect(deletions.map((request) => request.id)).toEqual([deletionA]);
      const crossedDeletion = await tx.organizationDeletionRequest.updateMany({
        where: { id: deletionB },
        data: { lastError: 'crossed tenants' },
      });
      expect(crossedDeletion.count).toBe(0);

      await tx.$executeRawUnsafe('SAVEPOINT rls_insert');
      await expect(
        tx.organizationExportJob.create({
          data: {
            organizationId: orgB,
            requestedById: adminB,
            status: 'FAILED',
            runAfter: new Date(),
          },
        }),
      ).rejects.toThrow(/row-level security/i);
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT rls_insert');
    });

    const protectedExport = await prisma.organizationExportJob.findUnique({
      where: { id: exportB },
    });
    const protectedDeletion =
      await prisma.organizationDeletionRequest.findUnique({
        where: { id: deletionB },
      });
    expect(protectedExport?.lastError).toBeNull();
    expect(protectedDeletion?.lastError).toBeNull();
    expect(protectedDeletion?.status).toBe(
      OrganizationDeletionStatus.SCHEDULED,
    );
  });

  it('keeps request APIs inside the active organization and does not delete it', async () => {
    await prisma.organization.create({
      data: { id: orgC, name: 'Organization C', slug: orgC },
    });
    await prisma.membership.create({
      data: {
        userId: adminA,
        organizationId: orgC,
        role: MembershipRole.ADMIN,
      },
    });
    const [firstExport, secondExport] = await Promise.all([
      service.requestExport(orgC, adminA),
      service.requestExport(orgC, adminA),
    ]);
    expect(firstExport.id).toBe(secondExport.id);
    expect(firstExport.status).toBe('PENDING');
    expect(
      await prisma.organizationExportJob.count({
        where: { organizationId: orgC },
      }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: {
          organizationId: orgC,
          action: 'organization.export_requested',
        },
      }),
    ).toBe(1);

    const visible = await service.getExport(orgA, adminA);
    expect(visible?.id).toBe(exportA);
    expect(JSON.stringify(visible)).not.toContain('secret.zip');
    await expect(service.getExport(orgB, adminA)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.getDeletion(orgB, adminA)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.cancelDeletion(orgB, adminA)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    const repeated = await service.requestExport(orgA, adminA);
    expect(repeated.id).toBe(exportA);
    expect(
      await prisma.organizationExportJob.count({
        where: { organizationId: orgA },
      }),
    ).toBe(1);

    await expect(
      service.requestDeletion(orgA, adminA, 'not-the-slug', PASSWORD),
    ).rejects.toThrow('Organization confirmation does not match');
    const scheduled = await service.requestDeletion(
      orgA,
      adminA,
      slugA,
      PASSWORD,
    );
    expect(scheduled.id).toBe(deletionA);
    const audit = await prisma.auditLog.findFirst({
      where: {
        organizationId: orgA,
        action: 'organization.export_requested',
      },
    });
    expect(audit).toBeNull();

    const cancelled = await service.cancelDeletion(orgA, adminA);
    expect(cancelled.status).toBe(OrganizationDeletionStatus.CANCELLED);
    const cancelAudit = await prisma.auditLog.findFirst({
      where: {
        organizationId: orgA,
        action: 'organization.deletion_cancelled',
      },
    });
    expect(cancelAudit?.actorId).toBe(adminA);
    expect(JSON.stringify(cancelAudit?.details)).not.toContain(PASSWORD);
    await expect(service.cancelDeletion(orgA, adminA)).rejects.toBeInstanceOf(
      ConflictException,
    );

    const before = Date.now();
    const replacement = await service.requestDeletion(
      orgA,
      adminA,
      slugA,
      PASSWORD,
    );
    expect(replacement.id).not.toBe(deletionA);
    expect(replacement.scheduledFor.getTime()).toBeGreaterThanOrEqual(
      before + ORGANIZATION_DELETION_GRACE_MS - 2000,
    );
    const requestedAudit = await prisma.auditLog.findFirst({
      where: {
        organizationId: orgA,
        action: 'organization.deletion_requested',
        actorId: adminA,
      },
    });
    expect(requestedAudit?.details).toMatchObject({
      requestId: replacement.id,
    });

    await prisma.organizationDeletionRequest.updateMany({
      where: { id: replacement.id, organizationId: orgA },
      data: { status: OrganizationDeletionStatus.PROCESSING },
    });
    await expect(service.cancelDeletion(orgA, adminA)).rejects.toThrow(
      'can no longer be cancelled',
    );
    const stillProcessing = await prisma.organizationDeletionRequest.findFirst({
      where: { id: replacement.id, organizationId: orgA },
    });
    expect(stillProcessing?.status).toBe(OrganizationDeletionStatus.PROCESSING);

    const other = await prisma.organizationDeletionRequest.findUnique({
      where: { id: deletionB },
    });
    const organization = await prisma.organization.findUnique({
      where: { id: orgA },
    });
    expect(other?.status).toBe(OrganizationDeletionStatus.SCHEDULED);
    expect(organization?.slug).toBe(slugA);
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
