// A unit label is ATOMIC — no value box, no inner slot, no in-label station.
// `←` from behind it crosses it whole, and the next press reaches the `2`.
import { env, expr, glyph, num, rw, sym, tk, unit } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const doc = env({ type: 'assign', lhs: expr(sym('E')), rhs: expr(num(2), glyph('*'), unit(null, 'm')) } as never);

export const scenario: Scenario = {
  id: 'scn-valueless-unit-no-value-slot',
  rules: ['T-units', 'OA-visual-trumps'],
  note: '`E = 2·m` (bare label) with the caret behind the label: `←` crosses the label whole (it owns no station, and no invisible value slot), the next `←` reaches the `2`’s end.',
  seed: { envelope: doc, caret: rw(['rhs'], 3) },
  keys: ['ArrowLeft', 'ArrowLeft'],
  expect: { envelope: doc, caret: tk(['rhs', 0], 1) },
  undoToSeed: false,
};
