// @vitest-environment jsdom
// The D5 structure highlight through the real keydown path — the transient arm
// that no test pinned before (triage bucket 3, flags "should have triggered
// highlight to delete, nothing happened" / "instead red gap got inserted").
//
// A seeded side-less caret on the glyph cell immediately after a power IS the
// seam in front of it (the recorded log's x is the same to the last decimal), so
// Backspace there runs the seam's rule: arm the red highlight on the structure
// and apply nothing. Before the fix the key deleted the glyph under the caret,
// which in the flagged document turned `b² + −4·a·c` into the illegal juxtaposed
// pair `b²·(−4·a·c)` — the red gap. The confirming BS deletes the power WITH its
// content, one op, one undo unit.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expr, glyph, num, pow, root, sym } from '../demo/builders.js';
import { envelopeOf, type Caret } from '../src/engine/index.js';
import { EditorController } from '../src/editor/controller.js';
import { stubRects } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const SEED = root(expr(pow(sym('b'), num(2)), glyph('+'), glyph('-'), num(4), glyph('*'), sym('a')));
/** The side-less node caret a click leaves on the `+` cell right after the power. */
const ON_GLYPH: Caret = { kind: 'node', path: ['radicand', 1] };

function make(): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope: { v: 2, root: SEED } });
  controller.placeCaret(ON_GLYPH);
  container.focus();
  return { controller, container };
}

const press = (container: HTMLElement, key: string): void => {
  container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};

describe('BS at a glyph caret right after a fenceless structure', () => {
  it('arms the highlight on the structure, applying and logging nothing', () => {
    const { controller, container } = make();
    const before = JSON.stringify(envelopeOf(controller.getState()));
    press(container, 'Backspace');
    const armed = container.querySelector('.integral-highlight');
    expect(armed, 'no highlight armed').not.toBeNull();
    expect(armed?.textContent, 'the highlighted element is not the power').toContain('b');
    expect(JSON.stringify(envelopeOf(controller.getState())), 'the arm applied something').toBe(before);
    expect(controller.getOpLog().entries, 'the arm logged an entry').toEqual([]);
  });

  it('deletes the structure with its content on the confirming BS, in one op', () => {
    const { controller, container } = make();
    press(container, 'Backspace'); // arm
    press(container, 'Backspace'); // confirm
    const env = envelopeOf(controller.getState());
    expect(JSON.stringify(env.root), 'the power survived the confirming BS').toBe(
      JSON.stringify(root(expr(glyph('+'), glyph('-'), num(4), glyph('*'), sym('a')))),
    );
    expect(controller.getState().caret).toEqual({ kind: 'row', path: ['radicand'], index: 0 });
    expect(controller.getOpLog().entries.length, 'the confirming BS is not one undo unit').toBe(1);
    expect(container.querySelector('.integral-highlight'), 'the highlight survived the delete').toBeNull();
  });

  it('still deletes the glyph under the caret when no structure stands left of the seam', () => {
    // `5++2`: the caret on the second `+` is the seam between the two glyphs, so
    // the key takes the cell LEFT of the seam, never the glyph under the caret.
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const controller = new EditorController(container, {
      envelope: { v: 2, root: expr(num(5), glyph('+'), glyph('+'), num(2)) },
    });
    controller.placeCaret({ kind: 'node', path: [2] });
    container.focus();
    press(container, 'Backspace');
    expect(JSON.stringify(envelopeOf(controller.getState()).root)).toBe(
      JSON.stringify(expr(num(5), glyph('+'), num(2))),
    );
  });
});
