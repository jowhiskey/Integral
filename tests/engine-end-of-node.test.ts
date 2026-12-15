// End-of-node positions (session-4 fix arc), v2 port (2026-12-15 expr-node
// rework): three within-design behaviors of the caret union, one design limit
// untouched. (1) Digit typing merges into a number from a node caret standing
// on it (the number's OWN end station — the same read backspace peels from),
// making multi-digit typing work from the empty formula, slots, and row cells.
// (2) A horizontal overflow that runs a row's border with no station up the
// climb rests at that row's border seam — the expressible row end stations are
// reachable at last (movement + click). (3) Typing at the row-end seam routes
// to the last cell's hold: digits merge into a trailing number, letters splice
// a juxtaposed cell, structure keys wrap the trailing cell. In v2 the row is an
// expr (glyph cells are cells, cells never hold null — the v1 pending-null
// manufacturing is gone; an emptied cell splices out of the row instead).
// Every state built here is fromJSON-legal through the reducer by
// construction; the end-of-non-row-root station remains unexpressible (a
// design limit, pinned by negative tests below).

import { describe, expect, it } from 'vitest';

import {
  applyOp,
  backspace,
  caretResolvesIn,
  envelopeOf,
  initSession,
  resolveMove,
  typeToken,
  redo,
  undo,
  type Caret,
  type EditingState,
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number) => ({ type: 'num', value }) as const;
const sym = (name: string) => ({ type: 'sym', name }) as const;
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;
const d = (str: string): TypedToken => ({ t: 'leaf', node: { type: 'num', value: Number(str) } });
const letter = (name: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name } });
const plus: TypedToken = { t: 'operator', fn: 'add' };
const times: TypedToken = { t: 'operator', fn: 'multiply' };
const divide: TypedToken = { t: 'divide' };

const j = (x: unknown): string => JSON.stringify(x);

const seed = (root: unknown): EditingState => initSession({ v: 2, root: root as never });
const at = (state: EditingState, caret: Caret): EditingState => applyOp(state, { op: 'moveCaret', to: caret });
const node = (path: readonly (number | string)[]): Caret => ({ kind: 'node', path });
const rowc = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'row', path, index });
const tok = (path: readonly (number | string)[], index: number): Caret => ({ kind: 'token', path, index });

/** Every fix-flow end state: the envelope rebuilds through the fromJSON gate
 * (initSession) and the caret resolves in it (the expressibility/legality
 * acceptance criterion). */
const legalEndState = (s: EditingState): void => {
  const env = envelopeOf(s);
  expect(() => initSession(env)).not.toThrow();
  expect(caretResolvesIn(env, s.caret)).toBe(true);
};


