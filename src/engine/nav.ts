// Navigation profiles as data + type-blind relative movement.
//
// Each node type declares its caret geography in a NavProfile: how children
// are addressed, the traversal flow of named slots, and the left/right and
// up/down adjacency edges between them. Movement resolution reads only that
// data (plus structural facts of the tree: filled/empty slots, args indices)
// — it never branches on a node type, so replacing one type's profile data
// changes that type's movement behavior with zero engine changes. A missing
// profile degrades to leaf behavior (exit-only), never a crash.
//
// Movement semantics (pinned by the editing-layer principles):
// - traversal through a layout follows its flow: a fraction is entered at
//   the numerator, and the numerator flows DOWN into the denominator, never
//   sideways — horizontal overflow from a stacked slot exits the node.
// - up/down edges are jumps: the caret lands ON the target slot's content
//   (or its empty-slot caret when the slot is empty). Horizontal flow is
//   continuous: crossing into a slot dives to the leftmost/rightmost
//   station inside it.
// - movement with no target (empty formula, direction into nothing) is a
//   defined no-op: the resolver returns null. Exception: a horizontal
//   overflow that runs off an args row's border with no station up the
//   climb rests at that row's border seam — the caret parks at the
//   start/end of the region it flowed out of instead of the move dying.

import type { Envelope, NodeJson } from '../ast/json.js';
import { exprAdjacencyLegal } from '../ast/nodes.js';
import {
  hasSlot,
  isRowNode,
  isTokenNode,
  nodeAt,
  refOfPath,
  rowArgs,
  sameCaret,
  slotValue,
  subLabelText,
  tokenText,
  type Caret,
  type Path,
  type Ref,
  type SlotName,
  type SubLabel,
} from './caret.js';
import { containerClosed } from './internal.js';

/** Arrow directions the move op understands. */
export type NavDir = 'left' | 'right' | 'up' | 'down';

/** An adjacency between two slots of one node type: moving `dir` from
 *  position `from` targets slot `to` (an empty `to` rests in its slot
 *  caret). Edges reference slots their type actually owns; unowned or
 *  inactive targets degrade the edge to absent (movement stays defined). */
export interface NavEdge {
  readonly from: SlotName;
  readonly dir: NavDir;
  readonly to: SlotName;
}

/** A `filledOnly` entry: a plain slot name keeps the original meaning
 *  (active only when the slot is filled); `{ slot, unlessNodeFlag }` adds
 *  the exception: the slot is REAL geography whenever the node carries the
 *  additive flag, even when empty (`mroot: true` marks the empty □ index —
 *  without the flag an omitted index is a complete square root with no
 *  index geography). */
export interface FilledOnlyRule {
  readonly slot: SlotName;
  readonly unlessNodeFlag?: string;
}

/** A `filledOnly` slot that is geography only when filled — conditionally,
 *  per `FilledOnlyRule`. */
export type FilledOnly = SlotName | FilledOnlyRule;

/** The caret geography of one node type — pure data. */
export interface NavProfile {
  /** How children are addressed and traversed:
   *  - 'leaf'  : no addressable internals; the node is one exit-only
   *              station (num, sym, sub — script strings are name channels,
   *              not slots).
   *  - 'args'  : dynamic args row (op, fn); positions are indices.
   *  - 'slots' : fixed named slots, traversed in `flow` order. */
  readonly children: 'leaf' | 'args' | 'slots';
  /** ('slots') Named slots in traversal order: entering from the left
   *  enters flow[0], from the right the last active flow slot. For stacked
   *  layouts this is the vertical/reading layout order. */
  readonly flow?: readonly SlotName[];
  /** Flow slots that are part of the geography only when filled (`FilledOnly`
   *  rules) — a square root's omitted index is a complete tree with no index
   *  geography; an mroot's □ index IS geography. */
  readonly filledOnly?: readonly FilledOnly[];
  /** Left/right adjacency between slots. No edge for a slot: horizontal
   *  flow out of that slot exits the whole node into the parent's flow. */
  readonly horizontal?: readonly NavEdge[];
  /** Up/down adjacency between slots. No edge (or a row/leaf owner):
   *  vertical movement climbs to the parent's geography. */
  readonly vertical?: readonly NavEdge[];
  /** The slot crossed INTO from the node's right boundary (horizontal
   *  entry from an adjacent row position): the fraction's horizontal
   *  interface is the NUMERATOR on both edges, and a root's right boundary
   *  rides its RADICAND (the index is a front-top script, never the right
   *  end). Absent = the last active flow slot (pow's exponent). */
  readonly enterRight?: SlotName;
}

/** A nav-profile registry: one profile per node type. */
export type NavRegistry = Readonly<Record<NodeJson['type'], NavProfile>>;

const LEAF_PROFILE: NavProfile = { children: 'leaf' };
const ROW_PROFILE: NavProfile = { children: 'args' };

/** The default registry: all v2 node types. */
export const NAV_PROFILES: NavRegistry = {
  num: LEAF_PROFILE,
  sym: LEAF_PROFILE,
  sub: LEAF_PROFILE,
  fn: ROW_PROFILE,
  // Stacked layout: entered at the numerator, which flows DOWN into the
  // denominator — never sideways. Horizontal overflow from either slot
  // exits the fraction into the parent's flow. The HORIZONTAL interface is
  // the numerator on BOTH edges: → from the left enters the num, ← from
  // the right enters the num's END, never the geometrically adjacent
  // denominator.
  frac: {
    children: 'slots',
    flow: ['num', 'den'],
    enterRight: 'num',
    vertical: [
      { from: 'num', dir: 'down', to: 'den' },
      { from: 'den', dir: 'up', to: 'num' },
    ],
  },
  // Chained layout: the exponent script is glued to the base — base flows
  // right into it and back — and is also its vertical (raised-script) edge.
  pow: {
    children: 'slots',
    flow: ['base', 'exp'],
    horizontal: [
      { from: 'base', dir: 'right', to: 'exp' },
      { from: 'exp', dir: 'left', to: 'base' },
    ],
    vertical: [
      { from: 'base', dir: 'up', to: 'exp' },
      { from: 'exp', dir: 'down', to: 'base' },
    ],
  },
  // Stacked layout: the radicand is the main content; the (raised, front)
  // index is a HORIZONTAL position too: it sits at the root's LEFT
  // boundary, so ← at the radicand's start steps back into the index and →
  // out of the index crosses into the radicand (the index only where it is
  // real geography — a filled slot or the mroot □). The RIGHT boundary
  // rides the radicand — the index is a front-top script, so ← into a root
  // lands at the radicand's end.
  root: {
    children: 'slots',
    flow: ['index', 'radicand'],
    filledOnly: [{ slot: 'index', unlessNodeFlag: 'mroot' }],
    horizontal: [
      { from: 'index', dir: 'right', to: 'radicand' },
      { from: 'radicand', dir: 'left', to: 'index' },
    ],
    enterRight: 'radicand',
    vertical: [
      { from: 'radicand', dir: 'up', to: 'index' },
      { from: 'index', dir: 'down', to: 'radicand' },
    ],
  },
  // A unit label is one text-like token (its label is its whole geography,
  // entered and left in-token exactly like a symbol name).
  unit: LEAF_PROFILE,
  // Assign (the `=` key): a chained INLINE layout like pow — lhs flows
  // right into rhs and back across the `=` glyph zone; no vertical edges
  // (both slots share the baseline, up/down climbs to the parent like a
  // row). enterRight defaults to the last flow slot (rhs). No side/flank
  // stations on the assign itself (not in isFlankable/loneRootBorder — it
  // renders as an inline row, its extent == its content's extent).
  assign: {
    children: 'slots',
    flow: ['lhs', 'rhs'],
    horizontal: [
      { from: 'lhs', dir: 'right', to: 'rhs' },
      { from: 'rhs', dir: 'left', to: 'lhs' },
    ],
  },
  // expr/glyph: the expr's cells are a row (numeric steps, like an args
  // row); the glyph cell is a leaf.
  expr: ROW_PROFILE,
  glyph: LEAF_PROFILE,
};

const profileFor = (registry: NavRegistry, node: NodeJson): NavProfile =>
  registry[node.type] ?? LEAF_PROFILE;

/** True iff `slot` is an ACTIVE flow/geography slot of `node` under the
 *  profile's `filledOnly` rules — filled when required, real geography for
 *  a `FilledOnlyRule` whenever the node carries its exception flag (the
 *  mroot □ index). Slots without a rule are always active. */
function slotActive(profile: NavProfile, node: NodeJson, slot: SlotName): boolean {
  if (!hasSlot(node, slot)) return false;
  for (const rule of profile.filledOnly ?? []) {
    if (typeof rule === 'string' ? rule === slot : rule.slot === slot) {
      if (typeof rule !== 'string' && rule.unlessNodeFlag !== undefined) {
        if ((node as unknown as Record<string, unknown>)[rule.unlessNodeFlag] === true) return true;
      }
      return slotValue(node, slot) !== null;
    }
  }
  return true;
}

