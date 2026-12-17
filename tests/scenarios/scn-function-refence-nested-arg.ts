// A close fence typed inside a call that is ITSELF a direct argument of another
// call has no row to spill into: an fn args row holds argument nodes, never flat
// cells. The `)` therefore closes nothing new — and the key is not dead either:
// the caret leaves the call for its after-call station (the parent's gap).
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-refence-nested-arg',
  rules: ['T5'],
  note: '`max(sin(1+2|+3),4)` + `)` — a closed call standing as a direct argument of another call has no expr row to spill into, so the tree stays and only the caret moves: the call\'s own after-call gap, nothing swallowed.',
  seed: {
    envelope: env(
      expr(fn('max', fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))), num(4))),
    ),
    caret: rw([0, 0, 0], 3),
  },
  keys: [')'],
  expect: {
    envelope: env(
      expr(fn('max', fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))), num(4))),
    ),
    caret: rw([0], 1),
  },
  undoToSeed: false, // the tree is unchanged: a caret-only move, no undo unit
};
