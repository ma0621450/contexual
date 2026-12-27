import { ConnectorScope } from '@contexual/database';
import {
  assertScopeUserId,
  parseDriveConfig,
} from './connector.adapter';

describe('connector.adapter helpers', () => {
  it('parses folders and sync metadata from config', () => {
    const parsed = parseDriveConfig({
      folders: [{ id: 'f1', name: 'Docs' }, { id: '', name: 'bad' }],
      changesPageToken: 'token-1',
      needsFullSync: true,
      scopedFolderIds: ['f1', 'f2'],
      syncStartedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(parsed.folders).toEqual([{ id: 'f1', name: 'Docs' }]);
    expect(parsed.changesPageToken).toBe('token-1');
    expect(parsed.needsFullSync).toBe(true);
    expect(parsed.scopedFolderIds).toEqual(['f1', 'f2']);
    expect(parsed.syncStartedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('returns empty folders for invalid config', () => {
    expect(parseDriveConfig(null).folders).toEqual([]);
    expect(parseDriveConfig({ folders: 'nope' }).folders).toEqual([]);
  });

  it('requires userId for USER scope', () => {
    expect(assertScopeUserId(ConnectorScope.USER, 'u1')).toBe('u1');
    expect(assertScopeUserId(ConnectorScope.ORGANIZATION, 'u1')).toBeNull();
    expect(() => assertScopeUserId(ConnectorScope.USER, null)).toThrow(
      /require a userId/,
    );
  });
});
