// A glyph cell owns no caret station: the walk crosses the `)` instead of
// stopping on the character. The seam in FRONT of it is the root's own right
// flank (one pixel, one station); the seam behind it is the numerator row's own
// end — the fenced span's outside, where a press exits the numerator.
import { CASES } from '../../demo/cases.js';
import { nd, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const MA01 = CASES.find((c) => c.id === 'MA-01')!;

export const scenario: Scenario = {
  id: 'scn-glyph-station-close-paren',
  rules: ['OA-glyph-stations', 'OA-visual-trumps'],
  note: '→ out of the radicand rests at the root’s flank (the seam before the `)`), → crosses the `)` to the seam behind it, → leaves the numerator past the fraction’s edge — never a caret parked on the glyph.',
  seed: { envelope: MA01.envelope, caret: tk(['rhs', 'num', 4, 'radicand', 7], 1) },
  keys: ['ArrowRight', 'ArrowRight', 'ArrowRight'],
  expect: { envelope: MA01.envelope, caret: nd(['rhs'], 'right') },
  undoToSeed: false, // pure navigation: arrow moves are not undo units
};
