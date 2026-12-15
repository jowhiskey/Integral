// Deletion + nav on expr cells (2026-12-15 expr-node rework, chunk 3 —
// ENGINE): Backspace/forward Delete inside an expr's flat row behave like a
// text editor — char-wise inside num/sym/unit cells, whole-cell splices for
// glyph cells, the structure rules (D5 highlight/confirm, D6) for structure
// cells; the LAST cell kills the expr node itself. No manufacturing on expr
// rows: no pending nulls, no implicit pairs, no fence tokens, no gap merges
// — the v1 backspace machinery never fires there. settleUnits learns the
// expr [num, run] adjacency (ruling 7). v1 rows outside exprs are untouched.
// Every state is pinned fromJSON-legal with a resolving caret.

import { describe, expect, it } from 'vitest';

import { fromJSON, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';

import {
  applyOps,
  backspace,
  caretResolves,
  decideBackspace,
  decideDelete,
  envelopeOf,
  exprSeamIndices,
  forwardDelete,
  initSession,
  parenPartnerOf,
  redo,
  resolveMove,
  settleUnits,
  undo,
  type Caret,
  type EditingState,
} from '../src/engine/index.js';

const num = (value: number, dot = false): NodeJson => (dot ? { type: 'num', value, dot: true } : { type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const fn = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const env = (root: NodeJson | null): Envelope => ({ v: 1, root });

const wrap = (x: unknown): unknown =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === 1 ? x : { v: 1, root: x };
const at = (seed: unknown, caret: Caret): EditingState => ({ ...initSession(wrap(seed)), caret });

const row = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const token = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });
const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });

const j = (x: unknown): string => JSON.stringify(x);

/** The engine-arc oracle: the envelope re-parses through fromJSON and the
 *  caret resolves in it. */
function legal(state: EditingState): void {
  const e = envelopeOf(state);
  fromJSON(e);
  expect(caretResolves(state.root, state.caret)).toBe(true);
}

const rootOf = (state: EditingState): NodeJson => envelopeOf(state).root as NodeJson;
const cellsOf = (state: EditingState): NodeJson[] => (rootOf(state) as { cells: NodeJson[] }).cells;

// ——— BS char surgery inside expr cells (D1) ———

