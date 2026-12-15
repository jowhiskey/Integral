// @vitest-environment jsdom
// Session-3 click work, ported to v2: in-token click targets (clicking within a
// number's glyph extent in an expr row places the in-token caret at the nearest
// character boundary), paren-glyph click-to-exit (a click on a paren glyph cell
// places the caret at the flanking row seam — just right of a close paren in v2),
// the in-token caret overlay anchor, and a click→type merge integration. All
// with stubbed rects; placement never logs.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import type { Caret } from '../src/engine/index.js';
import { caretFromHit } from '../src/editor/click.js';
import { caretAnchor } from '../src/editor/caret-overlay.js';
import { EditorController } from '../src/editor/controller.js';
import { buildMathML } from '../src/editor/mathml-dom.js';
import { stubRects, type Rect, type RectStub } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const sym = (name: string): NodeJson => ({ type: 'sym', name });
const num = (value: number): NodeJson => ({ type: 'num', value });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });

interface Fixture {
  controller: EditorController;
  container: HTMLDivElement;
  stub: RectStub;
  el: (path: string) => Element;
}

function fixture(envelope: unknown, byPath: Record<string, Rect>): Fixture {
  const container = document.createElement('div');
  container.id = 'container';
  document.body.appendChild(container);
  const stub = stubRects({ container: { left: 100, top: 50, width: 300, height: 40 } });
  stub.setMath({ left: 100, top: 50, width: 300, height: 40 });
  const controller = new EditorController(container, { envelope });
  stub.syncPath(controller.getRendered()!, byPath);
  controller.updateCaret();
  return { controller, container, stub, el: (path: string) => controller.getRendered()!.elementByPath.get(path)! };
}

const click = (el: Element, clientX: number): void => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX }));
};

const row = (index: number, path: (number | string)[] = []): Caret => ({ kind: 'row', path, index });
const node = (path: (number | string)[] = []): Caret => ({ kind: 'node', path });
const token = (path: (number | string)[], index: number): Caret => ({ kind: 'token', path, index });

describe('in-token click targets (number glyph in an expr row)', () => {
  // 12 + b: cells [0]=12, [1]='+', [2]=b; row mrow [0,30), num cell [0,10), b [15,25)
  const env = { v: 2, root: expr(num(12), glyph('+'), sym('b')) };
  const layout: Record<string, Rect> = {
    '[]': { left: 0, top: 0, width: 30, height: 10 },
    '[0]': { left: 0, top: 0, width: 10, height: 10 },
    '[2]': { left: 15, top: 0, width: 10, height: 10 },
  };
  const mk = () => fixture(env, layout);

  it('click x within the number’s extent → the in-token caret at the nearest character boundary', () => {
    const f = mk();
    click(f.el('[0]'), 2); // fraction 0.2 of len 2 → round(0.4) = 0
    expect(f.controller.getState().caret).toEqual(token([0], 0));
    click(f.el('[0]'), 7); // fraction 0.7 → round(1.4) = 1
    expect(f.controller.getState().caret).toEqual(token([0], 1));
    click(f.el('[0]'), 9); // fraction 0.9 → round(1.8) = 2 = len
    expect(f.controller.getState().caret).toEqual(token([0], 2));
    expect(f.controller.getState().log.length).toBe(0); // placement never logs
  });

  it('a symbol leaf clicks character-wise too (C1 nearest-edge, 4b-2 re-pin — was the row seam)', () => {
    const f = mk();
    click(f.el('[2]'), 17); // fraction 0.2 of b (len 1) → offset 0
    expect(f.controller.getState().caret).toEqual(token([2], 0));
    click(f.el('[2]'), 24); // fraction 0.9 → offset 1
    expect(f.controller.getState().caret).toEqual(token([2], 1));
  });

  it('click → type a digit merges at the clicked offset (one key = one op = one log entry)', () => {
    const f = mk();
    containerFocus(f.container);
    click(f.el('[0]'), 7); // token([0], 1) — between '1' and '2'
    expect(f.controller.getState().caret).toEqual(token([0], 1));
    press(f.container, '5');
    expect(JSON.stringify(f.controller.getEnvelope().root)).toBe(
      JSON.stringify(expr(num(152), glyph('+'), sym('b'))),
    );
    expect(f.controller.getState().caret).toEqual(token([0], 2)); // caret advanced in-token
    expect(f.controller.getState().log.length).toBe(1);
  });

  it('caretFromHit pure pins: num-in-row → token caret; sym/num leaves → character-wise everywhere (4b-2 C1 re-pin, supersedes the slot/root node-caret pins)', () => {
    expect(caretFromHit(env as Envelope, { kind: 'node', path: [0], fraction: 0.25 })).toEqual(token([0], 1)); // round(0.5)=1... len 2 → round(0.25*2)=round(0.5)=1 (0.5 rounds up)
    expect(caretFromHit(env as Envelope, { kind: 'node', path: [0], fraction: 0.24 })).toEqual(token([0], 0));
    expect(caretFromHit(env as Envelope, { kind: 'node', path: [2], fraction: 0.9 })).toEqual(token([2], 1)); // sym leaf: offset len (C1)
    const slotEnv: Envelope = { v: 2, root: { type: 'frac', num: null, den: num(2) } };
    // slot leaf → character-wise in the slot's content (C1; the session-3 slot node-caret inconsistency is superseded)
    expect(caretFromHit(slotEnv, { kind: 'node', path: ['den'], fraction: 0.9 })).toEqual(token(['den'], 1));
    expect(caretFromHit(slotEnv, { kind: 'node', path: ['den'], fraction: 0.1 })).toEqual(token(['den'], 0));
    expect(caretFromHit({ v: 2, root: num(7) }, { kind: 'node', path: [], fraction: 0.9 })).toEqual(token([], 1)); // root leaf → in-token end
  });
});

