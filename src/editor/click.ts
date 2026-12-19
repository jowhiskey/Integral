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
//                                       structure's OWN edge station (edgeStation:
//                                       the mid-row flank, the slot-boundary
//                                       station, the lone-root border, the
//                                       row-border seam), falling back to the exit
//                                       (exitStation); the middle dives into the
//                                       nearest flow end by click side
//       - background (no hit)       → empty formula → the empty caret; an op/row
//                                       root's edge zones park at its border
//                                       seams; otherwise enter the root from the
//                                       clicked side
// The result is validated with caretResolvesIn; placement is pure state and never
// enters the undo log, and never reads or writes the vertical-position memory
// (the controller sets the caret directly, not via moveCaret).

import type { Envelope, NodeJson } from '../ast/json.js';

import {
  NAV_PROFILES,
  caretResolvesIn,
  edgeStation,
  enterFromSide,
  entryStation,
  exitStation,
  isRowNode,
  isTokenNode,
  nodeAt,
  rowArgs,
  seatOf,
  rowEndStation,
  subLabelText,
  tokenText,
  type Caret,
  type NavRegistry,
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

/** The two cells flanking a row gap plus the station a click on the gap
 *  resolves to: the right cell's own offset 0 when it is a token (the seam's
 *  twin), else the raw row seam. */
function gapStation(
  env: Envelope,
  rowPath: Path,
  index: number,
): { readonly left: NodeJson | null; readonly right: NodeJson | null; readonly station: Caret } {
  const row = nodeAt(env, rowPath);
  const args = row !== null && isRowNode(row) ? rowArgs(row) : [];
  const left = index > 0 ? args[index - 1] : null;
  const right = index < args.length ? args[index] : null;
  const station: Caret =
    right !== null && isTokenNode(right)
      ? { kind: 'token', path: [...rowPath, index], index: 0 }
      : { kind: 'row', path: rowPath, index };
  return { left: left ?? null, right: right ?? null, station };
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

/** Entering a container from `side` = its flow-end station on that side: the
 *  leftmost station of the content when entering from the left, the right-hand
 *  interface of the structure when entering from the right (a fraction's
 *  numerator, a radical's radicand). Both are the engine's own entry stations;
 *  the walk's inventory answers a different question ("what is beside me"), so
 *  the click reads them directly and normalises through `seatOf` at the end. */
const enterSide = (env: Envelope, path: Path, side: 'left' | 'right', registry: NavRegistry): Caret | null =>
  side === 'left'
    ? entryStation(env, path, 'left', registry)
    : enterFromSide(env, path, 'right', registry);

/** The first candidate that resolves in the tree, else null. */
const firstResolving = (env: Envelope, candidates: readonly (Caret | null)[]): Caret | null => {
  for (const c of candidates) {
    if (c !== null && caretResolvesIn(env, c)) return c;
  }
  return null;
};

/**
 * The pure click→caret resolver: nearest legal structural caret for a hit, per the
 * click rules against the final position inventory. Always returns a
 * resolvable caret (falls back to the empty-formula caret / the root's end station).
 */
export function caretFromHit(env: Envelope, hit: ClickHit, registry: NavRegistry = NAV_PROFILES): Caret {
  const fallback: Caret =
    env.root === null ? { kind: 'empty' } : (entryStation(env, [], 'right', registry) ?? { kind: 'node', path: [] });
  let caret: Caret;
  switch (hit.kind) {
    case 'placeholder':
      // The □ is the empty slot's click target — the recorded caret sits
      // before the □
      caret = hit.caret;
      break;
    case 'separator': {
      // An operator glyph/comma element maps to the ONE shared gap
      // station it sits on. The glyph's LEFT half resolves to the position
      // BEFORE the glyph — the left-adjacent cell's own right-edge station
      // (the in-token end for tokens, the right flank for mid-row
      // structures — all existing restable/insertable states, no new caret
      // kind); the right half keeps the behind-the-glyph shared gap.
      if (hit.index > 0 && hit.fraction < 0.5) {
        const leftPath = [...hit.path, hit.index - 1] as Path;
        const before = edgeStation(env, leftPath, 'right') ?? entryStation(env, leftPath, 'right', registry);
        caret = firstResolving(env, [before, { kind: 'row', path: hit.path, index: hit.index }]) ?? fallback;
      } else {
        // The behind-the-glyph gap paints at the separator's right edge —
        // the right cell's own left-entry spot when that cell is a token
        // (the seam's twin), so the click resolves straight to the token's
        // offset 0 (as the seamGap branch already does); other right cells
        // keep the raw row seam.
        caret = gapStation(env, hit.path, hit.index).station;
      }
      break;
    }
    case 'seamGap': {
      // A click on a gap carrier (OA-seam-family (1) + the Clicks bullet). At a
      // LEGAL pair the carrier stands for the pair's ONE station, so the
      // clicked half is irrelevant: when the left cell is a token that station
      // is its own exit (the state the walk rests in), and when the left cell
      // is a structure — whose content end is a station of its own interior —
      // it is the gap after it (the right cell's entry, or the row gap). An
      // open call's carrier seats its own after-call station. An ILLEGAL split
      // keeps the two edge stations, by half.
      const row = nodeAt(env, hit.path);
      const gap = gapStation(env, hit.path, hit.index);
      const left = hit.index > 0 ? gap.left : null;
      const right = gap.right;
      if (row !== null && row.type === 'expr' && left !== null && right !== null) {
        const rightEdge: Caret = isTokenNode(right)
          ? { kind: 'token', path: [...hit.path, hit.index], index: 0 }
          : { kind: 'row', path: hit.path, index: hit.index };
        const leftEdge = entryStation(env, [...hit.path, hit.index - 1], 'right', registry) ?? rightEdge;
        if (hit.seat === 'pair') {
          const seat = isTokenNode(left) ? leftEdge : gap.station;
          caret = firstResolving(env, [seat, leftEdge]) ?? fallback;
        } else if (hit.seat === 'open-edge') {
          caret = firstResolving(env, [leftEdge]) ?? fallback;
        } else {
          caret = firstResolving(env, clickHalves(hit.fraction, leftEdge, rightEdge)) ?? fallback;
        }
        break;
      }
      caret = { kind: 'row', path: hit.path, index: hit.index };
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
        : edgeStation(env, [...hit.path, 'lhs'], 'right') ?? entryStation(env, [...hit.path, 'lhs'], 'right', registry);
      const rhsStart: Caret | null = rhsNode === null
        ? { kind: 'slot', path: hit.path, slot: 'rhs' }
        : edgeStation(env, [...hit.path, 'rhs'], 'left') ?? entryStation(env, [...hit.path, 'rhs'], 'left', registry);
      caret = firstResolving(env, clickHalves(hit.fraction, lhsEnd, rhsStart)) ?? fallback;
      break;
    }
    case 'fnHead': {
      // `sin(` is ONE block split in the middle — the block's LEFT half →
      // `|sin(` (before the head, the left flank), the RIGHT half → `sin(|`
      // (right after the open paren = the first argument's start). The
      // fraction is measured within the whole block.
      const before = edgeStation(env, hit.path, 'left');
      const after = entryStation(env, hit.path, 'left', registry) ?? { kind: 'node', path: hit.path };
      caret = firstResolving(env, clickHalves(hit.fraction, before, after)) ?? fallback;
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
      const outside = edgeStation(env, hit.path, open ? 'left' : 'right');
      const inside = entryStation(env, hit.path, open ? 'left' : 'right', registry);
      const [near, far] = clickHalves(hit.fraction, open ? outside : inside, open ? inside : outside);
      caret = firstResolving(env, [near, far, { kind: 'node', path: hit.path }]) ?? fallback;
      break;
    }
    case 'none': {
      // Background snap. In the outer edge zones around a root row the caret
      // parks at the row's CANONICAL border station (rowEndStation — the
      // visual-collapse rule: a text/pair border cell's in-token edge, a
      // structure cell's seam — the raw `row [] #0` twin is gone; an fn root
      // parks at its fence-past border station) instead of diving into the far
      // flow end; the middle zones keep the enter-from-side dive. Non-row
      // roots keep the dive unchanged.
      const root = env.root;
      if (root !== null && edgeSide(hit.fraction) !== null) {
        const side = edgeSide(hit.fraction) as 'left' | 'right';
        if (root.type === 'fn') {
          caret = { kind: 'node', path: [], side };
          break;
        }
        if (isRowNode(root)) {
          caret =
            rowEndStation(env, [], side, registry) ??
            { kind: 'row', path: [], index: side === 'right' ? rowArgs(root).length : 0 };
          break;
        }
      }
      caret =
        env.root === null
          ? { kind: 'empty' }
          : (enterSide(env, [], hit.fraction < 0.5 ? 'left' : 'right', registry) ?? { kind: 'node', path: [] });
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
      const profile = registry[node.type] ?? { children: 'leaf' as const };
      if (profile.children === 'leaf' && node.type !== 'sub') {
        caret = { kind: 'node', path: hit.path };
        break;
      }
      if (node.type === 'frac') {
        // The bar maps to the flanking gaps of the WHOLE fraction, 50/50
        // across the bar's own width — never inside num/den
        const side = hit.fraction < 0.5 ? 'left' : 'right';
        caret =
          firstResolving(env, [
            edgeStation(env, hit.path, side),
            enterSide(env, hit.path, side, registry),
            { kind: 'node', path: hit.path },
          ]) ?? fallback;
        break;
      }
      // containers (args rows, group, pow, root) and the subscript: the
      // outer-edge zones resolve to the structure's OWN edge station (the
      // mid-row flank / slot-boundary station / lone-root border / row-border
      // seam), then the outside exit; the middle dives into the nearest flow
      // end by click side
      if (edgeSide(hit.fraction) !== null) {
        const side = edgeSide(hit.fraction) as 'left' | 'right';
        caret =
          firstResolving(env, [
            // a row's own edge zone parks at its canonical border seam
            // (rowEndStation — the border-collapse rule) before the
            // exit/dive fallbacks
            ...(isRowNode(node) && hit.path.length === 0 ? [rowEndStation(env, hit.path, side, registry)] : []),
            edgeStation(env, hit.path, side),
            exitStation(env, hit.path, side, registry),
            enterSide(env, hit.path, hit.fraction < 0.5 ? 'left' : 'right', registry),
            { kind: 'node', path: hit.path },
          ]) ?? fallback;
      } else {
        caret =
          firstResolving(env, [
            enterSide(env, hit.path, hit.fraction < 0.5 ? 'left' : 'right', registry),
            { kind: 'node', path: hit.path },
          ]) ?? fallback;
      }
      break;
    }
  }
  // One inventory with the walk: a state the walk skips is never a seat. A
  // flush structure's retired content start (a power's base) maps to the row
  // boundary that owns its spot, so a click there lands where the arrow keys
  // rest and types the same way.
  const resolved = caretResolvesIn(env, caret) ? caret : fallback;
  return seatOf(env, resolved, registry);
}
