#!/usr/bin/env node
// Cascade engine generator, shared by every example.
//
// Usage: node engine/build.mjs <game>/games/<name>     (from the repo root)
//    or: node ../engine/build.mjs games/<name>     (from the game's folder)
//
// A game folder's root is two levels up from its game.mjs (override with `root` in the
// manifest); the page is written there and links this folder's engine.css and page.css (the shared
// page kit, before the game's own sheets) by relative path.
//
// This script only saves typing. It writes out:
//   - the game's data sheet, transcribed from the designer's source (game.mjs data()),
//   - the engine plumbing for the game's declared state fields (state.css):
//     registrations, the two alternating banks, commit, packing into channel words,
//     unpacking, action decoding and grid probe expressions,
//   - the page: the designer's template with N prepared turns per stretch and the view chain,
//   - the page's channel sheet (<page>.channel.css): one anchor name per stretch and packer box,
//     so each stretch reads the one before it and the view reads the newest rendered packer.
// It never evaluates game rules: no moves, distances, visibility or legality are computed here.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

// A channel word is a box size. Chrome multiplies sizes by display scale x page zoom, so large
// words come back wrong when the page is zoomed (a limit of 2 to the 24th changed the chess board
// at 90% zoom). Words below 2 to the 21st were exact in every test, up to a 2x display at 500%.
// A word is never held whole in a registered property, which would keep 6 significant digits: the
// packer writes it straight into the box's width or height, and the reader takes it back in two
// parts (thousands and the rest), each a registered integer, joined only inside the unpacking calc().
export const WORD_CAP = 2_097_152;
// A field is held in registered integers and computed with calc(), which keeps 6 significant
// digits of a result (a word joined back into one property arrives as 16777200), so a field still
// has at most 1,000,000 values; several share a word.
export const FIELD_CAP = 1_000_000;
// The same 6 digits limit the values themselves, not only how many there are.
export const VALUE_MAX = 999_999;
// Chrome's HTML parser stops nesting at 513 levels and moves deeper elements up, which breaks
// the turns. XHTML pages have no such limit.
export const DEPTH_MAX = 513;

export const ENGINE_FIELDS = [
  { name: 'live', max: 1, doc: 'every earlier turn was accepted' },
  // under 1,000,000: a game may pass it through a function argument, which keeps 6 digits
  { name: 'turn', max: 999_999, doc: 'accepted actions so far' },
];

const range = f => f.max - (f.min ?? 0) + 1;

// Greedy mixed-radix packing: biggest ranges first, first word with room.
// Fields marked view: false go into words of their own after the others, so the
// view's container chain can stop before them (the view never reads them).
function packGroup(fields) {
  const words = [];
  const order = [...fields].sort((a, b) => range(b) - range(a));
  for (const f of order) {
    if (range(f) > FIELD_CAP) throw new Error(`field ${f.name} has more than ${FIELD_CAP} values; split it`);
    let w = words.find(w => w.cap * range(f) <= WORD_CAP);
    if (!w) { w = { cap: 1, parts: [] }; words.push(w); }
    w.parts.push({ f, mult: w.cap });
    w.cap *= range(f);
  }
  if (words.length % 2) words.push({ cap: 1, parts: [] });
  return words;
}
export function packLayout(fields) {
  const seen = packGroup(fields.filter(f => f.view !== false));
  return Object.assign([...seen, ...packGroup(fields.filter(f => f.view === false))], { view: seen.length });
}

const reg = (name, inherits, init = 0) =>
  `@property ${name} { syntax: '<integer>'; inherits: ${inherits}; initial-value: ${init}; }`;

// Equality of two integer expressions as 0/1.
const eq = (a, b) => `(1 - min(1, abs(${a} - ${b})))`;

function probeExpr(grid, x, y) {
  const { width: W, height: H, base: B, order, outside } = grid;
  const rows = [];
  for (let r = 0; r < H; r++) rows.push(`var(${grid.row(r)}) * ${eq(y, r)}`);
  const inb = `clamp(0, ${x} + 1, 1) * clamp(0, ${W} - ${x}, 1) * clamp(0, ${y} + 1, 1) * clamp(0, ${H} - ${y}, 1)`;
  const xc = `clamp(0, ${x}, ${W - 1})`;   // off the grid, pow() could overflow and spoil the whole sum
  const place = order === 'msd' ? `pow(${B}, ${W - 1} - ${xc})` : `pow(${B}, ${xc})`;
  const digit = `mod(round(down, (${rows.join(' + ')}) / ${place}), ${B})`;
  return `calc(${inb} * ${digit} + (1 - ${inb}) * ${outside})`;
}

