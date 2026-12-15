// OA-seam-family (owner ruling 2026-11-11), re-expressed for the 2026-12-15
// expr-node cutover: the juxtaposition seam of the flat `expr` row. The v1
// implicit-pair gap machinery (implicit rows, pending nulls, the merge-table
// gap deletion) is superseded by the expr gate: seams render FROM THE GATE
// (exprSeamIndices — the pairwise exprSeamLegal check per boundary). A LEGAL
// juxtaposition (left unit num/span/structure, right unit ≠ num — `5x`,
// `5(a+b)`, `5√2`, fn|X, unit|X) renders glyph-less with plain spacing, NO
// marker, and keeps ONE midway-painted station (the row seam at the gap
// index). An ILLEGAL split (num-num S-098, sym-X, span/structure-num) renders
// the wide red `.integral-seam` carrier in BOTH renderers byte-parallel and
// keeps TWO edge stations — a click on the marker maps by half to the two edge
// stations (no midway paint). Fences never seam; paren spans are atomic
// (`(5)3` seams, `5)` does not). The typed key decides the channel at the
// legal seam; an operator at either station of an illegal split binds the
// sides (marker gone). Space only arms the boundary flag — the next same-type
// input splices a fresh cell, and the forced adjacency renders the illegal
// seam. Deletion at the stations is plain cell/character deletion (no gap
// object, no merge). Every pin names the clause.
// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { fromJSON, toMathML, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import { buildMathML } from '../src/editor/mathml-dom.js';
import { caretFromHit, type ClickHit } from '../src/editor/click.js';
import { shape } from './editor-support.js';
import {
  backspace,
  decideBackspace,
  decideDelete,
  envelopeOf,
  exprSeamIndices,
  forwardDelete,
  initSession,
  parenPartnerOf,
  resolveMove,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type NavDir,
  type TypedToken,
} from '../src/engine/index.js';

const j = (x: unknown): string => JSON.stringify(x);
const num = (value: number, dot = false): NodeJson =>
  (dot ? { type: 'num', value, dot: true } : { type: 'num', value }) as NodeJson;
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const rootN = (radicand: NodeJson | null): NodeJson => ({ type: 'root', radicand }) as NodeJson;
const fn = (name: string, args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });

const rowc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tok = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const nodeC = (path: readonly (number | string)[], side?: 'left' | 'right'): Caret => ({
  kind: 'node',
  path,
  ...(side !== undefined ? { side } : {}),
});
const envRoot = (root: NodeJson | null): Envelope => ({ v: 2, root });
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession(envRoot(root)), caret });
const envMoved = (root: NodeJson | null, caret: Caret, dir: NavDir): Caret | null => resolveMove(envRoot(root), caret, dir);
const mathOf = (root: NodeJson | null): string => toMathML(fromJSON(envRoot(root))!);
const seamsOf = (root: NodeJson | null): readonly number[] => exprSeamIndices(envRoot(root), []) ?? [];

const SEAM = '<mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/>';

const d = (ch: string): TypedToken => ({ t: 'leaf', node: { type: 'num', value: Number(ch) } });
const s = (ch: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name: ch } });
const plus: TypedToken = { t: 'operator', fn: 'add' };
const space: TypedToken = { t: 'space' };
const divide: TypedToken = { t: 'divide' };
const powTok: TypedToken = { t: 'pow' };

// ——— (1) a legal juxtaposition is ONE midway-painted station at the gap, no marker ———