/** The traversal-flow slots of `node` that are active: owned by the type and
 *  filled when required (`filledOnly`, incl. the mroot □-index exception). */
function activeFlow(profile: NavProfile, node: NodeJson): SlotName[] {
  return (profile.flow ?? []).filter((slot) => slotActive(profile, node, slot));
}

/** Arrival at a slot target of the owner at `ownerPath`:
 *  - empty slot → the slot caret (an empty slot is a movement target)
 *  - horizontal arrival dives into the slot's content (continuous flow);
 *  - vertical arrival lands at the END of the target region's content,
 *    diving through wrappers via `contentEnd` — the rest state: the first
 *    possible resting position, never ON a structure.
 */
function arriveAtSlot(
  env: Envelope,
  owner: NodeJson,
  ownerPath: Path,
  slot: SlotName,
  dir: NavDir,
  registry: NavRegistry,
): Caret | null {
  const content = slotValue(owner, slot);
  if (content === null) return { kind: 'slot', path: ownerPath, slot };
  if (dir === 'up' || dir === 'down') return contentEnd(env, [...ownerPath, slot], registry);
  return slotEntry(env, [...ownerPath, slot], dir === 'right' ? 'left' : 'right', registry);
}

/** Edge lookup inside one owner: the slot `dir` from position `from` targets,
 *  or null when no such edge exists, its target slot is unowned, or it is
 *  inactive (filledOnly and empty). Returns only the target slot name. */
function edgeTo(profile: NavProfile, owner: NodeJson, from: SlotName, dir: NavDir): SlotName | null {
  for (const edge of (dir === 'up' || dir === 'down' ? profile.vertical : profile.horizontal) ?? []) {
    if (edge.from !== from || edge.dir !== dir) continue;
    if (!slotActive(profile, owner, edge.to)) continue;
    return edge.to;
  }
  return null;
}

// ——— Visual-geometry stations ———
//
// The rendered structure, not the AST shape, decides the geography: entries
// land at token interiors (in-token carets), the first/last cell of a row,
// or a slot — never ON a node whose spot another state already paints
// (node carets on tokens duplicate the gap to their left; the vertical
// "onto the content node" arrival duplicated the content's own end).

type Side = 'left' | 'right';

// ——— Flank stations ———
//
// The positions directly against a whole container's left/right edges in
// mid-row glyph zones are restable, insertable stations (binding):
// crossing a separator glyph INTO a container cell rests at the flank
// instead of diving; exiting a container through a glyph zone rests there
// before the neighbor's content continues. Slot/root boundaries carry the
// same station (the lone-root stations at the root). Row starts/ends keep
// their existing seam stations: a structure cell at the row border has no
// glyph zone of its own, and end-of-row after-structures keep the seam.
// Implicit rows render no glyphs: their glyph-less adjacency zones stay
// merged (no flank states there).

/** Whole containers that own flank stations: the fenced fn, the
 *  fenceless 2D frac/pow/root, and the subscript (every structure kind
 *  owns one; a LONE sub never produces one, so the lone-root behavior
 *  stands there). */
function isFlankable(node: NodeJson): boolean {
  const t = node.type;
  return t === 'fn' || t === 'frac' || t === 'pow' || t === 'root' || t === 'sub';
}

/** The bare-root border station (the lone-root stations): right for
 *  group/fn/frac/pow/root, left for group/fn/frac/root — except the lone
 *  pow, whose before-station is retired only while the base is a
 *  BARE TOKEN: there the border paints exactly at the base token's offset 0
 *  (the twin). A container/empty base owns a distinct pixel (left of `(`),
 *  so the border station exists there. Null otherwise. */
function loneRootBorder(node: NodeJson, dir: Side): Caret | null {
  const t = node.type;
  if (dir === 'right') {
    return t === 'fn' || t === 'frac' || t === 'pow' || t === 'root'
      ? { kind: 'node', path: [], side: 'right' }
      : null;
  }
  if (t === 'pow') {
    const base = slotValue(node, 'base');
    return base === null || !isTokenNode(base) ? { kind: 'node', path: [], side: 'left' } : null;
  }
  return t === 'fn' || t === 'frac' || t === 'root'
    ? { kind: 'node', path: [], side: 'left' }
    : null;
}

/** True iff the row draws a separator at the boundary on `side` of cell `i`:
 *  an fn's commas (the row borders carry none), or — on a flat expr row — a
 *  glyph cell standing on that side (the glyphs ARE the separators there). */
function hasSeparatorAt(row: NodeJson, i: number, side: Side): boolean {
  const args = rowArgs(row);
  if (row.type === 'fn') {
    return side === 'left' ? i > 0 && i < args.length : i >= 0 && i < args.length - 1;
  }
  if (row.type !== 'expr') return false;
  const j = side === 'left' ? i - 1 : i + 1;
  const next = j >= 0 && j < args.length ? args[j] : null;
  return next !== null && isGlyphCell(next);
}

/** True iff the row's content starts at the row's own left edge: its first
 *  cell is a text-like token. A fence or a spreading structure pushes the
 *  first station inward, off the row's edge. */
function rowStartsFlush(row: NodeJson): boolean {
  const first = isRowNode(row) ? rowArgs(row)[0] : null;
  return first !== null && first !== undefined && claimsGap(first);
}

/** True iff the structure's LEFT edge IS its own content's start — a power
 *  whose base is a bare token or a row opening with one (a container or an
 *  EMPTY base keeps its distinct pixel, left of the fence), a sub's base
 *  label. The offset-0 station and the structure's edge are one visual spot. */
function leftEdgeIsContentStart(cell: NodeJson): boolean {
  if (cell.type === 'sub') return true;
  if (cell.type !== 'pow') return false;
  const base = slotValue(cell, 'base');
  if (base === null) return false;
  if (isTokenNode(base)) return true;
  return rowStartsFlush(base);
}

/** True iff the structure's RIGHT edge IS its own content's end — a power's
 *  exponent column, a sub's script. The content-end station is the edge
 *  there, so a flank or a gap seam painted beside it is a second state on
 *  one visual spot (the mirror of the base-flank twin). */
function rightEdgeIsContentEnd(cell: NodeJson): boolean {
  return cell.type === 'pow' || cell.type === 'sub';
}

/** True iff the structure owns no flank station on that side: its own
 *  content's edge is the structure's edge, so the flank would paint on the
 *  content-end station (OA-visual-trumps — never two rest-states for one
 *  visual spot). A fraction/root/call owns its flanks: their extent is wider
 *  than the content it faces. */
function flankIsTwin(cell: NodeJson, side: Side): boolean {
  return side === 'left' ? leftEdgeIsContentStart(cell) : rightEdgeIsContentEnd(cell);
}

/** The side station of the args cell at `cellPath`, when its boundary on
 *  `side` carries a visible separator (the mid-row glyph zone); null
 *  otherwise (the row border keeps its seam station). */
function cellFlank(env: Envelope, cellPath: Path, side: Side): Caret | null {
  const ref = refOfPath(cellPath);
  if (ref.at !== 'cell') return null;
  const row = nodeAt(env, ref.path);
  const cell = nodeAt(env, cellPath);
  if (row === null || cell === null || !isFlankable(cell)) return null;
  // A bare head owns no station of its own (T5): it is crossed like a glyph,
  // its single station being the row's gap AFTER it. A flank there would be a
  // second rest state on the head's extent edge.
  if (isBareHead(cell)) return null;
  if (!hasSeparatorAt(row, ref.index, side)) return null;
  if (flankIsTwin(cell, side)) return null;
  return { kind: 'node', path: cellPath, side };
}

/** The container-exit flank: a horizontal exit whose slot has no
 *  further edge leaves the container and rests at its flank when a glyph
 *  zone or slot/root boundary stands on the exit side. Row-border cells
 *  (no separator) keep the climb (the end-of-row seam, the no-op ends).
 *  At a bare root the lone-root stations govern, with one fix for the
 *  rendered geography (the twin elimination): the pow's before-station
 *  painted exactly at its in-line base's start, so it is retired — ← out
 *  of a lone power's base is the no-op; `sub` stays out (leaf ends). */
function containerExitFlank(env: Envelope, owner: NodeJson, ownerPath: Path, dir: Side): Caret | null {
  if (!isFlankable(owner)) return null;

  if (ownerPath.length === 0) return loneRootBorder(owner, dir);
  // A slot boundary carries its own flank (a slot holds exactly one node —
  // its content edge IS the slot edge; the group's pre-/post-fence
  // stations); an args cell only when its boundary glyph zone exists
  // (the mid-row flanks), else the climb continues.
  const ref = refOfPath(ownerPath);
  if (ref.at === 'slot') {
    // The pow's base-slot flank is NOT a station — insertion there is
    // contract-rejected (a base-flank squeeze no-ops), so the exit flows on:
    // → rides the base→exp edge into the exponent, ← climbs to the parent
    // geography.
    const parent = nodeAt(env, ref.path);
    if (parent !== null && parent.type === 'pow' && ref.slot === 'base') return null;
    return { kind: 'node', path: ownerPath, side: dir };
  }
  return cellFlank(env, ownerPath, dir);
}

