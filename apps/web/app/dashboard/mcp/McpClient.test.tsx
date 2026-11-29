import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { McpClient } from './McpClient';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

describe('McpClient', () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
  });

  it('shows empty state and lets admins add a server', async () => {
    const user = userEvent.setup();
    render(<McpClient isAdmin servers={[]} />);

    expect(
      screen.getByRole('heading', { name: 'MCP servers' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/No MCP servers connected yet/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add server' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Name')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Server URL')).toBeInTheDocument();
  });

  it('validates URL before calling the API', async () => {
    const user = userEvent.setup();
    render(<McpClient isAdmin servers={[]} />);

    await user.click(screen.getByRole('button', { name: 'Add server' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Docs');
    await user.type(within(dialog).getByLabelText('Server URL'), 'not-a-url');
    await user.click(within(dialog).getByRole('button', { name: 'Connect' }));

    expect(screen.getByText(/valid http/i)).toBeInTheDocument();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('lists connected servers for members without manage actions', () => {
    render(
      <McpClient
        isAdmin={false}
        servers={[
          {
            id: 'srv-1',
            name: 'Docs',
            url: 'https://mcp.example.com',
            enabled: true,
            enabledTools: [],
            hasHeaders: false,
            lastError: null,
            lastConnectedAt: null,
            connectedAt: new Date().toISOString(),
            connectedByName: 'Ada',
          },
        ]}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Docs' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add server' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage' })).not.toBeInTheDocument();
  });
});
