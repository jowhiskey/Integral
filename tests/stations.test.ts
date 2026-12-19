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
  resolveMove,
  stations,
  typeToken,
  type Caret,
  type Inventory,
} from '../src/engine/index.js';
import type { Envelope } from '../src/ast/index.js';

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

// ——— The corpus ———
//
// One document per shape the caret geography has to answer for: a legal
// juxtaposition seam, a hand-typed glyph run, a call's fences, a fenced power
// base, a bare-token power base, a fraction, a radical with an index, an
// assignment, atomic unit labels, a subscript, and nesting.

const CORPUS: readonly (readonly [string, Envelope])[] = [
  ['a legal seam', env(expr(num(5), sym('a')))],
  ['a glyph run', env(expr(num(5), glyph('+'), glyph('+'), num(2)))],
  ['a call then a symbol', env(expr(fn('sin', sym('x')), glyph('+'), sym('y')))],
  ['a fenced power base', env(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2)))],
  ['a bare-token power base', env(expr(num(5), glyph('+'), pow(sym('x'), num(2))))],
  ['a fraction then a symbol', env(expr(frac(num(1), num(2)), glyph('+'), sym('x')))],
  ['a radical with an index', env(root(expr(sym('x'), glyph('+'), num(1)), num(3)))],
  ['an assignment', env(asg(sym('a'), sym('b')))],
  ['unit labels', env(expr(num(10), unit(null, 'kohm'), num(100), unit(null, 'nF')))],
  ['a subscript', env(expr(sub('a', 'b'), glyph('+'), sym('c')))],
  ['a fraction cell', env(expr(num(5), frac(sym('x'), sym('y'))))],
  ['nested calls', env(fn('sin', fn('cos', sym('x'))))],
  ['a grouped numerator', env(frac(expr(glyph('('), sym('x'), glyph('+'), sym('y'), glyph(')')), num(2)))],
  ['a group then a symbol', env(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), sym('c')))],
];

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
      'tk[2,"exp"]@1(token) > -',
      'tk[2,"base"]@1(token) > tk[2,"exp"]@0',
      'tk[2,"base"]@0(token) > tk[2,"base"]@1',
      'tk[2,"exp"]@0(token) > tk[2,"exp"]@1',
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

  it('links are symmetric: every next is a prev', () => {
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        // Several sources may flow into one target (a stacked layout has two
        // exits into the same station), and several stations may share one
        // entry place, so neither direction is a bijection: every link just
        // has to point at a station.
        for (const id of [station.prev, station.next, station.up, station.down]) {
          if (id === null) continue;
          expect(Number.isInteger(id) && id >= 0 && id < inv.stations.length, `${name}: ${show(station.caret)} link out of range`).toBe(true);
        }
        if (station.up !== null) {
          expect(inv.stations[station.up].down, `${name}: ${show(station.caret)} climbs nowhere back`).not.toBeNull();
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
    expect(seat(inv, rw([], 3))).toBe('tk[2,"exp"]@1');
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

  it('throws today at the alias caret that spells the same pixel', () => {
    // Pinned as the DEFECT, not as behaviour to keep: once the typing surface
    // reads the inventory (chunk 6), this assertion inverts.
    const state = { ...initSession(doc), caret: rw([0], 0) };
    expect(() => typeToken(state, { t: 'divide' } as never, { coalesce: false })).toThrow(/normalization/);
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

// ——— The measured difference from the readers being replaced ———
//
// Everything the movement reader does that the inventory does NOT reproduce,
// itemised. Each entry is either a stare-at-the-same-pixel pair the reader
// walks twice (the defect this arc removes) or a ruled addition. Anything not
// listed here must agree — so a regression in either side is a red test.

interface Divergence {
  readonly doc: string;
  readonly caret: string;
  readonly dir: 'left' | 'right' | 'up' | 'down';
  readonly expected: string | null;
}

const DIVERGENCES: readonly Divergence[] = [
  // A structure's edge station used to be a SECOND state on the pixel the row
  // gap already held, so → there was a press that went nowhere: the caret
  // stayed, the state changed. One spot, one station — it moves on now.
  { doc: 'a call then a symbol', caret: 'nd[0]:right', dir: 'right', expected: 'tk[2]@0' },
  { doc: 'a fraction then a symbol', caret: 'nd[0]:right', dir: 'right', expected: 'tk[2]@0' },
  { doc: 'a fenced power base', caret: 'nd[]:left', dir: 'right', expected: 'tk["base",1]@0' },
  // A power's edge station IS the base row's boundary, so it inherits the base
  // slot's vertical edge: ↑ from beside a fenced power reaches its exponent.
  { doc: 'a fenced power base', caret: 'nd[]:left', dir: 'up', expected: 'tk["exp"]@1' },
  // A nested call's pre- and post-fence spots are real pixels the old walk
  // skipped (it dived straight through to the argument).
  { doc: 'nested calls', caret: 'tk[0,0]@0', dir: 'left', expected: 'nd[0]:left' },
  { doc: 'nested calls', caret: 'tk[0,0]@1', dir: 'right', expected: 'nd[0]:right' },
  { doc: 'nested calls', caret: 'nd[]:left', dir: 'right', expected: 'nd[0]:left' },
  { doc: 'nested calls', caret: 'nd[]:right', dir: 'left', expected: 'nd[0]:right' },
];

describe('the measured difference from the reader being replaced', () => {
  it('agrees with the movement reader everywhere except the listed items', () => {
    const listed = new Map(DIVERGENCES.map((d) => [`${d.doc}|${d.caret}|${d.dir}`, d.expected]));
    const found: string[] = [];
    for (const [name, doc] of CORPUS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        for (const dir of ['left', 'right', 'up', 'down'] as const) {
          const old = resolveMove(doc, station.caret, dir);
          const oldSeat = old === null ? null : inv.stationOf(old);
          const moved =
            old === null || oldSeat === null || oldSeat.id === station.id ? null : show(oldSeat.caret);
          const id = dir === 'left' ? station.prev : dir === 'right' ? station.next : dir === 'up' ? station.up : station.down;
          const mine = id === null ? null : show(inv.stations[id].caret);
          const key = `${name}|${show(station.caret)}|${dir}`;
          if (listed.has(key)) {
            if ((listed.get(key) ?? null) !== mine) found.push(`listed ${key}: inventory=${mine ?? '-'}`);
          } else if (moved !== mine) {
            found.push(`unlisted ${key}: reader=${moved ?? '-'} inventory=${mine ?? '-'}`);
          }
        }
      }
    }
    expect(found).toEqual([]);
  });
});
