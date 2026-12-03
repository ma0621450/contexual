import { expect, test, type BrowserContext } from '@playwright/test';

const apiBase = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:3001/api';

async function registerVerified(
  context: BrowserContext,
  email: string,
  name = 'Playwright User',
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

async function createOrganization(context: BrowserContext, name: string) {
  const response = await context.request.post(
    `${apiBase}/onboarding/create-organization`,
    { data: { name } },
  );
  expect(response.ok()).toBeTruthy();
}

test('login returns an existing user to the dashboard', async ({
  page,
  context,
}) => {
  const email = `pw-login-${Date.now()}@example.com`;
  await registerVerified(context, email);
  await createOrganization(context, 'Playwright Login Workspace');
  await context.request.post(`${apiBase}/auth/logout`);

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill('password123');
  await page.getByRole('button', { name: 'Sign In' }).click();

  await expect(page).toHaveURL(/\/dashboard\/chat/, { timeout: 15_000 });
  await expect(
    page.getByRole('heading', { name: 'Hello, Playwright' }),
  ).toBeVisible();
});

test('onboarding creates a workspace and file lifecycle is visible', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const email = `pw-files-${Date.now()}@example.com`;
  await registerVerified(context, email);

  await page.goto('/onboarding');
  await page.getByRole('button', { name: /Create a workspace/ }).click();
  await page.getByLabel('Organization Name').fill('Playwright Files Workspace');
  await page.getByRole('button', { name: 'Generate workspace URL' }).click();
  await expect(page.getByRole('textbox', { name: 'Workspace URL' })).not.toHaveValue('');
  await page.getByLabel('Organization Type').click();
  await page.getByRole('option', { name: 'Design Agency' }).click();
  await page.getByRole('button', { name: 'Get Started' }).click();
  await expect(page).toHaveURL(/\/dashboard\/chat/, { timeout: 15_000 });

  await page.goto('/dashboard/files');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'smoke.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('deterministic Playwright upload'),
  });
  const row = page.getByRole('row').filter({ hasText: 'smoke.txt' });
  await expect(row).toBeVisible();
  await expect(row).toContainText(/Waiting for scan|Scanning|Processing|Ready/);
});

test('an administrator sees disabled workspace MFA and cannot enable it without verification', async ({
  page,
  context,
}) => {
  const email = `pw-mfa-${Date.now()}@example.com`;
  await registerVerified(context, email, 'Playwright Admin');
  await createOrganization(context, 'Playwright MFA Workspace');
  await context.request.post(`${apiBase}/auth/logout`);

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill('password123');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/\/dashboard\/chat/, { timeout: 15_000 });

  await page.goto('/dashboard/settings');
  await expect(page.getByText('MFA enforcement is disabled.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable enforcement' })).toBeDisabled();
  await expect(
    page.getByText('An active administrator with a confirmed authenticator is required'),
  ).toBeVisible();
});

test('member navigation excludes admin audit access', async ({
  browser,
  context,
}) => {
  test.setTimeout(45_000);
  const stamp = Date.now();
  const adminEmail = `pw-admin-${stamp}@example.com`;
  const memberEmail = `pw-member-${stamp}@example.com`;
  await registerVerified(context, adminEmail, 'Playwright Admin');
  await createOrganization(context, 'Playwright Member Workspace');
  const inviteResponse = await context.request.post(
    `${apiBase}/organizations/invites`,
    { data: { email: memberEmail, role: 'MEMBER' } },
  );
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
    const memberPage = await memberContext.newPage();
    await memberPage.goto('/dashboard/chat');
    await expect(memberPage).toHaveURL(/\/dashboard\/chat/, { timeout: 15_000 });
    await expect(memberPage.getByRole('link', { name: 'Billing' })).toBeVisible();
    await expect(
      memberPage.getByRole('link', { name: 'Audit Logs' }),
    ).toHaveCount(0);
  } finally {
    await memberContext.close();
  }
});
