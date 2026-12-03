import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainAccessCard } from './DomainAccessCard';

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({ apiFetch: mocks.apiFetch }));

describe('DomainAccessCard', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders nothing when no organization matches', async () => {
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      data: { emailDomain: 'gmail.com', matches: [] },
    });
    const { container } = render(<DomainAccessCard />);
    await vi.waitFor(() =>
      expect(mocks.apiFetch).toHaveBeenCalledWith('/onboarding/domain-eligibility'),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('requests access and then shows the pending state', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        data: {
          emailDomain: 'company.com',
          matches: [
            {
              organizationId: 'org-1',
              organizationName: 'Company',
              pendingRequest: null,
              lastResolvedStatus: null,
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { id: 'req-1', status: 'PENDING', organizationName: 'Company' },
      });
    render(<DomainAccessCard />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Request access to Company' }),
    );
    expect(
      await screen.findByText(/was sent. An admin has to approve it/),
    ).toBeInTheDocument();
  });
});
