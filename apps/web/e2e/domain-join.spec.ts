import { expect, test } from '@playwright/test';

const apiBase = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:3001/api';

test('an admin can add a domain and see DNS verification fail closed', async ({
  page,
  context,
}) => {
  const stamp = Date.now();
  const email = `pw-domain-${stamp}@example.com`;
  const register = await context.request.post(`${apiBase}/auth/register`, {
    data: { name: 'Playwright Admin', email, password: 'password123' },
  });
  expect(register.ok()).toBeTruthy();
  const verify = await context.request.post(`${apiBase}/auth/verify-email`, {
    data: { otp: '0000' },
  });
  expect(verify.ok()).toBeTruthy();
  const created = await context.request.post(`${apiBase}/onboarding/create-organization`, {
    data: { name: `Playwright Domains ${stamp}` },
  });
  expect(created.ok()).toBeTruthy();

  await page.goto('/dashboard/settings');
  await expect(page.getByRole('heading', { name: 'Domain management' })).toBeVisible();

  await page.getByLabel('Company domain').fill('gmail.com');
  await page.getByRole('button', { name: 'Add domain' }).click();
  await expect(page.getByText(/Public email providers/)).toBeVisible();

  const domain = `pw-domain-${stamp}.com`;
  await page.getByLabel('Company domain').fill(domain);
  await page.getByRole('button', { name: 'Add domain' }).click();
  await expect(page.getByText(`_promplex-verify.${domain}`)).toBeVisible();
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText(/DNS verification failed/)).toBeVisible();

  await page.goto('/dashboard/team');
  await expect(page.getByRole('heading', { name: 'Access requests' })).toBeVisible();
  await expect(page.getByText('No pending requests')).toBeVisible();
});

test('onboarding still offers workspace creation when no company domain matches', async ({
  page,
  context,
}) => {
  const stamp = Date.now();
  const email = `pw-domain-choice-${stamp}@example.com`;
  const register = await context.request.post(`${apiBase}/auth/register`, {
    data: { name: 'Playwright New', email, password: 'password123' },
  });
  expect(register.ok()).toBeTruthy();
  const verify = await context.request.post(`${apiBase}/auth/verify-email`, {
    data: { otp: '0000' },
  });
  expect(verify.ok()).toBeTruthy();

  await page.goto('/onboarding');
  await expect(page.getByText('Create a workspace')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Company workspace' })).toHaveCount(0);
});
