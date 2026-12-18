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
  isEmptyEnvelope,
  isEvaluable,
  toJSON,
  type NodeJson,
  type StaticVocabulary,
} from '../src/ast/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: '+' | '-' | '*' | 'mod' | '(' | ')' | ','): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });

describe('roundtrip: fromJSON(toJSON(ast))', () => {
  const fixtures: [string, MathNode][] = [
    ['num', new NumberNode(3.14)],
    ['sym', new SymbolNode('x')],
    ['expr n-ary add', new ExprNode([new SymbolNode('a'), new GlyphNode('+'), new SymbolNode('b'), new GlyphNode('+'), new SymbolNode('c')])],
    ['expr unary minus', new ExprNode([new GlyphNode('-'), new NumberNode(5)])],
    ['fn', new FunctionNode('sqrt', [new NumberNode(16)])],
    ['paren-wrapped row', new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(3), new GlyphNode(')')])],
    ['frac', new FractionNode(new ExprNode([new GlyphNode('('), new NumberNode(5), new GlyphNode('+'), new NumberNode(4), new GlyphNode(')')]), new NumberNode(3))],
    ['pow', new PowerNode(new NumberNode(2), new FractionNode(new NumberNode(1), new NumberNode(2)))],
    ['root square', new RootNode(new NumberNode(16))],
    ['root nth', new RootNode(new NumberNode(16), new NumberNode(3))],
    ['sub', new SubscriptNode('x', 'max')],
    ['unit', new UnitNode('mm')],
    ['assign', new AssignNode(new SymbolNode('x'), new ExprNode([new NumberNode(5), new GlyphNode('+'), new NumberNode(3)]))],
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
    ['incomplete: dangling glyph 5+', new ExprNode([new NumberNode(5), new GlyphNode('+')])],
    ['incomplete: empty fraction', new FractionNode(new NumberNode(1), null)],
    ['incomplete: empty paren row', new ExprNode([new GlyphNode('('), new GlyphNode(')')])],
    ['incomplete: empty root', new RootNode(null, null)],
    ['incomplete: empty sub', new SubscriptNode('', '')],
    ['incomplete: empty unit name', new UnitNode('')],
    ['incomplete: empty sym name', new SymbolNode('')],
  ];

  it.each(fixtures)('roundtrips %s', (_label, ast) => {
    const json = toJSON(ast);
    const restored = fromJSON(json);
    expect(restored).toBeInstanceOf(ast.constructor);
    expect(toJSON(restored)).toEqual(json);
  });

  it('omits root index when null (square root)', () => {
    const json = toJSON(new RootNode(new NumberNode(16)));
    expect('index' in json.root).toBe(false);
    const nth = toJSON(new RootNode(new NumberNode(16), new NumberNode(3)));
    expect(nth.root).toEqual({ type: 'root', radicand: { type: 'num', value: 16 }, index: { type: 'num', value: 3 } });
  });

  it('emits explicit null for empty slots', () => {
    const json = toJSON(new FractionNode(new NumberNode(5), null));
    expect(json.root).toEqual({ type: 'frac', num: { type: 'num', value: 5 }, den: null });
    const fnJson = toJSON(new FunctionNode('f', [new NumberNode(5), null]));
    expect(fnJson.root).toEqual({ type: 'fn', name: 'f', args: [{ type: 'num', value: 5 }, null] });
  });

  it('accepts an entirely empty formula (root null or omitted)', () => {
    expect(fromJSON({ v: 2, root: null })).toBeNull();
    expect(fromJSON({ v: 2 })).toBeNull();
    expect(toJSON(null)).toEqual({ v: 2, root: null });
    expect(fromJSON(toJSON(null))).toBeNull();
    expect(isEvaluable(fromJSON({ v: 2, root: null }))).toBe(false);
  });

  it('accepts omitted empty slots on read', () => {
    expect(fromJSON({ v: 2, root: { type: 'frac', num: { type: 'num', value: 1 } } })).toEqual(
      new FractionNode(new NumberNode(1), null),
    );
    expect(fromJSON({ v: 2, root: { type: 'fn', name: 'f', args: [{ type: 'num', value: 5 }] } })).toEqual(
      new FunctionNode('f', [new NumberNode(5)]),
    );
    expect(fromJSON({ v: 2, root: { type: 'fn', name: 'f' } })).toEqual(new FunctionNode('f', []));
    expect(fromJSON({ v: 2, root: { type: 'root', radicand: { type: 'num', value: 16 } } })).toEqual(
      new RootNode(new NumberNode(16)),
    );
  });

  it('ignores unknown extra fields (additive-only contract)', () => {
    const ast = fromJSON({ v: 2, root: { type: 'num', value: 5, futureField: true } });
    expect(ast).toEqual(new NumberNode(5));
  });
});

