// The seam — the flat row's adjacency contract (owner ruling 2026-12-19).
//
// A seam is never stored: two operand cells side by side with no glyph between
// them ARE the seam, and the gate decides whether that multiplication is legal.
// A LEGAL seam has exactly ONE caret station — the left cell's own exit, the
// spot the seam paints on; the right cell's entry is not a station there. An
// ILLEGAL seam has TWO flanks, and input lands at both: the same-kind pair
// re-joins on backspace/delete, a mixed pair steps the caret across first.
//
// Every `it` names the acceptance criterion it carries (the task brief,
// "Atomic units and the seam model").

import { describe, expect, it } from 'vitest';

import { env, expr, fn, glyph, num, pow, sym, tk, unit } from '../demo/builders.js';
import { fromJSON, type Envelope, type NodeJson } from '../src/ast/index.js';
import { backspace, forwardDelete, initSession, resolveMove, typeToken } from '../src/engine/index.js';
import { caretFromHit } from '../src/editor/index.js';
import type { Caret, EditingState, TypedToken } from '../src/engine/index.js';

/** The carets a walk lands on, stopping at the first no-op (the same-state
 *  clamp at a row edge or the null document edge). */
const walk = (envelope: Envelope, from: Caret, dir: 'left' | 'right', steps = 10): Caret[] => {
  const out: Caret[] = [];
  let caret = from;
  for (let i = 0; i < steps; i += 1) {
    const next = resolveMove(envelope, caret, dir);
    if (next === null || JSON.stringify(next) === JSON.stringify(caret)) break;
    out.push(next);
    caret = next;
  }
  return out;
};

const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });

const TOKEN = {
  a: { t: 'leaf', node: { type: 'sym', name: 'a' } } as TypedToken,
  b: { t: 'leaf', node: { type: 'sym', name: 'b' } } as TypedToken,
  five: { t: 'leaf', node: { type: 'num', value: 5 } } as TypedToken,
  mul: { t: 'operator', fn: 'multiply' } as TypedToken,
  plus: { t: 'operator', fn: 'add' } as TypedToken,
  divide: { t: 'divide' } as TypedToken,
  space: { t: 'space' } as TypedToken,
};

const typed = (root: NodeJson, caret: Caret, token: TypedToken): EditingState =>
  typeToken(at(root, caret), token);

/** A state's root as JSON bytes (the shape these criteria pin). */
const j = (state: EditingState): string => JSON.stringify(state.root?.toJSON() ?? null);

/** The cells of a state's root row (the shape these criteria pin). */
const cellsOf = (state: EditingState): NodeJson[] =>
  state.root === null ? [] : ((state.root.toJSON() as { cells?: NodeJson[] }).cells ?? []);

describe('criterion 1 — a legal adjacency exposes exactly ONE caret station', () => {
  it('`2 x`: the seam is the number\'s end; the symbol\'s entry is not a station', () => {
    const e = env(expr(num(2), sym('x')));
    expect(walk(e, tk([0], 0), 'right', 6)).toEqual([tk([0], 1), tk([1], 1)]);
    expect(walk(e, tk([1], 1), 'left', 6)).toEqual([tk([0], 1), tk([0], 0)]);
  });

  it('`50 mm`: one station between the value and the unit', () => {
    const e = env(expr(num(50), unit(null, 'mm')));
    const right = walk(e, tk([0], 0), 'right', 8);
    expect(right.slice(0, 3)).toEqual([tk([0], 1), tk([0], 2), tk([1], 1)]);
  });

  it('`5 (a+b)`: the next rest after the seam is inside the span, never on its fence', () => {
    const e = env(expr(num(5), expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))));
    expect(walk(e, tk([0], 0), 'right', 3)).toEqual([tk([0], 1), tk([1, 1], 0), tk([1, 1], 1)]);
  });

  it('a digit at the one station joins the number, a letter the symbol, an operator splices a glyph cell', () => {
    const seed = (): NodeJson => expr(num(2), sym('x'));
    expect(cellsOf(typed(seed(), tk([0], 1), TOKEN.five))).toEqual([num(25), sym('x')]);
    expect(cellsOf(typed(seed(), tk([0], 1), TOKEN.b))).toEqual([num(2), sym('bx')]);
    expect(cellsOf(typed(seed(), tk([0], 1), TOKEN.mul))).toEqual([num(2), glyph('*'), sym('x')]);
  });
});