describe('OA-seam-family (1) v2: the legal juxtaposition keeps ONE midway station (the row seam at the gap index), no marker', () => {
  it('`5x`: the walk steps token-edge → token-edge across the gap in ONE step; the midway row seam resolves and maps both directions to the same flanking edges', () => {
    const fiveX = expr(num(5), sym('x'));
    expect(envMoved(fiveX, rowc([], 0), 'right')).toEqual(tok([0], 0));
    expect(envMoved(fiveX, tok([0], 0), 'right')).toEqual(tok([0], 1));
    expect(envMoved(fiveX, tok([0], 1), 'right')).toEqual(tok([1], 0)); // one step across the gap — no intermediate rest
    expect(envMoved(fiveX, rowc([], 1), 'right')).toEqual(tok([1], 0)); // the midway station → right edge
    expect(envMoved(fiveX, rowc([], 1), 'left')).toEqual(tok([0], 1)); // the midway station → left edge (same station, both sides)
    expect(envMoved(fiveX, tok([1], 0), 'left')).toEqual(tok([0], 1));
    expect(envMoved(fiveX, tok([1], 1), 'right')).toEqual(tok([1], 1)); // N3: resolveMove returns the same state
    expect(seamsOf(fiveX)).toEqual([]); // legal: no seam index, no marker
    // a longer pair: 50·mmx — the walk through the symbol and back across the gap
    const pair = expr(num(50), sym('mmx'));
    expect(envMoved(pair, tok([1], 3), 'left')).toEqual(tok([1], 2));
    expect(envMoved(pair, tok([1], 2), 'left')).toEqual(tok([1], 1));
    expect(envMoved(pair, tok([1], 1), 'left')).toEqual(tok([1], 0));
    expect(envMoved(pair, tok([1], 0), 'left')).toEqual(tok([0], 2)); // one step across the gap into the number’s end
    expect(envMoved(pair, tok([0], 2), 'right')).toEqual(tok([1], 0)); // → back across in one step
    expect(envMoved(pair, tok([0], 1), 'right')).toEqual(tok([0], 2));
  });

  it('`5(a+b)` / `5√2` (structure right cell): the gap’s right edge is the structure/paren cell’s own station; one stop, then the dive', () => {
    const g = expr(num(5), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'));
    expect(envMoved(g, tok([0], 1), 'right')).toEqual(nodeC([1])); // the `(` glyph cell
    expect(envMoved(g, rowc([], 1), 'right')).toEqual(nodeC([1])); // the midway seam → the paren cell
    expect(envMoved(g, rowc([], 1), 'left')).toEqual(tok([0], 1));
    expect(envMoved(g, nodeC([1]), 'right')).toEqual(tok([2], 0)); // then the dive into the span
    expect(envMoved(g, tok([2], 0), 'left')).toEqual(nodeC([1]));
    const r = expr(num(5), rootN(num(2)));
    expect(envMoved(r, tok([0], 1), 'right')).toEqual(tok([1, 'radicand'], 0)); // the seam dives into the root cell (no flank on a glyph-less boundary)
    expect(envMoved(r, nodeC([1]), 'right')).toEqual(tok([1, 'radicand'], 0));
    expect(envMoved(r, tok([1, 'radicand'], 0), 'left')).toEqual(tok([0], 1));
  });

  it('a juxtaposed pair inside a wider explicit row gets the same single midway station (no subrows in v2)', () => {
    const row = expr(num(5), sym('x'), glyph('*'), num(3));
    expect(envMoved(row, tok([1], 1), 'right')).toEqual(nodeC([2])); // over the × glyph cell
    expect(envMoved(row, nodeC([2]), 'right')).toEqual(tok([3], 0));
    expect(envMoved(row, rowc([], 1), 'right')).toEqual(tok([1], 0)); // the legal 5|x seam
    expect(envMoved(row, rowc([], 1), 'left')).toEqual(tok([0], 1));
    expect(seamsOf(row)).toEqual([]);
  });

  it('span-before-X (also legal) keeps its single seam', () => {
    const g = expr(glyph('('), sym('a'), glyph(')'), sym('x'));
    expect(envMoved(g, tok([1], 1), 'right')).toEqual(nodeC([2])); // the `)` glyph cell
    expect(envMoved(g, nodeC([2]), 'right')).toEqual(tok([3], 0)); // then the x entry
    expect(envMoved(g, tok([3], 0), 'left')).toEqual(nodeC([2]));
    expect(envMoved(g, rowc([], 3), 'left')).toEqual(nodeC([2])); // the span|x midway seam
    expect(seamsOf(g)).toEqual([]);
  });
});

// ——— (1)/(2) rendering: legal = no marker; illegal = wide red carrier, both renderers byte-parallel ———

describe('OA-seam-family (1)/(2) v2 rendering: the gate decides, both renderers byte-parallel', () => {
  it('legal juxtapositions render glyph-less with plain spacing — NO .integral-seam in either renderer', () => {
    const legal = [
      expr(num(5), sym('x')),
      expr(num(5), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')),
      expr(num(5), rootN(num(2))),
      expr(num(5), frac(expr(sym('a')), expr(num(2)))),
      expr(glyph('('), sym('a'), glyph(')'), sym('x')),
      // v2 note: fn/unit cells are 'structure' units — structure-before-non-num is LEGAL (v1 refused fn/unit-before-X)
      expr(fn('sin', [expr(num(1))]), sym('x')),
      expr(unit(num(5), 'mm'), sym('x')),
    ];
    for (const root of legal) {
      expect(seamsOf(root)).toEqual([]);
      expect(mathOf(root)).not.toContain('integral-seam');
      const built = buildMathML(fromJSON(envRoot(root))!, document);
      expect(built.seamGaps.size).toBe(0);
      expect(built.math.querySelector('.integral-seam')).toBeNull();
    }
    // byte-pin one legal pair
    expect(mathOf(expr(num(5), sym('x')))).toBe('<math><mrow><mn>5</mn><mi>x</mi></mrow></math>');
  });

  it('illegal splits render the wide red carrier in BOTH renderers (parity: same tag, same attrs)', () => {
    const illegal: [NodeJson, number][] = [
      [expr(num(5), num(3)), 1], // S-098 num-num
      [expr(sym('x'), num(3)), 1], // sym-before-num
      [expr(sym('x'), glyph('('), sym('a'), glyph(')')), 1], // sym|span
      [expr(glyph('('), sym('a'), glyph(')'), num(2)), 3], // span|num
      [expr(fn('sin', [expr(num(1))]), num(2)), 1], // structure|num
      [expr(unit(num(5), 'mm'), num(2)), 1], // structure|num
      [expr(rootN(num(2)), num(3)), 1], // structure|num
    ];
    for (const [root, at] of illegal) {
      expect(seamsOf(root)).toEqual([at]);
      expect(mathOf(root)).toContain(SEAM);
      const built = buildMathML(fromJSON(envRoot(root))!, document);
      expect(built.seamGaps.size).toBe(1);
      const el = built.math.querySelector('.integral-seam')!;
      expect(el.getAttribute('width')).toBe('0.5em'); // visibly wide: the two edge stations are two spots
      expect(el.getAttribute('height')).toBe('0.75em');
      expect(el.getAttribute('depth')).toBe('0.2em');
      expect(el.getAttribute('style')).toBe('background:#c62828'); // red: an error state at a glance
      // parity with the string renderer (tags+text)
      const parsed = new DOMParser().parseFromString(mathOf(root), 'text/html').body.firstElementChild!;
      expect(shape(built.math)).toBe(shape(parsed));
    }
  });

  it('fences never seam; a paren span is atomic — `(5)3` seams, `5)` does not', () => {
    expect(seamsOf(expr(num(5), glyph(')')))).toEqual([]); // dangling close fence
    expect(seamsOf(expr(glyph('('), num(5)))).toEqual([]); // unmatched open fence
    expect(seamsOf(expr(glyph('('), num(5), glyph(')'), num(3)))).toEqual([3]); // span|num seams
    expect(mathOf(expr(num(5), glyph(')')))).not.toContain('integral-seam');
  });
});

// ——— (2) the typed key decides the channel at the legal seam ———

describe('OA-seam-family (2) v2: key-decides-channel at the legal seam (digit/`.` → the number side; letter → the non-num side; operator → a glyph cell between)', () => {
  it('`5x` at the midway seam row([],1): digit extends the LEFT number, dot joins it, letter glues into the right symbol, operator splices a glyph cell', () => {
    const fiveX = expr(num(5), sym('x'));
    let st = typeToken(at(fiveX, rowc([], 1)), d('7'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(57), sym('x'))));
    expect(st.caret).toEqual(tok([0], 2));
    // digit at the number’s end (the seam’s left twin) — the same channel
    st = typeToken(at(fiveX, tok([0], 1)), d('7'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(57), sym('x'))));
    // dot at the seam → the number’s decimal point
    st = typeToken(at(fiveX, rowc([], 1)), { t: 'dot' });
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5, true), sym('x'))));
    expect(st.caret).toEqual(tok([0], 2));
    // letter at the seam → glues into the symbol (the non-num side)
    st = typeToken(at(fiveX, rowc([], 1)), s('y'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), sym('yx'))));
    expect(st.caret).toEqual(tok([1], 1));
    // letter at the right cell’s offset 0 — the same channel
    st = typeToken(at(fiveX, tok([1], 0)), s('y'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), sym('yx'))));
    // operator at the seam → an ordinary glyph cell between; the gap state is gone
    st = typeToken(at(fiveX, rowc([], 1)), plus);
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), glyph('+'), sym('x'))));
    expect(st.caret).toEqual(rowc([], 2));
    expect(mathOf(envelopeOf(st).root)).toBe('<math><mrow><mn>5</mn><mo>+</mo><mi>x</mi></mrow></math>');
    st = typeToken(at(fiveX, tok([1], 0)), plus);
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), glyph('+'), sym('x'))));
  });

  it('letter at a legal num-before-span seam seeds a new symbol cell before the structure; digit goes to the number side', () => {
    const g = expr(num(5), glyph('('), sym('a'), glyph(')'));
    const st = typeToken(at(g, rowc([], 1)), s('z'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), sym('z'), glyph('('), sym('a'), glyph(')'))));
    expect(st.caret).toEqual(tok([1], 1));
    expect(seamsOf(envelopeOf(st).root as NodeJson)).toEqual([2]); // sym|span is the illegal boundary now
    const st2 = typeToken(at(g, rowc([], 1)), d('7'));
    expect(j(envelopeOf(st2).root)).toBe(j(expr(num(57), glyph('('), sym('a'), glyph(')'))));
    expect(st2.caret).toEqual(tok([0], 2));
  });
});

