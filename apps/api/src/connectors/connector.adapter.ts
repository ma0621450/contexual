import {
  ConnectorProvider,
  ConnectorScope,
} from '@contexual/database';

export type ConnectorOAuthTokens = {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: Date | null;
  externalAccountId?: string | null;
  externalAccountEmail?: string | null;
};

export type ConnectorFolder = {
  id: string;
  name: string;
  parentId?: string | null;
};

export type ConnectorRemoteFile = {
  externalId: string;
  name: string;
  mimeType: string;
  revision?: string | null;
  modifiedTime?: string | null;
};

export type ConnectorFetchedFile = {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  revision?: string | null;
};

export type ConnectorAuthStart = {
  url: string;
};

export interface ConnectorAdapter {
  readonly provider: ConnectorProvider;

  getAuthUrl(input: {
    state: string;
    redirectUri: string;
  }): ConnectorAuthStart;

  exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectorOAuthTokens>;

  refreshAccessToken(refreshToken: string): Promise<ConnectorOAuthTokens>;

  listFolders(accessToken: string): Promise<ConnectorFolder[]>;

  listFilesInFolders(
    accessToken: string,
    folderIds: string[],
  ): Promise<ConnectorRemoteFile[]>;

  fetchFile(
    accessToken: string,
    file: ConnectorRemoteFile,
  ): Promise<ConnectorFetchedFile | null>;
}

export type DriveConnectionConfig = {
  folders: Array<{ id: string; name: string }>;
};

export function parseDriveConfig(config: unknown): DriveConnectionConfig {
  if (!config || typeof config !== 'object') {
    return { folders: [] };
  }
  const folders = (config as { folders?: unknown }).folders;
  if (!Array.isArray(folders)) return { folders: [] };
  return {
    folders: folders
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null;
        const id = String((entry as { id?: unknown }).id ?? '').trim();
        const name = String((entry as { name?: unknown }).name ?? id).trim();
        if (!id) return null;
        return { id, name: name.slice(0, 255) };
      })
      .filter((entry): entry is { id: string; name: string } => Boolean(entry)),
  };
}

export function assertScopeUserId(
  scope: ConnectorScope,
  userId: string | null | undefined,
): string | null {
  if (scope === ConnectorScope.USER) {
    if (!userId) {
      throw new Error('USER-scoped connectors require a userId');
    }
    return userId;
  }
  return null;
}
