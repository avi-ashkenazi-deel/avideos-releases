import { test, expect, type Page } from '@playwright/test';

const builtArea = (page: Page, ch: string) => page.evaluate((c) => {
  const cs = (window as any).__fontlab.built[c]?.contours ?? [];
  let a = 0;
  for (const k of cs) { const p = k.points; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } }
  return Math.abs(a / 2);
}, ch);
const weight = (page: Page) => page.evaluate(() => (window as any).__fontlab.project.fx.groups[0].layers.find((l: any) => l.type === 'weight')?.params.amount as number);
const pos = (page: Page) => page.evaluate(() => (window as any).__fontlab.project.styles.pos as number);
/** move an effect's slider the way a person does: the input fires and the panel reacts */
async function setEffect(page: Page, type: string, key: string, v: number) {
  await page.locator(`.fxlayer[data-type="${type}"] .slider[data-key="${key}"] input`).evaluate((el, val) => { (el as HTMLInputElement).value = String(val); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
}
const settled = (page: Page) => expect.poll(() => page.locator('.status').textContent(), { timeout: 30000 }).toMatch(/built [1-9]\d* glyphs/);

test('style slider: save looks, slide between them, play, keep them', async ({ page }) => {
  const names = ['Hairline', 'Chunky', 'Wavy', 'Renamed'];
  page.on('dialog', (d) => void d.accept(names.shift() ?? 'Look'));
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  await page.locator('[data-testid=btn-generate]').click();
  await expect(page.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });

  // no slider until there are two looks
  await expect(page.locator('[data-testid=style-rule]')).toBeHidden();
  await page.locator('.effects .addsel').selectOption('weight');
  await setEffect(page, 'weight', 'amount', -0.7);
  await page.locator('[data-testid=style-save]').click();
  await expect(page.locator('[data-testid=style-hint]')).toContainText('save a second look');
  await expect(page.locator('[data-testid=style-rule]')).toBeHidden();
  await setEffect(page, 'weight', 'amount', 0.8);
  await page.locator('[data-testid=style-save]').click();
  await expect(page.locator('[data-testid=style-rule]')).toBeVisible();
  await expect(page.locator('[data-testid=style-stop-0]')).toHaveText('Hairline');
  await expect(page.locator('[data-testid=style-stop-1]')).toHaveText('Chunky');

  // the two stops are two different fonts
  await settled(page);
  const fat = await builtArea(page, 'n');
  await page.locator('[data-testid=style-stop-0]').click();
  await expect.poll(() => weight(page)).toBe(-0.7);
  await settled(page);
  await expect.poll(() => builtArea(page, 'n')).toBeLessThan(fat * 0.6);
  const thin = await builtArea(page, 'n');

  // dragging the ruler to the middle blends them, and the effect list shows the blended value
  const track = (await page.locator('.styletrack').boundingBox())!;
  await page.mouse.move(track.x + 2, track.y + 12);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.5, track.y + 12, { steps: 6 });
  await page.mouse.up();
  expect(await pos(page)).toBeCloseTo(0.5, 1);
  expect(await weight(page)).toBeCloseTo(0.05, 1);
  await expect(page.locator('.fxlayer[data-type="weight"] .slider .val')).toHaveText(/^0\.0\d$/);
  await expect(page.locator('.styleread')).toContainText(/0\.5\d|0\.4\d/);
  await settled(page);
  const mid = await builtArea(page, 'n');
  expect(mid).toBeGreaterThan(thin * 1.15);
  expect(mid).toBeLessThan(fat * 0.92);
  await expect(page.locator('[data-testid=style-hint]')).toContainText('Between “Hairline” and “Chunky”');

  // keyboard on the slider
  await page.locator('[data-testid=style-range]').focus();
  const before = await pos(page);
  await page.keyboard.press('ArrowRight');
  expect(await pos(page)).toBeCloseTo(before + 0.01, 3);
  await page.keyboard.press('End');
  expect(await pos(page)).toBe(1);
  expect(await weight(page)).toBe(0.8);

  // a third look with an effect the others do not have: it fades in along the way
  await page.locator('.effects .addsel').selectOption('wave');
  await expect(page.locator('[data-testid=style-hint]')).toContainText('The effects changed since “Chunky”');
  await page.locator('[data-testid=style-save]').click();
  await expect(page.locator('[data-testid=style-stop-2]')).toHaveText('Wavy');
  await page.locator('[data-testid=style-range]').focus();
  for (let i = 0; i < 50; i++) await page.keyboard.press('ArrowLeft');
  expect(await pos(page)).toBeCloseTo(1.5, 2);
  expect(await page.evaluate(() => (window as any).__fontlab.project.fx.groups[0].layers.find((l: any) => l.type === 'wave').params.amount)).toBe(15);

  // changing a stop by hand: Update stores it
  await page.locator('[data-testid=style-stop-0]').click();
  await setEffect(page, 'weight', 'amount', -0.4);
  await expect(page.locator('[data-testid=style-update]')).toBeVisible();
  await page.locator('[data-testid=style-update]').click();
  await expect(page.locator('[data-testid=style-update]')).toBeHidden();
  await page.locator('[data-testid=style-stop-1]').click();
  await page.locator('[data-testid=style-stop-0]').click();
  expect(await weight(page)).toBe(-0.4);
  await page.locator('[data-testid=style-rename]').click();
  await expect(page.locator('[data-testid=style-stop-0]')).toHaveText('Renamed');

  // Play runs the slider; Stop leaves it where it is
  await page.locator('[data-testid=style-play]').click();
  await expect(page.locator('[data-testid=style-play]')).toHaveText('Stop');
  await expect.poll(() => pos(page), { timeout: 10000 }).toBeGreaterThan(0.3);
  await page.locator('[data-testid=style-play]').click();
  await expect(page.locator('[data-testid=style-play]')).toHaveText('Play');
  const stopped = await pos(page);
  await page.waitForTimeout(300);
  expect(await pos(page)).toBe(stopped);

  // the looks are part of the font: still there after a reload
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.locator('[data-testid=style-stop-2]')).toHaveText('Wavy');
  expect(await pos(page)).toBeCloseTo(stopped, 5);

  // deleting stops takes the slider away again, the effects stay
  await page.locator('[data-testid=style-stop-2]').click();
  await page.locator('[data-testid=style-delete]').click();
  await page.locator('[data-testid=style-stop-1]').click();
  await page.locator('[data-testid=style-delete]').click();
  await expect(page.locator('[data-testid=style-rule]')).toBeHidden();
  expect(await weight(page)).toBe(0.8);
});

