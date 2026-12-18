// A valueless unit renders its bare label — no □, no value box. Its empty value
// slot draws nothing, so it is not a walk station: `←` from the label's start
// leaves the unit instead of parking the caret on an invisible position.
import { env, expr, glyph, num, rw, sym, unit } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';
import { tk } from '../../demo/builders.js';

const doc = env({ type: 'assign', lhs: expr(sym('E')), rhs: expr(num(2), glyph('*'), unit(null, 'm')) } as never);

export const scenario: Scenario = {
  id: 'scn-valueless-unit-no-value-slot',
  rules: ['T-units', 'OA-visual-trumps'],
  note: '`E = 2·m` (bare label) with the caret on the label’s start: `←` crosses the `*` to the `2`’s end, never into the invisible value slot.',
  seed: { envelope: doc, caret: tk(['rhs', 2], 0) },
  keys: ['ArrowLeft'],
  expect: { envelope: doc, caret: tk(['rhs', 0], 1) },
  undoToSeed: false,
};