describe('paren-glyph click-to-exit (v2: the parens are glyph cells; their clicks map to the flanking row seams)', () => {
  // (a+b) + c: cells [0]='(', [1]=a, [2]='+', [3]=b, [4]=')', [5]='+', [6]=c
  // row [0,40), parens [0,4) and [16,20), a [4,11), + [11,16)?? — keep it simple:
  const env = {
    v: 2,
    root: expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), glyph('+'), sym('c')),
  };
  const layout: Record<string, Rect> = {
    '[]': { left: 0, top: 0, width: 40, height: 10 },
    '[0]': { left: 0, top: 0, width: 4, height: 10 },
    '[1]': { left: 4, top: 0, width: 7, height: 10 },
    '[3]': { left: 11, top: 0, width: 7, height: 10 },
    '[4]': { left: 18, top: 0, width: 4, height: 10 },
    '[6]': { left: 30, top: 0, width: 10, height: 10 },
  };
  const mk = () => fixture(env, layout);

  it('a click on the close-paren cell → the seams flanking it: left half → the content-end seam, right half → the after-paren seam (v2\'s after-fence station)', () => {
    const f = mk();
    click(f.el('[4]'), 19); // fraction 0.25 of the ')' cell → left half → row 4 (before the glyph)
    expect(f.controller.getState().caret).toEqual(row(4));
    click(f.el('[4]'), 21); // fraction 0.75 → right half → row 5 (after the ')' — the after-paren station)
    expect(f.controller.getState().caret).toEqual(row(5));
    expect(f.controller.getState().log.length).toBe(0);
  });

  it('the open-paren cell mirrors it: left half → the row-start seam, right half → the content-start seam; middle row clicks dive to the nearest flow end', () => {
    const f = mk();
    click(f.el('[0]'), 1); // fraction 0.25 → left half → row 0 (the row start)
    expect(f.controller.getState().caret).toEqual(row(0));
    click(f.el('[0]'), 3); // fraction 0.75 → right half → row 1 (after the '(')
    expect(f.controller.getState().caret).toEqual(row(1));
    click(f.el('[]'), 12); // fraction 0.3 → not an edge zone → dive left end: the row's left border cell IS the '(' glyph (a leaf node caret)
    expect(f.controller.getState().caret).toEqual({ kind: 'node', path: [0] });
    click(f.el('[]'), 30); // fraction 0.75 → dive right end — c's in-token end
    expect(f.controller.getState().caret).toEqual({ kind: 'token', path: [6], index: 1 });
  });

  it('caretFromHit pure pins: edge zones → the container’s own edge station (edgeStation) first, exitStation only as fallback (4b-2 C1 re-pin, v2 paths)', () => {
    // a root row at 0.9: the row-root's canonical border station — b's in-token end
    const rowEnv: Envelope = { v: 2, root: expr(sym('a'), glyph('+'), sym('b')) };
    expect(caretFromHit(rowEnv, { kind: 'node', path: [], fraction: 0.9 })).toEqual({ kind: 'token', path: [2], index: 1 });
    // a nested expr row inside a slot: rows are not flankable — no own edge
    // station, the click exits to the frac's border station node([],'right')
    // (4b-2: edgeStation defers to exitStation exactly like the engine's climb)
    const fracEnv: Envelope = {
      v: 2,
      root: { type: 'frac', num: expr(sym('a'), glyph('+'), sym('b')), den: sym('c') },
    };
    expect(caretFromHit(fracEnv, { kind: 'node', path: ['num'], fraction: 0.9 })).toEqual({ kind: 'node', path: [], side: 'right' });
    // a flankable STRUCTURE in a slot IS flankable: its edge zone resolves to the
    // slot-boundary flank node(['den'],'right') (OA-fence-flank), one spot inside
    // the frac's border
    const powEnv: Envelope = {
      v: 2,
      root: { type: 'frac', num: sym('a'), den: { type: 'pow', base: sym('b'), exp: num(2) } },
    };
    expect(caretFromHit(powEnv, { kind: 'node', path: ['den'], fraction: 0.9 })).toEqual({ kind: 'node', path: ['den'], side: 'right' });
  });
});

