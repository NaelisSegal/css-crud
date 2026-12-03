// CSS database: turns a schema (tables and their fields) into a page the engine can run.
//
// A schema lists tables. Each table has a fixed number of rows (slots), and fields:
//   { name, label, type: 'text', length }        letters and spaces, up to `length` of them
//   { name, label, max }                          a whole number from 0 to max (0 means empty)
//   { name, label, ref: '<table>' }               the serial number of a row in another table
// and, on any field: required: true (can't be empty), unique: true (no two rows the same),
// total: true (numbers: the table's footer adds it up).
//
// This file only writes text. It writes the rules (rules.css), the screen (view.css), the
// page template (page.xhtml) and the starting data (data.css, through the engine). Every add,
// change, removal and refusal is worked out by the stylesheet while the page is used.

export const LETTERS = 27;            // 1..26 are A..Z, 27 is a space, 0 is no letter
export const OPS = ['add', 'save', 'remove', 'new', 'sort', 'find'];
const OPK = { add: 'a', save: 's', remove: 'r', new: 'n', sort: 'o', find: 'f' };   // short names in the rules
export const CODES = {
  EMPTY_ROW: 1, TOO_BIG: 2, TOO_LONG: 3, REQUIRED: 4, FULL: 5, SERIALS: 6, NO_TARGET: 7,
  IN_USE: 8, DUPLICATE: 9, NO_PICK: 10, NOTHING: 11, NO_FIELD: 12, NUMBERS_ONLY: 13, LETTERS_ONLY: 14,
};

const NAME = /^[a-z][a-z0-9]*$/;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cssStr = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const cap = s => s[0].toUpperCase() + s.slice(1);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, j) => a + j);

// ---- the plan: everything worked out from the schema once ----
export function plan(schema) {
  const errors = [];
  const need = (ok, msg) => { if (!ok) errors.push(msg); };
  need(Array.isArray(schema.tables) && schema.tables.length, 'tables must list at least one table');
  const tables = (schema.tables || []).map((t, ti) => ({ ...t, T: ti + 1, S: t.rows, maxSerial: t.maxSerial ?? 999, label: t.label ?? cap(t.name) }));
  const byName = {};
  for (const t of tables) {
    need(typeof t.name === 'string' && NAME.test(t.name), `table ${JSON.stringify(t.name)}: names are lower-case letters and digits`);
    need(!byName[t.name], `table ${t.name} is listed twice`);
    need(Number.isInteger(t.S) && t.S >= 1 && t.S <= 64, `table ${t.name}: rows must be a whole number from 1 to 64`);
    need(Number.isInteger(t.maxSerial) && t.maxSerial >= t.S && t.maxSerial <= 99999, `table ${t.name}: maxSerial must be from the row count to 99999`);
    byName[t.name] = t;
  }
  let g = 0;
  for (const t of tables) {
    need(Array.isArray(t.fields) && t.fields.length, `table ${t.name}: fields must list at least one field`);
    const seen = new Set();
    t.fields = (t.fields || []).map((f, fi) => {
      need(typeof f.name === 'string' && NAME.test(f.name), `${t.name}: field ${JSON.stringify(f.name)}: names are lower-case letters and digits`);
      need(!seen.has(f.name), `${t.name}.${f.name} is listed twice`); seen.add(f.name);
      const out = { ...f, F: fi + 1, g: ++g, t, label: f.label ?? cap(f.name), type: f.type === 'text' ? 'text' : 'number' };
      if (out.type === 'text') {
        out.length = f.length ?? 8;
        need(Number.isInteger(out.length) && out.length >= 1 && out.length <= 24, `${t.name}.${f.name}: length must be from 1 to 24`);
        need(!f.ref && !f.total, `${t.name}.${f.name}: a text field can't have ref or total`);
      } else if (f.ref) {
        need(byName[f.ref], `${t.name}.${f.name}: there is no table called ${f.ref}`);
        out.max = byName[f.ref]?.maxSerial ?? 1;
      } else {
        out.max = f.max ?? 9999;
        need(Number.isInteger(out.max) && out.max >= 1 && out.max <= 99999, `${t.name}.${f.name}: max must be from 1 to 99999`);
      }
      return out;
    });
  }
  if (errors.length) throw new Error(`the schema has mistakes:\n  - ${errors.join('\n  - ')}`);
  const fields = tables.flatMap(t => t.fields);
  for (const f of fields) if (f.ref) { f.target = byName[f.ref]; f.show = f.target.fields.find(x => x.type === 'text'); }
  for (const t of tables) t.refBy = fields.filter(f => f.target === t);
  // actions: per table its row picks, a key per field, then add, save, remove, new, sort, find;
  // then the keyboard: digits 0..9, letters A..Z and space, and delete
  let k = 0;
  for (const t of tables) { t.kPick = k; k += t.S; t.kFoc = k; k += t.fields.length; t.kOp = k; k += OPS.length; }
  const kDig = k; k += 10;
  const kLet = k; k += LETTERS;
  const kBack = ++k;
  const P = { ...schema, tables, byName, fields, G: g, kDig, kLet, kBack, A: k, LOG: schema.log ?? 8,
    MAXSER: Math.max(...tables.map(t => t.maxSerial)) };
  P.op = (t, name) => t.kOp + OPS.indexOf(name) + 1;
  // table-level refusals name the table as field number G + T
  P.status = (code, n = 0) => code + 100 * n;
  P.STATUS_MAX = 100 * (g + tables.length) + 99;
  return P;
}

// ---- state field names ----
export const N = {
  u: (t, i) => `t${t.T}-u-${i}`,
  id: (t, i) => `t${t.T}-id-${i}`,
  // a row's columns for a field: one for a number, one per letter for text
  cols: (f, i) => f.type === 'text' ? range(1, f.length).map(c => `t${f.t.T}-f${f.F}c${c}-${i}`) : [`t${f.t.T}-f${f.F}-${i}`],
  dcols: f => f.type === 'text' ? range(1, f.length).map(c => `t${f.t.T}-d${f.F}c${c}`) : [`t${f.t.T}-d${f.F}`],
  dn: f => `t${f.t.T}-d${f.F}n`,          // how many letters the draft's text field has
  ser: t => `t${t.T}-ser`, pick: t => `t${t.T}-pick`, sk: t => `t${t.T}-sk`, find: t => `t${t.T}-find`,
};

