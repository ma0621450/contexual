import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsClient } from './SettingsClient';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, replace: mocks.replace }),
}));

describe('SettingsClient validation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects an empty profile name before making a request', async () => {
    render(
      <SettingsClient name="Member" email="member@example.com" hasAvatar={false} />,
    );
    const name = screen.getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('rejects mismatched passwords before making a request', async () => {
    render(
      <SettingsClient name="Member" email="member@example.com" hasAvatar={false} />,
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Change Password' }),
    );
    const dialog = screen.getByRole('dialog');
    await userEvent.type(
      within(dialog).getByLabelText('Current password'),
      'old-password',
    );
    await userEvent.type(
      within(dialog).getByLabelText('New password'),
      'new-password',
    );
    await userEvent.type(
      within(dialog).getByLabelText('Confirm new password'),
      'different-password',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Change Password' }),
    );

    expect(screen.getByText('New passwords do not match')).toBeInTheDocument();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('lets an admin save public sharing and keeps the control read-only for members', async () => {
    const sharing = { policy: 'ENABLED' as const, maxExpiry: 'UNLIMITED' as const };
    const { rerender } = render(
      <SettingsClient
        name="Admin"
        email="admin@example.com"
        isAdmin
        sharing={sharing}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Security & Privacy' })).toBeInTheDocument();
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, data: sharing });
    await userEvent.click(screen.getByRole('radio', { name: /Workspace only/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save sharing settings' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/sharing',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ policy: 'ORGANIZATION_ONLY', maxExpiry: 'UNLIMITED' }),
      }),
    );

    rerender(
      <SettingsClient
        name="Member"
        email="member@example.com"
        sharing={sharing}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Save sharing settings' })).toBeNull();
    expect(screen.getByText('Only an admin can change these settings.')).toBeInTheDocument();
  });

  it('previews a shorter retention period before an admin saves it', async () => {
    mocks.apiFetch.mockImplementation((path: string) => {
      if (String(path).includes('preview')) {
        return Promise.resolve({
          ok: true,
          data: {
            expiredConversationCount: 2,
            expiredFileCount: 1,
            conversations: [{ id: 'chat-1', title: 'Old plan', isArchived: true }],
            files: [{ id: 'file-1', filename: 'brief.pdf' }],
          },
        });
      }
      return Promise.resolve({ ok: true, data: {} });
    });
    render(
      <SettingsClient
        name="Admin"
        email="admin@example.com"
        isAdmin
        retention={{ conversationRetentionDays: null, fileRetentionDays: null }}
      />,
    );

    await userEvent.selectOptions(
      screen.getByLabelText('Conversation retention'),
      '30',
    );
    expect(
      await screen.findByText(/permanently deletes 2 conversations and 1 files/),
    ).toBeInTheDocument();
    expect(screen.getByText('Old plan (archived)')).toBeInTheDocument();
    expect(screen.getByText('brief.pdf')).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: 'Save and permanently delete' }),
    );
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      '/organizations/retention',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          conversationRetentionDays: 30,
          fileRetentionDays: null,
        }),
      }),
    );
  });

  it('shows retention choices to members without a save button', () => {
    render(
      <SettingsClient
        name="Member"
        email="member@example.com"
        retention={{ conversationRetentionDays: 90, fileRetentionDays: null }}
      />,
    );
    expect(screen.getByLabelText('Conversation retention')).toBeDisabled();
    expect(screen.getByLabelText('Uploaded file retention')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save retention settings' })).toBeNull();
    expect(screen.getByText(/Saved memories are kept/)).toBeInTheDocument();
  });
});
