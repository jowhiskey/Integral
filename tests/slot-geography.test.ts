// A SLOT WHOSE CONTENT OWNS NO PLACE — and a call's argument row.
//
// Two geography holes found on the live editor, one rule between them: a place
// the caret can reach must also be a place it can LEAVE, and no two places may
// stand on one spot.
//
//   1. `sin(mm^2)` with `mm` converted to a unit label: pressing `^` built the
//      power, the caret moved into the exponent, and then no arrow key acted at
//      all. The base (an atomic label) owns no station, so the exponent was
//      linked to nothing: `prev` and `next` were both null and the inventory had
//      an island. With a SYMBOL base the same keys were fine — a symbol's own
//      end is the station the exponent hangs from.
//   2. `sin(50,100)`: three positions were each TWO places on the same pixel —
//      the argument row's own gap and the argument's first character, the gap
//      between two arguments and the second argument's first character, and the
//      row's border and the last argument's end. The walk stopped twice without
//      the caret moving, and the gap between the arguments typed into the cell
//      on its LEFT while painting on the cell on its right.
//
// Both are pinned from `initSession` through the keys — a rule about typing is
// tested by typing — and the first is generalised into the property the island
// broke: every station in the inventory is reachable.

import { describe, expect, it } from 'vitest';

import { asg, env, expr, fn, frac, glyph, nd, num, pow, root, sym, tk, unit } from '../demo/builders.js';
import { toJSON, type Envelope, type NodeJson } from '../src/ast/index.js';
import {
  applyOp,
  envelopeOf,
  initSession,
  resolveMove,
  stations,
  typeToken,
  type Caret,
  type EditingState,
} from '../src/engine/index.js';
import { ATOMIC_DOCS, CORPUS, PENDING_END_DOCS } from './corpus.js';

const envOf = (state: EditingState): Envelope => toJSON(state.root!);

/** A key as the keymap sends it: one leaf or one structure token. */
const key = (ch: string): { t: string; node?: NodeJson; fn?: string } => {
  if (ch === '(') return { t: 'groupOpen' };
  if (ch === ')') return { t: 'groupClose' };
  if (ch === ',') return { t: 'comma' };
  if (ch === '^') return { t: 'pow' };
  if (ch === '/') return { t: 'divide' };
  if (ch === '+') return { t: 'operator', fn: 'add' };
  if (/[0-9]/.test(ch)) return { t: 'leaf', node: { type: 'num', value: Number(ch) } };
  return { t: 'leaf', node: { type: 'sym', name: ch } };
};

/** Type a run of keys (from a session, seeded or fresh). */
const typeText = (text: string, from: EditingState = initSession()): EditingState => {
  let state = from;
  for (const ch of text) state = typeToken(state, key(ch) as never);
  return state;
};

/** Put the caret on a place, through the reducer. */
const at = (state: EditingState, caret: Caret): EditingState => applyOp(state, { op: 'moveCaret', to: caret });

const step = (state: EditingState, dir: 'left' | 'right'): Caret =>
  resolveMove(envOf(state), state.caret, dir) ?? state.caret;

const seatOf = (state: EditingState): string => stations(envOf(state)).stationOf(state.caret)?.key ?? '—';

/** The keys a document's stations answer to, in build order. */
const keysOf = (doc: Envelope): string[] => stations(doc).stations.map((s) => s.key);

