// A space at the end of a digit run ARMS a gap on the caret — the row is still
// one number, the caret carries the boundary flag. The next typed digit splits
// the run into two adjacent numbers, and two numbers side by side are NOT a
// legal juxtaposition (they would be an invisible product), so the seam renders
// from the gate and the digits never fuse back together.
import { env, expr, num, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-number-split-gap',
  rules: ['T3', 'D2'],
  note: 'An armed gap inside `50` splits it on the next digit: `50`+`5` cells, the illegal num·num seam renders from the gate.',
  seed: { envelope: env(expr(num(50))), caret: { ...tk([0], 2), boundary: true } },
  keys: ['5'],
  expect: { envelope: env(expr(num(50), num(5))), caret: tk([1], 1) },
  undoToSeed: true,
};
