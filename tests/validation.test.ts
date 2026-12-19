// fromJSON boundary validation: typed rejections for non-finite numbers,
// -0 normalization, the v2 flat-layer rules (glyph/cell/sym restrictions, the
// pow-base rule), subscript label integrity, the custom-vocabulary format
// gate, and the structural budgets (depth, node count). Ported from the
// adversarial audit red tests, adapted to the decided semantics where the
// audit asserted a different outcome. The v1 op-arity / n-ary-pow blocks
// are dead at the v2 cutover (op/group/fence tags are unknown) and are
// replaced by their v2 equivalents.

import { describe, expect, it } from 'vitest';
import {
  AST_LIMITS,
  ExprNode,
  SubscriptNode,
  UnitNode,
  ValidationError,
  ValidationLimitError,
  fromJSON,
  isEvaluable,
  toJSON,
  type NodeJson,
  type StaticVocabulary,
} from '../src/ast/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: '+' | '-' | '*' | 'mod' | '(' | ')' | ','): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });

const unitEnvelope = (unit: string) => ({
  v: 2 as const,
  // A quantity is the row: the number cell, then the unit label cell.
  root: { type: 'expr', cells: [num(5), { type: 'unit', unit }] },
});

describe('fromJSON rejects non-finite numbers (persistence-cycle contract)', () => {
  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
  ])('rejects %s in the num channel with a typed validation error', (_label, value) => {
    // JSON.stringify collapses non-finite numbers to null, so an envelope
    // carrying one could never survive a persistence cycle — the boundary
    // rejects instead of emitting an unloadable tree.
    expect(() => fromJSON({ v: 2, root: { type: 'num', value } })).toThrow(ValidationError);
    expect(() => fromJSON({ v: 2, root: { type: 'num', value } })).toThrow(/finite number/);
  });

  it('rejects a non-finite number nested deep in the tree', () => {
    const bad = {
      v: 2,
      root: {
        type: 'expr',
        cells: [{ type: 'num', value: 1 }, { type: 'frac', num: { type: 'num', value: Number.POSITIVE_INFINITY }, den: { type: 'num', value: 3 } }],
      },
    };
    expect(() => fromJSON(bad)).toThrow(ValidationError);
  });

  it('normalizes -0 to 0 (JSON cannot carry the sign)', () => {
    // Decision within the decided boundary: normalize, not reject. -0 is
    // numerically 0, and the sign is unrepresentable in the JSON contract —
    // rejecting would destroy a valid formula to protect information no
    // persistence cycle can carry anyway.
    const ast = fromJSON({ v: 2, root: { type: 'num', value: -0 } })!;
    expect(Object.is((ast as { value: number }).value, -0)).toBe(false);
    expect((ast as { value: number }).value).toBe(0);
    // And the normalization is a fixed point of the persistence cycle.
    const restored = fromJSON(JSON.parse(JSON.stringify(toJSON(ast))))!;
    expect((restored as { value: number }).value).toBe(0);
  });
});

describe('the v1 op/group/fence tags are unknown at the v2 boundary (cutover, no v1 reader)', () => {
  it.each([
    ['binary add op', { type: 'op', op: 'add', args: [num(5), num(3)] }],
    ['unaryMinus op', { type: 'op', op: 'unaryMinus', args: [num(5)] }],
    ['unaryMinus with two args (the old arity pin — dead shape)', { type: 'op', op: 'unaryMinus', args: [num(5), num(3)] }],
    ['n-ary pow op (the old ambiguity pin — dead shape)', { type: 'op', op: 'pow', args: [num(2), num(3), num(4)] }],
    ['implicit multiply row', { type: 'op', op: 'multiply', args: [num(5), sym('x')], implicit: true }],
    ['group, parens always', { type: 'group', parens: 'always', child: num(1) }],
    ['group, parens auto', { type: 'group', parens: 'auto', child: num(1) }],
    ['group, close false', { type: 'group', parens: 'always', child: num(1), close: false }],
    ['fence close token', { type: 'fence', side: 'close' }],
    ['fence with open path', { type: 'fence', side: 'close', open: ['num'] }],
  ])('rejects the %s as an unknown type tag', (_label, root) => {
    expect(() => fromJSON({ v: 2, root })).toThrow(ValidationError);
    expect(() => fromJSON({ v: 2, root })).toThrow(/unknown type tag/);
  });
});

