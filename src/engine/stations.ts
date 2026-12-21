// The station inventory: ONE generator for where the caret can stand.
//
// The engine grew several independent caret readers (movement, click, typing,
// deletion, paint), each with its own idea of where a position is. They
// disagreed: a spot could be clickable but unreachable by the arrows, or
// paintable only through a 2 px offset, or typeable as a different station
// than the one the caret painted on. This module answers the one question
// they all share — "which positions exist, and how are they adjacent?" —
// once per envelope.
//
// ## The model
//
// A PLACE is one spot on the formula where the caret can rest. A STATION is
// that place plus the one caret value that spells it. The inventory is the
// list of stations in build (flow) order, each carrying its neighbours and
// the typing station it is.
//
// Two rules decide everything:
//
// 1. ONE PLACE, ONE STATION. Where two candidate carets paint on the same
//    spot, exactly one of them is the station; every other one is an ALIAS
//    that resolves to it (a click there, a seeded state, a host's caret).
//    An alias is not a second position — it is the same position spelled the
//    other way.
//
// 2. OWNERSHIP. At every boundary between drawn things one of them owns the
//    spot, and the owner's own spelling is the station:
//      a. the neighbour whose own content edge IS the boundary — a token's
//         offset 0 / end, a subscript's base-label start, a power's exponent
//         end (its box ends where the exponent ends);
//      b. else a whole structure whose drawn box extends PAST its content on
//         that side, through a flank station (a call's pre- and post-fence
//         spots, a fraction's bar edges) — typing there lands beside the
//         structure, never inside it;
//      c. else the boundary is a plain gap, spelled by the row's own seam
//         station (a `row` caret);
//      d. an empty fixed slot (a □) and a pending args cell are voids.
//
// Rule 2a is why `x^2`'s base start is the symbol's offset 0 (typing a letter
// there joins the name: `ax^2`) while `(x+y)^2`'s base start is the power's
// own left flank (typing a digit there lands beside the power: `2(x+y)^2`).
// Same boundary, different owner — a bare token's content edge is the box
// edge, a fenced row's is not.
//
// Rule 2b is why a station has to be a fact and not a guess: at a fraction's
// bar edge "insert inside the numerator" and "insert beside the fraction"
// are the same pixel but not the same edit, and only the flank spelling is
// legal for every key.
//
// ## What a station carries
//
// - `caret`: the one spelling. Idempotent — the station of a station's caret
//   is that station.
// - `paint`: how the overlay anchors it (an in-token offset paints between
//   two characters, a flank at the structure's edge, …).
// - `spot`: the typing station (token / seam / after / void) — the model the
//   key policy reads instead of re-deriving it from the caret's shape;
// - `bounds`: the row boundary the station IS, when a token edge spells it (a
//   legal seam's one station is the left cell's end; a structure's content
//   start is the boundary in front of its cell). The policy needs it because a
//   token edge can spell the ROW's boundary — and then the row owns the key.
// - `prev` / `next`: the horizontal neighbours in flow order. A stacked slot
//   (a fraction's denominator) is NOT the numerator's next: the numerator
//   exits the fraction and the denominator is entered vertically. Its two OUTER
//   ends still leave the structure sideways — ← at the denominator's start goes
//   where ← at the numerator's start goes (in front of the fraction), → at its
//   end goes behind it — because a line's ends are the structure's edges on
//   screen, and a dead end there is a wall no one can read. That is why the
//   links are explicit and not `index ± 1`.
// - `up` / `down`: the vertical neighbours — the content end of the slot the
//   container's vertical edge names (a power's base climbs to its exponent's
//   end, a fraction's numerator drops to its denominator's end), inherited
//   from the parent when the container has no edge of its own.
//
// ## What the model deliberately does not do
//
// A cell with no drawn interior owns no place: a glyph, a unit label (atomic,
// its text is never addressable), and a bare function head (an unclosed call
// with an empty args row) are all crossed like characters, their two sides
// being the stations. That is the whole of "never dive into the void".

import type { Envelope, NodeJson } from '../ast/json.js';
import {
  hasSlot,
  isRowNode,
  isTokenNode,
  nodeAt,
  refOfPath,
  rowArgs,
  slotIsBroken,
  slotValue,
  soloBaseRowOf,
  subLabelText,
  tokenText,
  type Caret,
  type Path,
  type Ref,
  type SlotName,
  type SubLabel,
} from './caret.js';
import { containerClosed } from './internal.js';
import { exprAdjacencyLegal } from '../ast/nodes.js';
import { isLengthUnit } from '../ast/vocabulary.js';

// ——— What a place is ———

/** Which side of a structure a flank station stands on. */
export type FlankSide = 'left' | 'right';

/** How the paint layer anchors a station. */
export type PaintKind =
  /** an in-token offset: the caret paints inside the token's own element */
  | 'token'
  /** a row's own gap between two cells */
  | 'gap'
  /** an empty fixed slot (□) or a pending args cell */
  | 'void'
  /** directly against a whole structure's edge, on `flank` */
  | 'flank'
  /** the empty formula's caret */
  | 'empty';

/** The typing station a place is — the kinds the key policy recognises. Every
 *  place is exactly one of them, so the policy reads this instead of deriving a
 *  station from the caret's shape. `none` is the place no key acts on: a
 *  document whose whole content is atomic (a lone glyph, a lone unit label) owns
 *  ONE station, and nothing typed or deleted there has a ruled meaning. */
export type Spot =
  | { readonly kind: 'tok'; readonly path: Path; readonly offset: number; readonly label?: SubLabel }
  | { readonly kind: 'seam'; readonly path: Path; readonly index: number }
  | { readonly kind: 'after'; readonly path: Path; readonly before: boolean }
  | { readonly kind: 'void'; readonly ref: Ref }
  | { readonly kind: 'none' };

/** One place: its spelling, its neighbours, and its typing station. */
export interface Station {
  /** Index into the inventory (stable within one `stations()` call). */
  readonly id: number;
  /** The structural key of the place — the identity aliases resolve onto. */
  readonly key: string;
  /** The ONE caret value that spells this place. */
  readonly caret: Caret;
  readonly paint: PaintKind;
  /** The flank side, present exactly on `paint: 'flank'` stations. */
  readonly flank?: FlankSide;
  readonly spot: Spot;
  /** The row boundary this station IS, when the boundary is spelled
   *  IN-TOKEN. A legal seam's single station is the left cell's own end; a
   *  flush structure's content start is the boundary in front of its cell;
   *  a subscript's base label starts at its cell's left edge. In all three
   *  the caret's shape says "token offset" while the place is a boundary, so
   *  the typing surface cannot re-derive it: it reads this. Absent on every
   *  place that is not a boundary (§ a gap, a flank, a void, a token's
   *  interior) and on the plain `seam` place, whose own `path`/`index` say
   *  it. */
  readonly bounds?: { readonly path: Path; readonly index: number };
  readonly prev: number | null;
  readonly next: number | null;
  readonly up: number | null;
  readonly down: number | null;
}

/** The inventory of one envelope, plus the alias resolution every reader
 *  uses. */
export interface Inventory {
  readonly stations: readonly Station[];
  /** The station a caret rests at, or null when the caret addresses no place
   *  in this envelope (an out-of-range token offset, a flank side on a token,
   *  a row caret inside a bare head). */
  stationOf(caret: Caret): Station | null;
  /** The structural key a caret rests at — `stationOf(caret)?.key`. */
  keyOf(caret: Caret): string | null;
  /** The station a place key names, or null. */
  at(key: string): Station | null;
  /** The FIRST station inside the subtree at `path` — the leftmost rest position
   *  of that region (a token's offset 0, a structure's entry station, the
   *  boundary in front of a row's first cell). Null for a node that owns no
   *  place at all (a glyph, an atomic label, a bare head) or a path this
   *  envelope does not hold. */
  firstAt(path: Path): Station | null;
  /** The LAST station inside the subtree at `path` — the region's end (a token's
   *  end, a stacked container's content end, the boundary behind a row's last
   *  cell). */
  lastAt(path: Path): Station | null;
}

// ——— The place descriptor ———
//
// The ownership decision returns a DESCRIPTOR, and two renderings consume it:
// the builder materialises it into a station, the resolver turns it into a
// key. One decision, so a reader can never disagree with the builder about
// which place a boundary is.

type Place =
  | { readonly k: 'token'; readonly path: Path; readonly offset: number; readonly label?: SubLabel }
  | { readonly k: 'junction'; readonly path: Path; readonly index: number }
  | { readonly k: 'flank'; readonly path: Path; readonly side: FlankSide }
  | { readonly k: 'slot'; readonly path: Path; readonly slot: SlotName }
  | { readonly k: 'empty' };

const pathKey = (path: Path): string => path.map((step) => String(step)).join('/');

/** The ONE node a slot content is: the content itself, or the single cell of the
 *  one-cell row the keys mint (`exp: expr([num])`, `base: expr([cell])`). Null
 *  for a row holding anything but one cell. A slot's content reads the same in
 *  both spellings, so every rule asks through this. */
