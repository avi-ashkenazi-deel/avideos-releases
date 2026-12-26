import { test, expect, type Page } from '@playwright/test';

async function start(page: Page) {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  await page.locator('[data-testid=btn-generate]').click();
  await page.waitForFunction(() => Object.keys((window as any).__fontlab.built).length >= 62 && !(window as any).__fontlab.busy, null, { timeout: 60000 });
}

for (const [width, height] of [[1440, 900], [1100, 700]]) {
  test(`letters, canvas, preview and effects share one screen at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await start(page);
    for (const sel of ['.gridpanel', 'canvas.editor', '.preview-out', '.effects', '[data-testid=btn-generate]']) {
      const b = (await page.locator(sel).boundingBox())!;
      expect(b.x, sel).toBeGreaterThanOrEqual(0); expect(b.x + b.width, sel).toBeLessThanOrEqual(width + 1); expect(b.y + b.height, sel).toBeLessThanOrEqual(height + 1);
    }
    // the page itself never scrolls, and nothing in the header is cut off
    expect(await page.evaluate(() => [document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0]);
    const last = (await page.locator('[data-testid=menu-export]').boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(width);
    // stepping to the end of the alphabet brings its tile into view
    await page.locator('.cell[data-char="A"]').click();
    await page.locator('.preview h2').click();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.cell.selected')).toHaveAttribute('data-char', '9');
    await expect(page.locator('.cell[data-char="9"]')).toBeInViewport();
  });
}

test('command menu: runs actions, adds effects and jumps to letters from the keyboard', async ({ page }) => {
  await start(page);
  const input = page.locator('[data-testid=cmdk-input]'), types = () => page.evaluate(() => (window as any).__fontlab.project.fx.groups[0].layers.map((l: any) => l.type));
  await page.keyboard.press('Control+k');
  await input.fill('outline wave'); await page.keyboard.press('Enter');
  await expect(page.locator('[data-testid=cmdk]')).toHaveCount(0);
  await expect.poll(types).toEqual(['edgeWave']);

  await page.locator('[data-testid=btn-cmdk]').click();
  await input.fill('Q'); await expect(page.locator('.cmdk-item').first()).toHaveText('Go to Q');
  await page.keyboard.press('Enter');
  await expect(page.locator('.cell.selected')).toHaveAttribute('data-char', 'Q');

  // arrows move, the mouse works too, Escape and the shortcut close it
  await page.keyboard.press('Control+k'); await input.fill('font');
  const first = await page.locator('.cmdk-item[aria-selected=true]').textContent();
  await page.keyboard.press('ArrowDown');
  expect(await page.locator('.cmdk-item[aria-selected=true]').textContent()).not.toBe(first);
  await input.fill('zzzz'); await expect(page.locator('.cmdk-none')).toBeVisible(); await page.keyboard.press('Enter');
  await page.keyboard.press('Escape'); await expect(page.locator('[data-testid=cmdk]')).toHaveCount(0);
  await page.keyboard.press('Control+k'); await input.fill('spacing'); await page.locator('.cmdk-item', { hasText: 'Spacing and kerning' }).click();
  await expect(page.locator('dialog.spacing')).toBeVisible();
});

test('the preview can turn into black on white, and remembers it', async ({ page }) => {
  await start(page);
  const bg = () => page.locator('.preview-out').evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.locator('[data-testid=btn-paper]').click();
  expect(await bg()).toBe('rgb(255, 255, 255)');
  await page.reload();
  expect(await bg()).toBe('rgb(255, 255, 255)');
});

test('letters: yours, generated and missing ones are apart, and a drawn letter moves to yours', async ({ page }) => {
  await start(page);
  const section = (ch: string) => page.evaluate((c) => {
    let last = '';
    for (const el of document.querySelector('.grid')!.children) { if (el.matches('.gridsec')) last = (el as HTMLElement).dataset.testid!; if ((el as HTMLElement).dataset.char === c) return last; }
    return null;
  }, ch);
  const count = (id: string) => page.locator(`[data-testid=sec-${id}] .n`);
  await expect(count('yours')).toHaveText('0'); await expect(count('generated')).toHaveText('62');
  await expect(page.locator('[data-testid=yours-hint]')).toBeVisible();
  await expect(page.locator('[data-testid=sec-missing]')).toBeHidden();

  await page.locator('.cell[data-char="m"]').click();
  await page.locator('[data-testid=tool-brush]').click();
  const b = (await page.locator('canvas.editor').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.4); await page.mouse.down(); await page.mouse.move(b.x + b.width * 0.55, b.y + b.height * 0.6, { steps: 6 }); await page.mouse.up();
  await expect.poll(() => section('m')).toBe('sec-yours');
  await expect(count('yours')).toHaveText('1'); await expect(count('generated')).toHaveText('61');
  await expect(page.locator('.cell[data-char="m"]')).toBeInViewport();
  await expect(page.locator('[data-testid=yours-hint]')).toBeHidden();

  // folding hides a section; opening one of its letters unfolds it
  await page.locator('[data-testid=sec-generated]').click();
  await expect(page.locator('.cell:visible')).toHaveCount(1);
  await page.locator('.preview h2').click(); await page.keyboard.press('ArrowRight');
  await expect(page.locator('.cell[data-char="n"]')).toBeVisible();

  await page.locator('.cell[data-char="n"]').focus(); await page.keyboard.press('Delete');
  await expect.poll(() => section('n')).toBe('sec-missing');
});

test('sliders: drag anywhere, type a number, double-click for the default, arrow keys', async ({ page }) => {
  await start(page);
  await page.locator('.addsel').selectOption('weight');
  const row = page.locator('.fxlayer[data-type=weight] .slider').first(), val = row.locator('.val');
  const amount = () => page.evaluate(() => { const l = (window as any).__fontlab.project.fx.groups[0].layers[0]; return Object.values(l.params)[0] as number; });
  const def = await amount(), b = (await row.boundingBox())!, track = (await row.locator('.fill').boundingBox())!, input = row.locator('input[type=range]');
  const [min, max] = await input.evaluate((el: HTMLInputElement) => [+el.min, +el.max]);
  // from the name on the left all the way past the number on the right
  await page.mouse.move(b.x + 15, b.y + 10); await page.mouse.down(); await page.mouse.move(track.x + track.width / 2, b.y + 10, { steps: 4 });
  expect(await amount()).toBeCloseTo((min + max) / 2, 1);
  await page.mouse.move(b.x + b.width + 30, b.y + 10, { steps: 4 }); expect(await amount()).toBe(max); await page.mouse.up();
  // dragging also starts on the number
  await page.mouse.move(b.x + b.width - 15, b.y + 10); await page.mouse.down(); await page.mouse.move(b.x - 20, b.y + 10, { steps: 5 }); await page.mouse.up();
  expect(await amount()).toBe(min);
  // click the number and type; out of range is clamped, Escape leaves it
  await page.mouse.click(b.x + b.width - 15, b.y + 10);
  await row.locator('.valedit').fill('0.5'); await page.keyboard.press('Enter');
  expect(await amount()).toBeCloseTo(0.5, 5); await expect(val).toHaveText('0.50');
  await page.keyboard.press('ArrowRight'); expect(await amount()).toBeGreaterThan(0.5);
  await page.mouse.click(b.x + b.width - 15, b.y + 10); await row.locator('.valedit').fill('9999'); await page.keyboard.press('Enter'); expect(await amount()).toBe(max);
  await page.mouse.click(b.x + b.width - 15, b.y + 10); await row.locator('.valedit').fill('0.1'); await page.keyboard.press('Escape'); expect(await amount()).toBe(max);
  await page.mouse.dblclick(b.x + 40, b.y + 10); expect(await amount()).toBeCloseTo(def, 5);
});

test('focus: show only the panes for the job, and bring the canvas back when it is needed', async ({ page }) => {
  await start(page);
  const panes = async () => { const out: string[] = []; for (const [n, s] of [['letters', '.gridpanel'], ['canvas', 'canvas.editor'], ['preview', '.preview-out'], ['effects', '.effects']]) if (await page.locator(s).isVisible()) out.push(n); return out.join(' '); };
  expect(await panes()).toBe('letters canvas preview effects');
  const wide = async () => (await page.locator('canvas.editor').boundingBox())!.height;
  const before = await wide();
  await page.locator('[data-testid=focus-draw]').click(); expect(await panes()).toBe('letters canvas'); expect(await wide()).toBeGreaterThan(before + 100);
  await page.locator('[data-testid=focus-effects]').click(); expect(await panes()).toBe('preview effects');
  await expect(page.locator('.preview-out')).toHaveCSS('font-size', '128px'); // the big preview has its own size
  await page.keyboard.press('4'); expect(await panes()).toBe('preview');
  await page.reload(); await expect(page.locator('.preview-out')).toBeVisible(); expect(await panes()).toBe('preview');
  // a letter picked from the command menu needs the canvas
  await page.keyboard.press('Control+k'); await page.locator('[data-testid=cmdk-input]').fill('Q'); await page.keyboard.press('Enter');
  expect(await panes()).toBe('letters canvas preview effects');
  await expect(page.locator('.preview-out')).toHaveCSS('font-size', '64px');
  // so does placing a zone
  await page.locator('.addsel').selectOption('wave'); await page.locator('[data-testid=focus-effects]').click();
  await page.locator('[data-testid=fx-zone]').click(); expect(await panes()).toContain('canvas');
  // effects fold to their names, one by one or all together
  await page.locator('.addsel').selectOption('inflate');
  await page.locator('.fxlayer[data-type=wave] [data-testid=fx-fold]').click();
  await expect(page.locator('.fxlayer[data-type=wave] .slider').first()).toBeHidden(); await expect(page.locator('.fxlayer[data-type=inflate] .slider').first()).toBeVisible();
  await page.locator('[data-testid=fx-fold-all]').click(); await expect(page.locator('.fxlayer .slider:visible')).toHaveCount(0);
  await page.locator('[data-testid=fx-fold-all]').click(); await expect(page.locator('.fxlayer[data-type=wave] .slider').first()).toBeVisible();
});

test('light and dark: one button switches the whole app, canvas included, and it is remembered', async ({ page }) => {
  await start(page);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  // the brightest and darkest pixel of the drawn letter and its guides
  const drawn = (sel: string) => page.locator(sel).evaluate((el) => { const c = el as HTMLCanvasElement, d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let sum = 0, n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { sum += d[i]; n++; } return n ? sum / n : -1; });
  expect(await bg()).toBe('rgb(12, 12, 14)'); expect(await drawn('canvas.editor')).toBeGreaterThan(150);
  await page.locator('[data-testid=btn-theme]').click();
  expect(await bg()).toBe('rgb(230, 230, 233)');
  await expect.poll(() => drawn('canvas.editor')).toBeLessThan(100);
  await page.reload(); expect(await bg()).toBe('rgb(230, 230, 233)');
  await page.keyboard.press('Control+k'); await page.locator('[data-testid=cmdk-input]').fill('dark theme'); await page.keyboard.press('Enter');
  expect(await bg()).toBe('rgb(12, 12, 14)');
});
