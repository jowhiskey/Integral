// The literal typing surface (rework session 2a, T1–T6 + owner amendments):
// every pinned starting state of literal operator insertion, the
// null-cell splice, token mechanics (glue / split / digit-glue / Space),
// numbers (dot states), paren conversion (T5/T10), groups and fence
// pairing (T6/S-097), juxtaposition pairing and the widened evaluation
// rule, the mixed-multiply-row definition, silent no-ops, and the
// one-op-per-token / undo discipline. Every intermediate state is checked
// through the fromJSON gate (the contract boundary) with a resolving
// caret. The old oracle suites (typed insertion vs math.parse, swap) were
// invalidated wholesale by the rework and were deleted.

import { describe, expect, it } from 'vitest';
import { parse } from 'mathjs';
import { fromJSON, isEvaluable, toJSON, toMathML, unfencedOperandViolation, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import {
  applyOp,
  backspace,
  caretResolvesIn,
  envelopeOf,
  initSession,
  redo,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type OperatorFn,
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number, dot = false): NodeJson =>
  dot ? { type: 'num', value, dot: true } : { type: 'num', value };
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const op = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'op', op: name, args });
const imp = (...args: (NodeJson | null)[]): NodeJson => ({ type: 'op', op: 'multiply', args, implicit: true });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const group = (child: NodeJson | null, close = true): NodeJson =>
  close ? { type: 'group', parens: 'always', child } : { type: 'group', parens: 'always', child, close: false };
const fence = (): NodeJson => ({ type: 'fence', side: 'close' });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });

const plus: TypedToken = { t: 'operator', fn: 'add' };
const minus: TypedToken = { t: 'operator', fn: 'subtract' };
const times: TypedToken = { t: 'operator', fn: 'multiply' };
const open: TypedToken = { t: 'groupOpen' };
const close: TypedToken = { t: 'groupClose' };
const comma: TypedToken = { t: 'comma' };
const dot: TypedToken = { t: 'dot' };
const space: TypedToken = { t: 'space' };
const d = (str: string): TypedToken => ({ t: 'leaf', node: { type: 'num', value: Number(str) } });
const s = (ch: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name: ch } });

const tree = (state: EditingState): NodeJson | null => envelopeOf(state).root;
const j = (x: unknown): string => JSON.stringify(x);
/** Deep-equal against the expected JSON root (byte-stable, key order-insensitive at parse level). */
const expectTree = (state: EditingState, expected: NodeJson | null): void => {
  expect(j(tree(state))).toBe(j(expected));
};
const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });
const rowc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const slotc = (path: readonly (number | string)[], slot: 'num' | 'den' | 'base' | 'exp' | 'child' | 'radicand' | 'index' | 'value'): Caret => ({ kind: 'slot', path, slot });

/** A seeded session with the caret placed (unlogged, host-style). */
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 1, root }), caret });
/** Type a sequence from the empty formula. */
const typeSeq = (tokens: readonly TypedToken[]): EditingState => {
  let state = initSession();
  for (const t of tokens) state = typeToken(state, t);
  return state;
};

/** The legality gate: the envelope rebuilds through fromJSON (the contract
 *  boundary) and the caret resolves in the rebuilt tree. */
const legal = (state: EditingState): void => {
  const env = envelopeOf(state);
  expect(() => initSession(env)).not.toThrow();
  expect(caretResolvesIn(env, state.caret)).toBe(true);
};

/** A defined no-op: the same state object, nothing logged. */
const expectNoop = (state: EditingState, token: TypedToken): void => {
  const before = j([envelopeOf(state), state.caret, state.log.length]);
  const after = typeToken(state, token);
  expect(j([envelopeOf(after), after.caret, after.log.length])).toBe(before);
};

const expectedEmpty: Envelope = { v: 1, root: null };

// ——— T1: literal operator insertion ———

describe('T1 — literal operator insertion (glyphs appear at the caret, nothing restructures)', () => {
  it('from empty: every glyph splices a single glyph cell into the root expr, caret right after it', () => {
    for (const [token, g] of [[plus, '+'], [minus, '-'], [times, '*']] as const) {
      const state = typeSeq([token as TypedToken]);
      expectTree(state, expr(glyph(g as ExprGlyph)));
      expect(state.caret).toEqual(rowc([], 1));
      legal(state);
    }
  });

  it('row start: a leading operator is allowed (S-003)', () => {
    // from a lone symbol: `|a` + `+` → `+|a` (the caret sits before the token)
    const state = typeToken(at(sym('a'), tokc([], 0)), plus);
    expectTree(state, op('add', null, sym('a')));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
    // the row-start seam of an existing row splices the null in front (leading glyph)
    const seam = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 0)), plus);
    expectTree(seam, op('add', null, sym('a'), sym('b')));
    expect(seam.caret).toEqual(rowc([], 1));
    legal(seam);
  });

  it('a token inside its same-op parent row extends the flat chain (leading and trailing glyphs)', () => {
    // offset len on the row's last operand: `1+2` + `+` → [1, 2, ∅]
    const tail = typeToken(at(op('add', num(1), num(2)), node([1])), plus);
    expectTree(tail, op('add', num(1), num(2), null));
    expect(tail.caret).toEqual(rowc([], 2)); // in the pending cell
    legal(tail);
    // offset 0 (before the token): `1+|2` + `+` → [1, ∅, 2], after the new glyph
    const head = typeToken(at(op('add', num(1), num(2)), tokc([1], 0)), plus);
    expectTree(head, op('add', num(1), null, num(2)));
    expect(head.caret).toEqual(rowc([], 2));
    legal(head);
  });

  it('mid-row alongside: [a,b,c] `a+b+|c` + `+` → [a,b,∅,c] — the S-001 display a+b++c', () => {
    const state = typeToken(at(op('add', sym('a'), sym('b'), sym('c')), rowc([], 2)), plus);
    expectTree(state, op('add', sym('a'), sym('b'), null, sym('c')));
    expect(state.caret).toEqual(rowc([], 3));
    legal(state);
    // the doubled-operator projection still reads it: a+b++c = a+b+c
    expect(isEvaluable(fromJSON(envelopeOf(state))!)).toBe(true);
  });

  it('before an existing operator: S-006 `a|*b` + `−` → a−|*b (the glyph inserts before the ×)', () => {
    const state = typeToken(at(op('multiply', sym('a'), sym('b')), rowc([], 1)), minus);
    expectTree(state, op('subtract', sym('a'), op('multiply', null, sym('b'))));
    // 2026-12-08 (rec-mxf2lmxk-2): the caret lands at the right segment's left-entry station
    // (here its pending cell) — the raw outer seam paints at that same spot (twin)
    expect(state.caret).toEqual(rowc([1], 0));
    legal(state);
    // continued typing lands in the relocated glyph's pending cell:
    // `2` completes a − 2×b (the math reading of the flat a−2×b text).
    const after2 = typeToken(state, d('2'));
    expectTree(after2, op('subtract', sym('a'), op('multiply', num(2), sym('b'))));
    expect((after2.caret as { kind: string }).kind).toBe('token'); // 4a: OA-token-end
    legal(after2);
  });

  it('row end: same-op extends flat with a pending cell; `*` at the end splits at the row’s right edge (hard rule — never an unfenced row operand); other glyphs wrap the whole segment', () => {
    const flat = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 2)), plus);
    expectTree(flat, op('add', sym('a'), sym('b'), null));
    expect(flat.caret).toEqual(rowc([], 2)); // in the pending cell — typing 3 continues
    const timesEnd = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 2)), times);
    expectTree(timesEnd, op('add', sym('a'), op('multiply', sym('b'), null)));
    expect(timesEnd.caret).toEqual(rowc([1], 1));
    legal(timesEnd);
    const wrapped = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 2)), minus);
    expectTree(wrapped, op('subtract', op('add', sym('a'), sym('b')), null));
    expect(wrapped.caret).toEqual(rowc([], 1));
    legal(wrapped);
  });

  it('into empty 2D slots: a typed glyph lands inside the slot, expr-wrapped (slots hold exprs)', () => {
    const state = typeToken(at(frac(null, num(3)), { kind: 'slot', path: [], slot: 'num' }), times);
    expectTree(state, frac(expr(glyph('*')), num(3)));
    expect(state.caret).toEqual(rowc(['num'], 1));
    legal(state);
  });

  it('at the shared gap (N2): letters glue right, digit-glue joins the left symbol, glyphs splice', () => {
    // letter glues into the right token
    const glued = typeToken(at(op('add', sym('x'), sym('y')), rowc([], 1)), s('z'));
    expectTree(glued, op('add', sym('x'), sym('zy')));
    expect(glued.caret).toEqual(tokc([1], 1));
    legal(glued);
    // a digit joins the left symbol's name (digit-glue amendment)
    const dig = typeToken(at(op('add', sym('x'), sym('y')), rowc([], 1)), d('3'));
    expectTree(dig, op('add', sym('x3'), sym('y')));
    expect(dig.caret).toEqual(rowc([], 1));
    legal(dig);
    // an operator splices the pair apart
    const spliced = typeToken(at(op('add', sym('x'), sym('y')), rowc([], 1)), plus);
    expectTree(spliced, op('add', sym('x'), null, sym('y')));
    expect(spliced.caret).toEqual(rowc([], 2));
    legal(spliced);
  });

  it('the glyph after a typed number flows into the flat chain (2−−3 builds toward the pinned shape)', () => {
    const state = typeSeq([d('2'), minus, minus, d('3')]);
    expectTree(state, expr(num(2), glyph('-'), glyph('-'), num(3)));
    legal(state);
    const ast = fromJSON(envelopeOf(state))!;
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate()).toBe(5);
    expect(parse('2--3').evaluate()).toBe(5);
  });
});

// ——— Null-cell splice: leading / interior / trailing nulls all typing-reachable ———

describe('null-cell splice — null args cells at any index', () => {
  it('leading, interior, trailing nulls are all reachable by typing (S-003/S-001 flows)', () => {
    expectTree(typeSeq([plus, s('a')]), expr(glyph('+'), sym('a'))); // leading
    expectTree(
      typeToken(at(op('add', sym('a'), sym('b'), sym('c')), rowc([], 2)), plus),
      op('add', sym('a'), sym('b'), null, sym('c')), // interior (seeded v1 row keeps its pending null)
    );
    // trailing: `b` splices as a valueless unit cell (b is a vocabulary unit)
    expectTree(typeSeq([s('a'), plus, s('b'), plus]), expr(sym('a'), glyph('+'), unit(null, 'b'), glyph('+')));
  });

  it('the flat glyph chain pends nothing — every next leaf splices a cell (one glyph-chasing flow end to end)', () => {
    const state = typeSeq([d('1'), plus, d('2'), plus, d('3'), plus, d('4')]);
    expectTree(state, expr(num(1), glyph('+'), num(2), glyph('+'), num(3), glyph('+'), num(4)));
    expect(state.log.length).toBe(7); // one op per token
    legal(state);
  });
});

