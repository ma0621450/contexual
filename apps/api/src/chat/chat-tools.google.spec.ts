import { ConnectorProvider } from '@contexual/database';
import {
  googleToolsForQuery,
  isGoogleDriveDeleteIntent,
  requireConfirm,
  toolsForTurn,
} from './chat-tools';

describe('Google chat tools gating', () => {
  it('omits Google tools when nothing is connected', () => {
    const names = toolsForTurn(false, []).map((tool) => tool.name);
    expect(names).toEqual(['search_files']);
  });

  it('includes only connected plugin tools', () => {
    const names = toolsForTurn(false, [
      ConnectorProvider.GOOGLE_DRIVE,
      ConnectorProvider.GOOGLE_GMAIL,
    ]).map((tool) => tool.name);
    expect(names).toContain('google_drive_search');
    expect(names).toContain('gmail_send');
    expect(names).not.toContain('google_calendar_list');
    expect(names).not.toContain('github_repo_list');
  });

  it('includes GitHub tools when GitHub is connected', () => {
    const names = toolsForTurn(false, [ConnectorProvider.GITHUB]).map(
      (tool) => tool.name,
    );
    expect(names).toContain('github_repo_list');
    expect(names).toContain('github_pr_merge');
    expect(names).not.toContain('google_drive_search');
  });

  it('filters GitHub tools to the allowed permission set', () => {
    const names = toolsForTurn(
      false,
      [ConnectorProvider.GITHUB],
      '',
      new Set(['github_repo_list', 'github_file_get']),
    ).map((tool) => tool.name);
    expect(names).toContain('github_repo_list');
    expect(names).toContain('github_file_get');
    expect(names).not.toContain('github_repo_create');
    expect(names).not.toContain('github_repo_delete');
    expect(names).not.toContain('github_pr_merge');
  });

  it('blocks writes without confirm', () => {
    expect(requireConfirm({})).toMatch(/confirm=true/);
    expect(requireConfirm({ confirm: true })).toBeNull();
  });

  it('plans Drive search for browse questions', () => {
    const planned = googleToolsForQuery("what's in my google drive?", [
      ConnectorProvider.GOOGLE_DRIVE,
    ]);
    expect(planned.map((tool) => tool.name)).toEqual(['google_drive_search']);
  });

  it('plans Gmail search for casual inbox prompts', () => {
    const planned = googleToolsForQuery('any unread?', [
      ConnectorProvider.GOOGLE_GMAIL,
    ]);
    expect(planned).toEqual([
      { name: 'gmail_search', args: { query: 'is:unread' } },
    ]);
  });

  it('plans Calendar list for meetings tomorrow', () => {
    const planned = googleToolsForQuery('meetings tomorrow', [
      ConnectorProvider.GOOGLE_CALENDAR,
    ]);
    expect(planned).toHaveLength(1);
    expect(planned[0]?.name).toBe('google_calendar_list');
    expect(planned[0]?.args.timeMin).toBeTruthy();
    expect(planned[0]?.args.timeMax).toBeTruthy();
  });

  it('does not auto-search when the user asks to create a doc', () => {
    const planned = googleToolsForQuery(
      'Can you create a new doc stating what you can do using this google drive tool?',
      [ConnectorProvider.GOOGLE_DRIVE],
    );
    expect(planned).toEqual([]);
  });

  it('does not auto-search for send-email or schedule-meeting', () => {
    expect(
      googleToolsForQuery('send an email to a@b.com saying hi', [
        ConnectorProvider.GOOGLE_GMAIL,
      ]),
    ).toEqual([]);
    expect(
      googleToolsForQuery('schedule a meeting tomorrow at 3pm', [
        ConnectorProvider.GOOGLE_CALENDAR,
      ]),
    ).toEqual([]);
  });

  it('omits workspace search_files for Drive create requests', () => {
    const names = toolsForTurn(
      false,
      [ConnectorProvider.GOOGLE_DRIVE],
      'Create a Google Doc titled "What I Can Do with Google Drive"',
    ).map((tool) => tool.name);
    expect(names).toContain('google_drive_create');
    expect(names).not.toContain('search_files');
  });

  it('omits workspace search_files for inbox and calendar prompts', () => {
    expect(
      toolsForTurn(
        false,
        [ConnectorProvider.GOOGLE_GMAIL],
        'check my inbox',
      ).map((tool) => tool.name),
    ).not.toContain('search_files');
    expect(
      toolsForTurn(
        false,
        [ConnectorProvider.GOOGLE_CALENDAR],
        'meetings tomorrow',
      ).map((tool) => tool.name),
    ).not.toContain('search_files');
  });

  it('detects delete-this-document intents', () => {
    expect(isGoogleDriveDeleteIntent('now delete this document')).toBe(true);
    expect(isGoogleDriveDeleteIntent('delete that file')).toBe(true);
    expect(isGoogleDriveDeleteIntent('try deleting it now')).toBe(true);
  });

  it('does not require confirm on gmail_modify schema', () => {
    const tool = toolsForTurn(false, [ConnectorProvider.GOOGLE_GMAIL]).find(
      (item) => item.name === 'gmail_modify',
    );
    expect(tool?.parameters.required).toEqual(['messageId', 'action']);
  });
});