function soleCellOf(node: NodeJson): NodeJson | null {
  if (node.type !== 'expr') return node;
  const args = rowArgs(node);
  const cell = args.length === 1 ? args[0] : null;
  return cell === null || cell === undefined ? null : cell;
}

/** The unit label a slot content is, in either spelling. Null when the content is
 *  not one bare unit (a quantity row, a token, a structure). */
function unitLabelOf(node: NodeJson): string | null {
  const cell = soleCellOf(node);
  return cell !== null && cell.type === 'unit' ? cell.unit : null;
}

/**
 * A STANDARD POWERED UNIT — `mm²`, `m³`, `in²`: a length unit raised to a literal
 * 2 or 3.
 *
 * The exponent of such a power is part of the unit's IDENTITY (an area or a
 * volume), not an operand. The SI binds a prefix to the unit before the exponent,
 * so `mm²` is (mm)² and every length unit has a standard square and cube; a caret
 * standing in the `2` would make one written quantity read as two things, and the
 * whole `mm²` deletes as one. Its exponent therefore owns NO place — the
 * structure is entered, typed beside and deleted from its flanks, and the unit
 * itself is entered through the unit entry (the band), never by standing inside
 * it. The exponent of every OTHER power stays an ordinary editable token: an
 * exponent of 1, 4, 5, a non-literal exponent, a non-length base (`kg²`), a base
 * that is still a symbol rather than a unit, and a power over a quantity row.
 */
export function isStandardPoweredUnit(node: NodeJson): boolean {
  if (node.type !== 'pow') return false;
  const exp = slotValue(node, 'exp');
  const power = exp === null ? null : soleCellOf(exp);
  if (power === null || power.type !== 'num') return false;
  const value = Number((power as { value: number }).value);
  if (value !== 2 && value !== 3) return false;
  const base = slotValue(node, 'base');
  const label = base === null ? null : unitLabelOf(base);
  return label !== null && isLengthUnit(label);
}

/** The nearest row CELL holding the node at `path` — the cell a slot path
 *  descends from (a power's base token sits in the power's cell of the enclosing
 *  row). A solo base row is TRANSPARENT: it is the power's base, not a row, so
 *  the cell that counts is the one the POWER stands in (typing at the base's
 *  start is typing at the power's, the base's end is no boundary at all, and a
 *  sealed label's cell exit is outside the power). Null when the node is not
 *  inside a row (the root, a lone structure). Exported because the key policy
 *  asks the same question when it looks for a sealed token's cell exit. */
export function enclosingRowCell(env: Envelope, path: Path): { readonly path: Path; readonly index: number } | null {
  for (let len = path.length; len > 0; len -= 1) {
    const ref = refOfPath(path.slice(0, len));
    if (ref.at !== 'cell') continue;
    if (soloBaseRowOf(env, ref.path) !== null) continue;
    return { path: ref.path, index: ref.index };
  }
  return null;
}

const placeKey = (place: Place): string => {
  switch (place.k) {
    case 'empty':
      return 'e';
    case 'token':
      return `t:${pathKey(place.path)}#${place.offset}${place.label === undefined ? '' : `:${place.label}`}`;
    case 'junction':
      return `j:${pathKey(place.path)}#${place.index}`;
    case 'flank':
      return `f:${pathKey(place.path)}:${place.side}`;
    case 'slot':
      return `s:${pathKey(place.path)}.${place.slot}`;
  }
};

/** The caret that spells a place. */
const placeCaret = (env: Envelope, place: Place): Caret => {
  switch (place.k) {
    case 'empty':
      return { kind: 'empty' };
    case 'token':
      return place.label === undefined
        ? { kind: 'token', path: place.path, index: place.offset }
        : { kind: 'token', path: place.path, index: place.offset, label: place.label };
    case 'junction': {
      // A junction is a ROW gap, and a row caret addresses the row it sits in —
      // except the one place the document mints for content that owns none
      // itself (a lone glyph, a lone unit label). There is no row to stand in,
      // so the spelling is the document node, and `resolvePlaces` reads it back
      // as that same place.
      const row = nodeAt(env, place.path);
      return row !== null && isRowNode(row)
        ? { kind: 'row', path: place.path, index: place.index }
        : { kind: 'node', path: place.path };
    }
    case 'flank':
      return { kind: 'node', path: place.path, side: place.side };
    case 'slot':
      return { kind: 'slot', path: place.path, slot: place.slot };
  }
};

/** The typing station a place is. */
const placeSpot = (env: Envelope, place: Place): Spot => {
  switch (place.k) {
    case 'empty':
      return { kind: 'void', ref: { at: 'root' } };
    case 'token':
      return place.label === undefined
        ? { kind: 'tok', path: place.path, offset: place.offset }
        : { kind: 'tok', path: place.path, offset: place.offset, label: place.label };
    case 'junction': {
      const row = nodeAt(env, place.path);
      // A junction is a ROW gap. The one junction no row holds is the place a
      // document mints for content that owns no place of its own — nothing typed
      // there is ruled, so the place types nothing.
      if (row === null || !isRowNode(row)) return { kind: 'none' };
      const args = rowArgs(row);
      if (place.index < args.length && args[place.index] === null) {
        return { kind: 'void', ref: { at: 'cell', path: place.path, index: place.index } };
      }
      return { kind: 'seam', path: place.path, index: place.index };
    }
    case 'flank':
      return { kind: 'after', path: place.path, before: place.side === 'left' };
    case 'slot':
      return { kind: 'void', ref: { at: 'slot', path: place.path, slot: place.slot } };
  }
};

const placePaint = (place: Place): PaintKind => {
  switch (place.k) {
    case 'empty':
      return 'empty';
    case 'token':
      return 'token';
    case 'junction':
      return 'gap';
    case 'flank':
      return 'flank';
    case 'slot':
      return 'void';
  }
};

// ——— Shape predicates ———
//
// The structural facts the ownership rule needs. They are about what the
// RENDERER draws, not about grammar: whether a node's own content edge is its
// box edge (so a boundary there is spelled in-token) or its box extends past
// the content (so the boundary is a flank).

/** Whole structures whose drawn box extends past their content on at least
 *  one side, so their edge spot is a flank of its own. */
const isFlankable = (node: NodeJson): boolean =>
  node.type === 'fn' || node.type === 'frac' || node.type === 'pow' || node.type === 'root' || node.type === 'sub';

/** True iff the node is a bare function head — an unclosed call carrying an
 *  EMPTY argument row (`close:false`, no □). Its drawn extent exceeds its
 *  content (there is none), so it owns no interior place: it is crossed like
 *  a glyph, the row gaps on either side being the stations. Exported because
 *  the shape is a rule other readers name. */
export const isBareHead = (node: NodeJson): boolean =>
  node.type === 'fn' && !containerClosed(node) && rowArgs(node).length === 0;

/** True iff the row's content starts at the row's own left edge: its first
 *  cell's own edge claims the spot (a text token). A fence or a fenceless
 *  structure pushes the first station inward, off the row's edge. */
function rowStartsFlush(row: NodeJson): boolean {
  const first = isRowNode(row) ? rowArgs(row)[0] : null;
  return first !== null && first !== undefined && claimsEdge(first, 'left');
}

/** The mirror: true iff the row's content ENDS at the row's own right edge —
 *  its last cell's own edge claims the spot. A dangling `)` and an atomic
 *  label push the last station inward (or nowhere), so neither is flush. */
function rowEndsFlush(row: NodeJson): boolean {
  const args = isRowNode(row) ? rowArgs(row) : [];
  const last = args[args.length - 1];
  return last !== null && last !== undefined && claimsEdge(last, 'right');
}

/** True iff the structure's LEFT edge IS its own content's start — a
 *  subscript's base label, a power whose base is a bare token or a row
 *  opening with one. A container keeps its distinct pixel, left of the fence —
 *  and the `□` counts as content: its box is drawn flush with the power's own
 *  left edge, so a flank beside it would be a second state on one pixel (the
 *  slot's own station is that pixel). An EMPTY base is the other half: it has
 *  no box at all, so the power keeps the flank and the slot has no place
 *  (`brokenBaseIsRowPlace`). */
function leftEdgeIsContentStart(cell: NodeJson): boolean {
  if (cell.type === 'sub') return true;
  if (cell.type !== 'pow') return false;
  const base = slotValue(cell, 'base');
  if (base === null) return true;
  // A bare token's drawn edge is its text edge and a sub's is its base label's
  // start; a UNIT label is atomic (its text is never addressable), so it claims
  // nothing and the power keeps its own flank there. Everything else is asked
  // the one question the model already answers — does its content start at its
  // own drawn left edge? — so a nested flush power answers like the token it
  // opens with, in either base spelling.
  if (base.type === 'expr') return rowStartsFlush(base);
  return claimsEdge(base, 'left');
}

/** True iff the structure's RIGHT edge IS its own content's end — a power's
 *  exponent column, a subscript's script. The content end is the edge there,
 *  so a flank beside it would be a second state on one spot. */
function rightEdgeIsContentEnd(cell: NodeJson): boolean {
  return cell.type === 'pow' || cell.type === 'sub';
}

