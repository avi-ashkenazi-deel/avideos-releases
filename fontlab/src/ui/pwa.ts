/**
 * FontLab as an installable app: registers the service worker of the built
 * site (offline use, self-updating) and offers "Install". The dev server has
 * no service worker, so nothing here runs during development.
 */
import { h, toast } from './dom';

interface InstallPrompt extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let deferred: InstallPrompt | null = null;

/** Running in its own window, started from the home screen or the dock. */
export function isInstalled(): boolean {
  return (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

/** Font → Install: the browser's own dialog where there is one, otherwise how to do it by hand. */
export async function installApp(): Promise<void> {
  if (isInstalled()) { toast('FontLab is already installed: this is the app.'); return; }
  if (deferred) {
    const p = deferred;
    deferred = null;
    await p.prompt();
    const { outcome } = await p.userChoice;
    if (outcome === 'accepted') toast('Installed. FontLab now opens in its own window and works offline.', 4200);
    return;
  }
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (!('serviceWorker' in navigator) || !window.isSecureContext) toast('Installing needs FontLab to be opened from a web address (https). It cannot be installed from this address.', 6000);
  else if (ios) toast('On iPhone or iPad: tap Share, then “Add to Home Screen”.', 6000);
  else if (/Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua)) toast('In Safari: File → Add to Dock.', 6000);
  else toast('Use your browser’s menu: “Install FontLab” or “Add to Home screen”. Chrome and Edge also show an install icon in the address bar.', 7000);
}

/** A bar that stays until answered: a new version has been downloaded. */
function offerReload(): void {
  if (document.querySelector('.updatebar')) return;
  const bar = h('div', { class: 'updatebar', role: 'status', 'data-testid': 'updatebar' },
    h('span', {}, 'A new version of FontLab is ready.'),
    h('button', { type: 'button', class: 'primary', onClick: () => location.reload() }, 'Reload'),
    h('button', { type: 'button', onClick: () => bar.remove() }, 'Later'));
  document.body.append(bar);
}

export function registerApp(): void {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallPrompt; });
  window.addEventListener('appinstalled', () => { deferred = null; });
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  // the page is the folder's index, so this is the folder the site lives in
  const sw = new URL('sw.js', location.href.split(/[?#]/)[0]).href;
  window.addEventListener('load', () => {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register(sw).then((reg) => {
      // an app left open for days still notices a new deploy
      const check = () => { if (navigator.onLine) reg.update().catch(() => undefined); };
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    }).catch(() => undefined);
    // a new worker took over a page that was already under one: the files on screen are the old version
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) offerReload(); });
  });
}
