// The re-fence meets the adopt: spilling the tail can put a BARE HEAD directly
// in front of the dangling `)` — the one shape that is never stable — so the
// head takes that `)` in the same keypress, and the adopt's landing (the
// adopted argument start) replaces the after-call one.
import { env, expr, fn, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const bareCos: NodeJson = { type: 'fn', name: 'cos', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-refence-adopts-close',
  rules: ['T5'],
  note: '`sin(5|cos(<seam>` + `)` → `sin(5)cos(□)`: the tail spills the bare head in front of the old close, and the head adopts it instead of standing beside a dangling glyph.',
  seed: { envelope: env(expr(fn('sin', expr(num(5), bareCos)))), caret: rw([0, 0], 1) },
  keys: [')'],
  expect: { envelope: env(expr(fn('sin', expr(num(5))), fn('cos', null))), caret: rw([1], 0) },
  undoToSeed: true,
};
