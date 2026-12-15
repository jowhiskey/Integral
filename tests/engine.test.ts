// Editing engine, session 1: ops as values, pure reducer, undo, caret state.
// The tests mirror the session's acceptance criteria:
//  1. purity — previous state byte-identical after any op,
//  2. undo round-trip — N ops then N undos restore the original state
//     exactly, over a corpus covering all node types, incomplete trees, and
//     the empty formula,
//  3. contract validity — every op result round-trips through fromJSON,
//  4. caret validity — the caret resolves after every op,
//  5. op log — length tracks applied ops, undo pops exactly one entry,
//     empty-log undo is a defined no-op.
// Plus unit pins for the relocation rules and the error surface.
// v2 (expr-node rework): flat rows are expr cells — op rows seed as
// {type:'expr', cells:[…]} with glyph cells between operands; group(child)
// seeds as a paren span of glyph cells inside the row.

import { describe, expect, it } from 'vitest';
import { ValidationError, fromJSON, toJSON, type NodeJson, type StaticVocabulary } from '../src/ast/index.js';
import {
  EngineError,
  applyOp,
  caretResolves,
  envelopeOf,
  initSession,
  slotValue,
  slotsOf,
  undo,
  type EditingState,
  type Op,
  type Path,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: string): NodeJson => ({ type: 'glyph', glyph: g as never });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
/** n-ary add as a flat expr row with '+' glyph cells between the operands. */
const add = (...args: NodeJson[]): NodeJson =>
  expr(...args.flatMap((a, i) => (i === 0 ? [a] : [glyph('+'), a])));

// ——— Corpus ———
// Every node type, incomplete trees (empty slots, empty rows, empty name
// channels), and the empty formula. `initSession` validates each through
// fromJSON, so every seed must be legal contract JSON.

const SEEDS: Record<string, unknown> = {
  empty: { v: 2, root: null },
  num: { v: 2, root: { type: 'num', value: 42 } },
  emptyName: { v: 2, root: { type: 'sym', name: '' } },
  chain: { v: 2, root: add(sym('a'), sym('b'), sym('c')) },
  canonical: {
    v: 2,
    root: {
      type: 'frac',
      num: expr(glyph('('), num(5), glyph('+'), num(4), glyph('*'), num(3), glyph(')')),
      den: { type: 'num', value: 2 },
    },
  },
  allTypes: {
    v: 2,
    root: {
      type: 'fn',
      name: 'round',
      args: [
        expr(
          { type: 'pow', base: num(2), exp: { type: 'frac', num: num(1), den: num(2) } },
          { type: 'root', radicand: num(16), index: num(3) },
          { type: 'sub', base: 'x', sub: 'max' },
          { type: 'unit', value: num(50), unit: 'mm' },
        ),
      ],
    },
  },
  zeroArgFn: { v: 2, root: { type: 'fn', name: 'f', args: [] } },
  unary: { v: 2, root: expr(glyph('-'), sym('x')) },
  emptyRow: { v: 2, root: expr() },
  pow2: { v: 2, root: { type: 'pow', base: sym('x'), exp: sym('y') } },
  fnWithGap: { v: 2, root: { type: 'fn', name: 'f', args: [sym('a'), null] } },
  incompleteFrac: { v: 2, root: { type: 'frac', num: null, den: num(2) } },
  powWithGap: { v: 2, root: { type: 'pow', base: sym('x'), exp: null } },
  squareRootNoIndex: { v: 2, root: { type: 'root', radicand: num(9) } },
  assignIncomplete: { v: 2, root: { type: 'assign', lhs: sym('x'), rhs: null } },
  unitIncomplete: { v: 2, root: { type: 'unit', value: null, unit: '' } },
  fnIncomplete: { v: 2, root: { type: 'fn', name: '', args: [sym('y'), null] } },
};

/** Insert payloads: every node type, complete and incomplete subtrees. */
const PAYLOADS: readonly NodeJson[] = [
  num(7),
  sym('t'),
  { type: 'sub', base: 'a', sub: '1' },
  { type: 'frac', num: null, den: null },
  expr(num(1)),
  expr(glyph('('), num(1), glyph(')')),
  { type: 'root', radicand: null },
  { type: 'unit', value: num(1), unit: 'kg' },
  { type: 'fn', name: 'sin', args: [] },
  { type: 'assign', lhs: sym('q'), rhs: num(0) },
];