export function stateCss(game) {
  const fields = [...ENGINE_FIELDS, ...game.fields];
  const words = packLayout(fields);
  // view: false in the manifest: the page has no view chain; the head turn draws the game itself
  const C = words.length / 2, CV = game.view === false ? 0 : words.view / 2;
  const A = game.actions;
  const out = [];
  const add = s => out.push(s);

  add(`/* GENERATED by engine/build.mjs from ${game.dir}/game.mjs. Engine plumbing only: no game facts.`);
  add(`   ${fields.length} state fields packed into ${words.length} channel words (${C} containers per stretch, ${CV ? CV + ' for the view' : 'no view chain: the head turn draws the game'}). */`);
  add('');
  add('/* ---- registrations ---- */');
  for (const f of fields) {
    add(reg(`--${f.name}`, true) + ' ' + reg(`--a-${f.name}`, true) + ' ' + reg(`--b-${f.name}`, true) + ' ' + reg(`--${f.name}-new`, false));
  }
  for (let k = 1; k <= A; k++) add(reg(`--sel${k}`, false));
  words.forEach((_, i) => add(reg(`--wh${i}`, true) + ' ' + reg(`--wl${i}`, true)));
  for (const p of game.probes || []) for (const s of p.slots) {
    add(reg(`--${s}-x`, false) + ' ' + reg(`--${s}-y`, false) + ' ' + reg(`--${s}`, !!p.inherit));
  }

  add('');
  add('/* ---- engine field starting values ---- */');
  add(`:root { --init-live: 1; --init-turn: 0; }`);
  // a game may add plumbing of its own here (e.g. packing a drawn grid into its field words)
  if (game.extraState) { add(''); add(game.extraState().trimEnd()); }

  add('');
  add('/* ---- action decoding: which prepared input of this turn is open ---- */');
  for (let k = 1; k <= A; k++) add(`.t:has(> .r > details:nth-of-type(${k})[open]) { --sel${k}: 1; }`);
  const sels = Array.from({ length: A }, (_, i) => `var(--sel${i + 1})`);
  add(`.t { --nsel: calc(${sels.join(' + ')}); --act: calc(${sels.map((s, i) => `${i + 1} * ${s}`).join(' + ')}); }`);

  add('');
  add('/* ---- rules default: a field the rules do not touch keeps its value ---- */');
  add(`.r { ${game.fields.map(f => `--${f.name}-new: var(--${f.name});`).join(' ')} }`);

  add('');
  add('/* ---- alternating banks: .ab reads bank a and writes bank b, .ba the reverse.');
  add('   Both happen on the rules element (.r): .t stays cheap to re-check. ---- */');
  for (const [cls, rd, wr] of [['ab', 'a', 'b'], ['ba', 'b', 'a']]) {
    const decl = [], commit = [];
    for (const f of fields) decl.push(`--${f.name}: var(--${rd}-${f.name});`);
    commit.push(`--${wr}-live: var(--ok);`);
    commit.push(`--${wr}-turn: calc(var(--turn) + var(--ok));`);
    for (const f of game.fields) {
      commit.push(`--${wr}-${f.name}: clamp(${f.min ?? 0}, calc(var(--${f.name}) + var(--ok) * (var(--${f.name}-new) - var(--${f.name}))), ${f.max});`);
    }
    add(`.t.${cls} > .r {\n  ${[...decl, ...commit].join('\n  ')}\n}`);
  }

  add('');
  add('/* ---- packing: the head turn writes its state into channel words, each straight into a');
  add('   box size (a registered integer would keep only 6 significant digits of it) ---- */');
  const packExpr = w => {
    // clamped, so an out-of-range (e.g. hand-edited) value cannot spill into its neighbours
    const terms = w.parts.map(p => `(clamp(${p.f.min ?? 0}, var(--${p.f.name}), ${p.f.max}) - ${p.f.min ?? 0}) * ${p.mult}`);
    return `calc((${terms.length ? terms.join(' + ') : '0'}) * 1px)`;
  };
  add(`.genesis > .o { ${fields.map(f => `--${f.name}: var(--init-${f.name});`).join(' ')} }`);
  for (let j = 1; j <= C; j++) {
    add(`.o > .c${j} { width: ${packExpr(words[2 * j - 2])}; height: ${packExpr(words[2 * j - 1])}; }`);
  }

  add('');
  add('/* ---- channel containers: sized by the previous stretch\'s head packer (names: <page>.channel.css).');
  add('   A size container\'s own container units read its parent container, so each level reads the');
  add('   words of the level above: .q<j+1> those of container j, .u (.vu) those of the last. ---- */');
  const read = i => `--wh${i}: round(down, round(100cqw / 1px) / 1000); --wl${i}: mod(round(100cqw / 1px), 1000); `
    + `--wh${i + 1}: round(down, round(100cqh / 1px) / 1000); --wl${i + 1}: mod(round(100cqh / 1px), 1000);`;
  for (let j = 1; j < C; j++) add(`.q${j + 1} { ${read(2 * j - 2)} }`);
  add(`.u { ${read(2 * C - 2)} }`);
  if (CV) add(`.vu { ${read(2 * CV - 2)} }`);

  add('');
  add('/* ---- unpacking ---- */');
  const unpack = (prefix, upto = words.length) => {
    const d = [];
    words.slice(0, upto).forEach((w, i) => w.parts.forEach(p => {
      d.push(`--${prefix}${p.f.name}: calc(mod(round(down, (var(--wh${i}) * 1000 + var(--wl${i})) / ${p.mult}), ${range(p.f)}) + ${p.f.min ?? 0});`);
    }));
    return d.join('\n  ');
  };
  add(`.u {\n  ${unpack('a-')}\n}`);
  if (CV) add(`.vu {\n  ${unpack('', words.view)}\n}`);

  if (game.probes?.length) {
    add('');
    add('/* ---- grid probes: set --<slot>-x / --<slot>-y, read --<slot> ---- */');
    for (const p of game.probes) {
      const grid = game.grids[p.grid];
      const decl = p.slots.map(s => `--${s}: ${probeExpr(grid, `var(--${s}-x)`, `var(--${s}-y)`)};`);
      add(`${p.ctx} {\n  ${decl.join('\n  ')}\n}`);
    }
  }
  add('');
  add('/* ---- barrier: .pin resets every state field, so what sits below it only restyles');
  add('   when values handed down under other names change ---- */');
  add(`.pin { ${[...fields.map(f => `--${f.name}: 0;`), ...words.map((_, i) => `--wh${i}: 0; --wl${i}: 0;`)].join(' ')} }`);

  if (game.lanes?.length) {
    add('');
    add('/* ---- grid lanes: the n-th element of a context carries row n of a grid as the property named in `as` ---- */');
    const H = Math.max(...game.lanes.map(l => game.grids[l.grid].height));
    for (let r = 0; r < H; r++) {
      const byCtx = new Map();
      for (const l of game.lanes) {
        const g = game.grids[l.grid];
        if (r >= g.height) continue;
        byCtx.set(l.ctx, [...(byCtx.get(l.ctx) || []), `${l.as}: var(${g.row(r)});`]);
      }
      for (const [ctx, decl] of byCtx) add(`:is(${ctx}):nth-child(${r + 1}) { ${decl.join(' ')} }`);
    }
  }
  return { css: out.join('\n') + '\n', words, C, CV };
}

