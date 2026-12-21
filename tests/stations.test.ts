// The station inventory: one generator for where the caret can stand.
//
// These pins are the CONTRACT the readers are migrated onto, chunk by chunk.
// They are written against the model, not against what the old readers happen
// to do — the last block of this file is the explicit, itemised difference
// between the two, so a change in either side has to be stated out loud.
//
// The model in one line: a PLACE is one spot the caret can rest on, exactly
// one caret spells it, and every other way of spelling it is an alias.

import { describe, expect, it } from 'vitest';

import { asg, env, expr, frac, fn, glyph, nd, num, pow, root, rw, sl, sub, sym, tk, unit } from '../demo/builders.js';
import {
  caretResolvesIn,
  envelopeOf,
  initSession,
  resolveBoundary,
  resolveMove,
  stations,
  typeToken,
  type Caret,
  type Inventory,
} from '../src/engine/index.js';
import { type Envelope } from '../src/ast/index.js';
import { CORPUS, storable } from './corpus.js';
import type { TypedToken } from '../src/engine/index.js';

// ——— Reading an inventory ———

/** One station, compactly: its caret and the caret it flows to. */
const line = (inv: Inventory, caret: Caret): string => {
  const station = inv.stationOf(caret);
  if (station === null) return `${show(caret)} NO-PLACE`;
  const next = station.next === null ? '-' : show(inv.stations[station.next].caret);
  return `${show(station.caret)}(${station.paint}) > ${next}`;
};

const show = (caret: Caret): string => {
  switch (caret.kind) {
    case 'empty':
      return 'EMPTY';
    case 'node':
      return `nd${JSON.stringify(caret.path)}${caret.side === undefined ? '' : `:${caret.side}`}`;
    case 'slot':
      return `sl${JSON.stringify(caret.path)}.${caret.slot}`;
    case 'row':
      return `rw${JSON.stringify(caret.path)}#${caret.index}`;
    case 'token':
      return `tk${JSON.stringify(caret.path)}@${caret.index}${caret.label === undefined ? '' : `:${caret.label}`}`;
  }
};

/** The whole inventory in flow order, each station followed by its next. */
const flow = (inv: Inventory): string[] =>
  inv.stations.map((station) => `${show(station.caret)}(${station.paint}) > ${station.next === null ? '-' : show(inv.stations[station.next].caret)}`);

/** The station a caret resolves to, as a caret — the alias answer. */
const seat = (inv: Inventory, caret: Caret): string => {
  const station = inv.stationOf(caret);
  return station === null ? 'NO-PLACE' : show(station.caret);
};

