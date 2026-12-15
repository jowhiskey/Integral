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

