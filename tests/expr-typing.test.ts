// The expr typing surface (2026-12-15 expr-node rework, chunk 2 — ENGINE): a
// caret directly inside an expr's cells types literal cells — digits/letters/
// dots glue into the addressed token cell, operators/parens/comma splice in
// as glyph cells, juxtaposition is plain adjacency (no implicit rows, no
// pending nulls), and closeKey never mints fence tokens inside an expr. The
// seam is rendered from the gate (exprSeamIndices), parens pair by a local
// stack-scan per expr (parenPartnerOf / parenAtCaret). Outside an expr the
// host token wraps into an expr first — closeKey splices a ')' glyph cell
// there too and never mints a fence token anywhere. Every intermediate state
// is pinned fromJSON-legal with a resolving caret.

import { describe, expect, it } from 'vitest';

import { fromJSON, exprGatePassesJson, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';

import {
  caretResolves,
  caretResolvesIn,
  envelopeOf,
  initSession,
  parenAtCaret,
  parenPartnerOf,
  resolveMove,
  exprSeamIndices,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number, dot = false): NodeJson => (dot ? { type: 'num', value, dot: true } : { type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const fn = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });

const wrap = (x: unknown): unknown =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === 2 ? x : { v: 2, root: x };
const at = (seed: unknown, caret: Caret): EditingState => ({ ...initSession(wrap(seed)), caret });

const row = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const token = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });

const digit = (d: number): TypedToken => ({ t: 'leaf', node: { type: 'num', value: d } });
const letter = (l: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name: l } });
const op = (fn: 'add' | 'subtract' | 'multiply'): TypedToken => ({ t: 'operator', fn });

/** The engine-arc oracle: the envelope re-parses through fromJSON and the
 *  caret resolves in it. */
function legal(state: EditingState): void {
  const e = envelopeOf(state);
  fromJSON(e);
  expect(caretResolves(state.root, state.caret)).toBe(true);
}

const rootOf = (state: EditingState): NodeJson => envelopeOf(state).root as NodeJson;
const cellsOf = (state: EditingState): NodeJson[] => (rootOf(state) as { cells: NodeJson[] }).cells;

describe('expr caret geography (chunk 2: expr is a row container)', () => {
  const e = env(expr(num(2), glyph('+'), num(3)));
  it('row carets resolve 0..cells.length on the expr; beyond rejects', () => {
    for (let i = 0; i <= 3; i += 1) expect(caretResolvesIn(e, row([], i))).toBe(true);
    expect(caretResolvesIn(e, row([], 4))).toBe(false);
  });
  it('token carets resolve on num/sym cells, reject on glyph cells; node carets resolve on the expr and on cells', () => {
    expect(caretResolvesIn(e, token([0], 0))).toBe(true);
    expect(caretResolvesIn(e, token([0], 1))).toBe(true);
    expect(caretResolvesIn(e, token([0], 2))).toBe(false);
    expect(caretResolvesIn(e, token([1], 0))).toBe(false); // glyph is not a token
    expect(caretResolvesIn(e, node([]))).toBe(true);
    expect(caretResolvesIn(e, node([1]))).toBe(true);
  });
  it('initSession on an expr root lands a resolving caret (dive to the last cell end)', () => {
    const s = initSession(e);
    expect(caretResolves(s.root, s.caret)).toBe(true);
    expect(s.caret).toEqual(token([2], 1));
  });
  it('horizontal walk across the flat row: seam → token → glyph node → token → end', () => {
    let c: Caret | null = row([], 0);
    const steps: (Caret | null)[] = [];
    for (let k = 0; k < 6; k += 1) {
      c = c === null ? null : resolveMove(e, c, 'right');
      steps.push(c);
    }
    expect(steps).toEqual([token([0], 0), token([0], 1), node([1]), token([2], 0), token([2], 1), token([2], 1)]);
  });
});

