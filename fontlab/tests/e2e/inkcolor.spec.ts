import { test, expect } from '@playwright/test';
import * as path from 'node:path';

test('photo import finds gold letters on grey by colour, and takes a picked colour', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('fontlab:welcomed', '1'); });
  await page.reload();
  await page.locator('[data-testid=tab-photo]').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-testid=btn-photo]').click();
  await (await chooser).setFiles(path.resolve('tests/fixtures/poster-gold.png'));
  const dlg = page.locator('dialog[open]');
  await expect(dlg).toContainText('Found 12 letter cells on 3 lines', { timeout: 30000 });
  await expect(dlg).toContainText('ink found by colour');
  await expect(dlg).toContainText('Swap ink and paper');

  // brightness, as before: useless here, and the wording follows
  await dlg.locator('[data-testid=ink-by]').selectOption('brightness');
  await expect(dlg).toContainText('ink found by brightness');
  await expect(dlg).toContainText('Light ink on dark');
  await expect(dlg).not.toContainText('Found 12');

  // pick the colour from the picture: click inside the first letter
  await dlg.locator('[data-testid=ink-pick]').click();
  const pic = dlg.locator('[data-testid=ink-picture]');
  const b = (await pic.boundingBox())!;
  await pic.click({ position: { x: (b.width * 70) / 520, y: (b.height * 70) / 360 } });
  await expect(dlg).toContainText('Found 12 letter cells on 3 lines', { timeout: 30000 });
  await expect(dlg.locator('[data-testid=ink-by]')).toHaveValue('picked');

  await dlg.locator('.labels').fill('DENTVOLUPIXY');
  await dlg.getByRole('button', { name: 'Add as seeds' }).click();
  await expect(page.locator('.cell[data-char="D"] .badge')).toHaveAttribute('data-source', 'traced');
  await expect(page.locator('.cell[data-char="Y"] .badge')).toHaveAttribute('data-source', 'traced');
});
