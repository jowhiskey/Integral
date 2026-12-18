// The owner's recipe (2026-12-18): `5m`, walk into the unit's value, type `1-`,
// walk out, then Backspace at the label's end.
//
// Three ruled behaviours are on the same key script, which is why the defect was
// so nasty — each step looked like its own bug:
//   1. the typed `1-` lands INSIDE the unit's value (T3 text-like glue at the
//      value's own offset 0, which is the formula start — the digit glues into
//      the number, the operator splits it): legal, and the reading the keys
//      actually express;
//   2. the walk crosses the value to the label in four stations and stops ONCE
//      at the value/label seam — the value's end is the seam's twin
//      (OA-unit-single-seam), never a 2nd station a couple of pixels on;
//   3. Backspace at the label's end kills the label and promotes the value —
//      and a promoted ROW splices into the formula row as cells, because an
//      expr may never land as a cell inside an expr. Before the fix the reducer
//      refused that nested shape and the key died silently: nothing deleted,
//      nothing logged, no feedback.
import { env, expr, glyph, num, rw } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-row-valued-unit-label-death',
  rules: ['T-units', 'OA-unit-single-seam', 'D2', 'OA-empty-unit'],
  note: '`5m` → ←← → `1-` → →→ (the seam) → Backspace: the unit dies and its row value splices into the formula row (`1-5`), caret at the splice seam — never a silent no-op.',
  seed: { envelope: { v: 2, root: null }, caret: { kind: 'empty' } },
  keys: [
    '5',
    'm',
    'ArrowLeft',
    'ArrowLeft',
    '1',
    '-',
    'ArrowRight',
    'ArrowRight',
    'ArrowRight',
    'ArrowRight',
    'Backspace',
  ],
  expect: { envelope: env(expr(num(1), glyph('-'), num(5))), caret: rw([], 3) },
  undoToSeed: true,
};
