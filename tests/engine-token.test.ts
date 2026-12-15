// In-token leaf caret (DOM-arc session 3, engine side): the `token` caret
// variant inside number/symbol tokens — validity (caretResolvesIn), Left/Right
// character stepping with structural exits at the ends (v2: the exits land
// on the adjacent glyph CELL first, then cross to the neighbor's in-token
// edge), vertical keys via the owning structural station, splice/replace
// relocation interplay, and typing at in-token positions (digit merge at the
// offset, structure-token split into glyph cells / structure slots holding
// exprs, snap). Every intermediate state is pinned fromJSON-legal with a
// resolving caret.

import { describe, expect, it } from 'vitest';

import { fromJSON } from '../src/ast/serialize.js';

import {
  applyOp,
  caretResolves,
  caretResolvesIn,
  envelopeOf,
  initSession,
  resolveMove,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type NodeJson,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: string): NodeJson => ({ type: 'glyph', glyph: g as never });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const add = (...args: NodeJson[]): NodeJson =>
  expr(...args.flatMap((a, i) => (i === 0 ? [a] : [glyph('+'), a])));
const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });
const row = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const token = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const j = (x: unknown): string => JSON.stringify(x);

/** The engine-arc oracle pattern: the envelope re-parses through fromJSON and
 *  the caret resolves in it. */
function legal(state: EditingState): void {
  const env = envelopeOf(state);
  fromJSON(env);
  expect(caretResolves(state.root, state.caret)).toBe(true);
}

/** Accepts a bare root node or a full envelope. */
const wrap = (x: unknown): unknown =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === 2 ? x : { v: 2, root: x };
const envOf = (seed: unknown) => envelopeOf(initSession(wrap(seed)));
/** A session at a given caret without logging (movement/moveCaret placement). */
const at = (seed: unknown, caret: Caret): EditingState => ({ ...initSession(wrap(seed)), caret });

describe('token caret validity (caretResolvesIn)', () => {
  const env = envOf(num(123));
  it('accepts offsets 0..len on a num, rejects beyond / fractional / non-num / empty formula', () => {
    expect(caretResolvesIn(env, token([], 0))).toBe(true);
    expect(caretResolvesIn(env, token([], 3))).toBe(true);
    expect(caretResolvesIn(env, token([], 4))).toBe(false);
    expect(caretResolvesIn(env, token([], -1))).toBe(false);
    expect(caretResolvesIn(env, token([], 1.5))).toBe(false);
    // rework 2a: symbols are in-token tokens too (T3 glue/split at offsets)
    expect(caretResolvesIn(envOf(sym('ab')), token([], 1))).toBe(true);
    expect(caretResolvesIn(envOf(sym('ab')), token([], 2))).toBe(true); // offset len is legal
    expect(caretResolvesIn(envOf(sym('ab')), token([], 3))).toBe(false);
    // non-token nodes still carry no in-token offsets (v2: an expr row or a glyph cell neither)
    expect(caretResolvesIn(envOf(expr(glyph('('), sym('a'), glyph(')'))), token([], 0))).toBe(false);
    expect(caretResolvesIn(envOf(expr(glyph('+'))), token([0], 0))).toBe(false);
    expect(caretResolvesIn(envOf({ v: 2, root: null }), token([], 0))).toBe(false);
    expect(caretResolvesIn(envOf({ v: 2, root: { type: 'frac', num: num(12), den: null } }), token(['num'], 2))).toBe(true);
    expect(caretResolvesIn(envOf({ v: 2, root: { type: 'frac', num: num(12), den: null } }), token(['den'], 0))).toBe(false); // null slot
  });
});

