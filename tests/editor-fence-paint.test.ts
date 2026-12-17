// @vitest-environment jsdom
// Paren redesign 2026-12-14, chunk 2, ported to v2 (2026-12-15 rework): the
// caret-touch fence PAINT. When the caret touches a paren glyph, that glyph
// AND its match carry `.integral-fence-paint` (color #2d6247, injected by
// ensureCaretStyles). In v2 the fence glyphs are the fn open/close parens AND
// the expr paren glyph CELLS; the controller resolves the pair through
// parenAtCaret/parenPartnerOf (a local stack-scan per expr — cross-expr parens
// never match) and fenceAtCaret/fencePartnerOf (fn). Touch rule (engine
// matchers): parens on both sides of the caret → the RIGHT one wins (`)|)`
// paints the second); no paren on the right → the left one counts; inside a
// nested paren run only the innermost pair. A DANGLING paren (no partner —
// an unmatched glyph cell or a close:false fn's open) gets NO paint. The
// paint follows caret-only moves surgically (same elements, no MathML
// rebuild), re-stamps on every full rebuild, shows only while the caret
// overlay shows (focused / static caret), and clears on blur.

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

/** The painted fence refs as sorted JSON triples [glyph, path, side]. */
const paintedRefs = (controller: EditorController): string[] => {
  const out: string[] = [];
  for (const [el, info] of controller.getRendered()!.fenceGlyphs) {
    if (el.classList.contains('integral-fence-paint')) out.push(JSON.stringify([el.textContent, info.path, info.side]));
  }
  return out.sort();
};

const glyphEl = (controller: EditorController, path: Path, side: 'open' | 'close'): Element =>
  controller.getRendered()!.fenceByRef.get(fenceRefKey({ path, side }))!;

const key = (container: HTMLElement, k: string): void => {
  container.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
};

