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
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });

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
  hostileSym: { v: 2, root: sym('a<b&c') },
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
  parensUnit: { v: 2, root: expr(glyph('('), unit(num(50), 'mm'), glyph(')')) },
  frac: {
    v: 2,
    root: frac(expr(glyph('('), num(5), glyph('+'), num(4), glyph('*'), num(3), glyph(')')), num(2)),
  },
  fracNull: { v: 2, root: frac(null, null) },
  fracUnitNum: { v: 2, root: frac(unit(num(50), 'mm'), num(2)) },
  root: { v: 2, root: { type: 'root', radicand: num(16) } },
  rootIndex: { v: 2, root: { type: 'root', radicand: sym('x'), index: num(3) } },
  rootNull: { v: 2, root: { type: 'root', radicand: null } },
  unit: { v: 2, root: unit(num(50), 'mm') },
  unitEmptyName: { v: 2, root: unit(num(50), '') },
  unitNullValue: { v: 2, root: unit(null, 'mm') },
  unitInExpr: { v: 2, root: expr(unit(num(50), 'mm'), glyph('+'), sym('a')) },
  juxtLegal: { v: 2, root: expr(num(5), sym('x')) },
  juxtSeam: { v: 2, root: expr(num(5), num(3)) },
  danglingOpen: { v: 2, root: expr(glyph('('), sym('a'), glyph('+'), sym('b')) },
  fnNoClose: { v: 2, root: { type: 'fn', name: 'sin', args: [sym('x')], close: false } },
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
          unit(num(9.81), 'm'),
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

  it('empty formula → a single empty <math>, no uid elements', () => {
    const r = buildMathML(null, document);
    expect(shape(r.math)).toBe('<math></math>');
    expect(r.uidByPath.size).toBe(0);
  });

  it('num → <math><mn>…</mn></math>', () => {
    expect(shape(built('num').math)).toBe('<math><mn>#42</mn></math>');
  });

  it('sym with host characters → text is stored raw (DOM escapes on serialize)', () => {
    expect(shape(built('hostileSym').math)).toBe('<math><mi>#a<b&c</mi></math>');
  });

  it('sub → msub with two mi', () => {
    expect(shape(built('sub').math)).toBe('<math><msub><mi>#x</mi><mi>#max</mi></msub></math>');
  });

  it('expr → one plain mrow; glyph cells are uid-carrying mo cells, NOT separators', () => {
    // n-ary add ports to a flat expr: a + + b + + c — every cell (glyphs
    // included) carries its own uid; the op-row separator map stays empty.
    const r = built('exprAdd3');
    expect(shape(r.math)).toBe('<math><mrow><mi>#a</mi><mo>#+</mo><mi>#b</mi><mo>#+</mo><mi>#c</mi></mrow></math>');
    expect(r.separators.size).toBe(0);
    expect(r.elementByPath.get(pathKey([1]))!.localName).toBe('mo');
    expect(r.elementByPath.get(pathKey([3]))!.localName).toBe('mo');
    expect(r.uidByPath.has(pathKey([1]))).toBe(true);
    // an empty expr renders its empty mrow (one uid: the expr itself)
    const e = built('emptyExpr');
    expect(shape(e.math)).toBe('<math><mrow></mrow></math>');
    expect(e.uidByPath.size).toBe(1);
  });

  it('unary minus → mrow with a leading − glyph cell and the operand', () => {
    expect(shape(built('unaryMinus').math)).toBe('<math><mrow><mo>#−</mo><mi>#x</mi></mrow></math>');
  });

  it('pow → msup like the v1 pow op; a null exp renders the □ slot', () => {
    expect(shape(built('pow').math)).toBe('<math><msup><mi>#x</mi><mn>#2</mn></msup></math>');
    expect(shape(built('powNullExp').math)).toBe('<math><msup><mi>#x</mi><mi>#□</mi></msup></math>');
  });

  it('fn → mrow with name mi and fence="true" parens, commas between args', () => {
    const r = built('fn');
    expect(shape(r.math)).toBe('<math><mrow><mi>#sin</mi><mo>#(</mo><mi>#x</mi><mo>#,</mo><mn>#0.5</mn><mo>#)</mo></mrow></math>');
    const fences = [...r.math.querySelectorAll('mo')].filter((m) => m.getAttribute('fence') === 'true');
    expect(fences.map((m) => m.textContent)).toEqual(['(', ')']);
    expect(shape(built('fnZeroArg').math)).toBe('<math><mrow><mi>#f</mi><mo>#(</mo><mo>#)</mo></mrow></math>');
  });

  it('fn: an empty argument BEYOND the first renders BARE — no □ element, a bare-cell anchor at its comma (the owner\'s B-23 live ruling)', () => {
    const r = built('fnNullSecondArg');
    expect(shape(r.math)).toBe('<math><mrow><mi>#f</mi><mo>#(</mo><mi>#a</mi><mo>#,</mo><mo>#)</mo></mrow></math>');
    expect(r.placeholders.size).toBe(0);
    expect(r.bareAnchors.get(caretKey({ kind: 'row', path: [], index: 1 }))).toBeDefined();
    // the first arg keeps its □ (placeholder territory)
    expect(shape(built('fnNullArg').math)).toBe('<math><mrow><mi>#f</mi><mo>#(</mo><mi>#□</mi><mo>#)</mo></mrow></math>');
  });

  it('paren glyph cells → fence="true" mo cells inside the expr mrow, registered in the fence map by cell path', () => {
    const r = built('parens');
    expect(shape(r.math)).toBe('<math><mrow><mo>#(</mo><mi>#a</mi><mo>#+</mo><mi>#b</mi><mo>#)</mo></mrow></math>');
    const fences = [...r.math.querySelectorAll('mo')].filter((m) => m.getAttribute('fence') === 'true');
    expect(fences.map((m) => m.textContent)).toEqual(['(', ')']);
    // keyed by CELL path + side (ruling 4); the mo's carry their own cell uid
    expect(r.fenceByRef.get(fenceRefKey({ path: [0], side: 'open' }))!.textContent).toBe('(');
    expect(r.fenceByRef.get(fenceRefKey({ path: [4], side: 'close' }))!.textContent).toBe(')');
    expect(r.fenceGlyphs.get(r.elementByPath.get(pathKey([0]))!)).toEqual({ path: [0], side: 'open' });
    expect(shape(built('parensEmpty').math)).toBe('<math><mrow><mo>#(</mo><mo>#)</mo></mrow></math>');
    expect(shape(built('parensUnit').math)).toBe(
      '<math><mrow><mo>#(</mo><mn>#50</mn><mspace></mspace><mi>#mm</mi><mo>#)</mo></mrow></math>',
    );
  });

  it('frac → mfrac with exactly one child element per slot', () => {
    expect(shape(built('fracNull').math)).toBe('<math><mfrac><mi>#□</mi><mi>#□</mi></mfrac></math>');
    const mfrac = built('frac').math.firstElementChild!;
    expect(mfrac.localName).toBe('mfrac');
    expect(mfrac.childElementCount).toBe(2);
    expect(shape(mfrac)).toBe(
      '<mfrac><mrow><mo>#(</mo><mn>#5</mn><mo>#+</mo><mn>#4</mn><mo>#×</mo><mn>#3</mn><mo>#)</mo></mrow><mn>#2</mn></mfrac>',
    );
  });

  it('unit in a frac slot (multi-element fragment) → wrapped in a single mrow', () => {
    const mfrac = built('fracUnitNum').math.firstElementChild!;
    expect(mfrac.childElementCount).toBe(2);
    expect(mfrac.firstElementChild!.localName).toBe('mrow');
  });

  it('root → msqrt (index omitted) / mroot (index present); null radicand → □', () => {
    expect(shape(built('root').math)).toBe('<math><msqrt><mn>#16</mn></msqrt></math>');
    expect(shape(built('rootIndex').math)).toBe('<math><mroot><mi>#x</mi><mn>#3</mn></mroot></math>');
    expect(shape(built('rootNull').math)).toBe('<math><msqrt><mi>#□</mi></msqrt></math>');
  });

  it('OA-root-trailing-gap: msqrt/mroot carry the trailing margin; the extent stays the element itself', () => {
    // A margin (not an mspace sibling): getBoundingClientRect excludes it, so
    // the root's extent — and every caret anchor derived from it (the
    // after-root station at extent.right + 2px) — is pixel-identical; the
    // gap only gives that station visible room before the next glyph.
    for (const name of ['root', 'rootIndex', 'mrootNullIndex', 'plainRootNullIndex']) {
      const r = built(name);
      const rootEl = r.elementByPath.get(pathKey([]))!;
      expect(rootEl.getAttribute('style'), name).toBe(ROOT_TRAILING_GAP);
      const ext = r.extents.get(pathKey([]))!;
      expect(ext.first, name).toBe(rootEl);
      expect(ext.last, name).toBe(rootEl);
    }
    // Expr-cell context too (allTypes: fn arg 0 → expr cell 2).
    const nested = built('allTypes');
    const nestedRoot = nested.elementByPath.get(pathKey([0, 2]))!;
    expect(nestedRoot.localName).toBe('mroot');
    expect(nestedRoot.getAttribute('style')).toBe(ROOT_TRAILING_GAP);
  });

  it('unit → value + thin mspace + upright mathvariant="normal" mi; empty unit → no mspace', () => {
    const r = built('unit');
    expect(shape(r.math)).toBe('<math><mrow><mn>#50</mn><mspace></mspace><mi>#mm</mi></mrow></math>');
    const mspace = r.math.querySelector('mspace')!;
    expect(mspace.getAttribute('width')).toBe('0.1667em');
    const label = [...r.math.querySelectorAll('mi')].find((m) => m.textContent === 'mm')!;
    expect(label.getAttribute('mathvariant')).toBe('normal');
    // the unit's OWN element is the upright label mi (the value is a child node)
    expect(r.elementByPath.get(pathKey([]))!.textContent).toBe('mm');
    expect(r.elementByPath.get(pathKey(['value']))!.textContent).toBe('50');

    const empty = built('unitEmptyName');
    expect(empty.math.querySelector('mspace')).toBeNull();
    const label2 = [...empty.math.querySelectorAll('mi')].find((m) => m.getAttribute('mathvariant') === 'normal')!;
    expect(label2.textContent).toBe('');
    // a valueless unit renders the BARE label (no □ — Fix 1)
    expect(shape(built('unitNullValue').math)).toBe('<math><mi>#mm</mi></math>');
  });

  it('unit as an expr cell → loose siblings inside the row mrow (no extra wrap)', () => {
    expect(shape(built('unitInExpr').math)).toBe(
      '<math><mrow><mn>#50</mn><mspace></mspace><mi>#mm</mi><mo>#+</mo><mi>#a</mi></mrow></math>',
    );
  });

  it('assign → inline lhs = rhs mrow; an empty slot renders the standing □; the `=` mo is the assign-glyph click target', () => {
    const r = built('assign');
    expect(shape(r.math)).toBe('<math><mrow><mi>#x</mi><mo>#=</mo><mi>#□</mi></mrow></math>');
    const eq = [...r.math.querySelectorAll('mo')].find((m) => m.textContent === '=')!;
    expect(r.assignGlyphs.get(eq)).toEqual([]);
  });

  it('contract state shapes (v2): legal juxtaposition renders NO seam, an illegal pair renders the classed marker, dangling parens are glyph cells', () => {
    // A legal juxtaposition (num-sym implicit product): plain glyph-less spacing.
    const legal = built('juxtLegal');
    expect(shape(legal.math)).toBe('<math><mrow><mn>#5</mn><mi>#x</mi></mrow></math>');
    expect(legal.math.querySelector('.integral-seam')).toBeNull();
    expect(legal.seamGaps.size).toBe(0);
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
    expect(seam.seamGaps.get(seamEl)).toEqual({ path: [], index: 1 });
    expect(seam.gapBySeam.get(`${pathKey([])}/1`)).toBe(seamEl);
    // Dangling parens: an open row stands open; a close glyph cell is a fenced
    // mo carrying its own uid AND a fence-map entry (cell path, side close).
    expect(shape(built('danglingOpen').math)).toBe('<math><mrow><mo>#(</mo><mi>#a</mi><mo>#+</mo><mi>#b</mi></mrow></math>');
    expect(shape(built('fnNoClose').math)).toBe('<math><mrow><mi>#sin</mi><mo>#(</mo><mi>#x</mi></mrow></math>');
    expect(built('fnNoClose').fencesMissingClose.get(pathKey([]))!.localName).toBe('mrow');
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
});

