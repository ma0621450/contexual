import {
  ConnectorConnectionStatus,
  ConnectorProvider,
  ConnectorScope,
  MembershipRole,
} from '@contexual/database';
import { ConnectorsService } from './connectors.service';

describe('ConnectorsService lifecycle', () => {
  const storage = { remove: jest.fn().mockResolvedValue(undefined) };
  const encryption = {
    encrypt: jest.fn((value: string) => ({
      ciphertext: `c:${value}`,
      iv: 'iv',
    })),
    decrypt: jest.fn(({ ciphertext }: { ciphertext: string }) =>
      ciphertext.replace(/^c:/, ''),
    ),
  };
  const oauth = {
    assertGoogleConfigured: jest.fn(),
    getRedirectUri: jest.fn(),
    getWebConnectorsUrl: jest.fn(),
    signState: jest.fn(),
    verifyState: jest.fn(),
    normalizePlugins: jest.fn((plugins: ConnectorProvider[]) => plugins),
  };
  const googleOAuth = {
    getAuthUrl: jest.fn(),
    exchangeCode: jest.fn(),
    refreshAccessToken: jest.fn(),
    revokeToken: jest.fn(),
  };
  const githubOAuth = {
    isConfigured: jest.fn(() => false),
    getAuthUrl: jest.fn(),
    getRedirectUri: jest.fn(),
    exchangeCode: jest.fn(),
    refreshAccessToken: jest.fn(),
    revokeToken: jest.fn(),
  };
  const revokeToken = jest.fn().mockResolvedValue(undefined);
  const registry = {
    get: jest.fn(() => ({
      provider: ConnectorProvider.GOOGLE_DRIVE,
      revokeToken,
    })),
    listProviders: jest.fn(() => [ConnectorProvider.GOOGLE_DRIVE]),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'secret';
      if (key === 'GOOGLE_API_KEY') return 'api-key';
      return undefined;
    }),
  };

  function makeService(prisma: unknown) {
    return new ConnectorsService(
      prisma as never,
      encryption as never,
      oauth as never,
      registry as never,
      audit as never,
      storage as never,
      config as never,
      googleOAuth as never,
      githubOAuth as never,
      { listUserInstallations: jest.fn() } as never,
    );
  }

  it('revokes tokens and deletes connection files on disconnect', async () => {
    const connection = {
      id: 'conn-1',
      organizationId: 'org-1',
      provider: ConnectorProvider.GOOGLE_DRIVE,
      scope: ConnectorScope.USER,
      userId: 'user-1',
      accessTokenCiphertext: 'c:access',
      accessTokenIv: 'iv',
      refreshTokenCiphertext: 'c:refresh',
      refreshTokenIv: 'iv',
      status: ConnectorConnectionStatus.ACTIVE,
    };
    const prisma = {
      withTenant: jest.fn(
        async (
          _org: string,
          operation: (tx: {
            connectorConnection: {
              findFirst: jest.Mock;
              delete: jest.Mock;
            };
            storedFile: { findMany: jest.Mock; deleteMany: jest.Mock };
            $executeRaw: jest.Mock;
          }) => unknown,
        ) =>
          operation({
            connectorConnection: {
              findFirst: jest.fn().mockResolvedValue(connection),
              delete: jest.fn().mockResolvedValue(connection),
            },
            storedFile: {
              findMany: jest.fn().mockResolvedValue([
                { id: 'file-1', sizeBytes: 10, storageKey: 'key-1' },
              ]),
              deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            $executeRaw: jest.fn().mockResolvedValue(1),
          }),
      ),
    };
    const service = makeService(prisma);
    const user = {
      id: 'user-1',
      memberships: [
        {
          organizationId: 'org-1',
          role: MembershipRole.MEMBER,
          suspended: false,
        },
      ],
      activeOrganizationId: 'org-1',
    };

    await service.disconnect('org-1', user as never, 'conn-1');

    expect(revokeToken).toHaveBeenCalledWith('refresh');
    expect(revokeToken).toHaveBeenCalledWith('access');
    expect(storage.remove).toHaveBeenCalledWith('key-1');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'connector.disconnected' }),
    );
  });

  it('purges legacy organization-scoped connectors', async () => {
    const orgConnection = {
      id: 'conn-org',
      organizationId: 'org-1',
      provider: ConnectorProvider.GOOGLE_DRIVE,
      scope: ConnectorScope.ORGANIZATION,
      userId: null,
      accessTokenCiphertext: 'c:access',
      accessTokenIv: 'iv',
      refreshTokenCiphertext: 'c:refresh',
      refreshTokenIv: 'iv',
      status: ConnectorConnectionStatus.ACTIVE,
    };
    const prisma = {
      withTenant: jest.fn(
        async (
          _org: string,
          operation: (tx: {
            connectorConnection: {
              findMany: jest.Mock;
              delete: jest.Mock;
            };
            storedFile: { findMany: jest.Mock; deleteMany: jest.Mock };
            $executeRaw: jest.Mock;
          }) => unknown,
        ) =>
          operation({
            connectorConnection: {
              findMany: jest.fn().mockResolvedValue([orgConnection]),
              delete: jest.fn().mockResolvedValue(orgConnection),
            },
            storedFile: {
              findMany: jest.fn().mockResolvedValue([]),
              deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            $executeRaw: jest.fn().mockResolvedValue(1),
          }),
      ),
    };
    const service = makeService(prisma);
    const result = await service.purgeOrganizationScopedConnections('org-1');
    expect(result.purged).toBe(1);
    expect(revokeToken).toHaveBeenCalled();
  });
});
