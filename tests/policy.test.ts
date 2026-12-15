// The literal typing surface (2026-12-15 expr-node rework, v2): every pinned
// starting state of literal glyph insertion (T1 — operators/parens splice
// as flat glyph cells of the expr row), token mechanics (glue / split /
// digit-glue / Space's boundary flag), numbers (dot states), the T5/T10 fn
// paren conversion, paren glyph cells (T6 — no auto-wrap, no fence tokens),
// juxtaposition as plain cell adjacency with the gate-rendered seam, the
// structure keys (/ ^) grabbing the left-adjacent operand unit into
// expr-holding slots (T7), the pow-base hard rule (ruling 8), the valued-unit
// pow split, silent no-ops, and the one-op-per-token / undo discipline.
// Every intermediate state is checked through the fromJSON gate (the contract
// boundary) with a resolving caret. The v1 op-row/implicit-row/fence-token
// pins (pending null cells, group nodes, fence minting, op-row separators)
// are deleted with the cutover.

import { describe, expect, it } from 'vitest';
import { parse } from 'mathjs';
import {
  fromJSON,
  isEvaluable,
  powBaseViolation,
  toJSON,
  toMathML,
  type Envelope,
  type ExprGlyph,
  type NodeJson,
} from '../src/ast/index.js';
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
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number, dot = false): NodeJson =>
  dot ? { type: 'num', value, dot: true } : { type: 'num', value };
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const sub = (base: string, s: string): NodeJson => ({ type: 'sub', base, sub: s });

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
const node = (path: readonly (number | string)[], side?: 'left' | 'right'): Caret =>
  side === undefined ? { kind: 'node', path } : { kind: 'node', path, side };
const rowc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const slotc = (
  path: readonly (number | string)[],
  slot: 'num' | 'den' | 'base' | 'exp' | 'radicand' | 'index' | 'value' | 'lhs' | 'rhs',
): Caret => ({ kind: 'slot', path, slot });

/** A seeded session with the caret placed (unlogged, host-style). */
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });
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

const expectedEmpty: Envelope = { v: 2, root: null };

// ——— T1: literal glyph insertion ———

