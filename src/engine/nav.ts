// Navigation profiles as data + type-blind relative movement (arc session 2).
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
import { UNARY_OPS } from '../ast/nodes.js';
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
import { edgeCell, isImplicitRow, pairLegalJson } from './internal.js';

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
 *  rework-4b-1's exception (OA-index-horizontal): the slot is REAL
 *  geography whenever the node carries the additive flag, even when empty
 *  (`mroot: true` marks the empty □ index — without the flag an omitted
 *  index is a complete square root with no index geography). */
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
   *  geography; an mroot's □ index IS geography (OA-index-horizontal). */
  readonly filledOnly?: readonly FilledOnly[];
  /** Left/right adjacency between slots. No edge for a slot: horizontal
   *  flow out of that slot exits the whole node into the parent's flow. */
  readonly horizontal?: readonly NavEdge[];
  /** Up/down adjacency between slots. No edge (or a row/leaf owner):
   *  vertical movement climbs to the parent's geography. */
  readonly vertical?: readonly NavEdge[];
  /** The slot crossed INTO from the node's right boundary (horizontal
   *  entry from an adjacent row position; rework 4a, N5/S-094): the
   *  fraction's horizontal interface is the NUMERATOR on both edges, and a
   *  root's right boundary rides its RADICAND (the index is a front-top
   *  script, never the right end). Absent = the last active flow slot
   *  (pow's exponent — S-094's power reading). */
  readonly enterRight?: SlotName;
}

/** A nav-profile registry: one profile per node type. */
export type NavRegistry = Readonly<Record<NodeJson['type'], NavProfile>>;

const LEAF_PROFILE: NavProfile = { children: 'leaf' };
const ROW_PROFILE: NavProfile = { children: 'args' };

/** The default registry: all node types (incl. the additive fence token). */
export const NAV_PROFILES: NavRegistry = {
  num: LEAF_PROFILE,
  sym: LEAF_PROFILE,
  sub: LEAF_PROFILE,
  op: ROW_PROFILE,
  fn: ROW_PROFILE,
  group: { children: 'slots', flow: ['child'] },
  // Stacked layout: entered at the numerator, which flows DOWN into the
  // denominator — never sideways. Horizontal overflow from either slot
  // exits the fraction into the parent's flow. The HORIZONTAL interface is
  // the numerator on BOTH edges: → from the left enters the num (S-042),
  // ← from the right enters the num's END, never the geometrically
  // adjacent denominator (S-094, N5).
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
  // index is a HORIZONTAL position too (OA-index-horizontal, 4b-1): it sits
  // at the root's LEFT boundary, so ← at the radicand's start steps back
  // into the index and → out of the index crosses into the radicand (the
  // index only where it is real geography — a filled slot or the mroot □).
  // The RIGHT boundary rides the radicand — the index is a front-top
  // script, so ← into a root lands at the radicand's end (S-094).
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
  // The unit symbol is a string channel, not a slot: only the value is
  // traversable; the unit block as a whole is exit-only.
  unit: { children: 'slots', flow: ['value'] },
  // Assign (2026-11-11, the `=` key): a chained INLINE layout like pow — lhs
  // flows right into rhs and back across the `=` glyph zone; no vertical
  // edges (both slots share the baseline, up/down climbs to the parent like a
  // row). enterRight defaults to the last flow slot (rhs). Judgment calls
  // announced in the session report: no side/flank stations on the assign
  // itself (not in isFlankable/loneRootBorder — it renders as an inline row,
  // its extent == its content's extent).
  assign: {
    children: 'slots',
    flow: ['lhs', 'rhs'],
    horizontal: [
      { from: 'lhs', dir: 'right', to: 'rhs' },
      { from: 'rhs', dir: 'left', to: 'lhs' },
    ],
  },
  // A close-fence glyph token (movable-paren model) is a plain leaf in the
  // row geography — full caret/nav treatment arrives with session 3's fence map.
  fence: LEAF_PROFILE,
  // expr/glyph (2026-12-15 rework, chunk 1 — AST-only, inert here): the expr's
  // cells are a row (numeric steps, like an args row) for now; the glyph cell
  // is a leaf. Cell-level nav lands with the engine chunks of the rework.
  expr: ROW_PROFILE,
  glyph: LEAF_PROFILE,
};

const profileFor = (registry: NavRegistry, node: NodeJson): NavProfile =>
  registry[node.type] ?? LEAF_PROFILE;

/** True iff `slot` is an ACTIVE flow/geography slot of `node` under the
 *  profile's `filledOnly` rules — filled when required, real geography for
 *  a `FilledOnlyRule` whenever the node carries its exception flag (the
 *  mroot □ index, OA-index-horizontal). Slots without a rule are always
 *  active. */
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
 *    diving through wrappers (OA-vertical-default, N6) via `contentEnd` —
 *    the rest state the owner ratified 2026-11-09: the first possible
 *    resting position, never ON a structure.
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

// ——— Visual-geometry stations (rework 4a — OA-visual-trumps) ———
//
// The rendered structure, not the AST shape, decides the geography: entries
// land at token interiors (in-token carets), the first/last cell of a row,
// or a slot — never ON a node whose spot another state already paints
// (node carets on tokens duplicate the gap to their left; the vertical
// "onto the content node" arrival duplicated the content's own end).

