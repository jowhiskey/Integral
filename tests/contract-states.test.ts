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
  exprSeamIndicesJson,
  type Envelope,
  type ExprGlyph,
  type NodeJson,
} from '../src/ast/index.js';

import { caretAnchor } from '../src/editor/caret-overlay.js';
import { caretResolvesIn, envelopeOf, initSession, typeToken } from '../src/engine/index.js';
import { buildMathML } from '../src/editor/mathml-dom.js';
import type { Caret, EditingState, TypedToken } from '../src/engine/index.js';
import { stubRects } from './editor-support.js';

// OA-seam-family (2) seam carrier (2026-12-15 rework: rendered between two
// adjacent operand units of an expr whose pair is illegal — the gate's own
// exprSeamIndices — not only num-num (S-098)). The mspace carries explicit
// MathML Core height/depth (its default height is 0 — a background-only paint
// would render a zero-height strip) and is VISIBLY WIDE + RED by default
// (inline style): an illegal split renders as an error state.
const SEAM =
  '<mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/>';
/** The product dot at a LICENSED juxtaposition: the painted multiplication
 *  sign (juxtaposition abbreviates it). */
const DOT = '<mo class="integral-dot">\u22C5</mo>';
/** The legal-gap carrier at the one legal adjacency that is NOT a product —
 *  the SI value-unit bond: thin, unpainted, a digit-height box. */
const GAP = '<mspace class="integral-gap" width="0.1667em" height="0.65em"/>';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fnJson = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
/** A quantity: the number cell beside the unit-label cell (a unit carries no
 *  value of its own). */
const unit = (value: NodeJson | null, u: string): NodeJson =>
  value === null ? { type: 'unit', unit: u } : expr(value, { type: 'unit', unit: u });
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


// ——— 2. The bare-cell caret anchor (the overlay fallback) ———

describe('bare-cell caret anchor: a defined, visible anchor for every bare state', () => {
  const sepOf = (rendered: ReturnType<typeof buildMathML>, index: number): Element =>
    [...rendered.separators.entries()].find(([, s]) => s.index === index)![0];


  it('a trailing pending arg is ONE place: both row spellings paint on it — the comma for the minted arg, its end for a bare one', () => {
    const rects = (root: NodeJson) => {
      const e = env(root);
      const rendered = buildMathML(fromJSON(e)!, document);
      const stub = stubRects();
      stub.setMath({ left: 0, top: 0, width: 30, height: 14 });
      stub.set(sepOf(rendered, 1), { left: 0, top: 0, width: 5, height: 14 });
      stub.set(rendered.elementByPath.get('[0]')!, { left: 10, top: 0, width: 20, height: 14 });
      return { e, rendered };
    };
    // A bare argument CLAIMS its own edge, so the pending spot behind the comma
    // is that argument's in-token END (one place, N2) — the border behind the
    // pending cell answers with the same place, never a second station.
    const bare = rects(fnJson('f', [sym('x'), null]));
    for (const index of [1, 2]) {
      expect(caretAnchor(bare.e, { kind: 'row', path: [], index } satisfies Caret, bare.rendered)).toEqual({ x: 30, y: 0, height: 14 });
    }
    // The spelling the keys mint (the argument wrapped in its own row) owns no
    // edge, so the pending spot is the row's own void and paints at the comma.
    const minted = rects(fnJson('f', [expr(sym('x')), null]));
    for (const index of [1, 2]) {
      expect(caretAnchor(minted.e, { kind: 'row', path: [], index } satisfies Caret, minted.rendered)).toEqual({ x: 5, y: 0, height: 14 });
    }
  });

});

// ——— 2b. Sub-label stations: each label anchors in its OWN element ———

