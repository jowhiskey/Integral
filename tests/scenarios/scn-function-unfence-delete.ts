// The forward mirror of the unfence: Del at a closed call's content end deletes
// the movable `)` — the call opens up and the content it fenced spills to the
// following cells, the caret staying at the seam where the `)` stood.
import { env, expr, glyph, fn, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-delete',
  rules: ['T5', 'D7', 'OA-del-glyph'],
  note: 'Del at the content end of `sin(1+2+3)` unfences exactly as BS on the `)` does.',
  seed: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))))),
    caret: rw([0, 0], 5),
  },
  keys: ['Delete'],
  expect: {
    envelope: env(expr({ type: 'fn', name: 'sin', args: [null], close: false }, num(1), glyph('+'), num(2), glyph('+'), num(3))),
    caret: { kind: 'row', path: [], index: 6 },
  },
  undoToSeed: true,
};
