import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * After the build, write dist/sw.js from scripts/sw-template.js: the list of
 * built files to keep for offline use, and a version that changes whenever
 * any of them does (a new deploy is a new service worker, which is how the
 * installed app updates itself). Not part of the dev server.
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'fontlab-service-worker',
    apply: 'build',
    configResolved(c) { outDir = c.build.outDir; },
    closeBundle() {
      const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
      // the host's own settings file is fetched fresh; the worker does not list itself
      const skip = new Set(['sw.js', 'fontlab.config.json']);
      const files = walk(outDir).map((p) => relative(outDir, p).split(sep).join('/')).filter((f) => !skip.has(f) && !f.endsWith('.map')).sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const version = hash.digest('hex').slice(0, 12);
      const template = readFileSync('scripts/sw-template.js', 'utf8');
      const sw = template.replace("const VERSION = '__VERSION__';", `const VERSION = ${JSON.stringify(version)};`).replace('const FILES = __FILES__;', `const FILES = ${JSON.stringify(files)};`);
      if (sw === template || sw.includes('const FILES = __FILES__')) throw new Error('sw-template.js: the VERSION / FILES lines were not found');
      writeFileSync(join(outDir, 'sw.js'), sw);
    },
  };
}

export default defineConfig({
  // relative by default, so the built site works from any address or sub-folder without configuration
  base: process.env.FONTLAB_BASE ?? './',
  build: { target: 'es2022', outDir: 'dist' },
  worker: { format: 'es' },
  plugins: [serviceWorker()],
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
} as any);