/** True iff the structure owns NO flank station on that side: its own
 *  content's edge is its edge. A fraction, a call and a radical own theirs —
 *  their extent is wider than the content it faces. */
const flankIsTwin = (cell: NodeJson, side: FlankSide): boolean =>
  side === 'left' ? leftEdgeIsContentStart(cell) : rightEdgeIsContentEnd(cell);

/** True iff the slot is a BROKEN base standing as a row cell. An empty row has
 *  no width, so that box is not a box: the one place it could paint is the row
 *  boundary in front of the POWER — the power's own left face, which the cell
 *  and the junction already mint — so it owns neither a slot station nor a
 *  place of its own, and the slot caret spelling reads as that face does. */
const brokenBaseIsRowPlace = (owner: NodeJson, path: Path, slot: SlotName): boolean =>
  slotIsBroken(owner, slot) && refOfPath(path).at === 'cell';

/** True iff the slot owns NO place of its own: no station is built in it and no
 *  vertical arrival stands in it. Two shapes qualify — a broken base standing as
 *  a row cell, whose one place is the row boundary in front of the POWER
 *  (`brokenBaseIsRowPlace`), and a standard powered unit's exponent, which is
 *  part of the unit rather than an operand. One predicate, because the two
 *  readers that skip such a slot must skip the same slots: a box that is not
 *  there cannot be built by one of them and reached by the other. */
const slotOwnsNoPlace = (owner: NodeJson, path: Path, slot: SlotName): boolean =>
  brokenBaseIsRowPlace(owner, path, slot) ||
  (owner.type === 'pow' && slot === 'exp' && isStandardPoweredUnit(owner));

/**
 * True iff the node's own content edge IS the boundary on `side`, so a row
 * junction there is spelled by the node's content and not by a row gap.
 * - a number or a symbol owns both edges (its text starts and ends there);
 * - a subscript owns its left edge only (its script ends INSIDE its own box,
 *   on the script line, so the gap beside it is a distinct spot);
 * - a power owns its left edge only when the base starts flush. Its exponent
 *   column is its right edge — no flank box stands there — but the ROW GAP
 *   beside it is a station of its own: the exponent ends up on the script line,
 *   the gap sits on the baseline beside the next cell, and the deletion rules
 *   fire from it (script end → gap → across the separator → the neighbour);
 * - everything else — a row, a fence glyph, a unit label, a fenced or
 *   fenceless container with a box of its own — claims nothing.
 */
function claimsEdge(node: NodeJson, side: FlankSide): boolean {
  if (node.type === 'num' || node.type === 'sym') return true;
  if (node.type === 'sub') return side === 'left';
  if (node.type === 'pow') return side === 'left' && leftEdgeIsContentStart(node);
  return false;
}

/** One container's slot layout: four facts about the same slots, so they live in
 *  one row and cannot drift apart.
 *  - `flow`: the traversal order — what the caret walks and an arrival follows;
 *  - `stacked`: the layout has two lines, so neighbouring slots are vertically,
 *    never horizontally, adjacent (a fraction has no junction between them: ← at
 *    the denominator's start leaves the fraction);
 *  - `enterRight`: the slot the container's RIGHT INTERFACE rides — its right
 *    boundary, and the line a click past the right edge enters;
 *  - `contentEnd`: the slot whose content end is the REGION's end — what Home/End
 *    call "the end of this region".
 *  Absent `enterRight`/`contentEnd` mean the flow's last slot. The last two are
 *  distinct questions, and the fraction is where they part: a reader entering
 *  from the right meets the NUMERATOR first, while the region's content ends in
 *  the DENOMINATOR. */
interface SlotLayout {
  readonly flow: readonly SlotName[];
  readonly stacked?: boolean;
  readonly enterRight?: SlotName;
  readonly contentEnd?: SlotName;
}

const SLOT_LAYOUT: Readonly<Partial<Record<NodeJson['type'], SlotLayout>>> = {
  frac: { flow: ['num', 'den'], stacked: true, enterRight: 'num' },
  pow: { flow: ['base', 'exp'] },
  root: { flow: ['index', 'radicand'], enterRight: 'radicand', contentEnd: 'radicand' },
  assign: { flow: ['lhs', 'rhs'] },
};

/** The slot layout of a container type; null for a type that owns no slot. */
const layoutOf = (type: NodeJson['type']): SlotLayout | null => SLOT_LAYOUT[type] ?? null;

/** The slot a container's right boundary rides (see `SlotLayout.enterRight`). */
const enterRightSlotOf = (node: NodeJson, slots: readonly SlotName[]): SlotName =>
  layoutOf(node.type)?.enterRight ?? slots[slots.length - 1];

/** The slot whose content end is the whole container's content end. */
const contentEndSlotOf = (node: NodeJson, slots: readonly SlotName[]): SlotName =>
  layoutOf(node.type)?.contentEnd ?? slots[slots.length - 1];

/** The slot next to `slot` along its container's horizontal chain, in the
 *  direction of travel (`right` = the chain's forward step, `left` = back). Null
 *  at the chain's end, and null throughout a stacked layout, which has no
 *  junction between its lines. */
export function chainFrom(type: NodeJson['type'], slot: SlotName, dir: 'left' | 'right'): SlotName | null {
  const layout = layoutOf(type);
  if (layout === null || layout.stacked === true) return null;
  const i = layout.flow.indexOf(slot);
  if (i < 0) return null;
  return layout.flow[i + (dir === 'right' ? 1 : -1)] ?? null;
}

/**
 * The one boundary at which a container's own edge REPLACES its content row's
 * gap, as a fact of the contract rather than of geometry: a power's base can
 * never gain a cell (a multi-unit base is refused at every boundary), so the
 * base row's outer boundary has no legal edit of its own — the place there is
 * the power's own left flank, and "stand beside the power" is what the caret
 * means. Every other slot's row keeps its own gaps: a fraction's numerator
 * accepts a cell, so its start is a place even where the bar edge is nearby.
 */
function enclosureSide(node: NodeJson, slot: SlotName): FlankSide | null {
  return node.type === 'pow' && slot === 'base' ? 'left' : null;
}

/** The active flow slots of a container: a square root's omitted index is a
 *  complete root with no index geography; an mroot's □ index IS geography.
 *  Exported because "is this slot a place" is asked by the readers that pick a
 *  slot to land in (`firstEmpty`), not only by the inventory. */
export function activeSlots(node: NodeJson): SlotName[] {
  const flow = layoutOf(node.type)?.flow ?? [];
  return flow.filter((slot) => {
    if (!hasSlot(node, slot)) return false;
    if (node.type === 'root' && slot === 'index' && slotValue(node, slot) === null) {
      return (node as { mroot?: boolean }).mroot === true;
    }
    return true;
  });
}

// ——— Ownership: the place at a boundary ———

/** The place at the node's OWN boundary on `side` — the one its content start
 *  or end spells. Null when the node has no place there (an atomic label, a
 *  fence glyph). */
function edgePlace(env: Envelope, node: NodeJson, path: Path, side: FlankSide): Place | null {
  // The DOCUMENT's own right border is a place even where the root's content
  // edge IS that pixel (R5): a trailing script must not wall the caret in — a
  // lone `x²` would otherwise have no station to its right at all, and the walk
  // would dead-end at the exponent's end. Inside a row the same pixel belongs to
  // the row's gap, and a cell's own edge keeps the twin rule; the left border
  // keeps it too (← out of a lone power's base is the ruled no-op).
  const border = path.length === 0 && side === 'right';
  if (isFlankable(node) && (border || !flankIsTwin(node, side))) return { k: 'flank', path, side };
  if (node.type === 'num' || node.type === 'sym') {
    return { k: 'token', path, offset: side === 'left' ? 0 : tokenText(node).length };
  }
  if (node.type === 'unit') return null;
  if (node.type === 'sub') {
    return side === 'left'
      ? { k: 'token', path, offset: 0, label: 'base' }
      : { k: 'token', path, offset: subLabelText(node, 'sub').length, label: 'sub' };
  }
  if (node.type === 'glyph') return null;
  if (isRowNode(node)) {
    return isBareHead(node) ? null : junctionPlace(env, path, side === 'left' ? 0 : rowArgs(node).length);
  }
  const slots = activeSlots(node);
  if (slots.length === 0) return null;
  const slot = side === 'left' ? slots[0] : enterRightSlotOf(node, slots);
  if (!slots.includes(slot)) return null;
  const content = slotValue(node, slot);
  if (content === null || slotIsBroken(node, slot)) return { k: 'slot', path, slot };
  return edgePlace(env, content, [...path, slot], side);
}

/**
 * True iff the boundary in front of row cell `index` is ONE place: two drawn
 * cells with no glyph between them, the left one's own in-token end claiming
 * the boundary, and the adjacency a legal juxtaposition (`5a`, `50mm`,
 * `2(a+b)`). There the right cell's entry paints on the left cell's exit, so
 * it is an alias. An ILLEGAL split is drawn wide (the red seam marker) — its
 * two flanks are two pixels and both are stations.
 */
