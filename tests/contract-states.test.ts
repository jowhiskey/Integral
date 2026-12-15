// @vitest-environment jsdom
// Contract state layer (2026-12-15 expr-node rework, envelope v2): the
// □/bare render split (T7/S-023/S-025/S-027/S-079 + B-23: only an fn's
// FIRST argument is □ territory — later empty args render bare), the
// unclosed-fn state (close: false) and dangling paren glyph cells (storable +
// render, refused by the projection gate — the fence token is gone), the
// expr seam (the gate-rendered illegal-juxtaposition marker, S-098 family),
// and the glyph-cell parse projection (leading/doubled glyphs read unary
// through mathjs at projection — no unary nodes are ever stored). Pinned
// against the binding contract; behavior (typing/nav/clicks) is the expr-*
// and policy suites' territory.

import { describe, expect, it } from 'vitest';
import { parse } from 'mathjs';

import {
  FunctionNode,
  SymbolNode,
  fromJSON,
  isEvaluable,
  toMathML,
  toJSON,
  type Envelope,
  type ExprGlyph,
  type NodeJson,
} from '../src/ast/index.js';

import { caretAnchor } from '../src/editor/caret-overlay.js';
import { caretResolvesIn } from '../src/engine/index.js';
import { buildMathML } from '../src/editor/mathml-dom.js';
import type { Caret } from '../src/engine/index.js';
import { stubRects } from './editor-support.js';

// OA-seam-family (2) seam carrier (2026-12-15 rework: rendered between two
// adjacent operand units of an expr whose pair is illegal — the gate's own
// exprSeamIndices — not only num-num (S-098)). The mspace carries explicit
// MathML Core height/depth (its default height is 0 — a background-only paint
// would render a zero-height strip) and is VISIBLY WIDE + RED by default
// (inline style): an illegal split renders as an error state.
const SEAM =
  '<mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/>';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fnJson = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });
const mathOf = (root: NodeJson | null): string => toMathML(fromJSON(env(root))!);

// ——— 1. The □/bare render split (T7: 2D-slot placeholders vs BARE fn args) ———

describe('□: empty 2D-structure slots render exactly one visible placeholder', () => {
  it.each([
    ['frac numerator', { type: 'frac', num: null, den: num(2) }],
    ['frac denominator', { type: 'frac', num: num(2), den: null }],
    ['pow exponent', { type: 'pow', base: sym('x'), exp: null }],
    ['root radicand', { type: 'root', radicand: null }],
    ['root index (mroot with an empty index slot)', { type: 'root', radicand: num(2), index: null, mroot: true }],
    ['fn first argument', fnJson('f', [null])],
  ])('%s → exactly one □', (_label, root) => {
    const math = mathOf(root);
    expect(math).toContain('<mi>□</mi>');
    expect(math.split('□').length - 1).toBe(1);
  });

  it('both empty fraction slots → one □ per slot (two total)', () => {
    const math = mathOf({ type: 'frac', num: null, den: null });
    expect(math.split('□').length - 1).toBe(2);
  });

  it('□ persists independent of caret position (S-027) — rendering takes no caret', () => {
    // The MathML projection is a pure tree walk; the □ is the standing
    // affordance and never depends on where the caret sits.
    const a = mathOf({ type: 'frac', num: null, den: num(2) });
    expect(a).toContain('<mi>□</mi>');
    expect(mathOf({ type: 'frac', num: null, den: num(2) })).toBe(a);
  });

  it('v2 square-root semantics stay byte-unchanged; mroot is the additive empty-index encoding', () => {
    // index null WITHOUT the flag stays the complete square root;
    // WITH the flag the index slot exists and renders its □.
    expect(mathOf({ type: 'root', radicand: num(16) })).toBe('<math><msqrt><mn>16</mn></msqrt></math>');
    expect(mathOf({ type: 'root', radicand: num(16), index: null })).toBe('<math><msqrt><mn>16</mn></msqrt></math>');
    const mroot = fromJSON(env({ type: 'root', radicand: num(16), index: null, mroot: true }))!;
    expect(mroot.toMathML()).toBe('<math><mroot><mn>16</mn><mi>□</mi></mroot></math>');
    expect(isEvaluable(mroot)).toBe(false); // empty index slot: incomplete
    expect(() => mroot.toMathNode()).toThrow(/index slot is empty/);
    expect(toJSON(mroot)).toStrictEqual({ v: 2, root: { type: 'root', radicand: num(16), mroot: true } });
    expect(() =>
      fromJSON(env({ type: 'root', radicand: num(2), index: num(3), mroot: true })),
    ).toThrow(/mroot/); // the flag belongs to the EMPTY slot only
  });
});

