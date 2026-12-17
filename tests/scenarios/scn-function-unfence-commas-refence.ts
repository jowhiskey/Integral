// The spilled comma glyphs are the argument boundaries a later `)` re-splits on:
// the unfenced span re-fences into the same two arguments.
import { env, expr, fn, nd, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-commas-refence',
  rules: ['T5'],
  note: '`max(<seam>1,2` + `)` at the span end → `max(1,2)`: the spilled `,` glyph splits the span back into two arguments.',
  seed: { envelope: env(expr(fn('max', expr(num(1)), expr(num(2))))), caret: nd([0], 'right') },
  keys: ['Backspace', ')'],
  expect: {
    envelope: env(expr(fn('max', expr(num(1)), expr(num(2))))),
    caret: { kind: 'row', path: [], index: 1 },
  },
  undoToSeed: true,
};
