// Unit typing (rework session 2b-2) — the S-051/S-104 acceptance pins:
// the leave-run conversion (settleUnits), the granular unit label as an
// in-token token (letter-wise nav letter glue, digit glue + the derived
// reversion), caret mapping onto the converted unit, and the one-op-per-run
// undo discipline. v2 (2026-12-15): the typed run is the flat expr
// [num, run] cell adjacency — no implicit rows. Every produced state passes
// the fromJSON gate by construction (every settle is a place op through the
// reducer).

import { describe, expect, it } from 'vitest';
import { fromJSON, type Envelope, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import {
  birthsImplicitPair,
  caretResolvesIn,
  envelopeOf,
  initSession,
  redo,
  resolveMove,
  settleUnits,
  typeToken,
  undo,
  unitSetOf,
  type Caret,
  type EditingState,
  type TypedToken,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
// v2: juxtaposition is plain expr cell adjacency — there is no implicit row
const imp = (...cells: NodeJson[]): NodeJson => expr(...cells);
const unitn = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
const fnn = (name: string, args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const fracc = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });

const d = (str: string): TypedToken => ({ t: 'leaf', node: { type: 'num', value: Number(str) } });
const s = (ch: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name: ch } });
const plus: TypedToken = { t: 'operator', fn: 'add' };
const space: TypedToken = { t: 'space' };
const divide: TypedToken = { t: 'divide' };

const j = (x: unknown): string => JSON.stringify(x);
const treeOf = (state: EditingState): NodeJson | null => envelopeOf(state).root;
const expectTree = (state: EditingState, expected: NodeJson | null): void => {
  expect(j(treeOf(state))).toBe(j(expected));
};
/** Every produced state stays fromJSON-legal with a resolving caret. */
const expectLegal = (state: EditingState): void => {
  expect(() => fromJSON(envelopeOf(state))).not.toThrow();
  expect(caretResolvesIn(envelopeOf(state), state.caret)).toBe(true);
};

/** A seeded session with the caret placed (unlogged, host-style). */
const at = (root: NodeJson | null, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });
/** Type typed `50mm` (an as-typed unit run: [num, valueless unit] expr cells). */
const typedRun = (): EditingState => {
  let state = initSession();
  for (const t of [d('5'), d('0'), s('m'), s('m')] as TypedToken[]) state = typeToken(state, t);
  return state;
};

describe('S-051 — the leave-run conversion (settleUnits)', () => {

  it('settle converts the run into an attached unit — one op, node-caret landing', () => {
    const before = typedRun();
    const next = settleUnits(before);
    expectTree(next, expr(unitn(num(50), 'mm')));
    expect(next.caret).toEqual({ kind: 'token', path: [0], index: 2 }); // the label's right edge
    expect(next.log.length).toBe(before.log.length + 1); // one place op per converted run
    expectLegal(next);
  });

  it('longest match: the whole run `mm` converts to the unit `mm` (never a shorter suffix)', () => {
    // type `50mm` where BOTH `m` and `mm` are vocabulary units
    const next = settleUnits(typedRun());
    expect((treeOf(next) as unknown as { cells: { unit: string }[] }).cells[0].unit).toBe('mm');
  });

  it('unknown runs stay ordinary symbols — the settle is a byte-identical no-op', () => {
    let state = initSession();
    for (const t of [d('5'), d('0'), s('m'), s('m'), s('x')] as TypedToken[]) state = typeToken(state, t);
    expectTree(state, expr(num(50), sym('mmx')));
    expect(settleUnits(state)).toBe(state); // same object: no op, no log growth
  });

  it('a single known letter after a number converts (the run is however long it grew)', () => {
    let state = initSession();
    for (const t of [d('5'), s('m')] as TypedToken[]) state = typeToken(state, t);
    const next = settleUnits(state);
    expectTree(next, expr(unitn(num(5), 'm')));
  });

  it('numbers only (the session ruling): symbol runs, [sym, num] pairs, and unit values never convert', () => {
    const letters = at(sym('mm'), { kind: 'node', path: [] });
    expect(settleUnits(letters)).toBe(letters);
    const symNum = at(imp(sym('x'), num(3)), { kind: 'row', path: [], index: 2 });
    expect(settleUnits(symNum)).toBe(symNum);
    const unitValued = at(imp(unitn(num(2), 's'), num(1)), { kind: 'row', path: [], index: 2 });
    expect(settleUnits(unitValued)).toBe(unitValued); // a unit value is not a plain number run
  });

  it('pairs convert at any nesting (owned slots and fn args alike) — pre-order, one op per run', () => {
    // v2: fn args are exprs (an expr cell can never hold another expr), so the
    // two convertible pairs live in two args of one fn
    const seed = at(
      fnn('f', [imp(num(2), sym('s')), imp(num(3), sym('m'))]),
      { kind: 'row', path: [], index: 2 },
    );
    const next = settleUnits(seed);
    expectTree(next, fnn('f', [expr(unitn(num(2), 's')), expr(unitn(num(3), 'm'))]));
    expect(next.log.length).toBe(seed.log.length + 2);
    expectLegal(next);
    const deep = at(
      fracc(imp(num(5), sym('km')), fnn('f', [imp(num(1), sym('s'))])),
      { kind: 'node', path: ['den'] },
    );
    const settled = settleUnits(deep);
    expectTree(settled, fracc(expr(unitn(num(5), 'km')), fnn('f', [expr(unitn(num(1), 's'))])));
    expect(settled.caret).toEqual(deep.caret); // the unrelated node caret survives
  });

  it('undo restores the typed run and caret byte-exactly; redo re-applies (S-083 discipline)', () => {
    const typed = typedRun();
    const settled = settleUnits(typed);
    const undone = undo(settled);
    expectTree(undone, expr(num(50), unitn(null, 'mm')));
    expect(undone.caret).toEqual(typed.caret);
    const redone = redo(undone);
    expectTree(redone, expr(unitn(num(50), 'mm')));
    expect(redone.caret).toEqual(settled.caret);
  });
});