// ——— T3: symbols and numbers are text-like tokens ———

describe('T3 — letters glue, different-type splits, digit-glue, juxtaposition, Space', () => {
  it('letters glue onto the symbol from either side at any caret offset', () => {
    // behind (the post-typing station: the in-token end of the expr's sym cell)
    expectTree(typeSeq([s('a'), s('b')]), expr(sym('ab')));
    // front: token caret at offset 0
    const front = typeToken(at(sym('ab'), tokc([], 0)), s('z'));
    expectTree(front, sym('zab'));
    expect(front.caret).toEqual(tokc([], 1));
    // interior: `a|b` of one symbol
    const mid = typeToken(at(sym('ab'), tokc([], 1)), s('z'));
    expectTree(mid, sym('azb'));
    expect(mid.caret).toEqual(tokc([], 2));
    legal(mid);
  });

  it('different-type input splits a symbol at the caret: `a|b` + `+` → a+|b (S-029)', () => {
    const state = typeToken(at(sym('ab'), tokc([], 1)), plus);
    expectTree(state, op('add', sym('a'), sym('b')));
    // 4a (OA-visual-trumps/N2): the seam right of the glyph IS b's offset 0
    expect(state.caret).toEqual(tokc([1], 0));
    legal(state);
  });

  it('digit-glue (owner amendment, supersedes S-030 A): digits join the symbol NAME wherever letters sit to their left', () => {
    // `x` + `1` → the one symbol `x1`
    expectTree(typeSeq([s('x'), d('1')]), expr(sym('x1')));
    // inside a symbol: `a|b` + `5` → the ONE symbol `a5b`
    const mid = typeToken(at(sym('ab'), tokc([], 1)), d('5'));
    expectTree(mid, sym('a5b'));
    expect(mid.caret).toEqual(tokc([], 2));
    // at the front of a symbol (no letters to the left) a digit starts a number
    const before = typeToken(at(sym('ab'), tokc([], 0)), d('5'));
    expectTree(before, imp(num(5), sym('ab')));
    // 4a (OA-token-end): the typed token's in-token end
    expect(before.caret).toEqual(tokc([0], 1));
    legal(before);
  });

  it('letters before/inside numbers juxtapose/split (S-032/S-031) — number nodes only where no symbol precedes', () => {
    // S-031 A: a letter inside a number → number·symbol·number (flat 3-cell implicit row)
    const inner = typeToken(at(num(123), tokc([], 1)), s('x'));
    expectTree(inner, imp(num(1), sym('x'), num(23)));
    // 4a (OA-token-end): the glyph-less seam after x painted at x's end already
    expect(inner.caret).toEqual(tokc([1], 1));
    legal(inner);
    // S-032: a letter before a number → the juxtaposed symbol-first pair
    const before = typeToken(at(num(123), tokc([], 0)), s('x'));
    expectTree(before, imp(sym('x'), num(123)));
    // 4a (OA-token-end): the typed x's in-token end
    expect(before.caret).toEqual(tokc([0], 1));
    // a letter after a number → the evaluating number-first pair (5x)
    const after = typeToken(at(num(5), node([])), s('x'));
    expectTree(after, imp(num(5), sym('x')));
    // 4a (OA-token-end): the typed x's in-token end (the seam painted there)
    expect(after.caret).toEqual(tokc([1], 1));
    legal(after);
  });

  it('the x3-class adjacency states: typing produces glued names, never symbol-before-number-glue', () => {
    // symbol-then-digit is ONE symbol (digit-glue), never an adjacency row
    expectTree(typeSeq([s('x'), d('3')]), expr(sym('x3')));
    // number-before-symbol evaluates
    const nx = typeSeq([d('5'), s('x')]);
    expect(isEvaluable(fromJSON(envelopeOf(nx))!)).toBe(true);
    expect(fromJSON(envelopeOf(nx))!.toMathNode().evaluate({ x: 4 })).toBe(20);
    // a letter typed before an existing number juxtaposes → symbol-before-number, refused
    const xn = typeToken(at(num(123), tokc([], 0)), s('x'));
    expectTree(xn, imp(sym('x'), num(123)));
    expect(isEvaluable(fromJSON(envelopeOf(xn))!)).toBe(false);
    // glyph-less number-before-number (Space-forced, S-098) refuses — pinned below too
  });

  it('Space inserts a node boundary: splits inside tokens, separates same-type input at edges (S-021/S-022)', () => {
    // inside a number: the S-098 forced number-number adjacency state
    const split = typeToken(at(num(12), tokc([], 1)), space);
    expectTree(split, imp(num(1), num(2)));
    expect(split.caret).toEqual(rowc([], 1));
    expect(split.log.length).toBe(1); // the split IS one op
    legal(split);
    expect(isEvaluable(fromJSON(envelopeOf(split))!)).toBe(false); // S-098: refuses while it persists
    // the seam marker renders between the two numbers
    expect(toMathML(fromJSON(envelopeOf(split))!)).toContain('integral-seam');
    // inside a symbol: two symbol nodes
    const ss = typeToken(at(sym('ab'), tokc([], 1)), space);
    expectTree(ss, imp(sym('a'), sym('b')));
    legal(ss);
    // at a token edge (2026-12-13, rec-mxlslofl-8): the gap splices in AT the
    // keypress — one logged op, caret at the gap's right end, no arming flag
    const armed1 = typeToken(at(sym('ab'), node([])), space);
    expectTree(armed1, imp(sym('ab'), null));
    expect(armed1.log.length).toBe(1);
    expect(armed1.caret).toEqual(rowc([], 2));
    // the NEXT same-type input fills the gap — the same stored state as a
    // typed juxtaposition (no glue across the gap)
    const sec = typeToken(armed1, s('c'));
    expectTree(sec, imp(sym('ab'), sym('c')));
    // continued typing glues into the new node
    const third = typeToken(sec, s('d'));
    expectTree(third, imp(sym('ab'), sym('cd')));
    legal(third);
    // Space in an expr only arms the boundary flag (no gap cell — juxtaposition
    // is plain adjacency); a digit after it splices a fresh number cell: the
    // number-number adjacency (S-098) persists and refuses evaluation
    const spaced = typeToken(typeToken(typeSeq([d('5')]), space), d('7'));
    expectTree(spaced, expr(num(5), num(7)));
    expect((typeToken(typeSeq([d('5')]), space).caret as { boundary?: true }).boundary).toBe(true);
    expect(isEvaluable(fromJSON(envelopeOf(spaced))!)).toBe(false);
    expect(toMathML(fromJSON(envelopeOf(spaced))!)).toContain('integral-seam'); // the gate-rendered seam between 5 and 7
    legal(spaced);
  });
});

// ——— 2026-12-13 testlog cluster — rec-mxlslofl-8: Space eagerly splices the gap cell ———

describe('2026-12-13 testlog cluster — rec-mxlslofl-8: Space creates the gap AT keypress (one logged op)', () => {
  it('root token edge: `abc` + Space → the boundary flag arms AT the keypress (tree + log unchanged); the next letter splices a fresh cell (rec seq 4→5)', () => {
    let st = typeSeq([s('a'), s('b'), s('c')]);
    expectTree(st, expr(sym('abc')));
    const logsBefore = st.log.length;
    st = typeToken(st, space);
    expectTree(st, expr(sym('abc'))); // no gap cell in an expr — the flag carries it
    expect(st.log.length).toBe(logsBefore); // the arming is not a logged op
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 3, boundary: true }); // armed at the token end
    legal(st);
    // the next input splices a fresh sym cell — the same stored state as a typed juxtaposition
    const filled = typeToken(st, s('z'));
    expectTree(filled, expr(sym('abc'), sym('z')));
    expect(filled.caret).toEqual(tokc([1], 1)); // rec seq 5's landing
    legal(filled);
    // undo steps the typed letter back; the space left no unit to unwind
    expectTree(undo(filled), expr(sym('abc')));
    expectTree(undo(undo(filled)), expr(sym('ab')));
  });

  it('root token start: Space at offset 0 → multiply[null, abc], caret row#1; the next letter fills the leading gap', () => {
    let st = typeToken(at(sym('abc'), tokc([], 0)), space);
    expectTree(st, imp(null, sym('abc')));
    expect(st.caret).toEqual(rowc([], 1));
    legal(st);
    st = typeToken(st, s('e'));
    expectTree(st, imp(sym('e'), sym('abc')));
    expect(st.caret).toEqual(tokc([0], 1));
    legal(st);
  });

  it('row-cell token edge in an IMPLICIT row: `5x|` + Space → multiply[5, x, null] (row-level splice), caret row#3; the next letter fills', () => {
    let st = typeToken(at(imp(num(5), sym('x')), tokc([1], 1)), space);
    expectTree(st, imp(num(5), sym('x'), null));
    expect(st.caret).toEqual(rowc([], 3));
    legal(st);
    st = typeToken(st, s('c'));
    expectTree(st, imp(num(5), sym('x'), sym('c')));
    expect(st.caret).toEqual(tokc([2], 1));
    legal(st);
  });
  // Amended 2026-12-14 (flag seq 439): in an EXPLICIT row the gap wraps the
  // edge cell into an implicit pair — a spliced null would render as the
  // glyph's pending operand. Pinned in the chunk D describe below.

  it('seam station: Space splices a pending null at the seam (the legal pair’s edge twin redirects to the same splice)', () => {
    let st = typeToken(at(imp(num(5), sym('x')), rowc([], 1)), space);
    expectTree(st, imp(num(5), null, sym('x')));
    expect(st.caret).toEqual(rowc([], 2));
    legal(st);
    st = typeToken(at(imp(num(5), sym('x')), tokc([0], 1)), space); // legalSeamRedirect → seam 1
    expectTree(st, imp(num(5), null, sym('x')));
    expect(st.caret).toEqual(rowc([], 2));
    legal(st);
  });

  it('unchanged stations: a slot token edge keeps the armed boundary; a void stays a no-op', () => {
    // frac numerator's end (a slot token edge) — the armed flag path stays
    const inSlot = typeToken(at(frac(sym('a'), num(2)), tokc(['num'], 1)), space);
    expectTree(inSlot, frac(sym('a'), num(2)));
    expect(inSlot.log.length).toBe(0);
    expect((inSlot.caret as { boundary?: true }).boundary).toBe(true);
    expectNoop(initSession(), space); // empty formula void
  });
});

