// `(` after a function name converts the head into the fn cell; with nothing
// standing to the right of it the call closes immediately and carries one empty
// □ argument.
import { EMPTY, env, expr, fn } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-open-empty',
  rules: ['T5'],
  note: '`sin(` with nothing right of it is `sin(□)` — the fn cell, one empty argument.',
  seed: { envelope: env(null), caret: EMPTY },
  keys: ['s', 'i', 'n', '('],
  expect: { envelope: env(expr(fn('sin', null))), caret: { kind: 'row', path: [0], index: 0 } },
  undoToSeed: true,
};
