// Click → caret against the same station inventory the arrow walk uses: a
// glyph cell owns no station, so a click on it resolves to the gap on its
// clicked half. The flagged case: a click in the void RIGHT of a formula that
// ends in an operator snapped to the trailing glyph cell and landed on the gap
// in FRONT of it (between the last operand and the operator) — the one position
// the arrow keys deliberately skipped. The formula's own end seam is the
// station there.
import { describe, expect, it } from 'vitest';

import { env, expr, fn, glyph, num, pow, sub, sym } from '../demo/builders.js';
import { caretFromHit } from '../src/editor/index.js';
import type { ClickHit } from '../src/editor/index.js';

const click = (path: (string | number)[], fraction: number): ClickHit => ({
  kind: 'node',
  path: path as never,
  fraction,
});

describe('click on a glyph cell resolves to a neighbouring gap', () => {
  it('lands on the formula end when the formula ends in an operator', () => {
    const e = env(expr(num(5), glyph('*'), sub('x', '2'), glyph('+')));
    // the void right of the formula, snapped to the trailing `+` cell
    expect(caretFromHit(e, click([3], 1.4))).toEqual({ kind: 'row', path: [], index: 4 });
    // the glyph's left half keeps the gap in front of it
    expect(caretFromHit(e, click([3], 0.2))).toEqual({ kind: 'row', path: [], index: 3 });
  });

  it('lands on the formula end past a trailing power', () => {
    const e = env(expr(num(5), glyph('*'), pow(expr(sym('x')), expr(num(2)))));
    expect(caretFromHit(e, click([2], 1.4))).toEqual({ kind: 'row', path: [], index: 3 });
  });
});

describe('a gap carrier seats the gap it paints', () => {
  const gapHit = (index: number, oneStation: boolean, fraction: number): ClickHit => ({
    kind: 'seamGap',
    path: [],
    index,
    oneStation,
    fraction,
  });

  it('a LEGAL gap seats its one station — the left cell exit — on either half', () => {
    const e = env(expr(num(5), sym('a')));
    const station = { kind: 'token', path: [0], index: 1 };
    expect(caretFromHit(e, gapHit(1, true, 0.1))).toEqual(station);
    expect(caretFromHit(e, gapHit(1, true, 0.9))).toEqual(station);
  });

  it('a STRUCTURE-left legal gap still seats the structure content end — the known-open twin', () => {
    // `sin(x)|y`: the engine keeps TWO states across this gap (chunk 1 known
    // open: the call's content end inside the parens, the `y` entry at the
    // gap), so the click seats the left one. Pinned as it is, not as designed.
    const e = env(expr(fn('sin', expr(sym('x'))), sym('y')));
    expect(caretFromHit(e, gapHit(1, true, 0.5))).toEqual({ kind: 'token', path: [0, 0, 0], index: 1 });
  });

  it('an ILLEGAL seam seats the nearer flank by half', () => {
    const e = env(expr(sym('a'), sym('b')));
    expect(caretFromHit(e, gapHit(1, false, 0.1))).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(caretFromHit(e, gapHit(1, false, 0.9))).toEqual({ kind: 'token', path: [1], index: 0 });
  });
});
