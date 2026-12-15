// Backspace + forward Delete — the deletion family under D1–D9 of
// docs/context/interaction.md (rework session 3). The ruling model: the
// formula behaves like a text editor — BS consumes the nearest MEANINGFUL
// VISIBLE element left of the caret station, and that element's class decides
// the action:
//
//  D1 — a text-like token (symbol, number incl. the in-progress decimal dot,
//        a unit's label — S-104 granular —, a sub label) loses ONE character;
//        a deletion that empties the token removes the NODE, caret in the
//        freed position. In an args row the freed position is the PENDING
//        NULL cell (the glyph survives as dangling: `x+y` minus y is `x+`),
//        at a fixed slot the □, at the root the empty formula. A unit label
//        emptied by the deletion kills the unit shape — the value promotes
//        bare (the 2b-2 reversion with an empty run; the owner's B-08 live
//        reading: deletion continues into the value digits).
//  D2 — at the shared gap the left-adjacent token's LAST character goes
//        (S-064 — the glyph-free adjacencies); a DANGLING operator glyph
//        standing left-adjacent deletes instead (S-066 A: `−x+|` → `−x|`) —
//        its pending cell splices away and a one-cell remainder unwraps into
//        that cell — and a BINDING glyph deletes equally at the station
//        between it and its filled right operand (S-077: "deletes whatever
//        stands to the left (e.g. the plus)" — ratified as the owner's B-15
//        live ruling): the two operand cells bond into their own implicit
//        juxtaposition pair, a two-cell row unwrapping to the pair at its
//        position. NO before-shadow highlight — the gap before a structure
//        takes these ordinary gap rules.
//  D3 — Ctrl+BS deletes everything left of the caret WITHIN the token (the
//        whole token only at its right edge); at gaps the left-adjacent TEXT
//        token goes whole (word-delete); the D2 glyph rules and the D5
//        highlight keep their unctrl'd semantics (unruled offsets named in
//        the session report). Ctrl+Delete is the forward mirror
//        (S-067/S-068/S-071).
//  D4 — BS/Del on the empty formula: silent no-op (S-078).
//  D5 — BS at the outside station immediately AFTER a fenceless 2D
//        structure (fraction, power, root, subscript — S-072, S-109) returns
//        a HIGHLIGHT DECISION: no op, nothing logged (U2 — the highlight is
//        transient controller/UI state); the confirming BS (the armed target
//        passed back through opts) deletes the structure WITH its content.
//        It never triggers from inside a slot (there BS is char-wise / D6)
//        nor from the before-side (the owner's B-15 live ruling: that gap
//        takes the ordinary D2 glyph rules) — and at an args cell the death
//        leaves the PENDING NULL behind, so only the structure dies and the
//        neighboring operator keeps dangling (B-14/B-26).
//  D6 — BS at a □ of a fenceless structure UNWRAPS and PROMOTES (S-073,
//        S-100–S-102): the structure goes, the surviving sibling splices
//        inline at its position, caret at the deleted slot's side of the
//        promoted content; both slots empty → the structure dies outright.
//        A subscript whose script label is empty dies with the base surviving
//        as an ordinary symbol (S-102). The splice caret sits at the promoted
//        content's side FACING the deleted slot, per slot geometry (the
//        root's index is a LEFT slot — the owner's B-18 ruling:
//        `x + ₙ√a` → `x + |a`).
//  D7 — functions: the movable `)` deletes first (close → false), then the
//        chain runs char-wise inward; the FIRST argument's emptied □ deletes
//        the ENTIRE function (S-075, the S-023 A anchor); an emptied argument
//        BEYOND the first carries NO placeholder and collapses WITH its comma
//        (the owner's B-23 live re-ruling); BS at
//        the argument start deletes the entire ATOMIC head `sin(` — content
//        and closing paren survive as a glyph-less pair carrying the close as
//        a fence token (S-077). The one caret where both rules meet — the
//        argument start with an EMPTY argument — takes the □ reading (S-023
//        A, "the empty-arg chain is explicitly unchanged"); the head swap
//        needs argument content to survive (the ruled example carries `a+b`).
//  D8 — groups delete letter-wise: the movable close paren first, the
//        content char-wise (S-076); at the content start the OPEN fence
//        deletes ("letter by letter deletion, including the opening parens")
//        — the content promotes and the surviving close becomes a fence
//        token.
//  D9 — an emptied group shows □ and BS there deletes the WHOLE group — both
//        fences in one stroke (S-079 A, S-103); the group and function chains
//        converge at the empty point.
//
// One key = exactly ONE mechanical op = one log entry (U2: the D6 unwrap, the
// D7 head delete, the D9 whole-group death are single place/deleteAt ops);
// the D5 highlight applies nothing. Every decision is pure and every produced
// state passes the fromJSON gate by construction (the reducer rebuilds
// through it).
//
// Unruled defaults (checked against docs/context/interaction.md — the ruled
// text covers the cases above; everything else is the D4 rejection pattern):
//  - Ctrl+BS at a left-adjacent STRUCTURE/fenced container/fence: the D5
//    highlight chain (not a whole delete) — the structure-confirm stays
//    two-step.
//  - forward Delete at a □ slot / facing fenced containers/nested rows / at
//    dangling glyphs / at pending cells: silent no-op. Facing a FENCELESS 2D
//    structure it arms the D5 highlight instead (OA-del-highlight,
//    rec-mwe0xrj1-0, 2026-11-13 — supersedes the session-3 parked no-op).
//  - a `0.|` whose 0 deletes empties the in-progress number (a bare dot is
//    unrepresentable) — the whole num node goes.
//  - a sub's cross-label boundaries: BS at the script's offset 0 with script
//    content is a silent no-op (labels are separate text channels); shrinking
//    a label to empty is legal (OA-sub-label-empty, rec-mwesfxub-7) — the next
//    BS at the empty label takes the S-102 unwrap.

import type { Envelope, NodeJson } from '../ast/json.js';

import {
  caretResolvesIn,
  isRowNode,
  isTokenNode,
  nodeAt,
  pathOfRef,
  refOfPath,
  rowArgs,
  slotsOf,
  slotValue,
  subLabelText,
  tokenText,
  type Caret,
  type Path,
  type Ref,
  type SlotName,
  type SubLabel,
} from './caret.js';

import { EngineError } from './errors.js';
import {
  closeFenceToken as fenceToken,
  isImplicitRow as rowIsImplicit,
  pairLegalJson,
  refPosition,
  replacePosOfRef,
  samePath,
  subLabelShapeOk,
  subWithLabel,
  symOf,
  unitOf,
  withRefSet,
} from './internal.js';
import { edgeStation, entryStation, isExplicitUnaryOp, NAV_PROFILES, rowEndStation } from './nav.js';

import { applyOps, envelopeOf, type EditingState, type Op, type Position } from './ops.js';

import { defaultStaticVocabulary } from '../ast/vocabulary.js';

import {
  fnJson,
  groupJson,
  implicitPair,
  numFromText,
  rowClone,
} from './policy.js';

// ——— the decision types ———

export interface BackspaceOpts {
  /** Ctrl held: the D3 split semantics. */
  readonly ctrl?: boolean;
  /** The armed D5 highlight target (the confirming BS deletes it with content). */
  readonly highlighted?: Path | null;
  /** The session's unit names for the S-104 label re-validation; the
   *  `backspace` wrapper derives this from the state. */
  readonly units?: ReadonlySet<string>;
}

export type BackspaceKind =
  | 'noop' // D4 / region starts / unruled rejections — nothing applied, nothing logged
  | 'gap' // OA-seam-family (6): the illegal pair's gap deletes and the sides merge (merge table + guard)
  | 'char' // D1/D2: one character leaves a token (dot/unit/sub interplays included)
  | 'token-death' // D1: an emptied token leaves its position (an args cell → the pending null)
  | 'glyph' // D2/S-066 A: a dangling operator glyph goes (pending-cell splice / row unwrap)
  | 'open-fence' // D7b/S-076: an open fence goes (the atomic head / a group's open paren)
  | 'close-fence' // D7/D8: the movable `)` goes (close → false), the chain continues inside
  | 'container-death' // D7a/D9: an empty-point BS deletes the whole fn/group/container
  | 'unwrap' // D6: the □-slot unwrap with the surviving sibling promoted inline
  | 'highlight' // D5: transient highlight arm (nothing applies, nothing logs)
  | 'delete-structure'; // D5 confirm: the highlighted structure deletes WITH its content

export interface BackspaceDecision {
  readonly kind: BackspaceKind;
  /** Zero ops: noop or the first-press highlight. Otherwise exactly one
   *  mechanical op (U2 — one key, one log entry). */
  readonly ops: readonly Op[];
  /** The caret after the op applies (the unchanged caret on highlight/noop). */
  readonly caret: Caret;
  /** The D5 target structure's path (present on highlight + delete-structure). */
  readonly target?: Path;
}

interface BsCtx {
  readonly ctrl: boolean;
  readonly highlighted?: Path | null;
  readonly units: ReadonlySet<string>;
}

const noopDecision = (caret: Caret): BackspaceDecision => ({ kind: 'noop', ops: [], caret });

// ——— positions / refs / freed spots ———

/** The insert-position a ref addresses (an args cell splices at `row`). */
const posOfRef = (ref: Ref): Position => refPosition(ref, 'row');

/** The freed spot a removal leaves behind: root → the empty formula, a fixed
 *  slot → its □ caret, an args cell → the row station at the position. */
const freedSpot = (ref: Ref): Caret => {
  switch (ref.at) {
    case 'root':
      return { kind: 'empty' };
    case 'slot':
      return { kind: 'slot', path: ref.path, slot: ref.slot };
    case 'cell':
      return { kind: 'row', path: ref.path, index: ref.index };
  }
};

// ——— JSON furniture (the shared builders live in internal.js) ———

const dfltUnits = (): ReadonlySet<string> => new Set(defaultStaticVocabulary.units);

/** The geometric side a fixed slot occupies on its structure. The splice
 *  caret's facing follows the DELETED slot's side, not declaration order —
 *  the owner's B-18 ruling: a root's index is drawn LEFT of the radicand, so
 *  the index-□ promotes the radicand with the caret in front of it. */
const SLOT_SIDE: Readonly<Partial<Record<SlotName, 'left' | 'right'>>> = {
  num: 'left',
  den: 'right',
  base: 'left',
  exp: 'right',
  radicand: 'right',
  index: 'left',
};

/** A fenceless 2D structure for D5: fraction, power (the node and the ≤2-arg
 *  op row alike), root, subscript (S-072, S-109). */
const isD5Structure = (node: NodeJson): boolean =>
  node.type === 'frac' ||
  node.type === 'pow' ||
  node.type === 'root' ||
  node.type === 'sub' ||
  (node.type === 'op' && (node as { op: string }).op === 'pow' && (rowArgs(node) as unknown[]).length <= 2);

/** The close state of a fenced container (group/fn): false = the movable
 *  close fence is already gone (the open-ended chain continues inward). */
const isClosed = (node: NodeJson): boolean =>
  (node.type !== 'group' && node.type !== 'fn') || (node as { close?: boolean }).close !== false;

/** The D6 landing station: after a promotion the caret sits at the side of
 *  the promoted content that the deleted slot faced — the row seam
 *  before/after the promoted cell, the entry station from that side at
 *  root/slot refs. */
function spliceStation(after: Envelope, ref: Ref, facing: 'left' | 'right'): Caret {
  const contentPath = pathOfRef(ref);
  if (ref.at === 'cell') {
    return { kind: 'row', path: ref.path, index: facing === 'left' ? ref.index : ref.index + 1 };
  }
  return entryStation(after, contentPath, facing) ?? { kind: 'node', path: contentPath };
}

/** The promotion landing for a single surviving cell taking over the
 *  deleted row/cell's position: OA-promote-border (2026-11-11, log
 *  rec-mwcb8j6u-7) — a flankable structure promoted to a bare root/slot
 *  rests at its border/flank station (in front of / behind it), never inside
 *  its first slot; OA-promote-row-end (rec-mwe11hta-1, 2026-11-13) — a
 *  promoted ROW payload at a bare root/slot rests at its own row-border
 *  station, never dived into the trailing structure's interior; otherwise the
 *  splice station facing the deleted side. */
function promoteLanding(after: Envelope, ref: Ref, survivor: NodeJson, facing: 'left' | 'right'): Caret {
  const contentPath = pathOfRef(ref);
  const flank = ref.at === 'root' || ref.at === 'slot' ? edgeStation(after, contentPath, facing) : null;
  return (
    flank ??
    (ref.at !== 'cell' && isRowNode(survivor)
      ? rowEndStation(after, contentPath, facing, NAV_PROFILES) ?? spliceStation(after, ref, facing)
      : spliceStation(after, ref, facing))
  );
}

// ——— the D5 gate ———

