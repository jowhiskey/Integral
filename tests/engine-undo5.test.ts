// Rework session 5 — U1 undo coalescing (engine half) + the K1 Home/End
// resolver. Engine-level pins, no DOM: the LogEntry {ops:[…]} shape, applyOps
// multi-op units, the extendOpenUnit merge, typeToken's coalesce flag (incl.
// the S-085 structural split at the T5 conversion), undo/redo under the new
// shape (U2/U3/U4 re-pinned), and resolveBoundary (K1) pure pins.

import { describe, expect, it } from 'vitest';

import {
  applyOp,
  applyOps,
  backspace,
  caretResolvesIn,
  envelopeOf,
  initSession,
  redo,
  resolveBoundary,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type Envelope,
  type ExprGlyph,
} from '../src/engine/index.js';
import { KEYMAP } from '../src/editor/keys.js';

const j = (x: unknown): string => JSON.stringify(x);
const num = (value: number) => ({ type: 'num', value });
const sym = (name: string) => ({ type: 'sym', name });
const glyph = (g: ExprGlyph) => ({ type: 'glyph', glyph: g });
const expr = (...cells: unknown[]) => ({ type: 'expr', cells });
const fn = (name: string, ...args: unknown[]) => ({ type: 'fn', name, args });
const tok = (path: (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const rowc = (path: (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const sl = (path: (number | string)[], slot: string): Caret => ({ kind: 'slot', path, slot: slot as never });
const envOf = (root: unknown): Envelope => ({ v: 2, root: root as never });
const K = (ch: string) => KEYMAP[ch]!;

describe('session 5 — LogEntry shape {ops:[…]} and applyOps units', () => {

  it('applyOps applies a list as ONE unit: one entry, ops array, pre-unit snapshots; undo/redo byte-exact', () => {
    let s = initSession();
    s = applyOps(s, [
      { op: 'insert', node: expr(num(5), glyph('+')), at: { at: 'root' } },
      { op: 'insert', node: num(3), at: { at: 'row', path: [], index: 2 } },
    ]);
    expect(s.log.length).toBe(1);
    expect(s.log[0].ops.length).toBe(2);
    expect(j(envelopeOf(s).root)).toBe(j(expr(num(5), glyph('+'), num(3))));
    const after = s;
    const afterSnap = j([envelopeOf(s), s.caret, s.log]);

    const undone = undo(after);
    expect(j(envelopeOf(undone).root)).toBe('null');
    expect(undone.caret).toEqual({ kind: 'empty' });
    expect(undone.log.length).toBe(0);
    expect(undone.redo.length).toBe(1);
    expect(undone.redo[0]).toEqual(after.log[0]);

    const redone = redo(undone);
    expect(j([envelopeOf(redone), redone.caret, redone.log])).toBe(afterSnap); // byte-exact incl. the re-logged unit
    expect(redone.log.length).toBe(1);
    expect(redone.log[0].ops.length).toBe(2);
    expect(redone.redo.length).toBe(0);
  });


  it('extendOpenUnit merges into the last entry, keeping the pre-run snapshots; a new unit clears redo (U3)', () => {
    let s = initSession();
    s = applyOp(s, { op: 'insert', node: expr(num(5), glyph('+')), at: { at: 'root' } });
    const before0 = s.log[0];
    // extend: same entry, ops appended, before/caretBefore untouched
    s = applyOp(s, { op: 'insert', node: num(3), at: { at: 'row', path: [], index: 2 } }, { extendOpenUnit: true });
    expect(s.log.length).toBe(1);
    expect(s.log[0].ops.length).toBe(2);
    expect(s.log[0].before).toEqual(before0.before);
    expect(s.log[0].caretBefore).toEqual(before0.caretBefore);
    expect(j(envelopeOf(s).root)).toBe(j(expr(num(5), glyph('+'), num(3))));

    // without the flag: a new entry
    s = applyOp(s, { op: 'insert', node: sym('x'), at: { at: 'row', path: [], index: 3 } });
    expect(s.log.length).toBe(2);
    expect(s.log[1].ops.length).toBe(1);

    // extend on an empty log starts a new entry
    let s3 = initSession();
    s3 = applyOp(s3, { op: 'insert', node: num(1), at: { at: 'root' } }, { extendOpenUnit: true });
    expect(s3.log.length).toBe(1);
    expect(s3.log[0].ops.length).toBe(1);

    // an extending edit clears the redo list (U3)
    let s4 = initSession();
    s4 = applyOp(s4, { op: 'insert', node: num(5), at: { at: 'root' } });
    s4 = undo(s4);
    expect(s4.redo.length).toBe(1);
    s4 = applyOp(s4, { op: 'insert', node: num(7), at: { at: 'root' } }, { extendOpenUnit: true });
    expect(s4.redo.length).toBe(0);
  });
});

describe('session 5 — U1 typing-run coalescing via typeToken’s coalesce flag', () => {

  it('S-085: the T5 function conversion SPLITS the run even with coalesce set — `(`+conversion is its own unit', () => {
    // a typed letter run can never END in a function name (parser-shadowed
    // names are not legal expr syms — ruling 6), so the in-expr T5 head is a
    // seeded sym cell; the conversion is structural: its own unit even with
    // coalesce armed, never joined into a typing run.
    let s = initSession();
    s = typeToken(s, K('a'), { coalesce: true });
    s = typeToken(s, K('b'), { coalesce: true });
    expect(s.log.length).toBe(1);
    expect(s.log[0].ops.length).toBe(2);
    const head: EditingState = { ...initSession(envOf(expr(sym('sin')))), caret: tok([0], 3) };
    // the `(` press converts sin → fn head: structural emission → its own entry despite coalesce
    const conv = typeToken(head, K('('), { coalesce: true });
    expect(conv.log.length).toBe(1);
    expect(conv.log[0].ops.length).toBe(1);
    expect(j(envelopeOf(conv).root)).toBe(j(expr(fn('sin', null))));
    // undo of the conversion unit reverts to the BARE SYMBOL alone (no leftover empty group)
    const u = undo(conv);
    expect(j(envelopeOf(u).root)).toBe(j(expr(sym('sin'))));
    expect(u.caret).toEqual(tok([0], 3));
    expect(s.log.length).toBe(1); // the coalesced run was untouched by the conversion's unit split
  });

  it('S-086 shape re-expressed for v2: after the head delete, a retyped letter run ending in a plain `(` glyph coalesces into ONE unit (a non-converting paren is not structural)', () => {
    // seed sin(a+b) (the arg is one expr cell in v2), delete the head at the
    // arg start (one op) — the single argument promotes bare to the root
    let s = initSession(envOf(fn('sin', expr(sym('a'), glyph('+'), sym('b')))));
    s = applyOp(s, { op: 'moveCaret', to: rowc([], 0) });
    s = backspace(s);
    const afterBs = s;
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'))));
    expect(JSON.stringify(envelopeOf(s))).not.toContain('fence'); // no fence token survives v2
    const logLenAfterBs = s.log.length;
    // emulate the controller at the row END: a boundary arms there, the first
    // typing key starts a new run (no coalesce), the rest extend it — incl. a
    // plain `(` glyph cell ('co' is no function name, so no T5 conversion)
    s = typeToken({ ...s, caret: rowc([], 3) }, { t: 'space' });
    const afterSpace = s; // the run's first op snapshots this armed caret
    s = typeToken(s, K('c'));
    for (const ch of ['o', '(']) s = typeToken(s, K(ch), { coalesce: true });
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'), sym('co'), glyph('('))));
    expect(s.log.length).toBe(logLenAfterBs + 1); // the whole `co(` retype is ONE unit
    expect(s.log[s.log.length - 1].ops.length).toBe(3);
    // undo removes the typed run in one step (landing on the armed caret); the
    // next undo restores the sin( head
    let u = undo(s);
    expect(j([envelopeOf(u), u.caret, j(u.log)])).toBe(j([envelopeOf(afterSpace), afterSpace.caret, j(afterSpace.log)]));
    u = undo(u);
    expect(j(envelopeOf(u).root)).toBe(j(fn('sin', expr(sym('a'), glyph('+'), sym('b')))));
  });

  it('U2 re-pin: one undo unwinds a structure creation incl. the node-grab (S-083)', () => {
    let s = initSession();
    s = typeToken(s, K('b'));
    s = typeToken(s, K('/')); // T7: grabs b into the numerator (expr-wrapped), □ denominator
    expect(j(envelopeOf(s).root)).toBe(j(expr({ type: 'frac', num: expr(sym('b')), den: null })));
    expect(s.log.length).toBe(2);
    const u = undo(s);
    expect(j(envelopeOf(u).root)).toBe(j(expr(sym('b')))); // b back in the expr
    expect(u.caret).toEqual(tok([0], 1)); // caret restored
  });
});

describe('session 5 rider — RESOLVED in the consolidated cleanup: the mroot □-index typing fills the index and drops the flag', () => {
  it('typing at an mroot empty index sticks: the typing surface drops `mroot: true` when the index fills', () => {
    const s = initSession(envOf({ type: 'root', radicand: num(5), mroot: true }));
    expect(s.caret).toEqual(sl([], 'index')); // the seed pends in the □ index
    const next = typeToken(s, K('5'));
    // the flag marks the EMPTY index only — filling it drops the flag (the
    // fromJSON gate would reject the combination); typed index content sticks,
    // wrapped in an expr (slots hold exprs)
    expect(j(envelopeOf(next).root)).toBe(j({ type: 'root', radicand: num(5), index: expr(num(5)) }));
    expect(next.caret).toEqual(tok(['index', 0], 1));
    expect(next.log.length).toBe(1);
    expect(caretResolvesIn(envelopeOf(next), next.caret)).toBe(true);
  });
});

describe('session 5 — K1: resolveBoundary (Home/End) pure pins', () => {
  // v2: the flat row is one expr — the operator glyphs are cells, so the
  // operand cell indices shift by the glyph cells before them (a=0, b=2, c=4)
  const flat = envOf(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')));
  const nested = envOf(
    expr(sym('x'), { type: 'frac', num: num(1), den: expr(num(2), glyph('+'), sym('abc')) }, sym('z')),
  );
  const fnEnv = envOf({ type: 'fn', name: 'sin', args: [sym('x'), sym('y')] });




  it('lone pow: the base→exp horizontal chain is one visual row; the formula start is the base’s in-token start (the retired before-station, T-11)', () => {
    const powEnv = envOf({ type: 'pow', base: sym('a'), exp: num(2) });
    // Home from the exponent's start → the chain's start = the base's in-token start
    expect(j(resolveBoundary(powEnv, tok(['exp'], 0), 'start'))).toBe(j(tok(['base'], 0)));
    expect(j(resolveBoundary(powEnv, tok(['base'], 0), 'start'))).toBe('null'); // formula start reached
    // End from the base's end → the chain's end = the exponent's end, then the after-station
    expect(j(resolveBoundary(powEnv, tok(['base'], 1), 'end'))).toBe(j(tok(['exp'], 1)));
    expect(j(resolveBoundary(powEnv, tok(['exp'], 1), 'end'))).toBe(j({ kind: 'node', path: [], side: 'right' }));
    expect(j(resolveBoundary(powEnv, { kind: 'node', path: [], side: 'right' }, 'end'))).toBe('null');
  });

  it('empty slot (□): its own boundary is the slot caret — Home/End escalate to the container’s border stations', () => {
    const fracEnv = envOf({ type: 'frac', num: null, den: num(2) });
    expect(j(resolveBoundary(fracEnv, sl([], 'num'), 'start'))).toBe(j({ kind: 'node', path: [], side: 'left' }));
    expect(j(resolveBoundary(fracEnv, sl([], 'num'), 'end'))).toBe(j({ kind: 'node', path: [], side: 'right' }));
    // the denominator is never a target from the numerator slot
    expect(j(resolveBoundary(fracEnv, sl([], 'num'), 'end'))).not.toContain('den');
  });

});
