// The `=` key feature (2026-11-11, owner ruling A1–A7) — engine + AST acceptance
// pins. A1: eager insertion at the root row splitting EVERYTHING left/right of
// the caret (one place op = one undo unit). A2: the lhs is freely editable
// content. A3: empty slots render □ in both renderers. A4: the `=` glyph is a
// binding glyph — BS/Del at it splices lhs+rhs back into one flat expr row. A5:
// root-only firing (silent no-op everywhere else / inside an existing assign)
// + assignment-ness as a live eval state (isEvaluable). A6: the additive
// `assign` node, shape-only fromJSON, AssignmentNode projection.
//
// Amended: 2026-12-15 (expr-node cutover). The root row is the root `expr`:
// `=` splits its CELLS at the caret (lhs cells | rhs cells of the assign, each
// side wrapped in one expr — exprWrap — or null when empty); row-caret indices
// shift over the glyph cells (v1 row index i of an op row = v2 index 2i; a v1
// arg k is v2 cell 2k). A4's splice concatenates the two sides' cells into ONE
// expr with the caret at the lhs cell count — the v1 implicit-pair / merge-table
// junction manufacturing is gone (no pending nulls, no implicit rows on expr
// rows). A lone structure at the root grabs whole via its after-station / left
// flank; parens are flat glyph cells of the wrapping expr.

import { describe, expect, it } from 'vitest';
import { parse } from 'mathjs';
import {
  AssignNode,
  fromJSON,
  isEvaluable,
  NumberNode,
  SubscriptNode,
  toJSON,
  toMathML,
  type Envelope,
  type ExprGlyph,
  type NodeJson,
} from '../src/ast/index.js';
import {
  backspace,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  envelopeOf,
  forwardDelete,
  initSession,
  parenPartnerOf,
  redo,
  resolveMove,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const rootN = (r: NodeJson | null): NodeJson => ({ type: 'root', radicand: r });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const asg = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson => ({ type: 'assign', lhs, rhs });
const sub = (base: string, s: string): NodeJson => ({ type: 'sub', base, sub: s });

const EQ: TypedToken = { t: 'assign' };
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
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });
const rootIsEvaluable = (root: NodeJson | null): boolean => isEvaluable(fromJSON({ v: 2, root }));

const row = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tok = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const nodeC = (path: readonly (number | string)[], side?: 'left' | 'right'): Caret => ({
  kind: 'node',
  path,
  ...(side !== undefined ? { side } : {}),
});

// ——— A1: eager insertion at every ruled root-row position ———

