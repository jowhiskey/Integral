// The whole hand-typed order: `sin(` closes at once when nothing stands right,
// the argument fills from the caret, and the `)` the user types at the end
// leaves the completed call instead of becoming a glyph cell inside it.
import { EMPTY, env, expr, fn, num, rw } from '../../demo/builders.js';
import { frac } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-typed-argument',
  rules: ['T5', 'T6', 'T7'],
  note: '`s i n ( 1 / 2 )` typed by hand is `sin(1/2)`: the trailing `)` leaves the already-closed call, caret after it.',
  seed: { envelope: env(null), caret: EMPTY },
  keys: ['s', 'i', 'n', '(', '1', '/', '2', ')'],
  expect: {
    envelope: env(expr(fn('sin', expr(frac(expr(num(1)), expr(num(2))))))),
    caret: rw([], 1),
  },
  undoToSeed: true,
};