// One nesting level per container (two words): the parser's nesting cap (513) is what limits a
// stretch's state, and until 2026-10-24 each container had a reader element under it (two levels).
function chainOpen(first, C, inner) {
  let s = `<section class="${first}">`;
  for (let j = 2; j <= C; j++) s += `<div class="q q${j}">`;
  return s + `<div class="${inner}">`;
}
const chainClose = C => '</div>' + '</div>'.repeat(C - 1) + '</section>';

// Anchor names for one page's history: packer box j of stretch s is --c<s>-<j> (genesis is
// stretch 0). Stretch s sizes its containers from stretch s-1. The view takes the newest
// stretch whose packer is rendered: dormant stretches and non-head packers have no box,
// so their anchor-size() falls through to the one before. Names are unique because
// browsers disagree on which of several same-named anchors wins.
export function channelCss(game, C, CV = C, record = []) {
  const N = game.history.stretches;
  const box = (sel, n, j) => `${sel} { width: anchor-size(${n(j)} width, 0px); height: anchor-size(${n(j)} height, 0px); }`;
  const level = (sel, j) => j === 1 ? sel : `${sel} .q${j}`;
  const L = [`/* GENERATED by engine/build.mjs for ${game.id}: ${N} stretches x ${C} channel boxes. Plumbing only. */`];
  for (let j = 1; j <= C; j++) L.push(`.genesis > .o > .c${j} { anchor-name: --c0-${j}; }`);
  for (let s = 1; s <= N; s++) {
    const st = `.history > .st:nth-child(${s + 1})`;   // .genesis is the first child
    for (let j = 1; j <= C; j++) L.push(`${st} .o > .c${j} { anchor-name: --c${s}-${j}; }`);
    for (let j = 1; j <= C; j++) L.push(box(level(st, j), () => `--c${s - 1}-${j}`, j));
  }
  for (let j = 1; j <= CV; j++) {
    let w = '0px', h = '0px';
    for (let s = 0; s <= N; s++) { w = `anchor-size(--c${s}-${j} width, ${w})`; h = `anchor-size(--c${s}-${j} height, ${h})`; }
    L.push(`${level('.view', j)} { width: ${w}; height: ${h}; }`);
  }
  return L.join('\n') + '\n' + (game.record?.length ? recordCss(game, record) : '');
}