/** True iff the node's own drawn right edge IS an in-token end, i.e. it claims
 *  the row gap beside it. A unit is NOT one of them: its label is ONE atomic
 *  cell with no in-token station, so the gap behind it is a station of the row,
 *  never a twin of a token offset. */
function textLikeEnd(node: NodeJson): boolean {
  return node.type === 'num' || node.type === 'sym' || node.type === 'sub';
}

/** True iff the node CLAIMS the row gap beside it — its own in-token edge IS
 *  that gap, so a station there would paint twice (the twin). */
const claimsGap = textLikeEnd;

/** True iff the node's own drawn edge IS its content's edge on that side, so
 *  the row gap beside it is the same visual spot (a station there paints
 *  twice). Left: a token's own entry, a flush structure's content start.
 *  Right: a token's in-token end — but NOT a sub: its script ends inside its
 *  own element, on the script line, so the gap beside it is a distinct spot
 *  (the operand boundary the delete/highlight rules fire from, and the state
 *  the walk must be able to rest on). */
const startsAtOwnEdge = (node: NodeJson): boolean => claimsGap(node) || leftEdgeIsContentStart(node);
const endsAtOwnEdge = (node: NodeJson): boolean => claimsGap(node) && node.type !== 'sub';

/** True iff the boundary in front of row cell `index` is a LEGAL seam the left
 *  cell's own drawn edge claims: both cells filled, no glyph between, the gate
 *  positive, and the left cell a text token (a structure's content end is a
 *  station of its own interior, never the row's seam). The right cell's ENTRY
 *  state then paints on the spot the left cell's exit already holds, so it is
 *  not a station: the seam has exactly ONE (OA-visual-trumps). */
function claimsSeamBefore(env: Envelope, rowPath: Path, index: number): boolean {
  if (index <= 0) return false;
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return false;
  const args = rowArgs(row);
  const left = args[index - 1];
  const right = args[index];
  if (left === null || left === undefined || right === null || right === undefined) return false;
  if (isGlyphCell(left) || isGlyphCell(right)) return false;
  return endsAtOwnEdge(left) && exprAdjacencyLegal(left, right);
}

/** The row boundary a caret stands on as the right cell's ENTRY, when that
 *  boundary is a legal seam: `{ path, index }` of the row (index = the right
 *  cell). The entry states are a text token's offset 0 (a sub's base label
 *  included), a nested row's index 0 before a filled first cell (a paren span's
 *  opening fence), and a container's left flank. */
function seamEntryBoundary(env: Envelope, caret: Caret): { readonly path: Path; readonly index: number } | null {
  if (caret.kind === 'token') {
    if (caret.index !== 0) return null;
    if (caret.label !== undefined && caret.label !== 'base') return null;
  } else if (caret.kind === 'row') {
    if (caret.index !== 0) return null;
    const inner = nodeAt(env, caret.path);
    if (inner === null || !isRowNode(inner)) return null;
    if (rowArgs(inner)[0] === null) return null; // a pending cell is a station of its own
  } else if (caret.kind === 'node') {
    if (caret.side !== 'left') return null;
  } else {
    return null;
  }
  const ref = refOfPath(caret.path);
  if (ref.at !== 'cell') return null;
  return claimsSeamBefore(env, ref.path, ref.index) ? { path: ref.path, index: ref.index } : null;
}

/** Entering a slot whose content is a flankable container rests at the
 *  container's slot-boundary flank first when that flank is a distinct visual
 *  spot (the pre-/post-fence spots are rested at in each walk direction; the
 *  next inward press dives). `containerExitFlank` encodes the exceptions —
 *  the pow's base-slot flank is NOT a station (contract-rejected insertion,
 *  and its pixel is the pow's own left edge). Null flank → the plain bench
 *  dive. */
function slotEntry(env: Envelope, slotPath: Path, side: Side, registry: NavRegistry): Caret | null {
  const content = nodeAt(env, slotPath);
  if (content !== null) {
    const flank = containerExitFlank(env, content, slotPath, side);
    if (flank !== null) return flank;
  }
  return bench(env, slotPath, side, registry);
}

/** True iff the node is a layout glyph cell — a flat row's operator/paren
 *  cell. A glyph is one drawn character with no interior, so it owns NO
 *  station of its own: the two seams it separates are the stations. The
 *  inventory stays layout-driven, never grammar-driven — hand-typed runs
 *  such as `5++2` walk seam to seam, one distinct spot per gap. */
const isGlyphCell = (node: NodeJson): boolean => node.type === 'glyph';

/** True iff the node is a bare function head — an unclosed call carrying an
 *  EMPTY argument row (`close:false`, no □). Its rendered extent exceeds its
 *  content (there is none), it owns NO station of its own interior: its single
 *  station is the parent row's gap after the head, so a horizontal walk crosses
 *  the cell like a glyph instead of diving into the empty args row (T5). */
export const isBareHead = (node: NodeJson): boolean =>
  node.type === 'fn' && !containerClosed(node) && rowArgs(node).length === 0;

/** The bare head's single station: the row's gap directly after the cell. A
 *  press INTO the head from either side rests here — never inside it; the gap
 *  BEFORE the head is the ordinary row gap, reached by crossing the cell. Null
 *  when the head is not a row cell (a bare head root: the lone-root borders
 *  answer). */
function bareHeadSeam(path: Path): Caret | null {
  const ref = refOfPath(path);
  if (ref.at !== 'cell') return null;
  return { kind: 'row', path: ref.path, index: ref.index + 1 };
}

/** True iff the node is a fenceless 2D structure: its rendered extent is
 *  wider than its content, so the seam in front of it is a distinct spot from
 *  the content a dive would reach (the station `OA-visual-trumps` owes). A
 *  sub joins them: its script ends inside the box's own width. */
const isFencelessStructure = (node: NodeJson): boolean =>
  node.type === 'frac' || node.type === 'pow' || node.type === 'root' || node.type === 'sub';

/**
 * The station on the FAR side of the glyph cell at `index` of `rowPath`: a
 * horizontal entry into a glyph continues past its drawn width instead of
 * resting on it (the glyph's own edge paints on the seam the caret already
 * stands on — the twin `OA-visual-trumps` forbids).
 * - entering from the left continues at the right boundary: the row's end
 *   seam when nothing follows, the seam between two adjacent glyphs, the
 *   pending cell's spot, else the next cell's entry station (its flank or
 *   in-token offset 0 — both paint just past the glyph).
 * - entering from the right mirrors it at the left boundary.
 * Null when the glyph is not a row cell (no geography to hand on to).
 */
function crossGlyph(env: Envelope, rowPath: Path, index: number, side: Side, registry: NavRegistry): Caret | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return null;
  const args = rowArgs(row);
  if (side === 'left') {
    const next = index + 1;
    if (next >= args.length) return rowEndStation(env, rowPath, 'right', registry);
    const cell = args[next];
    if (cell === null || isGlyphCell(cell)) return { kind: 'row', path: rowPath, index: next };
    // An ATOMIC cell is a DRAWN spot of its own: the gap in front of it is a
    // station, so the entry stops there instead of diving past the label.
    if (cell.type === 'unit') return { kind: 'row', path: rowPath, index: next };
    if (isFencelessStructure(cell)) {
      // A power whose base is a bare token starts flush at the pow's own left
      // edge, so its base's offset 0 IS this seam (one visual spot, one state):
      // the entry continues into the base instead of resting on the twin.
      if (leftEdgeIsContentStart(cell)) return enterFromSide(env, [...rowPath, next], 'left', registry);
      return { kind: 'row', path: rowPath, index: next };
    }
    return cellFlank(env, [...rowPath, next], 'left') ?? enterFromSide(env, [...rowPath, next], 'left', registry);
  }
  const prev = index - 1;
  if (prev < 0) return rowEndStation(env, rowPath, 'left', registry);
  const cell = args[prev];
  if (cell === null) return { kind: 'row', path: rowPath, index: prev };
  // A fenced call left of the glyph is the mirror of a fenceless structure:
  // its content end lives INSIDE the fence, so the gap before the glyph is a
  // distinct station — the call's after-call gap, not the dive target. The
  // same holds for a fenceless structure: its content end is inside it, so the
  // gap between the two is the operand boundary (the delete seat) — resting
  // there is what makes the seam reachable at all, and the next inward press
  // enters the content.
  if (isGlyphCell(cell) || cell.type === 'fn' || cell.type === 'unit' || isFencelessStructure(cell)) {
    return { kind: 'row', path: rowPath, index };
  }
  return cellFlank(env, [...rowPath, prev], 'right') ?? enterFromSide(env, [...rowPath, prev], 'right', registry);
}

