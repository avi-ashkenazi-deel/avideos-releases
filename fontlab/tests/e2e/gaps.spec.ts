import { test, expect, type Page } from '@playwright/test';

const fl = <T>(page: Page, fn: string) => page.evaluate((f) => new Function('f', 'return ' + f)((window as any).__fontlab), fn) as Promise<T>;
const start = async (page: Page) => {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  await page.locator('[data-testid=btn-generate]').click();
  await expect(page.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });
  await expect.poll(() => page.locator('.preview .status').textContent(), { timeout: 60000 }).toMatch(/built 62 glyphs/);
};
/** click a slider's number and type */
const typeIn = async (page: Page, slider: string, v: string) => {
  const b = (await page.locator(slider).boundingBox())!;
  await page.mouse.click(b.x + b.width - 15, b.y + 10);
  await page.locator(slider + ' .valedit').fill(v); await page.keyboard.press('Enter');
};
/** put text in the preview and select part of it */
const type = (page: Page, text: string) => page.locator('.preview-out').fill(text);
const select = (page: Page, at: number, n: number) => page.evaluate(([a, c]) => {
  const o = document.querySelector('.preview-out') as HTMLElement; o.focus();
  getSelection()!.setBaseAndExtent(o.firstChild!, a, o.firstChild!, a + c);
}, [at, n]);

test('uneven gaps are counted, marked in red, and fixed one by one or all at once', async ({ page }) => {
  await start(page);
  await type(page, 'AV LT nn');
  const btn = page.locator('[data-testid=btn-gaps]'), marks = page.locator('.preview .gapmark');
  await expect(btn).toHaveText('2 uneven gaps');
  await expect(marks).toHaveCount(0); // only counted until asked for
  await btn.click();
  await expect(marks).toHaveCount(2);
  await expect(marks.first()).toHaveAttribute('data-pair', 'AV');
  await expect(marks.first()).toContainText('too wide');
  // the mark sits in the gap between the two letters
  const [m, gap] = await Promise.all([marks.first().locator('.band').boundingBox(), page.evaluate(() => { const t = document.querySelector('.preview-out')!.firstChild!, r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 1); return r.getBoundingClientRect().right; })]);
  expect(Math.abs(m!.x + m!.width / 2 - gap)).toBeLessThan(12);
  await page.locator('[data-testid=gap-fix-next]').click();
  await expect(btn).toHaveText('1 uneven gap');
  await expect(marks).toHaveCount(1);
  await page.locator('[data-testid=gap-fix-all]').click();
  await expect(btn).toHaveText('Even gaps'); await expect(marks).toHaveCount(0);
  const now = await fl<Record<string, number>>(page, 'f.project.kerning.pairs');
  expect(now.AV).toBeLessThan(0); expect(now.LT).toBeLessThan(0);
  expect(Math.min(...Object.values(now))).toBeGreaterThanOrEqual(-120); // the limit
  await expect.poll(() => fl(page, 'f.kerning.AV')).toBe(now.AV);
  await page.keyboard.press('Control+z');
  await expect(btn).toHaveText('1 uneven gap');
});

test('two selected letters get a bar to move them, a selected space changes the word space', async ({ page }) => {
  await start(page);
  await type(page, 'nono no');
  await select(page, 0, 2);
  const bar = page.locator('[data-testid=gap-bar]'), val = page.locator('[data-testid=gap-value]');
  await expect(bar).toBeVisible(); await expect(val).toHaveValue('0');
  await page.locator('[data-testid=gap-plus]').click(); await page.locator('[data-testid=gap-plus]').click(); await page.locator('[data-testid=gap-minus]').click();
  await expect(val).toHaveValue('5');
  await val.fill('-40'); await val.press('Enter');
  await expect.poll(() => fl(page, 'f.kerning.no'), { timeout: 20000 }).toBe(-40);
  expect(await page.locator('.preview-out').evaluate((e) => e.innerHTML)).toBe('nono no'); // the text is untouched
  await select(page, 0, 2);
  await page.locator('[data-testid=gap-auto]').click();
  await expect.poll(() => fl(page, 'f.project.kerning.pairs.no ?? null')).toBeNull();
  // Alt + arrows move the pair around the caret; Undo in the text takes that back
  await select(page, 1, 0);
  await page.keyboard.press('Alt+ArrowRight');
  expect(await fl(page, 'f.project.kerning.pairs.no')).toBe(5);
  await page.keyboard.press('Control+z');
  expect(await fl(page, 'f.project.kerning.pairs.no ?? null')).toBeNull();
  // a space
  await select(page, 4, 1);
  await expect(bar).toContainText('Word space'); await expect(val).toHaveValue('100%');
  const before = await fl<number>(page, 'f.space');
  await page.locator('[data-testid=gap-plus]').click();
  await expect(val).toHaveValue('105%');
  await expect.poll(() => fl<number>(page, 'f.space'), { timeout: 20000 }).toBe(Math.round((await fl<number>(page, 'f.autoSpace')) * 1.05));
  expect(await fl<number>(page, 'f.space')).toBeGreaterThan(before);
  await select(page, 0, 4); await expect(bar).toBeHidden();
});

