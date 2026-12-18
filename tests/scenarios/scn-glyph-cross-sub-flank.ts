// Crossing a glyph INTO a structure rests at that structure's facing station:
// the seam between a subscript and the following `*` is the sub's SCRIPT END —
// the end of the subscripted text, on the script's own line — never the sub's
// own flank box (whose paint sat high and detached from the script it ended).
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
  note: '`alpha·L_0·dT` with the caret on `dT`’s start: `←` crosses the `*` and rests at `L_0`’s script end — the station between the subscript and the `*`, painted on the script line.',
  seed: { envelope: doc, caret: tk(['rhs', 4], 0) },
  keys: ['ArrowLeft'],
  expect: { envelope: doc, caret: { kind: 'token', path: ['rhs', 2], index: 1, label: 'sub' } },
  undoToSeed: false,
};
