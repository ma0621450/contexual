import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const apiBase = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:3001/api';

async function registerVerified(context: BrowserContext, email: string, name: string) {
  const register = await context.request.post(`${apiBase}/auth/register`, {
    data: { name, email, password: 'password123' },
  });
  expect(register.ok(), await register.text()).toBeTruthy();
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
  await expect(page).toHaveURL(/\/dashboard\/chat/, { timeout: 15_000 });
}

test('optional authenticator enrollment can be cancelled without signing in again', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const email = `mfa-cancel-${Date.now()}@example.com`;
  const context = page.context();
  await registerVerified(context, email, 'Cancel Enrollment');
  const created = await context.request.post(`${apiBase}/onboarding/create-organization`, {
    data: { name: 'Cancel Enrollment Workspace' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  await context.request.post(`${apiBase}/auth/logout`);
  await signIn(page, email);
  await page.goto('/dashboard/settings');
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  await expect(page.getByText('MFA enforcement is disabled.')).toBeVisible();
  await page.getByRole('button', { name: 'Set up authenticator' }).click();
  await expect(page).toHaveURL(/mfa=required/);
  await expect(page.getByRole('heading', { name: 'Set up your authenticator' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/dashboard\/settings$/);
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  await expect(page.getByText('Not enabled')).toBeVisible();
  await expect(page.getByText('MFA enforcement is disabled.')).toBeVisible();
  const me = await page.request.get('/api/auth/me');
  expect(me.ok()).toBeTruthy();
});
