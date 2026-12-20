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
  isEvaluable,
} from '../src/ast/index.js';

describe('isEvaluable — all slots filled, no dangling glyphs, no illegal seams', () => {
  it('accepts complete trees of every node type', () => {
    const evaluable: [string, MathNode][] = [
      ['num', new NumberNode(5)],
      ['sym', new SymbolNode('x')],
      ['expr binary', new ExprNode([new NumberNode(1), new GlyphNode('+'), new NumberNode(2)])],
      ['expr n-ary', new ExprNode([new SymbolNode('a'), new GlyphNode('+'), new SymbolNode('b'), new GlyphNode('+'), new SymbolNode('c')])],
      ['expr unary', new ExprNode([new GlyphNode('-'), new NumberNode(5)])],
      ['expr with a structure cell', new ExprNode([new NumberNode(2), new GlyphNode('+'), new FractionNode(new NumberNode(1), new NumberNode(2))])],
      ['expr paren span', new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')])],
      ['fn', new FunctionNode('sqrt', [new NumberNode(16)])],
      ['frac', new FractionNode(new NumberNode(1), new NumberNode(2))],
      ['pow', new PowerNode(new NumberNode(2), new NumberNode(3))],
      ['pow with an expr exponent', new PowerNode(new NumberNode(2), new ExprNode([new NumberNode(3), new GlyphNode('+'), new NumberNode(4)]))],
      ['root square', new RootNode(new NumberNode(16))],
      ['root nth', new RootNode(new NumberNode(16), new NumberNode(3))],
      ['sub', new SubscriptNode('x', 'max')],
      ['unit label beside its number (a quantity row)', new ExprNode([new NumberNode(50), new UnitNode('mm')])],
      [
        'composite (5+3)*2',
        new ExprNode([
          new GlyphNode('('),
          new NumberNode(5),
          new GlyphNode('+'),
          new NumberNode(3),
          new GlyphNode(')'),
          new GlyphNode('*'),
          new NumberNode(2),
        ]),
      ],
      [
        'composite 2 * 50 mm (the unit label beside its number)',
        new ExprNode([new NumberNode(2), new GlyphNode('*'), new NumberNode(50), new UnitNode('mm')]),
      ],
      // A powered unit is one operand: the row carries the value, and the
      // exponent may be a literal or a variable (a driven unit exponent).
      [
        '50 mm^2',
        new ExprNode([
          new NumberNode(50),
          new PowerNode(new ExprNode([new UnitNode('mm')]), new NumberNode(2)),
        ]),
      ],
      [
        '50 mm^x',
        new ExprNode([
          new NumberNode(50),
          new PowerNode(new ExprNode([new UnitNode('mm')]), new SymbolNode('x')),
        ]),
      ],
      ['assign, bare sym lhs', new AssignNode(new SymbolNode('x'), new NumberNode(5))],
      ['assign, sub lhs (OA-sub-lhs)', new AssignNode(new SubscriptNode('x', 'max'), new NumberNode(5))],
      ['assign, expr-wrapped single-cell lhs', new AssignNode(new ExprNode([new SymbolNode('x')]), new ExprNode([new NumberNode(5), new GlyphNode('+'), new NumberNode(3)]))],
    ];
    for (const [label, ast] of evaluable) {
      expect(isEvaluable(ast), label).toBe(true);
    }
  });

  it('rejects null and incomplete trees', () => {
    const notEvaluable: [string, MathNode | null][] = [
      ['null', null],
      ['empty sym name', new SymbolNode('')],
      ['glyph alone (never a value by itself)', new GlyphNode('+')],
      ['empty expr (no cells)', new ExprNode([])],
      ['dangling glyph 5+', new ExprNode([new NumberNode(5), new GlyphNode('+')])],
      ['dangling close paren (parses no)', new ExprNode([new NumberNode(2), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')])],
      ['illegal seam [5, 3]', new ExprNode([new NumberNode(5), new NumberNode(3)])],
      ['illegal seam [a, 5] (a name never takes a number)', new ExprNode([new SymbolNode('a'), new NumberNode(5)])],
      ['illegal seam [a, b+1] (a name before a paren span is a call or a product)', new ExprNode([new SymbolNode('a'), new GlyphNode('('), new SymbolNode('b'), new GlyphNode('+'), new NumberNode(1), new GlyphNode(')')])],
      ['empty fn name', new FunctionNode('', [])],
      ['fn with empty slot', new FunctionNode('sqrt', [null])],
      ['fn with close: false', new FunctionNode('sqrt', [new NumberNode(16)], false)],
      ['frac with empty den', new FractionNode(new NumberNode(1), null)],
      ['pow with empty exp', new PowerNode(new NumberNode(2), null)],
      ['root with empty radicand', new RootNode(null)],
      ['root with incomplete index', new RootNode(new NumberNode(16), new SymbolNode(''))],
      ['mroot with an empty index slot', new RootNode(new NumberNode(16), null, true)],
      ['empty sub label', new SubscriptNode('x', '')],
      ['empty unit name', new UnitNode('')],
      // The valueless rule is a rule about the ROW: a unit label alone is no
      // value, and neither is a power over one.
      ['unit label alone', new UnitNode('mm')],
      ['unit power alone', new PowerNode(new ExprNode([new UnitNode('mm')]), new NumberNode(2))],
      ['unit power alone with a variable exponent', new PowerNode(new ExprNode([new UnitNode('mm')]), new SymbolNode('x'))],
      ['nested incomplete', new ExprNode([new NumberNode(1), new GlyphNode('+'), new FractionNode(null, null)])],
      ['assign, number lhs', new AssignNode(new NumberNode(5), new NumberNode(3))],
      ['assign, empty-name sym lhs', new AssignNode(new SymbolNode(''), new NumberNode(3))],
      ['assign, empty-part sub lhs', new AssignNode(new SubscriptNode('x', ''), new NumberNode(3))],
      ['assign, hostile-label sub lhs', new AssignNode(new SubscriptNode('a+b', 'c'), new NumberNode(3))],
      ['assign, multi-cell expr lhs (no name channel)', new AssignNode(new ExprNode([new SymbolNode('x'), new GlyphNode('+'), new SymbolNode('y')]), new NumberNode(3))],
      ['assign, incomplete rhs', new AssignNode(new SymbolNode('x'), null)],
      ['assign nested in a slot (root-only)', new ExprNode([new AssignNode(new SubscriptNode('x', 'max'), new NumberNode(1)), new GlyphNode('+'), new NumberNode(2)])],
    ];
    for (const [label, ast] of notEvaluable) {
      expect(isEvaluable(ast), label).toBe(false);
    }
  });

  it('a legal juxtaposition (num before sym, structure before sym) is NOT a seam and stays evaluable', () => {
    expect(isEvaluable(new ExprNode([new NumberNode(5), new SymbolNode('x')]))).toBe(true); // 5x — legal pair, no marker
    expect(isEvaluable(new ExprNode([new FractionNode(new NumberNode(1), new NumberNode(2)), new SymbolNode('x')]))).toBe(true);
  });
});

describe('isEvaluable scope is structural (documented boundary)', () => {
  it.each([
    ['sqrt with zero args', 'sqrt', []],
    ['max with zero args', 'max', []],
  ])('%s is NOT evaluable: a call with no argument is incomplete', (_label, name, args) => {
    // Pinned deliberately (owner ruling 2026-12-17, reversing the earlier
    // reading): the gate stays structural — function EXISTENCE is the
    // evaluating scope's business — but a call with an EMPTY args row is
    // structurally incomplete the way an unclosed one is. The editor must not
    // promise a value for `sin()` that the evaluator answers with `Too few
    // arguments`. See the scope documentation in evaluable.ts.
    const ast = new FunctionNode(name, args);
    expect(isEvaluable(ast)).toBe(false);
    expect(() => ast.toMathNode().evaluate()).toThrow();
  });

  it.each([
    ['an undefined function name', 'definitelyNotAFunction'],
    ['a unit string used as a function name', 'mm'],
  ])('fn with %s passes the structural gate but throws at evaluation', (_label, name) => {
    const ast = new FunctionNode(name, [new NumberNode(1)]);
    expect(isEvaluable(ast)).toBe(true);
    expect(() => ast.toMathNode().evaluate()).toThrow();
  });
});