/**
 * The two seats an ATOMIC cell (a unit label) leaves behind it. A unit owns no
 * in-token station: its text is never addressable, so the caret stands in front
 * of it and behind it only. `before` is the seam in front — the LEFT cell's own
 * exit when that adjacency is a legal seam (`50|mm`), the row's gap otherwise —
 * and `after` is the row gap behind it. Null when the unit is not a row cell.
 */
function atomicCellSeats(
  env: Envelope,
  rowPath: Path,
  index: number,
  registry: NavRegistry,
): { readonly before: Caret; readonly after: Caret } | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return null;
  const before = boundarySeat(env, rowPath, index, registry);
  if (before === null) return null;
  return { before, after: { kind: 'row', path: rowPath, index: index + 1 } };
}

/**
 * The station reached entering the node at `path` from the given side: the
 * leftmost/rightmost rest position of its content.
 * - text tokens: the in-token offset at the entering edge (num/sym/unit; a
 *   sub enters at its base label from the left, its script label from the
 *   right)
 * - args row: the first/last cell: filled → dived, a gap (null cell) → the
 *   row caret at its index, an empty row → the insertion point at index 0
 * - slots: the first/last active flow slot: empty → slot caret, filled →
 *   dive (entry on the entering side).
 */
function bench(env: Envelope, path: Path, side: Side, registry: NavRegistry): Caret | null {
  const node = nodeAt(env, path);
  if (node === null) return null;
  const profile = profileFor(registry, node);
  switch (node.type) {
    case 'num':
    case 'sym':
      return tokenEdgeCaret(path, node, side);
    case 'unit': {
      // A unit label is atomic: entering it means crossing it — from the left
      // the caret rests BEHIND it, from the right at the seam IN FRONT of it.
      const ref = refOfPath(path);
      if (ref.at === 'cell') {
        const seats = atomicCellSeats(env, ref.path, ref.index, registry);
        if (seats !== null) return side === 'left' ? seats.after : seats.before;
      }
      return { kind: 'node', path, side };
    }
    case 'sub':
      return side === 'left'
        ? { kind: 'token', path, index: 0, label: 'base' }
        : { kind: 'token', path, index: subLabelText(node, 'sub').length, label: 'sub' };
    default:
      break;
  }
  switch (profile.children) {
    case 'leaf': {
      // A glyph cell has no station of its own: the entry continues past its
      // drawn width (its own edge is the seam the caret entered from).
      if (isGlyphCell(node)) {
        const ref = refOfPath(path);
        const past = ref.at === 'cell' ? crossGlyph(env, ref.path, ref.index, side, registry) : null;
        if (past !== null) return past;
      }
      return { kind: 'node', path };
    }
    case 'slots': {
      const flow = side === 'left' ? activeFlow(profile, node) : [...activeFlow(profile, node)].reverse();
      const slot = flow[0];
      if (slot === undefined) return null;
      return slotValue(node, slot) === null
        ? { kind: 'slot', path, slot }
        : slotEntry(env, [...path, slot], side, registry);
    }
    case 'args': {
      if (!isRowNode(node)) return null;
      // A bare head owns no interior station: the entry rests at its seam.
      if (isBareHead(node)) {
        const seam = bareHeadSeam(path);
        if (seam !== null) return seam;
      }
      const args = rowArgs(node);
      // A bare head that no row holds (a root, a fixed slot) has no interior
      // station to enter either: its own border is the station, never index 0 of
      // the empty args row — the resolver refuses that, and a side-less node
      // caret would read as a seam INSIDE the head. The side makes it the flank
      // it is, which types as a sibling of the call.
      if (args.length === 0) {
        return isBareHead(node) ? { kind: 'node', path, side } : { kind: 'row', path, index: 0 };
      }
      const i = side === 'left' ? 0 : args.length - 1;
      if (args[i] === null) return { kind: 'row', path, index: i };
      // Entering a NON-ROOT row from its BORDER rests at the border cell's
      // entry-side station when it is a distinct visual spot from the dive
      // target — an explicit unary op's lead-glyph seam on the left border
      // (the border seam paints at the row edge, the dive lands past the
      // glyph), a flankable structure's flank on either border (the flank
      // paints past the extent edge, the border seam ON it) — the entry-side
      // mirror of the climb's non-root border rests. The ROOT row keeps the
      // plain dive: its borders are governed by the rowEndStation collapse.
      // Text-like border cells keep the dive everywhere: their in-token edge
      // IS the border spot.
      const borderCell = args[i] as NodeJson;
      // A glyph border cell owns no station: the row's own border seam is the
      // station it paints at, its far side is the row's content.
      if (isGlyphCell(borderCell)) return { kind: 'row', path, index: side === 'left' ? 0 : args.length };
      if (path.length > 0 && isFlankable(borderCell) && !flankIsTwin(borderCell, side)) {
        return { kind: 'node', path: [...path, i], side };
      }
      // the crossing into a structure cell honors its enterRight interface
      // (a fraction's horizontal right boundary is its numerator)
      return enterFromSide(env, [...path, i], side, registry);
    }
  }
}

/** The in-token edge station of a text-like token. */
const tokenEdgeCaret = (path: Path, node: NodeJson, side: Side): Caret => ({
  kind: 'token',
  path,
  index: side === 'left' ? 0 : tokenText(node).length,
});

/** Entering the node at `path` from an adjacent row position: consults the
 *  profile's `enterRight` override on the right side (a fraction's
 *  horizontal interface is the numerator on BOTH edges, a root's right
 *  boundary its radicand); everything else benches. Exported for deletion
 *  landings that rest at a cell's right edge (the bonded pair's left
 *  operand). */
export function enterFromSide(env: Envelope, path: Path, side: Side, registry: NavRegistry = NAV_PROFILES): Caret | null {
  const node = nodeAt(env, path);
  if (node === null) return null;
  const profile = profileFor(registry, node);
  if (side === 'right' && profile.children === 'slots' && profile.enterRight !== undefined) {
    const slot = edgeTargetSlot(profile, node, profile.enterRight);
    if (slot !== null) {
      return slotValue(node, slot) === null
        ? { kind: 'slot', path, slot }
        : slotEntry(env, [...path, slot], 'right', registry);
    }
  }
  return bench(env, path, side, registry);
}

/** The enterRight lookup with the filledOnly rules (an inactive override
 *  slot degrades to the flow default). */
function edgeTargetSlot(profile: NavProfile, owner: NodeJson, slot: SlotName): SlotName | null {
  return slotActive(profile, owner, slot) ? slot : null;
}

/**
 * The END of a region's content for VERTICAL arrival with no remembered
 * position ("the caret stops at the first possible resting position") —
 * diving through wrappers but never INTO a fenceless 2D structure: a row
 * whose tail cell is one (`isFencelessStructure`: frac/pow/root/sub) rests
 * at the seam RIGHT AFTER it; a
 * bare such structure in a slot lands at its last flow slot's content end
 * (the visual coincidence of its whole end). Tokens end in-token.
 */
function contentEnd(env: Envelope, path: Path, registry: NavRegistry): Caret | null {
  const node = nodeAt(env, path);
  if (node === null) return null;
  switch (node.type) {
    case 'num':
    case 'sym': {
      const len = tokenText(node).length;
      return len > 0 ? tokenEdgeCaret(path, node, 'right') : bench(env, path, 'left', registry);
    }
    case 'sub':
      return { kind: 'token', path, index: subLabelText(node, 'sub').length, label: 'sub' };
    case 'frac':
    case 'pow':
    case 'root': {
      const profile = profileFor(registry, node);
      const flow = activeFlow(profile, node);
      // the frac's den / pow's exp are the flow ends; the root's end is its
      // radicand (the index is a front-top script)
      const slot = node.type === 'root' ? 'radicand' : flow[flow.length - 1];
      const content = slot !== undefined ? slotValue(node, slot) : null;
      return content === null && slot !== undefined
        ? { kind: 'slot', path, slot }
        : slot === undefined
          ? null
          : contentEnd(env, [...path, slot], registry);
    }
    case 'fn':
    case 'expr': {
      const args = rowArgs(node);
      if (args.length === 0) {
        // A bare head holds no content: its end is its own seam — the parent
        // row's gap when a row holds it, the node itself when none does.
        const bare = isBareHead(node) ? (bareHeadSeam(path) ?? { kind: 'node', path, side: 'right' }) : null;
        return bare ?? { kind: 'row', path, index: 0 };
      }
      const last = args[args.length - 1];
      if (last === null) return { kind: 'row', path, index: args.length - 1 };
      // fenceless 2D structures stop the dive: the seam right after the
      // structure IS the region's end ("first possible resting position");
      // a trailing glyph ends the row past its own drawn width the same way.
      // An ATOMIC cell ends at its own drawn edge too: no in-token state, so
      // the row's end seam IS the end of the region.
      if (isFencelessStructure(last) || last.type === 'glyph' || last.type === 'unit') {
        return { kind: 'row', path, index: args.length };
      }
      return contentEnd(env, [...path, args.length - 1], registry);
    }
    default:
      return bench(env, path, 'right', registry);
  }
}

