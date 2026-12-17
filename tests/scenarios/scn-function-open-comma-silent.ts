// A bare head holds no arguments and no interior station (T5, T10), so there is
// nothing in it for a comma to separate: the key does nothing rather than splice
// a □ into the open head — the exact shape the bare head replaced. Note what
// this pin can and cannot catch: it holds the BEHAVIOUR (a comma on a bare head
// is a no-op). It no longer isolates the `commaKey` guard — that guard is now
// unreachable, since no caret reaches the head as its nearest call and the
// contract refuses the shape the guard would prevent.
import { env, expr, fn, num } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-open-comma-silent',
  rules: ['T5', 'T10'],
  note: '`max(sin(<seam>|,5)` with the caret on the bare head + `,` — nothing to separate inside an open head: a classified no-op, never `sin(□,5)`.',
  seed: {
    envelope: env(expr(fn('max', { type: 'fn', name: 'sin', args: [], close: false }, num(5)))),
    caret: { kind: 'node', path: [0, 0] },
  },
  keys: [','],
  expect: {
    envelope: env(expr(fn('max', { type: 'fn', name: 'sin', args: [], close: false }, num(5)))),
    caret: { kind: 'node', path: [0, 0] },
  },
  undoToSeed: false, // a pure no-op: nothing to undo, nothing moved
};
