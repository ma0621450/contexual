import { createHmac } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const apiBase = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:3001/api';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(secret: string): Buffer {
  const normalized = secret.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of normalized) {
    const index = BASE32.indexOf(character);
    if (index === -1) throw new Error('Invalid authenticator secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totp(secret: string): string {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return (binary % 1_000_000).toString().padStart(6, '0');
}

async function registerVerified(
  context: BrowserContext,
  email: string,
  name: string,
) {
  const register = await context.request.post(`${apiBase}/auth/register`, {
    data: { name, email, password: 'password123' },
  });
  expect(register.ok()).toBeTruthy();
  const verify = await context.request.post(`${apiBase}/auth/verify-email`, {
    data: { otp: '0000' },
  });
  expect(verify.ok()).toBeTruthy();
}

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill('password123');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/mfa=required|\/dashboard\/chat/, {
    timeout: 15_000,
  });
}

async function expectEnforcement(page: Page, state: 'enabled' | 'disabled') {
  await expect(
    page.getByText(
      state === 'enabled'
        ? 'MFA enforcement is enabled.'
        : 'MFA enforcement is disabled.',
    ),
  ).toBeVisible();
}

async function openSettings(page: Page) {
  await page.goto('/dashboard/settings');
}

async function disableEnforcement(page: Page) {
  if (page.isClosed()) return;
  await openSettings(page);
  const enabled = page.getByText('MFA enforcement is enabled.');
  const disabled = page.getByText('MFA enforcement is disabled.');
  await expect(enabled.or(disabled)).toBeVisible();
  if (await disabled.isVisible()) return;
  await page.getByRole('button', { name: 'Disable enforcement' }).click();
  await page.getByRole('button', { name: 'Confirm and disable' }).click();
  await expect(disabled).toBeVisible();
}

async function enterDigits(page: Page, code: string) {
  for (let index = 0; index < code.length; index += 1) {
    await page.getByLabel(`Digit ${index + 1}`).fill(code[index] ?? '');
  }
}

