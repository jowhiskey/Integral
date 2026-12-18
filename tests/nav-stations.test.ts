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
  it('enters a valueless unit at its label, never its empty value slot', () => {
    // `E = 2·m`: the bare label is the whole unit, so the → entry crosses the
    // `*` into the label's start — the mirror of the ruled ←.
    const e = env(asg(expr(sym('E')), expr(num(2), glyph('*'), unit(null, 'm'))));
    expect(walk(e, tk(['rhs', 0], 1), 'right', 2)).toEqual([tk(['rhs', 2], 0), tk(['rhs', 2], 1)]);
    expect(walk(e, tk(['rhs', 2], 0), 'left', 2)).toEqual([tk(['rhs', 0], 1), tk(['rhs', 0], 0)]);
  });

  it('crosses an open head beside a glyph instead of resting on its edge', () => {
    // T5: the head's single station is the row gap AFTER it. A glyph zone on its
    // left is crossed — no left flank on the head, never inside its args row.
    const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };
    const e = env(expr(num(2), glyph('*'), openSin));
    expect(walk(e, tk([0], 1), 'right', 3)).toEqual([rw([], 3)]);
    expect(walk(e, rw([], 3), 'left', 3)).toEqual([rw([], 2), tk([0], 1), tk([0], 0)]);
  });

  it('exits a closed call onto its after-call gap beside a glyph', () => {
    const e = env(expr(fn('sin', sym('y')), glyph('*'), num(2)));
    expect(walk(e, tk([0, 0], 1), 'right', 4)).toEqual([
      nd([0], 'right'), // the post-fence station
      rw([], 1), // the after-call gap: the operand boundary, not a dead press
      tk([2], 0),
      tk([2], 1),
    ]);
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

// The value/label seam of a unit is ONE station whatever shape the value has:
// a row value's own end is the seam's twin (the same pixel, the same height),
// so the walk never rests on both — `1−5| m` then `1−5|m` was the flagged
// double station (1.9 px apart, nothing but the label channel between them).
describe('a row-valued unit keeps one value/label seam', () => {
  const rowValue = () => env(expr(unit(expr(num(1), glyph('-'), num(5)), 'm')));

  it('steps from the value’s last interior onto the seam, then the label', () => {
    const e = rowValue();
    expect(walk(e, tk([0, 'value', 2], 0), 'right', 4)).toEqual([
      tk([0], 0), // the seam itself (the label's offset 0) — no value-end rest
      tk([0], 1), // the label's end: the formula end, where the next press no-ops
    ]);
  });

  it('and back: the seam steps into the value’s last interior, not its end', () => {
    const e = rowValue();
    expect(walk(e, tk([0], 0), 'left', 3)).toEqual([
      tk([0, 'value', 2], 0), // the `5`'s left edge
      tk([0, 'value', 0], 1), // crossing the `−`: the `1`'s right edge
      tk([0, 'value', 0], 0), // the formula start
    ]);
  });

  it('a value-end caret (a typing artifact) still steps past the seam', () => {
    // the seam's twin is a legal caret — the typer leaves the value's end
    // behind — but the walk never makes it a second rest.
    const e = rowValue();
    expect(walk(e, tk([0, 'value', 2], 1), 'right', 2)).toEqual([tk([0], 1)]);
  });
});