describe('criterion 2 — an illegal adjacency keeps two flanks and never blocks input', () => {
  it('`12 34` walks both flanks, and a letter at either one lands', () => {
    const e = env(expr(num(12), num(34)));
    expect(walk(e, tk([0], 0), 'right', 6)).toEqual([tk([0], 1), tk([0], 2), tk([1], 0), tk([1], 1), tk([1], 2)]);
    // the extreme case of the ruling: the letter splices a cell, the seam persists twice
    expect(cellsOf(typed(expr(num(123), num(456)), tk([1], 0), TOKEN.b))).toEqual([num(123), sym('b'), num(456)]);
  });

  it('`x y` keeps two symbol flanks, and a letter at either flank grows that cell', () => {
    const e = env(expr(sym('x'), sym('y')));
    expect(walk(e, tk([0], 0), 'right', 6)).toEqual([tk([0], 1), tk([1], 0), tk([1], 1)]);
    expect(cellsOf(typed(expr(sym('x'), sym('y')), tk([0], 1), TOKEN.b))).toEqual([sym('xb'), sym('y')]);
    expect(cellsOf(typed(expr(sym('x'), sym('y')), tk([1], 0), TOKEN.b))).toEqual([sym('x'), sym('by')]);
  });
});

describe('criterion 3 — same-kind flanks re-join on both keys', () => {
  it('backspace from the right flank joins two numbers, the caret at the join', () => {
    const next = backspace(at(expr(num(123), num(456)), tk([1], 0)));
    expect(cellsOf(next)).toEqual([num(123456)]);
    expect(next.caret).toEqual(tk([0], 3));
  });

  it('delete from the left flank is the mirror', () => {
    const next = forwardDelete(at(expr(num(123), num(456)), tk([0], 3)));
    expect(cellsOf(next)).toEqual([num(123456)]);
    expect(next.caret).toEqual(tk([0], 3));
    // and the row seam itself joins the same way
    expect(cellsOf(forwardDelete(at(expr(num(123), num(456)), { kind: 'row', path: [], index: 1 })))).toEqual([
      num(123456),
    ]);
  });

  it('two symbols re-join into one symbol on both keys', () => {
    expect(cellsOf(backspace(at(expr(sym('x'), sym('y')), tk([1], 0))))).toEqual([sym('xy')]);
    expect(cellsOf(forwardDelete(at(expr(sym('x'), sym('y')), tk([0], 1))))).toEqual([sym('xy')]);
  });
});

describe('criterion 4 — different-kind flanks step first, then nibble (both keys)', () => {
  it('backspace at `x|3` only moves the caret to the left flank', () => {
    const next = backspace(at(expr(sym('x'), num(3)), tk([1], 0)));
    expect(cellsOf(next)).toEqual([sym('x'), num(3)]);
    expect(next.caret).toEqual(tk([0], 1));
  });

  it('the next backspace nibbles the left cell', () => {
    const next = backspace(at(expr(sym('x'), num(3)), tk([0], 1)));
    expect(cellsOf(next)).toEqual([num(3)]);
  });

  it('delete mirrors it: the caret steps to the right flank, then the first character leaves', () => {
    const step = forwardDelete(at(expr(sym('x'), num(34)), tk([0], 1)));
    expect(cellsOf(step)).toEqual([sym('x'), num(34)]);
    expect(step.caret).toEqual(tk([1], 0));
    expect(cellsOf(forwardDelete(step))).toEqual([sym('x'), num(4)]);
  });
});

describe('criterion 5 — space splits eagerly; a row edge has nothing to split', () => {
  it('`12|3456` splits into two number cells, the caret on the new seam\'s right flank', () => {
    const next = typed(expr(num(123456)), tk([0], 2), TOKEN.space);
    expect(cellsOf(next)).toEqual([num(12), num(3456)]);
    expect(next.caret).toEqual(tk([1], 0));
  });

  it('`ab|cd` splits into two symbol cells', () => {
    expect(cellsOf(typed(expr(sym('abcd')), tk([0], 2), TOKEN.space))).toEqual([sym('ab'), sym('cd')]);
  });

  it('a row edge is the defined no-op', () => {
    const before = at(expr(num(12)), { kind: 'row', path: [], index: 1 });
    const after = typeToken(before, TOKEN.space);
    expect(after).toBe(before);
  });
});

