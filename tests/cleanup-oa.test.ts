// Consolidated cleanup session (2026-11-10) — the banked live-check fix list,
// engine-level byte pins. Ported to the v2 expr-node AST (2026-12-15 rework):
// op rows are flat expr rows with glyph cells, groups are paren glyph cells,
// implicit pairs are plain cell adjacency, and fence tokens / pending null
// cells no longer exist. The rulings that survive are re-pinned on v2 seeds
// below; the dead v1-only pins (op-row separators, group nodes, implicit-pair
// manufacturing, pending cells) are dropped. The DOM/overlay halves live in
// cleanup-oa-dom.test.ts.

import { describe, expect, it } from 'vitest';

import {
  fromJSON,
} from '../src/ast/index.js';
import {
  applyOp,
  backspace,
  caretResolves,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  envelopeOf,
  forwardDelete,
  initSession,
  resolveMove,
  typeToken,
  type Caret,
  type EditingState,
  type Envelope,
  type ExprGlyph,
  type NavDir,
  type NodeJson,
} from '../src/engine/index.js';
import { applyVerticalKey, regionKey, type VerticalMemory } from '../src/editor/vertical-memory.js';

const j = (x: unknown): string => JSON.stringify(x);
const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : ({ type: 'fn', name, args, close: false } as NodeJson);
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const rowc = (path: (number | string)[], index: number): Caret => ({ kind: 'row', path: path as never, index });
const tok = (path: (number | string)[], index: number): Caret => ({ kind: 'token', path: path as never, index });
const node = (path: (number | string)[], side?: 'left' | 'right'): Caret =>
  ({ kind: 'node', path: path as never, ...(side !== undefined ? { side } : {}) });
const slot = (path: (number | string)[], s: string): Caret => ({ kind: 'slot', path: path as never, slot: s as never });
const envRoot = (root: unknown): Envelope => ({ v: 2, root: root as never });
const at = (root: unknown, caret: Caret): EditingState => ({ ...initSession({ v: 2, root: root as never }), caret });
const envMoved = (root: unknown, caret: Caret, dir: NavDir): Caret | null => resolveMove(envRoot(root), caret, dir);

/** The engine-arc oracle: the envelope re-parses through fromJSON and the caret resolves in it. */
const legal = (s: EditingState): void => {
  fromJSON(envelopeOf(s));
  expect(caretResolves(s.root, s.caret)).toBe(true);
};