test('the label above the slider stays inside the slider, at both ends and with a long name', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  const names = ['A calm and quiet beginning', 'Half wild']; page.on('dialog', (d) => void d.accept(names.shift()));
  await page.locator('[data-testid=style-save]').click();
  await page.locator('.effects .addsel').selectOption('wave');
  await page.locator('[data-testid=style-save]').click();
  const ticks = page.locator('.styletick');
  await expect(ticks).toHaveCount(2);
  for (const i of [0, 1]) {
    await ticks.nth(i).click();
    await expect(page.locator('.styleread')).toContainText(`${i}.00`);
    const label = (await page.locator('.styleread').boundingBox())!, rule = (await page.locator('.styletrack').boundingBox())!;
    expect(label.x).toBeGreaterThanOrEqual(rule.x - 1);
    expect(label.x + label.width).toBeLessThanOrEqual(rule.x + rule.width + 1);
  }
});

test('the letter search looks like the other fields', async ({ page }) => {
  await page.goto('/');
  const look = (sel: string) => page.locator(sel).evaluate((el) => { const c = getComputedStyle(el); return [c.backgroundColor, c.borderRadius, c.borderColor, c.color, c.fontSize, c.fontFamily]; });
  expect(await look('[data-testid=grid-search]')).toEqual(await look('[data-testid=grid-filter]'));
});
