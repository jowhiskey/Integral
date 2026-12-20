// The movement facade: arrows and Home/End, answered by the station inventory.
//
// There is no caret geography in this file any more. `stations(env)` is the ONE
// generator of where the caret can stand and of how those places connect, and
// both readers here are LOOKUPS in it:
//
// - `resolveMove` is the neighbour of the place the caret is on;
// - `resolveBoundary` is the first/last station of the region the caret is in,
//   one region outward per press.
//
// What used to live here — a per-type nav-profile registry and the four station
// builders derived from it (`entryStation`, `exitStation`, `edgeStation`,
// `rowEndStation`) — is gone. Each was a second opinion about the same pixels,
// which is how a spot could be clickable but unreachable, or typeable as a
// different station than the one the caret painted on. The model, its ownership
// rules and its neighbours are documented in `./stations.js`.

import type { Envelope } from '../ast/json.js';
import { isTokenNode, nodeAt, refOfPath, type Caret, type Path, type Ref, type SlotName } from './caret.js';
import { chainFrom, stations } from './stations.js';

/** Arrow directions the move op understands. */
export type NavDir = 'left' | 'right' | 'up' | 'down';

/**
 * Resolve one relative movement against an envelope. Returns the target
 * caret, or null when the movement has no target (a defined no-op). Pure:
 * never mutates the envelope, never throws.
 *
 * The answer is a LOOKUP, not a derivation. The caret may be spelled any way
 * that resolves onto a place — an entry state, a click's hit, a seeded in-token
 * offset — and it lands on the place's own neighbour either way, so the walk can
 * never stand at a state the inventory does not have and can never land on one.
 *
 * An unresolvable caret has no neighbours, so the press is a no-op. Nothing the
 * engine produces leaves such a caret behind (every op normalises); this answers
 * a host that seeds one.
 */
export function resolveMove(env: Envelope, caret: Caret, dir: NavDir): Caret | null {
  const inv = stations(env);
  const station = inv.stationOf(caret);
  if (station === null) return null;
  const id = dir === 'left' ? station.prev : dir === 'right' ? station.next : dir === 'up' ? station.up : station.down;
  return id === null ? null : inv.stations[id].caret;
}

// ——— Home/End: local boundary first, then iterative outward ———
//
// Home/End jump to the start/end of the CURRENT region (a token's string, the
// row or slot it stands in, the structure around that), and pressed again when
// already at that boundary they escalate ONE region outward per press — directly
// to the enclosing row's start/end, iterating to the document frame, where
// further presses are defined no-ops. A region's boundary is the first/last
// station of its own subtree, so the two readers can never disagree about where
// "the start of this" is.

/**
 * The region chain of a caret, innermost first, ending at the document root. A
 * slot region chains into its container's HORIZONTAL sibling slots with no
 * stop between (a power's base→exponent, a root's index→radicand, the two sides
 * of the `=`), following the chain in the direction of the press: those slots
 * are one visual row, so Home/End cross them. A STACKED layout (a fraction's
 * numerator/denominator) has no such chain — Home in a denominator never dives
 * into the numerator, it leaves the fraction.
 */
function regionPaths(env: Envelope, caret: Caret, side: 'start' | 'end'): Path[] {
  const out: Path[] = [];
  const dir = side === 'start' ? 'left' : 'right';
  const pushSlot = (ownerPath: Path, slot: SlotName): void => {
    let current: SlotName = slot;
    for (;;) {
      out.push([...ownerPath, current]);
      const owner = nodeAt(env, ownerPath);
      const next: SlotName | null = owner === null ? null : chainFrom(owner.type, current, dir);
      if (next === null) break;
      current = next;
    }
    pushRef(refOfPath(ownerPath));
  };
  const pushRef = (ref: Ref): void => {
    if (ref.at === 'root') out.push([]);
    else if (ref.at === 'cell') {
      out.push(ref.path);
      pushRef(refOfPath(ref.path));
    } else pushSlot(ref.path, ref.slot);
  };
  switch (caret.kind) {
    case 'empty':
      break; // the empty formula: the caller no-ops
    case 'row':
      out.push(caret.path);
      pushRef(refOfPath(caret.path));
      break;
    case 'slot':
      pushSlot(caret.path, caret.slot);
      break;
    case 'token':
      out.push(caret.path);
      pushRef(refOfPath(caret.path));
      break;
    case 'node': {
      // A node caret is a FLANK or BORDER station unless the node is a token: it
      // stands BESIDE the structure, inside the parent's geography (the node's
      // own content start is a different pixel, one press away). Letting the
      // node speak for the caret made Home at a fraction's left flank dive into
      // its numerator — an arrow that moved rightwards and inwards.
      const node = nodeAt(env, caret.path);
      if (node !== null && isTokenNode(node)) out.push(caret.path);
      pushRef(refOfPath(caret.path));
      break;
    }
  }
  return out;
}

/**
 * Resolve one Home/End press. Returns the target caret, or null when the caret
 * is already at the outermost (formula) boundary — a defined no-op. The first
 * region whose own first/last station differs from the caret's wins: that is the
 * local jump inside a row/slot, and the one-level-per-press escalation when the
 * caret is already at the inner boundary. Pure: never mutates the envelope,
 * never throws.
 */
export function resolveBoundary(env: Envelope, caret: Caret, side: 'start' | 'end'): Caret | null {
  if (caret.kind === 'empty') return null;
  const inv = stations(env);
  const seat = inv.stationOf(caret);
  if (seat === null) return null;
  for (const path of regionPaths(env, caret, side)) {
    const station = side === 'start' ? inv.firstAt(path) : inv.lastAt(path);
    if (station === null) continue;
    if (station.key !== seat.key) return station.caret;
  }
  return null;
}
