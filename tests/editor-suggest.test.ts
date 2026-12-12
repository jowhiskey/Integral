// @vitest-environment jsdom
// Suggestion band + box (T9 keyboard path, ruled 2026-12-12): prefix
// extraction, candidate matching, the three-stage confirm (single match →
// Tab inserts directly; multiple → Tab opens the box, ↑↓ navigate,
// Enter/Tab inserts, Esc dismisses), the key guard atop handleKeydown, one-op
// inserts, and the valueless-unit pin.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultStaticVocabulary, fromJSON } from '../src/ast/index.js';
import { isEvaluable } from '../src/ast/evaluable.js';
import { EditorController, ensureCaretStyles } from '../src/editor/controller.js';
import { candidatesFor, MIN_PREFIX, suggestionPrefix } from '../src/editor/suggest.js';
import { initSession, insertSuggestion } from '../src/engine/index.js';
import { stubRects } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const sym = (name: string) => ({ type: 'sym', name }) as const;

function make(envelope: unknown, extra: Partial<ConstructorParameters<typeof EditorController>[1]> = {}) {
  const container = document.createElement('div');
  container.id = 'sg';
  document.body.appendChild(container);
  stubRects({ sg: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope, ...extra });
  container.focus(); // the keydown handler acts only while the root is focused
  const band = container.querySelector('.integral-suggest-band') as HTMLElement;
  const box = container.querySelector('.integral-suggest-box') as HTMLElement;
  return { controller, container, band, box };
}

function press(container: HTMLElement, key: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  container.dispatchEvent(ev);
  return ev;
}

const visible = (el: HTMLElement): boolean => el.style.display !== 'none';

describe('suggestionPrefix (pure)', () => {
  const env = fromJSON({ v: 1, root: { type: 'op', op: 'add', args: [sym('mm'), sym('b')] } })!;
  const envOf = (root: unknown) => ({ v: 1, root: root as never });

  it('the in-token text left of a sym token caret, from MIN_PREFIX chars', () => {
    expect(suggestionPrefix(envOf(fromJSON({ v: 1, root: sym('mm') })!), { kind: 'token', path: [], index: 2 })).toBe('mm');
    expect(suggestionPrefix(envOf(env), { kind: 'token', path: [0], index: 1 })).toBeNull(); // below MIN_PREFIX
    expect(suggestionPrefix(envOf(env), { kind: 'token', path: [0], index: 0 })).toBeNull();
    expect(MIN_PREFIX).toBe(2);
  });

  it('null on non-token carets, non-sym tokens, and sub labels', () => {
    expect(suggestionPrefix(envOf(env), { kind: 'row', path: [], index: 1 })).toBeNull();
    expect(suggestionPrefix(envOf({ v: 1, root: { type: 'num', value: 12 } }), { kind: 'token', path: [], index: 2 })).toBeNull();
    expect(
      suggestionPrefix(envOf({ v: 1, root: { type: 'sub', base: 'x', sub: 'ma' } }), { kind: 'token', path: [], index: 2, label: 'sub' }),
    ).toBeNull();
  });
});

describe('candidatesFor (pure)', () => {
  const NAMES = { names: ['mmyVariable', 'Length', 'x_max'] };

  it('units match by prefix and insert a VALUELESS unit (□ value slot caret); variables incl. subscripted names', () => {
    const cs = candidatesFor('mm', defaultStaticVocabulary, NAMES);
    const unit = cs.find((c) => c.kind === 'unit' && c.label === 'mm')!;
    expect(unit.node).toEqual({ type: 'unit', value: null, unit: 'mm' });
    expect(unit.caret).toEqual({ at: 'slot', slot: 'value' });
    const v = cs.find((c) => c.label === 'mmyVariable')!;
    expect(v.kind).toBe('variable');
    expect(v.node).toEqual(sym('mmyVariable'));
    expect(cs.some((c) => c.label === 'Length')).toBe(false); // no prefix match
    // exact label match sorts first
    expect(cs[0].label).toBe('mm');
  });

  it('a subscripted variable name inserts the sub form, caret at the script label end', () => {
    const cs = candidatesFor('x_', defaultStaticVocabulary, NAMES);
    const v = cs.find((c) => c.label === 'x_max')!;
    expect(v.node).toEqual({ type: 'sub', base: 'x', sub: 'max' });
    expect(v.caret).toEqual({ at: 'label', label: 'sub', index: 3 });
  });

  it('functions fold into the Commands group (fn node, one □ arg); constants are constants; commands match by alias', () => {
    const si = candidatesFor('si', defaultStaticVocabulary, NAMES);
    const sin = si.find((c) => c.label === 'sin')!;
    expect(sin.kind).toBe('command'); // same group as the structure commands
    expect(sin.node).toEqual({ type: 'fn', name: 'sin', args: [null] });
    expect(sin.caret).toEqual({ at: 'arg' });
    const pi = candidatesFor('pi', defaultStaticVocabulary, NAMES);
    expect(pi.every((c) => c.kind === 'constant' || c.label !== 'pi')).toBe(true);
    expect(pi.find((c) => c.label === 'pi')!.kind).toBe('constant');
    const sq = candidatesFor('sq', defaultStaticVocabulary, NAMES);
    // the sqrt function and the sqrt command share a label — the command
    // (with its icon) owns it: exactly one box row per label
    const sqrts = sq.filter((c) => c.label === 'sqrt');
    expect(sqrts.length).toBe(1);
    expect(sqrts[0].kind).toBe('command');
    expect(sqrts[0].icon).toBe('squareroot');
    expect(sqrts[0].node).toEqual({ type: 'root', radicand: null });
    expect(candidatesFor('zz', defaultStaticVocabulary, NAMES)).toEqual([]);
  });
});