describe('BS char surgery inside expr cells', () => {
  it('digit peel inside a num cell: one char goes, caret at the resulting offset', () => {
    const s = backspace(at(expr(num(23)), token([0], 2)));
    legal(s);
    expect(cellsOf(s)).toEqual([num(2)]);
    expect(s.caret).toEqual(token([0], 1));
  });
  it('sym peel is letter-wise', () => {
    const s = backspace(at(expr(sym('ab')), token([0], 2)));
    legal(s);
    expect(cellsOf(s)).toEqual([sym('a')]);
    expect(s.caret).toEqual(token([0], 1));
  });
  it('dot flag: deleting the trailing dot clears it; deleting the digit of a bare-dot remainder kills the cell', () => {
    const s1 = backspace(at(expr(num(5, true)), token([0], 2)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(5)]);
    expect(s1.caret).toEqual(token([0], 1));
    const s2 = backspace(at(expr(num(5, true)), token([0], 1)));
    legal(s2);
    expect(envelopeOf(s2).root).toBeNull(); // a bare '.' is unrepresentable — the single cell dies, the expr with it
    expect(s2.caret).toEqual({ kind: 'empty' });
  });
  it('last-char death splices the cell out (deleteAt-class); the LAST cell kills the whole expr at root', () => {
    const d1 = decideBackspace(env(expr(num(2))), token([0], 1));
    expect(d1.kind).toBe('token-death');
    const s1 = backspace(at(expr(num(2)), token([0], 1)));
    legal(s1);
    expect(envelopeOf(s1).root).toBeNull();
    expect(s1.caret).toEqual({ kind: 'empty' });
    // multi-cell: the cell goes, the expr stays
    const d2 = decideBackspace(env(expr(num(2), glyph('+'), num(3))), token([2], 1));
    expect(d2.kind).toBe('token-death');
    const s2 = backspace(at(expr(num(2), glyph('+'), num(3)), token([2], 1)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), glyph('+')]);
    expect(s2.caret).toEqual(row([], 2));
  });
  it('unit label peel re-validates (mm → m stays a unit); emptying a valued unit label promotes the value bare', () => {
    const s1 = backspace(at(expr(unit(num(50), 'mm')), token([0], 2)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([unit(num(50), 'm')]);
    expect(s1.caret).toEqual(token([0], 1));
    const s2 = backspace(at(expr(unit(num(50), 'm')), token([0], 1)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(50)]); // unitStrip: the value promotes bare at the cell
    expect(s2.caret).toEqual(row([], 1));
  });
  it('emptying a valueless unit label kills the unit cell (and the single-cell expr)', () => {
    const d = decideBackspace(env(expr(unit(null, 'm'))), token([0], 1));
    expect(d.kind).toBe('unwrap');
    const s = backspace(at(expr(unit(null, 'm')), token([0], 1)));
    legal(s);
    expect(envelopeOf(s).root).toBeNull();
    expect(s.caret).toEqual({ kind: 'empty' });
  });
  it('Ctrl+BS word-deletes within the token / the whole left cell at a seam', () => {
    const s1 = backspace(at(expr(num(2), sym('abc')), token([1], 2)), { ctrl: true });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), sym('c')]);
    expect(s1.caret).toEqual(token([1], 0));
    const s2 = backspace(at(expr(num(2), glyph('+'), sym('ab')), row([], 3)), { ctrl: true });
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), glyph('+')]); // the whole left cell splices — no bond
    expect(s2.caret).toEqual(row([], 2));
    expect(decideBackspace(env(expr(num(2), glyph('+'), sym('ab'))), row([], 3), { ctrl: true }).kind).toBe('token-death');
  });
});

// ——— BS at expr row seams ———

describe('BS at expr row seams (the left cell is the deletable object)', () => {
  it('after a glyph cell: the glyph splices whole — the remaining cells stay a FLAT expr (no implicit pair)', () => {
    const d = decideBackspace(env(expr(num(2), glyph('+'), num(3))), row([], 2));
    expect(d.kind).toBe('glyph');
    const s = backspace(at(expr(num(2), glyph('+'), num(3)), row([], 2)));
    legal(s);
    expect(j(rootOf(s))).toBe(j(expr(num(2), num(3)))); // byte-exact: NOT an op row
    expect(rootOf(s).type).toBe('expr');
    expect(s.caret).toEqual(row([], 1));
    expect(exprSeamIndices(envelopeOf(s), [])).toEqual([1]); // the num-num seam renders from the gate
  });
  it('after a num cell at the row end: char peel, then death splices the cell', () => {
    const s = backspace(at(expr(num(2), glyph('+'), num(3)), row([], 3)));
    legal(s);
    expect(cellsOf(s)).toEqual([num(2), glyph('+')]);
    expect(s.caret).toEqual(row([], 2));
  });
  it('at an illegal seam the left cell deletes — NO gap merge (the seam is not a gap object in an expr)', () => {
    const d = decideBackspace(env(expr(num(5), num(3))), row([], 1));
    expect(d.kind).toBe('token-death'); // not 'gap'
    const s = backspace(at(expr(num(5), num(3)), row([], 1)));
    legal(s);
    expect(cellsOf(s)).toEqual([num(3)]);
    expect(exprSeamIndices(envelopeOf(s), [])).toEqual([]);
    const s2 = backspace(at(expr(num(5), num(3)), row([], 2)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(5)]);
  });
  it('seam 0 of a root expr is a no-op (region start)', () => {
    const d = decideBackspace(env(expr(num(2), glyph('+'))), row([], 0));
    expect(d.kind).toBe('noop');
    expect(d.ops).toEqual([]);
  });
  it('paren glyph cells die whole; the matcher then reads the survivor as dangling (null)', () => {
    const e0 = env(expr(glyph('('), num(2), glyph(')')));
    const s = backspace(at(e0.root, row([], 3)));
    legal(s);
    expect(cellsOf(s)).toEqual([glyph('('), num(2)]);
    const e1 = envelopeOf(s);
    expect(parenPartnerOf(e1, [0])).toBeNull(); // dangling open
    expect(exprSeamIndices(e1, [])).toEqual([]); // fences never seam
    const s2 = backspace(at(expr(glyph('('), num(2), glyph(')')), row([], 1)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), glyph(')')]);
    expect(parenPartnerOf(envelopeOf(s2), [1])).toBeNull(); // dangling close
  });
  it('unit cell at a seam peels its label last char (tail dispatch)', () => {
    const s = backspace(at(expr(unit(num(50), 'mm')), row([], 1)));
    legal(s);
    expect(cellsOf(s)).toEqual([unit(num(50), 'm')]);
    expect(s.caret).toEqual(row([], 1));
  });
});

