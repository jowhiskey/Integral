// A power's exponent end is ONE station, and the press after it leaves the
// power: the following cell's offset 0, across the separator glyph. Never a
// flank box or a raw gap seam painted one pixel beside the exponent's end (the
// caret jittered there and changed size without moving).
import { asg, env, expr, glyph, num, pow, sym, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const doc = env(asg(expr(sym('q')), expr(pow(expr(sym('x')), expr(num(2))), glyph('+'), sym('r'))));

export const scenario: Scenario = {
  id: 'scn-pow-end-single-station',
  rules: ['OA-flank-stations', 'OA-glyph-stations', 'N4', 'OA-visual-trumps'],
  note: '`q = x² + r` with the caret at the exponent’s end: `→` leaves the power in ONE press and rests on `r`’s offset 0 — the pow owns no after-flank and no gap seam there (both painted on the exponent end’s own pixel).',
  seed: { envelope: doc, caret: tk(['rhs', 0, 'exp', 0], 1) },
  keys: ['ArrowRight'],
  expect: { envelope: doc, caret: tk(['rhs', 2], 0) },
  undoToSeed: false,
};