// ——— (4) illegal splits keep BOTH edge stations; clicks on the marker map by half ———

describe('OA-seam-family (2)/(4) v2: the illegal split keeps the two edge stations — a distinct state each; the seam-marker click maps by half', () => {
  it('`5 5` (S-098): the walk rests at BOTH edges of the wide gap (num@1 then num2@0)', () => {
    const nn = expr(num(1), num(2));
    expect(envMoved(nn, tok([0], 0), 'right')).toEqual(tok([0], 1)); // the left edge station
    expect(envMoved(nn, tok([0], 1), 'right')).toEqual(tok([1], 0)); // the right edge station — two distinct stops
    expect(envMoved(nn, tok([1], 0), 'left')).toEqual(tok([0], 1));
    expect(envMoved(nn, tok([1], 1), 'right')).toEqual(tok([1], 1)); // N3: same-state return
    // sym-before-num too
    const xn = expr(sym('x'), num(3));
    expect(envMoved(xn, tok([0], 1), 'right')).toEqual(tok([1], 0));
    expect(envMoved(xn, tok([1], 0), 'left')).toEqual(tok([0], 1));
  });

  it('gap clicks map to the two edge stations across the wide gap (left half → the left cell’s right edge, right half → the right cell’s left edge; no midway paint)', () => {
    const illegal = envRoot(expr(num(5), num(3)));
    const hit = (index: number, fraction: number): ClickHit => ({ kind: 'seamGap', path: [], index, fraction });
    expect(caretFromHit(illegal, hit(1, 0.25))).toEqual(tok([0], 1)); // left half → the left edge
    expect(caretFromHit(illegal, hit(1, 0.75))).toEqual(tok([1], 0)); // right half → the right edge
    // a container right cell: the right half keeps the raw row seam
    const withSpan = envRoot(expr(sym('b'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    expect(caretFromHit(withSpan, hit(1, 0.25))).toEqual(tok([0], 1));
    expect(caretFromHit(withSpan, hit(1, 0.75))).toEqual(rowc([], 1));
  });

  it('clicks on paren glyph cells map to the flanking row seams', () => {
    const pg = envRoot(expr(num(5), glyph('('), sym('a'), glyph(')')));
    expect(caretFromHit(pg, { kind: 'node', path: [1], fraction: 0.25 })).toEqual(rowc([], 1));
    expect(caretFromHit(pg, { kind: 'node', path: [1], fraction: 0.75 })).toEqual(rowc([], 2));
    expect(caretFromHit(pg, { kind: 'node', path: [3], fraction: 0.75 })).toEqual(rowc([], 4));
  });
});

// ——— (5) an operator at EITHER station resolves the gap (never blocks input) ———

describe('OA-seam-family (5) v2: typing an operator at either station binds the sides — the gap state is gone', () => {
  it('`5 5` + `+` → `5+5` (glyph cell between, marker gone) — from the left edge, the right edge, and the midway seam', () => {
    const nn = expr(num(5), num(5));
    for (const caret of [tok([0], 1), tok([1], 0), rowc([], 1)]) {
      const st = typeToken(at(nn, caret), plus);
      expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), glyph('+'), num(5))));
      expect(st.caret).toEqual(rowc([], 2));
      expect(mathOf(envelopeOf(st).root)).toBe('<math><mrow><mn>5</mn><mo>+</mo><mn>5</mn></mrow></math>');
      expect(seamsOf(envelopeOf(st).root as NodeJson)).toEqual([]);
    }
    // the legal pair’s seam + operator → the glyph cell too (pinned in (2) as well)
    const st = typeToken(at(expr(num(5), sym('x')), rowc([], 1)), plus);
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), glyph('+'), sym('x'))));
  });
});

