import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const letters = (page: Page) => page.locator('.cell:not(.empty)');
const savedFonts = (page: Page) => page.evaluate(() => new Promise<{ name: string; glyphs: number }[]>((resolve, reject) => {
  const open = indexedDB.open('fontlab-library');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const req = open.result.transaction('fonts').objectStore('fonts').getAll();
    req.onsuccess = () => resolve(req.result.map((r: any) => ({ name: r.name, glyphs: Object.keys(r.project.glyphs).length })));
    req.onerror = () => reject(req.error);
  };
}));

test('start screen: first visit, sample font, recent fonts, opening files', async ({ page }, info) => {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.reload();

  // a first visit lands on the start screen
  const start = page.locator('[data-testid=start]');
  await expect(start).toBeVisible();
  await expect(start).toContainText('How it works');
  await expect(page.locator('[data-testid=start-recent]')).toBeHidden(); // nothing saved yet

  // the sample font: a whole alphabet with a look, ready to change
  await page.locator('[data-testid=start-sample]').click();
  await expect(start).toHaveCount(0);
  await expect(letters(page)).toHaveCount(62, { timeout: 60000 });
  await expect(page.locator('.fontname')).toHaveValue('Sample');
  await expect(page.locator('.fxlayer[data-type="weight"]')).toBeVisible();
  await expect.poll(() => page.locator('.status').textContent(), { timeout: 30000 }).toMatch(/built [1-9]\d* glyphs/);

  // saved, it is a recent font; with a font in progress the app opens straight into it
  await page.locator('[data-testid=menu-font]').click();
  await page.locator('[data-testid=menu-save]').click();
  await expect.poll(() => savedFonts(page)).toEqual([{ name: 'Sample', glyphs: 62 }]);
  await page.reload();
  await expect(letters(page)).toHaveCount(62, { timeout: 60000 });
  await page.waitForTimeout(700);
  await expect(start).toHaveCount(0);

  // from the menu: the open font is marked, and New font starts a blank one
  await page.locator('[data-testid=menu-font]').click();
  await page.locator('[data-testid=menu-start]').click();
  await expect(page.locator('.start-font.current')).toContainText('Sample');
  await expect(page.locator('.start-font.current')).toContainText('open now');
  await expect(page.locator('.start-font.current img')).toBeVisible(); // a preview of the font
  await page.locator('[data-testid=start-new]').click();
  await expect(start).toHaveCount(0);
  await expect(letters(page)).toHaveCount(0);
  await expect(page.locator('.fontname')).toHaveValue('Untitled');

  // an empty font with saved fonts around: the start screen comes up by itself, and a recent font opens from it
  await page.waitForTimeout(900);
  await page.reload();
  await expect(start).toBeVisible();
  await page.locator('.start-font', { hasText: 'Sample' }).click();
  await expect(start).toHaveCount(0);
  await expect(letters(page)).toHaveCount(62, { timeout: 60000 });
  await expect(page.locator('.fontname')).toHaveValue('Sample');

  // a FontLab .json opens as a new, unsaved font; the saved font it replaces on screen is left alone
  const json = info.outputPath('from-file.json');
  fs.writeFileSync(json, JSON.stringify({ version: 1, name: 'From a file', glyphs: { a: { char: 'a', unicode: 97, advance: 500, source: 'drawn', kind: 'stroke', strokes: [{ id: 's1', cap: 'round', points: [{ x: 100, y: 0, w: 40 }, { x: 300, y: 500, w: 40 }] }] } } }));
  await page.locator('[data-testid=btn-intro]').click();
  await page.locator('.start input[type=file]').setInputFiles(json);
  await expect(start).toHaveCount(0);
  await expect(page.locator('.fontname')).toHaveValue('From a file');
  await expect(letters(page)).toHaveCount(1);
  await page.waitForTimeout(1500); // autosave has run
  expect(await savedFonts(page)).toEqual([{ name: 'Sample', glyphs: 62 }]);

  // a font file picked on the start screen is imported into the open font
  await page.locator('[data-testid=btn-intro]').click();
  await page.locator('.start input[type=file]').setInputFiles(path.resolve('tests/fixtures/sample.woff2'));
  await expect(start).toHaveCount(0);
  await expect(page.locator('.cell[data-char="A"] .badge')).toHaveAttribute('data-source', 'imported', { timeout: 60000 });

  // a file dropped anywhere on the start screen does the same; one that is neither is refused
  await page.locator('[data-testid=btn-intro]').click();
  const drop = (name: string, type: string, text: string) => page.evaluate(([n, t, body]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([body], n, { type: t }));
    document.querySelector('.start')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [name, type, text]);
  await drop('notes.txt', 'text/plain', 'hello');
  await expect(page.locator('.toast')).toContainText('not a font');
  await expect(start).toBeVisible();
  page.once('dialog', (d) => void d.dismiss()); // "save the current font first?" → discard
  await drop('dropped.json', 'application/json', JSON.stringify({ version: 1, name: 'Dropped' }));
  await expect(start).toHaveCount(0);
  await expect(page.locator('.fontname')).toHaveValue('Dropped');
});

test('letters grid: search and filters', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  // one letter by hand, the rest generated
  const box = (await page.locator('canvas.editor').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.7, { steps: 8 });
  await page.mouse.up();
  await page.locator('[data-testid=btn-generate]').click();
  await expect(page.locator('.cell:not(.empty)')).toHaveCount(62, { timeout: 60000 });

  const visible = page.locator('.gridpanel .cell:visible');
  const search = page.locator('[data-testid=grid-search]');
  const shown = page.locator('[data-testid=grid-shown]');
  await expect(visible).toHaveCount(62);
  await expect(shown).toHaveText('');

  await search.fill('caps');
  await expect(visible).toHaveCount(26);
  await expect(shown).toHaveText('26 of 62');
  await expect(page.locator('[data-testid=sec-generated] .n')).toHaveText('26 of 61');
  await search.fill('xyz');
  await expect(visible).toHaveCount(6);
  await search.fill('U+0041');
  await expect(visible).toHaveCount(1);
  await expect(visible).toHaveAttribute('data-char', 'A');
  await search.fill('digits');
  await expect(visible).toHaveCount(10);

  // filters count their letters, and combine with the search
  const filter = page.locator('[data-testid=grid-filter]');
  await expect(filter.locator('option[value=hand]')).toHaveText('Drawn or traced (1)');
  await expect(filter.locator('option[value=generated]')).toHaveText('Generated (61)');
  await expect(filter.locator('option[value=imported]')).toBeDisabled();
  await filter.selectOption('hand');
  await expect(visible).toHaveCount(0);
  await expect(page.locator('.gridnothing')).toBeVisible();
  await search.fill('');
  await expect(visible).toHaveCount(1);
  await expect(visible).toHaveAttribute('data-char', 'a');
  await expect(shown).toHaveText('1 of 62');

  // the filter follows the font: a filter with no letters cannot be picked, until a letter is removed
  await expect(filter.locator('option[value=empty]')).toBeDisabled();
  await filter.selectOption('all');
  await page.locator('.cell[data-char="q"]').click();
  await page.keyboard.press('Delete');
  await filter.selectOption('empty');
  await expect(visible).toHaveCount(1);
  await expect(visible).toHaveAttribute('data-char', 'q');

  // Show all puts everything back
  await page.locator('[data-testid=grid-clear]').click();
  await expect(visible).toHaveCount(62);
  await expect(search).toHaveValue('');
  await expect(page.locator('[data-testid=grid-clear]')).toBeHidden();
});
