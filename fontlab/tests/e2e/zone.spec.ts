import { test, expect, type Page } from '@playwright/test';

async function start(page: Page) {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
}
async function generate(page: Page, btn = '[data-testid=btn-generate]') {
  await page.locator(btn).click();
  await page.waitForFunction(() => Object.keys((window as any).__fontlab.built).length >= 62 && !(window as any).__fontlab.busy, null, { timeout: 60000 });
}
const zone = (page: Page) => page.evaluate(() => (window as any).__fontlab.project.fx.groups[0].layers[0]?.zone ?? null);
/** where the circle is on the screen */
const circle = async (page: Page) => {
  const b = (await page.locator('canvas.editor').boundingBox())!;
  const c = await page.evaluate(() => { const v = (window as any).__fontlabView(), s = (window as any).__fontlab, z = s.project.fx.groups[0].layers[0].zone; return { x: v.ox + z.x * s.project.glyphs[s.selected].advance * v.s, y: v.oy - z.y * v.s, r: z.r * v.s, s: v.s }; });
  return { x: b.x + c.x, y: b.y + c.y, r: c.r, s: c.s };
};
const ink = (page: Page) => page.evaluate(() => JSON.stringify((window as any).__fontlab.built.n.contours));

test('zone: an effect works inside a circle that is dragged on the letter', async ({ page }) => {
  await start(page); await generate(page);
  await page.locator('.cell[data-char="n"]').click();
  await page.locator('.effects .addsel').selectOption('edgeWave');
  await expect(page.locator('.fxlayer[data-type=edgeWave]')).toBeVisible();
  expect(await zone(page)).toBeNull();

  await page.locator('[data-testid=fx-zone]').click();
  await expect(page.locator('[data-testid=zone-box]')).toBeVisible();
  await expect(page.locator('[data-testid=fx-zone]')).toHaveClass(/primary/);
  await expect(page.locator('.toolname')).toHaveText('Zone: Outline wave');
  await expect.poll(() => zone(page)).toEqual({ x: 0.75, y: 350, r: 260, soft: 0.5 });
  await page.waitForFunction(() => !(window as any).__fontlab.busy);

  // drag inside: it moves, and the letter follows
  await page.locator('canvas.editor').scrollIntoViewIfNeeded();
  let c = await circle(page); const before = await ink(page);
  await page.mouse.move(c.x - 5, c.y + 5); await page.mouse.down();
  await page.mouse.move(c.x - 35, c.y - 25, { steps: 5 }); await page.mouse.up();
  let z = (await zone(page))!;
  expect(z.x).toBeLessThan(0.75); expect(z.y).toBeGreaterThan(400); expect(z.r).toBe(260);
  await expect.poll(() => ink(page)).not.toBe(before);
  // the slider beside the effect shows the same
  await expect(page.locator('.slider[data-zone=x] .val')).toHaveText(`${Math.round(z.x * 100)}%`);

  // drag the edge: it changes size, and stays where it is
  c = await circle(page);
  await page.mouse.move(c.x + c.r, c.y); await page.mouse.down();
  await page.mouse.move(c.x + c.r - 20, c.y, { steps: 4 }); await page.mouse.up();
  const small = (await zone(page))!;
  expect(small.r).toBeLessThan(z.r - 10); expect(small.x).toBe(z.x);

  // Escape during a drag puts it back; Escape again ends the tool
  c = await circle(page);
  await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 30, c.y, { steps: 3 });
  await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await zone(page)).toEqual(small);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid=fx-zone]')).not.toHaveClass(/primary/);
  await expect(page.locator('[data-testid=tool-brush]')).toHaveClass(/primary/);
  expect(await zone(page)).toEqual(small); // the effect keeps its zone

  // kept after a reload; then back to the whole letter
  await page.waitForTimeout(1200); await page.reload();
  await expect(page.locator('[data-testid=zone-box]')).toBeVisible();
  expect(await zone(page)).toEqual(small);
  await page.locator('[data-testid=zone-remove]').click();
  await expect(page.locator('[data-testid=zone-box]')).toHaveCount(0);
  expect(await zone(page)).toBeNull();
});

test('animate: the looks of the style slider become an animation', async ({ page }) => {
  await start(page); await generate(page);
  const names = ['Calm', 'Wild']; page.on('dialog', (d) => void d.accept(names.shift()));
  await page.locator('[data-testid=menu-export]').click(); await page.locator('[data-testid=menu-animate]').click();
  await expect(page.locator('[data-testid=animate-sweep] option[value=looks]')).toHaveAttribute('disabled', '');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid=style-save]').click();
  await page.locator('.effects .addsel').selectOption('edgeWave');
  await page.locator('[data-testid=style-save]').click();
  await page.locator('[data-testid=menu-export]').click(); await page.locator('[data-testid=menu-animate]').click();
  const dlg = page.locator('dialog[open]');
  await expect(dlg.locator('option[value=looks]')).toHaveText('Your looks: Calm → Wild');
  await dlg.locator('[data-testid=animate-sweep]').selectOption('looks');
  await dlg.locator('input.labels').fill('ab');
  await dlg.locator('.slider:visible input').evaluate((el) => { (el as HTMLInputElement).value = '12'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const [gif] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), dlg.getByRole('button', { name: 'Download GIF' }).click()]);
  expect(gif.suggestedFilename()).toMatch(/-looks\.gif$/);
  await expect(dlg.locator('.status')).toContainText('GIF ready');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('placing a zone closes the sheet and shows the circle on the canvas', async ({ page }) => {
    await start(page);
    await page.locator('[data-testid=m-add]').click(); await generate(page);
    await page.locator('[data-testid=m-effects]').click();
    await page.locator('.effects .addsel').selectOption('edgeWave');
    await page.locator('[data-testid=fx-zone]').click();
    await expect(page.locator('[data-testid=m-sheet]')).toBeHidden();
    const c = await circle(page);
    const cdp = await page.context().newCDPSession(page), t = (type: string, p: [number, number][]) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: p.map(([x, y]) => ({ x, y })) });
    await t('touchStart', [[c.x, c.y]]); for (let i = 1; i <= 5; i++) await t('touchMove', [[c.x - 8 * i, c.y]]); await t('touchEnd', []);
    expect((await zone(page))!.x).toBeLessThan(0.7);
  });
});
