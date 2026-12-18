// Deleting into a unit — the label run is granular, and every station around
// it lands a LEGAL tree.
//
// The recorded defect (flag inbox, bucket `key:backspace` / `noop:rule:validation`
// on `U = 4.7 kohm * 0.02 A` with "Why not able to delete?"): every Backspace
// that shrank the label run to a string that is no longer a unit name was
// REFUSED — the decision emitted the flat `[value, symbol]` pair wrapped in one
// expr and placed it as a single CELL of the enclosing row, which the contract
// rejects ("a 'expr' node is not legal as an expr cell"). The reducer threw, the
// controller classified it `rule:validation`, and the key died silently eleven
// times in a row.
//
// The criterion: an unknown run IS no longer a unit, so the pair becomes two
// ADJACENT cells of the row it lived in (adjacency is the juxtaposition — the
// exact shape `settleUnits` converts back), the caret sitting in the run where
// the deleted character was. Nothing on that path may be a rejected op, in
// either direction and in the word-delete mirror.

import { describe, expect, it } from 'vitest';

import { asg, env, expr, fn, frac, glyph, nd, num, rw, sym, tk, unit } from '../demo/builders.js';
import type { Envelope, NodeJson } from '../src/ast/index.js';
import {
  applyOps,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  envelopeOf,
  initSession,
  type Caret,
  type EditingState,
  type Op,
} from '../src/engine/index.js';

const kohm = unit(num(4.7), 'kohm');

/** Apply a decision's ops (at most one) to a segment seeded at `caret`. */
const applied = (root: NodeJson, caret: Caret, ops: readonly Op[]): EditingState =>
  applyOps({ ...initSession(env(root)), caret }, ops);

describe('a shrunk label run reverts to the flat pair', () => {
  it('Backspace at the row seam before the unit', () => {
    const root = asg(expr(sym('U')), expr(kohm));
    const state = applied(root, rw(['rhs'], 1), decideBackspace(env(root), rw(['rhs'], 1)).ops);
    // value and run are two cells of the row — never an expr cell
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), sym('koh'))));
    expect(state.caret).toEqual(tk(['rhs', 1], 3)); // in the run, where the char was
  });

  it('keeps the surrounding cells of the row in place', () => {
    const root = asg(expr(sym('U')), expr(num(2), kohm, glyph('*'), num(3)));
    const state = applied(root, rw(['rhs'], 2), decideBackspace(env(root), rw(['rhs'], 2)).ops);
    expect(envelopeOf(state).root).toEqual(
      asg(expr(sym('U')), expr(num(2), num(4.7), sym('koh'), glyph('*'), num(3))),
    );
    expect(state.caret).toEqual(tk(['rhs', 2], 3));
  });

  it('inside the run, at every offset', () => {
    const root = asg(expr(sym('U')), expr(kohm));
    // the run's own offsets are 1..4 (0 is the value/label seam); dropping one
    // char of "kohm" reads khm | kom | koh
    const cases: [number, string, number][] = [
      [2, 'khm', 1],
      [3, 'kom', 2],
      [4, 'koh', 3],
    ];
    for (const [station, run, index] of cases) {
      const at = tk(['rhs', 0], station);
      const state = applied(root, at, decideBackspace(env(root), at).ops);
      expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), sym(run))));
      expect(state.caret).toEqual(tk(['rhs', 1], index));
    }
  });

  it('a run that is still a unit name keeps the unit attached', () => {
    const root = asg(expr(sym('U')), expr(kohm));
    const at = tk(['rhs', 0], 1); // drop the leading `k`: kohm → ohm
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(unit(num(4.7), 'ohm'))));
    expect(state.caret).toEqual(tk(['rhs', 0], 0));
  });

  it('a valueless unit reverts to the bare run', () => {
    const root = asg(expr(sym('U')), expr(unit(null, 'kohm')));
    const state = applied(root, rw(['rhs'], 1), decideBackspace(env(root), rw(['rhs'], 1)).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(sym('koh'))));
    expect(state.caret).toEqual(tk(['rhs', 0], 3));
  });
});

// The same refusal, one shape further out: a unit whose VALUE is an expr row.
// Emptying its label promotes that row, and the plain placement asked for an
// expr cell inside an expr row — contract-illegal, so the key died silently
// and the value could only be deleted cell by cell until the label had a
// single token in front of it (flagged 2026-12-18: `5m` → ←← → `1-` → the
// label's end could not be deleted at all). The promoted row splices into the
// row the unit sat in, exactly like the pair reversion.
describe('a row-valued unit promotes its row as cells', () => {
  const rowValue = unit(expr(num(1), glyph('-'), num(5)), 'm');

  it('at the label’s end, splicing the value into the row it sat in', () => {
    const root = expr(rowValue);
    const at = tk([0], 1);
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(expr(num(1), glyph('-'), num(5)));
    expect(state.caret).toEqual(rw([], 3)); // the seam the dead label faced
  });

  it('and in the middle of a longer row, the neighbours stay put', () => {
    const root = asg(expr(sym('q')), expr(num(2), glyph('*'), rowValue, glyph('+'), num(7)));
    const at = tk(['rhs', 2], 1);
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(
      asg(expr(sym('q')), expr(num(2), glyph('*'), num(1), glyph('-'), num(5), glyph('+'), num(7))),
    );
    expect(state.caret).toEqual(rw(['rhs'], 5));
  });

  it('in a fixed slot the row IS the node (no splice needed)', () => {
    const root = frac(rowValue, num(2));
    const at = tk(['num'], 1);
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(frac(expr(num(1), glyph('-'), num(5)), num(2)));
    expect(state.caret).toEqual(tk(['num', 2], 1)); // the promoted row's end, as for a token value
  });
});