/** The D5 decision for a fenceless structure at `target`: the armed target
 *  (passed back through opts) confirms the deletion WITH content; any other
 *  press arms the highlight. Nothing logs on the highlight (U2). */
function d5Gate(env: Envelope, target: Path, station: Caret, ctx: BsCtx): BackspaceDecision {
  if (ctx.highlighted !== undefined && ctx.highlighted !== null && samePath(ctx.highlighted, target)) {
    // B-14/B-26: only the structure dies — at an args cell the cell becomes
    // the PENDING NULL so the neighboring operator keeps dangling.
    const death = tokenDeath(env, target, station);
    return { kind: 'delete-structure', ops: death.ops, caret: death.caret, target };
  }
  return { kind: 'highlight', ops: [], caret: station, target };
}

/** D1/S-104 reverberation (the owner's B-08 live reading): a deletion that
 *  empties the unit's label run kills the unit shape — an empty label is not
 *  a stable deletion state (the 2b-2 reversion with an empty run has no
 *  symbol half left). The value promotes bare at the unit's position, the
 *  caret at the splice side facing the dead label (right of the value); a
 *  valueless unit dies whole. One op. */
function unitStrip(env: Envelope, path: Path): BackspaceDecision {
  const ref = refOfPath(path);
  const value = (nodeAt(env, path) as { value: NodeJson | null }).value;
  if (value === null) {
    // The valueless unit dies whole — pending-null at an args cell (the
    // B-18 class: the left neighbor keeps dangling).
    return outrightDeath(env, path, 'unwrap');
  }
  const after = withRefSet(env, ref, value);
  const to = spliceStation(after, ref, 'right'); // the label stood right of the value
  return { kind: 'unwrap', ops: [{ op: 'place', node: value, at: replacePosOfRef(ref), to }], caret: to };
}

// ——— D1 token surgery ———

/** S-104 re-validation on retyping a unit's run: a still-known run stays an
 *  attached unit; an unknown run reverts to the [value, symbol] pair (its
 *  symbol cell lives one level deeper, at [...path, 1]). */
const unitRetype = (
  value: NodeJson | null,
  run: string,
  units: ReadonlySet<string>,
): { readonly node: NodeJson; readonly reverted: boolean } =>
  units.has(run)
    ? { node: unitOf(value, run), reverted: false }
    : { node: implicitPair(value, symOf(run)), reverted: true };

/** The whole-cell death of an expr row cell (2026-12-15 rework, chunk 3): a
 *  plain deleteAt splice at the cell's row position — the reducer's
 *  adjustRowCaret lands every caret that lived in the cell on the freed seam,
 *  so `freedSpot` is the exact result caret. When the dying cell is the
 *  expr's LAST one the EXPR node dies instead (an empty expr renders
 *  nothing — the OA-invisible-death analog), recursing through the expr's own
 *  ref (root → empty formula, slot → □, parent-row cell → the v1 pending
 *  null; a direct expr cell can never be the parent — the boundary rejects
 *  it). No pending nulls, no implicit pairs: the backspace manufacturing
 *  machinery (glyphBond / gapMerge / headDelete's pair+fence fabrication)
 *  never runs on expr rows. */
function exprCellDeath(env: Envelope, ref: Extract<Ref, { at: 'cell' }>, kind: BackspaceKind): BackspaceDecision {
  const row = nodeAt(env, ref.path);
  if (row === null || row.type !== 'expr') {
    return { kind, ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret: freedSpot(ref) };
  }
  const cells = rowArgs(row);
  if (cells.length === 1) {
    const death = tokenDeath(env, ref.path);
    return { kind, ops: death.ops, caret: death.caret };
  }
  // The cell splices out of the rebuilt expr in ONE place op with an explicit
  // result caret (the freed seam) — deleteAt's adjustRowCaret would leave a
  // node caret ON the expr row itself unchanged instead of landing on it.
  const node = {
    type: 'expr',
    cells: [...cells.slice(0, ref.index), ...cells.slice(ref.index + 1)],
  } as NodeJson;
  const to: Caret = freedSpot(ref);
  return { kind, ops: [{ op: 'place', node, at: replacePosOfRef(refOfPath(ref.path)), to }], caret: to };
}

/** D1: a deletion that empties a token removes the NODE — at an args cell the
 *  cell becomes the PENDING NULL (the glyph survives as dangling; the D2 rule
 *  deletes it next), at a fixed slot the □, at the root the empty formula. */
function tokenDeath(env: Envelope, path: Path, station?: Caret): BackspaceDecision {
  const ref = refOfPath(path);
  if (ref.at === 'slot') {
    const parent = nodeAt(env, ref.path);
    // K-17 fix round: emptying an mroot's index slot RESTORES the □
    // placeholder (index null + the mroot flag) — the slot caret keeps
    // resolving and the □ renders again; a plain null index would silently
    // turn the mroot into a square root and orphan the caret.
    if (parent !== null && parent.type === 'root' && ref.slot === 'index' && slotValue(parent, 'index') !== null) {
      const rebuilt = { ...(parent as unknown as Record<string, unknown>), index: null, mroot: true };
      const to: Caret = { kind: 'slot', path: ref.path, slot: 'index' };
      return {
        kind: 'token-death',
        ops: [{ op: 'place', node: rebuilt as NodeJson, at: replacePosOfRef(refOfPath(ref.path)), to }],
        caret: to,
      };
    }
  }
  if (ref.at !== 'cell') {
    return { kind: 'token-death', ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret: freedSpot(ref) };
  }
  const row = nodeAt(env, ref.path) as NodeJson;
  if (row.type === 'expr') {
    // Expr cells are never empty slots (the fromJSON boundary rejects null
    // cells), so the death splices the whole cell out — never a null-fill.
    return exprCellDeath(env, ref, 'token-death');
  }
  const cells = rowArgs(row).map((c, i) => (i === ref.index ? null : c));
  // OA-invisible-death: nulling the last visible cell of an implicit row kills
  // the whole invisible row chain in the SAME keypress (nothing visible →
  // nothing in the AST), cascading up while parents become all-null too.
  if (cells.length > 0 && cells.every((c) => c === null)) {
    const death = invisibleRowDeath(env, ref.path, ref.index);
    if (death !== null) return death;
  }
  // 2026-12-14 testlog flag seq 256 (owner ruling): a gap exists to guard an
  // illegal implicit seam; once the adjacent cell is deleted no illegal seam
  // remains, so in an IMPLICIT row a deletion leaving a single surviving cell
  // splices the null gap away in the SAME keypress — the survivor promotes to
  // the row's position (OA-promote-border landing). Explicit rows keep their
  // visible glyph and the pending-null state (OA-pending-null).
  if (rowIsImplicit(row) && cells.length > 1) {
    const survivors = cells.filter((c): c is NodeJson => c !== null);
    if (survivors.length === 1) {
      const rowRef = refOfPath(ref.path);
      const after = withRefSet(env, rowRef, survivors[0]);
      const facing: 'left' | 'right' = ref.index === 0 ? 'left' : 'right';
      const to = promoteLanding(after, rowRef, survivors[0], facing);
      return { kind: 'token-death', ops: [{ op: 'place', node: survivors[0], at: replacePosOfRef(rowRef), to }], caret: to };
    }
  }
  // 2026-12-13 testlog cluster 2 (rec-mxlw4ywv-0): in an IMPLICIT row the freed
  // caret lands at the gap's RIGHT-edge seam (index + 1) — since the Space-gap
  // chunk the pending null renders the red seam marker, so the left token's
  // right edge is the gap's LEFT edge, and the end seam paints at the marker's
  // right edge. The 2026-11-11 "after the 5" twin premise (rec-mwcm8ovm-0
  // family) died with the marker rendering.
  const freed: Caret = rowIsImplicit(row)
    ? { kind: 'row', path: ref.path, index: ref.index + 1 }
    : { kind: 'row', path: ref.path, index: ref.index };
  return { kind: 'token-death', ops: [{ op: 'place', node: rowClone(row, cells), at: replacePosOfRef(refOfPath(ref.path)), to: freed }], caret: freed };
}

/** One character leaves a num/sym/unit token at `drop`; the shortened
 *  replacement places in situ — the dot flag regenerates from the text
 *  (deleting the trailing dot clears it), the unit label re-validates per
 *  S-104: a still-known run stays attached, an unknown non-empty run reverts
 *  to the [value, symbol] pair (caret in the run), an empty run keeps the
 *  incomplete unit. An empty/unrepresentable remainder is the token death. */
