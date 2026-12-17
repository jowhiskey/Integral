// The caret inventory of a flat row, walked station by station: one rest state
// per gap, every seam in both directions, each of them a distinct visual spot.
//
// The inventory is LAYOUT-driven, never grammar-driven. A glyph cell is one
// drawn character with no interior, so it owns no station: the seams on its two
// sides are the stations, and a press crosses it. Hand-typed nonsense walks
// exactly like a well-formed formula — `5++2` visits every gap (`5|+ +2`,
// `5+|+ 2`), never a glyph edge that paints on the seam the caret already holds.

import { describe, expect, it } from 'vitest';

import { env, expr, frac, glyph, nd, num, pow, rw, sym, tk } from '../demo/builders.js';
import { decideBackspace, resolveMove, type Caret } from '../src/engine/index.js';
import type { Envelope } from '../src/ast/index.js';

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
