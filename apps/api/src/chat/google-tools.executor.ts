import { Injectable } from '@nestjs/common';
import { ConnectorProvider } from '@contexual/database';
import type { ChatStreamEvent } from './chat.types';
import { type BuiltinAgentToolName } from './chat-tools';
import { ConnectorsService } from '../connectors/connectors.service';
import { GoogleCalendarAdapter } from '../connectors/adapters/google-calendar.adapter';
import { GoogleDriveAdapter } from '../connectors/adapters/google-drive.adapter';
import { GoogleGmailAdapter } from '../connectors/adapters/google-gmail.adapter';
import { ConnectorSupervisionService } from '../connector-supervision/connector-supervision.service';

@Injectable()
export class GoogleToolsExecutor {
  constructor(
    private readonly connectors: ConnectorsService,
    private readonly drive: GoogleDriveAdapter,
    private readonly gmail: GoogleGmailAdapter,
    private readonly calendar: GoogleCalendarAdapter,
    private readonly supervision: ConnectorSupervisionService,
  ) {}

  async execute(
    name: BuiltinAgentToolName,
    args: Record<string, unknown>,
    organizationId: string,
    userId: string,
    options?: { conversationId?: string | null; turnId?: string | null },
  ): Promise<{
    events: ChatStreamEvent[];
    text: string;
    hadResults: boolean;
  }> {
    const title = this.titleFor(name);
    const events: ChatStreamEvent[] = [
      { type: 'tool', title, status: 'running', detail: this.detail(args) },
    ];
    try {
      const bypass = args.__supervisionBypass === true;
      const cleanArgs = { ...args };
      delete cleanArgs.__supervisionBypass;
      delete cleanArgs.confirm;

      if (!bypass) {
        const connection = await this.connectors.resolvePluginConnection(
          organizationId,
          userId,
          this.providerFor(name),
        );
        const gate = await this.supervision.authorizeOrEnqueue(
          name,
          cleanArgs,
          {
            organizationId,
            userId,
            conversationId: options?.conversationId,
            turnId: options?.turnId,
            connectionId: connection?.id ?? null,
            provider: this.providerFor(name),
          },
        );
        if (gate.kind === 'pending') {
          events.push({
            type: 'tool',
            title,
            status: 'done',
            detail: 'Awaiting your approval',
          });
          return {
            events: [...events, ...gate.events],
            text: gate.text,
            hadResults: true,
          };
        }
      }

      const text = await this.run(name, cleanArgs, organizationId, userId);
      events.push({
        type: 'tool',
        title,
        status: 'done',
        // Never dump internal ids into the chat chip — keep those in `text` for the model only.
        detail: this.userFacingDetail(name, text),
      });
      return { events, text, hadResults: true };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Google tool failed';
      events.push({
        type: 'tool',
        title,
        status: 'error',
        detail: this.scrubIds(message).slice(0, 160),
      });
      return { events, text: message, hadResults: false };
    }
  }

  private providerFor(name: BuiltinAgentToolName): ConnectorProvider {
    if (name.startsWith('gmail_')) return ConnectorProvider.GOOGLE_GMAIL;
    if (name.startsWith('google_calendar_')) {
      return ConnectorProvider.GOOGLE_CALENDAR;
    }
    return ConnectorProvider.GOOGLE_DRIVE;
  }

