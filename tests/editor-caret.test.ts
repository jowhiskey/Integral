// @vitest-environment jsdom
// Caret geometry: given caret states + stubbed element rects, the caret anchor
// (and the overlay div's coordinates inside the container) match pinned values
// per caret kind: node / slot / row (seam before a cell, after the last cell,
// empty cell placeholder, empty row) / empty formula.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON, toJSON, type Envelope } from '../src/ast/index.js';
import type { Caret } from '../src/engine/index.js';
import { caretAnchor, updateCaretOverlay } from '../src/editor/caret-overlay.js';
import { EditorController } from '../src/editor/controller.js';
import { buildMathML, caretKey, pathKey } from '../src/editor/mathml-dom.js';
import { asDomRect, stubRects, type Rect } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const sym = (name: string) => ({ type: 'sym', name }) as const;
const num = (value: number) => ({ type: 'num', value }) as const;

describe('caretAnchor per caret kind (stubbed rects)', () => {
  it('node caret → left edge of the node extent; slot caret → placeholder; empty → math element', () => {
    // frac(5, □)
    const env: Envelope = { v: 1, root: { type: 'frac', num: num(5), den: null } };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.setMath({ left: 100, top: 50, width: 40, height: 30 });
    stub.syncPath(rendered, {
      '[]': { left: 105, top: 55, width: 30, height: 20 },
      '["num"]': { left: 110, top: 58, width: 8, height: 8 },
    });
    stub.syncCaret(rendered, {
      [caretKey({ kind: 'slot', path: [], slot: 'den' })]: { left: 110, top: 70, width: 8, height: 8 },
    });

    expect(caretAnchor(env, { kind: 'node', path: [] }, rendered)).toEqual({ x: 105, y: 55, height: 20 });
    expect(caretAnchor(env, { kind: 'node', path: ['num'] }, rendered)).toEqual({ x: 110, y: 58, height: 8 });
    expect(caretAnchor(env, { kind: 'slot', path: [], slot: 'den' }, rendered)).toEqual({ x: 110, y: 70, height: 8 });

    const emptyEnv: Envelope = { v: 1, root: null };
    const emptyRendered = buildMathML(null, document);
    expect(caretAnchor(emptyEnv, { kind: 'empty' }, emptyRendered)).toEqual({ x: 100, y: 50, height: 30 });
  });

  it('row caret → left edge of the addressed cell, right edge after the last cell, bare cell at the flanking glyph, empty row', () => {
    // add(a, □, b) — re-pinned (T7 split): the op row's null cell has NO
    // placeholder element; the caret anchors at the PRECEDING separator
    // glyph's right edge (the anchor fallback for bare cells).
    const env: Envelope = { v: 1, root: { type: 'op', op: 'add', args: [sym('a'), null, sym('b')] } };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.syncPath(rendered, {
      '[]': { left: 0, top: 0, width: 35, height: 10 },
      '[0]': { left: 0, top: 0, width: 10, height: 10 },
      '[2]': { left: 25, top: 0, width: 10, height: 10 },
    });
    const sep1 = [...rendered.separators.entries()].find(([, s]) => s.index === 1)![0];
    const sep2 = [...rendered.separators.entries()].find(([, s]) => s.index === 2)![0];
    stub.set(sep1, { left: 10, top: 0, width: 5, height: 10 });
    stub.set(sep2, { left: 20, top: 0, width: 5, height: 10 });

    expect(caretAnchor(env, { kind: 'row', path: [], index: 0 }, rendered)).toEqual({ x: 0, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'row', path: [], index: 1 }, rendered)).toEqual({ x: 15, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'row', path: [], index: 2 }, rendered)).toEqual({ x: 25, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'row', path: [], index: 3 }, rendered)).toEqual({ x: 35, y: 0, height: 10 });

    // empty row: the seam anchors at the row owner's own element
    const emptyRowEnv: Envelope = { v: 1, root: { type: 'op', op: 'add', args: [] } };
    const emptyRow = buildMathML(fromJSON(emptyRowEnv), document);
    stub.syncPath(emptyRow, { '[]': { left: 3, top: 4, width: 10, height: 12 } });
    expect(caretAnchor(emptyRowEnv, { kind: 'row', path: [], index: 0 }, emptyRow)).toEqual({ x: 3, y: 4, height: 12 });
  });

  it('2026-12-13 (rec-mxls1ktq-3 + rec-mxlslofl-8): a bare null cell in an implicit row renders the gap marker and anchors AT it — the marker’s right edge when it flanks the cell’s left (the gap’s end); the end seam behind a trailing null anchors at that marker’s right edge too (was: the last filled cell’s edge / no paint); an all-null row (no marker) keeps the row-left fallback', () => {
    // jmp(x, null) — the trailing pending null renders the gap marker at boundary 1
    const env: Envelope = { v: 1, root: { type: 'op', op: 'multiply', args: [sym('x'), null], implicit: true } };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.setMath({ left: 0, top: 0, width: 30, height: 10 });
    stub.syncPath(rendered, {
      '[]': { left: 0, top: 0, width: 30, height: 10 },
      '[0]': { left: 0, top: 0, width: 10, height: 10 },
    });
    const gap1 = [...rendered.seamGaps.entries()].find(([, g]) => g.index === 1)![0];
    stub.set(gap1, { left: 10, top: 0, width: 5, height: 10 });
    expect(caretAnchor(env, { kind: 'row', path: [], index: 1 }, rendered)).toEqual({ x: 15, y: 0, height: 10 }); // the gap marker's right edge
    expect(caretAnchor(env, { kind: 'row', path: [], index: 2 }, rendered)).toEqual({ x: 15, y: 0, height: 10 }); // end seam behind the trailing null: same marker edge

    // a middle null anchors at the marker flanking its left
    const env2: Envelope = { v: 1, root: { type: 'op', op: 'multiply', args: [sym('x'), null, sym('y')], implicit: true } };
    const r2 = buildMathML(fromJSON(env2), document);
    stub.syncPath(r2, {
      '[]': { left: 0, top: 0, width: 40, height: 10 },
      '[0]': { left: 0, top: 0, width: 10, height: 10 },
      '[2]': { left: 30, top: 0, width: 10, height: 10 },
    });
    const m1 = [...r2.seamGaps.entries()].find(([, g]) => g.index === 1)![0];
    const m2 = [...r2.seamGaps.entries()].find(([, g]) => g.index === 2)![0];
    stub.set(m1, { left: 10, top: 0, width: 5, height: 10 });
    stub.set(m2, { left: 20, top: 0, width: 5, height: 10 });
    expect(caretAnchor(env2, { kind: 'row', path: [], index: 1 }, r2)).toEqual({ x: 15, y: 0, height: 10 });

    // all-null row: no marker renders — the glyph-less fallback (row owner's left edge) stands
    const env3: Envelope = { v: 1, root: { type: 'op', op: 'multiply', args: [null, null], implicit: true } };
    const r3 = buildMathML(fromJSON(env3), document);
    expect(r3.seamGaps.size).toBe(0);
    stub.syncPath(r3, { '[]': { left: 3, top: 4, width: 10, height: 12 } });
    expect(caretAnchor(env3, { kind: 'row', path: [], index: 0 }, r3)).toEqual({ x: 3, y: 0, height: 10 });
  });

  it('unit node caret → left edge of the whole fragment (value first), not the label', () => {
    const env: Envelope = { v: 1, root: { type: 'unit', value: num(50), unit: 'mm' } };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.syncPath(rendered, {
      '["value"]': { left: 0, top: 0, width: 10, height: 10 },
      '[]': { left: 24, top: 0, width: 6, height: 10 }, // own element = the upright label
    });
    // extent spans first..last fragment element: value mn .. label mi
    expect(caretAnchor(env, { kind: 'node', path: [] }, rendered)).toEqual({ x: 0, y: 0, height: 10 });
  });

  it('unit LABEL token carets interpolate within the label element (S-104), not the whole unit extent; the seam paints midway (OA-unit-seam-paint, I-22)', () => {
    const env: Envelope = { v: 1, root: { type: 'unit', value: num(50), unit: 'mm' } };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.syncPath(rendered, {
      '["value"]': { left: 0, top: 0, width: 10, height: 10 }, // value mn: x 0..10 (right edge 10)
      '[]': { left: 24, top: 0, width: 6, height: 10 }, // label mi: x 24..30
    });
    // OA-unit-seam-paint (I-22, ruled live 2026-11-10): the seam (label@0)
    // paints MID-WAY between the value's right edge (10) and the label's
    // left edge (24) → 17 — consistently, not snug at the label (24)
    expect(caretAnchor(env, { kind: 'token', path: [], index: 0 }, rendered)).toEqual({ x: 17, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 1 }, rendered)).toEqual({ x: 27, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 2 }, rendered)).toEqual({ x: 30, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 3 }, rendered)).toEqual(null); // out of the label
    // the seam's TWIN state (the value's end) paints at the same midway x
    expect(caretAnchor(env, { kind: 'token', path: ['value'], index: 2 }, rendered)).toEqual({ x: 17, y: 0, height: 10 });
    // in-value offsets still interpolate over the value extent (unchanged)
    expect(caretAnchor(env, { kind: 'token', path: ['value'], index: 0 }, rendered)).toEqual({ x: 0, y: 0, height: 10 });
    expect(caretAnchor(env, { kind: 'token', path: ['value'], index: 1 }, rendered)).toEqual({ x: 5, y: 0, height: 10 });
  });

  it('sub LABEL token carets anchor within their own label element (T9), base and script separately', () => {
    const env: Envelope = { v: 1, root: { type: 'sub', base: 'x', sub: 'max' } };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    const labels = rendered.subLabels.get('[]')!;
    expect(labels).toBeDefined();
    stub.set(labels.base, { left: 0, top: 2, width: 4, height: 8 });
    stub.set(labels.script, { left: 6, top: 0, width: 9, height: 6 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 0, label: 'base' }, rendered)).toEqual({ x: 0, y: 2, height: 8 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 1, label: 'base' }, rendered)).toEqual({ x: 4, y: 2, height: 8 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 0, label: 'sub' }, rendered)).toEqual({ x: 6, y: 0, height: 6 });
    expect(caretAnchor(env, { kind: 'token', path: [], index: 2, label: 'sub' }, rendered)).toEqual({ x: 12, y: 0, height: 6 });
    // a label-less token caret on a sub never anchors
    expect(caretAnchor(env, { kind: 'token', path: [], index: 0 }, rendered)).toEqual(null);
  });
});

