// The `=` key turns the root row into an assignment at the press: lhs is what
// was in front of the caret, rhs starts empty and takes the next token.
import { asg, env, expr, num, rw, sym, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-assign-from-row',
  rules: ['A1', 'A4'],
  note: '`x` + `=` + `2` builds `x = 2` as one assign root; the typed digit lands in the rhs slot.',
  seed: { envelope: env(expr(sym('x'))), caret: rw([], 1) },
  keys: ['=', '2'],
  expect: { envelope: env(asg(expr(sym('x')), expr(num(2)))), caret: tk(['rhs', 0], 1) },
  undoToSeed: true,
};