type Side = 'left' | 'right';

// ——— Flank stations (rework 4b-1 — OA-flank-stations) ———
//
// The positions directly against a whole container's left/right edges in
// mid-row glyph zones are restable, insertable stations (owner amendment,
// binding): crossing a separator glyph INTO a container cell rests at the
// flank instead of diving; exiting a container through a glyph zone rests
// there before the neighbor's content continues. Slot/root boundaries
// carry the same station (4a's OA-lone-root-stations at the root). Row
// starts/ends keep their existing seam stations: a structure cell at the
// row border has no glyph zone of its own, and end-of-row
// after-structures keep the seam (the M-09 D5 pin). Implicit rows render
// no glyphs: their glyph-less adjacency zones stay merged (N2 — no flank
// states there).

/** Whole containers that own flank stations: fenced group/fn, the
 *  fenceless 2D frac/pow/root, and the subscript (OA-flank-stations names
 *  every structure kind; `sub` widened in 4b-1 — a LONE sub never produces
 *  one, so the 4a lone-root behavior stands there). */
function isFlankable(node: NodeJson): boolean {
  const t = node.type;
  return t === 'group' || t === 'fn' || t === 'frac' || t === 'pow' || t === 'root' || t === 'sub';
}

/** The bare-root border station (4a's lone-root stations): right for
 *  group/fn/frac/pow/root, left for group/fn/frac/root — except the lone
 *  pow, whose before-station is retired (T-11) only while the base is a
 *  BARE TOKEN: there the border paints exactly at the base token's offset 0
 *  (the twin). A container/empty base owns a distinct pixel (left of `(`),
 *  so the border station exists there (2026-12-13 testlog cluster 2,
 *  rec-mxlwd403-2). Null otherwise. */
function loneRootBorder(node: NodeJson, dir: Side): Caret | null {
  const t = node.type;
  if (dir === 'right') {
    return t === 'group' || t === 'fn' || t === 'frac' || t === 'pow' || t === 'root'
      ? { kind: 'node', path: [], side: 'right' }
      : null;
  }
  if (t === 'pow') {
    const base = slotValue(node, 'base');
    return base === null || !isTokenNode(base) ? { kind: 'node', path: [], side: 'left' } : null;
  }
  return t === 'group' || t === 'fn' || t === 'frac' || t === 'root'
    ? { kind: 'node', path: [], side: 'left' }
    : null;
}

// ——— The implicit-pair gap (OA-seam-family, 2026-11-11) ———
//
// A glyph-less juxtaposition gap bifurcates on the existing pair predicate:
// a LEGAL pair (num|group before non-num) is ONE caret station at the gap —
// the right cell's offset 0 for a text token, the row seam for a container
// (the `50|mm` unit pattern generalized: the left cell's in-token end is the
// seam's twin, skipped on the walk — "→ from the number's end skips past the
// seam"). An ILLEGAL split (num-num S-098, sym-before-X, fn/unit-before-X)
// keeps BOTH edge stations (the gap renders visibly wide, so the two edges
// are two distinct visual spots).

/** The ONE seam station of a legal pair gap between cells `i-1` and `i` of
 *  the implicit row at `rowPath`: the right cell's offset 0 for a text token,
 *  the row seam for a container. Null when the row is not implicit, the
 *  bounds/cells do not hold, or the pair is illegal. */
function legalGapSeam(env: Envelope, rowPath: Path, i: number): Caret | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !isImplicitRow(row)) return null;
  const args = rowArgs(row);
  if (i <= 0 || i >= args.length) return null;
  const left = args[i - 1];
  const right = args[i];
  if (left === null || right === null || !pairLegalJson(left, right)) return null;
  return isTokenNode(right)
    ? { kind: 'token', path: [...rowPath, i], index: 0 }
    : { kind: 'row', path: rowPath, index: i };
}

/** The left-side entry of a legal pair gap: the left number's last INTERIOR
 *  offset (the `50|mm` pattern — the left cell's end is the seam's twin, so
 *  ← from the seam never rests on it); a group left cell keeps its ordinary
 *  right-edge entry (groups have no in-token end). */
function legalGapLeftEntry(env: Envelope, rowPath: Path, i: number, registry: NavRegistry): Caret {
  const row = nodeAt(env, rowPath);
  const args = row === null ? [] : rowArgs(row);
  const left = i > 0 ? args[i - 1] : null;
  if (left !== null && (left.type === 'num' || left.type === 'sym')) {
    return { kind: 'token', path: [...rowPath, i - 1], index: Math.max(tokenText(left).length - 1, 0) };
  }
  return enterFromSide(env, [...rowPath, i - 1], 'right', registry) ?? { kind: 'row', path: rowPath, index: i };
}

/** True iff the args row draws a separator at the boundary on `side` of
 *  cell `i` (explicit op glyphs and fn commas; implicit rows and the row
 *  borders have none). */
function hasSeparatorAt(row: NodeJson, i: number, side: Side): boolean {
  if (row.type !== 'op' && row.type !== 'fn') return false;
  if (isImplicitRow(row)) return false;
  const args = rowArgs(row);
  return side === 'left' ? i > 0 && i < args.length : i >= 0 && i < args.length - 1;
}

