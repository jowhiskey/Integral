// An unclosed call holds no arguments of its own (T5 — the fence is what makes
// an argument, and the contract refuses the combination), so what a `)` fences
// IS its argument list: split on the span's top-level comma glyphs, one
// argument each, never one comma-carrying argument.
import { env, expr, fn, glyph, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openCall: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-fence-span-split',
  rules: ['T5'],
  note: '`sin(<seam>1,2|` + `)` → `sin(1,2)`: the fenced span is the whole argument list, split on its top-level comma.',
  seed: { envelope: env(expr(openCall, num(1), glyph(','), num(2))), caret: rw([], 4) },
  keys: [')'],
  expect: { envelope: env(expr(fn('sin', expr(num(1)), expr(num(2))))), caret: rw([], 1) },
  undoToSeed: true,
};
