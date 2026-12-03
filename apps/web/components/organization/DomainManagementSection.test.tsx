import { render, screen, within } from '@testing-library/react';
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

const verified = {
  ...pending,
  id: 'dom-2',
  domain: 'other.com',
  status: 'VERIFIED' as const,
  joinEnabled: true,
  challengeHost: '_promplex-verify.other.com',
  challengeRecord: 'promplex-verify=verified',
  verifiedAt: '2026-12-03T01:00:00.000Z',
};

function domainCard(name: string) {
  return screen.getByRole('listitem', { name });
}

describe('DomainManagementSection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows pending verification instructions and a disabled requests toggle', () => {
    render(<DomainManagementSection domains={[pending]} />);
    expect(screen.getByRole('heading', { name: 'company.com' })).toBeInTheDocument();
    expect(screen.getByText('Pending verification')).toBeInTheDocument();
    expect(screen.getByText('Requests off')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Field' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'What to enter' })).toBeInTheDocument();
    expect(screen.getByText('_promplex-verify.company.com')).toBeInTheDocument();
    expect(screen.getByText('promplex-verify=abc')).toBeInTheDocument();
    expect(screen.getByText(/Verify this domain first/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Recheck' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: 'Allow requests for company.com' }),
    ).toBeDisabled();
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
    expect(await screen.findByRole('alert')).toHaveTextContent(/Public email providers/);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps each domain on its own card', () => {
    render(<DomainManagementSection domains={[pending, verified]} />);
    const pendingCard = domainCard('company.com');
    const verifiedCard = domainCard('other.com');
    expect(within(pendingCard).getByRole('button', { name: 'Verify' })).toBeInTheDocument();
    expect(within(verifiedCard).queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
    expect(within(verifiedCard).getByRole('button', { name: 'Recheck' })).toBeInTheDocument();
    expect(within(verifiedCard).queryByText('promplex-verify=verified')).not.toBeInTheDocument();
    expect(within(pendingCard).getByText('promplex-verify=abc')).toBeInTheDocument();
  });

  it('reveals the DNS record for a verified domain on request', async () => {
    render(<DomainManagementSection domains={[verified]} />);
    expect(screen.queryByText('promplex-verify=verified')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'DNS record' }));
    expect(screen.getByText('_promplex-verify.other.com')).toBeInTheDocument();
    expect(screen.getByText('promplex-verify=verified')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify' })).not.toBeInTheDocument();
  });

  it('asks before replacing a DNS record', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { ...pending, challengeRecord: 'promplex-verify=new' },
    });
    render(<DomainManagementSection domains={[pending]} />);
    await userEvent.click(screen.getByRole('button', { name: 'New record' }));
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/current TXT record stops working/i);
    await userEvent.click(screen.getByRole('button', { name: 'Replace record' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/domains/dom-1/regenerate',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('enables requests without an extra confirmation', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { ...verified, joinEnabled: true },
    });
    render(<DomainManagementSection domains={[{ ...verified, joinEnabled: false }]} />);
    await userEvent.click(screen.getByRole('switch', { name: 'Allow requests for other.com' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/domains/dom-2',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ joinEnabled: true }),
      }),
    );
  });

  it('asks before turning requests off', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { ...verified, joinEnabled: false },
    });
    render(<DomainManagementSection domains={[verified]} />);
    await userEvent.click(screen.getByRole('switch', { name: 'Allow requests for other.com' }));
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Turn off requests' }));
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      '/organizations/domains/dom-2',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ joinEnabled: false }),
      }),
    );
  });

  it('shows that a failed recheck turns requests off and replaces the TXT record', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: {
        ...pending,
        challengeRecord: 'promplex-verify=rotated',
      },
    });
    render(
      <DomainManagementSection domains={[{ ...pending, status: 'VERIFIED', joinEnabled: true }]} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Recheck' }));
    expect(
      await screen.findByText(
        'company.com no longer matches DNS. Requests are off until you publish the new TXT record and verify again.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('promplex-verify=rotated')).toBeInTheDocument();
    expect(screen.getByText(/Verify this domain first/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify' })).toBeInTheDocument();
  });

  it('shows a verification failure on the pending domain', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: false,
      error: 'DNS verification failed. Publish the TXT record and try again.',
    });
    render(<DomainManagementSection domains={[pending]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/DNS verification failed/);
    expect(screen.getByRole('button', { name: 'Verify' })).toBeEnabled();
  });
});
