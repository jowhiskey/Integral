// The direction that already worked, kept as the tripwire for the unfence: grow
// the open span, then re-attach the `)` at its end — the whole span fences.
import { env, expr, glyph, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-append-refence',
  rules: ['T5'],
  note: '`sin(1+2+3` (open) + `+4` + `)` → `sin(1+2+3+4)`: the re-attached `)` fences the grown span.',
  seed: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3))))),
    caret: nd([0], 'right'),
  },
  keys: ['Backspace', '+', '4', ')'],
  expect: {
    envelope: env(expr(fn('sin', expr(num(1), glyph('+'), num(2), glyph('+'), num(3), glyph('+'), num(4))))),
    caret: { kind: 'row', path: [], index: 1 },
  },
  undoToSeed: true,
};