// ——— T4: numbers ———

describe('T4 — digits extend, the dot states', () => {
  it('digits extend at the caret, in-token offsets included', () => {
    let state = typeSeq([d('1'), d('2')]);
    expectTree(state, expr(num(12)));
    const off = typeToken(at(num(123), tokc([], 1)), d('9'));
    expectTree(off, num(1923));
    expect(off.caret).toEqual(tokc([], 2));
    legal(off);
  });

  it('`.` joins a number as its decimal point; a second dot is a silent no-op', () => {
    const state = typeToken(at(num(5), tokc([], 1)), dot);
    expectTree(state, num(5, true));
    expect(state.caret).toEqual(tokc([], 2)); // inside the number, after the dot
    legal(state);
    expect(toMathML(fromJSON(envelopeOf(state))!)).toBe('<math><mn>5.</mn></math>');
    expectJSONRoundTrip(state);
    expectNoop(state, dot);
    // a digit completes the decimal and the flag clears
    const done = typeToken(state, d('3'));
    expectTree(done, num(5.3));
    expect(done.caret).toEqual(tokc([], 3));
    legal(done);
    // a dot inside a number (interior offset) is the decimal point there
    const inner = typeToken(at(num(123), tokc([], 1)), dot);
    expectTree(inner, num(1.23));
    expect(inner.caret).toEqual(tokc([], 2));
    legal(inner);
  });

  it('a `.` that creates a new number auto-prefixes zero — renders `0.`, caret inside after the dot (S-012/S-033)', () => {
    // from the empty formula
    const fromEmpty = typeSeq([dot]);
    expectTree(fromEmpty, expr(num(0, true)));
    expect(fromEmpty.caret).toEqual(tokc([0], 2));
    legal(fromEmpty);
    // after a symbol: `a` juxtaposed with `0.|` — the ruled S-012 example (v1 seed keeps the pair)
    const afterSym = typeToken(at(sym('a'), node([])), dot);
    expectTree(afterSym, imp(sym('a'), num(0, true)));
    expect(afterSym.caret).toEqual(tokc([1], 2));
    legal(afterSym);
    // into a pending 2D slot (the fresh slot content wraps in an expr)
    const inSlot = typeToken(at(frac(null, num(3)), { kind: 'slot', path: [], slot: 'num' }), dot);
    expectTree(inSlot, frac(expr(num(0, true)), num(3)));
    expect(inSlot.caret).toEqual(tokc(['num', 0], 2));
    legal(inSlot);
  });

  it('a digit typed next to a `0.` extends it (0.5)', () => {
    const state = typeToken(typeSeq([dot]), d('5'));
    expectTree(state, expr(num(0.5)));
    legal(state);
  });
});

// ——— T5/T10: function paren-conversion ———

describe('T5/T10 — paren conversion, bare heads, comma arg append', () => {
  it('a typed run can never end in a function name (parser-shadowed, ruling 6); `(` after a seeded matching head converts to the atomic fn cell', () => {
    // typing `sin`: the final `n` is a silent no-op — `sin` is parser-shadowed, not a legal expr sym
    const typed = typeSeq([s('s'), s('i'), s('n')]);
    expectTree(typed, expr(sym('si')));
    expect(typed.log.length).toBe(2);
    legal(typed);
    // the T5 conversion fires on a (seeded/host-built) known-function sym cell
    const state = typeToken(at(expr(sym('sin')), tokc([0], 3)), open);
    expectTree(state, expr(fn('sin', [null])));
    expect(state.caret).toEqual(rowc([0], 0)); // inside the first argument
    expect(state.log.length).toBe(1); // one op
    legal(state);
    // completing a first argument continues inside the call (the arg holds an expr)
    const filled = typeToken(state, d('3'));
    expectTree(filled, expr(fn('sin', [expr(num(3))])));
    expect(filled.caret).toEqual(tokc([0, 0, 0], 1));
    legal(filled);
  });

  it('T10: with elements to the right the head inserts BARE — no fence added', () => {
    // sin juxtaposed before a number: content stands right → bare head
    const bare = typeToken(at(imp(sym('sin'), num(5)), node([0])), open);
    expectTree(bare, imp(fn('sin', [null], false), num(5)));
    expect(bare.caret).toEqual(rowc([0], 0));
    legal(bare);
    // nothing right → the closing fence is added immediately (S-014 B)
    const closed = typeToken(at(op('add', sym('x'), sym('sin')), node([1])), open);
    expectTree(closed, op('add', sym('x'), fn('sin', [null], true)));
    expect(closed.caret).toEqual(rowc([1], 0));
    legal(closed);
  });

  it('non-matching names keep the ordinary T6 group path', () => {
    const state = typeToken(at(sym('ab'), node([])), open);
    expectTree(state, imp(sym('ab'), group(null, true)));
    expect(state.caret).toEqual({ kind: 'slot', path: [1], slot: 'child' });
    legal(state);
  });

  it('comma appends an argument cell (T5)', () => {
    const state = typeToken(at(fn('sin', [sym('a')]), node([0])), comma);
    expectTree(state, fn('sin', [sym('a'), null]));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
    expectNoop(at(op('add', sym('a'), sym('b')), rowc([], 1)), comma); // outside a call: no-op
  });
});

// ——— T6 / S-097: groups never auto-wrap; the movable close paren ———

describe('T6 — group creation, S-097 close-paren pairing, dangling fences', () => {
  it('a plain `(` is a single glyph cell with NO auto-close (v1 T6 auto-pair superseded); content to the left stays outside', () => {
    const fromEmpty = typeSeq([open]);
    expectTree(fromEmpty, expr(glyph('(')));
    expect(fromEmpty.caret).toEqual(rowc([], 1));
    legal(fromEmpty);
    // content to the left stays outside — the 5(□) juxtaposition
    const afterNum = typeToken(at(num(5), node([])), open);
    expectTree(afterNum, imp(num(5), group(null, true)));
    expect(afterNum.caret).toEqual({ kind: 'slot', path: [1], slot: 'child' });
    legal(afterNum);
  });

  it('a typed `)` completes the innermost unclosed open fence (S-097) and lands after it', () => {
    const state = typeToken(at(group(sym('x'), false), node([])), close);
    expectTree(state, group(sym('x'), true));
    // 4a: the whole-structure after-station (the ratified lone-root border)
    expect(state.caret).toEqual({ kind: 'node', path: [], side: 'right' });
    legal(state);
    // the function form restores the same call
    const fnState = typeToken(at(fn('sqrt', [sym('a')], false), node([0])), close);
    expectTree(fnState, fn('sqrt', [sym('a')], true));
    legal(fnState);
    // nested: innermost first
    const nested = typeToken(at(group(group(sym('x'), false), true), node(['child'])), close);
    expectTree(nested, group(group(sym('x'), true), true));
    legal(nested);
  });

  it('with nothing unclosed, `)` splices a literal dangling-close glyph cell — storable, renders, refused at evaluation', () => {
    const fromEmpty = typeSeq([close]);
    expectTree(fromEmpty, expr(glyph(')')));
    expect(fromEmpty.caret).toEqual(rowc([], 1));
    legal(fromEmpty);
    expect(isEvaluable(fromJSON(envelopeOf(fromEmpty))!)).toBe(false);
    const afterNum = typeToken(at(num(5), node([])), close);
    expectTree(afterNum, imp(num(5), fence()));
    legal(afterNum);
    expect(isEvaluable(fromJSON(envelopeOf(afterNum))!)).toBe(false);
  });
});

// ——— The widened pair rule + the mixed-multiply-row definition ———

describe('juxtaposition evaluation — the widened pair rule (group-before-X ruled 2026-11-08)', () => {
  it('a GROUP before X evaluates as implicit multiply, like number-before-X', () => {
    const env = imp(group(op('add', sym('a'), sym('b'))), sym('x'));
    const ast = fromJSON({ v: 1, root: env })!;
    const scope = { a: 1, b: 2, x: 4 };
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate(scope)).toBe(12);
    expect(parse('(a+b)*x').evaluate(scope)).toBe(12);
  });

  it('number-before-X evaluates; fn/unit-before-X still refuse (ruled unchanged)', () => {
    const numFirst = fromJSON({ v: 1, root: imp(num(5), sym('x')) })!;
    expect(isEvaluable(numFirst)).toBe(true);
    const fnFirst = fromJSON({ v: 1, root: imp(fn('sqrt', [num(4)]), sym('x')) })!;
    expect(isEvaluable(fnFirst)).toBe(false);
    expect(() => fnFirst.toMathNode()).toThrow(/implicit adjacency/);
    const unitFirst = fromJSON({ v: 1, root: imp({ type: 'unit', value: num(5), unit: 'mm' }, sym('x')) })!;
    expect(isEvaluable(unitFirst)).toBe(false);
  });
});

describe('mixed multiply rows — juxtaposition never shares a row with explicit glyphs', () => {
  it('explicit × after glyph-less 5x splices a flat glyph cell: `5x|` + `×` → expr[5, x, ×] (juxtaposition never shares a row with explicit glyphs — in v2 the row IS flat)', () => {
    const state = typeToken(typeSeq([d('5'), s('x')]), times);
    expectTree(state, expr(num(5), sym('x'), glyph('*')));
    expect(state.caret).toEqual(rowc([], 3));
    legal(state);
    // completing the explicit segment: 5·x·3 evaluates 30
    const filled = typeToken(state, d('3'));
    expectTree(filled, expr(num(5), sym('x'), glyph('*'), num(3)));
    expect(fromJSON(envelopeOf(filled))!.toMathNode().evaluate({ x: 2 })).toBe(30);
    legal(filled);
  });

  it('a letter after an explicit edge cell is plain adjacency: `2×3|` + `x` → expr[2, ×, 3, x]', () => {
    const state = typeToken(typeSeq([d('2'), times, d('3')]), s('x'));
    expectTree(state, expr(num(2), glyph('*'), num(3), sym('x')));
    legal(state);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate({ x: 4 })).toBe(24);
  });

  it('required pin (owner-confirmed definition): marker-carrying subrows never flatten into explicit parents — both directions', () => {
    // typing produces the flat expr row only …
    const typed = typeSeq([d('5'), s('x'), times, d('3')]);
    expectTree(typed, expr(num(5), sym('x'), glyph('*'), num(3)));
    // … and fromJSON/toJSON round-trips the nesting byte-identically —
    // the marked subrow survives as its own cell, never flattened away.
    const env = envelopeOf(typed);
    const round = toJSON(fromJSON(env)!);
    expect(j(round)).toBe(j(env));
    // a seeded explicit row with a marked cell stays nested too (identity)
    const seeded = op('multiply', imp(num(5), sym('x')), num(3));
    const seededEnv = { v: 1, root: seeded };
    expect(j(toJSON(fromJSON(seededEnv)!))).toBe(j(seededEnv));
    // the marker is what distinguishes the subrow from a flattenable chain:
    // the same cells WITHOUT the marker are a legal plain explicit row.
    const plain = op('multiply', num(5), sym('x'), num(3));
    expect(j(toJSON(fromJSON({ v: 1, root: plain })!))).toBe(j({ v: 1, root: plain }));
  });
});

