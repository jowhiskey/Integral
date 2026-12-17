// An argument-less call held by a ROOT or a fixed slot has no row to spill into,
// so its unfence leaves the bare head in place — and the caret has to land on
// that head's own station (its right flank), never inside the empty args row.
import { env, nd } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-unfence-root-close',
  rules: ['T5', 'D7'],
  note: 'root `sin(□)` + BS on the `)` → the bare head, caret on its right flank — never inside the empty args row.',
  seed: { envelope: env({ type: 'fn', name: 'sin', args: [null] }), caret: nd([], 'right') },
  keys: ['Backspace'],
  expect: {
    envelope: env({ type: 'fn', name: 'sin', args: [], close: false }),
    caret: nd([], 'right'),
  },
  undoToSeed: true,
};