describe('fromJSON flat-layer rules (2026-12-15 expr-node rework)', () => {
  it.each([
    ['glyph at the root', { v: 2, root: glyph('+') }, /glyph cell is legal only inside expr cells/],
    ['glyph in a structure slot', { v: 2, root: { type: 'frac', num: glyph('+'), den: num(1) } }, /glyph cell is legal only inside expr cells/],
    ['null expr cell', { v: 2, root: expr(num(1), null as unknown as NodeJson) }, /must not be null/],
    ['nested expr as a direct cell', { v: 2, root: expr(num(1), expr(num(2))) }, /'expr' node is not legal as an expr cell/],
    ['assign as a direct cell', { v: 2, root: expr({ type: 'assign', lhs: sym('x'), rhs: num(1) }) }, /'assign' node is not legal as an expr cell/],
    ['unknown glyph', { v: 2, root: expr({ type: 'glyph', glyph: '/' }) }, /not a flat glyph/],
    ['expr sym name with operator syntax', { v: 2, root: expr(sym('a+b')) }, /not a legal symbol name/],
    ['expr sym name with the reserved _i<n> placeholder prefix', { v: 2, root: expr(sym('_i0')) }, /not a legal symbol name/],
    ['expr cells not an array', { v: 2, root: { type: 'expr', cells: 5 } }, /must be an array of cells/],
  ])('rejects %s', (_label, bad, pattern) => {
    expect(() => fromJSON(bad)).toThrow(ValidationError);
    expect(() => fromJSON(bad)).toThrow(pattern);
  });

  it('names the identifier pattern in EVERY slot, not only in expr cells (owner ruling 2026-12-19)', () => {
    // The pattern used to bind inside exprs only, so a hand-authored document
    // could carry a digit-leading name that the reducer then refused to extend.
    for (const bad of [sym('a+b'), sym('5a'), sym('a b'), sym('_i1')]) {
      expect(() => fromJSON({ v: 2, root: bad })).toThrow(ValidationError);
      expect(() => fromJSON({ v: 2, root: { type: 'frac', num: bad, den: num(1) } })).toThrow(ValidationError);
      expect(() => fromJSON({ v: 2, root: { type: 'pow', base: bad, exp: num(2) } })).toThrow(ValidationError);
    }
    expect(fromJSON({ v: 2, root: sym('a5') })).not.toBeNull();
    expect(fromJSON({ v: 2, root: sym('') })).not.toBeNull(); // the incomplete state stays legal
  });

  it('keeps a dangling glyph legal (incomplete tree: expr [5, +])', () => {
    const ast = fromJSON({ v: 2, root: expr(num(5), glyph('+')) })!;
    expect(isEvaluable(ast)).toBe(false);
    expect(() => ast.toMathNode()).toThrow(/does not parse/);
  });
});

describe('fromJSON pow-base rule (ruling 8: replaces the v1 operand hard rules)', () => {
  it('rejects a multi-unit unfenced expr as a pow base', () => {
    // The v1 "multiply operand must be a single node" cheat guard re-expressed
    // on expr cells: 5+3 as a base reads ambiguously — (5+3)^2 is explicit.
    const root = { type: 'pow', base: expr(num(5), glyph('+'), num(3)), exp: num(2) };
    expect(() => fromJSON({ v: 2, root })).toThrow(ValidationError);
    expect(() => fromJSON({ v: 2, root })).toThrow(/a pow base must be a single node/);
  });

  it('accepts a unit label as a pow base (a unit IS one operand unit)', () => {
    // No valued-unit exception is needed any more: a unit carries no value, so
    // `50 mm` + `^` reads 50·mm² by construction and the base is one operand.
    const ast = fromJSON({ v: 2, root: { type: 'pow', base: { type: 'unit', unit: 'mm' }, exp: num(2) } });
    expect(ast).not.toBeNull();
  });

  it('accepts a fully paren-wrapped multi-cell expr base and a single-cell expr base', () => {
    const parenBase = fromJSON({ v: 2, root: { type: 'pow', base: expr(glyph('('), num(5), glyph('+'), num(3), glyph(')')), exp: num(2) } })!;
    expect(parenBase.toMathNode().evaluate()).toBe(64); // (5+3)^2
    const singleCell = fromJSON({ v: 2, root: { type: 'pow', base: expr(sym('x')), exp: num(2) } })!;
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(singleCell.toMathNode().evaluate({ x: 3 })).toBe(9);
  });

  it('keeps an incomplete pow (one filled slot + one empty slot) legal', () => {
    const ast = fromJSON({ v: 2, root: { type: 'pow', base: num(2), exp: null } })!;
    expect(isEvaluable(ast)).toBe(false);
  });
});