describe('cleanup — OA-del-glyph (ruled 2026-11-10; v2: Del works RIGHTWARD, Backspace leftward, on flat expr cells)', () => {
  const X_PLUS_FRAC = expr(sym('x'), glyph('+'), frac(num(1), num(2)));

  it('the owner’s stall case: |x+1/2 → DEL → |+1/2 → DEL → |1/2 — Del at the seam removes the cell/glyph to its right; the frac survives as the single-cell expr', () => {
    let s = at(X_PLUS_FRAC, rowc([], 0));
    expect(decideDelete(envRoot(X_PLUS_FRAC), rowc([], 0)).kind).toBe('token-death'); // the x cell dies whole (one char)
    s = forwardDelete(s);
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(glyph('+'), frac(num(1), num(2)))));
    expect(s.caret).toEqual(rowc([], 0));
    expect(decideDelete(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret).kind).toBe('glyph'); // OA-del-glyph — the dangling `+` splices away
    s = forwardDelete(s);
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(frac(num(1), num(2)))));
    expect(s.caret).toEqual(rowc([], 0));
    // Del facing the structure cell now arms the D5 highlight (no change yet)
    expect(decideDelete(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret).kind).toBe('highlight');
  });

  it('Del at the row end has nothing to its right → the named no-op (Del works rightward)', () => {
    expect(decideDelete(envRoot(X_PLUS_FRAC), rowc([], 3)).kind).toBe('noop');
    expect(envMoved(X_PLUS_FRAC, rowc([], 3), 'right')).toBe(null);
  });

  it('B-33 (1): Del at the before-glyph token-end station (`x|+1/2`) removes the `+` — the row seam and the node-caret reading are the same station', () => {
    expect(decideDelete(envRoot(X_PLUS_FRAC), tok([0], 1)).kind).toBe('glyph'); // OA-del-glyph rightward
    expect(decideDelete(envRoot(X_PLUS_FRAC), node([0])).kind).toBe('glyph'); // a node caret on the token reads as its right edge
    const s = forwardDelete(at(X_PLUS_FRAC, tok([0], 1)));
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), frac(num(1), num(2))))); // the cells stay flat — no pair is manufactured
    expect(s.caret).toEqual(tok([0], 1));
    expect(s.log.length).toBe(1);
    // the seam station itself removes the same glyph
    const s2 = forwardDelete(at(X_PLUS_FRAC, rowc([], 1)));
    legal(s2);
    expect(j(envelopeOf(s2).root)).toBe(j(expr(sym('x'), frac(num(1), num(2)))));
    expect(s2.caret).toEqual(rowc([], 1));
  });

  it('B-33 (2): BS at `x+|1/2` (the seam after the glyph) deletes the glyph cell and lands at the seam — in front of the fraction, never into the numerator', () => {
    expect(decideBackspace(envRoot(X_PLUS_FRAC), rowc([], 2)).kind).toBe('glyph');
    const s = backspace(at(X_PLUS_FRAC, rowc([], 2)));
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), frac(num(1), num(2)))));
    expect(s.caret).toEqual(rowc([], 1));
    // the landing is a normal nav walk stop: → from it enters the fraction’s numerator
    expect(resolveMove(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret, 'right')).toEqual(tok([1, 'num'], 0));
  });

  it('at a FILLED seam the left cell is the deletable object — BS keeps the D1/D3 mirror; Ctrl+Del at the before-glyph station takes the whole glyph cell', () => {
    const root = expr(sym('x'), glyph('+'), sym('yz'));
    expect(decideBackspace(envRoot(root), rowc([], 2)).kind).toBe('glyph'); // the `+` is the left cell
    expect(decideDelete(envRoot(root), rowc([], 1)).kind).toBe('glyph'); // Del facing the glyph from its left seam
    expect(decideDelete(envRoot(expr(sym('x'), glyph('+'), sym('yz'))), tok([2], 1)).kind).toBe('char'); // mid-token Del: the right cell’s char
    expect(decideDelete(envRoot(root), rowc([], 3)).kind).toBe('noop');
    expect(decideDelete(envRoot(frac(null, num(2))), slot([], 'num')).kind).toBe('noop');
    expect(decideDelete(envRoot(root), tok([0], 1), { ctrl: true }).kind).toBe('glyph'); // Ctrl+Del: the whole glyph cell, not a token death
  });
});

describe('cleanup — OA-closeparen-exit (ruled 2026-11-10; v2: `)` completes an open fn ancestor, else splices a `)` glyph cell — never a fence token)', () => {
  it('the M-12/S-097 case: 1/sin(a+b| + `)` lands at node(["den"],"right") — never right of the whole fraction', () => {
    const root = { type: 'frac', num: num(1), den: fn('sin', [expr(sym('a'), glyph('+'), sym('b'))], false) };
    const s = typeToken(at(root, tok(['den', 0, 2], 1)), { t: 'groupClose' });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'frac', num: num(1), den: fn('sin', [expr(sym('a'), glyph('+'), sym('b'))]) }));
    expect(s.caret).toEqual(node(['den'], 'right')); // OA-closeparen-exit
  });

  it('mid-row: x + sin(a| + `)` inside a root expr lands at the fn cell’s right flank row([],1) — inside the enclosing row', () => {
    const root = expr(glyph('('), sym('x'), glyph('+'), fn('sin', [expr(sym('a'))], false), glyph(')'));
    // caret at the arg expr’s cell 0 end: tok([3,0,0],1)
    const s = typeToken(at(root, tok([3, 0, 0], 1)), { t: 'groupClose' });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(glyph('('), sym('x'), glyph('+'), fn('sin', [expr(sym('a'))]), glyph(')'))));
    expect(s.caret).toEqual(rowc([], 4)); // the fn cell’s right flank — the row seam after cell 3
  });

  it('with no unclosed fn ancestor, `)` at a root-expr seam splices a `)` glyph cell (ruling 4: no fence token is minted)', () => {
    const root = expr(sym('a'), glyph('+'), sym('b'), glyph('('));
    const s = typeToken(at(root, rowc([], 4)), { t: 'groupClose' });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'), glyph('('), glyph(')'))));
    expect(s.caret).toEqual(rowc([], 5));
  });

  it('an fn close in a slot: 1/sin(a| + `)` lands inside the denominator at the fn’s right flank', () => {
    const root = { type: 'frac', num: num(1), den: fn('sin', [sym('a')], false) };
    const s = typeToken(at(root, tok(['den', 0], 1)), { t: 'groupClose' });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'frac', num: num(1), den: fn('sin', [sym('a')]) }));
    expect(s.caret).toEqual(node(['den'], 'right')); // OA-closeparen-exit
  });
});

