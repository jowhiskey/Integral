// @vitest-environment jsdom
// Structure interop on exprs (2026-12-15 expr-node rework, chunk 5 —
// ENGINE + AST): structure keys (/ ^) grab the left-adjacent operand unit of
// an expr into a structure CELL whose slots hold exprs (ruling 1 — slots hold
// expr nodes; a paren span grabs whole = ruling 8's fully-paren-wrapped pow
// base; a valued unit as a pow base splits its value out); `=` at a ROOT expr
// splits the row into the assign's lhs/rhs exprs (A1; non-root: no-op per A5);
// T5 converts a known-function sym cell into an fn cell (T10 close rule);
// `)` completes an open fn ancestor before splicing a glyph; a comma splits a
// direct fn-arg expr into two expr args; typing into an empty slot/arg inside
// an expr subtree wraps the content in an expr; insertRoot/insertSubscript
// take expr runs/cells. assignLhsName unwraps a single-cell expr. Slots
// universally hold exprs — a slot outside any expr subtree wraps on typing
// too. Every state is pinned fromJSON-legal with a resolving caret.

import { describe, expect, it } from 'vitest';

import {
  fromJSON,
  isEvaluable,
  toMathML,
  type Envelope,
  type ExprGlyph,
  type NodeJson,
} from '../src/ast/index.js';

import {
  caretResolves,
  envelopeOf,
  initSession,
  insertRoot,
  insertSubscript,
  redo,
  typeToken,
  undo,
  type Caret,
  type EditingState,
  type TypedToken,
} from '../src/engine/index.js';

import { buildMathML } from '../src/editor/mathml-dom.js';
import { shape } from './editor-support.js';

const num = (value: number, dot = false): NodeJson => (dot ? { type: 'num', value, dot: true } : { type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const fn = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const fnOpen = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args, close: false });
/** A quantity row: the number cell beside the unit-label cell. */
const unit = (value: NodeJson | null, u: string): NodeJson =>
  value === null ? { type: 'unit', unit: u } : expr(value, { type: 'unit', unit: u });
const sub = (base: string, s: string): NodeJson => ({ type: 'sub', base, sub: s });
const rootn = (radicand: NodeJson | null): NodeJson => ({ type: 'root', radicand });
const assign = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson => ({ type: 'assign', lhs, rhs });
const env = (root: NodeJson | null): Envelope => ({ v: 2, root });

const wrap = (x: unknown): unknown =>
  x !== null && typeof x === 'object' && !Array.isArray(x) && (x as { v?: unknown }).v === 2 ? x : { v: 2, root: x };
const at = (seed: unknown, caret: Caret): EditingState => ({ ...initSession(wrap(seed)), caret });

const row = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const token = (path: readonly (number | string)[], index: number, label?: 'base' | 'sub'): Caret =>
  label === undefined ? { kind: 'token', path, index } : { kind: 'token', path, index, label };
const slotc = (path: readonly (number | string)[], slot: string): Caret => ({ kind: 'slot', path, slot } as Caret);

const digit = (d: number): TypedToken => ({ t: 'leaf', node: { type: 'num', value: d } });
const letter = (l: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name: l } });
const opAdd = (): TypedToken => ({ t: 'operator', fn: 'add' });

/** The oracle: the envelope re-parses through fromJSON and the caret resolves. */
function legal(state: EditingState): void {
  const e = envelopeOf(state);
  fromJSON(e);
  expect(caretResolves(state.root, state.caret)).toBe(true);
}

const rootOf = (state: EditingState): NodeJson => envelopeOf(state).root as NodeJson;
const cellsOf = (state: EditingState): NodeJson[] => (rootOf(state) as { cells: NodeJson[] }).cells;
const j = (x: unknown): string => JSON.stringify(x);