describe('subscript name identity cannot be forged (label channel integrity)', () => {
  it('rejects _ in the base label', () => {
    // sub(x_y, z) and sub(x, y_z) both projected to x_y_z — name forgery.
    expect(() => fromJSON({ v: 2, root: { type: 'sub', base: 'x_y', sub: 'z' } })).toThrow(ValidationError);
  });

  it('rejects _ in the sub label', () => {
    expect(() => fromJSON({ v: 2, root: { type: 'sub', base: 'x', sub: 'y_z' } })).toThrow(ValidationError);
  });

  it.each([
    ['operator syntax in the base', 'a+b', 'c'],
    ['parenthesis syntax in the base', 'a) or (b', 'c'],
    ['whitespace in the base', 'a b', 'c'],
    ['digit-leading base (would tokenize as a product)', '2x', 'c'],
  ])('rejects %s', (_label, base, sub) => {
    // Unvalidated labels projected to SymbolNode names whose display form
    // re-parses to a different tree than the fold evaluates.
    expect(() => fromJSON({ v: 2, root: { type: 'sub', base, sub } })).toThrow(ValidationError);
  });

  it.each([
    ['plain labels', 'x', 'max'],
    ['digits in the sub label', 'x', '2'],
    ['unicode labels', 'σ', 'max'],
    ['digits after a letter in the base', 'x2', 'max'],
  ])('accepts %s', (_label, base, sub) => {
    const ast = fromJSON({ v: 2, root: { type: 'sub', base, sub } }) as SubscriptNode;
    expect(ast.toMathNode()).toBeDefined();
  });

  it('the label projection is injective: distinct legal pairs, distinct names', () => {
    const pairs: [string, string][] = [
      ['x', 'max'], ['x', 'min'], ['xmax', 'a'], ['y', 'max'], ['a', 'b1'], ['a1', 'b'], ['σ', '2'],
    ];
    const names = pairs.map(([base, sub]) => (new SubscriptNode(base, sub) as SubscriptNode).toMathNode());
    expect(new Set(names.map((n) => (n as { name: string }).name)).size).toBe(pairs.length);
    // The single separator splits back to the original pair — no two stored
    // trees can share one projected name.
    for (const [base, sub] of pairs) {
      const name = (new SubscriptNode(base, sub).toMathNode() as { name: string }).name;
      const [b, s] = name.split('_');
      expect([b, s]).toEqual([base, sub]);
    }
  });

  it('keeps empty labels legal (incomplete tree)', () => {
    const ast = fromJSON({ v: 2, root: { type: 'sub', base: '', sub: '' } }) as SubscriptNode;
    expect(isEvaluable(ast)).toBe(false);
  });
});

describe('custom-vocabulary contract (format gate, no silent default fallback)', () => {
  it('rejects a vocabulary listing a compound unit string', () => {
    // 'm/s' cannot survive the frozen SymbolNode projection; listing it as
    // host data used to make it a first-class unit whose fold throws.
    const hostVocab: StaticVocabulary = { constants: [], units: ['m/s'], functions: [] };
    expect(() => fromJSON(unitEnvelope('m/s'), hostVocab)).toThrow(ValidationError);
  });

  it('rejects a vocabulary listing a parser-shadowed name as a unit', () => {
    // The expression parser resolves 'min' as the function first; a UnitNode
    // carrying it would pass validation and throw at evaluation.
    const hostVocab: StaticVocabulary = { constants: [], units: ['mm', 'min'], functions: [] };
    expect(() => fromJSON(unitEnvelope('mm'), hostVocab)).toThrow(/function or constant/);
  });

  it('accepts an identifier-shaped unknown string on host authority', () => {
    // Undecidable at this layer: 'banana' is indistinguishable from a unit
    // the host defined in its own mathjs instance (createUnit). Well-formed
    // unknown strings are the host's declaration; evaluation agreement is
    // the host's createUnit responsibility.
    const loose: StaticVocabulary = { constants: [], units: ['banana'], functions: [] };
    const ast = fromJSON(unitEnvelope('banana'), loose) as ExprNode;
    expect(ast.cells[1]).toBeInstanceOf(UnitNode);
    // Storable on the host's word, but not projectable until the host has
    // actually registered the name (defineUnits / createUnit on Integral's
    // mathjs instance): a unit projects to a unit VALUE, so mathjs itself
    // has to know it. The gate is structural — this is a projection refusal,
    // not a validation error.
    expect(isEvaluable(ast)).toBe(false);
  });

  it('a provided vocabulary with units omitted means no units (no default fallback)', () => {
    const noUnits = { constants: [], functions: [] } as StaticVocabulary;
    expect(() => fromJSON(unitEnvelope('mm'), noUnits)).toThrow(/not a unit in the vocabulary/);
  });

  it('a custom unit list fully replaces the default gate', () => {
    const custom: StaticVocabulary = { constants: [], units: ['widgets'], functions: [] };
    const quantity = fromJSON(unitEnvelope('widgets'), custom) as ExprNode;
    expect(quantity.cells[1]).toBeInstanceOf(UnitNode);
    expect(() => fromJSON(unitEnvelope('mm'), custom)).toThrow(/not a unit in the vocabulary/);
  });

  it('rejects a vocabulary entry that is not a string at all', () => {
    const sloppy = { constants: [], units: [42], functions: [] } as unknown as StaticVocabulary;
    expect(() => fromJSON(unitEnvelope('mm'), sloppy)).toThrow(ValidationError);
  });
});

