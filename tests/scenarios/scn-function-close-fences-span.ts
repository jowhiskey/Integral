// The `)` inserts AT THE CARET like any glyph, and it fences what stands between
// the call's open paren and that caret. Typed while the caret still rests on the
// bare head's seam the span is EMPTY: the call closes on an empty first argument
// and the content standing right of it stays outside the call.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { NodeJson } from '../../src/ast/index.js';
import type { Scenario } from '../scenario.js';

const openSin: NodeJson = { type: 'fn', name: 'sin', args: [], close: false };

export const scenario: Scenario = {
  id: 'scn-function-close-fences-span',
  rules: ['T5'],
  note: '`sin(<seam>|5+3` + `)` fences NOTHING — the caret is in front of the content, so the call closes on `sin(□)` and `5+3` stays outside it.',
  seed: { envelope: env(expr(num(5), glyph('+'), num(3))), caret: rw([], 0) },
  keys: ['s', 'i', 'n', '(', ')'],
  expect: { envelope: env(expr({ type: 'fn', name: 'sin', args: [null] }, num(5), glyph('+'), num(3))), caret: rw([], 1) },
  undoToSeed: true,
};
