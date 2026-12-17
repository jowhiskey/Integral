// A multi-argument call unfences the same way: the comma glyphs come back with
// the spilled span, so the argument structure survives the trip.
import { env, expr, glyph, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-commas',
  rules: ['T5', 'D7'],
  note: '`max(1,2)` + BS on the `)` → `max(<seam>1,2` — the arguments spill back to flat cells with their `,` glyph between them.',
  seed: { envelope: env(expr(fn('max', expr(num(1)), expr(num(2))))), caret: nd([0], 'right') },
  keys: ['Backspace'],
  expect: {
    envelope: env(expr({ type: 'fn', name: 'max', args: [], close: false }, num(1), glyph(','), num(2))),
    caret: { kind: 'row', path: [], index: 4 },
  },
  undoToSeed: true,
};
