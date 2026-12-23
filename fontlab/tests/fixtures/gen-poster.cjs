// Generates tests/fixtures/poster-gold.png: heavy gold letters on grey paper, where both
// the ink and the paper run from light to dark, so no single brightness tells them apart.
// Saved small and through JPEG (quality 0.8), like a picture from the web.
// poster-gold-truth.png is the ink alone, black on white, same size.
// Usage: node tests/fixtures/gen-poster.cjs   (PW_CHROMIUM = path to a browser, if Playwright's own is not installed)
const { chromium } = require('playwright');
const fs = require('node:fs'), path = require('node:path');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM }); const p = await b.newPage();
  const out = await p.evaluate(async () => {
    const W = 520, H = 360;
    // twelve block letters on a 100 × 100 grid each, notched where the counters would be
    const L = {
      D: 'M0 0H60A50 50 0 0 1 60 100H0V60H8V40H0Z', E: 'M0 0H100V34H90V40H100V60H90V66H100V100H0V60H8V40H0Z',
      T: 'M0 0H100V45H80V100H20V45H0Z', I: 'M0 0H70V40H62V60H70V100H0V60H8V40H0Z',
      N: 'M0 0H56L64 12V0H100V40H92V100H54L46 88V100H0V60H8V40H0Z', L: 'M0 0H66V40H90V100H0V60H8V40H0Z',
      O: 'M50 0A50 50 0 0 1 50 100A50 50 0 0 1 50 0Z', V: 'M0 0H100V30H90L68 100H32L10 30H0Z',
      U: 'M0 0H100V40H96V52A46 48 0 0 1 4 52V40H0Z', P: 'M0 0H60A34 34 0 0 1 60 68V100H0V60H8V40H0Z',
    };
    const draw = (truth) => {
      const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
      const paper = x.createLinearGradient(0, 0, W, H); paper.addColorStop(0, '#fdfdfd'); paper.addColorStop(0.55, '#dcdcdd'); paper.addColorStop(1, '#8f8f92');
      x.fillStyle = truth ? '#fff' : paper; x.fillRect(0, 0, W, H);
      const gold = x.createRadialGradient(330, 40, 10, 330, 40, 460); gold.addColorStop(0, '#eccd92'); gold.addColorStop(0.5, '#b09258'); gold.addColorStop(1, '#6f5f3e');
      x.fillStyle = truth ? '#000' : gold;
      const rows = ['DENT', 'VOLU', 'PINE'];
      rows.forEach((row, r) => { let px = 22; for (const ch of row) { const l = new Path2D(); l.addPath(new Path2D(L[ch]), new DOMMatrix([1.04, 0, 0, 1.02, px, 20 + r * 108])); x.fill(l); px += ({ I: 70, L: 90, P: 94, D: 110 }[ch] ?? 100) * 1.04 + 5; } });
      return c;
    };
    const load = (url) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = url; });
    const img = await load(draw(false).toDataURL('image/jpeg', 0.8));
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').drawImage(img, 0, 0);
    return [c.toDataURL('image/png'), draw(true).toDataURL('image/png')];
  });
  ['poster-gold.png', 'poster-gold-truth.png'].forEach((f, i) => fs.writeFileSync(path.join(__dirname, f), Buffer.from(out[i].split(',')[1], 'base64')));
  await b.close();
})();
