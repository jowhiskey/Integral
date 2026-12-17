// The paren span is the call whenever the adjacency arises: `si` typed before a
// `(5+3)` span is a symbol, and the letter that completes the name turns the
// span into the call's argument.
import { env, expr, fn, glyph, num, sym, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-name-completion',
  rules: ['T5'],
  note: '`n` completing `si` into `sin` directly before `(5+3)` makes it the call `sin(5+3)`.',
  seed: { envelope: env(expr(sym('si'), glyph('('), num(5), glyph('+'), num(3), glyph(')'))), caret: tk([0], 2) },
  keys: ['n'],
  expect: { envelope: env(expr(fn('sin', expr(num(5), glyph('+'), num(3))))), caret: { kind: 'row', path: [], index: 1 } },
  undoToSeed: true,
};
