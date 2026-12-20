// @vitest-environment jsdom
// The expr node (2026-12-15 expr-node rework, chunk 1 — AST only): the flat
// layer as one node, parsed by mathjs at projection time with structure cells
// spliced as `_i<n>` placeholders. Pins the 13/13 recon-spike parity set, the
// pairwise seam gate, the fromJSON boundary rules (glyph/cell/sym restrictions,
// budgets, pow-base wrap), isEvaluable, and the plain-<mrow> MathML. The v1
// op/group/fence tags and the v1 envelope are rejected outright (no v1 reader).

import { describe, expect, it } from 'vitest';
import { parse } from 'mathjs';

import {
  ExprNode,
  FractionNode,
  FunctionNode,
  GlyphNode,
  NumberNode,
  PowerNode,
  SymbolNode,
  UnitNode,
  fromJSON,
  isEvaluable,
  isSymNameLegal,
  isReservedPlaceholderName,
  exprGatePasses,
  exprRenderedGaps,
  exprSeamIndicesJson,
  exprSeamIndicesOf,
  SYM_NAME_PATTERN,
  PLACEHOLDER_NAME_PATTERN,
  toJSON,
  toMathML,
  ValidationError,
  ValidationLimitError,
  type Envelope,
  type ExprGlyph,
  type MathNode,
  type NodeJson,
} from '../src/ast/index.js';

import { buildMathML } from '../src/editor/mathml-dom.js';

const num = (value: number, dot = false): NodeJson => (dot ? { type: 'num', value, dot: true } : { type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const fn = (name: string, ...args: NodeJson[]): NodeJson => ({ type: 'fn', name, args });
const unit = (u: string): NodeJson => ({ type: 'unit', unit: u });
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });
const load = (root: NodeJson): MathNode => fromJSON(env(root)) as MathNode;
const evalOf = (node: MathNode): unknown => node.toMathNode().evaluate();
const evalIn = (node: MathNode, scope: Record<string, number>): unknown => {
  // @ts-expect-error mathjs Node.evaluate takes a scope
  return node.toMathNode().evaluate(scope);
};

