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

function press(container: HTMLElement, key: string, opts: { ctrl?: boolean } = {}): void {
  container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: !!opts.ctrl }));
}

describe('suggestion band: two triggers, two offers (owner ruling 2026-12-18)', () => {

  const unit = (u: string) => ({ type: 'unit', unit: u }) as const;
  const assign = (lhs: unknown, rhs: unknown) => ({ type: 'assign', lhs, rhs }) as const;
  const bandText = (container: HTMLElement): string => container.querySelector('.integral-suggest-band')?.textContent ?? '';
  const boxRows = (container: HTMLElement): number => container.querySelectorAll('.integral-suggest-box .integral-suggest-entry').length;

  it('CARET ENTRY into an existing unit-named symbol offers the direct conversion ONLY — no list, no mutation, even with sibling candidates (mm next to mmol)', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm')) });
    container.focus();
    expect(controller.getRendered()!.math.querySelector('.integral-suggest-band')).toBeDefined();
    controller.placeCaret({ kind: 'token', path: [0], index: 1 });
    expect(controller.suggestionOpen()).toBe(true);
    expect(controller.suggestionBoxOpen()).toBe(false); // one direct offer, never the picker
    expect(bandText(container)).toContain('mm');
    expect(boxRows(container)).toBe(0);
    // entering NEVER mutates: the symbol stays a symbol until a confirm
    expect(controller.getEnvelope().root).toEqual(expr(sym('mm')));
    expect(controller.getState().log.length).toBe(0);
  });

  it('Tab on the entry offer converts in ONE op; undo restores the symbol', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm')) });
    container.focus();
    controller.placeCaret({ kind: 'token', path: [0], index: 2 });
    press(container, 'Tab');
    expect(controller.getEnvelope().root).toEqual(expr(unit('mm')));
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(controller.getState().log.length).toBe(1);
    expect(controller.suggestionOpen()).toBe(false);
    press(container, 'z', { ctrl: true });
    expect(controller.getEnvelope().root).toEqual(expr(sym('mm')));
  });

  it('TYPING is the list path: the same two letters open the band with several matches, Tab opens the box (no confirm)', () => {
    const { controller, container } = make({ v: 2, root: null });
    container.focus();
    press(container, 'm');
    expect(controller.suggestionOpen()).toBe(false); // below MIN_PREFIX
    press(container, 'm');
    expect(controller.suggestionOpen()).toBe(true);
    expect(controller.suggestionBoxOpen()).toBe(false);
    expect(boxRows(container)).toBe(0);
    press(container, 'Tab');
    expect(controller.suggestionBoxOpen()).toBe(true);
    expect(boxRows(container)).toBeGreaterThan(1);
    expect(controller.getEnvelope().root).toEqual(expr(sym('mm'))); // still unconverted
  });

  it('exempt: a DEFINED unit-named symbol, an assignment LHS, and a prefix-only name (no exact unit) never offer on entry', () => {
    const defined = make({ v: 2, root: expr(sym('mm')) });
    defined.container.focus();
    defined.controller.setContextual({ names: ['mm'] });
    defined.controller.placeCaret({ kind: 'token', path: [0], index: 1 });
    expect(defined.controller.suggestionOpen()).toBe(false);
    const lhs = make({ v: 2, root: assign(sym('mm'), num(5)) });
    lhs.container.focus();
    lhs.controller.placeCaret({ kind: 'token', path: ['lhs'], index: 1 });
    expect(lhs.controller.suggestionOpen()).toBe(false); // a definition is never a reference
    const prefixOnly = make({ v: 2, root: expr(sym('met')) }); // `meter` starts with it; no unit IS `met`
    prefixOnly.container.focus();
    prefixOnly.controller.placeCaret({ kind: 'token', path: [0], index: 2 });
    expect(prefixOnly.controller.suggestionOpen()).toBe(false);
  });

  it('the MOUNT seed is not an entry: a document seeded on a unit-named symbol opens nothing', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm')) });
    container.focus();
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(controller.suggestionOpen()).toBe(false);
    const reseeded = make({ v: 2, root: expr(sym('a')) });
    reseeded.container.focus();
    reseeded.controller.reset({ v: 2, root: expr(sym('mm')) });
    expect(reseeded.controller.suggestionOpen()).toBe(false);
  });

  it('an already-unit token offers nothing on entry (nothing to convert)', () => {
    const { controller, container } = make({ v: 2, root: expr(unit('mm')) });
    container.focus();
    controller.placeCaret({ kind: 'token', path: [0], index: 1 });
    expect(controller.suggestionOpen()).toBe(false);
  });

  it('navigating INTO the symbol opens the offer (the arrow path, not only a placement)', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm'), glyph('+'), num(5)) });
    container.focus();
    controller.placeCaret({ kind: 'token', path: [2], index: 1 });
    expect(controller.suggestionOpen()).toBe(false);
    press(container, 'ArrowLeft'); // out of the number's start…
    press(container, 'ArrowLeft'); // …across the + into mm's end
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(controller.suggestionOpen()).toBe(true);
  });

  it('Esc closes the offer for that station; leaving and returning re-opens it, and a fresh edit re-arms it', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm'), glyph('+'), num(5)) });
    container.focus();
    controller.placeCaret({ kind: 'token', path: [0], index: 2 });
    expect(controller.suggestionOpen()).toBe(true);
    press(container, 'Escape');
    expect(controller.suggestionOpen()).toBe(false);
    controller.placeCaret({ kind: 'row', path: [], index: 1 }); // leave the token
    expect(controller.suggestionOpen()).toBe(false);
    controller.placeCaret({ kind: 'token', path: [0], index: 2 }); // come back
    expect(controller.suggestionOpen()).toBe(true); // never burned
    press(container, 'Escape');
    expect(controller.suggestionOpen()).toBe(false);
    press(container, 'x'); // 'mmx' — a fresh text edit
    press(container, 'Backspace'); // back to 'mm'
    expect(controller.suggestionOpen()).toBe(true); // the edit re-armed the station
    expect(controller.getEnvelope().root).toEqual(expr(sym('mm'), glyph('+'), num(5)));
  });

  it('a HOST re-render is not an entry: a vocabulary push or a hover wash never conjures the offer', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm')) });
    container.focus();
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(controller.suggestionOpen()).toBe(false); // the mount seed offers nothing
    // Both of these re-render from outside with no caret change at all — the
    // two triggers are typing and a caret entry, and neither is one.
    controller.setContextual({ names: ['x'] });
    expect(controller.suggestionOpen()).toBe(false);
    controller.setWashedVariable('mm');
    expect(controller.suggestionOpen()).toBe(false);
    controller.setWashedVariable(null);
    expect(controller.suggestionOpen()).toBe(false);
    // The real trigger is untouched: a placement still offers the conversion.
    controller.placeCaret({ kind: 'token', path: [0], index: 1 });
    expect(controller.suggestionOpen()).toBe(true);
  });

  it('a horizontal arrow cancels the offer for that station, and the move itself does not re-open it (Esc parity)', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('mm'), glyph('+'), num(5)) });
    container.focus();
    controller.placeCaret({ kind: 'token', path: [0], index: 0 });
    expect(controller.suggestionOpen()).toBe(true);
    press(container, 'ArrowRight'); // 0 → 1: the caret never leaves the token
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(controller.suggestionOpen()).toBe(false);
    controller.placeCaret({ kind: 'row', path: [], index: 1 }); // leave the token
    controller.placeCaret({ kind: 'token', path: [0], index: 1 }); // come back
    expect(controller.suggestionOpen()).toBe(true); // the symbol is never burned
  });
});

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


