// Backspace under the ruled contract, D1–D9 (rework session 3), re-pinned for
// the v2 expr-node AST (2026-12-15 cutover): flat rows are ONE `expr` node
// whose cells include the operator/paren glyph cells, so the v1 op-row
// manufacturing (implicit-pair bonding, pending nulls, fence tokens, gap
// merges) never fires — a glyph cell splices out whole, a token cell splices
// out whole when emptied, and the LAST cell kills the expr node itself.
// Structure nodes (frac/pow/root/sub/fn/assign/unit) keep their slots and
// their D5/D6/D7 rules; fn args hold exprs or pending nulls. Pins are
// byte-exact on tree + caret; one Backspace key = at most one op = one log
// entry (U2), and every intermediate state is fromJSON-legal with a resolving
// caret.

import { describe, expect, it } from 'vitest';

import { fromJSON } from '../src/ast/serialize.js';
import type { ExprGlyph, NodeJson } from '../src/ast/json.js';

import {
  applyOp,
  applyOps,
  backspace,
  caretResolves,
  decideBackspace,
  decideDelete,
  envelopeOf,
  EngineError,
  initSession,
  redo,
  undo,
  type Caret,
  type EditingState,
} from '../src/engine/index.js';

const num = (value: number, dot?: true) => ({ type: 'num', value, ...(dot ? { dot: true } : {}) });
const sym = (name: string) => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const sub = (base: string, subscript: string) => ({ type: 'sub', base, sub: subscript });
const unitNode = (value: unknown, u: string) => ({ type: 'unit', value, unit: u });
const fn = (name: string, args: (unknown | null)[], close = true) =>
  ({ type: 'fn', name, args, ...(close ? {} : { close: false }) });
const frac = (n: unknown, d: unknown) => ({ type: 'frac', num: n, den: d });
const powNode = (b: unknown, e: unknown) => ({ type: 'pow', base: b, exp: e });
const mrootNode = (radicand: unknown, index: unknown) => ({ type: 'root', radicand, index, mroot: true });
// v2: op("add", a, b) is expr(a, glyph("+"), b); juxtaposition is expr(a, b)
const add = (...cells: NodeJson[]) => expr(...cells.flatMap((c, i) => (i === 0 ? [c] : [glyph('+'), c])));
const jmp = (...cells: NodeJson[]) => expr(...cells);

const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });
const slot = (path: readonly (number | string)[], s: string): Caret => ({ kind: 'slot', path, slot: s as never });
const rowc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: readonly (number | string)[], index: number, label?: 'base' | 'sub'): Caret =>
  label === undefined ? { kind: 'token', path, index } : { kind: 'token', path, index, label };

const j = (x: unknown): string => JSON.stringify(x);

/** Oracle pattern: the envelope re-parses through fromJSON; the caret resolves. */
function legal(state: EditingState): void {
  const env = envelopeOf(state);
  fromJSON(env);
  expect(caretResolves(state.root, state.caret)).toBe(true);
}

const wrap = (x: unknown): unknown =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === 2 ? x : { v: 2, root: x };
/** A session at a given caret without logging. */
const at = (seed: unknown, caret: Caret): EditingState => ({ ...initSession(wrap(seed)), caret });
const envOf = (seed: unknown) => envelopeOf(initSession(wrap(seed)));

// ——— D1 (S-063, S-065 A, S-069): char-wise in tokens ———

