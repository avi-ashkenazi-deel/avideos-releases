import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

// The same build must work at the root of a host and inside any sub-folder.
const PLACES = ['/', '/sub/fontlab/'];

function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { if (!r.url().includes('cdn.jsdelivr.net') && !r.url().includes('peerjs')) problems.push(`failed: ${r.url()}`); });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith('http://127.0.0.1')) problems.push(`${r.status()}: ${r.url()}`); });
  return problems;
}

for (const place of PLACES) {
  test(`built site works when served from ${place}`, async ({ page }) => {
    const problems = watch(page);
    await page.goto(place);
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
    await page.reload();
    // assets are relative: everything loaded from under this address
    await expect(page.locator('.fontname')).toBeVisible();
    expect((await page.request.get(`${place}fontlab.config.json`)).status()).toBe(200);

    // the build worker runs (its script is loaded relative to the page)
    await page.getByRole('button', { name: /Generate the rest/ }).click();
    await expect(page.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });
    await expect.poll(() => page.locator('.status').textContent(), { timeout: 60000 }).toMatch(/built [1-9]\d* glyphs/);
    await expect.poll(() => page.evaluate(() => (document as any).fonts.check('12px FunkyPreview')), { timeout: 20000 }).toBe(true);

    // font import decodes woff2 in its own worker
    await page.locator('[data-testid=tab-font]').click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('[data-testid=btn-font]').click();
    await (await chooser).setFiles(path.resolve('tests/fixtures/sample.woff2'));
    await expect(page.locator('.cell[data-char="A"] .badge')).toHaveAttribute('data-source', 'imported', { timeout: 60000 });

    // export
    await page.locator('[data-testid=menu-export]').click();
    const [otf] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid=menu-otf]').click()]);
    expect(fs.statSync(await otf.path() as string).size).toBeGreaterThan(2000);

    expect(problems, problems.join('\n')).toEqual([]);
  });
}

test('a shared session works on the built site, and its link keeps the sub-folder', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const host = await context.newPage();
  const problems = watch(host);
  await host.goto('/sub/fontlab/?via=local');
  await host.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await host.reload();
  await host.getByRole('button', { name: /Generate the rest/ }).click();
  await expect(host.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });
  await host.locator('[data-testid=btn-share]').click();
  await host.locator('[data-testid=share-name]').fill('Hana');
  await host.locator('[data-testid=share-start]').click();
  const link = await host.locator('[data-testid=share-link]').inputValue();
  expect(link).toMatch(/^http:\/\/127\.0\.0\.1:5199\/sub\/fontlab\/\?join=[A-Za-z0-9_-]+&via=local$/);
  await host.locator('[data-testid=share-dialog]').getByRole('button', { name: 'Close' }).click();

  const guest = await context.newPage();
  await guest.goto(link);
  await guest.locator('[data-testid=join-name]').fill('Gus');
  await guest.locator('[data-testid=join-go]').click();
  await expect(guest.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });
  await expect(host.locator('[data-testid=avatars] .avatar')).toHaveCount(1);
  // a change by the guest reaches the host
  await guest.locator('.cell[data-char="q"]').click();
  await guest.keyboard.press('Delete');
  await expect(host.locator('.cell[data-char="q"]')).toHaveClass(/empty/, { timeout: 15000 });
  expect(problems, problems.join('\n')).toEqual([]);
  await context.close();
});

/** the page is under the built site's service worker */
async function underWorker(page: Page) {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20000 }).toBe(true);
}

test('the built site can be installed: manifest, icons, service worker', async ({ page }) => {
  for (const place of PLACES) {
    const res = await page.request.get(`${place}manifest.webmanifest`);
    expect(res.status()).toBe(200);
    const m = JSON.parse(await res.text());
    expect(m.name).toBe('FontLab');
    expect(m.display).toBe('standalone');
    // relative, so the app starts in whatever folder it is served from
    expect(m.start_url).toBe('./');
    expect(m.scope).toBe('./');
    expect(m.icons.some((i: any) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
    for (const icon of m.icons) expect((await page.request.get(`${place}${icon.src}`)).status(), icon.src).toBe(200);
    const sw = await (await page.request.get(`${place}sw.js`)).text();
    expect(sw).toMatch(/const VERSION = "[0-9a-f]{12}";/);
    expect(sw).toContain('"index.html"');
    expect(sw).not.toContain('"fontlab.config.json"'); // the host's settings are always fetched fresh
  }
  await page.goto('/sub/fontlab/');
  await expect(page.locator('link[rel=manifest]')).toHaveAttribute('href', './manifest.webmanifest');
  await underWorker(page);
  // the worker belongs to the folder, not to the whole host
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.scope)).toBe('http://127.0.0.1:5199/sub/fontlab/');
});

test('the built site works offline once it has been opened', async ({ page, context }) => {
  const problems = watch(page);
  await page.goto('/sub/fontlab/');
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await underWorker(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.fontname')).toBeVisible();
  // the build worker and the font pipeline come from the cache too
  await page.getByRole('button', { name: /Generate the rest/ }).click();
  await expect(page.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });
  await expect.poll(() => page.locator('.status').textContent(), { timeout: 60000 }).toMatch(/built [1-9]\d* glyphs/);
  // a link with a query (a shared session, say) still opens the app
  await page.goto('/sub/fontlab/?anything=1');
  await expect(page.locator('.fontname')).toBeVisible();
  await context.setOffline(false);
  expect(problems.filter((p) => !p.includes('fontlab.config.json')), problems.join('\n')).toEqual([]);
});

test('a new deploy is picked up and offers a reload', async ({ page }) => {
  const file = path.resolve('dist/sw.js');
  const original = fs.readFileSync(file, 'utf8');
  try {
    await page.goto('/');
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
    await underWorker(page);
    // reload so this page starts out under a worker, like a returning visitor
    await page.reload();
    await underWorker(page);
    await expect(page.locator('[data-testid=updatebar]')).toHaveCount(0);
    const before = await page.evaluate(() => caches.keys());
    // "deploy": the worker file changes
    fs.writeFileSync(file, original.replace(/const VERSION = "[0-9a-f]{12}";/, 'const VERSION = "feedfacecafe";'));
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update(); });
    await expect(page.locator('[data-testid=updatebar]')).toBeVisible({ timeout: 20000 });
    const after = await page.evaluate(() => caches.keys());
    expect(after).toContain('fontlab-app-feedfacecafe');
    // the version that was running is kept for this still-open page
    expect(after.filter((k) => k.startsWith('fontlab-app-')).length).toBe(before.filter((k) => k.startsWith('fontlab-app-')).length + 1);
    // Reload brings the app back up under the new worker
    await page.locator('[data-testid=updatebar]').getByRole('button', { name: 'Reload' }).click();
    await expect(page.locator('.fontname')).toBeVisible();
    await expect(page.locator('[data-testid=updatebar]')).toHaveCount(0);
  } finally {
    fs.writeFileSync(file, original);
  }
});
