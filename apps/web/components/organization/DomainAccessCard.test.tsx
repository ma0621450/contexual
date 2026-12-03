import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainAccessCard } from './DomainAccessCard';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh, replace: vi.fn() }),
}));

const available = {
  organizationId: 'org-1',
  organizationName: 'Company',
  pendingRequest: null,
  lastResolvedStatus: null,
  joinAvailable: true,
  membership: null,
};

function eligibility(match: Record<string, unknown> | null) {
  return {
    ok: true,
    data: {
      emailDomain: 'company.com',
      matches: match ? [match] : [],
    },
  };
}

describe('DomainAccessCard', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders nothing when no organization matches', async () => {
    mocks.apiFetch.mockResolvedValue(eligibility(null));
    const { container } = render(<DomainAccessCard />);
    await vi.waitFor(() =>
      expect(mocks.apiFetch).toHaveBeenCalledWith('/onboarding/domain-eligibility'),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('requests access and then shows the pending state', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(eligibility(available))
      .mockResolvedValueOnce({
        ok: true,
        data: { id: 'req-1', status: 'PENDING', organizationName: 'Company' },
      });
    render(<DomainAccessCard />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Request access to Company' }),
    );
    expect(await screen.findByText(/Pending approval for Company/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
  });

  it('does not send a second request while one is already open', async () => {
    let release: (value: unknown) => void = () => undefined;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/onboarding/domain-eligibility') return eligibility(available);
      if (path !== '/onboarding/domain-join-requests') return { ok: true, data: {} };
      await gate;
      return { ok: true, data: { id: 'req-1', organizationName: 'Company' } };
    });
    render(<DomainAccessCard context="onboarding" />);
    const button = await screen.findByRole('button', { name: 'Request access to Company' });
    await userEvent.click(button);
    await userEvent.click(button);
    const posts = mocks.apiFetch.mock.calls.filter(
      ([path]) => path === '/onboarding/domain-join-requests',
    );
    expect(posts).toHaveLength(1);
    release(undefined);
    expect(await screen.findByRole('heading', { name: 'Waiting for approval' })).toBeInTheDocument();
  });

  it('shows a pending request that already exists on the server', async () => {
    mocks.apiFetch.mockResolvedValue(
      eligibility({
        ...available,
        pendingRequest: { id: 'req-1', createdAt: '2026-12-03T00:00:00.000Z' },
        joinAvailable: false,
      }),
    );
    render(<DomainAccessCard context="onboarding" />);
    expect(await screen.findByRole('heading', { name: 'Waiting for approval' })).toBeInTheDocument();
    expect(screen.getByText(/Pending approval for Company/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request access to Company' })).not.toBeInTheDocument();
  });

  it('opens the approved workspace without asking for a dashboard address', async () => {
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/onboarding/switch-organization') {
        return { ok: true, data: { redirectTo: '/dashboard' } };
      }
      return eligibility({
        ...available,
        lastResolvedStatus: 'APPROVED',
        joinAvailable: false,
        membership: { suspended: false },
      });
    });
    render(<DomainAccessCard context="onboarding" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Go to My Workspace' }));
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
    expect(mocks.refresh).toHaveBeenCalled();
    const [, options] = mocks.apiFetch.mock.calls.find(
      ([path]) => path === '/onboarding/switch-organization',
    ) as [string, { body: string }];
    expect(JSON.parse(options.body)).toEqual({ organizationId: 'org-1' });
  });

  it('updates an open pending screen when approval arrives', async () => {
    let approved = false;
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/onboarding/switch-organization') {
        return { ok: true, data: { redirectTo: '/dashboard' } };
      }
      return eligibility(
        approved
          ? {
              ...available,
              lastResolvedStatus: 'APPROVED',
              joinAvailable: false,
              membership: { suspended: false },
            }
          : {
              ...available,
              pendingRequest: { id: 'req-1', createdAt: '2026-12-03T00:00:00.000Z' },
              joinAvailable: false,
            },
      );
    });
    render(<DomainAccessCard context="onboarding" />);
    expect(await screen.findByRole('heading', { name: 'Waiting for approval' })).toBeInTheDocument();
    approved = true;
    window.dispatchEvent(new Event('focus'));
    expect(await screen.findByRole('heading', { name: 'Access approved' })).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Go to My Workspace' }));
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
  });

  it('explains a rejection and allows another request only when the domain still accepts one', async () => {
    mocks.apiFetch.mockResolvedValue(
      eligibility({
        ...available,
        lastResolvedStatus: 'REJECTED',
        joinAvailable: true,
        membership: null,
      }),
    );
    const { unmount } = render(<DomainAccessCard context="onboarding" />);
    expect(await screen.findByRole('heading', { name: 'Request declined' })).toBeInTheDocument();
    expect(screen.getByText(/not a member/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go to My Workspace' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request access to Company' })).toBeInTheDocument();
    unmount();

    mocks.apiFetch.mockResolvedValue(
      eligibility({
        ...available,
        lastResolvedStatus: 'REJECTED',
        joinAvailable: false,
        membership: null,
      }),
    );
    render(<DomainAccessCard context="onboarding" />);
    expect(await screen.findByRole('heading', { name: 'Request declined' })).toBeInTheDocument();
    expect(screen.getByText(/not a member/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request access to Company' })).not.toBeInTheDocument();
    expect(screen.getByText(/new request is not available/i)).toBeInTheDocument();
  });

  it('stops polling when the card unmounts', async () => {
    const clear = vi.spyOn(window, 'clearInterval');
    mocks.apiFetch.mockResolvedValue(
      eligibility({
        ...available,
        pendingRequest: { id: 'req-1', createdAt: '2026-12-03T00:00:00.000Z' },
      }),
    );
    const view = render(<DomainAccessCard context="onboarding" />);
    expect(await screen.findByRole('heading', { name: 'Waiting for approval' })).toBeInTheDocument();
    view.unmount();
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
  });
});