// ——— (6) v2 deletion at the stations: plain cell/character deletion — no gap object, no merge ———

describe('OA-seam-family (6) v2: BS at the right-edge station / Del at the left-edge station delete the adjacent cell — the merge table is gone', () => {
  it('`5 5`: BS at the right-edge station (token offset 0) splices the LEFT cell out; Del at the left-edge station splices the RIGHT cell; one op = one undo unit (undo byte-restores)', () => {
    const pair = expr(num(5), num(5));
    const right = at(pair, tok([1], 0));
    expect(decideBackspace(envelopeOf(right), right.caret).kind).toBe('token-death'); // not a gap merge, not a noop
    const st = backspace(right);
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5))));
    expect(st.caret).toEqual(rowc([], 0));
    expect(st.log.length).toBe(1);
    const undone = undo(st);
    expect(j(envelopeOf(undone).root)).toBe(j(pair)); // byte-exact restore
    expect(undone.caret).toEqual(tok([1], 0));
    // Del at the left-edge station: the right cell goes, caret at the freed seam
    const left = at(pair, tok([0], 1));
    expect(decideDelete(envelopeOf(left), left.caret).kind).toBe('token-death');
    const del = forwardDelete(left);
    expect(j(envelopeOf(del).root)).toBe(j(expr(num(5))));
    expect(del.caret).toEqual(rowc([], 1));
    // the outward directions keep ordinary character/cell deletion too
    expect(j(envelopeOf(backspace(at(pair, tok([0], 1)))).root)).toBe(j(expr(num(5))));
    expect(backspace(at(pair, tok([0], 1))).caret).toEqual(rowc([], 0));
    expect(j(envelopeOf(forwardDelete(at(pair, tok([1], 0)))).root)).toBe(j(expr(num(5))));
    expect(forwardDelete(at(pair, tok([1], 0))).caret).toEqual(rowc([], 1));
  });

  it('the LEGAL single seam keeps the adjacent-cell mirror (no gap object there either): `5x` BS at the seam peels the left number’s cell, Del at the left edge removes the right symbol’s cell', () => {
    const fiveX = expr(num(5), sym('x'));
    const bs = backspace(at(fiveX, tok([1], 0)));
    expect(j(envelopeOf(bs).root)).toBe(j(expr(sym('x'))));
    expect(bs.caret).toEqual(rowc([], 0));
    const del = forwardDelete(at(fiveX, tok([0], 1)));
    expect(j(envelopeOf(del).root)).toBe(j(expr(num(5))));
    expect(del.caret).toEqual(rowc([], 1));
  });

  it('a 3-cell row deletes only the gap’s left cell (the other boundaries stand): `5 x 5` BS at the (x,5) gap’s right edge → `5 5` (num-num seam now renders)', () => {
    const three = expr(num(5), sym('x'), num(5));
    const st = backspace(at(three, tok([2], 0)));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), num(5))));
    expect(st.caret).toEqual(rowc([], 1));
    expect(seamsOf(envelopeOf(st).root as NodeJson)).toEqual([1]);
  });

  it('BS deleting a binding glyph cell bonds the sides as a juxtaposed pair — `5+5` BS at the second 5’s offset 0 → `5 5` with the illegal seam rendered (rec-mwcmhuyq-2 v2)', () => {
    const st = backspace(at(expr(num(5), glyph('+'), num(5)), tok([2], 0)));
    expect(decideBackspace(envelopeOf(at(expr(num(5), glyph('+'), num(5)), tok([2], 0))), tok([2], 0)).kind).toBe('glyph');
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), num(5))));
    expect(st.caret).toEqual(rowc([], 1)); // the freed seam
    expect(seamsOf(envelopeOf(st).root as NodeJson)).toEqual([1]);
    expect(mathOf(envelopeOf(st).root)).toContain(SEAM);
  });

  it('BS emptying a cell promotes the survivor in the SAME keypress — the expr survives single-cell; only the last cell’s death kills it (2026-12-14 ruling, v2 cells)', () => {
    let st = backspace(at(expr(num(5), sym('ab')), tok([1], 2)));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5), sym('a'))));
    expect(st.caret).toEqual(tok([1], 1));
    st = backspace(st); // a dies → the 5 survives as a one-cell expr (no pending null left behind)
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(5))));
    expect(st.caret).toEqual(rowc([], 1));
    st = backspace(st); // the last cell dies → the empty formula
    expect(j(envelopeOf(st).root)).toBe('null');
    expect(st.caret).toEqual({ kind: 'empty' });
    // sym-sym split: same rule
    st = backspace(at(expr(sym('a'), sym('b')), tok([1], 1)));
    expect(j(envelopeOf(st).root)).toBe(j(expr(sym('a'))));
    expect(st.caret).toEqual(rowc([], 1));
  });

  it('structure keys at the edge stations read the ordinary station (the seam is not a typing state — no across-gap grab in v2)', () => {
    const ab = expr(sym('a'), sym('b'));
    // `/` at the right cell’s offset 0: □ left slot, the whole right token in the right slot
    let st = typeToken(at(ab, tok([1], 0)), divide);
    expect(j(envelopeOf(st).root)).toBe(j(expr(sym('a'), frac(null, expr(sym('b'))))));
    expect(st.caret).toEqual(rowc([1, 'den'], 0));
    // `/` at the left cell’s end: the left-adjacent unit grabs into the left slot
    st = typeToken(at(ab, tok([0], 1)), divide);
    expect(j(envelopeOf(st).root)).toBe(j(expr(frac(expr(sym('a')), null), sym('b'))));
    expect(st.caret).toEqual({ kind: 'slot', path: [0], slot: 'den' });
    // `^` at the midway seam grabs the left-adjacent unit
    st = typeToken(at(ab, rowc([], 1)), powTok);
    expect(j(envelopeOf(st).root)).toBe(j(expr(pow(expr(sym('a')), null), sym('b'))));
    expect(st.caret).toEqual({ kind: 'slot', path: [0], slot: 'exp' });
  });
});

