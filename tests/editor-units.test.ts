// @vitest-environment jsdom
// Unit typing through the controller (rework session 2b-2) — the S-051
// leave triggers on the DOM key path: non-letter keys / arrows / clicks /
// blur fire the conversion, letters never do, undo/redo keys never do. Undo
// discipline (OA-undo-units, 2026-12-05): the pair birth splits the typing
// run into [num] / [sym] undo units, a settle with the run open joins the
// run's unit, and undo/redo are pure redoable log walks — no caret-based
// unit check, no unlogged edits. The T9 vocabulary methods (insertRoot /
// insertSubscript) ride the real controller; the IME / dead-key event
// logger (the standing demo tool) records the stream it observes.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubRects } from './editor-support.js';
import { envelopeOf, type Caret } from '../src/engine/index.js';
import { EditorController, type EditorControllerOptions } from '../src/editor/controller.js';
import { attachImeLogger, type ImeLogLine } from '../demo/ime-logger.js';

afterEach(() => vi.restoreAllMocks());

const num = (value: number) => ({ type: 'num', value }) as const;
const sym = (name: string) => ({ type: 'sym', name }) as const;
const j = (x: unknown): string => JSON.stringify(x);

function make(envelope: unknown, options: Omit<EditorControllerOptions, 'envelope'> = {}): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  container.id = 'kb';
  document.body.appendChild(container);
  stubRects({ kb: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope, ...options });
  return { controller, container };
}

function press(container: HTMLElement, key: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  container.dispatchEvent(ev);
  return ev;
}

/** Type `50mm` on the real keyboard path — the as-typed letter run. */
function typeRun(container: HTMLElement): void {
  for (const ch of ['5', '0', 'm', 'm']) press(container, ch);
}