describe('the inventory of a document', () => {
  it('walks a legal juxtaposition seam as ONE place', () => {
    // `5a` is a legal product seam: the boundary in front of `a` is the right
    // cell's own start, so `5`'s exit owns the spot and `a`'s offset 0 is an
    // alias of it. Three places, not four.
    const inv = stations(env(expr(num(5), sym('a'))));
    expect(flow(inv)).toEqual([
      'tk[0]@0(token) > tk[0]@1',
      'tk[0]@1(token) > tk[1]@1',
      'tk[1]@1(token) > -',
    ]);
  });

  it('never rests on a glyph, from either side', () => {
    // Two adjacent separators draw two gaps between the three characters: the
    // inventory has the gap between the glyphs, and crosses each one.
    const inv = stations(env(expr(num(5), glyph('+'), glyph('+'), num(2))));
    expect(flow(inv)).toEqual([
      'tk[0]@0(token) > tk[0]@1',
      'tk[0]@1(token) > rw[]#2',
      'tk[3]@0(token) > tk[3]@1',
      'tk[3]@1(token) > -',
      'rw[]#2(gap) > tk[3]@0',
    ]);
    for (const station of inv.stations) expect(station.caret.kind).not.toBe('node');
  });

  it('puts a call’s fences beside the call, not inside its row', () => {
    // Inside `sin(x)` the row's borders ARE the argument's own edges, so the
    // call is bracketed by its two flank stations and the args row contributes
    // no border stations of its own.
    const inv = stations(env(expr(fn('sin', sym('x')), glyph('+'), sym('y'))));
    expect(flow(inv)).toEqual([
      'tk[0,0]@0(token) > tk[0,0]@1',
      'tk[0,0]@1(token) > nd[0]:right',
      'tk[2]@0(token) > tk[2]@1',
      'tk[2]@1(token) > -',
      'nd[0]:left(flank) > tk[0,0]@0',
      'nd[0]:right(flank) > tk[2]@0',
    ]);
  });

  it('opens a fenced power base at the power’s own flank', () => {
    // `(a+b)^2`: the base cannot hold another cell (the contract refuses a
    // multi-unit base), so its start is the POWER's left flank — typing there
    // lands beside the power. The row's own start is that same spot, so it is
    // not a second station. Inside the fence the row keeps its gaps.
    const inv = stations(env(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2))));
    expect(seat(inv, rw(['base'], 0))).toBe('nd[]:left');
    expect(seat(inv, nd(['base']))).toBe('nd[]:left');
    expect(seat(inv, nd(['base', 1]))).toBe('tk["base",1]@0');
    // The `)`'s two sides are the `b`'s end and the base row's end seam.
    expect(seat(inv, rw(['base'], 4))).toBe('tk["base",3]@1');
    expect(flow(inv)).toContain('rw["base"]#5(gap) > tk["exp"]@0');
  });

  it('opens a bare-token power base at the symbol’s own start', () => {
    // `x^2`: the symbol's left edge IS the power's left edge, so there is no
    // left flank at all — the caret at the far left is inside the base, which
    // is what makes typing a letter there join the name (`ax^2`).
    const inv = stations(env(expr(num(5), glyph('+'), pow(sym('x'), num(2)))));
    expect(seat(inv, rw([], 2))).toBe('tk[2,"base"]@0');
    expect(inv.stations.some((station) => station.caret.kind === 'node')).toBe(false);
    expect(flow(inv)).toEqual([
      'tk[0]@0(token) > tk[0]@1',
      'tk[0]@1(token) > tk[2,"base"]@0',
      'tk[2,"exp"]@1(token) > rw[]#3',
      'tk[2,"base"]@1(token) > tk[2,"exp"]@0',
      'tk[2,"base"]@0(token) > tk[2,"base"]@1',
      'tk[2,"exp"]@0(token) > tk[2,"exp"]@1',
      // The exponent's end is the power's right edge but NOT the row's: the
      // gap beside it is a station of its own (the operand boundary the
      // deletion rules fire from), so the walk rests there before leaving.
      'rw[]#3(gap) > -',
    ]);
  });

  it('brackets a fraction with its bar edges and keeps the denominator off the flow', () => {
    // A stacked slot is NOT the numerator's next: the numerator exits the
    // fraction and the denominator is entered vertically. Both slot ends flow
    // into the fraction's right flank.
    const inv = stations(env(expr(frac(num(1), num(2)), glyph('+'), sym('x'))));
    expect(seat(inv, rw([], 0))).toBe('nd[0]:left');
    expect(seat(inv, rw([], 1))).toBe('nd[0]:right');
    expect(flow(inv)).toEqual([
      'tk[0,"den"]@1(token) > nd[0]:right',
      'tk[0,"num"]@1(token) > nd[0]:right',
      'tk[0,"num"]@0(token) > tk[0,"num"]@1',
      'tk[0,"den"]@0(token) > tk[0,"den"]@1',
      'tk[2]@0(token) > tk[2]@1',
      'tk[2]@1(token) > -',
      'nd[0]:left(flank) > tk[0,"num"]@0',
      'nd[0]:right(flank) > tk[2]@0',
    ]);
  });

  it('lets a stacked line leave the structure at its outer ends', () => {
    // Ruled: ← at the denominator's start is the same move as ← at the
    // numerator's start — in front of the fraction; → at its end is behind it.
    // A line end that goes nowhere is a dead end no reader can interpret.
    const inv = stations(env(expr(frac(num(1), num(2)), glyph('+'), sym('x'))));
    const denStart = inv.stationOf(tk([0, 'den'], 0));
    const numStart = inv.stationOf(tk([0, 'num'], 0));
    expect(denStart?.prev).not.toBeNull();
    expect(denStart?.prev).toBe(numStart?.prev);
    expect(show(inv.stations[denStart?.prev ?? 0].caret)).toBe('nd[0]:left');
    expect(show(inv.stations[denStart?.next ?? 0].caret)).toBe('tk[0,"den"]@1');
    const denEnd = inv.stationOf(tk([0, 'den'], 1));
    expect(show(inv.stations[denEnd?.next ?? 0].caret)).toBe('nd[0]:right');
  });

  it('drops a unit label’s interior and keeps the gaps on its two sides', () => {
    // A unit label is atomic: no in-token station, so the cell is crossed. The
    // gap behind the last label is the row's own end seam.
    const inv = stations(env(expr(num(10), unit(null, 'kohm'), num(100), unit(null, 'nF'))));
    expect(seat(inv, rw([], 2))).toBe('tk[2]@0');
    expect(seat(inv, tk([1], 0))).toBe('tk[0]@2');
    expect(seat(inv, tk([1], 4))).toBe('tk[2]@0');
    expect(seat(inv, tk([3], 2))).toBe('rw[]#4');
    expect(flow(inv)).toContain('tk[2]@3(token) > rw[]#4');
  });

  it('reads a subscript’s two labels in order and keeps the gap after it', () => {
    const inv = stations(env(expr(sub('a', 'b'), glyph('+'), sym('c'))));
    expect(seat(inv, tk([0], 1, 'base'))).toBe('tk[0]@1:base');
    expect(flow(inv)).toContain('tk[0]@1:base(token) > tk[0]@0:sub');
    // The script ends inside the sub's own box, so the gap beside it is a place
    // of its own — the one exception to "a token owns its right edge".
    expect(flow(inv)).toContain('tk[0]@1:sub(token) > rw[]#1');
    expect(flow(inv)).toContain('rw[]#1(gap) > tk[2]@0');
  });
});

