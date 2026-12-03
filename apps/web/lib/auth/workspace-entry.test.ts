import { describe, expect, it } from 'vitest';
import { workspaceEntry } from './workspace-entry';

const member = {
  organizationId: 'org-1',
  suspended: false,
};

describe('workspaceEntry', () => {
  it('keeps an active member in the dashboard', () => {
    expect(
      workspaceEntry({
        activeOrganizationId: 'org-1',
        role: 'MEMBER',
        memberships: [member],
      }),
    ).toBe('ready');
  });

  it('sends a removed member to onboarding', () => {
    expect(
      workspaceEntry({
        activeOrganizationId: 'org-1',
        role: null,
        memberships: [],
      }),
    ).toBe('onboarding');
    expect(workspaceEntry(null)).toBe('recover');
  });

  it('does not treat a suspended membership as access', () => {
    expect(
      workspaceEntry({
        activeOrganizationId: 'org-1',
        role: null,
        memberships: [{ organizationId: 'org-1', suspended: true }],
      }),
    ).toBe('suspended');
  });

  it('selects another workspace when the removed organization was the active one', () => {
    expect(
      workspaceEntry({
        activeOrganizationId: null,
        role: null,
        memberships: [{ organizationId: 'org-2', suspended: false }],
      }),
    ).toBe('choose');
  });
});