describe('chunk 5 — structure keys (/ ^) inside an expr', () => {
  it('seam at row end grabs the left unit only; slots hold exprs; caret in the □ slot', () => {
    const s1 = typeToken(at(expr(num(2), glyph('+'), num(3)), row([], 3)), { t: 'divide' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+'), frac(expr(num(3)), null)]);
    expect(s1.caret).toEqual(slotc([2], 'den'));
  });
  it('seam after an operator glyph splices the empty template and moves nothing', () => {
    const s1 = typeToken(at(expr(num(2), glyph('+'), num(3)), row([], 2)), { t: 'divide' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+'), frac(null, null), num(3)]);
    expect(s1.caret).toEqual(slotc([2], 'num'));
  });
  it('the same station under `^` and `_` leaves the operand where it stands', () => {
    const s1 = typeToken(at(expr(num(2), glyph('+'), num(3)), row([], 2)), { t: 'pow' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), glyph('+'), pow(null, null), num(3)]);
    expect(s1.caret).toEqual(slotc([2], 'exp'));
    const s2 = insertSubscript(at(expr(num(2), glyph('+'), num(3)), row([], 2)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(2), glyph('+'), sub('', ''), num(3)]);
    expect(s2.caret).toEqual(token([2], 0, 'base'));
  });
  it('row start splices the empty template; caret in the entry slot (num for /, exp for ^)', () => {
    const s1 = typeToken(at(expr(num(2)), row([], 0)), { t: 'divide' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([frac(null, null), num(2)]);
    expect(s1.caret).toEqual(slotc([0], 'num'));
    const s2 = typeToken(at(expr(num(2)), row([], 0)), { t: 'pow' });
    legal(s2);
    expect(cellsOf(s2)).toEqual([pow(null, null), num(2)]);
    expect(s2.caret).toEqual(slotc([0], 'exp'));
  });
  it('interior token offset splits the token into the two expr slots', () => {
    const s1 = typeToken(at(expr(num(123)), token([0], 1)), { t: 'divide' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([frac(expr(num(1)), expr(num(23)))]);
    expect(s1.caret).toEqual(row([0, 'den'], 0));
  });
  it('a row start splices the empty template — the token stays where it stands', () => {
    // At the first cell's own start there is no operand unit ENDING at the caret
    // to grab, so `/` inserts the empty template at the boundary and nothing
    // moves. The row-gap spelling of that boundary (`row([],0)`) is the same
    // place and types the same formula — one spot, one answer.
    const s1 = typeToken(at(expr(num(123)), token([0], 0)), { t: 'divide' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([frac(null, null), num(123)]);
    expect(s1.caret).toEqual(slotc([0], 'num'));
    expect(envelopeOf(typeToken(at(expr(num(123)), row([], 0)), { t: 'divide' })).root).toEqual(envelopeOf(s1).root);
  });
  it('pow grabs a paren span whole — ruling 8: the base is fully paren-wrapped', () => {
    const s1 = typeToken(at(expr(glyph('('), num(2), glyph('+'), num(3), glyph(')')), row([], 5)), { t: 'pow' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([pow(expr(glyph('('), num(2), glyph('+'), num(3), glyph(')')), null)]);
    expect(s1.caret).toEqual(slotc([0], 'exp'));
    // the resulting tree evaluates: (2+3)^□ is incomplete; fill the exp
    const s2 = typeToken(at(expr(pow(expr(glyph('('), num(2), glyph('+'), num(3), glyph(')')), expr(num(2)))), row([], 1)), digit(0));
    legal(s2);
    const filled = expr(pow(expr(glyph('('), num(2), glyph('+'), num(3), glyph(')')), expr(num(2))));
    expect(isEvaluable(fromJSON(env(filled)))).toBe(true);
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(fromJSON(env(filled))!.toMathNode().evaluate({})).toBe(25);
  });
  it('pow at a row end grabs only the last unit — a multi-unit base is never constructed (ruling 8)', () => {
    const s1 = typeToken(at(expr(sym('a'), glyph('+'), sym('b')), row([], 3)), { t: 'pow' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([sym('a'), glyph('+'), pow(expr(sym('b')), null)]);
    expect(s1.caret).toEqual(slotc([2], 'exp'));
  });
  it('a pow at the end of a quantity row grabs the LABEL — the number stays its own cell', () => {
    // `50 mm` + `^` is 50·mm²: a unit carries no value, so there is nothing to
    // split and the base is one operand unit.
    const s1 = typeToken(at(expr(num(50), unit(null, 'mm')), row([], 2)), { t: 'pow' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(50), pow(expr(unit(null, 'mm')), null)]);
    expect(s1.caret).toEqual(slotc([1], 'exp'));
  });
  it('a grabbed structure evaluates through the placeholder splice', () => {
    const s0 = at(expr(num(5), glyph('+'), num(7)), row([], 3));
    const s1 = typeToken(s0, { t: 'divide' }); // 5 + 7|
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(5), glyph('+'), frac(expr(num(7)), null)]);
    const s2 = typeToken(s1, digit(3)); // den □ → expr[3] (void wrap, chunk 5)
    legal(s2);
    expect(cellsOf(s2)).toEqual([num(5), glyph('+'), frac(expr(num(7)), expr(num(3)))]);
    const filled = expr(num(5), glyph('+'), frac(expr(num(7)), expr(num(3))));
    expect(isEvaluable(fromJSON(env(filled)))).toBe(true);
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(fromJSON(env(filled))!.toMathNode().evaluate({})).toBeCloseTo(5 + 7 / 3);
  });
});

describe('chunk 5 — assign at a root expr (A1 on cells; A5 non-root no-op)', () => {
  it('seam split: lhs/rhs are exprs; caret at the rhs start', () => {
    const s1 = typeToken(at(expr(num(2), glyph('+'), num(3)), row([], 2)), { t: 'assign' });
    legal(s1);
    expect(rootOf(s1)).toEqual(assign(expr(num(2), glyph('+')), expr(num(3))));
    expect(s1.caret).toEqual(row(['rhs'], 0));
  });
  it('row start: □ lhs + the content as rhs; row end: the content as lhs + □ rhs', () => {
    const s1 = typeToken(at(expr(sym('a')), row([], 0)), { t: 'assign' });
    legal(s1);
    expect(rootOf(s1)).toEqual(assign(null, expr(sym('a'))));
    expect(s1.caret).toEqual(row(['rhs'], 0));
    const s2 = typeToken(at(expr(sym('a')), row([], 1)), { t: 'assign' });
    legal(s2);
    expect(rootOf(s2)).toEqual(assign(expr(sym('a')), null));
    expect(s2.caret).toEqual(slotc([], 'rhs'));
  });
  it('interior token split: the halves join their sides', () => {
    const s1 = typeToken(at(expr(sym('ab')), token([0], 1)), { t: 'assign' });
    legal(s1);
    expect(rootOf(s1)).toEqual(assign(expr(sym('a')), expr(sym('b'))));
  });
  it('a single-cell expr lhs keeps the name channel: x=2 evaluates (assignLhsName unwraps)', () => {
    const root = assign(expr(sym('x')), expr(num(2)));
    const parsed = fromJSON(env(root));
    expect(isEvaluable(parsed)).toBe(true);
    // @ts-expect-error mathjs Node.evaluate takes a scope
    expect(parsed!.toMathNode().evaluate({})).toEqual(2);
    // a multi-cell lhs declines evaluation but stays storable
    const declined = assign(expr(sym('a'), glyph('+'), sym('b')), expr(num(2)));
    expect(isEvaluable(fromJSON(env(declined)))).toBe(false);
    expect(() => fromJSON(env(declined))).not.toThrow();
  });
  it('assign inside a non-root expr is a silent no-op (A5)', () => {
    const s0 = at(frac(expr(sym('a')), expr(sym('b'))), row(['den'], 1));
    expect(typeToken(s0, { t: 'assign' })).toBe(s0);
  });
});

describe('chunk 5 — T5 in expr + closeKey completing an open fn', () => {
  it('`(` after a known-function sym cell converts it into an fn cell (close per T10)', () => {
    const s1 = typeToken(at(expr(sym('sin')), token([0], 3)), { t: 'groupOpen' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([fn('sin', null)]);
    expect(s1.caret).toEqual(row([0], 0));
    // T10: content right of the caret → the fn stays open (close = false)
    const s2 = typeToken(at(expr(sym('sin'), glyph('+'), num(2)), token([0], 3)), { t: 'groupOpen' });
    legal(s2);
    expect(cellsOf(s2)).toEqual([fnOpen('sin'), glyph('+'), num(2)]);
    // a bare head owns no interior station: the caret rests at its single seam
    expect(s2.caret).toEqual(row([], 1));
  });
  it('`(` at a seam right after a function sym converts the left unit (close per T10)', () => {
    const s1 = typeToken(at(expr(sym('sin'), num(5)), row([], 1)), { t: 'groupOpen' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([fnOpen('sin'), num(5)]);
    expect(s1.caret).toEqual(row([], 1));
  });
  it('`(` after a non-function sym still splices a glyph cell (chunk-2 surface)', () => {
    const s1 = typeToken(at(expr(sym('x')), token([0], 1)), { t: 'groupOpen' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([sym('x'), glyph('(')]);
  });
  it('typing into the fresh fn arg wraps it in an expr (fn args = exprs)', () => {
    const s1 = typeToken(at(expr(sym('sin')), token([0], 3)), { t: 'groupOpen' });
    const s2 = typeToken(s1, digit(2));
    legal(s2);
    expect(cellsOf(s2)).toEqual([fn('sin', expr(num(2)))]);
    expect(s2.caret).toEqual(token([0, 0, 0], 1));
  });
  it('`)` after an open head fences the span into the call, never a glyph', () => {
    // An open head holds no arguments of its own, so `sin( 2` is a bare head
    // cell plus a row cell; the `)` fences the span into one argument.
    const s0 = at(expr(fnOpen('sin'), num(2)), row([], 2));
    const s1 = typeToken(s0, { t: 'groupClose' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([fn('sin', expr(num(2)))]);
    expect(j(envelopeOf(s1))).not.toContain('"glyph"');
  });
  it('`)` with no open container splices a glyph cell (pairs by the local scan)', () => {
    const s0 = at(expr(glyph('('), num(2)), row([], 2));
    const s1 = typeToken(s0, { t: 'groupClose' });
    legal(s1);
    expect(cellsOf(s1)).toEqual([glyph('('), num(2), glyph(')')]);
  });
});

describe('chunk 5 — comma splits a direct fn arg into two expr args', () => {
  it('at the arg end: append a pending arg, caret on the fn args row', () => {
    const s1 = typeToken(at(fn('f', expr(sym('a'), glyph('+'), sym('b'))), row([0], 3)), { t: 'comma' });
    legal(s1);
    expect((rootOf(s1) as { args: NodeJson[] }).args).toEqual([expr(sym('a'), glyph('+'), sym('b')), null]);
    expect(s1.caret).toEqual(row([], 1));
  });
  it('mid-arg: the left run stays, the right run becomes the new arg', () => {
    const s1 = typeToken(at(fn('f', expr(sym('a'), glyph('+'), sym('b'))), row([0], 1)), { t: 'comma' });
    legal(s1);
    expect((rootOf(s1) as { args: NodeJson[] }).args).toEqual([expr(sym('a')), expr(glyph('+'), sym('b'))]);
    expect(s1.caret).toEqual(row([1], 0));
  });
});

describe('chunk 5 — void slots inside an expr subtree fill with exprs (slots hold exprs)', () => {
  it('typing a digit into a structure slot of an expr cell wraps it in an expr', () => {
    const s0 = at(expr(frac(expr(num(1)), null)), slotc([0], 'den'));
    const s1 = typeToken(s0, digit(5));
    legal(s1);
    expect(cellsOf(s1)).toEqual([frac(expr(num(1)), expr(num(5)))]);
    expect(s1.caret).toEqual(token([0, 'den', 0], 1));
  });
  it('an operator at such a void wraps as a glyph cell of the slot expr', () => {
    const s0 = at(expr(frac(expr(sym('a')), null)), slotc([0], 'den'));
    const s1 = typeToken(s0, opAdd());
    legal(s1);
    expect(cellsOf(s1)).toEqual([frac(expr(sym('a')), expr(glyph('+')))]);
    expect(s1.caret).toEqual(row([0, 'den'], 1));
  });
  it('chunk 6 rewire: a slot OUTSIDE any expr subtree wraps too (slots universally hold exprs)', () => {
    const s0 = at(frac(num(1), null), slotc([], 'den'));
    const s1 = typeToken(s0, digit(5));
    legal(s1);
    expect(rootOf(s1)).toEqual(frac(num(1), expr(num(5))));
    expect(s1.caret).toEqual(token(['den', 0], 1));
    // a pending fn arg outside any expr wraps the same way
    const s2 = typeToken(at(fn('f', null), row([], 0)), letter('x'));
    legal(s2);
    expect(rootOf(s2)).toEqual(fn('f', expr(sym('x'))));
    expect(s2.caret).toEqual(token([0, 0], 1));
  });
  it('typing into a pending fn arg cell inside an expr wraps it in an expr', () => {
    const s0 = at(expr(fn('f', null)), row([0], 0));
    const s1 = typeToken(s0, letter('x'));
    legal(s1);
    expect(cellsOf(s1)).toEqual([fn('f', expr(sym('x')))]);
    expect(s1.caret).toEqual(token([0, 0, 0], 1));
  });
});

describe('chunk 5 — insertRoot / insertSubscript inside an expr', () => {
  it('insertRoot forward-grabs the right cell run as the radicand expr', () => {
    const s1 = insertRoot(at(expr(sym('a'), glyph('+'), num(2)), row([], 2)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([sym('a'), glyph('+'), rootn(expr(num(2)))]);
    expect(s1.caret).toEqual(row([2, 'radicand'], 0));
    const s2 = insertRoot(at(expr(sym('a'), glyph('+'), num(2)), row([], 1)));
    legal(s2);
    expect(cellsOf(s2)).toEqual([sym('a'), rootn(expr(glyph('+'), num(2)))]);
  });
  it('insertRoot with nothing right of the caret splices the □ template', () => {
    const s1 = insertRoot(at(expr(sym('a')), row([], 1)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([sym('a'), rootn(null)]);
    expect(s1.caret).toEqual(slotc([1], 'radicand'));
  });
  it('insertSubscript converts the left-adjacent sym cell; the label types flat', () => {
    const s1 = insertSubscript(at(expr(sym('x'), num(2)), row([], 1)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([sub('x', ''), num(2)]);
    expect(s1.caret).toEqual(token([0], 0, 'sub'));
    const s2 = typeToken(s1, letter('m'));
    legal(s2);
    expect(cellsOf(s2)).toEqual([sub('x', 'm'), num(2)]);
  });
  it('insertSubscript without a convertible head splices the empty template cell', () => {
    const s1 = insertSubscript(at(expr(num(2)), row([], 1)));
    legal(s1);
    expect(cellsOf(s1)).toEqual([num(2), sub('', '')]);
    expect(s1.caret).toEqual(token([1], 0, 'base'));
  });
});

describe('chunk 5 — undo units on the interop ops', () => {
  it('a structure key is one place op = one undo unit; redo replays byte-exact', () => {
    const s0 = at(expr(num(2), glyph('+'), num(3)), row([], 3));
    const s1 = typeToken(s0, { t: 'divide' });
    expect(s1.log.length).toBe(1);
    const back = undo(s1);
    expect(j(envelopeOf(back))).toBe(j(envelopeOf(s0)));
    expect(back.caret).toEqual(s0.caret);
    const again = redo(back);
    expect(j(envelopeOf(again))).toBe(j(envelopeOf(s1)));
    expect(again.caret).toEqual(s1.caret);
  });
  it('the T5 conversion on a seeded head is one structural unit (S-085: never coalesced)', () => {
    // (a typed `sin` run can never end in a function name — parser-shadowed —
    // so the in-expr T5 head is a seeded/host-built sym cell)
    const s0 = at(expr(sym('sin')), token([0], 3));
    const s1 = typeToken(s0, { t: 'groupOpen' }, { coalesce: true });
    legal(s1);
    expect(cellsOf(s1)).toEqual([fn('sin', null)]);
    expect(s1.log.length).toBe(1); // its own unit even with coalesce armed
    const back = undo(s1);
    expect(j(envelopeOf(back))).toBe(j(envelopeOf(s0)));
  });
});

describe('chunk 5 — editor: structure cells inside an expr render byte-parallel', () => {
  it('DOM shape == parsed toMathML for an expr carrying frac/pow cells + an assign root', () => {
    const parser = new DOMParser();
    const roots: NodeJson[] = [
      expr(frac(expr(num(1)), expr(num(2))), glyph('+'), pow(expr(sym('x')), expr(num(2))), glyph('*'), num(3)),
      assign(expr(sym('x')), expr(num(2), glyph('+'), num(3))),
      expr(fn('sin', expr(num(2), glyph('+'), num(3)))),
      expr(frac(expr(num(1)), null)),
      // the three carriers: the product dot, the value-unit space, the wide red
      // seam marker
      expr(num(5), sym('x')),
      unit(num(50), 'mm'),
      expr(sym('a'), sym('b')),
      // a row that paints all of it at once: 1·x⟨seam⟩23
      expr(num(1), sym('x'), num(23)),
      // a structure cell is a licensed left operand too: a·x²
      expr(sym('a'), pow(expr(sym('x')), expr(num(2)))),
      // a BROKEN base: the seam in the base slot, no □, no row carrier beside it
      expr(num(5), pow(expr(), expr(num(2)))),
      expr(sym('x'), glyph('+'), pow(expr(), expr(num(2)))),
    ];
    for (const root of roots) {
      const parsed = fromJSON(env(root))!;
      const rendered = buildMathML(parsed, document);
      const parsedMath = parser.parseFromString(toMathML(parsed), 'text/html').body.firstElementChild!;
      expect(shape(rendered.math)).toBe(shape(parsedMath));
    }
  });
  it('a filled slot expr renders its cells inside the structure (mfrac of mrows)', () => {
    const parsed = fromJSON(env(expr(frac(expr(num(1)), expr(num(2))))))!;
    expect(shape(buildMathML(parsed, document).math)).toBe(
      '<math><mrow><mfrac><mrow><mn>#1</mn></mrow><mrow><mn>#2</mn></mrow></mfrac></mrow></math>',
    );
  });
});
