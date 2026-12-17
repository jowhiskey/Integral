// The argument span belongs to the PARENS, never to the history of a previous
// fence: after the `)` is deleted, a `)` typed at a seam in the middle of the old
// content fences only what stands left of it. `sin(1+2+3)` → drop the `)` →
// `)` after the 2 → `sin(1+2)` with `+3` outside it.
import { env, expr, glyph, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-refence-span',
  rules: ['T5'],
  note: 'A re-typed `)` fences the span at the CARET, not the old argument boundary: `sin(1+2+3` with the caret after the 2 + `)` → `sin(1+2)+3`.',
  seed: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))))),
    caret: nd([0], 'right'),
  },
  keys: ['Backspace', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', ')'],
  expect: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2))), glyph('+'), num(3))),
    caret: { kind: 'row', path: [], index: 1 },
  },
  undoToSeed: true,
};
