// The unfence is not a row-only rule: a call standing in a fixed SLOT unfences
// into an expr in that slot (the call, then the content it fenced).
import { env, expr, glyph, frac, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-slot',
  rules: ['T5', 'D7'],
  note: 'A call in a frac numerator unfences into an expr: `frac(sin(1+2))` + BS → the numerator becomes `sin(<seam>1+2`.',
  seed: {
    envelope: env(expr(frac(fn('sin', expr(num(1), glyph('+'), num(2))), num(3)))),
    caret: nd([0, 'num'], 'right'),
  },
  keys: ['Backspace'],
  expect: {
    envelope: env(
      expr(
        frac(
          expr({ type: 'fn', name: 'sin', args: [], close: false }, num(1), glyph('+'), num(2)),
          num(3),
        ),
      ),
    ),
    caret: { kind: 'row', path: [0, 'num'], index: 4 },
  },
  undoToSeed: true,
};
