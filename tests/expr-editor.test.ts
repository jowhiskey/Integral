// @vitest-environment jsdom
// The expr editor surface (2026-12-15 expr-node rework, chunk 4 — EDITOR): an
// expr renders as a plain <mrow> of its cell fragments (each cell addressed
// by its index step); an ILLEGAL juxtaposition boundary renders the classed
// seam marker at exactly the gate's seam indices (exprSeamIndicesOf), in both
// renderers byte-parallel; an expr PAREN GLYPH CELL joins the fence element
// map keyed by its cell path + side (ruling 4), so the caret-touch pair paint
// (#2d6247) and the hover wash (#2d6247 + #b9f1df) apply to expr parens
// exactly like container fences — right-of-caret wins, dangling gets neither.
// The classifier is untouched (it stamps cell nodes like any other); the fn
// container fences keep their own map entries alongside the paren glyph cells.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON, toMathML, type Envelope, type ExprGlyph, type NodeJson, type Path } from '../src/ast/index.js';
import { caretResolvesIn, type Caret } from '../src/engine/index.js';
import { EditorController } from '../src/editor/controller.js';
import { hitFromMouseEvent, caretFromHit } from '../src/editor/click.js';
import { buildMathML, fenceRefKey, pathKey } from '../src/editor/mathml-dom.js';
import { shape } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });

const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });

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

/** The washed (hovered) fence refs, same triple shape. */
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

