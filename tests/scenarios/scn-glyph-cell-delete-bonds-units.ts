// A glyph cell is a plain cell (D1): BS with the caret after the `*` takes the
// character left of the caret — the glyph — and the two units bond. A quantity
// never multiplies what follows it implicitly, so the bonded pair renders the
// wide red seam; the caret rests at the seam's LEFT end.
import { asg, env, expr, glyph, num, rw, sym, tk, unit } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const doc = env(
  asg(expr(sym('tau')), expr(num(10), unit(null, 'kohm'), glyph('*'), num(100), unit(null, 'nF'))),
);

export const scenario: Scenario = {
  id: 'scn-glyph-cell-delete-bonds-units',
  rules: ['D1', 'D2', 'OA-glyph-delete', 'S-098'],
  note: '`tau = 10 kohm * 100 nF` with the caret at the second unit’s start: BS removes the `*`, leaves `10 kohm 100 nF` with the red seam, and lands the caret on that seam — never on the second unit’s start, the pixel the glyph already held.',
  seed: { envelope: doc, caret: tk(['rhs', 3], 0) },
  keys: ['Backspace'],
  expect: {
    envelope: env(asg(expr(sym('tau')), expr(num(10), unit(null, 'kohm'), num(100), unit(null, 'nF')))),
    caret: rw(['rhs'], 2),
  },
  undoToSeed: true,
};
