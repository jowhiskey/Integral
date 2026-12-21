// @vitest-environment jsdom
// Editor renderer corpus: envelopes through fromJSON (all v2 node types, null
// slots, empty-string fields, empty formula, omitted root index) → built DOM.
// Pins: per-type structure, exactly one uid element per AST node, document-wide
// uid uniqueness, unit mathvariant / fence="true" / placeholder conventions,
// the expr seam marker at the gate's own indices, and the parity pin (editor
// DOM tags+text == parsed toMathML(root)).

import { describe, expect, it } from 'vitest';

import { fromJSON, toMathML, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import { buildMathML, caretKey, fenceRefKey, pathKey, ROOT_TRAILING_GAP } from '../src/editor/mathml-dom.js';
import { shape } from './editor-support.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
/** A quantity row: the number cell beside the unit-label cell. */
const unit = (value: NodeJson | null, u: string): NodeJson =>
  value === null ? { type: 'unit', unit: u } : expr(value, { type: 'unit', unit: u });

/** Count the AST nodes in an envelope root (NodeJson) — incl. expr cells. */
function countNodes(node: unknown): number {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return 0;
  const n = node as Record<string, unknown>;
  let count = 1;
  for (const key of ['args', 'cells', 'num', 'den', 'base', 'exp', 'radicand', 'index', 'value', 'lhs', 'rhs'] as const) {
    const v = n[key];
    if (Array.isArray(v)) count += v.reduce((acc, a) => acc + countNodes(a), 0);
    else count += countNodes(v);
  }
  return count;
}

const CORPUS: Record<string, unknown> = {
  empty: { v: 2, root: null },
  omittedRoot: { v: 2 },
  num: { v: 2, root: num(42) },
  negNum: { v: 2, root: num(-3.5) },
  sym: { v: 2, root: sym('x') },
  emptySym: { v: 2, root: sym('') },
  sub: { v: 2, root: { type: 'sub', base: 'x', sub: 'max' } },
  emptySub: { v: 2, root: { type: 'sub', base: '', sub: '' } },
  exprAdd3: { v: 2, root: expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c')) },
  emptyExpr: { v: 2, root: expr() },
  unaryMinus: { v: 2, root: expr(glyph('-'), sym('x')) },
  pow: { v: 2, root: { type: 'pow', base: sym('x'), exp: num(2) } },
  powNullExp: { v: 2, root: { type: 'pow', base: sym('x'), exp: null } },
  fn: { v: 2, root: { type: 'fn', name: 'sin', args: [sym('x'), num(0.5)] } },
  fnZeroArg: { v: 2, root: { type: 'fn', name: 'f', args: [] } },
  fnNullArg: { v: 2, root: { type: 'fn', name: 'f', args: [null] } },
  fnNullSecondArg: { v: 2, root: { type: 'fn', name: 'f', args: [sym('a'), null] } },
  parens: { v: 2, root: expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')) },
  parensEmpty: { v: 2, root: expr(glyph('('), glyph(')')) },
  parensUnit: { v: 2, root: expr(glyph('('), num(50), unit(null, 'mm'), glyph(')')) },
  frac: {
    v: 2,
    root: frac(expr(glyph('('), num(5), glyph('+'), num(4), glyph('*'), num(3), glyph(')')), num(2)),
  },
  fracNull: { v: 2, root: frac(null, null) },
  fracUnitNum: { v: 2, root: frac(expr(num(50), unit(null, 'mm')), num(2)) },
  root: { v: 2, root: { type: 'root', radicand: num(16) } },
  rootIndex: { v: 2, root: { type: 'root', radicand: sym('x'), index: num(3) } },
  rootNull: { v: 2, root: { type: 'root', radicand: null } },
  unit: { v: 2, root: unit(num(50), 'mm') },
  unitEmptyName: { v: 2, root: unit(null, '') },
  unitLabel: { v: 2, root: unit(null, 'mm') },
  unitInExpr: { v: 2, root: expr(num(50), unit(null, 'mm'), glyph('+'), sym('a')) },
  juxtLegal: { v: 2, root: expr(num(5), sym('x')) },
  quantity: { v: 2, root: unit(num(50), 'mm') },
  juxtSeam: { v: 2, root: expr(num(5), num(3)) },
  danglingOpen: { v: 2, root: expr(glyph('('), sym('a'), glyph('+'), sym('b')) },
  fnNoClose: { v: 2, root: expr({ type: 'fn', name: 'sin', args: [], close: false }, sym('x')) },
  bareHeadRow: { v: 2, root: expr({ type: 'fn', name: 'sin', args: [], close: false }, num(1), glyph('+'), num(2)) },
  danglingClose: { v: 2, root: expr(sym('x'), glyph('+'), glyph(')')) },
  displacedParens: {
    v: 2,
    root: frac(expr(glyph('('), sym('a'), glyph('+'), sym('b')), expr(num(2), glyph('+'), glyph(')'))),
  },
  mrootNullIndex: { v: 2, root: { type: 'root', radicand: num(2), mroot: true } },
  plainRootNullIndex: { v: 2, root: { type: 'root', radicand: num(2), index: null } },
  assign: { v: 2, root: { type: 'assign', lhs: sym('x'), rhs: null } },
  allTypes: {
    v: 2,
    root: {
      type: 'fn',
      name: 'round',
      args: [
        expr(
          { type: 'pow', base: num(2), exp: frac(num(1), num(2)) },
          glyph('+'),
          { type: 'root', radicand: num(16), index: num(3) },
          glyph('+'),
          num(9.81),
          unit(null, 'm'),
          glyph('+'),
          { type: 'sub', base: 'x', sub: '1' },
          glyph('+'),
          glyph('('),
          sym('y'),
          glyph(')'),
        ),
        expr(glyph('-'), sym('z')),
      ],
    },
  },
};

const NON_EMPTY = Object.entries(CORPUS).filter(([, env]) => fromJSON(env) !== null);

describe('editor renderer: per-type pinned structure', () => {
  const built = (name: string) => buildMathML(fromJSON(CORPUS[name]), document);


















  it('contract state shapes (v2): a licensed juxtaposition renders the product dot, the quantity bond the unpainted space, an illegal pair the classed marker, dangling parens are glyph cells', () => {
    // A licensed juxtaposition (num-sym implicit product): the product dot —
    // the multiplication sign juxtaposition abbreviates, painted — and it is
    // registered as the ONE station's click target. It is its own click box, so
    // it needs no mspace attributes.
    const legal = built('juxtLegal');
    expect(shape(legal.math)).toBe(`<math><mrow><mn>#5</mn><mo>#${'\u22C5'}</mo><mi>#x</mi></mrow></math>`);
    expect(legal.math.querySelector('.integral-seam')).toBeNull();
    const legalDot = legal.math.querySelector('.integral-dot')!;
    expect(legalDot.getAttribute('class')).toBe('integral-dot');
    expect(legalDot.textContent).toBe('\u22C5');
    expect(legalDot.getAttribute('style')).toBeNull();
    expect(legal.seamGaps.get(legalDot)).toEqual({ path: [], index: 1, seat: 'pair' });
    expect(legal.gapBySeam.get(`${pathKey([])}/1`)).toBe(legalDot);
    // The ONE legal adjacency that is not a product: the SI value-unit bond.
    // `50 mm` is one quantity, so the gap paints nothing — but it keeps the
    // digit-height box that is the pointer's target and the row's metric.
    const quantity = built('quantity');
    expect(shape(quantity.math)).toBe('<math><mrow><mn>#50</mn><mspace></mspace><mi>#mm</mi></mrow></math>');
    const space = quantity.math.querySelector('.integral-gap')!;
    expect(space.getAttribute('width')).toBe('0.1667em');
    expect(space.getAttribute('height')).toBe('0.65em');
    expect(space.getAttribute('depth')).toBeNull();
    expect(space.getAttribute('style')).toBeNull();
    expect(quantity.seamGaps.get(space)).toEqual({ path: [], index: 1, seat: 'pair' });
    expect(quantity.gapBySeam.get(`${pathKey([])}/1`)).toBe(space);
    // OA-seam-family (2) seam: the classed mspace renders between the two
    // numbers — VISIBLY WIDE + RED (inline style), mirroring the string
    // renderer's SEAM_MARKER bytes; explicit height/depth (mspace defaults to
    // height 0, which paints nothing for a background). It is also registered
    // as the gap's click target.
    const seam = built('juxtSeam');
    expect(shape(seam.math)).toBe('<math><mrow><mn>#5</mn><mspace></mspace><mn>#3</mn></mrow></math>');
    const seamEl = seam.math.querySelector('mspace')!;
    expect(seamEl.getAttribute('class')).toBe('integral-seam');
    expect(seamEl.getAttribute('width')).toBe('0.5em');
    expect(seamEl.getAttribute('height')).toBe('0.75em');
    expect(seamEl.getAttribute('depth')).toBe('0.2em');
    expect(seamEl.getAttribute('style')).toBe('background:#c62828');
    expect(seam.seamGaps.get(seamEl)).toEqual({ path: [], index: 1, seat: 'flanks' });
    expect(seam.gapBySeam.get(`${pathKey([])}/1`)).toBe(seamEl);
    // Dangling parens: an open row stands open; a close glyph cell is a fenced
    // mo carrying its own uid AND a fence-map entry (cell path, side close).
    expect(shape(built('danglingOpen').math)).toBe('<math><mrow><mo>#(</mo><mi>#a</mi><mo>#+</mo><mi>#b</mi></mrow></math>');
    expect(shape(built('fnNoClose').math)).toBe('<math><mrow><mrow><mi>#sin</mi><mo>#(</mo><mspace></mspace></mrow><mi>#x</mi></mrow></math>');
    // An open call in a ROW: its open-edge marker lands where the row's
    // suppressed duplicate pair marker would have — ONE carrier, and it is the
    // after-call station's click target.
    const bare = built('bareHeadRow');
    expect(shape(bare.math)).toBe(
      '<math><mrow><mrow><mi>#sin</mi><mo>#(</mo><mspace></mspace></mrow><mn>#1</mn><mo>#+</mo><mn>#2</mn></mrow></math>',
    );
    expect(bare.math.querySelectorAll('.integral-seam').length).toBe(1);
    const edge = bare.math.querySelector('.integral-seam')!;
    expect(edge.getAttribute('style')).toBe('background:#c62828');
    // the call's open-edge marker seats its own after-call station
    expect(bare.seamGaps.get(edge)).toEqual({ path: [], index: 1, seat: 'open-edge' });
    expect(built('fnNoClose').fencesMissingClose.get(pathKey([0]))!.localName).toBe('mrow');
    const dc = built('danglingClose');
    expect(shape(dc.math)).toBe('<math><mrow><mi>#x</mi><mo>#+</mo><mo>#)</mo></mrow></math>');
    expect(dc.fenceByRef.get(fenceRefKey({ path: [2], side: 'close' }))!.textContent).toBe(')');
    expect(dc.uidByPath.has(pathKey([2]))).toBe(true);
    expect(shape(built('displacedParens').math)).toBe(
      '<math><mfrac><mrow><mo>#(</mo><mi>#a</mi><mo>#+</mo><mi>#b</mi></mrow><mrow><mn>#2</mn><mo>#+</mo><mo>#)</mo></mrow></mfrac></math>',
    );
    // mroot keeps its index slot (with placeholder) when the index is empty.
    expect(shape(built('mrootNullIndex').math)).toBe('<math><mroot><mn>#2</mn><mi>#□</mi></mroot></math>');
    // ... while a null index WITHOUT the flag stays the v1 square root.
    expect(shape(built('plainRootNullIndex').math)).toBe('<math><msqrt><mn>#2</mn></msqrt></math>');
  });

  it('the ARMED gap paints a neutral separation — no dot, no red — and never double-paints a carrier', () => {
    // A space press at a cell edge arms the force-a-fresh-cell boundary and
    // changes no tree, so the gap has no carrier of its own: the renderer is
    // told where the armed boundary stands and paints the plain `.integral-gap`
    // space there — the separation, decided by the NEXT key.
    const built = (root: NodeJson, armedGap?: { path: (string | number)[]; index: number }) =>
      buildMathML(fromJSON({ v: 2, root }), document, armedGap === undefined ? {} : { armedGap: armedGap as never });
    // `5+|x` armed after the glyph: the thin space sits BETWEEN the cells
    expect(shape(built(expr(num(5), glyph('+'), sym('x')), { path: [], index: 2 }).math)).toBe(
      '<math><mrow><mn>#5</mn><mo>#+</mo><mspace></mspace><mi>#x</mi></mrow></math>',
    );
    const opened = built(expr(num(5), glyph('+'), sym('x')), { path: [], index: 2 });
    const gapEl = opened.math.querySelector('.integral-gap')!;
    expect(gapEl.getAttribute('width')).toBe('0.1667em');
    expect(opened.math.querySelector('.integral-dot')).toBeNull();
    expect(opened.math.querySelector('.integral-seam')).toBeNull();
    // … at a ROW END, after the last cell
    expect(shape(built(expr(num(12)), { path: [], index: 1 }).math)).toBe(
      '<math><mrow><mn>#12</mn><mspace></mspace></mrow></math>',
    );
    // … and never where a carrier already stands: one per pixel
    const occupied = built(expr(num(5), num(3)), { path: [], index: 1 });
    expect(occupied.math.querySelectorAll('mspace').length).toBe(1);
    expect(occupied.math.querySelector('.integral-gap')).toBeNull();
  });
});


