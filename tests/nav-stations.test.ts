// The caret inventory of a flat row, walked station by station: one rest state
// per gap, every seam in both directions, each of them a distinct visual spot.
//
// The inventory is LAYOUT-driven, never grammar-driven. A glyph cell is one
// drawn character with no interior, so it owns no station: the seams on its two
// sides are the stations, and a press crosses it. Hand-typed nonsense walks
// exactly like a well-formed formula — `5++2` visits every gap (`5|+ +2`,
// `5+|+ 2`), never a glyph edge that paints on the seam the caret already holds.

import { describe, expect, it } from 'vitest';

import { asg, env, expr, fn, frac, glyph, nd, num, pow, rw, sub, sym, tk, unit } from '../demo/builders.js';
import { decideBackspace, resolveMove, type Caret } from '../src/engine/index.js';
import type { Envelope, NodeJson } from '../src/ast/index.js';

/** One direction of a walk: the carets the presses land on, `null` = no-op. */
const walk = (envelope: Envelope, from: Caret, dir: 'left' | 'right', steps: number): (Caret | null)[] => {
  const out: (Caret | null)[] = [];
  let caret = from;
  for (let i = 0; i < steps; i += 1) {
    const next = resolveMove(envelope, caret, dir);
    // the walk ends at a defined no-op: no target (null), or the same-state
    // clamp at the row/document edge — never a phantom extra station.
    if (next === null || JSON.stringify(next) === JSON.stringify(caret)) break;
    out.push(next);
    caret = next;
  }
  return out;
};

describe('the flat-row station inventory', () => {
  it('walks every gap of a hand-typed glyph run', () => {
    const e = env(expr(num(5), glyph('+'), glyph('+'), num(2)));
    expect(walk(e, tk([0], 0), 'right', 6)).toEqual([
      tk([0], 1), // the end of `5` — the seam in front of the first `+`
      rw([], 2), // crossing the first `+`: the seam between the two glyphs
      tk([3], 0), // crossing the second `+`: the seam in front of `2`
      tk([3], 1), // the end of `2` — the formula end, where the next press no-ops
    ]);
  });

  it('walks the same gaps walking left', () => {
    const e = env(expr(num(5), glyph('+'), glyph('+'), num(2)));
    expect(walk(e, tk([3], 1), 'left', 6)).toEqual([tk([3], 0), rw([], 2), tk([0], 1), tk([0], 0)]);
  });

  it('never rests on a glyph cell, from either side', () => {
    // A radicand of the quadratic shape: a leading power, then glyph operators.
    const e = env(expr(pow(sym('b'), num(2)), glyph('+'), glyph('-'), num(4), glyph('*'), sym('a')));
    for (const from of [rw([], 0), tk([5], 0), tk([0, 'base'], 0)] as const) {
      for (const dir of ['left', 'right'] as const) {
        for (const caret of walk(e, from, dir, 8)) {
          const onGlyph =
            caret !== null &&
            caret.kind === 'node' &&
            caret.side === undefined &&
            (JSON.stringify(caret.path) === JSON.stringify([1]) ||
              JSON.stringify(caret.path) === JSON.stringify([2]) ||
              JSON.stringify(caret.path) === JSON.stringify([4]));
          expect(onGlyph, `${dir} from ${JSON.stringify(from)} rested on a glyph`).toBe(false);
        }
      }
    }
  });

  it('rests at the row border seam past a trailing glyph', () => {
    const e = env(expr(num(2), glyph('+')));
    // the seam past the `+` IS the row's end, and the next press no-ops there
    expect(walk(e, tk([0], 1), 'right', 3)).toEqual([rw([], 2)]);
  });
});

// The other half of "a glyph cell owns no station": movement never lands on one,
// but a click or a seeded state may still carry a side-less `node` caret there —
// and it paints on the seam IN FRONT of the glyph (the recorded flag log has the
// same x to the last decimal). One pixel, one answer: the key at that caret runs
// the seam's rules, never the glyph under the caret.
describe('a seeded glyph caret answers as the seam in front of it', () => {
  const docs: [string, Envelope, number[]][] = [
    ['hand-typed run', env(expr(num(5), glyph('+'), glyph('+'), num(2))), [1, 2]],
    ['radicand with a leading power', env(expr(pow(sym('b'), num(2)), glyph('+'), glyph('-'), num(4), glyph('*'), sym('a'))), [1, 2, 4]],
    ['fraction then glyph', env(expr(frac(num(1), num(2)), glyph('+'), num(3))), [1]],
  ];

  for (const [name, e, glyphCells] of docs) {
    it(`answers like the seam in front of it, at ${name}`, () => {
      for (const cell of glyphCells) {
        const seam = decideBackspace(e, rw([], cell));
        const onGlyph = decideBackspace(e, nd([cell]));
        expect({ kind: onGlyph.kind, ops: onGlyph.ops }, `BS on glyph cell ${cell}`).toEqual({
          kind: seam.kind,
          ops: seam.ops,
        });
      }
    });
  }

  it('arms the D5 highlight at the seam right after a fenceless structure', () => {
    // the bucket-3 shape: the glyph cell sits immediately after the power
    const e = env(expr(pow(sym('b'), num(2)), glyph('+'), glyph('-'), num(4)));
    expect(decideBackspace(e, nd([1])).kind).toBe('highlight');
    // and the same key one cell further in is the ordinary left-consume
    expect(decideBackspace(e, nd([2])).kind).not.toBe('highlight');
  });
});

