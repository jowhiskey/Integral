// Chunk 4's packing defect: the span a `)` fences continues the call's LAST
// argument only when the join reads as one expression there. `2` and `3` do not
// (`23` is an illegal juxtaposition the gate refuses), so the span becomes its
// own argument — a typed fence never mints a refused state.
import { env, expr, fn, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openCall: NodeJson = { type: 'fn', name: 'sin', args: [null, expr(num(2))], close: false };

export const scenario: Scenario = {
  id: 'scn-function-fence-span-join',
  rules: ['T5'],
  note: '`sin(<seam>□,2|3` + `)` → `sin(□,2,3)`: a number may not continue a number, so the span starts a new argument instead of juxtaposing inside one.',
  seed: { envelope: env(expr(openCall, num(3))), caret: rw([0], 2) },
  keys: [')'],
  expect: { envelope: env(expr(fn('sin', null, expr(num(2)), expr(num(3))))), caret: rw([], 1) },
  undoToSeed: true,
};
