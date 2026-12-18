// The seam in front of a power whose base is a bare token IS that base's
// offset 0 — one visual spot, one state. The walk therefore never stops on the
// seam and never leaves the base's start without a visible move.
import { env, expr, frac, glyph, num, sym, tk } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

const doc = env(
  {
    type: 'assign',
    lhs: expr(sym('E')),
    rhs: expr(
      frac(num(1), num(2)),
      glyph('*'),
      sym('m'),
      glyph('*'),
      { type: 'pow', base: sym('v'), exp: num(2) } as never,
    ),
  } as never,
);

export const scenario: Scenario = {
  id: 'scn-pow-base-inner-station',
  rules: ['OA-pow-base-flank', 'OA-visual-trumps'],
  note: '`E = 1/2·m·v²` with the caret on the base’s start: `←` crosses the `*` to `m`’s end — the base’s offset 0 and the seam before the power are the same spot, so the press must land one station on.',
  seed: { envelope: doc, caret: tk(['rhs', 4, 'base'], 0) },
  keys: ['ArrowLeft'],
  expect: { envelope: doc, caret: tk(['rhs', 2], 1) },
  undoToSeed: false,
};
