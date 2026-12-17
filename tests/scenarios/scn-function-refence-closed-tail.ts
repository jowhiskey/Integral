// The same closed-call re-fence with content between the open paren and the
// caret: that content IS the argument, the rest spills out, and the old close
// dangles after the spilled tail (RULES.md T5's re-fence example).
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-refence-closed-tail',
  rules: ['T5'],
  note: '`sin(1+2|+3)` + `)` → `sin(1+2)+3)`: the argument becomes what stands between the head and the caret, `+3` spills out, the old close dangles.',
  seed: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))))),
    caret: rw([0, 0], 3),
  },
  keys: [')'],
  expect: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2))), glyph('+'), num(3), glyph(')'))),
    caret: rw([], 1),
  },
  undoToSeed: true,
};
