// The movable `)` deletes: the call unfences. A call is a call because a `)`
// fences what stands between the parens — with that paren gone the content is
// free again, so it leaves the call and the call reverts to the unclosed shape
// the `(` press leaves (an empty argument row — no □ — content as siblings).
import { env, expr, glyph, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-backspace',
  rules: ['T5', 'D7'],
  note: 'BS on a closed call\'s `)` unfences it: `sin(1+2+3)` → `sin(<seam>1+2+3`, the caret at the seam where the `)` stood.',
  seed: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))))),
    caret: nd([0], 'right'),
  },
  keys: ['Backspace'],
  expect: {
    envelope: env(expr({ type: 'fn', name: 'sin', args: [], close: false }, num(1), glyph('+'), num(2), glyph('+'), num(3))),
    caret: { kind: 'row', path: [], index: 6 },
  },
  undoToSeed: true,
};