function oneStationSeam(env: Envelope, rowPath: Path, index: number): boolean {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return false;
  const args = rowArgs(row);
  const left = index > 0 ? args[index - 1] : null;
  const right = index < args.length ? args[index] : null;
  if (left === null || left === undefined || right === null || right === undefined) return false;
  // A glyph between the cells is a drawn character: it owns nothing, but it
  // separates the two seams it stands between.
  if (left.type === 'glyph' || right.type === 'glyph') return false;
  // A structure's in-token end is a station of its own INTERIOR, so the gap
  // beside it stays a second station (a structure-left pair has two stops).
  if (left.type !== 'num' && left.type !== 'sym') return false;
  return exprAdjacencyLegal(left, right);
}

/**
 * True iff the cell at `index`'s own start is NOT a place of its own: the
 * boundary in front of it is a one-station seam, whose one spelling is the
 * left cell's exit, so the cell's offset 0 is an alias of it. The builder
 * drops that offset and the alias resolver folds it — one decision, so the
 * walk can never stand where the inventory has nothing.
 */
function startRetired(env: Envelope, rowPath: Path, index: number): boolean {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return false;
  const cell = rowArgs(row)[index];
  if (cell === null || cell === undefined) return false;
  if (!oneStationSeam(env, rowPath, index)) return false;
  const own = edgePlace(env, cell, [...rowPath, index], 'left');
  const junction = junctionPlace(env, rowPath, index);
  return own !== null && junction !== null && placeKey(own) !== placeKey(junction);
}

/** The extra face a boundary drawn WIDE keeps beside its owner.
 *
 *  An `expr` row's REJECTED pair paints the red seam marker, and a wide gap has
 *  TWO faces — the left cell's own end and the right cell's own start — so a key
 *  typed at either face grows the cell on that side (`x|y`: the `x` from the
 *  left, the `y` from the right; `1|(4/5)`: the `1` from the left, the fraction
 *  from the right). A licensed pair is ONE spot under its thin dot: the
 *  boundary's own station is its one face, and the cells' edges are aliases of
 *  it. (The stock builder already emits a token's two offsets; a STRUCTURE's
 *  facing place is a flank that nothing else on the boundary would build, and
 *  that is what this asks for.)
 *
 *  Empty at a border, where a glyph stands between the cells, and at a pair the
 *  gate licenses. */
function wideFaces(
  env: Envelope,
  rowPath: Path,
  index: number,
): { readonly left: Place | null; readonly right: Place | null } {
  const none = { left: null, right: null } as const;
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row) || row.type !== 'expr') return none;
  const args = rowArgs(row);
  const left = index > 0 ? args[index - 1] : null;
  const right = index < args.length ? args[index] : null;
  if (left === null || left === undefined || right === null || right === undefined) return none;
  if (left.type === 'glyph' || right.type === 'glyph') return none;
  if (exprAdjacencyLegal(left, right)) return none;
  const owner = junctionPlace(env, rowPath, index);
  const ownerKey = owner === null ? null : placeKey(owner);
  const face = (cell: NodeJson, path: Path, side: FlankSide): Place | null => {
    // A bare head owns no place of its own (it is crossed like a glyph), and an
    // atomic label owns no in-token station to stand beside.
    if (isBareHead(cell)) return null;
    const place = edgePlace(env, cell, path, side);
    if (place === null || place.k !== 'flank') return null;
    return placeKey(place) === ownerKey ? null : place;
  };
  return { left: face(left, [...rowPath, index - 1], 'right'), right: face(right, [...rowPath, index], 'left') };
}

/** The place at the boundary in front of row cell `index`. */
function junctionPlace(env: Envelope, rowPath: Path, index: number): Place | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row) || isBareHead(row)) return null;
  const args = rowArgs(row);
  // A power's bare base spelled as a one-cell row is the BASE, not a row: behind
  // its content there is no boundary of its own (a base takes no second cell),
  // so the row's end IS its content's end — the place the bare spelling has.
  const solo = soloBaseRowOf(env, rowPath);
  if (solo !== null && index === args.length) return contentEndOf(env, solo, [...rowPath, 0]);
  // The enclosing structure's own box edge owns a slot-content row's outer
  // boundary: the row's gap there would paint on the structure's edge, and
  // "insert a cell at the base's start" is refused by the contract while
  // "stand beside the power" is legal for every key.
  const ref = refOfPath(rowPath);
  // A row's trailing border collapses onto a PENDING cell that stands at it:
  // an operand-expected cell draws a □ and no gap after it before the fence, so
  // the void IS the border (the mirror of the pending cell owning the boundary
  // in front of it — `placeSpot` says so for the index it sits at).
  if (index === args.length && index > 0 && args[index - 1] === null) {
    return junctionPlace(env, rowPath, index - 1);
  }
  // A FLAT row held as a cell (a paren span) has no border of its own: the
  // boundary in front of its first cell / behind its last IS the boundary
  // between the span and its neighbour, so the enclosing row decides who owns
  // it. A call's row is not one of these — its borders sit inside its fences.
  // A FLUSH row is not one either: its drawn edge IS its first/last cell's edge,
  // so handing its outer boundary back to the enclosing row would name the place
  // one level up — the row's own gap, then its parent's, forever.
  if (
    row.type === 'expr' &&
    ref.at === 'cell' &&
    (index === 0 || index === args.length) &&
    !(index === 0 ? rowStartsFlush(row) : rowEndsFlush(row))
  ) {
    return junctionPlace(env, ref.path, index === 0 ? ref.index : ref.index + 1);
  }
  if (ref.at === 'slot') {
    const owner = nodeAt(env, ref.path);
    const side = owner === null ? null : enclosureSide(owner, ref.slot);
    const atBoundary = (index === 0 && side === 'left') || (index === args.length && side === 'right');
    if (owner !== null && side !== null && atBoundary && isFlankable(owner) && !flankIsTwin(owner, side)) {
      return { k: 'flank', path: ref.path, side };
    }
  }
  const left = index > 0 ? args[index - 1] : null;
  const right = index < args.length ? args[index] : null;
  if (left !== null && claimsEdge(left, 'right')) return edgePlace(env, left, [...rowPath, index - 1], 'right');
  if (right !== null && claimsEdge(right, 'left')) return edgePlace(env, right, [...rowPath, index], 'left');
  // A PENDING cell owns the boundary in front of it: the □ IS the place (a key
  // fills it), so no neighbour's flush content edge may claim that boundary —
  // the void would vanish and the next key would type into the cell beside it
  // (`sin(50,` + `1` grew `50` instead of filling the new argument).
  if (index < args.length && args[index] === null) return { k: 'junction', path: rowPath, index };
  // A flat row CELL has no border of its own either: when it is FLUSH on the
  // facing side its drawn edge IS its content's edge, so the boundary is that
  // cell's own first/last place — never a gap of the parent row. Without this
  // every call argument stood twice: the parent's gap (typing into the cell)
  // painted on the argument's own first character (typing into the name), and
  // the gap BETWEEN two arguments typed into the cell on the LEFT while painting
  // on the cell on the right. `sin(50,100)` walked with three positions that
  // were each two places on one pixel.
  const cellEdge = (cell: NodeJson | null, path: Path, side: FlankSide): Place | null => {
    // A FLAT row only: a call's args row is a structure whose fences stand past
    // its content, so its outer boundary is the call's own flank (2b), never its
    // first argument's edge.
    if (cell === null || cell.type !== 'expr') return null;
    if (!(side === 'left' ? rowStartsFlush(cell) : rowEndsFlush(cell))) return null;
    return junctionPlace(env, path, side === 'left' ? 0 : rowArgs(cell).length);
  };
  const leftRow = cellEdge(left, [...rowPath, index - 1], 'right');
  if (leftRow !== null) return leftRow;
  const rightRow = cellEdge(right, [...rowPath, index], 'left');
  if (rightRow !== null) return rightRow;
  if (left !== null && isFlankable(left) && !isBareHead(left) && !flankIsTwin(left, 'right')) {
    return { k: 'flank', path: [...rowPath, index - 1], side: 'right' };
  }
  if (right !== null && isFlankable(right) && !isBareHead(right) && !flankIsTwin(right, 'left')) {
    return { k: 'flank', path: [...rowPath, index], side: 'left' };
  }
  return { k: 'junction', path: rowPath, index };
}

// ——— The builder ———

interface MutableStation {
  key: string;
  caret: Caret;
  paint: PaintKind;
  flank?: FlankSide;
  spot: Spot;
  bounds?: { readonly path: Path; readonly index: number };
  prev: number | null;
  next: number | null;
  up: number | null;
  down: number | null;
  depth: number;
}

/** The built ends of one region: its first/last station in flow order, every
 *  station it holds, the stations whose `next` the parent must set, and the
 *  stations whose `prev` is the place the region is ENTERED from (a stacked
 *  line's start exits the structure sideways, the same way its end does). */
interface Ends {
  readonly first: number | null;
  readonly last: number | null;
  readonly all: readonly number[];
  readonly exits: readonly number[];
  readonly backstops: readonly number[];
}