describe('S-051 — caret mapping onto the converted unit', () => {
  const pair: NodeJson = imp(num(50), sym('mm'));

  it('a caret inside the run carries its label offset', () => {
    const next = settleUnits(at(pair, { kind: 'token', path: [1], index: 1 }));
    expectTree(next, expr(unitn(num(50), 'mm')));
    expect(next.caret).toEqual({ kind: 'token', path: [0], index: 1 });
  });

  it('a caret inside the number carries its offset onto the unit value', () => {
    const next = settleUnits(at(pair, { kind: 'token', path: [0], index: 1 }));
    expect(next.caret).toEqual({ kind: 'token', path: [0, 'value'], index: 1 }); // the unit sits at cell 0
  });

  it('the pair seam between value and run maps to the label start; the seam before maps out left; the seam after rests at the label edge', () => {
    expect(settleUnits(at(pair, { kind: 'row', path: [], index: 1 })).caret).toEqual({ kind: 'token', path: [0], index: 0 });
    expect(settleUnits(at(pair, { kind: 'row', path: [], index: 2 })).caret).toEqual({ kind: 'token', path: [0], index: 2 });
    // the pair hosted in a structure slot: the seam before it stays byte-identical
    const inSlot = settleUnits(at(fracc(pair, num(9)), { kind: 'row', path: ['num'], index: 0 }));
    expectTree(inSlot, fracc(expr(unitn(num(50), 'mm')), num(9)));
    expect(inSlot.caret).toEqual({ kind: 'row', path: ['num'], index: 0 });
  });

  it('a caret elsewhere survives untouched', () => {
    const next = settleUnits(at(fnn('f', [num(1), pair, num(9)]), { kind: 'node', path: [2] }));
    expect(next.caret).toEqual({ kind: 'node', path: [2] });
  });
});

