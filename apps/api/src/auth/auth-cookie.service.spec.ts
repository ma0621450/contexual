import { AuthCookieService } from './auth-cookie.service';
import {
  ACCESS_TOKEN_COOKIE,
  MFA_PENDING_COOKIE,
  REFRESH_TOKEN_COOKIE,
} from './auth.types';

describe('AuthCookieService deletion', () => {
  const service = new AuthCookieService(
    { sign: jest.fn(), verify: jest.fn() } as never,
    { get: jest.fn(), getOrThrow: jest.fn() } as never,
  );

  it('deletes production cookies with the same flags used to set them', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const res = { clearCookie: jest.fn(), cookie: jest.fn() };
    const expected = {
      httpOnly: true,
      secure: true,
      sameSite: 'lax' as const,
      path: '/',
    };

    try {
      service.clearAuthCookies(res as never);
      service.clearPendingCookie(res as never);
    } finally {
      process.env.NODE_ENV = previous;
    }

    expect(res.clearCookie).toHaveBeenCalledWith(ACCESS_TOKEN_COOKIE, expected);
    expect(res.clearCookie).toHaveBeenCalledWith(
      REFRESH_TOKEN_COOKIE,
      expected,
    );
    expect(res.clearCookie).toHaveBeenCalledWith(MFA_PENDING_COOKIE, expected);
    const calls = res.clearCookie.mock.calls as Array<[string, object]>;
    const names = calls.map((call) => call[0]);
    expect(names).toEqual(
      expect.arrayContaining([
        ACCESS_TOKEN_COOKIE,
        REFRESH_TOKEN_COOKIE,
        MFA_PENDING_COOKIE,
      ]),
    );
  });
});