// ——— (4) Space parity: Space arms the boundary flag; the next same-type input splices a fresh cell and the illegal seam renders ———

describe('OA-seam-family (4) v2: Space-forced adjacency — same stored state as a seeded juxtaposition, same marker, same edge stations', () => {
  it('Space inside a number arms the flag only (no tree change, no log); the next digit splices a fresh num cell — the num-num seam renders at that keypress', () => {
    let st = typeToken(at(expr(num(55)), tok([0], 1)), space);
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(55)))); // nothing spliced
    expect(st.log.length).toBe(0);
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 1, boundary: true });
    st = typeToken(st, d('5'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(55), num(5))));
    expect(st.caret).toEqual(tok([1], 1));
    expect(st.log.length).toBe(1);
    expect(seamsOf(envelopeOf(st).root as NodeJson)).toEqual([1]);
    expect(mathOf(envelopeOf(st).root)).toContain(SEAM);
    // undo steps back to the armed single number
    const undone = undo(st);
    expect(j(envelopeOf(undone).root)).toBe(j(expr(num(55))));
  });

  it('typed `5` Space `5` from empty produces the same stored state as the seeded juxtaposition — same marker, same edge stations', () => {
    let a = typeToken(initSession(), d('5'));
    expect(j(envelopeOf(a).root)).toBe(j(expr(num(5))));
    a = typeToken(a, space);
    expect(a.log.length).toBe(1); // the Space logs nothing
    a = typeToken(a, d('5'));
    expect(j(envelopeOf(a).root)).toBe(j(expr(num(5), num(5)))); // identical to the seeded pair
    expect(a.caret).toEqual(tok([1], 1));
    const seeded = envRoot(expr(num(5), num(5)));
    expect(mathOf(envelopeOf(a).root)).toBe(mathOf(seeded.root));
    expect(mathOf(envelopeOf(a).root)).toContain(SEAM);
    expect(seamsOf(envelopeOf(a).root as NodeJson)).toEqual(seamsOf(seeded.root));
    // the same edge stations: the midway seam maps left/right; → from the left edge reaches the right edge in one step
    expect(envMoved(envelopeOf(a).root as NodeJson, rowc([], 1), 'left')).toEqual(tok([0], 1));
    expect(envMoved(envelopeOf(a).root as NodeJson, rowc([], 1), 'right')).toEqual(tok([1], 0));
    expect(envMoved(envelopeOf(a).root as NodeJson, tok([0], 1), 'right')).toEqual(tok([1], 0));
    // DOM parity for the Space-created state too
    const built = buildMathML(fromJSON(envRoot(envelopeOf(a).root as NodeJson))!, document);
    expect(built.seamGaps.size).toBe(1);
  });

  it('Space inside a symbol + a digit splices the number cell after the symbol (sym-num illegal seam); the token text itself is not split in v2', () => {
    let st = typeToken(at(expr(sym('ab')), tok([0], 1)), space);
    st = typeToken(st, d('5'));
    expect(j(envelopeOf(st).root)).toBe(j(expr(sym('ab'), num(5))));
    expect(st.caret).toEqual(tok([1], 1));
    expect(seamsOf(envelopeOf(st).root as NodeJson)).toEqual([1]);
    expect(envMoved(envelopeOf(st).root as NodeJson, rowc([], 1), 'right')).toEqual(tok([1], 0));
    expect(envMoved(envelopeOf(st).root as NodeJson, rowc([], 1), 'left')).toEqual(tok([0], 2));
  });
});

