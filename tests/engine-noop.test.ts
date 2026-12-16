// Engine no-op classification (dogfood loop v2, chunk F, 2026-12-14): the
// injectable, prod-safe hook (src/engine/noop.ts) and its swallow-point call
// sites — the pow-base contract gate in policy.ts (gate), the controller's
// typeKey rejections (rule) and same-state return (silent, never
// double-reporting a gate), and same-caret movement / Home-End (silent).
// v2 (expr-node rework): the gate pin is the ruling-8 pow-base rule — typing a
// glyph inside a pow's base token would split the base into an unfenced
// multi-unit expr, which the reducer backstops as contract-rejected.
// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubRects } from './editor-support.js';
import type { Caret, NodeJson } from '../src/ast/index.js';
import { EditorController } from '../src/editor/controller.js';
import {
  initSession,
  noopReportCount,
  reportNoop,
  setNoopClassifier,
  typeToken,
  type EditingState,
  type NoopEvent,
  type TypedToken,
} from '../src/engine/index.js';

afterEach(() => {
  setNoopClassifier(null);
  vi.restoreAllMocks();
});

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const pow = (base: NodeJson | null, exp: NodeJson | null): NodeJson => ({ type: 'pow', base, exp });
const tokc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });

const plus: TypedToken = { t: 'operator', fn: 'add' };
const digit5: TypedToken = { t: 'leaf', node: num(5) };

/** A seeded session with the caret placed (unlogged, host-style). */
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });

/** A lone pow whose base is a two-char symbol — typing a glyph inside the base
 *  token would split it into an unfenced multi-unit expr base (ruling 8). */
const powXY: NodeJson = pow(sym('xy'), num(2));

function makeController(root: NodeJson | null): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  container.id = 'container';
  document.body.appendChild(container);
  stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope: { v: 2, root } });
  container.focus(); // the keydown handler acts only while the root is focused
  return { controller, container };
}

const press = (container: HTMLElement, key: string): void => {
  container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};



describe('controller swallow points', () => {


  it('lone-root pow base@0 + digit is a GATE no-op (would-be unfenced multi-unit base) — reported once, not re-classified silent', () => {
    const { controller, container } = makeController(pow(sym('x'), num(2)));
    controller.placeCaret(tokc(['base'], 0));
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, '5');
    expect(events).toEqual([{ cls: 'gate', rule: 'contract-rejected' }]);
    expect(controller.getState().log.length).toBe(0);
  });



});
