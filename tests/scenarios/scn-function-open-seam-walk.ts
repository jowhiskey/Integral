// A bare head owns NO station of its own interior: its single station is the
// parent row's gap after the head. A horizontal walk crosses the cell — into it
// from either side rests on that seam, never inside an empty argument row.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-open-seam-walk',
  rules: ['T5'],
  note: 'In `sin(<seam>1+2` the caret crosses the head gap → seam → `1` and back to the seam: the head contributes exactly one station.',
  seed: { envelope: env(expr(openSin, num(1), glyph('+'), num(2))), caret: rw([], 0) },
  keys: ['ArrowRight', 'ArrowRight', 'ArrowLeft'],
  expect: { envelope: env(expr(openSin, num(1), glyph('+'), num(2))), caret: rw([], 1) },
  undoToSeed: false, // pure navigation: arrow moves are not undo units
};