describe('D1 — char-wise in tokens (S-063/S-065 A/S-069; the pre-rework number ruling now applies to ALL text-like tokens)', () => {
  it('in-token digit peel: the digit before the offset goes, the resulting offset stands', () => {
    let state = backspace(at(num(123), tokc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(num(13)));
    expect(state.caret).toEqual(tokc([], 1)); // `1|3` — D1: the caret at the resulting offset
    legal(state);
    state = backspace(at(num(123), tokc([], 3)));
    expect(j(envelopeOf(state).root)).toBe(j(num(12)));
    expect(state.caret).toEqual(tokc([], 2)); // clamped to the shortened text
    legal(state);
  });

  it("symbols delete LETTER-wise (S-065 A: never delete the whole variable on backspace)", () => {
    let state = backspace(at(sym('abc'), tokc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(sym('ac')));
    expect(state.caret).toEqual(tokc([], 1));
    legal(state);
    state = backspace(at(sym('abc'), node([]))); // the node caret on a leaf = the right edge
    expect(j(envelopeOf(state).root)).toBe(j(sym('ab')));
    expect(state.caret).toEqual(node([]));
    legal(state);
  });

  it('unit labels are granular (S-104): 50mm| + BS → 50m| — a still-known run stays attached', () => {
    const state = backspace(at(unitNode(num(50), 'mm'), tokc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(unitNode(num(50), 'm')));
    expect(state.caret).toEqual(tokc([], 1));
    legal(state);
  });

  it('a shortened label that is no longer a unit reverts to the flat [num, sym] expr cells (the 2b-2 re-validation fires on deletion)', () => {
    const state = backspace(at(unitNode(num(50), 'Pa'), tokc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(num(50), sym('P'))));
    expect(state.caret).toEqual(tokc([1], 1)); // the caret inside the reverted run
    legal(state);
  });

  it('an emptied label kills the unit shape — the value promotes bare (the owner\'s B-08 live reading; D1 + the 2b-2 reversion with an empty run)', () => {
    // `50m|` + BS: the label run empties → the num survives alone, the
    // caret at the splice side facing the dead label — deletion then
    // continues into the value digits
    let state = backspace(at(unitNode(num(50), 'm'), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(num(50)));
    expect(state.caret).toEqual(tokc([], 2));
    legal(state);
    // the full B-08 chain: `50mm` + BS ×3 → `m` → (the revert) `50` → `5`
    state = backspace(backspace(backspace(at(unitNode(num(50), 'mm'), tokc([], 2)))));
    expect(j(envelopeOf(state).root)).toBe(j(num(5)));
    expect(state.caret).toEqual(tokc([], 1));
    legal(state);
  });

  it('sub labels delete char-wise (T9); a shape-breaking base shrink is a silent no-op', () => {
    const state = backspace(at(sub('x', 'abc'), tokc([], 3, 'sub')));
    expect(j(envelopeOf(state).root)).toBe(j(sub('x', 'ab')));
    expect(state.caret).toEqual(tokc([], 2, 'sub'));
    legal(state);
    let state2 = backspace(at(sub('abx', 'max'), tokc([], 1, 'base')));
    expect(j(envelopeOf(state2).root)).toBe(j(sub('bx', 'max')));
    legal(state2);
    state2 = backspace(at(sub('ab', 'x'), tokc([], 2, 'base')));
    expect(j(envelopeOf(state2).root)).toBe(j(sub('a', 'x')));
    legal(state2);
  });

  it('an emptied token splices its whole cell out of the expr row (v2: no pending null — the glyph cell survives dangling)', () => {
    // `x+y|` BS: y's only letter goes → the y cell splices out → `x+`, caret at the freed seam
    const state = backspace(at(add(sym('x'), sym('y')), rowc([], 3)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(state.caret).toEqual(rowc([], 2)); // the caret sits at the freed seam
    expect(state.log.length).toBe(1);
    legal(state);
  });

  it('at a fixed slot the □, at the root the empty formula; a middle cell of a longer row splices out (the a++c shape)', () => {
    let state = backspace(at(frac(num(5), num(3)), node(['num'])));
    expect(j(envelopeOf(state).root)).toBe(j(frac(null, num(3))));
    expect(state.caret).toEqual(slot([], 'num'));
    legal(state);
    state = backspace(at(num(5), node([])));
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    legal(state);
    state = backspace(at(add(sym('a'), sym('b'), sym('c')), node([2])));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), glyph('+'), sym('c'))));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('dot interplay (T4/OA-dot-eval): BS deleting the trailing dot clears the field; the 0. auto-prefix loses it equally; deleting the 0 kills the in-progress number', () => {
    let state = backspace(at(num(5, true), tokc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(num(5)));
    expect(state.caret).toEqual(tokc([], 1));
    legal(state);
    state = backspace(at(num(0, true), tokc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(num(0)));
    legal(state);
    // '.' alone is unrepresentable — the node dies (the pinned judgment)
    state = backspace(at(num(0, true), tokc([], 1)));
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    legal(state);
  });
});

// ——— D2 (S-064, S-066 A, S-077): row seams ———

describe('D2 — backspace at expr row seams (S-064/S-066 A/S-077; the glyph cell is the deletable object)', () => {
  it('the shared station consumes the left-adjacent token: its LAST character (S-064)', () => {
    // `a+bc|` at the end seam: c goes, the seam survives the replace
    const state = backspace(at(add(sym('a'), sym('bc')), rowc([], 3)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'))));
    expect(state.caret).toEqual(rowc([], 3));
    legal(state);
  });

  it('the BINDING glyph at the station splices out — the operands juxtapose as plain cell adjacency (S-077 + the owner\'s B-15 live ruling; v2: no implicit pair, the illegal seam renders from the gate)', () => {
    // `ab+|c` → `ab c`: the glyph cell dies (never the right cell), the caret at the freed seam
    let state = backspace(at(add(sym('ab'), sym('c')), rowc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('ab'), sym('c'))));
    expect(state.caret).toEqual(rowc([], 1));
    expect(state.log.length).toBe(1);
    legal(state);
    // `x + |1/2`: NO highlight from the before-side — the plus cell dies and the
    // operands juxtapose (`x 1/2`); the caret lands at the freed seam —
    // in front of the fraction, never into the numerator
    state = backspace(at(add(sym('x'), frac(num(1), num(2))), rowc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('x'), frac(num(1), num(2)))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
    // the seam before a function deletes the `+` cell too — never the fn (S-077)
    state = backspace(at(add(sym('x'), fn('sin', [sym('a')])), rowc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('x'), fn('sin', [sym('a')]))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
    // a longer row keeps its cells: a+b+|c → a + b c (plain adjacency)
    state = backspace(at(add(sym('a'), sym('b'), sym('c')), rowc([], 4)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'), sym('c'))));
    expect(state.caret).toEqual(rowc([], 3));
    legal(state);
    // the Ctrl variant keeps the glyph-cell splice (a one-character glyph has no run)
    state = backspace(at(add(sym('x'), frac(num(1), num(2))), rowc([], 2)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('x'), frac(num(1), num(2)))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('S-066 A byte pin re-expressed: −x+| → −x| — the dangling trailing glyph cell splices, one op', () => {
    const state = backspace(at(expr(glyph('-'), sym('x'), glyph('+')), rowc([], 3)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('-'), sym('x'))));
    expect(state.caret).toEqual(rowc([], 2));
    expect(state.log.length).toBe(1);
    legal(state);
    const undone = undo(state);
    expect(j(envelopeOf(undone).root)).toBe(j(expr(glyph('-'), sym('x'), glyph('+'))));
    expect(undone.caret).toEqual(rowc([], 3));
    legal(undone);
  });

  it('the dangling-glyph family in an expr: the trailing glyph cell splices (the one-cell remainder stays wrapped); the doubled interior glyph splices from either seat', () => {
    let state = backspace(at(expr(sym('x'), glyph('+')), rowc([], 2))); // `x+|` — the trailing glyph cell
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'))));
    expect(state.caret).toEqual(rowc([], 1)); // the freed seam
    legal(state);
    // the doubled interior: 2−−|3 → 2−|3 (the second − cell splices)
    state = backspace(at(expr(num(2), glyph('-'), glyph('-'), num(3)), rowc([], 3)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(num(2), glyph('-'), num(3))));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
    // and at the seam between the −s: the first − cell splices
    state = backspace(at(expr(num(2), glyph('-'), glyph('-'), num(3)), rowc([], 2)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(num(2), glyph('-'), num(3))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('a token caret at offset 0 IS the shared seam before its cell (D2 through the left edge — the glyph cell splices)', () => {
    const state = backspace(at(add(sym('ab'), sym('c')), tokc([2], 0)));
    expect(j(envelopeOf(state).root)).toBe(j(jmp(sym('ab'), sym('c'))));
    expect(state.caret).toEqual(rowc([], 1));
    legal(state);
  });

  it('BS at the seam before a function is the ordinary seam rule (S-077): the leading + cell deletes, never the fn', () => {
    const state = backspace(at(expr(glyph('+'), fn('sin', [sym('a')])), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(fn('sin', [sym('a')]))));
    expect(state.caret).toEqual(rowc([], 0));
    legal(state);
  });
});

// ——— D3 (S-067, S-068, S-071): Ctrl+BS split semantics ———

describe('D3 — Ctrl+Backspace (S-067/S-068/S-071)', () => {
  it('in-token: everything left of the caret goes (text[i..) survives, caret offset 0)', () => {
    let state = backspace(at(sym('abcd'), tokc([], 2)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe(j(sym('cd')));
    expect(state.caret).toEqual(tokc([], 0));
    legal(state);
    state = backspace(at(num(125), tokc([], 2)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe(j(num(5)));
    expect(state.caret).toEqual(tokc([], 0));
    legal(state);
  });

  it('the whole token only at offset = length — the token right edge / the node caret on a leaf', () => {
    let state = backspace(at(num(123), tokc([], 3)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    legal(state);
    state = backspace(at(num(123), node([])), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe('null');
    legal(state);
    // an unrepresentable in-progress remainder (the lone '.') dies whole
    state = backspace(at(num(5, true), tokc([], 1)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe('null');
    legal(state);
  });

  it('at seams the left-adjacent TEXT cell dies whole — its cell splices out of the expr (the word delete; no pending null)', () => {
    const state = backspace(at(add(sym('x'), sym('abc')), rowc([], 3)), { ctrl: true });
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('Ctrl+BS at the AFTER-station keeps the D5 two-step (the highlight decision; a structure\'s instant ctrl-delete is unruled)', () => {
    const d = decideBackspace(envOf(add(sym('x'), frac(num(1), num(2)))), rowc([], 3), { ctrl: true });
    expect(d.kind).toBe('highlight');
    expect(d.ops.length).toBe(0);
    expect(d.target).toEqual([2]);
  });
});

// ——— D4 (S-078): silent no-ops ———

describe('D4 — silent no-ops (S-078 and the region-start family)', () => {
  it('BS on the empty formula: nothing applied, nothing logged (S-078)', () => {
    let state = at(null, { kind: 'empty' });
    const after = backspace(state);
    expect(after).toBe(state);
    expect(state.log.length).toBe(0);
  });

  it("region starts and invisible gaps: an expr row seam 0, the leading glyph's seam, a root token left edge, a slot content start, cross-label sub stations", () => {
    const cases: [unknown, Caret][] = [
      [add(sym('a'), sym('b')), rowc([], 0)],
      [expr(glyph('+'), sym('a')), rowc([], 0)], // the caret stands before the leading glyph cell
      [sym('abc'), tokc([], 0)],
      [frac(sym('a'), num(2)), tokc(['num'], 0)],
      [sub('a', 'x'), tokc([], 0, 'sub')], // the script's start with content: cross-label (unruled → no-op)
    ];
    for (const [seed, caret] of cases) {
      const before = at(seed, caret);
      const after = backspace(before);
      expect(after).toBe(before);
      expect(j(envelopeOf(after))).toBe(j(envelopeOf(before)));
    }
  });

  it('decideBackspace throws caret-invalid on an unresolvable caret', () => {
    expect(() => decideBackspace(envOf(num(1)), tokc([], 9))).toThrowError(EngineError);
    expect(() => decideBackspace(envOf(num(1)), tokc([], 9))).toThrowError(/caret-invalid|does not resolve/);
  });
});

// ——— D5 (S-044 note, S-072, S-109): highlight-then-delete ———

describe('D5 — highlight-then-delete, fenceless 2D only, outside stations only (S-072/S-109)', () => {
  const F = add(sym('x'), frac(num(1), num(2)));
  const P = add(sym('x'), powNode(sym('a'), num(2)));

  it('BS at the station AFTER the structure returns the highlight decision: no op, NOTHING LOGGED (U2)', () => {
    const d = decideBackspace(envOf(F), rowc([], 3));
    expect(d.kind).toBe('highlight');
    expect(d.target).toEqual([2]);
    expect(d.ops.length).toBe(0);
    expect(d.caret).toEqual(rowc([], 3));
    const before = at(F, rowc([], 3));
    const state = backspace(before);
    expect(state).toBe(before); // nothing applied, nothing logged — the same state object
    expect(state.log.length).toBe(0);
  });

  it('BS at the seam BEFORE the structure is NO highlight — the ordinary glyph rule (the owner\'s B-15 live ruling); the node caret on a complete structure reads as the after-station', () => {
    const d = decideBackspace(envOf(add(sym('x'), frac(num(1), num(2)))), rowc([], 2));
    expect(d.kind).toBe('glyph');
    expect(d.ops.length).toBe(1);
    const d0 = decideBackspace(envOf(expr(frac(num(1), num(2)), glyph('+'), sym('x'))), rowc([], 0));
    expect(d0.kind).toBe('noop'); // nothing stands left — D4's region start
    // the node caret on a complete root structure reads as the after-station
    const d2 = decideBackspace(envOf(frac(num(1), num(2))), node([]));
    expect(d2.kind).toBe('highlight');
    expect(d2.target).toEqual([]);
  });

  it('S-044 anchor: a^2| highlights the WHOLE power — never the exponent alone', () => {
    const d = decideBackspace(envOf(P), rowc([], 3));
    expect(d.kind).toBe('highlight');
    expect(d.target).toEqual([2]);
  });

  it('the confirm deletes the structure WITH its content, caret at the freed seam; undo restores the whole structure (U2)', () => {
    const d = decideBackspace(envOf(F), rowc([], 3), { highlighted: [2] });
    expect(d.kind).toBe('delete-structure');
    expect(d.ops.length).toBe(1);
    const state = backspace(at(F, rowc([], 3)), { highlighted: [2] });
    // B-14 re-expressed: only the frac cell dies — the + glyph cell keeps dangling (`x +`)
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(state.caret).toEqual(rowc([], 2)); // the freed cell's seam
    expect(state.log.length).toBe(1);
    legal(state);
    const undone = undo(state);
    expect(j(envelopeOf(undone).root)).toBe(j(F));
    expect(undone.caret).toEqual(rowc([], 3));
    legal(undone);
    const redone = redo(undone);
    expect(j(envelopeOf(redone).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(redone.caret).toEqual(rowc([], 2));
  });

  it('an armed target at a different station does not confirm — the fresh decision takes over', () => {
    const d = decideBackspace(envOf(P), rowc([], 3), { highlighted: [7] });
    expect(d.kind).toBe('highlight');
    expect(d.target).toEqual([2]);
  });

  it('fenced containers do NOT highlight — the D7 close-fence chain takes them; a trailing paren glyph cell takes the glyph rule (S-075/S-076 v2 shapes)', () => {
    expect(decideBackspace(envOf(add(sym('x'), fn('sin', [sym('a')]))), rowc([], 3)).kind).toBe('close-fence');
    // a parenthesized span is paren glyph cells in the one expr: the trailing `)`
    // cell at the row end reads as the glyph death, not a highlight
    expect(decideBackspace(envOf(expr(sym('x'), glyph('+'), glyph('('), sym('a'), glyph(')'))), rowc([], 5)).kind).toBe('glyph');
  });

  it('the highlight never fires from INSIDE a slot (S-109): in-slot BS is char-wise, at the □ it is D6', () => {
    const inner = decideBackspace(envOf(frac(expr(sym('a'), glyph('+'), sym('bc')), num(2))), rowc(['num'], 3));
    expect(inner.kind).toBe('char'); // c goes — char-wise inside the slot, never the highlight
    const atVoid = decideBackspace(envOf(frac(null, num(2))), slot([], 'num'));
    expect(atVoid.kind).toBe('unwrap');
  });
});

// ——— D6 (S-073, S-074, S-100–S-102, S-109): the □-unwrap and PROMOTE ———

describe('D6 — BS at a □ unwraps and promotes (S-073/S-074/S-100–S-102/S-109)', () => {
  it('the ruled byte pin x + frac(□,2) → BS → x + |2 (one op; undo restores tree AND caret byte-exactly)', () => {
    const state = backspace(at(add(sym('x'), frac(null, num(2))), slot([2], 'num')));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), num(2))));
    expect(state.caret).toEqual(rowc([], 2)); // `x + |2` — the splice point
    expect(state.log.length).toBe(1);
    legal(state);
    const undone = undo(state);
    expect(j(envelopeOf(undone).root)).toBe(j(add(sym('x'), frac(null, num(2)))));
    expect(undone.caret).toEqual(slot([2], 'num'));
    legal(undone);
    const redone = redo(undone);
    expect(j(envelopeOf(redone).root)).toBe(j(expr(sym('x'), glyph('+'), num(2))));
    expect(redone.caret).toEqual(rowc([], 2));
  });

  it('S-101 mirror: the denominator-□ promotes the NUMERATOR inline, caret at the promoted content', () => {
    const state = backspace(at(add(sym('x'), frac(num(2), null)), slot([2], 'den')));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), num(2))));
    expect(state.caret).toEqual(rowc([], 3)); // `x + 2|`
    legal(state);
  });

  it('S-074 byte pin: a^□ → BS → a|', () => {
    const state = backspace(at(powNode(sym('a'), null), slot([], 'exp')));
    expect(j(envelopeOf(state).root)).toBe(j(sym('a')));
    expect(state.caret).toEqual(tokc([], 1)); // `a|` — after the promoted base
    legal(state);
  });

  it("the base-□ mirror promotes the exponent (the uniform both-halves reading, caret at the deleted-slot side)", () => {
    const state = backspace(at(powNode(null, num(2)), slot([], 'base')));
    expect(j(envelopeOf(state).root)).toBe(j(num(2)));
    expect(state.caret).toEqual(tokc([], 0)); // `|2`
    legal(state);
  });

  it('S-101: the root — the index-□ promotes the RADICAND, caret in FRONT of it (x + ₙ√a → x + |a — the owner\'s B-18 ruling: the index is a LEFT slot)', () => {
    const state = backspace(at(add(sym('x'), mrootNode(sym('a'), null)), slot([2], 'index')));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), sym('a'))));
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('the owner\'s B-18 rulings — three positions inside/at a root: the radicand start strips the glyph; behind the content is char-wise→□→death; behind the whole root highlights', () => {
    // the FIRST position inside the root — in front of the radicand content:
    // the radical glyph deletes, the radicand promotes, caret stays in front
    const strip = backspace(
      at(add(sym('x'), { type: 'root', radicand: sym('a') } as NodeJson), tokc([2, 'radicand'], 0)),
    );
    expect(j(envelopeOf(strip).root)).toBe(j(expr(sym('x'), glyph('+'), sym('a'))));
    expect(strip.caret).toEqual(tokc([2], 0)); // `x + |a`
    expect(strip.log.length).toBe(1);
    legal(strip);
    // a row radicand strips through its seam 0 the same way; the mroot's
    // index label dies with the glyph (a modifier channel)
    const stripRow = backspace(
      at({ type: 'root', radicand: expr(sym('a'), glyph('+'), sym('b')), mroot: true } as NodeJson, rowc(['radicand'], 0)),
    );
    expect(j(envelopeOf(stripRow).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'))));
    expect(stripRow.caret).toEqual(rowc([], 0));
    legal(stripRow);
    // position 1 — directly behind the radicand content: char-wise to the □,
    // then the whole root dies (both slots empty)
    let p1 = at({ type: 'root', radicand: sym('a') } as NodeJson, node(['radicand']));
    p1 = backspace(p1);
    expect(j(envelopeOf(p1).root)).toBe(j({ type: 'root', radicand: null } as NodeJson));
    expect(p1.caret).toEqual(slot([], 'radicand'));
    legal(p1);
    p1 = backspace(p1);
    expect(j(envelopeOf(p1).root)).toBe('null');
    expect(p1.caret).toEqual({ kind: 'empty' });
    legal(p1);
    // position 2 — directly behind the whole root: the D5 highlight
    const d = decideBackspace(envOf(add(sym('x'), { type: 'root', radicand: sym('a') } as NodeJson)), rowc([], 3));
    expect(d.kind).toBe('highlight');
    expect(d.target).toEqual([2]);
  });

  it('S-102: the subscript-□ dies with the base staying as a symbol; a baseless sub dies with nothing promoted; both-empty dies outright', () => {
    let state = backspace(at(add(sym('x'), sub('a', '')), tokc([2], 0, 'sub')));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), sym('a'))));
    expect(state.caret).toEqual(rowc([], 3)); // `x + a|`
    legal(state);
    state = backspace(at(sub('a', ''), tokc([], 0, 'sub')));
    expect(j(envelopeOf(state).root)).toBe(j(sym('a')));
    expect(state.caret).toEqual(tokc([], 1)); // `a|`
    legal(state);
    state = backspace(at(sub('', ''), tokc([], 0, 'base')));
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    legal(state);
    // a baseless sub with script content: no promotable content (the script is
    // a modifier channel) — the structure dies
    state = backspace(at(sub('', 'max'), tokc([], 0, 'base')));
    expect(j(envelopeOf(state).root)).toBe('null');
    legal(state);
  });

  it('S-109/S-100: the unwrap works at depth — frac(frac(□,b),2) → frac(b,2), the caret inside the promoted numerator', () => {
    const state = backspace(at(frac(frac(null, sym('b')), num(2)), slot(['num'], 'num')));
    expect(j(envelopeOf(state).root)).toBe(j(frac(sym('b'), num(2))));
    expect(state.caret).toEqual(tokc(['num'], 0)); // `|b` — the deleted slot faced the left
    legal(state);
  });

  it('both slots empty → the structure dies outright, nothing promoted (S-073)', () => {
    for (const c of [slot([], 'num'), slot([], 'den')]) {
      const state = backspace(at(frac(null, null), c));
      expect(j(envelopeOf(state).root)).toBe('null');
      expect(state.caret).toEqual({ kind: 'empty' });
      expect(state.log.length).toBe(1);
      legal(state);
    }
  });

  it("the owner's B-18 follow-up re-expressed: outright deaths at an EXPR CELL splice the cell — only the dying node goes, the + glyph cell keeps dangling (x + √□ → x + |)", () => {
    const deaths: { tree: unknown; caret: Caret }[] = [
      // the flagged state itself: the empty radicand in an expr cell
      { tree: add(sym('x'), { type: 'root', radicand: null } as NodeJson), caret: slot([2], 'radicand') },
      // the same death class: the both-empty frac, the baseless sub, the valueless unit
      { tree: add(sym('x'), frac(null, null)), caret: slot([2], 'num') },
      { tree: add(sym('x'), sub('', '')), caret: tokc([2], 0, 'base') },
      { tree: add(sym('x'), { type: 'unit', value: null, unit: 'm' } as NodeJson), caret: tokc([2], 1) },
    ];
    for (const { tree, caret } of deaths) {
      const state = backspace(at(tree, caret));
      expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'))), `death case ${j(caret)}`);
      expect(state.caret).toEqual(rowc([], 2));
      expect(state.log.length).toBe(1);
      legal(state);
      const undone = undo(state);
      expect(j(envelopeOf(undone).root)).toBe(j(tree));
      expect(undone.caret).toEqual(caret);
      legal(undone);
    }
  });

  it('the D5/D6 asymmetry is INTENDED (S-102: outside deletes with content, inside unwraps and keeps the sibling)', () => {
    const outside = backspace(at(add(sym('x'), frac(num(1), num(2))), rowc([], 3)), { highlighted: [2] });
    expect(j(envelopeOf(outside).root)).toBe(j(expr(sym('x'), glyph('+'))));
    const inside = backspace(at(add(sym('x'), frac(num(1), null)), slot([2], 'den')));
    expect(j(envelopeOf(inside).root)).toBe(j(expr(sym('x'), glyph('+'), num(1))));
    legal(inside);
  });
});

// ——— D7 (S-023 A, S-075, S-077): functions ———

describe('D7 — the function chain + the head delete (S-075/S-077, the S-023 A anchor)', () => {
  const SIN_AB = fn('sin', [expr(sym('a'), glyph('+'), sym('b'))]);

  it('the movable close paren deletes first (C4): close → false, the caret continues at the content right edge', () => {
    const state = backspace(at(SIN_AB, node([])));
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [expr(sym('a'), glyph('+'), sym('b'))], false)));
    // the content right edge is the in-token end of the arg expr's last cell: sin(a+b|
    expect(state.caret).toEqual(tokc([0, 2], 1));
    expect(state.log.length).toBe(1);
    legal(state);
  });

  it('the open-ended chain runs char-wise inward: the emptied operand cell splices (sin(a+ in one op)', () => {
    const state = backspace(at(add(sym('x'), fn('sin', [expr(sym('a'), glyph('+'), sym('b'))], false)), rowc([], 3)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), fn('sin', [expr(sym('a'), glyph('+'))], false))));
    expect(state.caret).toEqual(rowc([2, 0], 2)); // the freed seam inside the arg expr
    legal(state);
  });

  it('S-077 head-delete byte pin re-expressed: sin(a+b) → BS at the argument start → the single argument promotes bare (v2: no fence token survives)', () => {
    const state = backspace(at(SIN_AB, rowc([], 0)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'))));
    expect(state.caret).toEqual(tokc([0], 0)); // |a+b — the head's former position
    expect(state.log.length).toBe(1);
    legal(state);
    // at close:false only the content survives
    const bare = backspace(at(fn('sin', [sym('a')], false), rowc([], 0)));
    expect(j(envelopeOf(bare).root)).toBe(j(sym('a')));
    expect(bare.caret).toEqual(tokc([], 0));
    legal(bare);
    // multiple arguments cannot promote into one flat cell — silent no-op
    expect(decideBackspace(envOf(fn('sin', [sym('a'), sym('b')])), rowc([], 0)).kind).toBe('noop');
  });

  it('a head with an emptied argument meets both rules at one station — the □ reading wins (S-023 A: "the empty-arg chain is explicitly unchanged"); the head delete needs content to survive', () => {
    // the fresh sin(|□): the caret sits IN the empty argument
    let state = backspace(at(fn('sin', [null]), rowc([], 0)));
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    expect(state.log.length).toBe(1);
    legal(state);
    // the multi-arg convergence RE-RULED (the owner's B-23 live ruling): no
    // placeholder beyond the first argument — the emptied second argument
    // collapses WITH its comma, the caret at the removed cell's seam
    state = backspace(at(fn('sin', [sym('x'), null]), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [sym('x')])));
    expect(state.caret).toEqual(tokc([0], 1)); // sin(x| — collapses onto x's in-token end
    expect(state.log.length).toBe(1);
    legal(state);
    // and the freed spot inside a parent expr cell is the parent seam
    state = backspace(at(add(sym('x'), fn('sin', [null])), rowc([2], 0)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+')))); // the + glyph cell dangles (B-14)
    expect(state.caret).toEqual(rowc([], 2));
    legal(state);
  });

  it('an empty argument LEFT of the seam splices away with its comma (the B-23 collapse in fn rows)', () => {
    const state = backspace(at(fn('sin', [null, sym('y')]), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [sym('y')])));
    // the freed comma zone collapses onto the following argument's left entry
    expect(state.caret).toEqual(tokc([0], 0));
    legal(state);
  });

  it("the owner's B-23 chain, key by key: sin(x,y) → sin(x,|) → sin(x|) → sin(|□) → the fn dies — one log entry per key, byte-exact undo/redo", () => {
    let state = at(fn('sin', [sym('x'), sym('y')]), rowc([], 2));
    state = backspace(state); // y: its only letter — the freed cell is the seat
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [sym('x'), null])));
    expect(state.caret).toEqual(rowc([], 1)); // sin(x,| — no placeholder renders
    state = backspace(state); // the emptied second argument collapses WITH its comma
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [sym('x')])));
    expect(state.caret).toEqual(tokc([0], 1)); // sin(x|
    state = backspace(state); // x: its only letter
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [null])));
    expect(state.caret).toEqual(rowc([], 0)); // sin(|□)
    state = backspace(state); // the FIRST argument's □: the whole fn dies
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    expect(state.log.length).toBe(4);
    for (let i = 0; i < 4; i++) {
      state = undo(state);
      legal(state);
    }
    expect(j(envelopeOf(state).root)).toBe(j(fn('sin', [sym('x'), sym('y')])));
    expect(state.caret).toEqual(rowc([], 2));
    expect(state.log.length).toBe(0);
    for (let i = 0; i < 4; i++) state = redo(state);
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
  });

  it('a mid-row empty argument collapses with its comma from either of its seats (B-23)', () => {
    const inside = backspace(at(fn('sin', [sym('x'), null, sym('z')]), rowc([], 1)));
    expect(j(envelopeOf(inside).root)).toBe(j(fn('sin', [sym('x'), sym('z')])));
    expect(inside.caret).toEqual(tokc([1], 0)); // sin(x,|z
    legal(inside);
    const behind = backspace(at(fn('sin', [sym('x'), null, sym('z')]), rowc([], 2)));
    expect(j(envelopeOf(behind).root)).toBe(j(fn('sin', [sym('x'), sym('z')])));
    expect(behind.caret).toEqual(tokc([1], 0)); // sin(x,|z
    legal(behind);
  });

  it('BS from BEHIND an open-ended fn whose trailing argument emptied collapses it too (B-23 from the tail side)', () => {
    const state = backspace(at(add(sym('x'), fn('sin', [sym('a'), null], false)), node([2])));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('x'), glyph('+'), fn('sin', [sym('a')], false))));
    // the freed zone collapses onto the last remaining argument's right end
    expect(state.caret).toEqual(tokc([2, 0], 1)); // x + sin(a|
    expect(state.log.length).toBe(1);
    legal(state);
  });
});

// ——— D8/D9 v2 analog: paren glyph cells (the v2 "group") ———

describe('D8/D9 re-expressed — paren glyph cells of an expr (S-076/S-079 A/S-103 v2 shapes)', () => {
  const P_AB = expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'));

  it('the trailing `)` glyph cell deletes whole at the row end (the movable-close analog): no highlight, one op', () => {
    const state = backspace(at(P_AB, node([])));
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('('), sym('a'), glyph('+'), sym('b'))));
    expect(state.caret).toEqual(rowc([], 4));
    expect(state.log.length).toBe(1);
    legal(state);
  });

  it('the OPEN paren glyph cell deletes at the content start (S-076 bracket, v2): (|a+b) → a+b) — the content stays, the close dangles', () => {
    const state = backspace(at(P_AB, rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(sym('a'), glyph('+'), sym('b'), glyph(')'))));
    expect(state.caret).toEqual(rowc([], 0));
    expect(state.log.length).toBe(1);
    legal(state);
    // a single-token span: (|a) → a)
    const tok = backspace(at(expr(glyph('('), sym('a'), glyph(')')), rowc([], 1)));
    expect(j(envelopeOf(tok).root)).toBe(j(expr(sym('a'), glyph(')'))));
    legal(tok);
  });

  it("the whole-span death is cell-by-cell: (| empty span) — the `(` cell goes, then the lone `)` cell kills the expr (D9's one-stroke death re-expressed; empty expr renders nothing)", () => {
    let state = backspace(at(expr(glyph('('), glyph(')')), rowc([], 1)));
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph(')'))));
    expect(state.caret).toEqual(rowc([], 0));
    state = backspace({ ...state, caret: rowc([], 1) }); // walk to the row end (movement, unlogged)
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    expect(state.log.length).toBe(2);
    legal(state);
  });

  it('the whole chain pressed key by key: (a+b) at the root BS to empty — one log entry per key, byte-exact undo/redo', () => {
    let state = at(P_AB, node([]));
    state = backspace(state); // the ) cell
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('('), sym('a'), glyph('+'), sym('b'))));
    state = backspace(state); // b: its only letter — the cell splices (a+
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('('), sym('a'), glyph('+'))));
    state = backspace(state); // the dangling + cell splices; (a remains
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('('), sym('a'))));
    state = backspace(state); // a's letter: the □... the cell splices; the lone ( remains
    expect(j(envelopeOf(state).root)).toBe(j(expr(glyph('('))));
    state = backspace(state); // the lone ( cell: the expr dies (empty expr renders nothing)
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
    expect(state.log.length).toBe(5);
    for (let i = 0; i < 5; i++) {
      state = undo(state);
      legal(state);
    }
    expect(j(envelopeOf(state).root)).toBe(j(P_AB));
    expect(state.caret).toEqual(node([]));
    expect(state.log.length).toBe(0);
    for (let i = 0; i < 5; i++) state = redo(state);
    expect(j(envelopeOf(state).root)).toBe('null');
    expect(state.caret).toEqual({ kind: 'empty' });
  });
});