describe('T1 — literal glyph insertion (glyphs splice as flat cells at the caret, nothing restructures)', () => {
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
    expectTree(state, expr(glyph('+'), sym('a')));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
    // the row-start seam of an existing row splices the glyph in front (leading glyph)
    const seam = typeToken(at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 0)), plus);
    expectTree(seam, expr(glyph('+'), sym('a'), glyph('+'), sym('b')));
    expect(seam.caret).toEqual(rowc([], 1));
    legal(seam);
  });

  it('a glyph at a token/row station of the flat row splices a fresh glyph cell (leading and trailing sides)', () => {
    // row end: `1+2|` + `+` → [1, +, 2, +]
    const tail = typeToken(at(expr(num(1), glyph('+'), num(2)), node([2])), plus);
    expectTree(tail, expr(num(1), glyph('+'), num(2), glyph('+')));
    expect(tail.caret).toEqual(rowc([], 4)); // right after the new glyph
    legal(tail);
    // before the last operand: `1+|2` + `+` → [1, +, +, 2]
    const head = typeToken(at(expr(num(1), glyph('+'), num(2)), tokc([2], 0)), plus);
    expectTree(head, expr(num(1), glyph('+'), glyph('+'), num(2)));
    expect(head.caret).toEqual(rowc([], 3));
    legal(head);
  });

  it('mid-row alongside: `a+b+|c` + `+` → a+b++c (the S-001 display shape as flat cells)', () => {
    const state = typeToken(at(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')), rowc([], 4)), plus);
    expectTree(state, expr(sym('a'), glyph('+'), sym('b'), glyph('+'), glyph('+'), sym('c')));
    expect(state.caret).toEqual(rowc([], 5));
    legal(state);
    // the doubled-operator projection still reads it: a+b++c = a+b+c
    expect(isEvaluable(fromJSON(envelopeOf(state))!)).toBe(true);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate({ a: 1, b: 2, c: 3 })).toBe(6);
  });

  it('before an existing operator: S-006 `a|*b` + `−` → a−|*b (the glyph inserts before the ×)', () => {
    const state = typeToken(at(expr(sym('a'), glyph('*'), sym('b')), rowc([], 1)), minus);
    expectTree(state, expr(sym('a'), glyph('-'), glyph('*'), sym('b')));
    expect(state.caret).toEqual(rowc([], 2)); // right after the new glyph
    legal(state);
    // continued typing lands in the flat row at the caret:
    // `2` splices a number cell between the − and the × (the flat a−2×b text)
    const after2 = typeToken(state, d('2'));
    expectTree(after2, expr(sym('a'), glyph('-'), num(2), glyph('*'), sym('b')));
    expect(after2.caret).toEqual(tokc([2], 1)); // OA-token-end
    legal(after2);
    expect(fromJSON(envelopeOf(after2))!.toMathNode().evaluate({ a: 1, b: 2 })).toBe(-3);
  });

  it('row end: every glyph splices a flat glyph cell at the row’s right edge, caret after it', () => {
    const seed = expr(sym('a'), glyph('+'), sym('b'));
    for (const [token, g] of [[plus, '+'], [minus, '-'], [times, '*']] as const) {
      const state = typeToken(at(seed, rowc([], 3)), token);
      expectTree(state, expr(sym('a'), glyph('+'), sym('b'), glyph(g)));
      expect(state.caret).toEqual(rowc([], 4));
      legal(state);
    }
  });

  it('into empty 2D slots: a typed glyph lands inside the slot, expr-wrapped (slots hold exprs)', () => {
    const state = typeToken(at(frac(null, num(3)), { kind: 'slot', path: [], slot: 'num' }), times);
    expectTree(state, frac(expr(glyph('*')), num(3)));
    expect(state.caret).toEqual(rowc(['num'], 1));
    legal(state);
  });

  it('at the shared gap (N2): letters glue right, digit-glue joins the left symbol, glyphs splice', () => {
    const seed = expr(sym('x'), sym('y')); // a juxtaposed pair (illegal seam — storable)
    // letter glues into the right cell
    const glued = typeToken(at(seed, rowc([], 1)), s('z'));
    expectTree(glued, expr(sym('x'), sym('zy')));
    expect(glued.caret).toEqual(tokc([1], 1));
    legal(glued);
    // a digit joins the left symbol's name (digit-glue amendment)
    const dig = typeToken(at(seed, rowc([], 1)), d('3'));
    expectTree(dig, expr(sym('x3'), sym('y')));
    expect(dig.caret).toEqual(tokc([0], 2));
    legal(dig);
    // an operator splices the pair apart
    const spliced = typeToken(at(seed, rowc([], 1)), plus);
    expectTree(spliced, expr(sym('x'), glyph('+'), sym('y')));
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

// ——— The flat chain: leading/trailing glyphs and glyph-chasing flows all typing-reachable ———

describe('flat chain — leading and trailing glyph cells are typing-reachable (no pending nulls exist in v2)', () => {
  it('leading glyph: `+` then `a` → expr[+, a]', () => {
    expectTree(typeSeq([plus, s('a')]), expr(glyph('+'), sym('a')));
  });

  it('trailing glyph: `a` `+` `b` `+` → expr[a, +, unit(b), +] (b is a vocabulary unit, autoconverted)', () => {
    const state = typeSeq([s('a'), plus, s('b'), plus]);
    expectTree(state, expr(sym('a'), glyph('+'), unit(null, 'b'), glyph('+')));
    legal(state);
  });

  it('the flat glyph chain pends nothing — every next leaf splices a cell (one glyph-chasing flow end to end)', () => {
    const state = typeSeq([d('1'), plus, d('2'), plus, d('3'), plus, d('4')]);
    expectTree(state, expr(num(1), glyph('+'), num(2), glyph('+'), num(3), glyph('+'), num(4)));
    expect(state.log.length).toBe(7); // one op per token
    legal(state);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate()).toBe(10);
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
    // interior: `a|b` of one symbol (bare root and expr-wrapped alike)
    const mid = typeToken(at(sym('ab'), tokc([], 1)), s('z'));
    expectTree(mid, sym('azb'));
    expect(mid.caret).toEqual(tokc([], 2));
    const midExpr = typeToken(at(expr(sym('ab')), tokc([0], 1)), s('z'));
    expectTree(midExpr, expr(sym('azb')));
    expect(midExpr.caret).toEqual(tokc([0], 2));
    legal(midExpr);
  });

  it('different-type input splits a symbol at the caret: `a|b` + `+` → a+|b (S-029)', () => {
    const state = typeToken(at(sym('ab'), tokc([], 1)), plus);
    expectTree(state, expr(sym('a'), glyph('+'), sym('b')));
    // the seam right of the new glyph cell
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('digit-glue (owner amendment, supersedes S-030 A): digits join the symbol NAME wherever letters sit to their left', () => {
    // `x` + `1` → the one symbol `x1`
    expectTree(typeSeq([s('x'), d('1')]), expr(sym('x1')));
    // inside a symbol: `a|b` + `5` → the ONE symbol `a5b`
    const mid = typeToken(at(expr(sym('ab')), tokc([0], 1)), d('5'));
    expectTree(mid, expr(sym('a5b')));
    expect(mid.caret).toEqual(tokc([0], 2));
    legal(mid);
    // at the front of a symbol (no letters to the left) a digit starts a number cell
    const before = typeToken(at(expr(sym('ab')), tokc([0], 0)), d('5'));
    expectTree(before, expr(num(5), sym('ab')));
    // OA-token-end: the typed token's in-token end
    expect(before.caret).toEqual(tokc([0], 1));
    legal(before);
  });

  it('letters before/inside numbers juxtapose/split (S-032/S-031) — fresh sym cells in the flat row', () => {
    // S-031 A: a letter inside a number → [1, x, 23] (the gate seams the sym-num pair; storable, refuses evaluation)
    const inner = typeToken(at(expr(num(123)), tokc([0], 1)), s('x'));
    expectTree(inner, expr(num(1), sym('x'), num(23)));
    expect(inner.caret).toEqual(tokc([1], 1));
    legal(inner);
    expect(isEvaluable(fromJSON(envelopeOf(inner))!)).toBe(false);
    // S-032: a letter before a number → the juxtaposed symbol-first pair
    const before = typeToken(at(expr(num(123)), tokc([0], 0)), s('x'));
    expectTree(before, expr(sym('x'), num(123)));
    expect(before.caret).toEqual(tokc([0], 1));
    legal(before);
    // a letter after a number → the evaluating number-first pair (5x)
    const after = typeToken(at(expr(num(5)), node([])), s('x'));
    expectTree(after, expr(num(5), sym('x')));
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
    // a letter typed before an existing number juxtaposes → symbol-before-number, refuses
    const xn = typeToken(at(expr(num(123)), tokc([0], 0)), s('x'));
    expectTree(xn, expr(sym('x'), num(123)));
    expect(isEvaluable(fromJSON(envelopeOf(xn))!)).toBe(false);
  });

  it('Space arms the boundary flag (S-021/S-022): no tree change, no log entry; the next same-type input splices a fresh cell', () => {
    // inside a number: the armed flag makes the next digit SPLICE instead of
    // gluing — the S-098 number-number adjacency state
    const armed = typeToken(at(expr(num(12)), tokc([0], 1)), space);
    expectTree(armed, expr(num(12)));
    expect(armed.log.length).toBe(0); // the arming is not a logged op
    expect(armed.caret).toEqual({ kind: 'token', path: [0], index: 1, boundary: true });
    legal(armed);
    const split = typeToken(armed, d('3'));
    expectTree(split, expr(num(12), num(3)));
    expect(split.caret).toEqual(tokc([1], 1));
    legal(split);
    expect(isEvaluable(fromJSON(envelopeOf(split))!)).toBe(false); // S-098: refuses while it persists
    // the seam marker renders between the two numbers
    expect(toMathML(fromJSON(envelopeOf(split))!)).toContain('integral-seam');
    // root token edge: `abc` + Space → flag armed at the token end; the next
    // letter splices a fresh cell — the same stored state as a typed juxtaposition
    let st = typeSeq([s('a'), s('b'), s('c')]);
    expectTree(st, expr(sym('abc')));
    const logsBefore = st.log.length;
    st = typeToken(st, space);
    expectTree(st, expr(sym('abc')));
    expect(st.log.length).toBe(logsBefore);
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 3, boundary: true });
    legal(st);
    const filled = typeToken(st, s('z'));
    expectTree(filled, expr(sym('abc'), sym('z')));
    expect(filled.caret).toEqual(tokc([1], 1));
    legal(filled);
    // continued typing glues into the new cell (the flag is consumed)
    const third = typeToken(filled, s('w'));
    expectTree(third, expr(sym('abc'), sym('zw')));
    expect(third.caret).toEqual(tokc([1], 2));
    legal(third);
    // undo steps the typed letter back; the space left no unit to unwind
    expectTree(undo(filled), expr(sym('abc')));
    expectTree(undo(undo(filled)), expr(sym('ab')));
    // at a row seam the armed flag splices the fresh cell at the seam
    const seamArmed = typeToken(at(expr(num(5), sym('x')), rowc([], 1)), space);
    expectTree(seamArmed, expr(num(5), sym('x')));
    expect(seamArmed.caret).toEqual({ kind: 'row', path: [], index: 1, boundary: true });
    expect(seamArmed.log.length).toBe(0);
    const seamFilled = typeToken(seamArmed, d('3'));
    expectTree(seamFilled, expr(num(5), num(3), sym('x')));
    expect(seamFilled.caret).toEqual(tokc([1], 1));
    legal(seamFilled);
    // the Space-forced number-number adjacency (S-098) persists and refuses
    const spaced = typeToken(typeToken(typeSeq([d('5')]), space), d('7'));
    expectTree(spaced, expr(num(5), num(7)));
    expect((typeToken(typeSeq([d('5')]), space).caret as { boundary?: true }).boundary).toBe(true);
    expect(isEvaluable(fromJSON(envelopeOf(spaced))!)).toBe(false);
    expect(toMathML(fromJSON(envelopeOf(spaced))!)).toContain('integral-seam'); // the gate-rendered seam between 5 and 7
    legal(spaced);
    // a slot token edge keeps the armed boundary; a void stays a no-op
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
    // after a symbol: `a` juxtaposed with `0.|` — the ruled S-012 example
    const afterSym = typeToken(at(sym('a'), node([])), dot);
    expectTree(afterSym, expr(sym('a'), num(0, true)));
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

  it('T10: with elements to the right the head inserts BARE — no closing fence; nothing right → the close is added immediately (S-014 B)', () => {
    // sin juxtaposed before a number: content stands right → bare head
    const bare = typeToken(at(expr(sym('sin'), num(5)), node([0])), open);
    expectTree(bare, expr(fn('sin', [null], false), num(5)));
    expect(bare.caret).toEqual(rowc([0], 0));
    legal(bare);
    // nothing right → the closing fence is added immediately (S-014 B)
    const closed = typeToken(at(expr(sym('x'), glyph('+'), sym('sin')), node([2])), open);
    expectTree(closed, expr(sym('x'), glyph('+'), fn('sin', [null])));
    expect(closed.caret).toEqual(rowc([2], 0));
    legal(closed);
  });

  it('non-matching names keep the ordinary paren-glyph path (T6 v2: no group is created)', () => {
    const state = typeToken(at(sym('ab'), node([])), open);
    expectTree(state, expr(sym('ab'), glyph('(')));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('comma appends an argument cell (T5)', () => {
    const state = typeToken(at(fn('sin', [sym('a')]), node([0])), comma);
    expectTree(state, fn('sin', [sym('a'), null]));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
    expectNoop(at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 1)), comma); // outside a call: no-op
  });
});

// ——— T6: parens are flat glyph cells — never auto-wrapped, never fence tokens ———

describe('T6 — paren glyph cells: no auto-close; `)` completes an open fn ancestor, else splices a dangling glyph cell', () => {
  it('a plain `(` is a single glyph cell with NO auto-close; content to the left stays outside', () => {
    const fromEmpty = typeSeq([open]);
    expectTree(fromEmpty, expr(glyph('(')));
    expect(fromEmpty.caret).toEqual(rowc([], 1));
    legal(fromEmpty);
    // content to the left stays outside — the 5( juxtaposition
    const afterNum = typeToken(at(num(5), node([])), open);
    expectTree(afterNum, expr(num(5), glyph('(')));
    expect(afterNum.caret).toEqual(rowc([], 2));
    legal(afterNum);
  });

  it('a typed `)` completes the innermost unclosed fn ancestor (S-097) and lands after it', () => {
    const fnState = typeToken(at(fn('sqrt', [sym('a')], false), node([0])), close);
    expectTree(fnState, fn('sqrt', [sym('a')]));
    // the whole-structure after-station
    expect(fnState.caret).toEqual({ kind: 'node', path: [], side: 'right' });
    legal(fnState);
  });

  it('with nothing unclosed, `)` splices a literal dangling-close glyph cell — storable, renders, refused at evaluation, no seam', () => {
    const fromEmpty = typeSeq([close]);
    expectTree(fromEmpty, expr(glyph(')')));
    expect(fromEmpty.caret).toEqual(rowc([], 1));
    legal(fromEmpty);
    expect(isEvaluable(fromJSON(envelopeOf(fromEmpty))!)).toBe(false);
    const afterNum = typeToken(at(num(5), node([])), close);
    expectTree(afterNum, expr(num(5), glyph(')')));
    expect(afterNum.caret).toEqual(rowc([], 2));
    legal(afterNum);
    expect(isEvaluable(fromJSON(envelopeOf(afterNum))!)).toBe(false);
    // fences never seam: the dangling `)` renders its fence glyph with no marker
    expect(toMathML(fromJSON(envelopeOf(afterNum))!)).toBe(
      '<math><mrow><mn>5</mn><mo fence="true">)</mo></mrow></math>',
    );
  });
});

// ——— Juxtaposition: plain cell adjacency, the pairwise seam gate ———

describe('juxtaposition evaluation — the pairwise seam gate (num/span/structure before non-num is legal)', () => {
  it('a paren span before X evaluates as implicit multiply, like number-before-X', () => {
    const root = expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), sym('x'));
    const ast = fromJSON({ v: 2, root })!;
    const scope = { a: 1, b: 2, x: 4 };
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate(scope)).toBe(12);
    expect(parse('(a+b)*x').evaluate(scope)).toBe(12);
  });

  it('number-before-X evaluates; sym-before-X and num-before-num refuse; structure-before-X (fn/unit) is legal in v2', () => {
    const numFirst = fromJSON({ v: 2, root: expr(num(5), sym('x')) })!;
    expect(isEvaluable(numFirst)).toBe(true);
    const symFirst = fromJSON({ v: 2, root: expr(sym('x'), num(3)) })!;
    expect(isEvaluable(symFirst)).toBe(false);
    expect(() => symFirst.toMathNode()).toThrow(/illegal operand juxtaposition/);
    const numNum = fromJSON({ v: 2, root: expr(num(5), num(3)) })!;
    expect(isEvaluable(numNum)).toBe(false);
    // a structure cell before X: legal pair (v2 ruling 5: left ∈ {num, span, structure})
    const fnFirst = fromJSON({ v: 2, root: expr(fn('sqrt', [num(4)]), sym('x')) })!;
    expect(isEvaluable(fnFirst)).toBe(true);
    expect(fnFirst.toMathNode().evaluate({ x: 3 })).toBe(6);
  });
});

describe('mixed rows — juxtaposition and explicit glyphs share the one flat expr row', () => {
  it('explicit × after glyph-less 5x splices a flat glyph cell: `5x|` + `×` → expr[5, x, ×]', () => {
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

  it('flat-row identity: fromJSON/toJSON round-trips the row byte-identically; nesting/null cells are rejected at the boundary', () => {
    const typed = typeSeq([d('5'), s('x'), times, d('3')]);
    expectTree(typed, expr(num(5), sym('x'), glyph('*'), num(3)));
    const env = envelopeOf(typed);
    const round = toJSON(fromJSON(env)!);
    expect(j(round)).toBe(j(env));
    // an expr cell is never an expr/assign and never null — the flat row never nests or pends
    expect(() => fromJSON({ v: 2, root: expr(expr(num(1))) })).toThrow(/'expr' node is not legal as an expr cell/);
    expect(() => fromJSON({ v: 2, root: expr(null as unknown as NodeJson) })).toThrow(/must not be null/);
    expect(() => fromJSON({ v: 2, root: expr({ type: 'assign', lhs: null, rhs: null } as unknown as NodeJson) })).toThrow(
      /'assign' node is not legal as an expr cell/,
    );
  });
});

// ——— Flank stations on expr cells splice the glyph at that flank ———

describe('cell flank stations: a node caret with a side on an expr cell splices the glyph at that flank', () => {
  const seed = expr(num(2), pow(expr(sym('x')), num(2)));

  it('node[1]right + `+` → [2, x², +]; node[1]left + `+` → [2, +, x²]', () => {
    const right = typeToken(at(seed, node([1], 'right')), plus);
    expectTree(right, expr(num(2), pow(expr(sym('x')), num(2)), glyph('+')));
    expect(right.caret).toEqual(rowc([], 3));
    legal(right);
    const left = typeToken(at(seed, node([1], 'left')), plus);
    expectTree(left, expr(num(2), glyph('+'), pow(expr(sym('x')), num(2))));
    expect(left.caret).toEqual(rowc([], 2));
    legal(left);
  });

  it('a structure cell’s flank: `2+(3/4)` node[2]right + `*` → flat [2, +, frac, ×]; + `+` likewise — no lift-out in v2', () => {
    const seedAdd = expr(num(2), glyph('+'), frac(num(3), num(4)));
    const right = typeToken(at(seedAdd, node([2], 'right')), times);
    expectTree(right, expr(num(2), glyph('+'), frac(num(3), num(4)), glyph('*')));
    expect(right.caret).toEqual(rowc([], 4));
    legal(right);
    const plusState = typeToken(at(seedAdd, node([2], 'right')), plus);
    expectTree(plusState, expr(num(2), glyph('+'), frac(num(3), num(4)), glyph('+')));
    legal(plusState);
    const seedMul = expr(num(2), glyph('*'), frac(num(3), num(4)));
    const flat = typeToken(at(seedMul, node([2], 'right')), times);
    expectTree(flat, expr(num(2), glyph('*'), frac(num(3), num(4)), glyph('*')));
    expect(flat.caret).toEqual(rowc([], 4));
    legal(flat);
  });

  it('a side-less node caret ON a paren glyph cell reads as the seam after it: `2+)` node[2] + `+` → [2, +, ), +]', () => {
    const st = typeToken(at(expr(num(2), glyph('+'), glyph(')')), node([2])), plus);
    expectTree(st, expr(num(2), glyph('+'), glyph(')'), glyph('+')));
    expect(st.caret).toEqual(rowc([], 4));
    legal(st);
  });
});

// ——— T7: structure keys (chunk 5) — the `/` key ———

describe('T7 — the fraction key `/` grabs the left-adjacent operand unit of the expr into a frac cell (slots hold exprs)', () => {
  it('`a+b|` grabs only b: expr[a, +, frac(expr b, □)], caret at the denominator slot (S-019)', () => {
    const state = typeToken(at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 3)), { t: 'divide' });
    expectTree(state, expr(sym('a'), glyph('+'), frac(expr(sym('b')), null)));
    expect(state.caret).toEqual(slotc([2], 'den'));
    expect(state.log.length).toBe(1);
    legal(state);
  });

  it('`(a+b)|` grabs the whole paren span — the owner’s T7 example', () => {
    const state = typeToken(at(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), node([])), { t: 'divide' });
    expectTree(state, expr(frac(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), null)));
    expect(state.caret).toEqual(slotc([0], 'den'));
    legal(state);
  });

  it('`a|` whole-token grab: frac(expr a, □), caret in the denominator (S-019); typing continues into the slot (expr-wrapped)', () => {
    let state = typeToken(at(sym('a'), node([])), { t: 'divide' });
    expectTree(state, frac(expr(sym('a')), null));
    expect(state.caret).toEqual(slotc([], 'den'));
    legal(state);
    state = typeToken(state, s('b'));
    expectTree(state, frac(expr(sym('a')), expr(sym('b'))));
    expect(state.caret).toEqual(tokc(['den', 0], 1));
    legal(state);
  });

  it('no preceding unit — empty formula: the empty fraction, both slots □, caret in the numerator (S-025 A derived reading)', () => {
    const state = typeToken(initSession(), { t: 'divide' });
    expectTree(state, frac(null, null));
    expect(state.caret).toEqual(slotc([], 'num'));
    legal(state);
  });

  it('no unit right of a dangling glyph — `a+|` at either seam reads: the fraction grabs a across the glyph (v2 flat reading)', () => {
    for (const index of [1, 2]) {
      const state = typeToken(at(expr(sym('a'), glyph('+')), rowc([], index)), { t: 'divide' });
      expectTree(state, expr(frac(expr(sym('a')), null), glyph('+')));
      expect(state.caret).toEqual(slotc([0], 'den')); // the grabbed unit's right slot (□)
      legal(state);
    }
  });

  it('row start `|a+b`: the empty fraction splices as a fresh first cell, caret in its numerator', () => {
    const state = typeToken(at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 0)), { t: 'divide' });
    expectTree(state, expr(frac(null, null), sym('a'), glyph('+'), sym('b')));
    expect(state.caret).toEqual(slotc([0], 'num'));
    legal(state);
  });

  it('mid-token split — the uniform reading (owner ruling 2026-11-09): `12|3` + `/` → frac(expr 1, expr 23), caret at the den row start', () => {
    const state = typeToken(at(expr(num(123)), tokc([0], 1)), { t: 'divide' });
    expectTree(state, expr(frac(expr(num(1)), expr(num(23)))));
    expect(state.caret).toEqual(rowc([0, 'den'], 0));
    legal(state);
  });

  it('offset 0 — the uniform reading’s left edge: `|123` + `/` → frac(□, expr 123), caret at the den row start', () => {
    const state = typeToken(at(expr(num(123)), tokc([0], 0)), { t: 'divide' });
    expectTree(state, expr(frac(null, expr(num(123)))));
    expect(state.caret).toEqual(rowc([0, 'den'], 0));
    legal(state);
  });

  it('seams are transparent across glyphs: `a+b*c|` + `/` grabs c (the immediately preceding unit)', () => {
    const state = typeToken(
      at(expr(sym('a'), glyph('+'), sym('b'), glyph('*'), sym('c')), rowc([], 5)),
      { t: 'divide' },
    );
    expectTree(state, expr(sym('a'), glyph('+'), sym('b'), glyph('*'), frac(expr(sym('c')), null)));
    expect(state.caret).toEqual(slotc([4], 'den'));
    legal(state);
  });
});

