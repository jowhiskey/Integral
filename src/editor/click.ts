// Click → structural caret placement — browser-only glue + a pure resolver.
//
// A click resolves in two stages:
//  1. hitFromMouseEvent maps the DOM event to a ClickHit using the UID maps of the
//     rendered tree: the raw target is checked against the element maps first
//     (□ placeholders, separator glyphs, a node's own uid element, container-
//     rendered fence glyphs, fn name heads, sub label elements), then the
//     closest uid-carrying ancestor (id-less wrappers: mspace, wrapSlot mrows);
//     geometric offset = fraction of the hit element's width.
//  2. caretFromHit (PURE — no DOM) maps the hit to the nearest legal structural
//     caret of the SAME state inventory arrows/typing address (no separate
//     clicked-station notion), per the click rules:
//       - placeholder (□)           → its recorded caret (the slot/row caret
//                                       before the □ — every □ producer)
//       - separator glyph           → the ONE shared gap station it sits on (row
//                                       seam; operator glyphs have no own station)
//       - num/sym token, unit label → the in-token character edge nearest the
//                                       click x (character-wise, row cells AND
//                                       slot content alike — never the
//                                       slot/root-num node caret)
//       - sub label elements        → character-wise within the label
//       - fence token leaf          → the shared gaps flanking the glyph
//       - fraction bar (mfrac)      → 50/50 across the bar's width: left half →
//                                       the gap before the whole fraction, right
//                                       half → the gap after; never enters num/den
//       - fn name head              → right after the open paren (the first
//                                       argument start)
//       - fence glyphs (parens)     → their nearest legal station: the flank
//                                       stations exist on both sides — open paren
//                                       left half → the left-of-`(` station, right
//                                       half → the content start; close paren
//                                       mirrored
//       - other containers/sub      → the outer-edge zones resolve to the
//                                       structure's OWN edge station (the
//                                       inventory's `{node, path, side}`: the
//                                       mid-row flank, the slot-boundary station,
//                                       the document border, the row-border
//                                       seam); the middle dives into the nearest
//                                       flow end by click side
//       - background (no hit)       → empty formula → the empty caret; an op/row
//                                       root's edge zones park at its border
//                                       seams; otherwise enter the root from the
//                                       clicked side
// EVERY result is resolved through the station inventory (`stations(env)`): a
// candidate may be any shape that means a spot — a token offset, a row
// junction, a node side — and the click returns the ONE station that spot
// belongs to. So the answer is always a place the arrow walk can rest on and
// typing can act on, and a candidate that addresses no place (a flank on a
// token, a row caret inside a bare head) is skipped instead of seated. The
// placement is pure state: it never enters the undo log and never reads or
// writes the vertical-position memory (the controller sets the caret directly,
// not via moveCaret).

import type { Envelope } from '../ast/json.js';

import {
  isRowNode,
  isStandardPoweredUnit,
  isTokenNode,
  nodeAt,
  rowArgs,
  stations,
  subLabelText,
  tokenText,
  type Caret,
  type Inventory,
  type Path,
  type SubLabel,
} from '../engine/index.js';

import { pathKey, type GapSeat, type RenderedMath } from './mathml-dom.js';
import { unionRect } from './caret-overlay.js';

/** What a click hit, after resolving the event against the element maps. */
export type ClickHit =
  | { readonly kind: 'none'; readonly fraction: number }
  | { readonly kind: 'placeholder'; readonly caret: Caret }
  | { readonly kind: 'separator'; readonly path: Path; readonly index: number; readonly fraction: number }
  | {
      readonly kind: 'seamGap';
      readonly path: Path;
      readonly index: number;
      readonly seat: GapSeat;
      readonly fraction: number;
    }
  | { readonly kind: 'fence'; readonly path: Path; readonly side: 'open' | 'close'; readonly fraction: number }
  | { readonly kind: 'fnHead'; readonly path: Path; readonly fraction: number }
  | { readonly kind: 'subLabel'; readonly path: Path; readonly label: SubLabel; readonly fraction: number }
  | { readonly kind: 'assignGlyph'; readonly path: Path; readonly fraction: number }
  | { readonly kind: 'node'; readonly path: Path; readonly fraction: number };

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Nearest in-token character boundary for a click at `fraction` of a token of
 *  length `len`. */