describe('one place, one station', () => {
  it('has no two stations on one spot, and every station resolves', () => {
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      const seen = new Set<string>();
      for (const station of inv.stations) {
        const key = JSON.stringify(station.caret);
        expect(seen.has(key), `${name}: duplicate station ${show(station.caret)}`).toBe(false);
        seen.add(key);
        expect(caretResolvesIn(doc, station.caret), `${name}: ${show(station.caret)} does not resolve`).toBe(true);
        // Idempotence: the station of a station's caret is itself — a station
        // never aliases onto a different station.
        expect(inv.stationOf(station.caret)?.id, `${name}: ${show(station.caret)} is not its own seat`).toBe(station.id);
      }
    }
  });

  it('seats a stored document in a place it owns — every storable document loads', () => {
    // A host load is the one caret the engine hands out without a key: it has
    // to land on a place the model knows. A square root's omitted index is the
    // regression this pins — it is not drawn, so it is not a place to pend in.
    for (const [name, doc] of CORPUS) {
      if (!storable(doc)) continue; // the tolerant shapes are not loadable documents
      const state = initSession(doc);
      expect(caretResolvesIn(doc, state.caret), `${name}: the initial caret addresses no place`).toBe(true);
    }
  });

  it('is connected: every station is reachable from the document start', () => {
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      // The graph is undirected for reachability: a stacked slot is entered
      // vertically, a token horizontally, so only the union connects.
      const seen = new Set<number>([0]);
      const queue = [0];
      while (queue.length > 0) {
        const id = queue.shift() as number;
        const station = inv.stations[id];
        for (const next of [station.prev, station.next, station.up, station.down]) {
          if (next !== null && !seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      const lost = inv.stations.filter((s) => !seen.has(s.id)).map((s) => show(s.caret));
      expect(lost, `${name}: unreachable stations`).toEqual([]);
    }
  });

  it('answers Home/End ON the arrow walk — a boundary press never crosses the region', () => {
    // Home/End is "the first/last station of the region I am in", so its answer
    // must be a place the SAME arrow can walk to. Two regressions this pin
    // catches, both of them found only in NESTED containers (every older pin
    // used a root-level structure, where the region override hides the bug): End
    // at a fraction's denominator end used to jump into the numerator (leftwards
    // and up — the opposite of the press), and Home at a structure's own flank
    // station used to dive into the structure's content instead of leaving it.
    const walk = (doc: Envelope, from: Caret, dir: 'left' | 'right'): string[] => {
      const inv = stations(doc);
      const keys: string[] = [];
      let current: Caret | null = from;
      while (current !== null && keys.length < 64) {
        keys.push(inv.stationOf(current)?.key ?? 'NO-PLACE');
        current = resolveMove(doc, current, dir);
      }
      return keys;
    };
    let answered = 0;
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        for (const side of ['start', 'end'] as const) {
          const target = resolveBoundary(doc, station.caret, side);
          if (target === null) continue; // already at the formula's border
          answered += 1;
          const key = inv.stationOf(target)?.key ?? 'NO-PLACE';
          const dir = side === 'start' ? 'left' : 'right';
          expect(
            walk(doc, station.caret, dir),
            `${name}: ${side} at ${show(station.caret)} → ${show(target)} is off the ${dir} walk`,
          ).toContain(key);
        }
      }
    }
    expect(answered).toBeGreaterThan(100); // the pin has to keep answering
  });

  it('End in a fraction’s lower line leaves the fraction, in a power base and in an assign rhs alike', () => {
    for (const [name, doc, caret] of [
      ['a power base', env(pow(frac(num(1), num(2)), num(2))), tk(['base', 'den'], 1)],
      ['an assign rhs', env(asg(sym('x'), frac(num(1), num(2)))), tk(['rhs', 'den'], 1)],
      ['a fraction numerator', env(frac(frac(num(1), num(2)), num(3))), tk(['num', 'den'], 1)],
    ] as const) {
      const target = resolveBoundary(doc, caret as Caret, 'end');
      expect(target, `${name}: End at the denominator end went nowhere`).not.toBeNull();
      expect(show(target as Caret), `${name}: End dove into the numerator`).not.toContain('num');
    }
  });

  it('links are symmetric: no column is one-way', () => {
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        // Several sources may flow into one target (a stacked layout has two
        // exits into the same station), and several stations may share one
        // entry place, so neither direction is a bijection: every link just
        // has to point at a station, and every vertical step has to be
        // returnable — a column you can enter and not climb out of is a place
        // the arrows reach and the model does not own.
        for (const id of [station.prev, station.next, station.up, station.down]) {
          if (id === null) continue;
          expect(Number.isInteger(id) && id >= 0 && id < inv.stations.length, `${name}: ${show(station.caret)} link out of range`).toBe(true);
        }
        if (station.up !== null) {
          expect(inv.stations[station.up].down, `${name}: ${show(station.caret)} climbs nowhere back`).not.toBeNull();
        }
        if (station.down !== null) {
          expect(inv.stations[station.down].up, `${name}: ${show(station.caret)} descends nowhere back`).not.toBeNull();
        }
      }
    }
  });

  it('is pure and deterministic', () => {
    for (const [, doc] of CORPUS) {
      const before = JSON.stringify(doc);
      const first = JSON.stringify(stations(doc).stations);
      const second = JSON.stringify(stations(doc).stations);
      expect(second).toBe(first);
      expect(JSON.stringify(doc)).toBe(before);
    }
  });
});