describe('editor renderer: one uid element per AST node, document-wide unique ids', () => {
  it('every corpus envelope: uid count == AST node count, ids unique across the document', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let total = 0;
    for (const [name, env] of Object.entries(CORPUS)) {
      const root = fromJSON(env);
      const rendered = buildMathML(root, document);
      host.appendChild(rendered.math);
      const nodes = countNodes((env as { root?: unknown }).root ?? null);
      total += nodes;
      const idEls = rendered.math.querySelectorAll('[id]');
      expect(rendered.uidByPath.size, name).toBe(nodes);
      expect(rendered.elementByPath.size, name).toBe(nodes);
      expect(idEls.length, name).toBe(nodes);
      for (const [key, uid] of rendered.uidByPath) {
        expect(rendered.elementByPath.get(key)!.getAttribute('id'), name).toBe(uid);
        expect(rendered.pathByUid.get(uid), name).toEqual(JSON.parse(key));
      }
    }
    // document-wide uid uniqueness across every build of this test
    const ids = [...host.querySelectorAll('[id]')].map((e) => e.getAttribute('id')!);
    expect(ids.length).toBe(total);
    expect(new Set(ids).size).toBe(total);
  });

  it('ids stay unique across separate builds appended to the same document', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const r1 = buildMathML(fromJSON(CORPUS.allTypes), document);
    const r2 = buildMathML(fromJSON(CORPUS.exprAdd3), document);
    host.appendChild(r1.math);
    host.appendChild(r2.math);
    const ids = [...host.querySelectorAll('[id]')].map((e) => e.getAttribute('id')!);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(countNodes((CORPUS.allTypes as { root: unknown }).root) + countNodes((CORPUS.exprAdd3 as { root: unknown }).root));
  });
});

describe('editor renderer: parity pin — editor DOM (tags+text) == parsed toMathML(root)', () => {
  it('every non-empty corpus envelope matches the AST string output', () => {
    const parser = new DOMParser();
    for (const [name, env] of NON_EMPTY) {
      const root = fromJSON(env);
      const rendered = buildMathML(root, document);
      const parsed = parser.parseFromString(toMathML(root), 'text/html');
      const parsedMath = parsed.body.firstElementChild;
      expect(parsedMath, name).not.toBeNull();
      expect(shape(rendered.math), name).toBe(shape(parsedMath!));
    }
  });

  it('empty formula: toMathML is the empty string; the editor renders one empty <math>', () => {
    expect(toMathML(null)).toBe('');
    expect(shape(buildMathML(null, document).math)).toBe('<math></math>');
  });
});