/**
 * The station at the root row's visual border (the collapsed end position):
 * a text-like last/first cell ends IN-TOKEN (its end IS the row end — no
 * second state paints elsewhere); a null pending cell and every
 * fenced/fenceless structure (whose extent exceeds its content end) keep the
 * seam state (the after-structure station fires from it, and the pending
 * operand's own spot). The caller's same-state clamp turns a collapsed
 * station equal to the origin into the no-op.
 */
export function rowEndStation(
  env: Envelope,
  ownerPath: Path,
  dir: Side,
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  const owner = nodeAt(env, ownerPath);
  if (owner === null || !isRowNode(owner)) return null;
  const args = rowArgs(owner);
  if (args.length === 0) return { kind: 'row', path: ownerPath, index: 0 };
  const i = dir === 'right' ? args.length - 1 : 0;
  const cell = args[i];
  if (cell === null) return { kind: 'row', path: ownerPath, index: i };
  // twin collapse: a text-like border cell's in-token edge IS the row's
  // border spot — collapse onto it. A structure keeps the seam: at the row's
  // end it is the only position after it (N4's exit, the D5 seat), and a flush
  // structure has no flank to stand in for it.
  if (textLikeEnd(cell)) {
    return bench(env, [...ownerPath, i], dir, registry);
  }
  // a unit border cell has no in-token end either: the row's border seam is
  // its only station there (its back edge IS that seam).
  // a structure boundary cell keeps the seam state
  return { kind: 'row', path: ownerPath, index: dir === 'right' ? args.length : 0 };
}

/**
 * The station a programmatic insertion places its caret at: the entry into
 * the node at `path` from side — the ruled radicand start ("the caret sits
 * at the beginning of the radicand"); the bench station (in-token offsets
 * for text tokens — the right-slot rule (`12|3` + `/` lands at `3`'s offset
 * 0) — a sub's label edges, a unit's label side, the content stations of
 * containers).
 */
export function entryStation(
  env: Envelope,
  path: Path,
  side: Side,
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  // The entry station is the bench station — in-token offsets for text
  // tokens (the right-slot rule, `12|3` + `/` lands caret at `3`'s offset
  // 0), a sub's label edges, a unit's label side, the content stations of
  // containers.
  return bench(env, path, side, registry);
}

// ——— The climb: a position hands its direction up to the parent's geography ———

/** Movement leaving the node at `path` (as a unit standing at one of its
 *  parent's positions) direction `dir`. Each level resolves or hands the
 *  climb one level up; exhausting the spine at a bare non-row root rests
 *  at the whole-structure border station (the additive node `side` field) —
 *  the document edge returns null (the no-op). */
function climb(env: Envelope, path: Path, dir: NavDir, registry: NavRegistry, origin?: Caret): Caret | null {
  if (path.length === 0) {
    // The spine exhausted AT the bare non-row root: `side` border stations
    // ("add the two positions"). Root rows and fn roots handle their own
    // ends in the row-overflow branch below; a lone token's in-token end
    // IS its end; vertical keys never step out. A lone power's
    // BEFORE-station painted exactly at its in-line base's start — it is
    // retired; base@0's ← is the no-op (the side:'right' after-station
    // stands: the after-structure rules keep it).
    if (dir !== 'left' && dir !== 'right') return null;
    const node = env.root;
    if (node === null) return null;
    return loneRootBorder(node, dir);
  }
  const ownerPath = path.slice(0, -1);
  const step = path[path.length - 1];
  const owner = nodeAt(env, ownerPath);
  if (owner === null) return null;
  const profile = profileFor(registry, owner);

  if (dir === 'up' || dir === 'down') {
    const to = typeof step === 'string' ? edgeTo(profile, owner, step, dir) : null;
    return to === null
      ? climb(env, ownerPath, dir, registry, origin)
      : arriveAtSlot(env, owner, ownerPath, to, dir, registry);
  }

  if (typeof step === 'number' && isRowNode(owner)) {
    // The exited child is cell `step` of an args row: horizontal flow
    // continues at the neighboring cell — a gap (a pending null) is a rest
    // station, a filled cell is dived at its bench — or exits the row when
    // the row runs out. At the root row the border collapses onto the
    // visual end: a text-like end cell's in-token end IS the row end (a
    // press there reproduces the origin's state — the reducer's same-state
    // clamp makes it the no-op), a structure boundary keeps the seam (the
    // after-station, the pending cell). A fenced fn root steps past its
    // close fence to the after-station instead. Horizontal entry still dives
    // deep (dive-through unchanged).
    const args = rowArgs(owner);
    const next = step + (dir === 'right' ? 1 : -1);
    if (next < 0 || next >= args.length) {
      if (ownerPath.length === 0) {
        if (owner.type === 'fn') {
          return { kind: 'node', path: [], side: dir === 'right' ? 'right' : 'left' };
        }
        const side: Side = dir === 'right' ? 'right' : 'left';
        return rowEndStation(env, ownerPath, side, registry);
      }
      // A non-root row's OWN border is a rest station when the border cell
      // is a whole structure (its flank station — the raw border seam would
      // paint on the content end's spot, the twin) or, moving left out of an
      // explicit unary op row, that row's lead glyph stands between the
      // border seam and the content, so the seam itself is the distinct
      // spot. Text-like border cells keep the climb: their border seam IS
      // the in-token edge (a twin — resting there would paint in place).
      const border = args[step];
      if (border !== null && (dir === 'left' || dir === 'right')) {
        // A glyph border cell owns no station: exiting one rests at the row's
        // own border seam, which paints past the glyph's drawn width.
        if (isGlyphCell(border)) {
          return rowEndStation(env, ownerPath, dir === 'right' ? 'right' : 'left', registry);
        }
        // A flush structure's facing flank is the content-end pixel-twin
        // (skipped in both directions).
        if (isFlankable(border) && !flankIsTwin(border, dir)) {
          const borderFlank: Caret = { kind: 'node', path: [...ownerPath, step], side: dir };
          if (origin === undefined || !sameCaret(origin, borderFlank)) return borderFlank;
        }
        // The flank skipped as a twin leaves the structure's after-station to
        // the row's own border seam — the N4 exit a following cell would
        // otherwise stand in for (without it the exit, and the typing seat it
        // carries, would be the no-op).
        if (dir === 'right' && isFlankable(border) && flankIsTwin(border, 'right')) {
          return { kind: 'row', path: ownerPath, index: args.length };
        }
      }
      // Leaving an FN row horizontally crosses its closing fence — the
      // whole-cell flank (the post-`)` station) rests there first when the
      // fn sits mid-row; a plain op row has no flank, the overflow climbs.
      if (dir === 'left' || dir === 'right') {
        const flank = containerExitFlank(env, owner, ownerPath, dir);
        if (flank !== null) return flank;
      }
      return climb(env, ownerPath, dir, registry, origin);
    }
    if (args[next] === null) return { kind: 'row', path: ownerPath, index: next };
    // Neither cell claims the gap between them (a call's close fence, a glyph,
    // a fenceless 2D structure): the gap is a station of its own — the call's
    // after-call station lives here, and stepping over it would make the
    // position unreachable for typing. A text-like neighbour's own edge IS
    // that gap, so it keeps the dive.
    const exited = args[step];
    const entered = args[next];
    // A cell whose own drawn edge IS the gap stands flush against it: that
    // edge paints exactly here, so the gap is not a second station on the
    // same spot (either side of the gap counts). A sub's script edge is NOT
    // the gap's spot, so a gap beside a sub keeps its station.
    const gapLeft = dir === 'right' ? exited : entered;
    const gapRight = dir === 'right' ? entered : exited;
    const gapTwin =
      (gapLeft !== null && endsAtOwnEdge(gapLeft)) ||
      (gapRight !== null && startsAtOwnEdge(gapRight));
    if (!gapTwin && exited !== null && entered !== null) {
      return { kind: 'row', path: ownerPath, index: dir === 'right' ? next : step };
    }
    // A glyph cell owns no station: with the gap's stations settled above, the
    // walk crosses the character to the far seam instead of resting on it.
    if (entered !== null && isGlyphCell(entered)) {
      const crossed = crossGlyph(env, ownerPath, next, dir === 'right' ? 'left' : 'right', registry);
      if (crossed !== null) return crossed;
    }
    // Crossing the separator glyph INTO a whole container cell rests at its
    // flank — the station directly against the structure's edge (typing
    // inserts directly adjacent, the right edge is where the after-station
    // fires from) — instead of diving.
    const enterSide: Side = dir === 'right' ? 'left' : 'right';
    const flank = cellFlank(env, [...ownerPath, next], enterSide);
    if (flank !== null) return flank;
    return enterFromSide(env, [...ownerPath, next], enterSide, registry);
  }

  if (typeof step === 'string') {
    const to = edgeTo(profile, owner, step, dir);
    if (to !== null) {
      const arrival = arriveAtSlot(env, owner, ownerPath, to, dir, registry);
      if (arrival !== null) return arrival;
    }
    // A horizontal slot exit with no further edge leaves the container and
    // rests at its flank when a glyph zone / slot boundary stands on the
    // exit side (mid-row and slot containers; the bare-root rules above).
    if (dir === 'left' || dir === 'right') {
      const flank = containerExitFlank(env, owner, ownerPath, dir);
      if (flank !== null) return flank;
    }
    return climb(env, ownerPath, dir, registry, origin);
  }
  return climb(env, ownerPath, dir, registry, origin);
}

