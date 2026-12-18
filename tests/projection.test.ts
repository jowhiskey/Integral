// Projection (toMathNode) regression tests, ported from the adversarial
// audit: fold/oracle equivalence, display parity, unit-projection equivalence
// over the whole default vocabulary, and the unary channel. Ported to the
// v2 expr node (2026-12-15 rework): flat rows are expr cells parsed by mathjs
// at projection time; the v1 operand hard rules / n-ary pow chain are dead
// shapes (op/group tags are unknown) and are replaced by the pow-base rule.

import { describe, expect, it } from 'vitest';
import { parse, Unit } from 'mathjs';
import {
  defaultStaticVocabulary,
  fromJSON,
  isEvaluable,
  type NodeJson,
} from '../src/ast/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: '+' | '-' | '*' | 'mod' | '(' | ')' | ','): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });

/** Oracle: the AST fold must match mathjs's own parse of the equivalent expression. */
function expectFoldMatchesOracle(ast: { toMathNode: () => { evaluate: () => unknown } }, equivalentSource: string) {
  const oracle = parse(equivalentSource).evaluate();
  const folded = ast.toMathNode().evaluate();
  expect(folded).toEqual(oracle);
}

describe('pow-base rule at the boundary (replaces the v1 operand hard rules / n-ary pow pins)', () => {
  it('a multi-unit unfenced expr is not a legal pow base (storable shapes refuse at the boundary)', () => {
    // The audit's 3-arg pow chain is a dead v1 shape (the op tag is unknown);
    // the rework's equivalent guard is the pow-base rule: `5+3` as a base
    // reads ambiguously, `(5+3)^2` is explicit.
    const root = { type: 'pow', base: expr(num(5), glyph('+'), num(3)), exp: num(2) };
    expect(() => fromJSON({ v: 2, root })).toThrow(/a pow base must be a single node/);
  });

  it('a paren-wrapped expr base folds with the fence visible in evaluation: (5-3)^2 = 4', () => {
    const ast = fromJSON({ v: 2, root: { type: 'pow', base: expr(glyph('('), num(5), glyph('-'), num(3), glyph(')')), exp: num(2) } })!;
    expectFoldMatchesOracle(ast, '(5 - 3) ^ 2');
  });

  it('deliberate divergence preserved: pow with an expr exponent [3+4] = 2^7 = 128', () => {
    const ast = fromJSON({ v: 2, root: { type: 'pow', base: num(2), exp: expr(num(3), glyph('+'), num(4)) } })!;
    expect(ast.toMathNode().evaluate()).toBe(128);
  });
});

describe('structural precedence survives the fold (parens are glyph cells now)', () => {
  const grouped = {
    v: 2 as const,
    root: expr(glyph('('), num(5), glyph('-'), num(3), glyph(')'), glyph('*'), num(2)),
  };

  it('grouped subtraction under multiply folds with the fence visible in evaluation', () => {
    const ast = fromJSON(grouped)!;
    // 5-3*2 in text is -1; structurally the AST is (5-3)*2 = 4. The fold
    // carries the paren cells, so evaluation agrees with the structure.
    expectFoldMatchesOracle(ast, '(5 - 3) * 2');
  });

  it('an UNFENCED subtract row is fine as a flat operand (precedence comes from mathjs: 5-3*2 = -1)', () => {
    // The v1 "multiply operand must be a single node" hard rule is gone —
    // precedence now comes from mathjs at projection (expr.toMathNode).
    const ast = fromJSON({ v: 2, root: expr(num(5), glyph('-'), num(3), glyph('*'), num(2)) })!;
    expect(ast.toMathNode().evaluate()).toBe(-1);
    expectFoldMatchesOracle(ast, '5 - 3 * 2');
  });

  it('flat precedence comes from mathjs: 2+3*4 = 14 (not 20)', () => {
    const ast = fromJSON({ v: 2, root: expr(num(2), glyph('+'), num(3), glyph('*'), num(4)) })!;
    expectFoldMatchesOracle(ast, '2 + 3 * 4');
  });

  it('the folded tree toString() re-parses to the same value (display parity)', () => {
    const ast = fromJSON(grouped)!;
    const displayed = ast.toMathNode().toString();
    // Pins that the emitted tree still evaluates to the structural value
    // even after a display round-trip — regression guard against string-
    // based re-parse drifting from the fold.
    expect(parse(displayed).evaluate()).toBe(4);
  });

  it('an illegal juxtaposition refuses the projection (seam gate), mathjs natively refuses "5 3" too', () => {
    const ast = fromJSON({ v: 2, root: expr(num(5), num(3)) })!; // storable — the seam refuses evaluation only
    expect(isEvaluable(ast)).toBe(false);
    expect(() => ast.toMathNode()).toThrow(/illegal operand juxtaposition/);
    expect(() => parse('5 3')).toThrow();
  });
});

