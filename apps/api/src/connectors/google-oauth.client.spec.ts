import { ConnectorProvider } from '@contexual/database';
import { scopesForPlugins } from './google-oauth.client';

describe('scopesForPlugins', () => {
  it('unions scopes for multi-plugin connect', () => {
    const scope = scopesForPlugins([
      ConnectorProvider.GOOGLE_DRIVE,
      ConnectorProvider.GOOGLE_GMAIL,
      ConnectorProvider.GOOGLE_CALENDAR,
    ]);
    expect(scope).toContain('https://www.googleapis.com/auth/drive');
    expect(scope).toContain('https://www.googleapis.com/auth/gmail.modify');
    expect(scope).toContain('https://www.googleapis.com/auth/calendar');
  });

  it('supports Drive-only connect', () => {
    const scope = scopesForPlugins([ConnectorProvider.GOOGLE_DRIVE]);
    expect(scope).toContain('https://www.googleapis.com/auth/drive');
    expect(scope).toContain('openid');
    expect(scope).toContain('email');
  });
});
