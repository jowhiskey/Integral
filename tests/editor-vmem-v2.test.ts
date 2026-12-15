// Vertical memory V2 — pure unit pins (no DOM): regionOf identifies the
// vertically aligned child regions per the nav profiles' vertical edges; a
// vertical keypress stores the leaving region's caret (in-token index
// included) and the arrival region's store wins whenever it still resolves;
// no-op presses write nothing; dangling stores are discarded on read; nothing
// is ever proactively cleared.

import { describe, expect, it } from 'vitest';

import { toJSON } from '../src/ast/serialize.js';

import { initSession, type Caret } from '../src/engine/index.js';
import { applyVerticalKey, regionKey, regionOf, type VerticalMemory } from '../src/editor/vertical-memory.js';

const num = (value: number) => ({ type: 'num', value }) as const;
const sym = (name: string) => ({ type: 'sym', name }) as const;
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;
const frac = (n: unknown, d: unknown) => ({ type: 'frac', num: n, den: d }) as const;
const pow = (b: unknown, e: unknown) => ({ type: 'pow', base: b, exp: e }) as const;
const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });
const row = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const token = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const j = (x: unknown): string => JSON.stringify(x);

const envOf = (root: unknown) => toJSON(initSession({ v: 2, root: root as never }).root);

// v2: the frac slots hold exprs; the + glyphs are cells, so the old args[1] cells sit at index 2
const FRAC = frac(expr(sym('x'), glyph('+'), sym('y')), expr(sym('c'), glyph('+'), sym('d')));

describe('regionOf: the vertically aligned child regions per the nav profiles’ vertical edges', () => {
  const env = envOf(FRAC);
  it('frac num/den, pow base/exp, root radicand/index are regions; rows, expr cells, unit values, the root itself are not', () => {
    expect(regionOf(env, node(['num', 0]))).toEqual({ parentPath: [], slot: 'num' });
    expect(regionOf(env, row(['num'], 1))).toEqual({ parentPath: [], slot: 'num' });
    expect(regionOf(env, node(['den']))).toEqual({ parentPath: [], slot: 'den' });
    expect(regionOf(env, { kind: 'slot', path: [], slot: 'num' })).toEqual({ parentPath: [], slot: 'num' });
    expect(regionOf(env, node([]))).toBe(null); // the root container itself
    const powEnv = envOf(pow(sym('x'), num(2)));
    expect(regionOf(powEnv, node(['base']))).toEqual({ parentPath: [], slot: 'base' });
    expect(regionOf(powEnv, node(['exp']))).toEqual({ parentPath: [], slot: 'exp' });
    const rootEnv = envOf({ type: 'root', radicand: sym('x'), index: num(3) });
    expect(regionOf(rootEnv, node(['radicand']))).toEqual({ parentPath: [], slot: 'radicand' });
    expect(regionOf(rootEnv, node(['index']))).toEqual({ parentPath: [], slot: 'index' });
    // v2: the group node is gone — an expr row has no vertical edges, its cells are not regions
    const exprEnv = envOf(expr(sym('a'), glyph('+'), sym('b')));
    expect(regionOf(exprEnv, node([0]))).toBe(null);
    expect(regionOf(exprEnv, node([2]))).toBe(null);
    const unitEnv = envOf({ type: 'unit', value: num(5), unit: 'mm' });
    expect(regionOf(unitEnv, node(['value']))).toBe(null);
    // deep origin: the region is the frac num even from a leaf inside a nested row cell
    const deepEnv = envOf(frac(expr(num(2), sym('x')), num(3)));
    expect(regionOf(deepEnv, node(['num', 0]))).toEqual({ parentPath: [], slot: 'num' });
    expect(regionOf(deepEnv, node(['num', 1]))).toEqual({ parentPath: [], slot: 'num' });
    // deeper nesting: the INNERMOST vertical-edge region wins (pow inside a frac den)
    const nestedEnv = envOf(frac(num(1), pow(sym('x'), num(2))));
    expect(regionOf(nestedEnv, node(['den', 'base']))).toEqual({ parentPath: ['den'], slot: 'base' });
    expect(regionOf(nestedEnv, node(['den']))).toEqual({ parentPath: [], slot: 'den' });
    // empty formula
    expect(regionOf(envOf(null), { kind: 'empty' })).toBe(null);
  });
});

