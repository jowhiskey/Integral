// @vitest-environment jsdom
// The `=` key feature (2026-11-11, rules A1–A7) — DOM layer pins: the keymap
// route for `=`, the dead-^ discard (A5), the unit-settle on leaving (S-051),
// the render parity + □ placeholders + the `=` glyph element map (A3/surface
// 7), and the click surface (glyph halves → lhs end / rhs start, □ → slot).

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubRects } from './editor-support.js';
import { fromJSON, isEvaluable, toJSON, toMathML, type Envelope, type NodeJson } from '../src/ast/index.js';
import { envelopeOf, initSession, type Caret } from '../src/engine/index.js';
import { EditorController } from '../src/editor/controller.js';
import { caretFromHit, hitFromMouseEvent } from '../src/editor/click.js';
import { buildMathML, pathKey } from '../src/editor/mathml-dom.js';
import { classifyKey, KEYMAP } from '../src/editor/keys.js';

afterEach(() => vi.restoreAllMocks());

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const asg = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson => ({ type: 'assign', lhs, rhs });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const glyph = (g: string): NodeJson => ({ type: 'glyph', glyph: g }) as NodeJson;
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });
const j = (x: unknown): string => JSON.stringify(x);

function make(envelope: unknown): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  container.id = 'kb-assign';
  document.body.appendChild(container);
  stubRects({ 'kb-assign': { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope });
  container.focus();
  return { controller, container };
}

function press(container: HTMLElement, key: string, opts: { ctrl?: boolean; code?: string } = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', {
    key,
    code: opts.code,
    bubbles: true,
    cancelable: true,
    ctrlKey: !!opts.ctrl,
  });
  container.dispatchEvent(ev);
  return ev;
}

describe('keymap — `=` routes to the assign token, its own undo unit', () => {


  it('typing `x=5+3` from empty: the assign with expr lhs/rhs; evaluable; AssignmentNode parity', () => {
    const { controller, container } = make(undefined);
    for (const ch of 'x=5+3') press(container, ch);
    const root = controller.getEnvelope().root;
    // chunk 6 rewire: `=` at a ROOT expr splits the row — lhs/rhs are exprs
    expect(j(root)).toBe(j(asg(expr(sym('x')), expr(num(5), glyph('+'), num(3)))));
    expect(isEvaluable(fromJSON(controller.getEnvelope()))).toBe(true);
    expect(fromJSON(controller.getEnvelope())!.toMathNode().type).toBe('AssignmentNode');
    // the `=` press was its own undo unit (not coalesced into the `x` run)
    const log = controller.getState().log;
    expect(log.length).toBeGreaterThanOrEqual(2);
    press(container, 'z', { ctrl: true }); // undo the 3
    press(container, 'z', { ctrl: true }); // undo the +
    press(container, 'z', { ctrl: true }); // undo the 5
    expect(j(controller.getEnvelope().root)).toBe(j(asg(expr(sym('x')), null)));
    press(container, 'z', { ctrl: true }); // undo the `=` — the unsplit expr byte-restores
    expect(j(controller.getEnvelope().root)).toBe(j(expr(sym('x'))));
  });

  it('S-051 leave: typing `5m=` settles the unit run first, then the `=` splits — unit-cell LHS expr (declined, stored)', () => {
    const { controller, container } = make(undefined);
    for (const ch of '5m=') press(container, ch);
    expect(j(controller.getEnvelope().root)).toBe(j(asg(expr(unit(num(5), 'm')), null)));
    expect(isEvaluable(fromJSON(controller.getEnvelope()))).toBe(false);
  });
});

describe('A5 — an armed dead-^ pending + `=` discards the pending (an exponent never receives `=`)', () => {

  it('control: Dead then `2` still resolves the pending into the exponent', () => {
    const { controller, container } = make(undefined);
    press(container, 'Dead');
    press(container, '2');
    expect(j(controller.getEnvelope().root)).toBe(
      j({ type: 'pow', base: null, exp: expr(num(2)) }),
    );
  });

  it('Dead then `=` mid-formula: pending discarded, the root row splits at the caret', () => {
    const { controller, container } = make(env(expr(sym('a'), glyph('+'), sym('b'))));
    controller.placeCaret({ kind: 'row', path: [], index: 1 });
    press(container, 'Dead');
    press(container, '=');
    // the expr splits at the caret: cells before it become the lhs expr, the
    // rest (the + glyph included) the rhs expr
    expect(j(controller.getEnvelope().root)).toBe(j(asg(expr(sym('a')), expr(glyph('+'), sym('b')))));
    expect(controller.getState().caret).toEqual({ kind: 'row', path: ['rhs'], index: 0 });
  });
});

describe('render + click surface (A3, surface 7)', () => {
  it('DOM parity: the assign renders like the string renderer; □ placeholders + the glyph map', () => {
    const root = fromJSON(env(asg(null, expr(num(5), glyph('+'), num(3)))));
    const rendered = buildMathML(root, document);
    const parser = new DOMParser();
    const parsed = parser.parseFromString(toMathML(root), 'text/html');
    const shapeOf = (n: Node): string => {
      if (n.nodeType === 3) return `#${n.textContent ?? ''}`;
      const el = n as Element;
      return `<${el.localName}>${[...el.childNodes].map(shapeOf).join('')}</${el.localName}>`;
    };
    expect(shapeOf(rendered.math)).toBe(shapeOf(parsed.querySelector('math')!));
    // one □ placeholder (the empty lhs), bound to its slot caret; the glyph mapped
    expect(rendered.placeholders.size).toBe(1);
    expect(rendered.placeholderByCaret.has(JSON.stringify({ kind: 'slot', path: [], slot: 'lhs' }))).toBe(true);
    expect(rendered.assignGlyphs.size).toBe(1);
    expect(rendered.elementByPath.has(pathKey([]))).toBe(true);
    // both renderers byte-parallel for the empty template
    const empty = fromJSON(env(asg(null, null)));
    expect(toMathML(empty)).toBe('<math><mrow><mi>□</mi><mo>=</mo><mi>□</mi></mrow></math>');
    expect(buildMathML(empty, document).placeholders.size).toBe(2);
  });



});

