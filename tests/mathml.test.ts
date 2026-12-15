// @vitest-environment jsdom
// toMathML (string renderer) pins, ported to the v2 expr node (2026-12-15
// rework): flat rows are one expr node rendered as a plain <mrow> with glyph
// cells; the v1 op/group pins become expr cells; paren fences are glyph
// cells; illegal juxtapositions render the gate's seam marker. The parity pin
// at the bottom keeps the editor's buildMathML DOM (tags+text via shape())
// byte-parallel with this string output.

import { describe, expect, it } from 'vitest';
import {
  AssignNode,
  ExprNode,
  FractionNode,
  FunctionNode,
  GlyphNode,
  MathNode,
  NumberNode,
  PowerNode,
  RootNode,
  SubscriptNode,
  SymbolNode,
  UnitNode,
  fromJSON,
  isEvaluable,
  toMathML,
  type Envelope,
  type ExprGlyph,
  type NodeJson,
} from '../src/ast/index.js';
import { buildMathML } from '../src/editor/mathml-dom.js';
import { shape } from './editor-support.js';

const M = String.raw;

const num = (value: number, dot = false): NodeJson => (dot ? { type: 'num', value, dot: true } : { type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });

/** The OA-seam-family (2) marker the gate renders at an illegal seam (byte-pinned). */
const SEAM = M`<mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/>`;

describe('toMathML: format anchors (spec-pinned output shapes)', () => {
  it('n-ary add renders a flat mrow: a+b+c', () => {
    const ast = new ExprNode([new SymbolNode('a'), new GlyphNode('+'), new SymbolNode('b'), new GlyphNode('+'), new SymbolNode('c')]);
    expect(ast.toMathML()).toBe(
      M`<math><mrow><mi>a</mi><mo>+</mo><mi>b</mi><mo>+</mo><mi>c</mi></mrow></math>`,
    );
  });

  it('subscript renders msub: x_max', () => {
    expect(new SubscriptNode('x', 'max').toMathML()).toBe(
      M`<math><msub><mi>x</mi><mi>max</mi></msub></math>`,
    );
  });

  it('unit renders upright symbol with thin mspace: 50 mm', () => {
    expect(new UnitNode(new NumberNode(50), 'mm').toMathML()).toBe(
      M`<math><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></math>`,
    );
  });

  it('fenced numerator row renders exactly where the tree has paren glyph cells: (5+4*3)/2', () => {
    // frac(num: expr('(', 5, '+', 4, '*', 3, ')'), den: 2) — the v1 nested
    // op rows flattened into ONE expr cell row.
    const ast = new FractionNode(
      new ExprNode([
        new GlyphNode('('),
        new NumberNode(5),
        new GlyphNode('+'),
        new NumberNode(4),
        new GlyphNode('*'),
        new NumberNode(3),
        new GlyphNode(')'),
      ]),
      new NumberNode(2),
    );
    expect(ast.toMathML()).toBe(
      M`<math><mfrac><mrow><mo fence="true">(</mo><mn>5</mn><mo>+</mo><mn>4</mn><mo>×</mo><mn>3</mn><mo fence="true">)</mo></mrow><mn>2</mn></mfrac></math>`,
    );
  });
});