export function stateFields(P) {
  const F = [];
  for (const t of P.tables) {
    for (const i of range(1, t.S)) {
      F.push({ name: N.u(t, i), max: 1 }, { name: N.id(t, i), max: t.maxSerial });
      for (const f of t.fields) for (const c of N.cols(f, i)) F.push({ name: c, max: f.type === 'text' ? LETTERS : f.max });
    }
    for (const f of t.fields) {
      for (const c of N.dcols(f)) F.push({ name: c, max: f.type === 'text' ? LETTERS : f.max });
      if (f.type === 'text') F.push({ name: N.dn(f), max: f.length });
    }
    F.push({ name: N.ser(t), max: t.maxSerial }, { name: N.pick(t), max: t.S }, { name: N.sk(t), max: t.fields.length }, { name: N.find(t), max: 1 });
  }
  F.push({ name: 'foc', max: P.G }, { name: 'status', max: P.STATUS_MAX }, { name: 'nch', max: 999 });
  for (const j of range(1, P.LOG)) F.push({ name: `lgo${j}`, max: 3 }, { name: `lgt${j}`, max: P.tables.length }, { name: `lgi${j}`, max: P.MAXSER });
  return F;
}

// text <-> letter codes
export const encode = s => [...String(s).toUpperCase()].map(ch => ch === ' ' ? 27 : ch.charCodeAt(0) - 64);
export const decode = cs => cs.map(c => c === 27 ? ' ' : c ? String.fromCharCode(64 + c) : '').join('');

// the starting state as a flat map of every field (also what the tests' model starts from)
export function initialState(P) {
  const s = Object.fromEntries(stateFields(P).map(f => [f.name, 0]));
  for (const t of P.tables) {
    const rows = P.start?.[t.name] || [];
    if (rows.length > t.S) throw new Error(`start: ${t.name} has more rows than slots`);
    rows.forEach((r, j) => {
      const i = j + 1;
      s[N.u(t, i)] = 1; s[N.id(t, i)] = i;
      for (const f of t.fields) {
        const v = r[f.name];
        if (f.type === 'text') {
          const cs = encode(v ?? '');
          if (cs.length > f.length || cs.some(c => c < 1 || c > 27)) throw new Error(`start: ${t.name} row ${i} ${f.name}: only letters and spaces, up to ${f.length}`);
          N.cols(f, i).forEach((n, c) => s[n] = cs[c] || 0);
        } else {
          if (!Number.isInteger(v ?? 0) || (v ?? 0) < 0 || (v ?? 0) > f.max) throw new Error(`start: ${t.name} row ${i} ${f.name}: a whole number from 0 to ${f.max}`);
          s[N.cols(f, i)[0]] = v ?? 0;
        }
      }
    });
    s[N.ser(t)] = rows.length;
  }
  return s;
}

export function dataCss(P, s = initialState(P)) {
  const L = ['/* GENERATED by database/build.mjs from the schema: the starting data, transcribed.',
    '   Safe to hand-edit: every value is read while the page is used. A row is u (1 used, 0 free),',
    '   id (its serial number) and its fields; a text field has one value per letter (1 to 26 are A',
    '   to Z, 27 a space, 0 none). t<n>-ser is the last serial number given out in table n. */', ':root {'];
  for (const t of P.tables) {
    L.push(`  /* ${t.label} */`);
    for (const i of range(1, t.S)) L.push('  ' + [N.u(t, i), N.id(t, i), ...t.fields.flatMap(f => N.cols(f, i))].map(n => `--init-${n}: ${s[n]};`).join(' '));
  }
  const rest = stateFields(P).map(f => f.name).filter(n => !/-(u|id|f\d+(c\d+)?)-\d+$/.test(n));
  L.push('  /* the drafts, picks, sort and find, the field being typed into, the change log */');
  for (let j = 0; j < rest.length; j += 8) L.push('  ' + rest.slice(j, j + 8).map(n => `--init-${n}: ${s[n]};`).join(' '));
  L.push('}');
  return L.join('\n') + '\n';
}

// ---- small expression helpers (every value is a registered integer) ----
const v = n => `var(--${n})`;
const eq = (a, b) => `(1 - min(1, abs(${a} - ${b})))`;
const sum = terms => terms.length ? `calc(${terms.join(' + ')})` : '0';
// a bare ( ... ) is not a value on its own
const ex = e => e.startsWith('(') ? `calc${e}` : e;
const reg = (n, inherits = false) => `@property --${n} { syntax: '<integer>'; inherits: ${inherits}; initial-value: 0; }`;

// is row i of table t shown by Find (query by example: every field typed into the draft must
// match; text matches when the row's text starts with the draft's)
function visExpr(t, i) {
  const miss = [];
  for (const f of t.fields) {
    const rc = N.cols(f, i), dc = N.dcols(f);
    rc.forEach((r, c) => miss.push(`min(1, ${v(dc[c])}) * min(1, abs(${v(r)} - ${v(dc[c])}))`));
  }
  return `calc(${v(N.u(t, i))} * (1 - ${v(N.find(t))} * min(1, ${miss.join(' + ')})))`;
}
// the row's place in the sort: its slot, or the sorted field (text by its first four letters)
function keyExpr(t, i) {
  const br = t.fields.map(f => {
    const rc = N.cols(f, i);
    const k = f.type === 'text' ? `calc(${rc.slice(0, 4).map((r, c) => `${v(r)} * ${28 ** (3 - c)}`).join(' + ')})` : v(rc[0]);
    return `style(--${N.sk(t)}: ${f.F}): ${k};`;
  });
  return `if(${br.join(' ')} else: ${i})`;
}