const NO_ENDS: Ends = { first: null, last: null, all: [], exits: [], backstops: [] };

/** The vertical continuations a region inherits: the stations its stations
 *  climb to when the region has no vertical edge of its own. `depth` is the
 *  nesting level that supplied them — a deeper container's edge is closer, so
 *  it overrides a shallower one on the same station (a vertical arrival is
 *  materialised while the target slot is still being built). */
interface Vertical {
  readonly up: number | null;
  readonly down: number | null;
  readonly depth: number;
}

const NO_VERTICAL: Vertical = { up: null, down: null, depth: 0 };

class Builder {
  private readonly list: MutableStation[] = [];
  private readonly keys = new Map<string, number>();
  /** The first/last station of every subtree that was built, by path key — the
   *  region boundaries Home/End and the programmatic landings ask for. */
  private readonly endsAt = new Map<string, Ends>();

  constructor(private readonly env: Envelope) {}

  // ——— Emission ———

  /** Materialise a place. Idempotent by key: every asker for one place gets
   *  the one station. */
  private place(place: Place, v: Vertical): number {
    const key = placeKey(place);
    const existing = this.keys.get(key);
    if (existing !== undefined) {
      const station = this.list[existing];
      if (v.depth > station.depth) {
        station.up = v.up;
        station.down = v.down;
        station.depth = v.depth;
      }
      return existing;
    }
    const id = this.list.length;
    this.list.push({
      key,
      caret: placeCaret(this.env, place),
      paint: placePaint(place),
      spot: placeSpot(this.env, place),
      prev: null,
      next: null,
      up: v.up,
      down: v.down,
      depth: v.depth,
      ...(place.k === 'flank' ? { flank: place.side } : {}),
    });
    this.keys.set(key, id);
    return id;
  }

  /** The station of the place at the node's own boundary, when it has one. */
  private edge(node: NodeJson, path: Path, side: FlankSide, v: Vertical): number | null {
    const place = edgePlace(this.env, node, path, side);
    return place === null ? null : this.place(place, v);
  }

  /** Record that the station at `id` IS the boundary in front of cell `index`
   *  of `rowPath`, when a TOKEN EDGE spells that boundary. The junction place is
   *  the evidence: it is what the ownership rule answered for this boundary, so
   *  a token place that came back from it is the boundary in-token.
   *
   *  Not every boundary the row spells belongs to the row: an ILLEGAL split
   *  draws two faces, and each face types in its own cell (`x|y` grows `x` from
   *  the left one, `y` from the right one). Both faces claim only when both
   *  cells are tokens and the adjacency is illegal — the one case where a second
   *  station stands on the boundary (`startRetired` is that very decision). A
   *  glyph or a structure beside a token owns no station there, so the token's
   *  edge is the boundary's ONLY station and the row owns it, on every key. A
   *  token one step INSIDE its cell — a power's base, a subscript's label — is
   *  its structure's content start, the same one-station case. */
  private bound(id: number, place: Place, rowPath: Path, index: number): void {
    if (place.k !== 'token' || this.list[id].bounds !== undefined) return;
    const ref = enclosingRowCell(this.env, place.path);
    if (ref === null || pathKey(ref.path) !== pathKey(rowPath)) return;
    const node = nodeAt(this.env, place.path);
    if (node === null) return;
    const len = place.label === undefined
      ? (isTokenNode(node) ? tokenText(node).length : -1)
      : subLabelText(node, place.label).length;
    const at = place.offset === 0 ? ref.index : place.offset === len ? ref.index + 1 : -1;
    if (at !== index) return;
    // The token one step inside the cell (a slot path, a label) vs the cell itself.
    const inside = place.label !== undefined || pathKey(place.path) !== pathKey([...ref.path, ref.index]);
    if (!inside) {
      const args = rowArgs(nodeAt(this.env, rowPath) as NodeJson);
      const left = index > 0 ? args[index - 1] : null;
      const right = index < args.length ? args[index] : null;
      const leftOwns = left !== null && left !== undefined && claimsEdge(left, 'right');
      const rightOwns = right !== null && right !== undefined && claimsEdge(right, 'left');
      if (!leftOwns && !rightOwns) return;
      if (leftOwns && rightOwns && !startRetired(this.env, rowPath, index)) return;
    }
    this.list[id].bounds = { path: rowPath, index };
  }

  /** Wire `a`'s next to `b`'s prev. Self-links are dropped: a boundary that
   *  is the neighbour's own station has no link of its own. */
  private link(a: number | null, b: number | null): void {
    if (a === null || b === null || a === b) return;
    this.list[a].next = b;
    this.list[b].prev = a;
  }

  /** Flow `sources` forward into `target`: every source's next is the target,
   *  the first source also becoming its prev (a stacked layout has several
   *  exits, and the flow's reverse is the main line — a fraction's numerator).
   *  A region's BACKSTOPS take the same prev: they are the starts of the lines
   *  the flow does not enter through, and pressing ← there leaves the structure
   *  where its main line does. */
  private flowInto(sources: readonly number[], target: number | null, backstops: readonly number[] = []): void {
    if (target === null) return;
    for (const id of sources) if (id !== target) this.list[id].next = target;
    const back = sources.find((id) => id !== target);
    if (back === undefined) return;
    this.list[target].prev = back;
    for (const id of backstops) if (this.list[id].prev === null) this.list[id].prev = back;
  }

  // ——— Document ———

  build(): Inventory {
    const root = this.env.root;
    if (root === null) this.place({ k: 'empty' }, NO_VERTICAL);
    else {
      const ends = this.buildNode(root, [], NO_VERTICAL);
      // The document's own edges: a lone structure's border stations bracket
      // its content (a lone fraction is entered at its bar edge). Inside a row
      // the row's own gaps play that part.
      // A border station stands beside the whole container, so it climbs like
      // the whole container: the continuation the document inherited (none).
      const left = this.edge(root, [], 'left', NO_VERTICAL);
      const right = this.edge(root, [], 'right', NO_VERTICAL);
      if (left !== null) this.flowInto([left], ends.first, ends.backstops);
      // A container whose whole content owns no place of its own — a radical over
      // a unit label, a power whose base and exponent are both atomic — is
      // crossed like a glyph: its two border stations are neighbours. Left
      // unlinked, the document had two stations and neither could be reached
      // from the other, in either direction.
      if (left !== null && right !== null && ends.first === null) this.flowInto([left], right);
      if (right !== null) this.flowInto(ends.exits, right);
      // A document whose content owns no place of its own (a lone glyph, a lone
      // unit label) is ONE station — the document node itself — and it is the
      // region's first AND last, so Home/End and every landing reach it.
      const only =
        ends.all.length === 0 && left === null && right === null
          ? this.place({ k: 'junction', path: [], index: 0 }, NO_VERTICAL)
          : null;
      // The document region ENDS at its border stations: Home/End reach the
      // frame, not the last content edge (a border flank is where the walk's
      // right end rests, R5).
      this.endsAt.set(pathKey([]), {
        ...ends,
        first: left ?? ends.first ?? only,
        last: right ?? ends.last ?? only,
        exits: right === null ? ends.exits : [right],
      });
    }
    return this.inventory();
  }

  // ——— Nodes ———

  private buildNode(node: NodeJson, path: Path, v: Vertical, dropFirst = false): Ends {
    const ends = this.buildNodeInner(node, path, v, dropFirst);
    this.endsAt.set(pathKey(path), ends);
    return ends;
  }

  private buildNodeInner(node: NodeJson, path: Path, v: Vertical, dropFirst = false): Ends {
    if (isRowNode(node)) {
      // A power's bare base spelled as a one-cell ROW is the BASE, not a row: it
      // owns no place of its own, so the inventory builds through to the cell —
      // one station set whichever spelling minted it (a cell-adding key can
      // never splice into the sealed base, and no phantom flank stands between
      // the base's content and the exponent column).
      const solo = soloBaseRowOf(this.env, path);
      return solo === null ? this.buildRow(node, path, v) : this.buildNode(solo, [...path, 0], v, dropFirst);
    }
    if (node.type === 'glyph' || node.type === 'unit') return NO_ENDS;
    if (isTokenNode(node) || node.type === 'sub') return this.buildToken(node, path, v, dropFirst);
    return this.buildSlots(node, path, v);
  }

  /** A text-like token: every character boundary is a place. A subscript
   *  addresses its two label strings one at a time, base first (the reading
   *  order); the base label's end flows into the script label's start. */
  private buildToken(node: NodeJson, path: Path, v: Vertical, dropFirst: boolean): Ends {
    const offsets: Place[] = [];
    if (node.type === 'sub') {
      for (let i = 0; i <= node.base.length; i += 1) offsets.push({ k: 'token', path, offset: i, label: 'base' });
      for (let i = 0; i <= node.sub.length; i += 1) offsets.push({ k: 'token', path, offset: i, label: 'sub' });
    } else {
      const len = tokenText(node).length;
      for (let i = 0; i <= len; i += 1) offsets.push({ k: 'token', path, offset: i });
    }
    // The cell's own start is not a place of its own when the boundary in
    // front of it is another station's spot (a legal seam is spelled by the
    // left cell's exit): one spot, one station.
    const ids = (dropFirst ? offsets.slice(1) : offsets).map((place) => this.place(place, v));
    for (let i = 1; i < ids.length; i += 1) this.link(ids[i - 1], ids[i]);
    const first = ids[0] ?? null;
    const last = ids[ids.length - 1] ?? null;
    return { first, last, all: ids, exits: last === null ? [] : [last], backstops: [] };
  }

