// `(` after a function name converts the head into the fn cell; content
// standing to the right of it is NOT fenced yet, so the call stays open
// (`close:false`) with an EMPTY argument row — no □ — and the caret at the
// head's single seam, the row gap after it.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-open-content-right',
  rules: ['T5'],
  note: '`sin(` typed before `5+3` is an UNCLOSED `sin(` with no argument at all — nothing fences `5+3`, the caret rests at the head\'s seam.',
  seed: { envelope: env(expr(num(5), glyph('+'), num(3))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '('],
  expect: { envelope: env(expr(openSin, num(5), glyph('+'), num(3))), caret: rw([], 1) },
  undoToSeed: true,
};