describe('EditorController: band trigger + three-stage confirm', () => {
  it('the injected stylesheet carries the suggestion CSS with var() fallbacks', () => {
    ensureCaretStyles(document);
    expect(document.head.textContent).toContain('.integral-suggest-band');
    expect(document.head.textContent).toContain('var(--surface-panel, #ffffff)');
    expect(document.head.textContent).toContain('var(--border-default, #cecece)');
  });

  it('no band below the 2nd char; from the 2nd char the band shows; single match → Tab inserts directly (no box, no blur)', () => {
    const { controller, container, band, box } = make({ v: 1, root: null });
    press(container, 'p');
    expect(controller.suggestionOpen()).toBe(false);
    expect(visible(band)).toBe(false);
    press(container, 'h');
    press(container, 'i'); // prefix "phi" — exactly one match (the constant)
    expect(controller.suggestionOpen()).toBe(true);
    expect(visible(band)).toBe(true);
    expect(visible(box)).toBe(false); // single match: no box
    expect(band.textContent).toContain('Tab for');
    expect(band.textContent).toContain('phi');
    const ev = press(container, 'Tab');
    expect(ev.defaultPrevented).toBe(true); // consumed by the guard
    expect(controller.getEnvelope().root).toEqual(sym('phi')); // the typed sym replaced by the constant
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [], index: 3 });
    expect(controller.suggestionOpen()).toBe(false); // band stays closed after the confirm
    expect(visible(band)).toBe(false);
    expect(document.activeElement).toBe(container); // no commit-blur happened
    // one op = one undo unit: undo walks the confirm back to the typed run
    controller.undo();
    expect(controller.getEnvelope().root).toEqual(sym('phi')); // the typed letters (their own run)
    controller.undo();
    expect(controller.getEnvelope().root).toBeNull();
  });

  it('multiple matches: Tab opens the box, ↑↓ navigate (wrap), Enter inserts the selected match; Esc dismisses without committing', () => {
    const { controller, container, band, box } = make(
      { v: 1, root: null },
      { contextual: { names: ['mmyVariable'] } },
    );
    press(container, 'm');
    press(container, 'm');
    expect(controller.suggestionOpen()).toBe(true);
    expect(visible(box)).toBe(false); // band only so far
    expect(band.textContent).toContain('suggestions');
    press(container, 'Tab'); // multiple → open the box
    expect(visible(box)).toBe(true);
    const entries = () => [...box.children] as HTMLElement[];
    expect(entries().length).toBeGreaterThan(1);
    expect(entries()[0].classList.contains('selected')).toBe(true);
    expect(entries()[0].textContent).toContain('mm'); // exact match first
    press(container, 'ArrowDown');
    expect(entries()[1].classList.contains('selected')).toBe(true);
    expect(entries()[0].classList.contains('selected')).toBe(false);
    press(container, 'ArrowUp'); // back
    expect(entries()[0].classList.contains('selected')).toBe(true);
    press(container, 'ArrowUp'); // wraps to the last
    const last = entries().length - 1;
    expect(entries()[last].classList.contains('selected')).toBe(true);
    expect(entries()[last].textContent).toContain('mmyVariable'); // the variable sorts last
    press(container, 'Enter');
    expect(document.activeElement).toBe(container); // Enter consumed, no blur
    // the selected (last, wrapped) entry was inserted
    expect(controller.suggestionOpen()).toBe(false);
    expect(visible(band)).toBe(false);
    expect(visible(box)).toBe(false);
    expect(controller.getEnvelope().root).toEqual(sym('mmyVariable'));
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [], index: 11 });

    // Esc path on a fresh band
    const c2 = make({ v: 1, root: sym('mm') });
    c2.controller.placeCaret({ kind: 'token', path: [], index: 2 });
    expect(c2.controller.suggestionOpen()).toBe(true);
    const ev = press(c2.container, 'Escape');
    expect(ev.defaultPrevented).toBe(true);
    expect(c2.controller.suggestionOpen()).toBe(false);
    expect(c2.controller.getEnvelope().root).toEqual(sym('mm')); // untouched
    expect(document.activeElement).toBe(c2.container); // no commit-blur
  });

  it('the guard runs BEFORE the S-051 leave-settle: confirming a unit after a number inserts the valueless unit, the run is not pre-converted', () => {
    const { controller, container } = make({ v: 1, root: null });
    press(container, '5');
    press(container, 'm');
    press(container, 'm');
    expect(controller.suggestionOpen()).toBe(true);
    press(container, 'Tab'); // open the box (multiple matches for "mm")
    // the typed run 5·mm must NOT have been settled into a unit by the guarded Tab
    expect(controller.getEnvelope().root).toEqual({
      type: 'op',
      op: 'multiply',
      args: [{ type: 'num', value: 5 }, sym('mm')],
      implicit: true,
    });
    press(container, 'ArrowUp'); // wrap to the last entry
    press(container, 'ArrowDown'); // back to 0 = the exact "mm" unit match
    press(container, 'Enter');
    expect(controller.getEnvelope().root).toEqual({
      type: 'op',
      op: 'multiply',
      args: [{ type: 'num', value: 5 }, { type: 'unit', value: null, unit: 'mm' }],
      implicit: true,
    });
    expect(controller.getState().caret).toEqual({ kind: 'slot', path: [1], slot: 'value' }); // the □ value slot
    expect(controller.suggestionOpen()).toBe(false);
    controller.undo(); // ONE undo unit removes the whole insert
    expect(controller.getEnvelope().root).toEqual({
      type: 'op',
      op: 'multiply',
      args: [{ type: 'num', value: 5 }, sym('mm')],
      implicit: true,
    });
  });

  it('typing extends the prefix and repaints; a non-matching extension closes the band; arrows are consumed while open', () => {
    const { controller, container, band } = make({ v: 1, root: null });
    press(container, 's');
    press(container, 'i'); // prefix "si" — several matches, band with a count
    expect(controller.suggestionOpen()).toBe(true);
    expect(visible(band)).toBe(true);
    expect(band.textContent).toContain('Tab for');
    const left = press(container, 'ArrowLeft');
    expect(left.defaultPrevented).toBe(true);
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [], index: 2 }); // caret did NOT move
    press(container, 'n'); // prefix "sin" — band repaints, still open
    expect(controller.suggestionOpen()).toBe(true);
    expect(band.textContent).toContain('suggestions');
    press(container, 'z'); // "sinz" matches nothing
    expect(controller.suggestionOpen()).toBe(false);
    expect(controller.getEnvelope().root).toEqual(sym('sinz'));
  });
});

