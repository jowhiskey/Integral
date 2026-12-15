// Forward Delete (rework session 3) — the ruled mirrors of D1/D3 (D1: the
// character right of the caret goes, the caret stays put; at a seam the
// right-adjacent cell's FIRST character — or the right-adjacent GLYPH CELL
// dies whole in a flat expr row; D3/Ctrl: everything right within the token,
// the whole right-adjacent token at a seam) + the NAMED silent no-op defaults
// where the contract rules no forward mirror (the D4 rejection pattern, called
// out per case). One Del = at most one op = one log entry; every state
// fromJSON-legal.
// v2 (expr-node rework): op rows are flat expr cells — a seam facing a glyph
// cell deletes the glyph whole (chunk 3's forward glyph rule); the v1 pending
// null cells and fence tokens are gone (no manufacturing on expr rows).

import { describe, expect, it } from 'vitest';

import { fromJSON } from '../src/ast/serialize.js';

import {
  applyOps,
  backspace,
  caretResolves,
  decideDelete,
  forwardDelete,
  envelopeOf,
  initSession,
  type Caret,
  type EditingState,
  type NodeJson,
} from '../src/engine/index.js';

const num = (value: number, dot?: true): NodeJson => ({ type: 'num', value, ...(dot ? { dot: true } : {}) });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const sub = (base: string, subscript: string): NodeJson => ({ type: 'sub', base, sub: subscript });
const unitNode = (value: unknown, u: string): NodeJson => ({ type: 'unit', value: value as never, unit: u });
const glyph = (g: string): NodeJson => ({ type: 'glyph', glyph: g as never });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const add = (...args: NodeJson[]): NodeJson =>
  expr(...args.flatMap((a, i) => (i === 0 ? [a] : [glyph('+'), a])));
const jmp = (a: NodeJson, b: NodeJson): NodeJson => expr(a, b);
const fn = (name: string, args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });

const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });
const rowc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: readonly (number | string)[], index: number, label?: 'base' | 'sub'): Caret =>
  label === undefined ? { kind: 'token', path, index } : { kind: 'token', path, index, label };

const j = (x: unknown): string => JSON.stringify(x);

function legal(state: EditingState): void {
  fromJSON(envelopeOf(state));
  expect(caretResolves(state.root, state.caret)).toBe(true);
}

const wrap = (x: unknown): unknown =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === 2 ? x : { v: 2, root: x };
const at = (seed: unknown, caret: Caret): EditingState => ({ ...initSession(wrap(seed)), caret });
const envOf = (seed: unknown) => envelopeOf(initSession(wrap(seed)));