// ——— T7: the `^` key ———

describe('T7 — the power key `^` grabs the left-adjacent operand unit into a pow cell', () => {
  it('`a|` → pow(expr a, □), caret at the exponent slot (S-018)', () => {
    let state = typeToken(at(sym('a'), node([])), { t: 'pow' });
    expectTree(state, pow(expr(sym('a')), null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
    state = typeToken(state, d('2'));
    expectTree(state, pow(expr(sym('a')), expr(num(2)))); // the fresh slot content wraps in an expr
    expect(state.caret).toEqual(tokc(['exp', 0], 1)); // OA-token-end
    legal(state);
  });

  it('`a+b|` grabs only b; `(a+b)|` grabs the whole span', () => {
    const seam = typeToken(at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 3)), { t: 'pow' });
    expectTree(seam, expr(sym('a'), glyph('+'), pow(expr(sym('b')), null)));
    expect(seam.caret).toEqual(slotc([2], 'exp'));
    legal(seam);
    const whole = typeToken(at(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), node([])), { t: 'pow' });
    expectTree(whole, expr(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), null)));
    expect(whole.caret).toEqual(slotc([0], 'exp'));
    legal(whole);
  });

  it('no preceding unit — empty formula: pow(□, □), caret in the exponent', () => {
    const state = typeToken(initSession(), { t: 'pow' });
    expectTree(state, pow(null, null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
  });

  it('mid-token split — the uniform reading: `a|bc` + `^` → pow(expr a, expr bc); `|bc` → pow(□, expr bc)', () => {
    const mid = typeToken(at(expr(sym('abc')), tokc([0], 1)), { t: 'pow' });
    expectTree(mid, expr(pow(expr(sym('a')), expr(sym('bc')))));
    expect(mid.caret).toEqual(rowc([0, 'exp'], 0));
    legal(mid);
    const leftEdge = typeToken(at(expr(sym('bc')), tokc([0], 0)), { t: 'pow' });
    expectTree(leftEdge, expr(pow(null, expr(sym('bc')))));
    expect(leftEdge.caret).toEqual(rowc([0, 'exp'], 0));
    legal(leftEdge);
  });
});