describe('applyVerticalKey V2: write on leave, read on arrival, nothing cleared', () => {
  const env = envOf(FRAC);
  const NUM_KEY = regionKey({ parentPath: [], slot: 'num' });
  const DEN_KEY = regionKey({ parentPath: [], slot: 'den' });


  it('in-token positions are stored verbatim and retrace exactly', () => {
    const tokEnv = envOf(
      frac(expr(num(12), glyph('+'), sym('x')), expr(num(3), glyph('+'), sym('y'))),
    );
    const start = token(['num', 0], 1);
    let res = applyVerticalKey(tokEnv, start, 'down', new Map());
    expect(res.fired).toBe(false);
    expect(j(res.mem.get(regionKey({ parentPath: [], slot: 'num' })))).toBe(j(start));
    res = applyVerticalKey(tokEnv, node(['den']), 'up', res.mem);
    expect(res.fired).toBe(true);
    expect(j(res.caret)).toBe(j(start)); // the in-token index is part of the stored position
  });

  it('deep origins fire (region-level store): a leaf inside a nested row cell in the numerator retraces', () => {
    const deepEnv = envOf(frac(expr(num(7), sym('x')), num(3)));
    const start = node(['num', 0]);
    let res = applyVerticalKey(deepEnv, start, 'down', new Map());
    // 4a re-pin (OA-vertical-default): the den content end
    expect(j(res.caret)).toBe(j(token(['den'], 1)));
    res = applyVerticalKey(deepEnv, node(['den']), 'up', res.mem);
    expect(res.fired).toBe(true);
    expect(j(res.caret)).toBe(j(start)); // the deep origin, not the structural node(['num'])
  });


});

// 2026-12-14 testlog round (bucket-1, flag seq 135, rec ses-mxni3gbs-0): a
// vertical press whose origin sits DEEP inside nested vertical regions stores
// the caret in EVERY region it leaves (not only the deepest), so the return
// press retraces to the deep origin instead of the structural default.
describe('2026-12-14 testlog (bucket-1, flag seq 135): deep-origin stores at every exited layer', () => {
  // Case R-01: frac( (−b + √(b² − 4ac)) , 2a ) — v2: the group is a paren-wrapped expr,
  // the op rows are flat exprs (glyph cells shift the indices: the root sits at num cell 4)
  const R01 = frac(
    expr(
      glyph('('),
      glyph('-'),
      sym('b'),
      glyph('+'),
      {
        type: 'root',
        radicand: expr(
          pow(sym('b'), num(2)),
          glyph('+'),
          glyph('-'),
          num(4),
          glyph('*'),
          sym('a'),
          glyph('*'),
          sym('c'),
        ),
      },
      glyph(')'),
    ),
    expr(num(2), glyph('*'), sym('a')),
  );
  const env = envOf(R01);
  // the seq-133 caret: a leaf deep inside the root's radicand, inside the paren span, inside the frac num
  // (num cell 4 = the root; radicand cell 3 = the 4 of 4ac)
  const DEEP = token(['num', 4, 'radicand', 3], 0);


  it('the return ArrowUp retraces to the deep origin (flag seq 135) instead of the structural row seam (the flagged double station)', () => {
    let res = applyVerticalKey(env, DEEP, 'down', new Map());
    res = applyVerticalKey(env, res.caret, 'up', res.mem);
    expect(res.fired).toBe(true);
    expect(j(res.caret)).toBe(j(DEEP)); // was: row(['num','child'], 2) — the flagged illegal double station
  });


  it('a region the press does NOT leave keeps its own store (a move within the outer region does not overwrite the outer layer)', () => {
    // nested frac in the den: down from the inner den leaf arrives in the inner num —
    // the OUTER den layer must not be re-stored (the target still sits inside it)
    const nested = envOf(frac(num(1), frac(num(2), expr(num(3), glyph('*'), sym('x')))));
    const OUTER_DEN = regionKey({ parentPath: [], slot: 'den' });
    const mem: VerticalMemory = new Map([[OUTER_DEN, node(['den'])]]);
    const innerDenLeaf = token(['den', 'den', 2], 1); // cell 2 = x (cell 1 is the * glyph)
    const res = applyVerticalKey(nested, innerDenLeaf, 'up', mem);
    expect(res.mem.get(OUTER_DEN)).toEqual(node(['den'])); // untouched
  });
});
