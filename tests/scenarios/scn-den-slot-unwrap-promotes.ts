// BS at a fraction's empty denominator removes the structure and leaves the
// numerator content in the row — as that row's own cells, with the caret in
// front of it. The nested-expr shape the engine used to emit is contract-
// rejected, which is why the key died silently instead.
import { asg, env, expr, frac, rw, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-den-slot-unwrap-promotes',
  rules: ['D6'],
  note: '`x = Test/□` + BS drops the fraction and leaves `x = |Test` — the numerator content is a cell of the rhs row, not an expr nested in one.',
  seed: { envelope: env(asg(expr(sym('x')), expr(frac(expr(sym('Test')), null)))), caret: { kind: 'slot', path: ['rhs', 0], slot: 'den' } },
  keys: ['Backspace'],
  expect: { envelope: env(asg(expr(sym('x')), expr(sym('Test')))), caret: rw(['rhs'], 0) },
  undoToSeed: true,
};
