// @vitest-environment jsdom
// Consolidated cleanup session (2026-11-10) — the DOM/overlay halves of the
// banked fix list, ported to the v2 expr-node AST (2026-12-15 rework): operator
// glyphs are uid-carrying glyph CELLS (clicks land on the cell as a node caret;
// only fn commas remain separator glyphs), paren glyph cells click to their
// flanking row seams, and legal-pair seams paint midway between the two cells
// (the gate-rendered seam marker carries illegal splits only). Surviving
// rulings re-pinned on v2 seeds: OA-glyph-click-halves, the K-08
// background-snap fix, the seam/after-structure paint rules, OA-unit-seam-paint,
// and OA-undo-burst through the real keyboard path. Every pin names its rule
// ID at the site.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import { caretResolvesIn, type Caret, type Path } from '../src/engine/index.js';
import { caretFromHit, hitFromMouseEvent, type ClickHit } from '../src/editor/click.js';
import { AFTER_STRUCTURE_SHIFT_PX, caretAnchor, seamAnchorSpec } from '../src/editor/caret-overlay.js';
import { isTypingToken } from '../src/editor/keys.js';
import { EditorController } from '../src/editor/controller.js';
import { buildMathML, pathKey, type RenderedMath } from '../src/editor/mathml-dom.js';
import { stubRects, type Rect, type RectStub } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const j = (x: unknown): string => JSON.stringify(x);
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const num = (value: number): NodeJson => ({ type: 'num', value });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const fn = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const row = (index: number, path: Path = []): Caret => ({ kind: 'row', path, index });
const node = (path: Path, side?: 'left' | 'right'): Caret => ({ kind: 'node', path, ...(side ? { side } : {}) });
const tok = (path: Path, index: number): Caret => ({ kind: 'token', path, index });

interface Fixture {
  controller: EditorController;
  container: HTMLDivElement;
  stub: RectStub;
  rendered: RenderedMath;
  el: (path: string) => Element;
}

function fixture(envelope: unknown, byPath: Record<string, Rect>): Fixture {
  const container = document.createElement('div');
  container.id = 'cleanup';
  document.body.appendChild(container);
  const stub = stubRects({ cleanup: { left: 100, top: 50, width: 400, height: 40 } });
  stub.setMath({ left: 100, top: 50, width: 400, height: 40 });
  const controller = new EditorController(container, { envelope });
  const rendered = controller.getRendered()!;
  stub.syncPath(rendered, byPath);
  controller.updateCaret();
  return {
    controller,
    container,
    stub,
    rendered,
    el: (path: string) => rendered.elementByPath.get(path)!,
  };
}

const click = (el: Element, clientX: number): void => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX }));
};
const press = (container: HTMLElement, key: string, mods: { ctrl?: boolean; shift?: boolean } = {}): void => {
  container.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift }),
  );
};

// x + 1/2 + y (v2): expr cells [0]=x [1]='+' [2]=frac [3]=y
// row mrow [0,60); x [0,10); + [12,17); mfrac [20,50); y [55,65)
const MID_FRAC: Envelope = { v: 2, root: expr(sym('x'), glyph('+'), frac(num(12), num(34)), sym('y')) };
const MID_FRAC_LAYOUT: Record<string, Rect> = {
  '[]': { left: 0, top: 0, width: 65, height: 20 },
  '[0]': { left: 0, top: 0, width: 10, height: 10 },
  '[1]': { left: 12, top: 5, width: 5, height: 10 },
  '[2]': { left: 20, top: 0, width: 30, height: 20 },
  '[3]': { left: 55, top: 0, width: 10, height: 10 },
};
const midFrac = (): Fixture => fixture(MID_FRAC, MID_FRAC_LAYOUT);

// x + sin(a) + y (v2): expr cells [0]=x [1]='+' [2]=fn [3]=y
// row mrow [0,60); x [0,10); + [10,15); fn mrow [15,50); y [50,60)
const MID_FN: Envelope = { v: 2, root: expr(sym('x'), glyph('+'), fn('sin', sym('a')), sym('y')) };
const MID_FN_LAYOUT: Record<string, Rect> = {
  '[]': { left: 0, top: 0, width: 60, height: 10 },
  '[0]': { left: 0, top: 0, width: 10, height: 10 },
  '[1]': { left: 10, top: 0, width: 5, height: 10 },
  '[2]': { left: 15, top: 0, width: 35, height: 10 },
  '[3]': { left: 50, top: 0, width: 10, height: 10 },
};
const midFn = (): Fixture => fixture(MID_FN, MID_FN_LAYOUT);