  /** A row (an expr's cells, a call's args): cells left to right with one
   *  place at every junction. */
  private buildRow(row: NodeJson, path: Path, v: Vertical): Ends {
    if (isBareHead(row)) return NO_ENDS;
    const args = rowArgs(row);
    // The junctions are decided first: a cell's own start is only a place of
    // its own when the boundary in front of it is not another station's spot.
    const junctions = args.map((_, i) => junctionPlace(this.env, path, i));
    junctions.push(junctionPlace(this.env, path, args.length));
    const cells: (Ends | null)[] = args.map((cell, i) => {
      if (cell === null) return null;
      // A cell's own start is retired only where the boundary in front of it
      // is a one-station seam (`startRetired` is the one decision the alias
      // resolver reads too, so the two cannot drift).
      return this.buildNode(cell, [...path, i], v, startRetired(this.env, path, i));
    });

    // The flow sequence: junction, cell, junction, cell, …, junction, plus the
    // SECOND face of a boundary drawn wide (the red seam's two sides). A
    // junction that is a neighbour's station is the same id as that
    // neighbour's first/last, and `link` drops the self-link.
    const seq: { first: number | null; exits: readonly number[]; all: readonly number[]; backstops: readonly number[] }[] = [];
    const face = (place: Place | null): void => {
      if (place === null) return;
      const id = this.place(place, v);
      seq.push({ first: id, exits: [id], all: [id], backstops: [] });
    };
    for (let i = 0; i <= args.length; i += 1) {
      const faces = wideFaces(this.env, path, i);
      face(faces.left);
      const place = junctions[i] ?? null;
      if (place !== null) {
        const id = this.place(place, v);
        this.bound(id, place, path, i);
        seq.push({ first: id, exits: [id], all: [id], backstops: [] });
      }
      face(faces.right);
      if (i < args.length) {
        const cell = cells[i];
        if (cell !== null && cell.first !== null) seq.push(cell);
      }
    }
    for (let i = 1; i < seq.length; i += 1) {
      this.flowInto(seq[i - 1].exits, seq[i].first, seq[i].backstops);
    }

    const seen = new Set<number>();
    const all: number[] = [];
    for (const part of seq) {
      for (const id of part.all) {
        if (!seen.has(id)) {
          seen.add(id);
          all.push(id);
        }
      }
    }
    const first = seq[0]?.first ?? null;
    const lastPart = seq[seq.length - 1];
    const last = lastPart?.exits[lastPart.exits.length - 1] ?? lastPart?.first ?? null;
    return { first, last, all, exits: last === null ? [] : [last], backstops: [] };
  }

  /** A fixed-slot container (fraction, power, radical, assignment). */
  private buildSlots(node: NodeJson, path: Path, v: Vertical): Ends {
    const slots = activeSlots(node);
    if (slots.length === 0) return NO_ENDS;
    const layout = layoutOf(node.type);
    const chain = layout === null || layout.stacked === true ? [] : layout.flow.filter((slot) => slots.includes(slot));
    // The vertical edges are decided before a slot is built, so every station
    // is emitted carrying the edge that applies to it: a container's own edge
    // beats the continuation it inherited, and a slot's content inherits its
    // slot's edge (a nested container then overrides its own stations).
    const verticals = new Map<SlotName, Vertical>();
    for (const slot of slots) verticals.set(slot, this.slotVertical(node, path, slot, v));
    const regions = new Map<SlotName, Ends>();
    const all: number[] = [];
    for (const slot of slots) {
      const ends = this.buildSlot(node, path, slot, verticals.get(slot) ?? v);
      regions.set(slot, ends);
      for (const id of ends.all) all.push(id);
    }
    // The content's OWN outer edge is a station where its drawn box extends past
    // the content — a call's fences, a fraction's bar edge. The one-cell ROW a
    // key mints around the same content has both of its flanks (its junctions
    // are the cell's own edges), so the bare slot spelling must expose them too:
    // R4's base-end stop between a fraction base and the exponent is this rule
    // on the power's base, and the same station is what makes a call's `)`
    // reachable inside a numerator. `enclosureSide` keeps the power's base left
    // out of it (the sealed base owns no place of its own).
    const starts = new Map<SlotName, number | null>();
    const tails = new Map<SlotName, number | null>();
    for (const slot of slots) {
      const region = regions.get(slot);
      if (region === undefined) continue;
      const sv = verticals.get(slot) ?? v;
      const entry = this.contentFlank(node, path, slot, 'left', sv);
      const tail = this.contentFlank(node, path, slot, 'right', sv);
      if (entry !== null) {
        this.flowInto([entry], region.first, region.backstops);
        all.push(entry);
      }
      if (tail !== null) {
        this.flowInto(region.exits, tail);
        all.push(tail);
      }
      starts.set(slot, entry ?? region.first);
      tails.set(slot, tail);
    }
    const exitsOf = (slot: SlotName): readonly number[] => {
      const tail = tails.get(slot) ?? null;
      return tail === null ? (regions.get(slot)?.exits ?? []) : [tail];
    };
    // The horizontal chain: a slot flows into the next with no junction — the
    // next slot's own entry flank when it has one (a structure is entered from
    // OUTSIDE), its first station otherwise.
    for (let i = 1; i < chain.length; i += 1) {
      const next = chain[i];
      const start = starts.get(next) ?? null;
      const from = exitsOf(chain[i - 1]);
      if (from.length === 0) continue;
      this.flowInto(from, start, regions.get(next)?.backstops ?? []);
    }
    // Every slot that does not flow onward leaves the container.
    const flowingOn = new Set(chain.slice(0, -1));
    let exits: number[] = [];
    for (const slot of slots) {
      if (flowingOn.has(slot)) continue;
      for (const id of exitsOf(slot)) exits.push(id);
    }
    const firstOwned = slots.reduce<number | null>(
      (at, slot) => at ?? starts.get(slot) ?? regions.get(slot)?.first ?? null,
      null,
    );
    const lastOf = (slot: SlotName): number | null => tails.get(slot) ?? regions.get(slot)?.last ?? null;
    // A slot whose content owns NO place of its own — a bare unit label, a glyph
    // — contributes no station at all. So the container's ends must name the
    // stations it DOES own, in reading order, or the door in front of the
    // structure opens onto nothing and the caret cannot leave it:
    //
    //   `mm^2`  the base owns no place, so the container starts at the exponent
    //           and `→` from the structure's left flank reaches the `2`;
    //   `x^mm`  the exponent owns no place, so the container ENDS on the base's
    //           last station and exits there — the atomic exponent is crossed
    //           like a glyph.
    //
    // Both walks used to dead-end: `sin(mm^2)` could be entered and never left,
    // the caret sitting in the exponent's `2` with no key able to move it.
    for (let i = slots.length - 1; i >= 0 && exits.length === 0; i -= 1) exits = [...exitsOf(slots[i])];
    // The region's END is the flow's own content end — the slot reading order
    // finishes in, i.e. a fraction's DENOMINATOR — never the container's right
    // INTERFACE (`SlotLayout.enterRight`, the slot a click past the right edge
    // enters, which for a fraction is the numerator because that is the line a
    // reader meets first at the right edge). The two questions are distinct and
    // one table answers both: `last` is what Home/End call "the end of this
    // region", so it has to be the visual end of the content, or End in a
    // denominator jumps backwards into the numerator — left and up, the opposite
    // of the press.
    const endSlot = contentEndSlotOf(node, slots);
    const first = firstOwned;
    let last = lastOf(endSlot);
    for (let i = slots.indexOf(endSlot) - 1; i >= 0 && last === null; i -= 1) last = lastOf(slots[i]);
    // Every line the flow does not enter through takes the container's entry
    // place as its own ← target: a fraction's denominator start sits at the
    // structure's left edge, so ← there leaves the fraction, the same way → at
    // its end leaves it on the right.
    const entered = new Set(chain.slice(1));
    const backstops = slots
      .filter((slot) => !entered.has(slot))
      .map((slot) => starts.get(slot) ?? null)
      .filter((id): id is number => id !== null);
    return { first, last, all, exits, backstops };
  }