// ---- the rules ----
export function rulesCss(P) {
  const regs = [], D = [];
  const put = (n, expr, inherits = false) => { regs.push(reg(n, inherits)); D.push(`  --${n}: ${ex(expr)};`); };
  const out = (n, expr) => D.push(`  --${n}-new: ${ex(expr)};`);
  const C = CODES;
  const head = `/* =====================================================================
   ${P.title}: the rules. GENERATED by database/build.mjs from the schema;
   no database facts are worked out by the generator, only written out.
   Runs on every turn's rules element (.r) with the database before the
   click as state fields and the click as --k. Writes the database after
   it as --<field>-new, and --legal. One click is one transaction: a
   refused click (--legal 0) changes nothing (engine.css).
   Refusals (--why, and --status on the screen) are a code + 100 x the
   field (1..${P.G}) or table (${P.G} + its number) they are about:
${Object.entries(C).map(([k, n]) => `     ${String(n).padStart(2)} ${k.toLowerCase().replace(/_/g, ' ')}`).join('\n')}
   ===================================================================== */`;

  // the click
  put('isdig', `calc(clamp(0, var(--k) - ${P.kDig}, 1) * clamp(0, ${P.kDig + 11} - var(--k), 1))`);
  put('dg', `calc(var(--k) - ${P.kDig + 1})`);
  put('islet', `calc(clamp(0, var(--k) - ${P.kLet}, 1) * clamp(0, ${P.kLet + LETTERS + 1} - var(--k), 1))`);
  put('lc', `calc(var(--k) - ${P.kLet})`);
  put('isbk', eq('var(--k)', P.kBack));
  // the field being typed into
  const nums = P.fields.filter(f => f.type === 'number'), texts = P.fields.filter(f => f.type === 'text');
  const at = f => eq('var(--foc)', f.g);
  put('fnum', sum(nums.map(at)));
  put('fval', sum(nums.map(f => `${at(f)} * ${v(N.dcols(f)[0])}`)));
  put('fmax', sum(nums.map(f => `${at(f)} * ${f.max}`)));
  put('flen', sum(texts.map(f => `${at(f)} * ${v(N.dn(f))}`)));
  put('fcap', sum(texts.map(f => `${at(f)} * ${f.length}`)));
  put('nv', 'calc(var(--fval) * 10 + var(--dg))');
  put('big', 'clamp(0, var(--nv) - var(--fmax), 1)');
  put('fill', 'clamp(0, var(--flen) - var(--fcap) + 1, 1)');

  const whys = [];
  for (const t of P.tables) {
    const T = `t${t.T}`, S = t.S, rows = range(1, S);
    const op = name => `${T}-o${OPK[name]}`;
    for (const name of OPS) put(op(name), eq('var(--k)', P.op(t, name)));
    put(`${T}-kp`, `calc((var(--k) - ${t.kPick}) * clamp(0, var(--k) - ${t.kPick}, 1) * clamp(0, ${t.kPick + S + 1} - var(--k), 1))`);
    put(`${T}-ukp`, sum(rows.map(i => `${eq(`var(--${T}-kp)`, i)} * ${v(N.u(t, i))}`)));
    put(`${T}-ff`, `min(${rows.map(i => `calc(${i} + 1000 * ${v(N.u(t, i))})`).join(', ')})`);
    put(`${T}-idp`, sum(rows.map(i => `${eq(v(N.pick(t)), i)} * ${v(N.id(t, i))}`)));
    // write: the add's slot or the picked slot on a save; clear: those and the picked slot on a remove
    for (const i of rows) {
      put(`${T}-w-${i}`, `calc(var(--${op('add')}) * ${eq(`var(--${T}-ff)`, i)} + var(--${op('save')}) * ${eq(v(N.pick(t)), i)})`);
      put(`${T}-x-${i}`, `calc(var(--${T}-w-${i}) + var(--${op('remove')}) * ${eq(v(N.pick(t)), i)})`);
    }
    // required fields
    const req = t.fields.filter(f => f.required).map(f => `style(--${f.type === 'text' ? N.dn(f) : N.dcols(f)[0]}: 0): ${C.REQUIRED + 100 * f.g};`);
    put(`${T}-req`, req.length ? `if(${req.join(' ')} else: 0)` : '0');
    // references: a number typed into a ref field must be the serial of a row of its table
    const refs = [];
    for (const f of t.fields.filter(f => f.ref)) {
      const d = v(N.dcols(f)[0]), u = f.target;
      put(`${T}-rx${f.F}`, sum(range(1, u.S).map(j => `${v(N.u(u, j))} * ${eq(v(N.id(u, j)), d)}`)));
      refs.push(`style(--${N.dcols(f)[0]} > 0) and style(--${T}-rx${f.F}: 0): ${C.NO_TARGET + 100 * f.g};`);
    }
    put(`${T}-ref`, refs.length ? `if(${refs.join(' ')} else: 0)` : '0');
    // unique fields: no other row has the same value (an empty value is never a duplicate)
    const uniq = [];
    for (const f of t.fields.filter(f => f.unique)) {
      const dc = N.dcols(f), filled = f.type === 'text' ? v(N.dn(f)) : v(dc[0]);
      const same = i => `(1 - min(1, ${N.cols(f, i).map((r, c) => `abs(${v(r)} - ${v(dc[c])})`).join(' + ')}))`;
      put(`${T}-dup${f.F}`, `calc(min(1, ${filled}) * (${rows.map(i => `${v(N.u(t, i))} * (1 - var(--${op('save')}) * ${eq(v(N.pick(t)), i)}) * ${same(i)}`).join(' + ')}))`);
      uniq.push(`style(--${T}-dup${f.F} > 0): ${C.DUPLICATE + 100 * f.g};`);
    }
    put(`${T}-uniq`, uniq.length ? `if(${uniq.join(' ')} else: 0)` : '0');
    // restrict on remove: no row anywhere may still refer to the picked row
    const rs = [];
    for (const f of t.refBy) {
      const o = f.t;
      put(`${T}-rs${f.g}`, sum(range(1, o.S).map(i => `${v(N.u(o, i))} * ${eq(v(N.cols(f, i)[0]), `var(--${T}-idp)`)}`)));
      rs.push(`style(--${T}-rs${f.g} > 0): ${C.IN_USE + 100 * f.g};`);
    }
    put(`${T}-restr`, rs.length ? `if(${rs.join(' ')} else: 0)` : '0');
    // Find and sort, for the row buttons (inherited, so the head's buttons can read them)
    for (const i of rows) { put(`${T}-vis-${i}`, visExpr(t, i), true); put(`${T}-key-${i}`, keyExpr(t, i), true); }

    const tb = 100 * (P.G + t.T);
    whys.push(`style(--${T}-kp > 0): calc(${C.EMPTY_ROW} * (1 - var(--${T}-ukp)));`);
    whys.push(`style(--${op('add')}: 1): if(style(--${T}-req > 0): var(--${T}-req); style(--${T}-ff > ${S}): ${C.FULL + tb}; style(--${N.ser(t)} >= ${t.maxSerial}): ${C.SERIALS + tb}; style(--${T}-ref > 0): var(--${T}-ref); else: var(--${T}-uniq));`);
    whys.push(`style(--${op('save')}: 1): if(style(--${N.pick(t)}: 0): ${C.NO_PICK + tb}; style(--${T}-req > 0): var(--${T}-req); style(--${T}-ref > 0): var(--${T}-ref); else: var(--${T}-uniq));`);
    whys.push(`style(--${op('remove')}: 1): if(style(--${N.pick(t)}: 0): ${C.NO_PICK + tb}; else: var(--${T}-restr));`);

    // the new state: rows
    for (const i of rows) {
      const w = `var(--${T}-w-${i})`, x = `var(--${T}-x-${i})`;
      out(N.u(t, i), `calc(${v(N.u(t, i))} + var(--${op('add')}) * ${eq(`var(--${T}-ff)`, i)} - var(--${op('remove')}) * ${eq(v(N.pick(t)), i)})`);
      // the serial stays on a save; an add only writes an empty slot
      out(N.id(t, i), `calc(${v(N.id(t, i))} * (1 - var(--${op('remove')}) * ${eq(v(N.pick(t)), i)}) + (${v(N.ser(t))} + 1) * var(--${op('add')}) * ${eq(`var(--${T}-ff)`, i)})`);
      for (const f of t.fields) {
        const dc = N.dcols(f);
        N.cols(f, i).forEach((r, c) => out(r, `calc(${v(r)} * (1 - ${x}) + ${v(dc[c])} * ${w})`));
      }
    }
    // the draft: picking a row copies it in, New empties it, the keys type into the chosen field
    const load = n => sum(rows.map(i => `${eq(`var(--${T}-kp)`, i)} * ${v(n(i))}`));
    for (const f of t.fields) {
      const dc = N.dcols(f), foc = `style(--foc: ${f.g})`;
      if (f.type === 'number') {
        out(dc[0], `if(style(--${T}-kp > 0): ${load(i => N.cols(f, i)[0])}; style(--${op('new')}: 1): 0; ${foc} and style(--isdig: 1): var(--nv); ${foc} and style(--isbk: 1): round(down, ${v(dc[0])} / 10); else: ${v(dc[0])})`);
      } else {
        dc.forEach((d, c) => out(d, `if(style(--${T}-kp > 0): ${load(i => N.cols(f, i)[c])}; style(--${op('new')}: 1): 0; ${foc} and style(--islet: 1) and style(--${N.dn(f)}: ${c}): var(--lc); ${foc} and style(--isbk: 1) and style(--${N.dn(f)}: ${c + 1}): 0; else: ${v(d)})`));
        const len = sum(rows.map(i => `${eq(`var(--${T}-kp)`, i)} * (${N.cols(f, i).map(r => `min(1, ${v(r)})`).join(' + ')})`));
        out(N.dn(f), `if(style(--${T}-kp > 0): ${len}; style(--${op('new')}: 1): 0; ${foc} and style(--islet: 1): calc(${v(N.dn(f))} + 1); ${foc} and style(--isbk: 1): calc(${v(N.dn(f))} - 1); else: ${v(N.dn(f))})`);
      }
    }
    out(N.pick(t), `if(style(--${T}-kp > 0): var(--${T}-kp); style(--${op('new')}: 1): 0; style(--${op('remove')}: 1): 0; else: ${v(N.pick(t))})`);
    out(N.ser(t), `calc(${v(N.ser(t))} + var(--${op('add')}))`);
    out(N.sk(t), `calc(${v(N.sk(t))} + var(--${op('sort')}) * (mod(${v(N.sk(t))} + 1, ${t.fields.length + 1}) - ${v(N.sk(t))}))`);
    out(N.find(t), `calc(${v(N.find(t))} + var(--${op('find')}) * (1 - 2 * ${v(N.find(t))}))`);
  }
  // the keyboard
  whys.push(`style(--isdig: 1): if(style(--foc: 0): ${C.NO_FIELD}; style(--fnum: 0): calc(${C.LETTERS_ONLY} + 100 * var(--foc)); style(--big: 1): calc(${C.TOO_BIG} + 100 * var(--foc)); else: 0);`);
  whys.push(`style(--islet: 1): if(style(--foc: 0): ${C.NO_FIELD}; style(--fnum: 1): calc(${C.NUMBERS_ONLY} + 100 * var(--foc)); style(--fill: 1): calc(${C.TOO_LONG} + 100 * var(--foc)); else: 0);`);
  whys.push(`style(--isbk: 1): if(style(--foc: 0): ${C.NO_FIELD}; style(--fnum: 1) and style(--fval: 0): calc(${C.NOTHING} + 100 * var(--foc)); style(--fnum: 0) and style(--flen: 0): calc(${C.NOTHING} + 100 * var(--foc)); else: 0);`);
  put('why', `if(\n    ${whys.join('\n    ')}\n    else: 0)`);
  D.push('  --legal: calc(1 - min(1, var(--why)));', '  --over: 0;');
  out('foc', `if(${P.fields.map(f => `style(--k: ${f.t.kFoc + f.F}): ${f.g};`).join(' ')} else: var(--foc))`);

  // the change log: the count and the last few changes, newest first
  const o = name => P.tables.map(t => `var(--t${t.T}-o${OPK[name]})`).join(' + ');
  put('cg', `calc(${o('add')} + ${o('save')} + ${o('remove')})`);
  put('lop', sum(P.tables.map(t => `var(--t${t.T}-oa) + 2 * var(--t${t.T}-os) + 3 * var(--t${t.T}-or)`)));
  put('ltb', sum(P.tables.map(t => `${t.T} * (var(--t${t.T}-oa) + var(--t${t.T}-os) + var(--t${t.T}-or))`)));
  put('lid', sum(P.tables.map(t => `var(--t${t.T}-oa) * (${v(N.ser(t))} + 1) + (var(--t${t.T}-os) + var(--t${t.T}-or)) * var(--t${t.T}-idp)`)));
  out('nch', 'min(999, calc(var(--nch) + var(--cg)))');
  for (const j of range(1, P.LOG)) for (const [f, nw] of [['lgo', 'lop'], ['lgt', 'ltb'], ['lgi', 'lid']]) {
    out(`${f}${j}`, `if(style(--cg: 1): ${j === 1 ? `var(--${nw})` : `var(--${f}${j - 1})`}; else: var(--${f}${j}))`);
  }
  // what the head says: why the open input was refused (only the head's packer is rendered)
  regs.push(reg('gstat', true));
  D.push('  --gstat: calc((1 - min(1, abs(var(--nsel) - 1))) * var(--why));');
  return [head, ...regs, '', '.r {', ...D, '}', '.r > .o { --status: var(--gstat); }', ''].join('\n');
}

