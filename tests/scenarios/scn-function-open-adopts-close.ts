// The `(` press adopts a `)` that already stands to its right in the same
// keypress: inserting `sin(` before `1+2)` is `sin(1+2)`, never a bare head
// stranded next to a dangling glyph.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-open-adopts-close',
  rules: ['T5', 'T10'],
  note: '`|1+2)` + `sin(` → `sin(1+2)`: the head takes the waiting `)` and the span between them becomes the argument.',
  seed: { envelope: env(expr(num(1), glyph('+'), num(2), glyph(')'))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '('],
  expect: { envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2))))), caret: rw([0, 0], 0) },
  undoToSeed: true,
};