// ——— Test-side enumeration (walks the seed JSON; slot knowledge comes from
// the engine's own `slotsOf`, not a second copy of the slot map) ———

/** All (path, node) pairs of a tree, depth-first; the root is path []. */
function allNodes(root: NodeJson | null): { path: Path; node: NodeJson }[] {
  const out: { path: Path; node: NodeJson }[] = [];
  const visit = (node: NodeJson | null, path: Path): void => {
    if (node === null) return;
    out.push({ path, node });
    if (node.type === 'expr' || node.type === 'fn') {
      const args = (node as { cells?: (NodeJson | null)[]; args?: (NodeJson | null)[] });
      const row = node.type === 'expr' ? args.cells : args.args;
      (row ?? []).forEach((arg, i) => visit(arg, [...path, i]));
      return;
    }
    for (const slot of slotsOf(node)) {
      visit(slotValue(node, slot), [...path, slot]);
    }
  };
  visit(root, []);
  return out;
}

/** Every op position valid for one seed tree: inserts (whole payload set at
 *  each empty slot / each row index / the empty root), deletes (filled root /
 *  filled slots / non-null row entries), and caret targets. Applied in
 *  sequence; ops that become invalid mid-sequence are skipped by the runner,
 *  so the enumerated list is the corpus, not the applied one. */
function opsForTree(seed: unknown, payloads: readonly NodeJson[]): Op[] {
  const root = (seed as { root: NodeJson | null }).root;
  const ops: Op[] = [];
  if (root === null) {
    for (const node of payloads) ops.push({ op: 'insert', node, at: { at: 'root' } });
    ops.push({ op: 'moveCaret', to: { kind: 'empty' } });
    return ops;
  }
  ops.push({ op: 'deleteAt', at: { at: 'root' } });
  for (const { path, node } of allNodes(root)) {
    ops.push({ op: 'moveCaret', to: { kind: 'node', path } });
    if (node.type === 'expr' || node.type === 'fn') {
      const row = node.type === 'expr' ? (node as { cells: (NodeJson | null)[] }).cells : (node as { args: (NodeJson | null)[] }).args;
      for (let i = 0; i <= row.length; i += 1) {
        ops.push({ op: 'moveCaret', to: { kind: 'row', path, index: i } });
        for (const payload of payloads) {
          ops.push({ op: 'insert', node: payload, at: { at: 'row', path, index: i } });
        }
      }
      row.forEach((arg, i) => {
        if (arg !== null) ops.push({ op: 'deleteAt', at: { at: 'row', path, index: i } });
      });
      continue;
    }
    for (const slot of slotsOf(node)) {
      if (slotValue(node, slot) === null) {
        ops.push({ op: 'moveCaret', to: { kind: 'slot', path, slot } });
        for (const payload of payloads) {
          ops.push({ op: 'insert', node: payload, at: { at: 'slot', path, slot } });
        }
      } else {
        ops.push({ op: 'deleteAt', at: { at: 'slot', path, slot } });
      }
    }
  }
  return ops;
}

/** Apply one op and assert every per-op acceptance criterion. Null = the op
 *  was invalid for the current tree mid-sequence (typed engine/contract
 *  error, skipped); any other failure rethrows. */
function applyChecked(prev: EditingState, op: Op): EditingState | null {
  const prevTree = JSON.stringify(envelopeOf(prev));
  const prevCaret = JSON.stringify(prev.caret);
  const prevLog = JSON.stringify(prev.log);
  let next: EditingState;
  try {
    next = applyOp(prev, op);
  } catch (error) {
    if (error instanceof EngineError || error instanceof ValidationError) return null;
    throw error;
  }
  // C1: the previous state is byte-identical after the op
  expect(JSON.stringify(envelopeOf(prev))).toBe(prevTree);
  expect(JSON.stringify(prev.caret)).toBe(prevCaret);
  expect(JSON.stringify(prev.log)).toBe(prevLog);
  // C3: the op result round-trips through the contract boundary
  const env = envelopeOf(next);
  expect(JSON.stringify(toJSON(fromJSON(env, next.vocabulary)))).toBe(JSON.stringify(env));
  // C4: the caret resolves in the new tree
  expect(caretResolves(next.root, next.caret)).toBe(true);
  // C5: the log tracks exactly the applied ops
  expect(next.log.length).toBe(prev.log.length + 1);
  expect(next.log[next.log.length - 1]?.ops).toEqual([op]); // session 5 (U1): LogEntry carries {ops:[…]}
  return next;
}

