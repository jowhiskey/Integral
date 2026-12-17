// A `)` typed on a bare head that no row holds closes it on ONE □ argument.
// Closing on an EMPTY args row would mint `sin()` — the one shape the projection
// gate calls evaluable while the evaluator throws on it, and no state T5 admits.
// Every closer writes the same □ (T5, T10).
import { env, nd } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-close-bare-root',
  rules: ['T5', 'T10'],
  note: 'root bare head `sin(<seam>|` + `)` → `sin(□)`, caret on the right flank — never `sin()`.',
  seed: { envelope: env({ type: 'fn', name: 'sin', args: [], close: false }), caret: nd([], 'right') },
  keys: [')'],
  expect: {
    envelope: env({ type: 'fn', name: 'sin', args: [null] }),
    caret: nd([], 'right'),
  },
  undoToSeed: true,
};
