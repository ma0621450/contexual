import { Injectable, Logger } from '@nestjs/common';
import { ConnectorProvider } from '@contexual/database';
import type {
  ConnectorAdapter,
  ConnectorFetchedFile,
  ConnectorFolder,
  ConnectorOAuthTokens,
  ConnectorRemoteFile,
  ListFilesResult,
} from '../connector.adapter';
import { GoogleOAuthClient } from '../google-oauth.client';

const EXPORT_MAP: Record<string, { mimeType: string; extension: string }> = {
  'application/vnd.google-apps.document': {
    mimeType: 'text/plain',
    extension: '.txt',
  },
  'application/vnd.google-apps.presentation': {
    mimeType: 'text/plain',
    extension: '.txt',
  },
  'application/vnd.google-apps.spreadsheet': {
    mimeType: 'text/csv',
    extension: '.csv',
  },
  'application/vnd.google-apps.drawing': {
    mimeType: 'image/png',
    extension: '.png',
  },
};

@Injectable()
export class GoogleDriveAdapter implements ConnectorAdapter {
  readonly provider = ConnectorProvider.GOOGLE_DRIVE;
  private readonly logger = new Logger(GoogleDriveAdapter.name);

  constructor(private readonly google: GoogleOAuthClient) {}

  getAuthUrl(input: { state: string; redirectUri: string }) {
    return this.google.getAuthUrl({
      ...input,
      plugins: [ConnectorProvider.GOOGLE_DRIVE],
    });
  }

  exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectorOAuthTokens> {
    return this.google.exchangeCode(input);
  }

  refreshAccessToken(refreshToken: string): Promise<ConnectorOAuthTokens> {
    return this.google.refreshAccessToken(refreshToken);
  }

  revokeToken(token: string): Promise<void> {
    return this.google.revokeToken(token);
  }

  /** Sync path retired — live tools only. */
  async listFolders(_accessToken: string): Promise<ConnectorFolder[]> {
    return [];
  }

  async listFilesInFolders(
    _accessToken: string,
    _folderIds: string[],
  ): Promise<ListFilesResult> {
    return { files: [], scopedFolderIds: [] };
  }

  async fetchFile(
    accessToken: string,
    file: ConnectorRemoteFile,
  ): Promise<ConnectorFetchedFile | null> {
    const content = await this.readFileContent(accessToken, file.externalId);
    if (!content) return null;
    return {
      filename: content.name,
      mimeType: content.mimeType,
      buffer: Buffer.from(content.text, 'utf8'),
      revision: content.revision,
    };
  }

  async findFilesByName(
    accessToken: string,
    name: string,
    pageSize = 10,
  ): Promise<
    Array<{
      id: string;
      name: string;
      mimeType: string;
      webViewLink?: string;
      modifiedTime?: string;
    }>
  > {
    const safe = name.replace(/'/g, "\\'").slice(0, 200);
    const limit = Math.min(pageSize, 25);
    // Prefer exact title owned by the connected account — avoids deleting a
    // shared/sample doc with a similar name (common 403 source).
    const ownedExact = await this.queryDriveFiles(
      accessToken,
      `name = '${safe}' and trashed=false and 'me' in owners`,
      limit,
    );
    if (ownedExact.length) return ownedExact;

    const ownedContains = await this.queryDriveFiles(
      accessToken,
      `name contains '${safe}' and trashed=false and 'me' in owners`,
      limit,
    );
    if (ownedContains.length) return ownedContains;

    return this.queryDriveFiles(
      accessToken,
      `name contains '${safe}' and trashed=false`,
      limit,
    );
  }

  private async queryDriveFiles(
    accessToken: string,
    q: string,
    pageSize: number,
  ) {
    const params = new URLSearchParams({
      q,
      pageSize: String(pageSize),
      orderBy: 'modifiedTime desc',
      fields: 'files(id,name,mimeType,webViewLink,modifiedTime)',
      spaces: 'drive',
      corpora: 'user',
      includeItemsFromAllDrives: 'false',
      supportsAllDrives: 'false',
    });
    const response = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/drive/v3/files?${params}`,
    );
    if (!response.ok) {
      throw new Error(`Drive name search failed (${response.status})`);
    }
    const json = (await response.json()) as {
      files?: Array<{
        id: string;
        name: string;
        mimeType: string;
        webViewLink?: string;
        modifiedTime?: string;
      }>;
    };
    return json.files ?? [];
  }

  async searchFiles(
    accessToken: string,
    query: string,
    pageSize = 15,
  ): Promise<
    Array<{
      id: string;
      name: string;
      mimeType: string;
      webViewLink?: string;
      modifiedTime?: string;
    }>
  > {
    const limit = Math.min(pageSize, 25);
    const trimmed = query.trim();
    const browseOnly =
      !trimmed ||
      /^(what('?s| is| are)?\s+(in\s+)?(my\s+)?(google\s+)?drive\??|list(\s+my)?(\s+google)?\s*drive|show(\s+me)?(\s+my)?(\s+google)?\s*drive|browse(\s+my)?(\s+google)?\s*drive)$/i.test(
        trimmed,
      );

    if (!browseOnly) {
      const safe = trimmed.replace(/'/g, "\\'").slice(0, 200);
      const params = new URLSearchParams({
        q: `fullText contains '${safe}' and trashed=false`,
        pageSize: String(limit),
        fields:
          'files(id,name,mimeType,webViewLink,modifiedTime)',
        spaces: 'drive',
      });
      const response = await this.google.googleFetch(
        accessToken,
        `https://www.googleapis.com/drive/v3/files?${params}`,
      );
      if (!response.ok) {
        throw new Error(`Drive search failed (${response.status})`);
      }
      const json = (await response.json()) as {
        files?: Array<{
          id: string;
          name: string;
          mimeType: string;
          webViewLink?: string;
          modifiedTime?: string;
        }>;
      };
      const hits = json.files ?? [];
      if (hits.length > 0) return hits;
    }