// A station is a DRAWN spot: an entry rests on ink — never on a slot that
// renders nothing, and never on an edge the cell's own rule has retired.
describe('the entry station is a drawn spot', () => {
  it('crosses a bare unit label — no in-label station, and never its empty value slot', () => {
    // `E = 2·m`: the label is ATOMIC, so the `*` and the label are two drawn
    // spots with a gap between them, and the label itself owns none. A press
    // crosses it whole; the empty value slot is never a station.
    const e = env(asg(expr(sym('E')), expr(num(2), glyph('*'), unit(null, 'm'))));
    expect(walk(e, tk(['rhs', 0], 1), 'right', 3)).toEqual([rw(['rhs'], 2), rw(['rhs'], 3)]);
    expect(walk(e, rw(['rhs'], 3), 'left', 3)).toEqual([rw(['rhs'], 2), tk(['rhs', 0], 1), tk(['rhs', 0], 0)]);
  });

  it('crosses an open head beside a glyph instead of resting on its edge', () => {
    // T5: the head owns no interior, so it is CROSSED — which makes the drawn
    // gap on each of its sides a station. The gap in front of it (a `*` is
    // drawn to its left) used to be reachable from one direction only: ← out
    // of the after-head seam landed on it, while → from the number stepped over
    // it straight to the seam behind. One place, both directions.
    const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };
    const e = env(expr(num(2), glyph('*'), openSin));
    expect(walk(e, tk([0], 1), 'right', 4)).toEqual([rw([], 2), rw([], 3)]);
    expect(walk(e, rw([], 3), 'left', 4)).toEqual([rw([], 2), tk([0], 1), tk([0], 0)]);
  });

  it('exits a closed call onto its after-call gap beside a glyph', () => {
    // The post-fence station and the after-call gap are ONE place: the call's
    // right flank. They used to be two states on that pixel, so the press from
    // the flank stayed put and changed state (a dead press). One station now,
    // and the press crosses the glyph.
    const e = env(expr(fn('sin', sym('y')), glyph('*'), num(2)));
    expect(walk(e, tk([0, 0], 1), 'right', 4)).toEqual([nd([0], 'right'), tk([2], 0), tk([2], 1)]);
  });
});

// A no-memory vertical arrival rests at the END of the target region's content;
// when that content ends WITH a structure, the rest is the seam AFTER it.
describe('the vertical arrival station', () => {
  it('lands after a denominator that ends in a subscript', () => {
    const e = env(frac(num(1), expr(num(2), sub('L', '0'))));
    expect(resolveMove(e, tk(['num'], 1), 'down')).toEqual(rw(['den'], 2));
  });
});


describe('a slot-entered structure owns the flank in front of it (the `=` gap)', () => {
  it('`x = 1/2`: the rhs is entered THROUGH the fraction\'s flank, so the denominator\'s left end is not a wall', () => {
    // The `=` is drawn between the assign's two slots, so the rhs is entered from
    // OUTSIDE its content: the fraction's left flank (the pixel right of the `=`)
    // is a station of its own — the same place a lone fraction has at the
    // document edge. Without it the denominator's left end noops and there is
    // nothing between the `=` and the fraction.
    const e = env(asg(sym('x'), frac(num(1), num(2))));
    const entry = nd(['rhs'], 'left');
    // → from the lhs end reaches the entrance, then the numerator's start
    expect(walk(e, tk(['lhs'], 1), 'right', 3)).toEqual([entry, tk(['rhs', 'num'], 0), tk(['rhs', 'num'], 1)]);
    // ← from the denominator's start climbs out through it, never a dead end
    expect(walk(e, tk(['rhs', 'den'], 0), 'left', 3)).toEqual([entry, tk(['lhs'], 1), tk(['lhs'], 0)]);
    // ← from the numerator's start is the same entrance (the structure's own edge)
    expect(resolveMove(e, tk(['rhs', 'num'], 0), 'left')).toEqual(entry);
    // and the entrance paints at the fraction's left edge: one station, one stop
    expect(walk(e, tk(['rhs', 'den'], 1), 'left', 2)).toEqual([tk(['rhs', 'den'], 0), entry]);
  });
});