// ——— Ruling 8: a pow base is one operand unit — a valued unit splits, the value stays outside the exponent ———

describe('RULING 8 — a valued unit grabbed as the pow base splits: the value stays a preceding cell, the base is the valueless unit', () => {
  const unit50mm: NodeJson = { type: 'unit', value: num(50), unit: 'mm' };
  const mmPow = pow(expr(unit(null, 'mm')), null);

  it('root valued unit, in-token end: `50mm|` + `^` → expr[50, pow(expr mm, □)], caret in the exponent; one op, undo restores the unit', () => {
    const split = typeToken(at(unit50mm, tokc([], 2)), { t: 'pow' });
    expectTree(split, expr(num(50), mmPow));
    expect(split.caret).toEqual(slotc([1], 'exp'));
    legal(split);
    expect(split.log.length).toBe(1);
    const back = undo(split);
    expectTree(back, unit50mm);
    legal(back);
    const full = typeToken(split, d('2'));
    expectTree(full, expr(num(50), pow(expr(unit(null, 'mm')), expr(num(2))))); // the typed exponent wraps in an expr
    expect(full.caret).toEqual(tokc([1, 'exp', 0], 1));
    legal(full);
    // the valueless-unit base is an incomplete unit (the gate refuses), but the
    // projection still parses it as the bare mm symbol
    expect(isEvaluable(fromJSON(envelopeOf(full))!)).toBe(false);
    expect(toMathML(fromJSON(envelopeOf(full))!)).toBe(
      '<math><mrow><mn>50</mn><msup><mrow><mi mathvariant="normal">mm</mi></mrow><mrow><mn>2</mn></mrow></msup></mrow></math>',
    );
  });

  it('evaluation pin: 50mm² + 50mm² folds to 100 mm^2 (the v1 pow(unit{50,mm},2) shape squared the value → 5000 mm^2)', () => {
    const root = expr(
      num(50), pow(expr(unit(null, 'mm')), expr(num(2))),
      glyph('+'),
      num(50), pow(expr(unit(null, 'mm')), expr(num(2))),
    );
    const env = fromJSON({ v: 2, root });
    const res = (env!.toMathNode() as unknown as { compile(): { evaluate(): unknown } }).compile().evaluate() as {
      toString(): string;
    };
    expect(res.toString()).toBe('100 mm^2');
  });

  it('seam grab across a glyph: `x+50mm|` + `^` → expr[x, +, 50, pow(expr mm, □)] — the + does not eat the value', () => {
    const state = typeToken(at(expr(sym('x'), glyph('+'), unit50mm), rowc([], 3)), { t: 'pow' });
    expectTree(state, expr(sym('x'), glyph('+'), num(50), mmPow));
    expect(state.caret).toEqual(slotc([3], 'exp'));
    legal(state);
  });

  it('seam grab on a juxtaposed pair splices flat: `a 50mm|` + `^` → expr[a, 50, pow(expr mm, □)]', () => {
    const state = typeToken(at(expr(sym('a'), unit50mm), rowc([], 2)), { t: 'pow' });
    expectTree(state, expr(sym('a'), num(50), mmPow));
    expect(state.caret).toEqual(slotc([2], 'exp'));
    legal(state);
  });

  it('unit inside a structure slot: frac num = 50mm, `^` at its end → the num slot becomes expr[50, pow(expr mm, □)]', () => {
    const state = typeToken(at(frac(unit50mm, null), tokc(['num'], 2)), { t: 'pow' });
    expectTree(state, frac(expr(num(50), mmPow), null));
    expect(state.caret).toEqual(slotc(['num', 1], 'exp'));
    legal(state);
  });

  it('token left edge: `50mm 2|` + `^` at the 2’s start → the 2 goes to the exp, □ base (the unit is NOT split here)', () => {
    const state = typeToken(at(expr(unit50mm, num(2)), tokc([1], 0)), { t: 'pow' });
    expectTree(state, expr(unit50mm, pow(null, expr(num(2)))));
    expect(state.caret).toEqual(rowc([1, 'exp'], 0));
    legal(state);
  });

  it('a VALUELESS unit still grabs whole — the □ form stays: pow(expr mm, □)', () => {
    const state = typeToken(at({ type: 'unit', value: null, unit: 'mm' }, tokc([], 2)), { t: 'pow' });
    expectTree(state, pow(expr(unit(null, 'mm')), null));
    expect(state.caret).toEqual(slotc([], 'exp'));
    legal(state);
  });

  it('division still takes the whole unit: `50mm|` + `/` → frac(expr unit50mm, □)', () => {
    const state = typeToken(at(unit50mm, tokc([], 2)), { t: 'divide' });
    expectTree(state, frac(expr(unit50mm), null));
    expect(state.caret).toEqual(slotc([], 'den'));
    legal(state);
  });

  it('parens stay the only way to exponentiate a product: `(50mm)|` + `^` → pow(expr[(, unit, )], □) — one unit', () => {
    const g = expr(glyph('('), unit50mm, glyph(')'));
    const state = typeToken(at(g, node([])), { t: 'pow' });
    expectTree(state, expr(pow(expr(glyph('('), unit50mm, glyph(')')), null)));
    expect(state.caret).toEqual(slotc([0], 'exp'));
    legal(state);
  });

  it('a subscript is one sym-class unit and grabs whole: `x₁|` + `^` → pow(expr sub, □)', () => {
    const state = typeToken(at(sub('x', '1'), node([])), { t: 'pow' });
    expectTree(state, pow(expr(sub('x', '1')), null));
    legal(state);
  });
});

