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

describe('noop classifier — prod-safe default + install/detach', () => {
  it('with no classifier installed, reportNoop is inert (no throw, no observer)', () => {
    expect(() => {
      reportNoop('silent');
      reportNoop('gate', 'contract-rejected');
      reportNoop('rule', 'caret-invalid');
    }).not.toThrow();
  });

  it('an installed classifier receives events (rule omitted when absent); null detaches', () => {
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    reportNoop('silent');
    reportNoop('rule', 'validation');
    expect(events).toEqual([{ cls: 'silent' }, { cls: 'rule', rule: 'validation' }]);
    setNoopClassifier(null);
    reportNoop('silent');
    expect(events).toHaveLength(2); // detached: nothing more
  });

  it('noopReportCount counts every report — the no-double-report signal for wrapping swallow points', () => {
    const before = noopReportCount();
    reportNoop('silent');
    reportNoop('gate', 'contract-rejected');
    expect(noopReportCount()).toBe(before + 2);
  });
});

describe('gate — the pow-base contract gate in policy.ts (ruling 8)', () => {
  it('typeToken a glyph inside the pow base token (would split it into an unfenced multi-unit base) returns the SAME state and reports exactly one gate event', () => {
    const seed = at(powXY, tokc(['base'], 1));
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    const next = typeToken(seed, plus);
    expect(next).toBe(seed); // defined no-op: the same state object back, nothing logged
    expect(seed.log.length).toBe(0);
    expect(events).toEqual([{ cls: 'gate', rule: 'contract-rejected' }]);
  });
});

describe('controller swallow points', () => {
  it('same-caret movement reports silent (ArrowLeft and Home on the empty formula)', () => {
    const { controller, container } = makeController(null);
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, 'ArrowLeft');
    press(container, 'Home');
    expect(events).toEqual([{ cls: 'silent' }, { cls: 'silent' }]);
    expect(controller.getState().caret).toEqual({ kind: 'empty' });
  });

  it('same-state typing reports silent (`,` on the empty formula — a plain defined no-op, nothing logged)', () => {
    const { controller, container } = makeController(null);
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, ',');
    expect(events).toEqual([{ cls: 'silent' }]);
    expect(controller.getState().log.length).toBe(0); // nothing logged
    expect(controller.getEnvelope().root).toBeNull(); // tree unchanged
  });

  it('lone-root pow base@0 + digit is a GATE no-op (would-be unfenced multi-unit base) — reported once, not re-classified silent', () => {
    const { controller, container } = makeController(pow(sym('x'), num(2)));
    controller.placeCaret(tokc(['base'], 0));
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, '5');
    expect(events).toEqual([{ cls: 'gate', rule: 'contract-rejected' }]);
    expect(controller.getState().log.length).toBe(0);
  });

  it('gate via the keyboard reports gate ONCE — the same-state typeKey branch does not add a silent report on top', () => {
    const { controller, container } = makeController(powXY);
    controller.placeCaret(tokc(['base'], 1));
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, '+');
    expect(events).toEqual([{ cls: 'gate', rule: 'contract-rejected' }]); // exactly one event
    expect(controller.getState().log.length).toBe(0);
  });

  it('rule — typing past the fromJSON depth budget is a rule/validation no-op (classified + lastRejection, tree unchanged)', () => {
    const { controller, container } = makeController(null);
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, '2');
    const logLenBefore = controller.getState().log.length;
    // `^` nests one pow per keypress into the exponent slot (a paren is a flat
    // glyph cell in an expr, no depth) — each press is its own undo unit
    for (let i = 0; i < 130; i += 1) press(container, '^');
    const ruleEvents = events.filter((e) => e.cls === 'rule');
    expect(ruleEvents.length).toBeGreaterThan(0);
    expect(ruleEvents.every((e) => e.rule === 'validation')).toBe(true);
    expect(events.every((e) => e.cls === 'rule')).toBe(true); // no silent/gate noise from the run
    expect(controller.getLastRejection()).not.toBeNull(); // session-5 rider readout still works
    // the tree stopped growing at the budget: further powers changed nothing
    const logLenAfter = controller.getState().log.length;
    expect(logLenAfter).toBeGreaterThan(logLenBefore);
    const depthAtLimit = JSON.stringify(controller.getEnvelope()).length;
    for (let i = 0; i < 10; i += 1) press(container, '^');
    expect(JSON.stringify(controller.getEnvelope()).length).toBe(depthAtLimit);
  });

  it('a successful key after a no-op reports nothing — the classifier only fires at swallow points', () => {
    const { container } = makeController(null);
    const events: NoopEvent[] = [];
    setNoopClassifier((e) => events.push(e));
    press(container, '5'); // real insert
    expect(events).toEqual([]);
  });
});
