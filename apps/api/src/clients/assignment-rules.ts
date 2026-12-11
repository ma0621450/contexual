import { ForbiddenException } from '@nestjs/common';
import { ClientAssignmentRole } from '@contexual/database';

/**
 * Organization admins assign every client role.
 * A client manager may only add or remove contributors and viewers.
 * A manager cannot change a manager row, including their own.
 */
export function assertAssignmentChange(input: {
  actorIsOrgAdmin: boolean;
  actorIsClientManager: boolean;
  existingRole: ClientAssignmentRole | null;
  nextRole: ClientAssignmentRole | null;
}) {
  if (!input.actorIsOrgAdmin && !input.actorIsClientManager) {
    throw new ForbiddenException('You cannot change client assignments');
  }
  if (input.existingRole === ClientAssignmentRole.MANAGER && !input.actorIsOrgAdmin) {
    throw new ForbiddenException('Only an organization admin can change a client manager');
  }
  if (input.nextRole === ClientAssignmentRole.MANAGER && !input.actorIsOrgAdmin) {
    throw new ForbiddenException('Only an organization admin can appoint a client manager');
  }
  if (
    !input.actorIsOrgAdmin &&
    input.nextRole &&
    input.nextRole !== ClientAssignmentRole.CONTRIBUTOR &&
    input.nextRole !== ClientAssignmentRole.VIEWER
  ) {
    throw new ForbiddenException('You cannot assign that client role');
  }
}