describe('sub label caret: each label is its own station, never the pair seam twin', () => {
  /** `5 + □_□`: the sub is the row's last cell, a `+` glyph to its left. */
  const rig = () => {
    const e = env(expr(num(5), glyph('+'), { type: 'sub', base: '', sub: '' } as NodeJson));
    const rendered = buildMathML(fromJSON(e)!, document);
    const stub = stubRects();
    const labels = rendered.subLabels.get('[2]')!;
    const plus = rendered.elementByPath.get('[1]')!;
    stub.set(plus, { left: 0, top: 0, width: 10, height: 14 });
    stub.set(rendered.elementByPath.get('[2]')!, { left: 10, top: 0, width: 28, height: 16 });
    // The base label starts 1px past the glyph's right edge on purpose: the
    // pair seam's midway (10.5) and the label's own offset 0 (11) are then two
    // different pixels, so a case asserting one cannot pass on the other.
    stub.set(labels.base, { left: 11, top: 0, width: 18, height: 14 });
    stub.set(labels.script, { left: 30, top: 6, width: 8, height: 10 });
    return { e, rendered, labels, stub };
  };

  it('the empty base carries the □ affordance — the power-base parity (OA-sub-placeholder)', () => {
    const { labels } = rig();
    expect(labels.base.textContent).toBe('□');
    expect(labels.script.textContent).toBe('□');
  });

  it('base offset 0 anchors in the base\'s own label — never the pair seam beside the `+`', () => {
    const { e, rendered } = rig();
    // The base's own left edge (11), NOT the midway between the glyph's right
    // edge and it (10.5): a sub label is no pair-seam twin.
    expect(caretAnchor(e, { kind: 'token', path: [2], index: 0, label: 'base' } satisfies Caret, rendered)).toEqual({
      x: 11,
      y: 0,
      height: 14,
    });
  });

  it('the script\'s offset 0 anchors at the script — the `5+_`, `Symbol`, `→` landing', () => {
    const { e, rendered } = rig();
    // NOT the pair seam with the `+` (x 10, the base's height): the script label
    // stands after the base and its offset 0 paints in its own element.
    expect(caretAnchor(e, { kind: 'token', path: [2], index: 0, label: 'sub' } satisfies Caret, rendered)).toEqual({
      x: 30,
      y: 6,
      height: 10,
    });
  });
});

describe('sub script end: a station of its own, on the script line', () => {
  it('anchors at the script label, never the pair seam midway beside it', () => {
    const e = env(expr({ type: 'sub', base: 'L', sub: '0' } as NodeJson, glyph('*'), sym('x')));
    const rendered = buildMathML(fromJSON(e)!, document);
    const stub = stubRects();
    const labels = rendered.subLabels.get('[0]')!;
    stub.set(rendered.elementByPath.get('[0]')!, { left: 10, top: 0, width: 28, height: 16 });
    stub.set(labels.base, { left: 10, top: 0, width: 20, height: 14 });
    stub.set(labels.script, { left: 30, top: 6, width: 8, height: 10 });
    stub.set(rendered.elementByPath.get('[1]')!, { left: 44, top: 0, width: 14, height: 14 });
    // `L_0|` — the end of the subscripted text, on the script's own line and at
    // its size (NOT the seam midway at x 41 nor the sub's 16px box height: the
    // sub's labels are stations of their own).
    expect(caretAnchor(e, { kind: 'token', path: [0], index: 1, label: 'sub' } satisfies Caret, rendered)).toEqual({
      x: 38,
      y: 6,
      height: 10,
    });
  });
});

describe('a bare head owns no interior station (T5)', () => {
  const bare = { type: 'fn', name: 'sin', args: [], close: false } as NodeJson;

  it('refuses a row caret inside the empty args row', () => {
    expect(caretResolvesIn(env(expr(bare)), { kind: 'row', path: [0], index: 0 })).toBe(false);
    expect(caretResolvesIn(env(bare), { kind: 'row', path: [], index: 0 })).toBe(false);
  });

  it('accepts the single station it does own: the parent row gap directly after it', () => {
    expect(caretResolvesIn(env(expr(bare)), { kind: 'row', path: [], index: 1 })).toBe(true);
  });

  it('a CLOSED call keeps its args row — the □ lives there', () => {
    expect(caretResolvesIn(env(expr({ type: 'fn', name: 'sin', args: [null] })), { kind: 'row', path: [0], index: 0 })).toBe(true);
  });
});