describe('digit typing on expr cells', () => {
  it('glues into the addressed num cell at the caret offset', () => {
    const s0 = at(expr(num(2)), token([0], 1));
    const s1 = typeToken(s0, digit(3));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(23)]);
    expect(s1.caret).toEqual(token([0], 2));
  });
  it('at a seam extends the left number (glyph-free adjacency)', () => {
    const s0 = at(expr(num(2), glyph('+'), num(3)), row([], 1));
    const s1 = typeToken(s0, digit(4));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(24), glyph('+'), num(3)]);
    expect(s1.caret).toEqual(token([0], 2));
  });
  it('behind a separator glyph merges into the right number front', () => {
    const s0 = at(expr(num(2), glyph('+'), num(3)), row([], 2));
    const s1 = typeToken(s0, digit(4));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+'), num(43)]);
    expect(s1.caret).toEqual(token([2], 1));
  });
  it('glues into a symbol name (a1 legal), and splices a number before a symbol at offset 0', () => {
    const s0 = at(expr(sym('a')), token([0], 1));
    const s1 = typeToken(s0, digit(1));
    legal(s1);
    expect(cellsOf(s1)).toEqual([sym('a1')]);
    const s2 = typeToken(at(expr(sym('ab')), token([0], 0)), digit(5));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(5), sym('ab')]); // num-sym pair: legal, no seam
    expect(exprSeamIndices(envelopeOf(s2), [])).toEqual([]);
    expect(s2.caret).toEqual(token([0], 1));
  });
  it('space arms the boundary only (no tree change, no log), then the next digit splices a fresh cell — the gate renders the seam', () => {
    const s0 = at(expr(num(5)), token([0], 1));
    const s1 = typeToken(s0, { t: 'space' });
    expect(rootOf(s1)).toEqual(rootOf(s0));
    expect(s1.log.length).toBe(s0.log.length);
    expect(s1.caret).toEqual({ kind: 'token', path: [0], index: 1, boundary: true });
    const s2 = typeToken(s1, digit(3));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(5), num(3)]); // the S-098 editing state, flat
    expect(exprSeamIndices(envelopeOf(s2), [])).toEqual([1]);
    expect(exprGatePassesJson((rootOf(s2) as { cells: NodeJson[] }).cells)).toBe(false);
    expect(s2.caret).toEqual(token([1], 1));
  });
});

describe('letter typing on expr cells', () => {
  it('glues into the symbol name at the offset', () => {
    const s1 = typeToken(at(expr(sym('a')), token([0], 1)), letter('b'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([sym('ab')]);
    expect(s1.caret).toEqual(token([0], 2));
  });
  it('a run exactly matching a unit autoconverts to a valueless unit cell (ruling 6)', () => {
    const s1 = typeToken(at(expr(), row([], 0)), letter('m'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([unit(null, 'm')]);
    const s2 = typeToken(s1, letter('m')); // caret at the label end; mm is a unit too
    legal(s2);
    expect(cellsOf(s2)).toEqual([unit(null, 'mm')]);
  });
  it('parser-shadowed names are refused as syms (sin never forms)', () => {
    const s0 = at(expr(sym('si')), token([0], 2));
    const s1 = typeToken(s0, letter('n'));
    expect(s1).toBe(s0); // silent no-op
  });
  it('at a number edge splices a fresh sym cell (num-sym pair is legal)', () => {
    const s1 = typeToken(at(expr(num(5)), token([0], 1)), letter('x'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(5), sym('x')]);
    expect(exprSeamIndices(envelopeOf(s1), [])).toEqual([]);
    expect(s1.caret).toEqual(token([1], 1));
  });
  it('interior of a number splits around the symbol; the sym-num pair seams', () => {
    const s1 = typeToken(at(expr(num(53)), token([0], 1)), letter('x'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(5), sym('x'), num(3)]);
    expect(exprSeamIndices(envelopeOf(s1), [])).toEqual([2]);
    expect(s1.caret).toEqual(token([1], 1));
  });
  it('at a seam glues into the right symbol front, else the left symbol', () => {
    const s1 = typeToken(at(expr(num(2), sym('ab')), row([], 1)), letter('x'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), sym('xab')]);
    expect(s1.caret).toEqual(token([1], 1));
    const s2 = typeToken(at(expr(num(2), sym('ab')), row([], 2)), letter('x'));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), sym('abx')]);
    expect(s2.caret).toEqual(token([1], 3));
  });
});

