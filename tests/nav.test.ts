// Navigation profiles + relative movement (arc session 2), v2 port
// (2026-12-15 expr-node rework). Acceptance criteria, mirrored here:
//  1. registry completeness — a profile exists for each of the v2 node types,
//  2. type-blindness — swapping one type's profile data changes that type's
//     movement behavior while the engine's movement code stays untouched,
//  3. movement never logs — undo after moves undoes exactly the last
//     content op and restores its caretBefore,
//  4. caret validity — every successful move over a corpus covering all
//     node types, incomplete trees, and the empty formula resolves,
//  5. no target = byte-identical no-op (same state, no log entry, no throw),
//  6. empty slots are movement targets (slot-caret states),
//  7. the fraction pin: traversal enters the numerator and flows down into
//     the denominator, never sideways,
//  plus pins for the individual geography decisions (pow chain + vertical,
//  root's filled-only index, gaps in fn args rows, deep climbs and jumps).
//
// v2 row geometry: op rows became expr rows whose glyph cells (+ - * etc.)
// are cells of the row — a walk rests one press ON each glyph cell (a node
// caret on the glyph) between the operands; fn args rows keep their null
// gaps (expr cells are never null).

import { describe, expect, it } from 'vitest';
import type { ExprGlyph, NodeJson } from '../src/ast/index.js';
import {
  applyOp,
  caretResolves,
  envelopeOf,
  initSession,
  NAV_PROFILES,
  resolveMove,
  slotsOf,
  slotValue,
  undo,
  type Caret,
  type Envelope,
  type NavDir,
  type NavEdge,
  type NavProfile,
  type NavRegistry,
  type Path,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fn = (name: string, args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const DIRS = ['left', 'right', 'up', 'down'] as const;

const nodeCaret = (path: (number | string)[] = []): Caret => ({ kind: 'node', path });
const slotCaret = (path: (number | string)[] = [], slot: string): Caret =>
  ({ kind: 'slot', path, slot } as Caret);
const rowCaret = (path: (number | string)[] = [], index: number): Caret =>
  ({ kind: 'row', path, index } as Caret);

/** Movement corpus seeds: every node type, incomplete trees (empty slots,
 *  empty args rows, gaps, empty name channels), and the empty formula. */
const SEEDS: Record<string, unknown> = {
  empty: { v: 2, root: null },
  num: { v: 2, root: num(42) },
  emptyName: { v: 2, root: { type: 'sym', name: '' } },
  sub: { v: 2, root: { type: 'sub', base: 'x', sub: 'max' } },
  chain: { v: 2, root: expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')) }, // a+b+c
  gaps: { v: 2, root: fn('f', [sym('a'), null, sym('b')]) }, // f(a, □, b)
  doubleGap: { v: 2, root: fn('f', [sym('a'), null, null]) },
  emptyRow: { v: 2, root: fn('f', []) },
  emptyExpr: { v: 2, root: expr() },
  zeroArgFn: { v: 2, root: fn('f', []) },
  fnWithArgs: { v: 2, root: fn('round', [sym('x'), num(7)]) },
  canonical: {
    v: 2,
    root: {
      type: 'frac',
      // v2: the v1 group(add[5, mul[4,3]]) flattens into ONE expr — the parens
      // are glyph cells of the same row: (5+4*3)
      num: expr(glyph('('), num(5), glyph('+'), num(4), glyph('*'), num(3), glyph(')')),
      den: num(2),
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
          glyph('+'),
          { type: 'root', radicand: num(16), index: num(3) },
          glyph('+'),
          { type: 'sub', base: 'x', sub: 'max' },
          glyph('+'),
          { type: 'unit', value: num(50), unit: 'mm' },
        ),
      ],
    },
  },
  nestedRows: {
    v: 2,
    root: { type: 'frac', num: expr(sym('a'), glyph('+'), sym('b')), den: expr(sym('c'), glyph('+'), sym('d')) },
  },
  fracInRow: {
    v: 2,
    root: expr(sym('b'), glyph('*'), { type: 'frac', num: num(1), den: num(2) }, glyph('*'), sym('c')),
  },
  incompleteFrac: { v: 2, root: { type: 'frac', num: null, den: num(2) } },
  fracBothEmpty: { v: 2, root: { type: 'frac', num: null, den: null } },
  powEmptyExp: { v: 2, root: { type: 'pow', base: sym('x'), exp: null } },
  powFracExp: { v: 2, root: { type: 'pow', base: sym('x'), exp: { type: 'frac', num: num(1), den: num(2) } } },
  squareRoot: { v: 2, root: { type: 'root', radicand: num(9) } },
  nthRoot: { v: 2, root: { type: 'root', radicand: num(9), index: num(3) } },
  mrootEmptyIndex: { v: 2, root: { type: 'root', radicand: num(9), mroot: true } },
  unitIncomplete: { v: 2, root: { type: 'unit', value: null, unit: '' } },
};

const envOf = (seed: unknown): Envelope => envelopeOf(initSession(seed));
const moveOp = (dir: NavDir) => ({ op: 'move', dir } as const);

// ——— Helpers ———

function stationsOf(root: NodeJson | null): Caret[] {
  const out: Caret[] = [];
  const visit = (node: NodeJson | null, path: Path): void => {
    if (node === null) return;
    out.push({ kind: 'node', path });
    if (node.type === 'fn' || node.type === 'expr') {
      const args = (node as unknown as { args?: (NodeJson | null)[]; cells?: (NodeJson | null)[] }).args
        ?? (node as unknown as { cells?: (NodeJson | null)[] }).cells ?? [];
      for (let i = 0; i <= args.length; i += 1) out.push({ kind: 'row', path, index: i });
      args.forEach((arg, i) => visit(arg, [...path, i]));
      return;
    }
    for (const slot of slotsOf(node)) {
      const child = slotValue(node, slot);
      if (child === null) out.push({ kind: 'slot', path, slot });
      else visit(child, [...path, slot]);
    }
  };
  visit(root, []);
  return out;
}

// ——— Criterion 1: registry completeness ———

describe('nav profile registry', () => {
  // 2026-12-15 (expr-node rework, chunk 6b cutover): the registry carries the
  // 11 v2 node types — `op`/`group`/`fence` are gone; `expr` (the flat row) and
  // `glyph` (a leaf cell) join with their real profiles.
  const TYPES = ['num', 'sym', 'sub', 'fn', 'frac', 'pow', 'root', 'unit', 'assign', 'expr', 'glyph'] as const;



  it('only references slots the type owns, and filledOnly slots are in flow', () => {
    const probes: Record<string, NodeJson> = {
      frac: { type: 'frac', num: null, den: null },
      pow: { type: 'pow', base: null, exp: null },
      root: { type: 'root', radicand: null, index: null },
      unit: { type: 'unit', value: null, unit: '' },
      assign: { type: 'assign', lhs: null, rhs: null },
    };
    for (const [type, node] of Object.entries(probes)) {
      const profile = NAV_PROFILES[type as (typeof TYPES)[number]];
      const flow = profile.flow ?? [];
      expect(flow.length).toBeGreaterThan(0);
      for (const slot of flow) expect(slotsOf(node)).toContain(slot);
      // 4b-1 (OA-index-horizontal): `filledOnly` entries may carry the
      // mroot □-index exception; their slot stays in flow.
      for (const rule of profile.filledOnly ?? []) {
        expect(flow).toContain(typeof rule === 'string' ? rule : rule.slot);
      }
      for (const edge of [...(profile.horizontal ?? []), ...(profile.vertical ?? [])] as NavEdge[]) {
        expect(flow).toContain(edge.from);
        expect(flow).toContain(edge.to);
      }
    }
  });
});

// ——— Criterion 2: type-blindness — profile swaps change behavior ———

describe('profile swaps change movement with the engine untouched', () => {
  const env = envOf(SEEDS.incompleteFrac); // frac{num:null, den:2}
  const self = nodeCaret();
  const onDen = nodeCaret(['den']);



  it('removing the pow chain edges by data changes pow traversal back to exit-only', () => {
    const powEnv = envOf({ v: 2, root: { type: 'pow', base: sym('x'), exp: num(2) } });
    const onBase = nodeCaret(['base']);
    const stackedPow: NavProfile = { children: 'slots', flow: ['base', 'exp'] };
    const swapped: NavRegistry = { ...NAV_PROFILES, pow: stackedPow };
    // 4a re-pin (OA-visual-trumps): the horizontal arrival dives to the
    // exponent's in-token offset 0 (S-043), never a node caret on the token.
    expect(resolveMove(powEnv, onBase, 'right')).toEqual({ kind: 'token', path: ['exp'], index: 0 });
    // 4a: with the chain edge removed by data, the climb exits the lone pow
    // to its whole-structure border station (the ratified after-position).
    expect(resolveMove(powEnv, onBase, 'right', swapped)).toEqual({ kind: 'node', path: [], side: 'right' });
  });

});

// ——— Criterion 3: movement never logs; undo undoes exactly the content op ———

describe('movement never enters the undo log', () => {

  it('a long move bath after several content ops still undoes one content op at a time', () => {
    let state = initSession(); // empty
    state = applyOp(state, { op: 'insert', node: { type: 'frac', num: null, den: null }, at: { at: 'root' } });
    state = applyOp(state, moveOp('right')); // into the empty numerator
    state = applyOp(state, { op: 'insert', node: num(7), at: { at: 'slot', path: [], slot: 'num' } });
    state = applyOp(state, moveOp('down')); // into the empty denominator
    state = applyOp(state, moveOp('up')); // back up into the numerator
    state = applyOp(state, moveOp('left'));
    expect(state.log.length).toBe(2); // exactly the two inserts

    let undone = undo(state); // pops the second insert
    expect(undone.caret).toEqual(slotCaret([], 'num')); // moveCaret-like: back in the emptied slot
    undone = undo(undone); // pops the first insert
    expect(JSON.stringify(envelopeOf(undone))).toBe('{"v":2,"root":null}');
    expect(undone.caret).toEqual({ kind: 'empty' });
  });
});

// ——— Criterion 4: caret validity across a movement corpus ———


// ——— Criterion 5: no target = byte-identical no-op ———

describe('no-target movement is a defined no-op', () => {


  it('the far ends of the root row collapse onto the content ends (4a re-pin: N3 + OA-visual-trumps)', () => {
    const state = initSession(SEEDS.chain); // a+b+c
    const atEnd = applyOp(state, { op: 'moveCaret', to: { kind: 'token', path: [4], index: 1 } });
    expect(applyOp(atEnd, moveOp('right'))).toBe(atEnd); // N3: the last token's end IS the formula end
    const atStart = applyOp(state, { op: 'moveCaret', to: { kind: 'token', path: [0], index: 0 } });
    expect(applyOp(atStart, moveOp('left'))).toBe(atStart); // N3 mirrors at the start
    // a structure boundary keeps its seam (the D5 after-station, OA-visual-trumps)
    const fracRow = initSession({ v: 2, root: expr(sym('x'), glyph('+'), { type: 'frac', num: num(1), den: num(2) }) });
    const afterFrac = applyOp(fracRow, { op: 'moveCaret', to: { kind: 'row', path: [], index: 3 } });
    expect(applyOp(afterFrac, moveOp('right'))).toBe(afterFrac); // N3 at the seam
    const insideDen = applyOp(fracRow, { op: 'moveCaret', to: { kind: 'token', path: [2, 'den'], index: 1 } });
    const exited = applyOp(insideDen, moveOp('right')); // N4: the slot end exits to the row
    expect(exited.caret).toEqual({ kind: 'row', path: [], index: 3 });
  });


});

// ——— Criterion 7: the fraction pin ———


// ——— Criterion 6: empty slots are movement targets ———

describe('empty slots are movement targets', () => {


  it('applies per type: the mroot □ index, unit value, pow exp (v2: the group child slot is gone)', () => {
    expect(resolveMove(envOf(SEEDS.mrootEmptyIndex), nodeCaret(), 'right')).toEqual(slotCaret([], 'index'));
    expect(resolveMove(envOf(SEEDS.unitIncomplete), nodeCaret(), 'right')).toEqual(slotCaret([], 'value'));
    expect(resolveMove(envOf(SEEDS.powEmptyExp), nodeCaret(['base']), 'right')).toEqual(slotCaret([], 'exp'));
    expect(resolveMove(envOf({ v: 2, root: { type: 'frac', num: num(1), den: null } }), nodeCaret(['num']), 'down')).toEqual(slotCaret([], 'den'));
  });

});

// ——— Geography pins per type (judgment calls, individually pinned) ———




describe('deep climbs and jumps through nested structures', () => {
  const env = envOf(SEEDS.canonical); // (5 + 4·3) / 2 — the parens are glyph cells of the numerator's expr

  it('horizontal flow walks continuously into nested containers; slot barriers rest the overflow at the innermost row seam', () => {
    // v2: entering the frac's num slot (an expr starting with `(`) benches at
    // the '(' glyph cell — the pre-paren spot IS that cell's node caret.
    expect(resolveMove(env, nodeCaret(), 'right')).toEqual({ kind: 'node', path: ['num', 0] });
    expect(resolveMove(env, { kind: 'node', path: ['num'], side: 'left' }, 'right')).toEqual({ kind: 'node', path: ['num', 0] });
    expect(resolveMove(env, { kind: 'node', path: ['num', 0] }, 'right')).toEqual({ kind: 'token', path: ['num', 1], index: 0 });
    expect(resolveMove(env, { kind: 'token', path: ['num', 1], index: 1 }, 'right')).toEqual({ kind: 'node', path: ['num', 2] });
    expect(resolveMove(env, { kind: 'node', path: ['num', 2] }, 'right')).toEqual({ kind: 'token', path: ['num', 3], index: 0 });
    // the content end inside the parens exits to the ')' glyph cell, then out of the slot
    expect(resolveMove(env, { kind: 'token', path: ['num', 5], index: 1 }, 'right')).toEqual({ kind: 'node', path: ['num', 6] });
    expect(resolveMove(env, { kind: 'node', path: ['num', 6] }, 'right')).toEqual({ kind: 'node', path: [], side: 'right' });
    // S-094 + the v2 paren walk: ← into the fraction rests at the ')' glyph
    // cell first (the after-paren spot), the next ← reaches the content end.
    expect(resolveMove(env, nodeCaret(), 'left')).toEqual({ kind: 'node', path: ['num', 6] });
    expect(resolveMove(env, { kind: 'node', path: ['num', 6] }, 'left')).toEqual({ kind: 'token', path: ['num', 5], index: 1 });
  });


});

describe('leaf and string-channel types are exit-only', () => {

  it('unit: the value is the left entry; the value/label boundary is ONE seam (OA-unit-single-seam re-pin, I-19)', () => {
    const filled = envOf({ v: 2, root: { type: 'unit', value: num(50), unit: 'mm' } });
    // 4a re-pin: entry benches at the value's in-token offset 0
    expect(resolveMove(filled, nodeCaret(), 'right')).toEqual({ kind: 'token', path: ['value'], index: 0 });
    // 4b-1 re-pin (I-19): the granular unit walks value → label — the
    // value end continues into the label's offset 0 (the old right exit
    // skipped the label letters entirely); the label's offset 0 walks
    // back into the value's right end.
    expect(resolveMove(filled, nodeCaret(['value']), 'right')).toEqual({ kind: 'token', path: [], index: 0 });
    // OA-unit-single-seam: ← from the seam (label offset 0) steps to the value's last interior offset
    expect(resolveMove(filled, { kind: 'token', path: [], index: 0 }, 'left')).toEqual({ kind: 'token', path: ['value'], index: 1 });
    expect(resolveMove(filled, { kind: 'token', path: ['value'], index: 1 }, 'right')).toEqual({ kind: 'token', path: [], index: 0 });
    expect(resolveMove(filled, nodeCaret(['value']), 'down')).toBe(null);
  });
});
