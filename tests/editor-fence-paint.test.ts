// @vitest-environment jsdom
// Paren redesign 2026-12-14, chunk 2: the caret-touch fence PAINT. When the
// caret touches a paren, that glyph AND its match carry `.integral-fence-paint`
// (color #2d6247, injected by ensureCaretStyles). Touch rule (engine matchers,
// pinned in engine-fence-partner.test.ts): parens on both sides of the caret →
// the RIGHT one wins (`)|)` paints the second); no paren on the right → the
// left one counts; inside nested groups only the innermost pair. A DANGLING
// paren (no partner) gets NO paint. The paint follows caret-only moves
// surgically (same elements, no MathML rebuild), re-stamps on every full
// rebuild, shows only while the caret overlay shows (focused / static caret),
// and clears on blur.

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
const tokc = (path: Path, index: number): Caret => ({ kind: 'token', path, index });

const mk = (root: NodeJson, opts: { staticCaret?: boolean } = {}): { container: HTMLElement; controller: EditorController } => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const controller = new EditorController(container, { envelope: { v: 1, root }, staticCaret: opts.staticCaret });
  return { container, controller };
};

/** The painted fence refs as sorted JSON triples [glyph, path, side]. */
const paintedRefs = (controller: EditorController): string[] => {
  const out: string[] = [];
  for (const [el, info] of controller.getRendered()!.fenceGlyphs) {
    if (el.classList.contains('integral-fence-paint')) out.push(JSON.stringify([el.textContent, info.path, info.side]));
  }
  return out.sort();
};

const glyph = (controller: EditorController, path: Path, side: 'open' | 'close'): Element =>
  controller.getRendered()!.fenceByRef.get(fenceRefKey({ path, side }))!;

const key = (container: HTMLElement, k: string): void => {
  container.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
};

describe('chunk 2 — caret-touch fence paint (#2d6247 on glyph + match)', () => {
  it('the style is injected once per document with the paint color', () => {
    mk(group(sym('a')));
    const style = document.head.querySelector('style');
    expect(style?.textContent).toContain('.integral-fence-paint');
    expect(style?.textContent).toContain('#2d6247');
  });

  it('a caret touching a closed group paints BOTH its glyphs; mid-content paints none', () => {
    const { container, controller } = mk(group(op('add', sym('a'), sym('b'))));
    container.focus();
    controller.placeCaret(rowc(['child'], 0)); // (|a+b) — touches the open paren
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
    controller.placeCaret(rowc(['child'], 2)); // (a+b|) — touches the close paren
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
    controller.placeCaret(rowc(['child'], 1)); // (a|+b) — no paren adjacent
    expect(paintedRefs(controller)).toEqual([]);
  });

  it('parens touching both sides of the caret: the RIGHT one paints (with ITS match)', () => {
    // (a + (b + ) ) — two unclosed groups, two movable close tokens pairing them
    const root = op('add', group(sym('a'), false), group(sym('b'), false), fence([0]), fence([1]));
    const { container, controller } = mk(root);
    container.focus();
    controller.placeCaret(rowc([], 3)); // seam between the two fence tokens: )|)
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [1], 'open']),
      JSON.stringify([')', [3], 'close']),
    ]);
    // the left fence token + its group stay unpainted
    expect(glyph(controller, [2], 'close').classList.contains('integral-fence-paint')).toBe(false);
    expect(glyph(controller, [0], 'open').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('a dangling paren gets NO paint — it stays in normal text color', () => {
    const { container, controller } = mk(imp(sym('a'), fence())); // a)
    container.focus();
    controller.placeCaret(rowc([], 1)); // a|)
    expect(paintedRefs(controller)).toEqual([]);
    controller.placeCaret(rowc([], 2)); // a)| — left side counts, still dangling
    expect(paintedRefs(controller)).toEqual([]);
    expect(glyph(controller, [1], 'close').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('inside nested groups only the INNERMOST pair paints', () => {
    const { container, controller } = mk(group(group(sym('a')))); // ((a))
    container.focus();
    controller.placeCaret(tokc(['child', 'child'], 1)); // ((a|))
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', ['child'], 'open']),
      JSON.stringify([')', ['child'], 'close']),
    ]);
    expect(glyph(controller, [], 'open').classList.contains('integral-fence-paint')).toBe(false);
    expect(glyph(controller, [], 'close').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('a fn caret touching its parens paints the fn pair', () => {
    const { container, controller } = mk(fn('sin', [sym('a')]));
    container.focus();
    controller.placeCaret(rowc([], 0)); // sin(|a)
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
  });

  it('the paint follows a caret-only move SURGICALLY — same elements, no rebuild', () => {
    const { container, controller } = mk(group(op('add', sym('a'), sym('b'))));
    container.focus();
    controller.placeCaret(rowc(['child'], 0));
    const rendered = controller.getRendered()!;
    const openEl = glyph(controller, [], 'open');
    const closeEl = glyph(controller, [], 'close');
    expect(openEl.classList.contains('integral-fence-paint')).toBe(true);
    expect(closeEl.classList.contains('integral-fence-paint')).toBe(true);
    controller.placeCaret(rowc(['child'], 1)); // a caret-only move: no MathML rebuild
    expect(controller.getRendered()).toBe(rendered);
    expect(openEl.classList.contains('integral-fence-paint')).toBe(false);
    expect(closeEl.classList.contains('integral-fence-paint')).toBe(false);
  });

  it('blur clears the paint, focus restores it', () => {
    const { container, controller } = mk(group(sym('a')));
    container.focus();
    controller.placeCaret(tokc(['child'], 0));
    expect(paintedRefs(controller)).toHaveLength(2);
    container.blur();
    expect(paintedRefs(controller)).toEqual([]);
    container.focus();
    expect(paintedRefs(controller)).toHaveLength(2);
  });

  it('a static view-only caret paints without focus', () => {
    const { controller } = mk(group(sym('a')), { staticCaret: true });
    controller.placeCaret(tokc(['child'], 0));
    expect(paintedRefs(controller)).toHaveLength(2);
  });

  it('a tree change re-stamps the paint on the FRESH elements (full rebuild)', () => {
    const { container, controller } = mk(group(sym('a')));
    container.focus();
    controller.placeCaret(tokc(['child'], 1)); // (a|) — touches the close paren
    const before = controller.getRendered()!;
    const closeBefore = glyph(controller, [], 'close');
    expect(closeBefore.classList.contains('integral-fence-paint')).toBe(true);
    key(container, 'x'); // (ax|) — commitState → full rebuild, caret still at content end
    expect(controller.getRendered()).not.toBe(before);
    const closeAfter = glyph(controller, [], 'close');
    expect(closeAfter).not.toBe(closeBefore);
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
  });
});
