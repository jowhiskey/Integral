// @vitest-environment jsdom
// Paren redesign 2026-12-14, chunk 3, ported to v2 (2026-12-15 rework): the
// fence HOVER wash. Hovering a paren glyph paints that glyph AND its match
// #2d6247 AND washes both #b9f1df (class `.integral-fence-hover`, injected by
// ensureCaretStyles). In v2 the fence glyphs are the fn open/close parens AND
// the expr paren glyph CELLS; the hovered glyph resolves through the fence
// element map and its partner through parenPartnerOf (local stack-scan per
// expr — cross-expr parens never match) / fencePartnerOf (fn). Unlike the
// caret paint there is no right-of-caret rule — the hovered glyph is the
// definite target — and the wash is NOT focus-gated (the pointer drives it,
// like the variable hover). A dangling paren (unmatched glyph cell, or a
// close:false fn's open) gets NO paint and NO wash. The hover coexists with
// the caret paint (different classes, both may be present), dies on
// mouseleave / commit / destroy, re-stamps on every full rebuild, and
// survives (healed) across surgical caret-only moves.

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExprGlyph, NodeJson, Path } from '../src/ast/index.js';
import type { Caret } from '../src/engine/index.js';
import { EditorController } from '../src/editor/controller.js';
import { fenceRefKey } from '../src/editor/mathml-dom.js';

afterEach(() => vi.restoreAllMocks());

const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });

const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: Path, index: number): Caret => ({ kind: 'token', path, index });

const mk = (root: NodeJson, opts: { staticCaret?: boolean } = {}): { container: HTMLElement; controller: EditorController } => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const controller = new EditorController(container, { envelope: { v: 2, root }, staticCaret: opts.staticCaret });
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

const glyphEl = (controller: EditorController, path: Path, side: 'open' | 'close'): Element =>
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

describe('chunk 3 (v2) — fence hover wash (#2d6247 paint + #b9f1df wash on glyph + match)', () => {
  it('the style is injected once per document with paint color + wash color', () => {
    mk(expr(glyph('('), sym('a'), glyph(')')));
    const style = document.head.querySelector('style');
    expect(style?.textContent).toContain('.integral-fence-hover');
    expect(style?.textContent).toContain('#2d6247');
    expect(style?.textContent).toContain('#b9f1df');
  });

  it('hovering an expr paren washes BOTH its glyph cells; hovering a non-fence clears', () => {
    const { controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    hover(glyphEl(controller, [0], 'open')); // hover the (
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
    hover(glyphEl(controller, [4], 'close')); // moving to the ) re-stamps the same pair
    expect(washedRefs(controller)).toHaveLength(2);
    hover(controller.getRendered()!.math); // background: no fence under the pointer
    expect(washedRefs(controller)).toEqual([]);
  });

  it('the hover wash is NOT focus-gated — it works on an unfocused editor', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    expect(container.ownerDocument.activeElement).not.toBe(container);
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
  });

  it('a dangling paren glyph cell gets NO paint and NO wash on hover', () => {
    const { controller } = mk(expr(sym('a'), glyph(')'))); // a)
    hover(glyphEl(controller, [1], 'close'));
    expect(washedRefs(controller)).toEqual([]);
    expect(glyphEl(controller, [1], 'close').classList.contains('integral-fence-hover')).toBe(false);
  });

  it('the hovered glyph is the definite target — hovering the second pair\'s ) washes ITS pair only', () => {
    // (a)(b) — cells ['(', a, ')', '(', b, ')']
    const { controller } = mk(expr(glyph('('), sym('a'), glyph(')'), glyph('('), sym('b'), glyph(')')));
    hover(glyphEl(controller, [5], 'close')); // the right-hand pair's )
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [3], 'open']),
      JSON.stringify([')', [5], 'close']),
    ]);
    expect(glyphEl(controller, [2], 'close').classList.contains('integral-fence-hover')).toBe(false);
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-hover')).toBe(false);
  });

  it('cross-expr parens never match on hover either: the inner expr\'s ) is dangling', () => {
    // ( frac(□, a) ) — hover the outer open: washes the outer pair only
    const { controller } = mk(expr(glyph('('), frac(null, expr(sym('a'), glyph(')'))), glyph(')')));
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [2], 'close']),
    ]);
    hover(glyphEl(controller, [1, 'den', 1], 'close')); // the den expr's dangling )
    expect(washedRefs(controller)).toEqual([]);
  });

  it('hover coexists with the caret paint — both classes on one glyph, mouseleave keeps the paint', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0)); // (|a+b) — caret paint on the pair
    const open = glyphEl(controller, [0], 'open');
    const close = glyphEl(controller, [4], 'close');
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
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    hover(glyphEl(controller, [0], 'open'));
    const rendered = controller.getRendered()!;
    const open = glyphEl(controller, [0], 'open');
    const close = glyphEl(controller, [4], 'close');
    expect(open.classList.contains('integral-fence-hover')).toBe(true);
    controller.placeCaret(rowc([], 2)); // (a|+b) — no fence touched, no rebuild
    expect(controller.getRendered()).toBe(rendered);
    expect(open.classList.contains('integral-fence-hover')).toBe(true);
    expect(close.classList.contains('integral-fence-hover')).toBe(true);
    expect(open.classList.contains('integral-fence-paint')).toBe(false); // caret paint is off, wash stays
  });

  it('a tree change re-stamps the hover wash on the FRESH elements (full rebuild)', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(tokc([1], 1)); // (a|+b) — typing glues into the token, the paren cell paths stay [0]/[4]
    hover(glyphEl(controller, [0], 'open'));
    const before = controller.getRendered()!;
    const openBefore = glyphEl(controller, [0], 'open');
    expect(openBefore.classList.contains('integral-fence-hover')).toBe(true);
    key(container, 'x'); // (ax|+b) — commitState → full rebuild, pointer still on the paren
    expect(controller.getRendered()).not.toBe(before);
    const openAfter = glyphEl(controller, [0], 'open');
    expect(openAfter).not.toBe(openBefore);
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
  });

  it('a tree change that MOVES the hovered fence (stale cell path) drops the wash until re-hover', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    container.focus();
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
    controller.placeCaret(rowc([], 0));
    key(container, 'x'); // typed at the formula start: x splices in as cell 0, the parens move to [1]/[3]
    expect(washedRefs(controller)).toEqual([]); // stale ref = dangling = no wash
    const openInfo = [...controller.getRendered()!.fenceGlyphs.values()].find((v) => v.side === 'open')!;
    expect(openInfo.path).toEqual([1]);
    hover(glyphEl(controller, openInfo.path, 'open')); // pointer re-enters the paren
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', openInfo.path, 'open']),
      JSON.stringify([')', [3], 'close']),
    ]);
  });

  it('a fn hovered at either paren washes the fn pair', () => {
    const { controller } = mk(fn('sin', [sym('a')]));
    hover(glyphEl(controller, [], 'close')); // sin(a|)
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
  });

  it('a close:false fn\'s open paren is dangling on hover — no wash', () => {
    const { controller } = mk(expr(fn('sin', [], false), sym('a')));
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toEqual([]);
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-hover')).toBe(false);
  });

  it('commit and destroy clear the hover wash', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
    controller.commit(); // the session ends — no stuck wash at rest
    expect(washedRefs(controller)).toEqual([]);
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toHaveLength(2);
    controller.destroy(); // teardown never leaves a stuck wash behind
    expect(washedRefs(controller)).toEqual([]);
    expect(container).toBeTruthy();
  });
});
