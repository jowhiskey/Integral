// The shared station corpus: one document per shape the caret geography — and,
// since the paint pins ask the same question of the same documents, the caret
// PAINT — has to answer for.
//
// It lives here rather than in one suite because the two acceptance properties
// are two halves of one claim: the inventory says where a place is, the paint
// says where the caret is drawn, and they must name the same place.

import { asg, env, expr, frac, fn, glyph, num, pow, root, sub, sym, unit } from '../demo/builders.js';
import { fromJSON, type Envelope } from '../src/ast/index.js';

// One document per shape: a legal juxtaposition seam, a hand-typed glyph run, a
// call's fences, a fenced power base, a bare-token power base, a fraction, a
// radical with an index, an assignment, atomic unit labels, a subscript, and
// nesting.
export const CORPUS: readonly (readonly [string, Envelope])[] = [
  ['a legal seam', env(expr(num(5), sym('a')))],
  ['a glyph run', env(expr(num(5), glyph('+'), glyph('+'), num(2)))],
  ['a call then a symbol', env(expr(fn('sin', sym('x')), glyph('+'), sym('y')))],
  ['a fenced power base', env(pow(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')), num(2)))],
  ['a bare-token power base', env(expr(num(5), glyph('+'), pow(sym('x'), num(2))))],
  ['a fraction then a symbol', env(expr(frac(num(1), num(2)), glyph('+'), sym('x')))],
  ['a radical with an index', env(root(expr(sym('x'), glyph('+'), num(1)), num(3)))],
  ['an assignment', env(asg(sym('a'), sym('b')))],
  ['unit labels', env(expr(num(10), unit(null, 'kohm'), num(100), unit(null, 'nF')))],
  ['a subscript', env(expr(sub('a', 'b'), glyph('+'), sym('c')))],
  ['a fraction cell', env(expr(num(5), frac(sym('x'), sym('y'))))],
  ['nested calls', env(fn('sin', fn('cos', sym('x'))))],
  ['a grouped numerator', env(frac(expr(glyph('('), sym('x'), glyph('+'), sym('y'), glyph(')')), num(2)))],
  ['a group then a symbol', env(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), sym('c')))],
  // The shapes the walk migration surfaced: a paren span held as a cell (its
  // own border is the neighbour's boundary), an illegal split (two flanks), a
  // pending call argument (the void owns the row's border), a power followed by
  // a cell (the gap after a flush structure is a place), and a bare head with a
  // glyph in front of it (crossed — so the gap on that side is a place).
  ['a paren span after a number', env(expr(num(5), expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'))))],
  ['an illegal number split', env(expr(num(12), num(34)))],
  ['an illegal symbol split', env(expr(sym('x'), sym('y')))],
  ['a pending call argument', env(expr(fn('sin', null), glyph('*'), num(5)))],
  ['a power then a cell', env(expr(pow(sym('b'), num(2)), glyph('+'), num(4)))],
  ['a bare head after a glyph', env(expr(num(2), glyph('*'), { type: 'fn', name: 'sin', args: [], close: false }))],
  // The BARE spellings a host can hand in — the shapes the keys never mint
  // (they wrap slot content in its own row and every argument in an expr cell).
  // They are one place each, and they must read (walk, type, paint) like the
  // spelled-out shape. A bare argument claims its own edge, so the boundary
  // behind it resolves to the argument's end rather than to a second station.
  ['a bare call argument', env(fn('f', sym('x'), null))],
  ['a bare nested fraction', env(frac(expr(frac(num(1), num(2))), num(3)))],
  ['a pending argument at the border', env(fn('f', null))],
];

/** The corpus documents `fromJSON` accepts. The generator is total — the walk
 *  runs on any tree — but a TYPED key goes through the contract gate, so the
 *  typing properties run on storable states. (A paren span held as a cell is
 *  the one tolerant shape: `fromJSON` refuses a nested expr cell.) */
export const storable = (doc: Envelope): boolean => {
  try {
    fromJSON(doc);
    return true;
  } catch {
    return false;
  }
};
