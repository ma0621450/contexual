import { Injectable } from '@nestjs/common';
import { ConnectorProvider } from '@contexual/database';
import type { ConnectorAdapter } from './connector.adapter';
import { GoogleCalendarAdapter } from './adapters/google-calendar.adapter';
import { GoogleDriveAdapter } from './adapters/google-drive.adapter';
import { GoogleGmailAdapter } from './adapters/google-gmail.adapter';
import { GithubAdapter } from './adapters/github.adapter';

@Injectable()
export class ConnectorRegistry {
  private readonly adapters: Map<ConnectorProvider, ConnectorAdapter>;

  constructor(
    googleDrive: GoogleDriveAdapter,
    googleGmail: GoogleGmailAdapter,
    googleCalendar: GoogleCalendarAdapter,
    github: GithubAdapter,
  ) {
    this.adapters = new Map<ConnectorProvider, ConnectorAdapter>([
      [ConnectorProvider.GOOGLE_DRIVE, googleDrive],
      [ConnectorProvider.GOOGLE_GMAIL, googleGmail],
      [ConnectorProvider.GOOGLE_CALENDAR, googleCalendar],
      [ConnectorProvider.GITHUB, github],
    ]);
  }

  get(provider: ConnectorProvider): ConnectorAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) {
      throw new Error(`No connector adapter registered for ${provider}`);
    }
    return adapter;
  }

  listProviders(): ConnectorProvider[] {
    return [...this.adapters.keys()];
  }
}
