// The `(` press converts a served name into a call on every surface, so the
// authored head has to be the SAME head everywhere: outside an expr row (an fn
// args row, a fixed slot) content standing right of the caret makes it BARE —
// an empty argument row, no □, no interior station, the caret at its single seam
// (the row's gap after the head) — exactly the shape the expr path mints. And a
// bare head is a legal state only if a `)` can complete it: on that same seam
// the `)` closes the call on an EMPTY first argument, the arguments right of it
// staying outside, and the caret already stands after the completed call.
import { env, expr, fn, num, rw, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-convert-head-authored',
  rules: ['T5', 'T10'],
  note: '`max(sin|,5)` + `(` → `max(sin(<seam>|,5)`: content right of the caret means the head arrives bare (EMPTY argument row, never a □), the caret on the head\'s single seam — then `)` on that seam closes the call empty (`max(sin(□),5)`), the `5` staying outside it.',
  seed: { envelope: env(expr(fn('max', sym('sin'), num(5)))), caret: { kind: 'node', path: [0, 0] } },
  keys: ['(', ')'],
  expect: {
    envelope: env(expr(fn('max', fn('sin', null), num(5)))),
    caret: rw([0], 1),
  },
  undoToSeed: true,
};