describe('in-token movement (resolveMove / move op)', () => {
  it('Left/Right step one character inside a number; the ends exit onto the adjacent glyph cell, then across to the neighbor', () => {
    // v2 flat row: a + 123 + b — the num is cell 2, glyph cells at 1 and 3
    const env = envOf(add(sym('a'), num(123), sym('b')));
    // stepping inside the token at cell 2
    expect(resolveMove(env, token([2], 1), 'left')).toEqual(token([2], 0));
    expect(resolveMove(env, token([2], 1), 'right')).toEqual(token([2], 2));
    expect(resolveMove(env, token([2], 2), 'right')).toEqual(token([2], 3));
    // exits (4a re-pin, OA-visual-trumps benches): offset 0 + Left steps onto the
    // left glyph CELL (a real cell in v2 — its own rest station); offset len +
    // Right steps onto the right glyph cell. The next press crosses to the
    // neighbor cell's in-token edge.
    expect(resolveMove(env, token([2], 0), 'left')).toEqual(node([1]));
    expect(resolveMove(env, node([1]), 'left')).toEqual(token([0], 1));
    expect(resolveMove(env, token([2], 3), 'right')).toEqual(node([3]));
    expect(resolveMove(env, node([3]), 'right')).toEqual(token([4], 0));
    // a node caret on the num takes the same exit climbs (bench stations)
    expect(resolveMove(env, node([2]), 'left')).toEqual(node([1]));
    expect(resolveMove(env, node([2]), 'right')).toEqual(node([3]));
    // a lone root num: token ends have no exit (document edge)
    const rootEnv = envOf(num(42));
    expect(resolveMove(rootEnv, token([], 0), 'left')).toBe(null);
    expect(resolveMove(rootEnv, token([], 2), 'right')).toBe(null);
    expect(resolveMove(rootEnv, token([], 1), 'left')).toEqual(token([], 0));
    expect(resolveMove(rootEnv, token([], 1), 'right')).toEqual(token([], 2));
  });

  it('vertical keys from an in-token position behave like the owning structural station', () => {
    const env = envOf({ v: 2, root: { type: 'frac', num: num(12), den: num(3) } });
    expect(resolveMove(env, token(['num'], 1), 'down')).toEqual(resolveMove(env, node(['num']), 'down'));
    // 4a re-pin (OA-vertical-default): vertical arrival rests at the region
    // content END — the in-token end, never a station ON the content node
    expect(resolveMove(env, token(['num'], 1), 'down')).toEqual(token(['den'], 1));
    expect(resolveMove(env, token(['den'], 0), 'up')).toEqual(token(['num'], 2));
    // pow: base up → exp (the raised-script edge)
    const powEnv = envOf({ v: 2, root: { type: 'pow', base: num(2), exp: num(10) } });
    expect(resolveMove(powEnv, token(['base'], 1), 'up')).toEqual(token(['exp'], 2));
    expect(resolveMove(powEnv, token(['exp'], 1), 'down')).toEqual(token(['base'], 1));
  });

  it('the move op carries token carets, never logs, and no-target moves are the same state', () => {
    let state = at(add(sym('a'), num(123), sym('b')), token([2], 1));
    const before = state;
    state = applyOp(state, { op: 'move', dir: 'right' });
    expect(state.caret).toEqual(token([2], 2));
    expect(state.log).toBe(before.log); // movement never logs
    legal(state);
    const moved = applyOp(state, { op: 'move', dir: 'left' });
    expect(moved.caret).toEqual(token([2], 1));
    // exit at the end, then across the glyph cell to a's end
    let s2 = applyOp(moved, { op: 'move', dir: 'left' }); // token([2],0)
    s2 = applyOp(s2, { op: 'move', dir: 'left' }); // exits onto the glyph cell
    expect(s2.caret).toEqual(node([1]));
    s2 = applyOp(s2, { op: 'move', dir: 'left' }); // crosses to a's in-token end
    expect(s2.caret).toEqual(token([0], 1));
    const s3 = applyOp(at(num(5), token([], 0)), { op: 'move', dir: 'left' });
    expect(s3.caret).toEqual(token([], 0));
  });
});