describe('expr projection parity (2026-12-15 recon spike, 13/13 pin set)', () => {
  it('flat precedence comes from mathjs: 2+3*4 = 14', () => {
    const node = load(expr(num(2), glyph('+'), num(3), glyph('*'), num(4)));
    expect(evalOf(node)).toBe(14);
    expect(isEvaluable(node)).toBe(true);
  });

  it('a sym beside a structure cell folds to a PRODUCT, never a function call (a·x² = 12)', () => {
    // Space-joined this row reads `a (_i0)`, which mathjs parses as a CALL —
    // the fold spells the sign so a licenced adjacency is what it renders as.
    const node = load(expr(sym('a'), pow(sym('x'), num(2))));
    expect(node.toMathNode().type).toBe('OperatorNode');
    expect(evalIn(node, { a: 3, x: 2 })).toBe(12);
    expect(isEvaluable(node)).toBe(true);
    // every structure-cell shape takes the same sign: frac, root, fn, a label
    expect(evalIn(load(expr(sym('a'), frac(sym('x'), num(3)))), { a: 2, x: 6 })).toBe(4);
    expect(evalIn(load(expr(sym('a'), { type: 'root', radicand: num(9) })), { a: 2 })).toBe(6);
    expect(evalIn(load(expr(sym('a'), fn('sin', num(0)))), { a: 2 })).toBe(0);
  });

  it('a sym beside a paren span never folds: the gate refuses the ambiguous pair', () => {
    // Nothing on screen says whether `a(b+1)` is a·(b+1) or an application
    // (convention already omits the parens of `sin x`), so the sign is required
    // and the projection refuses instead of guessing. An explicit `*` is an
    // ordinary product, and a NUMBER may still pick up a span implicitly.
    expect(() => load(expr(sym('a'), glyph('('), sym('b'), glyph('+'), num(1), glyph(')'))).toMathNode()).toThrow(
      /illegal operand juxtaposition/,
    );
    const explicit = load(expr(sym('a'), glyph('*'), glyph('('), sym('b'), glyph('+'), num(1), glyph(')')));
    expect(evalIn(explicit, { a: 3, b: 2 })).toBe(9);
    const numeral = load(expr(num(3), glyph('('), sym('b'), glyph('+'), num(1), glyph(')')));
    expect(evalIn(numeral, { b: 2 })).toBe(9);
  });

  it('structure cell splices mid-expr: 5 + x/y + 10 = 16.5 (x=6, y=4)', () => {
    const node = load(expr(num(5), glyph('+'), frac(sym('x'), sym('y')), glyph('+'), num(10)));
    expect(evalIn(node, { x: 6, y: 4 })).toBe(16.5);
    expect(node.toMathNode().toString()).toContain('x / y'); // the frac spliced in as one unit
  });

  it('nested splice inside a paren span: 2*(3/4)+1 = 2.5', () => {
    const node = load(expr(num(2), glyph('*'), glyph('('), frac(num(3), num(4)), glyph(')'), glyph('+'), num(1)));
    expect(evalOf(node)).toBe(2.5);
  });

  it('flat parity: (2^3)+4 as one flat expr = 12', () => {
    const node = load(expr(glyph('('), pow(num(2), num(3)), glyph(')'), glyph('+'), num(4)));
    expect(evalOf(node)).toBe(12);
  });

  it('deliberate divergence preserved: pow with an expr exponent [3+4] = 2^7 = 128', () => {
    const node = load(pow(num(2), expr(num(3), glyph('+'), num(4))));
    expect(evalOf(node)).toBe(128);
  });

  it('illegal seam [5, 3] refuses: the gate throws AND mathjs natively throws on "5 3"', () => {
    const node = load(expr(num(5), num(3))); // storable — the seam refuses evaluation only
    expect(isEvaluable(node)).toBe(false);
    expect(() => node.toMathNode()).toThrow(/illegal operand juxtaposition/);
    expect(() => parse('5 3')).toThrow(); // space-joined stringification never fuses tokens into "53"
  });

  it('sym-sym juxtaposition is LICENSED: the painted dot tells a b from the name ab', () => {
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(parse('a b').evaluate({ a: 3, b: 2 })).toBe(6); // mathjs's own reading, now the gate's too
    const node = load(expr(sym('a'), sym('b')));
    expect(isEvaluable(node)).toBe(true);
    expect(evalIn(node, { a: 3, b: 2 })).toBe(6);
  });

  it('dangling ) refuses via the parse throw and gets NO seam', () => {
    const cells = [num(2), glyph('+'), num(3), glyph(')')] as const;
    const node = load(expr(...cells));
    expect(exprGatePasses((node as ExprNode).cells)).toBe(true); // fences never seam
    expect(isEvaluable(node)).toBe(false);
    expect(() => node.toMathNode()).toThrow(/does not parse/);
  });

  it('multiple paren pairs in one expr: (1+2)*(3+4) = 21', () => {
    const node = load(
      expr(glyph('('), num(1), glyph('+'), num(2), glyph(')'), glyph('*'), glyph('('), num(3), glyph('+'), num(4), glyph(')')),
    );
    expect(evalOf(node)).toBe(21);
  });


  it('unary typed flat parses natively: a+-b = -1', () => {
    const node = load(expr(sym('a'), glyph('+'), glyph('-'), sym('b')));
    expect(evalIn(node, { a: 3, b: 4 })).toBe(-1);
  });

  it('mathjs reference behaviors: m → SymbolNode, 50 mm → unit expr, sin(2+3) → FunctionNode', () => {
    expect(parse('m').type).toBe('SymbolNode');
    expect(parse('50 mm').evaluate().toString()).toBe('50 mm');
    expect(parse('sin(2+3)').type).toBe('FunctionNode');
    // and the expr fold agrees: a lone sym cell splices to a SymbolNode, a unit cell to the unit expr
    expect(load(expr(sym('m'))).toMathNode().type).toBe('SymbolNode');
    expect(load(expr(num(50), unit('mm'))).toMathNode().evaluate().toString()).toBe('50 mm');
  });

  it('fn stays structural: a fn cell splices to a FunctionNode (sin(2+3) evaluates)', () => {
    const node = load(expr(fn('sin', expr(num(2), glyph('+'), num(3)))));
    expect(isEvaluable(node)).toBe(true);
    expect(evalOf(node)).toBeCloseTo(Math.sin(5));
  });
});