describe('aliases: the same position spelled the other way', () => {
  it('seats a claimed seam on the cell that owns it', () => {
    const seam = stations(env(expr(num(5), sym('a'))));
    expect(seat(seam, tk([1], 0))).toBe('tk[0]@1');
    expect(seat(seam, rw([], 1))).toBe('tk[0]@1');
    expect(seat(seam, nd([1]))).toBe('tk[0]@1');
  });

  it('seats an args-row border on the argument that fills it', () => {
    const call = stations(env(expr(fn('sin', sym('x')), glyph('+'), sym('y'))));
    expect(seat(call, rw([0], 0))).toBe('tk[0,0]@0');
    expect(seat(call, rw([0], 1))).toBe('tk[0,0]@1');
    expect(seat(call, nd([0]))).toBe('nd[0]:left');
  });

  it('seats the row start in front of a call on the call’s own flank', () => {
    const call = stations(env(expr(fn('sin', sym('x')), glyph('+'), sym('y'))));
    // `rw[]#0` is a resolvable caret that today types differently from the
    // station on the same pixel — the alias is what makes them agree.
    expect(seat(call, rw([], 0))).toBe('nd[0]:left');
  });

  it('seats a bare head’s empty args row on nothing at all', () => {
    // An unclosed call holds no arguments by contract, so its empty args row
    // is not a caret target; the head is crossed like a glyph.
    const head = env(expr({ type: 'fn', name: 'sin', args: [], close: false }, sym('x')));
    const inv = stations(head);
    expect(inv.stationOf(rw([0], 0))).toBeNull();
    expect(seat(inv, rw([], 0))).toBe('rw[]#0');
    // One press from the row start crosses the whole head: it owns no place.
    expect(inv.stations).toHaveLength(3);
    expect(inv.stations[inv.stationOf(rw([], 0))?.id ?? 0].next).toBe(inv.stationOf(tk([1], 0))?.id ?? -1);
  });

  it('seats a node caret at the edge it paints on', () => {
    const doc = env(expr(num(5), glyph('+'), pow(sym('x'), num(2))));
    const inv = stations(doc);
    // a plain node caret paints at the node's own left edge
    expect(seat(inv, nd([0]))).toBe('tk[0]@0');
    expect(seat(inv, nd([1]))).toBe('tk[0]@1'); // the glyph: the seam in front of it
    // a `node` caret on a whole power reads as the place at its left edge
    expect(seat(inv, nd([2]))).toBe('tk[2,"base"]@0');
    // the row end beside it is NOT the exponent's end: the gap after a flush
    // structure is a place of its own, and `rw[]#3` spells it.
    expect(seat(inv, rw([], 3))).toBe('rw[]#3');
    // A node caret WITH a side is the node's OWN drawn edge, and the power's box
    // ends where its exponent ends (rule 2a) — so its right side is the
    // exponent's end, the station just before the gap. (It read as the gap
    // while the node branch ignored `side`; the gap is one press further on.)
    expect(seat(inv, nd([2], 'right'))).toBe('tk[2,"exp"]@1');
    expect(resolveMove(doc, nd([2], 'right'), 'right')).toEqual(rw([], 3));
  });

  it('seats an assignment root’s own caret at its left edge', () => {
    const inv = stations(env(asg(sym('a'), sym('b'))));
    expect(seat(inv, nd([]))).toBe('tk["lhs"]@0');
    expect(seat(inv, sl([], 'rhs'))).toBe('NO-PLACE'); // filled slot: no void to sit in
  });

  it('seats an empty fixed slot on its void', () => {
    const inv = stations(env(frac(num(1), null)));
    expect(seat(inv, sl([], 'den'))).toBe('sl[].den');
  });
});

