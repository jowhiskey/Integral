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
} from '../src/ast/index.js';

describe('node classes', () => {
  it('construct every node type with its spec fields', () => {
    const nodes: [MathNode, Record<string, unknown>][] = [
      [new NumberNode(3.5), { type: 'num', value: 3.5 }],
      [new SymbolNode('x'), { type: 'sym', name: 'x' }],
      [new GlyphNode('+'), { type: 'glyph', glyph: '+' }],
      [new ExprNode([new SymbolNode('a'), new GlyphNode('+'), new SymbolNode('b')]), { type: 'expr' }],
      [new FunctionNode('sqrt', [new NumberNode(16)]), { type: 'fn', name: 'sqrt' }],
      [new FractionNode(new NumberNode(1), new NumberNode(2)), { type: 'frac' }],
      [new PowerNode(new NumberNode(2), new NumberNode(3)), { type: 'pow' }],
      [new RootNode(new NumberNode(16)), { type: 'root', index: null }],
      [new RootNode(new NumberNode(16), new NumberNode(3)), { type: 'root' }],
      [new SubscriptNode('x', 'max'), { type: 'sub', base: 'x', sub: 'max' }],
      [new UnitNode(new NumberNode(50), 'mm'), { type: 'unit', unit: 'mm' }],
      [new AssignNode(new SymbolNode('x'), new NumberNode(5)), { type: 'assign' }],
    ];
    for (const [node, expected] of nodes) {
      for (const [key, value] of Object.entries(expected)) {
        expect(node[key as keyof MathNode]).toEqual(value);
      }
    }
  });

  it('holds null in empty slots for incomplete trees', () => {
    expect(new FunctionNode('add', [new NumberNode(5), null]).args[1]).toBeNull();
    expect(new FractionNode(null, null).num).toBeNull();
    expect(new PowerNode(new NumberNode(2), null).exp).toBeNull();
    expect(new RootNode(null).radicand).toBeNull();
    expect(new UnitNode(null, 'mm').value).toBeNull();
    expect(new AssignNode(null, null).lhs).toBeNull();
  });

  it('expr cells are never null and never a nested expr/assign (fromJSON boundary rule)', () => {
    // The class is shape-only — the cell restrictions are enforced by fromJSON
    // (pinned in validation.test.ts); here the class just holds the cells array.
    const expr = new ExprNode([new NumberNode(5), new GlyphNode('+')]);
    expect(expr.cells).toHaveLength(2);
    expect(expr.cells[0]).toBeInstanceOf(NumberNode);
    expect(expr.cells[1]).toBeInstanceOf(GlyphNode);
  });
});