describe('cleanup — OA-glyph-click-halves (ruled 2026-11-10; v2: glyph cells are uid nodes — an operator glyph click lands ON the cell, a paren glyph click maps to its flanking row seams, fn commas keep the separator halves)', () => {
  it('pure resolver: an operator glyph cell node-hit lands on the glyph cell at BOTH halves; a paren glyph cell maps halves to the flanking seams', () => {
    expect(caretFromHit(MID_FRAC, { kind: 'node', path: [1], fraction: 0.2 })).toEqual(node([1]));
    expect(caretFromHit(MID_FRAC, { kind: 'node', path: [1], fraction: 0.8 })).toEqual(node([1]));
    const penv: Envelope = { v: 2, root: expr(glyph('('), sym('a'), glyph(')')) };
    expect(caretFromHit(penv, { kind: 'node', path: [0], fraction: 0.2 })).toEqual(row(0)); // left half → the gap before `(`
    expect(caretFromHit(penv, { kind: 'node', path: [0], fraction: 0.8 })).toEqual(row(1)); // right half → after `(`
    expect(caretFromHit(penv, { kind: 'node', path: [2], fraction: 0.2 })).toEqual(row(2)); // before `)`
    expect(caretFromHit(penv, { kind: 'node', path: [2], fraction: 0.8 })).toEqual(row(3)); // after `)`
  });

  it('pure resolver: the surviving separator (an fn comma) keeps the halves — left half before the glyph (the left arg’s in-token end), right half the right token’s offset-0 twin', () => {
    const fnEnv: Envelope = { v: 2, root: fn('f', sym('a'), sym('b')) };
    expect(caretFromHit(fnEnv, { kind: 'separator', path: [], index: 1, fraction: 0.2 })).toEqual(tok([0], 1));
    expect(caretFromHit(fnEnv, { kind: 'separator', path: [], index: 1, fraction: 0.5 })).toEqual(tok([1], 0)); // rec-mxf2rocm-4 twin
    expect(caretFromHit(fnEnv, { kind: 'separator', path: [], index: 1, fraction: 0.9 })).toEqual(tok([1], 0));
  });

  it('the glyph-cell node caret is an existing restable+insertable state (no new caret kind)', () => {
    for (const c of [node([1]), row(1), tok([0], 1)]) {
      expect(caretResolvesIn(MID_FRAC, c)).toBe(true);
    }
  });

  it('through the real click path: clicking either half of the `+` glyph cell lands ON the glyph cell', () => {
    const f = midFrac();
    f.container.focus();
    click(f.el('[1]'), 13); // fraction 0.2 of [12,17)
    expect(f.controller.getState().caret).toEqual(node([1]));
    click(f.el('[1]'), 16); // fraction 0.8
    expect(f.controller.getState().caret).toEqual(node([1]));
    // a token cell still clicks character-wise (C1): x’s right half → its in-token end
    click(f.el('[0]'), 9);
    expect(f.controller.getState().caret).toEqual(tok([0], 1));
  });
});

