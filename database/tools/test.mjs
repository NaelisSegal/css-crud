// Plays a database page in headless Chrome and compares it with the JavaScript model
// (model.mjs) after every click: every state field, the refusal the page gives, the rows each
// table shows and their order, and that each row's button sits on its row. A scripted part
// hits every refusal; then random clicks; then a take back, saving the page and reopening it,
// and a copy with a hand-edited data sheet.
// Usage: node database/tools/test.mjs [folder] [random clicks] [seed]   (default database/library)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { open, stepper } from './game-driver.mjs';
import { N, stateFields, initialState, encode, CODES } from '../db.mjs';
import { step, shown } from './model.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = path.resolve(process.argv[2] ?? path.join(here, '../library'));
const RANDOM = +(process.argv[3] ?? 120); let seed = +(process.argv[4] ?? 7);
const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const game = (await import(pathToFileURL(path.join(dir, 'game.mjs')).href)).default;
const P = game.plan, page = path.join(dir, game.out);
const names = stateFields(P).map(f => f.name);

let bad = 0, clicks = 0; const refusals = new Set(), times = [];
const fail = m => { bad++; if (bad < 40) console.log(m); };

async function compareAll(g, want, why, where) {
  const got = await g.state([...names]);
  const diff = names.filter(n => n !== 'status' && got[n] !== want[n]);
  if (diff.length) fail(`${where}: ${diff.slice(0, 6).map(n => `${n} page ${got[n]} model ${want[n]}`).join(', ')}`);
  if (got.status !== why) fail(`${where}: page refusal ${got.status}, model ${why}`);
}
// the rows shown, top to bottom, and the head turn's row buttons on top of them
async function compareScreen(g, s, where) {
  for (const t of P.tables) {
    const r = await g.b.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.v-t${t.T} > .v-row')].map((e, j) => [j + 1, e]).filter(([, e]) => e.checkVisibility());
      const order = rows.sort((a, b) => a[1].getBoundingClientRect().top - b[1].getBoundingClientRect().top);
      let head = null; for (const x of document.querySelectorAll('.t:not(.tail) > .r')) if (getComputedStyle(x).getPropertyValue('--head') === '1') { head = x; break; }
      const ds = head ? [...head.querySelectorAll(':scope > details')] : [];
      const off = order.filter(([i, e]) => { const b = ds[${t.kPick} + i - 1]?.querySelector('summary'); return !b || !b.checkVisibility() || Math.abs(b.getBoundingClientRect().top - e.getBoundingClientRect().top) > 2; }).map(([i]) => i);
      const extra = ds.slice(${t.kPick}, ${t.kPick + t.S}).map((d, j) => [j + 1, d]).filter(([, d]) => d.querySelector('summary').checkVisibility() && !d.open).map(([i]) => i);
      return { order: order.map(([i]) => i).join(' '), off: off.join(' '), buttons: extra.sort((a, b) => a - b).join(' ') };
    })()`);
    const want = shown(P, s, t);
    if (r.order !== want.join(' ')) fail(`${where} (screen ${t.name}): rows ${r.order}, model ${want.join(' ')}`);
    if (r.off) fail(`${where} (screen ${t.name}): row buttons not on rows ${r.off}`);
    if (r.buttons !== [...want].sort((a, b) => a - b).join(' ')) fail(`${where} (screen ${t.name}): row buttons shown ${r.buttons}, rows ${want.join(' ')}`);
  }
}

const g = await open(page); const st = await stepper(g);
let s = initialState(P); const hist = [];
await compareAll(g, s, 0, 'start'); await compareScreen(g, s, 'start');

async function click(k, expect) {
  const [s1, why] = step(P, s, k);
  if (expect !== undefined && why !== expect) throw new Error(`script: click ${k} model refusal ${why}, expected ${expect}`);
  const [ms] = await st.open(k); clicks++; times.push(ms);
  await compareAll(g, why ? s : s1, why, `click ${clicks} (action ${k}${why ? ', refused ' + why : ''})`);
  if (why) { refusals.add(why % 100); await st.close(); return why; }
  hist.push(s); s = s1;
  await compareScreen(g, s, `click ${clicks}`);
  return 0;
}

const T = Object.fromEntries(P.tables.map(t => [t.name, t]));
const F = (t, name) => T[t].fields.find(f => f.name === name);
const K = {
  pick: (t, i) => T[t].kPick + i, foc: (t, f) => T[t].kFoc + F(t, f).F, op: (t, o) => P.op(T[t], o),
  dig: d => P.kDig + d + 1, let: c => P.kLet + c, back: P.kBack,
};
const typeText = async (t, f, text) => { await click(K.foc(t, f)); for (const c of encode(text)) await click(K.let(c)); };
const typeNum = async (t, f, n) => { await click(K.foc(t, f)); for (const d of String(n)) await click(K.dig(+d)); };
const G = f => 100 * f.g, TB = t => 100 * (P.G + T[t].T);

// ---- scripted: every refusal ----
if (P.tables.map(t => t.name).join() === 'authors,books') {
  const nm = F('authors', 'name'), born = F('authors', 'born'), title = F('books', 'title'), au = F('books', 'author');
  await click(K.dig(5), CODES.NO_FIELD); await click(K.let(1), CODES.NO_FIELD); await click(K.back, CODES.NO_FIELD);
  await click(K.foc('authors', 'name')); await click(K.dig(1), CODES.LETTERS_ONLY + G(nm)); await click(K.back, CODES.NOTHING + G(nm));
  for (const c of encode('WOOLF')) await click(K.let(c));
  await click(K.foc('authors', 'born')); await click(K.let(1), CODES.NUMBERS_ONLY + G(born)); await click(K.back, CODES.NOTHING + G(born));
  for (const d of [1, 8, 8, 2]) await click(K.dig(d));
  await click(K.dig(9), CODES.TOO_BIG + G(born)); await click(K.back); await click(K.dig(2));
  await click(K.op('authors', 'add'), 0);
  await click(K.op('authors', 'add'), CODES.DUPLICATE + G(nm));
  await click(K.op('books', 'save'), CODES.NO_PICK + TB('books')); await click(K.op('books', 'remove'), CODES.NO_PICK + TB('books'));
  await click(K.op('books', 'add'), CODES.REQUIRED + G(title));
  await typeText('books', 'title', 'ORLANDO');
  await click(K.op('books', 'add'), CODES.REQUIRED + G(au));
  await typeNum('books', 'author', 9); await click(K.op('books', 'add'), CODES.NO_TARGET + G(au));
  await click(K.back); await click(K.dig(4)); await typeNum('books', 'year', 1928); await typeNum('books', 'copies', 4);
  await click(K.op('books', 'add'), 0);
  await click(K.foc('books', 'title')); for (const c of encode('XXXXXXX')) await click(K.let(c));
  await click(K.let(1), CODES.TOO_LONG + G(title));
  await click(K.pick('authors', 1)); await click(K.op('authors', 'remove'), CODES.IN_USE + G(au));
  await click(K.pick('authors', 8), CODES.EMPTY_ROW);
  // fill the authors table, then one more
  for (const n of ['A', 'B', 'C', 'D']) { await click(K.op('authors', 'new')); await typeText('authors', 'name', n); await click(K.op('authors', 'add'), 0); }
  await click(K.op('authors', 'new')); await typeText('authors', 'name', 'E'); await click(K.op('authors', 'add'), CODES.FULL + TB('authors'));
  // change a book, remove a book, remove an author nothing refers to, save a name another row has
  await click(K.pick('books', 2)); await typeNum('books', 'copies', 7); await click(K.op('books', 'save'), 0);
  await click(K.pick('books', 3)); await click(K.op('books', 'remove'), 0);
  await click(K.pick('authors', 3)); await click(K.op('authors', 'remove'), CODES.IN_USE + G(au));
  await click(K.pick('authors', 5)); await click(K.op('authors', 'remove'), 0);
  await click(K.pick('authors', 6)); await click(K.foc('authors', 'name')); await click(K.back); await click(K.let(3)); await click(K.op('authors', 'save'), CODES.DUPLICATE + G(nm));
  await click(K.back); await click(K.let(4)); await click(K.op('authors', 'save'), CODES.DUPLICATE + G(nm));
  await click(K.back); await click(K.let(26)); await click(K.op('authors', 'save'), 0);
  // a removed book's slot is reused by the next add, with a new serial
  await click(K.op('books', 'new')); await typeText('books', 'title', 'ULYSSES'); await typeNum('books', 'author', 4); await click(K.op('books', 'add'), 0);
  // sort by every field in turn; Find: names starting with A, then books by author 1
  for (const t of ['authors', 'books']) for (let j = 0; j <= T[t].fields.length; j++) await click(K.op(t, 'sort'));
  await click(K.op('authors', 'new')); await typeText('authors', 'name', 'A'); await click(K.op('authors', 'find'));
  await click(K.op('authors', 'sort')); await click(K.op('authors', 'find'));
  await click(K.op('books', 'new')); await typeNum('books', 'author', 1); await click(K.op('books', 'find')); await click(K.op('books', 'sort')); await click(K.op('books', 'sort'));
  await click(K.op('books', 'find'));
}
// ---- random clicks: mostly sensible ones ----
for (let n = 0; n < RANDOM; n++) {
  const t = P.tables[rnd(P.tables.length)], r = rnd(100);
  const used = Array.from({ length: t.S }, (_, j) => j + 1).filter(i => s[N.u(t, i)]);
  let k;
  if (r < 15 && used.length) k = t.kPick + used[rnd(used.length)];
  else if (r < 17) k = t.kPick + 1 + rnd(t.S);
  else if (r < 27) k = t.kFoc + 1 + rnd(t.fields.length);
  else if (r < 40) k = t.kOp + 1 + rnd(6);
  else if (r < 55) k = P.kDig + 1 + rnd(10);
  else if (r < 90) k = P.kLet + 1 + rnd(27);
  else k = P.kBack;
  await click(k);
}
// ---- a take back ----
const before = hist[hist.length - 1];
await st.close(); s = hist.pop();
await compareAll(g, before, 0, 'take back');
// ---- save the page and reopen it ----
const copy = path.join(dir, '.reopen-test.xhtml');
fs.writeFileSync(copy, await g.b.evaluate('new XMLSerializer().serializeToString(document)'));
await g.close();
const g2 = await open(copy);
await compareAll(g2, s, 0, 'reopened'); await compareScreen(g2, s, 'reopened');
await g2.close();
fs.rmSync(copy);
// ---- a hand-edited data sheet: serial numbers used up ----
if (T.authors) {
  const t = T.authors, data = path.join(dir, '.edited-data.css'), pg = path.join(dir, '.edited-test.xhtml');
  fs.writeFileSync(data, fs.readFileSync(path.join(dir, 'data.css'), 'utf8').replace(`--init-${N.ser(t)}: 3;`, `--init-${N.ser(t)}: ${t.maxSerial};`));
  fs.writeFileSync(pg, fs.readFileSync(page, 'utf8').replace('href="data.css"', 'href=".edited-data.css"'));
  const g3 = await open(pg); const st3 = await stepper(g3);
  let s3 = { ...initialState(P), [N.ser(t)]: t.maxSerial };
  for (const k of [K.foc('authors', 'name'), K.let(1)]) { await st3.open(k); s3 = step(P, s3, k)[0]; }
  const [, why] = step(P, s3, K.op('authors', 'add'));
  await st3.open(K.op('authors', 'add'));
  await compareAll(g3, s3, why, 'edited data, add');
  if (why !== CODES.SERIALS + TB('authors')) fail(`edited data: the model gives ${why}`);
  refusals.add(why % 100);
  await g3.close(); fs.rmSync(data); fs.rmSync(pg);
}
const missing = Object.entries(CODES).filter(([, c]) => !refusals.has(c)).map(([n]) => n);
times.sort((a, b) => a - b);
console.log(`${clicks} clicks, ${bad} wrong. Refusals not hit: ${missing.join(', ') || 'none'}. Click time median ${times[times.length >> 1].toFixed(0)} ms, 90% ${times[Math.floor(times.length * .9)].toFixed(0)} ms.`);
process.exit(bad ? 1 : 0);