// ---- the record (manifest `record`: [{ name, max }]) ----
// State that is not banked on every turn: each turn writes its own slot once, from the value its
// rules compute as --<name> on its rules element, and later turns read it. Within a stretch the
// later turns are the writer's descendants and read --<name>-l<t> (the stretch's turn t, from 0)
// by inheritance. A stretch's tail packer publishes that stretch's own slots, and nothing else,
// in record boxes of its own (only the tail has them), the same words in every stretch. Each
// stretch reads every earlier stretch's tail boxes directly (a stretch has boxes only for the
// stretches before it, so nothing reads a slot not yet written), through one container chain under .u (.m1 > .m2 > ... > .mu, sized by the tails' boxes in turn), and
// unpacks them as --<name>-g<g> (turn g + 1 of the page). A slot nobody has written reads -1:
// words store value + 1. Every stretch reads the whole record written before it, played or not: a
// rule that took the chain away from stretches already played (a :has() looking into the next
// stretch) cost more on each click than the boxes it saved, and its cost grew with the stretches
// played. The last stretch's slots are not handed
// on, so the channel carries (stretches - 1) x stretch slots. All of it depends on the page's stretch length and count, so
// it is written into the page's channel sheet, like the anchor names; state.css does not change.
export function recordLayout(game) {
  const { stretch: S, stretches: N } = game.history;
  const local = [];   // the words of one tail: its stretch's slots
  let w = null;
  for (let t = 0; t < S; t++) for (const f of game.record || []) {
    // a value that does not fit in the rest of a word is split: its low part fills that word and
    // the rest goes in the next (part = floor(value / div) mod size). Every container is a nesting
    // level, so wasted room in words would make pages too deep for the HTML parser.
    let left = f.max + 2, div = 1;
    if (left > FIELD_CAP) throw new Error(`record field ${f.name} has more than ${FIELD_CAP} values`);
    while (left > 1) {
      const room = w ? Math.floor(WORD_CAP / w.cap) : 0;
      if (room < Math.min(left, 16)) { w = { cap: 1, parts: [] }; local.push(w); continue; }
      const size = Math.min(left, room);
      w.parts.push({ f, t, mult: w.cap, div, size, last: size === left });
      w.cap *= size; div *= size; left = Math.ceil(left / size);
    }
  }
  // the chain's words: stretch s's tail words in turn (s from 0), box b (from 1), width or height
  const words = [];
  if (local.length) for (let s = 0; s < N - 1; s++) local.forEach((lw, l) =>
    words.push({ s, box: (l >> 1) + 1, axis: l % 2 ? 'height' : 'width', parts: lw.parts.map(p => ({ ...p, g: s * S + p.t })) }));
  if (words.length % 2) words.push({ s: N - 1, box: 0, parts: [] });
  return Object.assign(words, { local });
}

