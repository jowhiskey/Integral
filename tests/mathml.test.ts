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

/** The legal-gap carrier the gate renders at the ONE legal adjacency that is not
 *  a product — the SI value-unit bond (byte-pinned): thin, unpainted, a
 *  digit-height box, no depth. */
const GAP = M`<mspace class="integral-gap" width="0.1667em" height="0.65em"/>`;

/** The product dot at a LICENSED juxtaposition (byte-pinned): the multiplication
 *  sign juxtaposition abbreviates, painted between the two units. */
const DOT = M`<mo class="integral-dot">⋅</mo>`;


describe('toMathML: structural rendering per node type', () => {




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












});

describe('toMathML: incomplete trees render, never throw (display, not evaluation)', () => {
  const SLOT = '<mi>□</mi>';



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
        'illegal seam [a, 5] (a name never takes a number) renders the marker; [5, x] is legal and renders none',
        env(expr(sym('a'), num(5))),
        M`<math><mrow><mi>a</mi>${SEAM}<mn>5</mn></mrow></math>`,
      ],
      [
        'legal juxtaposition 5x renders the product dot, never a seam marker',
        env(expr(num(5), sym('x'))),
        M`<math><mrow><mn>5</mn>${DOT}<mi>x</mi></mrow></math>`,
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
        'fn close:false renders the open row, its open edge carrying the ownership marker',
        env({ type: 'expr', cells: [{ type: 'fn', name: 'sin', args: [], close: false }, sym('x')] }),
        M`<math><mrow><mrow><mi>sin</mi><mo fence="true">(</mo>${SEAM}</mrow><mi>x</mi></mrow></math>`,
      ],
      [
        'empty sub labels: both carry the □ affordance (OA-sub-placeholder)',
        env({ type: 'sub', base: '', sub: '' }),
        M`<math><msub><mi>□</mi><mi>□</mi></msub></math>`,
      ],
      [
        'empty unit name (pinned incomplete-state exception)',
        env({ type: 'unit', unit: '' }),
        M`<math><mi mathvariant="normal"></mi></math>`,
      ],
      [
        'missing content slots treated as null',
        env({ type: 'frac' }),
        M`<math><mfrac><mi>□</mi><mi>□</mi></mfrac></math>`,
      ],
      [
        'quantity row (50 mm) in a denominator — the label sits upright beside its number',
        env({ type: 'frac', num: sym('x'), den: expr(num(50), { type: 'unit', unit: 'mm' }) }),
        M`<math><mfrac><mi>x</mi><mrow><mn>50</mn>${GAP}<mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
      ],
      [
        'null numerator next to a quantity-row denominator',
        env({ type: 'frac', num: null, den: expr(num(50), { type: 'unit', unit: 'mm' }) }),
        M`<math><mfrac><mi>□</mi><mrow><mn>50</mn>${GAP}<mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
      ],
      [
        'unit label in a pow exponent slot (stored as the canonical one-cell row, no □)',
        env({ type: 'pow', base: sym('x'), exp: { type: 'unit', unit: 'mm' } }),
        M`<math><msup><mi>x</mi><mrow><mi mathvariant="normal">mm</mi></mrow></msup></math>`,
      ],
      [
        'empty-string unit in a fraction numerator (canonical row)',
        env({ type: 'frac', num: { type: 'unit', unit: '' }, den: sym('y') }),
        M`<math><mfrac><mrow><mi mathvariant="normal"></mi></mrow><mi>y</mi></mfrac></math>`,
      ],
      [
        'quantity row in a square root (msqrt slot)',
        env({ type: 'root', radicand: expr(num(50), { type: 'unit', unit: 'mm' }) }),
        M`<math><msqrt><mrow><mn>50</mn>${GAP}<mi mathvariant="normal">mm</mi></mrow></msqrt></math>`,
      ],
      [
        'quantity row as an nth-root index (mroot slot)',
        env({ type: 'root', radicand: num(16), index: expr(num(50), { type: 'unit', unit: 'mm' }) }),
        M`<math><mroot><mn>16</mn><mrow><mn>50</mn>${GAP}<mi mathvariant="normal">mm</mi></mrow></mroot></math>`,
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



  it('a structure cell mid-row splices as one unit, no seam: 2 + 1/2 x', () => {
    const ast = fromJSON(env(expr(num(2), glyph('+'), { type: 'frac', num: num(1), den: num(2) }, sym('x'))))!;
    // tokens: num, sep, structure, sym — structure-before-sym is legal, so the
    // product dot, never a marker
    expect(toMathML(ast)).toBe(
      M`<math><mrow><mn>2</mn><mo>+</mo><mfrac><mn>1</mn><mn>2</mn></mfrac>${DOT}<mi>x</mi></mrow></math>`,
    );
  });


});

