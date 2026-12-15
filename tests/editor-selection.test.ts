// @vitest-environment jsdom
// EditorController selection surface: getSelectionState / setSelectionState /
// reset(envelope, selection?). SelectionState IS the engine Caret value (plain
// JSON data). Pins: the read returns a decoupled snapshot; set restores any
// caret kind exactly, never logs, and rejects invalid selections with the
// typed EngineError('caret-invalid') leaving the live state untouched; reset
// validates the optional selection against the NEW document before touching
// live state (validate-first, same as the envelope gate) and places the caret
// exactly; omitted selection = mount-equivalent caret; undo restores the
// pre-edit selection and redo the post-edit one; typing after a restored
// selection continues at the caret.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubRects } from './editor-support.js';
import { ValidationError } from '../src/ast/validation.js';
import { EngineError, type Caret, type Path, type SlotName } from '../src/engine/index.js';
import { EditorController, type EditorControllerOptions, type SelectionState } from '../src/editor/controller.js';

afterEach(() => vi.restoreAllMocks());

const num = (value: number) => ({ type: 'num', value }) as const;
const sym = (name: string) => ({ type: 'sym', name }) as const;
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;
const frac = (n: unknown, d: unknown) => ({ type: 'frac', num: n, den: d }) as const;
const j = (x: unknown): string => JSON.stringify(x);

const nod = (path: Path, side?: 'left' | 'right'): Caret => ({ kind: 'node', path, side });
const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
const sl = (path: Path, slot: SlotName): Caret => ({ kind: 'slot', path, slot });
const tok = (path: Path, index: number): Caret => ({ kind: 'token', path, index });

const EMPTY = { v: 2, root: null };
const SEED_A = { v: 2, root: expr(sym('a'), glyph('+'), sym('b')) };
const SEED_B = { v: 2, root: frac(num(1), num(2)) };
const SEED_PEND = { v: 2, root: frac(num(1), null) };
const NUM12 = { v: 2, root: num(12) };

function make(
  envelope: unknown,
  options: Omit<EditorControllerOptions, 'envelope'> = {},
): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  container.id = 'container';
  document.body.appendChild(container);
  stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope, ...options });
  return { controller, container };
}

function press(container: HTMLElement, key: string): void {
  container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

const catchErr = (fn: () => void): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};


describe('reset(envelope, selection?) — the selection restores into the reseeded document', () => {


  it('an invalid selection throws EngineError(\'caret-invalid\') with the live content untouched (validate-first, like the envelope gate)', () => {
    const { controller } = make(SEED_A);
    controller.apply({ op: 'insert', node: num(7), at: { at: 'row', path: [], index: 2 } });
    const stateBefore = controller.getState();
    const envBefore = j(controller.getEnvelope());
    const bad: [string, SelectionState][] = [
      ['empty on a non-empty document', { kind: 'empty' }],
      // valid in the live tree (expr[a,+,7,b] — index 3 = before b), unresolvable in the frac target
      ['row caret valid live, not in the new document', rowc([], 3)],
      ['garbage', 42 as never],
    ];
    for (const [label, sel] of bad) {
      const e = catchErr(() => controller.reset(SEED_B, sel));
      expect(e, label).toBeInstanceOf(EngineError);
      expect((e as EngineError).code, label).toBe('caret-invalid');
      expect(controller.getState(), label).toBe(stateBefore); // nothing half-applied
      expect(j(controller.getEnvelope()), label).toBe(envBefore);
      expect(controller.getState().log.length, label).toBe(1);
    }
    // the envelope gate still fires first: a bad envelope + a valid selection rejects as ValidationError
    const e2 = catchErr(() => controller.reset({ v: 1, root: null }, rowc([], 0)));
    expect(e2).toBeInstanceOf(ValidationError);
    expect(controller.getState()).toBe(stateBefore);
    // a valid reset with a valid selection still lands afterwards
    controller.reset(SEED_B, nod([], 'right'));
    expect(controller.getState().caret).toEqual(nod([], 'right'));
    expect(j(controller.getEnvelope().root)).toBe(j(SEED_B.root));
  });

  it('typing after a restored selection continues at the caret (setSelectionState and reset paths)', () => {
    // in-token restore: 12 with the caret at offset 1 — "3" glues at the offset → 132, caret advances to 2
    const a = make(NUM12);
    a.controller.setSelectionState(tok([], 1));
    a.container.focus();
    press(a.container, '3');
    expect(j(a.controller.getEnvelope().root)).toBe(j(num(132)));
    expect(a.controller.getState().caret).toEqual(tok([], 2));
    expect(a.controller.getState().log.length).toBe(1);

    // reset path: same continuation after reset(NUM12, token offset 1)
    const b = make(SEED_A);
    b.controller.reset(NUM12, tok([], 1));
    b.container.focus();
    press(b.container, '3');
    expect(j(b.controller.getEnvelope().root)).toBe(j(num(132)));
    expect(b.controller.getState().caret).toEqual(tok([], 2));

    // row restore: reset(SEED_A, row offset 0) — "5" splices a fresh num cell at the caret (plain juxtaposition, no implicit op row), caret follows the inserted token
    const c = make(NUM12);
    c.controller.reset(SEED_A, rowc([], 0));
    c.container.focus();
    press(c.container, '5');
    expect(j(c.controller.getEnvelope().root)).toBe(j(expr(num(5), sym('a'), glyph('+'), sym('b'))));
    expect(c.controller.getState().caret).toEqual(tok([0], 1));
  });
});

describe('undo/redo carry the selection (controller level)', () => {
  it('undo restores the pre-edit selection, redo the post-edit one', () => {
    const { controller, container } = make(SEED_A);
    controller.placeCaret(rowc([], 0));
    const before = controller.getSelectionState();
    expect(j(before)).toBe(j(rowc([], 0)));
    container.focus();
    press(container, '5'); // splices a fresh num cell at the caret (juxtaposition is plain adjacency)
    const after = controller.getSelectionState();
    expect(j(after)).toBe(j(tok([0], 1)));
    expect(j(after)).not.toBe(j(before));

    controller.undo();
    expect(j(controller.getEnvelope().root)).toBe(j(SEED_A.root));
    expect(controller.getSelectionState()).toEqual(before); // the belonging pre-edit selection is restored
    expect(j(controller.getSelectionState())).toBe(j(rowc([], 0)));

    controller.redo();
    expect(controller.getSelectionState()).toEqual(after); // redo replays the post-edit selection byte-exactly
    expect(j(controller.getSelectionState())).toBe(j(tok([0], 1)));
    expect(j(controller.getEnvelope().root)).toBe(j(expr(num(5), sym('a'), glyph('+'), sym('b'))));
  });


});
