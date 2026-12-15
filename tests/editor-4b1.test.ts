// @vitest-environment jsdom
// Rework session 4b-1 — the editor-side acceptance: the OA-vmem-nesting
// scenarios (the owner's three scenarios + the num→num-only chain + the
// sideways-clear semantics, OA-seam-caret-height's pure anchor rule, and
// the M-04 controller-level highlight pin. Every pin names its rule.

import { describe, expect, it } from 'vitest';

import { toJSON } from '../src/ast/serialize.js';

import { initSession, resolveMove, type Caret, type EditingState } from '../src/engine/index.js';
import {
  applyVerticalKey,
  exitedStructures,
  regionKey,
  regionOf,
  wipeSideways,
  type VerticalMemory,
} from '../src/editor/vertical-memory.js';
import { seamAnchorSpec } from '../src/editor/caret-overlay.js';
import { EditorController } from '../src/editor/controller.js';

// @vitest-environment jsdom
const num = (value: number) => ({ type: 'num', value });
const sym = (name: string) => ({ type: 'sym', name });
const glyph = (g: string) => ({ type: 'glyph', glyph: g });
const expr = (...cells: unknown[]) => ({ type: 'expr', cells });
const frac = (n: unknown, d: unknown) => ({ type: 'frac', num: n, den: d });
const j = (x: unknown): string => JSON.stringify(x);
const tok = (path: (number | string)[], index: number): Caret => ({ kind: 'token', path: path as never, index });
const node = (path: (number | string)[], side?: 'left' | 'right'): Caret =>
  ({ kind: 'node', path: path as never, ...(side !== undefined ? { side } : {}) });
const envOfSeeded = (root: unknown) => ({
  v: 2, root: JSON.parse(JSON.stringify(root)) as never,
});

/** `1/((2)+(3/4))` as `1/(2+(3/4))` — the owner's scenario shape (OA-vmem-nesting),
 *  v2: the group is an expr with paren glyph cells around the flat add row. */
const NEST = {
  type: 'frac', num: num(1),
  den: expr(glyph('('), num(2), glyph('+'), frac(num(3), num(4)), glyph(')')),
};
const AT_PLUS = tok(['den', 1], 1); // "the caret at the +" (the 2's end, before the + glyph cell)
const AT_3 = tok(['den', 3, 'num'], 0); // "resting at the 3"

describe('4b-1 — OA-vmem-nesting: the owner\'s three engine scenarios on 1/(2+(3/4))', () => {
  const env = envOfSeeded(NEST);
  const BIG_DEN = regionKey({ parentPath: [], slot: 'den' });
  const BIG_NUM = regionKey({ parentPath: [], slot: 'num' });
  const NEST_NUM = regionKey({ parentPath: ['den', 3], slot: 'num' });

  it('scenario 1: caret at the + — ↑ then ↓ returns to the + (big-den\'s own layer memory)', () => {
    let mem: VerticalMemory = new Map();
    const up = applyVerticalKey(env, AT_PLUS, 'up', mem);
    expect(up.fired).toBe(false);
    expect(j(up.mem.get(BIG_DEN))).toBe(j(AT_PLUS)); // the leaving region stores its spot
    const back = applyVerticalKey(env, up.caret, 'down', up.mem);
    expect(back.fired).toBe(true);
    expect(j(back.caret)).toBe(j(AT_PLUS)); // back at the + (N6/V2, unchanged)
  });

  it('scenario 2: → into the nested 3/4 then ↑↓ — the NESTED layer\'s memory wins the descent (the chain)', () => {
    // → steps onto the + glyph cell, → again dives into the nested fraction's
    // num and rests at the 3 (the fraction's horizontal interface)
    expect(j(resolveMove(env as never, AT_PLUS, 'right'))).toBe(j(node(['den', 2])));
    expect(j(resolveMove(env as never, node(['den', 2]), 'right'))).toBe(j(AT_3));
    // ↑ from the 3 stores the nested layer's own memory and climbs to the big num
    let mem: VerticalMemory = new Map();
    const up = applyVerticalKey(env, AT_3, 'up', mem);
    expect(j(up.mem.get(NEST_NUM))).toBe(j(AT_3)); // the nested num region stores
    expect(regionOf(env, up.caret)).toEqual({ parentPath: [], slot: 'num' }); // arrival in the big num
    // ↓ follows the chain into the remembered NESTED position (never the structural
    // seam-after-the-nest, never the nested denominator)
    const down = applyVerticalKey(env, up.caret, 'down', up.mem);
    expect(down.fired).toBe(true);
    expect(j(down.caret)).toBe(j(AT_3)); // "the nested layer's own memory doing its job"
  });

  it('scenario 3: ← out of the nest (the sideways exit clears it) — ↑↓ lands at the +, never a stale nested spot', () => {
    // the ← exit from the nested num reaches the + glyph cell
    const exit = resolveMove(env as never, AT_3, 'left');
    expect(j(exit)).toBe(j(node(['den', 2])));
    // ← again steps back to the 2's end (outside the structure)
    const out = resolveMove(env as never, exit!, 'left');
    expect(j(out)).toBe(j(AT_PLUS));
    // OA-vmem-nesting: the sideways exit WIPES the nested layer's memory
    const wiped = wipeSideways(env as never, AT_3, exit!, new Map([[NEST_NUM, AT_3]]));
    expect(wiped.has(NEST_NUM)).toBe(false);
    // the whole exited LAYER dies (OA-vmem-nesting: "that structure's layer
    // memory" — the nested fraction's own num and den regions)
    expect(exitedStructures(env as never, AT_3, exit!)).toEqual([
      { parentPath: ['den', 3], slot: 'num' },
      { parentPath: ['den', 3], slot: 'den' },
    ]);
    // with the nested store wiped, ↑↓ runs scenario 1's rules: back at the +
    let mem: VerticalMemory = wiped;
    const up = applyVerticalKey(env, AT_PLUS, 'up', mem);
    const down = applyVerticalKey(env, up.caret, 'down', up.mem);
    expect(down.fired).toBe(true);
    expect(j(down.caret)).toBe(j(AT_PLUS)); // "never into the stale nested spot"
  });

  it('the num→num-only chain rule: only the nested NUMERATOR\'s memory chains (never the nested denominator)', () => {
    const nestDen = tok(['den', 3, 'den'], 1); // a visited spot in the nested DENOMINATOR
    let mem: VerticalMemory = new Map([[regionKey({ parentPath: ['den', 3], slot: 'den' }), nestDen]]);
    const up = applyVerticalKey(env, AT_PLUS, 'up', mem); // stores the big-den spot, climbs
    const down = applyVerticalKey(env, up.caret, 'down', up.mem);
    // the descent does NOT dive into the remembered nested denominator — no chain (you
    // can only walk down into the nested numerator), and nothing fired: the structural
    // default would apply; the big-den store (the +) won here first
    expect(j(down.caret)).toBe(j(AT_PLUS));
  });
});