describe('cleanup — K-08 fix (4b-2 (v)): a background click near a glyph snaps to the NEAREST element, not the formula-wide 50/50 split', () => {
  it('clicking the background in the `+` glyph’s span resolves ON the glyph cell — typing after it inserts there, not at the formula start', () => {
    const f = midFn();
    f.container.focus();
    f.stub.setMath({ left: 0, top: 0, width: 60, height: 10 });
    click(f.rendered.math, 14); // in the `+` glyph cell’s span [10,15) — nearest element wins (K-08)
    expect(f.controller.getState().caret).toEqual(node([1])); // the glyph cell, NOT the formula start
    press(f.container, 'q');
    // typing at the glyph cell’s node caret splices a fresh sym cell after the glyph (chunk 6: the node caret types into the flat row)
    expect(j(f.controller.getEnvelope().root)).toBe(
      j(expr(sym('x'), glyph('+'), sym('q'), fn('sin', sym('a')), sym('y'))),
    );
    expect(f.controller.getState().caret).toEqual(tok([2], 1));
  });

  it('clicking the background just left of the fn resolves at the fn’s left zone — the row seam before it', () => {
    const f = midFn();
    f.container.focus();
    f.stub.setMath({ left: 0, top: 0, width: 60, height: 10 });
    click(f.rendered.math, 16); // inside the fn mrow’s left edge zone [15,50)
    expect(f.controller.getState().caret).toEqual(row(2)); // the seam before the fn cell
    press(f.container, 'q');
    expect(j(f.controller.getEnvelope().root)).toBe(
      j(expr(sym('x'), glyph('+'), sym('q'), fn('sin', sym('a')), sym('y'))),
    ); // typing inserted before the fn
    expect(f.controller.getState().caret).toEqual(tok([2], 1));
  });

  it('the pure none-hit keeps the canonical border stations (row-start twin collapsed) and the middle dive', () => {
    expect(caretFromHit(MID_FN, { kind: 'none', fraction: 0.04 })).toEqual(tok([0], 0)); // the canonical start (rowEndStation), not the raw row([],0) twin
    expect(caretFromHit(MID_FN, { kind: 'none', fraction: 0.96 })).toEqual(tok([3], 1)); // the canonical end
    expect(caretFromHit(MID_FN, { kind: 'none', fraction: 0.5 })).toEqual(tok([3], 1)); // middle-right: enter-from-side dive
  });
});