function recordCss(game, words) {
  const { stretch: S, stretches: N } = game.history;
  const R = words.length / 2, rec = game.record, local = words.local, K = Math.ceil(local.length / 2);
  const L = [`/* ---- the record: ${rec.map(f => f.name).join(', ')}, one slot per turn, written once; each tail publishes its stretch's ${S} slots in ${local.length} words (${K} boxes); the stretch being played reads ${(N - 1) * S} slots in ${words.length} words (${R} containers) ---- */`];
  for (const f of rec) {
    for (let t = 0; t < S; t++) L.push(reg(`--${f.name}-l${t}`, true, -1));
    for (let g = 0; g < (N - 1) * S; g++) L.push(reg(`--${f.name}-g${g}`, true, -1));
  }
  words.forEach((_, i) => L.push(reg(`--mh${i}`, true) + ' ' + reg(`--ml${i}`, true)));
  L.push('/* each turn writes its own slot (turn t of a stretch is t levels below the first) */');
  for (let t = 0; t < S; t++) L.push(`.t.first > .r${' > .t > .r'.repeat(t)} { ${rec.map(f => `--${f.name}-l${t}: clamp(-1, var(--${f.name}), ${f.max});`).join(' ')} }`);
  L.push('/* the tail packer: this stretch\'s slots, the same words in every stretch */');
  const part = p => {
    const x = `(clamp(-1, var(--${p.f.name}-l${p.t}), ${p.f.max}) + 1)`;
    const shifted = p.div === 1 ? x : `round(down, ${x} / ${p.div})`;
    return p.last ? shifted : `mod(${shifted}, ${p.size})`;
  };
  const word = lw => `calc((0${lw ? lw.parts.map(p => ` + ${part(p)} * ${p.mult}`).join('') : ''}) * 1px)`;
  for (let b = 1; b <= K; b++) L.push(`.o > .w${b} { width: ${word(local[2 * b - 2])}; height: ${word(local[2 * b - 1])}; }`);
  L.push('/* anchors: stretch s\'s tail record boxes are --w<s>-<b> */');
  for (let s = 1; s < N; s++) for (let b = 1; b <= K; b++) L.push(`.history > .st:nth-child(${s + 1}) .o > .w${b} { anchor-name: --w${s}-${b}; }`);
  L.push('/* the chain: container j takes words 2j - 2 and 2j - 1, each one side of an earlier tail\'s box */');
  const side = w => w.box ? `anchor-size(--w${w.s + 1}-${w.box} ${w.axis}, 0px)` : '0px';
  for (let j = 1; j <= R; j++) L.push(`.m${j} { width: ${side(words[2 * j - 2])}; height: ${side(words[2 * j - 1])}; }`);
  L.push('/* reading: each level reads the words of the container above it */');
  const read = i => `--mh${i}: round(down, round(100cqw / 1px) / 1000); --ml${i}: mod(round(100cqw / 1px), 1000); `
    + `--mh${i + 1}: round(down, round(100cqh / 1px) / 1000); --ml${i + 1}: mod(round(100cqh / 1px), 1000);`;
  const lvl = j => j < R ? `.m${j + 1}` : '.mu';
  for (let j = 1; j <= R; j++) L.push(`${lvl(j)} { ${read(2 * j - 2)} }`);
  const zero = i => `--mh${i}: 0; --ml${i}: 0; --mh${i + 1}: 0; --ml${i + 1}: 0;`;
  L.push('/* a stretch has no box for a container whose first word is its own stretch\'s or a later one\'s (nothing is written there yet), and reads 0 from it */');
  for (let j = 1; j <= R; j++) {
    const sel = `.history > .st:nth-child(-n + ${words[2 * j - 2].s + 2})`;   // stretches 0..s (.genesis is the first child)
    L.push(`${sel} .m${j} { display: contents; } ${sel} ${lvl(j)} { ${zero(2 * j - 2)} }`);
  }
  // seen: this turn's record values all equal those of an earlier slot, or of the start (an
  // optional inherited --<name>-start a game sheet may set; -1 by fallback). A slot nobody has
  // written reads -1 and matches nothing; the turn's own slot and later ones are not compared.
  const eq = slot => `(1 - min(1, ${rec.map(f => `abs(var(--${f.name}) - ${slot(f)})`).join(' + ')}))`;
  if (game.recordCount) {
    // the count (manifest recordCount: { name, from: [<property>, ...] }): every earlier slot
    // (and the start) equal to this turn's values adds 1, plus base^(i + 1) when the slot's page
    // turn (the start 0, turn g + 1 of the page for -g<g>) is at least var(--<from[i]>); so three
    // digits for two froms. base is 8 unless the manifest sets recordCount.base. Each digit holds up
    // to base - 1: a game whose count can go higher must set a bigger base. --rec-turn is this turn's own page turn, from --rec-base (the
    // first turn of its stretch, less one), set per stretch.
    const { name, from = [], base = 8 } = game.recordCount;
    const wt = T => `(1${from.map((f, i) => ` + ${base ** (i + 1)} * clamp(0, ${T} - var(--${f}) + 1, 1)`).join('')})`;
    L.push(`/* the count: equal earlier slots, weighted by whether each is at or after ${from.map(f => '--' + f).join(', ')} */`);
    L.push(`@property --${name} { syntax: '<integer>'; inherits: false; initial-value: 0; }\n@property --${name}-g { syntax: '<integer>'; inherits: false; initial-value: 0; }`);
    L.push(`@property --rec-base { syntax: '<integer>'; inherits: true; initial-value: 0; }\n@property --rec-turn { syntax: '<integer>'; inherits: false; initial-value: 0; }`);
    for (let s = 1; s <= N; s++) L.push(`.history > .st:nth-child(${s + 1}) { --rec-base: ${(s - 1) * S}; }`);
    L.push(`.r { --${name}-g: calc(${[eq(f => `var(--${f.name}-start, -1)`) + ' * ' + wt('0'), ...Array.from({ length: (N - 1) * S }, (_, g) => eq(f => `var(--${f.name}-g${g})`) + ' * ' + wt(String(g + 1)))].join(' + ')}); }`);
    for (let t = 0; t < S; t++) L.push(`.t.first > .r${' > .t > .r'.repeat(t)} { --rec-turn: calc(var(--rec-base) + ${t + 1}); --${name}: calc(var(--${name}-g)${Array.from({ length: t }, (_, u) => ' + ' + eq(f => `var(--${f.name}-l${u})`) + ' * ' + wt(`(var(--rec-base) + ${u + 1})`)).join('')}); }`);
  } else {
  L.push('/* seen: this turn\'s record values are those of the start or of an earlier turn (1), or not (0) */');
  L.push(`@property --rec-seen { syntax: '<integer>'; inherits: false; initial-value: 0; }\n@property --rec-seen-g { syntax: '<integer>'; inherits: false; initial-value: 0; }`);
  L.push(`.r { --rec-seen-g: min(1, ${[eq(f => `var(--${f.name}-start, -1)`), ...Array.from({ length: (N - 1) * S }, (_, g) => eq(f => `var(--${f.name}-g${g})`))].join(' + ')}); }`);
  for (let t = 0; t < S; t++) L.push(`.t.first > .r${' > .t > .r'.repeat(t)} { --rec-seen: min(1, var(--rec-seen-g)${Array.from({ length: t }, (_, u) => ' + ' + eq(f => `var(--${f.name}-l${u})`)).join('')}); }`);
  }
  // probes (manifest recordProbes: { when: '<container condition>', names: [P, ...] }, with or
  // without recordCount, which replaces --rec-seen but not these): the same
  // question for values a game sheet works out on the turn's .r without playing them (Go's computer:
  // the board after a point it might choose), --<field>-P for each record field: --rec-seen-P is 1
  // when they equal the start's or an earlier slot's. Declared only inside @container <when>.
  const pr = game.recordProbes;
  if (pr) {
    const eqP = (P, slot) => `(1 - min(1, ${rec.map(f => `abs(var(--${f.name}-${P}) - ${slot(f)})`).join(' + ')}))`;
    L.push(`/* probes: values a game sheet works out without playing them (${pr.names.join(', ')}) seen at the start or an earlier turn */`);
    L.push(pr.names.map(P => `@property --rec-seen-${P} { syntax: '<integer>'; inherits: false; initial-value: 0; }\n@property --rec-seen-${P}-g { syntax: '<integer>'; inherits: false; initial-value: 0; }`).join('\n'));
    L.push(`@container ${pr.when} {`);
    L.push(`.r {\n${pr.names.map(P => `  --rec-seen-${P}-g: min(1, ${[eqP(P, f => `var(--${f.name}-start, -1)`), ...Array.from({ length: (N - 1) * S }, (_, g) => eqP(P, f => `var(--${f.name}-g${g})`))].join(' + ')});`).join('\n')}\n}`);
    for (let t = 0; t < S; t++) L.push(`.t.first > .r${' > .t > .r'.repeat(t)} {${pr.names.map(P => ` --rec-seen-${P}: min(1, var(--rec-seen-${P}-g)${Array.from({ length: t }, (_, u) => ' + ' + eqP(P, f => `var(--${f.name}-l${u})`)).join('')});`).join('')} }`);
    L.push('}');
  }
  const slots = new Map();   // a slot's value is the sum of its parts
  words.forEach((w, i) => w.parts.forEach(p => {
    const name = `--${p.f.name}-g${p.g}`;
    const digit = `mod(round(down, (var(--mh${i}) * 1000 + var(--ml${i})) / ${p.mult}), ${p.size})`;
    slots.set(name, [...(slots.get(name) || []), p.div === 1 ? digit : `${digit} * ${p.div}`]);
  }));
  if (slots.size) L.push(`.mu {\n  ${[...slots].map(([name, ds]) => `${name}: calc(${ds.join(' + ')} - 1);`).join('\n  ')}\n}`);
  return L.join('\n') + '\n';
}

