import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';

async function start(page: Page) {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  await page.locator('[data-testid=btn-generate]').click();
  await expect(page.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });
  // the first full build settles the metrics, and with them the view the clicks are aimed at
  await page.waitForFunction(() => Object.keys((window as any).__fontlab.built).length >= 62 && !(window as any).__fontlab.busy, null, { timeout: 60000 });
}
const tracks = (page: Page) => page.locator('canvas.editor').getAttribute('data-tracks').then(Number);

test('tracks: a selected point shows its path along each axis; the check knows the axes', async ({ page }) => {
  await start(page);
  await page.locator('.cell[data-char="n"]').click();
  await page.locator('[data-testid=btn-edit-points]').click();
  await expect(page.locator('.trackchip').first()).toBeHidden(); // off until asked for
  await page.locator('[data-testid=chk-tracks]').check();
  await expect(page.locator('.trackchip.on')).toHaveText(['Weight', 'Wobble']);
  await expect.poll(() => tracks(page)).toBe(0); // nothing selected yet

  // select one point of a stroke: two edges × two axes
  const box = (await page.locator('canvas.editor').boundingBox())!;
  const at = await page.evaluate(() => { const v = (window as any).__fontlabView(), s = (window as any).__fontlab.project.glyphs.n.strokes[0].points; const p = s[s.length >> 1]; return [v.ox + p.x * v.s, v.oy - p.y * v.s]; });
  await page.mouse.click(box.x + at[0], box.y + at[1]);
  await expect.poll(() => tracks(page)).toBe(4);
  // zoom in so that the short weight track covers a fair number of pixels
  await page.mouse.move(box.x + at[0], box.y + at[1]);
  await page.keyboard.down('Control');
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -40);
  await page.keyboard.up('Control');
  await expect.poll(() => page.evaluate(() => (window as any).__fontlabView().s)).toBeGreaterThan(1);
  // the axis colour is on the canvas
  const orange = () => page.locator('canvas.editor').evaluate((c: HTMLCanvasElement) => { const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 210 && d[i] - d[i + 2] > 110 && Math.abs(d[i + 1] / d[i] - 159 / 255) < 0.05) n++; /* the hue of #ff9f45, softened edges included */ return n; });
  await expect.poll(orange).toBeGreaterThan(20);

  // axes switch on and off, and the choice is kept
  await page.locator('.trackchip[data-axis=slnt]').click();
  await expect.poll(() => tracks(page)).toBe(6);
  const withWeight = await orange();
  await page.locator('.trackchip[data-axis=wght]').click();
  await expect.poll(() => tracks(page)).toBe(4);
  await expect.poll(orange).toBeLessThan(withWeight / 2);

  // the check panel reports on the same axes
  await page.locator('[data-testid=btn-check]').click();
  const panel = page.locator('[data-testid=check-panel]');
  await expect(panel.locator('[data-check=variable-axes], [data-testid=axes-note]:not(:has-text("Checking"))').first()).toBeVisible({ timeout: 30000 });
  await expect(panel).toContainText('Slant, Wobble');
});

test('variable font export: checks the letters first, then builds a font with the picked axes', async ({ page }) => {
  test.setTimeout(150_000); // downloads Python the first time
  await start(page);
  await page.locator('[data-testid=menu-export]').click();
  await page.locator('[data-testid=menu-variable]').click();
  const dlg = page.locator('dialog[open]');
  await expect(dlg.locator('input[data-axis=wght]')).toBeChecked();
  await dlg.locator('input[data-axis=slnt]').check();
  await expect(dlg.locator('[data-testid=var-report]')).toHaveText(/Every letter follows|will look a little different/, { timeout: 60000 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 140000 }), dlg.getByRole('button', { name: 'Build variable font' }).click()]);
  const b64 = fs.readFileSync((await dl.path())!).toString('base64');
  // the browser loads it and its axes work: heavier is wider ink, slant shifts the top
  const ink = await page.evaluate(async (data) => {
    const f = new FontFace('VT', `url(data:font/ttf;base64,${data})`, { weight: '100 900' });
    document.fonts.add(await f.load());
    const measure = async (settings: string) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><style>@font-face{font-family:V;src:url(data:font/ttf;base64,${data})}</style><text x="100" y="220" style="font:200px V;font-variation-settings:${settings}">l</text></svg>`;
      const img = new Image(); img.src = 'data:image/svg+xml;base64,' + btoa(svg); await img.decode(); await new Promise((r) => setTimeout(r, 150));
      const c = document.createElement('canvas'); c.width = c.height = 300; const x = c.getContext('2d')!; x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, 300, 300).data; let n = 0, top = 0, tn = 0, bot = 0, bn = 0;
      for (let y = 0; y < 300; y++) for (let i = 0; i < 300; i++) if (d[(y * 300 + i) * 4 + 3] > 128) { n++; if (y < 110) { top += i; tn++; } if (y > 190) { bot += i; bn++; } }
      return { n, lean: top / tn - bot / bn };
    };
    return { thin: await measure("'wght' 100"), fat: await measure("'wght' 900"), right: await measure("'slnt' -30"), both: await measure("'wght' 900,'slnt' -30,'WOBL' 0") };
  }, b64);
  expect(ink.fat.n).toBeGreaterThan(ink.thin.n * 2);
  expect(Math.abs(ink.fat.lean)).toBeLessThan(4);
  expect(ink.right.lean).toBeGreaterThan(35);
  expect(ink.both.lean).toBeGreaterThan(35);
  expect(ink.both.n).toBeGreaterThan(ink.thin.n * 2);
});
