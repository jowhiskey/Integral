// The `)` fences AT THE CARET — so the user who wants the content in the call
// moves there first. Same seed and same `sin(` as the empty-span pin: only the
// caret position differs, and that is what decides the argument span.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-close-fences-at-caret',
  rules: ['T5'],
  note: '`sin(<seam>5+3` with the caret walked after the `3` + `)` → `sin(5+3)`: the span is what stands between the head and the caret.',
  seed: { envelope: env(expr(num(5), glyph('+'), num(3))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '(', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', ')'],
  expect: { envelope: env(expr(fn('sin', expr(num(5), glyph('+'), num(3))))), caret: rw([], 1) },
  undoToSeed: true,
};
