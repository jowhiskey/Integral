// A glyph cell owns NO caret station of its own: it is one drawn character, and
// the two seams it separates are the stations. → out of the seam in front of `+`
// therefore crosses the glyph to the seam behind it — it never lands on the
// glyph's own edge, which is the pixel the caret already stands on.
import { CASES } from '../../demo/cases.js';
import { nd, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const MA01 = CASES.find((c) => c.id === 'MA-01')!;
const RADICAND = ['rhs', 'num', 4, 'radicand'];

export const scenario: Scenario = {
  id: 'scn-glyph-cross-seam',
  rules: ['OA-visual-trumps', 'N2', 'C1'],
  note: 'A glyph cell is a station-less layout cell: → from the seam before `+` rests at the seam after it, never on the glyph (flag: "a new station at the same visual position").',
  seed: { envelope: MA01.envelope, caret: rw(RADICAND, 1) },
  keys: ['ArrowRight'],
  expect: { envelope: MA01.envelope, caret: rw(RADICAND, 2) },
  undoToSeed: false,
  origin: { bucket: 'bucket-1', session: 'ses-mxrglxes-0#flag-mxrgmewa-1', flagSeq: 2, observed: { envelope: MA01.envelope, caret: nd([...RADICAND, 1]) } },
};