describe('the mirrors revert the same way', () => {
  const root = asg(expr(sym('U')), expr(kohm));

  it('Ctrl+Backspace drops everything left of the caret', () => {
    // "kg" minus "k" is "g" — still a unit, so it stays attached
    const kg = asg(expr(sym('U')), expr(unit(num(2), 'kg')));
    const at = tk(['rhs', 0], 1);
    const state = applied(kg, at, decideBackspace(env(kg), at, { ctrl: true }).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(unit(num(2), 'g'))));
    expect(state.caret).toEqual(tk(['rhs', 0], 0));
  });

  it('Ctrl+Backspace reverts an unknown surviving prefix', () => {
    const kg = asg(expr(sym('U')), expr(unit(num(2), 'kg')));
    const at = tk(['rhs', 0], 2); // everything left of the run's end goes → "" is the strip
    const state = applied(kg, at, decideBackspace(env(kg), at, { ctrl: true }).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(2))));
  });

  it('Delete drops the character right of the caret', () => {
    const at = tk(['rhs', 0], 1);
    const state = applied(root, at, decideDelete(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), sym('khm'))));
    expect(state.caret).toEqual(tk(['rhs', 1], 1)); // the next char is now at the caret
  });
});

describe('the recorded dead end deletes', () => {
  it('walks the flagged document down to the empty formula', () => {
    // The flag's document minus the trailing `A` its earlier presses removed.
    let state = initSession(env(asg(expr(sym('U')), expr(kohm, glyph('*'), num(0.02)))));
    state = { ...state, caret: rw(['rhs'], 3) };
    for (let press = 0; state.root !== null; press += 1) {
      expect(press, 'the walk never reached the empty formula').toBeLessThan(20);
      const next = applyOps(state, decideBackspace(envelopeOf(state), state.caret).ops);
      expect(next, `press ${press} changed nothing (caret ${JSON.stringify(state.caret)})`).not.toBe(state);
      state = next;
    }
    expect(state.caret).toEqual({ kind: 'empty' });
  });
});

// The generalizing property behind the flag: a station around a unit may be
// answered by a no-op (an unruled mirror) but never by an op the contract
// rejects, and the caret a decision hands back always resolves.
describe('every station around a unit yields a legal tree', () => {
  const docs: [string, NodeJson][] = [
    ['the unit alone at the root', kohm],
    ['the unit alone in a row', asg(expr(sym('U')), expr(kohm))],
    ['between two operands', asg(expr(sym('U')), expr(num(2), kohm, num(3)))],
    ['as a fraction numerator', frac(kohm, num(2))],
    ['as a function argument', fn('sin', kohm)],
    // a row-valued unit: its label's end promotes the whole row (the cells
    // splice — an expr may never land as a cell inside an expr)
    ['a row value at the root', unit(expr(num(1), glyph('-'), num(5)), 'kohm')],
    ['a row value in a row', asg(expr(sym('U')), expr(unit(expr(num(1), glyph('-'), num(5)), 'kohm')))],
  ];

  /** The stations a unit owns or neighbours: the row seams on both sides, the
   *  node carets, and every in-token offset of the label run. */
  const stations = (doc: NodeJson): Caret[] => {
    const out: Caret[] = [];
    const visit = (node: NodeJson, path: (string | number)[]): void => {
      out.push(nd(path));
      if (node.type === 'unit') for (let i = 0; i <= 'kohm'.length; i += 1) out.push(tk(path, i));
      const cells = node.type === 'expr' ? node.cells : node.type === 'fn' ? node.args : [];
      cells.forEach((cell, i) => {
        if (cell !== null) visit(cell, [...path, i]);
      });
      if (node.type === 'expr' || node.type === 'fn') {
        for (let i = 0; i <= cells.length; i += 1) out.push(rw(path, i));
      }
    };
    visit(doc, []);
    return out;
  };

  const keys: [string, (e: Envelope, c: Caret) => readonly Op[]][] = [
    ['Backspace', (e, c) => decideBackspace(e, c).ops],
    ['Ctrl+Backspace', (e, c) => decideBackspace(e, c, { ctrl: true }).ops],
    ['Delete', (e, c) => decideDelete(e, c).ops],
  ];

  it('no key on a unit station produces a rejected op', () => {
    let checked = 0;
    for (const [label, doc] of docs) {
      for (const station of stations(doc)) {
        for (const [key, decide] of keys) {
          const before = env(doc);
          if (!caretResolvesIn(before, station)) continue; // a station this segment does not own
          const ops = decide(before, station);
          expect(ops.length, `${label}: ${key} at ${JSON.stringify(station)} emitted a splice`).toBeLessThanOrEqual(1);
          const state = applied(doc, station, ops);
          expect(
            caretResolvesIn(envelopeOf(state), state.caret),
            `${label}: ${key} at ${JSON.stringify(station)} left an unresolvable caret`,
          ).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(40); // the walk actually visited the stations
  });
});