describe('chunk 2 (v2) — caret-touch fence paint (#2d6247 on glyph + match)', () => {
  it('the style is injected once per document with the paint color', () => {
    mk(expr(glyph('('), sym('a'), glyph(')')));
    const style = document.head.querySelector('style');
    expect(style?.textContent).toContain('.integral-fence-paint');
    expect(style?.textContent).toContain('#2d6247');
  });

  it('a caret touching a closed paren pair paints BOTH its glyph cells; mid-content paints none', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0)); // (|a+b) — touches the open paren cell [0]
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
    controller.placeCaret(rowc([], 5)); // (a+b|) — touches the close paren cell [4]
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
    controller.placeCaret(rowc([], 2)); // (a|+b) — no paren adjacent
    expect(paintedRefs(controller)).toEqual([]);
  });

  it('parens touching both sides of the caret: the RIGHT one paints (with ITS match)', () => {
    // (a)(b) — cells ['(', a, ')', '(', b, ')']
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')'), glyph('('), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 3)); // )|(
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [3], 'open']),
      JSON.stringify([')', [5], 'close']),
    ]);
    // the left pair stays unpainted
    expect(glyphEl(controller, [2], 'close').classList.contains('integral-fence-paint')).toBe(false);
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('a dangling paren glyph cell gets NO paint — it stays in normal text color', () => {
    const { container, controller } = mk(expr(sym('a'), glyph(')'))); // a)
    container.focus();
    controller.placeCaret(rowc([], 1)); // a|)
    expect(paintedRefs(controller)).toEqual([]);
    controller.placeCaret(rowc([], 2)); // a)| — left side counts, still dangling
    expect(paintedRefs(controller)).toEqual([]);
    expect(glyphEl(controller, [1], 'close').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('inside a nested paren run only the INNERMOST pair paints', () => {
    const { container, controller } = mk(expr(glyph('('), glyph('('), sym('a'), glyph(')'), glyph(')'))); // ((a))
    container.focus();
    controller.placeCaret(tokc([2], 1)); // ((a|))
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [1], 'open']),
      JSON.stringify([')', [3], 'close']),
    ]);
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-paint')).toBe(false);
    expect(glyphEl(controller, [4], 'close').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('cross-expr parens never match: the outer pair scans only its own expr; the inner ) stays dangling', () => {
    // ( frac(□, a) ) — cells ['(', frac, ')']; the frac den holds expr(a, ')')
    const { container, controller } = mk(expr(glyph('('), frac(null, expr(sym('a'), glyph(')'))), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0)); // (|…) — the stack scan pairs [0] with [2], never the inner cell
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [2], 'close']),
    ]);
    controller.placeCaret(rowc([1, 'den'], 2)); // inside the den expr at its dangling )|
    expect(paintedRefs(controller)).toEqual([]);
  });

  it('a fn caret touching its parens paints the fn pair', () => {
    const { container, controller } = mk(fn('sin', [sym('a')]));
    container.focus();
    controller.placeCaret(rowc([], 0)); // sin(|a)
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
    controller.placeCaret(rowc([], 1)); // sin(a|)
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]);
  });

  it('a close:false fn\'s open paren is dangling — no partner, no paint', () => {
    const { container, controller } = mk(expr(fn('sin', [], false), sym('a')));
    container.focus();
    controller.placeCaret({ kind: 'node', path: [0], side: 'left' }); // against the open paren
    expect(paintedRefs(controller)).toEqual([]);
  });

  it('the paint follows a caret-only move SURGICALLY — same elements, no rebuild', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0));
    const rendered = controller.getRendered()!;
    const openEl = glyphEl(controller, [0], 'open');
    const closeEl = glyphEl(controller, [4], 'close');
    expect(openEl.classList.contains('integral-fence-paint')).toBe(true);
    expect(closeEl.classList.contains('integral-fence-paint')).toBe(true);
    controller.placeCaret(rowc([], 2)); // (a|+b) — a caret-only move: no MathML rebuild
    expect(controller.getRendered()).toBe(rendered);
    expect(openEl.classList.contains('integral-fence-paint')).toBe(false);
    expect(closeEl.classList.contains('integral-fence-paint')).toBe(false);
  });

  it('blur clears the paint, focus restores it', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    container.focus();
    controller.placeCaret(tokc([1], 1)); // (a|)
    expect(paintedRefs(controller)).toHaveLength(2);
    container.blur();
    expect(paintedRefs(controller)).toEqual([]);
    container.focus();
    expect(paintedRefs(controller)).toHaveLength(2);
  });

  it('a static view-only caret paints without focus', () => {
    const { controller } = mk(expr(glyph('('), sym('a'), glyph(')')), { staticCaret: true });
    controller.placeCaret(rowc([], 0));
    expect(paintedRefs(controller)).toHaveLength(2);
  });

  it('a host-held caret keeps painting (blinking, not static) while the container is unfocused', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    const caret = container.querySelector('.integral-caret') as HTMLElement;
    container.focus();
    controller.placeCaret(tokc([1], 1)); // (a|)
    container.blur();
    expect(caret.style.display).toBe('none');
    controller.holdCaret(true); // focus parked in the host's own chrome
    expect(caret.style.display).not.toBe('none');
    expect(caret.classList.contains('integral-caret-static')).toBe(false);
    expect(paintedRefs(controller)).toHaveLength(2); // the fence pair paints with it
    controller.holdCaret(false);
    expect(caret.style.display).toBe('none');
    controller.holdCaret(true);
    container.focus(); // real focus supersedes the hold…
    container.blur();
    expect(caret.style.display).toBe('none'); // …so the hold does not survive it
  });

  it('a tree change re-stamps the paint on the FRESH elements (full rebuild)', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    container.focus();
    controller.placeCaret(tokc([1], 1)); // (a|) — touches the close paren cell [2]
    const before = controller.getRendered()!;
    const closeBefore = glyphEl(controller, [2], 'close');
    expect(closeBefore.classList.contains('integral-fence-paint')).toBe(true);
    key(container, 'x'); // (ax|) — commitState → full rebuild, caret still at the content end
    expect(controller.getRendered()).not.toBe(before);
    const closeAfter = glyphEl(controller, [2], 'close');
    expect(closeAfter).not.toBe(closeBefore);
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [2], 'close']),
    ]);
  });
});