// ——— The resolver ———
//
// Position dispatch by caret kind:
// - empty  → the document edge: no target in any direction.
// - node   → the station on the node: a leaf/horizontal-overflow asks the
//            parent's geography (climb); a container entered horizontally
//            dives to its leftmost/rightmost station; up/down from any node
//            climbs as a position of its parent.
// - slot   → resting in an empty slot: the owner's edges answer first, then
//            the climb.
// - row    → an args-row insertion boundary k: the neighboring cell on the
//            horizontal side (dived when filled; when the cell at k is
//            empty the caret sits IN it and moves past it); up/down climbs
//            the row as a whole.

/** The station directly OUTSIDE the node at `path` on side `dir` — the climb
 *  the node's own station hands the direction to (the click-to-exit target:
 *  e.g. just right of a group's closing paren = the station after the group).
 *  Null at the document edge. */
export function exitStation(
  env: Envelope,
  path: Path,
  dir: NavDir,
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  return climb(env, path, dir, registry);
}

/**
 * The station AT the whole container's own edge on `side` (the click layer's
 * target): the glyph-zone flank station mid-row (`node` with `side`), the
 * slot-boundary station in a slot, the lone-root border station, or — at a
 * row border with no glyph zone of its own — the row's border seam. Null for
 * non-flankable nodes (rows, tokens) and at the document edge of a bare
 * non-flankable root.
 */
export function edgeStation(env: Envelope, path: Path, side: 'left' | 'right'): Caret | null {
  const node = nodeAt(env, path);
  if (node === null || !isFlankable(node)) return null;
  const flank = containerExitFlank(env, node, path, side);
  if (flank !== null) return flank;
  // a row-border cell of a flankable container: no glyph zone — the row's
  // border seam is the edge station
  const ref = refOfPath(path);
  if (ref.at === 'cell') {
    return { kind: 'row', path: ref.path, index: side === 'left' ? ref.index : ref.index + 1 };
  }
  return null;
}

/** One horizontal step of an args-row caret: the neighboring cell on the
 *  side (dived when filled, a pending null rests as its seam) or the climb
 *  when the row runs out. */
function rowStep(
  env: Envelope,
  caret: Extract<Caret, { kind: 'row' }>,
  dir: 'left' | 'right',
  registry: NavRegistry,
): Caret | null {
  const row = nodeAt(env, caret.path);
  if (row === null || !isRowNode(row)) return null;
  const args = rowArgs(row);
  if (dir === 'right') {
    if (caret.index >= args.length) return climb(env, caret.path, dir, registry, caret);
    if (args[caret.index] !== null) {
      const cell = args[caret.index] as NodeJson;
      if (isGlyphCell(cell)) {
        const crossed = crossGlyph(env, caret.path, caret.index, 'left', registry);
        if (crossed !== null) return crossed;
      }
      return bench(env, [...caret.path, caret.index], 'left', registry);
    }
    // The caret sits IN the empty cell at its index: moving right leaves
    // it for the next cell (or the next gap, or the row's right exit).
    const next = caret.index + 1;
    if (next >= args.length) return climb(env, caret.path, dir, registry, caret);
    if (args[next] === null) return { kind: 'row', path: caret.path, index: next };
    const flankN = cellFlank(env, [...caret.path, next], 'left');
    if (flankN !== null) return flankN;
    return bench(env, [...caret.path, next], 'left', registry);
  }
  if (caret.index <= 0) return climb(env, caret.path, dir, registry, caret);
  const prev = caret.index - 1;
  if (args[prev] === null) return { kind: 'row', path: caret.path, index: prev };
  // ← out of a PENDING cell (the caret sits in the empty cell at its index)
  // rests at the left neighbor's right flank when a separator glyph stands
  // there and the neighbor is a whole container — the same flank-station
  // rule the climb applies. From a seam with a FILLED right cell the walk
  // keeps the direct dive (the seam is the right cell's entry twin), and
  // tokens keep the dive too (their in-token end IS the seam's spot).
  // ← from a seam into a FILLED left neighbor rests at that cell's right
  // flank when the boundary is a distinct spot — a separator glyph on its
  // right (mid-row), or the cell is a structure at the row's end (the end
  // seam paints ON its extent edge, the flank just past it). The entry-side
  // mirror of the climb's exit-side rests; the → direction keeps the dive
  // (the seam is the RIGHT cell's entry twin, so → from a seam never rests
  // on the entered cell's flank).
  // ← out of a bare head's seam crosses the cell to the gap before it (the
  // entry from the right rests ON that seam, so it cannot be the target); the
  // head's flank would paint on that same pixel, so it is not a station here —
  // the bare-head crossing is checked BEFORE the flank, which in an args row
  // would otherwise claim that pixel.
  if (isBareHead(args[prev] as NodeJson)) return { kind: 'row', path: caret.path, index: prev };
  // A glyph left of the seam owns no station either: cross it to the far seam.
  if (isGlyphCell(args[prev] as NodeJson)) {
    const crossed = crossGlyph(env, caret.path, prev, 'right', registry);
    if (crossed !== null) return crossed;
  }
  const flankR = cellFlank(env, [...caret.path, prev], 'right');
  if (flankR !== null) return flankR;
  if (
    caret.path.length > 0 && caret.index >= args.length && isFlankable(args[prev] as NodeJson) &&
    !flankIsTwin(args[prev] as NodeJson, 'right')
  ) {
    return { kind: 'node', path: [...caret.path, prev], side: 'right' };
  }
  return enterFromSide(env, [...caret.path, prev], 'right', registry);
}

/**
 * Resolve one relative movement against an envelope. Returns the target
 * caret, or null when the movement has no target (a defined no-op). Pure:
 * never mutates the envelope, never throws.
 */
