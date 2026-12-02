import { UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthUser } from './auth.types';
import { CustomerMfaChallengeService } from './customer-mfa-challenge.service';

const user: AuthUser = {
  id: 'user-1',
  email: 'member@example.com',
  name: 'Member',
  emailVerifiedAt: new Date(),
  sessionVersion: 1,
  activeOrganizationId: 'org-1',
  memberships: [],
  sessionId: 'pending-1',
};

describe('CustomerMfaChallengeService', () => {
  const customerMfa = {
    beginEnrollment: jest.fn(),
    reserveTotpAttempt: jest.fn(),
    clearTotpFailures: jest.fn(),
    reserveRecoveryAttempt: jest.fn(),
    clearRecoveryFailures: jest.fn(),
    commitEnrollment: jest.fn(),
    commitTotp: jest.fn(),
    commitRecoveryCode: jest.fn(),
    recordAction: jest.fn(),
  };
  const sessions = {
    completeVerifiedSession: jest.fn(),
  };
  const cookies = { getPostAuthRedirect: jest.fn(() => '/dashboard') };
  const service = new CustomerMfaChallengeService(
    customerMfa as never,
    sessions as never,
    cookies as never,
  );
  const response = {} as Response;

  beforeEach(() => {
    jest.clearAllMocks();
    sessions.completeVerifiedSession.mockImplementation(
      async (
        _user: AuthUser,
        _sessionId: string | undefined,
        _res: Response,
        apply?: (tx: object) => Promise<void>,
      ) => {
        if (apply) await apply({});
      },
    );
  });

  it('returns enrollment material for a pending credential', async () => {
    customerMfa.beginEnrollment.mockResolvedValue({
      secret: 'SECRET',
      otpauthUrl: 'otpauth://totp/example',
    });

    await expect(service.enroll(user)).resolves.toEqual({
      secret: 'SECRET',
      otpauthUrl: 'otpauth://totp/example',
    });
  });

  it('returns recovery codes only after the verified session is committed', async () => {
    const order: string[] = [];
    customerMfa.reserveTotpAttempt.mockImplementation(() => {
      order.push('reserve');
      return Promise.resolve();
    });
    customerMfa.commitEnrollment.mockImplementation(() => {
      order.push('commit');
      return Promise.resolve(['code-1', 'code-2']);
    });
    sessions.completeVerifiedSession.mockImplementation(
      async (
        _user: AuthUser,
        _sessionId: string | undefined,
        _res: Response,
        apply?: (tx: object) => Promise<void>,
      ) => {
        order.push('session-start');
        if (apply) await apply({});
        order.push('session-end');
      },
    );

    const result = await service.confirm(user, '123456', '127.0.0.1', response);

    expect(result.recoveryCodes).toEqual(['code-1', 'code-2']);
    expect(order).toEqual([
      'reserve',
      'session-start',
      'commit',
      'session-end',
    ]);
    expect(customerMfa.clearTotpFailures).toHaveBeenCalledWith('user-1');
  });

  it('does not return recovery codes when session issuance fails', async () => {
    customerMfa.commitEnrollment.mockResolvedValue(['code-1']);
    sessions.completeVerifiedSession.mockImplementation(
      async (
        _user: AuthUser,
        _sessionId: string | undefined,
        _res: Response,
        apply?: (tx: object) => Promise<void>,
      ) => {
        if (apply) await apply({});
        throw new Error('session insert failed');
      },
    );

    await expect(
      service.confirm(user, '123456', '127.0.0.1', response),
    ).rejects.toThrow('session insert failed');
    expect(customerMfa.clearTotpFailures).not.toHaveBeenCalled();
    expect(customerMfa.recordAction).not.toHaveBeenCalled();
  });

  it('completes a session after a valid TOTP code and does not return recovery codes', async () => {
    customerMfa.commitTotp.mockResolvedValue(true);

    const result = await service.verify(user, '123456', '127.0.0.1', response);

    expect(result).toEqual({
      redirectTo: '/dashboard',
      user: { id: user.id, email: user.email, name: user.name },
    });
    expect(result).not.toHaveProperty('recoveryCodes');
    expect(customerMfa.clearTotpFailures).toHaveBeenCalledWith('user-1');
  });

  it('does not clear the failure counter when the TOTP code is rejected', async () => {
    customerMfa.commitTotp.mockResolvedValue(false);

    await expect(
      service.verify(user, '123456', '127.0.0.1', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(customerMfa.clearTotpFailures).not.toHaveBeenCalled();
  });

  it('completes a session with a single-use recovery code', async () => {
    customerMfa.commitRecoveryCode.mockResolvedValueOnce(true);

    await expect(
      service.verifyRecovery(user, 'ABCD-EFGH', '127.0.0.1', response),
    ).resolves.toEqual({
      redirectTo: '/dashboard',
      user: { id: user.id, email: user.email, name: user.name },
    });

    customerMfa.commitRecoveryCode.mockResolvedValueOnce(false);
    await expect(
      service.verifyRecovery(user, 'ABCD-EFGH', '127.0.0.1', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(customerMfa.clearRecoveryFailures).toHaveBeenCalledTimes(1);
  });
});