function charDrop(env: Envelope, node: NodeJson, path: Path, drop: number, to: Caret, ctx: BsCtx): BackspaceDecision {
  const ref = refOfPath(path);
  if (node.type === 'num' || node.type === 'sym') {
    const text = tokenText(node);
    const next = text.slice(0, drop) + text.slice(drop + 1);
    if (next === '') return tokenDeath(env, path, to);
    const replacement = node.type === 'sym' ? symOf(next) : numFromText(next);
    if (replacement === null) return tokenDeath(env, path, to); // a bare `.` is unrepresentable
    return { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  if (node.type === 'unit') {
    const value = (node as { value: NodeJson | null }).value;
    const text = tokenText(node);
    const next = text.slice(0, drop) + text.slice(drop + 1);
    if (next === '') return unitStrip(env, path); // the emptied label kills the unit shape
    const re = unitRetype(value, next, ctx.units);
    if (!re.reverted) {
      return { kind: 'char', ops: [{ op: 'place', node: re.node, at: replacePosOfRef(ref), to }], caret: to };
    }
    const runTo: Caret = { kind: 'token', path: [...pathOfRef(ref), 1], index: drop };
    return { kind: 'char', ops: [{ op: 'place', node: re.node, at: replacePosOfRef(ref), to: runTo }], caret: runTo };
  }
  return noopDecision(to);
}

/** D3 in-token: everything left of the caret goes (text[index..) survives,
 *  the caret at offset 0); empty/unrepresentable remains are the token death. */
function ctrlLeftRun(env: Envelope, node: NodeJson, path: Path, index: number, ctx: BsCtx): BackspaceDecision {
  const ref = refOfPath(path);
  const to: Caret = { kind: 'token', path, index: 0 };
  if (node.type === 'sym' || node.type === 'num') {
    const rest = tokenText(node).slice(index);
    if (rest === '' || (node.type === 'num' && numFromText(rest) === null)) {
      return tokenDeath(env, path, to);
    }
    const replacement = node.type === 'sym' ? symOf(rest) : (numFromText(rest) as NodeJson);
    return { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  if (node.type === 'unit') {
    const value = (node as { value: NodeJson | null }).value;
    const rest = tokenText(node).slice(index);
    if (rest === '') return unitStrip(env, path); // the emptied label kills the unit shape
    const re = unitRetype(value, rest, ctx.units);
    if (!re.reverted) {
      return { kind: 'char', ops: [{ op: 'place', node: re.node, at: replacePosOfRef(ref), to }], caret: to };
    }
    const runTo: Caret = { kind: 'token', path: [...pathOfRef(ref), 1], index: 0 };
    return { kind: 'char', ops: [{ op: 'place', node: re.node, at: replacePosOfRef(ref), to: runTo }], caret: runTo };
  }
  return tokenDeath(env, path, to); // ctrl at a non-text token: the D4 pattern
}

// ——— sub labels (T9) ———

function subLabelChar(env: Envelope, node: NodeJson, path: Path, label: SubLabel, index: number, ctx: BsCtx): BackspaceDecision {
  const text = subLabelText(node, label);
  const drop = index - 1;
  const next = text.slice(0, drop) + text.slice(drop + 1);
  const ref = refOfPath(path);
  // OA-sub-label-empty (rec-mwesfxub-7, 2026-11-13): shrinking a label to the
  // EMPTY string is legal (the incomplete state — the script renders □ per
  // OA-sub-placeholder); only a shape-breaking NON-empty remainder no-ops.
  if (next !== '' && !subLabelShapeOk(label, next)) {
    return noopDecision({ kind: 'token', path, index, label }); // a shape-breaking shrink: silent no-op
  }
  const to: Caret = { kind: 'token', path, index: drop, label };
  const grown = subWithLabel(node, label, next);
  return { kind: 'char', ops: [{ op: 'place', node: grown, at: replacePosOfRef(ref), to }], caret: to };
}

/** The sub's empty-script death (S-102): the sub goes, the base survives as
 *  an ordinary symbol at the structure's position, caret at the promoted
 *  side. Both labels empty → outright death (nothing promotes). */
function subScriptUnwrap(env: Envelope, path: Path, node: NodeJson): BackspaceDecision {
  const base = (node as { base: string; sub: string }).base;
  const ref = refOfPath(path);
  if (base === '') {
    // The baseless sub dies with nothing promoted — pending-null at an args
    // cell (the B-18 class).
    return outrightDeath(env, path, 'unwrap');
  }
  const promoted = symOf(base);
  const after = withRefSet(env, ref, promoted);
  const to = spliceStation(after, ref, 'right'); // the script faced the right of the base
  return { kind: 'unwrap', ops: [{ op: 'place', node: promoted, at: replacePosOfRef(ref), to }], caret: to };
}

/** BS at a sub label's offset 0: the empty-script □ unwraps (S-102); the base
 *  label's left edge is the sub's before-station (D5 from a parent row);
 *  cross-label boundaries are silent no-ops (unruled). */
function subLabelAtStart(env: Envelope, node: NodeJson, path: Path, label: SubLabel, ctx: BsCtx): BackspaceDecision {
  const labels = node as { base: string; sub: string };
  if (label === 'sub' && labels.sub === '') return subScriptUnwrap(env, path, node);
  if (label === 'base' && labels.base === '') {
    // A baseless sub cannot keep content (the script is a modifier channel):
    // the structure dies, nothing promoted (the empty-template both-empty
    // case included) — pending-null at an args cell (the B-18 class).
    return outrightDeath(env, path, 'unwrap');
  }
  if (label === 'base') {
    // The sub's visual left edge: the before-station rules of its container.
    const ref = refOfPath(path);
    return ref.at === 'cell'
      ? rowSeam(env, ref.path, ref.index, { kind: 'node', path }, ctx)
      : noopDecision({ kind: 'node', path });
  }
  return noopDecision({ kind: 'token', path, index: 0, label }); // cross-label: unruled
}

// ——— the root's open glyph (the owner's B-18 live ruling) ———

/** BS at the RADICAND START — the first station inside a root, directly in
 *  front of its content: the radical glyph deletes (the group open-fence
 *  analog, D8/S-076's "including the opening parens" — the root's head IS
 *  the radical), the radicand promotes inline at the root's position, and
 *  the caret stays in front of the promoted content. The index label is a
 *  modifier channel and dies with the glyph (a bare □ radicand is D6's
 *  slot-station territory, not this path). One op. */
function rootStrip(env: Envelope, rootPath: Path, root: NodeJson, station: Caret): BackspaceDecision {
  const radicand = slotValue(root, 'radicand');
  if (radicand === null) return noopDecision(station);
  const ref = refOfPath(rootPath);
  const after = withRefSet(env, ref, radicand);
  const at = pathOfRef(ref);
  // A promoted ROW is entered at its first seam (in front of the row),
  // never a dive into its first cell (which reads as that cell's right
  // edge); a token lands at its offset 0, anything else at its entry.
  const to: Caret = isRowNode(radicand)
    ? { kind: 'row', path: at, index: 0 }
    : (entryStation(after, at, 'left') ?? { kind: 'node', path: at });
  return { kind: 'open-fence', ops: [{ op: 'place', node: radicand, at: replacePosOfRef(ref), to }], caret: to };
}

// ——— fenced containers (D7/D8) ———

/** A fenced container's close state flipped (the movable-paren model). */
const fenceFlip = (node: NodeJson, close: boolean): NodeJson =>
  node.type === 'group'
    ? groupJson((node as { child: NodeJson | null }).child, close)
    : fnJson((node as { name: string }).name, rowArgs(node), close);

/** BS at a station whose left-adjacent element is the group/fn at `path`:
 *  the movable `)` deletes first (close → false, the chain continues at the
 *  content's right edge), or — already open-ended — the chain descends into
 *  the content; the empty point takes the whole container (D7a/D9). */
function fencedTail(env: Envelope, path: Path, node: NodeJson, station: Caret, ctx: BsCtx): BackspaceDecision {
  const ref = refOfPath(path);
  const args = node.type === 'fn' ? rowArgs(node) : null;
  if (isClosed(node)) {
    const rebuilt = fenceFlip(node, false);
    const after = withRefSet(env, ref, rebuilt);
    const contentPath: Path =
      node.type === 'group' ? [...path, 'child'] : [...path, Math.max((args as (NodeJson | null)[]).length - 1, 0)];
    const fallback: Caret =
      node.type === 'group'
        ? { kind: 'slot', path, slot: 'child' }
        : { kind: 'row', path, index: Math.max((args as (NodeJson | null)[]).length - 1, 0) };
    const to = entryStation(after, contentPath, 'right') ?? fallback;
    return { kind: 'close-fence', ops: [{ op: 'place', node: rebuilt, at: replacePosOfRef(ref), to }], caret: to };
  }
  if (node.type === 'group') {
    const child = (node as { child: NodeJson | null }).child;
    return child === null ? containerDeath(env, path, station) : tail(env, [...path, 'child'], station, ctx);
  }
  const rowArgs_ = args as (NodeJson | null)[];
  if (rowArgs_.length > 1 && rowArgs_[rowArgs_.length - 1] === null) {
    // The trailing argument emptied (the chain reached it from behind, the
    // close already gone) — the owner's B-23 live ruling: no placeholder
    // beyond the first argument; the argument (and its comma) collapse.
    return argCollapse(env, path, rowArgs_.length - 1);
  }
  if (rowArgs_.length === 0 || rowArgs_[rowArgs_.length - 1] === null) {
    // The FIRST argument's □ (S-023 A): BS deletes the ENTIRE function.
    return containerDeath(env, path, station);
  }
  return tail(env, [...path, rowArgs_.length - 1], station, ctx);
}

/** The outright structure death (the B-14/B-26/B-18 class): at an args cell
 *  the freed spot is the PENDING NULL — only the dying node goes, the left
 *  neighbor keeps dangling; a one-cell remainder unwraps through the same
 *  tokenDeath placement; root/slot refs keep the plain deleteAt. One op. */
function outrightDeath(env: Envelope, path: Path, kind: BackspaceKind): BackspaceDecision {
  const death = tokenDeath(env, path);
  return { kind, ops: death.ops, caret: death.caret };
}

function containerDeath(env: Envelope, path: Path, station: Caret): BackspaceDecision {
  return outrightDeath(env, path, 'container-death');
}

/** OA-invisible-death (2026-11-11 micro-fix session, log rec-mwcb3stc-6):
 *  an implicit (glyph-less) row whose cells are ALL null renders nothing, so
 *  per the owner's ruling ("nothing visible → nothing in the AST") it must
 *  not persist. Walk UP from `rowPath` — whose cell `becameNull` is (or
 *  already is) null — while the parent row would become an all-null implicit
 *  row too; return the topmost such row's path (null when the row at `rowPath`
 *  stays visible). Explicit all-null rows keep their visible glyph and are
 *  NOT invisible (the glyphSplice death on BS stands there). */
function invisibleChainTop(env: Envelope, rowPath: Path, becameNull: number | null): Path | null {
  let path: Path = rowPath;
  let nullCell: number | null = becameNull;
  let top: Path | null = null;
  for (;;) {
    const row = nodeAt(env, path) as NodeJson | null;
    if (row === null || row.type !== 'op' || !rowIsImplicit(row)) break;
    const args = rowArgs(row);
    if (args.length === 0 || !args.every((c, i) => c === null || i === nullCell)) break;
    top = path;
    const ref = refOfPath(path);
    if (ref.at !== 'cell') break; // root/slot rows cannot climb further
    path = ref.path;
    nullCell = ref.index;
  }
  return top;
}

/** The death decision for an invisible row chain: the topmost all-null implicit
 *  row dies outright (pending-null at a parent cell per OA-pending-null, the □
 *  at a slot, the empty formula at the root) — one op, one undo unit. Null
 *  when nothing at `rowPath` is invisible. */
function invisibleRowDeath(env: Envelope, rowPath: Path, becameNull: number | null): BackspaceDecision | null {
  const top = invisibleChainTop(env, rowPath, becameNull);
  return top === null ? null : outrightDeath(env, top, 'glyph');
}

// ——— OA-seam-family (6): the illegal pair's gap is a deletable object ———

/** The gap between cells `i-1` and `i` of the implicit row at `rowPath` is a
 *  deletable object — only where the pair is ILLEGAL (num-num S-098,
 *  sym-before-X, fn/unit-before-X; a legal pair's single seam keeps the
 *  adjacent-characters D2/D1 mirror — no gap object exists there, the tree
 *  stands). The merge table: (num,num) → digit concatenation into ONE number
 *  (`5 5` → `55`, `5`+`0.5` → `50.5`, `5.`+`5` → `5.5`, `5`+`5.` → `55.`);
 *  (sym,num) → digit-glue into the name (`x 5` → `x5`); (sym,sym) → letter
 *  glue (`x y` → `xy`); glyph-glyph → the adjacent-glyph row state
 *  (`+ *` → `+*`, the S-001 typing shape). The merge guard — the deletion
 *  fires IFF the merge lands on a legal state, otherwise SILENT NO-OP (the
 *  red gap is undeletable there): (a) both sides decimal (the concatenation
 *  is not a number — numFromText refuses; a split number merges back exactly),
 *  (b) symbol + decimal number (the dot cannot join a name), (c) mixed pairs
 *  with no fusion and no legal multiply (sym|group, sym|structure,
 *  fn/unit|X, group|num — the merge target IS the refused implicit pair).
 *  One place op = one undo unit; the caret lands at the splice offset (the
 *  boundary position inside the merged token). Null when no merge applies. */
function gapMerge(env: Envelope, rowPath: Path, i: number): { readonly ops: readonly Op[]; readonly caret: Caret } | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !rowIsImplicit(row)) return null;
  const args = rowArgs(row);
  if (i <= 0 || i >= args.length) return null;
  const left = args[i - 1];
  const right = args[i];
  if (left === null || right === null || pairLegalJson(left, right)) return null;
  let merged: NodeJson | null = null;
  let tokenSplice: number | null = null; // caret: in-token offset inside the merged token
  let rowSplice: number | null = null; // caret: row seam inside the merged row
  if (left.type === 'num' && right.type === 'num') {
    merged = numFromText(tokenText(left) + tokenText(right)); // null = guard (a)
    tokenSplice = tokenText(left).length;
  } else if (left.type === 'sym' && right.type === 'num') {
    if (tokenText(right).includes('.')) return null; // guard (b)
    merged = symOf(tokenText(left) + tokenText(right));
    tokenSplice = tokenText(left).length;
  } else if (left.type === 'sym' && right.type === 'sym') {
    merged = symOf(tokenText(left) + tokenText(right));
    tokenSplice = tokenText(left).length;
  } else if (left.type === 'op' && right.type === 'op') {
    // glyph-glyph: the left glyph row's trailing pending cell takes the right
    // one — the adjacent-glyph state typing would produce (`+*`)
    const largs = rowArgs(left);
    if (largs.length === 0 || largs[largs.length - 1] !== null) return null; // guard (c)
    merged = rowClone(left, [...largs.slice(0, -1), right]);
    rowSplice = largs.length - 1;
  } else {
    return null; // guard (c): no fusion — the merge target is the refused pair
  }
  if (merged === null) return null;
  const cells = [...args.slice(0, i - 1), merged, ...args.slice(i + 1)];
  const ref = refOfPath(rowPath);
  const promoted = cells.length === 1;
  const node = promoted ? merged : rowClone(row, cells);
  const mergedPath = promoted ? pathOfRef(ref) : [...rowPath, i - 1];
  const to: Caret =
    rowSplice !== null
      ? { kind: 'row', path: mergedPath, index: rowSplice }
      : { kind: 'token', path: mergedPath, index: tokenSplice as number };
  return { ops: [{ op: 'place', node, at: replacePosOfRef(ref), to }], caret: to };
}

// ——— A4: the assign's `=` glyph is a BINDING glyph (2026-11-11) ———
//
// Ruling A4: BS/Del at the `=` glyph removes the glyph; the lhs and rhs
// content splice back together into ONE plain row at the assign's position
// (the insertion undone; the one undo unit per A1 covers it). The trigger
// stations are the rhs start (BS — A3: "BS at an RHS start/□ = the A4 glyph
// rule": the rhs □ slot caret, the rhs content's left-edge stations — token
// offset 0, row seam 0, the slot-boundary left flank) and the lhs end (the
// forward-Del mirror). Splice semantics — the `=` junction is always a GAP,
// never an operator (rec-mwcq61uh-0: an explicit op-row side must NOT absorb
// the other side as a cell — that manufactures a `+` where the `=` was): an
// explicit op-row side pairs its EDGE cell with the other side, nested in
// place (`add(a,b)=c` → `add(a, mul(b,c) implicit)`); two implicit same-op
// rows concatenate and a lone implicit row absorbs the other side as a cell
// (their junction is already an implicit seam); two non-row sides fuse per
// the OA-seam-family merge table (num-num digit concatenation, sym-num
// digit-glue, sym-sym letter glue) and otherwise bond into an implicit pair
// (unconditional — A4 removes the glyph, the pair stores and renders with its
// seam marker if illegal); one empty side promotes the other; both empty →
// outright death. One place op = one undo unit. Judgment call (announced):
// BS at the lhs □ takes the same A4 splice — with one side empty the splice
// coincides with the D6 unwrap-promote.

/** Where the splice caret lands inside the spliced payload. */
type AssignSplice =
  | { readonly kind: 'token'; readonly offset: number }
  | { readonly kind: 'seam'; readonly index: number }
  | { readonly kind: 'pair'; readonly at: readonly number[] } // the junction pair's path inside the spliced node
  | { readonly kind: 'side'; readonly facing: 'left' | 'right' };

/** An op row that can absorb another side as cell(s) (not unary/pow — their
 *  arities are contract-bounded). */
const extendableRow = (node: NodeJson): boolean => {
  if (node.type !== 'op') return false;
  const op = (node as { op: string }).op;
  return op !== 'pow' && op !== 'unaryMinus' && op !== 'unaryPlus';
};

/** Splice the assign's two sides into one plain row (or null when both are
 *  empty). Returns the payload plus where the splice caret lands. */
function spliceAssignSides(
  lhs: NodeJson | null,
  rhs: NodeJson | null,
): { readonly node: NodeJson; readonly splice: AssignSplice } | null {
  if (lhs === null && rhs === null) return null;
  if (lhs === null) return { node: rhs as NodeJson, splice: { kind: 'side', facing: 'left' } };
  if (rhs === null) return { node: lhs, splice: { kind: 'side', facing: 'right' } };
  if (extendableRow(lhs) && extendableRow(rhs) &&
      rowIsImplicit(lhs) && rowIsImplicit(rhs) &&
      (lhs as { op: string }).op === (rhs as { op: string }).op) {
    const largs = rowArgs(lhs);
    return { node: rowClone(lhs, [...largs, ...rowArgs(rhs)]), splice: { kind: 'seam', index: largs.length } };
  }
  if (extendableRow(lhs) && !rowIsImplicit(lhs)) {
    // an explicit op-row: the junction pairs its EDGE cell with the other side
    const largs = rowArgs(lhs);
    const last = largs[largs.length - 1];
    if (largs.length >= 2 && last !== null) {
      // HARD RULE (2026-12-13): the pair's right side is a single node — an
      // explicit non-multiply rhs row pairs its FIRST cell; its remaining
      // cells splice in after the pair (never an unfenced row operand).
      if (extendableRow(rhs) && !rowIsImplicit(rhs) && rowArgs(rhs).length >= 2 && rowArgs(rhs)[0] !== null) {
        const rargs = rowArgs(rhs);
        return {
          node: rowClone(lhs, [...largs.slice(0, -1), implicitPair(last, rargs[0] as NodeJson), ...rargs.slice(1)]),
          splice: { kind: 'pair', at: [largs.length - 1] },
        };
      }
      return {
        node: rowClone(lhs, [...largs.slice(0, -1), implicitPair(last, rhs)]),
        splice: { kind: 'pair', at: [largs.length - 1] },
      };
    }
    return { node: implicitPair(lhs, rhs), splice: { kind: 'pair', at: [] } };
  }
  if (extendableRow(rhs) && !rowIsImplicit(rhs)) {
    const rargs = rowArgs(rhs);
    if (rargs.length >= 2 && rargs[0] !== null) {
      return {
        node: rowClone(rhs, [implicitPair(lhs, rargs[0] as NodeJson), ...rargs.slice(1)]),
        splice: { kind: 'pair', at: [0] },
      };
    }
    return { node: implicitPair(lhs, rhs), splice: { kind: 'pair', at: [] } };
  }
  if (extendableRow(lhs)) {
    const largs = rowArgs(lhs);
    // HARD RULE (2026-12-13): an explicit non-multiply rhs row never lands as
    // an absorb cell — the lhs edge cell pairs with the rhs's FIRST cell, the
    // rhs's remaining cells follow the pair.
    if (extendableRow(rhs) && !rowIsImplicit(rhs) && rowArgs(rhs).length >= 2 && rowArgs(rhs)[0] !== null && largs.length >= 2 && largs[largs.length - 1] !== null) {
      const rargs = rowArgs(rhs);
      const last = largs[largs.length - 1];
      return {
        node: rowClone(lhs, [...largs.slice(0, -1), implicitPair(last as NodeJson, rargs[0] as NodeJson), ...rargs.slice(1)]),
        splice: { kind: 'pair', at: [largs.length - 1] },
      };
    }
    return { node: rowClone(lhs, [...largs, rhs]), splice: { kind: 'seam', index: largs.length } };
  }
  if (extendableRow(rhs)) {
    return { node: rowClone(rhs, [lhs, ...rowArgs(rhs)]), splice: { kind: 'seam', index: 0 } };
  }
  // Two plain nodes: the OA-seam-family merge table's fusion, else an
  // implicit pair (storable either way; the glyph removal is unconditional).
  if (lhs.type === 'num' && rhs.type === 'num') {
    const merged = numFromText(tokenText(lhs) + tokenText(rhs));
    if (merged !== null) return { node: merged, splice: { kind: 'token', offset: tokenText(lhs).length } };
  } else if (lhs.type === 'sym' && rhs.type === 'num' && !tokenText(rhs).includes('.')) {
    return { node: symOf(tokenText(lhs) + tokenText(rhs)), splice: { kind: 'token', offset: tokenText(lhs).length } };
  } else if (lhs.type === 'sym' && rhs.type === 'sym') {
    return { node: symOf(tokenText(lhs) + tokenText(rhs)), splice: { kind: 'token', offset: tokenText(lhs).length } };
  }
  return { node: implicitPair(lhs, rhs), splice: { kind: 'pair', at: [] } };
}

/** A4: remove the assign's `=` glyph, splicing lhs+rhs into one plain row at
 *  the assign's position. One place op = one undo unit. */
function assignGlyphDelete(env: Envelope, assignPath: Path, station: Caret): BackspaceDecision {
  const node = nodeAt(env, assignPath) as NodeJson;
  const spliced = spliceAssignSides(slotValue(node, 'lhs'), slotValue(node, 'rhs'));
  const ref = refOfPath(assignPath);
  if (spliced === null) return outrightDeath(env, assignPath, 'glyph'); // both slots empty: outright death
  const after = withRefSet(env, ref, spliced.node);
  const contentPath = pathOfRef(ref);
  let to: Caret;
  switch (spliced.splice.kind) {
    case 'token':
      to = { kind: 'token', path: contentPath, index: spliced.splice.offset };
      break;
    case 'seam':
      to = { kind: 'row', path: contentPath, index: spliced.splice.index };
      break;
    case 'pair': {
      // the glyphBond landing: the RIGHT edge of the new implicit gap
      const at = spliced.splice.at;
      const pairNode = at.length === 0 ? spliced.node : rowArgs(spliced.node)[at[0]] as NodeJson;
      const right = rowArgs(pairNode)[1] ?? null;
      to = right !== null && isTokenNode(right)
        ? { kind: 'token', path: [...contentPath, ...at, 1], index: 0 }
        : { kind: 'row', path: [...contentPath, ...at], index: 1 };
      break;
    }
    case 'side':
      to = spliceStation(after, ref, spliced.splice.facing);
      break;
  }
  return { kind: 'glyph', ops: [{ op: 'place', node: spliced.node, at: replacePosOfRef(ref), to }], caret: to };
}

/** The A4 forward mirror as a DeleteDecision. */
function assignGlyphDeleteFwd(env: Envelope, assignPath: Path, caret: Caret): DeleteDecision {
  const d = assignGlyphDelete(env, assignPath, caret);
  return { kind: 'glyph', ops: d.ops, caret: d.caret };
}

/** True when `caret` stands at the assign's rhs-start glyph zone (BS's A4
 *  trigger): the rhs slot is the caret's addressed slot of an assign parent. */
const atAssignRhsStart = (env: Envelope, caret: Caret): Path | null => {
  if (caret.kind !== 'slot' && caret.kind !== 'token' && caret.kind !== 'row' && caret.kind !== 'node') return null;
  const path = (caret as { path: Path }).path;
  const ref = refOfPath(path);
  if (ref.at !== 'slot' || ref.slot !== 'rhs') return null;
  const parent = nodeAt(env, ref.path);
  return parent !== null && parent.type === 'assign' ? ref.path : null;
};

/** True when `caret` stands at the assign's lhs-end glyph zone (Del's A4
 *  mirror): the caret addresses the lhs slot of an assign parent at its END
 *  (a token's in-token end, a row's end seam, a container's right flank). */
const atAssignLhsEnd = (env: Envelope, caret: Caret): Path | null => {
  if (caret.kind !== 'token' && caret.kind !== 'row' && caret.kind !== 'node') return null;
  const path = (caret as { path: Path }).path;
  const ref = refOfPath(path);
  if (ref.at !== 'slot' || ref.slot !== 'lhs') return null;
  const parent = nodeAt(env, ref.path);
  if (parent === null || parent.type !== 'assign') return null;
  const lhs = slotValue(parent, 'lhs');
  if (lhs === null) return null; // the lhs □ itself: Del keeps the named no-op
  if (caret.kind === 'token' && caret.index === tokenText(lhs).length && isTokenNode(lhs)) return ref.path;
  if (caret.kind === 'row' && caret.path.length === ref.path.length + 1) {
    const row = nodeAt(env, caret.path);
    if (row !== null && isRowNode(row) && caret.index >= rowArgs(row).length) return ref.path;
  }
  if (caret.kind === 'node' && caret.side === 'right') return ref.path;
  return null;
};

// ——— D2 glyph / open fence / head ———

/** D2/S-077 (the owner's B-15 live ruling): the BINDING glyph between two
 *  filled cells deletes — the operands bond into their own implicit
 *  juxtaposition pair at the left cell's position (`x + frac` → the pair
 *  `x·frac`); a two-cell row unwraps to the pair at the row's position. The
 *  One op. B-33 (2) (2026-11-10) had the caret rest at the LEFT operand's
 *  right edge — SUPERSEDED by the dogfood cluster 2026-11-11 (rec-mwcmhuyq-2):
 *  now that OA-seam-family makes the pair's two gap edges distinct stations,
 *  the caret rests at the RIGHT edge of the new implicit gap (the right cell's
 *  offset 0 for a token, the row seam for a container). */
function glyphBond(env: Envelope, rowPath: Path, left: number): BackspaceDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  const args = rowArgs(row);
  const ref = refOfPath(rowPath);
  const bond = implicitPair(args[left] as NodeJson, args[left + 1] as NodeJson);
  const cells = [...args.slice(0, left), bond, ...args.slice(left + 2)];
  const promoted = cells.length === 1;
  const node = promoted ? bond : rowClone(row, cells);
  const bondPath = promoted ? pathOfRef(ref) : [...rowPath, left];
  // Dogfood cluster 2026-11-11 (rec-mwcmhuyq-2; supersedes B-33 (2)'s left-edge
  // landing now that the pair's two gap edges are distinct stations): the caret
  // rests at the RIGHT edge of the new implicit gap — the right cell's offset 0
  // for a token, the row seam for a container.
  const bondRight = rowArgs(bond)[1] ?? null;
  const to: Caret =
    bondRight !== null && isTokenNode(bondRight)
      ? { kind: 'token', path: [...bondPath, 1], index: 0 }
      : { kind: 'row', path: bondPath, index: 1 };
  return { kind: 'glyph', ops: [{ op: 'place', node, at: replacePosOfRef(ref), to }], caret: to };
}

/** D2/S-066 A: a dangling operator glyph deletes — its pending cell splices
 *  away; a one-cell remainder unwraps into that cell (caret at the promoted
 *  content's right side); nothing left kills the row. One op. */
function glyphSplice(env: Envelope, rowPath: Path, nullIndex: number, station: Caret, facing: 'left' | 'right' = 'right'): BackspaceDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  const args = rowArgs(row);
  const ref = refOfPath(rowPath);
  const cells = args.filter((_, i) => i !== nullIndex);
  if (cells.length === 0 || (cells.length === 1 && cells[0] === null)) {
    // Nothing visible remains (the fresh glyph template, an all-null row):
    // the row dies with its glyph — pending-null at an args cell (the B-18
    // class); root/slot rows keep the plain removal.
    return outrightDeath(env, rowPath, 'glyph');
  }
  if (cells.length === 1 && cells[0] !== null) {
    const after = withRefSet(env, ref, cells[0]);
    const to = promoteLanding(after, ref, cells[0], facing);
    return { kind: 'glyph', ops: [{ op: 'place', node: cells[0], at: replacePosOfRef(ref), to }], caret: to };
  }
  const to: Caret = { kind: 'row', path: rowPath, index: Math.min(nullIndex, cells.length) };
  const node = rowClone(row, cells);
  const after = withRefSet(env, ref, node);
  // 4b-1 (OA-visual-trumps): the freed spot's canonical state — the
  // following cell's left entry when one stands there (its offset 0 for
  // tokens; the row end keeps the last cell's right entry) — never a raw
  // seam that paints where the neighbor token's own offset already does.
  const land = spliceLand(after, rowPath, Math.min(nullIndex, cells.length)) ?? to;
  return { kind: 'glyph', ops: [{ op: 'place', node, at: replacePosOfRef(ref), to: land }], caret: land };
}

