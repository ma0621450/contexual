import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  AiProvider,
  ClientAssetKind,
  ClientAssignmentRole,
  ClientBudgetEnforcement,
  MemoryScope,
  MembershipRole,
  UsageLogStatus,
  UsageReservationStatus,
  createPrismaClient,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { ChatService } from '../chat/chat.service';
import { FilesService } from '../files/files.service';
import { MemoriesService } from '../memories/memories.service';
import { loadTestDatabaseUrl } from '../test-database';
import { ClientBrandService } from './client-brand.service';
import { ClientModelPolicyService } from './client-model-policy.service';
import { ClientsService } from './clients.service';
import { ClientAccessService } from './client-access.service';
import { ClientBudgetNoticeService } from './client-budget-notice.service';
import { ClientUsageService } from './client-usage.service';
import { UsageReservationService } from '../chat/usage-reservation.service';

const databaseUrl = loadTestDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('client workspaces against PostgreSQL', () => {
  const raw = createPrismaClient();
  const prisma = Object.assign(raw, {
    withTenant<T>(
      organizationId: string,
      operation: (tx: typeof raw) => Promise<T>,
    ) {
      return raw.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT set_config('app.organization_id', ${organizationId}, true)
        `;
        return operation(tx as typeof raw);
      });
    },
  });
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const orgA = `client-org-a-${suffix}`;
  const orgB = `client-org-b-${suffix}`;
  const admin = `client-admin-${suffix}`;
  const manager = `client-manager-${suffix}`;
  const member = `client-member-${suffix}`;
  const outsider = `client-outsider-${suffix}`;
  const audit = { record: jest.fn(async () => undefined) };
  const sent: string[] = [];
  const mail = {
    sendClientBudgetWarning: jest.fn(async (input: { idempotencyKey: string }) => {
      if (input.idempotencyKey.includes(':fail:')) {
        throw new Error('mail down');
      }
      await prisma.emailOutbox.upsert({
        where: { idempotencyKey: input.idempotencyKey },
        update: {},
        create: {
          idempotencyKey: input.idempotencyKey,
          to: 'budget@example.com',
          subject: 'budget',
          html: 'budget',
          text: 'budget',
        },
      });
      sent.push(input.idempotencyKey);
    }),
  };
  const access = new ClientAccessService(prisma as never);
  const clients = new ClientsService(prisma as never, access, audit as never);
  const notices = new ClientBudgetNoticeService(
    prisma as never,
    mail as never,
    audit as never,
  );
  const reservations = new UsageReservationService(prisma as never, notices);
  const files = new FilesService(prisma as never, {} as never, access);
  const memories = new MemoriesService(
    prisma as never,
    audit as never,
    {} as never,
    access,
  );
  const brand = new ClientBrandService(
    prisma as never,
    access,
    {} as never,
    audit as never,
  );
  const modelPolicy = new ClientModelPolicyService(
    prisma as never,
    access,
    audit as never,
  );
  const usage = new ClientUsageService(
    prisma as never,
    access,
    {} as never,
    audit as never,
  );
  const chat = new ChatService(
    prisma as never,
    {} as never,
    {} as never,
    audit as never,
    memories,
    files,
    reservations,
    {} as never,
    access,
    brand,
    modelPolicy,
  );

  function user(id: string, organizationId: string, role: MembershipRole): AuthUser {
    return {
      id,
      email: `${id}@example.com`,
      name: id,
      emailVerifiedAt: new Date(),
      sessionVersion: 1,
      activeOrganizationId: organizationId,
      memberships: [{ id: `${id}-membership`, organizationId, role, suspended: false }],
    };
  }

  beforeAll(async () => {
    await prisma.user.createMany({
      data: [admin, manager, member, outsider].map((id) => ({
        id,
        email: `${id}@example.com`,
        passwordHash: 'x',
        name: id,
        emailVerifiedAt: new Date(),
      })),
    });
    await prisma.organization.createMany({
      data: [
        { id: orgA, name: 'Client Org A', slug: orgA },
        { id: orgB, name: 'Client Org B', slug: orgB },
      ],
    });
    await prisma.membership.createMany({
      data: [
        { userId: admin, organizationId: orgA, role: MembershipRole.ADMIN },
        { userId: manager, organizationId: orgA, role: MembershipRole.MEMBER },
        { userId: member, organizationId: orgA, role: MembershipRole.MEMBER },
        { userId: outsider, organizationId: orgB, role: MembershipRole.ADMIN },
      ],
    });
  });

  afterAll(async () => {
    await prisma.emailOutbox.deleteMany({
      where: { idempotencyKey: { startsWith: 'client-budget:' } },
    });
    await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    await prisma.user.deleteMany({
      where: { id: { in: [admin, manager, member, outsider] } },
    });
    await prisma.$disconnect();
  });

  it('rejects a client id from another organization and keeps legacy usage unchanged', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Northwind',
    });
    await expect(
      prisma.conversation.create({
        data: {
          organizationId: orgB,
          userId: outsider,
          clientId: client.id,
          provider: AiProvider.OPENAI,
          model: 'gpt-5.6-luna',
        },
      }),
    ).rejects.toThrow();

    const legacy = await prisma.usageLog.create({
      data: {
        organizationId: orgA,
        userId: admin,
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
        promptTokens: 3,
        completionTokens: 4,
        estimatedCostCents: 1,
      },
    });
    const stored = await prisma.usageLog.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(stored.clientId).toBeNull();
    expect(stored.requestId).toBeNull();
    expect(stored.status).toBeNull();

    await expect(
      clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
        userId: outsider,
        role: ClientAssignmentRole.VIEWER,
      }),
    ).rejects.toThrow();
  });

  it('keeps an assignment when membership is suspended and removes it when membership is deleted', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Cascade',
    });
    await clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      userId: member,
      role: ClientAssignmentRole.VIEWER,
    });
    await clients.setActive(orgA, user(member, orgA, MembershipRole.MEMBER), client.id);
    await prisma.membership.update({
      where: { userId_organizationId: { userId: member, organizationId: orgA } },
      data: { suspended: true },
    });
    const suspended = await prisma.clientAssignment.findUnique({
      where: { clientId_userId: { clientId: client.id, userId: member } },
    });
    const pointer = await prisma.membership.findUnique({
      where: { userId_organizationId: { userId: member, organizationId: orgA } },
    });
    expect(suspended?.role).toBe(ClientAssignmentRole.VIEWER);
    expect(pointer?.activeClientId).toBe(client.id);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.organization_id', ${orgA}, true)`;
      await tx.membership.delete({
        where: { userId_organizationId: { userId: member, organizationId: orgA } },
      });
    });
    const removed = await prisma.clientAssignment.findUnique({
      where: { clientId_userId: { clientId: client.id, userId: member } },
    });
    expect(removed).toBeNull();
    const conversation = await prisma.conversation.create({
      data: {
        organizationId: orgA,
        userId: admin,
        clientId: client.id,
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
      },
    });
    expect(conversation.clientId).toBe(client.id);
    await prisma.membership.create({
      data: { userId: member, organizationId: orgA, role: MembershipRole.MEMBER },
    });
  });

  it('settles a reservation once and does not release it afterward', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Ledger',
    });
    await prisma.clientBudget.update({
      where: { clientId: client.id },
      data: {
        enforcement: ClientBudgetEnforcement.HARD,
        monthlyLimitCents: 100,
        warningPercentages: [80, 100],
      },
    });
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { userId_organizationId: { userId: admin, organizationId: orgA } },
    });
    const reservation = await reservations.reserve({
      organizationId: orgA,
      membershipId: membership.id,
      model: 'gpt-5.6-luna',
      messages: [{ role: 'user', content: 'hello' }],
      clientId: client.id,
    });
    const input = {
      reservationId: reservation.id,
      organizationId: orgA,
      userId: admin,
      provider: AiProvider.OPENAI,
      model: 'gpt-5.6-luna',
      promptTokens: 10,
      completionTokens: 5,
      estimatedCostCents: 80,
      status: UsageLogStatus.COMPLETED,
    };
    await reservations.settle(input);
    await reservations.settle(input);
    const logs = await prisma.usageLog.count({ where: { requestId: reservation.requestId } });
    const row = await prisma.usageReservation.findUniqueOrThrow({
      where: { id: reservation.id },
    });
    expect(logs).toBe(1);
    expect(row.status).toBe(UsageReservationStatus.COMPLETED);
    await reservations.release(reservation.id);
    const afterRelease = await prisma.usageReservation.findUniqueOrThrow({
      where: { id: reservation.id },
    });
    expect(afterRelease.status).toBe(UsageReservationStatus.COMPLETED);
    const budget = await prisma.clientBudget.findUniqueOrThrow({
      where: { clientId: client.id },
    });
    expect(budget.spentCents).toBe(80);
  });

  it('does not roll usage back when a budget notice cannot be delivered', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Notice',
    });
    await prisma.clientBudget.update({
      where: { clientId: client.id },
      data: {
        enforcement: ClientBudgetEnforcement.SOFT,
        monthlyLimitCents: 100,
        spentCents: 100,
        warningPercentages: [100],
      },
    });
    const before = await prisma.usageLog.count({ where: { organizationId: orgA } });
    mail.sendClientBudgetWarning.mockImplementationOnce(async () => {
      throw new Error('mail down');
    });
    await expect(
      notices.recordAfterSettle(orgA, client.id),
    ).resolves.toBeUndefined();
    const after = await prisma.usageLog.count({ where: { organizationId: orgA } });
    expect(after).toBe(before);
    await notices.recordAfterSettle(orgA, client.id);
    const noticesCount = await prisma.clientBudgetNotice.count({
      where: { clientId: client.id, thresholdPercent: 100 },
    });
    expect(noticesCount).toBe(1);
  });

  it('rejects mismatched client foreign keys for files, memories, usage, reservations, assets, and the active client', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Foreign keys',
    });
    const file = await prisma.storedFile.create({
      data: {
        organizationId: orgA,
        uploadedById: admin,
        filename: 'notes.txt',
        mimeType: 'text/plain',
        sizeBytes: 4,
        storageKey: `fk-${suffix}`,
      },
    });
    await expect(
      prisma.storedFile.create({
        data: {
          organizationId: orgB,
          uploadedById: outsider,
          filename: 'other.txt',
          mimeType: 'text/plain',
          sizeBytes: 4,
          storageKey: `fk-other-${suffix}`,
          clientId: client.id,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.memory.create({
        data: {
          organizationId: orgB,
          scope: MemoryScope.CLIENT,
          title: 'Leak',
          content: 'other client',
          clientId: client.id,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.usageLog.create({
        data: {
          organizationId: orgB,
          userId: outsider,
          provider: AiProvider.OPENAI,
          model: 'gpt-5.6-luna',
          promptTokens: 1,
          completionTokens: 1,
          estimatedCostCents: 1,
          clientId: client.id,
        },
      }),
    ).rejects.toThrow();
    const outsiderMembership = await prisma.membership.findUniqueOrThrow({
      where: { userId_organizationId: { userId: outsider, organizationId: orgB } },
    });
    await expect(
      prisma.usageReservation.create({
        data: {
          organizationId: orgB,
          membershipId: outsiderMembership.id,
          requestId: `fk-${suffix}`,
          reservedTokens: 1,
          reservedCostCents: 1,
          expiresAt: new Date(Date.now() + 60_000),
          clientId: client.id,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.clientAsset.create({
        data: {
          organizationId: orgB,
          clientId: client.id,
          fileId: file.id,
          kind: ClientAssetKind.REFERENCE,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.membership.update({
        where: { userId_organizationId: { userId: outsider, organizationId: orgB } },
        data: { activeClientId: client.id },
      }),
    ).rejects.toThrow();
  });

  it('lets only an organization admin appoint a manager and blocks suspended assignment', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Assignments',
    });
    await prisma.membership.update({
      where: { userId_organizationId: { userId: member, organizationId: orgA } },
      data: { suspended: true, activeClientId: null },
    });
    await expect(
      clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
        userId: member,
        role: ClientAssignmentRole.VIEWER,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await prisma.membership.update({
      where: { userId_organizationId: { userId: member, organizationId: orgA } },
      data: { suspended: false },
    });
    await clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      userId: manager,
      role: ClientAssignmentRole.MANAGER,
    });
    await expect(
      clients.assign(orgA, user(manager, orgA, MembershipRole.MEMBER), client.id, {
        userId: member,
        role: ClientAssignmentRole.MANAGER,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      userId: member,
      role: ClientAssignmentRole.VIEWER,
    });
    await clients.unassign(orgA, user(manager, orgA, MembershipRole.MEMBER), client.id, member);
    await clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      userId: member,
      role: ClientAssignmentRole.CONTRIBUTOR,
    });
    await expect(
      clients.assign(orgA, user(member, orgA, MembershipRole.MEMBER), client.id, {
        userId: manager,
        role: ClientAssignmentRole.VIEWER,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('keeps archived history readable and refuses brand changes without clearing the active client', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Archive',
    });
    await clients.setActive(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id);
    const conversation = await prisma.conversation.create({
      data: {
        organizationId: orgA,
        userId: admin,
        clientId: client.id,
        title: 'Archived history',
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
      },
    });
    await clients.archive(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id);
    const pointer = await prisma.membership.findUniqueOrThrow({
      where: { userId_organizationId: { userId: admin, organizationId: orgA } },
    });
    expect(pointer.activeClientId).toBe(client.id);
    const history = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(history.title).toBe('Archived history');
    await expect(
      brand.update(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
        customInstructions: 'new voice',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    const report = await usage.clientReport(
      orgA,
      user(admin, orgA, MembershipRole.ADMIN),
      client.id,
    );
    expect(report.costBasis).toBe('catalog_estimate');
    await clients.restore(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id);
    await brand.update(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      customInstructions: 'restored voice',
    });
    await clients.setActive(orgA, user(admin, orgA, MembershipRole.ADMIN), null);
  });

  it('hides another client and another owner from the active workspace', async () => {
    const clientA = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Client A',
    });
    const clientB = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Client B',
    });
    await clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), clientA.id, {
      userId: member,
      role: ClientAssignmentRole.CONTRIBUTOR,
    });
    await prisma.conversation.create({
      data: {
        organizationId: orgA,
        userId: manager,
        clientId: null,
        title: 'Private manager chat',
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
      },
    });
    await prisma.conversation.create({
      data: {
        organizationId: orgA,
        userId: admin,
        clientId: null,
        title: 'Private admin chat',
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
      },
    });
    const clientChat = await prisma.conversation.create({
      data: {
        organizationId: orgA,
        userId: manager,
        clientId: clientB.id,
        title: 'Client B chat',
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
      },
    });
    await prisma.memory.create({
      data: {
        organizationId: orgA,
        scope: MemoryScope.CLIENT,
        title: 'Client B memory',
        content: 'secret from client B',
        clientId: clientB.id,
      },
    });
    const clientFile = await prisma.storedFile.create({
      data: {
        organizationId: orgA,
        uploadedById: admin,
        filename: 'b.txt',
        mimeType: 'text/plain',
        sizeBytes: 3,
        storageKey: `client-b-${suffix}`,
        clientId: clientB.id,
      },
    });
    await clients.setActive(orgA, user(admin, orgA, MembershipRole.ADMIN), null);
    const personal = await chat.listConversations(orgA, admin);
    expect(personal.map((row) => row.title)).toContain('Private admin chat');
    expect(personal.map((row) => row.title)).not.toContain('Private manager chat');
    expect(personal.map((row) => row.title)).not.toContain('Client B chat');
    expect(await brand.blockFor(orgA, null)).toBe('');
    const orgMemories = await memories.getPromptMemories(orgA, admin, null);
    expect(orgMemories.map((row) => row.content)).not.toContain('secret from client B');

    await clients.setActive(orgA, user(member, orgA, MembershipRole.MEMBER), clientA.id);
    const onA = await chat.listConversations(orgA, member);
    expect(onA.map((row) => row.title)).not.toContain('Client B chat');
    await expect(files.getFile(orgA, member, clientFile.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const promptMemories = await memories.getPromptMemories(orgA, member, clientA.id);
    expect(promptMemories.map((row) => row.content)).not.toContain('secret from client B');
    await expect(
      clients.get(orgB, user(outsider, orgB, MembershipRole.ADMIN), clientA.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      usage.clientReport(orgA, user(member, orgA, MembershipRole.MEMBER), clientB.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(clientChat.clientId).toBe(clientB.id);
    await clients.setActive(orgA, user(member, orgA, MembershipRole.MEMBER), null);
    await clients.setActive(orgA, user(admin, orgA, MembershipRole.ADMIN), null);
  });

  it('accounts a client reservation once and keeps the captured client after a switch', async () => {
    const clientA = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Settle A',
    });
    const clientB = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Settle B',
    });
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { userId_organizationId: { userId: admin, organizationId: orgA } },
    });
    const probe = await reservations.reserve({
      organizationId: orgA,
      membershipId: membership.id,
      model: 'gpt-5.6-sol',
      messages: [{ role: 'user', content: 'budget probe' }],
      clientId: clientA.id,
    });
    const probeRow = await prisma.usageReservation.findUniqueOrThrow({
      where: { id: probe.id },
    });
    await reservations.release(probe.id);
    await prisma.clientBudget.update({
      where: { clientId: clientA.id },
      data: {
        enforcement: ClientBudgetEnforcement.HARD,
        monthlyLimitCents: probeRow.reservedCostCents,
      },
    });
    const raced = await Promise.allSettled([
      reservations.reserve({
        organizationId: orgA,
        membershipId: membership.id,
        model: 'gpt-5.6-sol',
        messages: [{ role: 'user', content: 'budget probe' }],
        clientId: clientA.id,
      }),
      reservations.reserve({
        organizationId: orgA,
        membershipId: membership.id,
        model: 'gpt-5.6-sol',
        messages: [{ role: 'user', content: 'budget probe' }],
        clientId: clientA.id,
      }),
    ]);
    expect(raced.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(raced.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const winner = raced.find((result) => result.status === 'fulfilled');
    if (winner?.status === 'fulfilled') {
      await reservations.release(winner.value.id);
    }

    const held = await reservations.reserve({
      organizationId: orgA,
      membershipId: membership.id,
      model: 'gpt-5.6-luna',
      messages: [{ role: 'user', content: 'ping' }],
      clientId: clientB.id,
    });
    const beforeSpend = await prisma.organization.findUniqueOrThrow({
      where: { id: orgA },
      select: { monthlySpendUsedCents: true },
    });
    await reservations.release(held.id);
    const afterRelease = await prisma.usageReservation.findUniqueOrThrow({
      where: { id: held.id },
    });
    const afterSpend = await prisma.organization.findUniqueOrThrow({
      where: { id: orgA },
      select: { monthlySpendUsedCents: true },
    });
    expect(afterRelease.status).toBe(UsageReservationStatus.RELEASED);
    expect(afterSpend.monthlySpendUsedCents).toBe(beforeSpend.monthlySpendUsedCents);

    const missing = await reservations.reserve({
      organizationId: orgA,
      membershipId: membership.id,
      model: 'gpt-5.6-luna',
      messages: [{ role: 'user', content: 'missing' }],
      clientId: clientB.id,
    });
    await reservations.settle({
      reservationId: missing.id,
      organizationId: orgA,
      userId: admin,
      provider: AiProvider.OPENAI,
      model: 'gpt-5.6-luna',
      promptTokens: 0,
      completionTokens: 0,
      estimatedCostCents: 0,
      status: UsageLogStatus.MISSING_USAGE,
    });
    const missingLog = await prisma.usageLog.findUniqueOrThrow({
      where: { requestId: missing.requestId },
    });
    expect(missingLog.estimatedCostCents).toBe(0);
    expect(missingLog.status).toBe(UsageLogStatus.MISSING_USAGE);

    const interrupted = await reservations.reserve({
      organizationId: orgA,
      membershipId: membership.id,
      model: 'gpt-5.6-luna',
      messages: [{ role: 'user', content: 'stop' }],
      clientId: clientA.id,
    });
    await clients.setActive(orgA, user(admin, orgA, MembershipRole.ADMIN), clientB.id);
    const interruptedInput = {
      reservationId: interrupted.id,
      organizationId: orgA,
      userId: admin,
      provider: AiProvider.OPENAI,
      model: 'gpt-5.6-luna',
      promptTokens: 12,
      completionTokens: 3,
      estimatedCostCents: 4,
      status: UsageLogStatus.INTERRUPTED,
    };
    await reservations.settle(interruptedInput);
    await reservations.settle(interruptedInput);
    await reservations.release(interrupted.id);
    const interruptedLog = await prisma.usageLog.findUniqueOrThrow({
      where: { requestId: interrupted.requestId },
    });
    expect(interruptedLog.clientId).toBe(clientA.id);
    expect(interruptedLog.promptTokens).toBe(12);
    expect(interruptedLog.completionTokens).toBe(3);
    const logs = await prisma.usageLog.count({
      where: { requestId: interrupted.requestId },
    });
    expect(logs).toBe(1);
    const stillCompleted = await prisma.usageReservation.findUniqueOrThrow({
      where: { id: interrupted.id },
    });
    expect(stillCompleted.status).toBe(UsageReservationStatus.COMPLETED);
    await clients.setActive(orgA, user(admin, orgA, MembershipRole.ADMIN), null);
  });

  it('notifies a budget threshold once and denies a viewer export', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Notices',
    });
    await prisma.clientBudget.update({
      where: { clientId: client.id },
      data: {
        enforcement: ClientBudgetEnforcement.SOFT,
        monthlyLimitCents: 50,
        spentCents: 50,
        warningPercentages: [100],
      },
    });
    await notices.recordAfterSettle(orgA, client.id);
    await notices.recordAfterSettle(orgA, client.id);
    const noticeRows = await prisma.clientBudgetNotice.count({
      where: { clientId: client.id, thresholdPercent: 100 },
    });
    const outbox = await prisma.emailOutbox.count({
      where: { idempotencyKey: { contains: client.id } },
    });
    expect(noticeRows).toBe(1);
    expect(outbox).toBe(1);

    await prisma.usageLog.create({
      data: {
        organizationId: orgA,
        userId: admin,
        clientId: client.id,
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
        promptTokens: 1,
        completionTokens: 1,
        estimatedCostCents: 1,
        requestId: `csv-${suffix}`,
        status: UsageLogStatus.COMPLETED,
      },
    });
    await clients.assign(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      userId: member,
      role: ClientAssignmentRole.VIEWER,
    });
    await expect(
      usage.exportClient(orgA, user(member, orgA, MembershipRole.MEMBER), client.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const exported = await usage.exportClient(
      orgA,
      user(admin, orgA, MembershipRole.ADMIN),
      client.id,
    );
    expect(exported.mode).toBe('csv');
    if (exported.mode === 'csv') {
      expect(exported.csv).toContain('catalog_estimate');
      expect(exported.csv).not.toContain('secret-prompt-body');
    }

    const legacy = await prisma.usageLog.create({
      data: {
        organizationId: orgA,
        userId: admin,
        provider: AiProvider.OPENAI,
        model: 'gpt-5.6-luna',
        promptTokens: 2,
        completionTokens: 2,
        estimatedCostCents: 1,
      },
    });
    const comparison = await usage.organizationReport(
      orgA,
      user(admin, orgA, MembershipRole.ADMIN),
    );
    const workspace = comparison.rows.find((row) => row.clientId === null);
    expect(workspace?.clientName).toBe('Organization workspace');
    expect(workspace?.promptTokens).toBeGreaterThanOrEqual(2);
    const unchanged = await prisma.usageLog.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(unchanged.clientId).toBeNull();
    expect(unchanged.status).toBeNull();
  });

  it('rejects a model outside the client allowlist', async () => {
    const client = await clients.create(orgA, user(admin, orgA, MembershipRole.ADMIN), {
      name: 'Models',
    });
    await modelPolicy.update(orgA, user(admin, orgA, MembershipRole.ADMIN), client.id, {
      allowedModelIds: ['gpt-5.6-terra'],
    });
    await expect(
      modelPolicy.assertAllowed(orgA, client.id, 'gpt-5.6-luna'),
    ).rejects.toThrow('That model is not allowed for this client.');
    await expect(
      modelPolicy.assertAllowed(orgA, null, 'gpt-5.6-luna'),
    ).resolves.toBeUndefined();
  });
});