/** OA-pow-base-flank (testlog rec-mxls8hvk-5, 2026-12-13): a pow cell's LEFT
 *  flank with a bare-token base paints exactly at the base token's offset 0
 *  (the T-11 twin elimination) — the flank is not a station, the in-token
 *  edge stays. A container base keeps the flank: there the pow's left edge
 *  is a distinct pixel (the D5/typing seat). */
function powLeftFlankIsTwin(cell: NodeJson): boolean {
  if (cell.type !== 'pow') return false;
  const base = slotValue(cell, 'base');
  return base !== null && isTokenNode(base);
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
  if (!hasSeparatorAt(row, ref.index, side)) return null;
  if (side === 'left' && powLeftFlankIsTwin(cell)) return null;
  return { kind: 'node', path: cellPath, side };
}

/** The container-exit flank of 4b-1: a horizontal exit whose slot has no
 *  further edge leaves the container and rests at its flank when a glyph
 *  zone or slot/root boundary stands on the exit side. Row-border cells
 *  (no separator) keep the climb (the end-of-row seam, the N3 ends).
 *  At a bare root the 4a lone-root stations govern, with one 4b-1 fix for
 *  OA-visual-trumps (the T-11 twin elimination): the pow's before-station
 *  painted exactly at its in-line base's start, so it is retired — ← out
 *  of a lone power's base is the N3 no-op; `sub` stays out (leaf ends). */
function containerExitFlank(env: Envelope, owner: NodeJson, ownerPath: Path, dir: Side): Caret | null {
  if (!isFlankable(owner)) return null;

  if (ownerPath.length === 0) return loneRootBorder(owner, dir);
  // A slot boundary carries its own flank (a slot holds exactly one node —
  // its content edge IS the slot edge; the M-12 group's pre-/post-fence
  // stations, OA-fence-flank); an args cell only when its boundary glyph
  // zone exists (the mid-row flanks), else the climb continues.
  const ref = refOfPath(ownerPath);
  if (ref.at === 'slot') {
    // OA-pow-base-flank (testlog rec-mxlrx7w5-2, 2026-12-13): the pow's
    // base-slot flank is NOT a station — insertion there is contract-rejected
    // by ruling (the rec-mxlk6c42-0 base-flank squeeze noops), so the exit
    // flows on: → rides the base→exp edge into the exponent, ← climbs to the
    // parent geography.
    const parent = nodeAt(env, ref.path);
    if (parent !== null && parent.type === 'pow' && ref.slot === 'base') return null;
    return { kind: 'node', path: ownerPath, side: dir };
  }
  return cellFlank(env, ownerPath, dir);
}

/** True iff the node is a text-like in-token token (num/sym tokens, sub label runs, unit labels): its in-token end
 *  IS its visual right edge (OA-visual-trumps — no seam/station beyond it). */
function textLikeEnd(node: NodeJson): boolean {
  return node.type === 'num' || node.type === 'sym' || node.type === 'sub';
}

/** An explicit (glyph-rendering) unary op row: its lead glyph stands at the
 *  row's LEFT border, so the border/exit-side seam of the parent row is a
 *  distinct visual spot from the row's content edge (2026-12-08 cluster). */
export function isExplicitUnaryOp(node: NodeJson): boolean {
  return node.type === 'op' && !isImplicitRow(node) && UNARY_OPS.has((node as { op: string }).op);
}

/** Entering a slot whose content is a flankable container rests at the
 *  container's slot-boundary flank first when that flank is a distinct visual
 *  spot (OA-fence-flank / OA-entry-side-stations: the pre-/post-fence spots
 *  are rested at in each walk direction; the next inward press dives).
 *  `containerExitFlank` encodes the exceptions — the pow's base-slot flank is
 *  NOT a station (OA-pow-base-flank: contract-rejected insertion, and its
 *  pixel is the pow's own left edge). Null flank → the plain bench dive. */
function slotEntry(env: Envelope, slotPath: Path, side: Side, registry: NavRegistry): Caret | null {
  const content = nodeAt(env, slotPath);
  if (content !== null) {
    const flank = containerExitFlank(env, content, slotPath, side);
    if (flank !== null) return flank;
  }
  return bench(env, slotPath, side, registry);
}

