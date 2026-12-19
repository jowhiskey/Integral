// Crossing a glyph INTO a fenceless 2D structure rests at the seam in front of
// it: the structure's extent is wider than its content, so the seam and the
// content start are two distinct visual spots, and a dive would skip one. That
// seam IS the structure's left flank — one pixel, one station.
import { CASES } from '../../demo/cases.js';
import { nd, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const MA01 = CASES.find((c) => c.id === 'MA-01')!;

export const scenario: Scenario = {
  id: 'scn-glyph-before-structure',
  rules: ['OA-visual-trumps', 'OA-entry-side-stations', 'N3'],
  note: '→ out of `b` crosses the `+` and rests at the seam in front of the root — the root’s own left flank — not inside its radicand (flag: "caret skips station between + and root").',
  seed: { envelope: MA01.envelope, caret: tk(['rhs', 'num', 2], 1) },
  keys: ['ArrowRight'],
  expect: { envelope: MA01.envelope, caret: nd(['rhs', 'num', 4], 'left') },
  undoToSeed: false,
};