describe('updateCaretOverlay: the overlay div is positioned relative to the container', () => {
  it('div coordinates = anchor − container rect, per caret kind', () => {
    const container = document.createElement('div');
    container.id = 'container';
    document.body.appendChild(container);
    const stub = stubRects({ container: { left: 100, top: 50, width: 300, height: 40 } });
    stub.setMath({ left: 100, top: 50, width: 300, height: 40 });

    const env: Envelope = { v: 1, root: { type: 'frac', num: num(5), den: null } };
    const controller = new EditorController(container, { envelope: env });
    container.focus(); // OA-caret-focus re-pin (rec-mwes87dv-3): the caret paints only while focused
    const rendered = controller.getRendered()!;
    stub.syncPath(rendered, {
      '[]': { left: 105, top: 55, width: 30, height: 20 },
      '["num"]': { left: 110, top: 58, width: 8, height: 8 },
    });
    stub.syncCaret(rendered, {
      [caretKey({ kind: 'slot', path: [], slot: 'den' })]: { left: 110, top: 70, width: 8, height: 8 },
    });
    const caretDiv = container.querySelector('.integral-caret') as HTMLElement;

    // 4a re-pin (OA-visual-trumps): the seed of an incomplete tree pends in
    // its first empty station — the den slot; its anchor is the placeholder
    controller.updateCaret();
    expect(caretDiv.style.left).toBe('10px');
    expect(caretDiv.style.top).toBe('20px');
    expect(caretDiv.style.height).toBe('8px');
    expect(caretDiv.style.display).toBe('block');

    controller.placeCaret({ kind: 'node', path: ['num'] });
    expect(caretDiv.style.left).toBe('10px');
    expect(caretDiv.style.top).toBe('8px');
    expect(caretDiv.style.height).toBe('8px');

    controller.placeCaret({ kind: 'slot', path: [], slot: 'den' });
    expect(caretDiv.style.left).toBe('10px');
    expect(caretDiv.style.top).toBe('20px');
    expect(caretDiv.style.height).toBe('8px');
  });

  it('empty formula: the caret sits at the math element\'s left edge', () => {
    const container = document.createElement('div');
    container.id = 'container';
    document.body.appendChild(container);
    const stub = stubRects({ container: { left: 100, top: 50, width: 300, height: 40 } });
    stub.setMath({ left: 102, top: 54, width: 0, height: 24 });
    const controller = new EditorController(container, { envelope: { v: 1, root: null } });
    container.focus(); // OA-caret-focus re-pin (rec-mwes87dv-3): the caret paints only while focused
    controller.updateCaret();
    const caretDiv = container.querySelector('.integral-caret') as HTMLElement;
    expect(caretDiv.style.left).toBe('2px');
    expect(caretDiv.style.top).toBe('4px');
    expect(caretDiv.style.height).toBe('24px');
  });

  it('updateCaretOverlay standalone: null anchor hides the div', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects();
    const caretDiv = document.createElement('div');
    const env: Envelope = { v: 1, root: num(1) };
    const rendered = buildMathML(fromJSON(env), document);
    updateCaretOverlay(caretDiv, container, env, { kind: 'node', path: [7] }, rendered); // not in the maps
    expect(caretDiv.style.display).toBe('none');
  });
});