describe('Forward Delete — the D1 mirror in tokens (the char right of the caret, caret stays put)', () => {
  it('symbols and numbers lose the character AT the caret, the caret keeps its offset', () => {
    let state = forwardDelete(at(sym('abcd'), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(sym('acd')));
    expect(state.caret).toEqual(tokc([], 1));
    expect(state.log.length).toBe(1);
    legal(state);
    state = forwardDelete(at(num(125), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(num(15)));
    legal(state);
  });

  it('unit labels mirror granularly (S-104): 50|mm + Del → 50|m; an unknown remainder reverts to the flat [value, sym] cells (v2)', () => {
    let state = forwardDelete(at(unitNode(num(50), 'mm'), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(unitNode(num(50), 'm')));
    expect(state.caret).toEqual(tokc([], 1));
    legal(state);
    // an unknown remainder reverts to the pair cells (Pa minus a leaves P — not a unit)
    state = forwardDelete(at(unitNode(num(50), 'Pa'), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(num(50), sym('P'))));
    legal(state);
  });

  it('sub labels mirror label-wise (T9); the dot-flag clears when the dot goes; a right-adjacent glyph cell dies whole at a seam', () => {
    let state = forwardDelete(at(sub('x', 'abc'), tokc([], 1, 'sub')));
    expect(j(envelopeOf(state).root)).toBe(j(sub('x', 'ac')));
    expect(state.caret).toEqual(tokc([], 1, 'sub'));
    legal(state);
    // OA-sub-label-empty forward mirror (rec-mwesfxub-7): Del at the script's
    // last char shrinks to the EMPTY label (the □ state) — not a no-op
    state = forwardDelete(at(sub('x', '5'), tokc([], 0, 'sub')));
    expect(j(envelopeOf(state).root)).toBe(j(sub('x', '')));
    expect(state.caret).toEqual(tokc([], 0, 'sub'));
    legal(state);
    // the trailing dot goes and the flag with it (5.| + Del → 5|)
    state = forwardDelete(at(num(5, true), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(num(5)));
    legal(state);
    // a glyph cell right-adjacent to the seam dies whole (the expr row's
    // forward glyph rule, chunk 3): x + |y → x|y — the cells bond by plain
    // adjacency, no pending null is manufactured
    state = forwardDelete(at(expr(sym('x'), glyph('+'), sym('y')), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('x'), sym('y'))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });
});

describe("Forward Delete at the seam (the D1 mirror: the right-adjacent token FIRST character / the glyph cell whole / the D3 whole)", () => {
  it('x + |abc → x + bc (D1 mirror past the glyph); the glyph-less seam mirrors the same first-char rule', () => {
    const state = forwardDelete(at(expr(sym('x'), glyph('+'), sym('abc')), rowc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), sym('bc'))));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
    // the D1 mirror still holds on a glyph-less (juxtaposed) seam: first char right of the station
    const gl = forwardDelete(at(jmp(sym('x'), sym('abc')), rowc([], 1)));
    expect(j(envelopeOf(gl).root)).toBe(j(jmp(sym('x'), sym('bc'))));
    expect(gl.caret).toEqual(rowc([], 1));
    legal(gl);
  });

  it('OA-del-glyph: a glyph cell right-adjacent to the caret dies whole — `| + 1/2` → `|1/2` (the frac cell splices left)', () => {
    // `|+1/2` caret at the row start facing the dangling `+`: the glyph goes,
    // the fraction's cell splices into the freed spot (v2: inside the expr,
    // caret at the freed seam)
    const stall = forwardDelete(at(expr(glyph('+'), frac(num(1), num(2))), rowc([], 0)));
    expect(j(envelopeOf(stall).root)).toBe(j(expr(frac(num(1), num(2)))));
    expect(stall.caret).toEqual(rowc([], 0));
    legal(stall);
    expect(decideDelete(envOf(expr(glyph('+'), frac(num(1), num(2)))), rowc([], 0)).kind).toBe('glyph');
  });

  it('the node caret on a leaf is its right edge: the FORWARD gap follows — the right-adjacent token loses its first char', () => {
    // v2: the seam's right-adjacent cell takes the D1 mirror (the v1 illegal-pair
    // gap merge is dead — seams render from the gate, never merge)
    const state = forwardDelete(at(jmp(sym('a'), sym('bc')), node([0])));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('a'), sym('c'))));
    expect(state.caret).toEqual(node([0]));
    legal(state);
  });

  it('a dangling close-paren glyph cell dies whole (the v1 movable fence token is gone; the `)` cell is a plain glyph)', () => {
    const state = forwardDelete(at(expr(sym('b'), glyph(')')), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('b'))));
    expect(j(envelopeOf(state).root)).not.toContain('glyph');
    legal(state);
  });
});