test('paragraph test: drag the column, even the edge, back to the plain text', async ({ page }) => {
  await start(page);
  await page.keyboard.press('Control+k');
  await page.locator('[data-testid=cmdk-input]').fill('paragraph test'); await page.keyboard.press('Enter');
  const para = page.locator('[data-testid=para]'), info = page.locator('[data-testid=para-info]'), handle = page.locator('[data-testid=para-handle]');
  await expect(info).toContainText(/\d+ lines, line ends vary by \d+%/);
  const text = await para.textContent(), lines = async () => parseInt((await info.textContent())!);
  const n = await lines();
  const b = (await handle.boundingBox())!;
  await page.mouse.move(b.x + 8, b.y + 20); await page.mouse.down(); await page.mouse.move(b.x - 150, b.y + 20, { steps: 5 }); await page.mouse.up();
  await expect.poll(lines).toBeGreaterThan(n);
  await page.locator('[data-testid=para-even]').check();
  await expect(info).toContainText('instead of', { timeout: 15000 });
  const [after, before] = [...(await info.textContent())!.matchAll(/(\d+)%/g)].map((m) => +m[1]);
  expect(after).toBeLessThanOrEqual(before);
  await page.locator('[data-testid=para-even]').uncheck();
  expect(await para.textContent()).toBe(text); expect(await para.locator('*').count()).toBe(0);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('the spacing dialog sets word space and the kerning limit', async ({ page }) => {
  await start(page);
  await page.locator('[data-testid=btn-spacing]').click();
  await typeIn(page, '[data-testid=word-space]', '150');
  await expect.poll(() => fl(page, 'f.project.spacing.word')).toBe(1.5);
  await page.locator('[data-testid=chk-autokern]').check();
  await expect.poll(() => fl<number>(page, 'f.kerning.LT ?? 0'), { timeout: 30000 }).toBeLessThan(-50);
  await typeIn(page, '[data-testid=kern-limit]', '40');
  await expect.poll(() => fl(page, 'Math.max(...Object.values(f.kerning).map(Math.abs))'), { timeout: 30000 }).toBe(40);
});

/** white columns between the two letters of a pair, drawn large by the browser itself with the font in use */
const drawnGap = (page: Page, pair: string, kern: boolean) => page.evaluate(async ([s, k]) => {
  const fam = getComputedStyle(document.querySelector('.preview-out')!).fontFamily;
  await document.fonts.load(`200px ${fam}`, s as string);
  const c = document.createElement('canvas'); c.width = 900; c.height = 420;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.font = `200px ${fam}`; x.direction = 'rtl'; x.textAlign = 'right'; x.fontKerning = k ? 'normal' : 'none'; x.fillText(s as string, 700, 280);
  const d = x.getImageData(0, 0, 900, 420).data, ink = Array.from({ length: 900 }, (_, i) => { for (let y = 0; y < 420; y++) if (d[(y * 900 + i) * 4 + 3] > 100) return true; return false; });
  const from = ink.indexOf(true), to = ink.lastIndexOf(true);
  return { gap: ink.slice(from, to).filter((v) => !v).length, width: to - from };
}, [pair, kern] as const);

test('Hebrew: pairs kern from right to left, in the font itself and in the preview', async ({ page }) => {
  await start(page);
  await page.locator('.charset summary').click();
  await page.locator('.charset label', { hasText: 'Hebrew' }).locator('input').check();
  await page.locator('[data-testid=btn-generate]').click();
  await expect.poll(() => fl(page, "f.built['ש']?.contours.length ?? 0"), { timeout: 60000 }).toBeGreaterThan(0);
  await type(page, 'םח חם');
  const bar = page.locator('[data-testid=gap-bar]'), val = page.locator('[data-testid=gap-value]');
  await select(page, 0, 2);
  await expect(bar).toBeVisible();
  await val.fill('100'); await val.press('Enter');
  await expect.poll(() => fl(page, "f.kerning['םח'] ?? 0"), { timeout: 20000 }).toBe(100);
  await page.waitForTimeout(300);
  // the browser opens exactly this pair by 100 units (20 px at 200 px), between the letters, and leaves its mirror alone
  const [on, off, mirror, mirrorOff] = [await drawnGap(page, 'םח', true), await drawnGap(page, 'םח', false), await drawnGap(page, 'חם', true), await drawnGap(page, 'חם', false)];
  expect(on.gap - off.gap).toBeGreaterThanOrEqual(18); expect(on.gap - off.gap).toBeLessThanOrEqual(22);
  expect(on.width - off.width).toBeGreaterThanOrEqual(18); expect(mirror).toEqual(mirrorOff);
  // a letter with far too much room on its right is marked, between it and the letter read before it
  const was = await fl<number>(page, "f.built['ם'].advance");
  await page.evaluate(() => { const f = (window as any).__fontlab; f.update((p: any) => { delete p.kerning.pairs['םח']; p.glyphs['ם'].advance += 260; }, 'glyph'); });
  await page.locator('[data-testid=btn-spacing]').click(); await page.locator('[data-testid=chk-autokern]').check(); await page.locator('[data-testid=chk-autokern]').uncheck(); await page.keyboard.press('Escape'); // rebuild
  await expect.poll(() => fl<number>(page, "f.built['ם'].advance"), { timeout: 20000 }).toBeGreaterThan(was + 200);
  await page.locator('[data-testid=btn-gaps]').click();
  await type(page, 'חםח');
  const mark = page.locator('.preview .gapmark[data-pair="חם"]');
  await expect(mark).toHaveCount(1, { timeout: 20000 });
  const [m, boxes] = [await mark.locator('.band').boundingBox(), await page.evaluate(() => { const t = document.querySelector('.preview-out')!.firstChild!; return [0, 1].map((i) => { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); const b = r.getBoundingClientRect(); return [b.left, b.right]; }); })];
  expect(boxes[0][0]).toBeGreaterThanOrEqual(boxes[1][1] - 1); // the first letter is on the right
  expect(m!.x).toBeGreaterThan(boxes[1][0]); expect(m!.x + m!.width).toBeLessThan(boxes[0][1]);
  await page.locator('[data-testid=gap-fix-all]').click();
  await expect(mark).toHaveCount(0);
  expect(await fl<number>(page, "f.project.kerning.pairs['חם']")).toBeLessThan(-60);
  // a Hebrew paragraph hangs from the right and is dragged by its left edge
  await page.keyboard.press('Control+k'); await page.locator('[data-testid=cmdk-input]').fill('paragraph test'); await page.keyboard.press('Enter');
  await page.locator('[data-testid=para-he]').click();
  const para = page.locator('[data-testid=para]'), w = (await para.boundingBox())!.width, hd = (await page.locator('[data-testid=para-handle]').boundingBox())!;
  await expect(para).toHaveAttribute('dir', 'rtl');
  await page.mouse.move(hd.x + 8, hd.y + 20); await page.mouse.down(); await page.mouse.move(hd.x + 108, hd.y + 20, { steps: 4 }); await page.mouse.up();
  expect(Math.round(w - (await para.boundingBox())!.width)).toBe(100);
  await page.locator('[data-testid=para-even]').check();
  await expect(page.locator('[data-testid=para-info]')).toContainText('instead of', { timeout: 15000 });
});
