// A call held as a direct cell of another call's args row has no expr row to
// spill into either: the unfence leaves the bare head in that args row, and the
// caret belongs on the head's single station — the row's gap AFTER it (T5) — not
// inside its own empty args row, which is no station at all.
import { env, expr, fn, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-args-seam',
  rules: ['T5', 'D7'],
  note: '`max(sin(□)|,5)` + BS on the `)` → `max(sin(<seam>|,5)` with the caret in the ARGS row gap after the head, never inside the empty argument row.',
  seed: { envelope: env(expr(fn('max', fn('sin', null), num(5)))), caret: rw([0], 1) },
  keys: ['Backspace'],
  expect: {
    envelope: env(expr(fn('max', { type: 'fn', name: 'sin', args: [], close: false }, num(5)))),
    caret: rw([0], 1),
  },
  undoToSeed: true,
};