describe('S-104 — the granular unit label (typed edits inside/after the run)', () => {





  it('letters glue into the label from both seams of a unit cell (known stays, unknown reverts)', () => {
    // from the seam directly AFTER a unit cell: the run extends behind
    const back = typeToken(at(expr(unitn(num(5), 'm'), num(2)), { kind: 'row', path: [], index: 1 }), s('m'));
    expectTree(back, expr(unitn(num(5), 'mm'), num(2)));
    expect(back.caret).toEqual({ kind: 'row', path: [], index: 1 });
    const backRevert = typeToken(at(expr(unitn(num(5), 'm'), num(2)), { kind: 'row', path: [], index: 1 }), s('z'));
    expectTree(backRevert, expr(num(5), sym('mz'), num(2))); // the reverted pair spreads flat in the expr
    expectLegal(backRevert);
    // from the seam directly BEFORE a unit cell: the run extends at its front
    const front = typeToken(at(expr(num(2), unitn(num(5), 'm')), { kind: 'row', path: [], index: 1 }), s('m'));
    expectTree(front, expr(num(2), unitn(num(5), 'mm'))); // still known: the unit keeps its knot
    expect(front.caret).toEqual({ kind: 'token', path: [1], index: 1 });
    const frontRevert = typeToken(at(expr(num(2), unitn(num(5), 'm')), { kind: 'row', path: [], index: 1 }), s('x'));
    expectTree(frontRevert, expr(num(2), num(5), sym('xm'))); // unknown: the front-glued run reverts flat
    expect(frontRevert.caret).toEqual({ kind: 'token', path: [2], index: 1 });
    expectLegal(front);
  });

  it('Space inside a unit label only arms the boundary (v2: no gap cell is spliced) — the next letter splices a fresh cell', () => {
    const seed = at(unitn(num(50), 'mm'), { kind: 'token', path: [], index: 1 });
    const next = typeToken(seed, { t: 'space' });
    expectTree(next, unitn(num(50), 'mm')); // the tree does not change
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 1, boundary: true });
    expect(next.log.length).toBe(seed.log.length); // the space is not a logged op
    // inside an expr the armed boundary sends the next letter to a fresh cell
    const inExpr = typeToken(at(expr(unitn(num(50), 'mm')), { kind: 'token', path: [0], index: 1 }), { t: 'space' });
    const filled = typeToken(inExpr, s('x'));
    expectTree(filled, expr(unitn(num(50), 'mm'), sym('x')));
    expect(filled.caret).toEqual({ kind: 'token', path: [1], index: 1 });
    expectLegal(filled);
    // and the break is permanent: the [unit, sym] shape is not a convertible pair
    expect(settleUnits(filled)).toBe(filled);
  });

  it('the structure keys grab an attached unit whole at its label edges (mid-label: silent no-op)', () => {
    const slashed = typeToken(at(unitn(num(50), 'mm'), { kind: 'token', path: [], index: 2 }), divide);
    expectTree(slashed, { type: 'frac', num: expr(unitn(num(50), 'mm')), den: null }); // slots hold exprs
    expect(slashed.caret).toEqual({ kind: 'slot', path: [], slot: 'den' });
    const opAt = typeToken(at(unitn(num(50), 'mm'), { kind: 'token', path: [], index: 2 }), plus);
    expectTree(opAt, expr(unitn(num(50), 'mm'), glyph('+'))); // the glyph cell dangles — no pending null
    expect(opAt.caret).toEqual({ kind: 'row', path: [], index: 2 });
    const mid = typeToken(at(unitn(num(50), 'mm'), { kind: 'token', path: [], index: 1 }), plus);
    expectTree(mid, unitn(num(50), 'mm')); // unrepresentable halves: silent no-op
  });

  it('typeToken never settles on letters — the engine surface stays one token one op', () => {
    const state = typedRun();
    const logLen = state.log.length;
    const next = typeToken(state, s('s')); // one more letter: the run grows unknown, one log entry
    expectTree(next, expr(num(50), sym('mms')));
    expect(next.log.length).toBe(logLen + 1);
    expect(settleUnits(state)).not.toBe(state); // the leave is the CONTROLLER's call
  });
});