// ——— no-ruled-inner-chain containers ———

describe('container parity', () => {
  it('a valueless unit dies whole (no ruled inner chain)', () => {
    const state = backspace(at(unitNode(null, 'mm'), slot([], 'value')));
    expect(j(envelopeOf(state).root)).toBe('null');
    legal(state);
  });
});

// ——— U2: one key = one op = one log entry ———

describe('U2 — one key, one op, one log entry; fromJSON legality at every intermediate', () => {
  it('the compound outcomes apply exactly one op each: the D6 unwrap, the D7 head delete, the D8 open-paren cell, the span death', () => {
    const matrix: [unknown, Caret][] = [
      [add(sym('x'), frac(null, num(2))), slot([2], 'num')],
      [fn('sin', [expr(sym('a'), glyph('+'), sym('b'))]), rowc([], 0)],
      [expr(glyph('('), sym('a'), glyph(')')), rowc([], 1)],
      [expr(glyph('('), glyph(')')), rowc([], 1)],
      [expr(sym('x'), glyph('+')), rowc([], 2)],
    ];
    for (const [seed, caret] of matrix) {
      const before = at(seed, caret);
      const state = backspace(before);
      expect(state.log.length).toBe(1);
      const undone = undo(state);
      expect(j(envelopeOf(undone).root)).toBe(j(seed));
      expect(undone.caret).toEqual(caret);
      legal(undone);
      const redone = redo(undone);
      expect(j(envelopeOf(redone).root)).toBe(j(envelopeOf(state).root));
      expect(redone.caret).toEqual(state.caret);
      legal(redone);
    }
    // the D5 highlight never logs (the AFTER-station arms it)
    const d5 = backspace(at(add(sym('x'), frac(num(1), num(2))), rowc([], 3)));
    expect(d5.log.length).toBe(0);
  });
});