/**
 * The station reached entering the node at `path` from the given side: the
 * leftmost/rightmost rest position of its content.
 * - text tokens: the in-token offset at the entering edge (num/sym; a sub
 *   enters at its base label from the left, its script label from the
 *   right; a unit's label IS its right end, while the value is its left
 *   entry)
 * - the fence close token: the station on the glyph itself (the pre-fence
 *   position — D8's char-wise chain addresses it; no other state paints
 *   there)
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
    case 'sub':
      return side === 'left'
        ? { kind: 'token', path, index: 0, label: 'base' }
        : { kind: 'token', path, index: subLabelText(node, 'sub').length, label: 'sub' };
    case 'unit': {
      const label = tokenText(node);
      if (side === 'right' && label.length > 0) return { kind: 'token', path, index: label.length };
      break; // left entry (or an empty label): the value slot flow below
    }
    case 'fence':
      return { kind: 'node', path };
    default:
      break;
  }
  switch (profile.children) {
    case 'leaf':
      return { kind: 'node', path };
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
      const args = rowArgs(node);
      if (args.length === 0) return { kind: 'row', path, index: 0 };
      const i = side === 'left' ? 0 : args.length - 1;
      if (args[i] === null) return { kind: 'row', path, index: i };
      // 2026-12-09 live-check follow-ups (rec-mxfvb413-0 family): entering a
      // NON-ROOT row from its BORDER rests at the border cell's entry-side
      // station when it is a distinct visual spot from the dive target — an
      // explicit unary op's lead-glyph seam on the left border (the border
      // seam paints at the row edge, the dive lands past the glyph), a
      // flankable structure's flank on either border (the flank paints past
      // the extent edge, the border seam ON it) — the entry-side mirror of
      // the climb's non-root border rests. The ROOT row keeps the plain dive:
      // its borders are governed by the rowEndStation collapse. Text-like
      // border cells keep the dive everywhere: their in-token edge IS the
      // border spot.
      const borderCell = args[i] as NodeJson;
      if (path.length > 0 && side === 'left' && isExplicitUnaryOp(borderCell)) return { kind: 'row', path, index: 0 };
      if (path.length > 0 && isFlankable(borderCell) && !(side === 'left' && powLeftFlankIsTwin(borderCell))) {
        return { kind: 'node', path: [...path, i], side };
      }
      // the crossing into a structure cell honors its enterRight interface
      // (S-094 — a fraction's horizontal right boundary is its numerator)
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
 *  profile's `enterRight` override on the right side (N5/S-094 — a fraction's
 *  horizontal interface is the numerator on BOTH edges, a root's right
 *  boundary its radicand); everything else benches. Exported for deletion
 *  landings that rest at a cell's right edge (B-33 (2): the bonded pair's
 *  left operand). */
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
 * position (OA-vertical-default, owner-ratified 2026-11-09: "the caret
 * stops at the first possible resting position") — diving through
 * wrappers (groups gut to the interior content end, bare rows to their
 * single end) but never INTO a fenceless 2D structure: a row whose tail
 * cell is a frac/pow/root/fence rests at the seam RIGHT AFTER it; a bare
 * such structure in a slot lands at its last flow slot's content end (the
 * visual coincidence of its whole end). Tokens end in-token.
 */
function contentEnd(env: Envelope, path: Path, registry: NavRegistry): Caret | null {
  const node = nodeAt(env, path);
  if (node === null) return null;
  switch (node.type) {
    case 'num':
    case 'sym':
    case 'unit': {
      const len = tokenText(node).length;
      return len > 0 ? tokenEdgeCaret(path, node, 'right') : bench(env, path, 'left', registry);
    }
    case 'sub':
      return { kind: 'token', path, index: subLabelText(node, 'sub').length, label: 'sub' };
    case 'group': {
      const child = slotValue(node, 'child');
      return child === null ? { kind: 'slot', path, slot: 'child' } : contentEnd(env, [...path, 'child'], registry);
    }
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
    case 'op':
    case 'fn': {
      const args = rowArgs(node);
      if (args.length === 0) return { kind: 'row', path, index: 0 };
      const last = args[args.length - 1];
      if (last === null) return { kind: 'row', path, index: args.length - 1 };
      // fenceless 2D structures (and fence tokens) stop the dive: the seam
      // right after the structure IS the region's end ("first possible
      // resting position"); groups and rows keep diving.
      const t = last.type;
      if (t === 'frac' || t === 'pow' || t === 'root' || t === 'fence') {
        return { kind: 'row', path, index: args.length };
      }
      return contentEnd(env, [...path, args.length - 1], registry);
    }
    default:
      return bench(env, path, 'right', registry);
  }
}

/**
 * The station at the root row's visual border (the collapsed end position,
 * OA-visual-trumps): a text-like last/first cell ends IN-TOKEN (its end IS
 * the row end — no second state paints elsewhere); a null pending cell and
 * every fenced/fenceless structure (whose extent exceeds its content end)
 * keep the seam state (the after-structure station D5 fires from, and the
 * pending operand's own spot). The caller's same-state clamp turns a
 * collapsed station equal to the origin into the N3 no-op.
 */
export function rowEndStation(env: Envelope, ownerPath: Path, dir: Side, registry: NavRegistry): Caret | null {
  const owner = nodeAt(env, ownerPath);
  if (owner === null || !isRowNode(owner)) return null;
  const args = rowArgs(owner);
  if (args.length === 0) return { kind: 'row', path: ownerPath, index: 0 };
  const i = dir === 'right' ? args.length - 1 : 0;
  const cell = args[i];
  if (cell === null) return { kind: 'row', path: ownerPath, index: i };
  // OA-visual-trumps twin collapse (consolidated cleanup): an op-row BORDER
  // cell is transparent at the row's edge — the row's border seam IS the
  // nested row's edge-cell station, so a text-like/unit edge cell collapses
  // onto its in-token/bench station (the `row [] #0` vs `token [0] @0` and
  // `row [0] #0` vs `row [] #0` pairs — glyph-less pairs included). A nested
  // row ending in a structure keeps the outer seam (same rule as a direct
  // structure cell below).
  if (cell.type === 'op') {
    const edge = edgeCell(env, [...ownerPath, i], dir === 'right' ? 'last' : 'first');
    if (edge.node !== null && (textLikeEnd(edge.node) || edge.node.type === 'unit')) {
      return bench(env, edge.path, dir, registry);
    }
  }
  if (textLikeEnd(cell) || cell.type === 'unit') {
    return bench(env, [...ownerPath, i], dir, registry);
  }
  // a structure/fence/fenced boundary cell keeps the seam state
  return { kind: 'row', path: ownerPath, index: dir === 'right' ? args.length : 0 };
}

