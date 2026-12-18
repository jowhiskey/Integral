// Click → caret against the same station inventory the arrow walk uses: a
// glyph cell owns no station, so a click on it resolves to the gap on its
// clicked half. The flagged case: a click in the void RIGHT of a formula that
// ends in an operator snapped to the trailing glyph cell and landed on the gap
// in FRONT of it (between the last operand and the operator) — the one position
// the arrow keys deliberately skipped. The formula's own end seam is the
// station there.
import { describe, expect, it } from 'vitest';

import { env, expr, glyph, num, pow, sub, sym } from '../demo/builders.js';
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
