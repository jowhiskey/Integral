// A bare head owns NO station of its own interior: it is CROSSED, so the drawn
// gap on each of its sides is a station — the parent row's gap in front of it,
// and the next cell's own start behind it. Never inside its empty argument row.
import { env, expr, glyph, num, rw, tk } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-open-seam-walk',
  rules: ['T5'],
  note: 'In `sin(<seam>1+2` the caret crosses the head to the seam behind it (the `1`’s own start) → into `1` and back to that seam.',
  seed: { envelope: env(expr(openSin, num(1), glyph('+'), num(2))), caret: rw([], 0) },
  keys: ['ArrowRight', 'ArrowRight', 'ArrowLeft'],
  expect: { envelope: env(expr(openSin, num(1), glyph('+'), num(2))), caret: tk([1], 0) },
  undoToSeed: false, // pure navigation: arrow moves are not undo units
};