  /** The station at a slot content's own border on `side` — the flank "in front
   *  of / behind" a structure whose drawn box extends past its content (a
   *  fraction's bar edge, right of the `=`). Null when the content's own edge IS
   *  the slot's (a token), when the OWNER's box owns that side (a power's base,
   *  `enclosureSide`), or when the slot holds nothing. */
  private contentFlank(owner: NodeJson, path: Path, slot: SlotName, side: FlankSide, v: Vertical): number | null {
    if (enclosureSide(owner, slot) === side) return null;
    const content = slotValue(owner, slot);
    if (content === null || slotIsBroken(owner, slot)) return null;
    // A one-cell base row is TRANSPARENT here too: the flank belongs to the
    // CELL (a fraction's bar edge, a call's post-fence spot) — the same place
    // the bare spelling's content owns, so the two spellings of one base expose
    // one station (up to the row step the fold below folds away).
    const solo = isRowNode(content) ? soloBaseRowOf(this.env, [...path, slot]) : null;
    const contentPath = solo === null ? [...path, slot] : [...path, slot, 0];
    const place = edgePlace(this.env, solo ?? content, contentPath, side);
    return place === null || place.k !== 'flank' ? null : this.place(place, v);
  }

  /** One fixed slot's content. */
  private buildSlot(owner: NodeJson, path: Path, slot: SlotName, v: Vertical): Ends {
    // A slot that owns no place mints no station: a broken base standing in a row
    // has no box to stand in, and a powered unit's exponent is not a line. Every
    // other empty slot keeps its □.
    if (slotOwnsNoPlace(owner, path, slot)) return NO_ENDS;
    const content = slotValue(owner, slot);
    if (content === null || slotIsBroken(owner, slot)) {
      const id = this.place({ k: 'slot', path, slot }, v);
      const ends: Ends = { first: id, last: id, all: [id], exits: [id], backstops: [] };
      // An empty slot's □ is a place like any other region, so the landings and
      // Home/End reach it: `firstAt(['base'])` on a bare `□^2` used to be null,
      // which made the key that mints that very □ unable to seat the caret in it.
      this.endsAt.set(pathKey([...path, slot]), ends);
      return ends;
    }
    return this.buildNode(content, [...path, slot], v);
  }

  /** The vertical continuations of one slot: its own container edge when it
   *  has one, the inherited continuation otherwise. */
  private slotVertical(node: NodeJson, path: Path, slot: SlotName, v: Vertical): Vertical {
    const edges = VERTICAL_EDGES[node.type] ?? [];
    const upTo = edges.find(([from, dir]) => from === slot && dir === 'up')?.[2];
    const downTo = edges.find(([from, dir]) => from === slot && dir === 'down')?.[2];
    const up = upTo === undefined ? v.up : (this.arrival(node, path, upTo) ?? v.up);
    const down = downTo === undefined ? v.down : (this.arrival(node, path, downTo) ?? v.down);
    return { up, down, depth: v.depth + 1 };
  }

  /** The station a vertical arrival in `slot` lands on: the END of that slot's
   *  content, diving through wrappers and never resting ON a structure — a
   *  power's exponent end, a fraction's denominator end. A slot that is not
   *  ACTIVE owns no station either: a plain square root's index is no
   *  geography (R2), so ↑ inside it climbs to the container's continuation
   *  instead of standing on a phantom □ that is not there. */
  private arrival(owner: NodeJson, path: Path, slot: SlotName): number | null {
    if (!activeSlots(owner).includes(slot)) return null;
    // A slot that owns no place takes no arrival either: the seam beside a broken
    // base and the column of a powered unit are not lines to stand in.
    if (slotOwnsNoPlace(owner, path, slot)) return null;
    const place = contentEndPlace(this.env, owner, path, slot);
    return place === null ? null : this.place(place, NO_VERTICAL);
  }

  private inventory(): Inventory {
    const stations: Station[] = this.list.map((m, id) => ({
      id,
      key: m.key,
      caret: m.caret,
      paint: m.paint,
      spot: m.spot,
      prev: m.prev,
      next: m.next,
      up: m.up,
      down: m.down,
      ...(m.flank === undefined ? {} : { flank: m.flank }),
      ...(m.bounds === undefined ? {} : { bounds: m.bounds }),
    }));
    const byKey = new Map<string, Station>();
    for (const station of stations) byKey.set(station.key, station);
    const edge = (path: Path, side: 'first' | 'last'): Station | null => {
      const ends = this.endsAt.get(pathKey(path));
      const id = ends === undefined ? null : side === 'first' ? ends.first : ends.last;
      return id === null ? null : (stations[id] ?? null);
    };
    return {
      stations,
      stationOf: (caret) => {
        for (const place of resolvePlaces(this.env, caret)) {
          const station = byKey.get(placeKey(place));
          if (station !== undefined) return station;
        }
        return null;
      },
      keyOf: (caret) => {
        const places = resolvePlaces(this.env, caret);
        return places.length === 0 ? null : placeKey(places[0]);
      },
      at: (key) => byKey.get(key) ?? null,
      firstAt: (path) => edge(path, 'first'),
      lastAt: (path) => edge(path, 'last'),
    };
  }
}

// ——— The vertical edges ———

/** The slots of one node type that are vertically aligned — the regions a
 *  vertical keypress crosses. Exported because the editor's position memory
 *  keys on the same slots: one table, so a stored caret can never name a region
 *  the inventory does not build links for. */
export function verticalSlotsOf(type: NodeJson['type']): readonly SlotName[] {
  return [...new Set((VERTICAL_EDGES[type] ?? []).map(([from]) => from))];
}

/** The vertical edges a container type declares: `[from, dir, to]`. */
const VERTICAL_EDGES: Readonly<Record<string, readonly (readonly [SlotName, 'up' | 'down', SlotName])[]>> = {
  frac: [
    ['num', 'down', 'den'],
    ['den', 'up', 'num'],
  ],
  pow: [
    ['base', 'up', 'exp'],
    ['exp', 'down', 'base'],
  ],
  root: [
    ['radicand', 'up', 'index'],
    ['index', 'down', 'radicand'],
  ],
};

// ——— Caret → place ———
//
// The inverse direction of the build: which place does this caret stand on?
// A caret that already spells a place resolves to itself; every other
// resolvable caret resolves to the place that owns its spot.

/** Every place a caret may stand on, most-preferred first. A caret spells one
 *  place exactly; the ALIASES behind it are the other readings of the same spot
 *  (a structure's own flank, then the boundary its row spells there) — the
 *  inventory keeps the first that it built, so a caret can never address a
 *  place the walk has no station for while a reading of it exists. */
function resolvePlaces(env: Envelope, caret: Caret): readonly Place[] {
  const one = (place: Place | null): readonly Place[] => (place === null ? [] : [place]);
  switch (caret.kind) {
    case 'empty':
      return env.root === null ? [{ k: 'empty' }] : [];
    case 'token': {
      const node = nodeAt(env, caret.path);
      if (node === null) return [];
      if (node.type === 'sub') {
        if (caret.label !== 'base' && caret.label !== 'sub') return [];
        const len = subLabelText(node, caret.label).length;
        if (caret.index < 0 || caret.index > len) return [];
        // The base label's start IS the cell's start, so where the boundary in
        // front of the cell is another station's spot (the builder drops the
        // offset — `startRetired` is that one decision), this offset is the
        // junction's alias, exactly like a plain token cell's offset 0.
        const ref = refOfPath(caret.path);
        if (
          caret.label === 'base' &&
          caret.index === 0 &&
          ref.at === 'cell' &&
          startRetired(env, ref.path, ref.index)
        ) {
          return one(junctionPlace(env, ref.path, ref.index));
        }
        return [{ k: 'token', path: caret.path, offset: caret.index, label: caret.label }];
      }
      if (!isTokenNode(node)) return [];
      const len = tokenText(node).length;
      if (caret.index < 0 || caret.index > len) return [];
      // A unit label is atomic: an offset inside it rests on the nearer row
      // edge, never inside the label.
      if (node.type === 'unit') return one(unitEdgePlace(env, caret.path, caret.index, len));
      // A cell's own start is retired only where the boundary in front of it
      // is a one-station seam (spelled by the left cell's exit); everywhere
      // else — an illegal split's two flanks, a structure-left gap — the
      // offset is a place of its own and resolves to itself.
      const ref = refOfPath(caret.path);
      if (caret.index === 0 && ref.at === 'cell' && startRetired(env, ref.path, ref.index)) {
        return one(junctionPlace(env, ref.path, ref.index));
      }
      return [{ k: 'token', path: caret.path, offset: caret.index }];
    }
    case 'node': {
      const node = nodeAt(env, caret.path);
      if (node === null) return [];
      if (caret.side !== undefined && !isFlankable(node)) return [];
      const ref = refOfPath(caret.path);
      if (ref.at === 'cell') {
        const index = caret.side === 'right' ? ref.index + 1 : ref.index;
        const owner = junctionPlace(env, ref.path, index);
        if (caret.side === undefined) return one(owner);
        // A SIDE is the cell's own face at that boundary: the structure's own
        // drawn edge first (beside a red seam it is the face that types into
        // the structure's side; between the base and the exponent it is the
        // base-end station, R4), the boundary's owner when that edge is not a
        // station of its own (one spot, one station).
        const own = edgePlace(env, node, caret.path, caret.side);
        const faces = wideFaces(env, ref.path, index);
        const face = caret.side === 'right' ? faces.left : faces.right;
        return [...(face === null ? [] : [face]), ...(own === null ? [] : [own]), ...(owner === null ? [] : [owner])];
      }
      const own = edgePlace(env, node, caret.path, caret.side ?? 'left');
      // A document whose whole content owns no place of its own (a lone glyph, a
      // lone unit label) is ONE place — the one `build` mints. Every other
      // owner-less node (a glyph in a row, an atomic label beside a value) is no
      // place: the gaps around it are, and those are row places.
      if (own === null && caret.side === undefined && caret.path.length === 0) {
        return [{ k: 'junction', path: [], index: 0 }];
      }
      return one(own);
    }
    case 'row': {
      const row = nodeAt(env, caret.path);
      if (row === null || !isRowNode(row)) return [];
      const args = rowArgs(row);
      if (caret.index < 0 || caret.index > args.length) return [];
      return one(junctionPlace(env, caret.path, caret.index));
    }
    case 'slot': {
      const owner = nodeAt(env, caret.path);
      if (owner === null || !hasSlot(owner, caret.slot)) return [];
      // A broken slot IS the slot place (its content is an empty row standing
      // in for the content that left), so the caret resolves there too — but a
      // broken BASE of a row-cell power owns no slot station: that pixel is the
      // row boundary in front of the power, so the slot spelling reads exactly
      // as the power's own left face reads and folds onto whichever station the
      // row minted there (flank, left cell's exit, or the junction).
      if (slotValue(owner, caret.slot) !== null && !slotIsBroken(owner, caret.slot)) return [];
      if (brokenBaseIsRowPlace(owner, caret.path, caret.slot)) {
        return resolvePlaces(env, { kind: 'node', path: caret.path, side: 'left' });
      }
      return [{ k: 'slot', path: caret.path, slot: caret.slot }];
    }
  }
}

