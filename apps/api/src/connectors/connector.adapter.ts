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
  /** Path-aware display name when nested under selected folders. */
  pathName?: string | null;
  parentIds?: string[];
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

export type ConnectorChange = {
  externalId: string;
  removed: boolean;
  file?: ConnectorRemoteFile | null;
};

export type ConnectorChangesPage = {
  changes: ConnectorChange[];
  newPageToken: string;
};

export type ListFilesResult = {
  files: ConnectorRemoteFile[];
  /** All folder ids visited (roots + nested), used for change filtering. */
  scopedFolderIds: string[];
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
    options?: { maxDepth?: number; maxFiles?: number },
  ): Promise<ListFilesResult>;

  getChangesStartToken?(accessToken: string): Promise<string>;

  listChanges?(
    accessToken: string,
    pageToken: string,
  ): Promise<ConnectorChangesPage>;

  fetchFile(
    accessToken: string,
    file: ConnectorRemoteFile,
  ): Promise<ConnectorFetchedFile | null>;

  revokeToken?(token: string): Promise<void>;
}

export type DriveConnectionConfig = {
  folders: Array<{ id: string; name: string }>;
  changesPageToken?: string | null;
  needsFullSync?: boolean;
  scopedFolderIds?: string[];
  syncStartedAt?: string | null;
};

export function parseDriveConfig(config: unknown): DriveConnectionConfig {
  if (!config || typeof config !== 'object') {
    return { folders: [] };
  }
  const raw = config as {
    folders?: unknown;
    changesPageToken?: unknown;
    needsFullSync?: unknown;
    scopedFolderIds?: unknown;
    syncStartedAt?: unknown;
  };
  const folders = Array.isArray(raw.folders)
    ? raw.folders
        .map((entry) => {
          if (!entry || typeof entry !== 'object') return null;
          const id = String((entry as { id?: unknown }).id ?? '').trim();
          const name = String((entry as { name?: unknown }).name ?? id).trim();
          if (!id) return null;
          return { id, name: name.slice(0, 255) };
        })
        .filter((entry): entry is { id: string; name: string } => Boolean(entry))
    : [];
  const scopedFolderIds = Array.isArray(raw.scopedFolderIds)
    ? raw.scopedFolderIds.map((id) => String(id)).filter(Boolean)
    : [];
  return {
    folders,
    changesPageToken:
      typeof raw.changesPageToken === 'string' ? raw.changesPageToken : null,
    needsFullSync: Boolean(raw.needsFullSync),
    scopedFolderIds,
    syncStartedAt:
      typeof raw.syncStartedAt === 'string' ? raw.syncStartedAt : null,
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