describe('the fence keys: an alias is a station that can type', () => {
  // The incident this closure closes: at `sin(x)+y`'s row start, typing `/`
  // or `^` throws out of the engine ("caret normalization failed") while the
  // station on that very pixel types fine. One spot, one station, one answer.
  const doc = env(expr(fn('sin', sym('x')), glyph('+'), sym('y')));

  it('types the structure keys at the station the alias resolves to', () => {
    const inv = stations(doc);
    const canonical = inv.stationOf(rw([0], 0));
    expect(canonical?.caret).toEqual(tk([0, 0], 0));
    for (const token of [{ t: 'divide' }, { t: 'pow' }] as const) {
      const state = { ...initSession(doc), caret: canonical?.caret as Caret };
      const out = typeToken(state, token as never, { coalesce: false });
      expect(envelopeOf(out), `${token.t} did nothing at the station`).not.toEqual(doc);
    }
  });

  it('types the same formula from the alias, and from a node caret on the cell', () => {
    // The typing surface reads the inventory: the row gap, the token's own
    // start and a node caret on the cell are one place, so they type one
    // formula. Before the migration the alias threw ("caret normalization
    // failed") on the very pixel the station typed fine.
    const from = (caret: Caret): string =>
      JSON.stringify(envelopeOf(typeToken({ ...initSession(doc), caret }, { t: 'divide' } as never, { coalesce: false })).root);
    const canonical = from(tk([0, 0], 0));
    expect(from(rw([0], 0))).toBe(canonical);
    expect(from(nd([0, 0]))).toBe(canonical);
  });
});

describe('the floor rules of the model', () => {
  it('gives a glyph cell and a unit label no station of their own', () => {
    const glyphs = stations(env(expr(num(5), glyph('*'), sym('a'))));
    expect(glyphs.stations.every((s) => s.caret.kind !== 'node')).toBe(true);
    const labels = stations(env(expr(num(230), unit(null, 'V'))));
    expect(labels.stations.every((s) => !(s.caret.kind === 'token' && s.caret.path[0] === 1))).toBe(true);
  });

  it('crosses a bare function head instead of diving into its empty row', () => {
    const inv = stations(env(expr({ type: 'fn', name: 'sin', args: [], close: false }, sym('x'))));
    const start = inv.stationOf(rw([], 0));
    expect(start?.next).toBe(inv.stationOf(tk([1], 0))?.id);
  });

  it('gives the empty formula exactly one station', () => {
    const inv = stations({ v: 2, root: null });
    expect(inv.stations).toHaveLength(1);
    expect(inv.stations[0].caret).toEqual({ kind: 'empty' });
    expect(inv.stations[0].spot.kind).toBe('void');
  });

  it('classifies every station as one typing station', () => {
    for (const [name, doc] of CORPUS) {
      for (const station of stations(doc).stations) {
        expect(['tok', 'seam', 'after', 'void'], `${name}: ${show(station.caret)}`).toContain(station.spot.kind);
      }
    }
  });

  it('carries the typing station the caret’s shape cannot express', () => {
    // A flank is a token's neighbour as a WHOLE: the spot says so, which is
    // what lets the policy wrap a typed cell directly against the structure.
    const inv = stations(env(expr(fn('sin', sym('x')))));
    const flank = inv.stationOf(nd([0], 'right'));
    expect(flank?.spot).toEqual({ kind: 'after', path: [0], before: false });
    const before = inv.stationOf(nd([0], 'left'));
    expect(before?.spot).toEqual({ kind: 'after', path: [0], before: true });
  });
});

// ——— What the walk buys ———
//
// `resolveMove` is a lookup in this inventory, so a reader cannot disagree with
// it any more. These pins are the differences the migration PRODUCED, each one
// a spot that used to be two rest-states (a press that painted in place) or a
// state only one direction could reach. They are behaviour now: reverting any
// of them is a red test.

