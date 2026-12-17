// An argument-less call has nothing to spill: deleting its `)` leaves the bare
// unclosed head `sin(` and the caret at the station the `)` stood at.
import { env, expr, nd } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-empty',
  rules: ['T5', 'D7'],
  note: '`sin(□)` + BS on the `)` → the bare head `sin(` — no content to free, the caret stays after the head.',
  seed: { envelope: env(expr({ type: 'fn', name: 'sin', args: [null] })), caret: nd([0], 'right') },
  keys: ['Backspace'],
  expect: {
    envelope: env(expr({ type: 'fn', name: 'sin', args: [], close: false })),
    caret: { kind: 'row', path: [], index: 1 },
  },
  undoToSeed: true,
};
