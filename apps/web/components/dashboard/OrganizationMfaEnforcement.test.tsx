import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationMfaEnforcement } from './OrganizationMfaEnforcement';
import type { OrganizationMfaStatus } from '@/lib/auth/organization-mfa';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));

const disabled: OrganizationMfaStatus = {
  enforceMfa: false,
  activeMemberCount: 3,
  confirmedMemberCount: 1,
  unenrolledMemberCount: 2,
  canEnable: true,
  reason: null,
  reasonCode: null,
};

function statusResponse(status: OrganizationMfaStatus) {
  return { ok: true as const, data: status };
}

describe('OrganizationMfaEnforcement', () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
    mocks.push.mockReset();
  });

  it('hides policy actions from a member and does not fetch status', () => {
    render(<OrganizationMfaEnforcement isAdmin={false} />);

    expect(
      screen.getByText(
        'Only an active administrator can manage MFA enforcement for this workspace.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enable enforcement' })).toBeNull();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('renders the backend status for the active workspace', async () => {
    mocks.apiFetch.mockResolvedValue(statusResponse(disabled));
    render(<OrganizationMfaEnforcement isAdmin />);

    expect(await screen.findByText('MFA enforcement is disabled.')).toBeInTheDocument();
    expect(screen.getByText('Active members: 3')).toBeInTheDocument();
    expect(screen.getByText('Confirmed authenticators: 1')).toBeInTheDocument();
    expect(screen.getByText('Without a confirmed authenticator: 2')).toBeInTheDocument();
    expect(
      screen.getByText('This workspace meets the requirement to enable enforcement.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/another workspace/),
    ).toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledWith('/organizations/mfa-enforcement');
  });

  it('confirms enable, then shows the refreshed backend status', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockResolvedValue(statusResponse(disabled));
    render(<OrganizationMfaEnforcement isAdmin />);
    await screen.findByText('MFA enforcement is disabled.');

    await user.click(screen.getByRole('button', { name: 'Enable enforcement' }));
    expect(
      screen.getByText(/Members without a confirmed authenticator/),
    ).toBeInTheDocument();
    expect(screen.getByText('MFA enforcement is disabled.')).toBeInTheDocument();

    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        data: { enforceMfa: true, changed: true },
      })
      .mockResolvedValueOnce(
        statusResponse({ ...disabled, enforceMfa: true }),
      );
    await user.click(screen.getByRole('button', { name: 'Confirm and enable' }));

    expect(await screen.findByText('MFA enforcement is enabled.')).toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/mfa-enforcement/enable',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('confirms disable and explains that other requirements can remain', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockResolvedValue(
      statusResponse({ ...disabled, enforceMfa: true }),
    );
    render(<OrganizationMfaEnforcement isAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Disable enforcement' }));
    expect(
      screen.getByText(/another workspace or their own account/),
    ).toBeInTheDocument();

    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        data: { enforceMfa: false, changed: true },
      })
      .mockResolvedValueOnce(statusResponse(disabled));
    await user.click(screen.getByRole('button', { name: 'Confirm and disable' }));

    expect(await screen.findByText('MFA enforcement is disabled.')).toBeInTheDocument();
  });

  it('shows the backend reason when no eligible administrator can enable enforcement', async () => {
    mocks.apiFetch.mockResolvedValue(
      statusResponse({
        ...disabled,
        canEnable: false,
        reason: 'An active administrator with a confirmed authenticator is required',
        reasonCode: 'no_eligible_admin',
      }),
    );
    render(<OrganizationMfaEnforcement isAdmin />);

    expect(
      await screen.findByText(
        'An active administrator with a confirmed authenticator is required',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable enforcement' })).toBeDisabled();
  });

  it('shows a suspended workspace from the backend status', async () => {
    mocks.apiFetch.mockResolvedValue(
      statusResponse({
        ...disabled,
        canEnable: false,
        reason: 'This workspace is scheduled for deletion',
        reasonCode: 'organization_suspended',
      }),
    );
    render(<OrganizationMfaEnforcement isAdmin />);

    expect(
      await screen.findByText('This workspace is scheduled for deletion'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable enforcement' })).toBeDisabled();
  });

  it('shows a stale organization error and keeps the previous status', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockResolvedValue(statusResponse(disabled));
    render(<OrganizationMfaEnforcement isAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Enable enforcement' }));
    mocks.apiFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      code: 'stale_organization',
      error: 'Organization is no longer available',
    });
    await user.click(screen.getByRole('button', { name: 'Confirm and enable' }));

    expect(await screen.findByText('Organization is no longer available')).toBeInTheDocument();
    expect(screen.getByText('MFA enforcement is disabled.')).toBeInTheDocument();
  });

  it('shows an impersonation refusal from the backend', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockResolvedValue(statusResponse(disabled));
    render(<OrganizationMfaEnforcement isAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Enable enforcement' }));
    mocks.apiFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'impersonation_forbidden',
      error: 'Impersonation cannot change MFA enforcement',
    });
    await user.click(screen.getByRole('button', { name: 'Confirm and enable' }));

    expect(
      await screen.findByText('Impersonation cannot change MFA enforcement'),
    ).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('shows that a suspended administrator cannot manage the policy', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 403,
      code: 'insufficient_role',
      error: 'Only an active administrator can view MFA enforcement',
    });
    render(<OrganizationMfaEnforcement isAdmin />);

    expect(
      await screen.findByText('Only an active administrator can view MFA enforcement'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enable enforcement' })).toBeNull();
  });

  it('starts step-up and does not mark enforcement enabled', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockImplementation((path: string) => {
      if (path === '/organizations/mfa-enforcement') {
        return Promise.resolve(statusResponse(disabled));
      }
      if (path === '/organizations/mfa-enforcement/enable') {
        return Promise.resolve({
          ok: false,
          status: 401,
          code: 'mfa_assurance_required',
          error: 'Confirm your authenticator before changing MFA enforcement',
        });
      }
      if (path === '/auth/mfa/step-up') {
        return Promise.resolve({
          ok: true,
          data: { requiresMfa: true, totpConfirmed: true },
        });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<OrganizationMfaEnforcement isAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Enable enforcement' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and enable' }));

    expect(mocks.push).toHaveBeenCalledWith(
      '/login?mfa=required&setup=0&from=%2Fdashboard%2Fsettings%3FmfaAction%3Denable',
    );
    expect(screen.getByText('MFA enforcement is disabled.')).toBeInTheDocument();
  });

  it('does not treat a step-up that skipped verification as success', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockImplementation((path: string) => {
      if (path === '/organizations/mfa-enforcement') {
        return Promise.resolve(statusResponse(disabled));
      }
      if (path === '/organizations/mfa-enforcement/enable') {
        return Promise.resolve({
          ok: false,
          status: 401,
          code: 'mfa_assurance_required',
          error: 'Confirm your authenticator before changing MFA enforcement',
        });
      }
      return Promise.resolve({
        ok: true,
        data: { requiresMfa: false, assurance: 'PASSWORD' },
      });
    });
    render(<OrganizationMfaEnforcement isAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Enable enforcement' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and enable' }));

    expect(
      await screen.findByText(/Verification has not started/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/confirm this change yourself/),
    ).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.getByText('MFA enforcement is disabled.')).toBeInTheDocument();

    mocks.apiFetch.mockImplementation((path: string, options?: { body?: string }) => {
      if (
        path === '/auth/mfa/step-up' &&
        String(options?.body).includes('"enroll":true')
      ) {
        return Promise.resolve({
          ok: true,
          data: { requiresMfa: true, totpConfirmed: false },
        });
      }
      if (path === '/organizations/mfa-enforcement') {
        return Promise.resolve(statusResponse(disabled));
      }
      return Promise.resolve({
        ok: false,
        status: 401,
        code: 'mfa_assurance_required',
        error: 'Confirm your authenticator before changing MFA enforcement',
      });
    });
    await user.click(screen.getByRole('button', { name: 'Set up authenticator' }));

    expect(mocks.push).toHaveBeenCalledWith(
      '/login?mfa=required&setup=1&from=%2Fdashboard%2Fsettings%3FmfaAction%3Denable',
    );
    const enableCalls = mocks.apiFetch.mock.calls.filter(
      (call) => call[0] === '/organizations/mfa-enforcement/enable',
    );
    expect(enableCalls).toHaveLength(1);
    expect(screen.getByText('MFA enforcement is disabled.')).toBeInTheDocument();
  });

  it('asks for confirmation again after verification before changing the policy', async () => {
    const user = userEvent.setup();
    mocks.apiFetch.mockResolvedValue(statusResponse(disabled));
    render(<OrganizationMfaEnforcement isAdmin initialAction="enable" />);

    expect(
      await screen.findByText(/Members without a confirmed authenticator/),
    ).toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);

    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        data: { enforceMfa: true, changed: true },
      })
      .mockResolvedValueOnce(statusResponse({ ...disabled, enforceMfa: true }));
    await user.click(screen.getByRole('button', { name: 'Confirm and enable' }));

    expect(await screen.findByText('MFA enforcement is enabled.')).toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/mfa-enforcement/enable',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('does not send a second policy request while the first is saving', async () => {
    const user = userEvent.setup();
    let release: (value: { ok: true; data: { enforceMfa: boolean; changed: boolean } }) => void =
      () => undefined;
    mocks.apiFetch.mockImplementation((path: string) => {
      if (path === '/organizations/mfa-enforcement/enable') {
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(statusResponse(disabled));
    });
    render(<OrganizationMfaEnforcement isAdmin />);
    await user.click(await screen.findByRole('button', { name: 'Enable enforcement' }));
    const confirm = screen.getByRole('button', { name: 'Confirm and enable' });
    await user.click(confirm);
    expect(confirm).toBeDisabled();
    const enableCalls = mocks.apiFetch.mock.calls.filter(
      (call) => call[0] === '/organizations/mfa-enforcement/enable',
    );
    expect(enableCalls).toHaveLength(1);
    release({ ok: true, data: { enforceMfa: true, changed: true } });
    expect(
      await screen.findByText('MFA enforcement is now enabled for this workspace.'),
    ).toBeInTheDocument();
  });
});