const tokenIndex = (fraction: number, len: number): number =>
  Math.max(0, Math.min(len, Math.round(fraction * len)));

/** The outer-edge zone of a container's extent (fraction from each side) where
 *  a click resolves to the structure's own edge station instead of diving in. */
const EDGE_ZONE = 0.25;

const fractionOf = (clientX: number, el: Element): number => {
  const r = el.getBoundingClientRect();
  return r.width > 0 ? clamp01((clientX - r.left) / r.width) : 0.5;
};

/**
 * Map a mouse event on the editor container to a ClickHit. `event.target` is the
 * deepest DOM node under the pointer; text-node targets don't occur for mouse
 * events, so the target is an element. Element maps are checked on the raw
 * target first (placeholders, separators, own-uid elements, fence glyphs, fn
 * heads, sub labels), then the closest uid-carrying ancestor.
 */
export function hitFromMouseEvent(event: MouseEvent, rendered: RenderedMath): ClickHit {
  const target = event.target;
  if (!(target instanceof Element)) {
    return nearestBackgroundHit(event.clientX, rendered) ?? { kind: 'none', fraction: fractionOf(event.clientX, rendered.math) };
  }
  const ph = rendered.placeholders.get(target);
  if (ph) return { kind: 'placeholder', caret: ph };
  const sep = rendered.separators.get(target);
  if (sep) return { kind: 'separator', path: sep.path, index: sep.index, fraction: fractionOf(event.clientX, target) };
  // A gap carrier (the thin legal gap / the wide red seam marker) of an expr
  // row is the gap's own click target (it carries no uid — checked before the
  // closest-uid fallbacks)
  const gap = rendered.seamGaps.get(target);
  if (gap) {
    return { kind: 'seamGap', path: gap.path, index: gap.index, seat: gap.seat, fraction: fractionOf(event.clientX, target) };
  }
  // An assign's `=` binding glyph is the shared gap between its slots —
  // its own click target (no uid — checked before the closest-uid
  // fallbacks).
  const glyph = rendered.assignGlyphs.get(target);
  if (glyph) return { kind: 'assignGlyph', path: glyph, fraction: fractionOf(event.clientX, target) };
  // Fence glyphs of containers (group/fn parens) are recognized as fence hits
  // even when the mo carries a uid — a group with an inlined flat row child
  // stamps the OPEN paren with the child row's uid, but the element is still
  // the fence glyph for click purposes. A dangling fence TOKEN's own mo
  // carries its OWN uid (same path) — that one stays a node hit (the movable
  // glyph token leaf → the flanking shared gaps).
  const fence = rendered.fenceGlyphs.get(target);
  const ownPath = target.id !== '' ? rendered.pathByUid.get(target.id) : undefined;
  if (fence !== undefined && (ownPath === undefined || pathKey(ownPath) !== pathKey(fence.path))) {
    // An fn's open paren is the right part of the `name(` block — its
    // click fraction is measured within the whole block, not the glyph
    const blockFraction = fence.side === 'open' ? fnHeadBlockFraction(event.clientX, fence.path, rendered) : null;
    return { kind: 'fence', path: fence.path, side: fence.side, fraction: blockFraction ?? fractionOf(event.clientX, target) };
  }
  // a node's own uid element hit directly (leaves, containers, the unit's label
  // mi, a dangling fence token's mo): the fraction is within that element
  if (ownPath !== undefined) {
    return { kind: 'node', path: ownPath, fraction: fractionOf(event.clientX, target) };
  }
  const head = rendered.fnHeads.get(target);
  if (head !== undefined) {
    return { kind: 'fnHead', path: head, fraction: fnHeadBlockFraction(event.clientX, head, rendered) ?? fractionOf(event.clientX, target) };
  }
  const sub = subLabelHit(rendered, target, event.clientX);
  if (sub !== null) return sub;
  const idEl = target.closest('[id]');
  if (idEl !== null) {
    const path = rendered.pathByUid.get(idEl.getAttribute('id') ?? '');
    if (path !== undefined) {
      return { kind: 'node', path, fraction: fractionOf(event.clientX, idEl) };
    }
  }
  // background (the <math> element, id-less wrappers): snap to the nearest
  // rendered element — the pure none-hit stays as the fallback when nothing is
  // rendered (the empty formula).
  return nearestBackgroundHit(event.clientX, rendered) ?? { kind: 'none', fraction: fractionOf(event.clientX, rendered.math) };
}