describe('criterion 7 — a flush structure has ONE left station: the row boundary', () => {
  // A power's base (and a sub's base label) sits ON the cell's own left edge:
  // its content start and the row boundary in front of the cell are one spot,
  // so only the boundary is a station. Typing and deleting there act on the
  // ROW — never inside the base, which is how a glyph or a fraction used to
  // land inside a power's base with no fence.

  it('`x^2`: the base entry is not a station; the walk goes boundary -> base end -> exponent', () => {
    const e = env(expr(pow(sym('x'), num(2))));
    expect(walk(e, { kind: 'row', path: [], index: 0 }, 'right', 8)).toEqual([
      tk([0, 'base'], 1),
      tk([0, 'exp'], 0),
      tk([0, 'exp'], 1),
      { kind: 'row', path: [], index: 1 },
    ]);
    // and back out the same way: the base's start never appears
    expect(walk(e, tk([0, 'base'], 1), 'left', 4)).toEqual([{ kind: 'row', path: [], index: 0 }]);
  });

  it('`5+|x^2`: the boundary after the glyph is the one station; BS there deletes the glyph', () => {
    const root = expr(num(5), glyph('+'), pow(sym('x'), num(2)));
    const e = env(root);
    const right = walk(e, tk([0], 0), 'right', 9);
    expect(right).toContainEqual({ kind: 'row', path: [], index: 2 });
    expect(right).not.toContainEqual(tk([2, 'base'], 0));
    const bs = backspace(at(root, { kind: 'row', path: [], index: 2 }));
    expect(cellsOf(bs).map((c) => c.type)).toEqual(['num', 'pow']);
  });

  it('typing at the boundary acts on the ROW: a letter joins the base, everything else is a row cell', () => {
    const root = expr(pow(sym('x'), num(2)));
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    // same type joins the base symbol — `x^2` + a -> `ax^2`
    expect(j(typed(root, boundary, TOKEN.a))).toBe(
      '{"type":"expr","cells":[{"type":"pow","base":{"type":"sym","name":"ax"},"exp":{"type":"num","value":2}}]}',
    );
    // a digit is a fresh NUMBER CELL in the row, never inside the base
    expect(cellsOf(typed(root, boundary, TOKEN.five)).map((c) => c.type)).toEqual(['num', 'pow']);
    // an operator is a glyph CELL in the row
    expect(cellsOf(typed(root, boundary, TOKEN.plus)).map((c) => c.type)).toEqual(['glyph', 'pow']);
    // a structure key splices its empty template into the ROW
    const frac = typed(root, boundary, TOKEN.divide);
    expect(cellsOf(frac).map((c) => c.type)).toEqual(['frac', 'pow']);
    expect(cellsOf(frac)[0]).toEqual({ type: 'frac', num: null, den: null });
  });

  it('the retired state, fed directly, reads as the boundary it belongs to', () => {
    const root = expr(pow(sym('x'), num(2)));
    const retired = tk([0, 'base'], 0);
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    expect(j(typed(root, retired, TOKEN.a))).toBe(j(typed(root, boundary, TOKEN.a)));
    expect(cellsOf(typed(root, retired, TOKEN.plus)).map((c) => c.type)).toEqual(['glyph', 'pow']);
  });

  it('`x_max`: the base label is the same spot — a letter joins it, an operator is a row glyph', () => {
    const root = expr({ type: 'sub', base: 'x', sub: 'max' });
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    expect(typed(root, boundary, TOKEN.a).root?.toJSON()).toEqual({
      type: 'expr',
      cells: [{ type: 'sub', base: 'ax', sub: 'max' }],
    });
    // the old crash: `+` at the base label built an expr inside a cell
    expect(cellsOf(typed(root, boundary, TOKEN.plus)).map((c) => c.type)).toEqual(['glyph', 'sub']);
  });

  it('a click at the base left edge seats the boundary, not the retired state', () => {
    const e = env(expr(pow(sym('x'), num(2))));
    expect(caretFromHit(e, { kind: 'node', path: [0], fraction: 0.01 })).toEqual({ kind: 'row', path: [], index: 0 });
  });

  it('BS at a call argument start promotes the argument INTO the row (no nested row)', () => {
    const root = expr(fn('sin', expr(sym('x'))));
    const bs = backspace(at(root, tk([0, 0, 0], 0)));
    expect(j(bs)).toBe('{"type":"expr","cells":[{"type":"sym","name":"x"}]}');
    expect(bs.caret).toEqual(tk([0], 0));
  });
});
