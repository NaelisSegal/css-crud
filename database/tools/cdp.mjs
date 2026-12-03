// Minimal CDP driver for experiments: launches headless Chrome, evaluates in page.
//
// Chrome profiles are recycled, not made fresh: each launch borrows a numbered slot in
// ~/.cache/cdp-chrome (or $CDP_PROFILE_DIR) and gives it back on close, so the folder only
// ever holds as many profiles as were open at once. A slot whose owner died (crash, Ctrl-C)
// is taken back on the next launch, and any Chrome still running on it is shut down first.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const POOL = process.env.CDP_PROFILE_DIR || path.join(os.homedir(), '.cache', 'cdp-chrome');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Shut down any Chrome left running on this profile by an earlier run.
async function stopChromeOn(dir) {
  let out = '';
  try { out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }); } catch { return; }
  const flag = `--user-data-dir=${dir}`;
  const pids = out.split('\n')
    .filter(l => !l.includes('Helper') && (l.includes(flag + ' ') || l.endsWith(flag)))
    .map(l => parseInt(l));
  for (const pid of pids) try { process.kill(pid, 'SIGTERM'); } catch {}
  for (let t = 0; t < 3000 && pids.some(alive); t += 50) await sleep(50);
  for (const pid of pids) if (alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {}
}

// Borrow the lowest free slot. The lock file holds the owner's pid; a dead owner's slot is free.
function claimSlot() {
  fs.mkdirSync(POOL, { recursive: true });
  for (let n = 0; n < 1000; n++) {
    const dir = path.join(POOL, `slot-${n}`), lock = `${dir}.lock`;
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); return { dir, lock }; } catch {}
    let owner;
    try { owner = parseInt(fs.readFileSync(lock, 'utf8')); } catch { n--; continue; }  // lock just vanished: retry
    if (Number.isNaN(owner) || alive(owner)) continue;  // in use (or being written right now)
    // Stale: move it aside atomically so only one process takes it over, then retry this slot.
    const aside = `${lock}.${process.pid}.stale`;
    try { fs.renameSync(lock, aside); fs.rmSync(aside, { force: true }); } catch {}
    n--;
  }
  throw new Error(`cdp: no free Chrome profile slot in ${POOL}`);
}

export async function launch({ port = 9400 + Math.floor(Math.random() * 400), dsf = 1, width = 1280, height = 900, headless = true } = {}) {
  const { dir, lock } = claimSlot();
  const release = () => { try { if (fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.rmSync(lock); } catch {} };
  await stopChromeOn(dir);
  const args = [
    `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    `--force-device-scale-factor=${dsf}`, `--window-size=${width},${height}`, '--allow-file-access-from-files',
    'about:blank',
  ];
  if (headless) args.unshift('--headless=new');
  const proc = spawn(CHROME, args, { stdio: 'ignore' });
  const exited = new Promise(r => proc.once('exit', r));
  // If this script ends without close() (crash, early exit), don't leave Chrome running.
  const onExit = () => { try { proc.kill(); } catch {} };
  process.on('exit', onExit);
  let ver;
  for (let i = 0; i < 100; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (ver.length) break; } catch {}
    await sleep(100);
  }
  const page = ver?.find(t => t.type === 'page');
  if (!page) {
    process.off('exit', onExit); proc.kill(); await Promise.race([exited, sleep(3000)]); release();
    throw new Error(`cdp: Chrome did not start on port ${port}`);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pending = new Map(); const listeners = [];
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result); }
    else if (msg.method) listeners.forEach(l => l(msg));
  });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Runtime.enable');
  const on = f => listeners.push(f);
  async function goto(url) {
    const loaded = new Promise(r => { const f = m => { if (m.method === 'Page.loadEventFired') r(); }; listeners.push(f); });
    await send('Page.navigate', { url }); await loaded;
  }
  async function evaluate(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
  // Waits for Chrome to quit before giving the profile back, so the next launch can't collide with it.
  async function close() {
    try { ws.close(); } catch {}
    process.off('exit', onExit);
    proc.kill();
    await Promise.race([exited, sleep(5000)]);
    if (proc.exitCode === null && proc.signalCode === null) { proc.kill('SIGKILL'); await exited; }
    release();
  }
  return { send, goto, evaluate, close, on };
}