// ——— Acceptance: corpus round-trip (criteria 1-5 exercised per op) ———


// ——— Sessions ———

describe('initSession', () => {



  it('validates the envelope through fromJSON', () => {
    expect(() => initSession({ v: 2, root: { type: 'bogus' } })).toThrowError(ValidationError);
    expect(() => initSession({ v: 1, root: null })).toThrowError(ValidationError);
  });
});

// ——— Undo semantics ———


// ——— Caret relocation rules ———

describe('caret relocation after ops', () => {





  it('row delete: a caret inside the removed cell falls back to the seam', () => {
    let state = initSession(SEEDS.chain);
    state = applyOp(state, { op: 'moveCaret', to: { kind: 'node', path: [1] } });
    state = applyOp(state, { op: 'deleteAt', at: { at: 'row', path: [], index: 1 } });
    expect(state.caret).toEqual({ kind: 'row', path: [], index: 1 });
    // seam at the end stays in range when the last cell was removed
    state = applyOp(state, { op: 'moveCaret', to: { kind: 'row', path: [], index: 1 } });
    state = applyOp(state, { op: 'deleteAt', at: { at: 'row', path: [], index: 1 } });
    expect(state.caret).toEqual({ kind: 'row', path: [], index: 1 });
  });




});

// ——— Error surface ———


describe('contract violations propagate from fromJSON', () => {
  const expectValidationError = (state: EditingState, op: Op): void => {
    const tree = JSON.stringify(envelopeOf(state));
    expect(() => applyOp(state, op)).toThrowError(ValidationError);
    expect(JSON.stringify(envelopeOf(state))).toBe(tree);
  };


  it('rejects the cell-shape violations the v2 contract forbids (null expr cell, nested expr cell, bare glyph, illegal sym name)', () => {
    expectValidationError(
      initSession(),
      { op: 'insert', node: { type: 'expr', cells: [num(1), null] } as unknown as NodeJson, at: { at: 'root' } },
    );
    expectValidationError(
      initSession(),
      { op: 'insert', node: { type: 'expr', cells: [expr(num(1))] } as unknown as NodeJson, at: { at: 'root' } },
    );
    expectValidationError(
      initSession(),
      { op: 'insert', node: glyph('+'), at: { at: 'root' } },
    );
    expectValidationError(
      initSession(),
      { op: 'insert', node: expr({ type: 'sym', name: '1x' }), at: { at: 'root' } },
    );
  });

  it('rejects an unfenced multi-unit pow base (ruling 8) at the fromJSON boundary', () => {
    expect(() =>
      initSession({ v: 2, root: { type: 'pow', base: expr(num(1), glyph('+'), num(2)), exp: num(3) } }),
    ).toThrowError(ValidationError);
  });

  it('the reducer pow-base backstop rejects the same shape as a typed contract-rejected no-op', () => {
    const state = initSession();
    const tree = JSON.stringify(envelopeOf(state));
    let caught: unknown;
    try {
      applyOp(state, {
        op: 'insert',
        node: { type: 'pow', base: expr(num(1), glyph('+'), num(2)), exp: num(3) },
        at: { at: 'root' },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EngineError);
    expect((caught as EngineError).code).toBe('contract-rejected');
    expect(JSON.stringify(envelopeOf(state))).toBe(tree);
    expect(state.log.length).toBe(0);
  });

  it('rejects a unit outside the session vocabulary', () => {
    const payload: NodeJson = { type: 'unit', value: num(1), unit: 'flurbx' };
    expectValidationError(
      initSession(),
      { op: 'insert', node: payload, at: { at: 'root' } },
    );
  });

  it('accepts the same unit under the session vocabulary passed at init', () => {
    const vocabulary: StaticVocabulary = { constants: [], units: ['flurbx'], functions: [] };
    let state = initSession({ v: 2, root: null }, vocabulary);
    state = applyOp(state, {
      op: 'insert',
      node: { type: 'unit', value: num(1), unit: 'flurbx' },
      at: { at: 'root' },
    });
    expect(JSON.stringify(envelopeOf(state))).toBe(
      '{"v":2,"root":{"type":"unit","value":{"type":"num","value":1},"unit":"flurbx"}}',
    );
    state = undo(state);
    expect(JSON.stringify(envelopeOf(state))).toBe('{"v":2,"root":null}');
  });
});

// ——— Log entries record enough to inspect and undo ———