/** A click's two candidate stations in near/far order (left half → [a, b]). */
const clickHalves = (fraction: number, a: Caret | null, b: Caret | null): [Caret | null, Caret | null] =>
  fraction < 0.5 ? [a, b] : [b, a];

/** The subLabel hit when `target` is one of a sub's two label elements. */
function subLabelHit(rendered: RenderedMath, target: Element, clientX: number): ClickHit | null {
  for (const [key, labels] of rendered.subLabels) {
    const path = JSON.parse(key) as Path;
    if (labels.base === target) {
      return { kind: 'subLabel', path, label: 'base', fraction: fractionOf(clientX, target) };
    }
    if (labels.script === target) {
      return { kind: 'subLabel', path, label: 'sub', fraction: fractionOf(clientX, target) };
    }
  }
  return null;
}

/** The click fraction within a function's whole `name(` head block (the name
 *  <mi> ∪ the open-paren <mo>): `sin(` is ONE block split in the MIDDLE for
 *  click handling: left half → `|sin(` (before the head), right half →
 *  `sin(|` (right after the open paren). Null when `path` is not an fn
 *  (groups keep per-glyph halves). */
/** Which outer edge zone a hit fraction falls in (null = the middle zone). */
function edgeSide(fraction: number): 'left' | 'right' | null {
  if (fraction >= 1 - EDGE_ZONE) return 'right';
  if (fraction <= EDGE_ZONE) return 'left';
  return null;
}

/** The inventory's own spelling of the first candidate that IS a place in this
 *  formula, else null. This is the click's whole contract: a candidate may be
 *  any shape that means a spot, and the answer is the one station that spot
 *  belongs to. */
const firstStation = (inv: Inventory, candidates: readonly (Caret | null)[]): Caret | null => {
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const station = inv.stationOf(candidate);
    if (station !== null) return station.caret;
  }
  return null;
};

/** The two stations a row boundary offers a click: the BOUNDARY itself (its
 *  owner decides the spelling — the left cell's own in-token exit, a
 *  structure's flank, or the row's own gap) and the RIGHT cell's own start (a
 *  token's offset 0 — a station of its own exactly where the boundary is not a
 *  one-station seam, which is the illegal split's right flank). Both are asked
 *  of the inventory, so nothing here re-derives which cell owns the spot. */
function gapSeats(
  inv: Inventory,
  env: Envelope,
  rowPath: Path,
  index: number,
): { readonly boundary: Caret | null; readonly inbound: Caret | null } {
  const row = nodeAt(env, rowPath);
  const args = row !== null && isRowNode(row) ? rowArgs(row) : [];
  const right = index < args.length ? args[index] : null;
  return {
    boundary: firstStation(inv, [{ kind: 'row', path: rowPath, index }]),
    inbound: firstStation(inv, [
      right !== null && isTokenNode(right) ? { kind: 'token', path: [...rowPath, index], index: 0 } : null,
      // A structure's own left face is its flank — the red gap's right side.
      right !== null ? { kind: 'node', path: [...rowPath, index], side: 'left' } : null,
      { kind: 'row', path: rowPath, index },
    ]),
  };
}

function fnHeadBlockFraction(clientX: number, path: Path, rendered: RenderedMath): number | null {
  let name: Element | undefined;
  let open: Element | undefined;
  for (const [el, p] of rendered.fnHeads) if (pathKey(p) === pathKey(path)) name = el;
  for (const [el, f] of rendered.fenceGlyphs) if (f.side === 'open' && pathKey(f.path) === pathKey(path)) open = el;
  if (name === undefined || open === undefined) return null;
  const block = unionRect(name.getBoundingClientRect(), open.getBoundingClientRect());
  return block.right > block.left ? clamp01((clientX - block.left) / (block.right - block.left)) : 0.5;
}

