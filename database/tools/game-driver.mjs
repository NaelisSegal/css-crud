// Test-side helpers for driving any Cascade page through the Chrome DevTools Protocol.
// Shared by every example; nothing here knows a game. Test tooling only: the page has no script.
import { launch } from './cdp.mjs';
import fs from 'node:fs';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

// Script run inside the page by the tests to find the head turn (the one waiting for input).
const HEAD = `(() => { for (const t of document.querySelectorAll('.t:not(.tail) > .r'))
  if (getComputedStyle(t).getPropertyValue('--head') === '1') return t; return null; })()`;

// Where the tests read the published state: the view's .vu, or on a page with no view chain
// (manifest view: false) the newest rendered packer, which is the head turn's.
const STATE_EL = `(document.querySelector('.vu') || [...document.querySelectorAll('.r > .o')].filter(o => o.checkVisibility()).pop())`;

// The measured step: toggle one input, then force style and layout and read the published turn.
const STEP = `(async (id, open) => {
  const d = document.getElementById(id);
  const t0 = performance.now();
  d.open = open;
  document.documentElement.getBoundingClientRect();
  const ms = performance.now() - t0;
  return [ms, +getComputedStyle(${STATE_EL}).getPropertyValue('--turn')];
})`;

// Fast, timed input toggles by (turn, action) instead of mouse clicks. Numbers every input on
// the page; open(k) opens action k on the head turn (turn = accepted actions so far) and returns
// [ms, turn after]; close() closes the last opened input again (a take back).
export async function stepper(g) {
  await g.b.evaluate(`document.querySelectorAll('.r > details').forEach((d, i) => d.id = 'd' + i)`);
  const firstIds = await g.b.evaluate(`[...document.querySelectorAll('.t:not(.tail)')].map(t => +t.querySelector(':scope > .r > details').id.slice(1))`);
  const s = {
    opened: [],
    idOf: (turn, k) => 'd' + (firstIds[turn] + k - 1),
    async open(k) {
      const { turn } = await g.state(['turn']);
      const id = s.idOf(turn, k);
      const r = await g.b.evaluate(`${STEP}(${JSON.stringify(id)}, true)`);
      s.opened.push(id);
      return r;
    },
    async close() {
      return g.b.evaluate(`${STEP}(${JSON.stringify(s.opened.pop())}, false)`);
    },
  };
  return s;
}

export async function open(file, opts = {}) {
  const b = await launch(opts);
  await b.goto(file.startsWith('http') ? file : 'file://' + file);
  const d = {
    b,
    async state(fields) {
      return b.evaluate(`(() => { const cs = getComputedStyle(${STATE_EL}); const o = {};
        for (const f of ${JSON.stringify(fields)}) o[f] = +cs.getPropertyValue('--' + f); return o; })()`);
    },
    // Visible inputs: [{k, rewind, x, y, name}] (x, y = centre in viewport px).
    async inputs() {
      return b.evaluate(`[...document.querySelectorAll('.r > details > summary')].filter(s => s.checkVisibility()).map(s => {
        const r = s.getBoundingClientRect(), d = s.parentElement, ds = getComputedStyle(d);
        return { k: +ds.getPropertyValue('--k'), rewind: +ds.getPropertyValue('--rewind'),
          x: r.left + r.width / 2, y: r.top + r.height / 2, name: d.getAttribute('name') }; })`);
    },
    async text(sel) {
      return b.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.checkVisibility())
        .map(e => ['::before', '::after'].map(p => getComputedStyle(e, p).content).filter(c => c !== 'none' && c !== 'normal').join('')).join(' | ')`);
    },
    // hold: ms the button stays down, as a person's click does (about 50 to 150 ms).
    async click(x, y, hold = 0) {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        if (hold && type === 'mouseReleased') await sleep(hold);
        await b.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    },
    async key(key, code, vk) {
      const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
      await b.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, text });
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
    },
    // Inputs ignore clicks for 150 ms after they appear (double-click guard).
    async act(k) {
      await sleep(160);
      const ins = (await d.inputs()).filter(i => !i.rewind && i.k === k);
      if (ins.length !== 1) throw new Error(`action ${k}: ${ins.length} visible inputs`);
      await d.click(ins[0].x, ins[0].y);
    },
    // The rewind button ignores clicks for 120 ms after it appears (double-click guard).
    async rewind() {
      await sleep(160);
      const ins = (await d.inputs()).filter(i => i.rewind);
      if (ins.length !== 1) throw new Error(`rewind: ${ins.length} visible`);
      await d.click(ins[0].x, ins[0].y);
    },
    // Run a DOM manipulation against the head turn (simulates hand-edited HTML or DevTools).
    async onHead(body) {
      return b.evaluate(`((head) => { ${body} })(${HEAD})`);
    },
    async shot(path, clip) {
      const r = await b.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      fs.writeFileSync(path, Buffer.from(r.data, 'base64'));
    },
    close: () => b.close(),
  };
  return d;
}