describe('the walk is the inventory', () => {
  it('only ever lands on a station, spelled one way', () => {
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        for (const dir of ['left', 'right', 'up', 'down'] as const) {
          const target = resolveMove(doc, station.caret, dir);
          if (target === null) continue;
          const seat = inv.stationOf(target);
          expect(seat, `${name}: ${show(station.caret)} ${dir} → ${show(target)} addresses no place`).not.toBeNull();
          // the canonical spelling: never a second way to write the same place
          expect(seat?.caret, `${name}: ${show(station.caret)} ${dir === 'left' ? '←' : dir === 'right' ? '→' : dir === 'up' ? '↑' : '↓'} landed on an alias`).toEqual(target);
        }
      }
    }
  });

  it('moves an alias exactly like the station it resolves onto', () => {
    // The two carets paint on one spot, so they must never walk differently —
    // that is what made a click, a seeded state and an arrow disagree.
    const cases: readonly (readonly [string, Envelope, Caret, Caret])[] = [
      ['a legal seam', env(expr(num(5), sym('a'))), rw([], 1), tk([0], 1)],
      ['a call border', env(expr(fn('sin', sym('x')), glyph('+'), sym('y'))), rw([0], 1), tk([0, 0], 1)],
      ['a flush power base', env(expr(num(5), glyph('+'), pow(sym('x'), num(2)))), rw([], 2), tk([2, 'base'], 0)],
      ['a node caret on a token', env(expr(num(5), sym('a'))), nd([0]), tk([0], 0)],
      ['a paren span border', env(expr(num(5), expr(glyph('('), sym('a'), glyph(')')))), rw([1], 0), tk([0], 1)],
    ];
    for (const [name, doc, alias, station] of cases) {
      for (const dir of ['left', 'right', 'up', 'down'] as const) {
        expect(resolveMove(doc, alias, dir), `${name}: alias vs station, ${dir}`).toEqual(
          resolveMove(doc, station, dir),
        );
      }
    }
  });
});

