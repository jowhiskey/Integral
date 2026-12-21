// The shared station corpus: one document per shape the caret geography — and,
// since the paint pins ask the same question of the same documents, the caret
// PAINT — has to answer for.
//
// It lives here rather than in one suite because the two acceptance properties
// are two halves of one claim: the inventory says where a place is, the paint
// says where the caret is drawn, and they must name the same place.

import { asg, env, expr, frac, fn, glyph, num, pow, root, sub, sym, unit } from '../demo/builders.js';
import { fromJSON, type Envelope, type NodeJson } from '../src/ast/index.js';
import { isRowNode, rowArgs, tokenText, type Caret, type Path } from '../src/engine/index.js';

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
  // A BROKEN BASE STANDING IN A ROW: the empty row has no width, so the seam it
  // paints IS the power's left face. The row boundary there is the one place —
  // nothing stands in the slot, and no vertical arrival descends into it either,
  // which is the half the four-sided pin catches and the horizontal walk cannot.
  ['a broken base in a row', env(expr(sym('x'), glyph('+'), pow(expr(), num(2))))],
  ['a fraction then a symbol', env(expr(frac(num(1), num(2)), glyph('+'), sym('x')))],
  ['a radical with an index', env(root(expr(sym('x'), glyph('+'), num(1)), num(3)))],
  // A bare square root: its OMITTED index owns no box, so a document that is one
  // must load after the structure, never into a slot that has no place.
  ['a square root', env(root(num(2)))],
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
  // The deletion pins' own gaps: an assign whose lhs is a ROW (its end is
  // spelled in-token, one cell in from the slot) and a value-carrying argument
  // followed by a pending one (the boundary behind the value is the pending
  // cell's edge, not a void station).
  ['an assignment over rows', env(asg(expr(sym('a'), glyph('+'), sym('b')), expr(num(5))))],
  ['a value then a pending argument', env(fn('g', sym('y'), num(2), null))],
  // A SLOT WHOSE CONTENT OWNS NO PLACE: an atomic label (a unit) holding a slot
  // side makes that side own no station, so the container's own ends are the
  // first/last places its content DOES own (N9). The paint and deletion pins need
  // these shapes — an atomic base's power had an isolated exponent and every pin
  // was green, because no corpus document held a label in a slot.
  ['a power over a unit base', env(pow(unit(null, 'mm'), num(2)))],
  ['a power with a unit exponent', env(pow(sym('x'), unit(null, 'mm')))],
  ['a fraction over a unit numerator', env(frac(unit(null, 'mm'), num(2)))],
  ['an assignment with a unit lhs', env(asg(unit(null, 'mm'), num(5)))],
];

/** Documents whose whole content owns no place of its own: the node drawn there
 *  is atomic (a glyph has no interior, a unit's label is sealed), so the
 *  document is ONE station — and it is the document node itself, not a row gap
 *  (there is no row to stand in). Not in `CORPUS`: `fromJSON` refuses a glyph or
 *  a unit as a root, so only the geography pins can read them. */
export const ATOMIC_DOCS: readonly (readonly [string, Envelope])[] = [
  ['a lone glyph', env(glyph('+'))],
  ['a lone unit label', env(unit(null, 'mm'))],
];

/** A row that ENDS in a pending argument: the vertical arrival at that row's
 *  end is the boundary in front of the pending cell, and the boundary's owner
 *  may be a cell edge rather than the row's own gap — one place, one station. */
export const PENDING_END_DOCS: readonly (readonly [string, Envelope])[] = [
  ['a call ending in a pending argument', env(fn('f', num(1), null))],
  ['a pending-argument call in a fraction', env(frac(fn('f', num(1), null), num(2)))],
  ['a pending-argument call as a power base', env(pow(fn('f', null), num(2)))],
];

/** Documents the DELETION parity pin needs but the walk pins cannot take yet:
 *  an assign whose lhs is ONE structure. Its end is spelled INSIDE the
 *  structure (a power's exponent exit, a sub's script end, a call's argument
 *  end), so the place in front of the `=` is a token's in-token exit — the
 *  shape rule missed every one of them. They stay out of CORPUS because the
 *  Home/End walk pin fails on two of the three for reasons that have nothing to
 *  do with deletion (RULES Known-open: the bare-fn-in-a-slot Home walk, the
 *  fraction-in-an-lhs End walk). */
export const ASSIGN_SIDES: readonly (readonly [string, Envelope])[] = [
  ['an assignment over a power', env(asg(pow(sym('x'), num(2)), num(5)))],
  ['an assignment over a call', env(asg(fn('sin', sym('x')), num(5)))],
  ['an assignment over a sub', env(asg(sub('x', 'm'), num(5)))],
  ['an assignment over a fraction', env(asg(frac(num(1), num(2)), num(5)))],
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

/** The slot names a node can carry as children (the string labels — a sub's
 *  base/sub, a unit's unit — are not places). */
const SLOTS = ['num', 'den', 'base', 'exp', 'radicand', 'index', 'lhs', 'rhs'] as const;

/**
 * Every caret the tree can spell. Not a list of the aliases anyone thought of:
 * the shapes are enumerated (node, node±side, every row gap, every in-token
 * offset, every slot), and the INVENTORY decides which of them speak for a
 * place. A new station kind or a new alias therefore enters the pins that use
 * this — the paint parity and the deletion parity — without anyone updating
 * them.
 */
export const spellingsOf = (doc: Envelope): Caret[] => {
  const out: Caret[] = [{ kind: 'empty' }];
  const walk = (node: NodeJson, path: Path): void => {
    out.push({ kind: 'node', path }, { kind: 'node', path, side: 'left' }, { kind: 'node', path, side: 'right' });
    if (isRowNode(node)) {
      const cells = rowArgs(node);
      for (let i = 0; i <= cells.length; i += 1) out.push({ kind: 'row', path, index: i });
      cells.forEach((cell, i) => {
        if (cell !== null) walk(cell, [...path, i]);
      });
      return;
    }
    if (node.type === 'sub') {
      for (const label of ['base', 'sub'] as const) {
        for (let i = 0; i <= node[label].length; i += 1) out.push({ kind: 'token', path, index: i, label });
      }
      return;
    }
    const text = tokenText(node).length;
    for (let i = 0; i <= text; i += 1) out.push({ kind: 'token', path, index: i });
    for (const slot of SLOTS) {
      const value = (node as unknown as Record<string, unknown>)[slot];
      if (value === null || value === undefined) continue;
      out.push({ kind: 'slot', path, slot });
      if (typeof value === 'object') walk(value as NodeJson, [...path, slot]);
    }
  };
  if (doc.root !== null) walk(doc.root, []);
  return out;
};