// ——— 2026-12-12 follow-up: the after-flank of a glyph-less pair cell IS the pair seam (4a twin) ———

describe('operator at an after-station on an implicit pair cell wraps the PAIR (4a twin, 2026-12-12 follow-up)', () => {
  const pairPow = imp(num(50), pow(sym('mm'), num(2)));

  it('node[1]right + `+` → add[implicit{50,pow}, null] — no nesting inside the pair cell (the 50mm2+Tab bug)', () => {
    const state = typeToken(at(pairPow, { kind: 'node', path: [1], side: 'right' }), plus);
    expectTree(state, op('add', pairPow, null));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('node[1]left + `+` at the left flank of the pair’s last cell splits the pair: add[50, pow] — same spot as the token edge', () => {
    const state = typeToken(at(pairPow, { kind: 'node', path: [1], side: 'left' }), plus);
    expectTree(state, op('add', num(50), pow(sym('mm'), num(2))));
    legal(state);
  });

  it('EXPLICIT multiply rows LIFT OUT: node[1]right of `2×(3)` + `+` → add[2×(3), □] — never [2, ×, add[(3), null]] (an unfenced row inside the multiplier, hard rule 2026-12-13)', () => {
    const state = typeToken(at(op('multiply', num(2), group(num(3))), { kind: 'node', path: [1], side: 'right' }), plus);
    expectTree(state, op('add', op('multiply', num(2), group(num(3))), null));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });
});

// ——— T7: structure keys (rework session 2b-1) ———

describe('T7 — the fraction key `/` creates a fraction over the preceding node', () => {
  it('`a+b|` grabs only b: add[a, frac(b, □)], caret at the denominator slot start (S-019)', () => {
    const state = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 2)), { t: 'divide' });
    expectTree(state, op('add', sym('a'), frac(sym('b'), null)));
    expect(state.caret).toEqual(slotc([1], 'den'));
    expect(state.log.length).toBe(1);
    legal(state);
  });

  it('`(a+b)|` grabs the whole group — the owner’s T7 example', () => {
    const state = typeToken(at(group(op('add', sym('a'), sym('b'))), node([])), { t: 'divide' });
    expectTree(state, frac(group(op('add', sym('a'), sym('b'))), null));
    expect(state.caret).toEqual(slotc([], 'den'));
    legal(state);
  });

  it('`a|` whole-token grab: frac(a, □), caret in the denominator (S-019); typing continues into the slot (expr-wrapped)', () => {
    let state = typeToken(at(sym('a'), node([])), { t: 'divide' });
    expectTree(state, frac(sym('a'), null));
    expect(state.caret).toEqual(slotc([], 'den'));
    legal(state);
    state = typeToken(state, s('b'));
    expectTree(state, frac(sym('a'), expr(sym('b'))));
    // 4a (OA-token-end): the typed b's in-token end
    expect(state.caret).toEqual(tokc(['den', 0], 1));
    legal(state);
  });

  it('no preceding node — empty formula: the empty fraction, both slots □, caret in the numerator (S-025 A derived reading)', () => {
    const state = typeToken(initSession(), { t: 'divide' });
    expectTree(state, frac(null, null));
    expect(state.caret).toEqual(slotc([], 'num'));
    legal(state);
  });

  it('no preceding node — dangling operator `a+|`: the empty fraction fills the pending operand (S-025 A)', () => {
    // both caret readings of the dangling plus: the void ON the null cell, the seam past it
    const voidCell = typeToken(at(op('add', sym('a'), null), rowc([], 1)), { t: 'divide' });
    expectTree(voidCell, op('add', sym('a'), frac(null, null)));
    expect(voidCell.caret).toEqual(slotc([1], 'num'));
    legal(voidCell);
    const seam = typeToken(at(op('add', sym('a'), null), rowc([], 2)), { t: 'divide' });
    expectTree(seam, op('add', sym('a'), frac(null, null)));
    expect(seam.caret).toEqual(slotc([1], 'num'));
    legal(seam);
  });

  it('row start `|a+b`: the empty fraction juxtaposes before the first cell, caret in its numerator', () => {
    const state = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 0)), { t: 'divide' });
    expectTree(state, op('add', imp(frac(null, null), sym('a')), sym('b')));
    expect(state.caret).toEqual(slotc([0, 0], 'num'));
    legal(state);
  });

  it('mid-token split — the uniform reading (owner ruling 2026-11-09): `12|3` + `/` → frac(12, 3), caret before the 3 in the denominator (the after-the-slash position)', () => {
    const state = typeToken(at(num(123), tokc([], 1)), { t: 'divide' });
    expectTree(state, frac(num(1), num(23)));
    expect(state.caret).toEqual(tokc(['den'], 0));
    legal(state);
  });

  it('offset 0 — the uniform reading’s left edge: `|123` + `/` → frac(□, 123), caret before the content in the denominator', () => {
    const state = typeToken(at(num(123), tokc([], 0)), { t: 'divide' });
    expectTree(state, frac(null, num(123)));
    expect(state.caret).toEqual(tokc(['den'], 0));
    legal(state);
  });

  it('op rows are transparent at their flanks: `a+b·c|` + `/` grabs c (the immediately preceding node)', () => {
    const state = typeToken(
      at(op('add', sym('a'), op('multiply', sym('b'), sym('c'))), rowc([], 2)),
      { t: 'divide' },
    );
    expectTree(state, op('add', sym('a'), op('multiply', sym('b'), frac(sym('c'), null))));
    expect(state.caret).toEqual(slotc([1, 1], 'den'));
    legal(state);
  });
});