export function historyHtml(game, C, R = 0, K = 0) {
  const { stretch: S, stretches: N } = game.history;
  const A = game.actions;
  // Each packer box carries its number as a class: the channel sheet's anchor-name rules then
  // sit in Chrome's rule bucket for that class instead of all in the one bucket
  // for `i`, which every rendered box was matched against on each click.
  const packer = `<div class="o">${Array.from({ length: C }, (_, j) => `<i class="c${j + 1}"></i>`).join('')}</div>`;
  const parts = [`<div class="history">`, `<div class="genesis">${packer}</div>`];
  let n = 0;
  // the record's boxes are in each tail's packer only, and its container chain is under .u
  const tailRecord = Array.from({ length: K }, (_, j) => `<i class="w${j + 1}"></i>`).join('');
  const recordChain = R ? Array.from({ length: R }, (_, j) => `<div class="q m m${j + 1}">`).join('') + '<div class="mu">' : '';
  for (let s = 0; s < N; s++) {
    let h = chainOpen('st', C, 'u') + recordChain;
    for (let t = 0; t < S; t++) {
      n++;
      const cls = ['t', t % 2 ? 'ba' : 'ab'];
      if (t === 0) cls.push('first');
      if (t === S - 1) cls.push('last');
      h += `\n<div class="${cls.join(' ')}"><div class="r">` + `<details name="a${n}"><summary></summary></details>`.repeat(A) + packer;
    }
    const edge = s === N - 1 ? '<i class="edge"></i>' : '';   // the end of the prepared history
    h += `\n<div class="t ${S % 2 ? 'ba' : 'ab'} tail"><div class="r">${packer.replace('</div>', tailRecord + '</div>')}${edge}</div></div>` + '</div></div>'.repeat(S) + '</div>'.repeat(R ? R + 1 : 0) + chainClose(C);
    parts.push(h);
  }
  parts.push('</div>');
  return parts.join('\n');
}

// <!-- @repeat N -->...<!-- @/repeat -->, innermost first so repeats can nest.
function expandRepeats(html) {
  const re = /<!-- @repeat (\d+) -->((?:(?!<!-- @repeat)[\s\S])*?)<!-- @\/repeat -->/g;
  while (html.includes('<!-- @repeat ')) {
    const next = html.replace(re, (_, n, body) => body.trim().repeat(+n));
    if (next === html) throw new Error('template: a <!-- @repeat N --> has no <!-- @/repeat -->, or its N is not a whole number');
    html = next;
  }
  if (html.includes('<!-- @/repeat -->')) throw new Error('template: a <!-- @/repeat --> has no <!-- @repeat N -->');
  return html;
}