/**
 * The station a programmatic insertion places its caret at: the entry into
 * the node at `path` from side — T9's ruled radicand start ("the caret sits
 * at the beginning of the radicand"); rework 4a: the bench station (in-token
 * offsets for text tokens — T7's right-slot rule (`12|3` + `/` lands at
 * `3`'s offset 0) — a sub's label edges, a unit's label side, the content
 * stations of containers).
 */
export function entryStation(
  env: Envelope,
  path: Path,
  side: Side,
  registry: NavRegistry = NAV_PROFILES,
): Caret | null {
  // Rework 4a: the entry station is the bench station — in-token offsets
  // for text tokens (T7's right-slot rule, `12|3` + `/` lands caret at `3`'s
  // offset 0), a sub's label edges (T9), a unit's label side (S-104), the
  // content stations of containers.
  return bench(env, path, side, registry);
}

// ——— The climb: a position hands its direction up to the parent's geography ———

/** Movement leaving the node at `path` (as a unit standing at one of its
 *  parent's positions) direction `dir`. Each level resolves or hands the
 *  climb one level up; exhausting the spine at a bare non-row root rests
 *  at the whole-structure border station (the additive node `side` field,
 *  4a) — the document edge returns null (the N3 no-op). */
function climb(env: Envelope, path: Path, dir: NavDir, registry: NavRegistry, origin?: Caret): Caret | null {
  if (path.length === 0) {
    // The spine exhausted AT the bare non-row root: `side` border stations
    // (owner ruling 2026-11-09 — "add the two positions"). Root rows and
    // fn roots handle their own ends in the row-overflow branch below;
    // a lone token's in-token end IS its end; vertical keys never step
    // out (N6). 4b-1 (OA-visual-trumps, the T-11 twin elimination): a
    // lone power's BEFORE-station painted exactly at its in-line base's
    // start — it is retired; base@0's ← is the N3 no-op (the side:'right'
    // after-station stands: the D5/S-094/N3 rules of 4a keep it).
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
    // visual end (OA-visual-trumps): a text-like end cell's in-token end
    // IS the row end (a press there reproduces the origin's state — the
    // reducer's same-state clamp makes it the N3 no-op), a structure
    // boundary keeps the seam (the D5 after-station, the pending cell). A
    // fenced fn root steps past its close fence to the after-station
    // instead. Horizontal entry still dives deep (dive-through unchanged).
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
      // 2026-12-08 dogfood cluster (rec-mxf2q1pe-3 / rec-mxf2tdf6-6): a
      // non-root row's OWN border is a rest station when the border cell is a
      // whole structure (its flank station — the raw border seam would paint
      // on the content end's spot, the twin) or, moving left out of an
      // explicit unary op row, that row's lead glyph stands between the
      // border seam and the content, so the seam itself is the distinct spot.
      // Text-like border cells keep the climb: their border seam IS the
      // in-token edge (a twin — resting there would paint in place).
      const border = args[step];
      if (border !== null && (dir === 'left' || dir === 'right')) {
        // OA-pow-base-flank: the pow border cell's left flank with a bare-token
        // base is the base@0 pixel-twin — skipped here too (2026-12-14 testlog
        // flag: ← from the base@0 rested a second station on the same spot).
        if (isFlankable(border) && !(dir === 'left' && powLeftFlankIsTwin(border))) {
          const borderFlank: Caret = { kind: 'node', path: [...ownerPath, step], side: dir };
          if (origin === undefined || !sameCaret(origin, borderFlank)) return borderFlank;
        } else if (dir === 'left' && isExplicitUnaryOp(border)) {
          const borderSeam: Caret = { kind: 'row', path: ownerPath, index: 0 };
          if (origin === undefined || !sameCaret(origin, borderSeam)) return borderSeam;
        }
      }
      // 4b-1 (OA-fence-flank): leaving an FN row horizontally crosses its
      // closing fence — the whole-cell flank (the post-`)` station) rests
      // there first when the fn sits mid-row; a plain op row has no flank,
      // the overflow climbs (4a).
      if (dir === 'left' || dir === 'right') {
        const flank = containerExitFlank(env, owner, ownerPath, dir);
        if (flank !== null) return flank;
      }
      return climb(env, ownerPath, dir, registry, origin);
    }
    if (args[next] === null) return { kind: 'row', path: ownerPath, index: next };
    // OA-seam-family (1): crossing a LEGAL implicit pair's gap rests at the
    // ONE seam station — moving right into the right cell, or moving left out
    // of a container right cell back to the row gap. (A token right cell's
    // own offset-0 exit is owned by the token handler; here the left entry
    // skips the left cell's end twin.)
    if (isImplicitRow(owner) && args[step] !== null && args[next] !== null) {
      // the gap's pair is (left, right) = (args[next], args[step]) moving left,
      // (args[step], args[next]) moving right
      const legal = dir === 'right'
        ? pairLegalJson(args[step] as NodeJson, args[next] as NodeJson)
        : pairLegalJson(args[next] as NodeJson, args[step] as NodeJson);
      if (dir === 'right') {
        // A container right cell: the gap's right edge (the row seam) is a rest
        // station — the legal pair's seam, the illegal pair's right edge
        // (dogfood rec-mwcmb8ok-1) — never dive straight across.
        if (!isTokenNode(args[next] as NodeJson)) return { kind: 'row', path: ownerPath, index: next };
        if (legal) {
          return legalGapSeam(env, ownerPath, next) ?? enterFromSide(env, [...ownerPath, next], 'left', registry);
        }
      } else {
        // Exiting a container right cell across the gap rests at the gap's
        // right edge (the row seam) first (rec-mwcmb8ok-1); a legal token gap
        // keeps the left entry (the left end is the seam's twin).
        if (!isTokenNode(args[step] as NodeJson)) return { kind: 'row', path: ownerPath, index: step };
        if (legal) return legalGapLeftEntry(env, ownerPath, step, registry);
      }
    }
    // 2026-12-08 dogfood cluster (rec-mxf2eltd-0): crossing out of a nested
    // row cell across a separator glyph — when the exited cell (moving left)
    // or the entered cell (moving right) is an explicit unary op row, its
    // lead glyph stands between the exit-side seam and the row content, so
    // the seam is a distinct rest spot: rest there before the neighbor's
    // flank/dive. Other cells keep the direct crossing: their seam IS the
    // adjacent cell's edge station (a twin).
    if (dir === 'left' && args[step] !== null && isExplicitUnaryOp(args[step] as NodeJson)) {
      return { kind: 'row', path: ownerPath, index: step };
    }
    if (dir === 'right' && isExplicitUnaryOp(args[next] as NodeJson)) {
      return { kind: 'row', path: ownerPath, index: next };
    }
    // 4b-1 OA-flank-stations: crossing the separator glyph INTO a whole
    // container cell rests at its flank — the station directly against the
    // structure's edge (typing inserts directly adjacent, D5 fires from
    // the right edge) — instead of diving.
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
    // 4b-1 (I-19): a unit's value slot flows right into its LABEL — the
    // granular unit's own text channel chain (S-104): the value→label walk
    // link that was missing (out of the value, into the label letters).
    if (owner.type === 'unit' && step === 'value' && dir === 'right') {
      const label = tokenText(owner);
      if (label.length > 0) return { kind: 'token', path: ownerPath, index: 0 };
    }
    // 4b-1 OA-flank-stations: a horizontal slot exit with no further edge
    // leaves the container and rests at its flank when a glyph zone / slot
    // boundary stands on the exit side (mid-row and slot containers; the
    // bare-root rules of 4a above).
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
 * The station AT the whole container's own edge on `side` (rework 4b-2, the
 * click layer's C1 target): the glyph-zone flank station mid-row
 * (OA-flank-stations / OA-fence-flank — `node` with `side`), the slot-boundary
 * station in a slot, the lone-root border station (OA-lone-root-stations), or
 * — at a row border with no glyph zone of its own — the row's border seam.
 * Null for non-flankable nodes (rows, tokens) and at the document edge of a
 * bare non-flankable root.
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
      // OA-seam-family twin (dogfood rec-mwcmu8sa-8): in an implicit pair gap
      // the row seam IS the right token cell's offset 0 — one press skips it.
      if (
        isImplicitRow(row) && caret.index > 0 && args[caret.index - 1] !== null &&
        isTokenNode(args[caret.index] as NodeJson)
      ) {
        return {
          kind: 'token',
          path: [...caret.path, caret.index],
          index: Math.min(1, tokenText(args[caret.index] as NodeJson).length),
        };
      }
      return bench(env, [...caret.path, caret.index], 'left', registry);
    }
    // The caret sits IN the empty cell at its index: moving right leaves
    // it for the next cell (or the next gap, or the row's right exit).
    const next = caret.index + 1;
    if (next >= args.length) return climb(env, caret.path, dir, registry, caret);
    if (args[next] === null) return { kind: 'row', path: caret.path, index: next };
    // OA-exit-side-stations (2026-12-08 cluster, the climb's twin): entering
    // an EXPLICIT UNARY op row rests at the seam before its lead glyph (the
    // distinct spot between the separator and the `−`) before diving into
    // the row content (2026-12-14 testlog flag seq 11).
    if (isExplicitUnaryOp(args[next] as NodeJson)) return { kind: 'row', path: caret.path, index: next };
    const flankN = cellFlank(env, [...caret.path, next], 'left');
    if (flankN !== null) return flankN;
    return bench(env, [...caret.path, next], 'left', registry);
  }
  if (caret.index <= 0) return climb(env, caret.path, dir, registry, caret);
  const prev = caret.index - 1;
  if (args[prev] === null) return { kind: 'row', path: caret.path, index: prev };
  // OA-seam-family twin (dogfood rec-mwcmzfd6-b): at an implicit row's END the
  // seam IS the last token cell's in-token end — ← steps into the token
  // ("left of the second 5"); the pair-gap check below only applies mid-row.
  if (caret.index >= args.length && isImplicitRow(row) && isTokenNode(args[prev] as NodeJson)) {
    return {
      kind: 'token',
      path: [...caret.path, prev],
      index: Math.max(tokenText(args[prev] as NodeJson).length - 1, 0),
    };
  }
  // OA-seam-family (1): ← from a legal pair's row gap lands on the left
  // number's last interior offset (the left end is the seam's twin).
  if (caret.index < args.length && isImplicitRow(row) && args[caret.index] !== null && pairLegalJson(args[prev] as NodeJson, args[caret.index] as NodeJson)) {
    return legalGapLeftEntry(env, caret.path, caret.index, registry);
  }
  // 2026-12-08 dogfood cluster (rec-mxf2gtmc-1): ← out of a PENDING cell
  // (the caret sits in the empty cell at its index) rests at the left
  // neighbor's right flank when a separator glyph stands there and the
  // neighbor is a whole container — the same 4b-1 OA-flank-stations rule the
  // climb applies. From a seam with a FILLED right cell the walk keeps the
  // direct dive (S-094: the seam is the right cell's entry twin), and tokens
  // keep the dive too (their in-token end IS the seam's spot).
  if (caret.index < args.length && args[caret.index] === null) {
    const flankL = cellFlank(env, [...caret.path, prev], 'right');
    if (flankL !== null) return flankL;
  }
  // 2026-12-09 live-check follow-ups (rec-mxfvb413-0): ← from a seam into a
  // FILLED left neighbor rests at that cell's right flank when the boundary is
  // a distinct spot — a separator glyph on its right (mid-row), or the cell
  // is a structure at the row's end (the end seam paints ON its extent edge,
  // the flank just past it). The entry-side mirror of the climb's exit-side
  // rests; the → direction keeps the S-094 dive (the seam is the RIGHT cell's
  // entry twin, so → from a seam never rests on the entered cell's flank).
  const flankR = cellFlank(env, [...caret.path, prev], 'right');
  if (flankR !== null) return flankR;
  if (caret.path.length > 0 && caret.index >= args.length && isFlankable(args[prev] as NodeJson)) {
    return { kind: 'node', path: [...caret.path, prev], side: 'right' };
  }
  return enterFromSide(env, [...caret.path, prev], 'right', registry);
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
  switch (caret.kind) {
    case 'empty':
      return null;

    case 'node': {
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      if (caret.side !== undefined) {
        // The flank/border station of a whole container (4a at lone roots,
        // 4b-1 everywhere else): a press inward re-enters at the ruled
        // interface (← into the fraction's num end, S-094; → at the
        // left-side station enters the flow head); a press outward leaves
        // it — at a bare root that is the N3 no-op, elsewhere the climb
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
      // 4b-1: the empty slot IS the region's station (N8) — its climb hands
      // the direction up THROUGH the slot (the container's own exit rules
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
        // A subscript's label strings are addressed one at a time (T9
        // vocabulary ruling): Left/Right step within the addressed label and
        // cross base↔script at their seam (the visual reading order) — out
        // of the sub entirely only past the outer ends. Vertical keys: the
        // sub is a leaf, the climb answers.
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
          // The base label's offset 0 IS the sub's left edge (4b-1): a
          // glyph zone to its left rests at the L-flank station, else the
          // climb out (OA-flank-stations).
          const baseFlank = cellFlank(env, caret.path, 'left');
          if (baseFlank !== null) return baseFlank;
          return climb(env, caret.path, 'left', registry, caret);
        }
        if (dir === 'right') {
          if (caret.index < len) return { kind: 'token', path: caret.path, index: caret.index + 1, label };
          if (label === 'base') return { kind: 'token', path: caret.path, index: 0, label: 'sub' };
          // The script label's end IS the sub's right edge (4b-1): a glyph
          // zone to its right rests at the R-flank station, else the climb.
          const scriptFlank = cellFlank(env, caret.path, 'right');
          if (scriptFlank !== null) return scriptFlank;
          // OA-sub-right-exit (rec-mwesfxub-7, 2026-11-13 — closes the N-12
          // trap): at a row border with no glyph zone (the sub is the row's
          // last cell — implicit rows render no glyphs) the exit rests at the
          // row-end seam BEHIND the sub (the D5 highlight's seat), never a
          // clamp back onto the script end (which the climb's twin collapse
          // would produce — a no-op).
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
      // Inside a num, sym, or unit-label token (rework 2a: symbols join
      // numbers — N1; rework 2b-2: unit labels — S-104; every other leaf
      // stays atomic). Left/Right step one character; at the ends they exit
      // to the adjacent structural stations (the climb the node caret would
      // do). Vertical keys behave like the token's owning structural station
      // for the move itself.
      if (!isTokenNode(node)) return null;
      const len = tokenText(node).length;
      if (!Number.isInteger(caret.index) || caret.index < 0 || caret.index > len) return null;
      // OA-unit-single-seam (ruled live 2026-11-10): the value/label boundary
      // is ONE seam (`50|mm`, the label's offset 0). Walking right out of a
      // unit's VALUE channel: from the last interior offset → the seam; from
      // the value's END (the seam's click-placed twin, e.g. right after a
      // typed digit grew the value) → straight past the seam to the label's
      // offset 1, so no press rests on the seam twice.
      if (dir === 'right') {
        const ref = refOfPath(caret.path);
        if (ref.at === 'slot' && ref.slot === 'value') {
          const owner = nodeAt(env, ref.path);
          const llen = owner !== null && owner.type === 'unit' ? tokenText(owner).length : 0;
          if (owner !== null && owner.type === 'unit' && llen > 0) {
            if (caret.index === len) return { kind: 'token', path: ref.path, index: Math.min(1, llen) };
            if (caret.index === len - 1) return { kind: 'token', path: ref.path, index: 0 };
          }
        }
      }
      // OA-seam-family (1): a token edge standing at a LEGAL implicit pair's
      // gap is the pair's seam (or its twin) — the walk has ONE stop across
      // the gap. → from the left number's last interior offset lands ON the
      // seam; → from its end (the twin) skips past the seam; ← from the right
      // cell's offset 0 lands on the left number's last interior offset.
      {
        const ref = refOfPath(caret.path);
        if (ref.at === 'cell') {
          const row = nodeAt(env, ref.path);
          if (row !== null && isImplicitRow(row)) {
            const args = rowArgs(row);
            const rightGap =
              ref.index + 1 < args.length &&
              args[ref.index] !== null &&
              args[ref.index + 1] !== null &&
              pairLegalJson(args[ref.index] as NodeJson, args[ref.index + 1] as NodeJson);
            const leftGap =
              ref.index > 0 &&
              args[ref.index - 1] !== null &&
              args[ref.index] !== null &&
              pairLegalJson(args[ref.index - 1] as NodeJson, args[ref.index] as NodeJson);
            if (dir === 'right' && rightGap) {
              if (caret.index === len) {
                const right = args[ref.index + 1] as NodeJson;
                return isTokenNode(right)
                  ? { kind: 'token', path: [...ref.path, ref.index + 1], index: Math.min(1, tokenText(right).length) }
                  : (enterFromSide(env, [...ref.path, ref.index + 1], 'left', registry) ??
                    legalGapSeam(env, ref.path, ref.index + 1)!);
              }
              if (caret.index === len - 1) return legalGapSeam(env, ref.path, ref.index + 1)!;
            }
            if (dir === 'left' && leftGap && caret.index === 0) {
              return legalGapLeftEntry(env, ref.path, ref.index, registry);
            }
          }
        }
      }
      if (dir === 'left') {
        if (caret.index > 0) return { kind: 'token', path: caret.path, index: caret.index - 1 };
        // 4b-1 (I-19): a unit label's offset 0 continues back into the
        // VALUE (the granular unit walks value→label, S-104). Amended by
        // OA-unit-single-seam (ruled live 2026-11-10): the label's offset 0
        // IS the one value/label seam — ← from it steps to the value's last
        // INTERIOR offset (the value's end stop is the seam's twin, no
        // separate rest): `|50 mm` `5|0 mm` `50|mm` `50 m|m` `50 mm|`.
        if (node.type === 'unit') {
          const value = slotValue(node, 'value');
          if (tokenText(node).length > 0 && value !== null && isTokenNode(value)) {
            const vlen = tokenText(value).length;
            return { kind: 'token', path: [...caret.path, 'value'], index: Math.max(vlen - 1, 0) };
          }
          if (value === null) return { kind: 'slot', path: caret.path, slot: 'value' };
          const into = bench(env, [...caret.path, 'value'], 'right', registry);
          if (into !== null) return into;
        }
        return climb(env, caret.path, 'left', registry, caret);
      }
      if (dir === 'right') {
        return caret.index < len
          ? { kind: 'token', path: caret.path, index: caret.index + 1 }
          : climb(env, caret.path, 'right', registry, caret);
      }
      return climb(env, caret.path, dir, registry, caret);
    }
  }
}

