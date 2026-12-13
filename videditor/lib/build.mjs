// Which copy of ChopChop is running, for people who run it from a git checkout. Three commits matter: the one
// loaded when the server started, the one in the folder now, and the newest on the remote branch. Together they
// tell apart an update that was not fetched, a server that was not restarted after one, and a page that is older
// than the server.
import { spawnSync, execFile } from 'node:child_process';

/** restart: the folder changed under a running server. update: the remote has commits the folder does not. */
export function buildState({ loaded, disk, remote, hasRemote }) {
  return { restart: !!(loaded && disk && disk !== loaded), update: !!(disk && remote && remote !== disk && !hasRemote) };
}

export function trackBuild(root, { everyMs = 30 * 60 * 1000 } = {}) {
  const git = (...args) => { try { const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 15000 }); return r.status === 0 ? r.stdout.trim() : ''; } catch { return ''; } };
  const loaded = git('rev-parse', 'HEAD'); if (!loaded) return () => ({});
  const date = git('log', '-1', '--format=%cs');
  const time = git('log', '-1', '--format=%cI'); // when this build was made, to the minute
  let remote = '';
  const checkRemote = () => {
    const upstream = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'); const cut = upstream.indexOf('/'); // e.g. origin/Videditor
    if (cut < 1) return;
    // Reads the branch tip only: nothing is downloaded, the checkout is not touched, and it never asks for a password.
    execFile('git', ['-C', root, 'ls-remote', upstream.slice(0, cut), `refs/heads/${upstream.slice(cut + 1)}`], { timeout: 20000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, out) => { if (!e && /^[0-9a-f]{40}\s/.test(out)) remote = out.slice(0, 40); });
  };
  checkRemote(); setInterval(checkRemote, everyMs).unref();
  return () => {
    const disk = git('rev-parse', 'HEAD');
    // Local commits on top of the remote tip do not count as being behind.
    const hasRemote = !!(disk && remote) && (remote === disk || spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', remote, disk], { timeout: 15000 }).status === 0);
    return { commit: loaded.slice(0, 7), date, time, disk: disk.slice(0, 7), dir: root, checked: !!remote, ...buildState({ loaded, disk, remote, hasRemote }) };
  };
}