/** The nearest rendered element to a background click's x — deepest containing
 *  element wins (smallest width at distance 0), otherwise the nearest edge.
 *  A background click snaps to it (the nearest legal position) instead of the
 *  coarse whole-math 50/50 split — clicking "in front of sin" in
 *  `x + sin(a) + y` resolved to the formula start and typing there landed at
 *  the start; the head's left-edge zone already maps to the flank correctly,
 *  and the background now feeds the same per-element rules. Zero-width
 *  (unstubbed/invisible) elements never win. */
function nearestBackgroundHit(clientX: number, rendered: RenderedMath): ClickHit | null {
  interface Candidate {
    readonly fractionEl: Element;
    readonly d: number;
    readonly width: number;
    readonly make: (fraction: number) => ClickHit;
  }
  const candidates: Candidate[] = [];
  const consider = (left: number, right: number, fractionEl: Element, make: (fraction: number) => ClickHit): void => {
    const width = right - left;
    if (width <= 0) return;
    const d = clientX < left ? left - clientX : clientX > right ? clientX - right : 0;
    candidates.push({ fractionEl, d, width, make });
  };
  for (const [el, caret] of rendered.placeholders) {
    const r = el.getBoundingClientRect();
    consider(r.left, r.right, el, () => ({ kind: 'placeholder', caret }));
  }
  for (const [el, sep] of rendered.separators) {
    const r = el.getBoundingClientRect();
    consider(r.left, r.right, el, (f) => ({ kind: 'separator', path: sep.path, index: sep.index, fraction: f }));
  }
  for (const [el, gap] of rendered.seamGaps) {
    const r = el.getBoundingClientRect();
    consider(r.left, r.right, el, (f) => ({
      kind: 'seamGap',
      path: gap.path,
      index: gap.index,
      seat: gap.seat,
      fraction: f,
    }));
  }
  for (const [el, path] of rendered.assignGlyphs) {
    const r = el.getBoundingClientRect();
    consider(r.left, r.right, el, (f) => ({ kind: 'assignGlyph', path, fraction: f }));
  }
  for (const [el, f] of rendered.fenceGlyphs) {
    const r = el.getBoundingClientRect();
    consider(r.left, r.right, el, (fr) => ({ kind: 'fence', path: f.path, side: f.side, fraction: fr }));
  }
  for (const [el, path] of rendered.fnHeads) {
    const r = el.getBoundingClientRect();
    consider(r.left, r.right, el, (f) => ({ kind: 'fnHead', path, fraction: fnHeadBlockFraction(clientX, path, rendered) ?? f }));
  }
  for (const [key, labels] of rendered.subLabels) {
    const path = JSON.parse(key) as Path;
    for (const [label, el] of [['base', labels.base], ['sub', labels.script]] as const) {
      const r = el.getBoundingClientRect();
      consider(r.left, r.right, el, (f) => ({ kind: 'subLabel', path, label, fraction: f }));
    }
  }
  for (const [key, ext] of rendered.extents) {
    const own = rendered.elementByPath.get(key);
    if (own === undefined) continue;
    const path = JSON.parse(key) as Path;
    const span = unionRect(ext.first.getBoundingClientRect(), ext.last.getBoundingClientRect());
    consider(span.left, span.right, own, (f) => ({ kind: 'node', path, fraction: f }));
  }
  let best: Candidate | null = null;
  for (const c of candidates) {
    if (best === null || c.d < best.d || (c.d === best.d && c.width < best.width)) best = c;
  }
  if (best === null) return null;
  return best.make(fractionOf(clientX, best.fractionEl));
}

/** Entering a container from `side` = the first/last station of its own region:
 *  the leftmost rest position of the content when entering from the left, the
 *  right-hand interface of the structure when entering from the right (a
 *  fraction's numerator, a radical's radicand). The inventory owns both — the
 *  click offers them as candidates, and never re-derives them. */
const enterSide = (inv: Inventory, path: Path, side: 'left' | 'right'): Caret | null =>
  (side === 'left' ? inv.firstAt(path) : inv.lastAt(path))?.caret ?? null;

/** The station at the node's own drawn edge on `side` — its flank, its content
 *  edge, or the boundary its row spells there (one spot, one station). */
const edgeOf = (inv: Inventory, path: Path, side: 'left' | 'right'): Caret | null =>
  inv.stationOf({ kind: 'node', path, side })?.caret ?? null;