// ——— Exponent nesting: the glyph stays INSIDE the exponent slot's expr ———

describe('exponent nesting — an operator at the exponent content’s edge stays inside the exponent slot (the 128 reading)', () => {
  it('`2^3|` + `+` -> pow(2, expr[3, +]) — the glyph stays INSIDE the exponent; one op, undo restores the pow', () => {
    const p23 = pow(num(2), num(3));
    const state = typeToken(at(p23, tokc(['exp'], 1)), plus);
    expectTree(state, pow(num(2), expr(num(3), glyph('+'))));
    expect(state.caret).toEqual(rowc(['exp'], 2));
    legal(state);
    expect(state.log.length).toBe(1);
    const back = undo(state);
    expectTree(back, p23);
    expect(back.caret).toEqual(tokc(['exp'], 1));
    legal(back);
  });

  it('typed `2^3+4` -> pow(expr 2, expr[3,+,4]) and evaluates to 128 — the nested editor reading (owner ruling 2026-12-13: the editor nests, deliberately diverging from the mathjs TEXT parse 12)', () => {
    const state = typeSeq([d('2'), { t: 'pow' }, d('3'), plus, d('4')]);
    expectTree(state, expr(pow(expr(num(2)), expr(num(3), glyph('+'), num(4)))));
    legal(state);
    expect(fromJSON(envelopeOf(state))!.toMathNode().evaluate()).toBe(128);
  });

  it('`*` and `-` nest the same way: `2^3*4` -> 2^12, `2^3-4` -> 2^-1', () => {
    const mul = typeSeq([d('2'), { t: 'pow' }, d('3'), times, d('4')]);
    expectTree(mul, expr(pow(expr(num(2)), expr(num(3), glyph('*'), num(4)))));
    expect(fromJSON(envelopeOf(mul))!.toMathNode().evaluate()).toBe(4096);
    const subSt = typeSeq([d('2'), { t: 'pow' }, d('3'), minus, d('4')]);
    expectTree(subSt, expr(pow(expr(num(2)), expr(num(3), glyph('-'), num(4)))));
    expect(fromJSON(envelopeOf(subSt))!.toMathNode().evaluate()).toBe(0.5);
  });

  it('exp content row END seam nests: 2^(3x|) + -> pow(2, expr[3, x, +])', () => {
    const state = typeToken(at(pow(num(2), expr(num(3), sym('x'))), rowc(['exp'], 2)), plus);
    expectTree(state, pow(num(2), expr(num(3), sym('x'), glyph('+'))));
    expect(state.caret).toEqual(rowc(['exp'], 3));
    legal(state);
  });

  it('exp content TOKEN end nests — juxtaposed (3x|) and explicit (3+4|) rows alike', () => {
    const impEnd = typeToken(at(pow(num(2), expr(num(3), sym('x'))), tokc(['exp', 1], 1)), plus);
    expectTree(impEnd, pow(num(2), expr(num(3), sym('x'), glyph('+'))));
    legal(impEnd);
    const expEnd = typeToken(at(pow(num(2), expr(num(3), glyph('+'), num(4))), tokc(['exp', 2], 1)), plus);
    expectTree(expEnd, pow(num(2), expr(num(3), glyph('+'), num(4), glyph('+')))); // flat chain inside the exp
    expect(expEnd.caret).toEqual(rowc(['exp'], 4));
    legal(expEnd);
  });

  it('after-station on a paren span filling the exp nests: 2^((3+4)) node + -> the + splices at the exp row end', () => {
    const g = expr(glyph('('), num(3), glyph('+'), num(4), glyph(')'));
    const state = typeToken(at(pow(num(2), g), node(['exp'])), plus);
    expectTree(state, pow(num(2), expr(glyph('('), num(3), glyph('+'), num(4), glyph(')'), glyph('+'))));
    expect(state.caret).toEqual(rowc(['exp'], 6));
    legal(state);
  });

  it('nested exponents nest inward: 2^3^4| + -> pow(2, pow(3, expr[4, +])); typed `2^3^4+5` -> 2^(3^(4+5))', () => {
    const state = typeToken(at(pow(num(2), pow(num(3), num(4))), tokc(['exp', 'exp'], 1)), plus);
    expectTree(state, pow(num(2), pow(num(3), expr(num(4), glyph('+')))));
    expect(state.caret).toEqual(rowc(['exp', 'exp'], 2));
    legal(state);
    const typed = typeSeq([d('2'), { t: 'pow' }, d('3'), { t: 'pow' }, d('4'), plus, d('5')]);
    expectTree(typed, expr(pow(expr(num(2)), expr(pow(expr(num(3)), expr(num(4), glyph('+'), num(5)))))));
    expect(fromJSON(envelopeOf(typed))!.toMathNode().evaluate()).toBe(Math.pow(2, Math.pow(3, 9)));
  });

  it('pow as a juxtaposed cell nests inside its exponent: 5 2^3| + -> expr[5, pow(2, expr[3, +])]', () => {
    const state = typeToken(at(expr(num(5), pow(num(2), num(3))), tokc([1, 'exp'], 1)), plus);
    expectTree(state, expr(num(5), pow(num(2), expr(num(3), glyph('+')))));
    expect(state.caret).toEqual(rowc([1, 'exp'], 2));
    legal(state);
  });

  it('an INTERIOR exp seam stays inside the exponent: 2^(3|x) + -> pow(2, expr[3, +, x])', () => {
    const state = typeToken(at(pow(num(2), expr(num(3), sym('x'))), rowc(['exp'], 1)), plus);
    expectTree(state, pow(num(2), expr(num(3), glyph('+'), sym('x'))));
    expect(state.caret).toEqual(rowc(['exp'], 2));
    legal(state);
  });

  it('an EMPTY exponent slot keeps the void natural-continue: 2^| + -> pow(2, expr[+]) — the glyph lands in the expr-wrapped slot', () => {
    const state = typeToken(at(pow(num(2), null), slotc([], 'exp')), plus);
    expectTree(state, pow(num(2), expr(glyph('+'))));
    expect(state.caret).toEqual(rowc(['exp'], 1));
    legal(state);
  });

  it('`^` at the exp right edge still nests right-associative: 2^3| + `^` -> pow(2, pow(expr 3, □))', () => {
    const state = typeToken(at(pow(num(2), num(3)), tokc(['exp'], 1)), { t: 'pow' });
    expectTree(state, pow(num(2), pow(expr(num(3)), null)));
    expect(state.caret).toEqual(slotc(['exp'], 'exp'));
    legal(state);
  });

  it('the frac DEN right edge is unchanged: 1/2| + -> frac(1, expr[2, +])', () => {
    const state = typeToken(at(frac(num(1), num(2)), tokc(['den'], 1)), plus);
    expectTree(state, frac(num(1), expr(num(2), glyph('+'))));
    expect(state.caret).toEqual(rowc(['den'], 2));
    legal(state);
  });
});