describe('cleanup — OA-sinarg-merge (ruled 2026-11-10; v2: fn args are exprs — the arg-content start and the fn-row seam are ONE station)', () => {
  const SIN_AB = fn('sin', [expr(sym('a'), glyph('+'), sym('b'))]);

  it('BS at the arg-content-start landing token [0,0] @0 acts exactly as the row seam row [] #0 (D7b head delete)', () => {
    const atSeam = decideBackspace(envRoot(SIN_AB), rowc([], 0), {});
    const atToken = decideBackspace(envRoot(SIN_AB), tok([0, 0], 0), {});
    expect(atSeam.kind).toBe('open-fence'); // D7b
    expect(atToken.kind).toBe('open-fence'); // OA-sinarg-merge — no silent no-op
    expect(j(atToken.ops)).toBe(j(atSeam.ops));
    expect(j(atToken.caret)).toBe(j(atSeam.caret));
    // and it applies: the head dies, the content survives as the root expr
    let s = at(SIN_AB, tok([0, 0], 0));
    for (const o of atToken.ops) s = applyOp(s, o as never);
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'))));
    expect(s.caret).toEqual(tok([0], 0)); // the payload’s outer seam (twin collapse)
  });

  it('the empty first argument keeps the □ reading (S-023 A) at both stations', () => {
    const empty = fn('sin', [null]);
    expect(decideBackspace(envRoot(empty), rowc([], 0), {}).kind).toBe('container-death');
  });
});