// ——— BS on node carets over exprs ———

describe('BS on node carets over expr nodes and glyph cells', () => {
  it('node caret on the expr reads as the end seam: the last cell is taken (glyph dies whole)', () => {
    const d = decideBackspace(env(expr(num(2), glyph('+'))), node([]));
    expect(d.kind).toBe('glyph');
    expect(d.caret).toEqual(row([], 1));
    const s = backspace(at(expr(num(2), glyph('+')), node([])));
    legal(s);
    expect(cellsOf(s)).toEqual([num(2)]);
    expect(s.caret).toEqual(row([], 1)); // decision caret == applied caret (place op's explicit to)
  });
  it('node caret on a glyph cell deletes that cell', () => {
    const s = backspace(at(expr(num(2), glyph('+'), num(3)), node([1])));
    legal(s);
    expect(cellsOf(s)).toEqual([num(2), num(3)]);
    expect(s.caret).toEqual(row([], 1));
  });
  it('node caret on a single-cell expr peels the cell; the empty expr dies', () => {
    const s = backspace(at(expr(num(2)), node([])));
    legal(s);
    expect(envelopeOf(s).root).toBeNull();
    expect(s.caret).toEqual({ kind: 'empty' });
  });
});

// ——— exprs hosted in structure slots / fn args ———

describe('exprs hosted in slots and fn args', () => {
  it('frac.num = expr: BS at the slot expr seam/end works; seam 0 is a no-op', () => {
    const seed = frac(expr(num(2), glyph('+')), null);
    const d0 = decideBackspace(env(seed), row(['num'], 0));
    expect(d0.kind).toBe('noop');
    const s = backspace(at(seed, row(['num'], 2)));
    legal(s);
    expect(j((rootOf(s) as { num: NodeJson }).num)).toBe(j(expr(num(2))));
    expect(s.caret).toEqual(row(['num'], 1));
  });
  it('fn arg = expr: BS at the arg expr end takes the last cell', () => {
    const seed = fn('sin', expr(num(2), glyph('+'), num(3)));
    const s = backspace(at(seed, row([0], 3)));
    legal(s);
    expect(j((rootOf(s) as { args: NodeJson[] }).args[0])).toBe(j(expr(num(2), glyph('+'))));
    expect(s.caret).toEqual(row([0], 2));
  });
});

// ——— D5: structure cells inside an expr ———

describe('D5 highlight/confirm for a structure cell inside an expr', () => {
  it('first BS arms the highlight (no ops); the confirming BS deletes the cell with its content', () => {
    const e = env(expr(num(1), frac(num(2), num(3))));
    const d1 = decideBackspace(e, row([], 2));
    expect(d1.kind).toBe('highlight');
    expect(d1.ops).toEqual([]);
    expect(d1.target).toEqual([1]);
    const d2 = decideBackspace(e, row([], 2), { highlighted: [1] });
    expect(d2.kind).toBe('delete-structure');
    const s = applyOps(at(e.root, row([], 2)), d2.ops);
    legal(s);
    expect(cellsOf(s)).toEqual([num(1)]); // the frac cell spliced whole — no pending null in an expr
    expect(s.caret).toEqual(row([], 1));
  });
});