describe('digit typing merges at the number’s own end station (node caret on a number)', () => {
  it('expressibility: the token end offset is a legal caret at root, in slots, and in row cells', () => {
    expect(caretResolvesIn({ v: 2, root: num(50) }, tok([], 2))).toBe(true);
    expect(caretResolvesIn({ v: 2, root: { type: 'frac', num: num(50), den: num(3) } }, tok(['num'], 2))).toBe(true);
    expect(caretResolvesIn({ v: 2, root: expr(sym('x'), glyph('+'), num(50)) }, tok([2], 2))).toBe(true);
  });

  it('typing 1 then 2 from the empty formula yields 12 (one op per digit, undo steps one digit back)', () => {
    let s = initSession();
    s = typeToken(s, d('1'));
    s = typeToken(s, d('2'));
    expect(j(envelopeOf(s).root)).toBe(j(expr(num(12))));
    // 4a re-pin (OA-token-end): the in-token end survives the merge
    expect(s.caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(s.log.length).toBe(2);
    const u = undo(s);
    expect(j(envelopeOf(u).root)).toBe(j(expr(num(1))));
    const r = redo(u);
    expect(j(envelopeOf(r).root)).toBe(j(expr(num(12))));
    expect(j(r.caret)).toBe(j(s.caret)); // redo is byte-exact (tree + caret)
    legalEndState(s);
  });

  it('typing fills a slot and then merges into the number there (a numerator takes multi-digit input)', () => {
    let s = seed({ type: 'frac', num: null, den: num(3) });
    s = typeToken(s, d('1')); // operand: fill (the fresh slot content wraps in an expr)
    // 4a re-pin (OA-token-end): the typed digit's in-token end
    expect(s.caret).toEqual({ kind: 'token', path: ['num', 0], index: 1 });
    s = typeToken(s, d('2')); // merge at the number's end
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'frac', num: expr(num(12)), den: num(3) }));
    expect(s.caret).toEqual({ kind: 'token', path: ['num', 0], index: 2 });
    expect(s.log.length).toBe(2);
    legalEndState(s);
  });

  it('a mid-row or last-row number merges the same way (50 → 507)', () => {
    const mid = at(seed(expr(num(50), glyph('+'), sym('x'))), node([0]));
    const m1 = typeToken(mid, d('7'));
    expect(j(envelopeOf(m1).root)).toBe(j(expr(num(507), glyph('+'), sym('x'))));
    expect(m1.caret).toEqual(tok([0], 3)); // the merged number's in-token end
    const last = at(seed(expr(sym('x'), glyph('+'), num(50))), node([2]));
    const l1 = typeToken(last, d('7'));
    expect(j(envelopeOf(l1).root)).toBe(j(expr(sym('x'), glyph('+'), num(507))));
    expect(l1.caret).toEqual(tok([2], 3));
    expect(l1.log.length).toBe(last.log.length + 1);
  });

  it('the keyboard path works end to end: 12+34 and 12/3 typed digit by digit', () => {
    let s = initSession();
    for (const t of [d('1'), d('2'), plus, d('3'), d('4')]) s = typeToken(s, t);
    expect(j(envelopeOf(s).root)).toBe(
      j(expr(num(12), glyph('+'), num(34))),
    );
    // 4a re-pin (OA-token-end): the typed run's in-token end
    expect(s.caret).toEqual({ kind: 'token', path: [2], index: 2 });
    expect(s.log.length).toBe(5);
    legalEndState(s);

    let f = initSession();
    for (const t of [d('1'), d('2'), divide, d('3')]) f = typeToken(f, t);
    expect(j(envelopeOf(f).root)).toBe(j(expr({ type: 'frac', num: expr(num(12)), den: expr(num(3)) })));
    // 4a re-pin (OA-token-end): the typed 3's in-token end
    expect(j(f.caret)).toBe(j({ kind: 'token', path: [0, 'den', 0], index: 1 }));
    expect(f.log.length).toBe(4);
    legalEndState(f);
  });

  it('letters at a node caret on a number juxtapose as a plain cell; operators splice a glyph cell', () => {
    const s = at(seed(num(50)), node([]));
    const jp = typeToken(s, letter('x'));
    expect(j(envelopeOf(jp).root)).toBe(
      j(expr(num(50), sym('x'))), // v2: juxtaposition is plain cell adjacency (no implicit-multiply node)
    );
    expect(jp.caret).toEqual(tok([1], 1));
    expect(jp.log.length).toBe(2); // the moveCaret seed + the juxtaposition op
    legalEndState(jp);
    // a structure token wraps the number as it always did at that station
    const w = typeToken(s, plus);
    expect(j(envelopeOf(w).root)).toBe(j(expr(num(50), glyph('+'))));
    expect(w.caret).toEqual(rowc([], 2));
  });
});