// ——— micro-fix cluster 2026-11-13 (log integral-testlog-cluster-2026-11-13T09-45-11-382Z) ———

describe('2026-11-13 micro-fix cluster — rec-mwesfxub-7 (the OA-promote-row-end half is v1 pending-cell machinery: deleted)', () => {
  it('OA-sub-label-empty (rec-mwesfxub-7): BS in a sub label is char-wise down to the EMPTY label (the □ state); the next BS at the empty script unwraps — the sub dies, the base stays (S-102)', () => {
    let s = backspace(at(expr(sub('x', '5')), tokc([0], 1, 'sub')));
    expect(j(envelopeOf(s).root)).toBe(j(expr(sub('x', ''))));
    expect(s.caret).toEqual(tokc([0], 0, 'sub')); // before the □
    legal(s);
    s = backspace(s); // BS at the empty script → S-102 unwrap
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'))));
    expect(s.caret).toEqual(rowc([], 1));
    legal(s);
    // the base label empties the same way; then the baseless sub dies outright
    let s2 = backspace(at(sub('a', 'x'), tokc([], 1, 'base')));
    expect(j(envelopeOf(s2).root)).toBe(j(sub('', 'x')));
    legal(s2);
    s2 = backspace(s2);
    expect(j(envelopeOf(s2).root)).toBe('null');
    expect(s2.caret).toEqual({ kind: 'empty' });
    legal(s2);
    // multi-char scripts still peel letter-wise (unchanged)
    const s3 = backspace(at(sub('x', 'abc'), tokc([], 3, 'sub')));
    expect(j(envelopeOf(s3).root)).toBe(j(sub('x', 'ab')));
    expect(s3.caret).toEqual(tokc([], 2, 'sub'));
    legal(s3);
  });
});

