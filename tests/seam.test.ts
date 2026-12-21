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

import { env, expr, fn, frac, glyph, num, pow, rw, sub, sym, tk, unit } from '../demo/builders.js';
import { fromJSON, isEvaluable, toMathML, type Envelope, type NodeJson } from '../src/ast/index.js';
import { backspace, caretResolvesIn, envelopeOf, forwardDelete, initSession, resolveMove, typeToken } from '../src/engine/index.js';
import { stations } from '../src/engine/stations.js';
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

/** A SEEDED state. The illegal adjacencies these pins work on are host shapes —
 *  typing never mints them — so they are seeded, but through `initSession` and
 *  never through hand-built JSON. The caret a pin names must be a place the
 *  model owns: a seed that addresses no station would be a pin asserting against
 *  a state the editor cannot reach. Everything that CAN be typed in this suite
 *  is typed (`typed` below). */
const at = (root: NodeJson | null, caret: Caret): EditingState => {
  const state = initSession({ v: 2, root });
  expect(caretResolvesIn(envelopeOf(state), caret), `seeded caret ${JSON.stringify(caret)} addresses no place`).toBe(true);
  return { ...state, caret };
};

const TOKEN = {
  a: { t: 'leaf', node: { type: 'sym', name: 'a' } } as TypedToken,
  b: { t: 'leaf', node: { type: 'sym', name: 'b' } } as TypedToken,
  five: { t: 'leaf', node: { type: 'num', value: 5 } } as TypedToken,
  seven: { t: 'leaf', node: { type: 'num', value: 7 } } as TypedToken,
  dot: { t: 'dot' } as TypedToken,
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

  it('`50 mm`: one station between the value and the unit — the number\'s exit', () => {
    const e = env(expr(num(50), unit(null, 'mm')));
    const right = walk(e, tk([0], 0), 'right', 8);
    // the seam is the number's own exit (one station); the label is ATOMIC, so
    // it owns no in-label station and the next rest is the row gap behind it
    expect(right.slice(0, 3)).toEqual([tk([0], 1), tk([0], 2), rw([], 2)]);
    expect(right).not.toContainEqual(tk([1], 1));
    expect(right).not.toContainEqual(tk([1], 2));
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

  it('`a 5` keeps two flanks, and a letter at either flank lands there', () => {
    // The still-illegal mixed pair: a name never takes a number. (Two symbols
    // are a LICENSED product now — they have ONE station, see criterion 1.)
    const e = env(expr(sym('a'), num(5)));
    expect(walk(e, tk([0], 0), 'right', 6)).toEqual([tk([0], 1), tk([1], 0), tk([1], 1)]);
    expect(cellsOf(typed(expr(sym('a'), num(5)), tk([0], 1), TOKEN.b))).toEqual([sym('ab'), num(5)]);
    expect(cellsOf(typed(expr(sym('a'), num(5)), tk([1], 0), TOKEN.b))).toEqual([sym('a'), sym('b'), num(5)]);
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

  it('two symbols are a LICENSED product now: the seam deletes the neighbour cell, no re-join', () => {
    // The painted dot separates two factors, so the pair's one station deletes
    // like every other legal pair's — BS removes the left cell, Delete the
    // right, exactly the rule `5|x` and `50|mm` already follow.
    expect(cellsOf(backspace(at(expr(sym('x'), sym('y')), tk([1], 0))))).toEqual([sym('y')]);
    expect(cellsOf(forwardDelete(at(expr(sym('x'), sym('y')), tk([0], 1))))).toEqual([sym('x')]);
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

  it('a cell edge ARMS the fresh cell — the row ends included — and an empty row is the no-op', () => {
    // Space means "separate the next input" (the owner's premature-gap ruling):
    // at a token edge it arms the force-a-fresh-cell flag IN PLACE — no tree
    // change, no dot, no red seam (the neutral gap is the overlay's paint) — so
    // `x|` + space + `y` stores TWO cells instead of growing one name.
    const one = at(expr(num(12)), { kind: 'row', path: [], index: 1 });
    const armed = typeToken(one, TOKEN.space);
    expect(armed.root).toBe(one.root); // the tree does not change on the press
    expect(armed.caret).toEqual({ ...tk([0], 2), boundary: true });
    expect(cellsOf(typeToken(armed, TOKEN.seven))).toEqual([num(12), num(7)]);
    // … the row's START is the same rule: a leading cell, never a name grown
    // in front of the one that was there
    const start = typeToken(at(expr(sym('x')), { kind: 'row', path: [], index: 0 }), TOKEN.space);
    expect(cellsOf(typeToken(start, TOKEN.a))).toEqual([sym('a'), sym('x')]);
    // … and a MID-ROW legal seam (`x|y`) arms a cell between the two
    const seam = typeToken(at(expr(sym('x'), sym('y')), tk([0], 1)), TOKEN.space);
    expect(cellsOf(typeToken(seam, TOKEN.a))).toEqual([sym('x'), sym('a'), sym('y')]);
    // an EMPTY row has nothing to separate from: the defined no-op
    const empty = at({ type: 'expr', cells: [] } as NodeJson, { kind: 'row', path: [], index: 0 });
    expect(typeToken(empty, TOKEN.space)).toBe(empty);
  });
});

describe('criterion 7 — a flush structure has ONE left station: the content start', () => {
  // A power's base (and a sub's base label) sits ON the cell's own left edge:
  // its content start and the row boundary in front of the cell are one spot,
  // so only one station owns it. A same-type character typed there is a
  // character of that token (`5+x²` + `a` → `5+ax²`) — the column IS the
  // base's own start; every other key acts on the ROW, which is how a glyph or
  // a fraction can never land inside a power's base without a fence.

  it('`x^2`: the base entry is not a second station; the walk goes base end -> exponent -> gap', () => {
    // The flush base start is spelled by the base token's offset 0 (the row
    // boundary in front of it is that same place), so the walk lands there and
    // never on a separate row state. The gap AFTER the power is a station of
    // its own — the exponent's end is on the script line, the gap on the
    // baseline — which is where the deletion rules fire from.
    const e = env(expr(pow(sym('x'), num(2))));
    expect(walk(e, { kind: 'row', path: [], index: 0 }, 'right', 8)).toEqual([
      tk([0, 'base'], 1),
      tk([0, 'exp'], 0),
      tk([0, 'exp'], 1),
      { kind: 'row', path: [], index: 1 },
    ]);
    // out the same way: the base's start is the symbol's own offset 0
    expect(walk(e, tk([0, 'base'], 1), 'left', 4)).toEqual([tk([0, 'base'], 0)]);
  });

  it('`5+|x^2`: the boundary after the glyph is the one station; BS there deletes the glyph', () => {
    const root = expr(num(5), glyph('+'), pow(sym('x'), num(2)));
    const e = env(root);
    const right = walk(e, tk([0], 0), 'right', 9);
    // The boundary after the glyph IS the base token's offset 0 — one station,
    // spelled by the content that owns the spot. Every cell-adding key there
    // acts on the ROW (the flush-left reading in the key policy), so the row
    // placeholder and the station are not two states.
    expect(right).toContainEqual(tk([2, 'base'], 0));
    expect(right).not.toContainEqual({ kind: 'row', path: [], index: 2 });
    const bs = backspace(at(root, { kind: 'row', path: [], index: 2 }));
    expect(cellsOf(bs).map((c) => c.type)).toEqual(['num', 'pow']);
  });

  it('typing at the boundary reads the key class: a letter grows the content, every other key is the row’s', () => {
    const root = expr(pow(sym('x'), num(2)));
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    // A letter JOINS the content's own symbol: the boundary is the base's own
    // start, so `a` then `x^2` is ONE name — the same thing the same key does
    // at the base's in-token end (`x|²` + `a` → `xa²`) and in every context
    // that holds the cell without a flat row (a call argument, a slot, the
    // root). The small dot the renderer paints at every implicit product is
    // what tells the two readings apart on screen.
    expect(typed(root, boundary, TOKEN.a).root?.toJSON()).toEqual({
      type: 'expr',
      cells: [pow(sym('ax'), num(2))],
    });
    // the same key in front of a number, a fraction, a unit or a call splices a
    // cell — those cells have no name for a letter to grow
    expect(cellsOf(typed(expr(num(2), sym('x')), boundary, TOKEN.a)).map((c) => c.type)).toEqual([
      'sym',
      'num',
      'sym',
    ]);
    // a digit is NOT a same-type character at a structure's edge: in front of a
    // number it reads as a new factor, so it is a fresh NUMBER CELL in the row
    expect(cellsOf(typed(root, boundary, TOKEN.five)).map((c) => c.type)).toEqual(['num', 'pow']);
    // an operator is a glyph CELL in the row
    expect(cellsOf(typed(root, boundary, TOKEN.plus)).map((c) => c.type)).toEqual(['glyph', 'pow']);
    // a structure key splices its empty template into the ROW
    const frac = typed(root, boundary, TOKEN.divide);
    expect(cellsOf(frac).map((c) => c.type)).toEqual(['frac', 'pow']);
    expect(cellsOf(frac)[0]).toEqual({ type: 'frac', num: null, den: null });
  });

  it('a letter grows the name in EVERY context that holds a flush structure', () => {
    // Ruled 2026-12-19 (owner, after seeing the surface table): one rule, no
    // context-dependent split. The flat row holds the cell, but the key belongs
    // to the name — the same formula the call argument, the slot and the root
    // already produced. Growing the name squares what a reader might have meant
    // as a factor; the dot at every implicit product is what separates `ax²`
    // (one name) from `a·x²` (two factors) on screen.
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    expect(cellsOf(typed(expr(pow(sym('x'), num(2))), boundary, TOKEN.a))).toEqual([pow(sym('ax'), num(2))]);
    expect(cellsOf(typed(expr(sub('x', '0')), boundary, TOKEN.a))).toEqual([sub('ax', '0')]);
    // A call's argument, a fixed slot and the root hold the structure
    // themselves — the same key, the same answer.
    expect(typed(fn('sin', pow(sym('x'), num(2))), tk([0, 'base'], 0), TOKEN.a).root?.toJSON()).toEqual(
      fn('sin', pow(sym('ax'), num(2))),
    );
    expect(typed(frac(pow(sym('x'), num(2)), num(1)), tk(['num', 'base'], 0), TOKEN.a).root?.toJSON()).toEqual(
      frac(pow(sym('ax'), num(2)), num(1)),
    );
    expect(typed(pow(sym('x'), num(2)), tk(['base'], 0), TOKEN.a).root?.toJSON()).toEqual(pow(sym('ax'), num(2)));
    // and the name still grows from the right at any in-token offset
    expect(typed(expr(pow(sym('x'), num(2))), tk([0, 'base'], 1), TOKEN.a).root?.toJSON()).toEqual(
      expr(pow(sym('xa'), num(2))),
    );
  });

  it('the retired state, fed directly, reads as the place it belongs to', () => {
    const root = expr(pow(sym('x'), num(2)));
    const retired = tk([0, 'base'], 0);
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    // ONE place, one behaviour: the canonical spelling (the content start) and
    // the row spelling type the same formula for every key class.
    expect(j(typed(root, retired, TOKEN.a))).toBe(j(typed(root, boundary, TOKEN.a)));
    expect(cellsOf(typed(root, retired, TOKEN.plus)).map((c) => c.type)).toEqual(['glyph', 'pow']);
    expect(j(typed(root, retired, TOKEN.plus))).toBe(j(typed(root, boundary, TOKEN.plus)));
  });

  it('`x_max`: the base label is the same spot — a letter grows that label too', () => {
    const root = expr({ type: 'sub', base: 'x', sub: 'max' });
    const boundary: Caret = { kind: 'row', path: [], index: 0 };
    // `a` grows the base label into `ax` — ONE cell, never two (`ax_max` is the
    // name the same key produces at the label's own offset 0 and in a slot)
    expect(typed(root, boundary, TOKEN.a).root?.toJSON()).toEqual({
      type: 'expr',
      cells: [{ type: 'sub', base: 'ax', sub: 'max' }],
    });
    // the old crash: `+` at the base label built an expr inside a cell
    expect(cellsOf(typed(root, boundary, TOKEN.plus)).map((c) => c.type)).toEqual(['glyph', 'sub']);
  });

  it('a SEALED base keeps the key: an operator breaks the base, a structure key still exits', () => {
    // A power's base holds one operand as a bare token. A key that cannot EDIT
    // that token lands in the base's own cell position — the old base content
    // is expelled into the row in front of the power, and the key stays where
    // the caret is. An OPERATOR is the row's key there and leaves the base
    // BROKEN (an empty row: the seam paints in the base slot, no □).
    const power = expr(pow(sym('x'), num(2)));
    const baseEnd = tk([0, 'base'], 1);
    const broken = typed(power, baseEnd, TOKEN.plus);
    expect(cellsOf(broken).map((c) => c.type)).toEqual(['sym', 'glyph', 'pow']);
    expect(j(broken)).toBe(
      '{"type":"expr","cells":[{"type":"sym","name":"x"},{"type":"glyph","glyph":"+"},{"type":"pow","base":{"type":"expr","cells":[]},"exp":{"type":"num","value":2}}]}',
    );
    // the seam's left flank is one place, and an operand there FILLS the base
    expect(broken.caret).toEqual({ kind: 'row', path: [], index: 2 });
    expect(j(typeToken(broken, TOKEN.b))).toBe(
      '{"type":"expr","cells":[{"type":"sym","name":"x"},{"type":"glyph","glyph":"+"},{"type":"pow","base":{"type":"sym","name":"b"},"exp":{"type":"num","value":2}}]}',
    );
    // a structure key is not an operand and not an operator: it still acts at
    // the cell's exit, where it grabs the cell it left, in the row
    expect(cellsOf(typed(power, baseEnd, TOKEN.divide)).map((c) => c.type)).toEqual(['frac']);
    expect(j(typed(power, baseEnd, TOKEN.b))).toBe(
      '{"type":"expr","cells":[{"type":"pow","base":{"type":"sym","name":"xb"},"exp":{"type":"num","value":2}}]}',
    );
    // `x_max`: `+` at the END of either label used to throw out of fromJSON
    const sub = expr({ type: 'sub', base: 'x', sub: 'max' });
    const labelEnd = { kind: 'token', path: [0], index: 1, label: 'base' } as Caret;
    const scriptEnd = { kind: 'token', path: [0], index: 3, label: 'sub' } as Caret;
    expect(cellsOf(typed(sub, labelEnd, TOKEN.plus)).map((c) => c.type)).toEqual(['sub', 'glyph']);
    expect(cellsOf(typed(sub, scriptEnd, TOKEN.plus)).map((c) => c.type)).toEqual(['sub', 'glyph']);
  });

  it('a key the name cannot take acts at the CELL exit — never a dead key', () => {
    // A sealed slot's token is text: a letter or digit joins a NAME, a digit or
    // the dot joins a NUMBER. Everything the token cannot take is a sibling
    // cell outside the power — the ruling's "exists OUTSIDE the power" — never
    // the silent no-op it used to be (typing never blocks: it paints or it
    // splices). `space` is the exception: it arms the boundary IN PLACE (T3).
    const numeric = expr(num(5), glyph('+'), pow(num(5), num(2)));
    // a letter into a NUMBER base at the base's START is the row's: a factor in
    // front, the power keeps its base
    expect(cellsOf(typed(numeric, tk([2, 'base'], 0), TOKEN.b)).map((c) => c.type)).toEqual([
      'num', 'glyph', 'sym', 'pow',
    ]);
    // at the base's END the key stays in the base and the old base is EXPELLED
    // into the row: `5+5|²` + `b` → `5+5·b²`, b the ONLY base
    expect(j(typed(numeric, tk([2, 'base'], 1), TOKEN.b))).toBe(
      '{"type":"expr","cells":[{"type":"num","value":5},{"type":"glyph","glyph":"+"},{"type":"num","value":5},{"type":"pow","base":{"type":"sym","name":"b"},"exp":{"type":"num","value":2}}]}',
    );
    const named = expr(num(5), glyph('+'), pow(sym('xy'), num(2)));
    // a digit at a symbol base's START is a new factor (a name never leads with
    // a digit); after the first character it joins the name
    expect(cellsOf(typed(named, tk([2, 'base'], 0), TOKEN.seven)).map((c) => c.type)).toEqual([
      'num', 'glyph', 'num', 'pow',
    ]);
    expect(cellsOf(typed(named, tk([2, 'base'], 2), TOKEN.seven))[2]).toEqual(pow(sym('xy7'), num(2)));
    // the dot joins a number, and beside a symbol it starts the base as `0.`,
    // with the name expelled to the row — the seam sits at the juxtaposition
    expect(cellsOf(typed(numeric, tk([2, 'base'], 1), TOKEN.dot))[2]).toEqual(
      pow({ type: 'num', value: 5, dot: true } as NodeJson, num(2)),
    );
    const dotted = typed(named, tk([2, 'base'], 2), TOKEN.dot);
    expect(j(dotted)).toBe(
      '{"type":"expr","cells":[{"type":"num","value":5},{"type":"glyph","glyph":"+"},{"type":"sym","name":"xy"},{"type":"pow","base":{"type":"num","value":0,"dot":true},"exp":{"type":"num","value":2}}]}',
    );
    expect(dotted.caret).toEqual({ kind: 'token', path: [3, 'base'], index: 2 });
    // space at the base's END expels the base and leaves it BROKEN — the seam
    // in the base slot, the row gap in front of the power as its one place
    const armed = typed(numeric, tk([2, 'base'], 1), TOKEN.space);
    expect(j(armed)).toBe(
      '{"type":"expr","cells":[{"type":"num","value":5},{"type":"glyph","glyph":"+"},{"type":"num","value":5},{"type":"pow","base":{"type":"expr","cells":[]},"exp":{"type":"num","value":2}}]}',
    );
    expect(armed.caret).toEqual({ kind: 'row', path: [], index: 3 });
  });

  it('a BROKEN base paints the seam in the base slot, never a □, and the row paints no second carrier', () => {
    // The pending operand renders as the broken structure it is. `□` means "a
    // slot waiting for its first key"; a broken base is a slot whose content is
    // standing beside it, so the seam takes the slot and the ROW suppresses its
    // own pair carrier at that pixel (one carrier per pixel, like an open call).
    const broken = expr(num(5), pow({ type: 'expr', cells: [] } as NodeJson, num(2)));
    const ast = fromJSON(env(broken));
    const mathml = toMathML(ast);
    expect(mathml).not.toContain('□');
    expect(mathml.match(/integral-seam/g)?.length).toBe(1);
    expect(mathml.match(/integral-dot/g)).toBeNull();
    expect(mathml).toContain('<msup><mspace class="integral-seam"');
    // storable, refused at evaluation (the empty row is not a value), and the
    // caret resolves inside it
    expect(isEvaluable(ast)).toBe(false);
    const slotCaret = { kind: 'slot', path: [1], slot: 'base' } as Caret;
    expect(caretResolvesIn(env(broken), slotCaret)).toBe(true);
    // … and typing at that place FILLS the pending operand (a replace, not an
    // insert into an empty slot: the broken slot still holds its empty row)
    const filled = typeToken(at(broken, slotCaret), TOKEN.b);
    // one shape whichever spelling of the place filled it: the BARE token, the
    // way a sealed base is spelled (a wrapped row would change the typing
    // surface of the fresh base — a name must grow, not gain a cell)
    expect(cellsOf(filled)[1]).toEqual(pow(sym('b'), num(2)));
    expect(isEvaluable(fromJSON(envelopeOf(filled)))).toBe(true);
    // the VOID spelling is the other half of the same place: a □, and no seam
    const voided = fromJSON(env(expr(num(5), pow(null, num(2)))));
    expect(toMathML(voided)).toContain('<mi>□</mi>');
    expect(toMathML(voided)).not.toContain('integral-seam');
  });

  it('a removed FENCE spills the base and breaks it — `a+b)⟨seam⟩²`, resolved again by `*x`', () => {
    // A base's fence IS its grouping: the contract allows a base row only as one
    // operand unit or a fully paren-wrapped row, so deleting either half of the
    // base row's OWN pair cannot leave a base behind — the deleted half is GONE
    // with the key. The content SPILLS into the row in front of the power and
    // the base is left BROKEN, the caret on the seam's left flank (the row gap in
    // front of the power). The spill is one op: one undo unit.
    const fenced = () => expr(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2)));
    const broken = (): NodeJson => pow({ type: 'expr', cells: [] } as NodeJson, num(2));
    // BS takes the `(`: `a+b)` spills, the `(` never survives the key
    const spilled = backspace(at(fenced(), tk([0, 'base', 1], 0)));
    expect(spilled.root?.toJSON()).toEqual(expr(sym('a'), glyph('+'), sym('b'), glyph(')'), broken()));
    expect(spilled.caret).toEqual({ kind: 'row', path: [], index: 0 });
    expect(spilled.log.length).toBe(1);
    // the seam's left flank is the row gap in front of the broken power: an
    // operator there is the ROW's, and the operand after it FILLS the base —
    // which is how `a+b)*x²` resolves the power again. A user walks back to the
    // seam to do it (the spill left the caret at the deleted glyph's gap).
    const multiplied = typeToken({ ...spilled, caret: { kind: 'node', path: [4], side: 'left' } as Caret }, TOKEN.mul);
    expect(cellsOf(multiplied).map((c) => c.type)).toEqual(['sym', 'glyph', 'sym', 'glyph', 'glyph', 'pow']);
    expect(cellsOf(typeToken(multiplied, TOKEN.b))[5]).toEqual(pow(sym('b'), num(2)));
    // the mirror: Del takes the `)`, so what survives in front of the seam is
    // the OPEN half
    expect(forwardDelete(at(fenced(), tk([0, 'base', 3], 1))).root?.toJSON()).toEqual(
      expr(glyph('('), sym('a'), glyph('+'), sym('b'), broken()),
    );
    // a ROW-cell power splices the spilled cells into that row at its own index
    const inRow = expr(num(5), glyph('+'), pow(expr(glyph('('), sym('a'), glyph(')')), num(2)));
    const rowSpill = backspace(at(inRow, tk([2, 'base', 1], 0)));
    expect(rowSpill.root?.toJSON()).toEqual(expr(num(5), glyph('+'), sym('a'), glyph(')'), broken()));
    expect(rowSpill.caret).toEqual({ kind: 'row', path: [], index: 2 });
    // a slot's content holds the spilled cells as ONE row, the caret in it
    const inFrac: NodeJson = { type: 'frac', num: pow(expr(glyph('('), sym('a'), glyph(')')), num(2)), den: num(3) } as NodeJson;
    const fracSpill = backspace(at(inFrac, tk(['num', 'base', 1], 0)));
    expect(fracSpill.caret).toEqual({ kind: 'row', path: ['num'], index: 0 });
    expect(fracSpill.root?.toJSON()).toEqual({
      type: 'frac',
      num: expr(sym('a'), glyph(')'), broken()),
      den: num(3),
    });
    // a CALL argument holds the spilled cells as its own row (an arg cell holds
    // an expr) — never a flat splice into the args array, never a thrown op
    const inCall = expr({ type: 'fn', name: 'sin', args: [pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2))] } as NodeJson);
    const callSpill = backspace(at(inCall, tk([0, 0, 'base', 1], 0)));
    expect(callSpill.caret).toEqual({ kind: 'row', path: [0, 0], index: 0 });
    expect(callSpill.root?.toJSON()).toEqual(
      expr({ type: 'fn', name: 'sin', args: [expr(sym('a'), glyph('+'), sym('b'), glyph(')'), broken())] } as NodeJson),
    );
    // a base that holds a POWER climbs: a sealed base cannot take a row, so the
    // outer power breaks too and the run lands in front of it (one op, no throw,
    // and the caret stays on the seam the first break opened)
    const stacked = pow(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2)), num(9));
    const climbed = backspace(at(expr(stacked), tk([0, 'base', 'base', 1], 0)));
    expect(climbed.root?.toJSON()).toEqual(
      expr(sym('a'), glyph('+'), sym('b'), glyph(')'), broken(), pow({ type: 'expr', cells: [] } as NodeJson, num(9))),
    );
    expect(climbed.caret).toEqual({ kind: 'row', path: [], index: 0 });
    expect(climbed.log.length).toBe(1);
    // an INNER paren is not the base's own pair, so THAT deletion spills nothing
    // itself — but what survives is `( a + b ) )`: one wrapped unit and a
    // DANGLING `)`, and a base holds one legal operand or nothing. The stray
    // fence is why the whole row lets go here (the same rule, read off the
    // surviving content instead of the key).
    const nested = expr(pow(expr(glyph('('), sym('a'), glyph('+'), glyph('('), sym('b'), glyph(')'), glyph(')')), num(2)));
    const inner = backspace(at(nested, tk([0, 'base', 4], 0)));
    expect(cellsOf(inner)).toEqual([
      glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), glyph(')'), broken(),
    ]);
  });

  it('a SUBSCRIPT base is sealed too: a label key acts OUTSIDE the power, never back inside it', () => {
    // A bare base holds any one operand, a subscript included (`x_1` squared).
    // A key a label cannot take acts at the POWER's cell exit; a key that pointed
    // back into the base row would re-enter the station it came from and never
    // terminate (the row spelling has a row; the bare spelling has none).
    const seed = (base: NodeJson) => pow(base, num(2));
    const bare = seed(sub('x', '1'));
    const row = seed(expr(sub('x', '1')));
    const pairs: [Caret, Caret][] = [
      [tk(['base'], 0, 'base'), tk(['base', 0], 0, 'base')],
      [tk(['base'], 1, 'base'), tk(['base', 0], 1, 'base')],
      [tk(['base'], 0, 'sub'), tk(['base', 0], 0, 'sub')],
      [tk(['base'], 1, 'sub'), tk(['base', 0], 1, 'sub')],
    ];
    for (const [bareCaret, rowCaret] of pairs) {
      for (const token of [TOKEN.plus, TOKEN.a, TOKEN.seven, TOKEN.space, TOKEN.divide, TOKEN.dot, TOKEN.mul]) {
        const label = JSON.stringify([rowCaret, token]);
        expect(() => typed(row, rowCaret, token), label).not.toThrow();
        expect(() => typed(bare, bareCaret, token), label).not.toThrow();
      }
    }
    // and the digit a BASE label cannot take is never written into the SCRIPT:
    // it acts outside the power, in both spellings
    expect(j(typed(row, tk(['base', 0], 0, 'base'), TOKEN.seven))).not.toContain('"sub":"17"');
    expect(j(typed(bare, tk(['base'], 0, 'base'), TOKEN.seven))).not.toContain('"sub":"17"');
  });

  it('a click at the base left edge seats the content start — the one station of that pixel', () => {
    // The row boundary in front of the cell and the base's own offset 0 are ONE
    // place, and the click answers in the inventory's spelling: the content
    // start. Typing there then reads the key class (a letter grows the name,
    // everything else acts on the row), so there is no "retired state" left to
    // seat or to skip.
    const e = env(expr(pow(sym('x'), num(2))));
    const hit = caretFromHit(e, { kind: 'node', path: [0], fraction: 0.01 });
    expect(hit).toEqual({ kind: 'token', path: [0, 'base'], index: 0 });
    const inv = stations(e);
    expect(inv.keyOf({ kind: 'row', path: [], index: 0 })).toBe(inv.keyOf(hit));
    expect(j(typed(expr(pow(sym('x'), num(2))), hit, TOKEN.a))).toBe(
      j(typed(expr(pow(sym('x'), num(2))), { kind: 'row', path: [], index: 0 }, TOKEN.a)),
    );
  });

  it('a unit label is ATOMIC: whatever the key, the label never grows or shrinks', () => {
    const root = expr(num(50), unit(null, 'mm'));
    const behind: Caret = { kind: 'row', path: [], index: 2 };
    const inFront = tk([0], 2); // the seam's one station = the number's own exit
    // BS behind the label deletes the WHOLE cell, the number staying put
    const bs = backspace(at(root, behind));
    expect(cellsOf(bs)).toEqual([num(50)]);
    expect(bs.caret).toEqual({ kind: 'row', path: [], index: 1 });
    // and Del in front of it does the same (the mirror)
    expect(cellsOf(forwardDelete(at(root, inFront)))).toEqual([num(50)]);
    // a caret fed INTO the label types at the row edge it is nearest, never in
    // the label: a letter there is a fresh cell, and `mm` stays `mm`
    const seeded = typed(root, tk([1], 1), TOKEN.b);
    expect(cellsOf(seeded).map((c) => c.type)).toEqual(['num', 'sym', 'unit']);
    expect(cellsOf(seeded)[2]).toEqual(unit(null, 'mm'));
    // a unit pair NEVER merges: the key takes the whole cell beside the seam
    // (two symbols would re-join into one; two units have no legal join)
    const pair = expr(unit(null, 'mm'), unit(null, 'cm'));
    const merged = backspace(at(pair, { kind: 'row', path: [], index: 1 }));
    expect(cellsOf(merged)).toEqual([unit(null, 'cm')]);
    expect(merged.caret).toEqual({ kind: 'row', path: [], index: 0 });
  });

  it('BS at a call argument start promotes the argument INTO the row (no nested row)', () => {
    const root = expr(fn('sin', expr(sym('x'))));
    const bs = backspace(at(root, tk([0, 0, 0], 0)));
    expect(j(bs)).toBe('{"type":"expr","cells":[{"type":"sym","name":"x"}]}');
    expect(bs.caret).toEqual(tk([0], 0));
  });
});