describe('fromJSON rejects invalid trees', () => {
  it.each([
    ['envelope not an object', 42],
    ['envelope null', null],
    ['envelope array', [{ v: 2 }]],
    ['unsupported version (v1, wiped at the 2026-12-15 cutover)', { v: 1, root: { type: 'num', value: 1 } }],
    ['missing version', { root: { type: 'num', value: 1 } }],
    ['unknown type tag', { v: 2, root: { type: 'matrix', args: [] } }],
    ['non-string type tag', { v: 2, root: { type: 5 } }],
    // The v1 op/group/fence tags are unknown tags now (deleted at the cutover,
    // no v1 reader): every former acceptance pin is a rejection pin.
    ['v1 op tag (unknown now)', { v: 2, root: { type: 'op', op: 'add', args: [{ type: 'num', value: 5 }, null] } }],
    ['v1 group tag (unknown now)', { v: 2, root: { type: 'group', parens: 'always', child: { type: 'num', value: 5 } } }],
    ['v1 fence tag (unknown now)', { v: 2, root: { type: 'fence', side: 'close' } }],
    ['v1 implicit flag on an op (unknown tag)', { v: 2, root: { type: 'op', op: 'multiply', args: [{ type: 'num', value: 5 }, { type: 'sym', name: 'x' }], implicit: true } }],
    ['op args not an array (unknown tag)', { v: 2, root: { type: 'op', op: 'add', args: { 0: { type: 'num', value: 1 } } } }],
    ['num value is a string', { v: 2, root: { type: 'num', value: '5' } }],
    ['sym name is a number', { v: 2, root: { type: 'sym', name: 5 } }],
    ['root index is a string', { v: 2, root: { type: 'root', radicand: { type: 'num', value: 16 }, index: '3' } }],
    ['sub base is an object', { v: 2, root: { type: 'sub', base: { type: 'sym', name: 'x' }, sub: 'max' } }],
    // The retired pair field: a unit carries no value, and the boundary
    // REFUSES the field by name (no migration, no silent reshape).
    ['unit carrying a value node (the retired pair)', { v: 2, root: { type: 'unit', value: { type: 'num', value: 50 }, unit: 'mm' } }],
    ['unit carrying a null value field', { v: 2, root: { type: 'unit', value: null, unit: 'mm' } }],
    ['frac den is a string', { v: 2, root: { type: 'frac', num: { type: 'num', value: 1 }, den: 'x' } }],
    ['nested unknown type tag', { v: 2, root: { type: 'expr', cells: [{ type: 'bogus' }] } }],
    ['flat row nested in fn args', { v: 2, root: { type: 'fn', name: 'f', args: [[{ type: 'num', value: 1 }]] } }],
    // v2 flat-layer boundary rules (2026-12-15 rework).
    ['glyph at the root', { v: 2, root: glyph('+') }],
    ['glyph in a structure slot', { v: 2, root: { type: 'frac', num: glyph('+'), den: num(1) } }],
    ['null expr cell', { v: 2, root: expr(num(1), null as unknown as NodeJson) }],
    ['nested expr as a direct cell', { v: 2, root: expr(num(1), expr(num(2))) }],
    ['assign as a direct cell', { v: 2, root: expr({ type: 'assign', lhs: sym('x'), rhs: num(1) }) }],
    ['unknown glyph value', { v: 2, root: expr({ type: 'glyph', glyph: '/' }) }],
    ['expr sym name not an identifier', { v: 2, root: expr(sym('a+b')) }],
    ['expr sym name is the reserved _i<n> placeholder', { v: 2, root: expr(sym('_i0')) }],
    ['expr cells not an array', { v: 2, root: { type: 'expr', cells: { 0: num(1) } } }],
  ])('rejects %s', (_label, bad) => {
    expect(() => fromJSON(bad)).toThrow();
  });

  it('rejects the v1 tags with the unknown-tag message', () => {
    for (const tag of ['op', 'group', 'fence']) {
      expect(() => fromJSON({ v: 2, root: { type: tag } })).toThrow(/unknown type tag/);
    }
  });
});

