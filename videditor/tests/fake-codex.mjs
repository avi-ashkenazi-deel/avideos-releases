#!/usr/bin/env node
// A stand-in for OpenAI's Codex program, for the tests: no install, no ChatGPT account, no network.
// It reads its command line the way the real one does and prints the same lines. The lines below were copied from
// `codex exec --json` 0.179.0 (December 2026), run against a stand-in for the model; so were the rules it enforces:
//   - outside a git folder it stops unless --skip-git-repo-check is given
//   - -i takes every word that follows it, so images have to come after the message
//   - "-" as the message means: read it from stdin
//   - resume of a conversation it does not have ends with exit code 1
// What it "does" is chosen by a word in the message: [edit] changes the title in index.html, [limit] is the usage limit,
// [signin] is a missing sign-in, [reconnect] loses the connection twice and then answers, [slow] hangs in a command,
// [leftovers] leaves what the sandbox on Linux can leave in the folder (0.118 to 0.120 after any run, others when stopped).
// A remake: "Remake: set the look of the film" writes shots/look.css. "Remake: build shot N of M" puts one clip (id card)
// on the stage of the file the message names, as long as the message says the shot is. FAKE_CODEX_LIMIT_SHOT=N: the
// first time shot N is asked for it is the usage limit instead. FAKE_CODEX_SLOW_SHOT=N or N,M: the first time, such a
// shot writes half a shot and then hangs until it is stopped. FAKE_CODEX_SHOT_MS: how long a shot takes (default 0).
// FAKE_CODEX_DIR: where it keeps its conversations and writes what it was given (calls.jsonl).
// FAKE_CODEX_VERSION: the version it reports (default 0.179.0).
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const store = process.env.FAKE_CODEX_DIR || path.join(process.cwd(), '.fake-codex');
const version = process.env.FAKE_CODEX_VERSION || '0.179.0';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const die = (text, code = 1) => { process.stderr.write(text + '\n'); process.exit(code); };

if (argv[0] === '--version') { console.log(`codex-cli ${version}`); process.exit(0); }
if (argv[0] === 'login' && argv[1] === 'status') { if (process.env.FAKE_CODEX_SIGNED_OUT) die('Not logged in'); console.error('Logged in using ChatGPT'); process.exit(0); }
if (argv[0] !== 'exec') die(`error: unrecognized subcommand '${argv[0]}'`, 2);

// ---- the command line
const opt = { config: {}, images: [], cd: null, skipGit: false, json: false, sandbox: null, model: null, resume: null, prompt: null };
const TAKES_VALUE = { '-c': 'config', '--config': 'config', '-C': 'cd', '--cd': 'cd', '-s': 'sandbox', '--sandbox': 'sandbox', '-m': 'model', '--model': 'model' };
const words = [];
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') opt.json = true;
  else if (a === '--skip-git-repo-check') opt.skipGit = true;
  else if (a === '-i' || a === '--image') { while (i + 1 < argv.length && (argv[i + 1] === '-' || !argv[i + 1].startsWith('-'))) opt.images.push(argv[++i]); }
  else if (TAKES_VALUE[a]) { const v = argv[++i]; if (TAKES_VALUE[a] === 'config') { const k = v.slice(0, v.indexOf('=')); const raw = v.slice(v.indexOf('=') + 1); try { opt.config[k] = JSON.parse(raw); } catch { opt.config[k] = raw; } } else opt[TAKES_VALUE[a]] = v; }
  else if (a.startsWith('-') && a !== '-') die(`error: unexpected argument '${a}' found\n\nFor more information, try '--help'.`, 2);
  else words.push(a);
}
if (words[0] === 'resume') { opt.resume = words[1] || null; opt.prompt = words[2] ?? null; } else opt.prompt = words[0] ?? null;
const dir = opt.cd || process.cwd();
const stdin = opt.prompt === '-' || opt.prompt === null ? fs.readFileSync(0, 'utf8') : '';
const message = opt.prompt === '-' || opt.prompt === null ? stdin : opt.prompt;

