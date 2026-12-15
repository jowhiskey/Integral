// @vitest-environment jsdom
// EditorController: full rebuild per tree change (fresh <math> instance via
// replaceChild, no child-level reuse), caret-only placement does NOT rebuild,
// apply/undo wiring, and the click handler end-to-end.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubRects } from './editor-support.js';
import { EngineError } from '../src/engine/index.js';
import { EditorController } from '../src/editor/controller.js';

afterEach(() => vi.restoreAllMocks());

const num = (value: number) => ({ type: 'num', value }) as const;
const sym = (name: string) => ({ type: 'sym', name }) as const;
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;

function make(envelope: unknown): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  container.id = 'container';
  document.body.appendChild(container);
  stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope });
  return { controller, container };
}

describe('EditorController: full rebuild per tree change', () => {

  it('caret-only placement does not rebuild the MathML and never logs', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('a'), glyph('+'), sym('b')) });
    const math = controller.getRendered()!.math;
    controller.apply({ op: 'insert', node: num(1), at: { at: 'row', path: [], index: 3 } }); // append at the row end
    const mathAfterOp = controller.getRendered()!.math;
    expect(mathAfterOp).not.toBe(math);
    const logLen = controller.getState().log.length;

    controller.placeCaret({ kind: 'row', path: [], index: 1 });
    expect(controller.getRendered()!.math).toBe(mathAfterOp); // same instance
    expect(controller.getState().caret).toEqual({ kind: 'row', path: [], index: 1 });
    expect(controller.getState().log.length).toBe(logLen);
    expect(controller.getState().root).not.toBeNull();
  });



  it('end-to-end click: dispatch on a leaf places the nearest character edge (C1, 4b-2 re-pin — was the adjacent seam)', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('a'), glyph('+'), sym('b')) });
    const stub = stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const rendered = controller.getRendered()!;
    stub.setMath({ left: 0, top: 0, width: 25, height: 10 });
    stub.syncPath(rendered, {
      '[]': { left: 0, top: 0, width: 25, height: 10 },
      '[0]': { left: 0, top: 0, width: 10, height: 10 },
      '[2]': { left: 15, top: 0, width: 10, height: 10 },
    });
    const b = rendered.elementByPath.get('[2]')!; // b is cell 2 — cell 1 is the + glyph
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 24 })); // fraction 0.9 of b (len 1) → offset 1
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [2], index: 1 });
    expect(controller.getState().log.length).toBe(0);
    expect(container.contains(rendered.math)).toBe(true);
  });
});