describe('expr pairwise seam gate (ruling 5)', () => {
  const cellsOf = (root: NodeJson): MathNode[] => (load(root) as ExprNode).cells;

  const span = (a: string): NodeJson[] => [glyph('('), sym(a), glyph('+'), sym('b'), glyph(')')];
  const rootOf2 = (n: number): NodeJson => ({ type: 'root', radicand: num(n) });
  const powOf = (base: NodeJson, exp: NodeJson): NodeJson => pow(base, exp);

  it('LICENSED — juxtaposition abbreviates the multiplication sign, so the pair is a product', () => {
    const licensed: readonly (readonly [string, NodeJson])[] = [
      ['5x', expr(num(5), sym('x'))],
      ['5x²', expr(num(5), powOf(expr(sym('x')), expr(num(2))))],
      ['5(x+1)', expr(num(5), ...span('x'))],
      ['(a+b)(c+d)', expr(...span('a'), ...span('c'))],
      ['√2 √3', expr(rootOf2(2), rootOf2(3))],
      ['x√2', expr(sym('x'), rootOf2(2))],
      ['x·y (the painted dot tells it from one name)', expr(sym('x'), sym('y'))],
      ['a·x²', expr(sym('a'), powOf(expr(sym('x')), expr(num(2))))],
      ['½ x', expr(frac(num(1), num(2)), sym('x'))],
      ['50 mm (the value-unit bond)', expr(num(50), unit('mm'))],
      ['x²(a+b) — a power is read by its BASE, so this is no call', expr(powOf(expr(sym('x')), expr(num(2))), ...span('a'))],
      ['50x² mm — a computed quantity still binds to its label', expr(num(50), powOf(expr(sym('x')), expr(num(2))), unit('mm'))],
    ];
    for (const [label, root] of licensed) expect(exprGatePasses(cellsOf(root)), label).toBe(true);
  });

  it('RED — a required sign is missing: a number or numeral-led factor on the right, a name before a span or a unit, a unit on the left', () => {
    const illegal: readonly (readonly [string, NodeJson])[] = [
      ['x|5', expr(sym('x'), num(5))],
      ['(a+b)|5', expr(...span('a'), num(5))],
      ['√2|5', expr(rootOf2(2), num(5))],
      ['5|5', expr(num(5), num(5))],
      ['5·5²', expr(num(5), powOf(expr(num(5)), expr(num(2))))],
      ['a·5²', expr(sym('a'), powOf(expr(num(5)), expr(num(2))))],
      ['xy·0.²', expr(sym('xy'), powOf(expr(num(0, true)), expr(num(2))))],
      ['2·½', expr(num(2), frac(num(1), num(2)))],
      ['a·½', expr(sym('a'), frac(num(1), num(2)))],
      ['a(b+c)', expr(sym('a'), ...span('b'))],
      ['mm 5', expr(unit('mm'), num(5))],
      ['x mm', expr(sym('x'), unit('mm'))],
    ];
    for (const [label, root] of illegal) expect(exprGatePasses(cellsOf(root)), label).toBe(false);
  });

  it('the raw-JSON gate mirror answers the same as the node gate, row for row', () => {
    // fromJSON runs the gate on untrusted JSON before any node exists, so its
    // mirror must agree on the numeral-led refinement too (a cell it cannot
    // see into is where a mirror drifts).
    const rows: NodeJson[] = [
      expr(num(5), sym('x')),
      expr(sym('x'), sym('y')),
      expr(num(50), unit('mm')),
      expr(sym('a'), num(5)),
      expr(sym('a'), powOf(expr(num(5)), expr(num(2)))),
      expr(sym('a'), powOf(expr(sym('x')), expr(num(2)))),
      expr(sym('a'), frac(num(1), num(2))),
      expr(num(2), frac(sym('x'), num(2))),
      expr(sym('a'), ...span('b')),
    ];
    for (const root of rows) {
      const cells = (root as { cells: NodeJson[] }).cells;
      expect(exprSeamIndicesJson(cells)).toEqual(exprSeamIndicesOf(cellsOf(root)));
    }
  });

  it('the carrier follows the table: dot at a licensed product, space at the value-unit bond, seam at a red pair', () => {
    const paint = (root: NodeJson): string[] => exprRenderedGaps(cellsOf(root)).map((gap) => gap.paint);
    expect(paint(expr(num(5), sym('x')))).toEqual(['dot']);
    expect(paint(expr(sym('x'), sym('y')))).toEqual(['dot']);
    expect(paint(expr(num(50), unit('mm')))).toEqual(['space']);
    expect(paint(expr(sym('a'), num(5)))).toEqual(['seam']);
    expect(paint(expr(sym('a'), powOf(expr(num(5)), expr(num(2)))))).toEqual(['seam']);
    expect(paint(expr(num(1), sym('x'), num(23)))).toEqual(['dot', 'seam']);
  });

  it('operator glyphs and unmatched fences break adjacency — never a seam themselves', () => {
    expect(exprGatePasses(cellsOf(expr(num(2), glyph('+'), num(3))))).toBe(true);
    expect(exprGatePasses(cellsOf(expr(num(2), glyph(')'), num(3))))).toBe(true); // fence between: no seam (parse throw refuses)
    expect(exprGatePasses(cellsOf(expr(glyph('('), num(5), glyph('+'), glyph(')'))))).toBe(true); // (5+): no seam
  });
});