describe('assign projection: a subscript LHS folds to the same AssignmentNode as the typed name (rule 4)', () => {
  const subLhsAssign = {
    v: 2 as const,
    root: {
      type: 'assign' as const,
      lhs: { type: 'sub' as const, base: 'x', sub: 'max' },
      rhs: expr(num(5), glyph('+'), num(3)),
    },
  };

  it('sub(x, max) = 5 + 3 folds identically to mathjs parsing "x_max = 5 + 3" — one name, one identity', () => {
    const ast = fromJSON(subLhsAssign)!;
    expectFoldMatchesOracle(ast, 'x_max = 5 + 3');
    expect(ast.toMathNode().toString()).toBe(parse('x_max = 5 + 3').toString());
    const scope: Record<string, unknown> = {};
    // @ts-expect-error mathjs Node.evaluate takes a scope
    ast.toMathNode().evaluate(scope);
    expect(scope.x_max).toBe(8);
  });

  it('an expr-wrapped single-cell LHS keeps the same name channel', () => {
    const ast = fromJSON({
      v: 2 as const,
      root: { type: 'assign' as const, lhs: expr(sym('x')), rhs: expr(num(5), glyph('+'), num(3)) },
    })!;
    expect(isEvaluable(ast)).toBe(true);
    expectFoldMatchesOracle(ast, 'x = 5 + 3');
  });

  it('declined LHS shapes still refuse the projection (num lhs, empty-part sub lhs)', () => {
    const numLhs = { v: 2 as const, root: { type: 'assign' as const, lhs: { type: 'num' as const, value: 5 }, rhs: { type: 'num' as const, value: 3 } } };
    expect(() => fromJSON(numLhs)!.toMathNode()).toThrow(/declined/);
    const emptySub = { v: 2 as const, root: { type: 'assign' as const, lhs: { type: 'sub' as const, base: 'x', sub: '' }, rhs: { type: 'num' as const, value: 3 } } };
    expect(() => fromJSON(emptySub)!.toMathNode()).toThrow(/declined/);
  });
});

describe('subscript projection stays inside the symbol channel', () => {
  it('a hostile base label is rejected at the boundary, not smuggled into display', () => {
    // sub('a+b', 'c') projected to SymbolNode('a+b_c'), whose display
    // re-parses as addition — render/eval divergence through an unvalidated
    // name channel.
    expect(() => fromJSON({ v: 2, root: { type: 'sub', base: 'a+b', sub: 'c' } })).toThrow();
  });

  it('a legal subscript display re-parses to the same symbol and value', () => {
    const ast = fromJSON({ v: 2, root: { type: 'sub', base: 'a', sub: 'c' } })!;
    const folded = ast.toMathNode();
    const displayed = folded.toString();
    const scope = { a_c: 7, a: 1, c: 1 };
    expect(parse(displayed).evaluate(scope)).toEqual(folded.evaluate(scope));
    expect(parse(displayed).evaluate(scope)).toBe(7);
  });
});

describe('UnitNode projection matches the mathjs parse for every default unit', () => {
  it('every unit string fromJSON accepts folds identically to parsing "5 <unit>"', () => {
    // The frozen projection's own equivalence claim, swept over the whole
    // default vocabulary — no skip list: parser-shadowed entries (chain,
    // min, sec) are no longer in the list at all.
    for (const unit of defaultStaticVocabulary.units) {
      const ast = fromJSON({ v: 2, root: { type: 'expr', cells: [num(5), { type: 'unit', unit }] } })!;
      const folded = ast.toMathNode().evaluate();
      const oracle = parse(`5 ${unit}`).evaluate();
      if (oracle instanceof Unit) {
        expect(folded, `unit "${unit}" fold matches mathjs parse`).toBeInstanceOf(Unit);
        expect(String(folded), `unit "${unit}"`).toBe(String(oracle));
      } else {
        expect(folded, `unit "${unit}" fold matches mathjs parse`).toEqual(oracle);
      }
    }
  });

  it('every accepted unit is evaluable (no validation/evaluation disagreement)', () => {
    for (const unit of ['mm', 'km', 'degC', 'us']) {
      const ast = fromJSON({ v: 2, root: { type: 'expr', cells: [num(5), { type: 'unit', unit }] } })!;
      expect(isEvaluable(ast), unit).toBe(true);
      expect(ast.toMathNode().evaluate()).toBeInstanceOf(Unit);
    }
  });
});