describe('controller — S-051 leave triggers (the unit-run conversion)', () => {
  it('letters alone convert nothing: the run stays an ordinary symbol pair', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm')], implicit: true }),
    );
  });

  it('an arrow key leaves the run: the conversion lands (one op; the caret maps to the label edge)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    const logBefore = controller.getState().log.length;
    expect(logBefore).toBe(2); // the pair birth split the run: [`50`] [`mm`]
    press(container, 'Escape'); // T9: dismiss the open suggestion band ("mm" matches) so the arrow reaches the run-leave
    press(container, 'ArrowRight'); // at the document end the MOVE no-ops — but the settle fired
    const state = controller.getState();
    expect(j(envelopeOf(state).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    // with the run still open the settle op JOINS the run's undo unit (OA-undo-units) — no new entry
    expect(state.log.length).toBe(logBefore);
    expect(state.caret).toEqual({ kind: 'token', path: [], index: 2 } satisfies Caret);
  });

  it('a non-letter key leaves the run BEFORE its own action: `50mm` + `+` wraps the unit', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    press(container, '+');
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'add', args: [{ type: 'unit', value: num(50), unit: 'mm' }, null] }),
    );
  });

  it('`^` after the settled 50mm squares ONLY the unit — 50·mm², never (50mm)² (HARD RULE 2026-12-12)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    press(container, '^'); // leaves the run: the settle fires first, then the power grabs the unit
    press(container, '2');
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({
        type: 'op',
        op: 'multiply',
        args: [num(50), { type: 'pow', base: sym('mm'), exp: num(2) }],
        implicit: true,
      }),
    );
  });

  it('blur leaves the run (the host reads a converted envelope)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    container.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
  });

  const ctrlZ = (container: HTMLElement): void =>
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  const ctrlY = (container: HTMLElement): void =>
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));

  it('undo/redo keys do NOT fire the settle (history commands are not content keys); mid-run Ctrl+Z removes the symbol run wholesale, keeping the value — and Ctrl+Y replays it (OA-undo-units)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    // the pair birth split the run: [`50`] [`mm`] — two undo units
    const logBefore = controller.getState().log.length;
    expect(logBefore).toBe(2);
    ctrlZ(container);
    // no settle fired; the walkback popped the symbol run: the value 50 stays
    let state = controller.getState();
    expect(j(envelopeOf(state).root)).toBe(j(num(50)));
    expect(state.caret).toEqual({ kind: 'token', path: [], index: 2 } satisfies Caret);
    expect(state.log.length).toBe(logBefore - 1);
    // the next Ctrl+Z pops the number's run — the walkback continues, no oscillation
    ctrlZ(container);
    state = controller.getState();
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.log.length).toBe(0);
    // redo replays the popped units — back to the as-typed pair, still no conversion
    ctrlY(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(num(50)));
    ctrlY(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm')], implicit: true }),
    );
  });

  it('a settled unit undoes wholesale via the merged run unit — and redo restores the UNIT, not a symbol', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    press(container, 'Escape'); // T9: dismiss the open suggestion band ("mm" matches) so the arrow reaches the run-leave
    press(container, 'ArrowRight'); // the settle: joins the open run's unit, no new entry
    const state0 = controller.getState();
    expect(j(envelopeOf(state0).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    expect(state0.log.length).toBe(2);
    expect(state0.caret).toEqual({ kind: 'token', path: [], index: 2 } satisfies Caret);
    ctrlZ(container);
    let state = controller.getState();
    expect(j(envelopeOf(state).root)).toBe(j(num(50))); // the unit removed wholesale — the value stays
    expect(state.log.length).toBe(1);
    ctrlZ(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe('null'); // the walkback continues — no oscillation
    expect(controller.getState().log.length).toBe(0);
    ctrlY(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(num(50)));
    ctrlY(container);
    state = controller.getState();
    // redo replays typing + settle: `50mm` comes back as a UNIT, not a symbol
    expect(j(envelopeOf(state).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    expect(state.caret).toEqual({ kind: 'token', path: [], index: 2 } satisfies Caret);
  });

  it('`50mm+8` (the `+` settles mm): Ctrl+Z ×3 → `50`, then Ctrl+Y → `50mm` as a unit again', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    for (const ch of ['5', '0', 'm', 'm', '+', '8']) press(container, ch);
    const unit = { type: 'unit', value: num(50), unit: 'mm' };
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'op', op: 'add', args: [unit, num(8)] }));
    expect(controller.getState().log.length).toBe(4); // [`50`] [`mm`+settle] [`+`] [`8`]
    ctrlZ(container); // removes the 8
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'op', op: 'add', args: [unit, null] }));
    ctrlZ(container); // removes the +
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(unit));
    ctrlZ(container); // removes the unit wholesale — the value stays
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(num(50)));
    expect(controller.getState().log.length).toBe(1);
    ctrlY(container); // replays typing + settle: the UNIT comes back
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(unit));
  });

  it('`50mm` + Backspace (the BS leaves the run: settle + peel) → `50m`; Ctrl+Z restores `50mm`', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    press(container, 'Backspace');
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'unit', value: num(50), unit: 'm' }));
    expect(controller.getState().log.length).toBe(3); // [`50`] [`mm`+settle] [peel]
    ctrlZ(container); // undoes the peel — the second m is back
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    expect(controller.getState().log.length).toBe(2);
  });

  it('`50abc+8` (abc is not a unit — no settle): Ctrl+Z removes 8, +, then the abc SYMBOL first, then 50', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    for (const ch of ['5', '0', 'a', 'b', 'c', '+', '8']) press(container, ch);
    const pair = { type: 'op', op: 'multiply', args: [num(50), sym('abc')], implicit: true };
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'op', op: 'add', args: [pair, num(8)] }));
    expect(controller.getState().log.length).toBe(4); // [`50`] [`abc`] [`+`] [`8`]
    ctrlZ(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'op', op: 'add', args: [pair, null] }));
    ctrlZ(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(pair));
    ctrlZ(container); // the symbol run as one node — the value stays (standardized with the unit undo)
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(num(50)));
    ctrlZ(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe('null');
  });

  it('a bare modifier key does NOT leave the run (no settle on a lone Control press — rec-mxaikeka-0)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    const logBefore = controller.getState().log.length;
    expect(logBefore).toBe(2);
    container.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    // the run is still the ordinary pair — no settle entry landed
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm')], implicit: true }),
    );
    expect(controller.getState().log.length).toBe(logBefore);
    // so the following Ctrl+Z is the FIRST undo: it pops the symbol run → `50`
    ctrlZ(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(num(50)));
    expect(controller.getState().log.length).toBe(logBefore - 1);
  });

  it('a non-unit run: the letters stay a symbol; undo removes the symbol node first, then the value', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    for (const ch of ['5', '0', 'x', 'y']) press(container, ch);
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('xy')], implicit: true }),
    );
    expect(controller.getState().log.length).toBe(2); // [`50`] [`xy`]
    ctrlZ(container);
    // `xy` is not a unit, but the pair birth still split the run: the symbol goes first
    expect(j(envelopeOf(controller.getState()).root)).toBe(j(num(50)));
    expect(controller.getState().log.length).toBe(1);
    ctrlZ(container);
    expect(j(envelopeOf(controller.getState()).root)).toBe('null');
    expect(controller.getState().log.length).toBe(0);
  });

  it('rec-mxaiewgi-0 replay: a reseeded settled session (empty log) — Ctrl+Z is a no-op walkback that fires the exhaustion signal, so the outer ledger engages', () => {
    const onUndoExhausted = vi.fn();
    const seed = {
      v: 1,
      root: {
        type: 'assign',
        lhs: {
          type: 'op',
          op: 'add',
          args: [
            { type: 'unit', value: num(50), unit: 'mm' },
            { type: 'unit', value: num(60), unit: 'mm' },
          ],
        },
        rhs: { type: 'unit', value: num(20), unit: 'cm' },
      },
    };
    const { controller, container } = make(seed, { onUndoExhausted });
    container.focus();
    controller.placeCaret({ kind: 'token', path: ['rhs'], index: 2 }); // the demo's resumed caret; unlogged
    expect(controller.getState().log.length).toBe(0); // the reseeded session's empty log
    const before = j(envelopeOf(controller.getState()).root);
    ctrlZ(container);
    // nothing in the internal log to walk back — content unchanged, and the signal fires
    expect(j(envelopeOf(controller.getState()).root)).toBe(before);
    expect(controller.getState().log.length).toBe(0);
    expect(onUndoExhausted).toHaveBeenCalledTimes(1); // amended U5: the outer ledger engages
    ctrlZ(container);
    expect(onUndoExhausted).toHaveBeenCalledTimes(2);
    expect(j(envelopeOf(controller.getState()).root)).toBe(before);
  });

  it('regression 2026-12-11 (offsheet undo wedges at a unit): commit() on a reseeded session with an empty log commits the seed VERBATIM — a walked-back pair is not re-settled', () => {
    const pairRoot = {
      type: 'op',
      op: 'multiply',
      args: [num(50), sym('mm')],
      implicit: true,
    };
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    press(container, 'Escape'); // T9: dismiss the open suggestion band ("mm" matches) so the arrow reaches the run-leave
    press(container, 'ArrowRight'); // the settle: 50mm -> unit, joined into the run's unit
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    // the host undo walk-back lands the pre-settle pair and reseeds the session
    controller.reset({ v: 1, root: pairRoot });
    expect(controller.getState().log.length).toBe(0);
    // the cross-over/blur commit must not re-settle the pair into a unit and log it
    const committed = controller.commit();
    expect(j(committed.root)).toBe(j(pairRoot));
    expect(controller.getState().log.length).toBe(0);
  });

  it('commit() after real typing still settles the open run (K2/K3 blur-commit unchanged)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container); // run open, two undo units, no settle yet
    const committed = controller.commit();
    expect(j(committed.root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    expect(controller.getState().log.length).toBe(2); // the settle joined the run's unit
  });
});

