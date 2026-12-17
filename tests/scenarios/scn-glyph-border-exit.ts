// A glyph sitting at a row's border has no station either, so exiting it rests
// at the row's own border seam — the spot past the glyph's drawn width. Both
// symptoms of the same gap: "skipped station after ) in the numerator", and the
// glyph caret that a seeded state could still carry.
import { CASES } from '../../demo/cases.js';
import { nd, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const MA01 = CASES.find((c) => c.id === 'MA-01')!;

export const scenario: Scenario = {
  id: 'scn-glyph-border-exit',
  rules: ['OA-visual-trumps', 'OA-exit-side-stations', 'N2'],
  note: '→ out of the `)` glyph cell of the numerator rests at the row\'s own border seam, never a climb that skips the spot (flag: "caret skipped station after )").',
  seed: { envelope: MA01.envelope, caret: nd(['rhs', 'num', 5]) },
  keys: ['ArrowRight'],
  expect: { envelope: MA01.envelope, caret: rw(['rhs', 'num'], 6) },
  undoToSeed: false,
};
