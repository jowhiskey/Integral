// A bare head holds no arguments and no interior station (T5, T10): there is
// nowhere inside it for a comma to stand, so the key can never splice a □ into
// the open head — the exact shape the bare head replaced. What the caret can
// reach is the boundary in FRONT of the head, which belongs to the enclosing
// call's row (the place the head's left edge paints on); a comma there is the
// ordinary "append an argument cell to the nearest call", and the caret has no
// spelling that names the head as its nearest call at all.
import { env, expr, fn, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-open-comma-silent',
  rules: ['T5', 'T10'],
  note: '`max(|sin<bare>,5)` + `,` — the caret is on the boundary in front of the head, which is the max row’s: the comma appends a pending argument to max, and never mints `sin(□,5)` (the bare head has no station inside it to stand on).',
  seed: {
    envelope: env(expr(fn('max', { type: 'fn', name: 'sin', args: [], close: false }, num(5)))),
    caret: { kind: 'row', path: [0], index: 0 },
  },
  keys: [','],
  expect: {
    envelope: env(expr(fn('max', { type: 'fn', name: 'sin', args: [], close: false }, num(5), null))),
    caret: { kind: 'row', path: [0], index: 2 }, // the fresh pending arg (the row border collapses onto it)
  },
  undoToSeed: true,
};