describe('glyph typing: operators, parens, comma (chunk 2)', () => {
  it('an operator splices a glyph cell at the seam; caret lands at the seam after it', () => {
    const s0 = at(expr(num(2)), token([0], 1));
    const s1 = typeToken(s0, op('add'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+')]);
    expect(s1.caret).toEqual(row([], 2));
    const s2 = typeToken(s1, digit(3));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), glyph('+'), num(3)]);
  });
  it('an operator at an interior token offset splits the token around the glyph', () => {
    const s1 = typeToken(at(expr(num(53)), token([0], 1)), op('multiply'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(5), glyph('*'), num(3)]);
    expect(s1.caret).toEqual(row([], 2));
  });
  it('parens splice as glyph cells — closeKey never mints a fence token inside an expr', () => {
    const s0 = at(expr(num(2)), row([], 1));
    const s1 = typeToken(s0, { t: 'groupOpen' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('(')]);
    expect(s1.caret).toEqual(row([], 2));
    const s2 = typeToken(s1, digit(3));
    const s3 = typeToken(s2, { t: 'groupClose' });
    legal(s3);
    expect(cellsOf(s3)).toEqual([num(2), glyph('('), num(3), glyph(')')]);
    expect(JSON.stringify(envelopeOf(s3))).not.toContain('"fence"');
    expect(s3.caret).toEqual(row([], 4));
  });
  it('closeKey outside an expr wraps the host token into an expr and splices a \')\' glyph cell — never a fence token', () => {
    const s1 = typeToken(at(num(2), token([], 1)), { t: 'groupClose' });
    legal(s1);
    expect(rootOf(s1)).toEqual(expr(num(2), glyph(')')));
    expect(JSON.stringify(envelopeOf(s1))).not.toContain('"fence"');
    expect(s1.caret).toEqual(row([], 2));
    // at the empty root closeKey mints the expr root carrying the dangling glyph
    const s3 = typeToken(initSession(env(null)), { t: 'groupClose' });
    legal(s3);
    expect(rootOf(s3)).toEqual(expr(glyph(')')));
    expect(s3.caret).toEqual(row([], 1));
  });
  it('comma splits a direct fn arg expr into two expr args (chunk 5); elsewhere a silent no-op', () => {
    const s0 = at(fn('f', expr(num(1))), row([0], 1));
    const s1 = typeToken(s0, { t: 'comma' });
    legal(s1);
    expect((rootOf(s1) as { args: NodeJson[] }).args).toEqual([expr(num(1)), null]);
    expect(s1.caret).toEqual(row([], 1));
    // at an expr root (not a fn arg) the comma is a silent no-op
    const s2 = at(expr(num(1)), row([], 1));
    expect(typeToken(s2, { t: 'comma' })).toBe(s2);
  });
  it('dot joins the left number at a seam / glues into a num token / second dot no-ops', () => {
    const s1 = typeToken(at(expr(num(5)), token([0], 1)), { t: 'dot' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(5, true)]);
    expect(s1.caret).toEqual(token([0], 2));
    expect(typeToken(s1, { t: 'dot' })).toBe(s1); // second dot: silent no-op
    const s2 = typeToken(at(expr(num(5), glyph('+')), row([], 2)), { t: 'dot' });
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(5), glyph('+'), num(0, true)]); // 0. born at the seam
  });
  it('structure keys (/ ^ =) restructure inside an expr (chunk 5 — matrix in expr-interop.test.ts)', () => {
    const s0 = at(expr(num(2), glyph('+'), num(3)), row([], 3));
    const s1 = typeToken(s0, { t: 'divide' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+'), frac(expr(num(3)), null)]);
    expect(s1.caret).toEqual({ kind: 'slot', path: [2], slot: 'den' });
    const s2 = typeToken(at(expr(num(2), glyph('+'), num(3)), row([], 2)), { t: 'assign' });
    legal(s2);
    expect(rootOf(s2)).toEqual({ type: 'assign', lhs: expr(num(2), glyph('+')), rhs: expr(num(3)) });
  });
});