describe('BARE: empty fn args beyond the first render NO placeholder (B-23); only the first arg is □ territory', () => {
  it.each([
    ['second arg empty', fnJson('f', [sym('a'), null]), '<math><mrow><mi>f</mi><mo fence="true">(</mo><mi>a</mi><mo>,</mo><mo fence="true">)</mo></mrow></math>'],
    ['interior arg empty (both commas render)', fnJson('f', [sym('a'), null, sym('b')]), '<math><mrow><mi>f</mi><mo fence="true">(</mo><mi>a</mi><mo>,</mo><mo>,</mo><mi>b</mi><mo fence="true">)</mo></mrow></math>'],
    ['two trailing empty args', fnJson('f', [null, null]), '<math><mrow><mi>f</mi><mo fence="true">(</mo><mi>□</mi><mo>,</mo><mo fence="true">)</mo></mrow></math>'],
    ['zero-arg call', fnJson('f', []), '<math><mrow><mi>f</mi><mo fence="true">(</mo><mo fence="true">)</mo></mrow></math>'],
  ])('%s renders bare (first arg keeps its □)', (_label, root, expected) => {
    expect(mathOf(root)).toBe(expected);
  });

  it('a bare (non-first) null arg renders zero □ anywhere', () => {
    expect(mathOf(fnJson('f', [sym('a'), null, sym('c')]))).not.toContain('□');
  });
});

// ——— 2. The bare-cell caret anchor (the overlay fallback) ———

describe('bare-cell caret anchor: a defined, visible anchor for every bare state', () => {
  const sepOf = (rendered: ReturnType<typeof buildMathML>, index: number): Element =>
    [...rendered.separators.entries()].find(([, s]) => s.index === index)![0];

  it('interior null arg cell → right edge of the preceding comma (left glyph wins)', () => {
    const root = fnJson('f', [sym('a'), null, sym('b')]);
    const e = env(root);
    const rendered = buildMathML(fromJSON(e)!, document);
    const stub = stubRects();
    stub.set(sepOf(rendered, 1), { left: 10, top: 2, width: 5, height: 11 });
    const anchor = caretAnchor(e, { kind: 'row', path: [], index: 1 } satisfies Caret, rendered);
    expect(anchor).toEqual({ x: 15, y: 2, height: 11 });
  });

  it('trailing null arg → right edge of the preceding comma; the end seam → right edge of the last filled cell', () => {
    const root = fnJson('f', [sym('x'), null]);
    const e = env(root);
    const rendered = buildMathML(fromJSON(e)!, document);
    const stub = stubRects();
    stub.setMath({ left: 0, top: 0, width: 30, height: 14 });
    stub.set(sepOf(rendered, 1), { left: 0, top: 0, width: 5, height: 14 });
    stub.set(rendered.elementByPath.get('[0]')!, { left: 10, top: 0, width: 20, height: 14 });
    expect(caretAnchor(e, { kind: 'row', path: [], index: 1 } satisfies Caret, rendered)).toEqual({ x: 5, y: 0, height: 14 });
    expect(caretAnchor(e, { kind: 'row', path: [], index: 2 } satisfies Caret, rendered)).toEqual({ x: 30, y: 0, height: 14 });
  });

  it('an empty args row anchors at the row owner — never invisible', () => {
    const root = fnJson('f', []);
    const e = env(root);
    const rendered = buildMathML(fromJSON(e)!, document);
    const stub = stubRects();
    stub.setMath({ left: 0, top: 4, width: 10, height: 16 });
    stub.set(rendered.elementByPath.get('[]')!, { left: 2, top: 4, width: 0, height: 16 });
    const anchor = caretAnchor(e, { kind: 'row', path: [], index: 0 } satisfies Caret, rendered);
    expect(anchor).toEqual({ x: 2, y: 4, height: 16 }); // the row owner's rect: visible, not 0
  });
});