  private async run(
    name: BuiltinAgentToolName,
    args: Record<string, unknown>,
    organizationId: string,
    userId: string,
  ): Promise<string> {
    if (name.startsWith('google_drive_') || name.startsWith('gmail_') || name.startsWith('google_calendar_')) {
      // handled below
    }

    if (name.startsWith('google_drive_')) {
      return this.withAuthRetry(
        organizationId,
        userId,
        ConnectorProvider.GOOGLE_DRIVE,
        async (token) => {
          if (name === 'google_drive_search') {
            const files = await this.drive.searchFiles(
              token,
              String(args.query ?? ''),
            );
            if (!files.length) return 'No Drive files matched.';
            return this.formatDriveListing(files);
          }
          if (name === 'google_drive_read') {
            const content = await this.drive.readFileContent(
              token,
              String(args.fileId ?? ''),
            );
            if (!content) return 'File not found or empty.';
            return `Drive file "${content.name}" (${content.mimeType}):\n${content.text}`;
          }
          if (name === 'google_drive_create') {
            const created = (await this.drive.createFile(token, {
              name: String(args.name ?? 'Untitled'),
              content: args.content != null ? String(args.content) : undefined,
              mimeType:
                args.mimeType != null
                  ? String(args.mimeType)
                  : 'application/vnd.google-apps.document',
            })) as {
              id?: string;
              name?: string;
              webViewLink?: string;
            };
            return [
              'Created Google Drive document successfully.',
              `Title: ${created.name ?? args.name}`,
              created.webViewLink ? `Link: ${created.webViewLink}` : '',
              created.id ? `id: ${created.id}` : '',
              'Tell the user the doc was created and share the link. Do not claim you only drafted it.',
            ]
              .filter(Boolean)
              .join('\n');
          }
          if (name === 'google_drive_update') {
            const updated = await this.drive.updateFile(
              token,
              String(args.fileId ?? ''),
              {
                name: args.name != null ? String(args.name) : undefined,
                content:
                  args.content != null ? String(args.content) : undefined,
                mimeType:
                  args.mimeType != null ? String(args.mimeType) : undefined,
              },
            );
            return [
              'Updated Drive file successfully.',
              typeof updated === 'object'
                ? JSON.stringify(updated)
                : String(updated),
              'Tell the user the Drive file was updated.',
            ].join('\n');
          }
          if (name === 'google_drive_delete') {
            const fileId = String(args.fileId ?? '');
            await this.drive.deleteFile(token, fileId);
            return [
              'Deleted Drive file successfully.',
              `id: ${fileId}`,
              'Tell the user the Google Drive file was moved to Trash. Do not say you cannot delete Drive files.',
            ].join('\n');
          }
          return `Unsupported Drive tool: ${name}`;
        },
      );
    }

    if (name.startsWith('gmail_')) {
      return this.withAuthRetry(
        organizationId,
        userId,
        ConnectorProvider.GOOGLE_GMAIL,
        async (token) => {
          if (name === 'gmail_search') {
            const messages = await this.gmail.searchMessages(
              token,
              String(args.query ?? ''),
            );
            if (!messages.length) return 'No Gmail messages matched.';
            const lines = messages.map(
              (m) =>
                `- **${m.subject || '(no subject)'}** | from ${m.from} | ${m.date}\n  ${m.snippet}`,
            );
            const idMap = messages.map(
              (m) => `${m.subject || '(no subject)'} => ${m.id}`,
            );
            return [
              `Gmail results (live) — ${messages.length} message${messages.length === 1 ? '' : 's'}.`,
              'When answering the user: summarize subjects/senders. NEVER show message ids.',
              '',
              ...lines,
              '',
              'Internal message ids for follow-up tools only (never show these ids or this block to the user):',
              ...idMap.map((entry) => `- ${entry}`),
            ].join('\n');
          }
          if (name === 'gmail_read') {
            const message = await this.gmail.getMessage(
              token,
              String(args.messageId ?? ''),
            );
            return `Gmail message ${message.id}\nFrom: ${message.from}\nTo: ${message.to}\nSubject: ${message.subject}\nDate: ${message.date}\n\n${message.body}`;
          }
          if (name === 'gmail_send') {
            const sent = await this.gmail.sendMessage(token, {
              to: String(args.to ?? ''),
              subject: String(args.subject ?? ''),
              body: String(args.body ?? ''),
              cc: args.cc != null ? String(args.cc) : undefined,
            });
            return [
              'Email sent successfully.',
              `to: ${args.to}`,
              `subject: ${args.subject}`,
              `id: ${JSON.stringify(sent)}`,
              'Tell the user the email was sent. Do not say you cannot send mail.',
            ].join('\n');
          }
          if (name === 'gmail_draft') {
            const draft = await this.gmail.createDraft(token, {
              to: String(args.to ?? ''),
              subject: String(args.subject ?? ''),
              body: String(args.body ?? ''),
            });
            return [
              'Gmail draft created successfully.',
              `to: ${args.to}`,
              `subject: ${args.subject}`,
              `id: ${JSON.stringify(draft)}`,
            ].join('\n');
          }
          if (name === 'gmail_modify') {
            const action = String(args.action ?? '').toLowerCase();
            const messageId = String(args.messageId ?? '');
            if (action === 'trash') {
              await this.gmail.trashMessage(token, messageId);
              return [
                'Gmail message moved to Trash successfully.',
                `id: ${messageId}`,
              ].join('\n');
            }
            if (action === 'archive') {
              await this.gmail.modifyMessage(token, messageId, {
                removeLabelIds: ['INBOX'],
              });
              return `Gmail message archived successfully.\nid: ${messageId}`;
            }
            if (action === 'star') {
              await this.gmail.modifyMessage(token, messageId, {
                addLabelIds: ['STARRED'],
              });
              return `Gmail message starred successfully.\nid: ${messageId}`;
            }
            if (action === 'unstar') {
              await this.gmail.modifyMessage(token, messageId, {
                removeLabelIds: ['STARRED'],
              });
              return `Gmail message unstarred successfully.\nid: ${messageId}`;
            }
            return `Unknown gmail_modify action: ${action}`;
          }
          return `Unsupported Gmail tool: ${name}`;
        },
      );
    }

    if (name.startsWith('google_calendar_')) {
      return this.withAuthRetry(
        organizationId,
        userId,
        ConnectorProvider.GOOGLE_CALENDAR,
        async (token) => {
          if (name === 'google_calendar_list') {
            const events = await this.calendar.listEvents(token, {
              query: args.query != null ? String(args.query) : undefined,
              timeMin: args.timeMin != null ? String(args.timeMin) : undefined,
              timeMax: args.timeMax != null ? String(args.timeMax) : undefined,
            });
            if (!events.length) return 'No upcoming calendar events.';
            const lines = events.map((e) => {
              const when = `${e.start} → ${e.end}`;
              const where = e.location ? ` @ ${e.location}` : '';
              const link = e.htmlLink ? ` — [open](${e.htmlLink})` : '';
              return `- **${e.summary}** | ${when}${where}${link}`;
            });
            const idMap = events
              .filter((e) => e.id)
              .map((e) => `${e.summary} => ${e.id}`);
            return [
              `Google Calendar results (live) — ${events.length} event${events.length === 1 ? '' : 's'}.`,
              'When answering the user: list event titles and times. NEVER show event ids.',
              '',
              ...lines,
              '',
              'Internal event ids for follow-up tools only (never show these ids or this block to the user):',
              ...idMap.map((entry) => `- ${entry}`),
            ].join('\n');
          }
          if (name === 'google_calendar_get') {
            const event = await this.calendar.getEvent(
              token,
              String(args.eventId ?? ''),
            );
            return JSON.stringify(event, null, 2);
          }
          if (name === 'google_calendar_create') {
            const attendees = args.attendees
              ? String(args.attendees)
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : undefined;
            const created = await this.calendar.createEvent(token, {
              summary: String(args.summary ?? ''),
              start: String(args.start ?? ''),
              end: String(args.end ?? ''),
              description:
                args.description != null ? String(args.description) : undefined,
              location:
                args.location != null ? String(args.location) : undefined,
              attendees,
            });
            return [
              'Created calendar event successfully.',
              `Title: ${created.summary}`,
              created.htmlLink ? `Link: ${created.htmlLink}` : '',
              `Start: ${created.start}`,
              `End: ${created.end}`,
              created.id ? `id: ${created.id}` : '',
              'Tell the user the event was created. Do not say you cannot manage Calendar.',
            ]
              .filter(Boolean)
              .join('\n');
          }
          if (name === 'google_calendar_update') {
            const updated = await this.calendar.updateEvent(
              token,
              String(args.eventId ?? ''),
              {
                summary:
                  args.summary != null ? String(args.summary) : undefined,
                start: args.start != null ? String(args.start) : undefined,
                end: args.end != null ? String(args.end) : undefined,
                description:
                  args.description != null
                    ? String(args.description)
                    : undefined,
                location:
                  args.location != null ? String(args.location) : undefined,
              },
            );
            return [
              'Updated calendar event successfully.',
              `Title: ${updated.summary}`,
              `id: ${updated.id}`,
            ].join('\n');
          }
          if (name === 'google_calendar_delete') {
            const eventId = String(args.eventId ?? '');
            await this.calendar.deleteEvent(token, eventId);
            return [
              'Deleted calendar event successfully.',
              `id: ${eventId}`,
              'Tell the user the event was cancelled/deleted.',
            ].join('\n');
          }
          return `Unsupported Calendar tool: ${name}`;
        },
      );
    }

    return `Unsupported Google tool: ${name}`;
  }

