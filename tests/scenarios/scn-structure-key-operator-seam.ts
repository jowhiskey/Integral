// A structure key rests ON the operand it grabs and grabs nothing else: with an
// operator glyph standing immediately left of the caret there is no operand at
// the seam, so the key splices an empty template in place and moves nothing.
import { env, expr, frac, glyph, num, rw, sl, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-structure-key-operator-seam',
  rules: ['T7'],
  note: '`x+|` + `/` splices the empty fraction at the caret; the `x` stays left of the `+` and the caret lands in the numerator.',
  seed: { envelope: env(expr(sym('x'), glyph('+'))), caret: rw([], 2) },
  keys: ['/'],
  expect: { envelope: env(expr(sym('x'), glyph('+'), frac(null, null))), caret: sl([2], 'num') },
  undoToSeed: true,
};
