// The unfence and the adopt meet in one keypress: deleting the close fence would
// leave a bare head beside a `)` glyph still standing in the row — a state that
// cannot exist — so the call takes that `)` right back, and what it fences is the
// content the freed span put there.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-adopts-close',
  rules: ['T5', 'D7'],
  note: '`sin(□)×|5+3)` loses the `×`, then its `)` — and comes back as `sin(|5+3)`: the head adopts the dangling `)` instead of painting a seam beside it, and the caret lands at the adopted argument start.',
  seed: { envelope: env(expr(fn('sin', null), glyph('*'), num(5), glyph('+'), num(3), glyph(')'))), caret: rw([], 2) },
  keys: ['Backspace', 'Backspace'],
  expect: { envelope: env(expr(fn('sin', expr(num(5), glyph('+'), num(3))))), caret: rw([0, 0], 0) },
  undoToSeed: true,
};
