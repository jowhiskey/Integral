//
// The base slot is an operand slot, and the engine keeps it so.
//
// A power's base holds ONE legal operand — a number, a symbol, a unit, a
// structure, or one closed paren span — or the PENDING OPERAND (the empty row
// that paints the seam), or the □ (the slot waiting for its first key). Two
// shapes used to sit outside that rule, both reachable from the keyboard:
//
//   • a base that could not hold what it held kept it anyway: a fence typed
//     into a fenced base spliced a dangling glyph INSIDE the base row;
//   • a base that had let go of its content never took it back: `(x)^2` minus
//     its `(` sat at `x)⟨seam⟩²` for good, and the exponent could only return
//     by deleting and retyping it. A call reattaches its argument when the
//     fence closes (`adoptFoldAt`); a power's base reattaches the same way.
//
// These pins TYPE the keys, from `initSession`, and walk to the stations by the
// ruled geography — never by hand-building the state a key should mint.

import { describe, expect, it } from 'vitest';

import { expr, frac, glyph, group, num, pow, sym } from '../demo/builders.js';
import { backspace, forwardDelete, initSession, resolveMove, typeToken } from '../src/engine/index.js';
import { stations } from '../src/engine/stations.js';
import type { Envelope, NodeJson } from '../src/ast/index.js';
import type { Caret, EditingState, Path, TypedToken } from '../src/engine/index.js';

const CLOSE: TypedToken = { t: 'groupClose' };
const OPEN: TypedToken = { t: 'groupOpen' };
const POW: TypedToken = { t: 'pow' };
const DIVIDE: TypedToken = { t: 'divide' };
const ADD: TypedToken = { t: 'operator', fn: 'add' };
const SPACE: TypedToken = { t: 'space' };
const digit = (value: number): TypedToken => ({ t: 'leaf', node: { type: 'num', value } });
const letter = (name: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name } });

/** A run of typed keys from the empty formula — the only way a state arrives. */
const typeAll = (keys: readonly TypedToken[]): EditingState =>
  keys.reduce((state, token) => typeToken(state, token), initSession());

const envelopeNow = (state: EditingState): Envelope => ({ v: 2, root: state.root?.toJSON() ?? null });
const docOf = (state: EditingState): NodeJson | null => state.root?.toJSON() ?? null;
const at = (state: EditingState, caret: Caret): EditingState => ({ ...state, caret });
const seated = (state: EditingState, caret: Caret | null): EditingState => {
  expect(caret, 'the walked station exists').not.toBeNull();
  return at(state, caret as Caret);
};

/** The root row's first station: the caret in front of the formula's first
 *  cell, by the inventory (never a hand-written caret). */
const rowStart = (state: EditingState): Caret => {
  const first = stations(envelopeNow(state)).firstAt([]);
  expect(first, 'the root row owns a first station').not.toBeNull();
  return (first as { caret: Caret }).caret;
};

/** The base's END station by the ruled geography (N5: ← from the exponent's
 *  offset 0 lands on the base end). */
const baseEnd = (state: EditingState, powPath: Path): Caret => {
  const e = envelopeNow(state);
  const expStart = stations(e).firstAt([...powPath, 'exp']);
  expect(expStart, 'the exponent owns a first station').not.toBeNull();
  const back = resolveMove(e, (expStart as { caret: Caret }).caret, 'left');
  expect(back, 'the base end is one step left of the exponent start').not.toBeNull();
  return back as Caret;
};

/** `x/y` raised to `^2` by keys: the fraction first, then the power grabs it. */
const fracPowed = (): EditingState => {
  const built = typeAll([letter('x'), DIVIDE, letter('y')]);
  const out = resolveMove(envelopeNow(built), built.caret, 'right');
  return typeToken(typeToken(seated(built, out), POW), digit(2));
};

/** `(x)^2` by keys: the `)` press leaves the caret on the row's end, where `^`
 *  grabs the whole span. */
const fencedBasePowed = (): EditingState => typeToken(typeToken(typeAll([OPEN, letter('x'), CLOSE]), POW), digit(2));

describe('the pending base is the slot with content beside it, the □ is the slot with none', () => {
  it('`)` `^` `2` mints the power with a PENDING base — the fence stays in the row', () => {
    const closed = typeAll([CLOSE]);
    expect(docOf(closed)).toEqual(expr(glyph(')')));
    const minted = typeToken(closed, POW);
    expect(docOf(minted)).toEqual(expr(glyph(')'), pow(expr(), null)));
    expect(minted.caret).toEqual({ kind: 'slot', path: [1], slot: 'exp' });
    expect(docOf(typeToken(minted, digit(2)))).toEqual(expr(glyph(')'), pow(expr(), expr(num(2)))));
  });

  it('`^` on an empty formula still mints the □ template', () => {
    expect(docOf(typeAll([POW]))).toEqual(pow(null, null));
  });

  it('the fence becomes the base as soon as it closes — `(x+y` added to the left', () => {
    let state = typeAll([CLOSE, POW, digit(2)]);
    state = typeToken(at(state, rowStart(state)), OPEN);
    expect(docOf(state)).toEqual(expr(glyph('('), glyph(')'), pow(expr(), expr(num(2)))));
    state = typeToken(state, letter('x'));
    // the span closed: the base took it, and the exponent is home
    expect(docOf(state)).toEqual(expr(pow(group(sym('x')), expr(num(2)))));
    state = typeToken(state, ADD);
    state = typeToken(state, letter('y'));
    expect(docOf(state)).toEqual(expr(pow(group(expr(sym('x'), glyph('+'), sym('y'))), expr(num(2)))));
  });
});