// ——— Home/End (K1, rework session 5): local boundary first, then iterative outward ———
//
// K1 (S-089/S-090/S-091, S-105 A): Home/End jump to the start/end of the
// CURRENT row/slot (the innermost enclosing region — inside a slot that is
// the slot's own row, never a sibling slot). Pressed again when already at
// that boundary they escalate ONE level outward per press — DIRECTLY to the
// start/end of the enclosing row (not first to the position after the
// structure) — iterating to the formula start/end, where further presses are
// defined no-ops. The region chain is derived from the caret's address; the
// boundary of a region is the same visual station the row/token/edge rules
// already produce (rowEndStation / in-token offsets / edgeStation).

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
    case 'unit':
      return tokenEdgeCaret(path, node, side);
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
 *  root's index→radicand chains are one visual row — the N4/N5 horizontal
 *  interface); stacked layouts (frac num/den) have no horizontal edge, so
 *  they never chain — Home/End never dives into a stacked sibling slot. */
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
 * Resolve one Home/End press (K1). Returns the target caret, or null when the
 *  caret is already at the outermost (formula) boundary — a defined no-op.
 *  The first region whose boundary differs from the caret wins: that is the
 *  local jump when inside a row/slot, and the one-level-per-press escalation
 *  (S-105 A: directly to the enclosing row's start/end) when already at the
 *  inner boundary. Pure: never mutates the envelope, never throws.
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
