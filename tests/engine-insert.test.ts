// T9 — the keyless-structure insertion vocabulary (rework session 2b-2):
// root (square + general via mroot) and subscript, programmatic only.
// Pins: the owner's forward-grab ruling (right-of-caret → radicand, left
// stays in the row, caret at the radicand's beginning), every station shape's
// tree + caret, fromJSON-legality of every intermediate, the one-op undo /
// redo round-trip, and the sub label typing surface (label token carets,
// T9's ruled caret shapes). No box, no palette — machinery only.
// v2 (expr-node rework): juxtaposition is plain expr cell adjacency (the v1
// implicit rows are gone), structure slots hold exprs, and a paren group is
// a span of glyph cells inside the row. The v1 fence-token re-binding surface
// (S-077/S-086) is dead — fence tokens no longer exist — and is not ported.

import { describe, expect, it } from 'vitest';
import { fromJSON, type Envelope, type NodeJson } from '../src/ast/index.js';
import {
  applyOp,
  caretResolvesIn,
  envelopeOf,
  initSession,
  insertRoot,
  insertSubscript,
  redo,
  resolveMove,
  settleUnits,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: string): NodeJson => ({ type: 'glyph', glyph: g as never });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const add = (...args: NodeJson[]): NodeJson =>
  expr(...args.flatMap((a, i) => (i === 0 ? [a] : [glyph('+'), a])));
const rootn = (radicand: NodeJson | null, mroot = false): NodeJson =>
  mroot ? { type: 'root', radicand, mroot: true } : { type: 'root', radicand };
const sub = (base: string, s: string): NodeJson => ({ type: 'sub', base, sub: s });

const s = (ch: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name: ch } });
const d = (str: string): TypedToken => ({ t: 'leaf', node: { type: 'num', value: Number(str) } });

const j = (x: unknown): string => JSON.stringify(x);
const treeOf = (state: EditingState): NodeJson | null => envelopeOf(state).root;
const expectTree = (state: EditingState, expected: NodeJson | null): void => {
  expect(j(treeOf(state))).toBe(j(expected));
};
const expectLegal = (state: EditingState): void => {
  expect(() => fromJSON(envelopeOf(state))).not.toThrow();
  expect(caretResolvesIn(envelopeOf(state), state.caret)).toBe(true);
};

/** A seeded session with the caret placed (unlogged, host-style). */
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });

describe('T9 — root insertion (the owner forward-grab ruling)', () => {
  it('empty formula: the □ radicand template, caret in it (square root = index-omitted)', () => {
    const next = insertRoot(initSession());
    expectTree(next, rootn(null));
    expect(next.caret).toEqual({ kind: 'slot', path: [], slot: 'radicand' });
    expect(next.log.length).toBe(1);
    expectLegal(next);
  });

  it('mroot empty formula: radicand □ + the EMPTY □ index slot (the mroot flag never combines with content)', () => {
    const next = insertRoot(initSession(), { mroot: true });
    expectTree(next, { type: 'root', radicand: null, mroot: true });
    expect(next.caret).toEqual({ kind: 'slot', path: [], slot: 'radicand' });
    expectLegal(next);
  });

  it('token caret at offset 0: the WHOLE token goes into the radicand expr, caret at its start seam', () => {
    const next = insertRoot(at(num(123), { kind: 'token', path: [], index: 0 }));
    expectTree(next, rootn(expr(num(123))));
    expect(next.caret).toEqual({ kind: 'row', path: ['radicand'], index: 0 });
    expectLegal(next);
  });

  it('mid-token caret: right half under the radical, left half juxtaposed before it (one expr)', () => {
    const next = insertRoot(at(num(123), { kind: 'token', path: [], index: 1 }));
    expectTree(next, expr(num(1), rootn(expr(num(23)))));
    expect(next.caret).toEqual({ kind: 'row', path: [1, 'radicand'], index: 0 });
    expectLegal(next);
    const onSym = insertRoot(at(sym('ab'), { kind: 'token', path: [], index: 1 }));
    expectTree(onSym, expr(sym('a'), rootn(expr(sym('b')))));
    expect(onSym.caret).toEqual({ kind: 'row', path: [1, 'radicand'], index: 0 });
  });

  it('token caret at the END: nothing follows — the □ template juxtaposes after, caret in it', () => {
    const next = insertRoot(at(num(123), { kind: 'token', path: [], index: 3 }));
    expectTree(next, expr(num(123), rootn(null)));
    expect(next.caret).toEqual({ kind: 'slot', path: [1], slot: 'radicand' });
    expectLegal(next);
  });

  it('a seam grabs the right-adjacent cell RUN whole as the radicand expr; the caret lands at its start seam', () => {
    // a + |(a+b) — the seam after the `+` grabs the whole paren span
    const next = insertRoot(at(expr(num(1), glyph('+'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), { kind: 'row', path: [], index: 2 }));
    expectTree(next, expr(num(1), glyph('+'), rootn(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')))));
    expect(next.caret).toEqual({ kind: 'row', path: [2, 'radicand'], index: 0 });
    expectLegal(next);
  });

  it('a caret IN a pending null fn cell parks the □ in the cell; a seam before a right operand grabs it', () => {
    const grabbed = insertRoot(at({ type: 'fn', name: 'f', args: [num(1), null, num(2)] }, { kind: 'row', path: [], index: 2 }));
    expectTree(grabbed, { type: 'fn', name: 'f', args: [num(1), null, rootn(num(2))] });
    expect(grabbed.caret).toEqual({ kind: 'token', path: [2, 'radicand'], index: 0 });
    expectLegal(grabbed);
    const pending = insertRoot(at({ type: 'fn', name: 'f', args: [num(1), null] }, { kind: 'row', path: [], index: 1 }));
    expectTree(pending, { type: 'fn', name: 'f', args: [num(1), rootn(null)] });
    expect(pending.caret).toEqual({ kind: 'slot', path: [1], slot: 'radicand' });
    expectLegal(pending);
  });

  it('an after-station when a row cell follows grabs THAT run; at a slot/root it juxtaposes the template', () => {
    const next = insertRoot(at(expr({ type: 'frac', num: num(1), den: num(2) }, num(9)), { kind: 'node', path: [0] }));
    expectTree(next, expr({ type: 'frac', num: num(1), den: num(2) }, rootn(expr(num(9)))));
    expect(next.caret).toEqual({ kind: 'row', path: [1, 'radicand'], index: 0 });
    const lone = insertRoot(at({ type: 'frac', num: num(1), den: num(2) }, { kind: 'node', path: [] }));
    expectTree(lone, expr({ type: 'frac', num: num(1), den: num(2) }, rootn(null)));
    expect(lone.caret).toEqual({ kind: 'slot', path: [1], slot: 'radicand' });
    expectLegal(lone);
  });

  it('a row END seam splices the □ template in as a fresh cell', () => {
    const next = insertRoot(at(add(num(1), num(2)), { kind: 'row', path: [], index: 3 }));
    expectTree(next, expr(num(1), glyph('+'), num(2), rootn(null)));
    expect(next.caret).toEqual({ kind: 'slot', path: [3], slot: 'radicand' });
    expectLegal(next);
  });

  it('mroot grabs forward identically; the index stays an EMPTY □ slot (never filled at insertion)', () => {
    const next = insertRoot(at(num(123), { kind: 'token', path: [], index: 1 }), { mroot: true });
    expectTree(next, expr(num(1), { type: 'root', radicand: expr(num(23)), mroot: true }));
    expect(next.caret).toEqual({ kind: 'row', path: [1, 'radicand'], index: 0 });
    expectLegal(next);
  });

  it('one insert = one op: undo unwinds the whole creation byte-exactly; redo re-applies', () => {
    const seed = at(num(123), { kind: 'token', path: [], index: 1 });
    const inserted = insertRoot(seed);
    const undone = undo(inserted);
    expectTree(undone, num(123));
    expect(undone.caret).toEqual(seed.caret);
    const redone = redo(undone);
    expectTree(redone, expr(num(1), rootn(expr(num(23)))));
    expect(redone.caret).toEqual(inserted.caret);
  });

  it('typing continues inside the grabbed radicand (a digit splices a fresh cell before the symbol)', () => {
    let next = insertRoot(at(sym('x'), { kind: 'token', path: [], index: 0 }));
    expect(next.caret).toEqual({ kind: 'row', path: ['radicand'], index: 0 });
    next = typeToken(next, d('2')); // the grabbed radicand is an ordinary flat typing surface
    expectTree(next, rootn(expr(num(2), sym('x')))); // the digit splices before the symbol as a fresh cell
    expect(next.caret).toEqual({ kind: 'token', path: ['radicand', 0], index: 1 });
    expectLegal(next);
  });
});

describe('T9 — subscript insertion', () => {
  it('a preceding symbol converts into the base (any offset — T5 shape); the caret lands in the empty script label', () => {
    const next = insertSubscript(at(sym('x'), { kind: 'node', path: [] }));
    expectTree(next, sub('x', ''));
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 0, label: 'sub' });
    expectLegal(next);
  });

  it('typing letters fills the script label (the label caret surfaces the keyboard); digits join while the shape holds', () => {
    let next = insertSubscript(at(sym('x'), { kind: 'node', path: [] }));
    for (const ch of ['m', 'a', 'x'] as string[]) next = typeToken(next, s(ch));
    expectTree(next, sub('x', 'max'));
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 3, label: 'sub' });
    next = typeToken(next, d('1'));
    expectTree(next, sub('x', 'max1'));
    expectLegal(next);
  });

  it('the empty template lands with the caret in the BASE label (the first thing typed); typing fills it', () => {
    let next = insertSubscript(initSession());
    expectTree(next, sub('', ''));
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 0, label: 'base' });
    next = typeToken(next, s('v'));
    next = typeToken(next, d('2'));
    expectTree(next, sub('v2', ''));
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 2, label: 'base' });
    expectLegal(next);
  });

  it('shape-breaking glues are silent no-ops: a digit cannot start a base; digits beyond the first char glue', () => {
    let next = insertSubscript(initSession());
    expect(typeToken(next, d('1')).caret).toEqual(next.caret); // silent no-op, nothing logged
    expect(typeToken(next, d('1')).log.length).toBe(next.log.length);
  });

  it('Left/Right step letter-wise within a label and cross base↔script at their seam; out at the outer ends', () => {
    const env: Envelope = { v: 2, root: expr(sub('ab', 'max1'), glyph('+'), num(9)) };
    const baseEnd: Caret = { kind: 'token', path: [0], index: 2, label: 'base' };
    expect(resolveMove(env, baseEnd, 'right')).toEqual({ kind: 'token', path: [0], index: 0, label: 'sub' });
    expect(resolveMove(env, { kind: 'token', path: [0], index: 0, label: 'sub' }, 'left')).toEqual(baseEnd);
    // 4a re-pin (N3 + OA-visual-trumps): the row's left border collapses — the
    // sub cell's base-start IS the formula start (the origin's own state; the op
    // clamps it to the no-op)
    expect(resolveMove(env, { kind: 'token', path: [0], index: 0, label: 'base' }, 'left')).toEqual({ kind: 'token', path: [0], index: 0, label: 'base' });
    // v2: the script end exits onto the right-adjacent glyph CELL (a real
    // cell in the flat row), then crosses to the next cell's in-token start
    expect(resolveMove(env, { kind: 'token', path: [0], index: 4, label: 'sub' }, 'right')).toEqual({ kind: 'node', path: [1] });
    expect(resolveMove(env, { kind: 'node', path: [1] }, 'right')).toEqual({ kind: 'token', path: [2], index: 0 });
  });

  it('OA-sub-right-exit (rec-mwesfxub-7, 2026-11-13 — closes the N-12 trap): at a row border with no glyph cell the script end exits to the row-end seam BEHIND the sub (the D5 seat), never clamps to self', () => {
    // ·x₅ at the root row's end (v2: one expr cell)
    const env: Envelope = { v: 2, root: expr(sub('x', '5')) };
    const scriptEnd: Caret = { kind: 'token', path: [0], index: 1, label: 'sub' };
    expect(resolveMove(env, scriptEnd, 'right')).toEqual({ kind: 'row', path: [], index: 1 });
    expect(resolveMove(env, { kind: 'row', path: [], index: 1 }, 'right')).toBe(null); // N3 at the formula end
    // an explicit row's end behaves the same
    const env2: Envelope = { v: 2, root: expr(sym('x'), glyph('+'), sub('y', '5')) };
    expect(resolveMove(env2, { kind: 'token', path: [2], index: 1, label: 'sub' }, 'right')).toEqual({ kind: 'row', path: [], index: 3 });
    // mid-row the exit steps onto the glyph cell first; a lone sub keeps the N3 no-op
    const env3: Envelope = { v: 2, root: expr(sub('a', 'b'), glyph('+'), sym('c')) };
    expect(resolveMove(env3, { kind: 'token', path: [0], index: 1, label: 'sub' }, 'right')).toEqual({ kind: 'node', path: [1] });
    const lone: Envelope = { v: 2, root: sub('x', '5') };
    expect(resolveMove(lone, { kind: 'token', path: [], index: 1, label: 'sub' }, 'right')).toBe(null);
  });

  it('the seam-left symbol converts (the row path); elsewhere the template splices in as a fresh cell per the T7 branches', () => {
    const conv = insertSubscript(at(add(sym('a'), sym('b')), { kind: 'row', path: [], index: 1 }));
    expectTree(conv, expr(sub('a', ''), glyph('+'), sym('b')));
    expect(conv.caret).toEqual({ kind: 'token', path: [0], index: 0, label: 'sub' });
    const fresh = insertSubscript(at(add(num(1), num(2)), { kind: 'row', path: [], index: 3 }));
    expectTree(fresh, expr(num(1), glyph('+'), num(2), sub('', '')));
    expect(fresh.caret).toEqual({ kind: 'token', path: [3], index: 0, label: 'base' });
    expectLegal(fresh);
  });

  it('a nonconverting token juxtaposes the template (pair per offset); a pending fn cell fills with it too', () => {
    const afterNum = insertSubscript(at(num(5), { kind: 'node', path: [] }));
    expectTree(afterNum, expr(num(5), sub('', '')));
    expect(afterNum.caret).toEqual({ kind: 'token', path: [1], index: 0, label: 'base' });
    const pending = insertSubscript(at({ type: 'fn', name: 'f', args: [expr(num(1)), null] }, { kind: 'row', path: [], index: 1 }));
    expectTree(pending, { type: 'fn', name: 'f', args: [expr(num(1)), sub('', '')] });
    expect(pending.caret).toEqual({ kind: 'token', path: [1], index: 0, label: 'base' });
    expectLegal(pending);
  });

  it('empty + undo: one op restores the seed byte-exactly; redo re-applies', () => {
    const seed = at(sym('x'), { kind: 'node', path: [] });
    const inserted = insertSubscript(seed);
    const undone = undo(inserted);
    expectTree(undone, sym('x'));
    expect(undone.caret).toEqual(seed.caret);
    expectTree(redo(undone), sub('x', ''));
  });

  it('programmatically deletable: deleteAt removes the sub cell like any cell content', () => {
    const seed = at(expr(num(1), glyph('+'), sub('x', 'max')), { kind: 'node', path: [2] });
    expect(() => fromJSON(envelopeOf(seed))).not.toThrow();
    const next = applyOp(seed, { op: 'deleteAt', at: { at: 'row', path: [], index: 2 } });
    expectTree(next, expr(num(1), glyph('+')));
    expectLegal(next);
  });

  it('the sub node stays atomic as a NODE: a token caret without label never resolves on it', () => {
    expect(caretResolvesIn({ v: 2, root: sub('x', 'max') }, { kind: 'token', path: [], index: 1 })).toBe(false);
    expect(caretResolvesIn({ v: 2, root: sub('x', 'max') }, { kind: 'token', path: [], index: 1, label: 'sub' })).toBe(true);
  });

  it('no settle interplay: subscript insertion is not a unit-run leave mechanic (letters around subs untouched)', () => {
    const seed = at(expr(num(50), sym('mm')), { kind: 'node', path: [1] });
    const next = insertSubscript(seed);
    expectTree(next, expr(num(50), sub('mm', '')));
    expect(settleUnits(next)).toBe(next); // the converted pair shape is gone; unit-ness stays dead
    expectLegal(next);
  });
});