describe('token caret interplay with the mechanical ops', () => {
  it('row splices shift the token caret with its address; deleting the num falls back to the seam', () => {
    let state = at(add(num(12), sym('b')), token([0], 1));
    state = applyOp(state, { op: 'insert', node: sym('z'), at: { at: 'row', path: [], index: 0 } });
    expect(state.caret).toEqual(token([1], 1)); // shifted with the splice
    legal(state);
    state = applyOp(state, { op: 'deleteAt', at: { at: 'row', path: [], index: 1 } }); // delete the num cell
    expect(state.caret).toEqual(row([], 1)); // fell back to the seam in the freed spot
    legal(state);
  });

  it('replacing the num keeps the in-token offset; a longer replacement advances the caret one (merge), a shorter keeps it (peel)', () => {
    // grow: 12 → 132 (caret at offset 1 advances to 2)
    let state = at(num(12), token([], 1));
    state = applyOp(state, { op: 'insert', node: num(132), at: { at: 'replaceRoot' } });
    expect(state.caret).toEqual(token([], 2));
    legal(state);
    // shrink: 132 → 13 (caret at offset 2 keeps its offset, clamped to len 2)
    state = applyOp(state, { op: 'insert', node: num(13), at: { at: 'replaceRoot' } });
    expect(state.caret).toEqual(token([], 2));
    // shrink below the offset clamps
    state = at(num(132), token([], 3));
    state = applyOp(state, { op: 'insert', node: num(1), at: { at: 'replaceRoot' } });
    expect(state.caret).toEqual(token([], 1));
    legal(state);
    // a non-num replacement dives (the token position does not survive a structural replace)
    state = applyOp(at(num(12), token([], 1)), {
      op: 'insert',
      node: { type: 'fn', name: 'f', args: [num(1), null] },
      at: { at: 'replaceRoot' },
    });
    expect(state.caret).toEqual(row([], 1)); // dive to the wrapper's first empty cell
    legal(state);
  });
});