describe('cleanup — paint rules (v2): legal-pair seams paint MIDWAY between the two cells at the left cell’s height; the end seam rides the last cell; OA-after-structure-shift on the after-station', () => {
  it('seamAnchorSpec on an expr row: interior seams anchor at the addressed cell (the glyph cell itself in a glyph zone); the end seam rides the last cell', () => {
    expect(seamAnchorSpec(MID_FRAC, row(0))).toEqual({ kind: 'element', path: [0] });
    expect(seamAnchorSpec(MID_FRAC, row(1))).toEqual({ kind: 'element', path: [1] }); // the `+` glyph cell
    expect(seamAnchorSpec(MID_FRAC, row(2))).toEqual({ kind: 'element', path: [2] }); // M-15 #5 v2: the frac cell itself
    expect(seamAnchorSpec(MID_FRAC, row(3))).toEqual({ kind: 'element', path: [3] });
    expect(seamAnchorSpec(MID_FRAC, row(4))).toEqual({ kind: 'element', path: [3] }); // the end seam rides the last cell
    // a structure flank’s spec: left side reads as the separator seam index, right side rides the structure
    expect(seamAnchorSpec(MID_FRAC, node([2], 'left'))).toEqual({ kind: 'separator', rowPath: [], index: 2 });
    expect(seamAnchorSpec(MID_FRAC, node([2], 'right'))).toEqual({ kind: 'element', path: [2] });
  });

  it('caretAnchor: a legal-pair row seam paints MIDWAY between the two cells at the LEFT cell’s height (glyphs never seam — x|+ and +|1/2 are legal pairs)', () => {
    const f = midFrac();
    expect(caretAnchor(MID_FRAC, row(0), f.rendered)).toEqual({ x: 0, y: 0, height: 10 }); // the row start: x’s left edge
    expect(caretAnchor(MID_FRAC, row(1), f.rendered)).toEqual({ x: 11, y: 0, height: 10 }); // midway (10+12)/2, x’s height — not the frac’s 20
    expect(caretAnchor(MID_FRAC, row(2), f.rendered)).toEqual({ x: 18.5, y: 5, height: 10 }); // midway (17+20)/2 at the glyph’s height
    expect(caretAnchor(MID_FRAC, row(3), f.rendered)).toEqual({ x: 52.5, y: 0, height: 20 }); // midway (50+55)/2, the frac’s full height
    expect(caretAnchor(MID_FRAC, row(4), f.rendered)).toEqual({ x: 65, y: 0, height: 10 }); // the end seam: y’s right edge
    // the token twins of a legal-pair seam paint at the same midway x
    expect(caretAnchor(MID_FRAC, tok([0], 1), f.rendered)).toEqual({ x: 11, y: 0, height: 10 });
    // a node caret ON the glyph cell anchors at the glyph’s own extent
    expect(caretAnchor(MID_FRAC, node([1]), f.rendered)).toEqual({ x: 12, y: 5, height: 10 });
  });

  it('caretAnchor: the after-structure station paints with the small right shift (OA-after-structure-shift, M-18)', () => {
    const f = midFrac();
    const a = caretAnchor(MID_FRAC, node([2], 'right'), f.rendered)!;
    expect(a.x).toBe(50 + AFTER_STRUCTURE_SHIFT_PX); // the mfrac extent’s right edge + the ruled shift
    expect(a.height).toBe(20); // the structure’s own full height (the right flank rides the structure)
    // the radicand-end vs after-structure pair at a root (M-18’s shape) shares the x — the shift separates them
    const m18: Envelope = { v: 2, root: expr(sym('x'), { type: 'root', radicand: sym('a'), mroot: true } as never) };
    const g = fixture(m18, { '[]': { left: 0, top: 0, width: 40, height: 20 }, '[0]': { left: 0, top: 0, width: 10, height: 10 }, '[1]': { left: 15, top: 0, width: 25, height: 20 } });
    const after = caretAnchor(m18, node([1], 'right'), g.rendered)!;
    expect(after.x).toBe(40 + AFTER_STRUCTURE_SHIFT_PX);
  });

  it('OA-unit-seam-paint (I-22, ruled live 2026-11-10): the unit-seam caret paints MID-WAY between value and label — both seam states, incl. after digit growth at the seam', () => {
    const U: Envelope = { v: 2, root: unit(num(50), 'mm') };
    const f = fixture(U, {
      '["value"]': { left: 100, top: 50, width: 10, height: 10 }, // value mn: 100..110
      '[]': { left: 114, top: 50, width: 6, height: 10 }, // label mi: 114..120 (the mspace gap is 110..114)
    });
    // the seam (label@0) and its twin (the value's end) BOTH paint at the
    // midway x = (110 + 114) / 2 = 112 — not snug at either side
    expect(caretAnchor(U, tok([], 0), f.rendered)).toEqual({ x: 112, y: 50, height: 10 });
    expect(caretAnchor(U, tok(['value'], 2), f.rendered)).toEqual({ x: 112, y: 50, height: 10 });
    // label interiors still interpolate within the label element (S-104)
    expect(caretAnchor(U, tok([], 1), f.rendered)).toEqual({ x: 117, y: 50, height: 10 });
    expect(caretAnchor(U, tok([], 2), f.rendered)).toEqual({ x: 120, y: 50, height: 10 });
    // through the real keyboard path: a digit typed at the seam (the value’s end
    // station) grows the value — the seam’s twin state paints midway too
    f.container.focus();
    f.controller.placeCaret(tok(['value'], 2));
    press(f.container, '5');
    expect(f.controller.getState().caret).toEqual(tok(['value'], 3)); // OA-unit-single-seam: the value channel
    f.stub.syncPath(f.controller.getRendered()!, {
      '["value"]': { left: 100, top: 50, width: 12, height: 10 }, // 505: 100..112
      '[]': { left: 116, top: 50, width: 6, height: 10 }, // label pushed to 116..122
    });
    f.controller.updateCaret();
    const div = f.container.querySelector('.integral-caret') as HTMLElement;
    expect(div.style.left).toBe('14px'); // midway (112+116)/2 = 114, container left 100
  });
});

