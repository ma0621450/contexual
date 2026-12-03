import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsClient } from './SettingsClient';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mocks.refresh,
    replace: mocks.replace,
    push: mocks.push,
  }),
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
    mocks.apiFetch.mockImplementation((path: string) => {
      if (path === '/organizations/mfa-enforcement') {
        return Promise.resolve({
          ok: true,
          data: {
            enforceMfa: false,
            activeMemberCount: 1,
            confirmedMemberCount: 1,
            unenrolledMemberCount: 0,
            canEnable: true,
            reason: null,
            reasonCode: null,
          },
        });
      }
      return Promise.resolve({ ok: true, data: sharing });
    });
    const { rerender } = render(
      <SettingsClient
        name="Admin"
        email="admin@example.com"
        isAdmin
        sharing={sharing}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Security & Privacy' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Two-step verification' })).toBeInTheDocument();
    expect(screen.getByText('Workspace MFA enforcement')).toBeInTheDocument();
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

    await userEvent.click(screen.getByLabelText('Conversation retention'));
    await userEvent.click(await screen.findByRole('option', { name: '30 days' }));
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

  it('starts authenticator setup and returns to settings without enabling enforcement', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { requiresMfa: true, totpConfirmed: false },
    });
    render(
      <SettingsClient
        name="Admin"
        email="admin@example.com"
        hasAvatar={false}
        isAdmin
        authenticatorConfirmed={false}
      />,
    );

    await userEvent.click(
      screen.getByRole('button', { name: 'Set up authenticator' }),
    );

    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/auth/mfa/step-up',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ enroll: true }),
      }),
    );
    expect(mocks.push).toHaveBeenCalledWith(
      '/login?mfa=required&setup=1&from=%2Fdashboard%2Fsettings',
    );
    expect(mocks.apiFetch.mock.calls.map((call) => call[0])).not.toContain(
      '/organizations/mfa-enforcement/enable',
    );
  });

  it('asks for a password and a current code before disabling an authenticator', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { disabled: true, requiresLogin: true, notified: true },
    });
    render(
      <SettingsClient name="Member" email="member@example.com" hasAvatar={false} />,
    );

    expect(
      screen.queryByRole('button', { name: 'Reset teammate authenticator' }),
    ).toBeNull();
    expect(
      screen.getByText(
        'Only an active administrator can manage MFA enforcement for this workspace.',
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Disable authenticator' }),
    );
    expect(
      screen.getByText('Enter your password and a current code.'),
    ).toBeInTheDocument();
    expect(mocks.apiFetch).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText('Current password'), 'secret-pass');
    await userEvent.type(screen.getByLabelText('Authenticator code'), '123456');
    await userEvent.click(
      screen.getByRole('button', { name: 'Disable authenticator' }),
    );

    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/auth/mfa/account/disable',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          currentPassword: 'secret-pass',
          code: '123456',
          method: 'totp',
        }),
      }),
    );
    expect(mocks.replace).toHaveBeenCalledWith('/login');
  });

  it('shows authenticator status and password reauthentication when a password was chosen', () => {
    render(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed
        mfaReauthentication="password"
      />,
    );
    expect(screen.getByText('Status: Enabled')).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Confirm with Google' })).toBeNull();
  });

  it('shows a not-enabled state without the disable form', () => {
    render(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed={false}
        mfaReauthentication="password"
      />,
    );
    expect(screen.getByText('Status: Not enabled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable authenticator' })).toBeNull();
  });

  it('asks a Google-only account to confirm with Google and then a current code', async () => {
    const { rerender } = render(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed
        mfaReauthentication="google"
      />,
    );
    expect(screen.getByRole('link', { name: 'Confirm with Google' })).toHaveAttribute(
      'href',
      '/api/auth/mfa/account/google',
    );
    expect(screen.queryByLabelText('Current password')).toBeNull();

    rerender(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed
        mfaReauthentication="google"
        googleReauthState="rejected"
      />,
    );
    expect(screen.getByText('Google confirmation failed. Try again.')).toBeInTheDocument();

    mocks.apiFetch.mockResolvedValue({
      ok: false,
      error: 'Invalid authentication code',
    });
    rerender(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed
        mfaReauthentication="google"
        googleReauthState="confirmed"
      />,
    );
    expect(screen.getByText('Google confirmation is ready.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Authenticator code'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Disable authenticator' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/auth/mfa/account/disable',
      expect.objectContaining({
        body: JSON.stringify({ code: '123456', method: 'totp' }),
      }),
    );
    expect(screen.getByText('Invalid authentication code')).toBeInTheDocument();
  });

  it('keeps password reauthentication and offers Google password setup for a linked account', async () => {
    const { rerender } = render(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed
        mfaReauthentication="password"
        passwordSetupAvailable
      />,
    );
    expect(screen.getByLabelText('Current password')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Confirm with Google to choose a password',
      }),
    ).toHaveAttribute('href', '/api/auth/mfa/account/google-password');

    rerender(
      <SettingsClient
        name="Member"
        email="member@example.com"
        hasAvatar={false}
        authenticatorConfirmed
        mfaReauthentication="password"
        passwordSetupAvailable
        passwordGoogleState="confirmed"
      />,
    );
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { requiresLogin: true },
    });
    await userEvent.type(screen.getByLabelText('New password'), 'fresh-password');
    await userEvent.type(
      screen.getByLabelText('Current authenticator code'),
      '123456',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose password' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/auth/mfa/account/choose-password',
      expect.objectContaining({
        body: JSON.stringify({
          newPassword: 'fresh-password',
          code: '123456',
          method: 'totp',
        }),
      }),
    );
    expect(screen.getByLabelText('Current password')).toBeInTheDocument();
  });

  it('hides domain management from members', () => {
    render(
      <SettingsClient name="Member" email="member@example.com" hasAvatar={false} />,
    );
    expect(screen.queryByRole('heading', { name: 'Domain management' })).not.toBeInTheDocument();
  });

  it('shows domain management to an admin', () => {
    render(
      <SettingsClient
        name="Admin"
        email="admin@company.com"
        hasAvatar={false}
        isAdmin
        domains={[
          {
            id: 'dom-1',
            domain: 'company.com',
            status: 'PENDING',
            joinEnabled: false,
            challengeHost: '_promplex-verify.company.com',
            challengeRecord: 'promplex-verify=abc',
            challengeExpiresAt: '2026-12-10T00:00:00.000Z',
            verifiedAt: null,
            lastCheckedAt: null,
            createdAt: '2026-12-03T00:00:00.000Z',
          },
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Domain management' })).toBeInTheDocument();
    expect(screen.getByText(/Verify this domain first/)).toBeInTheDocument();
  });
});