// ——— Ruling 8 sweep: no typed path produces an unfenced multi-unit pow base ———

describe('HARD RULE sweep (ruling 8) — no typed path produces an unfenced multi-unit pow base; every intermediate state passes the fromJSON gate with a resolving caret', () => {
  it('`/` or `^` at a LEFT-flank station of a whole structure wraps it into the new structure; the caret lands at the empty left slot (2026-12-15 cutover fix: the row caret aimed at the null left slot and threw the caret-normalization invariant)', () => {
    const seed = { v: 2 as const, root: frac(num(1), num(2)) };
    const st = { ...initSession(seed), caret: { kind: 'node', path: [], side: 'left' } as Caret };
    const s1 = typeToken(st, { t: 'pow' });
    expectTree(s1, pow(null, expr(frac(num(1), num(2)))));
    expect(s1.caret).toEqual(slotc([], 'base'));
    legal(s1);
    const s2 = typeToken(st, { t: 'divide' });
    expectTree(s2, frac(null, expr(frac(num(1), num(2)))));
    expect(s2.caret).toEqual(slotc([], 'num'));
    legal(s2);
  });

  it('property: seeded random typing+movement sequences never build an unfenced multi-unit pow base; every intermediate state passes the fromJSON gate with a resolving caret', { timeout: 30000 }, () => {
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
          // 2026-12-15 cutover: the left-flank structure-key crash is fixed (the
          // caret lands at the empty left slot) — every token must type cleanly.
          state = typeToken(state, token);
        }
        const env = envelopeOf(state);
        expect(caretResolvesIn(env, state.caret), `caret resolves after ${tokens.join(' ')}`).toBe(true);
        expect(() => initSession(env), `fromJSON gate after ${tokens.join(' ')}`).not.toThrow();
        expect(powBaseViolation(env.root, 'root'), `no unfenced pow base after ${tokens.join(' ')}`).toBeNull();
      }
    }
  });
});