describe('paren pairing: local stack-scan per expr (ruling 4)', () => {
  const e = env(expr(glyph('('), num(2), glyph('+'), num(3), glyph(')'), glyph('*'), num(4)));
  it('partners resolve within the one expr', () => {
    expect(parenPartnerOf(e, [0])).toEqual([4]);
    expect(parenPartnerOf(e, [4])).toEqual([0]);
    expect(parenPartnerOf(e, [5])).toBe(null); // not a fence glyph
  });
  it('multiple pairs per expr; dangling parens resolve to null', () => {
    const multi = env(expr(glyph('('), num(1), glyph(')'), glyph('('), num(2), glyph(')')));
    expect(parenPartnerOf(multi, [0])).toEqual([2]);
    expect(parenPartnerOf(multi, [2])).toEqual([0]);
    expect(parenPartnerOf(multi, [3])).toEqual([5]);
    expect(parenPartnerOf(multi, [5])).toEqual([3]);
    const dangling = env(expr(num(2), glyph(')')));
    expect(parenPartnerOf(dangling, [1])).toBe(null);
    const unmatchedOpen = env(expr(glyph('('), num(2)));
    expect(parenPartnerOf(unmatchedOpen, [0])).toBe(null);
  });
  it('cross-expr parens never match (both sides unbalanced → null)', () => {
    const cross = env(frac(expr(glyph('(')), expr(glyph(')'))));
    expect(parenPartnerOf(cross, ['num', 0])).toBe(null);
    expect(parenPartnerOf(cross, ['den', 0])).toBe(null);
  });
  it('parenAtCaret: right side wins; token edges and glyph node carets touch', () => {
    const p = env(expr(glyph('('), num(2), glyph(')')));
    expect(parenAtCaret(p, row([], 1))).toEqual([0]); // right cell is a num → left fence
    expect(parenAtCaret(p, row([], 2))).toEqual([2]); // right side wins
    expect(parenAtCaret(p, row([], 3))).toEqual([2]); // end: left fence
    expect(parenAtCaret(p, token([1], 0))).toEqual([0]);
    expect(parenAtCaret(p, token([1], 1))).toEqual([2]);
    expect(parenAtCaret(p, node([2]))).toEqual([2]); // standing on the glyph itself
    expect(parenAtCaret(p, row([], 0))).toEqual([0]); // start: right fence
  });
});

describe('the seam rendered from the gate (ruling 5)', () => {
  const seams = (root: NodeJson): readonly number[] | null => exprSeamIndices(env(root), []);
  it('illegal juxtapositions only; separators and fences never seam', () => {
    expect(seams(expr(num(5), num(3)))).toEqual([1]); // num-num refuses (gate + mathjs "5 3")
    expect(seams(expr(sym('a'), sym('b')))).toEqual([1]); // sym-sym refuses though mathjs computes a b
    expect(seams(expr(sym('x'), num(3)))).toEqual([1]); // sym-num refuses
    expect(seams(expr(num(5), glyph('+'), num(3)))).toEqual([]);
    expect(seams(expr(num(5), glyph(')')))).toEqual([]); // fence never seams
    expect(seams(expr(glyph('('), num(5), glyph('+')))).toEqual([]); // unmatched open paren glyph
    expect(seams(expr(num(5), sym('x'), num(3)))).toEqual([2]); // num-sym legal, sym-num seams
  });
  it('paren spans are atomic units; structure cells are one unit each', () => {
    // ruling 5: left num|span|structure AND right non-num — so span-num seams
    expect(seams(expr(glyph('('), num(5), glyph(')'), num(3)))).toEqual([3]);
    expect(seams(expr(glyph('('), num(5), glyph(')'), frac(num(1), num(2))))).toEqual([]); // span-structure legal
    expect(seams(expr(glyph('('), num(5), glyph(')'), glyph('*'), num(3)))).toEqual([]); // sep between
    expect(seams(expr(frac(num(1), num(2)), frac(num(3), num(4))))).toEqual([]); // structure-structure legal
    expect(seams(expr(sym('x'), frac(num(1), num(2))))).toEqual([1]); // sym-structure seams
  });
  it('null on a non-expr path', () => {
    expect(exprSeamIndices(env(num(5)), [])).toBe(null);
  });
});

describe('undo units + expr in a structure slot', () => {
  it('one typed glyph = one log entry; undo walks back; coalesce merges into the open unit', () => {
    const s0 = at(expr(num(2)), row([], 1));
    const s1 = typeToken(s0, op('add'));
    expect(s1.log.length).toBe(1);
    const s2 = typeToken(s1, digit(3));
    expect(s2.log.length).toBe(2);
    expect(cellsOf(s2)).toEqual([num(2), glyph('+'), num(3)]);
    const s3 = typeToken(s1, digit(3), { coalesce: true });
    expect(s3.log.length).toBe(1);
    expect(s3.log[0].ops.length).toBe(2);
    expect(cellsOf(undo(s2))).toEqual([num(2), glyph('+')]);
    expect(cellsOf(undo(undo(s2)))).toEqual([num(2)]);
    legal(s2);
  });
  it('an expr in a structure slot (frac.num) types flat cells in place', () => {
    const s0 = at(frac(expr(num(2), glyph('+')), null), row(['num'], 2));
    const s1 = typeToken(s0, digit(3));
    legal(s1);
    const r = rootOf(s1) as { num: { cells: NodeJson[] } };
    expect(r.type).toBe('frac');
    expect(r.num.cells).toEqual([num(2), glyph('+'), num(3)]);
    expect(s1.caret).toEqual(token(['num', 2], 1));
  });
});