/** The canonical rest state at the freed position after a pending-cell
 *  splice (4b-1): the cell at `index`'s left entry, or — at the row end —
 *  the row's own border station; null when neither resolves (a null cell
 *  or an empty row keeps its seam caret). */
function spliceLand(after: Envelope, rowPath: Path, index: number): Caret | null {
  const row = nodeAt(after, rowPath) as NodeJson | null;
  if (row === null || !isRowNode(row)) return null;
  const args = rowArgs(row);
  if (index < args.length) {
    return args[index] === null ? null : (entryStation(after, [...rowPath, index], 'left'));
  }
  if (args.length > 0 && args[args.length - 1] !== null) {
    // OA-promote-row-end (rec-mwe11hta-1, 2026-11-13 — the row-container
    // extension): at the row end the landing is the row's BORDER station —
    // a text-like end cell benches in-token (its end IS the row end), a
    // trailing structure keeps the seam behind it, never the structure's
    // content end (the radicand dive — the next BS must fire the D5
    // highlight from that seam, not peel the radicand char-wise).
    return (
      rowEndStation(after, rowPath, 'right', NAV_PROFILES) ??
      entryStation(after, [...rowPath, args.length - 1], 'right')
    );
  }
  return null;
}

/** The owner's B-23 live re-ruling: an empty fn argument BEYOND the first is
 *  no placeholder territory — BS collapses the argument cell WITH its
 *  separator (the comma goes, the remaining arguments close ranks:
 *  `sin(x,□)` → `sin(x)`), the caret at the removed cell's seam. One op.
 *  4b-1 (OA-visual-trumps): the freed comma zone collapses onto the
 *  canonical same-spot state — the following argument's left entry (its
 *  offset 0), the last argument's right entry at the row end. */