describe('space at a cell edge opens the neutral gap (the premature separation)', () => {
  it('`x|` + space paints the unpainted gap — no dot, no red — and the next letter starts the fresh cell', () => {
    const { controller, container } = make({ v: 2, root: expr(sym('x')) });
    container.focus();
    controller.placeCaret({ kind: 'token', path: [0], index: 1 });
    press(container, ' ');
    // the tree does not change on the press — the gap is a PAINT …
    expect(controller.getEnvelope().root).toEqual(expr(sym('x')));
    expect(controller.getState().log.length).toBe(0);
    // … the caret is armed at the same place …
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 1, boundary: true });
    // … and the separation shows, neutral: no product dot, no red seam
    const math = controller.getRendered()!.math;
    expect(math.querySelector('.integral-gap')).not.toBeNull();
    expect(math.querySelector('.integral-dot')).toBeNull();
    expect(math.querySelector('.integral-seam')).toBeNull();
    // the next key is the fresh cell the space opened, never a grown name
    press(container, 'y');
    expect(controller.getEnvelope().root).toEqual(expr(sym('x'), sym('y')));
    // a licensed pair now paints the product dot; the neutral gap is gone
    expect(controller.getRendered()!.math.querySelector('.integral-gap')).toBeNull();
    expect(controller.getRendered()!.math.querySelector('.integral-dot')).not.toBeNull();
  });
});

describe('the armed gap never paints inside a sealed base (both spellings)', () => {
  it('`5+|5²` + space arms the ROW in front of the power — nothing inside the msup', () => {
    // A bare base has two spellings and ONE place. Space at the base's START is
    // the row's key there (the base's start is the boundary in front of the
    // POWER), so the neutral gap belongs OUTSIDE the `msup` — a gap painted
    // inside the base box would mark a seam the inventory says does not exist.
    const pow = (base: unknown) => ({ type: 'pow', base, exp: num(2) }) as const;
    for (const base of [num(5), expr(num(5))]) {
      const { controller, container } = make({ v: 2, root: expr(num(5), glyph('+'), pow(base)) });
      container.focus();
      // the same place, spelled for each base spelling
      controller.placeCaret({ kind: 'token', path: (base as { type?: string }).type === 'expr' ? [2, 'base', 0] : [2, 'base'], index: 0 } as never);
      press(container, ' ');
      // the tree does not change on the press and the caret is armed …
      expect(controller.getEnvelope().root).toEqual(expr(num(5), glyph('+'), pow(base)));
      expect(controller.getState().caret).toEqual({
        kind: 'token',
        path: (base as { type?: string }).type === 'expr' ? [2, 'base', 0] : [2, 'base'],
        index: 0,
        boundary: true,
      });
      // … and the neutral gap paints in the ROW, never inside the power
      const math = controller.getRendered()!.math;
      expect(math.querySelector('.integral-gap'), JSON.stringify(base)).not.toBeNull();
      expect(math.querySelector('msup .integral-gap'), JSON.stringify(base)).toBeNull();
    }
  });
});
