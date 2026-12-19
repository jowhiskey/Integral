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

import { env, expr, glyph, num, pow, sym, tk, unit } from '../demo/builders.js';
import { fromJSON, type Envelope, type NodeJson } from '../src/ast/index.js';
import { backspace, forwardDelete, initSession, resolveMove, typeToken } from '../src/engine/index.js';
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
  b: { t: 'leaf', node: { type: 'sym', name: 'b' } } as TypedToken,
  five: { t: 'leaf', node: { type: 'num', value: 5 } } as TypedToken,
  mul: { t: 'operator', fn: 'multiply' } as TypedToken,
  space: { t: 'space' } as TypedToken,
};

const typed = (root: NodeJson, caret: Caret, token: TypedToken): EditingState =>
  typeToken(at(root, caret), token);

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

describe('criterion 7 — the power keeps its stations (nothing here moves)', () => {
  it('`x^2`: base start, base end, exponent start, exponent end, the row end', () => {
    const e = env(expr(pow(sym('x'), num(2))));
    expect(walk(e, tk([0, 'base'], 0), 'right', 8)).toEqual([
      tk([0, 'base'], 1),
      tk([0, 'exp'], 0),
      tk([0, 'exp'], 1),
      { kind: 'row', path: [], index: 1 },
    ]);
  });
});

describe('criterion 8 — operators are never seams; the projection decides', () => {
  it('two adjacent operator glyphs carry no seam marker', () => {
    for (const root of [
      expr(num(5), glyph('+'), glyph('+'), num(2)),
      expr(num(5), glyph('-'), glyph('-'), num(2)),
      expr(num(5), glyph('*'), glyph('*'), num(2)),
    ]) {
      expect(fromJSON(env(root))!.toMathML()).not.toContain('integral-seam');
    }
  });

  it('`5 + + 2` projects to 7 and `5 * * 2` throws — the evaluator decides, not the editor', () => {
    expect(fromJSON(env(expr(num(5), glyph('+'), glyph('+'), num(2))))!.toMathNode().evaluate()).toBe(7);
    expect(fromJSON(env(expr(num(5), glyph('-'), glyph('-'), num(2))))!.toMathNode().evaluate()).toBe(7);
    expect(() => fromJSON(env(expr(num(5), glyph('*'), glyph('*'), num(2))))!.toMathNode()).toThrow();
  });
});