// ——— (3) the unit→symbol conversion resolves by construction (the pair is legal → the single midway station, no marker) ———

describe('OA-seam-family (3) v2: the unit→symbol conversion double seam resolves by construction', () => {
  it('`50mm|` + `x` → the legal pair 50·mmx with ONE midway station, no marker', () => {
    const st = typeToken(at(unit(num(50), 'mm'), tok([], 2)), s('x')); // letter at the label end reverts the run into flat cells
    expect(j(envelopeOf(st).root)).toBe(j(expr(num(50), sym('mmx'))));
    expect(st.caret).toEqual(tok([1], 3));
    const env = envelopeOf(st);
    expect(envMoved(env.root as NodeJson, tok([1], 3), 'left')).toEqual(tok([1], 2));
    expect(envMoved(env.root as NodeJson, tok([1], 1), 'left')).toEqual(tok([1], 0));
    expect(envMoved(env.root as NodeJson, tok([1], 0), 'left')).toEqual(tok([0], 2)); // one step across into the number
    expect(envMoved(env.root as NodeJson, tok([0], 2), 'right')).toEqual(tok([1], 0));
    expect(seamsOf(env.root as NodeJson)).toEqual([]);
    expect(mathOf(env.root)).toBe('<math><mrow><mn>50</mn><mi>mmx</mi></mrow></math>');
    expect(mathOf(env.root)).not.toContain('integral-seam');
  });
});