fs.mkdirSync(store, { recursive: true });
fs.appendFileSync(path.join(store, 'calls.jsonl'), JSON.stringify({ argv, cwd: process.cwd(), dir, resume: opt.resume, config: opt.config, sandbox: opt.sandbox, images: opt.images, message }) + '\n');

if (!opt.skipGit && !fs.existsSync(path.join(dir, '.git'))) die('Not inside a trusted directory and --skip-git-repo-check was not specified.');
if (/\[signin\]/.test(message) || process.env.FAKE_CODEX_SIGNED_OUT) die('Error: Not logged in. Run `codex login` or set CODEX_API_KEY.');

// ---- the conversation
const threadsFile = path.join(store, 'threads.json');
const threads = (() => { try { return JSON.parse(fs.readFileSync(threadsFile, 'utf8')); } catch { return {}; } })();
let id = opt.resume;
if (id && !threads[id]) die(`Error: thread/resume: thread/resume failed: no rollout found for thread id ${id} (code -32600)`);
if (!id) { id = `01a29554-${String(Object.keys(threads).length + 1).padStart(4, '0')}-7a51-ac87-b53a4edabc7c`; threads[id] = []; }
const earlier = threads[id].slice();
threads[id].push(message);
fs.writeFileSync(threadsFile, JSON.stringify(threads));

for (const f of opt.images) if (!fs.existsSync(path.resolve(dir, f))) die(`Error: could not read the image ${f}`); // the real one tells the model instead

if (/\[leftovers\]/.test(message)) { for (const f of ['.git', '.agents']) fs.mkdirSync(path.join(dir, f), { recursive: true }); fs.writeFileSync(path.join(dir, '.codex'), ''); fs.writeFileSync(path.join(dir, '.keep'), ''); }
say({ type: 'thread.started', thread_id: id });
say({ type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'Model metadata for `mock-model` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.', severity: 'warning' } });
say({ type: 'turn.started' });