describe('the row-end seam is a reachable station (dead-end overflow rests there)', () => {
  const xFrac = expr(sym('x'), glyph('+'), { type: 'frac', num: sym('a'), den: sym('b') });
  const fracX = expr({ type: 'frac', num: sym('a'), den: sym('b') }, glyph('+'), sym('x'));

  it('expressibility: the end seam is legal caret data (fromJSON-clean envelope + validity)', () => {
    const env = envelopeOf(seed(xFrac));
    expect(caretResolvesIn(env, rowc([], 3))).toBe(true);
    expect(() => initSession(env)).not.toThrow();
  });

  it('right out of the LAST fraction parks after it; the seam itself is the terminal (no oscillation)', () => {
    const env = envelopeOf(seed(xFrac));
    expect(resolveMove(env, node([2, 'den']), 'right')).toEqual(rowc([], 3));
    expect(resolveMove(env, rowc([], 3), 'right')).toBe(null);
  });

  it('left out of the FIRST fraction symmetrically parks before the row', () => {
    const env = envelopeOf(seed(fracX));
    expect(resolveMove(env, node([0, 'num']), 'left')).toEqual(rowc([], 0));
    expect(resolveMove(env, rowc([], 0), 'left')).toBe(null);
  });

  it('non-row roots: the ratified whole-structure border stations (4a, owner ruling 2026-11-09)', () => {
    // a lone token's in-token end IS its end (no side station)
    expect(resolveMove(envelopeOf(seed(num(50))), node([]), 'right')).toBe(null);
    // the lone frac's after-station now exists ("add the two positions")
    expect(resolveMove(envelopeOf(seed({ type: 'frac', num: sym('a'), den: sym('b') })), node(['den']), 'right')).toEqual({ kind: 'node', path: [], side: 'right' });
  });
});

describe('typing at the row-end seam (route to the last cell’s hold / trailing-number merge)', () => {
  it('the post-backspace seam recovers: x+y, delete y (the cell splices out), z fills the dangling glyph', () => {
    let s = at(seed(expr(sym('x'), glyph('+'), sym('y'))), node([2]));
    s = backspace(s); // the emptied cell splices out of the expr (v2: no pending null in expr rows)
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(s.caret).toEqual(rowc([], 2)); // the freed seam
    s = typeToken(s, letter('z')); // the dangling + operand fills — no retype needed
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'), sym('z'))));
    // 4a re-pin (OA-token-end): the typed z's in-token end
    expect(s.caret).toEqual({ kind: 'token', path: [2], index: 1 });
    expect(s.log.length).toBe(3); // the moveCaret seed + delete + fill
    legalEndState(s);
  });

  it('a digit at the seam merges into a trailing number and the caret rides the merged end', () => {
    let s = at(seed(expr(sym('x'), glyph('+'), num(50))), rowc([], 3));
    s = typeToken(s, d('7'));
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'), num(507))));
    expect(s.caret).toEqual(tok([2], 3)); // v2: the merged number's in-token end
    s = typeToken(s, d('8'));
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'), num(5078))));
    expect(s.caret).toEqual(tok([2], 4));
    expect(s.log.length).toBe(3); // the moveCaret seed + two merges
    legalEndState(s);
  });

  it('a structure token at the seam wraps the trailing number; typing types as the last operand (caret dives into the wrapper)', () => {
    let s = at(seed(expr(sym('x'), glyph('+'), num(50))), rowc([], 3));
    s = typeToken(s, divide); // ÷ nests in the right operand (the last cell's hold)
    expect(j(envelopeOf(s).root)).toBe(
      j(expr(sym('x'), glyph('+'), { type: 'frac', num: expr(num(50)), den: null })),
    );
    expect(j(s.caret)).toBe(j({ kind: 'slot', path: [2], slot: 'den' })); // identical to typing on the 50
    s = typeToken(s, d('3')); // the fill wraps in an expr, so:
    expect(j(envelopeOf(s).root)).toBe(
      j(expr(sym('x'), glyph('+'), { type: 'frac', num: expr(num(50)), den: expr(num(3)) })),
    );
    // 4a re-pin (OA-token-end): the typed 3's in-token end
    expect(j(s.caret)).toBe(j({ kind: 'token', path: [2, 'den', 0], index: 1 }));
    s = typeToken(s, d('0')); // …the next digit merges into the denominator
    expect(j(envelopeOf(s).root)).toBe(
      j(expr(sym('x'), glyph('+'), { type: 'frac', num: expr(num(50)), den: expr(num(30)) })),
    );
    expect(j(s.caret)).toBe(j({ kind: 'token', path: [2, 'den', 0], index: 2 }));
    legalEndState(s);
  });

  it('the literal-rework seam rules: digit-glue after a symbol, juxtaposition after a number', () => {
    // digit at the end seam after a symbol joins the left NAME (digit-glue amendment)
    const dig = typeToken(at(seed(expr(sym('x'), glyph('+'), sym('y'))), rowc([], 3)), d('3'));
    expect(j(envelopeOf(dig).root)).toBe(j(expr(sym('x'), glyph('+'), sym('y3'))));
    expect(dig.caret).toEqual(tok([2], 2)); // the joined name's in-token end
    legalEndState(dig);
    // letter after a number at the end seam: the juxtaposition cell (50z)
    const jp = typeToken(at(seed(expr(sym('x'), glyph('+'), num(50))), rowc([], 3)), letter('z'));
    expect(j(envelopeOf(jp).root)).toBe(
      j(expr(sym('x'), glyph('+'), num(50), sym('z'))),
    );
    expect(jp.caret).toEqual(tok([3], 1));
    legalEndState(jp);
    // an interior seam after a symbol: the digit joins the left name too
    const interior = typeToken(at(seed(expr(sym('x'), glyph('+'), sym('y'))), rowc([], 1)), d('3'));
    expect(j(envelopeOf(interior).root)).toBe(j(expr(sym('x3'), glyph('+'), sym('y'))));
    expect(interior.caret).toEqual(tok([0], 2));
    legalEndState(interior);
  });
});