// ——— micro-fix cluster 2026-11-13 (rec-mwes18zj-1 + rec-mwes87dv-3) ———

describe('2026-11-13: glyph-aware token caret + empty-formula caret + focus-gated visibility', () => {
  it('OA-token-glyph-paint (rec-mwes18zj-1): with range layout available, the in-token caret paints at the per-CHARACTER boundary (Range rect), not the even interpolation', () => {
    const env: Envelope = { v: 1, root: sym('smmm') };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.syncPath(rendered, { '[]': { left: 11, top: 12, width: 58.5, height: 20 } });
    // no Range layout (jsdom default): the linear fallback stands
    expect(caretAnchor(env, { kind: 'token', path: [], index: 1 }, rendered)).toEqual({ x: 25.625, y: 12, height: 20 });
    // stub a per-glyph range measurement: s = 5px, each m = 16.17px-ish → boundaries 11, 16, 32, 48, 64
    const widths = [5, 16, 16, 16];
    const proto = Range.prototype as unknown as { getBoundingClientRect?: unknown };
    const had = Object.prototype.hasOwnProperty.call(proto, 'getBoundingClientRect');
    const prev = proto.getBoundingClientRect;
    (proto as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = function (this: Range) {
      let x = 11;
      for (let i = 0; i < this.startOffset && i < widths.length; i++) x += widths[i];
      return asDomRect({ left: x, top: 12, width: 0, height: 20 });
    };
    try {
      expect(caretAnchor(env, { kind: 'token', path: [], index: 0 }, rendered)).toEqual({ x: 11, y: 12, height: 20 });
      expect(caretAnchor(env, { kind: 'token', path: [], index: 1 }, rendered)).toEqual({ x: 16, y: 12, height: 20 }); // after "s", not 25.625
      expect(caretAnchor(env, { kind: 'token', path: [], index: 2 }, rendered)).toEqual({ x: 32, y: 12, height: 20 });
      expect(caretAnchor(env, { kind: 'token', path: [], index: 4 }, rendered)).toEqual({ x: 64, y: 12, height: 20 });
    } finally {
      if (had) (proto as { getBoundingClientRect: unknown }).getBoundingClientRect = prev;
      else delete (proto as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    }
    // the fallback is back once the range layout is gone
    expect(caretAnchor(env, { kind: 'token', path: [], index: 1 }, rendered)).toEqual({ x: 25.625, y: 12, height: 20 });
  });

  it('OA-empty-caret (rec-mwes87dv-3): a 0-height empty <math> rect still paints a full caret line from the computed font metrics (em box centered in the line box)', () => {
    const env: Envelope = { v: 1, root: null };
    const rendered = buildMathML(null, document);
    const stub = stubRects();
    stub.setMath({ left: 102, top: 54, width: 0, height: 0 }); // the degenerate empty-math rect
    document.body.appendChild(rendered.math); // getComputedStyle needs a connected element in jsdom
    // jsdom's math element has no CSSOM .style — set the font through a document stylesheet
    const styleEl = document.createElement('style');
    styleEl.textContent = 'math { font-size: 20px; }';
    document.head.appendChild(styleEl);
    try {
      const a = caretAnchor(env, { kind: 'empty' }, rendered);
      expect(a).not.toBeNull();
      expect(a!.x).toBe(102);
      expect(a!.y).toBeCloseTo(54 + (20 * 1.2 - 20) / 2, 10); // 'normal' line-height ≈ 1.2em
      expect(a!.height).toBe(20);
    } finally {
      styleEl.remove();
    }
    // a math rect WITH height keeps the plain anchor (unchanged pin shape)
    stub.setMath({ left: 100, top: 50, width: 40, height: 30 });
    expect(caretAnchor(env, { kind: 'empty' }, rendered)).toEqual({ x: 100, y: 50, height: 30 });
  });

  it('OA-caret-focus (rec-mwes87dv-3): the overlay caret div is hidden while the editor is unfocused, painted on focus, hidden again on blur', () => {
    const container = document.createElement('div');
    container.id = 'container';
    document.body.appendChild(container);
    const stub = stubRects({ container: { left: 100, top: 50, width: 300, height: 40 } });
    stub.setMath({ left: 100, top: 50, width: 300, height: 40 });
    const controller = new EditorController(container, { envelope: { v: 1, root: num(5) } });
    const caretDiv = container.querySelector('.integral-caret') as HTMLElement;
    expect(caretDiv.style.display).toBe('none'); // unfocused: hidden from the initial render on
    container.focus();
    expect(caretDiv.style.display).toBe('block'); // focused: painted
    container.blur();
    expect(caretDiv.style.display).toBe('none'); // blurred: hidden again
  });
});

// ——— 2026-12-14 testlog round (bucket-2, flag seq 260, rec ses-mxni3gbs-0) ———

describe('2026-12-14 testlog (bucket-2, flag seq 260): the left flank of a fenced container paints LEFT of the open paren (padding)', () => {
  const openFenceOf = (rendered: ReturnType<typeof buildMathML>, key: string): Element =>
    [...rendered.fenceGlyphs.entries()].find(([, f]) => f.side === 'open' && pathKey(f.path) === key)![0];

  it('node side=left on a mid-row group: x pads left of the open fence glyph (never under it); height from the left-adjacent separator; side=right keeps the after-structure shift', () => {
    // 5 + (a) — the flagged shape (seq 260: node [1] side=left painted at x=37.4, view-blocked by the '(')
    const env: Envelope = {
      v: 1,
      root: { type: 'op', op: 'add', args: [num(5), { type: 'group', parens: 'always', child: sym('a') }] },
    };
    const rendered = buildMathML(fromJSON(env), document);
    const stub = stubRects();
    stub.syncPath(rendered, {
      '[]': { left: 0, top: 0, width: 60, height: 15 },
      '[0]': { left: 0, top: 0, width: 8, height: 15 },
      '[1]': { left: 37.4, top: 0, width: 20, height: 15 }, // the group mrow — its left edge IS the '('
    });
    stub.set(rendered.separatorBySeam.get('[]/1')!, { left: 20, top: 0, width: 6, height: 15 }); // the '+' glyph: the height anchor
    stub.set(openFenceOf(rendered, '[1]'), { left: 37.4, top: 0, width: 4, height: 15 });
    // red before the fix: x = 37.4 (under the paren); fixed: padded 2px left of the glyph
    expect(caretAnchor(env, { kind: 'node', path: [1], side: 'left' }, rendered)).toEqual({ x: 35.4, y: 0, height: 15 });
    // the right flank keeps the after-structure shift (unchanged pin)
    expect(caretAnchor(env, { kind: 'node', path: [1], side: 'right' }, rendered)).toEqual({ x: 59.4, y: 0, height: 15 });
  });

  it('a fn left flank is NOT padded (the head name is the left edge; the open paren sits past it), and neither is a fenceless container (frac cell)', () => {
    const envFn: Envelope = {
      v: 1,
      root: { type: 'op', op: 'add', args: [num(5), { type: 'fn', name: 'sin', args: [sym('a')] }] },
    };
    const rFn = buildMathML(fromJSON(envFn), document);
    const stub = stubRects();
    stub.syncPath(rFn, {
      '[]': { left: 0, top: 0, width: 70, height: 15 },
      '[0]': { left: 0, top: 0, width: 8, height: 15 },
      '[1]': { left: 37, top: 0, width: 30, height: 15 }, // fn mrow: head 'sin' first, then '('
    });
    stub.set(rFn.separatorBySeam.get('[]/1')!, { left: 20, top: 0, width: 6, height: 15 });
    stub.set(openFenceOf(rFn, '[1]'), { left: 50, top: 0, width: 4, height: 15 }); // past the head: not the left boundary
    expect(caretAnchor(envFn, { kind: 'node', path: [1], side: 'left' }, rFn)).toEqual({ x: 37, y: 0, height: 15 });

    const envFrac: Envelope = {
      v: 1,
      root: { type: 'op', op: 'add', args: [num(5), { type: 'frac', num: num(1), den: num(2) }] },
    };
    const rFrac = buildMathML(fromJSON(envFrac), document);
    stub.syncPath(rFrac, {
      '[]': { left: 0, top: 0, width: 70, height: 30 },
      '[0]': { left: 0, top: 0, width: 8, height: 15 },
      '[1]': { left: 37, top: 0, width: 12, height: 30 }, // frac mrow: no fence glyph at all
    });
    stub.set(rFrac.separatorBySeam.get('[]/1')!, { left: 20, top: 0, width: 6, height: 15 });
    expect(caretAnchor(envFrac, { kind: 'node', path: [1], side: 'left' }, rFrac)).toEqual({ x: 37, y: 0, height: 15 });
  });
});
