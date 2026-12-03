import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainManagementSection } from './DomainManagementSection';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

const pending = {
  id: 'dom-1',
  domain: 'company.com',
  status: 'PENDING' as const,
  joinEnabled: false,
  challengeHost: '_promplex-verify.company.com',
  challengeRecord: 'promplex-verify=abc',
  challengeExpiresAt: '2026-12-10T00:00:00.000Z',
  verifiedAt: null,
  lastCheckedAt: null,
  createdAt: '2026-12-03T00:00:00.000Z',
};

describe('DomainManagementSection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows an empty state and the verification instructions', () => {
    render(<DomainManagementSection domains={[pending]} />);
    expect(screen.getByText('company.com')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Field' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'What to enter' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Type' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'TXT' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Host' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Value' })).toBeInTheDocument();
    expect(screen.getByText('_promplex-verify.company.com')).toBeInTheDocument();
    expect(screen.getByText('promplex-verify=abc')).toBeInTheDocument();
    expect(screen.getByText(/Verify this domain first/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Allow requests' })).toBeDisabled();
  });

  it('shows the public-domain error from the API', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      error: 'Public email providers cannot be used as an organization domain.',
    });
    render(<DomainManagementSection domains={[]} />);
    expect(screen.getByText('No company domains yet.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Company domain'), 'gmail.com');
    await userEvent.click(screen.getByRole('button', { name: 'Add domain' }));
    expect(
      await screen.findByText(/Public email providers/),
    ).toBeInTheDocument();
  });

  it('shows that a failed recheck turns requests off and replaces the TXT record', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: {
        ...pending,
        challengeRecord: 'promplex-verify=rotated',
      },
    });
    render(<DomainManagementSection domains={[{ ...pending, status: 'VERIFIED', joinEnabled: true }]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Recheck' }));
    expect(
      await screen.findByText(
        'company.com no longer matches DNS. Requests are off until you publish the new TXT record and verify again.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('promplex-verify=rotated')).toBeInTheDocument();
    expect(screen.getByText(/Verify this domain first/)).toBeInTheDocument();
  });

  it('shows a verification failure', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      error: 'DNS verification failed. Publish the TXT record and try again.',
    });
    render(<DomainManagementSection domains={[pending]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText(/DNS verification failed/)).toBeInTheDocument();
  });
});