describe('integration — the leave chain through the controller-shaped flow', () => {
  it('`50mm` then + (a non-letter leave): settle first, then the operator glyph splices in', () => {
    const leave = typeToken(settleUnits(typedRun()), plus);
    expectTree(leave, expr(unitn(num(50), 'mm'), glyph('+')));
    expect(leave.caret).toEqual({ kind: 'row', path: [], index: 2 });
    expectLegal(leave);
  });

  it('`50mm` then SPACE: the settle fires first; space only marks the boundary in an expr (no gap op — juxtaposition is plain adjacency)', () => {
    const settled = settleUnits(typedRun());
    const leave = typeToken(settled, space);
    expectTree(leave, expr(unitn(num(50), 'mm'))); // no gap cell: the boundary flag carries it
    expect(leave.log.length).toBe(settled.log.length); // the space is not a logged op
    expect(leave.caret).toEqual({ kind: 'token', path: [0], index: 2, boundary: true });
    expectLegal(leave);
    // a letter after the boundary is plain adjacency — the same stored state as a typed juxtaposition
    const filled = typeToken(leave, s('x'));
    expectTree(filled, expr(unitn(num(50), 'mm'), sym('x')));
    expect(filled.caret).toEqual({ kind: 'token', path: [1], index: 1 });
    expectLegal(filled);
  });

  it('a custom vocabulary drives the conversion (session units, never the default)', () => {
    const vocab = { constants: [], units: ['fqt'], functions: [] };
    const seed: EditingState = {
      ...initSession({ v: 2, root: expr(num(1), sym('mm')) }, vocab),
    };
    expect(settleUnits(seed)).toBe(seed); // mm is not a unit of THIS session
    const convertible: EditingState = {
      ...initSession({ v: 2, root: expr(num(1), sym('fqt')) }, vocab),
    };
    expectTree(settleUnits(convertible), expr(unitn(num(1), 'fqt')));
  });
});

describe('OA-undo-units (2026-12-05) — unit undo is a plain redoable log walk', () => {
  it('a settle with extendOpenUnit joins the open typing unit: undo walks back to the bare value, redo replays the UNIT', () => {
    // the controller-shaped log: [`50`] [`mm`] (the pair birth splits the run)
    let state = initSession();
    state = typeToken(state, d('5'));
    state = typeToken(state, d('0'), { coalesce: true });
    state = typeToken(state, s('m')); // pair birth — the controller passes no coalesce here
    state = typeToken(state, s('m'), { coalesce: true });
    expect(state.log.length).toBe(2);
    expectTree(state, expr(num(50), unitn(null, 'mm')));
    const settled = settleUnits(state, { extendOpenUnit: true });
    expectTree(settled, expr(unitn(num(50), 'mm')));
    expect(settled.log.length).toBe(2); // the conversion joined the run's unit — no new entry
    expectLegal(settled);
    const back = undo(settled);
    expectTree(back, expr(num(50))); // run AND conversion undo in one step — the value stays
    expect(back.log.length).toBe(1);
    const again = redo(back);
    expectTree(again, expr(unitn(num(50), 'mm'))); // redo replays typing + conversion — the unit, not a symbol
    expect(again.caret).toEqual(settled.caret);
    const back2 = undo(again);
    const empty = undo(back2);
    expectTree(empty, null); // the next undo walks on to the number's unit — no oscillation
    expect(empty.log.length).toBe(0);
  });

  it('the default settle (no extendOpenUnit) keeps its own log entry — S-083 unchanged', () => {
    const typed = typedRun();
    const settled = settleUnits(typed);
    expect(settled.log.length).toBe(typed.log.length + 1);
    expectTree(undo(settled), expr(num(50), unitn(null, 'mm')));
  });

});

describe('chunk 1 (2026-12-12): the square/cube convention is blocked as a unit — digit-glued runs stay symbols', () => {
  it('settleUnits never converts a digit-suffixed run (mm2): the pair stays the legal num·sym adjacency, no op', () => {
    const pair = initSession({ v: 2, root: expr(num(50), sym('mm2')) });
    const next = settleUnits(pair);
    expect(next).toBe(pair); // no conversion — the SAME state object (no op, no log growth)
    expectTree(next, expr(num(50), sym('mm2')));
  });


});

describe('chunk 3 (2026-12-13): case-sensitive unit matching — nm is not Nm', () => {
  it('a session vocabulary listing both converts each run to its OWN case; an unmatched case stays a symbol (Set membership is case-sensitive)', () => {
    const vocab = { constants: [], units: ['nm', 'Nm'], functions: [] };
    const nmRun = initSession({ v: 2, root: expr(num(5), sym('nm')) }, vocab);
    expectTree(settleUnits(nmRun), expr(unitn(num(5), 'nm')));
    const NmRun = initSession({ v: 2, root: expr(num(5), sym('Nm')) }, vocab);
    expectTree(settleUnits(NmRun), expr(unitn(num(5), 'Nm')));
    const nMRun = initSession({ v: 2, root: expr(num(5), sym('nM')) }, vocab);
    expect(settleUnits(nMRun)).toBe(nMRun); // no conversion — the leave-settle never case-folds
  });
});
