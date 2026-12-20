// ONE READER: every key class reads the station, and the last of the old
// readers are dead.
//
// The arc replaced five independent caret readers (movement, click, typing,
// deletion, paint) with one generator. This file pins the last two migrations
// and the behaviour they fixed:
//
// - DELETION reads the station's `spot`, never the caret's shape. The same place
//   used to answer two ways by spelling: at its token edge the key deleted the
//   character, reached as the row junction on the same pixel it returned a noop
//   that moved the caret and deleted nothing ("backspace just moved me").
// - a NOOP carries ZERO ops. A key that means "nothing" must not move the caret;
//   a re-seat is a render concern, never a logged op.
// - the ILLEGAL seam is drawn WIDE and keeps TWO faces, so a structure's own
//   flank beside the red gap is a station (the gap's right side had none, and a
//   click at either edge landed on its left one).
// - R4: the power's base has an END station — a full-height stop between the
//   base and the exponent — and a key typed there obeys the sealed-base rules.
// - R5: the document's right border is a place even when the root ends in a
//   script (a lone `x²` used to wall the caret in).
// - R2: a plain square root has no index place (a phantom □ station stood in the
//   radicand's ↑ path).
// - a slot content reads the same bare as in its one-cell row (the spelling the
//   keys mint), and an envelope the contract would refuse has NO places instead
//   of throwing out of the reader every key calls.

import { describe, expect, it } from 'vitest';

import { asg, env, expr, frac, fn, glyph, num, pow, root, sym, unit, nd, rw, sl, tk } from '../demo/builders.js';
import {
  backspace,
  decideBackspace,
  decideDelete,
  envelopeOf,
  initSession,
  resolveBoundary,
  resolveMove,
  stations,
  typeToken,
  type Caret,
  type TypedToken,
} from '../src/engine/index.js';
import { caretFromHit, type ClickHit } from '../src/editor/click.js';
import type { NodeJson } from '../src/ast/index.js';

const show = (caret: Caret): string => JSON.stringify(caret);
const rootOf = (state: unknown): NodeJson | null => envelopeOf(state as never).root;
const j = (x: unknown): string => JSON.stringify(x);
const at = (root: NodeJson | null, caret: Caret) => ({ ...initSession({ v: 2, root }), caret });
const seats = (root: NodeJson | null): string[] =>
  stations({ v: 2, root })
    .stations.map((s) => show(s.caret))
    .sort();

/** The red gap document: a numerator holding `1` and a skeleton `4/5`. */
const RED_GAP = frac(expr(num(1), frac(num(4), num(5))), num(3));

/** `x` typed at a caret — the tree and the caret it leaves. */
const typedAt = (root: NodeJson | null, caret: Caret, token: TypedToken): { root: NodeJson | null; caret: Caret } => {
  const out = typeToken(at(root, caret), token, { coalesce: false });
  return { root: rootOf(out), caret: out.caret };
};

const letter = (name: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name } });

