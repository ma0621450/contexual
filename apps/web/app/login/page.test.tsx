import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './page';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  params: new URLSearchParams(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
  useSearchParams: () => mocks.params,
}));

describe('LoginPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.params.forEach((_value, key) => mocks.params.delete(key));
  });

  it('keeps the existing redirect when MFA is not required', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: {
        requiresMfa: false,
        redirectTo: '/dashboard',
        user: { name: 'Ada Lovelace' },
      },
    });
    render(<LoginPage />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(mocks.replace).not.toHaveBeenCalled();
    await vi.waitFor(
      () => {
        expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
      },
      { timeout: 2500 },
    );
  });

  it('opens the verification screen instead of the dashboard when MFA is required', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { requiresMfa: true, totpConfirmed: true, redirectTo: '/login?mfa=required' },
    });
    render(<LoginPage />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(mocks.replace).toHaveBeenCalledWith('/login?mfa=required&setup=0');
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('sends a removed member to onboarding instead of a saved dashboard address', async () => {
    mocks.params.set('from', '/dashboard');
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { requiresMfa: false, redirectTo: '/onboarding', user: { name: 'Ada' } },
    });
    render(<LoginPage />);
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'password123');
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await vi.waitFor(() => {
      expect(mocks.push).toHaveBeenCalledWith('/onboarding');
    });
  });

  it('shows verification when Google returns to the MFA step', () => {
    mocks.params.set('mfa', 'required');
    mocks.apiFetch.mockReturnValue(new Promise(() => undefined));
    render(<LoginPage />);

    expect(screen.getByRole('heading', { name: 'Checking your authenticator' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });
});
