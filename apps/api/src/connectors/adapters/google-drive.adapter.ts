import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectorProvider } from '@contexual/database';
import type {
  ConnectorAdapter,
  ConnectorFetchedFile,
  ConnectorFolder,
  ConnectorOAuthTokens,
  ConnectorRemoteFile,
} from '../connector.adapter';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

const EXPORT_MAP: Record<string, { mimeType: string; extension: string }> = {
  'application/vnd.google-apps.document': {
    mimeType: 'application/pdf',
    extension: '.pdf',
  },
  'application/vnd.google-apps.presentation': {
    mimeType: 'application/pdf',
    extension: '.pdf',
  },
  'application/vnd.google-apps.spreadsheet': {
    mimeType: 'text/csv',
    extension: '.csv',
  },
};

const DOWNLOADABLE_PREFIXES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument',
  'text/',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

@Injectable()
export class GoogleDriveAdapter implements ConnectorAdapter {
  readonly provider = ConnectorProvider.GOOGLE_DRIVE;
  private readonly logger = new Logger(GoogleDriveAdapter.name);

  constructor(private readonly config: ConfigService) {}

  getAuthUrl(input: { state: string; redirectUri: string }) {
    const clientId = this.requireClientId();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: input.redirectUri,
      response_type: 'code',
      scope: DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: input.state,
    });
    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    };
  }

  async exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectorOAuthTokens> {
    const body = await this.tokenRequest({
      code: input.code,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
    });
    const profile = await this.fetchAbout(body.access_token);
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: body.expires_in
        ? new Date(Date.now() + body.expires_in * 1000)
        : null,
      externalAccountId: profile?.id ?? null,
      externalAccountEmail: profile?.emailAddress ?? null,
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<ConnectorOAuthTokens> {
    const body = await this.tokenRequest({
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? refreshToken,
      expiresAt: body.expires_in
        ? new Date(Date.now() + body.expires_in * 1000)
        : null,
    };
  }

  async listFolders(accessToken: string): Promise<ConnectorFolder[]> {
    const folders: ConnectorFolder[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `mimeType='${FOLDER_MIME}' and trashed=false`,
        fields: 'nextPageToken,files(id,name,parents)',
        pageSize: '100',
        spaces: 'drive',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const data = await this.driveGet<{
        nextPageToken?: string;
        files?: Array<{ id: string; name: string; parents?: string[] }>;
      }>(accessToken, `/files?${params.toString()}`);
      for (const file of data.files ?? []) {
        folders.push({
          id: file.id,
          name: file.name,
          parentId: file.parents?.[0] ?? null,
        });
      }
      pageToken = data.nextPageToken;
    } while (pageToken && folders.length < 500);
    return folders.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listFilesInFolders(
    accessToken: string,
    folderIds: string[],
  ): Promise<ConnectorRemoteFile[]> {
    const results: ConnectorRemoteFile[] = [];
    const seen = new Set<string>();
    for (const folderId of folderIds.slice(0, 50)) {
      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({
          q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed=false`,
          fields:
            'nextPageToken,files(id,name,mimeType,modifiedTime,md5Checksum,version,headRevisionId)',
          pageSize: '100',
          spaces: 'drive',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);
        const data = await this.driveGet<{
          nextPageToken?: string;
          files?: Array<{
            id: string;
            name: string;
            mimeType: string;
            modifiedTime?: string;
            md5Checksum?: string;
            version?: string;
            headRevisionId?: string;
          }>;
        }>(accessToken, `/files?${params.toString()}`);
        for (const file of data.files ?? []) {
          if (file.mimeType === FOLDER_MIME || file.mimeType === SHORTCUT_MIME) {
            continue;
          }
          if (seen.has(file.id)) continue;
          seen.add(file.id);
          results.push({
            externalId: file.id,
            name: file.name,
            mimeType: file.mimeType,
            revision:
              file.md5Checksum ||
              file.headRevisionId ||
              file.version ||
              file.modifiedTime ||
              null,
            modifiedTime: file.modifiedTime ?? null,
          });
        }
        pageToken = data.nextPageToken;
      } while (pageToken && results.length < 2000);
    }
    return results;
  }

  async fetchFile(
    accessToken: string,
    file: ConnectorRemoteFile,
  ): Promise<ConnectorFetchedFile | null> {
    const exportTarget = EXPORT_MAP[file.mimeType];
    if (exportTarget) {
      const buffer = await this.driveDownload(
        accessToken,
        `/files/${encodeURIComponent(file.externalId)}/export?mimeType=${encodeURIComponent(exportTarget.mimeType)}`,
      );
      return {
        filename: ensureExtension(file.name, exportTarget.extension),
        mimeType: exportTarget.mimeType,
        buffer,
        revision: file.revision,
      };
    }

    if (!isDownloadableMime(file.mimeType)) {
      this.logger.debug(`Skipping unsupported Drive mime ${file.mimeType}`);
      return null;
    }

    const buffer = await this.driveDownload(
      accessToken,
      `/files/${encodeURIComponent(file.externalId)}?alt=media`,
    );
    return {
      filename: file.name.slice(0, 255),
      mimeType: file.mimeType,
      buffer,
      revision: file.revision,
    };
  }

  private requireClientId() {
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim();
    if (!clientId) {
      throw new Error('GOOGLE_CLIENT_ID is not configured');
    }
    return clientId;
  }

  private requireClientSecret() {
    const secret = this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim();
    if (!secret) {
      throw new Error('GOOGLE_CLIENT_SECRET is not configured');
    }
    return secret;
  }

  private async tokenRequest(
    params: Record<string, string>,
  ): Promise<{
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  }> {
    const body = new URLSearchParams({
      ...params,
      client_id: this.requireClientId(),
      client_secret: this.requireClientSecret(),
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Google token exchange failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };
  }

  private async fetchAbout(accessToken: string) {
    try {
      const data = await this.driveGet<{
        user?: { id?: string; emailAddress?: string };
      }>(accessToken, '/about?fields=user(id,emailAddress)');
      return data.user ?? null;
    } catch {
      return null;
    }
  }

  private async driveGet<T>(accessToken: string, path: string): Promise<T> {
    const response = await fetch(`https://www.googleapis.com/drive/v3${path}`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Google Drive API error (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return (await response.json()) as T;
  }

  private async driveDownload(
    accessToken: string,
    path: string,
  ): Promise<Buffer> {
    const response = await fetch(`https://www.googleapis.com/drive/v3${path}`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Google Drive download failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return Buffer.from(await response.arrayBuffer());
  }
}

function ensureExtension(name: string, extension: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith(extension)) return name.slice(0, 255);
  const base = name.replace(/\.[^.]+$/, '');
  return `${base}${extension}`.slice(0, 255);
}

function isDownloadableMime(mimeType: string) {
  return DOWNLOADABLE_PREFIXES.some(
    (prefix) => mimeType === prefix || mimeType.startsWith(prefix),
  );
}