/** The place a vertical arrival inside `slot` lands on. A broken slot has no
 *  content end of its own: it IS the slot (the seam's one typing place). */
function contentEndPlace(env: Envelope, owner: NodeJson, path: Path, slot: SlotName): Place | null {
  const content = slotValue(owner, slot);
  return content === null || slotIsBroken(owner, slot) ? { k: 'slot', path, slot } : contentEndOf(env, content, [...path, slot]);
}

/** True iff the node's extent is wider than its content end, so a region's end
 *  stops at the seam BESIDE it instead of diving inside. It is `isFlankable` less
 *  the CALL, and the call is the exception for a reason of its own: a closed
 *  call's end is its closing fence, which the row spells as a cell, while a
 *  fraction's bar, an exponent column, a radical's bar and a script line are
 *  drawn by the structure alone. */
const isFencelessStructure = (node: NodeJson): boolean => isFlankable(node) && node.type !== 'fn';

/** The END of a region's content: the rest position a vertical arrival lands
 *  on — diving through wrappers, never ON a structure. */
function contentEndOf(env: Envelope, node: NodeJson, path: Path): Place | null {
  switch (node.type) {
    case 'num':
    case 'sym': {
      const len = tokenText(node).length;
      return len === 0 ? edgePlace(env, node, path, 'left') : { k: 'token', path, offset: len };
    }
    case 'sub':
      return { k: 'token', path, offset: subLabelText(node, 'sub').length, label: 'sub' };
    case 'unit':
    case 'glyph':
      return null;
    case 'frac':
    case 'pow':
    case 'root': {
      const slots = activeSlots(node);
      // A standard powered unit ends on its BASE: the exponent owns no place, so
      // a vertical arrival lands beside the unit, never inside it.
      const slot = isStandardPoweredUnit(node) ? 'base' : contentEndSlotOf(node, slots);
      return slot === undefined ? null : contentEndPlace(env, node, path, slot);
    }
    case 'assign': {
      const rhs = slotValue(node, 'rhs');
      return rhs === null ? { k: 'slot', path, slot: 'rhs' } : contentEndOf(env, rhs, [...path, 'rhs']);
    }
    case 'expr':
    case 'fn': {
      const args = rowArgs(node);
      if (args.length === 0) {
        return isBareHead(node) ? edgePlace(env, node, path, 'right') : { k: 'junction', path, index: 0 };
      }
      const last = args[args.length - 1];
      if (last === null) {
        // The boundary in front of the pending cell, ASKED of the ownership rule:
        // where the boundary is a cell's own edge or the enclosing structure's
        // box edge, that place is the row end too — one spot, one station.
        const index = args.length - 1;
        return junctionPlace(env, path, index) ?? { k: 'junction', path, index };
      }
      if (isFencelessStructure(last) || last.type === 'unit' || last.type === 'glyph') {
        // The seam BESIDE the structure is the region's end ("the first
        // possible resting position") — the boundary place, whatever spells it.
        return junctionPlace(env, path, args.length);
      }
      return contentEndOf(env, last, [...path, args.length - 1]);
    }
  }
}

/** The row edge an atomic cell's in-label caret rests on — the nearer of the
 *  seam in front of the unit and the gap behind it. */
function unitEdgePlace(env: Envelope, path: Path, offset: number, len: number): Place | null {
  const ref = refOfPath(path);
  if (ref.at !== 'cell') return null;
  return junctionPlace(env, ref.path, offset * 2 <= len ? ref.index : ref.index + 1);
}

/** The inventory of an envelope that holds no place at all: the answer for a
 *  shape the contract refuses (a node missing its cells, a slot holding a
 *  string). Total, empty, and unmistakable — a host that seeds such a tree gets
 *  "no places", never a throw out of the reader every key calls. */
const EMPTY_INVENTORY: Inventory = {
  stations: [],
  stationOf: () => null,
  keyOf: () => null,
  at: () => null,
  firstAt: () => null,
  lastAt: () => null,
};

/** Build the station inventory of one envelope. Pure and total: it never
 *  mutates the envelope and never throws; a caret that addresses no place
 *  resolves to null, and an envelope the contract would refuse (hand-built,
 *  truncated, restored from a broken store) has no places rather than an
 *  exception — the reader every key, every click and every paint pass runs is
 *  the last place that may fail. */
export function stations(env: Envelope): Inventory {
  try {
    return new Builder(env).build();
  } catch {
    return EMPTY_INVENTORY;
  }
}

/** The ONE caret that spells the place `caret` addresses, or null when it
 *  addresses none — `stations(env).stationOf(caret)?.caret`, for a reader that
 *  only needs the seat (a paint anchor, a seeding host). Note it normalises: a
 *  unit's in-label offset comes back as the row edge it rests on. */
export function seated(env: Envelope, caret: Caret): Caret | null {
  return stations(env).stationOf(caret)?.caret ?? null;
}

/**
 * The nearest place at or AROUND `path`: the region's own first station, else the
 * nearest enclosing region's. A LANDING asks this instead of inventing a caret —
 * a promoted or grabbed node can own no place itself (an atomic label), and the
 * answer is then the rest position beside it, never a caret that names nothing.
 * Null only for a document with no place at all (the empty formula).
 */
export function nearestAt(inv: Inventory, path: Path): Station | null {
  for (let len = path.length; len >= 0; len -= 1) {
    const seat = inv.firstAt(path.slice(0, len));
    if (seat !== null) return seat;
  }
  return null;
}

/**
 * A LANDING, seated: the caret as given when it names a place, else the nearest
 * place at or around its path. A key that builds a structure around content it
 * grabbed can name a place the result does not have: an atomic neighbour (a bare
 * unit label, a glyph) owns no row to stand in, so the caret the key wrote names
 * nothing. The reducer throws such a caret out; an insertion asks this first and
 * rests on the nearest real place.
 *
 * A caret that DOES resolve comes back unchanged — an alias keeps its spelling.
 * Only `seated` normalises to the station's own spelling. And only LANDINGS come
 * through here: a typed key must name the place it acts on, which is what the
 * corpus property pin asserts.
 */
export function seatOrNearest(env: Envelope, caret: Caret): Caret | null {
  const inv = stations(env);
  if (inv.stationOf(caret) !== null) return caret;
  if (caret.kind === 'empty') return null;
  const path = caret.kind === 'slot' ? [...caret.path, caret.slot] : caret.path;
  return nearestAt(inv, path)?.caret ?? null;
}

/**
 * True iff the caret names a PLACE in this envelope (the defined empty-formula
 * caret included). This is the validity question every reader asks — the
 * reducer guards every op with it, typing and deletion refuse an unresolvable
 * caret, a host's stored caret is discarded when it fails, and `caretResolves`
 * hands it to host applications — and it has ONE answer, because it is asked of
 * the one inventory that knows the places.
 *
 * It used to walk the caret's SHAPE instead (a token offset inside a text-like
 * node, a row index inside a row container, an empty-or-broken slot), which is a
 * guess about where places live. Measured over 3 312 spelled candidates in 141
 * documents, the guess was wrong in both directions: 64 spellings it accepted
 * name no place (a plain square root's phantom index, a caret inside an atomic
 * unit label), and the one station a content-less document mints was spelled in
 * a caret it refused. A caret that names no place must never be restored or
 * typed at, so the answer follows the inventory.
 */
export function caretResolvesIn(env: Envelope, caret: Caret): boolean {
  return stations(env).stationOf(caret) !== null;
}