describe('fromJSON boundary (expr cells, sym names, budgets, pow-base rule)', () => {
  it('a glyph cell is legal only inside expr cells', () => {
    expect(() => fromJSON(env(glyph('+')))).toThrow(ValidationError);
    expect(() => fromJSON(env(glyph('+')))).toThrow(/legal only inside expr cells/);
    expect(() => fromJSON(env(expr(glyph('+'))))).not.toThrow();
    expect(() => fromJSON(env(expr(glyph('^' as ExprGlyph))))).toThrow(/not a flat glyph/);
  });

  it('v1 op/group/fence tags reject anywhere (unknown type tag); expr/assign are not legal expr cells; null cells reject', () => {
    for (const dead of [
      { type: 'op', op: 'add', args: [num(1), num(2)] },
      { type: 'group', parens: 'always', child: num(1) },
      { type: 'fence', side: 'close' },
    ] as unknown as NodeJson[]) {
      expect(() => fromJSON(env(dead))).toThrow(/unknown type tag/); // rejected at the root too
      expect(() => fromJSON(env(expr(num(1), dead)))).toThrow(/unknown type tag/);
    }
    for (const bad of [expr(num(1)), { type: 'assign', lhs: sym('x'), rhs: num(1) }] as NodeJson[]) {
      expect(() => fromJSON(env(expr(num(1), bad)))).toThrow(/not legal as an expr cell/);
    }
    expect(() => fromJSON(env({ type: 'expr', cells: [num(1), null] }))).toThrow(/must not be null/);
    expect(() => fromJSON(env(expr(expr(num(1)))))).toThrow(/not legal as an expr cell/);
  });

  it('flat sym names: identifier pattern + _i<n> reservation, in every slot (owner ruling 2026-12-19)', () => {
    expect(() => fromJSON(env(expr(sym('a1'))))).not.toThrow();
    expect(() => fromJSON(env(expr(sym('a+b'))))).toThrow(/not a legal symbol name/);
    expect(() => fromJSON(env(expr(sym('_i0'))))).toThrow(/not a legal symbol name/);
    // nested inside a structure cell of an expr — the reservation must hold there too
    expect(() => fromJSON(env(expr(frac(sym('_i0'), num(2)))))).toThrow(/not a legal symbol name/);
    // and OUTSIDE exprs the same pattern binds: a digit-leading name is
    // untypeable, so no document can depend on the wider id
    expect(() => fromJSON(env(sym('a<b&c')))).toThrow(/not a legal symbol name/);
    expect(() => fromJSON(env(sym('5a')))).toThrow(/not a legal symbol name/);
    expect(() => fromJSON(env(sym('a5')))).not.toThrow();
  });


  it('pow base: a multi-unit expr base must be fully paren-wrapped', () => {
    expect(() => fromJSON(env(pow(expr(num(2), glyph('+'), num(3)), num(4))))).toThrow(ValidationError);
    expect(() => fromJSON(env(pow(expr(num(2), glyph('+'), num(3)), num(4))))).toThrow(/pow base must be a single node/);
    expect(() => fromJSON(env(pow(expr(glyph('('), num(2), glyph('+'), num(3), glyph(')')), num(4))))).not.toThrow();
    expect(() => fromJSON(env(pow(expr(num(2)), num(4))))).not.toThrow();
  });

  it('roundtrip: toJSON(fromJSON(e)) is byte-equal for a balanced expr', () => {
    const e = env(
      expr(num(2), glyph('+'), num(3), glyph('*'), frac(sym('x'), num(4)), glyph('('), sym('y'), glyph(')'), glyph(','), num(50), unit('mm')),
    );
    expect(toJSON(fromJSON(e))).toEqual(e);
  });

  it('v1 envelope and v1 node tags are rejected at the boundary (no v1 reader, no migration)', () => {
    expect(() => fromJSON({ v: 1, root: num(1) } as unknown as Envelope)).toThrow(ValidationError);
    expect(() => fromJSON({ v: 1, root: num(1) } as unknown as Envelope)).toThrow(/unsupported envelope version/);
    expect(() => fromJSON(env({ type: 'op', op: 'add', args: [num(1), num(2)] } as unknown as NodeJson))).toThrow(/unknown type tag/);
    expect(() => fromJSON(env({ type: 'fence', side: 'close' } as unknown as NodeJson))).toThrow(/unknown type tag/);
  });
});