async function enrollFromChallenge(page: Page): Promise<string[]> {
  await expect(page.getByRole('heading', { name: 'Set up your authenticator' })).toBeVisible();
  const secret = (await page.locator('p.font-mono').first().innerText()).replace(/\s+/g, '');
  await enterDigits(page, totp(secret));
  await page.getByRole('button', { name: 'Confirm authenticator' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  const codes = (await page.locator('ul li').allTextContents()).map((code) => code.trim());
  expect(codes.length).toBeGreaterThan(0);
  await page.getByRole('checkbox', { name: /I have saved these codes/ }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  return codes;
}

test.describe.serial('organization MFA release', () => {
  test.setTimeout(90_000);
  test('an administrator enrolls, then explicitly enables and disables enforcement', async ({
    page,
    context,
  }) => {
    const email = `pw-mfa-admin-${Date.now()}@example.com`;
    await registerVerified(context, email, 'Playwright Admin');
    await context.request.post(`${apiBase}/onboarding/create-organization`, {
      data: { name: 'Playwright Strict Workspace' },
    });
    await context.request.post(`${apiBase}/auth/logout`);

    await signIn(page, email);
    await expect(page).toHaveURL(/\/dashboard\/chat$/);
    try {
      await openSettings(page);
      await expectEnforcement(page, 'disabled');
      await expect(page.getByRole('button', { name: 'Enable enforcement' })).toBeDisabled();

      await page.getByRole('button', { name: 'Set up authenticator' }).click();
      await expect(page).toHaveURL(/mfa=required/);
      await page.goto('/dashboard/settings');
      await expect(page).toHaveURL(/\/dashboard\/settings/);
      await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();

      await page.goto('/login?mfa=required&setup=1&from=%2Fdashboard%2Fsettings');
      await enrollFromChallenge(page);
      await expect(page).toHaveURL(/\/dashboard\/settings/);
      await expectEnforcement(page, 'disabled');

      await page.getByRole('button', { name: 'Enable enforcement' }).click();
      await page.getByRole('button', { name: 'Confirm and enable' }).click();
      await expectEnforcement(page, 'enabled');

      await page.getByRole('button', { name: 'Disable enforcement' }).click();
      await page.getByRole('button', { name: 'Confirm and disable' }).click();
      await expectEnforcement(page, 'disabled');
    } finally {
      await disableEnforcement(page);
    }
  });

  test('a member must verify with an authenticator or a recovery code', async ({
    page,
    context,
    browser,
  }) => {
    const stamp = Date.now();
    const adminEmail = `pw-mfa-owner-${stamp}@example.com`;
    const memberEmail = `pw-mfa-member-${stamp}@example.com`;
    await registerVerified(context, adminEmail, 'Playwright Admin');
    await context.request.post(`${apiBase}/onboarding/create-organization`, {
      data: { name: 'Playwright Member MFA' },
    });
    await context.request.post(`${apiBase}/auth/logout`);
    await signIn(page, adminEmail);
    await openSettings(page);
    await page.getByRole('button', { name: 'Set up authenticator' }).click();
    await enrollFromChallenge(page);
    await openSettings(page);
    await page.getByRole('button', { name: 'Enable enforcement' }).click();
    await page.getByRole('button', { name: 'Confirm and enable' }).click();
    await expectEnforcement(page, 'enabled');

    const inviteResponse = await context.request.post(`${apiBase}/organizations/invites`, {
      data: { email: memberEmail, role: 'MEMBER' },
    });
    expect(inviteResponse.ok()).toBeTruthy();
    const invite = (await inviteResponse.json()) as { token: string };

    const memberContext = await browser.newContext();
    try {
      await registerVerified(memberContext, memberEmail, 'Playwright Member');
      const joined = await memberContext.request.post(
        `${apiBase}/onboarding/join-organization`,
        { data: { token: invite.token } },
      );
      expect(joined.ok()).toBeTruthy();
      const joinedBody = (await joined.json()) as { requiresMfa?: boolean };
      expect(joinedBody.requiresMfa).toBe(true);
      await memberContext.request.post(`${apiBase}/auth/logout`);

      const memberPage = await memberContext.newPage();
      await signIn(memberPage, memberEmail);
      await expect(memberPage).toHaveURL(/mfa=required/);
      const codes = await enrollFromChallenge(memberPage);
      await expect(memberPage).toHaveURL(/\/dashboard/);

      await memberContext.request.post(`${apiBase}/auth/logout`);
      await signIn(memberPage, memberEmail);
      await expect(memberPage).toHaveURL(/mfa=required/);
      await memberPage.getByRole('button', { name: 'Use a recovery code' }).click();
      await memberPage.getByLabel('Recovery code').fill(codes[0] ?? '');
      await memberPage.getByRole('button', { name: 'Verify recovery code' }).click();
      await expect(memberPage).toHaveURL(/\/dashboard/);
    } finally {
      await memberContext.close();
      await disableEnforcement(page);
    }
  });

  test('an expired challenge does not open the dashboard', async ({ page, context }) => {
    const email = `pw-mfa-expired-${Date.now()}@example.com`;
    await registerVerified(context, email, 'Playwright Admin');
    await context.request.post(`${apiBase}/onboarding/create-organization`, {
      data: { name: 'Playwright Expired MFA' },
    });
    await context.request.post(`${apiBase}/auth/logout`);
    await signIn(page, email);
    await openSettings(page);
    await page.getByRole('button', { name: 'Set up authenticator' }).click();
    await expect(page).toHaveURL(/mfa=required/);
    await context.clearCookies();
    await enterDigits(page, '123456');
    await page.getByRole('button', { name: 'Confirm authenticator' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in again' })).toBeVisible();
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });

  test('switching into an enforcing workspace requires a fresh sign-in', async ({
    page,
    context,
    browser,
  }) => {
    const stamp = Date.now();
    const adminEmail = `pw-mfa-switch-admin-${stamp}@example.com`;
    const memberEmail = `pw-mfa-switch-member-${stamp}@example.com`;
    await registerVerified(context, adminEmail, 'Playwright Admin');
    await context.request.post(`${apiBase}/onboarding/create-organization`, {
      data: { name: 'Switch Strict' },
    });
    const inviteResponse = await context.request.post(`${apiBase}/organizations/invites`, {
      data: { email: memberEmail, role: 'MEMBER' },
    });
    expect(inviteResponse.ok()).toBeTruthy();
    const invite = (await inviteResponse.json()) as { token: string };

    const memberContext = await browser.newContext();
    try {
      await registerVerified(memberContext, memberEmail, 'Playwright Member');
      await memberContext.request.post(`${apiBase}/onboarding/create-organization`, {
        data: { name: 'Switch Home' },
      });
      const joined = await memberContext.request.post(
        `${apiBase}/onboarding/join-organization`,
        { data: { token: invite.token } },
      );
      expect(joined.ok()).toBeTruthy();
      const home = await memberContext.request.get(`${apiBase}/onboarding/organizations`);
      const organizations = (await home.json()) as Array<{ id: string; name: string }>;
      const homeOrg = organizations.find((organization) => organization.name === 'Switch Home');
      expect(homeOrg).toBeTruthy();
      const switched = await memberContext.request.post(
        `${apiBase}/onboarding/switch-organization`,
        { data: { organizationId: homeOrg?.id } },
      );
      expect(switched.ok()).toBeTruthy();

      const memberPage = await memberContext.newPage();
      await memberPage.goto('/dashboard');
      await expect(memberPage.getByRole('button', { name: 'Switch Home' })).toBeVisible();

      await context.request.post(`${apiBase}/auth/logout`);
      await signIn(page, adminEmail);
      await openSettings(page);
      await page.getByRole('button', { name: 'Set up authenticator' }).click();
      await enrollFromChallenge(page);
      await openSettings(page);
      await page.getByRole('button', { name: 'Enable enforcement' }).click();
      await page.getByRole('button', { name: 'Confirm and enable' }).click();
      await expectEnforcement(page, 'enabled');

      await memberPage.getByRole('button', { name: 'Switch Home' }).click();
      await memberPage.getByRole('menuitem', { name: 'Switch Strict' }).click();
      await expect(memberPage).toHaveURL(/\/login/);
      await expect(memberPage.getByRole('heading', { name: 'Hello, Playwright' })).toHaveCount(0);
    } finally {
      await memberContext.close();
      await disableEnforcement(page);
    }
  });
});