describe('Forward Ctrl+Delete (the D3 mirror)', () => {
  it('everything RIGHT within the token goes (text[0..index) survives, the caret keeps its offset)', () => {
    const state = forwardDelete(at(sym('abcd'), tokc([], 2)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe(j(sym('ab')));
    expect(state.caret).toEqual(tokc([], 2));
    legal(state);
  });

  it('the whole right-adjacent token at a seam — the freed position is the seam itself (expr cells are never null)', () => {
    const state = forwardDelete(at(expr(sym('x'), glyph('+'), sym('abc')), rowc([], 2)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('a single-character Ctrl+Del beyond the token end reaches the next right-adjacent token whole', () => {
    const state = forwardDelete(at(sym('ab'), tokc([], 2)), { ctrl: true });
    // the root token has nothing right — a named no-op at the document edge (N3 mirror)
    expect(j(envelopeOf(state).root)).toBe(j(sym('ab')));
    legal(state);
  });
});

describe('Forward Delete — the NAMED silent no-op defaults (unruled mirrors, the D4 rejection pattern)', () => {
  it('Del at a □ slot inside a structure: [named no-op — unruled forward]', () => {
    const seed = frac(sym('a'), null);
    const d = decideDelete(envOf(seed), { kind: 'slot', path: [], slot: 'den' as never });
    expect(d.kind).toBe('noop');
  });

  it('OA-del-highlight (rec-mwe0xrj1-0, 2026-11-13): Del at the seam facing a fenceless structure arms the D5 highlight (was the named no-op); the confirming Del deletes it WITH content — the freed spot is the seam (v2: no pending null)', () => {
    const seed = expr(sym('x'), glyph('+'), frac(num(1), num(2)));
    const arm = decideDelete(envOf(seed), rowc([], 2));
    expect(arm.kind).toBe('highlight');
    expect(arm.target).toEqual([2]);
    expect(arm.ops).toEqual([]); // U2: the highlight never logs
    const confirm = decideDelete(envOf(seed), rowc([], 2), { highlighted: [2] });
    expect(confirm.kind).toBe('delete-structure');
    let state = at(seed, rowc([], 2));
    state = applyOps(state, confirm.ops);
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+')))); // the structure dies, the glyph stays dangling
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
    // the left flank station arms the same highlight; an unrelated armed target does not confirm
    expect(decideDelete(envOf(seed), { kind: 'node', path: [2], side: 'left' }).kind).toBe('highlight');
    expect(decideDelete(envOf(seed), rowc([], 2), { highlighted: [1] }).kind).toBe('highlight');
    // through the state wrapper: arm is a no-op state, confirm applies one unit
    const armed = forwardDelete(at(seed, rowc([], 2)));
    expect(j(envelopeOf(armed).root)).toBe(j(seed));
    expect(armed.log.length).toBe(0);
    const confirmed = forwardDelete(at(seed, rowc([], 2)), { highlighted: [2] });
    expect(j(envelopeOf(confirmed).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(confirmed.log.length).toBe(1);
    legal(confirmed);
  });

  it('OA-del-highlight fires for every fenceless kind at the facing seam and the left flank (frac/pow/root/sub)', () => {
    const mid = (structure: NodeJson) => expr(sym('x'), glyph('+'), structure);
    const kinds: [NodeJson, string][] = [
      [frac(num(1), num(2)), 'frac'],
      [{ type: 'pow', base: sym('a'), exp: num(2) }, 'pow'],
      [{ type: 'root', radicand: sym('a') }, 'root'],
      [sub('b', 'm'), 'sub'],
    ];
    for (const [structure, name] of kinds) {
      const env = envOf(mid(structure));
      expect(decideDelete(env, rowc([], 2)).kind, name).toBe('highlight');
      expect(decideDelete(env, rowc([], 2), { highlighted: [2] }).kind, name).toBe('delete-structure');
      // the left flank is a node-`side` station (containers only)
      expect(decideDelete(env, { kind: 'node', path: [2], side: 'left' }).kind, name).toBe('highlight');
    }
    // fenced containers keep the named no-op; a paren span's seam faces its `(` glyph cell (the glyph rule)
    expect(decideDelete(envOf(mid(fn('sin', [sym('a')]))), rowc([], 2)).kind).toBe('noop');
    expect(
      decideDelete(envOf(expr(sym('x'), glyph('+'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))), rowc([], 2)).kind,
    ).toBe('glyph');
  });

  it('Del at the seam facing a fenced container: named no-op (unchanged — the container is atomic from the front)', () => {
    expect(decideDelete(envOf(expr(sym('x'), glyph('+'), fn('sin', [sym('a')]))), rowc([], 2)).kind).toBe('noop');
  });

  it('OA-del-glyph: a glyph cell right-adjacent to the seam dies whole; the row end stays a no-op', () => {
    // `|+1/2` caret at the row start facing the dangling `+` → the glyph goes
    expect(decideDelete(envOf(expr(glyph('+'), frac(num(1), num(2)))), rowc([], 0)).kind).toBe('glyph');
    // `+|` all-glyph single-cell row, caret at the start → the row dies → empty formula
    expect(decideDelete(envOf(expr(glyph('+'))), rowc([], 0)).kind).toBe('glyph');
    // the row end has nothing right of the caret → no-op
    expect(decideDelete(envOf(expr(sym('x'), glyph('+'), sym('y'))), rowc([], 3)).kind).toBe('noop');
    expect(decideDelete(envOf(expr(sym('x'), glyph('+'))), rowc([], 2)).kind).toBe('noop');
  });

  it('Del on the empty formula: the D4 no-op (S-078 covers both keys)', () => {
    let state = at(null, { kind: 'empty' });
    const after = forwardDelete(state);
    expect(after).toBe(state);
  });

  it('the fn arguments mirror the gap rule for TEXT tokens; comma-crossing matches the collapsed station', () => {
    const state = forwardDelete(at(fn('sin', [sym('ab'), sym('c')]), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [sym('ab'), null]))); // c had one char — the freed arg is the □
    legal(state);
  });
});

// ——— promotion into a bare position (the v1 OA-promote-border, re-expressed on
// flat expr cells: a glyph removal promotes the surviving cell inline; the
// caret rests at the freed seam) ———

describe('promotion by a glyph removal — the surviving cell splices inline at the freed seam (v2 flat-row reading of OA-promote-border)', () => {
  it('Del at the token’s offset 0: the token dies, the glyph ahead of the caret goes next — a + 1/2, caret at a| — Delete ×2', () => {
    let state = forwardDelete(at(expr(sym('a'), glyph('+'), frac(num(1), num(2))), tokc([0], 0)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('+'), frac(num(1), num(2)))));
    expect(state.caret).toEqual(rowc([], 0));
    legal(state);
    state = forwardDelete(state); // the dangling + goes → the fraction's cell alone in the row
    expect(j(envelopeOf(state).root)).toBe(j(expr(frac(num(1), num(2)))));
    expect(state.caret).toEqual(rowc([], 0));
    legal(state);
    expect(state.log.length).toBe(2); // one undo unit per Del
  });

  it('the BS mirror: 1/2 + x, caret past the row end, Backspace ×2 — the token dies, then the dangling glyph goes, the fraction cell remains', () => {
    let state = at(expr(frac(num(1), num(2)), glyph('+'), sym('x')), rowc([], 3));
    state = backspace(state); // x dies → [frac, +], caret at the freed seam
    expect(j(envelopeOf(state).root)).toBe(j(expr(frac(num(1), num(2)), glyph('+'))));
    expect(state.caret).toEqual(rowc([], 2));
    state = backspace(state); // the dangling + goes → the fraction's cell alone
    expect(j(envelopeOf(state).root)).toBe(j(expr(frac(num(1), num(2)))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('promotion into a SLOT: the glyph cell inside the slot’s expr row dies, the sibling cell stays in the slot', () => {
    const state = forwardDelete(at(frac(expr(glyph('+'), frac(num(3), num(4))), num(2)), rowc(['num'], 0)));
    expect(j(envelopeOf(state).root)).toBe(j(frac(expr(frac(num(3), num(4))), num(2))));
    expect(state.caret).toEqual(rowc(['num'], 0));
    legal(state);
  });

  it('a promoted TOKEN (single cell left in the row) keeps the seam landing', () => {
    const state = forwardDelete(at(expr(glyph('+'), sym('x')), rowc([], 0)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'))));
    expect(state.caret).toEqual(rowc([], 0));
    legal(state);
  });
});

// ——— 2026-12-14 testlog W51 flag seq 378 (chunk C): Del at a token’s right
// edge whose own row ends there ascends to the ANCESTOR row — the glyph cell
// ahead goes (the forward mirror of BS’s left-consume) ———

describe('2026-12-14 testlog W51 flag seq 378 — forward Delete ascends past the caret’s own row end to the ancestor row’s glyph cell', () => {
  const sqrt = (): NodeJson => ({
    type: 'root',
    radicand: expr(
      { type: 'pow', base: sym('b'), exp: num(2) },
      glyph('+'),
      glyph('-'),
      num(4),
      glyph('*'),
      sym('a'),
      glyph('*'),
      sym('c'),
    ),
  });
  const seed = (): NodeJson =>
    frac(
      expr(glyph('('), glyph('-'), sym('b'), glyph('+'), sqrt(), glyph(')')),
      expr(num(2), glyph('*'), sym('a')),
    );

  it('recording seq 374→378: `(−b|+√…)` caret after b — Del removes the `+` glyph cell: the cells around it bond by adjacency, the caret keeps its in-token offset', () => {
    const c = tokc(['num', 2], 1);
    expect(decideDelete(envOf(seed()), c).kind).toBe('glyph');
    const s = forwardDelete(at(seed(), c));
    expect(j(envelopeOf(s).root)).toBe(
      j(frac(expr(glyph('('), glyph('-'), sym('b'), sqrt(), glyph(')')), expr(num(2), glyph('*'), sym('a')))),
    );
    expect(s.caret).toEqual(tokc(['num', 2], 1));
    legal(s);
  });

  it('the ascent crosses nested rows: x + (−b)·c — caret after b, Del kills the `*` glyph cell ahead', () => {
    const seed2 = expr(sym('x'), glyph('+'), glyph('-'), sym('b'), glyph('*'), sym('c'));
    const c = tokc([3], 1);
    const s = forwardDelete(at(seed2, c));
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'), glyph('-'), sym('b'), sym('c'))));
    expect(s.caret).toEqual(tokc([3], 1)); // the caret stays at its token offset
    legal(s);
  });

  it('guards: an fn mid-arguments keeps the named no-op (the comma is not a gap); a dangling glyph ahead in the same row dies whole; a `)` glyph cell ahead dies whole', () => {
    // sin(a+b, c): caret after b — the comma-crossing mirror does NOT fire through the ascent
    const fnSeed = fn('sin', [expr(sym('a'), glyph('+'), sym('b')), expr(sym('c'))]);
    expect(decideDelete(envOf(fnSeed), tokc([0, 2], 1)).kind).toBe('noop');
    // (−b + ) closed: a dangling glyph ahead in the same row — v2: it dies whole (chunk 3)
    const pendSeed = frac(expr(glyph('('), glyph('-'), sym('b'), glyph('+'), glyph(')')), expr(num(2), glyph('*'), sym('a')));
    expect(decideDelete(envOf(pendSeed), tokc(['num', 2], 1)).kind).toBe('glyph');
    const pendState = forwardDelete(at(pendSeed, tokc(['num', 2], 1)));
    expect(j(envelopeOf(pendState).root)).toBe(
      j(frac(expr(glyph('('), glyph('-'), sym('b'), glyph(')')), expr(num(2), glyph('*'), sym('a')))),
    );
    legal(pendState);
    // (−b) closed, caret after b: the ascent reaches the `)` glyph cell → it dies whole
    const endSeed = frac(expr(glyph('('), glyph('-'), sym('b'), glyph(')')), expr(num(2), glyph('*'), sym('a')));
    const c = tokc(['num', 2], 1);
    expect(decideDelete(envOf(endSeed), c).kind).toBe('glyph');
    const s = forwardDelete(at(endSeed, c));
    expect(j(envelopeOf(s).root)).toBe(
      j(frac(expr(glyph('('), glyph('-'), sym('b')), expr(num(2), glyph('*'), sym('a')))),
    );
    legal(s);
  });
});