describe('the spots the migration fixed', () => {
  it('merges a structure’s edge station with the row gap on its pixel', () => {
    // `sin(x)|+y` and `1/2|+x` used to hold TWO states between the structure
    // and the glyph: → at the flank stayed put and changed state. One pixel,
    // one station — the flank — and the press moves on.
    const call = stations(env(expr(fn('sin', sym('x')), glyph('+'), sym('y'))));
    expect(seat(call, rw([], 1))).toBe('nd[0]:right');
    expect(call.stations.some((s) => s.caret.kind === 'row' && s.caret.index === 1)).toBe(false);
    const fraction = stations(env(expr(frac(num(1), num(2)), glyph('+'), sym('x'))));
    expect(seat(fraction, rw([], 1))).toBe('nd[0]:right');
  });

  it('walks a nested call’s fences in both directions', () => {
    // The old walk dived straight through to the argument; the pre-/post-fence
    // spots are pixels a press must be able to rest on.
    const e = env(fn('sin', fn('cos', sym('x'))));
    const inv = stations(e);
    expect(inv.stations[inv.stationOf(tk([0, 0], 0))?.prev ?? 0].caret).toEqual(nd([0], 'left'));
    expect(inv.stations[inv.stationOf(tk([0, 0], 1))?.next ?? 0].caret).toEqual(nd([0], 'right'));
    expect(resolveMove(e, nd([], 'left'), 'right')).toEqual(nd([0], 'left'));
    expect(resolveMove(e, nd([], 'right'), 'left')).toEqual(nd([0], 'right'));
  });

  it('reaches a fenced power’s exponent from beside the power', () => {
    // The power's left flank IS its base row's boundary, so it inherits the
    // base slot's vertical edge: ↑ from beside a fenced base reaches the exp.
    const e = env(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2)));
    expect(resolveMove(e, nd([], 'left'), 'up')).toEqual(tk(['exp'], 1));
  });

  it('gives a paren span no border of its own', () => {
    // The span's left border IS the boundary between `5` and `(`: the span's
    // own row junction is an alias of that boundary, so the walk does not stop
    // twice on one pixel.
    const e = env(expr(num(5), expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))));
    const inv = stations(e);
    expect(seat(inv, rw([1], 0))).toBe('tk[0]@1');
    expect(seat(inv, rw([1], 5))).toBe('rw[]#2');
  });

  it('keeps both flanks of an illegal split, in both directions', () => {
    // The red seam marker is drawn WIDE: its two flanks are two pixels, so the
    // right cell's offset 0 survives (the walk used to reach it from one side
    // only, aliasing it onto the left cell's end from the other).
    const e = env(expr(num(12), num(34)));
    expect(resolveMove(e, tk([0], 2), 'right')).toEqual(tk([1], 0));
    expect(resolveMove(e, tk([1], 0), 'left')).toEqual(tk([0], 2));
    // Every character boundary is a place: 12's three, 34's three.
    expect(stations(e).stations).toHaveLength(6);
  });

  it('lets a pending cell own the row border it stands at', () => {
    // `sin(□)`: the □ is drawn where the argument goes and no gap follows it
    // before the fence, so the row's trailing border IS the void.
    const e = env(expr(fn('sin', null), glyph('*'), num(5)));
    const inv = stations(e);
    expect(seat(inv, rw([0], 1))).toBe('rw[0]#0');
    expect(resolveMove(e, rw([0], 0), 'right')).toEqual(nd([0], 'right'));
    expect(resolveMove(e, nd([0], 'right'), 'left')).toEqual(rw([0], 0));
  });

  it('keeps the gap after a flush structure as a station of its own', () => {
    // `x²|+4`: the exponent's end is on the script line, the gap sits on the
    // baseline beside the `+` — the deletion rules fire from it, so the walk
    // rests there before crossing the separator.
    const e = env(expr(pow(sym('b'), num(2)), glyph('+'), num(4)));
    expect(resolveMove(e, tk([0, 'exp'], 1), 'right')).toEqual(rw([], 1));
    expect(resolveMove(e, rw([], 1), 'right')).toEqual(tk([2], 0));
  });

  it('crosses a bare head into the gap beside it, from either side', () => {
    // A head owns no interior, so its two sides are stations: the row gap in
    // front (a glyph is drawn there) and the next cell's own start behind.
    const e = env(expr(num(2), glyph('*'), { type: 'fn', name: 'sin', args: [], close: false }));
    expect(resolveMove(e, tk([0], 1), 'right')).toEqual(rw([], 2));
    expect(resolveMove(e, rw([], 2), 'left')).toEqual(tk([0], 1));
  });

  it('lets a stacked line leave the structure on both sides', () => {
    // Ruled: a line end that goes nowhere is a dead end no reader can explain.
    const e = env(expr(frac(num(1), num(2)), glyph('+'), sym('x')));
    expect(resolveMove(e, tk([0, 'den'], 0), 'left')).toEqual(nd([0], 'left'));
    expect(resolveMove(e, tk([0, 'den'], 1), 'right')).toEqual(nd([0], 'right'));
  });

  it('keeps the pow placeholder rule intact while the structure is legal', () => {
    // Regression guard for the model change above: deleting into an empty base
    // still leaves the □ station (`5+x|²` → BS → `5+□²` → BS → `5+2`).
    const e = env(expr(num(5), glyph('+'), pow(null, num(2))));
    expect(seat(stations(e), sl([2], 'base'))).toBe('sl[2].base');
    // … and that pixel holds ONE station. The □'s box is drawn flush with the
    // power's own left edge, so a flank beside it would be a second state on one
    // pixel (measured live: both at x≈71, one tall, one small). The box wins.
    expect(stations(e).stations.some((s) => s.paint === 'flank')).toBe(false);
  });
});

// ——— The typing surface is the inventory ———
//
// The migration's acceptance property, asserted rather than described: a key
// typed at a station leaves the caret on a place of the result, and every
// spelling of one place types one formula. A reader that still derived its
// station from the caret's SHAPE would fail both halves — the failure family
// this arc exists to delete.