describe('4b-1 — OA-seam-caret-height: the pure anchor-selection rule', () => {
  const root = expr(sym('x'), glyph('+'), frac(num(1), num(2)), sym('y'));
  const env = envOfSeeded(root);

  it('a structure flank\'s caret anchors at its LEFT-ADJACENT element (the separator glyph; fallback: itself)', () => {
    // `x + |1/2` — normal text height behind the + (the separator glyph cell)
    expect(seamAnchorSpec(env as never, node([2], 'left'))).toEqual({ kind: 'separator', rowPath: [], index: 2 });
    // the right flank rides the STRUCTURE itself (its own height: `1+1/2|` — full)
    expect(seamAnchorSpec(env as never, node([2], 'right'))).toEqual({ kind: 'element', path: [2] });
  });

  it('the row seams: the end seam rides the last cell (left-adjacent); a bare start keeps the current element', () => {
    const endEnv = envOfSeeded(expr(sym('w'), glyph('+'), frac(num(1), num(2))));
    expect(seamAnchorSpec(endEnv as never, { kind: 'row', path: [], index: 3 })).toEqual({ kind: 'element', path: [2] });
    const startEnv = envOfSeeded(expr(frac(num(1), num(2)), glyph('+'), sym('y')));
    expect(seamAnchorSpec(startEnv as never, { kind: 'row', path: [], index: 0 })).toEqual({ kind: 'element', path: [0] });
    // the seam before a structure rides the structure itself (v2: no pending
    // null cells exist, so the old "glyph's own right edge" case is gone)
    const midEnv = envOfSeeded(expr(sym('x'), glyph('+'), frac(num(1), num(2))));
    expect(seamAnchorSpec(midEnv as never, { kind: 'row', path: [], index: 2 })).toEqual({ kind: 'element', path: [2] });
  });

  it('a paren-span flank anchors per the same rule: the left-of-`(` station rides the separator glyph', () => {
    // v2: the group is an expr wrapping paren glyph cells around the child
    const gEnv = envOfSeeded(expr(sym('x'), glyph('+'), expr(glyph('('), sym('b'), glyph(')')), sym('y')));
    expect(seamAnchorSpec(gEnv as never, node([2], 'left'))).toEqual({ kind: 'separator', rowPath: [], index: 2 });
    expect(seamAnchorSpec(gEnv as never, node([2], 'right'))).toEqual({ kind: 'element', path: [2] });
    // no left neighbor (a bare root container): the current element fallback
    const bare = envOfSeeded(frac(num(1), num(2)));
    expect(seamAnchorSpec(bare as never, node([], 'left'))).toEqual({ kind: 'element', path: [] });
  });
});

describe('4b-1 — M-04 (controller level): the after-power D5 highlights THE POWER ONLY', () => {
  const mk = (root: unknown, caret: Caret): { container: HTMLElement; controller: EditorController } => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const controller = new EditorController(container, { envelope: { v: 2, root: root as never } });
    controller.placeCaret(caret);
    container.focus();
    return { container, controller };
  };
  const key = (container: HTMLElement, k: string): void => {
    container.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  };

  it('x + a² at the right row-end: BS arms the highlight ON THE msup, and the confirm deletes ONLY the power', () => {
    const root = expr(sym('x'), glyph('+'), { type: 'pow', base: sym('a'), exp: num(2) });
    const { container, controller } = mk(root, { kind: 'row', path: [], index: 3 });
    key(container, 'Backspace');
    const painted = [...container.querySelectorAll('.integral-highlight')];
    expect(painted.length).toBe(1);
    expect(painted[0].tagName.toLowerCase()).toBe('msup'); // the power's own extent — never the math/root row
    key(container, 'Backspace');
    expect(j(controller.getEnvelope())).toBe(j({ v: 2, root: expr(sym('x'), glyph('+')) }));
  });

  it('a bare-root power keeps its after-station and D5 (4a OA-lone-root-stations)', () => {
    const root = { type: 'pow', base: sym('a'), exp: num(2) };
    const { container, controller } = mk(root, { kind: 'node', path: [], side: 'right' });
    key(container, 'Backspace');
    const painted = [...container.querySelectorAll('.integral-highlight')];
    expect(painted.length).toBe(1);
    expect(painted[0].tagName.toLowerCase()).toBe('msup');
    key(container, 'Backspace');
    expect(j(controller.getEnvelope())).toBe(j({ v: 2, root: null }));
  });
});