describe('RULING 8 (contract) — fromJSON rejects the unfenced pow-base cheat shapes; accepts the legal ones', () => {
  it('fromJSON REJECTS the cheat shapes at the contract boundary (stored docs / reseeds)', () => {
    // multi-unit unfenced expr as the pow base
    expect(() => fromJSON({ v: 2, root: pow(expr(num(2), glyph('+'), num(3)), num(4)) })).toThrowError(/pow base must be a single node/);
    // the same nested inside an expr cell
    expect(() => fromJSON({ v: 2, root: expr(num(1), pow(expr(sym('a'), sym('b')), num(2))) })).toThrowError(/pow base must be a single node/);
    // 50mm^2 cheat: valued unit as pow base
    expect(() => fromJSON({ v: 2, root: pow({ type: 'unit', value: num(50), unit: 'mm' }, num(2)) })).toThrowError(/valued unit/);
    // the deleted v1 tags reject as unknown
    expect(() => fromJSON({ v: 2, root: { type: 'op', op: 'add', args: [num(1)] } as unknown as NodeJson })).toThrowError(/unknown type tag "op"/);
    expect(() => fromJSON({ v: 2, root: { type: 'group', parens: 'always', child: num(1) } as unknown as NodeJson })).toThrowError(/unknown type tag "group"/);
  });

  it('fromJSON ACCEPTS the legal shapes: fully paren-wrapped span base, valueless unit base, single-cell expr base, frac base', () => {
    expect(() => fromJSON({ v: 2, root: pow(expr(glyph('('), num(5), sym('x'), glyph(')')), num(2)) })).not.toThrow();
    expect(() => fromJSON({ v: 2, root: pow(expr(unit(null, 'mm')), num(2)) })).not.toThrow();
    expect(() => fromJSON({ v: 2, root: pow(expr(sym('x')), num(2)) })).not.toThrow();
    expect(() => fromJSON({ v: 2, root: pow(frac(num(1), num(2)), num(2)) })).not.toThrow();
  });

  it('testlog rec-mxlk6c42-0 repro (v2 shapes): `(5x)` + `^2` — the CLOSED paren span grabs whole as the pow base; `+` at the base end stays INSIDE the single base cell, never an unfenced multi-unit base', () => {
    let state = typeSeq([open, d('5'), s('x'), close]);
    state = applyOp(state, { op: 'move', dir: 'right' }); // row end: N3, stays
    expect(state.caret).toEqual(rowc([], 4));
    state = typeToken(state, { t: 'pow' });
    state = typeToken(state, d('2'));
    // the closed paren span is the ONE legal multi-cell pow base (one expr cell)
    const built = expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), expr(num(2))));
    expectTree(state, built);
    expect(state.caret).toEqual(tokc([0, 'exp', 0], 1));
    // typing at the base expr's end stays INSIDE the base cell — the base is one
    // expr cell, so no unfenced multi-unit base can ever form (the gate holds structurally)
    const atBaseEnd = at(built, rowc([0, 'base'], 4));
    const afterPlus = typeToken(atBaseEnd, plus);
    expectTree(afterPlus, expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')'), glyph('+')), expr(num(2)))));
    expect(afterPlus.caret).toEqual(rowc([0, 'base'], 5));
    legal(afterPlus);
    // a `*` there splices inside the base the same way (flat, one unit + sep — gate-legal)
    const afterTimes = typeToken(atBaseEnd, times);
    expectTree(afterTimes, expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')'), glyph('*')), expr(num(2)))));
    expect(afterTimes.caret).toEqual(rowc([0, 'base'], 5));
    legal(afterTimes);
    // and the `+5` at the exponent start splices into the exponent, not the base
    const atExpStart = at(built, tokc([0, 'exp', 0], 0));
    const expPlus = typeToken(atExpStart, plus);
    expectTree(expPlus, expr(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), expr(glyph('+'), num(2)))));
    expect(expPlus.caret).toEqual(rowc([0, 'exp'], 1));
    legal(expPlus);
  });

  it('`2+3` row-end seam + `*` → expr[2, +, 3, *] — the 14 reading; completing with 4 evaluates 14, NEVER 20', () => {
    const state = typeToken(at(expr(num(2), glyph('+'), num(3)), rowc([], 3)), times);
    expectTree(state, expr(num(2), glyph('+'), num(3), glyph('*')));
    expect(state.caret).toEqual(rowc([], 4));
    legal(state);
    const filled = typeToken(state, d('4'));
    expectTree(filled, expr(num(2), glyph('+'), num(3), glyph('*'), num(4)));
    expect(fromJSON(envelopeOf(filled))!.toMathNode().evaluate()).toBe(14); // mathjs precedence at projection
    legal(filled);
  });

  it('`*` at the row START of `2+3` → expr[*, 2, +, 3] — the left-edge mirror', () => {
    const state = typeToken(at(expr(num(2), glyph('+'), num(3)), rowc([], 0)), times);
    expectTree(state, expr(glyph('*'), num(2), glyph('+'), num(3)));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('`*` at an interior seam of `2+3+4` → expr[2, +, 3, +, *, 4] — flat, at the caret', () => {
    const state = typeToken(at(expr(num(2), glyph('+'), num(3), glyph('+'), num(4)), rowc([], 4)), times);
    expectTree(state, expr(num(2), glyph('+'), num(3), glyph('+'), glyph('*'), num(4)));
    expect(state.caret).toEqual(rowc([], 5));
    legal(state);
  });

  it('testlog rec-mxlrvbn0-1 repro — a token edge in a multiply row splices flat at the caret: `5N×m|` + `+` → expr[5N, ×, m, +]', () => {
    const unit5N: NodeJson = { type: 'unit', value: num(5), unit: 'N' };
    const seed = expr(unit5N, glyph('*'), sym('m'));
    const end = typeToken(at(seed, tokc([2], 1)), plus);
    expectTree(end, expr(unit5N, glyph('*'), sym('m'), glyph('+')));
    expect(end.caret).toEqual(rowc([], 4));
    legal(end);
    const subSt = typeToken(at(seed, tokc([2], 1)), minus);
    expectTree(subSt, expr(unit5N, glyph('*'), sym('m'), glyph('-')));
    legal(subSt);
    const head = typeToken(at(seed, tokc([2], 0)), plus);
    expectTree(head, expr(unit5N, glyph('*'), glyph('+'), sym('m')));
    expect(head.caret).toEqual(rowc([], 3));
    legal(head);
    const nested = expr(num(2), glyph('+'), num(3), glyph('*'), sym('x'));
    const lifted = typeToken(at(nested, tokc([4], 1)), plus);
    expectTree(lifted, expr(num(2), glyph('+'), num(3), glyph('*'), sym('x'), glyph('+')));
    expect(lifted.caret).toEqual(rowc([], 6));
    legal(lifted);
    const flat = typeToken(at(seed, tokc([2], 1)), times);
    expectTree(flat, expr(unit5N, glyph('*'), sym('m'), glyph('*')));
    expect(flat.caret).toEqual(rowc([], 4));
    legal(flat);
  });

  it('parens still fence: `(5x)` + `^` + `2` → pow{expr[(,5,x,)], expr[2]} — the ONE legal multi-cell base (a closed paren span grabs whole)', () => {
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

  it('mathjs parser-parity pins at the projection', () => {
    // 2+3*4 = 14
    expect(fromJSON({ v: 2, root: expr(num(2), glyph('+'), num(3), glyph('*'), num(4)) })!.toMathNode().evaluate()).toBe(14);
    // 5+x/y+10 = 16.5 at x=6, y=4
    expect(
      fromJSON({ v: 2, root: expr(num(5), glyph('+'), frac(expr(sym('x')), expr(sym('y'))), glyph('+'), num(10)) })!
        .toMathNode().evaluate({ x: 6, y: 4 }),
    ).toBe(16.5);
    // flat (2^3)+4 = 12 vs pow(2, expr[3+4]) = 128
    expect(fromJSON({ v: 2, root: expr(pow(expr(num(2)), expr(num(3))), glyph('+'), num(4)) })!.toMathNode().evaluate()).toBe(12);
    expect(fromJSON({ v: 2, root: expr(pow(expr(num(2)), expr(num(3), glyph('+'), num(4)))) })!.toMathNode().evaluate()).toBe(128);
    // (1+2)*(3+4) = 21
    expect(
      fromJSON({ v: 2, root: expr(glyph('('), num(1), glyph('+'), num(2), glyph(')'), glyph('*'), glyph('('), num(3), glyph('+'), num(4), glyph(')')) })!
        .toMathNode().evaluate(),
    ).toBe(21);
    // a+-b = -1 at a=2, b=3
    expect(fromJSON({ v: 2, root: expr(sym('a'), glyph('+'), glyph('-'), sym('b')) })!.toMathNode().evaluate({ a: 2, b: 3 })).toBe(-1);
  });
});

// ——— The pow base slot holds an expr: the base token’s edges type into it (contract backstop guards the base) ———

describe('pow base slot (an expr cell): the base token’s offset-0 edge — a digit splice there is contract-rejected (ruling 8 backstop), an operator splices inside the base, BS is a no-op', () => {
  // expr[5, +, x^2] with an expr-wrapped base, caret at the base token's left edge
  const seed = () => expr(num(5), glyph('+'), pow(expr(sym('x')), num(2)));
  const base0 = tokc([2, 'base', 0], 0);
  const baseEnd = tokc([2, 'base', 0], 1);

  it('reachability: ArrowRight from after the 5 lands at node([1]) (the `+` glyph cell)', () => {
    const st = at(seed(), tokc([0], 1));
    const moved = applyOp(st, { op: 'move', dir: 'right' });
    expect(moved.caret).toEqual(node([1]));
  });

  it('base@0: digit → silent no-op (the splice would make a 2-unit unfenced base — contract-rejected); `+` splices a glyph INSIDE the base expr; BS is a no-op', () => {
    const five = typeToken(at(seed(), base0), d('5'));
    expectTree(five, seed());
    expect(five.log.length).toBe(0);
    legal(five);
    const plusSt = typeToken(at(seed(), base0), plus);
    expectTree(plusSt, expr(num(5), glyph('+'), pow(expr(glyph('+'), sym('x')), num(2))));
    expect(plusSt.caret).toEqual(rowc([2, 'base'], 1));
    legal(plusSt);
    const bs = backspace(at(seed(), base0));
    expectTree(bs, seed());
    expect(bs.caret).toEqual(base0);
  });

  it('guards: the base token’s RIGHT edge keeps the in-token behavior — digit glues into the base name, `+` splices at the base end; a lone-root pow base@0 has no cell seam and stays a no-op', () => {
    const seedState = seed();
    const rightDigit = typeToken(at(seedState, baseEnd), d('5'));
    expectTree(rightDigit, expr(num(5), glyph('+'), pow(expr(sym('x5')), num(2)))); // digit-glue, unchanged control
    expect(rightDigit.caret).toEqual(tokc([2, 'base', 0], 2));
    legal(rightDigit);
    const rightPlus = typeToken(at(seedState, baseEnd), plus);
    expectTree(rightPlus, expr(num(5), glyph('+'), pow(expr(sym('x'), glyph('+')), num(2))));
    expect(rightPlus.caret).toEqual(rowc([2, 'base'], 2));
    legal(rightPlus);
    const lone = at(pow(expr(sym('x')), num(2)), tokc(['base', 0], 0));
    const loneDigit = typeToken(lone, d('5'));
    expectTree(loneDigit, pow(expr(sym('x')), num(2))); // unchanged silent no-op — contract-rejected
    expect(loneDigit.log.length).toBe(0);
    expect(backspace(lone)).toBe(lone); // D4 pattern
  });
});

// ——— T7 undo: one structure key = one log entry (U2/S-083); redo mirrors ———

describe('T7 — undo: one structure key = one log entry (U2/S-083); redo mirrors', () => {
  it('undo unwinds the whole creation including the grab — `b` back in the row, caret restored; redo re-applies', () => {
    const seed = expr(sym('a'), glyph('+'), sym('b'));
    const caret = rowc([], 3);
    const state = typeToken(at(seed, caret), { t: 'divide' });
    expect(state.log.length).toBe(1);
    const back = undo(state);
    expectTree(back, seed);
    expect(back.caret).toEqual(caret);
    legal(back);
    const again = redo(back);
    expectTree(again, expr(sym('a'), glyph('+'), frac(expr(sym('b')), null)));
    expect(again.caret).toEqual(slotc([2], 'den'));
    legal(again);
  });

  it('undo unwinds a mid-token split: the unsplit token AND its in-token caret return byte-exactly (S-083 pattern)', () => {
    const state = typeToken(at(num(123), tokc([], 1)), { t: 'divide' });
    expectTree(state, frac(expr(num(1)), expr(num(23))));
    const back = undo(state);
    expectTree(back, num(123));
    expect(back.caret).toEqual(tokc([], 1));
    legal(back);
  });
});

describe('T7 render pins: every structure-key state renders its □ slots (S-018/S-019/S-025/S-027)', () => {
  it('the string renderer paints □ for each created empty slot (slots hold exprs, rendered as their mrow)', () => {
    const den = typeToken(at(sym('a'), node([])), { t: 'divide' });
    expect(toMathML(fromJSON(envelopeOf(den))!)).toBe('<math><mfrac><mrow><mi>a</mi></mrow><mi>□</mi></mfrac></math>');
    const exp = typeToken(at(sym('a'), node([])), { t: 'pow' });
    expect(toMathML(fromJSON(envelopeOf(exp))!)).toBe('<math><msup><mrow><mi>a</mi></mrow><mi>□</mi></msup></math>');
    const emptyFrac = typeToken(initSession(), { t: 'divide' });
    expect(toMathML(fromJSON(envelopeOf(emptyFrac))!)).toBe('<math><mfrac><mi>□</mi><mi>□</mi></mfrac></math>');
    const emptyPow = typeToken(at(expr(sym('a'), glyph('+')), rowc([], 2)), { t: 'pow' });
    expect(toMathML(fromJSON(envelopeOf(emptyPow))!)).toContain('<msup><mrow><mi>a</mi></mrow><mi>□</mi></msup>');
  });
});

// ——— Rejections are silent no-ops ———

describe('the standing rejection pattern: rejected keys are silent no-ops', () => {
  it('second dot in a number (S-013), comma outside any call, Space in a void', () => {
    expectNoop(at(num(5.5), tokc([], 3)), dot);
    expectNoop(at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 1)), comma);
    expectNoop(initSession(), space);
    expectNoop(initSession(), comma);
  });
});

// ——— One op per typed token; undo steps one token back ———

describe('discipline: one typed token = one op = one undo step; movement never logs', () => {
  it('a long mixed sequence logs at most one op per token (in an expr a Space only arms the boundary — it never logs; a Space in a void still never logs)', () => {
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
    const state = at(expr(sym('a'), glyph('+'), sym('b')), rowc([], 1));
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

/** Operator-name sanity for the glyph set. */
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
