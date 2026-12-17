// A deletion that leaves a function name directly before a `(` glyph hands the
// span to the call — the adjacency rule holds however it arises.
import { env, expr, fn, glyph, num, rw, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-glyph-death-call',
  rules: ['T5', 'D1'],
  note: '`sin+(5)` minus the `+` is `sin(5)` — the paren span becomes the argument.',
  seed: { envelope: env(expr(sym('sin'), glyph('+'), glyph('('), num(5), glyph(')'))), caret: rw([], 2) },
  keys: ['Backspace'],
  expect: { envelope: env(expr(fn('sin', expr(num(5))))), caret: { kind: 'row', path: [], index: 1 } },
  undoToSeed: true,
};
