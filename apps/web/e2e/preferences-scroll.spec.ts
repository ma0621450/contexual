import { expect, test, type Page } from '@playwright/test';

const apiBase = process.env.PLAYWRIGHT_API_URL ?? 'http://127.0.0.1:3001/api';

async function documentCanScroll(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector('.bg-shell-bg');
    const before = shell?.getBoundingClientRect().top ?? 0;
    window.scrollTo(0, 500);
    const after = shell?.getBoundingClientRect().top ?? 0;
    window.scrollTo(0, 0);
    const scrollers = [document.documentElement, document.body, ...document.querySelectorAll('main, aside, nav')]
      .filter((element) => {
        const overflowY = getComputedStyle(element).overflowY;
        return (overflowY === 'auto' || overflowY === 'scroll') && element.scrollHeight > element.clientHeight + 1;
      })
      .map((element) => (element === document.documentElement ? 'html' : element === document.body ? 'body' : element.tagName.toLowerCase()));
    return { moved: before - after, scrollers };
  });
}

test('preferences has one vertical scroll container', async ({ page, context }) => {
  test.setTimeout(90_000);
  const email = `scroll-${Date.now()}@example.com`;
  expect(
    (
      await context.request.post(`${apiBase}/auth/register`, {
        data: { name: 'Scroll Check', email, password: 'password123' },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (await context.request.post(`${apiBase}/auth/verify-email`, { data: { otp: '0000' } })).ok(),
  ).toBeTruthy();
  expect(
    (
      await context.request.post(`${apiBase}/onboarding/create-organization`, {
        data: { name: 'Scroll Check Workspace' },
      })
    ).ok(),
  ).toBeTruthy();
  expect((await context.request.post(`${apiBase}/auth/logout`)).ok()).toBeTruthy();

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill('password123');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/\/dashboard\/chat/, { timeout: 15_000 });

  for (const path of ['/dashboard/settings', '/dashboard/chat', '/dashboard/files', '/dashboard/team']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const scroll = await documentCanScroll(page);
    expect(scroll.moved, `${path} ${JSON.stringify(scroll)}`).toBe(0);
    expect(scroll.scrollers, path).not.toContain('html');
    expect(scroll.scrollers, path).not.toContain('body');
    if (path === '/dashboard/settings') {
      expect(scroll.scrollers, path).toContain('main');
    }
  }

  await page.goto('/dashboard/settings');
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  const main = page.locator('main');
  await main.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.getByRole('heading', { name: 'Data retention' })).toBeVisible();
  await page.getByLabel('Conversation retention').click();
  await expect(page.getByRole('option', { name: '30 days' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect((await documentCanScroll(page)).moved).toBe(0);

  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/dashboard/settings');
  expect((await documentCanScroll(page)).moved).toBe(0);
  await page.locator('main').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.getByRole('heading', { name: 'Data retention' })).toBeVisible();
});