describe('T7 — the power key `^` creates a power over the preceding node', () => {
  it('`a|` → pow(a, □), caret at the exponent slot start (S-018)', () => {
    let state = typeToken(at(sym('a'), node([])), { t: 'pow' });
    expectTree(state, pow(sym('a'), null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
    state = typeToken(state, d('2'));
    expectTree(state, pow(sym('a'), expr(num(2)))); // the fresh slot content wraps in an expr
    // 4a re-pin (OA-token-end): the typed 2's in-token end — never a
    // whole-node caret (the state that painted at the element's LEFT edge)
    expect(state.caret).toEqual(tokc(['exp', 0], 1));
    legal(state);
  });

  it('`a+b|` grabs only b; `(a+b)|` grabs the whole group', () => {
    const seam = typeToken(at(op('add', sym('a'), sym('b')), rowc([], 2)), { t: 'pow' });
    expectTree(seam, op('add', sym('a'), pow(sym('b'), null)));
    expect(seam.caret).toEqual(slotc([1], 'exp'));
    legal(seam);
    const whole = typeToken(at(group(op('add', sym('a'), sym('b'))), node([])), { t: 'pow' });
    expectTree(whole, pow(group(op('add', sym('a'), sym('b'))), null));
    expect(whole.caret).toEqual(slotc([], 'exp'));
    legal(whole);
  });

  it('no preceding node — empty formula: pow(□, □), caret in the exponent (the 2b-1 derived reading)', () => {
    const state = typeToken(initSession(), { t: 'pow' });
    expectTree(state, pow(null, null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
  });

  it('no preceding node — dangling operator `a+|`: pow(□, □) fills the pending operand, caret in the exponent', () => {
    const voidCell = typeToken(at(op('add', sym('a'), null), rowc([], 1)), { t: 'pow' });
    expectTree(voidCell, op('add', sym('a'), pow(null, null)));
    expect(voidCell.caret).toEqual(slotc([1], 'exp'));
    legal(voidCell);
  });

  it('mid-token split — the uniform reading: `a|bc` + `^` → pow(a, bc), caret at bc’s start in the exponent; `|bc` → pow(□, bc)', () => {
    const mid = typeToken(at(sym('abc'), tokc([], 1)), { t: 'pow' });
    expectTree(mid, pow(sym('a'), sym('bc')));
    expect(mid.caret).toEqual(tokc(['exp'], 0));
    legal(mid);
    const leftEdge = typeToken(at(sym('bc'), tokc([], 0)), { t: 'pow' });
    expectTree(leftEdge, pow(null, sym('bc')));
    expect(leftEdge.caret).toEqual(tokc(['exp'], 0));
    legal(leftEdge);
  });
});

describe('HARD RULE 2026-12-12 — a pow base is never a multi-glyph node: a valued unit splits, the value stays outside the exponent', () => {
  const unit50mm: NodeJson = { type: 'unit', value: num(50), unit: 'mm' };
  const mm2 = pow(sym('mm'), num(2));

  it('root valued unit, in-token end: `50mm|` + `^` → imp(50, pow(mm, □)), caret in the exponent; one op, undo restores the unit', () => {
    const split = typeToken(at(unit50mm, tokc([], 2)), { t: 'pow' });
    expectTree(split, imp(num(50), pow(sym('mm'), null)));
    expect(split.caret).toEqual(slotc([1], 'exp'));
    legal(split);
    expect(split.log.length).toBe(1);
    const back = undo(split);
    expectTree(back, unit50mm);
    legal(back);
    const full = typeToken(split, d('2'));
    expectTree(full, imp(num(50), pow(sym('mm'), expr(num(2))))); // the typed exponent wraps in an expr
    expect(full.caret).toEqual(tokc([1, 'exp', 0], 1));
    legal(full);
    expect(isEvaluable(fromJSON(envelopeOf(full))!)).toBe(true);
    expect(toMathML(fromJSON(envelopeOf(full))!)).toBe(
      '<math><mrow><mn>50</mn><msup><mi>mm</mi><mrow><mn>2</mn></mrow></msup></mrow></math>',
    );
  });

  it('evaluation pin: 50mm² + 50mm² folds to 100 mm^2 (the old pow(unit{50,mm},2) shape squared the value → 5000 mm^2)', () => {
    const env = fromJSON({ v: 1, root: op('add', imp(num(50), mm2), imp(num(50), mm2)) });
    const res = (env!.toMathNode() as unknown as { compile(): { evaluate(): unknown } }).compile().evaluate() as {
      toString(): string;
    };
    expect(res.toString()).toBe('100 mm^2');
  });

  it('seam grab inside an EXPLICIT row nests the pair — `x+50mm|` + `^` → add(x, imp(50, pow(mm,□))): the + must not eat the value', () => {
    const state = typeToken(at(op('add', sym('x'), unit50mm), rowc([], 2)), { t: 'pow' });
    expectTree(state, op('add', sym('x'), imp(num(50), pow(sym('mm'), null))));
    expect(state.caret).toEqual(slotc([1, 1], 'exp'));
    legal(state);
  });

  it('seam grab inside an IMPLICIT row splices flat — imp(a, 50mm|) + `^` → imp(a, 50, pow(mm,□))', () => {
    const state = typeToken(at(imp(sym('a'), unit50mm), rowc([], 2)), { t: 'pow' });
    expectTree(state, imp(sym('a'), num(50), pow(sym('mm'), null)));
    expect(state.caret).toEqual(slotc([2], 'exp'));
    legal(state);
  });

  it('unit inside a structure slot: frac num = 50mm, `^` at its end → the num slot becomes imp(50, pow(mm,□))', () => {
    const state = typeToken(at(frac(unit50mm, null), tokc(['num'], 2)), { t: 'pow' });
    expectTree(state, frac(imp(num(50), pow(sym('mm'), null)), null));
    expect(state.caret).toEqual(slotc(['num', 1], 'exp'));
    legal(state);
  });

  it('illegal-pair gap edge (dogfood cluster): the valued unit collapses WITH the split — imp(50mm, 2|) + `^` at the 2’s start', () => {
    const state = typeToken(at(imp(unit50mm, num(2)), tokc([1], 0)), { t: 'pow' });
    expectTree(state, imp(num(50), pow(sym('mm'), num(2))));
    expect(state.caret).toEqual(tokc([1, 'exp'], 0));
    legal(state);
  });

  it('a VALUELESS unit still grabs whole — the □ form stays: pow(unit{□,mm}, □)', () => {
    const state = typeToken(at({ type: 'unit', value: null, unit: 'mm' }, tokc([], 2)), { t: 'pow' });
    expectTree(state, pow({ type: 'unit', value: null, unit: 'mm' }, null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
  });

  it('division still takes the whole product: `50mm|` + `/` → frac(unit{50,mm}, □) — only the exponent splits', () => {
    const state = typeToken(at(unit50mm, tokc([], 2)), { t: 'divide' });
    expectTree(state, frac(unit50mm, null));
    expect(state.caret).toEqual(slotc([], 'den'));
    legal(state);
  });

  it('parens stay the only way to exponentiate a product: `(50mm)|` + `^` → pow(group(…), □) — one node', () => {
    const g = group(imp(num(50), sym('mm')));
    const state = typeToken(at(g, node([])), { t: 'pow' });
    expectTree(state, pow(g, null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
  });

  it('a subscript is one glyph group (msub) and grabs whole: `x₁|` + `^` → pow(sub, □)', () => {
    const sub: NodeJson = { type: 'sub', base: 'x', sub: '1' };
    const state = typeToken(at(sub, node([])), { t: 'pow' });
    expectTree(state, pow(sub, null));
    legal(state);
  });
});

describe('exponent nesting (chunk 2 breakout REVERTED 2026-12-13 per owner: no operator breakout at the exponent right edge)', () => {
  const p23 = pow(num(2), num(3));

  it('`2^3|` + `+` -> pow(2, add[3, []]) — the glyph stays INSIDE the exponent; one op, undo restores the pow', () => {
    const state = typeToken(at(p23, tokc(['exp'], 1)), plus);
    expectTree(state, pow(num(2), op('add', num(3), null)));
    expect(state.caret).toEqual(rowc(['exp'], 1));
    legal(state);
    expect(state.log.length).toBe(1);
    const back = undo(state);
    expectTree(back, p23);
    legal(back);
  });

  it('typed `2^3+4` -> pow(2, expr[3,+,4]) and evaluates to 128 — the nested editor reading (owner ruling 2026-12-13: the editor nests, deliberately diverging from the mathjs TEXT parse 12)', () => {
    const state = typeSeq([d('2'), { t: 'pow' }, d('3'), plus, d('4')]);
    expectTree(state, expr(pow(expr(num(2)), expr(num(3), glyph('+'), num(4)))));
    legal(state);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate()).toBe(128);
  });

  it('`*` and `-` nest the same way: `2^3*4` -> pow(2, expr[3,*,4]) = 2^12, `2^3-4` -> pow(2, expr[3,-,4])', () => {
    const mul = typeSeq([d('2'), { t: 'pow' }, d('3'), times, d('4')]);
    expectTree(mul, expr(pow(expr(num(2)), expr(num(3), glyph('*'), num(4)))));
    expect(fromJSON(envelopeOf(mul))!.toMathNode().evaluate()).toBe(4096);
    const sub = typeSeq([d('2'), { t: 'pow' }, d('3'), minus, d('4')]);
    expectTree(sub, expr(pow(expr(num(2)), expr(num(3), glyph('-'), num(4)))));
    expect(fromJSON(envelopeOf(sub))!.toMathNode().evaluate()).toBe(0.5);
  });

  it('exp content row END seam nests: 2^(3x|) + -> pow(2, add[imp(3,x), []])', () => {
    const state = typeToken(at(pow(num(2), imp(num(3), sym('x'))), rowc(['exp'], 2)), plus);
    expectTree(state, pow(num(2), op('add', imp(num(3), sym('x')), null)));
    expect(state.caret).toEqual(rowc(['exp'], 1));
    legal(state);
  });

  it('exp content TOKEN end nests — implicit row (3x|) and explicit row (3+4|) alike', () => {
    const impEnd = typeToken(at(pow(num(2), imp(num(3), sym('x'))), tokc(['exp', 1], 1)), plus);
    expectTree(impEnd, pow(num(2), op('add', imp(num(3), sym('x')), null)));
    legal(impEnd);
    const expEnd = typeToken(at(pow(num(2), op('add', num(3), num(4))), tokc(['exp', 1], 1)), plus);
    expectTree(expEnd, pow(num(2), op('add', num(3), num(4), null))); // same-op flat chain inside the exp
    legal(expEnd);
  });

  it('after-station on a group filling the exp nests: 2^((3+4)) node + -> pow(2, add[group, []])', () => {
    const g = group(op('add', num(3), num(4)));
    const state = typeToken(at(pow(num(2), g), node(['exp'])), plus);
    expectTree(state, pow(num(2), op('add', g, null)));
    legal(state);
  });

  it('the exp row trailing pending cell keeps the same-op flat chain: 2^(3+|) + -> pow(2, add[3, [], []])', () => {
    const state = typeToken(at(pow(num(2), op('add', num(3), null)), rowc(['exp'], 1)), plus);
    expectTree(state, pow(num(2), op('add', num(3), null, null)));
    expect(state.caret).toEqual(rowc(['exp'], 2));
    legal(state);
  });

  it('nested exponents nest inward: 2^3^4| + -> pow(2, pow(3, add[4, []])); typed `2^3^4+5` -> pow(2, pow(3, add(4,5)))', () => {
    const state = typeToken(at(pow(num(2), pow(num(3), num(4))), tokc(['exp', 'exp'], 1)), plus);
    expectTree(state, pow(num(2), pow(num(3), op('add', num(4), null))));
    legal(state);
    const typed = typeSeq([d('2'), { t: 'pow' }, d('3'), { t: 'pow' }, d('4'), plus, d('5')]);
    expectTree(typed, expr(pow(expr(num(2)), expr(pow(expr(num(3)), expr(num(4), glyph('+'), num(5)))))));
    expect(fromJSON(envelopeOf(typed))!.toMathNode().evaluate()).toBe(Math.pow(2, Math.pow(3, 9)));
  });

  it('pow as a pair cell nests inside the pair exponent: 5*2^3| + -> imp(5, pow(2, add[3, []]))', () => {
    const state = typeToken(at(imp(num(5), p23), tokc([1, 'exp'], 1)), plus);
    expectTree(state, imp(num(5), pow(num(2), op('add', num(3), null))));
    legal(state);
  });

  it('an INTERIOR exp seam stays inside the exponent: 2^(3|x) + -> pow(2, add(3,x))', () => {
    const state = typeToken(at(pow(num(2), imp(num(3), sym('x'))), rowc(['exp'], 1)), plus);
    expectTree(state, pow(num(2), op('add', num(3), sym('x'))));
    legal(state);
  });

  it('an EMPTY exponent slot keeps the void natural-continue (no right edge yet): 2^| + -> pow(2, expr[+]) — the glyph lands in the expr-wrapped slot', () => {
    const state = typeToken(at(pow(num(2), null), slotc([], 'exp')), plus);
    expectTree(state, pow(num(2), expr(glyph('+'))));
    expect(state.caret).toEqual(rowc(['exp'], 1));
    legal(state);
  });

  it('`^` at the exp right edge still nests right-associative: 2^3| + `^` -> pow(2, pow(3, []))', () => {
    const state = typeToken(at(p23, tokc(['exp'], 1)), { t: 'pow' });
    expectTree(state, pow(num(2), pow(num(3), null)));
    expect(state.caret).toEqual(slotc(['exp'], 'exp'));
    legal(state);
  });

  it('the frac DEN right edge is out of scope and unchanged: 1/2| + -> frac(1, add(2, []))', () => {
    const state = typeToken(at(frac(num(1), num(2)), tokc(['den'], 1)), plus);
    expectTree(state, frac(num(1), op('add', num(2), null)));
    legal(state);
  });
});

describe('HARD RULE sweep (chunk 2, 2026-12-12) — no typed path produces a multi-node pow base without parens', () => {
  it('gap grab over a ROW cell splits at the row’s right edge: imp(imp(a,b), 3) gap + `^` → imp(a, pow(b, 3)) — never pow{imp(a,b), 3}', () => {
    const state = typeToken(at(imp(imp(sym('a'), sym('b')), num(3)), tokc([1], 0)), { t: 'pow' });
    expectTree(state, imp(sym('a'), pow(sym('b'), num(3))));
    expect(state.caret).toEqual(tokc([1, 'exp'], 0));
    legal(state);
    expect(state.log.length).toBe(1);
    const back = undo(state);
    expectTree(back, imp(imp(sym('a'), sym('b')), num(3)));
    legal(back);
  });

  it('gap grab over a multi-cell row keeps a multi-cell prefix as a row sibling: imp(imp(a,b,c), 3) gap + `^` → imp(imp(a,b), pow(c, 3))', () => {
    const state = typeToken(at(imp(imp(sym('a'), sym('b'), sym('c')), num(3)), tokc([1], 0)), { t: 'pow' });
    expectTree(state, imp(imp(sym('a'), sym('b')), pow(sym('c'), num(3))));
    expect(state.caret).toEqual(tokc([1, 'exp'], 0));
    legal(state);
  });

  it('property: seeded random typing+movement sequences never build an unfenced multi-node pow base or multiply operand; every intermediate state passes the fromJSON gate with a resolving caret', () => {
    // Deterministic PRNG (mulberry32) — no new dependency, byte-stable runs.
    const rng = (seed: number): (() => number) => {
      let a = seed >>> 0;
      return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    const alphabet: readonly TypedToken[] = [
      d('1'), d('2'), d('3'), s('a'), s('b'), plus, minus, times,
      { t: 'pow' }, { t: 'divide' }, open, close, space, dot, { t: 'assign' },
    ];
    const moves = ['left', 'right', 'up', 'down'] as const;
    const rand = rng(0x20261213);
    for (let seq = 0; seq < 400; seq += 1) {
      let state = initSession();
      const tokens: string[] = [];
      for (let step = 0; step < 14; step += 1) {
        // ~1 in 3 steps is a caret movement, not a typed token (sneaky stations).
        if (rand() < 0.35) {
          const dir = moves[Math.floor(rand() * moves.length)];
          tokens.push(`move:${dir}`);
          state = applyOp(state, { op: 'move', dir });
        } else {
          const token = alphabet[Math.floor(rand() * alphabet.length)];
          tokens.push(j(token));
          state = typeToken(state, token);
        }
        const env = envelopeOf(state);
        expect(caretResolvesIn(env, state.caret), `caret resolves after ${tokens.join(' ')}`).toBe(true);
        expect(() => initSession(env), `fromJSON gate after ${tokens.join(' ')}`).not.toThrow();
        expect(unfencedOperandViolation(env.root, 'root'), `no unfenced operand after ${tokens.join(' ')}`).toBeNull();
      }
    }
  });
});

describe('OPERAND HARD RULES (2026-12-13, owner ruling) — no unfenced multi-node pow base or multiply operand, on ANY path', () => {
  it('fromJSON REJECTS the cheat shapes at the contract boundary (stored docs / reseeds)', () => {
    const g = group(imp(num(5), sym('x')));
    // the testlog rec-mxlk6c42-0 shape: pow{add[group, 5], 2}
    expect(() => fromJSON({ v: 1, root: pow(op('add', g, num(5)), num(2)) })).toThrowError(/pow base must be a single node/);
    // legacy op-pow with a row base
    expect(() => fromJSON({ v: 1, root: op('pow', op('add', num(2), num(3)), num(4)) })).toThrowError(/pow base must be a single node/);
    // 2+3*4 = 20 cheat: multiply with an add row operand
    expect(() => fromJSON({ v: 1, root: op('multiply', op('add', num(2), num(3)), num(4)) })).toThrowError(/multiply operand must be a single node/);
    // 50mm^2 cheat: valued unit as pow base
    expect(() => fromJSON({ v: 1, root: pow({ type: 'unit', value: num(50), unit: 'mm' }, num(2)) })).toThrowError(/valued unit/);
    // the imp-row pow base
    expect(() => fromJSON({ v: 1, root: pow(imp(num(5), sym('x')), num(2)) })).toThrowError(/pow base must be a single node/);
  });

  it('fromJSON ACCEPTS the legal shapes: fenced group base, valueless unit base, implicit subrow operand, frac base, legacy op-pow of a single node', () => {
    const g = group(imp(num(5), sym('x')));
    expect(() => fromJSON({ v: 1, root: pow(g, num(2)) })).not.toThrow();
    expect(() => fromJSON({ v: 1, root: pow({ type: 'unit', value: null, unit: 'mm' }, num(2)) })).not.toThrow();
    expect(() => fromJSON({ v: 1, root: op('multiply', num(2), imp(num(5), sym('x'))) })).not.toThrow();
    expect(() => fromJSON({ v: 1, root: pow(frac(num(1), num(2)), num(2)) })).not.toThrow();
    expect(() => fromJSON({ v: 1, root: op('pow', sym('x'), num(2)) })).not.toThrow();
    // head-less rebind pair (dangling fence) is not a product: exempt
    expect(() => fromJSON({ v: 1, root: imp(op('add', sym('a'), sym('b')), fence()) })).not.toThrow();
  });

  it('testlog rec-mxlk6c42-0 repro (v2 shapes): `(5x)` + `^2` — the CLOSED paren span grabs whole as the pow base; the walk rides base→exp; `+` at the base end stays INSIDE the single base cell, never an unfenced multi-node base', () => {
    let state = typeSeq([open, d('5'), s('x'), close]);
    state = applyOp(state, { op: 'move', dir: 'right' }); // row end: N3, stays
    state = typeToken(state, { t: 'pow' });
    state = typeToken(state, d('2'));
    // the closed paren span is the ONE legal multi-unit pow base (one expr cell)
    const built = expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), expr(num(2))));
    expectTree(state, built);
    expect(state.caret).toEqual(tokc([0, 'exp', 0], 1));
    state = applyOp(state, { op: 'move', dir: 'left' });
    state = applyOp(state, { op: 'move', dir: 'left' });
    state = applyOp(state, { op: 'move', dir: 'right' });
    // → out of the fenced base rides the base→exp edge straight into the exponent
    expect(state.caret).toEqual({ kind: 'token', path: [0, 'exp', 0], index: 0 });
    // typing at the base expr's end stays INSIDE the base cell — the base is one
    // expr cell, so no unfenced multi-node base can ever form (hard rule holds structurally)
    const atBaseEnd = at(built, rowc([0, 'base'], 4));
    const afterPlus = typeToken(atBaseEnd, plus);
    expectTree(afterPlus, expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')'), glyph('+')), expr(num(2)))));
    expect(afterPlus.caret).toEqual(rowc([0, 'base'], 5));
    legal(afterPlus);
    // and the `+5` at the exponent start splices into the exponent, not the base
    const atExpStart = at(built, tokc([0, 'exp', 0], 0));
    const expPlus = typeToken(atExpStart, plus);
    expectTree(expPlus, expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), expr(glyph('+'), num(2)))));
    legal(expPlus);
  });

  it('pow base flank + `*` also no-ops (mul inside the base would be an unfenced multi-node base)', () => {
    const built = pow(group(imp(num(5), sym('x'))), num(2));
    const state = typeToken(at(built, { kind: 'node', path: ['base'], side: 'right' }), times);
    expectTree(state, built); // unchanged no-op
    legal(state);
  });

  it('`2+3` row-end seam + `*` → add[2, mul(3, □)] — the 14 reading; completing with 4 evaluates 14, NEVER 20', () => {
    const state = typeToken(at(op('add', num(2), num(3)), rowc([], 2)), times);
    expectTree(state, op('add', num(2), op('multiply', num(3), null)));
    expect(state.caret).toEqual(rowc([1], 1));
    legal(state);
    const filled = typeToken(state, d('4'));
    expectTree(filled, op('add', num(2), op('multiply', num(3), num(4))));
    expect(fromJSON(envelopeOf(filled))!.toMathNode().evaluate()).toBe(14);
    legal(filled);
  });

  it('`*` at the row START of `2+3` → add[mul(□,2), 3] — the left-edge mirror', () => {
    const state = typeToken(at(op('add', num(2), num(3)), rowc([], 0)), times);
    expectTree(state, op('add', op('multiply', null, num(2)), num(3)));
    expect(state.caret).toEqual(rowc([0], 0));
    legal(state);
  });

  it('`*` at an interior seam of `2+3+4` → add[2, mul(3,□), 4] — flat, no segment row as operand', () => {
    const state = typeToken(at(op('add', num(2), num(3), num(4)), rowc([], 2)), times);
    expectTree(state, op('add', num(2), op('multiply', num(3), null), num(4)));
    expect(state.caret).toEqual(rowc([1], 1));
    legal(state);
  });

  it('container-cell flank grabs stay legal: add[2, (3)] node{[1]}right + `*` → add[2, mul((3), □)] (a group operand wraps whole — fenced); + `+` nests in the add row (add operands are unrestricted)', () => {
    const seed = op('add', num(2), group(num(3)));
    const right = typeToken(at(seed, { kind: 'node', path: [1], side: 'right' }), times);
    expectTree(right, op('add', num(2), op('multiply', group(num(3)), null)));
    expect(right.caret).toEqual(rowc([1], 1));
    legal(right);
    const plusState = typeToken(at(seed, { kind: 'node', path: [1], side: 'right' }), plus);
    expectTree(plusState, op('add', num(2), op('add', group(num(3)), null)));
    legal(plusState);
  });

  it('cell-of-multiply flank: mul[2,(3)] node[1]right + `*` extends the row flat (mul[2,(3),□]); + `+` lifts out (add[mul(2,(3)), □])', () => {
    const seed = op('multiply', num(2), group(num(3)));
    const flat = typeToken(at(seed, { kind: 'node', path: [1], side: 'right' }), times);
    expectTree(flat, op('multiply', num(2), group(num(3)), null));
    expect(flat.caret).toEqual(rowc([], 2));
    legal(flat);
    const lifted = typeToken(at(seed, { kind: 'node', path: [1], side: 'right' }), plus);
    expectTree(lifted, op('add', seed, null));
    legal(lifted);
  });

  it('testlog rec-mxlrvbn0-1 repro — a token edge in an explicit multiply cell is the cell flank’s twin: `5N×m|` + `+` lifts out to add[mul(5N,m), □] (was a contract-rejected silent noop); `−` lifts out too, the left edge wraps before-side, a nested multiply row lifts out in place, and `*` still extends flat', () => {
    const unit5N: NodeJson = { type: 'unit', value: num(5), unit: 'N' };
    const seed = op('multiply', unit5N, sym('m'));
    const end = typeToken(at(seed, tokc([1], 1)), plus);
    expectTree(end, op('add', seed, null));
    expect(end.caret).toEqual(rowc([], 1));
    legal(end);
    const sub = typeToken(at(seed, tokc([1], 1)), minus);
    expectTree(sub, op('subtract', seed, null));
    legal(sub);
    const head = typeToken(at(seed, tokc([1], 0)), plus);
    expectTree(head, op('add', null, seed));
    legal(head);
    const nested = op('add', num(2), op('multiply', num(3), sym('x')));
    const lifted = typeToken(at(nested, tokc([1, 1], 1)), plus);
    expectTree(lifted, op('add', num(2), op('add', op('multiply', num(3), sym('x')), null)));
    expect(lifted.caret).toEqual(rowc([1], 1));
    legal(lifted);
    const flat = typeToken(at(seed, tokc([1], 1)), times);
    expectTree(flat, op('multiply', unit5N, sym('m'), null));
    expect(flat.caret).toEqual(rowc([], 2));
    legal(flat);
  });

  it('parens still fence: `(5x)` + `^` + `2` → pow{expr[(,5,x,)] , expr[2]} — the ONE legal multi-unit base (a closed paren span grabs whole)', () => {
    let state = typeSeq([open, d('5'), s('x'), close]);
    state = applyOp(state, { op: 'move', dir: 'right' });
    state = typeToken(state, { t: 'pow' });
    state = typeToken(state, d('2'));
    expectTree(state, expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), expr(num(2)))));
    legal(state);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate({ x: 3 })).toBe(225);
  });

  it('`2*5x` typed is the flat expr row [2, ×, 5, x] (juxtaposition is plain adjacency; mathjs precedence at projection): evaluates 2*5*x', () => {
    const state = typeSeq([d('2'), times, d('5'), s('x')]);
    expectTree(state, expr(num(2), glyph('*'), num(5), sym('x')));
    legal(state);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate({ x: 4 })).toBe(40);
  });
});