describe('cleanup — OA-unit-single-seam (ruled live 2026-11-10): one seam at 50|mm; the typed key decides the channel', () => {
  const U = unit(num(50), 'mm');

  it('the walk has ONE stop at the value/label boundary: |50 mm → 5|0 mm → 50|mm → 50 m|m → 50 mm|', () => {
    expect(envMoved(U, tok(['value'], 0), 'right')).toEqual(tok(['value'], 1));
    expect(envMoved(U, tok(['value'], 1), 'right')).toEqual(tok([], 0)); // OA-unit-single-seam: no value-end stop
    expect(envMoved(U, tok(['value'], 2), 'right')).toEqual(tok([], 1)); // the value end (seam twin) skips to label@1 — the seam never rests twice
    expect(envMoved(U, tok([], 0), 'right')).toEqual(tok([], 1));
    expect(envMoved(U, tok([], 1), 'right')).toEqual(tok([], 2));
    expect(envMoved(U, tok([], 2), 'right')).toBe(null);
    expect(envMoved(U, tok([], 0), 'left')).toEqual(tok(['value'], 1)); // ← back to the value’s last interior offset
    expect(envMoved(U, tok(['value'], 0), 'left')).toBe(null);
  });

  it('digit at the RIGHT edge glues into the LABEL (an unknown run reverts to the flat [value, sym] cells in ONE expr, v2); digit/dot at the value end go to the VALUE channel; a digit at the label START is an illegal name → silent no-op', () => {
    // `50 mm|` + 5 → 50·mm5 (mm5 is blocked as a unit → the [value, sym] expr pair), caret at the grown symbol’s end
    let s = typeToken(at(U, tok([], 2)), { t: 'leaf', node: num(5) });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(num(50), sym('mm5'))));
    expect(s.caret).toEqual(tok([1], 3));
    // `50 mm|` + `.` → 50. mm (the dot joins the value)
    s = typeToken(at(U, tok([], 2)), { t: 'dot' });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(unit({ type: 'num', value: 50, dot: true }, 'mm')));
    expect(s.caret).toEqual(tok(['value'], 3));
    // `50|` (the value’s end) + 5 → 505 in the value channel
    s = typeToken(at(U, tok(['value'], 2)), { t: 'leaf', node: num(5) });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(unit(num(505), 'mm')));
    expect(s.caret).toEqual(tok(['value'], 3));
    // a letter at the value’s end juxtaposes INSIDE the value slot (v2: slots hold exprs) → value = expr(50, x)
    s = typeToken(at(U, tok(['value'], 2)), { t: 'leaf', node: sym('x') });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(unit(expr(num(50), sym('x')), 'mm')));
    expect(s.caret).toEqual(tok(['value', 1], 1));
    // a digit at the label START (`|mm`) grows an illegal name → silent no-op (v2: the label start is not the value-channel twin for typing)
    const before = at(U, tok([], 0));
    s = typeToken(before, { t: 'leaf', node: num(5) });
    expect(s).toBe(before);
    // a still-known letter at the label END stays attached (m + m → mm)
    const U1 = unit(num(50), 'm');
    s = typeToken(at(U1, tok([], 1)), { t: 'leaf', node: sym('m') });
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(unit(num(50), 'mm')));
    expect(s.caret).toEqual(tok([], 2));
  });

  it('BS/Del at the seam act on the adjacent characters (no jump to the row rules)', () => {
    // BS at `50|mm` (the label start = the seam station) peels the value’s last char → `5|0 mm`, caret at the value’s end
    let s = backspace(at(U, tok([], 0)));
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(unit(num(5), 'mm')));
    expect(s.caret).toEqual(tok(['value'], 1)); // `5|mm` — the value’s end after the peel
    // Del at `50| mm` (the value end) removes the label’s first char → 50 m
    s = forwardDelete(at(U, tok(['value'], 2)));
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(unit(num(50), 'm')));
    expect(s.caret).toEqual(tok(['value'], 2));
    // mid-row: BS at the unit cell’s label start inside an expr peels the value — the row’s left cell is untouched
    const mid = expr(sym('a'), unit(num(50), 'mm'), sym('b'));
    s = backspace(at(mid, tok([1], 0)));
    legal(s);
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('a'), unit(num(5), 'mm'), sym('b'))));
    expect(s.caret).toEqual(tok([1, 'value'], 1)); // the value’s end after the peel
  });
});

describe('cleanup — twin collapses (OA-visual-trumps; v2: one producer per visual spot in the flat row)', () => {
  it('the row end is one spot: → at the last cell’s in-token end clamps to the same-state no-op; ← at a cell’s start crosses the seam in ONE step', () => {
    const v16 = expr(num(5), sym('x'), num(3)); // `5x3` — the x–3 seam is illegal (sym-num), rendered from the gate
    // the 3’s in-token end IS the row end — the press is the defined same-state no-op
    expect(j(envMoved(v16, tok([2], 1), 'right'))).toBe(j(tok([2], 1)));
    expect(envMoved(v16, rowc([], 3), 'right')).toBe(null);
    // ← at x@0 crosses the whole gap in one step to the 5’s end (no twin seam station)
    expect(j(envMoved(v16, tok([1], 0), 'left'))).toBe(j(tok([0], 1)));
    // a text-first root row: → at the last cell’s end clamps the same way
    const ab = expr(sym('ab'), glyph('+'), sym('c'));
    expect(j(envMoved(ab, tok([2], 1), 'right'))).toBe(j(tok([2], 1)));
  });
});

