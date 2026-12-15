// @vitest-environment jsdom
// Paren redesign 2026-12-14, chunk 3: the fence HOVER wash. Hovering a paren
// paints that glyph AND its match #2d6247 AND washes both #b9f1df (class
// `.integral-fence-hover`, injected by ensureCaretStyles). Unlike the caret
// paint there is no right-of-caret rule — the hovered glyph is the definite
// target — and the wash is NOT focus-gated (the pointer drives it, like the
// variable hover). A dangling paren gets NO paint and NO wash. The hover
// coexists with the caret paint (different classes, both may be present),
// dies on mouseleave / commit / destroy, re-stamps on every full rebuild, and
// survives (healed) across surgical caret-only moves.

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { NodeJson, Path } from '../src/ast/index.js';
import type { Caret } from '../src/engine/index.js';
import { EditorController } from '../src/editor/controller.js';
import { fenceRefKey } from '../src/editor/mathml-dom.js';

afterEach(() => vi.restoreAllMocks());

const sym = (name: string): NodeJson => ({ type: 'sym', name });
const op = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'op', op: name, args });
const imp = (...args: (NodeJson | null)[]): NodeJson => ({ type: 'op', op: 'multiply', args, implicit: true });
const fn = (name: string, args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const group = (child: NodeJson | null, close = true): NodeJson =>
  close ? { type: 'group', parens: 'always', child } : { type: 'group', parens: 'always', child, close: false };
const fence = (open?: Path): NodeJson =>
  open === undefined ? { type: 'fence', side: 'close' } : ({ type: 'fence', side: 'close', open } as NodeJson);

const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });

const mk = (root: NodeJson, opts: { staticCaret?: boolean } = {}): { container: HTMLElement; controller: EditorController } => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const controller = new EditorController(container, { envelope: { v: 1, root }, staticCaret: opts.staticCaret });
  return { container, controller };
};

/** The washed fence refs as sorted JSON triples [glyph, path, side]. */
const washedRefs = (controller: EditorController): string[] => {
  const out: string[] = [];
  for (const [el, info] of controller.getRendered()!.fenceGlyphs) {
    if (el.classList.contains('integral-fence-hover')) out.push(JSON.stringify([el.textContent, info.path, info.side]));
  }
  return out.sort();
};

const glyph = (controller: EditorController, path: Path, side: 'open' | 'close'): Element =>
  controller.getRendered()!.fenceByRef.get(fenceRefKey({ path, side }))!;

const hover = (el: Element): void => {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
};

const leave = (container: HTMLElement): void => {
  container.dispatchEvent(new MouseEvent('mouseleave', { cancelable: true }));
};

const key = (container: HTMLElement, k: string): void => {
  container.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
};