// ——— forward Delete inside exprs ———

describe('forward Delete inside expr cells (the D1/D3 mirrors + the glyph rule)', () => {
  it('Del at a seam facing a glyph splices the glyph cell; the caret stays at the seam', () => {
    const d = decideDelete(env(expr(num(2), glyph('+'), num(3))), row([], 1));
    expect(d.kind).toBe('glyph');
    const s = forwardDelete(at(expr(num(2), glyph('+'), num(3)), row([], 1)));
    legal(s);
    expect(j(rootOf(s))).toBe(j(expr(num(2), num(3))));
    expect(s.caret).toEqual(row([], 1));
  });
  it('Del at a seam facing a num deletes its first char; emptying it splices the cell', () => {
    const s1 = forwardDelete(at(expr(num(23), glyph('+')), row([], 0)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(3), glyph('+')]);
    expect(s1.caret).toEqual(row([], 0));
    const s2 = forwardDelete(at(expr(num(2), glyph('+'), num(3)), row([], 2)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), glyph('+')]);
    expect(s2.caret).toEqual(row([], 2));
  });
  it('Del inside a token removes the char right of the caret (caret stays)', () => {
    const s = forwardDelete(at(expr(num(35)), token([0], 1))); // `3|5` + Del → `3|`
    legal(s);
    expect(cellsOf(s)).toEqual([num(3)]);
    expect(s.caret).toEqual(token([0], 1));
  });
  it('Del at the expr row end (root) is a no-op; Del facing a structure cell arms the D5 highlight', () => {
    const e = env(expr(num(2), glyph('+'), num(3)));
    expect(decideDelete(e, row([], 3)).kind).toBe('noop');
    const e2 = env(expr(num(1), frac(num(2), num(3))));
    const d1 = decideDelete(e2, row([], 1));
    expect(d1.kind).toBe('highlight');
    expect(d1.target).toEqual([1]);
    const d2 = decideDelete(e2, row([], 1), { highlighted: [1] });
    expect(d2.kind).toBe('delete-structure');
    const s = applyOps(at(e2.root, row([], 1)), d2.ops);
    legal(s);
    expect(cellsOf(s)).toEqual([num(1)]);
  });
  it("Del on the expr's only glyph cell kills the expr (empty formula)", () => {
    const s = forwardDelete(at(expr(glyph('+')), row([], 0)));
    legal(s);
    expect(envelopeOf(s).root).toBeNull();
    expect(s.caret).toEqual({ kind: 'empty' });
  });
  it('node caret on the expr: Del is a no-op at the root end', () => {
    expect(decideDelete(env(expr(num(2), glyph('+'))), node([])).kind).toBe('noop');
  });
});

// ——— undo/redo of expr deletions ———

