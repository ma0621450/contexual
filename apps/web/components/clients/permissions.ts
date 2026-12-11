export type ClientAssignmentRole = 'MANAGER' | 'CONTRIBUTOR' | 'VIEWER';

export type ClientPermissions = {
  canManage: boolean;
  canExport: boolean;
  canEditSettings: boolean;
  canAssignManager: boolean;
  canAssignMember: boolean;
  canArchive: boolean;
  canRestore: boolean;
};

export function clientPermissions(input: {
  isOrgAdmin: boolean;
  assignmentRole: ClientAssignmentRole | null;
  archived: boolean;
}): ClientPermissions {
  const canManage = input.isOrgAdmin || input.assignmentRole === 'MANAGER';
  return {
    canManage,
    canExport: canManage,
    canEditSettings: canManage && !input.archived,
    canAssignManager: input.isOrgAdmin && !input.archived,
    canAssignMember: canManage && !input.archived,
    canArchive: canManage && !input.archived,
    canRestore: canManage && input.archived,
  };
}