describe('deletion reads the station, not the caret’s shape', () => {
  it('deletes on every press of the owner’s live sequence, then stops with zero ops', () => {
    // His words: "I backspaced the +, the + deletion created the red gap but with
    // the caret still at the sub fraction, then the next backspace just moved the
    // caret … without deleting anything."
    const withPlus = frac(expr(num(1), glyph('+'), frac(num(4), num(5))), num(3));
    let state = at(withPlus, nd(['num', 2], 'left'));
    // Press 1: the `+` goes, the red gap opens, the caret stays on the gap's
    // LEFT face (the `1`'s end) — the fraction's flank is the right one.
    state = backspace(state);
    expect(rootOf(state)).toEqual(RED_GAP);
    // The landing is that place, spelled by the row's own junction (an alias of
    // the `1`'s end: one place, whichever way the op spells it).
    expect(stations({ v: 2, root: RED_GAP }).stationOf(state.caret)?.caret).toEqual(tk(['num', 0], 1));
    // Press 2: the `1` dies. Before this chunk the key returned a noop that only
    // re-seated the caret here, so the user saw a key that did nothing.
    state = backspace(state);
    expect(rootOf(state)).toEqual(frac(expr(frac(num(4), num(5))), num(3)));
    // Press 3: the row start, the ruled silent no-op — zero ops, caret put.
    const start = { kind: 'row', path: ['num'], index: 0 } as Caret;
    const stop = decideBackspace({ v: 2, root: frac(expr(frac(num(4), num(5))), num(3)) }, start);
    expect(stop.kind).toBe('noop');
    expect(stop.ops).toEqual([]);
    // The decision hands back the place's own spelling (the fraction's left
    // flank is the boundary in front of the row's first cell) — one place.
    const inv = stations({ v: 2, root: frac(expr(frac(num(4), num(5))), num(3)) });
    expect(inv.stationOf(stop.caret)?.key).toBe(inv.stationOf(start)?.key);
  });

  it('answers one place one way, however the caller spells it', () => {
    // The `1`'s in-token end, the row gap on the same pixel, and a node caret on
    // the cell are ONE place: the same op, the same landing.
    // (The gap's RIGHT face is a place of its own — the next test owns that — and
    // a side-less node caret on a cell is its LEFT face, so neither is a spelling
    // of the `1`'s end.)
    const spellings: Caret[] = [tk(['num', 0], 1), rw(['num'], 1)];
    const answers = spellings.map((caret) => {
      const decision = decideBackspace({ v: 2, root: RED_GAP }, caret);
      return j({ kind: decision.kind, ops: decision.ops, caret: decision.caret });
    });
    for (let i = 1; i < answers.length; i += 1) expect(answers[i], show(spellings[i])).toBe(answers[0]);
  });

  it('never carries an op on a noop — for either key, at every station', () => {
    // A noop that logs a caret move is a key that does nothing yet cannot be
    // typed over; the decision contract says zero ops.
    const docs: readonly (readonly [string, NodeJson])[] = [
      ['a seam row', expr(num(5), sym('a'))],
      ['an illegal split', expr(num(12), num(34))],
      ['an illegal split of two kinds', expr(sym('x'), num(3))],
      ['the red gap', RED_GAP],
      ['a call', expr(fn('sin', sym('x')), glyph('+'), sym('y'))],
      ['a lone power', pow(sym('x'), num(2))],
      ['a fraction base', pow(frac(num(1), num(2)), num(2))],
      ['a square root', root(sym('x'))],
      ['an assignment', asg(expr(sym('a')), expr(sym('b'), glyph('+'), sym('c')))],
      ['a quantity', expr(num(10), unit(null, 'kohm'))],
      ['a broken base', expr(num(5), glyph('+'), pow(expr(), num(2)))],
    ];
    for (const [name, doc] of docs) {
      const e = { v: 2, root: doc } as const;
      for (const station of stations(e).stations) {
        for (const [key, decision] of [
          ['BS', decideBackspace(e, station.caret)],
          ['Del', decideDelete(e, station.caret)],
        ] as const) {
          if (decision.kind !== 'noop') continue;
          expect(decision.ops, `${name}: ${key} at ${show(station.caret)} is a noop with ops`).toEqual([]);
        }
      }
    }
  });
});

describe('the illegal seam keeps both faces', () => {
  it('builds the gap’s right face and types into the cell on that side', () => {
    const inv = stations({ v: 2, root: RED_GAP });
    const left = inv.stationOf(tk(['num', 0], 1));
    const right = inv.stationOf(nd(['num', 1], 'left'));
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left?.key).not.toBe(right?.key);
    // ← at the right face is the left face, one press across the red gap.
    expect(resolveMove({ v: 2, root: RED_GAP }, nd(['num', 1], 'left'), 'left')).toEqual(tk(['num', 0], 1));
    expect(resolveMove({ v: 2, root: RED_GAP }, tk(['num', 0], 1), 'right')).toEqual(nd(['num', 1], 'left'));
    // A typed operator at the right face lands BETWEEN the cells — the seam is
    // its own column, and the fraction stays whole beside it.
    expect(typedAt(RED_GAP, nd(['num', 1], 'left'), { t: 'operator', fn: 'add' }).root).toEqual(
      frac(expr(num(1), glyph('+'), frac(num(4), num(5))), num(3)),
    );
    // A letter typed there is a new cell of that row, not a join into the `1`.
    expect(typedAt(RED_GAP, nd(['num', 1], 'left'), letter('y')).root).toEqual(
      frac(expr(num(1), sym('y'), frac(num(4), num(5))), num(3)),
    );
  });

  it('mirrors with the structure on the LEFT (the gap’s left face is its flank)', () => {
    const doc = frac(expr(frac(num(4), num(5)), num(1)), num(3));
    const inv = stations({ v: 2, root: doc });
    const face = inv.stationOf(nd(['num', 0], 'right'));
    expect(face?.spot.kind).toBe('after');
    expect(face?.caret).toEqual(nd(['num', 0], 'right'));
    expect(typedAt(doc, nd(['num', 0], 'right'), { t: 'operator', fn: 'add' }).root).toEqual(
      frac(expr(frac(num(4), num(5)), glyph('+'), num(1)), num(3)),
    );
  });

  it('seats a click on the red gap by half, not on its left edge twice', () => {
    const e = { v: 2, root: RED_GAP } as const;
    const hit = (fraction: number): ClickHit => ({ kind: 'seamGap', path: ['num'], index: 1, seat: 'flanks', fraction });
    expect(caretFromHit(e, hit(0.2))).toEqual(tk(['num', 0], 1));
    expect(caretFromHit(e, hit(0.8))).toEqual(nd(['num', 1], 'left'));
  });
});