// ---- checks: a mistake in the manifest or template stops the build before any file is written ----
const whole = n => Number.isInteger(n);
const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export function checkGame(game) {
  const errors = [];
  const need = (ok, msg) => { if (!ok) errors.push(msg); };
  const named = (n, what) => need(typeof n === 'string' && NAME.test(n), `${what}: ${JSON.stringify(n)} is not a usable name (letters, digits, _ and -, not starting with a digit)`);
  const list = (v, what) => { const ok = v === undefined || Array.isArray(v); need(ok, `${what} must be a list`); return ok ? v || [] : []; };

  need(typeof game.id === 'string' && game.id, 'id is missing');
  need(typeof game.out === 'string' && /\.x?html$/.test(game.out), 'out must be a file name ending in .html or .xhtml');
  need(typeof game.template === 'string', 'template is missing');
  need(typeof game.data === 'function', 'data() is missing');
  need(whole(game.actions) && game.actions > 0, 'actions must be a whole number, 1 or more');
  for (const k of ['stretch', 'stretches']) need(whole(game.history?.[k]) && game.history[k] > 0, `history.${k} must be a whole number, 1 or more`);

  const styles = Array.isArray(game.styles) ? game.styles : [];
  need(styles.includes('data.css') && styles.includes('state.css'), 'styles must list data.css and state.css');
  need(styles.slice(0, Math.max(0, styles.indexOf('state.css'))).every(s => s === 'data.css'), 'styles: only data.css may come before state.css, or its defaults replace your rules');

  need(Array.isArray(game.fields) && game.fields.length, 'fields must list at least one field');
  for (const f of Array.isArray(game.fields) ? game.fields : []) {
    named(f?.name, 'field');
    const min = f?.min ?? 0, max = f?.max;
    if (!whole(min) || !whole(max)) { errors.push(`field ${f?.name}: min and max must be whole numbers`); continue; }
    need(max >= min, `field ${f.name}: max is below min`);
    need(Math.abs(min) <= VALUE_MAX && Math.abs(max) <= VALUE_MAX, `field ${f.name}: values must stay between -${VALUE_MAX} and ${VALUE_MAX}`);
    need(max - min + 1 <= FIELD_CAP, `field ${f.name} has more than ${FIELD_CAP} values; split it`);
  }

  const record = list(game.record, 'record');
  for (const f of record) {
    named(f?.name, 'record field');
    need(whole(f?.max) && f.max >= 0 && f.max + 2 <= FIELD_CAP, `record field ${f?.name}: max must be a whole number from 0 to ${FIELD_CAP - 2}`);
  }
  if (game.recordCount) {
    const { name, from = [], base = 8 } = game.recordCount;
    need(record.length, 'recordCount needs a record');
    named(name, 'recordCount');
    need(Array.isArray(from), 'recordCount.from must be a list');
    need(whole(base) && base > 1 && base ** ((from.length || 0) + 1) - 1 <= VALUE_MAX, `recordCount.base must be a whole number above 1, and base^(number of froms + 1) - 1 at most ${VALUE_MAX}`);
  }
  if (game.recordProbes) {
    need(record.length, 'recordProbes needs a record');
    need(typeof game.recordProbes.when === 'string' && Array.isArray(game.recordProbes.names), 'recordProbes needs when and names');
    for (const n of list(game.recordProbes.names, 'recordProbes.names')) named(n, 'record probe');
  }

  const grids = game.grids || {};
  for (const [name, g] of Object.entries(grids)) {
    need(whole(g.width) && g.width > 0 && whole(g.height) && g.height > 0 && whole(g.base) && g.base > 1 && typeof g.row === 'function',
      `grid ${name} needs whole-number width, height and base (above 1), and row()`);
  }
  for (const p of list(game.probes, 'probes')) {
    need(grids[p.grid], `probe: there is no grid called ${p.grid}`);
    need(typeof p.ctx === 'string' && Array.isArray(p.slots), 'probe needs ctx and slots');
    for (const s of list(p.slots, 'probe slots')) named(s, 'probe slot');
    if (grids[p.grid]) {
      need(whole(grids[p.grid].outside), `grid ${p.grid} needs a whole-number outside value (it has a probe)`);
      need(['lsb', 'msd'].includes(grids[p.grid].order), `grid ${p.grid}: order must be lsb or msd (it has a probe)`);
    }
  }
  for (const l of list(game.lanes, 'lanes')) {
    need(grids[l.grid], `lane: there is no grid called ${l.grid}`);
    need(typeof l.ctx === 'string', 'lane needs ctx');
    need(typeof l.as === 'string' && l.as.startsWith('--') && NAME.test(l.as.slice(2)), `lane: as must be a property name with its dashes, like '--row', not ${JSON.stringify(l.as)}`);
  }
  if (errors.length) throw new Error(`${game.id || 'game'}: the manifest has mistakes:\n  - ${errors.join('\n  - ')}`);
}

// Every name the engine uses must have one meaning. Registered names are compared as generated
// (so a field called q-new beside q, or wh0, or turn, is caught); the rest by list.
function checkNames(game, sheets, engineSheets) {
  const seen = new Set(), twice = new Set();
  for (const css of [...engineSheets, ...sheets]) for (const [, n] of css.matchAll(/@property\s+(--[\w-]+)/g)) seen.has(n) ? twice.add(n) : seen.add(n);
  if (twice.size) throw new Error(`${game.id}: these names are used twice, or the engine already uses them: ${[...twice].join(', ')}`);
  const engineUses = new Set(engineSheets.flatMap(css => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1])));
  const mine = [...game.fields, ...(game.record || [])].map(f => f.name);
  const taken = mine.filter(n => n.startsWith('init-') || engineUses.has('--' + n));
  if (taken.length) throw new Error(`${game.id}: the engine already uses these names, so fields can't: ${[...new Set(taken)].join(', ')}`);
}

function checkTemplate(game, tpl) {
  const count = s => tpl.split(s).length - 1;
  for (const m of ['<!-- @head -->', '<!-- @history -->']) if (count(m) !== 1) throw new Error(`${game.id}: the template must have ${m} exactly once`);
  const open = count('<!-- @view -->'), close = count('<!-- @/view -->'), want = game.view === false ? 0 : 1;
  if (open !== want || close !== want || (want && tpl.indexOf('<!-- @view -->') > tpl.indexOf('<!-- @/view -->')))
    throw new Error(`${game.id}: the template must have ${want ? 'one <!-- @view --> ... <!-- @/view --> block' : 'no view block, since the manifest says view: false'}`);
}