// ——— 3. Unbalanced states (close:false fn, dangling paren glyph) + contract rejections ———

describe('unbalanced states: round-trip identity, refusal, render — and the v2 boundary rejections', () => {
  const unclosedFn = env(fnJson('sin', [sym('x')], false)); // `sin(x`
  const dangling = env(expr(sym('x'), glyph('+'), glyph(')'))); // `x+)` — a glyph cell, never a fence token

  it.each([
    ['fn without close', unclosedFn],
    ['dangling close glyph cell in an expr', dangling],
  ])('%s: fromJSON→toJSON round-trip identity (envelope v2)', (_label, e) => {
    const ast = fromJSON(e)!;
    expect(toJSON(ast)).toStrictEqual(e);
    expect(toJSON(fromJSON(toJSON(ast))!)).toStrictEqual(e);
  });

  it.each([
    ['fn without close', unclosedFn],
    ['expr containing a dangling close glyph', dangling],
  ])('%s: evaluation refuses via the structural/parse gate', (_label, e) => {
    expect(isEvaluable(fromJSON(e)!)).toBe(false);
  });

  it('renders: the unclosed fn stands open; the dangling `)` renders its fence glyph and carries NO seam', () => {
    expect(mathOf(unclosedFn.root)).toBe('<math><mrow><mi>sin</mi><mo fence="true">(</mo><mi>x</mi></mrow></math>');
    expect(mathOf(dangling.root)).toBe('<math><mrow><mi>x</mi><mo>+</mo><mo fence="true">)</mo></mrow></math>');
    expect(mathOf(dangling.root)).not.toContain('integral-seam'); // fences never seam
    expect(() => fromJSON(dangling)!.toMathNode()).toThrow(/does not parse/);
  });

  it('balanced states stay byte-unchanged: no close field is emitted when closed', () => {
    expect(toJSON(fromJSON(env(fnJson('sin', [sym('x')])))!)).toStrictEqual({ v: 2, root: fnJson('sin', [sym('x')]) });
    expect(toJSON(fromJSON(env(expr(num(5), sym('x'))))!)).toStrictEqual({ v: 2, root: expr(num(5), sym('x')) });
    expect(toJSON(fromJSON(env(num(5)))!)).toStrictEqual({ v: 2, root: num(5) });
  });

  it('validation: the v2 boundary rejects v1 envelopes and the deleted tags, and misplaced glyphs/cells', () => {
    expect(() => fromJSON({ v: 1, root: num(1) } as unknown as Envelope)).toThrow(/unsupported envelope version 1/);
    expect(() => fromJSON(env({ type: 'op', op: 'add', args: [num(1)] } as unknown as NodeJson))).toThrow(/unknown type tag "op"/);
    expect(() => fromJSON(env({ type: 'group', parens: 'always', child: sym('x') } as unknown as NodeJson))).toThrow(/unknown type tag "group"/);
    expect(() => fromJSON(env({ type: 'fence', side: 'close' } as unknown as NodeJson))).toThrow(/unknown type tag "fence"/);
    // a glyph cell is legal ONLY as a direct cell of an expr
    expect(() => fromJSON(env(glyph(')')))).toThrow(/glyph cell is legal only inside expr cells/);
    expect(() => fromJSON(env(frac(glyph(')'), num(2))))).toThrow(/glyph cell is legal only inside expr cells/);
    // expr cells are never null and never expr/assign
    expect(() => fromJSON(env(expr(null as unknown as NodeJson)))).toThrow(/must not be null/);
    expect(() => fromJSON(env(expr(expr(num(1)))))).toThrow(/'expr' node is not legal as an expr cell/);
    expect(() => fromJSON(env(expr({ type: 'assign', lhs: null, rhs: null } as unknown as NodeJson)))).toThrow(/'assign' node is not legal as an expr cell/);
    // the glyph set is exactly + - * mod ( ) ,
    expect(() => fromJSON(env(expr({ type: 'glyph', glyph: '/' } as unknown as NodeJson)))).toThrow(/not a flat glyph/);
    // the pow-base rule (ruling 8) at the boundary
    expect(() => fromJSON(env(pow(expr(num(2), glyph('+'), num(3)), num(4))))).toThrow(/pow base must be a single node/);
    expect(() => fromJSON(env(pow(unit(num(50), 'mm'), num(2))))).toThrow(/valued unit/);
  });

  it('validation: the pow-base rule accepts the legal bases', () => {
    // a fully paren-wrapped span, a valueless unit, a frac, a single-cell expr
    expect(() => fromJSON(env(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(expr(unit(null, 'mm')), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(frac(num(1), num(2)), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(expr(sym('x')), num(2))))).not.toThrow();
  });
});

describe('unbalanced fn flows through the TS class API', () => {
  it('FunctionNode serializes, refuses evaluation, renders open', () => {
    const unclosed = new FunctionNode('sin', [new SymbolNode('x')], false);
    expect(unclosed.toJSON()).toStrictEqual(fnJson('sin', [sym('x')], false));
    expect(unclosed.toMathML()).toBe('<math><mrow><mi>sin</mi><mo fence="true">(</mo><mi>x</mi></mrow></math>');
    expect(() => unclosed.toMathNode()).toThrow(/closing fence/);
    expect(isEvaluable(unclosed)).toBe(false);
  });
});

// ——— 4. The expr seam (the v2 implicit juxtaposition) ———

describe('expr juxtaposition: legal pairs render glyph-less and evaluate; illegal pairs render the wide red seam and refuse', () => {
  it('renders WITHOUT any operator glyph — byte-pinned', () => {
    expect(mathOf(expr(num(5), sym('x')))).toBe('<math><mrow><mn>5</mn><mi>x</mi></mrow></math>');
    expect(mathOf(expr(num(5), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')))).toBe(
      '<math><mrow><mn>5</mn><mo fence="true">(</mo><mi>a</mi><mo>+</mo><mi>b</mi><mo fence="true">)</mo></mrow></math>',
    );
  });

  it('explicit multiply keeps its × glyph (a glyph cell)', () => {
    expect(mathOf(expr(num(5), glyph('*'), sym('x')))).toBe('<math><mrow><mn>5</mn><mo>×</mo><mi>x</mi></mrow></math>');
  });

  it('`5x` evaluates (number before symbol) — folds like mathjs parses it', () => {
    const ast = fromJSON(env(expr(num(5), sym('x'))))!;
    const scope = { x: 4 };
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate(scope)).toBe(20);
    expect(parse('5x').evaluate(scope)).toBe(20);
  });

  it('`5(a+b)` and number-before-structure evaluate', () => {
    const asSpan = fromJSON(env(expr(num(5), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!;
    const scope = { a: 1, b: 2 };
    expect(isEvaluable(asSpan)).toBe(true);
    expect(asSpan.toMathNode().evaluate(scope)).toBe(15);
    const asStruct = fromJSON(env(expr(num(5), frac(sym('a'), num(2)))))!;
    expect(isEvaluable(asStruct)).toBe(true);
    expect(asStruct.toMathNode().evaluate(scope)).toBe(2.5);
  });

  it('structure-before-X is a LEGAL pair in v2 (span/fn/unit/frac are structures): evaluates, no marker', () => {
    const fnFirst = fromJSON(env(expr(fnJson('sqrt', [num(4)]), sym('x'))))!;
    expect(isEvaluable(fnFirst)).toBe(true);
    expect(fnFirst.toMathNode().evaluate({ x: 3 })).toBe(6);
    expect(mathOf(expr(fnJson('sin', [num(1)]), sym('x')))).not.toContain('integral-seam');
    expect(mathOf(expr(unit(num(5), 'mm'), sym('x')))).not.toContain('integral-seam');
    // number before a function call evaluates; number before a UNIT cell refuses
    // at the parse (a unit cell stringifies inline as `5 mm`, and `2 5 mm` does not parse)
    const beforeFn = fromJSON(env(expr(num(2), fnJson('sqrt', [num(4)]))))!;
    expect(isEvaluable(beforeFn)).toBe(true);
    expect(beforeFn.toMathNode().evaluate()).toBe(4);
    const beforeUnit = fromJSON(env(expr(num(2), unit(num(5), 'mm'))))!;
    expect(isEvaluable(beforeUnit)).toBe(false);
  });

  it('`x` next to `3` refuses, and `x(a+b)` refuses (sym-before-X is illegal)', () => {
    const symFirst = fromJSON(env(expr(sym('x'), num(3))))!;
    expect(isEvaluable(symFirst)).toBe(false);
    expect(() => symFirst.toMathNode()).toThrow(/illegal operand juxtaposition/);
    const symCall = fromJSON(env(expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!;
    expect(isEvaluable(symCall)).toBe(false);
    expect(() => symCall.toMathNode()).toThrow(/illegal operand juxtaposition/);
  });

  it('a longer row refuses at the first illegal pair (symbol mid-row)', () => {
    const mixed = fromJSON(env(expr(num(2), sym('x'), num(3))))!;
    expect(isEvaluable(mixed)).toBe(false);
  });

  it('number next to number refuses (S-098) AND the wide red seam marker renders between them', () => {
    const numNum = fromJSON(env(expr(num(5), num(3))))!;
    expect(isEvaluable(numNum)).toBe(false);
    expect(() => numNum.toMathNode()).toThrow(/illegal operand juxtaposition/);
    expect(mathOf(expr(num(5), num(3)))).toBe(`<math><mrow><mn>5</mn>${SEAM}<mn>3</mn></mrow></math>`);
  });

  it('OA-seam-family (2): EVERY illegal pair renders the wide red carrier; legal pairs render NO marker', () => {
    // sym-before-X and X-before-num are the illegal splits → the marker
    expect(mathOf(expr(sym('x'), num(3)))).toBe(`<math><mrow><mi>x</mi>${SEAM}<mn>3</mn></mrow></math>`);
    expect(mathOf(expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')))).toContain(SEAM);
    // legal pairs (num/span/structure before non-num): plain glyph-less spacing, NO seam element
    expect(mathOf(expr(num(5), sym('x')))).not.toContain('integral-seam');
    expect(mathOf(expr(num(5), glyph('('), sym('a'), glyph(')')))).not.toContain('integral-seam');
    expect(mathOf(expr(glyph('('), sym('a'), glyph(')'), sym('x')))).not.toContain('integral-seam');
    expect(mathOf(expr(num(5), frac(sym('a'), num(2))))).not.toContain('integral-seam');
    // a 3-cell row: the marker only at the illegal gap (x|23), not the legal one (1|x)
    const three = mathOf(expr(num(1), sym('x'), num(23)));
    expect(three).toBe(`<math><mrow><mn>1</mn><mi>x</mi>${SEAM}<mn>23</mn></mrow></math>`);
    // fences never seam: a dangling `)` next to a unit carries no marker
    expect(mathOf(expr(glyph(')'), sym('x')))).not.toContain('integral-seam');
  });

  it('round-trip: the flat row survives storage byte-identically', () => {
    const e = env(expr(num(5), sym('x')));
    expect(toJSON(fromJSON(e)!)).toStrictEqual(e);
    expect(toJSON(fromJSON(e)!)).toStrictEqual({ v: 2, root: { type: 'expr', cells: [num(5), sym('x')] } });
  });
});

// ——— 5. The glyph-cell parse projection (math-style evaluation reading) ———

describe('expr projection: leading/doubled glyphs read unary through the mathjs parse; trailing glyphs refuse', () => {
  it('`−x` evaluates as negation; `+x` is the identity', () => {
    const neg = fromJSON(env(expr(glyph('-'), sym('x'))))!;
    const scope = { x: 3 };
    expect(isEvaluable(neg)).toBe(true);
    expect(neg.toMathNode().evaluate(scope)).toBe(-3);
    expect(parse('-x').evaluate(scope)).toBe(-3);
    const id = fromJSON(env(expr(glyph('+'), sym('x'))))!;
    expect(isEvaluable(id)).toBe(true);
    expect(id.toMathNode().evaluate(scope)).toBe(3);
  });

  it('`2−−3` = 5 and `a+b++c` = a+b+c (a doubled glyph acts on what follows)', () => {
    const doubled = fromJSON(env(expr(num(2), glyph('-'), glyph('-'), num(3))))!;
    expect(isEvaluable(doubled)).toBe(true);
    expect(doubled.toMathNode().evaluate()).toBe(5);
    expect(parse('2--3').evaluate()).toBe(5);
    const chained = fromJSON(env(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), glyph('+'), sym('c'))))!;
    const scope = { a: 1, b: 2, c: 3 };
    expect(isEvaluable(chained)).toBe(true);
    expect(chained.toMathNode().evaluate(scope)).toBe(6);
    expect(parse('a+b++c').evaluate(scope)).toBe(6);
  });

  it('`−x−y` folds the leading unary into the row', () => {
    const ast = fromJSON(env(expr(glyph('-'), sym('x'), glyph('-'), sym('y'))))!;
    const scope = { x: 1, y: 2 };
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate(scope)).toBe(-3);
    expect(parse('-x-y').evaluate(scope)).toBe(-3);
  });

  it('`5+` (trailing glyph) refuses — the mathjs parse throws, and so does the gate', () => {
    const trailing = fromJSON(env(expr(num(5), glyph('+'))))!;
    expect(isEvaluable(trailing)).toBe(false);
    expect(() => trailing.toMathNode()).toThrow(/does not parse/);
  });

  it('all-glyph and glyph-only rows refuse', () => {
    expect(isEvaluable(fromJSON(env(expr(glyph('+'))))!)).toBe(false);
    expect(isEvaluable(fromJSON(env(expr(glyph('+'), glyph('+'))))!)).toBe(false);
    expect(() => fromJSON(env(expr(glyph('+'), glyph('+'))))!.toMathNode()).toThrow(/does not parse/);
  });

  it('cells inside a projecting row must themselves be evaluable (the gate is recursive)', () => {
    expect(isEvaluable(fromJSON(env(expr(glyph('-'), frac(null, num(2))))!))).toBe(false);
  });

  it('the stored trees carry NO unary nodes — the projection alone creates them', () => {
    const json = JSON.stringify(toJSON(fromJSON(env(expr(glyph('-'), sym('x'))))!));
    expect(json).not.toContain('unaryMinus');
    expect(json).not.toContain('unaryPlus');
  });

  it('filled rows are unchanged: evaluable, plain mathjs precedence', () => {
    const plain = fromJSON(env(expr(num(5), glyph('+'), num(3))))!;
    expect(isEvaluable(plain)).toBe(true);
    expect(plain.toMathNode().evaluate()).toBe(8);
  });

  it('mathjs parser-parity pins (projection reads the flat row like mathjs reads the text)', () => {
    // 2+3*4 = 14 (precedence from mathjs, not from edit-time rules)
    expect(fromJSON(env(expr(num(2), glyph('+'), num(3), glyph('*'), num(4))))!.toMathNode().evaluate()).toBe(14);
    expect(parse('2+3*4').evaluate()).toBe(14);
    // 5+x/y+10 = 16.5 at x=6, y=4 (the frac cell is one unit)
    expect(
      fromJSON(env(expr(num(5), glyph('+'), frac(expr(sym('x')), expr(sym('y'))), glyph('+'), num(10))))!
        .toMathNode().evaluate({ x: 6, y: 4 }),
    ).toBe(16.5);
    // (1+2)*(3+4) = 21
    expect(
      fromJSON(env(expr(glyph('('), num(1), glyph('+'), num(2), glyph(')'), glyph('*'), glyph('('), num(3), glyph('+'), num(4), glyph(')'))))!
        .toMathNode().evaluate(),
    ).toBe(21);
    // flat (2^3)+4 = 12 vs the pow-slot nested 2^(3+4) = 128
    expect(fromJSON(env(expr(pow(expr(num(2)), expr(num(3))), glyph('+'), num(4))))!.toMathNode().evaluate()).toBe(12);
    expect(fromJSON(env(expr(pow(expr(num(2)), expr(num(3), glyph('+'), num(4))))))!.toMathNode().evaluate()).toBe(128);
    // a+-b = -1 at a=2, b=3
    expect(fromJSON(env(expr(sym('a'), glyph('+'), glyph('-'), sym('b'))))!.toMathNode().evaluate({ a: 2, b: 3 })).toBe(-1);
  });
});

// ——— 6. The in-progress trailing decimal point (T4/S-012) ———

describe('the num dot state: storable, renders `5.`, evaluates as its value', () => {
  const dotted = (value: number): NodeJson => ({ type: 'num', value, dot: true });

  it('renders the trailing dot and round-trips byte-stably (envelope v2, emitted only when set)', () => {
    expect(mathOf(dotted(5))).toBe('<math><mn>5.</mn></math>');
    const e = env(dotted(5));
    expect(toJSON(fromJSON(e)!)).toStrictEqual(e);
    // balanced output stays byte-unchanged (no dot field when false)
    expect(toJSON(fromJSON(env(num(5)))!)).toStrictEqual({ v: 2, root: num(5) });
  });

  it('owner ruling: a dotted number EVALUATES as its numeric value (`5.` = 5) — mathjs parity', () => {
    const ast = fromJSON(env(dotted(5)))!;
    expect(isEvaluable(ast)).toBe(true); // isEvaluable unaffected by the flag
    expect(ast.toMathNode().evaluate()).toBe(5);
    expect(parse('5.').evaluate()).toBe(5);
    // the `0.` auto-prefix state evaluates as 0
    expect(fromJSON(env(dotted(0)))!.toMathNode().evaluate()).toBe(0);
  });

  it('fromJSON validates the field shape (booleans only)', () => {
    expect(() => fromJSON(env({ type: 'num', value: 5, dot: 1 } as unknown as NodeJson))).toThrow(/dot/);
    expect(() => fromJSON(env({ type: 'num', value: 5, dot: 'yes' } as unknown as NodeJson))).toThrow(/dot/);
  });

  it('the trailing dot is part of the in-token text (caret offsets address it)', () => {
    // `0.` has length 2 — the T4 caret "inside the number, after the dot"
    // sits at offset 2, legal token-carry data
    expect(caretResolvesIn(env(dotted(0)), { kind: 'token', path: [], index: 2 })).toBe(true);
    expect(caretResolvesIn(env(dotted(0)), { kind: 'token', path: [], index: 3 })).toBe(false);
  });
});

// ——— 7. The widened pair rule: span/structure-before-X (ruled 2026-11-08, re-expressed on expr cells) ———

describe('widened juxtaposition pairing: paren-span-before-X evaluates, like number-before-X', () => {
  it('(a+b)x evaluates as (a+b)*x; (a+b)(c+d) evaluates too (right side non-num)', () => {
    const g = fromJSON(env(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), sym('x'))))!;
    const scope = { a: 1, b: 2, x: 4 };
    expect(isEvaluable(g)).toBe(true);
    expect(g.toMathNode().evaluate(scope)).toBe(12);
    expect(parse('(a+b)*x').evaluate(scope)).toBe(12);
    const gg = fromJSON(
      env(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), glyph('('), sym('c'), glyph('+'), sym('d'), glyph(')'))),
    )!;
    const scope2 = { a: 2, b: 3, c: 4, d: 5 };
    expect(isEvaluable(gg)).toBe(true);
    expect(gg.toMathNode().evaluate(scope2)).toBe(45);
  });

  it('span-before-NUMBER still refuses (the literal mirror of the number rule: the right unit must not be a number)', () => {
    const gn = fromJSON(env(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), num(3))))!;
    expect(isEvaluable(gn)).toBe(false);
    expect(() => gn.toMathNode()).toThrow(/illegal operand juxtaposition/);
    expect(mathOf(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), num(3)))).toContain(SEAM);
  });

  it('the single shared predicate drives gate + fold: symbol-before-X and number-number still refuse', () => {
    const sx = fromJSON(env(expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!;
    expect(isEvaluable(sx)).toBe(false);
    expect(() => sx.toMathNode()).toThrow(/illegal operand juxtaposition/);
    const nn = fromJSON(env(expr(num(5), num(3))))!;
    expect(isEvaluable(nn)).toBe(false);
  });
});