describe('a slot whose content owns no place', () => {
  it('enters a power at its exponent when the base is a unit label', () => {
    // The live repro, on a NON-STANDARD exponent: `sin(mm)` with `mm` a unit
    // label, the caret behind the argument, `^` then `4`. With a symbol base the
    // same keys always worked. (`^2`/`^3` complete a STANDARD POWERED UNIT, which
    // is one atomic quantity and lands BESIDE it — the test below, and RULES N10.)
    const seeded = at(initSession(env(fn('sin', unit(null, 'mm')))), { kind: 'row', path: [], index: 1 });
    const powered = typeText('^4', seeded);
    expect(powered.root).not.toBeNull();
    // The caret rests at the end of the `2`, inside the exponent.
    expect(seatOf(powered)).toBe('t:0/exp/0#1');
    // → LEAVES the power (the bug: no key acted at all).
    const out = step(powered, 'right');
    expect(out).toEqual({ kind: 'row', path: [], index: 1 });
    expect(stations(envOf(powered)).stationOf(out)?.spot.kind).toBe('seam');
    // ← walks out of the exponent to the power's own left flank, then to the call.
    const start = at(powered, { kind: 'token', path: [0, 'exp', 0], index: 0 });
    expect(step(start, 'left')).toEqual({ kind: 'node', path: [0], side: 'left' });
    expect(step(at(powered, { kind: 'node', path: [0], side: 'left' }), 'left')).toEqual({
      kind: 'node',
      path: [],
      side: 'left',
    });
  });

  it('lands BESIDE the unit when the exponent completes a standard powered unit', () => {
    // `sin(mm)` + `^` + `2` is `sin(mm²)` — one atomic quantity (N10). The fill
    // seals the exponent it just wrote, so the caret cannot stay in it: it lands
    // behind the unit, inside the call, exactly where the band's unit entry puts it.
    const seeded = at(initSession(env(fn('sin', unit(null, 'mm')))), { kind: 'row', path: [], index: 1 });
    const powered = typeText('^2', seeded);
    expect(keysOf(envOf(powered)).filter((k) => k.includes('exp'))).toEqual([]);
    // The station is the call row's gap behind the argument — the place that
    // pixels the unit's right flank inside a call; the unit itself owns no interior.
    expect(seatOf(powered)).toBe('j:#1');
  });

  it('stores an atomic exponent as the canonical row, so its two places are the exponent’s own', () => {
    // `x^mm` used to depend on who wrote the JSON: bare showed 3 stations and
    // ended the power's content on the base, the one-cell row (the engine's own
    // spelling — what `^` mints) showed 5, with the exponent's start and end as
    // real places. The contract now stores the row (N11), so the walk is
    // `base end → exp start → exp end → the power's flank`, one step each,
    // whatever the document was written as.
    const doc = envelopeOf(initSession(env(pow(sym('x'), unit(null, 'mm')))));
    const inv = stations(doc);
    expect(inv.stations).toHaveLength(5);
    expect(inv.firstAt([])?.caret).toEqual(tk(['base'], 0));
    const baseEnd = at(initSession(doc), tk(['base'], 1));
    expect(step(baseEnd, 'right')).toEqual({ kind: 'row', path: ['exp'], index: 0 });
    const expStart = at(baseEnd, { kind: 'row', path: ['exp'], index: 0 });
    expect(step(expStart, 'right')).toEqual({ kind: 'row', path: ['exp'], index: 1 });
    const expEnd = at(expStart, { kind: 'row', path: ['exp'], index: 1 });
    expect(step(expEnd, 'right')).toEqual({ kind: 'node', path: [], side: 'right' });
    expect(step(at(expEnd, { kind: 'node', path: [], side: 'right' }), 'left')).toEqual({
      kind: 'row',
      path: ['exp'],
      index: 1,
    });
  });

  it('crosses a container that owns no place inside at all', () => {
    // A radical over a unit label, a power with both slots atomic: nothing inside
    // is addressable, so the two border stations are neighbours — the same
    // crossing a lone glyph gets.
    for (const doc of [env(root(unit(null, 'mm'))), env(pow(unit(null, 'mm'), unit(null, 's')))]) {
      const inv = stations(doc);
      expect(inv.stations).toHaveLength(2);
      expect(inv.firstAt([])?.caret).toEqual({ kind: 'node', path: [], side: 'left' });
      expect(inv.lastAt([])?.caret).toEqual({ kind: 'node', path: [], side: 'right' });
      expect(inv.firstAt([])?.next).toBe(inv.lastAt([])?.id);
    }
  });

  it('seats the structure key in the □ it mints, never on a place that is not there', () => {
    // `f(|mm)` + `^` used to throw `engine invariant: caret normalization failed`
    // out of the controller: the new power grabbed the label as its EXPONENT and
    // the hand-built caret named the exponent's row start, a row that the bare
    // spelling does not have. The landing is the empty base the key just made.
    const seeded = initSession(env(fn('f', unit(null, 'mm'))));
    const seam = at(seeded, { kind: 'row', path: [], index: 0 });
    const row = (u: string): { type: 'expr'; cells: { type: 'unit'; unit: string }[] } => ({
      type: 'expr',
      cells: [{ type: 'unit', unit: u }],
    });
    for (const [t, tree, caret] of [
      ['pow', { type: 'pow', base: null, exp: row('mm') }, { kind: 'slot', path: [0], slot: 'base' }],
      ['divide', { type: 'frac', num: null, den: row('mm') }, { kind: 'slot', path: [0], slot: 'num' }],
    ] as const) {
      const out = typeToken(seam, { t } as never);
      expect(toJSON(out.root!)).toEqual({ v: 2, root: { type: 'fn', name: 'f', args: [tree] } });
      expect(out.caret).toEqual(caret);
      expect(stations(envOf(out)).stationOf(out.caret)?.spot.kind).toBe('void');
      // And the □ is not an island: → from it leaves the structure.
      expect(stations(envOf(out)).stationOf(out.caret)?.next).not.toBeNull();
    }
  });

  it('is reachable in every document: no station is a dead end', () => {
    // The property the island broke. A stacked line is entered vertically, so a
    // station may be off the horizontal chain — but only by owning a vertical
    // link; a station with neither is a place nobody can stand on.
    const docs: (readonly [string, Envelope])[] = [
      ...CORPUS,
      ...ATOMIC_DOCS,
      ...PENDING_END_DOCS,
      ['a power over a unit base', env(pow(unit(null, 'mm'), num(2)))],
      ['a power with a unit exponent', env(pow(sym('x'), unit(null, 'mm')))],
      ['a fraction over a unit numerator', env(frac(unit(null, 'mm'), num(2)))],
      ['a fraction with a unit denominator', env(frac(num(1), unit(null, 'mm')))],
      ['a radical over a unit label', env(root(unit(null, 'mm')))],
      ['an assignment with a unit lhs', env(asg(unit(null, 'mm'), num(5)))],
      ['a call whose argument is a unit label', env(fn('sin', unit(null, 'mm')))],
      ['a call over a unit-based power', env(fn('sin', pow(unit(null, 'mm'), num(2))))],
    ];
    const lost: string[] = [];
    for (const [name, doc] of docs) {
      const inv = stations(doc);
      const first = inv.firstAt([]);
      expect(first, `${name}: no first station`).not.toBeNull();
      const seen = new Set<number>([first!.id]);
      const stack = [first!.id];
      while (stack.length > 0) {
        const station = inv.stations[stack.pop() as number];
        if (station.next !== null && !seen.has(station.next)) {
          seen.add(station.next);
          stack.push(station.next);
        }
      }
      for (const station of inv.stations) {
        if (seen.has(station.id) || station.up !== null || station.down !== null) continue;
        lost.push(`${name}: ${station.key} (${station.spot.kind})`);
      }
    }
    expect(lost).toEqual([]);
  });
});