function stepOnce(
  env: Envelope,
  caret: Caret,
  dir: NavDir,
  registry: NavRegistry,
): Caret | null {
  switch (caret.kind) {
    case 'empty':
      return null;

    case 'node': {
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      if (caret.side !== undefined) {
        // The flank/border station of a whole container: a press inward
        // re-enters at the ruled interface (← into the fraction's num end; →
        // at the left-side station enters the flow head); a press outward
        // leaves it — at a bare root that is the no-op, elsewhere the climb
        // continues to the neighbor cell. Vertical keys climb the
        // container's cell position (the parent's geography), never the
        // flank's horizontal rules.
        if (dir === 'up' || dir === 'down') return climb(env, caret.path, dir, registry, caret);
        if (caret.side === 'right') {
          if (dir === 'left') return enterFromSide(env, caret.path, 'right', registry);
          return caret.path.length === 0 ? null : climb(env, caret.path, 'right', registry, caret);
        }
        if (dir === 'right') return bench(env, caret.path, 'left', registry);
        return caret.path.length === 0 ? null : climb(env, caret.path, 'left', registry, caret);
      }
      if ((dir === 'left' || dir === 'right') && isGlyphCell(node)) {
        const ref = refOfPath(caret.path);
        if (ref.at === 'cell') {
          return rowStep(env, { kind: 'row', path: ref.path, index: ref.index }, dir, registry);
        }
      }
      const profile = profileFor(registry, node);
      if (dir === 'left' || dir === 'right') {
        if (profile.children === 'leaf') return climb(env, caret.path, dir, registry, caret);
        return dir === 'right'
          ? bench(env, caret.path, 'left', registry)
          : enterFromSide(env, caret.path, 'right', registry);
      }
      return climb(env, caret.path, dir, registry, caret);
    }

    case 'slot': {
      const owner = nodeAt(env, caret.path);
      if (owner === null) return null;
      const profile = profileFor(registry, owner);
      const to = edgeTo(profile, owner, caret.slot, dir);
      if (to !== null) {
        const arrival = arriveAtSlot(env, owner, caret.path, to, dir, registry);
        if (arrival !== null) return arrival;
      }
      // the empty slot IS the region's station: its climb hands the
      // direction up THROUGH the slot (the container's own exit rules
      // apply: exiting a structure horizontally rests at its flank before
      // the neighbor cell rides on).
      return climb(env, [...caret.path, caret.slot], dir, registry, caret);
    }

    case 'row': {
      const row = nodeAt(env, caret.path);
      if (row === null || !isRowNode(row)) return null;
      if (dir === 'up' || dir === 'down') return climb(env, caret.path, dir, registry, caret);
      return rowStep(env, caret, dir, registry);
    }

    case 'token': {
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      if (node.type === 'sub') {
        // A subscript's label strings are addressed one at a time:
        // Left/Right step within the addressed label and cross base↔script
        // at their seam (the visual reading order) — out of the sub entirely
        // only past the outer ends. Vertical keys: the sub is a leaf, the
        // climb answers.
        const label = caret.label;
        if (label !== 'base' && label !== 'sub') return null;
        const text = subLabelText(node, label);
        const len = text.length;
        if (!Number.isInteger(caret.index) || caret.index < 0 || caret.index > len) return null;
        if (dir === 'left') {
          if (caret.index > 0) return { kind: 'token', path: caret.path, index: caret.index - 1, label };
          if (label === 'sub') {
            return { kind: 'token', path: caret.path, index: subLabelText(node, 'base').length, label: 'base' };
          }
          // The base label's offset 0 IS the sub's left edge: a glyph zone
          // to its left rests at the L-flank station, else the climb out.
          const baseFlank = cellFlank(env, caret.path, 'left');
          if (baseFlank !== null) return baseFlank;
          return climb(env, caret.path, 'left', registry, caret);
        }
        if (dir === 'right') {
          if (caret.index < len) return { kind: 'token', path: caret.path, index: caret.index + 1, label };
          if (label === 'base') return { kind: 'token', path: caret.path, index: 0, label: 'sub' };
          // The script label's end IS the sub's right edge: a glyph zone to
          // its right rests at the R-flank station, else the climb.
          const scriptFlank = cellFlank(env, caret.path, 'right');
          if (scriptFlank !== null) return scriptFlank;
          // At a row border with no glyph zone (the sub is the row's last
          // cell — implicit rows render no glyphs) the exit rests at the
          // row-end seam BEHIND the sub (the after-structure highlight's
          // seat), never a clamp back onto the script end (which the climb's
          // twin collapse would produce — a no-op).
          const subRef = refOfPath(caret.path);
          if (subRef.at === 'cell') {
            const subRow = nodeAt(env, subRef.path);
            if (subRow !== null && isRowNode(subRow) && subRef.index === rowArgs(subRow).length - 1) {
              return { kind: 'row', path: subRef.path, index: subRef.index + 1 };
            }
          }
          return climb(env, caret.path, 'right', registry, caret);
        }
        return climb(env, caret.path, dir, registry, caret);
      }
      // Inside a num, sym or unit-label token (symbols join numbers, unit
      // labels too; every other leaf stays atomic). Left/Right step one
      // character; at the ends they exit to the adjacent structural stations
      // (the climb the node caret would do). Vertical keys behave like the
      // token's owning structural station for the move itself.
      if (!isTokenNode(node)) return null;
      // A unit label is ATOMIC: no in-token station, so a state seeded inside
      // one crosses to the row edge on that side instead of walking letters.
      if (node.type === 'unit') {
        const ref = refOfPath(caret.path);
        const seats = ref.at === 'cell' ? atomicCellSeats(env, ref.path, ref.index, registry) : null;
        if (seats === null) return climb(env, caret.path, dir, registry, caret);
        if (dir === 'left') return seats.before;
        if (dir === 'right') return seats.after;
        return climb(env, caret.path, dir, registry, caret);
      }
      const len = tokenText(node).length;
      if (!Number.isInteger(caret.index) || caret.index < 0 || caret.index > len) return null;
      if (dir === 'right') {
        return caret.index < len
          ? { kind: 'token', path: caret.path, index: caret.index + 1 }
          : climb(env, caret.path, 'right', registry, caret);
      }
      if (dir === 'left') {
        return caret.index > 0
          ? { kind: 'token', path: caret.path, index: caret.index - 1 }
          : climb(env, caret.path, 'left', registry, caret);
      }
      return climb(env, caret.path, dir, registry, caret);
    }
  }
}

/** The station that owns the spot in front of row cell `index`: the LEFT
 *  cell's own exit when a LEGAL seam claims the boundary, else the row's own
 *  gap. One spot, one station. */
function boundarySeat(env: Envelope, rowPath: Path, index: number, registry: NavRegistry): Caret | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return null;
  const args = rowArgs(row);
  const left = index > 0 ? args[index - 1] : null;
  const right = index < args.length ? args[index] : null;
  if (
    left !== null && left !== undefined && right !== null && right !== undefined &&
    !isGlyphCell(left) && !isGlyphCell(right) &&
    endsAtOwnEdge(left) && exprAdjacencyLegal(left, right)
  ) {
    return enterFromSide(env, [...rowPath, index - 1], 'right', registry);
  }
  return { kind: 'row', path: rowPath, index };
}

/** The row boundary whose cell's CONTENT START the caret IS, when that cell's
 *  left edge IS its content start (a flush structure: a power's base, a sub's
 *  base label). One spot, one station: the content-start state is retired and
 *  the boundary owns it, so typing and deleting there act on the row. A
 *  structure inside a SLOT has no row boundary in front of it and keeps its
 *  content start. */
function flushLeftBoundary(env: Envelope, caret: Caret): { readonly path: Path; readonly index: number } | null {
  if (caret.kind === 'token') {
    if (caret.index !== 0) return null;
    if (caret.label === 'base') {
      // A sub's base label IS its left edge (the label is the cell, there is
      // no slot step to it).
      const ref = refOfPath(caret.path);
      if (ref.at !== 'cell') return null;
      const sub = nodeAt(env, caret.path);
      if (sub === null || sub.type !== 'sub') return null;
      return { path: ref.path, index: ref.index };
    }
    if (caret.label !== undefined) return null;
  } else if (caret.kind === 'row') {
    if (caret.index !== 0) return null;
  } else {
    return null;
  }
  // A power's base is its only leading slot: the exponent (and any other
  // slot) is a distinct spot, never the left edge.
  const slotRef = refOfPath(caret.path);
  if (slotRef.at !== 'slot' || slotRef.slot !== 'base') return null;
  const cellRef = refOfPath(slotRef.path);
  if (cellRef.at !== 'cell') return null;
  const cell = nodeAt(env, slotRef.path);
  if (cell === null || !leftEdgeIsContentStart(cell)) return null;
  return { path: cellRef.path, index: cellRef.index };
}

/** The row edge an ATOMIC cell's in-label caret rests on — the nearer of the
 *  seam in front of a unit and the gap behind it; null for every other caret.
 *  A unit's text is never addressable, so a token offset inside one (a click on
 *  the label, a seeded state) is not a station of its own. */
export function atomicCellSeatOf(
  env: Envelope,
  caret: Caret,
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  if (caret.kind !== 'token' || caret.label !== undefined) return null;
  const node = nodeAt(env, caret.path);
  if (node === null || node.type !== 'unit') return null;
  const ref = refOfPath(caret.path);
  if (ref.at !== 'cell') return null;
  const seats = atomicCellSeats(env, ref.path, ref.index, registry);
  if (seats === null) return null;
  return caret.index * 2 <= tokenText(node).length ? seats.before : seats.after;
}

/** The station a caret must rest on, for every reader that resolves one: an
 *  in-label caret on an atomic cell (a unit) rests at its nearer row edge, and
 *  a retired flush-structure content start maps to the row boundary that owns
 *  its spot (one spot, one station); every other state is itself. The walk,
 *  the click resolver and the typing surface all pass through here or through
 *  the same retirement, so no reader can seat a state the others skip. */
export function seatOf(env: Envelope, caret: Caret, registry: NavRegistry = NAV_PROFILES): Caret {
  const unit = atomicCellSeatOf(env, caret, registry);
  if (unit !== null) return unit;
  const flush = flushLeftBoundary(env, caret);
  if (flush === null) return caret;
  return boundarySeat(env, flush.path, flush.index, registry) ?? caret;
}

/** The row boundary a retired content-start caret belongs to, when that row is
 *  an EXPR row (the flat typing surface) — null otherwise, so a caret inside
 *  a call's args row keeps its own reading. */
export function flushLeftSeatOf(
  env: Envelope,
  caret: Caret,
  registry: NavRegistry = NAV_PROFILES,
): { readonly path: Path; readonly index: number } | null {
  void registry;
  const boundary = flushLeftBoundary(env, caret);
  if (boundary === null) return null;
  const row = nodeAt(env, boundary.path);
  return row !== null && row.type === 'expr' ? boundary : null;
}

/** A cell's ENTRY state owns no station when its spot belongs to a station
 *  that already exists: a legal seam's right cell (the seam's one station is
 *  the left cell's exit) and a flush structure's content start (the row
 *  boundary in front of it). Every move that would rest on the entry is
 *  redirected — arriving from the row side onto the owning station, leaving
 *  that station past the entry into the cell's content. */
