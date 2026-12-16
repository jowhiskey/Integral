// Rows are literal: an operator typed at the row end is inserted at the caret,
// leaving a dangling glyph-cell operator. Nothing restructures at edit time.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-trailing-operator',
  rules: ['T1'],
  note: '`5+3|` + `+` inserts the glyph at the row end (`5+3+`); the caret lands directly after it.',
  seed: { envelope: env(expr(num(5), glyph('+'), num(3))), caret: rw([], 3) },
  keys: ['+'],
  expect: { envelope: env(expr(num(5), glyph('+'), num(3), glyph('+'))), caret: rw([], 4) },
  undoToSeed: true,
};