// ——— 2026-12-13 testlog cluster 2 (integral-testlog-cluster-2026-12-13T13-47-41-456Z) ———

describe('2026-12-13 testlog cluster 2 — rec-mxlw8pmu-1: the pow base token’s offset-0 edge re-dispatches to the pow cell’s left seam (digit / BS / operator all fire there)', () => {
  // add[5, x^2], caret at the base token's left edge — the recording's seq-0 state
  const seed = () => op('add', num(5), pow(sym('x'), num(2)));
  const base0 = tokc([1, 'base'], 0);

  it('reachability: ArrowRight from after the 5 lands at tok [1,"base"] @0 (the cell flank was retired in chunk 2)', () => {
    const st = at(seed(), tokc([0], 1));
    const moved = applyOp(st, { op: 'move', dir: 'right' });
    expect(moved.caret).toEqual(base0);
  });

  it('recording replay: `5` → add[5, 5·x²] (only the x is squared); `+` → flat add[5, □, x²]; BS → the `+` glyph bonds 5 and x² into an implicit pair', () => {
    // seq 1: digit at the base token's left edge — juxtaposes BEFORE the pow cell
    const five = typeToken(at(seed(), base0), d('5'));
    expectTree(five, op('add', num(5), imp(num(5), pow(sym('x'), num(2)))));
    legal(five);
    // seq 3: operator at the base token's left edge — the same-op flat splice at the seam
    const plusSt = typeToken(at(seed(), base0), plus);
    expectTree(plusSt, op('add', num(5), null, pow(sym('x'), num(2))));
    legal(plusSt);
    // seq 2: BS at the base token's left edge — the row seam's binding glyph deletes
    const bs = backspace(at(seed(), base0));
    expectTree(bs, imp(num(5), pow(sym('x'), num(2))));
    legal(bs);
  });

  it('guards: the base token’s RIGHT edge is untouched (digit glues into the base name, `+` stays the T7 contract-noop); a lone-root pow base@0 has no seam and keeps the in-token behavior', () => {
    const seedState = seed();
    const rightDigit = typeToken(at(seedState, tokc([1, 'base'], 1)), d('5'));
    expectTree(rightDigit, op('add', num(5), pow(sym('x5'), num(2)))); // digit-glue, unchanged control
    const rightPlus = typeToken(at(seedState, tokc([1, 'base'], 1)), plus);
    expectTree(rightPlus, seedState); // T7: contract-rejected silent no-op
    const lone = at(pow(sym('x'), num(2)), tokc(['base'], 0));
    const loneDigit = typeToken(lone, d('5'));
    expectTree(loneDigit, pow(sym('x'), num(2))); // unchanged silent no-op — no cell seam to redirect to
    expect(backspace(lone)).toBe(lone); // D4 pattern
  });
});