function argCollapse(env: Envelope, rowPath: Path, drop: number): BackspaceDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  const cells = rowArgs(row).filter((_, i) => i !== drop);
  const to: Caret = { kind: 'row', path: rowPath, index: Math.min(drop, cells.length) };
  const node = rowClone(row, cells);
  const after = withRefSet(env, refOfPath(rowPath), node);
  const land = spliceLand(after, rowPath, Math.min(drop, cells.length)) ?? to;
  return { kind: 'glyph', ops: [{ op: 'place', node, at: replacePosOfRef(refOfPath(rowPath)), to: land }], caret: land };
}

/** The landing station after an open-fence/head delete: content + close-fence
 *  promote as an implicit pair (caret at the pair's start seam — the open
 *  fence's former position); a lone content payload (close already gone)
 *  keeps the same visual position (the seam before the promoted cell, the
 *  content's left entry at root/slot). */
function payloadStartStation(after: Envelope, ref: Ref, payload: NodeJson): Caret {
  const pair = payload.type === 'op' && (payload as { implicit?: boolean }).implicit === true;
  if (!pair) {
    if (ref.at === 'cell') return { kind: 'row', path: ref.path, index: ref.index };
    const contentPath = pathOfRef(ref);
    return entryStation(after, contentPath, 'left') ?? { kind: 'node', path: contentPath };
  }
  // OA-visual-trumps twin collapse (consolidated cleanup): the pair's inner
  // start seam and the OUTER row seam before the payload cell paint at the
  // same spot — land on the outer seam, the canonical gap-before-cell state
  // (the `row [0] #0` vs `row [] #0` pair).
  if (ref.at === 'cell') return { kind: 'row', path: ref.path, index: ref.index };
  return { kind: 'row', path: pathOfRef(ref), index: 0 };
}

/** D7b (S-077): BS at the argument start deletes the entire ATOMIC head —
 *  content and closing paren survive: the args promote as glyph-less content
 *  and the close (if present) as a fence token after it, caret at the pair's
 *  start seam. */
function headDelete(env: Envelope, fnPath: Path, fn: NodeJson, station: Caret): BackspaceDecision {
  const args = rowArgs(fn);
  const ref = refOfPath(fnPath);
  const content =
    args.length === 1
      ? args[0]
      : args.length > 1
        ? ({ type: 'op', op: 'multiply', args: [...args], implicit: true } as NodeJson)
        : null;
  const close = isClosed(fn);
  if (content === null) {
    // No argument content stands: the head goes and only the close fence
    // token survives (nothing at close:false).
    if (!close) return containerDeath(env, fnPath, station);
    const to = freedSpot(ref);
    return { kind: 'open-fence', ops: [{ op: 'place', node: fenceToken, at: replacePosOfRef(ref), to }], caret: to };
  }
  const payload = close ? implicitPair(content, fenceToken) : (content as NodeJson);
  const after = withRefSet(env, ref, payload);
  const to = payloadStartStation(after, ref, payload);
  return { kind: 'open-fence', ops: [{ op: 'place', node: payload, at: replacePosOfRef(ref), to }], caret: to };
}

/** D8 (S-076): BS at a group's content start deletes the OPEN fence — the
 *  content promotes and the surviving close becomes a fence token. At the
 *  empty child the D9 whole-group death wins ("both fences in one stroke"). */
function openFenceDelete(env: Envelope, groupPath: Path, group: NodeJson, station: Caret): BackspaceDecision {
  const child = (group as { child: NodeJson | null }).child;
  const ref = refOfPath(groupPath);
  if (child === null) return containerDeath(env, groupPath, station);
  const payload = isClosed(group) ? implicitPair(child, fenceToken) : (child as NodeJson);
  const after = withRefSet(env, ref, payload);
  const to = payloadStartStation(after, ref, payload);
  return { kind: 'open-fence', ops: [{ op: 'place', node: payload, at: replacePosOfRef(ref), to }], caret: to };
}

// ——— the tail dispatch ———

/** The node at `path` is the left-adjacent VISUAL element of the BS station:
 *  dispatch by class — token surgery (D1), D5 for fenceless structures, the
 *  D7/D8 close-fence flip for closed containers (descending when
 *  open-ended), whole-fence deletion, and args-row edge transparency (the
 *  nested dangling glyph included). */
function tail(env: Envelope, path: Path, station: Caret, ctx: BsCtx): BackspaceDecision {
  const node = nodeAt(env, path) as NodeJson | null;
  if (node === null) return noopDecision(station);
  switch (node.type) {
    case 'num':
    case 'sym':
    case 'unit': {
      if (node.type === 'unit' && tokenText(node) === '') {
        // An empty granular label: the visible tail is the value.
        const value = (node as { value: NodeJson | null }).value;
        if (value === null) return containerDeath(env, path, station);
        return tail(env, [...path, 'value'], station, ctx);
      }
      if (tokenText(node) === '') return noopDecision(station); // nothing visible to take
      if (ctx.ctrl) return tokenDeath(env, path, station); // D3 word-delete at a gap
      return charDrop(env, node, path, tokenText(node).length - 1, station, ctx);
    }
    case 'sub':
    case 'frac':
    case 'pow':
    case 'root':
      return d5Gate(env, path, station, ctx);
    case 'op': {
      if ((node as { op: string }).op === 'pow') return d5Gate(env, path, station, ctx);
      const args = rowArgs(node);
      if (!rowIsImplicit(node) && args.length > 0 && args[args.length - 1] === null) {
        return glyphSplice(env, path, args.length - 1, station); // the nested dangling glyph
      }
      let idx = args.length - 1;
      while (idx >= 0 && args[idx] === null) idx -= 1; // invisible nulls render nothing
      if (idx < 0) {
        // OA-invisible-death: an all-null IMPLICIT row renders nothing — it
        // dies (an explicit all-null row keeps its visible glyph: the no-op
        // stands there).
        return invisibleRowDeath(env, path, null) ?? noopDecision(station);
      }
      return tail(env, [...path, idx], station, ctx);
    }
    case 'group':
    case 'fn':
      return fencedTail(env, path, node, station, ctx);
    case 'assign': {
      // BS with the assign as the left-adjacent visual element descends into
      // its rhs; an empty rhs takes the A4 glyph rule (the rhs □ reading).
      const rhs = slotValue(node, 'rhs');
      if (rhs === null) return assignGlyphDelete(env, path, station);
      return tail(env, [...path, 'rhs'], station, ctx);
    }
    case 'fence': {
      const ref = refOfPath(path);
      return { kind: 'token-death', ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret: freedSpot(ref) };
    }
    case 'glyph': {
      // A flat glyph cell (an expr row cell) dies whole — the expr analog of
      // the fence-token death: one deleteAt splice, never a char peel, never
      // a manufacturing splice (2026-12-15 rework, chunk 3).
      const ref = refOfPath(path);
      if (ref.at !== 'cell') return noopDecision(station); // unreachable: glyphs live only as expr cells
      return exprCellDeath(env, ref, 'glyph');
    }
    case 'expr': {
      // The expr as the left-adjacent element of a parent row seam, or a node
      // caret on the expr itself: transparent at its right edge — descend to
      // the last cell; an empty expr (renders nothing) dies whole.
      const args = rowArgs(node);
      if (args.length === 0) return tokenDeath(env, path, station);
      return tail(env, [...path, args.length - 1], station, ctx);
    }
    default:
      return noopDecision(station);
  }
}

// ——— row stations (the N2 shared gap) ———

/** BS at args-row station `index` of the op/fn row at `rowPath` (also the
 *  dispatch target of node-on-token / token-at-0 left edges). */
