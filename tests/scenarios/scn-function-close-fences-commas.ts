// A fenced span splits on its own top-level commas: what a `)` fences in
// becomes the call's argument list, not one argument containing a comma glyph.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-close-fences-commas',
  rules: ['T5'],
  note: '`sin(` typed before `1,2` and closed with `)` is `sin(1,2)` — two arguments, one call.',
  seed: { envelope: env(expr(num(1), glyph(','), num(2))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '(', ')'],
  expect: { envelope: env(expr(fn('sin', expr(num(1)), expr(num(2))))), caret: rw([], 1) },
  undoToSeed: true,
};