describe('chunk 4 — buildMathML: the expr mrow, cell paths, seam markers', () => {
  it('an expr root renders a plain mrow; every cell is addressed by its index step', () => {
    const rendered = buildMathML(fromJSON(env(expr(num(2), glyph('+'), num(3))))!, document);
    const mrow = rendered.math.firstElementChild;
    expect(mrow?.tagName).toBe('mrow');
    expect(mrow?.childElementCount).toBe(3);
    expect(rendered.elementByPath.get(pathKey([]))?.tagName).toBe('mrow');
    expect(rendered.elementByPath.get(pathKey([0]))?.textContent).toBe('2');
    expect(rendered.elementByPath.get(pathKey([1]))?.textContent).toBe('+');
    expect(rendered.elementByPath.get(pathKey([2]))?.textContent).toBe('3');
    // display glyphs: * renders ×, - renders −; parens are fenced mo
    const r2 = buildMathML(fromJSON(env(expr(glyph('*'), glyph('-'), glyph('('), glyph(')'))))!, document);
    expect(shape(r2.math)).toBe('<math><mrow><mo>#×</mo><mo>#−</mo><mo>#(</mo><mo>#)</mo></mrow></math>');
  });

  it('the seam marker renders at exactly the gate indices — [5,3] seams at boundary 1', () => {
    const rendered = buildMathML(fromJSON(env(expr(num(5), num(3))))!, document);
    const mrow = rendered.math.firstElementChild!;
    expect(mrow.childElementCount).toBe(3);
    const marker = mrow.children[1];
    expect(marker.tagName).toBe('mspace');
    expect(marker.getAttribute('class')).toBe('integral-seam');
    expect(marker.getAttribute('style')).toBe('background:#c62828');
    expect(rendered.seamGaps.get(marker)).toEqual({ path: [], index: 1 });
    expect(rendered.gapBySeam.get(`${pathKey([])}/1`)).toBe(marker);
    expect(shape(rendered.math)).toBe('<math><mrow><mn>#5</mn><mspace></mspace><mn>#3</mn></mrow></math>');
  });

  it('legal juxtapositions and fences never seam: [5,+,3], [2,+,3,)] and [a,b] — no marker; (5)3 DOES seam at 3', () => {
    const legal = (root: NodeJson): boolean => {
      const r = buildMathML(fromJSON(env(root))!, document);
      return !shape(r.math).includes('<mspace></mspace>');
    };
    expect(legal(expr(num(5), glyph('+'), num(3)))).toBe(true);
    expect(legal(expr(num(2), glyph('+'), num(3), glyph(')')))).toBe(true); // dangling fence breaks adjacency
    expect(legal(expr(sym('a'), sym('b')))).toBe(false); // sym-sym IS an illegal pair (left not num/span/structure) — marker renders
    expect(legal(expr(num(5), sym('a')))).toBe(true); // num-sym is the legal implicit product
    const spanNum = buildMathML(fromJSON(env(expr(glyph('('), num(5), glyph(')'), num(3))))!, document);
    expect(shape(spanNum.math)).toBe('<math><mrow><mo>#(</mo><mn>#5</mn><mo>#)</mo><mspace></mspace><mn>#3</mn></mrow></math>');
    expect(spanNum.gapBySeam.get(`${pathKey([])}/3`)).toBeDefined();
  });

  it('string renderer parity: toMathML carries the same SEAM_MARKER bytes at the same indices', () => {
    expect(toMathML(fromJSON(env(expr(num(5), num(3))))!)).toBe(
      '<math><mrow><mn>5</mn><mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/><mn>3</mn></mrow></math>',
    );
    // a seam-free expr keeps the plain mrow (chunk-1 pins unchanged)
    expect(toMathML(fromJSON(env(expr(num(1), glyph('-'), num(2))))!)).toBe(
      '<math><mrow><mn>1</mn><mo>−</mo><mn>2</mn></mrow></math>',
    );
  });

  it('the classifier is untouched: a sym cell inside an expr gets its class as before', () => {
    const rendered = buildMathML(fromJSON(env(expr(sym('x'), glyph('+'), num(1))))!, document, {
      classify: (node) => (node.type === 'sym' ? 'integral-variable' : null),
    });
    expect(rendered.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe('integral-variable');
    expect(rendered.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(null);
  });
});

describe('chunk 4 — fence element map: expr paren glyph cells keyed by cell path + side', () => {
  it('paren glyph cells register in fenceGlyphs/fenceByRef; operator glyphs do not', () => {
    const rendered = buildMathML(fromJSON(env(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))!, document);
    expect(rendered.fenceGlyphs.size).toBe(2);
    const open = rendered.fenceByRef.get(fenceRefKey({ path: [0], side: 'open' }))!;
    const close = rendered.fenceByRef.get(fenceRefKey({ path: [4], side: 'close' }))!;
    expect(open.textContent).toBe('(');
    expect(close.textContent).toBe(')');
    expect(rendered.fenceGlyphs.get(open)).toEqual({ path: [0], side: 'open' });
    expect(rendered.fenceGlyphs.get(close)).toEqual({ path: [4], side: 'close' });
    // the '+' glyph cell at [2] is NOT a fence glyph
    expect(rendered.fenceGlyphs.has(rendered.elementByPath.get(pathKey([2]))!)).toBe(false);
    // a non-paren-only expr has an empty fence map
    const plain = buildMathML(fromJSON(env(expr(num(2), glyph('+'), num(3))))!, document);
    expect(plain.fenceGlyphs.size).toBe(0);
  });

  it('clicking a paren glyph cell stays a NODE hit (its own uid wins — same-path guard), not a fence hit', () => {
    const rendered = buildMathML(fromJSON(env(expr(glyph('('), sym('a'), glyph(')'))))!, document);
    const openMo = rendered.fenceByRef.get(fenceRefKey({ path: [0], side: 'open' }))!;
    const hit = hitFromMouseEvent({ target: openMo, clientX: 0 } as unknown as MouseEvent, rendered);
    expect(hit.kind).toBe('node');
    expect(hit.kind === 'node' && pathKey(hit.path)).toBe(pathKey([0]));
  });
});

describe('chunk 4 — clicks on the expr seam marker (illegal split → two edge stations)', () => {
  it('[5,3]: left half → the left num\'s end, right half → the right num\'s offset 0', () => {
    const e = env(expr(num(5), num(3)));
    const left = caretFromHit(e, { kind: 'seamGap', path: [], index: 1, fraction: 0.25 });
    const right = caretFromHit(e, { kind: 'seamGap', path: [], index: 1, fraction: 0.75 });
    expect(left).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(right).toEqual({ kind: 'token', path: [1], index: 0 });
    expect(caretResolvesIn(e, left)).toBe(true);
    expect(caretResolvesIn(e, right)).toBe(true);
  });

  it('(5)3 seams at boundary 3: left half → the close-paren cell\'s edge, right half → the num\'s offset 0', () => {
    const e = env(expr(glyph('('), num(5), glyph(')'), num(3)));
    expect(caretFromHit(e, { kind: 'seamGap', path: [], index: 3, fraction: 0.25 })).toEqual({ kind: 'node', path: [2] });
    expect(caretFromHit(e, { kind: 'seamGap', path: [], index: 3, fraction: 0.75 })).toEqual({ kind: 'token', path: [3], index: 0 });
  });
});

describe('chunk 4 — caret-touch paren paint on expr glyph cells (#2d6247 on glyph + match)', () => {
  it('a caret touching a matched expr paren pair paints BOTH glyph cells; mid-content paints none', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0)); // (|a+b) — touches the open paren
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
    controller.placeCaret(rowc([], 5)); // (a+b|) — touches the close paren
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
    controller.placeCaret(rowc([], 2)); // (a|+b) — no paren adjacent
    expect(paintedRefs(controller)).toEqual([]);
  });

  it('parens on both sides of the caret: the RIGHT one paints (with ITS match)', () => {
    // (a)(b) — cells ['(', a, ')', '(', b, ')']
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')'), glyph('('), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 3)); // )|(
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [3], 'open']),
      JSON.stringify([')', [5], 'close']),
    ]);
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-paint')).toBe(false);
    expect(glyphEl(controller, [2], 'close').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('a dangling paren glyph cell gets NO paint', () => {
    const { container, controller } = mk(expr(sym('a'), glyph(')'))); // a)
    container.focus();
    controller.placeCaret(rowc([], 1)); // a|)
    expect(paintedRefs(controller)).toEqual([]);
    controller.placeCaret(rowc([], 2)); // a)| — left side counts, still dangling
    expect(paintedRefs(controller)).toEqual([]);
    expect(glyphEl(controller, [1], 'close').classList.contains('integral-fence-paint')).toBe(false);
  });

  it('a node caret standing on a paren glyph cell touches that glyph', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    container.focus();
    controller.placeCaret({ kind: 'node', path: [2] }); // standing on the ) cell
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [2], 'close']),
    ]);
  });

  it('the paint follows a caret-only move SURGICALLY — same elements, no rebuild; blur clears', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0));
    const rendered = controller.getRendered()!;
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-paint')).toBe(true);
    controller.placeCaret(rowc([], 1)); // (|a) — still touches the open paren? no: a is at [1]... row 1 = before 'a' → fenceAt(1)=null, fenceAt(0)=[0] → still paints
    expect(controller.getRendered()).toBe(rendered);
    controller.placeCaret({ kind: 'token', path: [1], index: 1 }); // (a|) — touches the close paren
    expect(paintedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [2], 'close']),
    ]);
    container.blur();
    expect(paintedRefs(controller)).toEqual([]);
  });
});

describe('chunk 4 — paren hover wash on expr glyph cells (#2d6247 + #b9f1df)', () => {
  it('hovering a matched expr paren washes both glyphs; a dangling paren gets neither; coexists with the caret paint', () => {
    const { container, controller } = mk(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    container.focus();
    controller.placeCaret(rowc([], 0)); // caret paint on the pair already
    hover(glyphEl(controller, [0], 'open'));
    expect(washedRefs(controller)).toEqual([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]);
    // coexistence: both classes on the same glyphs
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-paint')).toBe(true);
    expect(glyphEl(controller, [0], 'open').classList.contains('integral-fence-hover')).toBe(true);
    container.dispatchEvent(new MouseEvent('mouseleave', { cancelable: true }));
    expect(washedRefs(controller)).toEqual([]);
    // the caret paint survives the hover leaving
    expect(paintedRefs(controller)).toHaveLength(2);
  });

  it('hovering a dangling close paren cell washes nothing', () => {
    const { controller } = mk(expr(sym('a'), glyph(')')));
    hover(glyphEl(controller, [1], 'close'));
    expect(washedRefs(controller)).toEqual([]);
    expect(glyphEl(controller, [1], 'close').classList.contains('integral-fence-hover')).toBe(false);
  });
});