describe('insertSuggestion (engine, one op = one undo unit)', () => {
  it('replaces the token at the caret (sym → sym, caret at the new token end), one log entry', () => {
    const state = initSession({ v: 1, root: sym('ab') });
    const s0 = { ...state, caret: { kind: 'token', path: [], index: 2 } as never };
    const next = insertSuggestion(s0, sym('abc'), { at: 'token-end' });
    expect(next.root!.toJSON()).toEqual(sym('abc'));
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 3 });
    expect(next.log.length).toBe(1);
  });

  it('inserts at non-token stations: empty root, a row seam, an after-station', () => {
    const empty = initSession({ v: 1, root: null });
    const frac = { type: 'frac', num: null, den: null } as const;
    const n1 = insertSuggestion(empty, frac as never, { at: 'slot', slot: 'num' });
    expect(n1.root!.toJSON()).toEqual(frac);
    expect(n1.caret).toEqual({ kind: 'slot', path: [], slot: 'num' });

    const row = initSession({ v: 1, root: { type: 'op', op: 'add', args: [sym('a'), sym('b')] } });
    const s1 = { ...row, caret: { kind: 'row', path: [], index: 2 } as never };
    const n2 = insertSuggestion(s1, sym('x'), { at: 'token-end' });
    expect(n2.root!.toJSON()).toEqual({ type: 'op', op: 'add', args: [sym('a'), sym('b'), sym('x')] });
    expect(n2.caret).toEqual({ kind: 'token', path: [2], index: 1 });
    expect(n2.log.length).toBe(1);
  });
});

describe('valueless unit (owner ruling 2026-12-12: dangling unit declines evaluation, a value resolves)', () => {
  it('a valueless unit validates in-vocabulary but declines evaluation; with a value the pair evaluates to a Unit', () => {
    const vocab = defaultStaticVocabulary;
    const dangling = {
      v: 1,
      root: {
        type: 'op',
        op: 'multiply',
        args: [{ type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' }, { type: 'unit', value: null, unit: 'cm' }],
      },
    } as const;
    const root = fromJSON(dangling as never, vocab)!;
    expect(root).not.toBeNull(); // shape-valid, unit label in vocabulary
    expect(isEvaluable(root)).toBe(false); // valueless cm: evaluation declined
    expect(() => root.toMathNode()).toThrow(); // incomplete fold
    const valued = {
      v: 1,
      root: {
        type: 'op',
        op: 'multiply',
        args: [{ type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' }, { type: 'unit', value: { type: 'num', value: 1 }, unit: 'cm' }],
      },
    } as const;
    const ok = fromJSON(valued as never, vocab)!;
    expect(isEvaluable(ok)).toBe(true);
    const result = (ok.toMathNode() as unknown as { compile: () => { evaluate: () => unknown } }).compile().evaluate();
    expect((result as { type: string }).type).toBe('Unit'); // 5 mm × 1 cm resolves to a mathjs Unit
  });
});