describe('R4 — the base has an END station', () => {
  // `(1/2)²` in a row: the fraction is the base, its bar edge the stop between
  // the base and the exponent.
  const doc = expr(pow(expr(frac(num(1), num(2))), num(2)), glyph('+'), sym('x'));
  const END: Caret = nd([0, 'base', 0], 'right');

  it('stands between the base and the exponent, full height', () => {
    const station = stations({ v: 2, root: doc }).stationOf(END);
    expect(station?.paint).toBe('flank');
    expect(station?.flank).toBe('right');
    // ← at the exponent's start is the base's end, not a dive into the numerator.
    expect(resolveMove({ v: 2, root: doc }, tk([0, 'exp'], 0), 'left')).toEqual(END);
    // → from the base's content end crosses the station on the way to the exponent.
    expect(resolveMove({ v: 2, root: doc }, tk([0, 'base', 0, 'num'], 1), 'right')).toEqual(END);
    expect(resolveMove({ v: 2, root: doc }, END, 'right')).toEqual(tk([0, 'exp'], 0));
  });

  it('obeys the base-end guard: a key the base cannot take leaves it BROKEN, seam on the left', () => {
    // The ruled example: `(x/y)|²` + `+` → `(x/y)+⟨seam⟩²`, caret on the seam's
    // LEFT side (the row gap in front of the broken power).
    const typed = typedAt(doc, END, { t: 'operator', fn: 'add' });
    expect(typed.root).toEqual(expr(frac(num(1), num(2)), glyph('+'), pow(expr(), num(2)), glyph('+'), sym('x')));
    expect(typed.caret).toEqual(rw([], 2));
    // … and typing on at that seam fills the broken base: the `y` becomes the
    // power's base, the row keeps its own `+`.
    const filled = typedAt(typed.root, typed.caret, letter('y'));
    expect(filled.root).toEqual(expr(frac(num(1), num(2)), glyph('+'), pow(sym('y'), num(2)), glyph('+'), sym('x')));
    expect(filled.caret).toEqual(tk([2, 'base'], 1));
  });

  it('no-ops at a power with no row to expel into — the base never gains a cell', () => {
    // A power AS the document (a host shape: the `^` key always wraps it in a
    // row) has no row in front of it, so the break cannot spill. It used to fall
    // through to the ordinary flank rule and splice the `+` INTO the sealed base
    // (`base: expr([1/2, +])`), leaving a state whose own seam types nothing.
    // The key is a defined no-op instead: zero ops, the tree untouched.
    const lone = pow(frac(num(1), num(2)), num(2));
    const atEnd: Caret = nd(['base'], 'right');
    expect(stations({ v: 2, root: lone }).stationOf(atEnd)?.paint).toBe('flank');
    const state = { ...initSession({ v: 2, root: lone }), caret: atEnd };
    for (const token of [{ t: 'operator', fn: 'add' } as TypedToken, letter('y')]) {
      const out = typeToken(state, token, { coalesce: false });
      expect(rootOf(out), `token ${JSON.stringify(token)}`).toEqual(lone);
      expect(out.log.length, `token ${JSON.stringify(token)}`).toBe(0);
    }
  });

  it('lets an operand replace the base, expelling the old content in front of the power', () => {
    const typed = typedAt(doc, END, letter('y'));
    expect(typed.root).toEqual(expr(frac(num(1), num(2)), pow(sym('y'), num(2)), glyph('+'), sym('x')));
    expect(typed.caret).toEqual(tk([1, 'base'], 1));
  });
});