describe('in-token caret overlay anchor (stubbed rects)', () => {
  it('token caret anchors at left + index/len of the number’s extent; the END twin of a legal-pair seam paints midway', () => {
    // 123 + b — cells [0]=123, [1]='+', [2]=b
    const env: Envelope = { v: 2, root: expr(num(123), glyph('+'), sym('b')) };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.syncPath(rendered, {
      '[0]': { left: 10, top: 5, width: 30, height: 12 },
      '[1]': { left: 45, top: 5, width: 5, height: 12 },
    });
    expect(caretAnchor(env, token([0], 0), rendered)).toEqual({ x: 10, y: 5, height: 12 });
    expect(caretAnchor(env, token([0], 1), rendered)).toEqual({ x: 20, y: 5, height: 12 });
    // index = len with a legal pair to the right (the '+' glyph never seams):
    // the twin paints MID-WAY between cell 0's right edge (40) and cell 1's left (45)
    expect(caretAnchor(env, token([0], 3), rendered)).toEqual({ x: 42.5, y: 5, height: 12 });
    // invalid token caret → null (caller hides the div)
    expect(caretAnchor(env, token([0], 4), rendered)).toBe(null);
  });

  it('the controller overlay div positions at the in-token anchor (container-relative)', () => {
    const container = document.createElement('div');
    container.id = 'container';
    document.body.appendChild(container);
    const stub = stubRects({ container: { left: 100, top: 50, width: 300, height: 40 } });
    stub.setMath({ left: 100, top: 50, width: 300, height: 40 });
    const env = { v: 2, root: expr(num(12), glyph('+'), sym('b')) };
    const controller = new EditorController(container, { envelope: env });
    container.focus(); // OA-caret-focus re-pin (rec-mwes87dv-3): the caret paints only while focused
    stub.syncPath(controller.getRendered()!, { '[0]': { left: 100, top: 52, width: 20, height: 10 } });
    controller.placeCaret(token([0], 1));
    const caretDiv = container.querySelector('.integral-caret') as HTMLElement;
    expect(caretDiv.style.left).toBe('10px'); // 100 + 1/2*20 − 100
    expect(caretDiv.style.top).toBe('2px');
    expect(caretDiv.style.height).toBe('10px');
    expect(caretDiv.style.display).toBe('block');
  });
});

// ——— small local key helpers (the full press() harness lives in editor-keyboard) ———

function containerFocus(container: HTMLElement): void {
  container.focus();
}

function press(container: HTMLElement, key: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  container.dispatchEvent(ev);
  return ev;
}