describe('A1 — `=` inserts eagerly at the root expr, one op = one undo unit', () => {
  it('from the completely empty formula: □=□, caret in the LHS (S-025 A template)', () => {
    const next = typeToken(initSession(), EQ);
    expectTree(next, asg(null, null));
    expect(next.caret).toEqual({ kind: 'slot', path: [], slot: 'lhs' });
    expect(next.log.length).toBe(1);
    expectLegal(next);
  });

  it('mid-row: at `a+b|+c` (row 4, right of the second `+`) the cells left of the caret are the LHS expr, caret at the RHS start', () => {
    const next = typeToken(at(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')), row([], 4)), EQ);
    expectTree(next, asg(expr(sym('a'), glyph('+'), sym('b'), glyph('+')), expr(sym('c'))));
    expect(next.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expect(next.log.length).toBe(1);
    expectLegal(next);
  });

  it('mid-row at the glyph’s left seam (row 3, `a+b|+c` → `a+b|+c` splits at the caret cell boundary): lhs `a+b`, rhs `+c`', () => {
    const next = typeToken(at(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')), row([], 3)), EQ);
    expectTree(next, asg(expr(sym('a'), glyph('+'), sym('b')), expr(glyph('+'), sym('c'))));
    expect(next.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(next);
  });

  it('mid-row with a row RHS: at `a|+b+c` (row 2) the RHS is the cells right of the caret, caret at the RHS start', () => {
    const next = typeToken(at(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')), row([], 2)), EQ);
    expectTree(next, asg(expr(sym('a'), glyph('+')), expr(sym('b'), glyph('+'), sym('c'))));
    expect(next.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(next);
  });

  it('symbol token interior: `ab|c` splits the token (lhs `a`… `bc` halves)', () => {
    const next = typeToken(at(expr(sym('abc')), tok([0], 1)), EQ);
    expectTree(next, asg(expr(sym('a')), expr(sym('bc'))));
    expect(next.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(next);
  });

  it('number token interior: `12|3` halves the number (123 → 12 = 3)', () => {
    const next = typeToken(at(expr(num(123)), tok([0], 2)), EQ);
    expectTree(next, asg(expr(num(12)), expr(num(3))));
    expect(next.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(next);
  });

  it('token end: `ab|` grabs the whole token cell as LHS, □ RHS, caret at the RHS □', () => {
    const next = typeToken(at(expr(sym('ab')), tok([0], 2)), EQ);
    expectTree(next, asg(expr(sym('ab')), null));
    expect(next.caret).toEqual({ kind: 'slot', path: [], slot: 'rhs' });
    expectLegal(next);
  });

  it('offset 0 with content: □ LHS + the content cells in the RHS, caret at the RHS start', () => {
    const rowState = typeToken(at(expr(sym('a'), glyph('+'), sym('b')), row([], 0)), EQ);
    expectTree(rowState, asg(null, expr(sym('a'), glyph('+'), sym('b'))));
    expect(rowState.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    const tokState = typeToken(at(expr(sym('ab')), tok([0], 0)), EQ);
    expectTree(tokState, asg(null, expr(sym('ab'))));
    expect(tokState.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(rowState);
    expectLegal(tokState);
  });

  it('a token cell of the root expr splits with its row: `x + a|b` → lhs `x+a`, rhs `b`', () => {
    const next = typeToken(at(expr(sym('x'), glyph('+'), sym('ab')), tok([2], 1)), EQ);
    expectTree(next, asg(expr(sym('x'), glyph('+'), sym('a')), expr(sym('b'))));
    expect(next.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(next);
  });

  it('a lone structure at the root grabs whole: after-station `(a+b)/2|` → LHS the frac, □ RHS; left flank → □ LHS + the frac RHS', () => {
    const f = frac(expr(sym('a'), glyph('+'), sym('b')), expr(num(2)));
    const after = typeToken(at(f, nodeC([])), EQ);
    expectTree(after, asg(expr(f), null));
    expect(after.caret).toEqual({ kind: 'slot', path: [], slot: 'rhs' });
    const before = typeToken(at(f, nodeC([], 'left')), EQ);
    expectTree(before, asg(null, expr(f)));
    expect(before.caret).toEqual({ kind: 'node', path: ['rhs', 0], side: 'left' });
    expectLegal(after);
    expectLegal(before);
  });

  it('a paren-wrapped root expr (the v2 group) grabs whole at its node caret: `(a+b)|` → LHS the paren span, □ RHS', () => {
    const pe = expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'));
    const next = typeToken(at(pe, nodeC([])), EQ);
    expectTree(next, asg(pe, null));
    expect(next.caret).toEqual({ kind: 'slot', path: [], slot: 'rhs' });
    expectLegal(next);
  });

  it('a juxtaposition seam station splits at the caret — the seam dissolves into the two slots', () => {
    // legal juxtaposition `5|x`: the row seam at index 1 — lhs 5, rhs x
    const legal = typeToken(at(expr(num(5), sym('x')), row([], 1)), EQ);
    expectTree(legal, asg(expr(num(5)), expr(sym('x'))));
    expect(legal.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    // illegal juxtaposition `x|5` at the right cell’s offset 0: split at the token edge
    const illegal = typeToken(at(expr(sym('x'), num(5)), tok([1], 0)), EQ);
    expectTree(illegal, asg(expr(sym('x')), expr(num(5))));
    expect(illegal.caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
    expectLegal(legal);
    expectLegal(illegal);
  });

  it('insertion + split + grab is ONE undo unit — undo byte-restores the unsplit expr AND caret, redo replays', () => {
    const seed = at(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')), row([], 4));
    const next = typeToken(seed, EQ);
    expect(next.log.length).toBe(1);
    const back = undo(next);
    expect(j(treeOf(back))).toBe(j(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c'))));
    expect(j(back.caret)).toBe(j({ kind: 'row', path: [], index: 4 }));
    const re = redo(back);
    expect(j(treeOf(re))).toBe(j(asg(expr(sym('a'), glyph('+'), sym('b'), glyph('+')), expr(sym('c')))));
    expect(j(re.caret)).toBe(j({ kind: 'row', path: ['rhs'], index: 0 }));
  });
});

// ——— A5: root-only firing — silent no-op everywhere else ———

describe('A5 — `=` fires only at the root row; inside an existing assign it is a silent no-op', () => {
  it('no-op inside the assign slots (lhs □, rhs, in-token positions, node-on-assign)', () => {
    const cases: [NodeJson, Caret][] = [
      [asg(null, null), { kind: 'slot', path: [], slot: 'lhs' }],
      [asg(null, null), { kind: 'slot', path: [], slot: 'rhs' }],
      [asg(sym('x'), expr(sym('ab'))), tok(['rhs', 0], 1)],
      [asg(expr(sym('ab')), num(5)), tok(['lhs', 0], 1)],
      [asg(sym('x'), num(5)), nodeC([])],
      [asg(expr(sym('a'), glyph('+'), sym('b')), num(5)), row(['lhs'], 1)],
    ];
    for (const [root, caret] of cases) {
      const state = at(root, caret);
      const next = typeToken(state, EQ);
      expect(next).toBe(state); // byte-identical silent no-op: nothing logged
      expect(next.log.length).toBe(0);
    }
  });

  it('no-op at non-root-row positions (a slot of a root frac, an expr in a frac slot, a nested token)', () => {
    const cases: [NodeJson, Caret][] = [
      [frac(null, num(2)), { kind: 'slot', path: [], slot: 'num' }],
      [frac(expr(sym('a'), glyph('+'), sym('b')), num(2)), row(['num'], 3)],
      [frac(num(12), num(2)), tok(['num'], 1)],
      [expr(sym('x'), glyph('+'), frac(expr(sym('a')), expr(sym('b')))), tok([2, 'num', 0], 0)],
    ];
    for (const [root, caret] of cases) {
      const state = at(root, caret);
      expect(typeToken(state, EQ)).toBe(state);
    }
  });

  it('nesting/chaining impossible by construction: a seeded nested assign also no-ops on `=`', () => {
    const root = asg(sym('x'), frac(asg(sym('y'), expr(num(1))), expr(num(2))));
    const caret: Caret = tok(['rhs', 'num', 'lhs'], 1);
    const state = at(root, caret);
    expect(typeToken(state, EQ)).toBe(state);
    expectLegal(state);
  });
});

// ——— A2/A6: the LHS is freely editable; assignment-ness re-derives live ———

describe('A2 — the LHS is freely editable content (never atomic, never frozen)', () => {
  it('in-token T3 glue at any offset incl. digit-glue: `x1` is a legal symbol name', () => {
    const glued = typeToken(at(asg(expr(sym('x')), num(5)), tok(['lhs', 0], 1)), s('1'));
    expectTree(glued, asg(expr(sym('x1')), num(5)));
    expect(glued.caret).toEqual(tok(['lhs', 0], 2));
    const mid = typeToken(at(asg(expr(sym('ab')), num(5)), tok(['lhs', 0], 1)), s('c'));
    expectTree(mid, asg(expr(sym('acb')), num(5)));
    expectLegal(glued);
    expectLegal(mid);
  });

  it('letter-wise D1 deletion inside the LHS', () => {
    const state = at(asg(expr(sym('ab')), num(5)), tok(['lhs', 0], 2));
    const next = backspace(state);
    expectTree(next, asg(expr(sym('a')), num(5)));
    expect(next.caret).toEqual(tok(['lhs', 0], 1));
  });

  it('multi-cell LHS is a normal storable state while it lasts', () => {
    const state = at(asg(expr(sym('a'), glyph('+'), sym('b')), num(5)), row(['lhs'], 2));
    expectLegal(state);
    expect(rootIsEvaluable(asg(expr(sym('a'), glyph('+'), sym('b')), num(5)))).toBe(false); // declined, still stored
    const typed = typeToken(state, s('c'));
    expect(typed).not.toBe(state); // editable — glues into the right-adjacent symbol cell
    expectTree(typed, asg(expr(sym('a'), glyph('+'), sym('cb')), num(5)));
  });
});

describe('A5/A6 — assignment-ness re-derives continuously with the LHS content (both directions)', () => {
  it('live → declined on a breaking edit (symbol emptied)', () => {
    expect(rootIsEvaluable(asg(sym('x'), num(3)))).toBe(true);
    const state = at(asg(sym('x'), num(3)), tok(['lhs'], 1));
    const next = backspace(state);
    expectTree(next, asg(null, num(3)));
    expect(next.caret).toEqual({ kind: 'slot', path: [], slot: 'lhs' });
    expect(rootIsEvaluable(treeOf(next))).toBe(false);
  });

  it('declined → live on a rename into a bare symbol', () => {
    expect(rootIsEvaluable(asg(num(5), num(3)))).toBe(false); // number LHS: declined
    const emptied = backspace(at(asg(num(5), num(3)), tok(['lhs'], 1)));
    expectTree(emptied, asg(null, num(3)));
    expect(emptied.caret).toEqual({ kind: 'slot', path: [], slot: 'lhs' });
    const renamed = typeToken(emptied, s('x'));
    expectTree(renamed, asg(expr(sym('x')), num(3))); // the typed slot content wraps in an expr
    expect(renamed.caret).toEqual(tok(['lhs', 0], 1));
    expect(rootIsEvaluable(treeOf(renamed))).toBe(true); // assignLhsName unwraps the single-cell expr
  });

  it('every other LHS shape is DECLINED evaluation but storable + renders (no dissolve)', () => {
    const shapes: [string, NodeJson | null][] = [
      ['empty', null],
      ['number', num(5)],
      ['multi-cell row', expr(sym('a'), glyph('+'), sym('b'))],
      ['paren span', expr(glyph('('), sym('a'), glyph(')'))],
      ['structure', frac(num(1), num(2))],
      ['unit', unit(num(5), 'm')],
      ['empty-name symbol', sym('')],
    ];
    for (const [label, lhs] of shapes) {
      const root = asg(lhs, num(3));
      expect(() => fromJSON({ v: 2, root })).not.toThrow();
      expect(rootIsEvaluable(root)).toBe(false);
      expect(toMathML(fromJSON({ v: 2, root }))).toContain('=');
      expect(label).toBeTruthy();
    }
    // RHS must be evaluable too
    expect(rootIsEvaluable(asg(sym('x'), null))).toBe(false);
    expect(rootIsEvaluable(asg(sym('x'), expr(num(5), glyph('+'), num(3))))).toBe(true);
  });
});

// ——— OA-sub-lhs: one label-legal SubscriptNode LHS is a live assignment (rule-4 projection identity) ———

describe('OA-sub-lhs — the LHS may be one SubscriptNode; it names the block base_sub', () => {
  it('a complete sub LHS is evaluable at the root; the state flips live with its parts and the rhs', () => {
    expect(rootIsEvaluable(asg(sub('x', 'max'), num(5)))).toBe(true);
    expect(rootIsEvaluable(asg(sub('x', ''), num(5)))).toBe(false); // empty sub part: incomplete
    expect(rootIsEvaluable(asg(sub('', 'max'), num(5)))).toBe(false); // empty base part
    expect(rootIsEvaluable(asg(sub('x', 'max'), null))).toBe(false); // rhs must be evaluable
    expect(rootIsEvaluable(asg(sub('x', 'max'), expr(num(5), glyph('+'))))).toBe(false); // dangling-glyph rhs: not evaluable
  });

  it('a hostile-label sub LHS is rejected at fromJSON — and refused by the gate even when constructed directly', () => {
    expect(() => fromJSON({ v: 2, root: asg(sub('a+b', 'c'), num(5)) })).toThrow(/label part/);
    expect(() => fromJSON({ v: 2, root: asg(sub('x', 'a b'), num(5)) })).toThrow(/label part/);
    expect(isEvaluable(new AssignNode(new SubscriptNode('a+b', 'c'), new NumberNode(5)))).toBe(false);
    expect(isEvaluable(new AssignNode(new SubscriptNode('x', 'a b'), new NumberNode(5)))).toBe(false);
  });

  it('still root-only: a sub-LHS assign nested in a slot refuses the gate', () => {
    expect(rootIsEvaluable(frac(asg(sub('x', 'max'), num(1)), num(2)))).toBe(false);
    expect(rootIsEvaluable(rootN(asg(sub('x', 'max'), num(1))))).toBe(false);
  });

  it('the other LHS shapes stay declined next to the accepted sub (storable, render, persist)', () => {
    const shapes: [string, NodeJson | null][] = [
      ['empty', null],
      ['number', num(5)],
      ['multi-cell row', expr(sym('a'), glyph('+'), sym('b'))],
      ['paren span', expr(glyph('('), sym('a'), glyph(')'))],
      ['structure', frac(num(1), num(2))],
      ['unit', unit(num(5), 'm')],
      ['empty-name symbol', sym('')],
      ['empty-part sub', sub('x', '')],
    ];
    for (const [label, lhs] of shapes) {
      const root = asg(lhs, num(3));
      expect(() => fromJSON({ v: 2, root })).not.toThrow();
      expect(rootIsEvaluable(root), label).toBe(false);
      expect(toMathML(fromJSON({ v: 2, root }))).toContain('=');
    }
  });

  it('projection: AssignmentNode(SymbolNode x_max, …) — standalone parity with the typed `x_max = 5 + 3`', () => {
    const root = fromJSON({ v: 2, root: asg(sub('x', 'max'), expr(num(5), glyph('+'), num(3))) })!;
    const mn = root.toMathNode();
    expect(mn.type).toBe('AssignmentNode');
    expect(mn.toString()).toBe(parse('x_max = 5 + 3').toString());
    const scope: Record<string, unknown> = {};
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(mn.evaluate(scope)).toBe(8);
    expect(scope.x_max).toBe(8); // one name channel: the sub LHS defines x_max
    // declined sub shapes refuse the projection too
    expect(() => fromJSON({ v: 2, root: asg(sub('x', ''), num(3)) })!.toMathNode()).toThrow(/declined/);
    expect(() => fromJSON({ v: 2, root: asg(num(5), num(3)) })!.toMathNode()).toThrow(/declined/);
  });

  it('renders inline: the sub LHS renders its msub, the `=` glyph stays (byte-parallel)', () => {
    expect(toMathML(fromJSON({ v: 2, root: asg(sub('x', 'max'), num(5)) }))).toBe(
      '<math><mrow><msub><mi>x</mi><mi>max</mi></msub><mo>=</mo><mn>5</mn></mrow></math>',
    );
    expect(toMathML(fromJSON({ v: 2, root: asg(sub('x', ''), null) }))).toBe(
      '<math><mrow><msub><mi>x</mi><mi>□</mi></msub><mo>=</mo><mi>□</mi></mrow></math>',
    );
  });
});

// ——— A3: empty slots render □ in BOTH renderers, byte-parallel ———

describe('A3 — empty slots render □ (string renderer pins; DOM parity in the editor suite)', () => {
  it('□=□ from empty, □=rhs at offset 0, x=□ after conversion — the T7 split reading', () => {
    expect(toMathML(fromJSON({ v: 2, root: asg(null, null) }))).toBe(
      '<math><mrow><mi>□</mi><mo>=</mo><mi>□</mi></mrow></math>',
    );
    expect(toMathML(fromJSON({ v: 2, root: asg(null, num(5)) }))).toBe(
      '<math><mrow><mi>□</mi><mo>=</mo><mn>5</mn></mrow></math>',
    );
    expect(toMathML(fromJSON({ v: 2, root: asg(sym('x'), null) }))).toBe(
      '<math><mrow><mi>x</mi><mo>=</mo><mi>□</mi></mrow></math>',
    );
  });

  it('the □ persists while the slot is empty regardless of caret position (rendering is caret-independent)', () => {
    const root = fromJSON({ v: 2, root: asg(null, num(5)) });
    expect(toMathML(root)).toBe('<math><mrow><mi>□</mi><mo>=</mo><mn>5</mn></mrow></math>');
    const withCaret = at(asg(null, num(5)), tok(['rhs'], 0));
    expect(toMathML(fromJSON(envelopeOf(withCaret)))).toBe(toMathML(root));
  });
});

// ——— A4: the `=` glyph is a binding glyph — BS/Del splice the sides into ONE expr ———

describe('A4 — BS/Del at the `=` glyph removes it and splices the sides into one flat expr', () => {
  it('BS at the RHS start (row seam 0 / token offset 0): the sides concatenate as plain cells — `a+b=c` → `a+b c` with the caret at the lhs cell count; one undo unit', () => {
    const seedRoot = asg(expr(sym('a'), glyph('+'), sym('b')), expr(sym('c')));
    for (const caret of [row(['rhs'], 0), tok(['rhs', 0], 0)] as Caret[]) {
      const state = at(seedRoot, caret);
      const dec = decideBackspace(envelopeOf(state), state.caret);
      expect(dec.kind).toBe('glyph');
      const next = backspace(state);
      expectTree(next, expr(sym('a'), glyph('+'), sym('b'), sym('c')));
      expect(next.caret).toEqual({ kind: 'row', path: [], index: 3 }); // the splice seam = the lhs cell count
      expect(next.log.length).toBe(1);
      expectLegal(next);
    }
  });

  it('both sides multi-cell exprs: all rhs cells splice after the lhs cells', () => {
    const next = backspace(
      at(asg(expr(sym('a'), glyph('+'), sym('b')), expr(sym('c'), glyph('*'), sym('d'))), row(['rhs'], 0)),
    );
    expectTree(next, expr(sym('a'), glyph('+'), sym('b'), sym('c'), glyph('*'), sym('d')));
    expect(next.caret).toEqual({ kind: 'row', path: [], index: 3 });
    expectLegal(next);
  });

  it('single-cell sides splice into one expr — and the gate marks the resulting juxtaposition when it is illegal (no merge-table fusion in v2): `12=3` → `12 3` (num-num seam), `x=5` → `x 5` (sym-num seam)', () => {
    const numNext = backspace(at(asg(expr(num(12)), expr(num(3))), tok(['rhs', 0], 0)));
    expectTree(numNext, expr(num(12), num(3)));
    expect(numNext.caret).toEqual({ kind: 'row', path: [], index: 1 });
    expect(() => fromJSON(envelopeOf(numNext))).not.toThrow(); // storable
    expect(toMathML(fromJSON(envelopeOf(numNext))!)).toContain('integral-seam'); // rendered from the gate
    const symNext = backspace(at(asg(expr(sym('x')), expr(num(5))), tok(['rhs', 0], 0)));
    expectTree(symNext, expr(sym('x'), num(5)));
    expect(symNext.caret).toEqual({ kind: 'row', path: [], index: 1 });
    expect(toMathML(fromJSON(envelopeOf(symNext))!)).toContain('integral-seam');
  });

  it('a non-expr side contributes its single cell: `x=(a+b)` → BS at the rhs start → `x(a+b)` as flat cells (the sym|span juxtaposition seams)', () => {
    const pe = expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'));
    const next = backspace(at(asg(expr(sym('x')), pe), row(['rhs'], 0)));
    expectTree(next, expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    expect(next.caret).toEqual({ kind: 'row', path: [], index: 1 });
    expect(toMathML(fromJSON(envelopeOf(next))!)).toContain('integral-seam');
    expectLegal(next);
  });

  it('one empty side promotes the other (a single-cell side unwraps to the bare node); both empty → outright death', () => {
    const rhsEmpty = backspace(at(asg(expr(sym('x')), null), { kind: 'slot', path: [], slot: 'rhs' }));
    expectTree(rhsEmpty, sym('x'));
    expect(rhsEmpty.caret).toEqual({ kind: 'token', path: [], index: 1 });
    const lhsEmpty = backspace(at(asg(null, expr(num(5))), { kind: 'slot', path: [], slot: 'lhs' }));
    expectTree(lhsEmpty, num(5));
    expect(lhsEmpty.caret).toEqual({ kind: 'token', path: [], index: 0 });
    const dead = backspace(at(asg(null, null), { kind: 'slot', path: [], slot: 'lhs' }));
    expectTree(dead, null);
    expect(dead.caret).toEqual({ kind: 'empty' });
  });

  it('forward Del at the LHS end is the mirror (token end, container right flank, row end) — same splice', () => {
    const tokState = forwardDelete(at(asg(sym('x'), num(5)), tok(['lhs'], 1)));
    expectTree(tokState, expr(sym('x'), num(5)));
    expect(tokState.caret).toEqual({ kind: 'row', path: [], index: 1 });
    const flank = forwardDelete(at(asg(frac(expr(sym('a')), null), num(5)), nodeC(['lhs'], 'right')));
    expectTree(flank, expr(frac(expr(sym('a')), null), num(5)));
    expect(flank.caret).toEqual({ kind: 'row', path: [], index: 1 });
    const rowEnd = forwardDelete(at(asg(expr(sym('a'), glyph('+'), sym('b')), expr(num(5))), row(['lhs'], 3)));
    expectTree(rowEnd, expr(sym('a'), glyph('+'), sym('b'), num(5)));
    expect(rowEnd.caret).toEqual({ kind: 'row', path: [], index: 3 });
  });

  it('Del at a □ keeps the named no-op; BS at the assign’s after-station descends into the rhs', () => {
    const delNoop = decideDelete(
      envelopeOf(at(asg(sym('x'), null), { kind: 'slot', path: [], slot: 'rhs' })),
      { kind: 'slot', path: [], slot: 'rhs' },
    );
    expect(delNoop.kind).toBe('noop');
    const descend = backspace(at(asg(expr(sym('a')), expr(sym('b'), glyph('+'), sym('c'))), nodeC([])));
    expectTree(descend, asg(expr(sym('a')), expr(sym('b'), glyph('+'))));
    expect(descend.caret).toEqual({ kind: 'row', path: ['rhs'], index: 2 });
  });
});

// ——— A6: the AST + eval contract ———

describe('A6 — assign node contract: shape-only fromJSON, root-only gate, AssignmentNode projection', () => {
  it('toJSON/fromJSON round-trip; missing slots read as null; envelope stays v2', () => {
    const env: Envelope = { v: 2, root: asg(sym('x'), expr(num(5), glyph('+'), num(3))) };
    expect(toJSON(fromJSON(env))).toEqual(env);
    const missing = fromJSON({ v: 2, root: { type: 'assign' } });
    expect(toJSON(missing)).toEqual({ v: 2, root: asg(null, null) });
  });

  it('fromJSON validates SHAPE only: a declined-LHS envelope round-trips (no identifier check); bad shapes reject', () => {
    const declined: Envelope = { v: 2, root: asg(num(5), num(3)) };
    expect(toJSON(fromJSON(declined))).toEqual(declined);
    expect(() => fromJSON({ v: 2, root: { type: 'assign', lhs: [num(1)], rhs: null } })).toThrow(/single node/);
    expect(() => fromJSON({ v: 2, root: { type: 'assign', lhs: 42, rhs: null } })).toThrow(/node object/);
  });

  it('isEvaluable is root-only: an assign nested in a slot (seedable via fromJSON) refuses the gate', () => {
    const nested = fromJSON({ v: 2, root: frac(asg(sym('x'), num(1)), num(2)) });
    expect(isEvaluable(nested)).toBe(false);
    expect(isEvaluable(fromJSON({ v: 2, root: asg(sym('x'), num(1)) }))).toBe(true);
  });

  it('toMathNode projects mathjs AssignmentNode — standalone parity (declined shapes throw)', () => {
    const live = fromJSON({ v: 2, root: asg(sym('x'), expr(num(5), glyph('+'), num(3))) })!;
    const mn = live.toMathNode();
    expect(mn.type).toBe('AssignmentNode');
    expect(mn.toString()).toBe(parse('x = 5 + 3').toString());
    const scope: Record<string, unknown> = {};
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(mn.evaluate(scope)).toBe(8);
    expect(scope.x).toBe(8);
    expect(() => fromJSON({ v: 2, root: asg(num(5), num(3)) })!.toMathNode()).toThrow(/declined/);
    expect(() => fromJSON({ v: 2, root: asg(null, num(3)) })!.toMathNode()).toThrow(/empty/);
  });

  it('budgets and fence pairing see through the assign slots', () => {
    // depth budget: assign nests like any slot
    let deep: NodeJson = num(1);
    for (let i = 0; i < 101; i++) deep = asg(deep, num(0));
    expect(() => fromJSON({ v: 2, root: deep })).toThrow(/depth budget/);
    // expr paren glyph cells inside an assign slot pair by the local stack-scan
    const paired: Envelope = { v: 2, root: asg(sym('x'), expr(glyph('('), num(1), glyph(')'))) };
    expect(() => fromJSON(paired)).not.toThrow();
    expect(parenPartnerOf(paired, ['rhs', 0])).toEqual(['rhs', 2]);
    expect(parenPartnerOf(paired, ['rhs', 2])).toEqual(['rhs', 0]);
    // a dangling `)` cell is storable but pairs to nothing
    const dangling: Envelope = { v: 2, root: asg(sym('x'), expr(num(1), glyph(')'))) };
    expect(() => fromJSON(dangling)).not.toThrow();
    expect(parenPartnerOf(dangling, ['rhs', 1])).toBeNull();
    // an unclosed fn (close:false) in a slot is storable, refused by the eval gate
    const unclosed: Envelope = { v: 2, root: asg({ type: 'fn', name: 'sin', args: [null], close: false }, num(1)) };
    expect(() => fromJSON(unclosed)).not.toThrow();
    expect(isEvaluable(fromJSON(unclosed))).toBe(false);
  });
});

// ——— A5/A6 navigation: both slots walk-reachable per the two-slot pattern ———

describe('nav — the assign profile (flow lhs→rhs, horizontal edges across the glyph, no vertical edges)', () => {
  it('horizontal walk: lhs end → rhs start → rhs end exits; rhs start ← → lhs end', () => {
    const env: Envelope = { v: 2, root: asg(expr(sym('x')), expr(num(5))) };
    expect(resolveMove(env, tok(['lhs', 0], 1), 'right')).toEqual(tok(['rhs', 0], 0));
    expect(resolveMove(env, tok(['rhs', 0], 0), 'left')).toEqual(tok(['lhs', 0], 1));
    // from the empty lhs slot, → dives into the rhs
    expect(resolveMove(env, { kind: 'slot', path: [], slot: 'lhs' }, 'right')).toEqual(tok(['rhs', 0], 0));
    // no vertical edges: up/down climb and no-op at the root
    expect(resolveMove(env, { kind: 'slot', path: [], slot: 'lhs' }, 'down')).toBe(null);
    // rhs end → exits the formula end (N3 no-op at the bare assign root)
    expect(resolveMove(env, tok(['rhs', 0], 1), 'right')).toBe(null);
    expect(resolveMove(env, tok(['lhs', 0], 0), 'left')).toBe(null);
  });

  it('the slots are click/typing-reachable: caret resolution + firstEmpty natural continue', () => {
    const s1 = initSession({ v: 2, root: asg(null, expr(num(5))) });
    expect(s1.caret).toEqual({ kind: 'slot', path: [], slot: 'lhs' }); // natural continue into the empty lhs
    const s2 = initSession({ v: 2, root: asg(expr(sym('x')), expr(num(5))) });
    expect(caretResolvesIn(envelopeOf(s2), s2.caret)).toBe(true);
    // typing at the seeded lhs slot fills it (A2 surface; the fresh slot content wraps in an expr)
    const typed = typeToken(at(asg(null, expr(num(5))), { kind: 'slot', path: [], slot: 'lhs' }), s('x'));
    expectTree(typed, asg(expr(sym('x')), expr(num(5))));
    expect(typed.caret).toEqual(tok(['lhs', 0], 1));
    expect(rootIsEvaluable(treeOf(typed))).toBe(true);
  });
});