describe('R5 / R2 — the frame, and no phantom index', () => {
  it('opens the document border right of a lone powered structure', () => {
    const doc = pow(sym('x'), num(2));
    const inv = stations({ v: 2, root: doc });
    const border = inv.stationOf(nd([], 'right'));
    expect(border).not.toBeNull();
    expect(resolveMove({ v: 2, root: doc }, tk(['exp'], 1), 'right')).toEqual(nd([], 'right'));
    // The escape is a typing seat: `x²` + `+` appends to a fresh row.
    const typed = typedAt(doc, nd([], 'right'), { t: 'operator', fn: 'add' });
    expect(typed.root).toEqual(expr(pow(sym('x'), num(2)), glyph('+')));
    expect(typed.caret).toEqual(rw([], 2));
    // End reaches the frame, and presses there no-op.
    expect(resolveBoundary({ v: 2, root: doc }, tk(['exp'], 1), 'end')).toEqual(nd([], 'right'));
    expect(resolveBoundary({ v: 2, root: doc }, nd([], 'right'), 'end')).toBeNull();
  });

  it('gives a plain square root no index station at all', () => {
    const doc = expr(root(sym('x')), glyph('+'), sym('y'));
    expect(stations({ v: 2, root: doc }).stations.filter((s) => s.caret.kind === 'slot')).toEqual([]);
    // ↑ inside the radicand never rests on a □ that is not drawn.
    expect(resolveMove({ v: 2, root: doc }, tk([0, 'radicand'], 0), 'up')).toBeNull();
  });
});

describe('the model’s floor', () => {
  it('reads a bare slot content exactly like its one-cell row', () => {
    // The keys mint `slot: expr([content])`; hand-built JSON writes the content
    // bare. ONE place either way: a structure's two facing flanks are stations in
    // both spellings, and a key typed at one produces the same tree.
    const call = (): NodeJson => fn('sin', sym('x'));
    const cases: readonly (readonly [string, NodeJson, NodeJson, string])[] = [
      ['a call in a numerator', frac(call(), num(2)), frac(expr(call()), num(2)), 'num'],
      ['a fraction as an assign rhs', asg(sym('x'), frac(num(1), num(2))), asg(sym('x'), expr(frac(num(1), num(2)))), 'rhs'],
    ];
    for (const [name, bare, rowed, slot] of cases) {
      for (const side of ['left', 'right'] as const) {
        const bareFlank = stations({ v: 2, root: bare }).stationOf(nd([slot], side));
        const rowedFlank = stations({ v: 2, root: rowed }).stationOf(nd([slot, 0], side));
        expect(bareFlank, `${name}: the bare spelling owns no ${side} flank`).not.toBeNull();
        expect(rowedFlank, `${name}: the row spelling owns no ${side} flank`).not.toBeNull();
        // The same key at either flank builds the same formula.
        const typedBare = typedAt(bare, nd([slot], side), letter('y'));
        const typedRowed = typedAt(rowed, nd([slot, 0], side), letter('y'));
        expect(typedRowed.root, `${name}: ${side} flank`).toEqual(typedBare.root);
      }
    }
  });

  it('has no places at all for an envelope the contract would refuse', () => {
    // A subscript with no labels: `stations` is the reader every key, click and
    // paint pass runs, so it answers "no places" instead of throwing.
    const broken = { v: 2, root: { type: 'sub' } as unknown as NodeJson } as const;
    expect(stations(broken).stations).toEqual([]);
    expect(stations(broken).stationOf(tk([], 0))).toBeNull();
  });

  it('keeps the base-end stop off a bare token base, which already owns its end', () => {
    // R4 on the other spelling: a token's in-token end IS the power's edge, so no
    // phantom flank stands between it and the exponent.
    const e = expr(pow(sym('x'), num(2)));
    expect(stations({ v: 2, root: e }).stations.filter((s) => s.paint === 'flank')).toEqual([]);
    expect(resolveMove({ v: 2, root: e }, tk([0, 'base'], 1), 'right')).toEqual(tk([0, 'exp'], 0));
  });
});
