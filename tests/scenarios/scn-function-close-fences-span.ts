// A `)` typed later fences in whatever stands between the call's open paren and
// the paren: `sin(` plus `5+3` plus `)` IS `sin(5+3)`.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-close-fences-span',
  rules: ['T5'],
  note: 'A `)` typed after the call adopts the span it fences as the argument: `sin(|5+3` + `)` → `sin(5+3)` with the caret after the call.',
  seed: { envelope: env(expr(num(5), glyph('+'), num(3))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '(', ')'],
  expect: { envelope: env(expr(fn('sin', expr(num(5), glyph('+'), num(3))))), caret: rw([], 1) },
  undoToSeed: true,
};