describe('fromJSON unit-field validation (vocabulary membership)', () => {
  const unitEnvelope = (unit: string) => ({
    v: 2,
    root: { type: 'unit', unit },
  });

  it.each([
    ['variable name as unit', 'width'],
    ['arbitrary identifier', 'not_a_unit'],
    ['camelCase identifier', 'someIdentifier'],
    ['compound unit string', 'm/s'],
    ['whitespace string', ' '],
  ])('rejects non-unit string %s', (_label, unit) => {
    expect(() => fromJSON(unitEnvelope(unit))).toThrow(/not a unit in the vocabulary/);
  });

  it('rejects a non-unit string nested deep in the tree', () => {
    const bad = {
      v: 2,
      root: {
        type: 'expr',
        cells: [{ type: 'num', value: 1 }, { type: 'unit', unit: 'width' }],
      },
    };
    expect(() => fromJSON(bad)).toThrow(/not a unit in the vocabulary/);
  });

  it.each(['m', 'kg', 's', 'km', 'cm', 'mm'])('accepts real unit %s (base and prefixed spot checks)', (unit) => {
    const ast = fromJSON(unitEnvelope(unit));
    expect(ast).toEqual(new UnitNode(unit));
    expect(toJSON(ast)).toEqual(unitEnvelope(unit));
  });

  it('keeps the empty unit string legal (incomplete-tree rule)', () => {
    const ast = fromJSON(unitEnvelope(''));
    expect(ast).toEqual(new UnitNode(''));
    expect(isEvaluable(ast)).toBe(false);
  });

  it('accepts custom-vocabulary units when a vocabulary is passed, rejects them otherwise', () => {
    const custom: StaticVocabulary = { constants: [], units: ['widget'], functions: [] };
    const ast = fromJSON(unitEnvelope('widget'), custom);
    expect(ast).toEqual(new UnitNode('widget'));
    expect(() => fromJSON(unitEnvelope('widget'))).toThrow(/not a unit in the vocabulary/);
  });
});

describe('isEmptyEnvelope: the canonical empty formula', () => {
  it('matches only the v2 empty envelope, from JSON-boundary input', () => {
    expect(isEmptyEnvelope({ v: 2, root: null })).toBe(true);
    expect(isEmptyEnvelope(toJSON(fromJSON({ v: 2, root: null })))).toBe(true);
    // Narrows for TS but rejects every non-empty / wrong-version / non-object form.
    expect(isEmptyEnvelope(null)).toBe(false);
    expect(isEmptyEnvelope(undefined)).toBe(false);
    expect(isEmptyEnvelope({ v: 2, root: { type: 'num', value: 2 } })).toBe(false);
    expect(isEmptyEnvelope({ v: 1, root: null })).toBe(false);
    expect(isEmptyEnvelope({ root: null })).toBe(false);
    expect(isEmptyEnvelope('null')).toBe(false);
    expect(isEmptyEnvelope(42)).toBe(false);
  });
});
