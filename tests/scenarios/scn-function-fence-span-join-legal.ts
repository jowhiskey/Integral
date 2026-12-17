// The control for the pin beside it: the same seed with an operand that DOES
// read as one expression after the argument — `2x` is a legal juxtaposition, so
// the span continues the argument and the call closes on `sin(□,2x)`.
import { env, expr, fn, num, rw, sym } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openCall: NodeJson = { type: 'fn', name: 'sin', args: [null, expr(num(2))], close: false };

export const scenario: Scenario = {
  id: 'scn-function-fence-span-join-legal',
  rules: ['T5'],
  note: '`sin(<seam>□,2|x` + `)` → `sin(□,2x)`: the span continues the last argument where the join is a legal juxtaposition.',
  seed: { envelope: env(expr(openCall, sym('x'))), caret: rw([0], 2) },
  keys: [')'],
  expect: { envelope: env(expr(fn('sin', null, expr(num(2), sym('x'))))), caret: rw([], 1) },
  undoToSeed: true,
};