    // Browse / empty search → recent files in My Drive (not a fullText query).
    const listParams = new URLSearchParams({
      q: "trashed=false and 'me' in owners",
      pageSize: String(limit),
      orderBy: 'modifiedTime desc',
      fields: 'files(id,name,mimeType,webViewLink,modifiedTime)',
      spaces: 'drive',
    });
    const listRes = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/drive/v3/files?${listParams}`,
    );
    if (!listRes.ok) {
      throw new Error(`Drive list failed (${listRes.status})`);
    }
    const listed = (await listRes.json()) as {
      files?: Array<{
        id: string;
        name: string;
        mimeType: string;
        webViewLink?: string;
        modifiedTime?: string;
      }>;
    };
    return listed.files ?? [];
  }

  async readFileContent(
    accessToken: string,
    fileId: string,
  ): Promise<{
    id: string;
    name: string;
    mimeType: string;
    text: string;
    revision?: string;
    webViewLink?: string;
  } | null> {
    const metaRes = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,webViewLink,md5Checksum,headRevisionId,version`,
    );
    if (!metaRes.ok) {
      throw new Error(`Drive get file failed (${metaRes.status})`);
    }
    const meta = (await metaRes.json()) as {
      id: string;
      name: string;
      mimeType: string;
      webViewLink?: string;
      md5Checksum?: string;
      headRevisionId?: string;
      version?: string;
    };
    const exportSpec = EXPORT_MAP[meta.mimeType];
    let bytes: Buffer;
    let outMime = meta.mimeType;
    if (exportSpec) {
      const exportRes = await this.google.googleFetch(
        accessToken,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportSpec.mimeType)}`,
      );
      if (!exportRes.ok) {
        throw new Error(`Drive export failed (${exportRes.status})`);
      }
      bytes = Buffer.from(await exportRes.arrayBuffer());
      outMime = exportSpec.mimeType;
    } else {
      const mediaRes = await this.google.googleFetch(
        accessToken,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      );
      if (!mediaRes.ok) {
        throw new Error(`Drive download failed (${mediaRes.status})`);
      }
      bytes = Buffer.from(await mediaRes.arrayBuffer());
    }
    const text = bytes.toString('utf8').slice(0, 80_000);
    return {
      id: meta.id,
      name: meta.name,
      mimeType: outMime,
      text,
      revision:
        meta.md5Checksum ||
        meta.headRevisionId ||
        meta.version ||
        undefined,
      webViewLink: meta.webViewLink,
    };
  }

  async createFile(
    accessToken: string,
    input: {
      name: string;
      mimeType?: string;
      content?: string;
      parents?: string[];
    },
  ) {
    const mimeType =
      input.mimeType ||
      (input.content
        ? 'application/vnd.google-apps.document'
        : 'application/vnd.google-apps.document');
    const metadata: Record<string, unknown> = {
      name: input.name,
      mimeType,
    };
    if (input.parents?.length) metadata.parents = input.parents;

    // Native Google Docs cannot be uploaded as multipart text — create then fill.
    if (mimeType === 'application/vnd.google-apps.document') {
      const response = await this.google.googleFetch(
        accessToken,
        'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink',
        { method: 'POST', body: JSON.stringify(metadata) },
      );
      if (!response.ok) {
        throw new Error(`Drive create failed (${response.status})`);
      }
      const created = (await response.json()) as {
        id: string;
        name: string;
        mimeType: string;
        webViewLink?: string;
      };
      if (input.content?.trim()) {
        await this.insertGoogleDocText(accessToken, created.id, input.content);
      }
      return created;
    }

    if (mimeType.startsWith('application/vnd.google-apps.') && !input.content) {
      const response = await this.google.googleFetch(
        accessToken,
        'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink',
        { method: 'POST', body: JSON.stringify(metadata) },
      );
      if (!response.ok) {
        throw new Error(`Drive create failed (${response.status})`);
      }
      return response.json();
    }

    const boundary = `promplex_${Date.now()}`;
    const body =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n` +
      `${input.content ?? ''}\r\n` +
      `--${boundary}--`;

    const response = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'content-type': `multipart/related; boundary=${boundary}`,
        },
        body,
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Drive create failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return response.json();
  }

  private async insertGoogleDocText(
    accessToken: string,
    documentId: string,
    content: string,
  ) {
    const response = await this.google.googleFetch(
      accessToken,
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: content.slice(0, 100_000),
              },
            },
          ],
        }),
      },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Google Doc write failed (${response.status}): ${text.slice(0, 200)}. Enable the Google Docs API in Google Cloud Console if this is a 403.`,
      );
    }
  }

  async updateFile(
    accessToken: string,
    fileId: string,
    input: { name?: string; content?: string; mimeType?: string },
  ) {
    const metaRes = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,webViewLink`,
    );
    if (!metaRes.ok) {
      throw new Error(`Drive file lookup failed (${metaRes.status})`);
    }
    const meta = (await metaRes.json()) as {
      id: string;
      name: string;
      mimeType: string;
      webViewLink?: string;
    };

    if (input.name && input.name !== meta.name) {
      const renameRes = await this.google.googleFetch(
        accessToken,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,webViewLink`,
        { method: 'PATCH', body: JSON.stringify({ name: input.name }) },
      );
      if (!renameRes.ok) {
        throw new Error(`Drive rename failed (${renameRes.status})`);
      }
      Object.assign(meta, await renameRes.json());
    }

    if (input.content === undefined) {
      return { ...meta, updated: true };
    }

    // Native Google Docs cannot use media upload — append via Docs API.
    if (meta.mimeType === 'application/vnd.google-apps.document') {
      await this.insertGoogleDocText(accessToken, fileId, `\n\n${input.content}`);
      return {
        id: meta.id,
        name: meta.name,
        mimeType: meta.mimeType,
        webViewLink: meta.webViewLink,
        updated: true,
      };
    }

    const mimeType = input.mimeType || meta.mimeType || 'text/plain';
    const response = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'content-type': mimeType,
        },
        body: input.content,
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      throw new Error(`Drive content update failed (${response.status})`);
    }
    return response.json();
  }

  async deleteFile(accessToken: string, fileId: string) {
    // Soft-delete into Trash (Drive UI behavior). Hard DELETE often 403s and
    // is harsher than users expect from chat.
    const metaResponse = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,ownedByMe,capabilities/canTrash,capabilities/canDelete&supportsAllDrives=true`,
    );
    if (metaResponse.ok) {
      const meta = (await metaResponse.json()) as {
        id?: string;
        name?: string;
        ownedByMe?: boolean;
        capabilities?: { canTrash?: boolean; canDelete?: boolean };
      };
      if (meta.ownedByMe === false && meta.capabilities?.canTrash === false) {
        throw new Error(
          `Drive delete failed (403): "${meta.name ?? fileId}" is not owned by the connected account and cannot be trashed. Pick a file you own, or remove it from Shared with me.`,
        );
      }
    }

    const response = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
      {
        method: 'PATCH',
        body: JSON.stringify({ trashed: true }),
      },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Drive delete failed (${response.status}): ${text.slice(0, 280) || 'could not move file to Trash'}`,
      );
    }
    return { id: fileId, deleted: true, trashed: true };
  }
}
