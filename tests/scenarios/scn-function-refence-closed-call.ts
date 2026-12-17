// The owner-reported shape (chunk 4): a `)` typed INSIDE a call that is already
// closed re-fences at the caret — never a jump past the call. With the caret at
// the argument start there is no span to fence, so the call closes on `sin(□)`,
// everything the old fence held spills out as the following cells, and the old
// close dangles as its own `)` glyph.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-refence-closed-call',
  rules: ['T5'],
  note: '`sin(|5+3)` + `)` → `sin(□)5+3)`: the fence point is the caret, so the argument is empty, the tail spills out and the old close dangles — the caret directly after the completed call.',
  seed: { envelope: env(expr(fn('sin', expr(num(5), glyph('+'), num(3))))), caret: rw([0, 0], 0) },
  keys: [')'],
  expect: { envelope: env(expr(fn('sin', null), num(5), glyph('+'), num(3), glyph(')'))), caret: rw([], 1) },
  undoToSeed: true,
};