// ——— 2026-12-14 testlog W51 flag seq 256 ———

describe('2026-12-14 testlog W51 flag seq 256 — v2 re-expression (no pending nulls: the survivor cell promotes wrapped in the expr)', () => {
  it('recording B-15: x+1/2 → BS (the + glyph cell) → x·1/2 plain adjacency → BS on x → the frac cell survives wrapped, caret at its left seam', () => {
    let s = at(add(sym('x'), frac(num(1), num(2))), rowc([], 2));
    s = backspace(s); // the + glyph cell splices out
    expect(j(envelopeOf(s).root)).toBe(j(jmp(sym('x'), frac(num(1), num(2)))));
    expect(s.caret).toEqual(rowc([], 1)); // the freed seam
    legal(s);
    s = backspace({ ...s, caret: tokc([0], 1) }); // walk to x's end (movement, unlogged); BS: x dies
    expect(j(envelopeOf(s).root)).toBe(j(expr(frac(num(1), num(2))))); // the surviving cell stays expr-wrapped
    expect(s.caret).toEqual(rowc([], 0));
    legal(s);
  });

  it('the forward mirror: Del at the seam facing the frac cell (D5 forward arm) + confirm deletes the frac cell — the left survivor x stays', () => {
    let s = at(jmp(sym('x'), frac(num(1), num(2))), rowc([], 1));
    const arm = decideDelete(envelopeOf(s), s.caret);
    expect(arm.kind).toBe('highlight');
    expect(arm.target).toEqual([1]);
    const d = decideDelete(envelopeOf(s), s.caret, { highlighted: [1] });
    expect(d.kind).toBe('delete-structure');
    for (const o of d.ops) s = applyOp(s, o as never);
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'))));
    expect(s.caret).toEqual(rowc([], 1));
    legal(s);
  });
});