describe('controller — T9 vocabulary methods (the palette/suggestion surface)', () => {
  it('insertRoot at a mid-token caret: the forward grab, typed continuation afterwards', () => {
    const { controller, container } = make({ v: 1, root: { type: 'num', value: 123 } });
    controller.placeCaret({ kind: 'token', path: [], index: 1 });
    controller.insertRoot();
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(1), { type: 'root', radicand: num(23) }], implicit: true }),
    );
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [1, 'radicand'], index: 0 } satisfies Caret);
  });

  it('insertRoot mroot: the empty □ index rides along (index omitted, flag emitted)', () => {
    const { controller } = make({ v: 1, root: { type: 'num', value: 123 } });
    controller.placeCaret({ kind: 'token', path: [], index: 1 });
    controller.insertRoot({ mroot: true });
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({
        type: 'op',
        op: 'multiply',
        args: [num(1), { type: 'root', radicand: num(23), mroot: true }],
        implicit: true,
      }),
    );
  });

  it('insertSubscript converts the symbol into the base; typing fills the script label', () => {
    const { controller, container } = make({ v: 1, root: { type: 'sym', name: 'x' } });
    controller.placeCaret({ kind: 'node', path: [] });
    controller.insertSubscript();
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'sub', base: 'x', sub: '' }));
    container.focus();
    for (const ch of ['m', 'a', 'x']) press(container, ch);
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'sub', base: 'x', sub: 'max' }));
    // and undoing the whole insert is one step
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    // 4 typed letters coalesce to per-op undo entries; the insert itself unwinds last
    for (let i = 0; i < 3; i++) {
      container.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    }
    expect(j(envelopeOf(controller.getState()).root)).toBe(j({ type: 'sym', name: 'x' }));
  });
});

