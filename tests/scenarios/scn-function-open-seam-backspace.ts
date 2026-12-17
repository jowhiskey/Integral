// The bare head has exactly one repair key at its seam: Backspace there deletes
// the WHOLE atomic head — the content standing right of it is not in the call
// and survives as siblings.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-open-seam-backspace',
  rules: ['T5', 'C4'],
  note: '`sin(<seam>|1+2` + BS → `|1+2`: the head dies whole, the content was never its argument.',
  seed: { envelope: env(expr(openSin, num(1), glyph('+'), num(2))), caret: rw([], 1) },
  keys: ['Backspace'],
  expect: { envelope: env(expr(num(1), glyph('+'), num(2))), caret: rw([], 0) },
  undoToSeed: true,
};