describe('a call’s argument row', () => {
  it('owns no gap of its own: every boundary is an argument’s own edge', () => {
    // An argument cell is a flat row whose drawn edge IS its content's edge, so
    // the row gap the parent used to emit stood on the argument's first
    // character — one pixel, two places, two different edits. The keys always
    // mint the ROW spelling (`expr([x])`), which is where the gap came from; a
    // hand-built bare `sym` argument never had one.
    const docs = [
      typeText('sin(x)'),
      typeText('sin(50,100)'),
      typeText('sin(1,2,3)'),
      typeText('sin(x)+y'),
      initSession(env(fn('sin', expr(num(50)), expr(num(100))))),
    ];
    for (const state of docs) {
      const doc = envOf(state);
      for (const station of stations(doc).stations) {
        if (station.paint !== 'gap') continue;
        // A pending □ is a void, not a gap: it draws its own box.
        expect(station.spot.kind, `${JSON.stringify(doc)} leaked a gap at ${station.key}`).toBe('void');
      }
    }
  });

  it('walks sin(50,100) as eight places, both ways', () => {
    const typed = typeText('sin(50,100)');
    const doc = envOf(typed);
    expect(keysOf(doc)).toEqual([
      't:0/0/0#0',
      't:0/0/0#1',
      't:0/0/0#2',
      't:0/1/0#0',
      't:0/1/0#1',
      't:0/1/0#2',
      't:0/1/0#3',
      'f:0:left',
      'f:0:right',
    ].filter((k) => k !== 'x'));
    // The walk right: the eight positions in drawing order, then the document end.
    let state = at(typeText('sin(50,100)'), nd([0], 'left'));
    const walked: string[] = [seatOf(state)];
    for (let i = 0; i < 8; i += 1) {
      const next = step(state, 'right');
      if (JSON.stringify(next) === JSON.stringify(state.caret)) break;
      state = at(state, next);
      walked.push(seatOf(state));
    }
    expect(walked).toEqual([
      'f:0:left',
      't:0/0/0#0',
      't:0/0/0#1',
      't:0/0/0#2',
      't:0/1/0#0',
      't:0/1/0#1',
      't:0/1/0#2',
      't:0/1/0#3',
      'f:0:right',
    ]);
    // And back, place for place.
    const back: string[] = [seatOf(state)];
    for (let i = 0; i < 8; i += 1) {
      const next = step(state, 'left');
      if (JSON.stringify(next) === JSON.stringify(state.caret)) break;
      state = at(state, next);
      back.push(seatOf(state));
    }
    expect(back).toEqual([...walked].reverse());
  });

  it('keeps the pending □’s own boundary when a comma opens one', () => {
    // The void IS the boundary: the next digit fills the new argument. Stealing
    // that boundary for the neighbour's edge made `sin(50,` + `1` grow `50`.
    const opened = typeText('sin(50,');
    expect(stations(envOf(opened)).stationOf(opened.caret)?.spot).toEqual({ kind: 'void', ref: { at: 'cell', path: [0], index: 1 } });
    const filled = typeText('1', opened);
    expect(toJSON(filled.root!)).toEqual({
      v: 2,
      root: {
        type: 'expr',
        cells: [
          {
            type: 'fn',
            name: 'sin',
            args: [
              { type: 'expr', cells: [{ type: 'num', value: 50 }] },
              { type: 'expr', cells: [{ type: 'num', value: 1 }] },
            ],
          },
        ],
      },
    });
  });
});