describe('cleanup — OA-undo-burst (ruled 2026-11-10): every operator press is its own undo unit', () => {
  it('isTypingToken drops the operator class; leaves/dot/space/comma/parens stay', () => {
    expect(isTypingToken({ t: 'operator', fn: 'add' })).toBe(false); // OA-undo-burst
    expect(isTypingToken({ t: 'operator', fn: 'multiply' })).toBe(false);
    expect(isTypingToken({ t: 'leaf', node: sym('a') })).toBe(true);
    expect(isTypingToken({ t: 'leaf', node: num(1) })).toBe(true);
    expect(isTypingToken({ t: 'dot' })).toBe(true);
    expect(isTypingToken({ t: 'space' })).toBe(true);
    expect(isTypingToken({ t: 'comma' })).toBe(true);
    expect(isTypingToken({ t: 'groupOpen' })).toBe(true);
    expect(isTypingToken({ t: 'groupClose' })).toBe(true);
    expect(isTypingToken({ t: 'divide' })).toBe(false); // structure key: own unit (as before)
    expect(isTypingToken({ t: 'pow' })).toBe(false);
  });

  it('through the keyboard path: `a++b` is FOUR units ([a],[+],[+],[b]) — consecutive operators never coalesce', () => {
    const f = fixture({ v: 2, root: null }, {});
    f.container.focus();
    for (const ch of ['a', '+', '+', 'b']) press(f.container, ch);
    expect(f.controller.getState().log.map((e) => e.ops.length)).toEqual([1, 1, 1, 1]); // OA-undo-burst
    // `a++b` types literally as flat expr cells — glyph cells for the operators,
    // the b run autoconverts to a valueless unit cell (b = bar)
    expect(j(f.controller.getEnvelope().root)).toBe(
      j(expr(sym('a'), glyph('+'), glyph('+'), unit(null, 'b'))),
    );
    // undo walks unit-by-unit: the b run, the second +, the first +, the a run
    const walk: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      press(f.container, 'z', { ctrl: true });
      walk.push(j([f.controller.getEnvelope().root, f.controller.getState().caret]));
    }
    expect(walk[0]).toBe(j([expr(sym('a'), glyph('+'), glyph('+')), row(3)])); // the b run undone
    expect(walk[1]).toBe(j([expr(sym('a'), glyph('+')), row(2)])); // the second `+` undone
    expect(walk[2]).toBe(j([expr(sym('a')), tok([0], 1)])); // the first `+` undone
    expect(walk[3]).toBe(j([null, { kind: 'empty' }])); // the a run undone
  });

  it('`50mm` + `+` keeps the [2,3,1] trace (the pair-birth split + the settle joined into the mm run + the operator unit) — OA-undo-burst re-pin', () => {
    const f = fixture({ v: 2, root: null }, {});
    f.container.focus();
    for (const ch of ['5', '0', 'm', 'm']) press(f.container, ch);
    press(f.container, '+');
    expect(f.controller.getState().log.map((e) => e.ops.length)).toEqual([2, 3, 1]); // [50 run], [mm run + settle], [+]
    // the settle collapses [num, unit] into one unit cell; the + splices a glyph cell
    expect(j(f.controller.getEnvelope().root)).toBe(j(expr(unit(num(50), 'mm'), glyph('+'))));
  });
});

describe('cleanup — hitFromMouseEvent carries the click fraction (the halves plumbing)', () => {
  it('a raw fn-comma separator event maps to a separator hit WITH the click fraction; an expr glyph cell maps to a node hit WITH its fraction', () => {
    const stub = stubRects();
    // the surviving separator: an fn comma
    const fnRendered = buildMathML(fromJSON({ v: 2, root: fn('f', sym('a'), sym('b')) }), document);
    document.body.appendChild(fnRendered.math);
    const sep = [...fnRendered.separators.keys()][0];
    stub.set(sep, { left: 10, top: 0, width: 5, height: 10 });
    const ev = { target: sep, clientX: 11 } as unknown as MouseEvent;
    const hit = hitFromMouseEvent(ev, fnRendered) as Extract<ClickHit, { kind: 'separator' }>;
    expect(hit.kind).toBe('separator');
    expect(hit.index).toBe(1);
    expect(hit.fraction).toBeCloseTo(0.2); // (11-10)/5
    // and the resolver maps the left half to before-the-comma (the left arg’s in-token end)
    expect(caretFromHit({ v: 2, root: fn('f', sym('a'), sym('b')) }, hit)).toEqual(tok([0], 1));
    // an expr glyph cell carries its own uid → a node hit with the click fraction
    const rendered = buildMathML(fromJSON(MID_FRAC), document);
    document.body.appendChild(rendered.math);
    stub.syncPath(rendered, MID_FRAC_LAYOUT);
    const gEl = rendered.elementByPath.get(pathKey([1]))!;
    const gHit = hitFromMouseEvent({ target: gEl, clientX: 13 } as unknown as MouseEvent, rendered) as Extract<ClickHit, { kind: 'node' }>;
    expect(gHit.kind).toBe('node');
    expect(gHit.path).toEqual([1]);
    expect(gHit.fraction).toBeCloseTo(0.2); // (13-12)/5
  });
});