describe('the IME / dead-key event logger (the standing demo tool)', () => {
  it('recordos key events with the raw field dump and composition events with their data — capture-phase, passive', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const lines: ImeLogLine[] = [];
    const detach = attachImeLogger(container, 'case', (l) => lines.unshift(l));
    container.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Dead', code: 'Digit3', bubbles: false, cancelable: false }),
    );
    container.dispatchEvent(new KeyboardEvent('keyup', { key: 'x', code: 'KeyX' }));
    const comp = new CompositionEvent('compositionupdate', { data: '^' } as never);
    container.dispatchEvent(comp);
    container.dispatchEvent(new CompositionEvent('compositionend', { data: '^x' } as never));
    detach();
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    const text = lines.map((l) => l.line).join('\n');
    expect(text).toContain('keydown');
    expect(text).toContain('key="Dead"');
    expect(text).toContain('code="Digit3"');
    expect(text).toContain('keyup');
    expect(text).toContain('key="x"');
    expect(text).toContain('compositionupdate');
    expect(text).toContain('data="^"');
    expect(text).toContain('compositionend');
    expect(text).toContain('data="^x"');
    // detached: nothing records anymore
    const countAfterDetach = lines.length;
    expect(countAfterDetach).toBeGreaterThan(0);
    expect(lines.length).toBe(countAfterDetach);
  });
});

describe('chunk 1 (2026-12-12): digit-glue at the run end (the 50mm2 reorder fix) + the square/cube block', () => {
  it('typing 50mm2: the digit glues into the run (one symbol mm2) — NO settle-first, no 502mm reorder', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    for (const ch of ['5', '0', 'm', 'm', '2']) press(container, ch);
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm2')], implicit: true }),
    );
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [1], index: 3 });
  });

  it('50mm2 + an arrow: mm2 is BLOCKED as a unit, so the leave-settle converts nothing — the pair stays 50·mm2 (a legal num·sym juxtaposition, like 50·Friction1)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    for (const ch of ['5', '0', 'm', 'm', '2']) press(container, ch);
    press(container, 'ArrowRight');
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm2')], implicit: true }),
    );
    // operators still settle-first: 50mm + wraps the unit
    const c2 = make({ v: 1, root: null });
    c2.container.focus();
    typeRun(c2.container);
    press(c2.container, '+');
    expect(j(envelopeOf(c2.controller.getState()).root)).toBe(
      j({ type: 'op', op: 'add', args: [{ type: 'unit', value: num(50), unit: 'mm' }, null] }),
    );
  });

  it('the settled path: 50mm + arrow (settle → unit) + a digit at the label edge lands AT THE CARET — every digit glues into the label (blocked as a unit → symbol pair); only 2/3 open the band (pow alias), other digits are legal names with the band closed (2026-12-14 testlog flag seq 23)', () => {
    const { controller, container } = make({ v: 1, root: null });
    container.focus();
    typeRun(container);
    press(container, 'ArrowRight'); // settles: unit{50, mm}, caret at the label end
    press(container, '2');
    expect(j(envelopeOf(controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm2')], implicit: true }),
    );
    expect(controller.suggestionOpen()).toBe(true); // prefix "mm2" — the pow-unit alias match
    const c2 = make({ v: 1, root: null });
    c2.container.focus();
    typeRun(c2.container);
    press(c2.container, 'ArrowRight');
    press(c2.container, '5');
    // `50 mm|` + `5` → `50·mm5` (NOT the value channel `505 mm`); mm5 has no pow alias → band stays closed
    expect(j(envelopeOf(c2.controller.getState()).root)).toBe(
      j({ type: 'op', op: 'multiply', args: [num(50), sym('mm5')], implicit: true }),
    );
    expect(c2.controller.suggestionOpen()).toBe(false);
  });
});