  private async token(
    organizationId: string,
    userId: string,
    provider: ConnectorProvider,
    options?: { forceRefresh?: boolean },
  ) {
    const connection = await this.connectors.resolvePluginConnection(
      organizationId,
      userId,
      provider,
    );
    if (!connection) {
      const label =
        provider === ConnectorProvider.GOOGLE_GMAIL
          ? 'Gmail'
          : provider === ConnectorProvider.GOOGLE_CALENDAR
            ? 'Google Calendar'
            : provider === ConnectorProvider.GOOGLE_DRIVE
              ? 'Google Drive'
              : String(provider);
      throw new Error(
        `${label} is not connected (or needs reconnect). Open Dashboard → Connectors and connect ${label}.`,
      );
    }
    return this.connectors.getValidAccessToken(connection, options);
  }

  /** Run an API call; on auth failure refresh once and retry. */
  private async withAuthRetry<T>(
    organizationId: string,
    userId: string,
    provider: ConnectorProvider,
    run: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    const accessToken = await this.token(organizationId, userId, provider);
    try {
      return await run(accessToken);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/\b(401|403|invalid_grant|unauthenticated|auth)\b/i.test(message)) {
        throw error;
      }
      const refreshed = await this.token(organizationId, userId, provider, {
        forceRefresh: true,
      });
      return run(refreshed);
    }
  }

  async findFileIdByName(
    organizationId: string,
    userId: string,
    title: string,
  ): Promise<string | null> {
    const token = await this.token(
      organizationId,
      userId,
      ConnectorProvider.GOOGLE_DRIVE,
    );
    const files = await this.drive.findFilesByName(token, title);
    const exact = files.filter(
      (file) => file.name.toLowerCase() === title.toLowerCase(),
    );
    if (exact.length === 1) return exact[0]?.id ?? null;
    // Ambiguous exact titles — refuse rather than trash the wrong file.
    if (exact.length > 1) return null;
    if (files.length === 1) return files[0]?.id ?? null;
    return null;
  }

  private titleFor(name: BuiltinAgentToolName) {
    if (name.startsWith('google_drive_')) return 'Google Drive';
    if (name.startsWith('gmail_')) return 'Gmail';
    if (name.startsWith('google_calendar_')) return 'Google Calendar';
    return name;
  }

  private detail(args: Record<string, unknown>) {
    // Prefer human query/title fields — never surface raw Google ids in the running chip.
    if (args.query != null && String(args.query).trim()) {
      return String(args.query).slice(0, 80);
    }
    if (args.subject != null && String(args.subject).trim()) {
      return String(args.subject).slice(0, 80);
    }
    if (args.summary != null && String(args.summary).trim()) {
      return String(args.summary).slice(0, 80);
    }
    if (args.name != null && String(args.name).trim()) {
      return String(args.name).slice(0, 80);
    }
    if (args.fileId != null || args.messageId != null || args.eventId != null) {
      return 'Working…';
    }
    return '';
  }

  /** Short chip text for the UI — never include Google ids or model-only instructions. */
  private userFacingDetail(name: BuiltinAgentToolName, text: string): string {
    const cleaned = this.scrubIds(text).trim();
    if (/successfully/i.test(cleaned)) {
      return this.firstUserLine(cleaned) || 'Done';
    }
    if (/^No (upcoming calendar events|Gmail messages|Drive files)/i.test(cleaned)) {
      return this.firstUserLine(cleaned) || 'No matches';
    }

    if (name === 'google_calendar_list') {
      const countMatch = cleaned.match(/(\d+)\s+event/i);
      if (countMatch) {
        return countMatch[1] === '1'
          ? '1 upcoming event'
          : `${countMatch[1]} upcoming events`;
      }
      return /no upcoming/i.test(cleaned) ? 'No upcoming events' : 'Calendar results';
    }

    if (name === 'gmail_search') {
      const countMatch = cleaned.match(/(\d+)\s+message/i);
      if (countMatch) {
        return countMatch[1] === '1' ? '1 message' : `${countMatch[1]} messages`;
      }
      return /no gmail/i.test(cleaned) ? 'No messages' : 'Gmail results';
    }

    if (name === 'google_drive_search') {
      const match = cleaned.match(/(\d+)\s+item/i);
      if (match) return `${match[1]} item${match[1] === '1' ? '' : 's'}`;
      return 'Drive results';
    }

    return this.firstUserLine(cleaned) || 'Done';
  }

  /** Drop internal "(live) / source of truth" lines from chip text. */
  private firstUserLine(text: string): string {
    const line =
      text
        .split('\n')
        .map((part) => part.trim())
        .find(
          (part) =>
            part &&
            !/\(live\)/i.test(part) &&
            !/source of truth/i.test(part) &&
            !/^do not ask/i.test(part) &&
            !/^use these as/i.test(part),
        ) ?? '';
    return line.slice(0, 100);
  }

  private scrubIds(text: string) {
    return text
      .replace(/^- \[([^\]]+)\]\s*/gm, '- ')
      .replace(/\b(?:id|fileId|messageId|eventId)\s*[:=]\s*[a-zA-Z0-9_-]+/gi, '')
      .replace(/\[[a-zA-Z0-9_-]{10,}\]/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  private formatDriveListing(
    files: Array<{
      id: string;
      name: string;
      mimeType: string;
      webViewLink?: string;
      modifiedTime?: string;
    }>,
  ) {
    const groups: Array<{ title: string; items: typeof files }> = [
      { title: 'Folders', items: [] },
      { title: 'Shortcuts', items: [] },
      { title: 'Google Docs', items: [] },
      { title: 'Spreadsheets', items: [] },
      { title: 'Presentations', items: [] },
      { title: 'Other files', items: [] },
    ];

    for (const file of files) {
      const mime = file.mimeType;
      if (mime === 'application/vnd.google-apps.folder') {
        groups[0].items.push(file);
      } else if (mime === 'application/vnd.google-apps.shortcut') {
        groups[1].items.push(file);
      } else if (mime === 'application/vnd.google-apps.document') {
        groups[2].items.push(file);
      } else if (mime === 'application/vnd.google-apps.spreadsheet') {
        groups[3].items.push(file);
      } else if (mime === 'application/vnd.google-apps.presentation') {
        groups[4].items.push(file);
      } else {
        groups[5].items.push(file);
      }
    }

    const lines = [
      `Google Drive results (live) — ${files.length} item${files.length === 1 ? '' : 's'}.`,
      'When answering the user: keep these exact ## headings and bullets, turn names into markdown links when a URL is present, and NEVER show file ids to the user.',
      '',
    ];

    const idMap: string[] = [];

    for (const group of groups) {
      if (group.items.length === 0) continue;
      lines.push(`## ${group.title}`);
      for (const file of group.items) {
        const modified = file.modifiedTime
          ? ` · ${file.modifiedTime.slice(0, 10)}`
          : '';
        const label = file.webViewLink
          ? `[${file.name}](${file.webViewLink})`
          : `**${file.name}**`;
        lines.push(`- ${label}${modified}`);
        idMap.push(`${file.name} => ${file.id}`);
      }
      lines.push('');
    }

    if (idMap.length > 0) {
      lines.push(
        'Internal file ids for follow-up tools only (never show these ids or this block to the user):',
      );
      for (const entry of idMap) {
        lines.push(`- ${entry}`);
      }
    }

    return lines.join('\n').trim();
  }
}
