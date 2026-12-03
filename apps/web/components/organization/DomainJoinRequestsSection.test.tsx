import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainJoinRequestsSection } from './DomainJoinRequestsSection';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

const request = {
  id: 'req-1',
  userId: 'user-1',
  name: 'Person',
  email: 'person@company.com',
  matchedDomain: 'company.com',
  status: 'PENDING' as const,
  createdAt: '2026-12-03T00:00:00.000Z',
  resolvedAt: null,
  resolutionCode: null,
  rejectionNote: null,
};

describe('DomainJoinRequestsSection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows an empty queue', () => {
    render(<DomainJoinRequestsSection requests={[]} />);
    expect(screen.getByText('No pending requests')).toBeInTheDocument();
  });

  it('approves and rejects a request', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { ok: true } });
    render(<DomainJoinRequestsSection requests={[request]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/domain-join-requests/req-1/approve',
      expect.objectContaining({ method: 'POST' }),
    );

    render(<DomainJoinRequestsSection requests={[request]} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]!);
    await userEvent.type(screen.getByLabelText('Rejection note'), 'Not now');
    await userEvent.click(screen.getByRole('button', { name: 'Reject request' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/domain-join-requests/req-1/reject',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
