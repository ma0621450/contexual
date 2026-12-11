import { ForbiddenException } from '@nestjs/common';
import { ClientAssignmentRole } from '@contexual/database';
import { assertAssignmentChange } from './assignment-rules';

describe('client assignment authorization', () => {
  it('lets an organization admin appoint a manager', () => {
    expect(() =>
      assertAssignmentChange({
        actorIsOrgAdmin: true,
        actorIsClientManager: false,
        existingRole: null,
        nextRole: ClientAssignmentRole.MANAGER,
      }),
    ).not.toThrow();
  });

  it('rejects a manager appointing a manager', () => {
    expect(() =>
      assertAssignmentChange({
        actorIsOrgAdmin: false,
        actorIsClientManager: true,
        existingRole: null,
        nextRole: ClientAssignmentRole.MANAGER,
      }),
    ).toThrow(ForbiddenException);
  });

  it('lets a manager remove a viewer', () => {
    expect(() =>
      assertAssignmentChange({
        actorIsOrgAdmin: false,
        actorIsClientManager: true,
        existingRole: ClientAssignmentRole.VIEWER,
        nextRole: null,
      }),
    ).not.toThrow();
  });

  it('rejects a contributor changing assignments', () => {
    expect(() =>
      assertAssignmentChange({
        actorIsOrgAdmin: false,
        actorIsClientManager: false,
        existingRole: ClientAssignmentRole.VIEWER,
        nextRole: null,
      }),
    ).toThrow(ForbiddenException);
  });
});
