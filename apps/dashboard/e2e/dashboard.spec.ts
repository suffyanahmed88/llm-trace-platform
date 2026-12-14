import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { createProject, SCRIPT_PAYLOAD, sendTraces, type TestProject } from './api';

let project: TestProject;

test.beforeAll(async () => {
  project = await createProject();
  await sendTraces(project);
});

// Catches script errors as well as anything the content security policy blocks.
const consoleErrors: string[] = [];
test.beforeEach(({ page }) => {
  consoleErrors.length = 0;
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
});
test.afterEach(() => {
  expect(consoleErrors).toEqual([]);
});

async function signIn(page: Page, { apiKey, name } = project): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Project API key').fill(apiKey);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Traces' })).toBeVisible();
  await expect(page.getByText(name)).toBeVisible();
}

async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => ({ id, html: nodes.map((n) => n.html) }))).toEqual([]);
}

test('pages need a valid key', async ({ page }) => {
  await page.goto('/metrics');
  await expect(page).toHaveURL('/login');
  await expectAccessible(page);

  await page.getByLabel('Project API key').fill('ltp_not-a-real-key');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This API key is not valid or has been revoked.')).toBeVisible();
});

test('the API key never reaches the browser', async ({ page, context }) => {
  const bodies: Promise<string>[] = [];
  page.on('response', (response) => bodies.push(response.text().catch(() => '')));
  await signIn(page);
  await page.getByRole('link', { name: 'good trace' }).click();
  await expect(page.getByRole('heading', { name: 'good trace' })).toBeVisible();

  const received = await Promise.all(bodies);
  expect(received.length).toBeGreaterThan(0);
  expect(received.filter((body) => body.includes(project.apiKey))).toEqual([]);
  expect(await page.evaluate(() => document.cookie)).toBe('');
  const cookies = await context.cookies();
  expect(cookies).toHaveLength(1);
  expect(cookies[0]).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax' });
  expect(cookies[0]?.value).not.toContain(project.apiKey);
});

test('find a failed trace with the filters', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('link', { name: 'good trace' })).toBeVisible();
  await expectAccessible(page);

  await page.getByLabel('Status').selectOption('error');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByRole('link', { name: 'good trace' })).toBeHidden();
  await expect(page.getByRole('row', { name: /bad trace.*1 error/ })).toBeVisible();
  await expect(page).toHaveURL(/status=error/);

  await page.getByLabel('User ID').fill('nobody');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('No traces match these filters')).toBeVisible();
});

test('read a span of a trace', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'good trace' }).click();
  await page.getByRole('link', { name: 'write answer' }).click();

  await expect(page.getByRole('region', { name: 'Output content' })).toHaveText(
    'An invented answer',
  );
  await expect(page.getByRole('region', { name: 'Input content' })).toHaveText(SCRIPT_PAYLOAD);
  await expect(page).not.toHaveTitle('hacked');
  await expect(page.getByText('1,000 in, 200 out').first()).toBeVisible();
  await expectAccessible(page);
});

test('metrics add up and can be read with the keyboard', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Metrics' }).click();

  const summary = page.getByRole('definition');
  // 2,000 input tokens at $3 and 200 output tokens at $15 per million.
  await expect(summary.getByText('$0.009', { exact: true })).toBeVisible();
  await expect(summary.getByText('50%', { exact: true })).toBeVisible();
  await expectAccessible(page);

  const chart = page.getByRole('slider', { name: 'Error rate, point in time' });
  await chart.focus();
  await expect(chart).toHaveAttribute('aria-valuetext', /Error rate 50%/);
  await chart.press('ArrowLeft');
  await expect(chart).toHaveAttribute('aria-valuetext', /Error rate No data/);

  await page.getByRole('link', { name: 'p50' }).click();
  await expect(page.getByRole('heading', { name: 'Latency by model, p50' })).toBeVisible();
});

test('a new project explains what to do', async ({ page }) => {
  await signIn(page, await createProject());
  await expect(page.getByText('No traces yet')).toBeVisible();
  await page.goto('/metrics');
  await expect(page.getByText('No model calls in this time range')).toBeVisible();
});

test('signing out and revoking the key both end the session', async ({ page }) => {
  const other = await createProject();
  await signIn(page, other);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');

  await signIn(page, other);
  await other.revokeKey();
  await page.goto('/traces');
  await expect(page.getByText('no longer accepts your key')).toBeVisible();
});
