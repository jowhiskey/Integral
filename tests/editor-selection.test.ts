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

describe('getSelectionState / setSelectionState — round-trip and snapshot decoupling', () => {
  it('the read returns a JSON-round-trip snapshot of the live caret, decoupled from the session', () => {
    const { controller } = make(SEED_A);
    const snap = controller.getSelectionState();
    expect(j(snap)).toBe(j(controller.getState().caret)); // equal content…
    expect(snap).not.toBe(controller.getState().caret); // …but not the live object
    expect(j(JSON.parse(j(snap)))).toBe(j(snap)); // plain JSON data
    // later movement does not mutate a snapshot already taken
    controller.placeCaret(rowc([], 0));
    expect(j(snap)).toBe(j(tok([2], 1))); // the SEED_A mount caret (row end = last cell's in-token end; cell 1 is the + glyph)
    expect(j(controller.getState().caret)).toBe(j(rowc([], 0)));
  });

  it('setSelectionState restores the snapshot exactly, fires the caret + state callbacks, and never logs', () => {
    let caretEvents = 0;
    let stateEvents = 0;
    let lastCaret: Caret | null = null;
    const { controller } = make(SEED_A, {
      onCaretChange: (c) => {
        caretEvents++;
        lastCaret = c;
      },
      onStateChange: () => stateEvents++,
    });
    controller.placeCaret(rowc([], 0));
    expect(caretEvents).toBe(1);
    expect(stateEvents).toBe(1);
    const snap = controller.getSelectionState();
    controller.setSelectionState(snap);
    expect(j(controller.getState().caret)).toBe(j(snap));
    expect(j(controller.getSelectionState())).toBe(j(snap));
    expect(controller.getState().log).toEqual([]); // movement/restore never logs
    expect(caretEvents).toBe(2);
    expect(j(lastCaret)).toBe(j(snap));
    expect(stateEvents).toBe(2);
  });

  it('setSelectionState restores every caret kind exactly (never a log entry)', () => {
    const cases: [unknown, SelectionState][] = [
      [EMPTY, { kind: 'empty' }],
      [SEED_A, rowc([], 0)],
      [SEED_A, rowc([], 2)],
      [SEED_A, nod([])],
      [SEED_A, { kind: 'row', path: [], index: 2, boundary: true }], // the additive boundary flag rides along
      [SEED_PEND, sl([], 'den')],
      [SEED_B, nod([], 'right')],
      [SEED_B, nod(['num'])],
      [NUM12, tok([], 1)],
    ];
    for (const [envelope, sel] of cases) {
      const { controller } = make(envelope);
      controller.setSelectionState(sel);
      expect(controller.getState().caret, j(sel)).toEqual(sel); // placed exactly
      expect(controller.getSelectionState(), j(sel)).toEqual(sel);
      expect(controller.getState().log).toEqual([]);
      expect(controller.getState().redo).toEqual([]);
    }
  });

  it('invalid selections throw the typed EngineError(\'caret-invalid\') and leave the live state untouched', () => {
    let stateEvents = 0;
    const { controller } = make(SEED_A, { onStateChange: () => stateEvents++ });
    const stateBefore = controller.getState();
    const envBefore = j(controller.getEnvelope());
    const bad: [string, SelectionState][] = [
      ['empty on a non-empty tree', { kind: 'empty' }],
      ['slot not owned by the node', sl([], 'den')],
      ['row index out of range', rowc([], 9)],
      ['path leaving the tree', nod(['bogus' as never])],
      ['token on a non-token node', tok([], 1)],
      ['garbage (not a caret value)', 'nope' as never],
      ['null', null as never],
    ];
    for (const [label, sel] of bad) {
      const e = catchErr(() => controller.setSelectionState(sel));
      expect(e, label).toBeInstanceOf(EngineError);
      expect((e as EngineError).code, label).toBe('caret-invalid');
      expect(controller.getState(), label).toBe(stateBefore); // the live state object is untouched
      expect(j(controller.getEnvelope()), label).toBe(envBefore);
      expect(controller.getState().log, label).toEqual([]);
    }
    expect(stateEvents).toBe(0); // a rejected restore fires nothing
  });
});

