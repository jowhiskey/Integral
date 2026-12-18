// A power's exponent end is ONE station — the pow owns no after-flank painting
// a box edge beside it — and the press after it rests on the GAP between the
// power and the following operator, which the walk must reach (the operand
// boundary where delete/highlight fires). Only the press after that crosses the
// separator glyph to the next operand. Never a flank box one pixel beside the
// exponent's end, and never a jump across the gap straight to `r`.
import { asg, env, expr, glyph, num, pow, sym, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const doc = env(asg(expr(sym('q')), expr(pow(expr(sym('x')), expr(num(2))), glyph('+'), sym('r'))));

export const scenario: Scenario = {
  id: 'scn-pow-end-single-station',
  rules: ['OA-flank-stations', 'OA-glyph-stations', 'N4', 'OA-visual-trumps'],
  note: '`q = x² + r` with the caret at the exponent’s end: `→` rests on the gap between the power and the `+` (no after-flank box on the exponent end’s pixel), and the next `→` crosses the `+` to `r`’s offset 0.',
  seed: { envelope: doc, caret: tk(['rhs', 0, 'exp', 0], 1) },
  keys: ['ArrowRight', 'ArrowRight'],
  expect: { envelope: doc, caret: tk(['rhs', 2], 0) },
  undoToSeed: false,
};