// ---- the page ----
export function pageXhtml(P) {
  const T = P.tables;
  const tableSlots = T.map(t => `      <h2 class="tbl-h">${esc(t.label)}</h2>
      <div class="slot form-slot form-t${t.T}"></div>
      <div class="slot tbl-slot tbl-t${t.T}"></div>`).join('\n');
  const views = T.map(t => `<div class="v-tbl v-t${t.T}"><p class="v-head"><i>#</i>${t.fields.map(f => `<i>${esc(f.label)}</i>`).join('')}</p><!-- @repeat ${t.S} --><p class="v-row"><i class="c-id"></i>${t.fields.map(f => `<i class="c-f${f.F}"></i>`).join('')}</p><!-- @/repeat --><p class="v-foot"></p></div>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en">
<head>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(P.title)}</title>
<!-- @head -->
</head>
<body>
<div class="app">
  <header class="masthead">
    <h1>${esc(P.title.toUpperCase())}</h1>
    <p class="subtitle">${esc(P.subtitle ?? 'a database kept by the stylesheet: every add, change, removal and refusal is worked out in CSS')}</p>
  </header>
  <p class="unsupported">This doesn't work in this browser, because it uses new CSS. Please open it in a recent version of Chrome.</p>
  <main class="columns">
    <section class="play" aria-label="Tables">
      <div class="slot msg-slot"></div>
${tableSlots}
    </section>
    <aside class="panel">
      <div class="slot keys-slot"></div>
      <div class="slot rewind-slot"></div>
      <div class="slot log-slot"></div>
      <p class="newgame"><a href="">Start again</a> <span>(reloads the page)</span></p>
      <section class="help">
        <h2>How to use it</h2>
        <ul>
          <li>Each table has a draft row above it. Click a field's button, then type with the keys on the right. Text fields take letters and spaces, the others take digits.</li>
          <li><b>Add</b> puts the draft into the first free row, with the next serial number (#). <b>New</b> empties the draft.</li>
          <li>Click a row to pick it. Its values are copied into the draft. Change them, then <b>Save</b>, or <b>Remove</b> the row.</li>
          <li>A field that refers to another table takes that table's serial number, and shows the row it names. You can't remove a row while another row still refers to it.</li>
          <li><b>Find</b> shows only the rows that match what's in the draft. Text matches when it starts with what you typed. <b>Sort</b> orders the table by each field in turn.</li>
          <li>When a click breaks a rule, nothing changes and the line at the top says why. Click the ringed button to clear it.</li>
          <li>Take back undoes the last click. Saving the page keeps the data.</li>
        </ul>
      </section>
    </aside>
  </main>
</div>
<!-- @history -->
<!-- @view -->
<div class="v-msg" role="status" aria-live="polite"><p class="v-msg1"></p><p class="v-msg2"></p></div>
${views}
<div class="v-log"><p class="v-lh"></p><!-- @repeat ${P.LOG} --><p class="v-l"></p><!-- @/repeat --></div>
<!-- @/view -->
</body>
</html>
`;
}

// ---- the screen ----
const ch = f => f.type === 'text' ? f.length + 2 : f.ref ? (f.show ? f.show.length : 0) + String(f.max).length + 4 : Math.max(String(f.max).length + 2, 6);
const label = f => `${f.t.label}: ${f.label}`;
// letters as a counter style: 0 none, 1..26 A..Z, 27 a space
const textOf = names => names.map(n => `counter(${n}, letters)`).join(' ');

export function viewCss(P) {
  const L = [], regs = new Set();
  const R = n => { regs.add(n); return n; };
  L.push(`@counter-style letters { system: fixed 0; symbols: "" ${range(65, 90).map(c => String.fromCharCode(c)).join(' ')} "\\a0"; }`);
  L.push(':root { --app-width: 76rem; --row: 1.6rem; --key: 2.2rem; }');
  L.push('.play { width: 44rem; } .panel { min-width: 24rem; }');
  L.push('.tbl-h { font-size: 1rem; font-weight: normal; color: var(--accent); margin: 1rem 0 .3rem; letter-spacing: .05em; }');
  L.push('.msg-slot { height: 3.4rem; width: 44rem; }');
  L.push('.keys-slot { anchor-name: --keys; height: calc(4 * var(--key)); width: 24rem; margin-bottom: .6rem; }');
  L.push(`.log-slot { anchor-name: --log; height: calc(${P.LOG + 1} * var(--row)); width: 24rem; margin-bottom: 1rem; }`);
  L.push('.v-tbl, .v-log, .v-msg { position: fixed; top: anchor(top); left: anchor(left); width: anchor-size(width); margin: 0; }');
  L.push('.v-tbl, .v-log { font: .9rem ui-monospace, Menlo, monospace; }');
  L.push('.v-msg { position-anchor: --msg; } .v-msg p { margin: 0; } .v-msg2 { color: var(--warn); }');

  // ---- the message: the last change, and why a click was refused ----
  const opWord = ['', 'Added', 'Changed', 'Removed'];
  const tName = `if(${P.tables.map(t => `style(--lgt1: ${t.T}): ${cssStr(t.label)};`).join(' ')} else: "")`;
  L.push(`.v-msg1 { counter-reset: lgi1 var(--lgi1); }`);
  L.push(`.v-msg1::before { content: if(style(--nch: 0): "Type into a draft row and click Add, or click a row to change it."; else: if(${[1, 2, 3].map(o => `style(--lgo1: ${o}): ${cssStr(opWord[o] + ' ')};`).join(' ')} else: "") ${tName} " row #" counter(lgi1) "."); }`);
  R('mw'); R('mc');
  const C = CODES;
  const byField = (code, say) => `style(--mc: ${code}): if(${P.fields.map(f => `style(--mw: ${f.g}): ${say(f)};`).join(' ')} else: "");`;
  const byTable = (code, say) => `style(--mc: ${code}): if(${P.tables.map(t => `style(--mw: ${P.G + t.T}): ${say(t)};`).join(' ')} else: "");`;
  const msgs = [
    `style(--mc: ${C.EMPTY_ROW}): "That row is empty.";`,
    byField(C.TOO_BIG, f => cssStr(`${label(f)} can be at most ${f.max}.`)),
    byField(C.TOO_LONG, f => cssStr(`${label(f)} can be at most ${f.length} letters.`)),
    byField(C.REQUIRED, f => cssStr(`${label(f)} can't be empty.`)),
    byTable(C.FULL, t => cssStr(`${t.label} is full (${t.S} rows). Remove a row first.`)),
    byTable(C.SERIALS, t => cssStr(`${t.label} has given out all ${t.maxSerial} serial numbers.`)),
    byField(C.NO_TARGET, f => cssStr(`${label(f)}: there is no ${f.target?.label ?? ''} row with that number.`)),
    byField(C.IN_USE, f => cssStr(`That row is still named in ${label(f)}. Change or remove those rows first.`)),
    byField(C.DUPLICATE, f => cssStr(`Another row already has that ${f.label}, and ${label(f)} must be different on every row.`)),
    byTable(C.NO_PICK, t => cssStr(`Click a row of ${t.label} first.`)),
    byField(C.NOTHING, f => cssStr(`${label(f)} is already empty.`)),
    `style(--mc: ${C.NO_FIELD}): "Click a field's button first, then type.";`,
    byField(C.NUMBERS_ONLY, f => cssStr(`${label(f)} takes digits, not letters.`)),
    byField(C.LETTERS_ONLY, f => cssStr(`${label(f)} takes letters, not digits.`)),
  ];
  L.push(`.v-msg2 { --mw: round(down, var(--status) / 100); --mc: calc(var(--status) - 100 * var(--mw)); }`);
  L.push(`.v-msg2::before { content: if(style(--status: 0): ""; else: "Refused: " if(\n  ${msgs.join('\n  ')}\n  else: "")); }`);

  // ---- the tables ----
  for (const t of P.tables) {
    const T = `t${t.T}`, rows = range(1, t.S);
    const cols = ['3.5rem', ...t.fields.map(f => `${ch(f)}ch`)].join(' ');
    L.push(`.tbl-t${t.T} { anchor-name: --tbl-${T}; height: calc(${t.S + 2} * var(--row)); width: 44rem; }`);
    L.push(`.form-t${t.T} { anchor-name: --form-${T}; height: calc(2 * var(--key)); width: 44rem; }`);
    const totals = t.fields.filter(f => f.total);
    L.push(`.v-${T} { position-anchor: --tbl-${T}; display: flex; flex-direction: column; counter-reset: nr 0${totals.map(f => ` tot${f.F} 0`).join('')}; }`);
    L.push(`.v-${T} p { margin: 0; height: var(--row); box-sizing: border-box; display: grid; grid-template-columns: ${cols}; align-items: center; white-space: pre; overflow: hidden; }`);
    L.push(`.v-${T} i { font-style: normal; overflow: hidden; }`);
    L.push(`.v-${T} .v-head { color: var(--dim); order: -1; }`);
    L.push(`.v-${T} .v-row { border-top: 1px solid var(--line); display: if(style(--rv: 0): none; else: grid); color: if(style(--rp: 1): var(--accent); else: var(--ink)); }`);
    L.push(`.v-${T} .c-id { color: var(--dim); } .v-${T} .c-id::before { content: "#" counter(rid); }`);
    for (const f of t.fields) {
      if (f.type === 'text') L.push(`.v-${T} .c-f${f.F}::before { content: ${textOf(range(1, f.length).map(c => `r${f.F}c${c}`))}; }`);
      else if (f.ref) {
        const name = f.show ? textOf(range(1, f.show.length).map(c => `j${f.F}c${c}`)) + ' " "' : '';
        L.push(`.v-${T} .c-f${f.F}::before { content: if(style(--r${f.F}: 0): ""; style(--j${f.F}x: 0): "#" counter(r${f.F}) " (missing)"; else: ${name} "#" counter(r${f.F})); }`);
      } else L.push(`.v-${T} .c-f${f.F}::before { content: if(style(--r${f.F}: 0): ""; else: counter(r${f.F})); }`);
    }
    const sortName = `if(${t.fields.map(f => `style(--${N.sk(t)}: ${f.F}): ${cssStr(f.label)};`).join(' ')} else: "row")`;
    L.push(`.v-${T} .v-foot { order: 999999; color: var(--dim); display: block; border-top: 1px solid var(--line); }`);
    L.push(`.v-${T} .v-foot::before { content: "Shown: " counter(nr) " of ${t.S} rows, sorted by " ${sortName} if(style(--${N.find(t)}: 1): ", Find on"; else: "")${totals.map(f => ` ". ${f.label}: " counter(tot${f.F})`).join('')} "."; }`);
    for (const i of rows) {
      const d = [`--ri: ${i}`, `--rp: ${ex(eq(v(N.pick(t)), i))}`, `--rv: ${visExpr(t, i)}`, `order: ${keyExpr(t, i)}`];
      const cr = [`rid ${v(N.id(t, i))}`], inc = ['nr 1'];
      for (const f of t.fields) {
        const rc = N.cols(f, i);
        if (f.type === 'text') rc.forEach((r, c) => cr.push(`r${f.F}c${c + 1} ${v(r)}`));
        else {
          d.push(`--${R(`r${f.F}`)}: ${v(rc[0])}`);
          cr.push(`r${f.F} ${v(rc[0])}`);
          if (f.total) inc.push(`tot${f.F} ${v(rc[0])}`);
          if (f.ref) {
            const u = f.target, hit = j => `${v(N.u(u, j))} * ${eq(v(N.id(u, j)), v(rc[0]))}`;
            d.push(`--${R(`j${f.F}x`)}: ${sum(range(1, u.S).map(hit))}`);
            if (f.show) range(1, f.show.length).forEach(c => {
              d.push(`--${R(`j${f.F}c${c}`)}: ${sum(range(1, u.S).map(j => `${hit(j)} * ${v(N.cols(f.show, j)[c - 1])}`))}`);
              cr.push(`j${f.F}c${c} var(--j${f.F}c${c})`);
            });
          }
        }
      }
      d.push(`counter-reset: ${cr.join(' ')}`, `counter-increment: ${inc.join(' ')}`);
      L.push(`.v-${T} > .v-row:nth-child(${i + 1}) { ${d.join('; ')}; }`);
    }
  }
  ['ri', 'rp', 'rv'].forEach(n => regs.add(n));

  // ---- the change log ----
  L.push('.v-log { position-anchor: --log; } .v-log p { margin: 0; height: var(--row); border-top: 1px solid var(--line); }');
  L.push('.v-log .v-lh { color: var(--dim); border-top: 0; counter-reset: nch var(--nch); }');
  L.push('.v-lh::before { content: "Change log: " counter(nch) if(style(--nch: 1): " change"; else: " changes") if(style(--nch: 0): ""; else: ", newest first"); }');
  R('gj'); R('go'); R('gt'); R('gi'); R('gno');
  L.push('.v-l { --gno: calc(var(--nch) - var(--gj) + 1); counter-reset: gno var(--gno) gi var(--gi); display: if(style(--go: 0): none; else: block); }');
  L.push(`.v-l::before { content: counter(gno) ". " if(style(--go: 1): "added "; style(--go: 2): "changed "; else: "removed ") if(${P.tables.map(t => `style(--gt: ${t.T}): ${cssStr(t.label)};`).join(' ')} else: "") " #" counter(gi); }`);
  for (const j of range(1, P.LOG)) L.push(`.v-l:nth-child(${j + 1}) { --gj: ${j}; --go: var(--lgo${j}); --gt: var(--lgt${j}); --gi: var(--lgi${j}); }`);

  // ---- the head turn's inputs ----
  R('kk'); R('rk'); R('fm');
  L.push(`.r > details > summary {
  --kk: var(--k);
  position: fixed; cursor: pointer; box-sizing: border-box; pointer-events: auto;
  display: flex; align-items: center; justify-content: center; white-space: pre; overflow: hidden;
  background: var(--panel); border: 1px solid var(--line); border-radius: 4px; font: .85rem ui-monospace, Menlo, monospace; color: var(--ink);
}
.r > details > summary:hover, .r > details > summary:focus-visible { border-color: var(--accent); }`);
  // :where() keeps these ranges below a single input's rules and the page kit's Take back rules
  const nth = (a, b) => `.r > details:where(:nth-of-type(n+${a}):nth-of-type(-n+${b})) > summary`;
  for (const t of P.tables) {
    const T = `t${t.T}`, F = t.fields.length;
    // the rows: a button over each shown row, in the order the table is drawn
    L.push(`${nth(t.kPick + 1, t.kPick + t.S)} { position-anchor: --tbl-${T}; left: anchor(left); width: anchor-size(width); height: var(--row);
  top: calc(anchor(top) + (1 + var(--rk)) * var(--row)); background: transparent; border-color: transparent; border-radius: 0; }`);
    for (const i of range(1, t.S)) {
      const before = range(1, i - 1).map(j => `var(--${T}-vis-${j}) * clamp(0, var(--${T}-key-${i}) - var(--${T}-key-${j}) + 1, 1)`);
      const after = range(i + 1, t.S).map(j => `var(--${T}-vis-${j}) * clamp(0, var(--${T}-key-${i}) - var(--${T}-key-${j}), 1)`);
      L.push(`.r > details:nth-of-type(${t.kPick + i}) > summary { --rk: ${sum([...before, ...after])}; display: if(style(--${T}-vis-${i}: 0): none; else: block); }`);
    }
    // the draft: one button per field, showing what's typed
    L.push(`${nth(t.kFoc + 1, t.kFoc + F)} { position-anchor: --form-${T}; top: anchor(top); height: calc(var(--key) - 4px); justify-content: flex-start; padding: 0 .4rem; font-size: .8rem; }`);
    const widths = t.fields.map(f => Math.max(ch(f), f.label.length + 2) + 2), W = widths.reduce((a, b) => a + b, 0);
    let x = 0;
    for (const f of t.fields) {
      const k = t.kFoc + f.F, w = widths[f.F - 1], dc = N.dcols(f);
      let val;
      if (f.type === 'text') val = textOf(range(1, f.length).map(c => `d${c}`));
      else if (f.ref && f.show) val = `if(style(--${dc[0]}: 0): ""; else: counter(d1) " " ${textOf(range(1, f.show.length).map(c => `dj${c}`))})`;
      else val = `if(style(--${dc[0]}: 0): ""; else: counter(d1))`;
      const resets = f.type === 'text' ? dc.map((d, c) => `d${c + 1} ${v(d)}`) : [`d1 ${v(dc[0])}`];
      const extra = [];
      if (f.ref && f.show) {
        const u = f.target, hit = j => `${v(N.u(u, j))} * ${eq(v(N.id(u, j)), v(dc[0]))}`;
        range(1, f.show.length).forEach(c => { extra.push(`--${R(`dj${c}`)}: ${sum(range(1, u.S).map(j => `${hit(j)} * ${v(N.cols(f.show, j)[c - 1])}`))};`); resets.push(`dj${c} var(--dj${c})`); });
      }
      L.push(`.r > details:nth-of-type(${k}) > summary { left: calc(anchor(left) + ${x / W} * anchor-size(width)); width: calc(${w / W} * anchor-size(width) - 4px);
  ${extra.join(' ')} counter-reset: ${resets.join(' ')}; --fm: ${ex(eq('var(--foc)', f.g))}; border-color: if(style(--fm: 1): var(--accent); else: var(--line)); }`);
      L.push(`.r > details:nth-of-type(${k}) > summary::before { content: ${cssStr(f.label + ': ')} ${val} if(style(--fm: 1): "_"; else: ""); }`);
      x += w;
    }
    // the operations
    L.push(`${nth(t.kOp + 1, t.kOp + OPS.length)} { position-anchor: --form-${T}; top: calc(anchor(top) + var(--key)); height: calc(var(--key) - 4px);
  left: calc(anchor(left) + (var(--kk) - ${t.kOp + 1}) * anchor-size(width) / ${OPS.length}); width: calc(anchor-size(width) / ${OPS.length} - 4px); }`);
    const sortName = `if(${t.fields.map(f => `style(--${N.sk(t)}: ${f.F}): ${cssStr(f.label)};`).join(' ')} else: "row")`;
    const opLabel = { add: '"Add"', save: '"Save"', remove: '"Remove"', new: '"New"', sort: `"Sort: " ${sortName}`, find: `"Find: " if(style(--${N.find(t)}: 1): "on"; else: "off")` };
    OPS.forEach((o, j) => L.push(`.r > details:nth-of-type(${t.kOp + j + 1}) > summary::before { content: ${opLabel[o]}; }`));
    L.push(`.r > details:nth-of-type(${P.op(t, 'save')}) > summary, .r > details:nth-of-type(${P.op(t, 'remove')}) > summary { opacity: if(style(--${N.pick(t)}: 0): .45; else: 1); }`);
  }
  // the keyboard: digits on the first line, then the letters, space and delete
  L.push(`${nth(P.kDig + 1, P.kBack)} { position-anchor: --keys; height: calc(var(--key) - 4px); width: calc(anchor-size(width) / 10 - 4px); }`);
  const place = (k, row, col, span = 1) => L.push(`.r > details:nth-of-type(${k}) > summary { top: calc(anchor(top) + ${row} * var(--key)); left: calc(anchor(left) + ${col} * anchor-size(width) / 10);${span > 1 ? ` width: calc(${span} * anchor-size(width) / 10 - 4px);` : ''} }`);
  for (let d = 0; d <= 9; d++) { place(P.kDig + d + 1, 0, d); L.push(`.r > details:nth-of-type(${P.kDig + d + 1}) > summary::before { content: "${d}"; }`); }
  for (let c = 0; c < 26; c++) { place(P.kLet + c + 1, 1 + Math.floor(c / 10), c % 10); L.push(`.r > details:nth-of-type(${P.kLet + c + 1}) > summary::before { content: "${String.fromCharCode(65 + c)}"; }`); }
  place(P.kLet + 27, 3, 6, 2); L.push(`.r > details:nth-of-type(${P.kLet + 27}) > summary::before { content: "Space"; }`);
  place(P.kBack, 3, 8, 2); L.push(`.r > details:nth-of-type(${P.kBack}) > summary::before { content: "Delete"; }`);

  return [`/* =====================================================================
   ${P.title}: the screen. GENERATED by database/build.mjs from the schema.
   Reads the state the head published (.vu) and places the head turn's
   inputs. Find, sort, the joins and the totals here only draw; no rule
   reads them.
   ===================================================================== */`, ...[...regs].map(n => reg(n, true)), '', ...L, ''].join('\n');
}

// The engine manifest for a schema (a database folder's game.mjs exports this).
export function database(schema) {
  const P = plan(schema);
  return {
    id: schema.id, out: schema.out ?? `${schema.id}.xhtml`, root: '.', template: 'page.xhtml',
    styles: ['data.css', 'state.css', 'rules.css', 'view.css'],
    actions: P.A, history: schema.history ?? { stretch: 20, stretches: 20 },
    fields: stateFields(P),
    data: () => dataCss(P),
    plan: P,
    sources: () => ({ 'rules.css': rulesCss(P), 'view.css': viewCss(P), 'page.xhtml': pageXhtml(P) }),
  };
}