describe('isEvaluable (expr = gate + parse)', () => {
  it('complete flat expr is evaluable; seam/dangling/empty refuse', () => {
    expect(isEvaluable(load(expr(num(2), glyph('+'), num(3))))).toBe(true);
    expect(isEvaluable(load(expr(num(5), num(3))))).toBe(false); // seam
    expect(isEvaluable(load(expr(num(2), glyph('+'), num(3), glyph(')'))))).toBe(false); // parse throw
    expect(isEvaluable(load(expr()))).toBe(false); // empty expr
    expect(isEvaluable(load(expr(frac(null, num(2)))))).toBe(false); // structure cell not evaluable
    expect(isEvaluable(new GlyphNode('+'))).toBe(false); // a glyph alone is never a value
  });
});

describe('MathML: the expr renders as a plain <mrow> of cell fragments', () => {
  it('operator glyphs render with the display glyphs; parens are fenced', () => {
    expect(toMathML(load(expr(num(1), glyph('-'), num(2))))).toBe(
      '<math><mrow><mn>1</mn><mo>−</mo><mn>2</mn></mrow></math>',
    );
    expect(toMathML(load(expr(num(2), glyph('*'), num(3))))).toBe(
      '<math><mrow><mn>2</mn><mo>×</mo><mn>3</mn></mrow></math>',
    );
    expect(toMathML(load(expr(glyph('('), num(1), glyph(')'))))).toBe(
      '<math><mrow><mo fence="true">(</mo><mn>1</mn><mo fence="true">)</mo></mrow></math>',
    );
  });

  it('the DOM builder renders the same mrow (inert chunk-1 stub)', () => {
    const rendered = buildMathML(load(expr(num(2), glyph('+'), num(3))), document);
    const mrow = rendered.math.firstElementChild;
    expect(mrow?.tagName).toBe('mrow');
    expect(mrow?.childElementCount).toBe(3);
    expect(mrow?.children[1].textContent).toBe('+');
  });
});


describe('programmatic construction', () => {
  it('ExprNode builds, serializes, and roundtrips through fromJSON', () => {
    const node = new ExprNode([
      new NumberNode(2),
      new GlyphNode('+'),
      new FractionNode(new SymbolNode('x'), new NumberNode(4)),
      new GlyphNode('*'),
      new PowerNode(new NumberNode(3), new NumberNode(2)),
      new NumberNode(50),
      new UnitNode('mm'),
      new FunctionNode('sin', [new ExprNode([new NumberNode(1)])]),
    ]);
    const envelope = toJSON(node);
    expect(envelope).toEqual(
      env(
        expr(
          num(2),
          glyph('+'),
          frac(sym('x'), num(4)),
          glyph('*'),
          pow(num(3), num(2)),
          num(50),
          unit('mm'),
          fn('sin', expr(num(1))),
        ),
      ),
    );
    const reloaded = fromJSON(envelope) as MathNode;
    expect(toJSON(reloaded)).toEqual(envelope);
    // a spliceable (no juxtaposed-unit) expr built the same way is evaluable
    expect(isEvaluable(load(expr(num(2), glyph('+'), frac(sym('x'), num(4)), glyph('*'), pow(num(3), num(2)))))).toBe(true);
  });
});