describe('fromJSON structural budgets (typed limit errors, never stack-overflow crashes)', () => {
  // One node per level: a radicand chain of square roots (depth n+1, n+1 nodes,
  // evaluates to 1 — the v1 group nesting has no v2 equivalent tag).
  const deepRoots = (n: number) => {
    let root: Record<string, unknown> = { type: 'num', value: 1 };
    for (let i = 0; i < n; i += 1) root = { type: 'root', radicand: root };
    return { v: 2 as const, root };
  };

  it('exports the budgets and the typed limit error class', () => {
    expect(AST_LIMITS.maxDepth).toBeGreaterThan(0);
    expect(AST_LIMITS.maxNodes).toBeGreaterThan(0);
    const err = new ValidationLimitError('maxDepth', AST_LIMITS.maxDepth, 'test');
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.kind).toBe('maxDepth');
  });

  it('rejects a 10,000-deep envelope with a typed depth error, not a RangeError', () => {
    // A ~50 KB deep envelope used to kill fromJSON with an uncontrolled
    // RangeError (stack overflow) — a crash, not a validation error.
    let error: unknown;
    try {
      fromJSON(deepRoots(10_000));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ValidationLimitError);
    expect(error).not.toBeInstanceOf(RangeError);
    expect((error as ValidationLimitError).kind).toBe('maxDepth');
    expect((error as ValidationLimitError).limit).toBe(AST_LIMITS.maxDepth);
  });

  it('rejects a 1,000,000-deep envelope the same way (iterative pre-pass)', () => {
    expect(() => fromJSON(deepRoots(1_000_000))).toThrow(ValidationLimitError);
  });

  it('accepts an envelope at exactly the depth budget and evaluates it', () => {
    const ast = fromJSON(deepRoots(AST_LIMITS.maxDepth - 1))!;
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate()).toBe(1);
  });

  it('rejects one level past the depth budget', () => {
    expect(() => fromJSON(deepRoots(AST_LIMITS.maxDepth))).toThrow(ValidationLimitError);
  });

  it('rejects a 300,000-cell expr row with a typed node-count error', () => {
    // The wide chain used to be accepted and fold into a binary chain whose
    // evaluation died with a mathjs-internal RangeError — the layer emitted
    // a tree its own evaluation engine cannot evaluate.
    const cells = Array.from({ length: 300_000 }, () => ({ type: 'num', value: 1 }) as const);
    let error: unknown;
    try {
      fromJSON({ v: 2, root: { type: 'expr', cells } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ValidationLimitError);
    expect(error).not.toBeInstanceOf(RangeError);
    expect((error as ValidationLimitError).kind).toBe('maxNodes');
  });

  it('accepts an envelope at exactly the node budget and evaluates the fold', () => {
    // 250 ones joined by 249 '+' glyph cells: 499 cells + the expr node itself
    // = exactly maxNodes. The budget keeps the flat row inside what mathjs
    // evaluate can walk (measured crash point of the evaluation engine: 1500–2000).
    const cells: NodeJson[] = [];
    for (let i = 0; i < 250; i += 1) {
      if (i > 0) cells.push(glyph('+'));
      cells.push(num(1));
    }
    const ast = fromJSON({ v: 2, root: { type: 'expr', cells } })!;
    expect(isEvaluable(ast)).toBe(true);
    expect(ast.toMathNode().evaluate()).toBe(250);
  });

  it('rejects one node past the node-count budget', () => {
    const cells = Array.from({ length: AST_LIMITS.maxNodes + 1 }, () => ({ type: 'num', value: 1 }) as const);
    expect(() => fromJSON({ v: 2, root: { type: 'expr', cells } })).toThrow(ValidationLimitError);
  });
});