// ——— editor paint maps: the gate’s seam marker + paren glyph cells in the fence map ———

describe('OA-seam-family v2 editor maps: seam marker registration + paren glyph cells keyed by cell path', () => {
  it('the seam marker registers as the gap’s click target (seamGaps + gapBySeam, key `pathKey/index`)', () => {
    const built = buildMathML(fromJSON(envRoot(expr(num(5), num(3))))!, document);
    const gaps: [string, unknown][] = [];
    for (const [el, g] of built.seamGaps) gaps.push([el.getAttribute('class') ?? '', g]);
    expect(gaps).toEqual([['integral-seam', { path: [], index: 1 }]]);
    expect(built.gapBySeam.get('[]/1')).toBe([...built.seamGaps.keys()][0]);
  });

  it('expr paren glyph cells join the fence element map keyed by CELL path + side (paint/hover read fenceByRef); pairing is the per-expr local stack-scan', () => {
    const root = expr(glyph('('), sym('a'), glyph(')'), num(5));
    const built = buildMathML(fromJSON(envRoot(root))!, document);
    const fences: { path: unknown; side: string }[] = [];
    for (const [, ref] of built.fenceGlyphs) fences.push({ path: ref.path, side: ref.side });
    expect(fences).toEqual([
      { path: [0], side: 'open' },
      { path: [2], side: 'close' },
    ]);
    expect([...built.fenceByRef.keys()]).toEqual(['[0]/open', '[2]/close']);
    const env = envRoot(root);
    expect(parenPartnerOf(env, [0])).toEqual([2]);
    expect(parenPartnerOf(env, [2])).toEqual([0]);
    expect(seamsOf(root)).toEqual([3]); // span|num seams
  });
});

