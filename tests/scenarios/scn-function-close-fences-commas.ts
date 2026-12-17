// Same rule, comma span: the `)` fences at the caret, so from the bare head's
// seam it takes nothing — the comma content right of the head is not in the call.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-close-fences-commas',
  rules: ['T5'],
  note: '`sin(<seam>|1,2` + `)` → `sin(□)1,2`: the caret sits in front of `1,2`, so there is no span to split.',
  seed: { envelope: env(expr(num(1), glyph(','), num(2))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '(', ')'],
  expect: { envelope: env(expr({ type: 'fn', name: 'sin', args: [null] }, num(1), glyph(','), num(2))), caret: rw([], 1) },
  undoToSeed: true,
};
