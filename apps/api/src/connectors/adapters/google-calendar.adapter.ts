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

@Injectable()
export class GoogleCalendarAdapter implements ConnectorAdapter {
  readonly provider = ConnectorProvider.GOOGLE_CALENDAR;

  constructor(private readonly google: GoogleOAuthClient) {}

  getAuthUrl(input: { state: string; redirectUri: string }) {
    return this.google.getAuthUrl({
      ...input,
      plugins: [ConnectorProvider.GOOGLE_CALENDAR],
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

  async listEvents(
    accessToken: string,
    input?: {
      timeMin?: string;
      timeMax?: string;
      query?: string;
      maxResults?: number;
    },
  ) {
    const params = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(Math.min(input?.maxResults ?? 15, 50)),
      timeMin: input?.timeMin || new Date().toISOString(),
    });
    if (input?.timeMax) params.set('timeMax', input.timeMax);
    if (input?.query) params.set('q', input.query.slice(0, 200));
    const response = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`,
    );
    if (!response.ok) {
      throw new Error(`Calendar list failed (${response.status})`);
    }
    const json = (await response.json()) as {
      items?: Array<Record<string, unknown>>;
    };
    return (json.items ?? []).map((event) => this.summarizeEvent(event));
  }

  async getEvent(accessToken: string, eventId: string) {
    const response = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
    );
    if (!response.ok) {
      throw new Error(`Calendar get failed (${response.status})`);
    }
    return this.summarizeEvent((await response.json()) as Record<string, unknown>);
  }

  async createEvent(
    accessToken: string,
    input: {
      summary: string;
      description?: string;
      location?: string;
      start: string;
      end: string;
      attendees?: string[];
    },
  ) {
    const body = {
      summary: input.summary,
      description: input.description,
      location: input.location,
      start: this.toEventTime(input.start),
      end: this.toEventTime(input.end),
      attendees: input.attendees?.map((email) => ({ email })),
    };
    const response = await this.google.googleFetch(
      accessToken,
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
      { method: 'POST', body: JSON.stringify(body) },
    );
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Calendar create failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return this.summarizeEvent((await response.json()) as Record<string, unknown>);
  }

  async updateEvent(
    accessToken: string,
    eventId: string,
    input: {
      summary?: string;
      description?: string;
      location?: string;
      start?: string;
      end?: string;
    },
  ) {
    const body: Record<string, unknown> = {};
    if (input.summary !== undefined) body.summary = input.summary;
    if (input.description !== undefined) body.description = input.description;
    if (input.location !== undefined) body.location = input.location;
    if (input.start) body.start = this.toEventTime(input.start);
    if (input.end) body.end = this.toEventTime(input.end);
    const response = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
    if (!response.ok) {
      throw new Error(`Calendar update failed (${response.status})`);
    }
    return this.summarizeEvent((await response.json()) as Record<string, unknown>);
  }

  async deleteEvent(accessToken: string, eventId: string) {
    const response = await this.google.googleFetch(
      accessToken,
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
      { method: 'DELETE' },
    );
    if (!response.ok && response.status !== 204) {
      throw new Error(`Calendar delete failed (${response.status})`);
    }
    return { id: eventId, deleted: true };
  }

  private toEventTime(iso: string) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      return { date: iso };
    }
    return { dateTime: iso };
  }

  private summarizeEvent(event: Record<string, unknown>) {
    const start = event.start as { dateTime?: string; date?: string } | undefined;
    const end = event.end as { dateTime?: string; date?: string } | undefined;
    return {
      id: String(event.id ?? ''),
      summary: String(event.summary ?? '(no title)'),
      description: event.description ? String(event.description).slice(0, 2000) : '',
      location: event.location ? String(event.location) : '',
      htmlLink: event.htmlLink ? String(event.htmlLink) : '',
      start: start?.dateTime || start?.date || '',
      end: end?.dateTime || end?.date || '',
      status: event.status ? String(event.status) : '',
    };
  }
}
