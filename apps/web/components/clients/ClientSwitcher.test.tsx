import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientSwitcher } from './ClientSwitcher';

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
  { id: 'green', name: 'GreenLeaf', status: 'ACTIVE' as const },
];

describe('ClientSwitcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = '/dashboard/chat';
    mocks.apiFetch.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path === '/clients/active' && init?.method === 'POST') {
          return { ok: true, data: JSON.parse(init.body ?? '{}') };
        }
        return { ok: true, data: clients };
      },
    );
  });

  it('persists the selected client and reloads server state', async () => {
    const user = userEvent.setup();
    render(<ClientSwitcher activeClientId="nova" />);

    await user.click(await screen.findByRole('button', { name: 'GreenLeaf' }));

    await waitFor(() => {
      expect(mocks.apiFetch).toHaveBeenCalledWith('/clients/active', {
        method: 'POST',
        body: JSON.stringify({ clientId: 'green' }),
      });
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Switch client workspace' }),
    ).toHaveTextContent('Nova Digital');
  });

  it('clears the active client when the organization workspace is chosen', async () => {
    const user = userEvent.setup();
    render(<ClientSwitcher activeClientId="green" />);

    await user.click(
      await screen.findByRole('button', { name: 'Organization workspace' }),
    );

    await waitFor(() => {
      expect(mocks.apiFetch).toHaveBeenCalledWith('/clients/active', {
        method: 'POST',
        body: JSON.stringify({ clientId: null }),
      });
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('leaves a conversation URL when the client changes', async () => {
    mocks.pathname = '/dashboard/chat/nova-chat';
    const user = userEvent.setup();
    render(<ClientSwitcher activeClientId="nova" />);

    await user.click(await screen.findByRole('button', { name: 'GreenLeaf' }));

    await waitFor(() => {
      expect(mocks.push).toHaveBeenCalledWith('/dashboard/chat');
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