describe('typing at in-token positions (Task 5)', () => {
  it('a digit merges into the number at the offset — one op, one log entry, caret advances in-token', () => {
    // offset len (append): 12 + '3' → 123
    let state = at(num(12), token([], 2));
    state = typeToken(state, { t: 'leaf', node: num(3) });
    expect(j(envelopeOf(state).root)).toBe(j(num(123)));
    expect(state.caret).toEqual(token([], 3));
    expect(state.log.length).toBe(1);
    legal(state);
    // interior: 123 + '9' at offset 1 → 1923, caret token offset 2
    state = typeToken(at(num(123), token([], 1)), { t: 'leaf', node: num(9) });
    expect(j(envelopeOf(state).root)).toBe(j(num(1923)));
    expect(state.caret).toEqual(token([], 2));
    legal(state);
    // offset 0 (prepend): 12 + '3' → 312, caret offset 1
    state = typeToken(at(num(12), token([], 0)), { t: 'leaf', node: num(3) });
    expect(j(envelopeOf(state).root)).toBe(j(num(312)));
    expect(state.caret).toEqual(token([], 1));
    legal(state);
    // inside an expr row cell: a + 12| with '5' → a + 152|
    state = typeToken(at(add(sym('a'), num(12)), token([2], 1)), {
      t: 'leaf',
      node: num(5),
    });
    expect(j(envelopeOf(state).root)).toBe(j(add(sym('a'), num(152))));
    expect(state.caret).toEqual(token([2], 2));
    expect(state.log.length).toBe(1);
    legal(state);
  });

  it('a glyph token at an interior offset splits the number into flat cells: left half, glyph cell, right half — one op', () => {
    // 12|3 + '+' → expr[12, +, 3]
    let state = typeToken(at(num(123), token([], 2)), { t: 'operator', fn: 'add' });
    expect(j(envelopeOf(state).root)).toBe(j(expr(num(12), glyph('+'), num(3))));
    // 4a re-pin (OA-visual-trumps/N2): the station directly after the glyph
    // cell IS the right half's seam — one visible spot, one state
    expect(state.caret).toEqual(row([], 2));
    expect(state.log.length).toBe(1);
    legal(state);
    // 1|23 + '/' → frac(expr[1], expr[23]) — the structure slots hold exprs
    // (ruling 1): left of the caret = numerator, right = denominator
    state = typeToken(at(num(123), token([], 1)), { t: 'divide' });
    expect(j(envelopeOf(state).root)).toBe(j({ type: 'frac', num: expr(num(1)), den: expr(num(23)) }));
    expect(state.caret).toEqual(row(['den'], 0)); // the right slot expr's start seam
    legal(state);
    // 12|3 + '^' → pow(expr[12], expr[3]) — same ruling, on the power side
    state = typeToken(at(num(123), token([], 2)), { t: 'pow' });
    expect(j(envelopeOf(state).root)).toBe(j({ type: 'pow', base: expr(num(12)), exp: expr(num(3)) }));
    expect(state.caret).toEqual(row(['exp'], 0));
    legal(state);
    // split inside an expr row cell: a + 12|3 with '*' splices the glyph cell
    // flat into the row: a + 12 * 3
    state = typeToken(at(add(sym('a'), num(123)), token([2], 2)), {
      t: 'operator',
      fn: 'multiply',
    });
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), num(12), glyph('*'), num(3))));
    expect(state.log.length).toBe(1);
    legal(state);
    // same-row chain extends flat: a + 1|23 with '+' → a + 1 + 23
    state = typeToken(at(add(sym('a'), num(123)), token([2], 1)), {
      t: 'operator',
      fn: 'add',
    });
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), num(1), glyph('+'), num(23))));
    expect(state.log.length).toBe(1);
    // 4a re-pin (OA-visual-trumps/N2): after the inserted glyph cell IS the
    // next cell's seam
    expect(state.caret).toEqual(row([], 4));
    legal(state);
  });

  it('boundary offsets: len wraps right (glyph cell after); 0 leads (glyph cell before) — T1/S-003', () => {
    // offset 0: a leading glyph (`|123` + `+` → `+123` as flat cells)
    let state = typeToken(at(num(123), token([], 0)), { t: 'operator', fn: 'add' });
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('+'), num(123))));
    expect(state.caret).toEqual(row([], 1));
    legal(state);
    // offset len: the trailing glyph cell (`123|` + `+` → `123+`)
    state = typeToken(at(num(123), token([], 3)), { t: 'operator', fn: 'add' });
    expect(j(envelopeOf(state).root)).toBe(j(expr(num(123), glyph('+'))));
    expect(state.caret).toEqual(row([], 2));
    legal(state);
  });

  it('rework 2a: letters split a number into flat cells, `(` splices a glyph cell, mid-row glyphs split the cell flat', () => {
    // a letter inside a number → S-031's flat number·symbol·number juxtaposition
    const l = typeToken(at(num(12), token([], 1)), { t: 'leaf', node: sym('x') });
    expect(j(envelopeOf(l).root)).toBe(j(expr(num(1), sym('x'), num(2))));
    // 4a re-pin (OA-token-end): the typed x's in-token end
    expect(l.caret).toEqual(token([1], 1));
    legal(l);
    // groupOpen at an interior offset: the `(` glyph cell splits the token
    // between the halves (v2: no group node — parens are flat glyph cells)
    const g = typeToken(at(num(123), token([], 1)), { t: 'groupOpen' });
    expect(j(envelopeOf(g).root)).toBe(j(expr(num(1), glyph('('), num(23))));
    expect(g.caret).toEqual(row([], 2));
    legal(g);
    // a mid-row number's interior glyph splits its cell flat into the row
    const env = add(num(123), sym('b'));
    const sp = typeToken(at(env, token([0], 1)), { t: 'operator', fn: 'multiply' });
    expect(j(envelopeOf(sp).root)).toBe(j(expr(num(1), glyph('*'), num(23), glyph('+'), sym('b'))));
    expect(sp.log.length).toBe(1);
    legal(sp);
    // same-row '+' extends flat instead
    const flat = typeToken(at(env, token([0], 1)), { t: 'operator', fn: 'add' });
    expect(j(envelopeOf(flat).root)).toBe(j(expr(num(1), glyph('+'), num(23), glyph('+'), sym('b'))));
    // 4a re-pin (OA-visual-trumps/N2): after the inserted glyph cell IS the
    // next cell's seam
    expect(flat.caret).toEqual(row([], 2));
    legal(flat);
  });

  it('typing sequences through in-token positions stay legal and undo byte-exactly', () => {
    let state = at(num(1), token([], 1));
    state = typeToken(state, { t: 'leaf', node: num(2) }); // 12
    legal(state);
    state = typeToken(state, { t: 'leaf', node: num(3) }); // 123
    legal(state);
    expect(j(envelopeOf(state).root)).toBe(j(num(123)));
    expect(state.caret).toEqual(token([], 3));
    const undone = undo(state);
    expect(j(envelopeOf(undone).root)).toBe(j(num(12)));
    expect(undone.caret).toEqual(token([], 2));
    legal(undone);
  });
});