/** The FLANK station at the node's own edge, when its box extends past the
 *  content there (a fraction's bar, a call's fence). A flush content end (a
 *  power's exponent column, a subscript's script) is NOT one: the click past it
 *  means "past the structure". */
const flankOf = (inv: Inventory, path: Path, side: 'left' | 'right'): Caret | null => {
  const station = inv.stationOf({ kind: 'node', path, side });
  return station !== null && station.paint === 'flank' ? station.caret : null;
};

/** The station immediately OUTSIDE the node on `side` — the flow neighbour of
 *  its own edge station. A click in the far edge zone of a trailing structure
 *  means "just past this", which is the row gap or the neighbour beyond, never
 *  the structure's own content end. Null at the document border. */
const outsideOf = (inv: Inventory, path: Path, side: 'left' | 'right'): Caret | null => {
  const edge = inv.stationOf({ kind: 'node', path, side });
  if (edge === null) return null;
  // A structure whose own face IS the boundary beside it (a standard powered
  // unit: its right face is the row's junction) has nothing standing between
  // the two — stepping one station further would cross a whole neighbouring
  // cell, which is the measured click on `mm²` in `mm² + y` landing after the
  // `+` instead of behind the unit.
  if (edge.caret.kind === 'row' && edge.caret.path.length === path.length - 1) return edge.caret;
  const id = side === 'left' ? edge.prev : edge.next;
  return id === null ? null : inv.stations[id].caret;
};

/** The nearest place AROUND a candidate that names none: climbing outward from
 *  the candidate's own path, the first ancestor whose own face on the click's
 *  side is a station answers. This keeps a click into an interior that owns no
 *  place (a sealed exponent, an atomic label) on the structure's flank instead
 *  of dropping it to the document's last place. */
const aroundSeat = (inv: Inventory, path: Path, fraction: number): Caret | null => {
  const side: 'left' | 'right' = fraction < 0.5 ? 'left' : 'right';
  for (let len = path.length; len > 0; len -= 1) {
    const seat = inv.stationOf({ kind: 'node', path: path.slice(0, len), side });
    if (seat !== null) return seat.caret;
  }
  return null;
};

/** The path a caret addresses (the climb's starting point). */
const caretPathOf = (caret: Caret): Path => {
  switch (caret.kind) {
    case 'slot':
      return [...caret.path, caret.slot];
    case 'empty':
      return [];
    default:
      return caret.path;
  }
};

/**
 * The pure click→caret resolver: nearest legal structural caret for a hit, per the
 * click rules against the final position inventory. Always returns a
 * resolvable caret (falls back to the empty-formula caret / the root's end station).
 */