function rowSeam(env: Envelope, rowPath: Path, index: number, station: Caret, ctx: BsCtx): BackspaceDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  const args = rowArgs(row);
  // OA-invisible-death: BS on an all-null implicit row (it renders nothing)
  // kills the invisible row chain outright instead of no-op'ing.
  if (row.type === 'op' && rowIsImplicit(row) && args.length > 0 && args.every((c) => c === null)) {
    const death = invisibleRowDeath(env, rowPath, null);
    if (death !== null) return death;
  }
  // An expr's flat row (2026-12-15 rework, chunk 3): the seam's
  // left-adjacent CELL is the deletable object — char-wise inside text
  // cells, whole-cell for glyphs, the structure rules (D5/D6/D7) for
  // structure cells. No gap objects, no glyph bonds, no pending nulls: the
  // v1 manufacturing rules below never fire on expr rows. At the row start
  // a cell-hosted expr defers to the parent row's seam at its cell (the
  // stationLeftOf twin station); a root/slot expr falls through to the
  // shared region-start rules.
  if (row.type === 'expr') {
    if (index > 0) return tail(env, [...rowPath, index - 1], station, ctx);
    const ref = refOfPath(rowPath);
    if (ref.at === 'cell') return rowSeam(env, ref.path, ref.index, station, ctx);
  }
  const fn = row.type === 'fn';
  const atEnd = index >= args.length;

  // OA-seam-family (6): BS at the right-edge station of an ILLEGAL pair's gap
  // deletes the gap (the merge) — partially supersedes the D2 left-consume at
  // the two-station juxtaposition seams. A LEGAL pair's seam keeps the
  // adjacent-characters rule (falls through to the tail below). The merge
  // guard: refusal classes are silent no-ops (the red gap is undeletable).
  if (
    row.type === 'op' && rowIsImplicit(row) && !atEnd && index > 0 &&
    args[index - 1] !== null && args[index] !== null &&
    !pairLegalJson(args[index - 1] as NodeJson, args[index] as NodeJson)
  ) {
    const merge = gapMerge(env, rowPath, index);
    return merge !== null ? { kind: 'gap', ops: merge.ops, caret: merge.caret } : noopDecision(station);
  }

  // D7b: the argument start. With an EMPTY first argument the □ reading wins
  // (S-023 A — "the empty-arg chain is explicitly unchanged"); the head swap
  // needs argument content to survive (the ruled example carries `a+b`).
  if (fn && index === 0) {
    return args.length > 0 && args[0] === null ? containerDeath(env, rowPath, station) : headDelete(env, rowPath, row, station);
  }

  // Dangling-glyph rules (D2/S-066 A): the station's nearest visible left
  // element is an operator glyph pending its operand. Implicit rows render
  // no glyphs; fn arg cells are □-territory (handled above/at the entry).
  if (!fn && !rowIsImplicit(row)) {
    if (index > 0 && index < args.length && args[index] === null) {
      return glyphSplice(env, rowPath, index, station); // a caret inside a pending cell: after its glyph
    }
    if (atEnd && args.length > 0 && args[args.length - 1] === null) {
      return glyphSplice(env, rowPath, args.length - 1, station); // the trailing pending cell
    }
    if (index > 0 && index < args.length && args[index] !== null && args[index - 1] === null) {
      return glyphSplice(env, rowPath, index - 1, station); // a glyph right after a pending cell
    }
    if (index === 0 && args.length > 0 && isExplicitUnaryOp(row)) {
      // 2026-12-14 testlog flag seq 345: the unary row's LEAD GLYPH stands left
      // of the row-start seam (`(−|□)` paints after the `-`), so BS there takes
      // the glyph — never the group's open fence. Pending operand: the glyph
      // splices away with its cell (the row dies); filled operand: the glyph
      // goes and the operand promotes at the row's spot.
      if (args[0] === null) return glyphSplice(env, rowPath, 0, station, 'left');
      const ref = refOfPath(rowPath);
      const after = withRefSet(env, ref, args[0] as NodeJson);
      const to = promoteLanding(after, ref, args[0] as NodeJson, 'left');
      return { kind: 'glyph', ops: [{ op: 'place', node: args[0] as NodeJson, at: replacePosOfRef(ref), to }], caret: to };
    }
  }

  // The binding glyph at the station (D2/S-077 + the owner's B-15 ruling):
  // both cells around the glyph are filled — the glyph deletes, the cells
  // bond into an implicit pair. NO before-shadow highlight: the gap before
  // a structure (or a fn/group/token) takes the ordinary gap rules.
  if (!fn && !rowIsImplicit(row) && index > 0 && index < args.length &&
      args[index - 1] !== null && args[index] !== null) {
    return glyphBond(env, rowPath, index - 1);
  }

  // 2026-12-13 testlog cluster (rec-mxls1ktq-3): in an IMPLICIT (glyph-less)
  // row the pending null cell is itself the deletable gap object — BS at
  // EITHER of the seam's facing edges splices the null away through the same
  // machinery as the explicit rows above (glyphSplice: splice / one-cell unwrap
  // / landing): the left edge (the caret in the null cell, args[index] ===
  // null), the right edge (args[index-1] === null — rec-mxlw4ywv-0, where
  // the freed caret lands since the gap renders the red marker), or the row
  // end behind a trailing null.
  if (row.type === 'op' && rowIsImplicit(row) && index > 0) {
    const nullIndex = atEnd
      ? (args[args.length - 1] === null ? args.length - 1 : -1)
      : (args[index] === null ? index : args[index - 1] === null ? index - 1 : -1);
    if (nullIndex >= 0) {
      const d = glyphSplice(env, rowPath, nullIndex, station);
      return { ...d, kind: 'gap' };
    }
  }

  // An empty fn argument left of the seam: the argument cell (and its comma)
  // collapse (the argCollapse helper — the owner's B-23 ruling).
  if (fn && index > 0 && args[index - 1] === null) {
    return argCollapse(env, rowPath, index - 1);
  }

  if (index === 0) {
    // Row start: nothing stands left — except the content start of a GROUP's
    // inlined child row reaches the group's open fence (D8/S-076), and the
    // RADICAND's start strips the root glyph (the owner's B-18 live ruling:
    // the radical is the container's opening fence, the group's analog).
    const ref = refOfPath(rowPath);
    if (ref.at === 'slot') {
      const parent = nodeAt(env, ref.path) as NodeJson;
      if (ref.slot === 'child' && parent.type === 'group') return openFenceDelete(env, ref.path, parent, station);
      if (ref.slot === 'radicand' && parent.type === 'root') return rootStrip(env, ref.path, parent, station);
      // A4: the rhs row's start seam is the glyph zone right of the `=`.
      if (ref.slot === 'rhs' && parent.type === 'assign') return assignGlyphDelete(env, ref.path, station);
    }
    // OA-sinarg-merge (ruled 2026-11-10): the function-argument start station
    // (right after the open paren) and the row seam painting at the same spot
    // are ONE station — the D7b trigger extends to the arg-content-start
    // landing (e.g. `token [0,0] @0` inside a row-valued first argument):
    // BS there acts exactly as the fn's own row seam (`sin(|a+b)`), no
    // silent no-op.
    if (ref.at === 'cell' && ref.index === 0) {
      const parent = nodeAt(env, ref.path) as NodeJson | null;
      if (parent !== null && parent.type === 'fn') return rowSeam(env, ref.path, 0, station, ctx);
    }
    return noopDecision(station); // D4 pattern (region start)
  }
  if (args[index - 1] === undefined || args[index - 1] === null) {
    return noopDecision(station); // an invisible gap with no glyph to its left
  }
  return tail(env, [...rowPath, index - 1], station, ctx);
}

// ——— caret-kind entries ———

function stationLeftOf(env: Envelope, caret: Caret, ctx: BsCtx): BackspaceDecision {
  // The caret sits at a content start with nothing of its own to take.
  const path = (caret as { path?: Path }).path ?? [];
  const ref = refOfPath(path);
  if (ref.at === 'cell') return rowSeam(env, ref.path, ref.index, caret, ctx);
  if (ref.at === 'slot') {
    const parent = nodeAt(env, ref.path) as NodeJson;
    if (parent.type === 'group' && ref.slot === 'child') {
      // D8/S-076: the group's content start — the open fence (or the whole
      // group at the empty child).
      return openFenceDelete(env, ref.path, parent, caret);
    }
    if (parent.type === 'root' && ref.slot === 'radicand') {
      // The owner's B-18 live ruling: the RADICAND start strips the root
      // glyph — the radicand promotes inline, caret still in front of it.
      return rootStrip(env, ref.path, parent, caret);
    }
    if (parent.type === 'assign' && ref.slot === 'rhs') {
      // A4 (2026-11-11): BS at the rhs start (a token's offset 0 landing
      // here) is the `=` glyph zone — the glyph rule fires.
      return assignGlyphDelete(env, ref.path, caret);
    }
    if (parent.type === 'pow' && ref.slot === 'base') {
      // 2026-12-13 testlog cluster 2 (rec-mxlw8pmu-1): the base token's
      // offset-0 edge (this function is only reached at a content start) is
      // the pixel twin of the pow cell's left seam — BS there fires the row
      // seam's rule (the binding glyph / gap), not a noop. Guards: bare-token
      // base, cell-ref pow only.
      const base = slotValue(parent, 'base');
      const powRef = refOfPath(ref.path);
      if (base !== null && isTokenNode(base) && powRef.at === 'cell') {
        return rowSeam(env, powRef.path, powRef.index, caret, ctx);
      }
    }
  }
  return noopDecision(caret); // D4 pattern (region start)
}

function tokenStation(env: Envelope, caret: Extract<Caret, { kind: 'token' }>, ctx: BsCtx): BackspaceDecision {
  const node = nodeAt(env, caret.path) as NodeJson;
  if (node.type === 'sub') {
    if (caret.label === undefined) return noopDecision(caret);
    if (caret.index > 0) return subLabelChar(env, node, caret.path, caret.label, caret.index, ctx);
    return subLabelAtStart(env, node, caret.path, caret.label, ctx);
  }
  if (caret.index > 0) {
    if (ctx.ctrl) return ctrlLeftRun(env, node, caret.path, caret.index, ctx);
    const to: Caret = { kind: 'token', path: caret.path, index: caret.index - 1 };
    return charDrop(env, node, caret.path, caret.index - 1, to, ctx);
  }
  // OA-unit-single-seam: the label's offset 0 IS the one value/label seam —
  // BS there peels the VALUE's last character (the character left of the
  // caret at `50|mm`), never the row rules.
  if (node.type === 'unit') {
    const value = slotValue(node, 'value');
    if (value !== null && isTokenNode(value) && tokenText(value).length > 0) {
      const vlen = tokenText(value).length;
      const to: Caret = { kind: 'token', path: [...caret.path, 'value'], index: vlen - 1 };
      return charDrop(env, value, [...caret.path, 'value'], vlen - 1, to, ctx);
    }
  }
  return stationLeftOf(env, caret, ctx);
}

function nodeStation(env: Envelope, caret: Extract<Caret, { kind: 'node' }>, ctx: BsCtx): BackspaceDecision {
  const node = nodeAt(env, caret.path) as NodeJson;
  const to: Caret = { kind: 'node', path: caret.path };
  if (caret.side !== undefined) {
    // The flank/border stations of a whole container (4a at lone roots,
    // 4b-1 OA-flank-stations mid-row): BS from the AFTER-station fires D5
    // for a fenceless 2D structure (highlight, then delete WITH content —
    // S-109/D5, the subscript included) and removes the movable closing
    // fence for a fenced container (OA-fence-flank: `1/(a+b)|` + BS →
    // `1/(a+b` — the two spots collapse once the fence is gone). The
    // BEFORE-station takes the ORDINARY left-consume rules (D2 — the
    // binding-glyph delete at a glyph zone; the owner's example: nothing
    // to its left at a bare region = the D4 no-op, as it behaves now).
    if (caret.side === 'left') {
      const ref = refOfPath(caret.path);
      if (ref.at === 'cell') return rowSeam(env, ref.path, ref.index, caret, ctx);
      // A4: the left flank of the rhs content (the slot-boundary station in
      // front of the rhs) is the glyph zone right of the `=`.
      const assignPath = atAssignRhsStart(env, caret);
      if (assignPath !== null) return assignGlyphDelete(env, assignPath, caret);
      return noopDecision(caret);
    }
    switch (node.type) {
      case 'frac':
      case 'pow':
      case 'root':
      case 'sub':
        return d5Gate(env, caret.path, caret, ctx);
      case 'group':
      case 'fn':
        return fencedTail(env, caret.path, node, caret, ctx);
      case 'op':
        if ((node as { op: string }).op === 'pow') return d5Gate(env, caret.path, caret, ctx); // op-pow renders as a 2D power
        return noopDecision(caret);
      default:
        return noopDecision(caret);
    }
  }
  switch (node.type) {
    case 'num':
    case 'sym':
    case 'unit': {
      // The node caret on a leaf reads as the token's right edge (D1/D3).
      if (ctx.ctrl) return tokenDeath(env, caret.path, to);
      if (node.type === 'unit' && tokenText(node) === '') {
        const value = (node as { value: NodeJson | null }).value;
        if (value === null) return containerDeath(env, caret.path, caret);
        return tail(env, [...caret.path, 'value'], caret, ctx);
      }
      if (tokenText(node) === '') return tokenDeath(env, caret.path, to);
      return charDrop(env, node, caret.path, tokenText(node).length - 1, to, ctx);
    }
    case 'fence': {
      const ref = refOfPath(caret.path);
      return { kind: 'token-death', ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret: freedSpot(ref) };
    }
    case 'op':
      if ((node as { op: string }).op === 'pow') return d5Gate(env, caret.path, caret, ctx); // op-pow renders as a 2D power
      return rowSeam(env, caret.path, rowArgs(node).length, caret, ctx);
    case 'group':
    case 'fn':
    case 'sub':
    case 'frac':
    case 'pow':
    case 'root':
    case 'assign':
    case 'expr': // a node caret on the expr reads as its end seam — tail descends to the last cell
    case 'glyph': // a node caret on a glyph cell deletes the cell whole
      return tail(env, caret.path, caret, ctx);
    default:
      return noopDecision(caret);
  }
}

function slotStation(env: Envelope, caret: Extract<Caret, { kind: 'slot' }>): BackspaceDecision {
  const parent = nodeAt(env, caret.path) as NodeJson;
  switch (parent.type) {
    case 'group':
      // D9 (S-079 A, S-103): BS at `(|□)` deletes the ENTIRE group — both
      // fences in one stroke, regardless of the close state.
      return containerDeath(env, caret.path, caret);
    case 'unit':
      // A valueless unit has no ruled inner chain: the whole token goes.
      return containerDeath(env, caret.path, caret);
    case 'frac':
    case 'pow':
    case 'root':
      return unwrap(env, caret.path, parent, caret);
    case 'assign':
      // A4/A3: BS at either □ of an assign is the `=` glyph rule — the splice
      // with the other side empty coincides with the D6 unwrap-promote, and
      // both-empty is the outright death inside assignGlyphDelete.
      return assignGlyphDelete(env, caret.path, caret);
    default:
      return noopDecision(caret); // an unaddressed slot: D4 pattern
  }
}

/** D6/S-073/S-100–S-102: BS at a □ slot of a fenceless structure — the
 *  structure dies and the surviving sibling splices inline at its position,
 *  caret at the deleted slot's side of the promoted content; an empty
 *  sibling means outright death. */