describe('the base takes back the closed span standing flush in front of it', () => {
  it('`x/y|^2` + `(` in front + `+5` at the base end + `)` is `(x/y+5)^2`', () => {
    let state = fracPowed();
    state = typeToken(at(state, rowStart(state)), OPEN);
    // the fence stands in the row, the base is untouched
    expect(docOf(state)).toEqual(
      expr(glyph('('), pow(expr(frac(expr(sym('x')), expr(sym('y')))), expr(num(2)))),
    );
    state = typeToken(at(state, baseEnd(state, [1])), ADD);
    // the base lets go of the fraction: the seam is where the operand belongs
    expect(docOf(state)).toEqual(
      expr(glyph('('), frac(expr(sym('x')), expr(sym('y'))), glyph('+'), pow(expr(), expr(num(2)))),
    );
    state = typeToken(state, digit(5));
    state = typeToken(state, CLOSE);
    expect(docOf(state)).toEqual(
      expr(pow(group(expr(frac(expr(sym('x')), expr(sym('y'))), glyph('+'), num(5))), expr(num(2)))),
    );
  });

  it('`(x)^2` minus its `(`: the paren in front of the x brings the exponent back in ONE key', () => {
    let state = fencedBasePowed();
    expect(docOf(state)).toEqual(expr(pow(group(sym('x')), expr(num(2)))));
    // Backspace on the base's own open fence — walked to, two steps left of the
    // base end (the open fence's pixel is the x's start): the surviving cells
    // spill and the base pends.
    let seat = baseEnd(state, [0]);
    for (let i = 0; i < 2; i += 1) {
      const back = resolveMove(envelopeNow(state), seat, 'left');
      expect(back, 'the base-row walk reaches the open fence').not.toBeNull();
      seat = back as Caret;
    }
    expect(seat).toEqual({ kind: 'token', path: [0, 'base', 1], index: 0 });
    state = backspace(at(state, seat));
    expect(docOf(state)).toEqual(expr(sym('x'), glyph(')'), pow(expr(), expr(num(2)))));
    expect(state.caret).toEqual({ kind: 'row', path: [], index: 2 });
    // the paren back in front of the x — one key, and the exponent is home
    state = typeToken(at(state, rowStart(state)), OPEN);
    expect(docOf(state)).toEqual(expr(pow(group(sym('x')), expr(num(2)))));
    // the same pixel, now inside the base it adopted
    expect(state.caret).toEqual({ kind: 'row', path: [0, 'base'], index: 1 });
  });

  it('the fence-deletion round trip: the `)` at the seam restores the powered group', () => {
    const built = typeAll([OPEN, letter('a'), ADD, letter('b'), CLOSE]);
    const powed = typeToken(typeToken(built, POW), digit(2));
    const before = docOf(powed);
    expect(before).toEqual(expr(pow(group(expr(sym('a'), glyph('+'), sym('b'))), expr(num(2)))));
    const spilled = backspace(at(powed, baseEnd(powed, [0])));
    expect(docOf(spilled)).toEqual(
      expr(glyph('('), sym('a'), glyph('+'), sym('b'), pow(expr(), expr(num(2)))),
    );
    const healed = typeToken(at(spilled, baseEnd(spilled, [4])), CLOSE);
    expect(docOf(healed)).toEqual(before);
  });
});

describe('a base that cannot hold what it holds lets go of it', () => {
  it('a fence typed at a fenced base end throws the whole base into the row', () => {
    const state = fencedBasePowed();
    const after = typeToken(at(state, baseEnd(state, [0])), OPEN);
    expect(docOf(after)).toEqual(
      expr(glyph('('), sym('x'), glyph(')'), glyph('('), pow(expr(), expr(num(2)))),
    );
    // the caret crosses the boundary with the cells it was standing among
    expect(after.caret).toEqual({ kind: 'row', path: [], index: 4 });
  });

  it('a space at a bare base end spills it, and no span adopts it back', () => {
    const powed = typeToken(typeToken(typeAll([digit(5)]), POW), digit(2));
    const spilled = typeToken(at(powed, baseEnd(powed, [0])), SPACE);
    expect(docOf(spilled)).toEqual(expr(num(5), pow(expr(), expr(num(2)))));
  });

  it('a span INSIDE an open fence is no flush group: the wrap never unwraps itself', () => {
    // `x^2` broken at its base end, then `((a` typed in front of the power and
    // the stale `x` deleted: the span closes at the power's neighbour, but it
    // stands inside the fence the user just opened — adopting it would unwrap
    // the outer `(`.
    const powed = typeToken(typeToken(typeAll([letter('x')]), POW), digit(2));
    const spilled = typeToken(at(powed, baseEnd(powed, [0])), SPACE);
    let state = typeToken(at(spilled, rowStart(spilled)), OPEN);
    state = typeToken(state, OPEN);
    state = typeToken(state, letter('a'));
    state = forwardDelete(state); // the stale `x` no longer belongs there
    state = typeToken(state, CLOSE);
    expect(docOf(state)).toEqual(
      expr(glyph('('), glyph('('), sym('a'), glyph(')'), pow(expr(), expr(num(2)))),
    );
  });
});