// ——— 3. Unbalanced states (close:false fn, dangling paren glyph) + contract rejections ———
describe('unbalanced states: round-trip identity, refusal, render — and the v2 boundary rejections', () => {
  const unclosedFn = env(expr(fnJson('sin', [], false), sym('x'))); // `sin(<seam>x`
  const dangling = env(expr(sym('x'), glyph('+'), glyph(')'))); // `x+)` — a glyph cell, never a fence token



  it('renders: the unclosed fn stands open with its open-edge ownership marker; the dangling `)` renders its fence glyph and carries NO seam', () => {
    expect(mathOf(unclosedFn.root)).toBe(
      `<math><mrow><mrow><mi>sin</mi><mo fence="true">(</mo>${SEAM}</mrow><mi>x</mi></mrow></math>`,
    );
    expect(mathOf(dangling.root)).toBe('<math><mrow><mi>x</mi><mo>+</mo><mo fence="true">)</mo></mrow></math>');
    expect(mathOf(dangling.root)).not.toContain('integral-seam'); // fences never seam
    expect(() => fromJSON(dangling)!.toMathNode()).toThrow(/does not parse/);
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
    // an OPEN call holds no arguments: the fence is what makes an argument (T5)
    expect(() => fromJSON(env(fnJson('sin', [sym('x')], false)))).toThrow(/EMPTY args row/);
    expect(() => fromJSON(env(fnJson('sin', [null], false)))).toThrow(/EMPTY args row/);
    // the glyph set is exactly + - * mod ( ) ,
    expect(() => fromJSON(env(expr({ type: 'glyph', glyph: '/' } as unknown as NodeJson)))).toThrow(/not a flat glyph/);
    // the pow-base rule at the boundary: a base IS one operand unit, and a
    // unit label is exactly one — 50 mm + ^ reads 50·mm² by construction
    expect(() => fromJSON(env(pow(expr(num(2), glyph('+'), num(3)), num(4))))).toThrow(/pow base must be a single node/);
    expect(() => fromJSON(env(pow(unit(num(50), 'mm'), num(2))))).toThrow(/pow base must be a single node/);
  });

  it('validation: the pow-base rule accepts the legal bases', () => {
    // a fully paren-wrapped span, a bare unit label, a frac, a single-cell expr
    expect(() => fromJSON(env(pow(expr(glyph('('), num(5), sym('x'), glyph(')')), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(expr(unit(null, 'mm')), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(unit(null, 'mm'), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(frac(num(1), num(2)), num(2))))).not.toThrow();
    expect(() => fromJSON(env(pow(expr(sym('x')), num(2))))).not.toThrow();
  });
});


// ——— 4. The expr seam (the v2 implicit juxtaposition) ———

describe('expr juxtaposition: legal pairs render glyph-less and evaluate; illegal pairs render the wide red seam and refuse', () => {
  it('renders WITHOUT any operator glyph — byte-pinned', () => {
    // the dot IS the sign the juxtaposition abbreviates, so the row renders it
    // and nothing else: no `*` operator glyph, no seam
    expect(mathOf(expr(num(5), sym('x')))).toBe(`<math><mrow><mn>5</mn>${DOT}<mi>x</mi></mrow></math>`);
    // `5 (a+b)`: the dot sits before the SPAN's open fence (a span is one unit)
    expect(mathOf(expr(num(5), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')))).toBe(
      `<math><mrow><mn>5</mn>${DOT}<mo fence="true">(</mo><mi>a</mi><mo>+</mo><mi>b</mi><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('explicit multiply keeps its × glyph (a glyph cell)', () => {
    expect(mathOf(expr(num(5), glyph('*'), sym('x')))).toBe('<math><mrow><mn>5</mn><mo>×</mo><mi>x</mi></mrow></math>');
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

  it('a fenced/fenceless structure before X is a LEGAL pair; a UNIT before X seams', () => {
    const fnFirst = fromJSON(env(expr(fnJson('sqrt', [num(4)]), sym('x'))))!;
    expect(isEvaluable(fnFirst)).toBe(true);
    expect(fnFirst.toMathNode().evaluate({ x: 3 })).toBe(6);
    expect(mathOf(expr(fnJson('sin', [num(1)]), sym('x')))).not.toContain('integral-seam');
    // The one legal adjacency that is NOT a product: the SI value-unit bond.
    // It renders as a space, never as the multiplication dot.
    expect(mathOf(expr(num(50), unit(null, 'mm')))).toBe(
      `<math><mrow><mn>50</mn>${GAP}<mi mathvariant="normal">mm</mi></mrow></math>`,
    );
    // A quantity never multiplies what follows it implicitly: `5 mm x` is a
    // wide red seam and refuses evaluation (the label cell, not the number,
    // is the left operand of the bad pair).
    expect(mathOf(expr(num(5), unit(null, 'mm'), sym('x')))).toContain('integral-seam');
    expect(isEvaluable(fromJSON(env(expr(num(5), unit(null, 'mm'), sym('x'))))!)).toBe(false);
    // number before a function call evaluates; `2 5 mm` is two numbers in a
    // row — the num-num seam, refused by the gate (a number is never implicitly
    // multiplied by a number)
    const beforeFn = fromJSON(env(expr(num(2), fnJson('sqrt', [num(4)]))))!;
    expect(isEvaluable(beforeFn)).toBe(true);
    expect(beforeFn.toMathNode().evaluate()).toBe(4);
    const beforeUnit = fromJSON(env(expr(num(2), num(5), { type: 'unit', unit: 'mm' })))!;
    expect(isEvaluable(beforeUnit)).toBe(false);
  });

  it('`x` next to `3` refuses; `x(a+b)` refuses too (a name before a paren span is a product OR a call)', () => {
    const symFirst = fromJSON(env(expr(sym('x'), num(3))))!;
    expect(isEvaluable(symFirst)).toBe(false);
    expect(() => symFirst.toMathNode()).toThrow(/illegal operand juxtaposition/);
    // Nothing on screen says whether this is x·(a+b) or an application x(a+b);
    // `sin x` omits its parens by convention, so the sign is REQUIRED here.
    const symCall = fromJSON(env(expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!;
    expect(isEvaluable(symCall)).toBe(false);
    expect(() => symCall.toMathNode()).toThrow(/illegal operand juxtaposition/);
    expect(mathOf(expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')))).toContain('integral-seam');
    // ... and the same name behind an explicit sign is an ordinary product.
    const explicit = fromJSON(env(expr(sym('x'), glyph('*'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!;
    expect(isEvaluable(explicit)).toBe(true);
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(explicit.toMathNode().evaluate({ x: 2, a: 1, b: 2 })).toBe(6);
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

  it('OA-seam-family (2): EVERY illegal pair renders the wide red carrier; legal pairs render the dot instead', () => {
    // sym-before-num is illegal (a name never takes a number) → the marker;
    // sym-sym is a LICENSED product now (the painted dot tells it from `xy`) → the dot
    expect(mathOf(expr(sym('x'), num(3)))).toBe(`<math><mrow><mi>x</mi>${SEAM}<mn>3</mn></mrow></math>`);
    expect(mathOf(expr(sym('x'), sym('y')))).toBe(`<math><mrow><mi>x</mi>${DOT}<mi>y</mi></mrow></math>`);
    // legal pairs (num/span/structure before non-num): the product dot, never
    // the red seam element
    expect(mathOf(expr(num(5), sym('x')))).not.toContain('integral-seam');
    // num/span/structure before a non-num is licensed; a NAME before a span is not
    expect(mathOf(expr(num(5), glyph('('), sym('a'), glyph(')')))).not.toContain('integral-seam');
    expect(mathOf(expr(sym('x'), glyph('('), sym('a'), glyph(')')))).toContain('integral-seam');
    expect(mathOf(expr(glyph('('), sym('a'), glyph(')'), sym('x')))).not.toContain('integral-seam');
    expect(mathOf(expr(num(5), frac(sym('a'), num(2))))).not.toContain('integral-seam');
    // a 3-cell row: the marker only at the illegal gap (x|23), the dot at the
    // licensed product (1|x)
    const three = mathOf(expr(num(1), sym('x'), num(23)));
    expect(three).toBe(`<math><mrow><mn>1</mn>${DOT}<mi>x</mi>${SEAM}<mn>23</mn></mrow></math>`);
    // fences never seam: a dangling `)` next to a unit carries no marker
    expect(mathOf(expr(glyph(')'), sym('x')))).not.toContain('integral-seam');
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

  it('the single shared predicate drives gate + fold: number-number refuses, and so does sym-before-span', () => {
    const sx = fromJSON(env(expr(sym('x'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!;
    expect(isEvaluable(sx)).toBe(false);
    expect(exprSeamIndicesJson((sx.toJSON() as { cells?: unknown[] }).cells ?? [])).toEqual([1]);
    const nn = fromJSON(env(expr(num(5), num(3))))!;
    expect(isEvaluable(nn)).toBe(false);
  });
});

// The `)` fence completes an open call by ADOPTING the span it fences. The
// adopted span can hold anything the user typed — a structure, a leaf, another
// call — so the fold must survive every shape: no raw throw out of the typing
// surface (a keystroke is always a defined no-op or an op), and the result must
// be an envelope the contract still accepts.
describe('the `)` fence completes a call safely', () => {
  const key = (name: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name } });
  const call = (...keys: TypedToken[]) => keys;
  const open: TypedToken = { t: 'groupOpen' };
  const close: TypedToken = { t: 'groupClose' };

  const typed = (seed: Envelope, caret: Caret, keys: readonly TypedToken[]): EditingState =>
    keys.reduce((state, token) => typeToken(state, token, { coalesce: true }), { ...initSession(seed), caret });

  const cases: readonly (readonly [string, Envelope, Caret, readonly TypedToken[]])[] = [
    ['a fraction opens the argument before the `)`', env(expr(num(1), glyph('+'), num(2))), { kind: 'row', path: [], index: 0 }, call(key('s'), key('i'), key('n'), open, { t: 'divide' }, close)],
    ['a power opens the argument before the `)`', env(expr(num(1), glyph('+'), num(2))), { kind: 'row', path: [], index: 0 }, call(key('s'), key('i'), key('n'), open, { t: 'pow' }, close)],
    ['the fenced span already IS a nested call', env(expr(fnJson('sin', [], false), fnJson('cos', [expr(num(2))]), num(5))), { kind: 'row', path: [], index: 2 }, call(close)],
    ['the fenced span is a structure', env(expr(fnJson('sin', [], false), frac(null, null), num(5))), { kind: 'row', path: [], index: 2 }, call(close)],
  ];

  it.each(cases)('%s', (_name, seed, caret, keys) => {
    const next = typed(seed, caret, keys);
    const envelope = envelopeOf(next);
    // The fold must actually HAPPEN: a broken fold is swallowed as a
    // `contract-rejected` silent no-op, which a legality check alone would pass.
    expect(JSON.stringify(envelope)).not.toBe(JSON.stringify(seed));
    expect(caretResolvesIn(envelope, next.caret)).toBe(true);
    expect(() => fromJSON(envelope)).not.toThrow();
  });

  it('keeps a nested call whole as the argument it fences', () => {
    const [, seed, caret, keys] = cases[2];
    const envelope = envelopeOf(typed(seed, caret, keys));
    type Cell = { type: string; name?: string; args?: Cell[]; cells?: Cell[] };
    const root = envelope.root as { cells: Cell[] };
    // The span between the open head and the caret IS the argument list; the
    // cells right of the caret stay outside the call (T5).
    expect(root.cells).toHaveLength(2);
    expect(root.cells[0].name).toBe('sin');
    const args = root.cells[0].args;
    expect(args).toHaveLength(1);
    // The inner call stays a call cell — it is never flattened into its args.
    expect(args?.[0].type).toBe('expr');
    expect(args?.[0].cells?.[0]).toMatchObject({ type: 'fn', name: 'cos' });
    expect(root.cells[1]).toMatchObject({ type: 'num', value: 5 });
  });
});