describe('toMathML: structural rendering per node type', () => {
  it('NumberNode → mn', () => {
    expect(new NumberNode(5).toMathML()).toBe(M`<math><mn>5</mn></math>`);
    expect(new NumberNode(-3.5).toMathML()).toBe(M`<math><mn>-3.5</mn></math>`);
    expect(new NumberNode(6.02e23).toMathML()).toBe(M`<math><mn>6.02e+23</mn></math>`);
  });

  it('NumberNode with the dot flag renders the trailing dot: 5.', () => {
    expect(new NumberNode(5, true).toMathML()).toBe(M`<math><mn>5.</mn></math>`);
  });

  it('NumberNode normalizes -0 (JSON contract cannot carry the sign)', () => {
    expect(new NumberNode(-0).toMathML()).toBe(M`<math><mn>0</mn></math>`);
  });

  it('SymbolNode → mi', () => {
    expect(new SymbolNode('E').toMathML()).toBe(M`<math><mi>E</mi></math>`);
  });

  it('glyph cells render the displayed glyph: × − mod — division is a frac structure, never a glyph', () => {
    const times = new ExprNode([new NumberNode(4), new GlyphNode('*'), new NumberNode(3)]);
    expect(times.toMathML()).toContain(M`<mo>×</mo>`);
    expect(new ExprNode([new NumberNode(4), new GlyphNode('-'), new NumberNode(3)]).toMathML()).toContain(M`<mo>−</mo>`);
    expect(new ExprNode([new NumberNode(4), new GlyphNode('mod'), new NumberNode(3)]).toMathML()).toContain(M`<mo>mod</mo>`);
    // There is no '/' glyph cell — division is the frac structure only.
    expect(() => fromJSON(env(expr(glyph('/' as ExprGlyph))))).toThrow(/not a flat glyph/);
    expect(new FractionNode(new NumberNode(4), new NumberNode(3)).toMathML()).toBe(
      M`<math><mfrac><mn>4</mn><mn>3</mn></mfrac></math>`,
    );
  });

  it('unary minus renders as a prefix glyph cell, no mrow around the operand alone', () => {
    expect(new ExprNode([new GlyphNode('-'), new NumberNode(5)]).toMathML()).toBe(
      M`<math><mrow><mo>−</mo><mn>5</mn></mrow></math>`,
    );
  });

  it('paren glyph cells render as fence mo pair: (5+3)', () => {
    const ast = new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')]);
    expect(ast.toMathML()).toBe(
      M`<math><mrow><mo fence="true">(</mo><mn>5</mn><mo>+</mo><mn>3</mn><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('FunctionNode renders name + fenced args, commas between args: max(a, 2)', () => {
    const ast = new FunctionNode('max', [new SymbolNode('a'), new NumberNode(2)]);
    expect(ast.toMathML()).toBe(
      M`<math><mrow><mi>max</mi><mo fence="true">(</mo><mi>a</mi><mo>,</mo><mn>2</mn><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('fn: the FIRST empty argument keeps the □; an empty argument beyond the first renders BARE — the trailing comma carries the state (the owner\'s B-23 live ruling)', () => {
    expect(new FunctionNode('f', [null, new SymbolNode('z')]).toMathML()).toBe(
      M`<math><mrow><mi>f</mi><mo fence="true">(</mo><mi>□</mi><mo>,</mo><mi>z</mi><mo fence="true">)</mo></mrow></math>`,
    );
    expect(new FunctionNode('f', [new SymbolNode('x'), null]).toMathML()).toBe(
      M`<math><mrow><mi>f</mi><mo fence="true">(</mo><mi>x</mi><mo>,</mo><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('fn with close: false renders the open row (the movable closing fence is absent)', () => {
    expect(new FunctionNode('sin', [new SymbolNode('x')], false).toMathML()).toBe(
      M`<math><mrow><mi>sin</mi><mo fence="true">(</mo><mi>x</mi></mrow></math>`,
    );
  });

  it('FractionNode → mfrac', () => {
    expect(new FractionNode(new NumberNode(1), new NumberNode(2)).toMathML()).toBe(
      M`<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>`,
    );
  });

  it('PowerNode → msup', () => {
    expect(new PowerNode(new NumberNode(2), new NumberNode(3)).toMathML()).toBe(
      M`<math><msup><mn>2</mn><mn>3</mn></msup></math>`,
    );
  });

  it('RootNode: omitted/null index → msqrt', () => {
    expect(new RootNode(new NumberNode(16)).toMathML()).toBe(M`<math><msqrt><mn>16</mn></msqrt></math>`);
    expect(new RootNode(new NumberNode(16), null).toMathML()).toBe(M`<math><msqrt><mn>16</mn></msqrt></math>`);
  });

  it('RootNode: index present → mroot; mroot with an empty index slot keeps mroot + □', () => {
    expect(new RootNode(new NumberNode(16), new NumberNode(3)).toMathML()).toBe(
      M`<math><mroot><mn>16</mn><mn>3</mn></mroot></math>`,
    );
    expect(new RootNode(new NumberNode(16), null, true).toMathML()).toBe(
      M`<math><mroot><mn>16</mn><mi>□</mi></mroot></math>`,
    );
  });

  it('AssignNode renders the inline lhs = rhs row', () => {
    expect(new AssignNode(new SymbolNode('x'), new NumberNode(5)).toMathML()).toBe(
      M`<math><mrow><mi>x</mi><mo>=</mo><mn>5</mn></mrow></math>`,
    );
  });

  it('zero-arg fn renders empty fences — complete tree (host zero-arg functions are legal)', () => {
    expect(new FunctionNode('rand', []).toMathML()).toBe(
      M`<math><mrow><mi>rand</mi><mo fence="true">(</mo><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('an empty expr (zero cells) renders an empty mrow — never throws', () => {
    expect(new ExprNode([]).toMathML()).toBe(M`<math><mrow></mrow></math>`);
    expect(fromJSON(env(expr()))).not.toBeNull();
  });
});

describe('toMathML: incomplete trees render, never throw (display, not evaluation)', () => {
  const SLOT = '<mi>□</mi>';

  it('null slots render a visible placeholder', () => {
    expect(new FractionNode(null, null).toMathML()).toBe(
      M`<math><mfrac>${SLOT}${SLOT}</mfrac></math>`,
    );
    expect(new PowerNode(null, null).toMathML()).toBe(
      M`<math><msup>${SLOT}${SLOT}</msup></math>`,
    );
    expect(new RootNode(null, null).toMathML()).toBe(
      M`<math><msqrt>${SLOT}</msqrt></math>`,
    );
    // An empty paren row (the v1 empty group) renders the bare fence pair —
    // the row-level missing operand shows no placeholder.
    expect(new ExprNode([new GlyphNode('('), new GlyphNode(')')]).toMathML()).toBe(
      M`<math><mrow><mo fence="true">(</mo><mo fence="true">)</mo></mrow></math>`,
    );
    // Re-pinned (contract T7 split): a row-level missing operand (a trailing
    // glyph cell of an expr row) renders BARE — □ is 2D-slot territory only
    // (frac/pow/root slots, fn args, emptied paren-row content).
    expect(new ExprNode([new NumberNode(5), new GlyphNode('+')]).toMathML()).toBe(
      M`<math><mrow><mn>5</mn><mo>+</mo></mrow></math>`,
    );
    // Fix 1 (owner ruling 2026-12-12): a VALUELESS unit is the exception — it
    // renders its bare label, no □ (the valueless state carries it; a dangling
    // unit declines evaluation). □ stays 2D-slot territory.
    expect(new UnitNode(null, 'mm').toMathML()).toBe(
      M`<math><mi mathvariant="normal">mm</mi></math>`,
    );
  });

  it('empty-string fields render empty (string fields, not slot placeholders)', () => {
    expect(new SymbolNode('').toMathML()).toBe(M`<math><mi></mi></math>`);
    expect(new FunctionNode('', [new NumberNode(1)]).toMathML()).toContain(M`<mi></mi><mo fence="true">(</mo>`);
    expect(new SubscriptNode('', '').toMathML()).toBe(M`<math><msub><mi></mi><mi>□</mi></msub></math>`);
    // empty unit: empty upright mi, and no separator (nothing to separate)
    expect(new UnitNode(new NumberNode(50), '').toMathML()).toBe(
      M`<math><mrow><mn>50</mn><mi mathvariant="normal"></mi></mrow></math>`,
    );
  });

  it('the legal-envelope corpus renders through fromJSON without throwing (pins)', () => {
    const cases: [string, unknown, string][] = [
      [
        'dangling glyph 5+ (re-pinned: row-level missing operands render BARE)',
        env(expr(num(5), glyph('+'))),
        M`<math><mrow><mn>5</mn><mo>+</mo></mrow></math>`,
      ],
      [
        'empty paren row (the v1 empty group)',
        env(expr(glyph('('), glyph(')'))),
        M`<math><mrow><mo fence="true">(</mo><mo fence="true">)</mo></mrow></math>`,
      ],
      [
        'illegal seam [5, 3] renders the seam marker between the cells',
        env(expr(num(5), num(3))),
        M`<math><mrow><mn>5</mn>${SEAM}<mn>3</mn></mrow></math>`,
      ],
      [
        'illegal seam [a, b] (sym-sym) renders the marker; [5, x] is legal and renders none',
        env(expr(sym('a'), sym('b'))),
        M`<math><mrow><mi>a</mi>${SEAM}<mi>b</mi></mrow></math>`,
      ],
      [
        'legal juxtaposition 5x renders NO seam marker',
        env(expr(num(5), sym('x'))),
        M`<math><mrow><mn>5</mn><mi>x</mi></mrow></math>`,
      ],
      [
        'dangling ) carries no seam marker (fences never seam)',
        env(expr(num(2), glyph('+'), num(3), glyph(')'))),
        M`<math><mrow><mn>2</mn><mo>+</mo><mn>3</mn><mo fence="true">)</mo></mrow></math>`,
      ],
      [
        'empty fraction',
        env({ type: 'frac', num: null, den: null }),
        M`<math><mfrac><mi>□</mi><mi>□</mi></mfrac></math>`,
      ],
      [
        'omitted root.index renders the square-root form',
        env({ type: 'root', radicand: num(16) }),
        M`<math><msqrt><mn>16</mn></msqrt></math>`,
      ],
      [
        'explicit null root.index renders the square-root form',
        env({ type: 'root', radicand: num(16), index: null }),
        M`<math><msqrt><mn>16</mn></msqrt></math>`,
      ],
      [
        'mroot with an empty index slot renders mroot + □',
        env({ type: 'root', radicand: num(16), mroot: true }),
        M`<math><mroot><mn>16</mn><mi>□</mi></mroot></math>`,
      ],
      [
        'incomplete pow [x, null]',
        env({ type: 'pow', base: sym('x'), exp: null }),
        M`<math><msup><mi>x</mi><mi>□</mi></msup></math>`,
      ],
      [
        'empty sym name',
        env(sym('')),
        M`<math><mi></mi></math>`,
      ],
      [
        'empty fn name, one null arg',
        env({ type: 'fn', name: '', args: [null] }),
        M`<math><mrow><mi></mi><mo fence="true">(</mo><mi>□</mi><mo fence="true">)</mo></mrow></math>`,
      ],
      [
        'fn close:false renders the open row',
        env({ type: 'fn', name: 'sin', args: [sym('x')], close: false }),
        M`<math><mrow><mi>sin</mi><mo fence="true">(</mo><mi>x</mi></mrow></math>`,
      ],
      [
        'empty sub labels',
        env({ type: 'sub', base: '', sub: '' }),
        M`<math><msub><mi></mi><mi>□</mi></msub></math>`,
      ],
      [
        'empty unit name (pinned incomplete-state exception)',
        env({ type: 'unit', value: num(50), unit: '' }),
        M`<math><mrow><mn>50</mn><mi mathvariant="normal"></mi></mrow></math>`,
      ],
      [
        'missing content slots treated as null',
        env({ type: 'frac' }),
        M`<math><mfrac><mi>□</mi><mi>□</mi></mfrac></math>`,
      ],
      [
        'unit denominator wraps in a single mrow (x/50mm)',
        env({ type: 'frac', num: sym('x'), den: { type: 'unit', value: num(50), unit: 'mm' } }),
        M`<math><mfrac><mi>x</mi><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
      ],
      [
        'null numerator next to a unit denominator',
        env({ type: 'frac', num: null, den: { type: 'unit', value: num(50), unit: 'mm' } }),
        M`<math><mfrac><mi>□</mi><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
      ],
      [
        'unit with a null value in a pow exponent slot (Fix 1: bare label, no □)',
        env({ type: 'pow', base: sym('x'), exp: { type: 'unit', value: null, unit: 'mm' } }),
        M`<math><msup><mi>x</mi><mi mathvariant="normal">mm</mi></msup></math>`,
      ],
      [
        'empty-string unit in a fraction numerator',
        env({ type: 'frac', num: { type: 'unit', value: num(50), unit: '' }, den: sym('y') }),
        M`<math><mfrac><mrow><mn>50</mn><mi mathvariant="normal"></mi></mrow><mi>y</mi></mfrac></math>`,
      ],
      [
        'unit radicand in a square root (msqrt slot)',
        env({ type: 'root', radicand: { type: 'unit', value: num(50), unit: 'mm' } }),
        M`<math><msqrt><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></msqrt></math>`,
      ],
      [
        'unit index in an nth root (mroot slot)',
        env({ type: 'root', radicand: num(16), index: { type: 'unit', value: num(50), unit: 'mm' } }),
        M`<math><mroot><mn>16</mn><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></mroot></math>`,
      ],
      [
        'dot flag renders 5. inside an expr',
        env(expr(num(5, true))),
        M`<math><mrow><mn>5.</mn></mrow></math>`,
      ],
    ];
    for (const [label, envelope, expected] of cases) {
      const ast = fromJSON(envelope);
      expect(toMathML(ast), label).toBe(expected);
    }
  });

  it('the unit value slot composes: (5+3) mm keeps the paren fence glyphs and the thin space', () => {
    const ast = new UnitNode(
      new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')]),
      'mm',
    );
    expect(ast.toMathML()).toBe(
      M`<math><mrow><mrow><mo fence="true">(</mo><mn>5</mn><mo>+</mo><mn>3</mn><mo fence="true">)</mo></mrow><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></math>`,
    );
  });

  it('a unit cell embedded in an expr row sits flat: 2 + 50 mm', () => {
    const ast = new ExprNode([new NumberNode(2), new GlyphNode('+'), new UnitNode(new NumberNode(50), 'mm')]);
    expect(ast.toMathML()).toBe(
      M`<math><mrow><mn>2</mn><mo>+</mo><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></math>`,
    );
  });

  it('a structure cell mid-row splices as one unit, no seam: 2 + 1/2 x', () => {
    const ast = fromJSON(env(expr(num(2), glyph('+'), { type: 'frac', num: num(1), den: num(2) }, sym('x'))))!;
    // tokens: num, sep, structure, sym — structure-before-sym is legal, no marker
    expect(toMathML(ast)).toBe(
      M`<math><mrow><mn>2</mn><mo>+</mo><mfrac><mn>1</mn><mn>2</mn></mfrac><mi>x</mi></mrow></math>`,
    );
  });

  it('isEvaluable plays no role in rendering (same code path either way)', () => {
    const evaluable: MathNode = new FunctionNode('sqrt', [new NumberNode(16), new NumberNode(9)]);
    const notEvaluable: MathNode = new UnitNode(new NumberNode(1), '');
    const render = (ast: MathNode): string => ast.toMathML();
    expect(isEvaluable(evaluable)).toBe(true);
    expect(isEvaluable(notEvaluable)).toBe(false);
    expect(() => render(evaluable)).not.toThrow();
    expect(() => render(notEvaluable)).not.toThrow();
  });

  it('the empty formula renders as the empty string', () => {
    expect(toMathML(null)).toBe('');
    expect(toMathML(fromJSON({ v: 2, root: null }))).toBe('');
    expect(toMathML(fromJSON({ v: 2 }))).toBe('');
  });
});

describe('toMathML: seam markers render from the gate (illegal juxtaposition only)', () => {
  it('num-num seams once; num-sym is legal (no marker); a second illegal pair seams again', () => {
    // [5, 3, x]: seam at cell 1 (num-num illegal); cell 2 is num-sym — legal.
    expect(toMathML(fromJSON(env(expr(num(5), num(3), sym('x'))))!)).toBe(
      M`<math><mrow><mn>5</mn>${SEAM}<mn>3</mn><mi>x</mi></mrow></math>`,
    );
    // [a, b, 3]: seam at cell 1 (sym-sym illegal); cell 2 is sym-num — also illegal (right is num).
    expect(toMathML(fromJSON(env(expr(sym('a'), sym('b'), num(3))))!)).toBe(
      M`<math><mrow><mi>a</mi>${SEAM}<mi>b</mi>${SEAM}<mn>3</mn></mrow></math>`,
    );
  });

  it('paren spans are atomic: (1+2)(3+4) is a span-span pair — legal, no marker', () => {
    const cells = expr(
      glyph('('), num(1), glyph('+'), num(2), glyph(')'),
      glyph('('), num(3), glyph('+'), num(4), glyph(')'),
    );
    expect(toMathML(fromJSON(env(cells))!)).toBe(
      M`<math><mrow><mo fence="true">(</mo><mn>1</mn><mo>+</mo><mn>2</mn><mo fence="true">)</mo><mo fence="true">(</mo><mn>3</mn><mo>+</mo><mn>4</mn><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('an unmatched open paren is a fence token — it breaks adjacency and never seams', () => {
    expect(toMathML(fromJSON(env(expr(num(5), glyph('('), num(3))))!)).toBe(
      M`<math><mrow><mn>5</mn><mo fence="true">(</mo><mn>3</mn></mrow></math>`,
    );
  });
});

describe('toMathML: precedence is structural (fences only where paren glyph cells are)', () => {
  const flat_5_4_3 = (): MathNode =>
    new ExprNode([new NumberNode(5), new GlyphNode('+'), new NumberNode(4), new GlyphNode('*'), new NumberNode(3)]);

  it('5+4*3 renders one flat mrow, no fences', () => {
    expect(flat_5_4_3().toMathML()).not.toContain('fence');
    expect(flat_5_4_3().toMathML()).toBe(
      M`<math><mrow><mn>5</mn><mo>+</mo><mn>4</mn><mo>×</mo><mn>3</mn></mrow></math>`,
    );
  });

  it('(5+4*3)/2 renders the numerator fence exactly once', () => {
    const ast = new FractionNode(
      new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(4), new GlyphNode('*'), new NumberNode(3), new GlyphNode(')')]),
      new NumberNode(2),
    );
    const mathml = ast.toMathML();
    expect(mathml.split('fence="true"').length - 1).toBe(2); // one ( and one ) — exactly once
    expect(mathml).toBe(
      M`<math><mfrac><mrow><mo fence="true">(</mo><mn>5</mn><mo>+</mo><mn>4</mn><mo>×</mo><mn>3</mn><mo fence="true">)</mo></mrow><mn>2</mn></mfrac></math>`,
    );
  });

  it('same-op chains render flat: one mrow, n-1 separator mo', () => {
    const chain = new ExprNode([
      new SymbolNode('a'),
      new GlyphNode('*'),
      new SymbolNode('b'),
      new GlyphNode('*'),
      new SymbolNode('c'),
      new GlyphNode('*'),
      new SymbolNode('d'),
    ]);
    const mathml = chain.toMathML();
    expect((mathml.match(/<mrow>/g) ?? []).length).toBe(1);
    expect((mathml.match(/<mo>×<\/mo>/g) ?? []).length).toBe(3);
  });

  it('nested parens are flat glyph cells in one mrow: ((5))', () => {
    // v1 group(group(5)) flattened — one expr row, four fence glyph cells.
    const ast = new ExprNode([
      new GlyphNode('('),
      new GlyphNode('('),
      new NumberNode(5),
      new GlyphNode(')'),
      new GlyphNode(')'),
    ]);
    expect(ast.toMathML()).toBe(
      M`<math><mrow><mo fence="true">(</mo><mo fence="true">(</mo><mn>5</mn><mo fence="true">)</mo><mo fence="true">)</mo></mrow></math>`,
    );
  });
});

describe('toMathML: text escaping (host-provided strings are untrusted)', () => {
  it('escapes &, <, > in identifiers, names, and unit strings', () => {
    expect(new SymbolNode('a<b&c>d').toMathML()).toBe(M`<math><mi>a&lt;b&amp;c&gt;d</mi></math>`);
    const viaJson = fromJSON({ v: 2, root: { type: 'sym', name: '<script>' } });
    expect(toMathML(viaJson)).toBe(M`<math><mi>&lt;script&gt;</mi></math>`);
  });

  it('escaped output stays well-formed single-element markup (scanner round trip)', () => {
    const ast = new SymbolNode('a<b');
    const mathml = ast.toMathML();
    expect(mathml).toBe(M`<math><mi>a&lt;b</mi></math>`);
    expect((mathml.match(/<mi>/g) ?? []).length).toBe(1); // the escaped '<' opens no tag
  });
});

describe('toMathML: fixed-arity slots wrap multi-element fragments in a single mrow', () => {
  // Test-side scanners: split a fragment into its top-level elements, and take
  // the inner markup of the outermost <tag>…</tag>.
  const topLevel = (fragment: string): string[] => {
    const elements: string[] = [];
    let depth = 0;
    let start = -1;
    let i = 0;
    while (i < fragment.length) {
      if (fragment[i] !== '<') {
        i = fragment.indexOf('<', i);
        if (i === -1) break;
        continue;
      }
      const close = fragment.indexOf('>', i);
      const tag = fragment.slice(i, close + 1);
      if (tag.startsWith('</')) {
        depth -= 1;
        if (depth === 0) elements.push(fragment.slice(start, close + 1));
      } else if (!tag.endsWith('/>')) {
        if (depth === 0) start = i;
        depth += 1;
      } else if (depth === 0) {
        elements.push(tag);
      }
      i = close + 1;
    }
    return elements;
  };
  const innerOf = (mathml: string, tag: string): string => {
    const open = `<${tag}>`;
    return mathml.slice(mathml.indexOf(open) + open.length, mathml.lastIndexOf(`</${tag}>`));
  };
  const envelopeStripped = (mathml: string): string => mathml.slice('<math>'.length, -'</math>'.length);
  // The loose (unwrapped) row of a multi-element fragment: strip the envelope's
  // own mrow. Single-element nodes are never loose — their element is the row.
  const looseOf = (node: MathNode): string => {
    const mathml = node.toMathML();
    return mathml.startsWith('<math><mrow>') && mathml.endsWith('</mrow></math>')
      ? mathml.slice('<math><mrow>'.length, -'</mrow></math>'.length)
      : envelopeStripped(mathml);
  };

  const unit50mm = (): UnitNode => new UnitNode(new NumberNode(50), 'mm');
  const parenAdd = (): ExprNode =>
    new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')]);

  it('host repro x/50mm: <mfrac> holds exactly two children and the denominator slot is a single <mrow> (byte-pinned)', () => {
    const ast = new FractionNode(new SymbolNode('x'), unit50mm());
    expect(ast.toMathML()).toBe(
      M`<math><mfrac><mi>x</mi><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
    );
  });

  it('the same tree through fromJSON renders byte-identical', () => {
    const ast = fromJSON({
      v: 2,
      root: { type: 'frac', num: { type: 'sym', name: 'x' }, den: { type: 'unit', value: { type: 'num', value: 50 }, unit: 'mm' } },
    });
    expect(toMathML(ast)).toBe(
      M`<math><mfrac><mi>x</mi><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
    );
  });

  // Fragment kinds × fixed-arity slots. UnitNode is the only multi-element
  // producer (value + mspace + unit label as loose siblings); expr rows,
  // function rows, and paren rows carry their own mrow and must NOT be
  // double-wrapped (single-element controls below).
  const fragments: [string, MathNode, boolean][] = [
    ['unit 50 mm (value + mspace + label)', unit50mm(), true],
    ['unit with null value (bare label — no placeholder, Fix 1)', new UnitNode(null, 'mm'), false],
    ['unit with empty unit string (value + empty label)', new UnitNode(new NumberNode(50), ''), true],
    ['unit with a paren-row value (nested row stays intact)', new UnitNode(parenAdd(), 'mm'), true],
    ['number', new NumberNode(50), false],
    ['symbol', new SymbolNode('x'), false],
    ['expr add row', new ExprNode([new SymbolNode('a'), new GlyphNode('+'), new SymbolNode('b'), new GlyphNode('+'), new SymbolNode('c')]), false],
    ['unary expr row', new ExprNode([new GlyphNode('-'), new NumberNode(5)]), false],
    ['paren expr row', parenAdd(), false],
    ['function row', new FunctionNode('max', [new SymbolNode('a'), new NumberNode(2)]), false],
    ['fraction', new FractionNode(new NumberNode(1), new NumberNode(2)), false],
    ['power', new PowerNode(new NumberNode(2), new NumberNode(3)), false],
    ['root msqrt', new RootNode(new NumberNode(16)), false],
    ['root mroot', new RootNode(new NumberNode(16), new NumberNode(3)), false],
    ['subscript', new SubscriptNode('x', 'max'), false],
    ['assign', new AssignNode(new SymbolNode('x'), new NumberNode(5)), false],
  ];

  const slots: [string, string, number, number, (f: MathNode) => string][] = [
    // [label, tag, arity, slotIndex, render(fragment)]
    ['mfrac numerator', 'mfrac', 2, 0, (f) => new FractionNode(f, new SymbolNode('y')).toMathML()],
    ['mfrac denominator', 'mfrac', 2, 1, (f) => new FractionNode(new SymbolNode('y'), f).toMathML()],
    ['msup base', 'msup', 2, 0, (f) => new PowerNode(f, new NumberNode(2)).toMathML()],
    ['msup exponent', 'msup', 2, 1, (f) => new PowerNode(new SymbolNode('x'), f).toMathML()],
    ['msqrt radicand', 'msqrt', 1, 0, (f) => new RootNode(f).toMathML()],
    ['mroot radicand', 'mroot', 2, 0, (f) => new RootNode(f, new NumberNode(3)).toMathML()],
    ['mroot index', 'mroot', 2, 1, (f) => new RootNode(new NumberNode(16), f).toMathML()],
  ];

  for (const [slotLabel, tag, arity, slotIndex, render] of slots) {
    for (const [fragLabel, fragment, isLoose] of fragments) {
      it(`${slotLabel} × ${fragLabel}: the slot holds exactly one child element`, () => {
        const children = topLevel(innerOf(render(fragment), tag));
        expect(children, `${slotLabel}: fixed arity`).toHaveLength(arity);
        const loose = looseOf(fragment);
        expect(children[slotIndex]).toBe(isLoose ? `<mrow>${loose}</mrow>` : envelopeStripped(fragment.toMathML()));
      });
    }
  }

  it('a null slot next to a multi-element fragment: placeholder stays bare, the fragment wraps', () => {
    expect(new FractionNode(null, unit50mm()).toMathML()).toBe(
      M`<math><mfrac><mi>□</mi><mrow><mn>50</mn><mspace width="0.1667em"/><mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
    );
  });

  it('msub slots are string labels: always exactly two single <mi> children, even with escaped text', () => {
    const children = topLevel(innerOf(new SubscriptNode('a<b', 'c&d').toMathML(), 'msub'));
    expect(children).toEqual([M`<mi>a&lt;b</mi>`, M`<mi>c&amp;d</mi>`]);
  });
});

describe('parity pin — editor DOM buildMathML (tags+text via shape()) == parsed toMathML(root)', () => {
  const CORPUS: Record<string, unknown> = {
    num: env(num(42)),
    dotNum: env(expr(num(5, true))),
    sym: env(sym('x')),
    hostileSym: env(sym('a<b&c')),
    exprAdd3: env(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c'))),
    exprUnary: env(expr(glyph('-'), num(5))),
    exprDangling: env(expr(num(5), glyph('+'))),
    exprParens: env(expr(glyph('('), num(1), glyph('+'), num(2), glyph(')'), glyph('*'), glyph('('), num(3), glyph('+'), num(4), glyph(')'))),
    exprSeam: env(expr(num(5), num(3))),
    exprSeamTwice: env(expr(sym('a'), sym('b'), num(3))),
    exprLegalJuxtaposition: env(expr(num(5), sym('x'))),
    exprDanglingClose: env(expr(num(2), glyph('+'), num(3), glyph(')'))),
    exprStructureCell: env(expr(num(2), glyph('+'), { type: 'frac', num: num(1), den: num(2) }, sym('x'))),
    exprMod: env(expr(num(4), glyph('mod'), num(3))),
    sub: env({ type: 'sub', base: 'x', sub: 'max' }),
    emptySub: env({ type: 'sub', base: '', sub: '' }),
    fn: env({ type: 'fn', name: 'sin', args: [sym('x'), num(0.5)] }),
    fnZeroArg: env({ type: 'fn', name: 'f', args: [] }),
    fnNullArg: env({ type: 'fn', name: 'f', args: [null] }),
    fnNullSecondArg: env({ type: 'fn', name: 'f', args: [sym('a'), null] }),
    fnNoClose: env({ type: 'fn', name: 'sin', args: [sym('x')], close: false }),
    frac: env({ type: 'frac', num: expr(glyph('('), num(5), glyph('+'), num(4), glyph('*'), num(3), glyph(')')), den: num(2) }),
    fracNull: env({ type: 'frac', num: null, den: null }),
    fracUnitDen: env({ type: 'frac', num: sym('x'), den: { type: 'unit', value: num(50), unit: 'mm' } }),
    pow: env({ type: 'pow', base: num(2), exp: num(3) }),
    powNullExp: env({ type: 'pow', base: sym('x'), exp: null }),
    powExprExp: env({ type: 'pow', base: num(2), exp: expr(num(3), glyph('+'), num(4)) }),
    root: env({ type: 'root', radicand: num(16) }),
    rootIndex: env({ type: 'root', radicand: sym('x'), index: num(3) }),
    mrootNullIndex: env({ type: 'root', radicand: num(2), mroot: true }),
    unit: env({ type: 'unit', value: num(50), unit: 'mm' }),
    unitEmptyName: env({ type: 'unit', value: num(50), unit: '' }),
    unitNullValue: env({ type: 'unit', value: null, unit: 'mm' }),
    unitInRow: env(expr(num(2), glyph('+'), { type: 'unit', value: num(50), unit: 'mm' })),
    assign: env({ type: 'assign', lhs: sym('x'), rhs: expr(num(5), glyph('+'), num(3)) }),
    assignNullLhs: env({ type: 'assign', lhs: null, rhs: num(3) }),
  };

  it('every corpus envelope: shape(buildMathML) === shape(parsed toMathML)', () => {
    const parser = new DOMParser();
    for (const [name, envelope] of Object.entries(CORPUS)) {
      const root = fromJSON(envelope);
      const rendered = buildMathML(root, document);
      const parsed = parser.parseFromString(toMathML(root), 'text/html');
      const parsedMath = parsed.body.firstElementChild;
      expect(parsedMath, name).not.toBeNull();
      expect(shape(rendered.math), name).toBe(shape(parsedMath!));
    }
  });

  it('empty formula: toMathML is the empty string; the editor renders one empty <math>', () => {
    expect(toMathML(null)).toBe('');
    expect(shape(buildMathML(null, document).math)).toBe('<math></math>');
  });
});