describe('the typing surface reads the inventory', () => {
  const TYPING_CORPUS = CORPUS.filter(([, doc]) => storable(doc));

  const KEYS: readonly (readonly [string, TypedToken])[] = [
    ['7', { t: 'leaf', node: { type: 'num', value: 7 } }],
    ['a', { t: 'leaf', node: { type: 'sym', name: 'a' } }],
    ['.', { t: 'dot' }],
    ['+', { t: 'operator', fn: 'add' }],
    ['/', { t: 'divide' }],
    ['^', { t: 'pow' }],
    ['(', { t: 'groupOpen' }],
    [')', { t: 'groupClose' }],
    [',', { t: 'comma' }],
    ['space', { t: 'space' }],
    ['=', { t: 'assign' }],
  ];

  /** The carets that spell one place: the station's own, plus the spellings a
   *  host or an old reader can hand in for the SAME place — the row gap on the
   *  boundary it is, and a node caret on the cell it belongs to. A token's
   *  interior offsets and an illegal split's two faces have no second spelling
   *  (they are places of their own), so nothing is added there. */
  const spellings = (station: Inventory['stations'][number]): Caret[] => {
    const out: Caret[] = [station.caret];
    if (station.bounds !== undefined && station.caret.kind === 'token' && station.caret.label === undefined) {
      out.push({ kind: 'row', path: station.bounds.path, index: station.bounds.index });
      // A node caret paints at its node's LEFT edge, so it spells the station
      // only where the station IS the cell's start (a token's end has no node
      // spelling: the `side` field is a whole-structure border, refused on a
      // leaf by the contract).
      if (station.caret.index === 0) out.push({ kind: 'node', path: [...station.bounds.path, station.bounds.index] });
    }
    return out.filter((caret, i, all) => all.findIndex((c) => JSON.stringify(c) === JSON.stringify(caret)) === i);
  };

  it('leaves the caret on a place of the result, for every key at every station', () => {
    expect(TYPING_CORPUS.length).toBeGreaterThanOrEqual(CORPUS.length - 1);
    for (const [name, doc] of TYPING_CORPUS) {
      for (const station of stations(doc).stations) {
        for (const [key, token] of KEYS) {
          let next;
          try {
            next = typeToken({ ...initSession(doc), caret: station.caret }, token, { coalesce: false });
          } catch (e) {
            throw new Error(`${name}: ${show(station.caret)} + ${key} threw: ${(e as Error).message}`);
          }
          const env2 = envelopeOf(next);
          const seat = stations(env2).stationOf(next.caret);
          expect(seat, `${name}: ${show(station.caret)} + ${key} left the caret at ${show(next.caret)}, which addresses no place`).not.toBeNull();
        }
      }
    }
  });

  it('types one formula from every spelling of one place', () => {
    for (const [name, doc] of TYPING_CORPUS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        const spine = spellings(station);
        if (spine.length < 2) continue;
        for (const [key, token] of KEYS) {
          const answers = spine.map((caret) => {
            const state = { ...initSession(doc), caret };
            const out = typeToken(state, token, { coalesce: false });
            // A rejected key hands the SAME state back (its caret keeps the
            // caller's spelling), so only an accepted key's caret is compared.
            return JSON.stringify({ root: envelopeOf(out).root, caret: out === state ? null : out.caret });
          });
          for (let i = 1; i < answers.length; i += 1) {
            expect(answers[i], `${name}: ${show(spine[0])} + ${key} vs ${show(spine[i])}`).toBe(answers[0]);
          }
        }
      }
    }
  });

  it('joins a letter into the symbol beside a number, from either spelling', () => {
    // The ruled reversal (N2): a same-type character joins the symbol, so `5|x`
    // plus `a` is `5ax` whatever spells the seam — the row gap, or the left
    // cell's own end (which is the station the walk rests on).
    const doc = env(expr(num(5), sym('x')));
    const letter: TypedToken = { t: 'leaf', node: { type: 'sym', name: 'a' } };
    const from = (caret: Caret): unknown =>
      envelopeOf(typeToken({ ...initSession(doc), caret }, letter, { coalesce: false })).root;
    const want = env(expr(num(5), sym('ax'))).root;
    expect(from({ kind: 'token', path: [0], index: 1 })).toEqual(want);
    expect(from({ kind: 'row', path: [], index: 1 })).toEqual(want);
    expect(from({ kind: 'node', path: [1] })).toEqual(want);
  });

  it('gives a token one edge a boundary for the ROW, and an illegal split two faces', () => {
    // A boundary whose right cell is a glyph has ONE station: the left token's
    // end, and that station is the row's (a structure key splices at the
    // boundary, never inside the cell). An ILLEGAL split has two faces and
    // neither is the row's.
    const legal = stations(env(expr(sym('a'), glyph('+'), num(2))));
    expect(seat(legal, tk([0], 1))).toBe('tk[0]@1');
    expect(legal.stationOf(tk([0], 1))?.bounds).toEqual({ path: [], index: 1 });
    // A still-illegal split (a name never takes a number) has two faces and
    // neither is the row's.
    const illegal = stations(env(expr(sym('x'), num(5))));
    expect(illegal.stationOf(tk([0], 1))?.bounds).toBeUndefined();
    expect(illegal.stationOf(tk([1], 0))?.bounds).toBeUndefined();
    // ... while x·y is a LICENSED product: ONE station, and it IS the row's.
    const licensed = stations(env(expr(sym('x'), sym('y'))));
    expect(licensed.stationOf(tk([0], 1))?.bounds).toEqual({ path: [], index: 1 });
    expect(licensed.stationOf(tk([1], 0))?.caret).toEqual(tk([0], 1));
  });
});
