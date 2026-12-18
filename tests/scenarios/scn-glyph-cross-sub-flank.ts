// Crossing a glyph INTO a structure rests at the structure's facing station:
// the gap between a subscript and the following `*` is a station of its own
// (the operand boundary — where delete/highlight fires from), and only the
// NEXT press enters the structure, at the sub's SCRIPT END — the end of the
// subscripted text, on the script's own line. Never the sub's own flank box
// (whose paint sat high and detached from the script it ended), and never a
// jump straight into the script that skips the boundary.
import { env, expr, glyph, rw, sub, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';
import { tk } from '../../demo/builders.js';

const doc = env(
  {
    type: 'assign',
    lhs: expr(sym('dL')),
    rhs: expr(sym('alpha'), glyph('*'), sub('L', '0'), glyph('*'), sym('dT')),
  } as never,
);

export const scenario: Scenario = {
  id: 'scn-glyph-cross-sub-flank',
  rules: ['OA-glyph-stations', 'OA-sub-label-stations', 'OA-entry-side-stations'],
  note: '`alpha·L_0·dT` with the caret on `dT`’s start: the first `←` crosses the `*` and rests on the gap between `L_0` and it; the second enters the sub and rests at its script end, on the script line.',
  seed: { envelope: doc, caret: tk(['rhs', 4], 0) },
  keys: ['ArrowLeft', 'ArrowLeft'],
  expect: { envelope: doc, caret: { kind: 'token', path: ['rhs', 2], index: 1, label: 'sub' } },
  undoToSeed: false,
};