const shot = /^Remake: build shot (\d+) of (\d+)/.exec(message);
const firstTime = (what) => { const f = path.join(store, `${what}-shot-${shot[1]}`); if (fs.existsSync(f)) return false; fs.writeFileSync(f, ''); return true; };
const limitShot = shot && process.env.FAKE_CODEX_LIMIT_SHOT === shot[1] && firstTime('limit');
const slowShot = shot && (process.env.FAKE_CODEX_SLOW_SHOT || '').split(',').includes(shot[1]) && firstTime('slow');
// One clip on the stage of the shot's own file. A clip that is there already is replaced.
const shotFile = () => (/Yours is `([^`]+)`/.exec(message) || [])[1] || null;
const shotLength = () => Number((/and ([\d.]+) s long/.exec(message) || [])[1] || 1);
const addShot = (dir, n, id = 'card') => {
  const rel = shotFile(); if (!rel) return null;
  const file = path.join(dir, rel); let html; try { html = fs.readFileSync(file, 'utf8'); } catch { return null; }
  html = html.replace(/  <div id="[^"]*" class="clip"[^\n]*\n/g, '');
  const at = html.lastIndexOf('</div>\n</body>'); if (at < 0) return null;
  fs.writeFileSync(file, `${html.slice(0, at)}  <div id="${id}" class="clip" data-start="0" data-duration="${shotLength()}" style="inset:0;background:var(--ref-bg, #123)">Shot ${n}</div>\n${html.slice(at)}`);
  return rel;
};

if (/\[limit\]/.test(message) || limitShot) {
  const m = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again later.';
  say({ type: 'error', message: m }); say({ type: 'turn.failed', error: { message: m } }); process.exit(1);
}
if (/\[reconnect\]/.test(message)) for (const n of [1, 2]) say({ type: 'error', message: `Reconnecting... ${n}/5 (stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses))` });
if (slowShot) addShot(dir, Number(shot[1]), 'half');
if (/\[slow\]/.test(message) || slowShot) {
  say({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'sleep 60'", aggregated_output: '', exit_code: null, status: 'in_progress' } });
  setTimeout(() => {}, 60000); // until it is stopped
} else {
  const file = path.join(dir, 'index.html'); let html = ''; try { html = fs.readFileSync(file, 'utf8'); } catch {}
  say({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'cat index.html'", aggregated_output: '', exit_code: null, status: 'in_progress' } });
  say({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'cat index.html'", aggregated_output: html.slice(0, 2000), exit_code: 0, status: 'completed' } });
  let reply = `ok (${earlier.length} earlier message${earlier.length === 1 ? '' : 's'} in this conversation${opt.images.length ? `, ${opt.images.length} image${opt.images.length === 1 ? '' : 's'} attached` : ''})`;
  if (shot) {
    const ms = Number(process.env.FAKE_CODEX_SHOT_MS) || 0; if (ms) await new Promise((r) => setTimeout(r, ms));
    const made = addShot(dir, Number(shot[1]));
    say({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: made || file, kind: 'update' }], status: made ? 'completed' : 'failed' } });
    reply = made ? `Shot ${shot[1]}: a plain card in ${made}.` : 'The message names no file with a stage to put the shot on.';
  }
  if (/^Remake: set the look of the film/.test(message)) {
    const look = (/Write `([^`]+)`/.exec(message) || [])[1];
    if (look) { fs.mkdirSync(path.dirname(path.join(dir, look)), { recursive: true }); fs.writeFileSync(path.join(dir, look), ':root { --ref-bg: #123; --ref-ink: #fff; --ref-font: sans-serif; }\n'); }
    say({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: look || file, kind: 'update' }], status: look ? 'completed' : 'failed' } });
    reply = look ? `Look: dark blue ground, white text, a plain sans-serif. Written to ${look}.` : 'The message names no file for the look.';
  }
  if (/^Remake: all \d+ shots are built/.test(message)) reply = 'nothing to correct\nDetails:\n- every shot is a plain card: the stand-in does not look at the frames';
  if (/\[edit\]/.test(message)) {
    const title = (/say "([^"]+)"/.exec(message) || [])[1] || 'Hello from ChatGPT';
    const next = html.replace(/(<h1\b[^>]*>)[^<]*/, `$1${title}`);
    say({ type: 'item.started', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'update' }], status: 'in_progress' } });
    if (next !== html) fs.writeFileSync(file, next);
    say({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: file, kind: 'update' }], status: next !== html ? 'completed' : 'failed' } });
    reply = next !== html ? `title text → ${title}` : 'There is no <h1> in index.html to change.';
  }
  // "[touch shots/s02.html]": a small change to that file of the project.
  const touch = (/\[touch ([^\]]+)\]/.exec(message) || [])[1];
  if (touch) {
    const target = path.join(dir, touch); let ok = false;
    try { fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace('</body>', '<!-- touched -->\n</body>')); ok = true; } catch {}
    say({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: target, kind: 'update' }], status: ok ? 'completed' : 'failed' } });
    reply = ok ? `touched ${touch}` : `There is no ${touch} to change.`;
  }
  if (/\[fail\]/.test(message)) {
    say({ type: 'item.started', item: { id: 'item_3', type: 'command_execution', command: "/bin/bash -lc 'ffprobe nothing.mp4'", aggregated_output: '', exit_code: null, status: 'in_progress' } });
    say({ type: 'item.completed', item: { id: 'item_3', type: 'command_execution', command: "/bin/bash -lc 'ffprobe nothing.mp4'", aggregated_output: 'nothing.mp4: No such file or directory\n', exit_code: 1, status: 'failed' } });
  }
  say({ type: 'item.completed', item: { id: 'item_4', type: 'agent_message', text: reply } });
  say({ type: 'turn.completed', usage: { input_tokens: 400, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 80, reasoning_output_tokens: 0 } });
}