function skipSeamEntry(
  env: Envelope,
  from: Caret,
  to: Caret,
  dir: 'left' | 'right',
  registry: NavRegistry,
): Caret | null {
  const flush = flushLeftBoundary(env, to);
  if (flush !== null) {
    const flushSeat = boundarySeat(env, flush.path, flush.index, registry);
    if (flushSeat !== null && !sameCaret(flushSeat, to)) {
      if (dir === 'right' && sameCaret(from, flushSeat)) return stepOnce(env, to, 'right', registry) ?? to;
      return flushSeat;
    }
  }
  const entry = seamEntryBoundary(env, to);
  if (entry === null) return to;
  const seat = enterFromSide(env, [...entry.path, entry.index - 1], 'right', registry);
  if (seat === null || sameCaret(seat, to)) return to;
  if (dir === 'right' && sameCaret(from, seat)) return stepOnce(env, to, 'right', registry) ?? to;
  return seat;
}

/**
 * Resolve one relative movement against an envelope. Returns the target
 * caret, or null when the movement has no target (a defined no-op). Pure:
 * never mutates the envelope, never throws.
 */
export function resolveMove(
  env: Envelope,
  caret: Caret,
  dir: NavDir,
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  const next = stepOnce(env, caret, dir, registry);
  if (next === null || (dir !== 'left' && dir !== 'right')) return next;
  return skipSeamEntry(env, caret, next, dir, registry);
}

/** The row boundary a caret IS the single station of, when that boundary is a
 *  legal seam — `{ path, index }` of the row, else null. Exported for the
 *  typing surface: such a caret types as the row gap it paints on, so the
 *  natural host cell flank decides (a digit the number, a letter the symbol,
 *  anything else a fresh cell), never the inside of the cell it sits in. */
export function legalSeamSeatOf(
  env: Envelope,
  caret: Caret,
  registry: NavRegistry = NAV_PROFILES,
): { readonly path: Path; readonly index: number } | null {
  const path = caret.kind === 'empty' ? [] : caret.path;
  for (let len = path.length; len > 0; len -= 1) {
    const prefix = path.slice(0, len);
    const ref = refOfPath(prefix);
    if (ref.at !== 'cell') continue;
    if (!claimsSeamBefore(env, ref.path, ref.index + 1)) continue;
    const seat = enterFromSide(env, prefix, 'right', registry);
    if (seat !== null && sameCaret(seat, caret)) return { path: ref.path, index: ref.index + 1 };
  }
  return null;
}

// ——— Home/End: local boundary first, then iterative outward ———
//
// Home/End jump to the start/end of the CURRENT row/slot (the innermost
// enclosing region — inside a slot that is the slot's own row, never a
// sibling slot). Pressed again when already at that boundary they escalate
// ONE level outward per press — DIRECTLY to the start/end of the enclosing
// row (not first to the position after the structure) — iterating to the
// formula start/end, where further presses are defined no-ops. The region
// chain is derived from the caret's address; the boundary of a region is the
// same visual station the row/token/edge rules already produce
// (rowEndStation / in-token offsets / edgeStation).

/** A region of the caret geography for Home/End: a row, a slot, a token, or
 *  a bare node — innermost first, ending at the formula root. */
type BoundaryRegion =
  | { readonly kind: 'row'; readonly path: Path }
  | { readonly kind: 'slot'; readonly path: Path; readonly slot: SlotName }
  | { readonly kind: 'token'; readonly path: Path; readonly label?: SubLabel }
  | { readonly kind: 'node'; readonly path: Path };

/** The boundary station of the node at `path` seen as one unit: a row's own
 *  visual border (rowEndStation; a lone FN root's border is the station past
 *  its close fence, mirroring the climb's fn-root rule), a token's in-token
 *  edge, a whole container's edge station (edgeStation, falling back to the
 *  bench), the node caret for other leaves. */
function nodeRegionBoundary(env: Envelope, path: Path, side: Side, registry: NavRegistry): Caret | null {
  const node = nodeAt(env, path);
  if (node === null) return null;
  if (isRowNode(node)) {
    if (path.length === 0 && node.type === 'fn') {
      return { kind: 'node', path: [], side };
    }
    return rowEndStation(env, path, side, registry);
  }
  switch (node.type) {
    case 'num':
    case 'sym':
      return tokenEdgeCaret(path, node, side);
    case 'unit': {
      // atomic: the boundary of a unit cell is the row gap on that side
      const ref = refOfPath(path);
      return ref.at === 'cell'
        ? { kind: 'row', path: ref.path, index: side === 'left' ? ref.index : ref.index + 1 }
        : { kind: 'node', path };
    }
    case 'sub':
      return side === 'left'
        ? { kind: 'token', path, index: 0, label: 'base' }
        : { kind: 'token', path, index: subLabelText(node, 'sub').length, label: 'sub' };
    default:
      if (isFlankable(node)) return edgeStation(env, path, side) ?? bench(env, path, side, registry);
      return { kind: 'node', path };
  }
}

/** The start/end station of one region (its content's boundary for a slot). */
function regionBoundary(env: Envelope, region: BoundaryRegion, side: 'start' | 'end', registry: NavRegistry): Caret | null {
  const s: Side = side === 'start' ? 'left' : 'right';
  switch (region.kind) {
    case 'row':
      return rowEndStation(env, region.path, s, registry);
    case 'slot': {
      const owner = nodeAt(env, region.path);
      if (owner === null) return null;
      const content = slotValue(owner, region.slot);
      if (content === null) return { kind: 'slot', path: region.path, slot: region.slot };
      return nodeRegionBoundary(env, [...region.path, region.slot], s, registry);
    }
    case 'token': {
      const node = nodeAt(env, region.path);
      if (node === null) return null;
      const len = region.label !== undefined ? subLabelText(node, region.label).length : tokenText(node).length;
      const index = side === 'start' ? 0 : len;
      return region.label !== undefined
        ? { kind: 'token', path: region.path, index, label: region.label }
        : { kind: 'token', path: region.path, index };
    }
    case 'node':
      // a bare node region (a leaf, or the formula root itself): the node's
      // own unit boundary — row border for rows, in-token edge for tokens,
      // edge station for containers, the node caret for other leaves
      return nodeRegionBoundary(env, region.path, s, registry);
  }
}

/** The region chain of a caret, innermost first, ending at the formula root
 *  (a `node` region at path [] — whose boundary is the root's own row border /
 *  in-token edge / lone-container side station). A slot region chains into
 *  the owner's HORIZONTALLY-linked sibling slots (the pow's base→exp and the
 *  root's index→radicand chains are one visual row); stacked layouts (frac
 *  num/den) have no horizontal edge, so they never chain — Home/End never
 *  dives into a stacked sibling slot. */
function boundaryRegions(env: Envelope, caret: Caret, side: 'start' | 'end', registry: NavRegistry): BoundaryRegion[] {
  const out: BoundaryRegion[] = [];
  const dir: NavDir = side === 'start' ? 'left' : 'right';
  const pushSlot = (ownerPath: Path, slot: SlotName): void => {
    out.push({ kind: 'slot', path: ownerPath, slot });
    const owner = nodeAt(env, ownerPath);
    if (owner !== null) {
      const edge = edgeTo(profileFor(registry, owner), owner, slot, dir);
      if (edge !== null) {
        pushSlot(ownerPath, edge); // the horizontal chain continues in the owner
        return;
      }
    }
    pushRef(refOfPath(ownerPath));
  };
  const pushRef = (ref: Ref): void => {
    if (ref.at === 'root') out.push({ kind: 'node', path: [] });
    else if (ref.at === 'cell') {
      out.push({ kind: 'row', path: ref.path });
      pushRef(refOfPath(ref.path));
    } else {
      pushSlot(ref.path, ref.slot);
    }
  };
  switch (caret.kind) {
    case 'empty':
      break; // empty formula: the caller no-ops
    case 'row':
      out.push({ kind: 'row', path: caret.path });
      pushRef(refOfPath(caret.path));
      break;
    case 'slot':
      pushSlot(caret.path, caret.slot);
      break;
    case 'token':
      out.push({ kind: 'token', path: caret.path, label: caret.label });
      pushRef(refOfPath(caret.path));
      break;
    case 'node': {
      const node = nodeAt(env, caret.path);
      if (node !== null && caret.side === undefined) {
        // a plain node caret: the node's own region (row or leaf)
        if (isRowNode(node)) out.push({ kind: 'row', path: caret.path });
        else out.push({ kind: 'node', path: caret.path });
      }
      // a flank/border station (side set) belongs to the parent's geography
      pushRef(refOfPath(caret.path));
      break;
    }
  }
  return out;
}

/**
 * Resolve one Home/End press. Returns the target caret, or null when the
 *  caret is already at the outermost (formula) boundary — a defined no-op.
 *  The first region whose boundary differs from the caret wins: that is the
 *  local jump when inside a row/slot, and the one-level-per-press escalation
 *  (directly to the enclosing row's start/end) when already at the inner
 *  boundary. Pure: never mutates the envelope, never throws.
 */
export function resolveBoundary(
  env: Envelope,
  caret: Caret,
  side: 'start' | 'end',
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  if (caret.kind === 'empty') return null;
  for (const region of boundaryRegions(env, caret, side, registry)) {
    const b = regionBoundary(env, region, side, registry);
    if (b !== null && !sameCaret(b, caret)) return b;
  }
  return null;
}