describe('T7 — undo: one structure key = one log entry (U2/S-083); redo mirrors', () => {
  it('undo unwinds the whole creation including the grab — `b` back in the row, caret restored; redo re-applies', () => {
    const seed = op('add', sym('a'), sym('b'));
    const caret = rowc([], 2);
    const state = typeToken(at(seed, caret), { t: 'divide' });
    expect(state.log.length).toBe(1);
    const back = undo(state);
    expectTree(back, seed);
    expect(back.caret).toEqual(caret);
    legal(back);
    const again = redo(back);
    expectTree(again, op('add', sym('a'), frac(sym('b'), null)));
    expect(again.caret).toEqual(slotc([1], 'den'));
    legal(again);
  });

  it('undo unwinds a mid-token split: the unsplit token AND its in-token caret return byte-exactly (S-083 pattern)', () => {
    const state = typeToken(at(num(123), tokc([], 1)), { t: 'divide' });
    const back = undo(state);
    expectTree(back, num(123));
    expect(back.caret).toEqual(tokc([], 1));
    legal(back);
  });
});

describe('T7 render pins: every structure-key state renders its □ slots (S-018/S-019/S-025/S-027)', () => {
  it('the string renderer paints □ for each created empty slot — the DOM parity pin covers the builder', () => {
    const den = typeToken(at(sym('a'), node([])), { t: 'divide' });
    expect(toMathML(fromJSON(envelopeOf(den))!)).toBe('<math><mfrac><mi>a</mi><mi>□</mi></mfrac></math>');
    const exp = typeToken(at(sym('a'), node([])), { t: 'pow' });
    expect(toMathML(fromJSON(envelopeOf(exp))!)).toBe('<math><msup><mi>a</mi><mi>□</mi></msup></math>');
    const emptyFrac = typeToken(initSession(), { t: 'divide' });
    expect(toMathML(fromJSON(envelopeOf(emptyFrac))!)).toBe('<math><mfrac><mi>□</mi><mi>□</mi></mfrac></math>');
    const emptyPow = typeToken(at(op('add', sym('a'), null), rowc([], 1)), { t: 'pow' });
    expect(toMathML(fromJSON(envelopeOf(emptyPow))!)).toContain('<msup><mi>□</mi><mi>□</mi></msup>');
  });
});

// ——— Rejections are silent no-ops ———

describe('the standing rejection pattern: rejected keys are silent no-ops', () => {
  it('second dot in a number (S-013), comma outside any call, Space in a void', () => {
    expectNoop(at(num(5.5), tokc([], 3)), dot);
    expectNoop(at(op('add', sym('a'), sym('b')), rowc([], 1)), comma);
    expectNoop(initSession(), space);
    expectNoop(initSession(), comma);
  });
});

// ——— One op per typed token; undo steps one token back ———

describe('discipline: one typed token = one op = one undo step; movement never logs', () => {
  it('a long mixed sequence logs at most one op per token (2026-12-15: in an expr a Space only arms the boundary — it never logs; a Space in a void still never logs — pinned above)', () => {
    const flow: TypedToken[] = [d('5'), plus, s('x'), space, s('y'), times, open, d('2'), close];
    let state = initSession();
    let ops = 0;
    for (const t of flow) {
      const before = state.log.length;
      state = typeToken(state, t);
      const grown = state.log.length - before;
      expect(grown).toBeLessThanOrEqual(1);
      ops += grown;
      // every intermediate state is fromJSON-legal with a resolving caret
      legal(state);
    }
    expect(ops).toBe(flow.length - 1); // the Space inside the expr logs nothing (boundary flag only)
    expect(state.log.length).toBe(ops);
  });

  it('undo steps one typed token back, byte-exactly (tree + caret)', () => {
    const flow: TypedToken[] = [d('5'), plus, s('x'), times, d('2')];
    const states: EditingState[] = [];
    let state = initSession();
    states.push(state);
    for (const t of flow) {
      state = typeToken(state, t);
      states.push(state);
    }
    for (let i = flow.length; i > 0; i -= 1) {
      state = undo(state);
      expectTree(state, tree(states[i - 1]));
      legal(state);
    }
    expect(j(envelopeOf(state))).toBe(j(expectedEmpty));
    expect(state.caret).toEqual({ kind: 'empty' });
  });

  it('pure caret movement never enters the log (the standing rule)', () => {
    const state = at(op('add', sym('a'), sym('b')), rowc([], 1));
    const moved = applyOp(state, { op: 'move', dir: 'right' });
    expect(moved.log.length).toBe(0);
    expect(moved.log).toBe(state.log);
  });
});

/** fromJSON/toJSON round-trip identity for a state's envelope. */
function expectJSONRoundTrip(state: EditingState): void {
  const env = envelopeOf(state);
  expect(j(toJSON(fromJSON(env)!))).toBe(j(env));
}

/** Operator-name sanity for the glyph set (× is the multiply row). */
describe('operator glyph sanity', () => {
  it('the three T1 glyph ops are the + - * glyph cells of the flat expr', () => {
    const fns: Readonly<[TypedToken, ExprGlyph]>[] = [
      [plus, '+'],
      [minus, '-'],
      [times, '*'],
    ];
    for (const [token, g] of fns) {
      const state = typeSeq([s('a'), token]);
      const cells = (tree(state) as unknown as { cells: NodeJson[] }).cells;
      expect(cells[1]).toEqual(glyph(g));
    }
  });
});

// ——— 2026-12-14 testlog chunk B (flags seq 326 / 480, session ses-mxni3gbs-0) ———

