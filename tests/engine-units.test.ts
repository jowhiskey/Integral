// Deleting into a unit — the label is a text channel exactly like a symbol
// name, and every station around it lands a LEGAL tree.
//
// A unit carries no value of its own: the number a quantity belongs to is the
// cell BESIDE it (`[4.7, kohm]` is 4.7 kohm). So a label edit is one cell
// changing identity — a still-known run stays a unit, an unknown run is an
// ordinary symbol of the same text IN PLACE, and an emptied label kills the
// cell. Nothing is promoted, nothing is split, and no op may be one the
// contract rejects.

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

/** 4.7 kohm — the quantity row: the number cell, then the label cell. */
const kohm = (): NodeJson => expr(num(4.7), unit(null, 'kohm'));
/** The same quantity's cells, for splicing into a longer row. */
const kohmCells = (): NodeJson[] => [num(4.7), unit(null, 'kohm')];

/** Apply a decision's ops (at most one) to a segment seeded at `caret`. */
const applied = (root: NodeJson, caret: Caret, ops: readonly Op[]): EditingState =>
  applyOps({ ...initSession(env(root)), caret }, ops);

describe('a shrunk label run keeps one cell', () => {
  it('Backspace at the label end reverts the run to a symbol in place', () => {
    const root = asg(expr(sym('U')), kohm());
    const at = rw(['rhs'], 2);
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    // one cell changing identity: no pair, no promotion
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), sym('koh'))));
    expect(state.caret).toEqual(rw(['rhs'], 2)); // the seam station the key fired from
  });

  it('keeps the surrounding cells of the row in place', () => {
    const root = asg(expr(sym('U')), expr(num(2), glyph('*'), ...kohmCells(), glyph('+'), num(3)));
    const at = tk(['rhs', 3], 2); // inside `kohm`, at the `o` (drops the `o`)
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(
      asg(expr(sym('U')), expr(num(2), glyph('*'), num(4.7), sym('khm'), glyph('+'), num(3))),
    );
    expect(state.caret).toEqual(tk(['rhs', 3], 1));
  });

  it('inside the run, at every offset', () => {
    const root = asg(expr(sym('U')), kohm());
    // "kohm" minus one char reads khm | kom | koh — none of them a unit
    const cases: [number, string, number][] = [
      [2, 'khm', 1],
      [3, 'kom', 2],
      [4, 'koh', 3],
    ];
    for (const [station, run, index] of cases) {
      const at = tk(['rhs', 1], station);
      const state = applied(root, at, decideBackspace(env(root), at).ops);
      expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), sym(run))));
      expect(state.caret).toEqual(tk(['rhs', 1], index));
    }
  });

  it('a run that is still a unit name stays a unit', () => {
    const root = asg(expr(sym('U')), kohm());
    const at = tk(['rhs', 1], 1); // drop the leading `k`: kohm → ohm
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), unit(null, 'ohm'))));
    expect(state.caret).toEqual(tk(['rhs', 1], 0));
  });

  it('an empty label kills the cell; the number beside it stays', () => {
    const root = asg(expr(sym('U')), expr(num(4.7), unit(null, 'm')));
    const at = tk(['rhs', 1], 1);
    const state = applied(root, at, decideBackspace(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7))));
    expect(state.caret).toEqual(rw(['rhs'], 1));
  });
});

describe('the mirrors revert the same way', () => {
  it('Ctrl+Backspace drops everything left of the caret', () => {
    // "kg" minus "k" is "g" — still a unit, so it stays attached
    const kg = asg(expr(sym('U')), expr(num(2), unit(null, 'kg')));
    const at = tk(['rhs', 1], 1);
    const state = applied(kg, at, decideBackspace(env(kg), at, { ctrl: true }).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(2), unit(null, 'g'))));
    expect(state.caret).toEqual(tk(['rhs', 1], 0));
  });

  it('Ctrl+Backspace kills the cell when nothing survives', () => {
    const kg = asg(expr(sym('U')), expr(num(2), unit(null, 'kg')));
    const at = tk(['rhs', 1], 2);
    const state = applied(kg, at, decideBackspace(env(kg), at, { ctrl: true }).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(2))));
  });

  it('Delete drops the character right of the caret', () => {
    const root = asg(expr(sym('U')), kohm());
    const at = tk(['rhs', 1], 1);
    const state = applied(root, at, decideDelete(env(root), at).ops);
    expect(envelopeOf(state).root).toEqual(asg(expr(sym('U')), expr(num(4.7), sym('khm'))));
    expect(state.caret).toEqual(tk(['rhs', 1], 1)); // the next char is now at the caret
  });
});

describe('the recorded dead end deletes', () => {
  it('walks the flagged document down to the empty formula', () => {
    // The flag's document: `U = 4.7 kohm * 0.02`.
    let state = initSession(env(asg(expr(sym('U')), expr(num(4.7), unit(null, 'kohm'), glyph('*'), num(0.02)))));
    state = { ...state, caret: rw(['rhs'], 4) };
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
    ['the label alone at the root', unit(null, 'kohm')],
    ['the quantity at the root', kohm()],
    ['the quantity alone in a row', asg(expr(sym('U')), kohm())],
    ['between two operands', asg(expr(sym('U')), expr(num(2), ...kohmCells(), num(3)))],
    ['as a fraction numerator', frac(kohm(), num(2))],
    ['as a function argument', fn('sin', kohm())],
    ['under a power with a variable exponent', { type: 'pow', base: unit(null, 'kohm'), exp: sym('x') }],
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