// How many elements are open at once at the page's deepest point.
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
export function nesting(html) {
  let depth = 0, most = 0;
  for (const [, close, name, self] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-zA-Z][\w-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/g)) {
    if (VOID.has(name.toLowerCase())) { if (!close) most = Math.max(most, depth + 1); continue; }
    if (close) depth--; else { most = Math.max(most, ++depth); if (self) depth--; }
  }
  return most;
}

// opts: { stretch, stretches, out, pageOnly } override the manifest (used for test builds).
export async function build(gameDir, opts = {}) {
  const dir = path.resolve(gameDir);
  const game = (await import(pathToFileURL(path.join(dir, 'game.mjs')).href)).default;
  const root = path.resolve(dir, game.root || '../..');
  game.dir = path.relative(root, dir).split(path.sep).join('/');   // same output from any working directory
  game.history = { ...game.history };
  if (opts.stretch) game.history.stretch = +opts.stretch;
  if (opts.stretches) game.history.stretches = +opts.stretches;

  checkGame(game);

  const outFile = path.resolve(root, opts.out || game.out);
  const channelFile = outFile.replace(/\.x?html$/, '') + '.channel.css';
  // a page written as .xhtml is opened by Chrome's XML parser, which keeps far deeper nesting than
  // the HTML parser's 513 levels; the template must then be well-formed XML, and the head's tags
  // are closed
  const xml = outFile.endsWith('.xhtml'), end = xml ? '/>' : '>';

  // everything is worked out and checked first, then written
  const { css, words, C, CV } = stateCss(game);
  const record = recordLayout(game);
  const channel = channelCss(game, C, CV, record);
  const engineFiles = ['engine.css', 'page.css'].map(f => path.join(import.meta.dirname, f));
  checkNames(game, [css, channel], engineFiles.map(f => fs.readFileSync(f, 'utf8')));
  const source = fs.readFileSync(path.join(dir, game.template), 'utf8');
  checkTemplate(game, source);
  const body = expandRepeats(source)
    .replace('<!-- @history -->', () => historyHtml(game, C, record.length / 2, Math.ceil(record.local.length / 2)))
    .replace(/<!-- @view -->([\s\S]*?)<!-- @\/view -->/, (_, v) => chainOpen('view', CV, 'vu') + v + chainClose(CV));
  const depth = nesting(body);
  if (!xml && depth > DEPTH_MAX) throw new Error(`${game.id}: the page would be ${depth} levels deep, and Chrome's HTML parser stops at ${DEPTH_MAX}. Use fewer turns in a stretch (and more stretches), fewer fields or a smaller record, or an .xhtml page.`);
  const stateFile = path.join(dir, 'state.css');
  if (opts.pageOnly && (!fs.existsSync(stateFile) || fs.readFileSync(stateFile, 'utf8') !== css))
    throw new Error(`${game.id}: state.css doesn't match game.mjs, so --page-only would mix old and new files. Build without it.`);
  const dataSheet = opts.pageOnly ? null : game.data();

  if (!opts.pageOnly) {
    fs.writeFileSync(path.join(dir, 'data.css'), dataSheet);
    fs.writeFileSync(stateFile, css);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(channelFile, channel);
  const files = [...engineFiles, ...game.styles.map(f => path.join(dir, f)), channelFile];
  const sheets = files.map(f => path.relative(path.dirname(outFile), f).split(path.sep).join('/'));
  const hash = crypto.createHash('sha256');
  for (const f of files) hash.update(fs.readFileSync(f));
  hash.update(source);
  const buildId = `${game.id}-${hash.digest('hex').slice(0, 12)}`;

  const head = [
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'"${end}`,
    `<meta name="cascade-build" content="${buildId}"${end}`,
    `<link rel="icon" href="data:,"${end}`,
    ...sheets.map(f => `<link rel="stylesheet" href="${f}"${end}`),
  ].join('\n');
  const tpl = body.replace('<!-- @head -->', () => head);
  fs.writeFileSync(outFile, tpl);
  const turns = game.history.stretch * game.history.stretches;
  const rec = record.length ? `, record ${record.local.length} words a tail, ${record.length} words / ${record.length / 2} containers read` : '';
  console.log(`${game.id}: ${words.length} words / ${C} containers (${CV ? CV + ' for the view' : 'no view chain'})${rec}, ${turns} prepared turns, ${(tpl.length / 1024).toFixed(0)} KB -> ${path.relative(process.cwd(), outFile)} [${buildId}]`);
  return { game, words, C, R: record.length / 2, buildId };
}

// real paths, so it also runs when its folder is reached through a symlink
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(import.meta.filename) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2), dirs = [], opts = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--page-only') opts.pageOnly = true;
    else if (args[i].startsWith('--')) opts[args[i].slice(2)] = args[++i];
    else dirs.push(args[i]);
  }
  if (!dirs.length) { console.error('usage: node engine/build.mjs <path to>/games/<name> [--stretch N] [--stretches M] [--out file] [--page-only]'); process.exit(1); }
  for (const d of dirs) await build(d, opts);
}