describe('cleanup — M-17 fix: the vmem nesting chain wins over the arrival region’s own store on descents (v2 expr seed)', () => {
  const NEST = {
    type: 'frac', num: num(1),
    den: expr(num(2), glyph('+'), frac(num(3), num(4))),
  } as unknown as NodeJson;
  const env = envRoot(NEST);
  const AT_PLUS = tok(['den', 0], 1); // the 2’s end — the seam at the `+`
  const AT_3 = tok(['den', 2, 'num'], 0);
  const NEST_NUM = regionKey({ parentPath: ['den', 2], slot: 'num' });

  it('the owner’s live sequence on ONE memory: scenario 1 first (big-den store), then into the nested 3 — ↑↓ still retraces to the 3', () => {
    let mem: VerticalMemory = new Map();
    // scenario 1: at the +, ↑↓ → back at the + (big-den’s own store)
    const up1 = applyVerticalKey(env, AT_PLUS, 'up', mem);
    const down1 = applyVerticalKey(env, up1.caret, 'down', up1.mem);
    expect(down1.fired).toBe(true);
    expect(j(down1.caret)).toBe(j(AT_PLUS));
    mem = down1.mem;
    // → → into the nested fraction’s numerator (at the 3), then ↑ (stores the nested num)
    const up2 = applyVerticalKey(env, AT_3, 'up', mem);
    expect(j(up2.mem.get(NEST_NUM))).toBe(j(AT_3));
    // ↓ from the big numerator: the CHAIN wins over the big-den’s own store (the +) — the M-17 live fix
    const down2 = applyVerticalKey(env, up2.caret, 'down', up2.mem);
    expect(down2.fired).toBe(true);
    expect(j(down2.caret)).toBe(j(AT_3)); // "the nested layer’s own memory doing its job" — now also live
  });

  it('the fresh-memory scenarios keep their pinned behavior (chain only when it resolves)', () => {
    let mem: VerticalMemory = new Map();
    const up = applyVerticalKey(env, AT_PLUS, 'up', mem);
    const down = applyVerticalKey(env, up.caret, 'down', up.mem);
    expect(j(down.caret)).toBe(j(AT_PLUS)); // no nested store yet → the own store fires
  });
});

describe('cleanup — the mroot □-index flag-drop (K-12/K-17)', () => {
  it('typing a digit fills the index and drops mroot; a structure key does the same; the flag survives only while the slot is empty', () => {
    const s = initSession({ v: 2, root: { type: 'root', radicand: num(5), mroot: true } as never });
    const d = typeToken(s, { t: 'leaf', node: num(3) });
    expect(j(envelopeOf(d).root)).toBe(j({ type: 'root', radicand: num(5), index: expr(num(3)) })); // typed slot content wraps in an expr
    expect(d.caret).toEqual(tok(['index', 0], 1));
    const s2 = initSession({ v: 2, root: { type: 'root', radicand: num(5), mroot: true } as never });
    const dv = typeToken(s2, { t: 'divide' });
    expect(j(envelopeOf(dv).root)).toBe(j({ type: 'root', radicand: num(5), index: { type: 'frac', num: null, den: null } }));
    expect(dv.caret).toEqual(slot(['index'], 'num'));
  });

  it('K-17 fix round: deleting the index content completely RESTORES the □ placeholder (and the caret); BS at the □ then deletes the whole root, leaving the radicand', () => {
    // fill the index, then peel its only char — the □ comes back, the caret stays in the slot
    let s = at({ type: 'root', radicand: num(5), index: num(3) }, tok(['index'], 1));
    s = backspace(s);
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'root', radicand: num(5), mroot: true })); // placeholder restored (index null is emitted omitted under mroot — the pinned envelope shape)
    expect(s.caret).toEqual(slot([], 'index')); // the caret does not vanish
    expect(caretResolvesIn(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret)).toBe(true);
    // BS at the restored □ deletes the whole root, the radicand promotes (D6 unwrap — already worked)
    s = backspace(s);
    expect(j(envelopeOf(s).root)).toBe(j(num(5)));
  });
});