function unwrap(env: Envelope, parentPath: Path, parent: NodeJson, station: Caret): BackspaceDecision {
  if (station.kind !== 'slot') return noopDecision(station);
  const slot = station.slot;
  const flow = slotsOf(parent); // declaration order == the ruled flow order (frac/pow/root)
  const siblingSlot = flow.find((s) => s !== slot) ?? null; // a two-slot structure: the one other slot
  const sibling = siblingSlot === null ? null : slotValue(parent, siblingSlot);
  const ref = refOfPath(parentPath);
  if (siblingSlot === null || sibling === null) {
    // The sibling slot does not exist or is empty too → outright death,
    // nothing promoted (S-073: "both slots empty → the structure dies") —
    // pending-null at an args cell (the owner's B-18 follow-up: x + sqrt(□)
    // → x+, ONLY the root structure dies).
    return outrightDeath(env, parentPath, 'unwrap');
  }
  const facing = SLOT_SIDE[slot] ?? 'left'; // the DELETED slot's geometric side (B-18)
  const after = withRefSet(env, ref, sibling);
  const to = spliceStation(after, ref, facing);
  return { kind: 'unwrap', ops: [{ op: 'place', node: sibling, at: replacePosOfRef(ref), to }], caret: to };
}

function rowStationEntry(env: Envelope, caret: Extract<Caret, { kind: 'row' }>, ctx: BsCtx): BackspaceDecision {
  const row = nodeAt(env, caret.path) as NodeJson | null;
  if (row === null || !isRowNode(row)) return noopDecision(caret);
  const args = rowArgs(row);
  if (row.type === 'fn' && caret.index < args.length && args[caret.index] === null) {
    // D7a (S-075, S-023 A): the FIRST argument's □ kills the ENTIRE function;
    // the owner's B-23 live re-ruling: an empty argument BEYOND the first
    // carries NO placeholder — it collapses WITH its comma instead.
    return caret.index === 0
      ? containerDeath(env, caret.path, caret)
      : argCollapse(env, caret.path, caret.index);
  }
  return rowSeam(env, caret.path, caret.index, caret, ctx);
}

// ——— decideBackspace / backspace ———

/**
 * The pure BS decision at `caret` in `env` (D1–D9): the rule kind, at most one
 * mechanical op, the caret afterward, and the D5 highlight target (kind
 * 'highlight' applies nothing — the controller arms the transient UI state).
 * Throws caret-invalid on an unresolvable caret. `opts.units` gates the S-104
 * label re-validation (the `backspace` wrapper derives it from the session).
 */
export function decideBackspace(env: Envelope, caret: Caret, opts: BackspaceOpts = {}): BackspaceDecision {
  if (!caretResolvesIn(env, caret)) {
    throw new EngineError('caret-invalid', `decideBackspace: caret does not resolve (${JSON.stringify(caret)})`);
  }
  const ctx: BsCtx = { ctrl: opts.ctrl === true, highlighted: opts.highlighted, units: opts.units ?? dfltUnits() };
  switch (caret.kind) {
    case 'empty':
      return noopDecision(caret); // D4 (S-078)
    case 'token':
      return tokenStation(env, caret, ctx);
    case 'node':
      return nodeStation(env, caret, ctx);
    case 'slot':
      return slotStation(env, caret);
    case 'row':
      return rowStationEntry(env, caret, ctx);
  }
}

/** Apply one Backspace to the session: decide + apply the emitted op (the
 *  highlight decision applies nothing — the same state object comes back for
 *  the controller to arm its transient UI state). Pure. */
export function backspace(state: EditingState, opts: BackspaceOpts = {}): EditingState {
  const decision = decideBackspace(envelopeOf(state), state.caret, {
    ...opts,
    units: opts.units ?? new Set(state.vocabulary?.units ?? defaultStaticVocabulary.units),
  });
  return applyOps(state, decision.ops); // U1 (session 5): one key = one undo unit
}

// ——— Forward Delete (the ruled mirrors + the named no-op defaults) ———

export interface DeleteOpts {
  readonly ctrl?: boolean;
  /** The armed D5 highlight target (the confirming Del deletes it with content). */
  readonly highlighted?: Path | null;
  readonly units?: ReadonlySet<string>;
}

export type DeleteKind =
  | 'noop'
  | 'gap' // OA-seam-family (6): Del at the left-edge station of an illegal pair's gap merges the sides
  | 'char'
  | 'token-death'
  | 'glyph' // OA-del-glyph: the binding operator glyph removed (Del at an operator gap)
  | 'close-fence' // OA-fence-flank: the movable close glyph removed (Del at a fenced content end)
  | 'open-fence' // OA-fence-flank: the opening fence removed (Del at a group's left flank)
  | 'container-death' // an empty fenced container dies whole (D9's reading via the fence-flank Del)
  | 'highlight' // OA-del-highlight: the D5 forward mirror's first press (transient, nothing logs)
  | 'delete-structure'; // OA-del-highlight confirm: the highlighted structure deletes WITH its content

export interface DeleteDecision {
  readonly kind: DeleteKind;
  readonly ops: readonly Op[];
  readonly caret: Caret;
  /** The D5 target structure's path (present on highlight + delete-structure). */
  readonly target?: Path;
}

const delNoop = (caret: Caret): DeleteDecision => ({ kind: 'noop', ops: [], caret });

/** OA-del-highlight (rec-mwe0xrj1-0, 2026-11-13) — the D5 forward mirror: Del
 *  at the station immediately BEFORE a fenceless 2D structure (the row seam
 *  facing it, or its left flank) arms the same transient red highlight BS arms
 *  from the after-station; the confirming Del (the armed target passed back
 *  through opts) deletes the structure WITH its content — at an args cell the
 *  pending null stays (OA-pending-null). Nothing logs on the highlight (U2). */
function d5GateFwd(env: Envelope, target: Path, station: Caret, ctx: { readonly highlighted?: Path | null }): DeleteDecision {
  if (ctx.highlighted !== undefined && ctx.highlighted !== null && samePath(ctx.highlighted, target)) {
    const death = tokenDeath(env, target, station);
    return { kind: 'delete-structure', ops: death.ops, caret: death.caret, target };
  }
  return { kind: 'highlight', ops: [], caret: station, target };
}

/** Del's whole-token death: the D3-mirror freeing mechanics (identical to BS). */
function delTokenDeath(env: Envelope, path: Path, caret: Caret): DeleteDecision {
  const decision = tokenDeath(env, path, caret);
  return { kind: 'token-death', ops: decision.ops, caret: decision.caret };
}

/** Forward mirror of exprCellDeath (2026-12-15 rework, chunk 3): Del at an
 *  expr seam splices the facing glyph cell out with one deleteAt (the seam
 *  caret stays put — adjustRowCaret keeps the index); the expr's last cell
 *  kills the expr node itself. Never a manufacturing splice. */
function delExprCell(env: Envelope, ref: Extract<Ref, { at: 'cell' }>, caret: Caret): DeleteDecision {
  const row = nodeAt(env, ref.path);
  if (row !== null && row.type === 'expr' && rowArgs(row).length === 1) {
    const death = tokenDeath(env, ref.path);
    return { kind: 'glyph', ops: death.ops, caret: death.caret };
  }
  return { kind: 'glyph', ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret };
}

/** The D1/D3 forward surgery on a num/sym/unit token: `keep` is the surviving
 *  text (the char at the caret for D1, everything right for D3 within the
 *  token / everything after the first char at gaps). The unit label
 *  re-validates per S-104; empty/unrepresentable remains are the death. */
