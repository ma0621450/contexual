import { Injectable } from '@nestjs/common';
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

function encodeBase64Url(raw: string) {
  return Buffer.from(raw)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

@Injectable()
export class GoogleGmailAdapter implements ConnectorAdapter {
  readonly provider = ConnectorProvider.GOOGLE_GMAIL;

  constructor(private readonly google: GoogleOAuthClient) {}

  getAuthUrl(input: { state: string; redirectUri: string }) {
    return this.google.getAuthUrl({
      ...input,
      plugins: [ConnectorProvider.GOOGLE_GMAIL],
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
    _accessToken: string,
    _file: ConnectorRemoteFile,
  ): Promise<ConnectorFetchedFile | null> {
    return null;
  }

  async searchMessages(accessToken: string, query: string, maxResults = 10) {
    const params = new URLSearchParams({
      q: query.slice(0, 500),
      maxResults: String(Math.min(maxResults, 25)),
    });
    const listRes = await this.google.googleFetch(
      accessToken,
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`,
    );
    if (!listRes.ok) {
      throw new Error(`Gmail search failed (${listRes.status})`);
    }
    const list = (await listRes.json()) as {
      messages?: Array<{ id: string; threadId: string }>;
    };
    const messages = list.messages ?? [];
    const detailed: Array<Awaited<ReturnType<GoogleGmailAdapter['getMessage']>>> =
      [];
    for (const message of messages.slice(0, maxResults)) {
      detailed.push(await this.getMessage(accessToken, message.id));
    }
    return detailed;
  }

  async getMessage(accessToken: string, messageId: string) {
    const response = await this.google.googleFetch(
      accessToken,
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`,
    );
    if (!response.ok) {
      throw new Error(`Gmail get message failed (${response.status})`);
    }
    const json = (await response.json()) as {
      id: string;
      threadId: string;
      snippet?: string;
      labelIds?: string[];
      payload?: {
        headers?: Array<{ name: string; value: string }>;
        body?: { data?: string };
        parts?: Array<{ mimeType?: string; body?: { data?: string } }>;
      };
    };
    const headers = json.payload?.headers ?? [];
    const header = (name: string) =>
      headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ??
      '';
    const body = this.extractBody(json.payload);
    return {
      id: json.id,
      threadId: json.threadId,
      snippet: json.snippet ?? '',
      subject: header('Subject'),
      from: header('From'),
      to: header('To'),
      date: header('Date'),
      labelIds: json.labelIds ?? [],
      body: body.slice(0, 40_000),
    };
  }

  async sendMessage(
    accessToken: string,
    input: { to: string; subject: string; body: string; cc?: string },
  ) {
    const lines = [
      `To: ${input.to}`,
      input.cc ? `Cc: ${input.cc}` : null,
      `Subject: ${input.subject}`,
      'Content-Type: text/plain; charset=UTF-8',
      '',
      input.body,
    ].filter((line): line is string => line !== null);
    const raw = encodeBase64Url(lines.join('\r\n'));
    const response = await this.google.googleFetch(
      accessToken,
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      { method: 'POST', body: JSON.stringify({ raw }) },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Gmail send failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return response.json();
  }

  async createDraft(
    accessToken: string,
    input: { to: string; subject: string; body: string },
  ) {
    const lines = [
      `To: ${input.to}`,
      `Subject: ${input.subject}`,
      'Content-Type: text/plain; charset=UTF-8',
      '',
      input.body,
    ];
    const raw = encodeBase64Url(lines.join('\r\n'));
    const response = await this.google.googleFetch(
      accessToken,
      'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
      {
        method: 'POST',
        body: JSON.stringify({ message: { raw } }),
      },
    );
    if (!response.ok) {
      throw new Error(`Gmail draft failed (${response.status})`);
    }
    return response.json();
  }

  async modifyMessage(
    accessToken: string,
    messageId: string,
    input: { addLabelIds?: string[]; removeLabelIds?: string[] },
  ) {
    const response = await this.google.googleFetch(
      accessToken,
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/modify`,
      {
        method: 'POST',
        body: JSON.stringify({
          addLabelIds: input.addLabelIds ?? [],
          removeLabelIds: input.removeLabelIds ?? [],
        }),
      },
    );
    if (!response.ok) {
      throw new Error(`Gmail modify failed (${response.status})`);
    }
    return response.json();
  }

  async trashMessage(accessToken: string, messageId: string) {
    const response = await this.google.googleFetch(
      accessToken,
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/trash`,
      { method: 'POST', body: '{}' },
    );
    if (!response.ok) {
      throw new Error(`Gmail trash failed (${response.status})`);
    }
    return response.json();
  }

  private extractBody(
    payload:
      | {
          body?: { data?: string };
          parts?: Array<{ mimeType?: string; body?: { data?: string } }>;
        }
      | undefined,
  ): string {
    if (!payload) return '';
    if (payload.body?.data) {
      return Buffer.from(
        payload.body.data.replace(/-/g, '+').replace(/_/g, '/'),
        'base64',
      ).toString('utf8');
    }
    for (const part of payload.parts ?? []) {
      if (
        (part.mimeType === 'text/plain' || part.mimeType === 'text/html') &&
        part.body?.data
      ) {
        return Buffer.from(
          part.body.data.replace(/-/g, '+').replace(/_/g, '/'),
          'base64',
        ).toString('utf8');
      }
    }
    return '';
  }
}