export function caretFromHit(env: Envelope, hit: ClickHit): Caret {
  const inv = stations(env);
  const first = (candidates: readonly (Caret | null)[]): Caret | null => firstStation(inv, candidates);
  const fallback: Caret =
    env.root === null
      ? { kind: 'empty' }
      : (first([enterSide(inv, [], 'right'), { kind: 'node', path: [] }]) ?? { kind: 'node', path: [] });
  let caret: Caret;
  switch (hit.kind) {
    case 'placeholder':
      // The □ is the empty slot's click target — the recorded caret sits
      // before the □
      caret = hit.caret;
      break;
    case 'separator': {
      // An operator glyph/comma owns no station: the glyph's LEFT half resolves
      // to the boundary in front of it (whose owner decides the spelling — the
      // left-adjacent cell's own right edge, a structure's flank, the row's
      // gap) and the right half to the boundary behind it.
      caret =
        (hit.fraction < 0.5
          ? gapSeats(inv, env, hit.path, hit.index).boundary
          : gapSeats(inv, env, hit.path, hit.index + 1).inbound) ?? fallback;
      break;
    }
    case 'seamGap': {
      // A click on a gap carrier. At a LEGAL pair the carrier stands for the
      // pair's ONE station, so the clicked half is irrelevant — the boundary's
      // owner spells it (the left cell's own exit, or the flank/gap after a
      // structure). An ILLEGAL split keeps the two flanks: the right half is
      // the right cell's own start, which the boundary station is NOT (that one
      // belongs to the left cell's exit). An open call's carrier seats its own
      // after-call station.
      const seats = gapSeats(inv, env, hit.path, hit.index);
      caret = (hit.seat === 'flanks' && hit.fraction >= 0.5 ? seats.inbound : seats.boundary) ?? fallback;
      break;
    }
    case 'assignGlyph': {
      // The `=` glyph resolves to the shared gap between the assign's
      // slots per the binding-glyph click rules (the glyph-halves pattern):
      // the LEFT half → the position before the glyph (the lhs end), the
      // RIGHT half → the rhs start.
      const lhsNode = nodeAt(env, [...hit.path, 'lhs']);
      const rhsNode = nodeAt(env, [...hit.path, 'rhs']);
      const lhsEnd: Caret | null = lhsNode === null
        ? { kind: 'slot', path: hit.path, slot: 'lhs' }
        : edgeOf(inv, [...hit.path, 'lhs'], 'right') ?? enterSide(inv, [...hit.path, 'lhs'], 'right');
      const rhsStart: Caret | null = rhsNode === null
        ? { kind: 'slot', path: hit.path, slot: 'rhs' }
        : edgeOf(inv, [...hit.path, 'rhs'], 'left') ?? enterSide(inv, [...hit.path, 'rhs'], 'left');
      caret = first(clickHalves(hit.fraction, lhsEnd, rhsStart)) ?? fallback;
      break;
    }
    case 'fnHead': {
      // `sin(` is ONE block split in the middle — the block's LEFT half →
      // `|sin(` (before the head, the left flank), the RIGHT half → `sin(|`
      // (right after the open paren = the first argument's start). The
      // fraction is measured within the whole block.
      const before = edgeOf(inv, hit.path, 'left');
      const after = enterSide(inv, hit.path, 'left') ?? { kind: 'node', path: hit.path };
      caret = first(clickHalves(hit.fraction, before, after)) ?? fallback;
      break;
    }
    case 'subLabel': {
      // Character-wise within the clicked label
      const node = nodeAt(env, hit.path);
      const len = node !== null && node.type === 'sub' ? subLabelText(node, hit.label).length : 0;
      caret = { kind: 'token', path: hit.path, index: tokenIndex(hit.fraction, len), label: hit.label };
      break;
    }
    case 'fence': {
      // A fence glyph resolves to its nearest legal station — open paren:
      // left half → the left-of-`(` station, right half → the content start
      // (after the paren); close paren mirrored (before `)` vs after `)`)
      const open = hit.side === 'open';
      const outside = edgeOf(inv, hit.path, open ? 'left' : 'right');
      const inside = enterSide(inv, hit.path, open ? 'left' : 'right');
      const [near, far] = clickHalves(hit.fraction, open ? outside : inside, open ? inside : outside);
      caret = first([near, far, { kind: 'node', path: hit.path }]) ?? fallback;
      break;
    }
    case 'none': {
      // Background snap. In the outer edge zones around a root row the caret
      // parks at the row's own border station — the inventory's spelling, so a
      // text-like border cell's in-token edge or a structure cell's flank, never
      // a second state beside it — instead of diving into the far flow end; the
      // middle zones keep the enter-from-side dive. Non-row roots keep the dive
      // unchanged.
      const root = env.root;
      if (root !== null && edgeSide(hit.fraction) !== null) {
        const side = edgeSide(hit.fraction) as 'left' | 'right';
        if (root.type === 'fn') {
          caret = { kind: 'node', path: [], side };
          break;
        }
        if (isRowNode(root)) {
          caret = { kind: 'row', path: [], index: side === 'right' ? rowArgs(root).length : 0 };
          break;
        }
      }
      caret =
        env.root === null
          ? { kind: 'empty' }
          : (enterSide(inv, [], hit.fraction < 0.5 ? 'left' : 'right') ?? { kind: 'node', path: [] });
      break;
    }
    case 'node': {
      const node = nodeAt(env, hit.path);
      if (node === null) {
        caret = fallback;
        break;
      }
      if (node.type === 'num' || node.type === 'sym' || node.type === 'unit') {
        // Nearest edge: text-like tokens resolve character-wise wherever
        // they stand — row cells and slot content alike (the unit's own
        // element IS its upright label), never the slot/root-num node
        // caret.
        caret = { kind: 'token', path: hit.path, index: tokenIndex(hit.fraction, tokenText(node).length) };
        break;
      }
      if (node.type === 'glyph') {
        // A glyph cell is one drawn character with no interior, so it owns no
        // station of its own: its two shared gaps flanking it are the
        // stations (the walk crosses the glyph and rests on either seam). A
        // click leans to the gap on its clicked half — so a click in the void
        // right of a formula ending in an operator lands on the formula's own
        // end seam, not on the gap in front of the glyph.
        const last = hit.path.length > 0 ? hit.path[hit.path.length - 1] : null;
        caret =
          typeof last === 'number'
            ? { kind: 'row', path: hit.path.slice(0, -1), index: last + (hit.fraction < 0.5 ? 0 : 1) }
            : { kind: 'node', path: hit.path };
        break;
      }
      if (node.type === 'frac') {
        // The bar maps to the flanking gaps of the WHOLE fraction, 50/50
        // across the bar's own width — never inside num/den
        const side = hit.fraction < 0.5 ? 'left' : 'right';
        caret =
          first([
            edgeOf(inv, hit.path, side),
            enterSide(inv, hit.path, side),
            { kind: 'node', path: hit.path },
          ]) ?? fallback;
        break;
      }
      // A standard powered unit is ONE atomic quantity (a sealed exponent): its
      // two places are its faces, split by halves across its own box — the rule
      // the fraction bar and the fence glyphs already use. Its interior is not a
      // place, so no zone may dive into it.
      if (isStandardPoweredUnit(node)) {
        const [near, far] = clickHalves(hit.fraction, edgeOf(inv, hit.path, 'left'), edgeOf(inv, hit.path, 'right'));
        caret = first([near, far]) ?? fallback;
        break;
      }
      // containers (args rows, pow, root, assign) and the subscript: the
      // outer-edge zones resolve to the structure's OWN edge station (the
      // mid-row flank / slot-boundary station / lone-root border / row-border
      // seam), then the outside exit; the middle dives into the nearest flow
      // end by click side
      if (edgeSide(hit.fraction) !== null) {
        const side = edgeSide(hit.fraction) as 'left' | 'right';
        const border: Caret[] = isRowNode(node) && hit.path.length === 0
          ? [{ kind: 'row', path: hit.path, index: side === 'right' ? rowArgs(node).length : 0 }]
          : [];
        caret =
          first([
            // a row's own edge zone parks at its border station (the
            // border-collapse rule: a text/pair border cell's in-token edge, a
            // structure cell's flank) before the exit/dive fallbacks
            ...border,
            // The RIGHT zone lies past the extent: the flank first (a bar or a
            // fence is a pixel of its own just outside the content), then the
            // station outside the structure, and only then a flush content end —
            // otherwise the far right of a trailing `x²` would type into the
            // exponent instead of after the structure. The LEFT zone lies on the
            // structure's ENTRY, where its own edge IS the content start (a
            // letter there grows the base's name), so that edge goes first.
            ...(side === 'right'
              ? [flankOf(inv, hit.path, side), outsideOf(inv, hit.path, side), edgeOf(inv, hit.path, side)]
              : [edgeOf(inv, hit.path, side), outsideOf(inv, hit.path, side)]),
            enterSide(inv, hit.path, hit.fraction < 0.5 ? 'left' : 'right'),
            { kind: 'node', path: hit.path },
          ]) ?? fallback;
      } else {
        caret =
          first([
            enterSide(inv, hit.path, hit.fraction < 0.5 ? 'left' : 'right'),
            { kind: 'node', path: hit.path },
          ]) ?? fallback;
      }
      break;
    }
  }
  // ONE inventory with the walk: a candidate that addresses no place is never a
  // seat, and a place's own spelling is what the editor hands on — so a click
  // cannot leave the caret on a state the arrow keys cannot reach, nor on a
  // second spelling of a spot the walk spells differently. A candidate that
  // addresses nothing at all (a click into a sealed interior) leans to the
  // nearest place of the block around it; the document's own end is the last
  // resort, never the answer for a click that told us where it was.
  return (
    first([caret]) ??
    (caret.kind === 'empty' || hit.kind === 'placeholder' ? null : aroundSeat(inv, caretPathOf(caret), hit.fraction)) ??
    fallback
  );
}
