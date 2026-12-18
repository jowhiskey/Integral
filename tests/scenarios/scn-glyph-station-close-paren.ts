// A glyph cell owns no caret station: the walk crosses the `)` to the seam
// behind it instead of stopping on the character, so the seam after the fence
// inside the numerator is a station of its own.
import { CASES } from '../../demo/cases.js';
import { rw, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const MA01 = CASES.find((c) => c.id === 'MA-01')!;

export const scenario: Scenario = {
  id: 'scn-glyph-station-close-paren',
  rules: ['OA-glyph-stations', 'OA-visual-trumps'],
  note: '→ out of the radicand rests at the root’s flank, the seam before the `)` and the seam after it — one press each, never a caret parked on the glyph.',
  seed: { envelope: MA01.envelope, caret: tk(['rhs', 'num', 4, 'radicand', 7], 1) },
  keys: ['ArrowRight', 'ArrowRight', 'ArrowRight'],
  expect: { envelope: MA01.envelope, caret: rw(['rhs', 'num'], 6) },
  undoToSeed: false, // pure navigation: arrow moves are not undo units
};