describe('chunk 3 — fence hover wash (#2d6247 paint + #b9f1df wash on glyph + match)', () => {
  it('the style is injected once per document with paint color + wash color', () => {
    mk(group(sym('a')));
    const style = document.head.querySelector('style');
    expect(style?.textContent).toContain('.integral-fence-hover');
    expect(style?.textContent).toContain('#2d6247');
    expect(style?.textContent).toContain('#b9f1df');
  });

  it('hovering a group paren washes BOTH its glyphs; hovering a non-fence clears', () => {
    const { controller } = mk(group(op('add', sym('a'), sym('b'))));
    hover(glyph(controller, [], 'open')); // hover the (
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
    hover(glyph(controller, [], 'close')); // moving to the ) re-stamps the same pair
    expect(washedRefs(controller)).toHaveLength(2);
    hover(controller.getRendered()!.math); // background: no fence under the pointer
    expect(washedRefs(controller)).toEqual([]);
  });

  it('the hover wash is NOT focus-gated — it works on an unfocused editor', () => {
    const { container, controller } = mk(group(sym('a')));
    expect(container.ownerDocument.activeElement).not.toBe(container);
    hover(glyph(controller, [], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
  });

  it('a dangling paren gets NO paint and NO wash on hover', () => {
    const { controller } = mk(imp(sym('a'), fence())); // a)
    hover(glyph(controller, [1], 'close'));
    expect(washedRefs(controller)).toEqual([]);
    expect(glyph(controller, [1], 'close').classList.contains('integral-fence-hover')).toBe(false);
  });

  it('the hovered glyph is the definite target — hovering the second ) of )|) washes ITS pair only', () => {
    // (a + (b + ) ) — two unclosed groups, two movable close tokens pairing them
    const root = op('add', group(sym('a'), false), group(sym('b'), false), fence([0]), fence([1]));
    const { controller } = mk(root);
    hover(glyph(controller, [3], 'close')); // the right-hand )
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [1], 'open']),
      JSON.stringify([')', [3], 'close']),
    ]);
    expect(glyph(controller, [2], 'close').classList.contains('integral-fence-hover')).toBe(false);
    expect(glyph(controller, [0], 'open').classList.contains('integral-fence-hover')).toBe(false);
  });

  it('hover coexists with the caret paint — both classes on one glyph, mouseleave keeps the paint', () => {
    const { container, controller } = mk(group(op('add', sym('a'), sym('b'))));
    container.focus();
    controller.placeCaret(rowc(['child'], 0)); // (|a+b) — caret paint on the pair
    const open = glyph(controller, [], 'open');
    const close = glyph(controller, [], 'close');
    expect(open.classList.contains('integral-fence-paint')).toBe(true);
    hover(open); // pointer joins on the same glyph
    expect(open.classList.contains('integral-fence-hover')).toBe(true);
    expect(open.classList.contains('integral-fence-paint')).toBe(true); // coexist
    expect(close.classList.contains('integral-fence-hover')).toBe(true);
    leave(container); // pointer leaves: wash gone, caret paint stays
    expect(open.classList.contains('integral-fence-hover')).toBe(false);
    expect(close.classList.contains('integral-fence-hover')).toBe(false);
    expect(open.classList.contains('integral-fence-paint')).toBe(true);
    expect(close.classList.contains('integral-fence-paint')).toBe(true);
  });

  it('a caret-only move keeps the hover wash on the SAME elements (surgical, no rebuild)', () => {
    const { container, controller } = mk(group(op('add', sym('a'), sym('b'))));
    container.focus();
    hover(glyph(controller, [], 'open'));
    const rendered = controller.getRendered()!;
    const open = glyph(controller, [], 'open');
    const close = glyph(controller, [], 'close');
    expect(open.classList.contains('integral-fence-hover')).toBe(true);
    controller.placeCaret(rowc(['child'], 1)); // (a|+b) — no fence touched, no rebuild
    expect(controller.getRendered()).toBe(rendered);
    expect(open.classList.contains('integral-fence-hover')).toBe(true);
    expect(close.classList.contains('integral-fence-hover')).toBe(true);
    expect(open.classList.contains('integral-fence-paint')).toBe(false); // caret paint is off, wash stays
  });

  it('a tree change re-stamps the hover wash on the FRESH elements (full rebuild)', () => {
    const { container, controller } = mk(group(op('add', sym('a'), sym('b'))));
    container.focus();
    controller.placeCaret(rowc(['child'], 1)); // (a|+b) — typing lands INSIDE the group, its path stays []
    hover(glyph(controller, [], 'open'));
    const before = controller.getRendered()!;
    const openBefore = glyph(controller, [], 'open');
    expect(openBefore.classList.contains('integral-fence-hover')).toBe(true);
    key(container, 'x'); // (ax|+b) — commitState → full rebuild, pointer still on the paren
    expect(controller.getRendered()).not.toBe(before);
    const openAfter = glyph(controller, [], 'open');
    expect(openAfter).not.toBe(openBefore);
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
  });

  it('a tree change that MOVES the hovered fence (stale path) drops the wash until re-hover', () => {
    const { container, controller } = mk(group(sym('a')));
    container.focus();
    hover(glyph(controller, [], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
    key(container, 'x'); // typed at the formula start: the group wraps into a product and moves off []
    expect(washedRefs(controller)).toEqual([]); // stale ref = dangling = no wash
    const openInfo = [...controller.getRendered()!.fenceGlyphs.values()].find((v) => v.side === 'open')!;
    hover(glyph(controller, openInfo.path, 'open')); // pointer re-enters the paren
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', openInfo.path, 'open']),
      JSON.stringify([')', openInfo.path, 'close']),
    ]);
  });

  it('a fn hovered at either paren washes the fn pair', () => {
    const { controller } = mk(fn('sin', [sym('a')]));
    hover(glyph(controller, [], 'close')); // sin(a|)
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
  });

  it('commit and destroy clear the hover wash', () => {
    const { container, controller } = mk(group(sym('a')));
    hover(glyph(controller, [], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
    controller.commit(); // the session ends — no stuck wash at rest
    expect(washedRefs(controller)).toEqual([]);
    hover(glyph(controller, [], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
    controller.destroy(); // teardown never leaves a stuck wash behind
    expect(washedRefs(controller)).toEqual([]);
    expect(container).toBeTruthy();
  });
});
