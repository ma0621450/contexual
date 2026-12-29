import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';
import { expect, test } from '@playwright/test';

const apiBase = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:3001/api';
const databaseDir = join(__dirname, '../../../packages/database');

test('an admin can create a client, switch into it, and keep archived chat read-only', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const email = `pw-client-${stamp}@example.com`;
  const northwind = `Northwind ${stamp}`;
  const fabrikam = `Fabrikam ${stamp}`;
  const note = `Northwind note ${stamp}`;
  const message = `Client only message ${stamp}`;

  expect(
    (
      await context.request.post(`${apiBase}/auth/register`, {
        data: { name: 'Playwright Client', email, password: 'password123' },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await context.request.post(`${apiBase}/auth/verify-email`, {
        data: { otp: '0000' },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await context.request.post(`${apiBase}/onboarding/create-organization`, {
        data: { name: `Playwright Clients ${stamp}` },
      })
    ).ok(),
  ).toBeTruthy();

  await page.goto('/dashboard/clients');
  await expect(page.getByRole('heading', { name: 'Clients' })).toBeVisible();
  await page.getByRole('button', { name: 'Create client' }).click();
  await page.getByLabel('Client name').fill(northwind);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('link', { name: northwind })).toBeVisible();
  await page.getByRole('button', { name: 'Create client' }).click();
  await page.getByLabel('Client name').fill(fabrikam);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('link', { name: fabrikam })).toBeVisible();

  const me = await context.request.get(`${apiBase}/auth/me`);
  expect(me.ok()).toBeTruthy();
  const profile = (await me.json()) as { id: string };
  const listed = await context.request.get(`${apiBase}/clients`);
  expect(listed.ok()).toBeTruthy();
  const clients = (await listed.json()) as { id: string; name: string }[];
  const northwindId = clients.find((client) => client.name === northwind)?.id;
  expect(northwindId).toBeTruthy();

  await page.getByRole('link', { name: northwind }).click();
  await expect(page.getByText('Models inherit the organization catalog.')).toBeVisible();
  await page.getByRole('tab', { name: 'brand' }).click();
  await page.getByLabel('Display name').fill('Northwind Studio');
  await page.getByRole('button', { name: 'Save brand' }).click();
  await expect(page.getByText('Brand saved')).toBeVisible();
  await page.getByRole('tab', { name: 'models' }).click();
  await expect(page.getByText('No client allowlist is set, so this client inherits the organization models.')).toBeVisible();
  await page.getByRole('tab', { name: 'budget' }).click();
  await expect(page.getByRole('button', { name: 'Save budget' })).toBeVisible();
  await page.getByRole('tab', { name: 'usage' }).click();
  await expect(page.getByText('No usage in this period.')).toBeVisible();
  await page.getByRole('button', { name: 'Export CSV' }).click();
  await page.getByRole('tab', { name: 'team' }).click();
  await expect(page.getByRole('cell', { name: 'Playwright Client' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Manager', exact: true })).toBeVisible();
  await page.goto('/dashboard/usage');
  await expect(page.getByRole('heading', { name: 'Client comparison' })).toBeVisible();
  await page.goto('/dashboard/clients');

  await page.getByRole('button', { name: `Open workspace ${northwind}` }).click();
  await expect(page.getByRole('region', { name: new RegExp(`${northwind}, CLIENT WORKSPACE MODE`) })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Leave Workspace' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch Workspace' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Return to organization' })).toHaveCount(0);

  await executeSql(`
    INSERT INTO "Conversation" (
      id, "organizationId", "userId", title, provider, model, "clientId", "createdAt", "updatedAt", "lastActivityAt"
    )
    SELECT
      'pwconv${stamp}',
      membership."organizationId",
      '${sqlId(profile.id)}',
      '${sqlText(note)}',
      'OPENAI',
      'gpt-5.6-luna',
      '${sqlId(northwindId!)}',
      NOW(),
      NOW(),
      NOW()
    FROM "Membership" membership
    WHERE membership."userId" = '${sqlId(profile.id)}'
    LIMIT 1;

    INSERT INTO "Message" (id, "conversationId", role, content, "createdAt")
    VALUES (
      'pwmsg${stamp}',
      'pwconv${stamp}',
      'USER',
      '${sqlText(message)}',
      NOW()
    );
  `);

  await page.goto('/dashboard/chat');
  await page.getByRole('button', { name: note, exact: true }).click();
  await expect(page.getByText(message)).toBeVisible();

  await page.goto('/dashboard/clients');
  await page.getByRole('button', { name: `Open workspace ${fabrikam}` }).click();
  await expect(page.getByRole('region', { name: new RegExp(`${fabrikam}, CLIENT WORKSPACE MODE`) })).toBeVisible();
  await expect(page.getByRole('button', { name: note, exact: true })).toHaveCount(0);
  await expect(page.getByText('No conversations yet.')).toBeVisible();

  await page.goto('/dashboard/clients');
  await page.getByRole('button', { name: `Open workspace ${northwind}` }).click();
  await expect(page.getByRole('button', { name: note, exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Leave Workspace' }).click();
  await expect(page.getByText('Organization workspace')).toBeVisible();
  await expect(page.getByRole('region', { name: /CLIENT WORKSPACE MODE/ })).toHaveCount(0);
  await page.goto('/dashboard/clients');
  await expect(page.getByRole('link', { name: northwind })).toBeVisible();
  await page.getByRole('button', { name: `Open workspace ${northwind}` }).click();
  await page.getByRole('button', { name: 'Switch Workspace' }).click();
  await page.getByRole('menuitem', { name: fabrikam }).click();
  await expect(page.getByRole('region', { name: new RegExp(`${fabrikam}, CLIENT WORKSPACE MODE`) })).toBeVisible();
  await expect(page.getByRole('button', { name: note, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Leave Workspace' }).click();
  await expect(page.getByText('Organization workspace')).toBeVisible();
  await page.goto('/dashboard/clients');
  await page.getByRole('button', { name: `Open workspace ${northwind}` }).click();
  await expect(page.getByRole('button', { name: note, exact: true })).toBeVisible();

  await page.goto(`/dashboard/clients/${northwindId}`);
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByRole('button', { name: 'Archive client' }).click();
  await expect(page.getByText(/This client is archived/)).toBeVisible();

  await page.goto('/dashboard/chat');
  await expect(page.getByText(/This client is archived/)).toBeVisible();
  await page.getByRole('button', { name: note, exact: true }).click();
  await expect(page.getByText(message)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeDisabled();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard/clients/${northwindId}`);
  await expect(page.getByText(/This client is archived/)).toBeVisible();
  await page.getByRole('tab', { name: 'brand' }).click();
  await expect(page.getByLabel('Display name')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save brand' })).toBeDisabled();
  await page.getByRole('tab', { name: 'usage' }).click();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
});

function sqlId(value: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error('Unexpected id');
  }
  return value;
}

function sqlText(value: string) {
  return value.replaceAll("'", "''");
}

function executeSql(sql: string) {
  const dir = mkdtempSync(join(tmpdir(), 'client-e2e-'));
  const file = join(dir, 'seed.sql');
  writeFileSync(file, sql);
  return new Promise<void>((resolve, reject) => {
    const fileArg = file.includes(' ') ? `"${file}"` : file;
    const child = spawn(
      'npx',
      ['prisma', 'db', 'execute', '--file', fileArg],
      { cwd: databaseDir, shell: true },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => {
      rmSync(dir, { recursive: true, force: true });
      if (code === 0) resolve();
      else reject(new Error(stderr || `prisma db execute exited ${code}`));
    });
  });
}