describe('relocation carries the end-of-node stations', () => {
  it('a splice shifts the seam caret with the row coordinates', () => {
    const s = at(seed(expr(sym('a'), glyph('+'), sym('b'))), rowc([], 3));
    const s2 = applyOp(s, { op: 'insert', node: num(1), at: { at: 'row', path: [], index: 0 } });
    expect(s2.caret).toEqual(rowc([], 4));
    legalEndState(s2);
  });

  it('backspace at the end seam deletes the last cell and the seam follows (x+50| → x+5|; the emptied number splices out — v2 has no pending null in expr rows)', () => {
    let s = at(seed(expr(sym('x'), glyph('+'), num(50))), rowc([], 3));
    s = backspace(s); // seam target: the last cell, digit-wise peel
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'), num(5))));
    expect(s.caret).toEqual(rowc([], 3)); // the seam survives the shorten replace
    s = backspace(s); // peel again: the number empties → the cell splices out (the + stays dangling)
    expect(j(envelopeOf(s).root)).toBe(j(expr(sym('x'), glyph('+'))));
    expect(s.caret).toEqual(rowc([], 2)); // the freed seam
    legalEndState(s);
  });

  it('undo/redo through the trailing-number merge is byte-exact on tree and caret', () => {
    const seam = at(seed(expr(sym('x'), glyph('+'), num(50))), rowc([], 3));
    const s = typeToken(seam, d('7'));
    const u = undo(s);
    expect(j(envelopeOf(u).root)).toBe(j(envelopeOf(seam).root));
    expect(j(u.caret)).toBe(j(seam.caret));
    const r = redo(u);
    expect(j(envelopeOf(r).root)).toBe(j(envelopeOf(s).root));
    expect(j(r.caret)).toBe(j(s.caret));
  });
});

describe('an operator glyph at the end seam splices a trailing cell (one op, one log entry)', () => {
  it('× at the end seam of a+b+c| splices a trailing `*` glyph cell — precedence is mathjs\'s at projection, not a wrap (v2: the T1 operand hard rules are gone)', () => {
    let s = at(seed(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c'))), rowc([], 5));
    s = typeToken(s, times);
    expect(j(envelopeOf(s).root)).toBe(
      j(expr(sym('a'), glyph('+'), sym('b'), glyph('+'), sym('c'), glyph('*'))),
    );
    expect(s.caret).toEqual({ kind: 'row', path: [], index: 6 }); // the seam after the spliced glyph
    expect(s.log.length).toBe(2); // the moveCaret seed + one structural op
    legalEndState(s);
  });
});