// ——— dogfood walk pins on a v2 structure row (the 2026-12-08/09 clusters re-expressed
// on expr cells: flank/seam rest stations around structures survive; the group child
// slot is gone — parens are glyph cells of the wrapping expr) ———

describe('dogfood v2: walk rest stations on the flat quadratic row ( (−b + √(b² + −4·a·c)) / (2·a) )', () => {
  // ( −b + √( b² + −4·a·c ) ) / (2·a) — the v2 shape of the rec-mxf2eltd-0 family
  const BIG = (): NodeJson =>
    frac(
      expr(
        glyph('('), glyph('-'), sym('b'), glyph('+'),
        rootN(expr(pow(expr(sym('b')), expr(num(2))), glyph('+'), glyph('-'), num(4), glyph('*'), sym('a'), glyph('*'), sym('c'))),
        glyph(')'),
      ),
      expr(num(2), glyph('*'), sym('a')),
    );
  const env = (): Envelope => envRoot(BIG());

  it('the radicand row’s seam rests: ← from the seam after the pow dives to the pow’s exponent end; the glyph cells are the mid-row stations', () => {
    const e = env();
    expect(resolveMove(e, rowc(['num', 4, 'radicand'], 1), 'left')).toEqual(tok(['num', 4, 'radicand', 0, 'exp', 0], 1));
    expect(resolveMove(e, nodeC(['num', 4, 'radicand', 1]), 'left')).toEqual(tok(['num', 4, 'radicand', 0, 'exp', 0], 1));
    expect(resolveMove(e, nodeC(['num', 4, 'radicand', 1]), 'right')).toEqual(nodeC(['num', 4, 'radicand', 2])); // the − glyph cell
    expect(resolveMove(e, rowc(['num', 4, 'radicand'], 8), 'left')).toEqual(tok(['num', 4, 'radicand', 7], 1)); // c’s end at the row border
  });

  it('the pow’s flank stations: exp end → the following glyph cell; the flank itself enters the exponent / exits to the seam; the base flank exists (expr base)', () => {
    const e = env();
    const exp0 = tok(['num', 4, 'radicand', 0, 'exp', 0], 0);
    const exp1 = tok(['num', 4, 'radicand', 0, 'exp', 0], 1);
    const powFlankR = nodeC(['num', 4, 'radicand', 0], 'right');
    const powFlankL = nodeC(['num', 4, 'radicand', 0], 'left');
    const seam = nodeC(['num', 4, 'radicand', 1]);
    expect(resolveMove(e, exp0, 'right')).toEqual(exp1);
    expect(resolveMove(e, exp1, 'right')).toEqual(seam); // out of the exponent → the + glyph seam
    expect(resolveMove(e, powFlankR, 'right')).toEqual(seam);
    expect(resolveMove(e, powFlankR, 'left')).toEqual(exp1); // ← from the flank re-enters the exponent end
    expect(resolveMove(e, seam, 'left')).toEqual(exp1);
    expect(resolveMove(e, nodeC(['num', 4], 'left'), 'right')).toEqual(powFlankL); // the root cell’s left flank → the pow’s left flank
  });

  it('the paren span’s border cells are the lone-root border stations: `(`/`)` glyph cell node carets', () => {
    const e = env();
    expect(resolveMove(e, nodeC([], 'left'), 'right')).toEqual(nodeC(['num', 0])); // root border → the `(` glyph cell
    expect(resolveMove(e, nodeC(['num'], 'left'), 'right')).toEqual(nodeC(['num', 0]));
    expect(resolveMove(e, nodeC(['num'], 'right'), 'left')).toEqual(nodeC(['num', 5])); // after-`)` rest: the `)` glyph cell
    expect(resolveMove(e, nodeC([], 'right'), 'left')).toEqual(nodeC(['num', 5]));
    expect(resolveMove(e, rowc(['num'], 0), 'left')).toEqual(nodeC([], 'left')); // the row border → the lone-root border
    // exiting the pow’s exponent climbs to the radicand row’s next glyph cell
    expect(resolveMove(e, tok(['num', 4, 'radicand', 0, 'exp', 0], 1), 'right')).toEqual(nodeC(['num', 4, 'radicand', 1]));
  });
});
