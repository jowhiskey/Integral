// The span join is a GATE question, not a boundary question: a join is legal
// only when the joined argument passes the pairwise check as a whole. A seam can
// appear away from the join's boundary — `x` followed by `(` then `)` re-tokenizes
// into `x()` and is refused there — so the span has to start a new argument.
import { env, expr, fn, glyph, num, rw, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-fence-span-join-seam',
  rules: ['T5'],
  note: '`sin(<seam>x(|),7)` + `)` — the first segment `)` would join the held argument into `x()`, refused away from the boundary, so it starts a NEW argument instead: `sin(x(,),7)`.',
  seed: {
    envelope: env(expr({ type: 'fn', name: 'sin', args: [expr(sym('x'), glyph('('))], close: false }, glyph(')'), num(7))),
    caret: rw([], 2),
  },
  keys: [')'],
  expect: {
    envelope: env(expr(fn('sin', expr(sym('x'), glyph('(')), expr(glyph(')'))), num(7))),
    caret: rw([], 1),
  },
  undoToSeed: true,
};
