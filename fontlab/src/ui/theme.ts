/**
 * Light and dark. CSS reads `data-theme` on <html>; drawings on a canvas ask
 * here for their colours, so both always match.
 */
import { store } from './state';

export type Theme = 'dark' | 'light';
const KEY = 'fontlab:theme';
let theme: Theme = 'dark';

export const getTheme = (): Theme => theme;
/** What lines and letters are drawn with: white on dark, near-black on light. */
export const ink = (alpha: number): string => (theme === 'dark' ? `rgba(255,255,255,${alpha})` : `rgba(18,19,24,${alpha})`);
/** The opposite, for outlines that keep a mark readable on top of a letter. */
export const halo = (alpha: number): string => (theme === 'dark' ? `rgba(0,0,0,${alpha})` : `rgba(255,255,255,${alpha})`);
/** The surface behind a letter. */
export const paperColor = (): string => (theme === 'dark' ? '#101012' : '#fbfbfc');

export function setTheme(t: Theme): void {
  theme = t;
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0c0c0e' : '#e9e9ec');
  try { localStorage.setItem(KEY, t); } catch { /* private mode */ }
  store.emit('theme');
}

export function initTheme(): void {
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  setTheme(saved === 'light' ? 'light' : 'dark');
  // canvas labels are drawn again once the interface fonts are in
  void document.fonts?.load("500 10px 'Geist Mono UI'").then(() => store.emit('theme')).catch(() => undefined);
}
