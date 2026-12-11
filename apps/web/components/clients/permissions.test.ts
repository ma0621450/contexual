import { describe, expect, it } from 'vitest';
import { clientPermissions } from './permissions';

describe('client permissions', () => {
  it('lets an organization admin assign managers and export', () => {
    const access = clientPermissions({
      isOrgAdmin: true,
      assignmentRole: null,
      archived: false,
    });
    expect(access.canAssignManager).toBe(true);
    expect(access.canExport).toBe(true);
    expect(access.canEditSettings).toBe(true);
  });

  it('lets a manager assign members and hides manager appointment', () => {
    const access = clientPermissions({
      isOrgAdmin: false,
      assignmentRole: 'MANAGER',
      archived: false,
    });
    expect(access.canAssignMember).toBe(true);
    expect(access.canAssignManager).toBe(false);
    expect(access.canExport).toBe(true);
  });

  it('hides export and settings from a viewer', () => {
    const access = clientPermissions({
      isOrgAdmin: false,
      assignmentRole: 'VIEWER',
      archived: false,
    });
    expect(access.canExport).toBe(false);
    expect(access.canEditSettings).toBe(false);
    expect(access.canAssignMember).toBe(false);
  });

  it('keeps restore available for a manager and disables edits while archived', () => {
    const access = clientPermissions({
      isOrgAdmin: false,
      assignmentRole: 'MANAGER',
      archived: true,
    });
    expect(access.canEditSettings).toBe(false);
    expect(access.canRestore).toBe(true);
    expect(access.canArchive).toBe(false);
  });
});
