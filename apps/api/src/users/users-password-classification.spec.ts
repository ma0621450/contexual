import { UsersService } from './users.service';

describe('legacy password classification', () => {
  const prisma = {
    user: {
      create: jest.fn(
        ({
          data,
        }: {
          data: { hasChosenPassword?: boolean; googleSub?: string };
        }) => Promise.resolve({ ...data, id: 'user-1', memberships: [] }),
      ),
      update: jest.fn(() => Promise.resolve({})),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({
          id: 'user-1',
          email: 'ada@example.com',
          memberships: [],
        }),
      ),
    },
  };
  const service = new UsersService(prisma as never);

  beforeEach(() => jest.clearAllMocks());

  it('marks a newly created Google-only account as having no chosen password', async () => {
    await service.createGoogleUser(
      'Ada',
      'Ada@Example.com',
      'random-hash',
      'google-sub',
    );
    const created = prisma.user.create.mock.calls[0] as
      | [
          {
            data: {
              hasChosenPassword: boolean;
              googleSub: string;
              email: string;
            };
          },
        ]
      | undefined;
    expect(created?.[0].data.hasChosenPassword).toBe(false);
    expect(created?.[0].data.googleSub).toBe('google-sub');
    expect(created?.[0].data.email).toBe('ada@example.com');
  });

  it('keeps a password account password-enabled when Google is linked', async () => {
    await service.linkGoogleAccount('user-1', 'google-sub', false);
    const update = prisma.user.update.mock.calls[0] as
      | [{ data: { googleSub?: string; hasChosenPassword?: boolean } }]
      | undefined;
    expect(update?.[0].data.googleSub).toBe('google-sub');
    expect(update?.[0].data.hasChosenPassword).toBeUndefined();
  });
});
