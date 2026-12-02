import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MfaChallenge } from './MfaChallenge';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock('qrcode', () => ({
  default: {
    toString: vi.fn(async () => '<svg data-qr="true"></svg>'),
  },
}));

async function enterCode(code: string) {
  for (const [index, digit] of [...code].entries()) {
    await userEvent.type(screen.getByLabelText(`Digit ${index + 1}`), digit);
  }
}

describe('MfaChallenge', () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
    vi.spyOn(Storage.prototype, 'setItem');
  });

  it('verifies a six-digit code and follows the normal session redirect', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { redirectTo: '/dashboard', user: { id: 'user-1', email: 'a@b.c', name: 'A' } },
    });
    render(<MfaChallenge setup="verify" returnPath={null} />);

    await enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/auth/mfa/verify',
      expect.objectContaining({ body: JSON.stringify({ code: '123456' }) }),
    );
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it('shows an invalid authenticator code without opening the app', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Invalid authentication code',
    });
    render(<MfaChallenge setup="verify" returnPath={null} />);
    await enterCode('000000');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Invalid authentication code');
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('shows the rate-limit message from the API', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      error: 'Too many attempts. Please wait 15 minutes and try again.',
    });
    render(<MfaChallenge setup="verify" returnPath={null} />);
    await enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts');
  });

  it('returns to the settings action after verification without changing enforcement', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { redirectTo: '/dashboard' },
    });
    render(
      <MfaChallenge
        setup="verify"
        returnPath="/dashboard/settings?mfaAction=enable"
      />,
    );
    await enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(mocks.push).toHaveBeenCalledWith(
      '/dashboard/settings?mfaAction=enable',
    );
    expect(mocks.apiFetch.mock.calls.map((call) => call[0])).not.toContain(
      '/organizations/mfa-enforcement/enable',
    );
  });

  it('signs in with a recovery code', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { redirectTo: '/onboarding' },
    });
    render(<MfaChallenge setup="verify" returnPath="/dashboard/chat" />);
    await userEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    await userEvent.type(screen.getByLabelText('Recovery code'), 'ABCD-EFGH');
    await userEvent.click(screen.getByRole('button', { name: 'Verify recovery code' }));

    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/auth/mfa/recovery/verify',
      expect.objectContaining({ body: JSON.stringify({ code: 'ABCD-EFGH' }) }),
    );
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
  });

  it('enrolls, confirms, and shows recovery codes once', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        data: { secret: 'SECRETKEY', otpauthUrl: 'otpauth://totp/example' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          recoveryCodes: ['CODE-1111', 'CODE-2222'],
          redirectTo: '/dashboard',
        },
      });
    render(<MfaChallenge setup="enroll" returnPath={null} />);

    expect(await screen.findByRole('img', { name: 'Authenticator QR code' })).toBeInTheDocument();
    expect(screen.getByText('SECR ETKE Y')).toBeInTheDocument();
    await enterCode('654321');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm authenticator' }));

    expect(await screen.findByText('CODE-1111')).toBeInTheDocument();
    expect(screen.getByText(/shown once/i)).toBeInTheDocument();
    const continueButton = screen.getByRole('button', { name: 'Continue' });
    expect(continueButton).toBeDisabled();
    await userEvent.click(
      screen.getByRole('checkbox', { name: /I have saved these codes/ }),
    );
    await userEvent.click(continueButton);
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(sessionStorage.setItem).not.toHaveBeenCalled();
  });

  it('does not retry a settings policy change when the challenge expires', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Unauthorized',
    });
    render(
      <MfaChallenge
        setup="verify"
        returnPath="/dashboard/settings?mfaAction=enable"
      />,
    );
    await enterCode('123456');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByRole('heading', { name: 'Sign in again' })).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.apiFetch.mock.calls.map((call) => call[0])).not.toContain(
      '/organizations/mfa-enforcement/enable',
    );
  });

  it('cancels optional enrollment before the QR code is shown and returns to settings', async () => {
    let resolveEnroll: (value: unknown) => void = () => undefined;
    mocks.apiFetch.mockImplementation((path: string) => {
      if (path === '/auth/mfa/cancel') {
        return Promise.resolve({
          ok: true,
          data: { cancelled: true, requiresMfa: false },
        });
      }
      return new Promise((resolve) => {
        resolveEnroll = resolve;
      });
    });
    render(
      <MfaChallenge setup="enroll" returnPath="/dashboard/settings" />,
    );

    expect(screen.getByRole('heading', { name: 'Checking your authenticator' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Authenticator QR code' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mocks.apiFetch).toHaveBeenCalledWith('/auth/mfa/cancel', { method: 'POST' });
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/settings');
    resolveEnroll({
      ok: true,
      data: { secret: 'SECRETKEY', otpauthUrl: 'otpauth://totp/example' },
    });
  });

  it('cancels optional enrollment after the QR code is shown', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        data: { secret: 'SECRETKEY', otpauthUrl: 'otpauth://totp/example' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { cancelled: true, requiresMfa: false },
      });
    render(
      <MfaChallenge
        setup="enroll"
        returnPath="/dashboard/settings?mfaAction=enable"
      />,
    );

    expect(await screen.findByRole('img', { name: 'Authenticator QR code' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mocks.push).toHaveBeenCalledWith('/dashboard/settings');
    expect(mocks.apiFetch.mock.calls.map((call) => call[0])).not.toContain(
      '/organizations/mfa-enforcement/enable',
    );
  });

  it('keeps a required enrollment on the challenge when cancel is refused', async () => {
    mocks.apiFetch.mockImplementation((path: string) => {
      if (path === '/auth/mfa/cancel') {
        return Promise.resolve({
          ok: true,
          data: { cancelled: false, requiresMfa: true },
        });
      }
      return Promise.resolve({
        ok: true,
        data: { secret: 'SECRETKEY', otpauthUrl: 'otpauth://totp/example' },
      });
    });
    render(
      <MfaChallenge setup="enroll" returnPath="/dashboard/settings" />,
    );

    expect(
      await screen.findByRole('heading', { name: 'Set up your authenticator' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(
      await screen.findByText('Two-step verification is still required for this account.'),
    ).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Set up your authenticator' })).toBeInTheDocument();
  });

  it('offers settings after an enrollment step expires without starting a new sign-in', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Unauthorized',
    });
    render(
      <MfaChallenge setup="enroll" returnPath="/dashboard/settings" />,
    );

    expect(await screen.findByRole('heading', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to settings' })).toHaveAttribute(
      'href',
      '/dashboard/settings',
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('explains an expired pending sign-in', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Unauthorized',
    });
    render(<MfaChallenge setup="unknown" returnPath={null} />);

    expect(await screen.findByRole('heading', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to sign in' })).toHaveAttribute('href', '/login');
  });

  it('keeps a Google sign-in on the verification screen when an authenticator already exists', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'Authenticator is already enrolled',
    });
    render(<MfaChallenge setup="unknown" returnPath={null} />);

    expect(await screen.findByRole('heading', { name: 'Enter your code' })).toBeInTheDocument();
  });
});