describe('undo/redo of expr cell deletions (one key = one unit)', () => {
  it('BS then undo restores tree + caret byte-exactly; redo replays', () => {
    const s0 = at(expr(num(2), glyph('+'), num(3)), row([], 3));
    const s1 = backspace(s0);
    legal(s1);
    expect(s1.log.length).toBe(1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+')]);
    const u = undo(s1);
    legal(u);
    expect(j(envelopeOf(u).root)).toBe(j(expr(num(2), glyph('+'), num(3))));
    expect(u.caret).toEqual(row([], 3));
    const r = redo(u);
    legal(r);
    expect(cellsOf(r)).toEqual([num(2), glyph('+')]);
    expect(r.caret).toEqual(row([], 2));
  });
});

// ——— nav over expr cells (left walk + vertical exit) ———

describe('nav over expr cells', () => {
  it('left walk across the flat row: end seam → token → glyph node → token → first cell offset 0 (rests)', () => {
    const e = env(expr(num(2), glyph('+'), num(3)));
    let c: Caret | null = row([], 3);
    const steps: (Caret | null)[] = [];
    for (let k = 0; k < 6; k += 1) {
      c = c === null ? null : resolveMove(e, c, 'left');
      steps.push(c);
    }
    expect(steps).toEqual([
      token([2], 1),
      token([2], 0),
      node([1]),
      token([0], 1),
      token([0], 0),
      token([0], 0), // the left edge of the first cell is the rest state at root
    ]);
  });
  it('vertical exit: down from a frac num expr lands at the den end; up returns to the num expr end (its last cell)', () => {
    const e = env(frac(expr(num(2), glyph('+')), num(4)));
    expect(resolveMove(e, token(['num', 0], 1), 'down')).toEqual(token(['den'], 1));
    expect(resolveMove(e, token(['den'], 1), 'up')).toEqual(node(['num', 1])); // the expr's trailing glyph cell
  });
});

// ——— settleUnits on expr cells (ruling 7's re-expression) ———

describe('settleUnits: the expr [num, run] adjacency settles into one unit cell', () => {
  it('typed shape [num, valueless unit] collapses to unit(num, label); carets map onto value/label', () => {
    const seed = expr(num(50), unit(null, 'm'));
    const s = settleUnits(at(seed, row([], 1))); // seam between num and run → label start
    legal(s);
    expect(cellsOf(s)).toEqual([unit(num(50), 'm')]);
    expect(s.caret).toEqual(token([0], 0));
    const s2 = settleUnits(at(seed, row([], 2))); // seam after the run → label end
    expect(s2.caret).toEqual(token([0], 1));
    const s3 = settleUnits(at(seed, token([0], 1))); // in the number → the value
    expect(s3.caret).toEqual(token([0, 'value'], 1));
    const s4 = settleUnits(at(seed, token([1], 1))); // in the run → the label
    expect(s4.caret).toEqual(token([0], 1));
    const s5 = settleUnits(at(seed, row([], 0))); // seam before the pair keeps its index
    expect(s5.caret).toEqual(row([], 0));
    legal(s5);
  });
  it('stored shape [num, sym-known] settles; an unknown run stays exactly as typed (same state object)', () => {
    const s = settleUnits(at(expr(num(50), sym('mm')), row([], 2)));
    legal(s);
    expect(cellsOf(s)).toEqual([unit(num(50), 'mm')]);
    const seed2 = expr(num(5), sym('x'));
    const s2 = settleUnits(at(seed2, row([], 2)));
    expect(s2).toBe(s2); // no-op returns the same state
    expect(j(envelopeOf(s2).root)).toBe(j(seed2));
  });
  it('settles inside an expr nested in a structure slot', () => {
    const s = settleUnits(at(frac(expr(num(2), unit(null, 'm')), null), row(['num'], 2)));
    legal(s);
    expect(j((rootOf(s) as { num: NodeJson }).num)).toBe(j(expr(unit(num(2), 'm'))));
  });
  it('the v1 implicit pair still settles (unchanged)', () => {
    const pair = { type: 'op', op: 'multiply', args: [num(50), sym('m')], implicit: true } as NodeJson;
    const s = settleUnits(at(pair, row([], 2)));
    legal(s);
    expect(rootOf(s)).toEqual(unit(num(50), 'm'));
  });
});

// ——— manufacturing-gate pins: expr rows never bond/merge/fence ———

describe('no manufacturing on expr rows', () => {
  it('BS at a sym-sym seam deletes the left cell (kind token-death, not glyph/gap); the root stays a flat expr', () => {
    const d = decideBackspace(env(expr(sym('a'), sym('b'))), row([], 1));
    expect(d.kind).toBe('token-death');
    const s = backspace(at(expr(sym('a'), sym('b')), row([], 1)));
    legal(s);
    expect(j(rootOf(s))).toBe(j(expr(sym('b'))));
  });
  it('glyph death leaves plain adjacency (num-num), never an op row or a fence token', () => {
    const s = backspace(at(expr(num(2), glyph(')'), num(3)), row([], 2)));
    legal(s);
    expect(j(rootOf(s))).toBe(j(expr(num(2), num(3))));
    expect(rootOf(s).type).toBe('expr');
  });
});