describe('toMathML: seam markers render from the gate (illegal juxtaposition only)', () => {
  it('num-num seams once; num-sym is legal (no marker); a second illegal pair seams again', () => {
    // [5, 3, x]: seam at cell 1 (num-num illegal); cell 2 is num-sym — legal,
    // so the dot, not the marker.
    expect(toMathML(fromJSON(env(expr(num(5), num(3), sym('x'))))!)).toBe(
      M`<math><mrow><mn>5</mn>${SEAM}<mn>3</mn>${DOT}<mi>x</mi></mrow></math>`,
    );
    // [a, b, 3]: a·b is a LICENSED product (the painted dot tells it from one
    // name); cell 2 is sym-num — still illegal (a number on the right).
    expect(toMathML(fromJSON(env(expr(sym('a'), sym('b'), num(3))))!)).toBe(
      M`<math><mrow><mi>a</mi>${DOT}<mi>b</mi>${SEAM}<mn>3</mn></mrow></math>`,
    );
  });

  it('paren spans are atomic: (1+2)(3+4) is a span-span pair — legal, dot only', () => {
    const cells = expr(
      glyph('('), num(1), glyph('+'), num(2), glyph(')'),
      glyph('('), num(3), glyph('+'), num(4), glyph(')'),
    );
    expect(toMathML(fromJSON(env(cells))!)).toBe(
      M`<math><mrow><mo fence="true">(</mo><mn>1</mn><mo>+</mo><mn>2</mn><mo fence="true">)</mo>${DOT}<mo fence="true">(</mo><mn>3</mn><mo>+</mo><mn>4</mn><mo fence="true">)</mo></mrow></math>`,
    );
  });

  it('an unmatched open paren is a fence token — it breaks adjacency and never seams', () => {
    expect(toMathML(fromJSON(env(expr(num(5), glyph('('), num(3))))!)).toBe(
      M`<math><mrow><mn>5</mn><mo fence="true">(</mo><mn>3</mn></mrow></math>`,
    );
  });

  it('an open call paints the marker at its own open edge, and the row never duplicates it there (T5)', () => {
    const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };
    // `sin(<seam>1+2`: the (head, 1) pair is illegal, but the marker belongs to
    // the CALL's open edge — ONE carrier, never two at one pixel.
    const bare = toMathML(fromJSON(env(expr(openSin, num(1), glyph('+'), num(2))))!);
    expect(bare).toBe(
      M`<math><mrow><mrow><mi>sin</mi><mo fence="true">(</mo>${SEAM}</mrow><mn>1</mn><mo>+</mo><mn>2</mn></mrow></math>`,
    );
    expect(bare.split('integral-seam').length - 1).toBe(1);
    // Nothing right: the marker is the whole open edge — `sin(<seam>`, no □.
    expect(toMathML(fromJSON(env(expr(openSin)))!)).toBe(
      M`<math><mrow><mrow><mi>sin</mi><mo fence="true">(</mo>${SEAM}</mrow></mrow></math>`,
    );
    // A LEGAL neighbour gets the same marker (ownership, not a balance or a
    // pair failure): the head still owns its edge against a symbol.
    expect(toMathML(fromJSON(env(expr(openSin, sym('x'))))!)).toBe(
      M`<math><mrow><mrow><mi>sin</mi><mo fence="true">(</mo>${SEAM}</mrow><mi>x</mi></mrow></math>`,
    );
    // The suppression is the OPEN call's alone: a closed call beside a number
    // still seams through the gate, and the pair marker stays the row's.
    expect(toMathML(fromJSON(env(expr({ type: 'fn', name: 'sin', args: [num(1)] }, num(3))))!)).toBe(
      M`<math><mrow><mrow><mi>sin</mi><mo fence="true">(</mo><mn>1</mn><mo fence="true">)</mo></mrow>${SEAM}<mn>3</mn></mrow></math>`,
    );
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

  const unit50mm = (): UnitNode => new UnitNode('mm');
  const parenAdd = (): ExprNode =>
    new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')]);


  it('the same tree through fromJSON renders byte-identical', () => {
    const ast = fromJSON({
      v: 2,
      root: {
        type: 'frac',
        num: { type: 'sym', name: 'x' },
        den: { type: 'expr', cells: [{ type: 'num', value: 50 }, { type: 'unit', unit: 'mm' }] },
      },
    });
    expect(toMathML(ast)).toBe(
      M`<math><mfrac><mi>x</mi><mrow><mn>50</mn>${GAP}<mi mathvariant="normal">mm</mi></mrow></mfrac></math>`,
    );
  });

  // Fragment kinds × fixed-arity slots. A unit label and a number are single
  // elements; expr rows, function rows and paren rows carry their own mrow and
  // must NOT be double-wrapped (single-element controls below).
  const fragments: [string, MathNode, boolean][] = [
    ['unit label mm', unit50mm(), false],
    ['unit with empty unit string', new UnitNode(''), false],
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
    }
  }


});

