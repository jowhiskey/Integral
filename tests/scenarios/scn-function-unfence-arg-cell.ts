// A call standing as ANOTHER call's argument cell holds one node in that
// position, not a flat row: the unfence puts the call plus its freed span into
// an expr at that argument. (Storable contract state — `fn` args are any node.)
import { env, expr, glyph, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-arg-cell',
  rules: ['T5', 'D7'],
  note: 'The inner call of `sin(cos(1+2))` unfences INSIDE its argument: the argument becomes `cos(<seam>1+2`.',
  seed: {
    envelope: env(expr(fn('sin', fn('cos', expr(num(1), glyph('+'), num(2)))))),
    caret: nd([0, 0], 'right'),
  },
  keys: ['Backspace'],
  expect: {
    envelope: env(
      expr(
        fn('sin', expr({ type: 'fn', name: 'cos', args: [], close: false }, num(1), glyph('+'), num(2))),
      ),
    ),
    caret: { kind: 'row', path: [0, 0], index: 4 },
  },
  undoToSeed: true,
};