describe('2026-12-14 testlog chunk B — an operator at a fenced seam never dives inside the parens', () => {
  it('flag seq 326: `5|(` + `+` in an implicit pair converts the row but keeps the caret at the outer seam 5+|(', () => {
    // the seq-325 shape: num row = add[ imp[5, (b)], □ ], caret at the 5's in-token end
    const root = op('add', imp(num(5), group(sym('b'))), null);
    const state = typeToken(at(root, tokc([0, 0], 1)), plus);
    expectTree(state, op('add', op('add', num(5), group(sym('b'))), null));
    expect(state.caret).toEqual(rowc([0], 1)); // 5+|( — NOT row [0,1,'child'] 0 inside the parens
    legal(state);
  });

  it('root-row twin: imp[5, (b)] + `+` after the 5 → add[5, (b)] with caret at row [] index 1', () => {
    const state = typeToken(at(imp(num(5), group(sym('b'))), tokc([0], 1)), plus);
    expectTree(state, op('add', num(5), group(sym('b'))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('guard: a plain-token right segment keeps the entry-station landing (OA-token-end twin of the seam)', () => {
    const state = typeToken(at(imp(num(5), sym('x')), tokc([0], 1)), plus);
    expectTree(state, op('add', num(5), sym('x')));
    expect(state.caret).toEqual(tokc([1], 0));
    legal(state);
  });

  it('flag seq 480 (amended by chunk E / flag seq 479): `)` now lands BEHIND the fence, so the follow-up `+` extends the flat row after it', () => {
    // seq 478→479: den = add[2, □], caret row ['den'] 1, `)` → den = add[2, )], caret row ['den'] 2 (chunk E)
    const root = frac(group(op('add', sym('a'), sym('b')), false), op('add', num(2), null));
    const s1 = typeToken(at(root, rowc(['den'], 1)), close);
    expectTree(s1, frac(group(op('add', sym('a'), sym('b')), false), op('add', num(2), fence())));
    expect(s1.caret).toEqual(rowc(['den'], 2));
    legal(s1);
    // seq 480: caret behind `)` + `+` → the flat same-op splice after the fence — add[2, ), □]
    const s2 = typeToken(s1, plus);
    expectTree(s2, frac(group(op('add', sym('a'), sym('b')), false), op('add', num(2), fence(), null)));
    expect(s2.caret).toEqual(rowc(['den'], 2));
    legal(s2);
  });

  it('guard: `+` at the ROW seam in front of a fence cell still extends the flat same-op row', () => {
    const state = typeToken(at(op('add', num(2), fence()), rowc([], 1)), plus);
    expectTree(state, op('add', num(2), null, fence()));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });
});

// ——— 2026-12-14 testlog chunk E (flags seq 479 / 113) ———

describe('2026-12-14 testlog chunk E — `)` lands BEHIND the new fence; an operator in front of a multiply-nested fence lifts out instead of gate-nooping', () => {
  // the recorded seq-478 state: num = (a+b without its close, den = 2+|□
  const seed479 = (): NodeJson => frac(group(op('add', sym('a'), sym('b')), false), op('add', num(2), null));

  it('flag seq 479: `)` filling a pending cell lands at the row seam BEHIND the fence (row [\'den\'] 2), one logged op', () => {
    const s1 = typeToken(at(seed479(), rowc(['den'], 1)), close);
    expectTree(s1, frac(group(op('add', sym('a'), sym('b')), false), op('add', num(2), fence())));
    expect(s1.caret).toEqual(rowc(['den'], 2)); // BEHIND the parens — not node ['den',1] in front of them
    expect(s1.log.length).toBe(1);
    legal(s1);
    // seq 480 follow-through: with the caret behind, `+` extends the flat row after the fence — consistent
    const s2 = typeToken(s1, plus);
    expectTree(s2, frac(group(op('add', sym('a'), sym('b')), false), op('add', num(2), fence(), null)));
    expect(s2.caret).toEqual(rowc(['den'], 2));
    legal(s2);
  });

  it('void landings at root and in a slot splice the `)` glyph cell (expr-wrapped in the slot), caret at the row end behind it', () => {
    const fromEmpty = typeSeq([close]);
    expectTree(fromEmpty, expr(glyph(')')));
    expect(fromEmpty.caret).toEqual(rowc([], 1));
    legal(fromEmpty);
    const inSlot = typeToken(at(frac(group(op('add', sym('a'), sym('b')), false), null), slotc([], 'den')), close);
    expectTree(inSlot, frac(group(op('add', sym('a'), sym('b')), false), expr(glyph(')'))));
    expect(inSlot.caret).toEqual(rowc(['den'], 1));
    legal(inSlot);
  });

  it('chunk B ruling kept: a side-less node caret ON a fence reached by navigation still reads as the LEFT edge', () => {
    // `+` at node [1] of add[2, )] pairs in front of the `)` — add[2, add[□, )]], never add[2, add[), □]]
    const st = typeToken(at(op('add', num(2), fence()), node([1])), plus);
    expectTree(st, op('add', num(2), op('add', null, fence())));
    expect(st.caret).toEqual(rowc([1], 1));
    legal(st);
  });

  // the recorded seq-101/112 shape: den = add[a, imp[imp[5, )]]], caret node ['den',1,0,1]
  const seed113 = (): NodeJson =>
    frac(group(op('add', num(5), sym('x')), false), op('add', sym('a'), imp(imp(num(5), fence()))));

  it('flag seq 113: `+` at the side-less node caret on `)` nested in implicit rows lifts the wrap out of the multiply — no gate noop', () => {
    const st = typeToken(at(seed113(), node(['den', 1, 0, 1])), plus);
    expectTree(st, frac(group(op('add', num(5), sym('x')), false), op('add', sym('a'), op('add', imp(imp(num(5), fence())), null))));
    expect(st.caret).toEqual(rowc(['den', 1], 1));
    expect(st.log.length).toBe(1);
    legal(st);
  });

  it('seam twin: `+` at row [\'den\',1,0] 1 (between 5 and `)`) takes the same lift-out', () => {
    const st = typeToken(at(seed113(), rowc(['den', 1, 0], 1)), plus);
    expectTree(st, frac(group(op('add', num(5), sym('x')), false), op('add', sym('a'), op('add', imp(imp(num(5), fence())), null))));
    expect(st.caret).toEqual(rowc(['den', 1], 1));
    legal(st);
  });

  it('guards: `*` at the same station still wraps in place (multiply rows stay legal multiply operands); root-level `5|)` + `+` keeps add[5, )]', () => {
    const st = typeToken(at(seed113(), node(['den', 1, 0, 1])), times);
    expectTree(st, frac(group(op('add', num(5), sym('x')), false), op('add', sym('a'), imp(op('multiply', num(5), fence())))));
    expect(st.caret).toEqual(rowc(['den', 1, 0], 1));
    legal(st);
    const r = typeToken(at(imp(num(5), fence()), node([1])), plus);
    expectTree(r, op('add', num(5), fence()));
    expect(r.caret).toEqual(rowc([], 1));
    legal(r);
  });
});

describe('2026-12-14 testlog chunk D — flag seq 439: Space at a token edge in an EXPLICIT row wraps the edge cell into an implicit pair (red gap), never a glyph pending operand', () => {
  // the recorded seq-438 state: frac( (−b+what), 2·a ), caret at the end of `what`
  // (cell 1 of the explicit add row inside the group)
  const seed439 = (): NodeJson =>
    frac(group(op('add', op('unaryMinus', sym('b')), sym('what'))), op('multiply', num(2), sym('a')));

  it('flag seq 439: Space at `what|` in the explicit add row → add[−b, what·□], caret at the pair gap right end (row [num,child,1] 2), one logged op, red seam renders', () => {
    const st = typeToken(at(seed439(), tokc(['num', 'child', 1], 4)), space);
    expectTree(st, frac(group(op('add', op('unaryMinus', sym('b')), imp(sym('what'), null))), op('multiply', num(2), sym('a'))));
    expect(st.caret).toEqual(rowc(['num', 'child', 1], 2));
    expect(st.log.length).toBe(1);
    legal(st);
    expect(toMathML(fromJSON(envelopeOf(st))!)).toContain('integral-seam');
    // the next letters fill the gap — `is` juxtaposes, it does NOT become a `+` operand
    const s1 = typeToken(st, s('i'));
    expectTree(s1, frac(group(op('add', op('unaryMinus', sym('b')), imp(sym('what'), sym('i')))), op('multiply', num(2), sym('a'))));
    expect(s1.caret).toEqual(tokc(['num', 'child', 1, 1], 1));
    legal(s1);
  });

  it('offset-0 twin in an explicit row: `a+|b` + Space → add[a, □·b], caret row [1] 1; the next letter fills the leading gap', () => {
    const st = typeToken(at(op('add', sym('a'), sym('b')), tokc([1], 0)), space);
    expectTree(st, op('add', sym('a'), imp(null, sym('b'))));
    expect(st.caret).toEqual(rowc([1], 1));
    legal(st);
    const s1 = typeToken(st, s('c'));
    expectTree(s1, op('add', sym('a'), imp(sym('c'), sym('b'))));
    expect(s1.caret).toEqual(tokc([1, 0], 1));
    legal(s1);
  });

  it('fn row: Space at the arg token edge wraps the arg — f[x·□], not a comma pending argument', () => {
    const st = typeToken(at(fn('f', [sym('x')]), tokc([0], 1)), space);
    expectTree(st, fn('f', [imp(sym('x'), null)]));
    expect(st.caret).toEqual(rowc([0], 2));
    legal(st);
  });

  it('guards: an IMPLICIT row cell edge still splices the null at row level; a seam station unchanged; a slot token edge still arms', () => {
    const impl = typeToken(at(imp(num(5), sym('x')), tokc([1], 1)), space);
    expectTree(impl, imp(num(5), sym('x'), null));
    expect(impl.caret).toEqual(rowc([], 3));
    legal(impl);
    const seam = typeToken(at(imp(num(5), sym('x')), rowc([], 1)), space);
    expectTree(seam, imp(num(5), null, sym('x')));
    expect(seam.caret).toEqual(rowc([], 2));
    legal(seam);
    const inSlot = typeToken(at(frac(sym('a'), num(2)), tokc(['num'], 1)), space);
    expect(inSlot.log.length).toBe(0);
    expect((inSlot.caret as { boundary?: true }).boundary).toBe(true);
  });
});