function forwardText(env: Envelope, node: NodeJson, path: Path, keep: string, to: Caret, ctx: { ctrl: boolean; units: ReadonlySet<string> }): DeleteDecision {
  const ref = refOfPath(path);
  if (node.type === 'unit') {
    const value = (node as { value: NodeJson | null }).value;
    if (keep === '') {
      const strip = unitStrip(env, path); // the emptied label kills the unit shape
      return { kind: 'token-death', ops: strip.ops, caret: strip.caret };
    }
    const re = unitRetype(value, keep, ctx.units);
    if (!re.reverted) {
      return { kind: 'char', ops: [{ op: 'place', node: re.node, at: replacePosOfRef(ref), to }], caret: to };
    }
    const runTo: Caret = { kind: 'token', path: [...pathOfRef(ref), 1], index: 0 };
    return { kind: 'char', ops: [{ op: 'place', node: re.node, at: replacePosOfRef(ref), to: runTo }], caret: runTo };
  }
  if (node.type === 'sym') {
    if (keep === '') return delTokenDeath(env, path, to);
    return { kind: 'char', ops: [{ op: 'place', node: symOf(keep), at: replacePosOfRef(ref), to }], caret: to };
  }
  if (node.type === 'num') {
    if (keep === '') return delTokenDeath(env, path, to);
    const replacement = numFromText(keep);
    return replacement === null
      ? delTokenDeath(env, path, to)
      : { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  return delNoop(to);
}

/**
 * The pure forward-Delete decision — the D1/D3 mirrors (D1: the character
 * right of the caret, caret stays put; D3: everything right within the token,
 * the whole right-adjacent TEXT token at a gap) + D4 on the empty formula +
 * the D5 forward mirror (OA-del-highlight, rec-mwe0xrj1-0): Del at the seam or
 * left flank immediately BEFORE a fenceless 2D structure arms the transient
 * highlight (kind 'highlight', nothing logs — U2); the confirming Del
 * (opts.highlighted = the armed target) deletes the structure WITH its content.
 * UNRULED mirrors are NAMED silent no-ops (the D4 rejection pattern): Del at
 * a □ slot, Del facing a fenced container / nested row, Del at dangling
 * glyphs and pending cells, Del past the rightmost right-adjacent token. A
 * dangling close fence node still dies whole (it is a movable glyph token, C4).
 */
export function decideDelete(env: Envelope, caret: Caret, opts: DeleteOpts = {}): DeleteDecision {
  if (!caretResolvesIn(env, caret)) {
    throw new EngineError('caret-invalid', `decideDelete: caret does not resolve (${JSON.stringify(caret)})`);
  }
  const ctx = { ctrl: opts.ctrl === true, highlighted: opts.highlighted, units: opts.units ?? dfltUnits() };
  switch (caret.kind) {
    case 'empty':
      return delNoop(caret); // D4 (S-078)
    case 'token': {
      const node = nodeAt(env, caret.path) as NodeJson;
      if (node.type === 'sub') {
        if (caret.label === undefined || caret.index >= subLabelText(node, caret.label).length) return delNoop(caret);
        const text = subLabelText(node, caret.label);
        const next = text.slice(0, caret.index) + text.slice(caret.index + 1);
        // OA-sub-label-empty (rec-mwesfxub-7): the empty shrink is legal (the □
        // state), only a shape-breaking non-empty remainder no-ops.
        if (next !== '' && !subLabelShapeOk(caret.label, next)) return delNoop(caret);
        const grown = subWithLabel(node, caret.label, next);
        return { kind: 'char', ops: [{ op: 'place', node: grown, at: replacePosOfRef(refOfPath(caret.path)), to: caret }], caret };
      }
      const text = tokenText(node);
      if (caret.index < text.length) {
        const keep = ctx.ctrl ? text.slice(0, caret.index) : text.slice(0, caret.index) + text.slice(caret.index + 1);
        return forwardText(env, node, caret.path, keep, caret, ctx);
      }
      // OA-unit-single-seam: the value's right edge IS the one value/label
      // seam — Del there removes the LABEL's first character (`50|mm` + Del
      // → `50|m`), the caret stays at the seam.
      {
        const ref0 = refOfPath(caret.path);
        if (ref0.at === 'slot' && ref0.slot === 'value') {
          const owner = nodeAt(env, ref0.path);
          if (owner !== null && owner.type === 'unit' && tokenText(owner).length > 0) {
            const keep = ctx.ctrl ? '' : tokenText(owner).slice(1);
            return forwardText(env, owner, ref0.path, keep, caret, ctx);
          }
        }
      }
      return forwardGap(env, caret, ctx); // the token's right edge: the gap right of it
    }
    case 'node': {
      // node-on-token = the right edge; anything larger is the after-station:
      // in both cases the forward action starts past the node. The 4b-1
      // flank stations (OA-fence-flank) are side-aware: Del at the LEFT
      // flank faces the structure's OPEN glyph — a fenced group loses its
      // opening fence (the content promotes, the surviving close becomes a
      // fence token; `1/|(a+b)` + Del removes the `(`); against a fn head
      // (atomic) or a fenceless structure Del keeps the named no-op (the
      // session-3 parked Del-vs-structure defaults). Del at the RIGHT
      // flank faces the separator glyph zone ahead — OA-del-glyph (ruled
      // 2026-11-10, supersedes the parked session-3 no-op default): the same
      // forward rules as the seam after the structure's cell apply.
      const node = nodeAt(env, caret.path) as NodeJson;
      if (caret.side === 'left') {
        if (node.type === 'group') {
          // OA-fence-flank: Del removes the OPENING fence — the content
          // promotes, the surviving close becomes a fence token (C4); an
          // empty group dies whole (D9's reading).
          const fwd = openFenceDelete(env, caret.path, node, caret);
          const kind: DeleteKind = fwd.kind === 'container-death' ? 'container-death' : 'open-fence';
          return { kind, ops: fwd.ops, caret: fwd.caret };
        }
        // OA-del-highlight (rec-mwe0xrj1-0): Del at the left flank of a
        // fenceless 2D structure arms the D5 highlight (the before-side
        // mirror of BS's after-station); the fn head stays atomic (named no-op).
        if (isD5Structure(node)) return d5GateFwd(env, caret.path, caret, ctx);
        return delNoop(caret); // fn head atomic: named no-op
      }
      if (caret.side === 'right') {
        const ref = refOfPath(caret.path);
        if (ref.at === 'cell') {
          // OA-del-glyph (corrected reading): the right flank stands LEFT of
          // the separator glyph ahead — Del removes THAT glyph (the cells
          // bond into their pair), working rightward. Past the row end or
          // facing a pending cell: the named no-op.
          const row = nodeAt(env, ref.path) as NodeJson | null;
          const args = row !== null && isRowNode(row) ? rowArgs(row) : [];
          const next = ref.index + 1;
          if (row !== null && row.type === 'op' && !rowIsImplicit(row) && next < args.length && args[next] !== null) {
            const bond = glyphBond(env, ref.path, ref.index);
            return { kind: 'glyph', ops: bond.ops, caret: bond.caret };
          }
          return delNoop(caret);
        }
      }
      return forwardGap(env, caret, ctx);
    }
    case 'slot':
      return delNoop(caret); // Del at a □ inside a structure: unruled (D4 pattern)
    case 'row': {
      const row = nodeAt(env, caret.path) as NodeJson;
      const args = rowArgs(row);
      // OA-del-glyph (ruled 2026-11-10; corrected reading after the owner's
      // fix round — Delete works RIGHTWARD, Backspace leftward): the caret
      // sitting IN a non-trailing pending null cell of an explicit op row
      // faces the dangling glyph to its right — Del removes it (the
      // glyphSplice mirror of BS's S-066 A rule; the `|x+1/2` → DEL →
      // `|+1/2` → DEL → `|1/2` stall case). The TRAILING pending cell has
      // nothing right of it (stays a no-op), and at a FILLED seam the glyph
      // stands LEFT of the caret — that is Backspace's territory; Del keeps
      // the D1/D3 mirror (the right cell's first char / the whole token).
      if (row.type === 'op' && !rowIsImplicit(row) && caret.index < args.length - 1 && args[caret.index] === null) {
        const spliced = glyphSplice(env, caret.path, caret.index, caret, caret.index === 0 ? 'left' : 'right');
        return { kind: 'glyph', ops: spliced.ops, caret: spliced.caret };
      }
      if (caret.index >= args.length || args[caret.index] === null) {
        // A4 mirror: Del at the lhs row's end seam is the glyph zone left of `=`.
        const assignPath = atAssignLhsEnd(env, caret);
        if (assignPath !== null) return assignGlyphDeleteFwd(env, assignPath, caret);
        return delNoop(caret);
      }
      const target = args[caret.index] as NodeJson;
      // A flat glyph cell right-adjacent to the seam dies whole (the expr
      // row's forward glyph rule — chunk 3): one deleteAt splice.
      if (target.type === 'glyph') {
        return delExprCell(env, { at: 'cell', path: caret.path, index: caret.index }, caret);
      }
      // OA-del-highlight (rec-mwe0xrj1-0): Del at the seam facing a fenceless
      // 2D structure arms the D5 highlight (was the named no-op); rows and
      // fenced containers right-adjacent stay named no-ops.
      if (isD5Structure(target)) return d5GateFwd(env, [...caret.path, caret.index], caret, ctx);
      if (isRowNode(target) || target.type === 'group' || target.type === 'fn') {
        return delNoop(caret); // rows/containers right-adjacent: unruled
      }
      if (target.type === 'fence') {
        const ref = refOfPath([...caret.path, caret.index]);
        return { kind: 'token-death', ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret };
      }
      if (!isTokenNodeLeft(target)) return delNoop(caret);
      const keep = ctx.ctrl ? '' : tokenText(target).slice(1);
      if (ctx.ctrl) return delTokenDeath(env, [...caret.path, caret.index], caret);
      return forwardText(env, target, [...caret.path, caret.index], keep, caret, ctx);
    }
  }
}

const isTokenNodeLeft = (node: NodeJson): boolean =>
  node.type === 'sym' || node.type === 'num' || node.type === 'unit';

/** OA-fence-flank's Del at a closed fenced container: the movable close
 *  glyph deletes (close → false), the caret stays at the content end —
 *  `1/(a+b|)` + Del → `1/(a+b|`. One op. */
function flipCloseFwd(env: Envelope, containerPath: Path, container: NodeJson, caret: Caret): DeleteDecision {
  const rebuilt = fenceFlip(container, false);
  return {
    kind: 'close-fence',
    ops: [{ op: 'place', node: rebuilt, at: replacePosOfRef(refOfPath(containerPath)), to: caret }],
    caret,
  };
}

/** The forward gap right of the caret's own node: the next right-adjacent
 *  args cell — its first character (D1 mirror) / the whole token (D3). At
 *  the content end of a CLOSED fenced container the 4b-1 OA-fence-flank
 *  Del applies instead: the movable `)` glyph deletes (close → false, the
 *  caret stays at the content end — `1/(a+b|)` + Del → `1/(a+b|`). */
function forwardGap(env: Envelope, caret: Caret, ctx: { ctrl: boolean; units: ReadonlySet<string> }): DeleteDecision {
  if (caret.kind === 'empty') return delNoop(caret);
  const path = caret.path as Path;
  const ref = refOfPath(path);
  if (ref.at !== 'cell') {
    // Root/slot content ends sit past the tree edge (the N3 mirror) —
    // except a closed group's single-token child: its content end IS the
    // pre-fence position (OA-fence-flank's Del).
    if (ref.at === 'slot' && ref.slot === 'child') {
      const group = nodeAt(env, ref.path) as NodeJson;
      if (group.type === 'group' && isClosed(group)) {
        return flipCloseFwd(env, ref.path, group, caret);
      }
    }
    // A4 mirror: Del at the lhs content's end (a token's in-token end, a
    // container's right flank) is the glyph zone left of the `=`.
    const assignPath = atAssignLhsEnd(env, caret);
    if (assignPath !== null) return assignGlyphDeleteFwd(env, assignPath, caret);
    return delNoop(caret);
  }
  const row = nodeAt(env, ref.path) as NodeJson;
  const args = rowArgs(row);
  const next = ref.index + 1;
  // OA-seam-family (6): Del at the LEFT-edge station of an illegal pair's gap
  // deletes the gap (the merge) — the forward mirror of BS at the right-edge
  // station. A legal pair's seam keeps the D1 mirror (the right cell's first
  // character, below). Guard refusals are silent no-ops.
  if (
    row.type === 'op' && rowIsImplicit(row) && next < args.length && args[next] !== null &&
    !pairLegalJson(args[ref.index] as NodeJson, args[next] as NodeJson)
  ) {
    const merge = gapMerge(env, ref.path, next);
    return merge !== null ? { kind: 'gap', ops: merge.ops, caret: merge.caret } : delNoop(caret);
  }
  // B-33 (1) + OA-del-glyph (rightward reading): at a cell's right edge —
  // the before-glyph station (a token's in-token end / a node-on-token
  // caret) — Del removes the separator glyph AHEAD when the next cell is
  // filled; the cells bond (glyphBond), the caret rests at the left
  // operand's right edge (B-33 (2)). The behind-glyph row seam keeps the
  // D1/D3 mirror below; a dangling glyph ahead (a pending cell) keeps the
  // named no-op.
  if (row.type === 'op' && !rowIsImplicit(row) && next < args.length && args[next] !== null) {
    const bond = glyphBond(env, ref.path, ref.index);
    return { kind: 'glyph', ops: bond.ops, caret: bond.caret };
  }
  if (next >= args.length || args[next] === null) {
    // A pending cell / plain row end is the unruled forward mirror (named)
    // — but a fenced content end takes the OA-fence-flank Del first: the
    // row may be a group's hosted child row, or the row IS an fn (then the
    // caret sits at the LAST argument's end), with the close fence present.
    if (row.type === 'fn') {
      return isClosed(row) ? flipCloseFwd(env, ref.path, row, caret) : delNoop(caret);
    }
    const rowRef = refOfPath(ref.path);
    if (rowRef.at === 'slot' && rowRef.slot === 'child') {
      const group = nodeAt(env, rowRef.path) as NodeJson;
      if (group.type === 'group' && isClosed(group)) {
        return flipCloseFwd(env, rowRef.path, group, caret);
      }
    }
    if (next >= args.length && rowRef.at === 'cell') {
      // 2026-12-14 testlog flag seq 378: the caret's own row ends here, but the
      // forward gap continues in the ANCESTOR row past this cell (`(−b|+√…)` —
      // Del removes the `+` ahead, it does not no-op).
      return forwardGapAscend(env, caret, rowRef);
    }
    return delNoop(caret); // a pending cell / row end — the forward glyph mirror is unruled (named)
  }
  const target = args[next] as NodeJson;
  if (target.type === 'glyph') {
    // A glyph cell right-adjacent to the gap dies whole (the expr row's
    // forward glyph rule — chunk 3); the caret stays at its own token's end.
    return delExprCell(env, { at: 'cell', path: ref.path, index: next }, caret);
  }
  if (isD5Structure(target) || isRowNode(target) || target.type === 'group' || target.type === 'fn') {
    return delNoop(caret); // structures/nested rows/containers: unruled mirrors
  }
  if (target.type === 'fence') {
    // A dangling close fence is a movable glyph token (C4): the glyph goes whole.
    const fenceRef = refOfPath([...ref.path, next]);
    return { kind: 'token-death', ops: [{ op: 'deleteAt', at: posOfRef(fenceRef) }], caret };
  }
  if (ctx.ctrl) return delTokenDeath(env, [...ref.path, next], caret);
  return forwardText(env, target, [...ref.path, next], tokenText(target).slice(1), caret, ctx);
}

/** 2026-12-14 testlog flag seq 378 — the ancestor walk of forwardGap: the
 *  caret at a cell's right edge whose own row ends there, but the visual gap
 *  continues in the parent row past that cell. Ascend cell-by-cell: an
 *  explicit ancestor op row with a filled next cell takes the OA-del-glyph
 *  bond (the separator glyph ahead goes); an illegal implicit pair takes the
 *  gap merge; a true content end of a closed fenced container (an fn row, or
 *  a group's hosted child row) flips the movable close (OA-fence-flank). A
 *  pending cell ahead, an fn mid-arguments (the comma is not a gap), or the
 *  tree edge keep the named no-op. */
function forwardGapAscend(env: Envelope, caret: Caret, startRef: Extract<Ref, { at: 'cell' }>): DeleteDecision {
  let cellRef: Extract<Ref, { at: 'cell' }> = startRef;
  for (;;) {
    const row = nodeAt(env, cellRef.path) as NodeJson | null;
    if (row === null || !isRowNode(row)) return delNoop(caret);
    const args = rowArgs(row);
    const next = cellRef.index + 1;
    if (row.type === 'op') {
      if (
        rowIsImplicit(row) && next < args.length && args[next] !== null &&
        !pairLegalJson(args[cellRef.index] as NodeJson, args[next] as NodeJson)
      ) {
        const merge = gapMerge(env, cellRef.path, next);
        return merge !== null ? { kind: 'gap', ops: merge.ops, caret: merge.caret } : delNoop(caret);
      }
      if (!rowIsImplicit(row) && next < args.length && args[next] !== null) {
        const bond = glyphBond(env, cellRef.path, cellRef.index);
        return { kind: 'glyph', ops: bond.ops, caret: bond.caret };
      }
      if (next >= args.length) {
        const rowRef = refOfPath(cellRef.path);
        if (rowRef.at === 'slot' && rowRef.slot === 'child') {
          const group = nodeAt(env, rowRef.path) as NodeJson;
          if (group !== null && group.type === 'group' && isClosed(group)) {
            return flipCloseFwd(env, rowRef.path, group, caret);
          }
        }
        if (rowRef.at === 'cell') {
          cellRef = rowRef;
          continue;
        }
      }
      return delNoop(caret); // a pending cell ahead / the tree edge: named no-op
    }
    if (row.type === 'fn' && next >= args.length && isClosed(row)) {
      return flipCloseFwd(env, cellRef.path, row, caret);
    }
    return delNoop(caret); // an fn mid-arguments: the comma is not a deletable gap
  }
}

/** Apply one forward Delete to the session (the ruled mirrors; the no-op
 *  decisions change nothing). Pure. */
export function forwardDelete(state: EditingState, opts: DeleteOpts = {}): EditingState {
  const decision = decideDelete(envelopeOf(state), state.caret, {
    ctrl: opts.ctrl,
    highlighted: opts.highlighted,
    units: opts.units ?? new Set(state.vocabulary?.units ?? defaultStaticVocabulary.units),
  });
  return applyOps(state, decision.ops); // U1 (session 5): one key = one undo unit
}