describe('powered units: one unit in mathjs, one structure in the tree', () => {
  const unitLabel = (unit: string): NodeJson => ({ type: 'unit', unit });
  const quantity = (unit: string, exp?: NodeJson | null): NodeJson =>
    exp === undefined ? expr(num(50), unitLabel(unit)) : expr(num(50), { type: 'pow', base: expr(unitLabel(unit)), exp });

  it('a literal exponent folds to ONE unit value (mm^2, not a display of mm ^ 2)', () => {
    const ast = fromJSON({ v: 2, root: quantity('mm', num(2)) })!;
    const folded = ast.toMathNode().evaluate({}) as Unit;
    expect(folded.isUnit).toBe(true);
    // The fold's own claim: equal to the power mathjs would compute itself.
    expect(folded.equals(parse('50 mm^2').evaluate({}))).toBe(true);
    // …and the display carries no spaced power operator (the value, not a tree).
    expect(String(folded)).toBe('50 mm^2');
  });

  it('a variable exponent stays a power OVER the unit value (a driven unit exponent)', () => {
    const ast = fromJSON({ v: 2, root: quantity('mm', sym('x')) })!;
    // @ts-expect-error mathjs Node.evaluate takes a scope
    const value = ast.toMathNode().evaluate({ x: 2 }) as Unit;
    expect(value.isUnit).toBe(true);
    expect(value.equals(parse('50 mm^2').evaluate({}))).toBe(true);
  });

  it('only surface and volume fold: 2 and 3 are one unit value, any other exponent stays a power', () => {
    // The fold is not "any literal exponent" — mm^4 is not a unit anyone
    // writes. A fold projects as ONE constant node; anything else as a pow.
    const powered = (exponent: number): NodeJson => ({
      type: 'pow',
      base: expr({ type: 'unit', unit: 'mm' }),
      exp: num(exponent),
    });
    for (const [exponent, folds] of [[2, true], [3, true], [4, false], [1, false], [-2, false]] as const) {
      expect(fromJSON({ v: 2, root: powered(exponent) })!.toMathNode().type).toBe(
        folds ? 'ConstantNode' : 'OperatorNode',
      );
    }
    // Same value either way for the exponents that do name a unit.
    const cube = fromJSON({ v: 2, root: powered(3) })!.toMathNode().evaluate({}) as Unit;
    expect(String(cube)).toBe('mm^3');
    // …and mm^4 keeps its unit: the power runs over the unit VALUE.
    const fourth = fromJSON({ v: 2, root: powered(4) })!.toMathNode().evaluate({}) as Unit;
    expect(fourth.isUnit).toBe(true);
    expect(String(fourth)).toBe('mm^4');
  });

  it('the fold reads the exponent TEXT, not its value: a typed 02 / 2.0 / 2. is not the glyph ²', () => {
    // A typed literal keeps its own text (`lit`) and the caret addresses that
    // text, so the exponent is read the lit-aware way. `02` is the number two
    // and still not the surface convention — a unit power folds on what was
    // WRITTEN (2, 3), never on what it happens to equal.
    const powered = (exp: NodeJson): NodeJson => ({
      type: 'pow',
      base: expr({ type: 'unit', unit: 'mm' }),
      exp,
    });
    const typed: NodeJson[] = [
      { type: 'num', value: 2, lit: '02' },
      { type: 'num', value: 2, lit: '2.0' },
      { type: 'num', value: 2, dot: true },
    ];
    for (const exp of typed) {
      expect(fromJSON({ v: 2, root: powered(exp) })!.toMathNode().type).toBe('OperatorNode');
    }
    // …and the bare 2 keeps folding: the rule narrows the fold, it does not drop it.
    expect(fromJSON({ v: 2, root: powered(num(2)) })!.toMathNode().type).toBe('ConstantNode');
  });

  it('a unit label projects to a unit VALUE — a scope variable of the same name cannot shadow it', () => {
    // The bug the value carrier closes: mathjs resolves an unresolved symbol
    // through the unit tables, so `2 mm` with `mm = 50` in scope read 100.
    const ast = fromJSON({ v: 2, root: quantity('mm') })!;
    // @ts-expect-error mathjs Node.evaluate takes a scope
    const value = ast.toMathNode().evaluate({ mm: 50 }) as Unit;
    expect(value.isUnit).toBe(true);
    expect(value.equals(parse('50 mm').evaluate({}))).toBe(true);
  });
});

describe('unary channel (flat glyph, parsed natively by mathjs)', () => {
  it('unary minus folds to a mathjs tree whose display matches its evaluation', () => {
    const ast = fromJSON({ v: 2, root: expr(glyph('-'), num(5)) })!;
    const folded = ast.toMathNode();
    expect(folded.toString()).toBe('-5');
  });

  it('double unary minus chains through a paren span deterministically: -(-5) = 5', () => {
    const ast = fromJSON({
      v: 2,
      root: expr(glyph('-'), glyph('('), glyph('-'), num(5), glyph(')')),
    })!;
    expect(ast.toMathNode().evaluate()).toBe(5);
  });

  it('typed flat unary parses natively: a+-b = -1', () => {
    const ast = fromJSON({ v: 2, root: expr(sym('a'), glyph('+'), glyph('-'), sym('b')) })!;
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(ast.toMathNode().evaluate({ a: 3, b: 4 })).toBe(-1);
  });
});
