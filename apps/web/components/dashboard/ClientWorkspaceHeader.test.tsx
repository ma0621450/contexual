import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientWorkspaceHeader } from './ClientWorkspaceHeader';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  pathname: '/dashboard/chat',
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
  usePathname: () => mocks.pathname,
}));
vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onSelect,
  }: {
    children: ReactNode;
    onSelect?: () => void;
  }) => (
    <button type="button" onClick={onSelect}>
      {children}
    </button>
  ),
}));

const clients = [
  { id: 'nova', name: 'Nova Digital', status: 'ACTIVE' as const },
  { id: 'test', name: 'test', status: 'ACTIVE' as const },
];

describe('ClientWorkspaceHeader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiFetch.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path === '/clients/active' && init?.method === 'POST') {
          return { ok: true, data: JSON.parse(init.body ?? '{}') };
        }
        return { ok: true, data: clients };
      },
    );
  });

  it('shows the client identity and leaves or switches from the header actions', async () => {
    const user = userEvent.setup();
    render(
      <ClientWorkspaceHeader
        activeClientId="nova"
        organizationName="panda"
      />,
    );

    expect(await screen.findByText('Nova Digital')).toBeInTheDocument();
    expect(screen.getByText('CLIENT WORKSPACE MODE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave Workspace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch Workspace' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nova Digital' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Leave Workspace' }));
    await waitFor(() => {
      expect(mocks.apiFetch).toHaveBeenCalledWith('/clients/active', {
        method: 'POST',
        body: JSON.stringify({ clientId: null }),
      });
    });

    await user.click(screen.getByRole('button', { name: 'test' }));
    await waitFor(() => {
      expect(mocks.apiFetch).toHaveBeenCalledWith('/clients/active', {
        method: 'POST',
        body: JSON.stringify({ clientId: 'test' }),
      });
    });
  });
});
