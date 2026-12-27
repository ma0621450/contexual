import { ConfigService } from '@nestjs/config';
import { ConnectorProvider } from '@contexual/database';
import { GoogleOAuthClient } from '../google-oauth.client';
import { GoogleDriveAdapter } from './google-drive.adapter';

describe('GoogleDriveAdapter', () => {
  const config = {
    get: (key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client.apps.googleusercontent.com';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'secret';
      return undefined;
    },
  } as ConfigService;

  const google = new GoogleOAuthClient(config);
  const adapter = new GoogleDriveAdapter(google);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds an offline consent auth URL with full Drive scope', () => {
    const { url } = adapter.getAuthUrl({
      state: 'abc',
      redirectUri: 'http://localhost:3001/api/connectors/google/callback',
    });
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('access_type=offline');
    expect(url).toContain(encodeURIComponent('https://www.googleapis.com/auth/drive'));
    expect(url).toContain('state=abc');
  });

  it('searches Drive files live', async () => {
    jest.spyOn(google, 'googleFetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        files: [
          {
            id: 'f1',
            name: 'Spec',
            mimeType: 'application/vnd.google-apps.document',
            webViewLink: 'https://docs.google.com/document/d/f1',
          },
        ],
      }),
    } as Response);

    const files = await adapter.searchFiles('token', 'spec');
    expect(files).toEqual([
      expect.objectContaining({ id: 'f1', name: 'Spec' }),
    ]);
  });

  it('returns empty lists for retired sync methods', async () => {
    expect(await adapter.listFolders('token')).toEqual([]);
    expect(await adapter.listFilesInFolders('token', ['x'])).toEqual({
      files: [],
      scopedFolderIds: [],
    });
    expect(adapter.provider).toBe(ConnectorProvider.GOOGLE_DRIVE);
  });

  it('trashes files instead of hard-deleting', async () => {
    const fetchSpy = jest.spyOn(google, 'googleFetch').mockImplementation(async (_token, url, init) => {
      if (String(url).includes('fields=id,name,ownedByMe')) {
        return {
          ok: true,
          json: async () => ({
            id: 'f1',
            name: 'Doc',
            ownedByMe: true,
            capabilities: { canTrash: true, canDelete: true },
          }),
        } as Response;
      }
      expect(init?.method).toBe('PATCH');
      expect(init?.body).toContain('"trashed":true');
      return { ok: true, json: async () => ({ id: 'f1', trashed: true }) } as Response;
    });

    await expect(adapter.deleteFile('token', 'f1')).resolves.toEqual({
      id: 'f1',
      deleted: true,
      trashed: true,
    });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('prefers owned exact name matches when resolving by title', async () => {
    let calls = 0;
    jest.spyOn(google, 'googleFetch').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: true,
          json: async () => ({
            files: [
              {
                id: 'owned',
                name: 'Mine',
                mimeType: 'application/vnd.google-apps.document',
              },
            ],
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({ files: [] }) } as Response;
    });

    const files = await adapter.findFilesByName('token', 'Mine');
    expect(files[0]?.id).toBe('owned');
    expect(calls).toBe(1);
  });
});
