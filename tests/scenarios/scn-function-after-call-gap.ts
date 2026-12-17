// The gap between a call and the next cell IS a station — the call's after-call
// station. It is legal to stand there and to type there, so a neighbour that
// owns no station of its own (a glyph cell) must not be stepped over.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-after-call-gap',
  rules: ['T5', 'OA-visual-trumps'],
  note: '`sin(□)|*5+3)` is a station: out of the □, → rests on the gap before the `*`, → again crosses the glyph, and ← comes back to the same gap.',
  seed: { envelope: env(expr(fn('sin', null), glyph('*'), num(5), glyph('+'), num(3), glyph(')'))), caret: rw([0], 0) },
  keys: ['ArrowRight', 'ArrowRight', 'ArrowLeft'],
  expect: { envelope: env(expr(fn('sin', null), glyph('*'), num(5), glyph('+'), num(3), glyph(')'))), caret: rw([], 1) },
  undoToSeed: false, // pure navigation: arrow moves are not undo units
};