describe('reset(envelope, selection?) — the selection restores into the reseeded document', () => {
  it('places the caret at exactly the given selection for every caret kind (and the empty formula), with a fresh session', () => {
    let changes = 0;
    const { controller } = make(NUM12, { onStateChange: () => changes++ });
    const cases: [unknown, SelectionState][] = [
      [EMPTY, { kind: 'empty' }],
      [SEED_A, rowc([], 0)],
      [SEED_A, rowc([], 2)],
      [SEED_A, { kind: 'row', path: [], index: 2, boundary: true }],
      [SEED_PEND, sl([], 'den')],
      [SEED_B, nod([], 'right')],
      [SEED_B, nod(['num'])],
      [NUM12, tok([], 1)],
    ];
    for (const [envelope, sel] of cases) {
      controller.reset(envelope, sel);
      expect(controller.getState().caret, j(sel)).toEqual(sel); // placed exactly
      expect(controller.getSelectionState(), j(sel)).toEqual(sel);
      expect(j(controller.getEnvelope())).toBe(j({ v: 2, root: (envelope as { root: unknown }).root }));
      expect(controller.getState().log).toEqual([]); // fresh session: nothing to undo
      expect(controller.getState().redo).toEqual([]);
    }
    expect(changes).toBe(cases.length); // one onStateChange per reset
  });

  it('omitted selection keeps the mount-equivalent initial caret of the new document (unchanged behavior)', () => {
    const { controller } = make(NUM12);
    controller.reset(SEED_A);
    expect(controller.getState().caret).toEqual(tok([2], 1));
    expect(controller.getState().caret).toEqual(make(SEED_A).controller.getState().caret); // identical to a fresh mount
    controller.reset(SEED_PEND);
    expect(controller.getState().caret).toEqual(sl([], 'den'));
    controller.reset();
    expect(controller.getState().caret).toEqual({ kind: 'empty' });
    expect(j(controller.getEnvelope())).toBe(j(EMPTY));
  });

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

  it('the empty-formula selection round-trips through undo/redo', () => {
    const { controller, container } = make(EMPTY);
    const before = controller.getSelectionState();
    expect(before).toEqual({ kind: 'empty' });
    container.focus();
    press(container, '5');
    const after = controller.getSelectionState();
    expect(j(after)).toBe(j(tok([0], 1))); // the typed 5's in-token end in the expr cell
    expect(j(controller.getEnvelope().root)).toBe(j(expr(num(5))));

    controller.undo();
    expect(j(controller.getEnvelope())).toBe(j(EMPTY));
    expect(controller.getSelectionState()).toEqual({ kind: 'empty' });

    controller.redo();
    expect(controller.getSelectionState()).toEqual(after);
    expect(j(controller.getEnvelope().root)).toBe(j(expr(num(5))));
  });

  it('a host walk-back lands tree AND caret: undo to the exhaustion signal, then reset(before-envelope, selection)', () => {
    let exhausted = 0;
    const { controller, container } = make(EMPTY, { onUndoExhausted: () => exhausted++ });
    container.focus();
    press(container, '5'); // unit 1: empty → expr[5]
    const beforeEnv = controller.getEnvelope(); // the stored {envelope, selection} pair of this state
    const beforeSel = controller.getSelectionState();
    expect(j(beforeEnv.root)).toBe(j(expr(num(5))));
    expect(j(beforeSel)).toBe(j(tok([0], 1)));
    press(container, 'Backspace'); // unit 2: expr[5] → empty (closes the typing run)
    press(container, '3'); // unit 3: empty → expr[3]
    expect(j(controller.getEnvelope().root)).toBe(j(expr(num(3))));
    expect(controller.getState().log.length).toBe(3);

    controller.undo(); // → empty (unit 3's before), not exhausted
    expect(j(controller.getEnvelope().root)).toBe('null');
    expect(controller.getSelectionState()).toEqual({ kind: 'empty' });
    expect(exhausted).toBe(0);
    controller.undo(); // → expr[5] with the belonging selection restored, not exhausted yet
    expect(j(controller.getEnvelope().root)).toBe(j(expr(num(5))));
    expect(j(controller.getSelectionState())).toBe(j(beforeSel));
    expect(exhausted).toBe(0);
    controller.undo(); // → empty — the log empties: the exhaustion signal fires
    expect(exhausted).toBe(1);
    expect(controller.getSelectionState()).toEqual({ kind: 'empty' });

    // the outer-layer seam: reseed a stored envelope together with its stored selection
    controller.reset(beforeEnv, beforeSel);
    expect(j(controller.getEnvelope())).toBe(j({ v: 2, root: expr(num(5)) }));
    expect(j(controller.getSelectionState())).toBe(j(beforeSel)); // caret exactly where it was
    expect(controller.getState().log).toEqual([]); // fresh session — the reset is not undoable
    expect(controller.getState().redo).toEqual([]);
  });
});
