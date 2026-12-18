// Crossing a glyph INTO a structure rests at that structure's facing flank:
// the seam between a subscript and the following `*` is the sub's right flank,
// not the script label's end (a different spot, one press away).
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
  rules: ['OA-glyph-stations', 'OA-flank-stations', 'OA-entry-side-stations'],
  note: '`alpha·L_0·dT` with the caret on `dT`’s start: `←` crosses the `*` and rests at `L_0`’s right flank — the missing station between the subscript and the `*`.',
  seed: { envelope: doc, caret: tk(['rhs', 4], 0) },
  keys: ['ArrowLeft'],
  expect: { envelope: doc, caret: { kind: 'node', path: ['rhs', 2], side: 'right' } },
  undoToSeed: false,
};
