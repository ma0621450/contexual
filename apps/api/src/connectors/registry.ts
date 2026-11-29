import { Injectable } from '@nestjs/common';
import { ConnectorProvider } from '@contexual/database';
import type { ConnectorAdapter } from './connector.adapter';
import { GoogleDriveAdapter } from './adapters/google-drive.adapter';

@Injectable()
export class ConnectorRegistry {
  private readonly adapters: Map<ConnectorProvider, ConnectorAdapter>;

  constructor(googleDrive: GoogleDriveAdapter) {
    this.adapters = new Map([[ConnectorProvider.GOOGLE_DRIVE, googleDrive]]);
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
