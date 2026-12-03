// The database in plain JavaScript, written from what each click should do (not from the
// stylesheet's expressions), for the tests to compare the page against. State is the same flat
// map of fields the page keeps. step() returns [the state after the click, why it was refused
// (0 if it wasn't)]; a refused click changes nothing.
import { N, CODES as C, OPS } from '../db.mjs';

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, j) => a + j);

export function step(P, s0, k) {
  const s = { ...s0 };
  const get = n => s[n], set = (n, x) => { s[n] = x; };
  const refuse = why => [s0, why];
  const field = g => P.fields.find(f => f.g === g);
  const rowVal = (f, i) => N.cols(f, i).map(get);
  const draftVal = f => N.dcols(f).map(get);
  const filled = f => f.type === 'text' ? get(N.dn(f)) > 0 : get(N.dcols(f)[0]) > 0;
  const same = (a, b) => a.every((x, j) => x === b[j]);
  const rowWithId = (t, id) => range(1, t.S).find(i => get(N.u(t, i)) && get(N.id(t, i)) === id);
  const log = (op, t, id) => {
    set('nch', Math.min(999, get('nch') + 1));
    for (let j = P.LOG; j > 1; j--) for (const f of ['lgo', 'lgt', 'lgi']) set(f + j, get(f + (j - 1)));
    set('lgo1', op); set('lgt1', t.T); set('lgi1', id);
  };

  for (const t of P.tables) {
    const tb = P.G + t.T, pick = get(N.pick(t));
    // a row picked: copied into the draft
    if (k > t.kPick && k <= t.kPick + t.S) {
      const i = k - t.kPick;
      if (!get(N.u(t, i))) return refuse(C.EMPTY_ROW);
      for (const f of t.fields) {
        N.dcols(f).forEach((d, c) => set(d, get(N.cols(f, i)[c])));
        if (f.type === 'text') set(N.dn(f), rowVal(f, i).filter(x => x).length);
      }
      set(N.pick(t), i);
      return [s, 0];
    }
    if (k > t.kFoc && k <= t.kFoc + t.fields.length) { set('foc', t.fields[k - t.kFoc - 1].g); return [s, 0]; }
    const op = OPS[k - t.kOp - 1];
    if (!(k > t.kOp && k <= t.kOp + OPS.length)) continue;
    const checks = (saving) => {
      for (const f of t.fields) if (f.required && !filled(f)) return C.REQUIRED + 100 * f.g;
      if (!saving && !range(1, t.S).some(i => !get(N.u(t, i)))) return C.FULL + 100 * tb;
      if (!saving && get(N.ser(t)) >= t.maxSerial) return C.SERIALS + 100 * tb;
      for (const f of t.fields) if (f.ref) {
        const x = get(N.dcols(f)[0]);
        if (x > 0 && !rowWithId(f.target, x)) return C.NO_TARGET + 100 * f.g;
      }
      for (const f of t.fields) if (f.unique && filled(f)) {
        if (range(1, t.S).some(i => get(N.u(t, i)) && !(saving && i === pick) && same(rowVal(f, i), draftVal(f)))) return C.DUPLICATE + 100 * f.g;
      }
      return 0;
    };
    const write = i => { for (const f of t.fields) N.cols(f, i).forEach((r, c) => set(r, get(N.dcols(f)[c]))); };
    if (op === 'add') {
      const why = checks(false); if (why) return refuse(why);
      const i = range(1, t.S).find(i => !get(N.u(t, i))), id = get(N.ser(t)) + 1;
      set(N.u(t, i), 1); set(N.id(t, i), id); set(N.ser(t), id); write(i);
      log(1, t, id);
    } else if (op === 'save') {
      if (!pick) return refuse(C.NO_PICK + 100 * tb);
      const why = checks(true); if (why) return refuse(why);
      write(pick); log(2, t, get(N.id(t, pick)));
    } else if (op === 'remove') {
      if (!pick) return refuse(C.NO_PICK + 100 * tb);
      const id = get(N.id(t, pick));
      for (const f of t.refBy) if (range(1, f.t.S).some(i => get(N.u(f.t, i)) && get(N.cols(f, i)[0]) === id)) return refuse(C.IN_USE + 100 * f.g);
      set(N.u(t, pick), 0); set(N.id(t, pick), 0);
      for (const f of t.fields) for (const r of N.cols(f, pick)) set(r, 0);
      set(N.pick(t), 0); log(3, t, id);
    } else if (op === 'new') {
      for (const f of t.fields) { for (const d of N.dcols(f)) set(d, 0); if (f.type === 'text') set(N.dn(f), 0); }
      set(N.pick(t), 0);
    } else if (op === 'sort') set(N.sk(t), (get(N.sk(t)) + 1) % (t.fields.length + 1));
    else if (op === 'find') set(N.find(t), 1 - get(N.find(t)));
    return [s, 0];
  }

  // the keyboard
  const g = get('foc'), f = g ? field(g) : null;
  if (k > P.kDig && k <= P.kDig + 10) {
    if (!f) return refuse(C.NO_FIELD);
    if (f.type === 'text') return refuse(C.LETTERS_ONLY + 100 * g);
    const d = N.dcols(f)[0], nv = get(d) * 10 + (k - P.kDig - 1);
    if (nv > f.max) return refuse(C.TOO_BIG + 100 * g);
    set(d, nv); return [s, 0];
  }
  if (k > P.kLet && k <= P.kLet + 27) {
    if (!f) return refuse(C.NO_FIELD);
    if (f.type !== 'text') return refuse(C.NUMBERS_ONLY + 100 * g);
    const n = get(N.dn(f));
    if (n >= f.length) return refuse(C.TOO_LONG + 100 * g);
    set(N.dcols(f)[n], k - P.kLet); set(N.dn(f), n + 1); return [s, 0];
  }
  if (k === P.kBack) {
    if (!f) return refuse(C.NO_FIELD);
    if (f.type === 'text') {
      const n = get(N.dn(f)); if (!n) return refuse(C.NOTHING + 100 * g);
      set(N.dcols(f)[n - 1], 0); set(N.dn(f), n - 1);
    } else {
      const d = N.dcols(f)[0]; if (!get(d)) return refuse(C.NOTHING + 100 * g);
      set(d, Math.floor(get(d) / 10));
    }
    return [s, 0];
  }
  throw new Error(`no action ${k}`);
}

// What the screen should show for a table: the slots of the rows shown, top to bottom (Find,
// then the sort; ties in slot order), and the totals.
export function shown(P, s, t) {
  const draftMiss = i => t.fields.some(f => N.dcols(f).some((d, c) => s[d] && s[N.cols(f, i)[c]] !== s[d]));
  const key = i => {
    const sk = s[N.sk(t)]; if (!sk) return i;
    const f = t.fields[sk - 1], rc = N.cols(f, i);
    return f.type === 'text' ? rc.slice(0, 4).reduce((a, r, c) => a + s[r] * 28 ** (3 - c), 0) : s[rc[0]];
  };
  return range(1, t.S).filter(i => s[N.u(t, i)] && !(s[N.find(t)] && draftMiss(i))).sort((a, b) => key(a) - key(b) || a - b);
}
