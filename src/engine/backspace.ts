// Backspace + forward Delete — the deletion family. The model: the formula
// behaves like a text editor — BS consumes the nearest MEANINGFUL VISIBLE
// element left of the caret station, and that element's class decides the
// action:
//
//  - a text-like token (symbol, number incl. the in-progress decimal dot, a
//    unit's label — granular —, a sub label) loses ONE character; a deletion
//    that empties the token removes the NODE, caret in the freed position. In
//    an args row the freed position is the PENDING NULL cell (the glyph
//    survives as dangling: `x+y` minus y is `x+`), at a fixed slot the □, at
//    the root the empty formula. A unit label emptied by the deletion kills
//    the unit shape — the value promotes bare (the reversion with an empty
//    run has no symbol half left; the deletion then continues into the value
//    digits).
//  - at the shared gap the left-adjacent token's LAST character goes (the
//    glyph-free adjacencies); a DANGLING operator glyph standing left-adjacent
//    deletes instead (`−x+|` → `−x|`) — its pending cell splices away and a
//    one-cell remainder unwraps into that cell — and a BINDING glyph deletes
//    equally at the station between it and its filled right operand (it
//    "deletes whatever stands to the left (e.g. the plus)"): the two operand
//    cells bond into their own implicit juxtaposition pair, a two-cell row
//    unwrapping to the pair at its position. NO before-shadow highlight — the
//    gap before a structure takes these ordinary gap rules.
//  - Ctrl+BS deletes everything left of the caret WITHIN the token (the whole
//    token only at its right edge); at gaps the left-adjacent TEXT token goes
//    whole (word-delete); the gap glyph rules and the structure highlight keep
//    their unctrl'd semantics (the offsets outside these cases are unruled
//    rejections). Ctrl+Delete is the forward mirror.
//  - BS/Del on the empty formula: silent no-op.
//  - BS at the outside station immediately AFTER a fenceless 2D structure
//    (fraction, power, root, subscript) returns a HIGHLIGHT DECISION: no op,
//    nothing logged (the highlight is transient controller/UI state); the
//    confirming BS (the armed target passed back through opts) deletes the
//    structure WITH its content. It never triggers from inside a slot (there
//    BS is char-wise / the slot unwrap) nor from the before-side (that gap
//    takes the ordinary gap glyph rules) — and at an args cell the death
//    leaves the PENDING NULL behind, so only the structure dies and the
//    neighboring operator keeps dangling.
//  - BS at a □ of a fenceless structure UNWRAPS and PROMOTES: the structure
//    goes, the surviving sibling splices inline at its position, caret at the
//    deleted slot's side of the promoted content; both slots empty → the
//    structure dies outright. A subscript whose script label is empty dies
//    with the base surviving as an ordinary symbol. The splice caret sits at
//    the promoted content's side FACING the deleted slot, per slot geometry
//    (the root's index is a LEFT slot: `x + ₙ√a` → `x + |a`).
//  - functions: the movable `)` deletes first (unfencing the call: the fenced
//    span returns as sibling cells, close → false with an EMPTY argument row —
//    no □), then the chain runs char-wise over that freed span from its right
//    end; the bare head itself (and the FIRST argument's emptied □) deletes the
//    ENTIRE function; an emptied argument BEYOND the first carries NO placeholder and
//    collapses WITH its comma; BS at the argument start deletes the entire
//    ATOMIC head `sin(` — content and closing paren survive as a glyph-less
//    pair carrying the close as a fence token. The one caret where both rules
//    meet — the argument start with an EMPTY argument — takes the □ reading
//    (the empty-arg chain is explicitly unchanged); the head swap needs
//    argument content to survive (the example carries `a+b`).
//  - groups delete letter-wise: the movable close paren first, the content
//    char-wise; at the content start the OPEN fence deletes ("letter by letter
//    deletion, including the opening parens") — the content promotes and the
//    surviving close becomes a fence token.
//  - an emptied group shows □ and BS there deletes the WHOLE group — both
//    fences in one stroke; the group and function chains converge at the empty
//    point.
//
// One key = exactly ONE mechanical op = one log entry (the slot unwrap, the fn
// head delete, the whole-group death are single place/deleteAt ops); the
// structure highlight applies nothing. Every decision is pure and every
// produced state passes the fromJSON gate by construction (the reducer
// rebuilds through it).
//
// Unruled defaults (the ruled text covers the cases above; everything else is
// the silent-rejection pattern):
//  - Ctrl+BS at a left-adjacent STRUCTURE/fenced container/fence: the
//    structure highlight chain (not a whole delete) — the structure-confirm
//    stays two-step.
//  - forward Delete at a □ slot / facing a nested row / at dangling glyphs:
//    silent no-op. Facing a FENCELESS 2D structure it arms the structure
//    highlight instead — at the PLACE, whatever spells it — and a pending
//    argument cell collapses WITH its comma.
//
// Both keys read the STATION, never the caret's shape: the four `spot` kinds
// route the decision, so every spelling of a place answers one way (the parity
// pins in tests/one-reader.test.ts). BS consumes the place's LEFT side, forward
// Delete its RIGHT side; that mirror is the whole rule.
//  - a `0.|` whose 0 deletes empties the in-progress number (a bare dot is
//    unrepresentable) — the whole num node goes.
//  - a sub's cross-label boundaries: BS at the script's offset 0 with script
//    content is a silent no-op (labels are separate text channels); shrinking
//    a label to empty is legal — the next BS at the empty label takes the
//    empty-script unwrap.

import type { Envelope, NodeJson } from '../ast/json.js';

import {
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
  containerClosed,
  refPosition,
  replacePosOfRef,
  samePath,
  subLabelShapeOk,
  subWithLabel,
  symOf,
  withRefSet,
} from './internal.js';
import { isStandardPoweredUnit, nearestAt, stations, type Inventory, type Station } from './stations.js';

import { applyOps, envelopeOf, type EditingState, type Op, type Position } from './ops.js';

import { exprAdjacencyLegal } from '../ast/nodes.js';
import { defaultStaticVocabulary } from '../ast/vocabulary.js';

import {
  callFoldAt,
  adoptFoldAt,
  argEdgeCaret,
  foldedCaret,
  fnJson,
  numFromText,
  rowClone,
  unfencedCells,
} from './policy.js';

// ——— the decision types ———

export interface BackspaceOpts {
  /** Ctrl held: word-delete semantics. */
  readonly ctrl?: boolean;
  /** The armed highlight target (the confirming BS deletes it with content). */
  readonly highlighted?: Path | null;
  /** The session's function names for the call-adjacency fold; the
   *  `backspace` wrapper derives this from the state. */
  readonly functions?: ReadonlySet<string>;
}

export type BackspaceKind =
  | 'noop' // empty formula / region starts / unruled rejections — nothing applied or logged
  | 'char' // one character leaves a token (dot/unit/sub interplays included)
  | 'token-death' // an emptied token leaves its position (an args cell → the pending null)
  | 'glyph' // a dangling operator glyph goes (pending-cell splice / row unwrap)
  | 'open-fence' // an open fence goes (the atomic head / a group's open paren)
  | 'close-fence' // the movable `)` goes (close → false), the chain continues inside
  | 'container-death' // an empty-point BS deletes the whole fn/group/container
  | 'unwrap' // the □-slot unwrap with the surviving sibling promoted inline
  | 'highlight' // transient structure-highlight arm (nothing applies, nothing logs)
  | 'step' // the one move an illegal seam demands before the nibble (Del only)
  | 'delete-structure'; // confirm: the highlighted structure deletes WITH its content

export interface BackspaceDecision {
  readonly kind: BackspaceKind;
  /** Zero ops: noop or the first-press highlight. Otherwise exactly one
   *  mechanical op (one key, one log entry). */
  readonly ops: readonly Op[];
  /** The caret after the op applies (the unchanged caret on highlight/noop). */
  readonly caret: Caret;
  /** The target structure's path (present on highlight + delete-structure). */
  readonly target?: Path;
}

interface BsCtx {
  readonly ctrl: boolean;
  readonly highlighted?: Path | null;
  /** The served function names: a deletion that leaves one directly before a
   *  `(` glyph hands the span to the call (see callFoldAt). */
  readonly functions: ReadonlySet<string>;
}

/** The row boundary a station IS, when its token edge spells it (the
 *  inventory's `bounds`, one shape for typing, Delete and Backspace). */
type ParsedBounds = { readonly path: Path; readonly index: number };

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


const dfltFunctions = (): ReadonlySet<string> => new Set(defaultStaticVocabulary.functions);

/** The side of the promoted content the caret lands on after a □-slot unwrap:
 *  the side the DELETED slot faces, not declaration order — a root's index is
 *  drawn LEFT of the radicand, so the index-□ promotes the radicand with the
 *  caret in front of it. The denominator is the exception: its □ promotes the
 *  numerator with the caret IN FRONT (`x = Test/□` + BS → `x = |Test`), because
 *  the content that comes up out of the structure is what the next key edits. */
const SLOT_PROMOTE_SIDE: Readonly<Partial<Record<SlotName, 'left' | 'right'>>> = {
  num: 'left',
  den: 'left',
  base: 'left',
  exp: 'right',
  radicand: 'right',
  index: 'left',
};

/** A fenceless 2D structure for the outside-station highlight: fraction,
 *  power (the node and the ≤2-arg op row alike), root, subscript. */
const isD5Structure = (node: NodeJson): boolean =>
  node.type === 'frac' || node.type === 'pow' || node.type === 'root' || node.type === 'sub';

/** The close state of an fn: false = the closing paren is already gone
 *  (the open-ended chain continues inward). */
const isClosed = (node: NodeJson): boolean => node.type !== 'fn' || containerClosed(node);

/** The unwrap landing station: after a promotion the caret sits at the
 *  side of the promoted content that the deleted slot faced — the row seam
 *  before/after the promoted cell, the entry station from that side at
 *  root/slot refs. */
function spliceStation(after: Envelope, ref: Ref, facing: 'left' | 'right'): Caret {
  const contentPath = pathOfRef(ref);
  if (ref.at === 'cell') {
    return { kind: 'row', path: ref.path, index: facing === 'left' ? ref.index : ref.index + 1 };
  }
  const inv = stations(after);
  const own = facing === 'left' ? inv.firstAt(contentPath) : inv.lastAt(contentPath);
  // The promoted content can own no place of its own (an atomic label): the
  // nearest rest position beside it answers, never a caret that names nothing.
  return (own ?? nearestAt(inv, contentPath))?.caret ?? { kind: 'empty' };
}

// ——— the structure-highlight gate ———

/** A structure-highlight first-press gate, shared by both directions: the
 *  armed target deletes the structure with its content, anything else arms
 *  the highlight. Nothing logs on the highlight. */
function d5Gate(
  env: Envelope,
  target: Path,
  station: Caret,
  ctx: { readonly highlighted?: Path | null; readonly functions?: ReadonlySet<string> },
): {
  readonly kind: 'delete-structure' | 'highlight';
  readonly ops: readonly Op[];
  readonly caret: Caret;
  readonly target: Path;
} {
  const targetNode = nodeAt(env, target);
  // A standard powered unit is ONE atomic quantity (N10). Its exponent owns no
  // place, so there is no interior to step into: arming a highlight would ask
  // the user to confirm a structure the formula already reads as one glyph.
  // One press, one death — `mm²` goes, whole, immediately.
  const atomic = targetNode !== null && isStandardPoweredUnit(targetNode);
  if (atomic || (ctx.highlighted !== undefined && ctx.highlighted !== null && samePath(ctx.highlighted, target))) {
    // Only the structure dies — at an args cell the cell becomes the
    // PENDING NULL so the neighboring operator keeps dangling.
    const death = tokenDeath(env, target, ctx.functions ?? dfltFunctions());
    return { kind: 'delete-structure', ops: death.ops, caret: death.caret, target };
  }
  return { kind: 'highlight', ops: [], caret: station, target };
}

// ——— token surgery ———

/** The whole-cell death of an expr row cell: a plain deleteAt splice at the
 *  cell's row position — the reducer's adjustRowCaret lands every caret that
 *  lived in the cell on the freed seam, so `freedSpot` is the exact result
 *  caret. When the dying cell is the expr's LAST one the EXPR node dies
 *  instead (an empty expr renders nothing — an invisible death), recursing
 *  through the expr's own ref (root → empty formula, slot → □, parent-row
 *  cell → the pending null; a direct expr cell can never be the parent — the
 *  boundary rejects it). No pending nulls, no implicit pairs: the backspace
 *  manufacturing machinery (glyphBond / gapMerge / headDelete's pair+fence
 *  fabrication) never runs on expr rows. */
/**
 * A base's FENCE is its grouping. The power-base contract allows a base row
 * only as ONE operand unit or as a fully paren-wrapped row, so deleting either
 * half of that pair cannot leave a base behind: the content SPILLS out into the
 * container in front of the power and the base is left BROKEN — the seam state
 * a broken base already is. `(a+b)²` minus its `(` → `a+b)⟨seam⟩²`, the caret
 * on the seam's left flank (the power's own left flank, the row gap in front of
 * it), and typing `*x` there resolves the power: `a+b)*x²`.
 *
 * The spill replaces the power's own position: a ROW cell splices the spilled
 * cells into that row; a slot's content or the root holds them as one row.
 * Null for every other cell — a non-fence glyph, an INNER paren (only the
 * base's own pair groups it), a power that is not a plain expr cell.
 */
function baseFenceSpill(
  env: Envelope,
  ref: Extract<Ref, { at: 'cell' }>,
): { readonly ops: readonly Op[]; readonly caret: Caret } | null {
  const row = nodeAt(env, ref.path);
  if (row === null || row.type !== 'expr') return null;
  const cells = rowArgs(row);
  const cell = cells[ref.index];
  if (cell === null || cell === undefined || cell.type !== 'glyph') return null;
  // Only the base row's OWN pair: its first cell as the open fence, its last as
  // the close. An inner paren groups something inside the base, not the base.
  if (!((ref.index === 0 && cell.glyph === '(') || (ref.index === cells.length - 1 && cell.glyph === ')'))) return null;
  const slot = refOfPath(ref.path);
  if (slot.at !== 'slot' || slot.slot !== 'base') return null;
  const pow = nodeAt(env, slot.path);
  if (pow === null || pow.type !== 'pow') return null;
  const broken: NodeJson = {
    type: 'pow',
    base: { type: 'expr', cells: [] } as NodeJson,
    exp: (pow as { readonly exp: NodeJson | null }).exp,
  } as NodeJson;
  // The deleted half is GONE: the spill is what survives beside it.
  let spilled: (NodeJson | null)[] = [...cells.slice(0, ref.index), ...cells.slice(ref.index + 1), broken];
  // The caret keeps its PIXEL: the key was pressed in the gap the deleted glyph
  // left, so the landing is that gap in the spilled run — in front of what stood
  // after the fence (`(|a+b)²` + BS → `|a+b)⟨seam⟩²`), and at the run's end for
  // the closing half, where the seam already is. A climb appends AFTER the run,
  // so the landing stays on the deleted glyph's own gap.
  const landing = ref.index;
  let outer = refOfPath(slot.path);
  // A sealed base cannot hold a ROW: when the spill's target is itself a power's
  // base, that power breaks too and the whole run climbs one level up — a base
  // takes one operand, so a row of spilled cells never lands in one (the
  // contract would reject the op and the key would die silently).
  while (outer.at === 'slot') {
    const owner = nodeAt(env, outer.path);
    if (owner === null || owner.type !== 'pow' || outer.slot !== 'base') break;
    const above: NodeJson = {
      type: 'pow',
      base: { type: 'expr', cells: [] } as NodeJson,
      exp: (owner as { readonly exp: NodeJson | null }).exp,
    } as NodeJson;
    spilled = [...spilled, above];
    outer = refOfPath(outer.path);
  }
  if (outer.at === 'cell') {
    const enclosing = nodeAt(env, outer.path);
    if (enclosing === null) return null;
    if (enclosing.type !== 'expr') {
      // A CALL's argument is one node of its args array: the spilled cells are
      // that argument's row (an arg cell holds an expr), never a flat splice.
      const to: Caret = { kind: 'row', path: pathOfRef(outer), index: landing };
      return {
        ops: [
          {
            op: 'place',
            node: { type: 'expr', cells: spilled } as NodeJson,
            at: replacePosOfRef(outer),
            to,
          },
        ],
        caret: to,
      };
    }
    const outerCells = rowArgs(enclosing);
    const next: (NodeJson | null)[] = [
      ...outerCells.slice(0, outer.index),
      ...spilled,
      ...outerCells.slice(outer.index + 1),
    ];
    const to: Caret = { kind: 'row', path: outer.path, index: outer.index + landing };
    // The rebuilt ROW replaces the row itself (a cell cannot hold a row).
    return {
      ops: [{ op: 'place', node: { type: 'expr', cells: next } as NodeJson, at: replacePosOfRef(refOfPath(outer.path)), to }],
      caret: to,
    };
  }
  // A slot's content / the root holds one node: the spill becomes a row there.
  const to: Caret = { kind: 'row', path: pathOfRef(outer), index: landing };
  return {
    ops: [{ op: 'place', node: { type: 'expr', cells: spilled } as NodeJson, at: replacePosOfRef(outer), to }],
    caret: to,
  };
}

function exprCellDeath(
  env: Envelope,
  ref: Extract<Ref, { at: 'cell' }>,
  kind: BackspaceKind,
  functions: ReadonlySet<string> = dfltFunctions(),
): BackspaceDecision {
  const spill = baseFenceSpill(env, ref);
  if (spill !== null) return { kind: 'open-fence', ops: spill.ops, caret: spill.caret };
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
  const spliced = [...cells.slice(0, ref.index), ...cells.slice(ref.index + 1)];
  // A death that leaves a function name directly before a `(` glyph hands the
  // paren span to the call — the same adjacency the typing surface folds, so
  // `sin+(a)` minus the `+` IS `sin(a)`.
  const fold = ref.index > 0 ? callFoldAt(spliced, ref.index - 1, (name) => functions.has(name)) : null;
  const node = { type: 'expr', cells: fold?.cells ?? spliced } as NodeJson;
  const to: Caret = freedSpot(ref);
  return { kind, ops: [{ op: 'place', node, at: replacePosOfRef(refOfPath(ref.path)), to }], caret: to };
}

/** A deletion that empties a token removes the NODE — at an args cell the
 *  cell becomes the PENDING NULL (the glyph survives as dangling; the gap
 *  rule deletes it next), at a fixed slot the □, at the root the empty
 *  formula. */
function tokenDeath(env: Envelope, path: Path, functions: ReadonlySet<string> = dfltFunctions()): BackspaceDecision {
  const ref = refOfPath(path);
  if (ref.at === 'slot') {
    const parent = nodeAt(env, ref.path);
    // Emptying an mroot's index slot RESTORES the □ placeholder (index
    // null + the mroot flag) — the slot caret keeps resolving and the □
    // renders again; a plain null index would silently turn the mroot into
    // a square root and orphan the caret.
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
    return exprCellDeath(env, ref, 'token-death', functions);
  }
  // An fn arg cell becomes the pending null (the comma survives as dangling).
  const cells = rowArgs(row).map((c, i) => (i === ref.index ? null : c));
  const freed: Caret = { kind: 'row', path: ref.path, index: ref.index };
  return { kind: 'token-death', ops: [{ op: 'place', node: rowClone(row, cells), at: replacePosOfRef(refOfPath(ref.path)), to: freed }], caret: freed };
}

/** The replacement a shrunk token writes, or the CALL it re-folds into: a run
 *  that now reads as a served function name directly before a `(` glyph hands
 *  the span to the call, and the caret lands where the fold put it. Null when
 *  the cell is not that case, and the replacement places in situ. One reading
 *  for both keys — the shrink is the same event whichever side the character
 *  left, and the forward mirror must not grow a second copy of it. */
function foldIntoCall(
  env: Envelope,
  ref: Ref,
  replacement: NodeJson,
  functions: ReadonlySet<string>,
): { readonly ops: readonly Op[]; readonly to: Caret } | null {
  if (ref.at !== 'cell') return null;
  const rowPath = ref.path;
  const row = nodeAt(env, rowPath);
  if (row === null || row.type !== 'expr') return null;
  const cells = [...rowArgs(row)];
  cells[ref.index] = replacement;
  const fold = callFoldAt(cells, ref.index, (name) => functions.has(name));
  if (fold === null) return null;
  const to = foldedCaret(rowPath, ref.index);
  return { ops: [{ op: 'place', node: { type: 'expr', cells: fold.cells } as NodeJson, at: replacePosOfRef(refOfPath(rowPath)), to }], to };
}

/** One character leaves a num/sym/unit token at `drop`; the shortened
 *  replacement places in situ — the dot flag regenerates from the text
 *  (deleting the trailing dot clears it), the unit label re-validates: a
 *  still-known run stays attached, an unknown non-empty run reverts to the
 *  [value, symbol] pair (caret in the run), an empty run keeps the incomplete
 *  unit. An empty/unrepresentable remainder is the token death. */
function charDrop(env: Envelope, node: NodeJson, path: Path, drop: number, to: Caret, ctx: BsCtx): BackspaceDecision {
  const ref = refOfPath(path);
  if (node.type === 'num' || node.type === 'sym') {
    const text = tokenText(node);
    const next = text.slice(0, drop) + text.slice(drop + 1);
    if (next === '') return tokenDeath(env, path, ctx.functions);
    const replacement = node.type === 'sym' ? symOf(next) : numFromText(next);
    if (replacement === null) return tokenDeath(env, path, ctx.functions); // a bare `.` is unrepresentable
    const fold = foldIntoCall(env, ref, replacement, ctx.functions);
    if (fold !== null) return { kind: 'char', ops: fold.ops, caret: fold.to };
    return { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  return noopDecision(to);
}

/** The Ctrl word-delete in-token: everything left of the caret goes
 *  (text[index..) survives, the caret at offset 0); empty/unrepresentable
 *  remains are the token death. */
function ctrlLeftRun(env: Envelope, node: NodeJson, path: Path, index: number, ctx: BsCtx): BackspaceDecision {
  const ref = refOfPath(path);
  const to: Caret = { kind: 'token', path, index: 0 };
  if (node.type === 'sym' || node.type === 'num') {
    const rest = tokenText(node).slice(index);
    if (rest === '' || (node.type === 'num' && numFromText(rest) === null)) {
      return tokenDeath(env, path, ctx.functions);
    }
    const replacement = node.type === 'sym' ? symOf(rest) : (numFromText(rest) as NodeJson);
    return { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  return tokenDeath(env, path); // ctrl at a non-text token: the rejection pattern
}

// ——— sub labels ———

/** One character leaves a label at `drop`: the shortened subscript, or null when
 *  a NON-empty remainder breaks the label's shape (both keys refuse that
 *  silently). Shrinking to the EMPTY string is legal — the incomplete state,
 *  which renders □. Backspace and Delete drop on opposite sides of the caret, so
 *  the drop index is the only thing that differs between the two readers. */
function shrinkSubLabel(node: NodeJson, label: SubLabel, drop: number): NodeJson | null {
  const text = subLabelText(node, label);
  const next = text.slice(0, drop) + text.slice(drop + 1);
  if (next !== '' && !subLabelShapeOk(label, next)) return null;
  return subWithLabel(node, label, next);
}

function subLabelChar(node: NodeJson, path: Path, label: SubLabel, index: number): BackspaceDecision {
  const drop = index - 1;
  const grown = shrinkSubLabel(node, label, drop);
  if (grown === null) return noopDecision({ kind: 'token', path, index, label }); // a shape-breaking shrink: silent no-op
  const to: Caret = { kind: 'token', path, index: drop, label };
  return { kind: 'char', ops: [{ op: 'place', node: grown, at: replacePosOfRef(refOfPath(path)), to }], caret: to };
}

/** The sub's empty-script death: the sub goes, the base survives as
 *  an ordinary symbol at the structure's position, caret at the promoted
 *  side. Both labels empty → outright death (nothing promotes). */
function subScriptUnwrap(env: Envelope, path: Path, node: NodeJson, functions: ReadonlySet<string>): BackspaceDecision {
  const base = (node as { base: string; sub: string }).base;
  const ref = refOfPath(path);
  if (base === '') {
    // The baseless sub dies with nothing promoted — pending-null at an args
    // cell.
    return outrightDeath(env, path, 'unwrap', functions);
  }
  const promoted = symOf(base);
  const after = withRefSet(env, ref, promoted);
  const to = spliceStation(after, ref, 'right'); // the script faced the right of the base
  return { kind: 'unwrap', ops: [{ op: 'place', node: promoted, at: replacePosOfRef(ref), to }], caret: to };
}

/** BS at a sub label's offset 0: the empty-script □ unwraps; the base label's
 *  left edge is the sub's before-station (the before-station rules of its
 *  container); cross-label boundaries are silent no-ops (unruled). */
function subLabelAtStart(env: Envelope, node: NodeJson, path: Path, label: SubLabel, ctx: BsCtx): BackspaceDecision {
  const labels = node as { base: string; sub: string };
  if (label === 'sub' && labels.sub === '') return subScriptUnwrap(env, path, node, ctx.functions);
  if (label === 'base' && labels.base === '') {
    // A baseless sub cannot keep content (the script is a modifier channel):
    // the structure dies, nothing promoted (the empty-template both-empty
    // case included) — pending-null at an args cell.
    return outrightDeath(env, path, 'unwrap', ctx.functions);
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

// ——— the root's open glyph ———

/** BS at the RADICAND START — the first station inside a root, directly in
 *  front of its content: the radical glyph deletes (the group open-fence
 *  analog, "including the opening parens" — the root's head IS the radical),
 *  the radicand promotes inline at the root's position, and the caret stays
 *  in front of the promoted content. The index label is a modifier channel
 *  and dies with the glyph (a bare □ radicand is the slot unwrap's
 *  territory, not this path). One op. */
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
    : (stations(after).firstAt(at)?.caret ?? { kind: 'node', path: at });
  return { kind: 'open-fence', ops: [{ op: 'place', node: radicand, at: replacePosOfRef(ref), to }], caret: to };
}

// ——— the fn container ———

/** The movable `)` dies: the call UNFENCES. A call is a call because a `)`
 *  fences what stands between the parens, so deleting that `)` frees the span
 *  again — the canonical unclosed shape (`close:false`, an EMPTY argument row,
 *  no □, as the `(` press leaves it) with the content it fenced spliced out as
 *  the following cells, a `,` glyph between former arguments. The next `)`
 *  then picks its own boundary instead of inheriting the old one. One op; the
 *  caret lands at the seam where the `)` stood — the freed span's right end,
 *  so the inward chain (D7) continues from there. */
function unfence(env: Envelope, path: Path, node: NodeJson): { ops: readonly Op[]; caret: Caret } {
  const open = fnJson((node as { name: string }).name, [], false);
  const spilled = unfencedCells(node);
  const ref = refOfPath(path);
  const owner = ref.at === 'cell' ? nodeAt(env, ref.path) : null;
  if (ref.at === 'cell' && owner !== null && owner.type === 'expr') {
    // An expr row owns FLAT cells: the head and the freed span splice back in as
    // sibling cells (the open call keeps its empty argument row).
    const cells = rowArgs(owner);
    const unfenced = [...cells.slice(0, ref.index), open, ...spilled, ...cells.slice(ref.index + 1)];
    // A `)` still standing in the row closes the head again in the SAME keypress
    // (T5 adopt): the unfence must not leave a bare head beside a dangling glyph.
    const adopt = adoptFoldAt(unfenced);
    const rebuilt = { type: 'expr', cells: adopt?.cells ?? unfenced } as NodeJson;
    // The adopted call takes the same landing as any other adopt: the argument
    // start (T5), never the freed span's end.
    const to: Caret = adopt !== null
      ? argEdgeCaret(ref.path, adopt.head, adopt.args, 0, 'start')
      : { kind: 'row', path: ref.path, index: ref.index + 1 + spilled.length };
    return { ops: [{ op: 'place', node: rebuilt, at: replacePosOfRef(refOfPath(ref.path)), to }], caret: to };
  }
  // A root, a slot, or a structure's argument cell holds ONE node: the freed
  // span becomes an expr AT the call's own path (nothing to spill: the bare head
  // alone).
  const at = pathOfRef(ref);
  const rebuilt = spilled.length === 0 ? open : ({ type: 'expr', cells: [open, ...spilled] } as NodeJson);
  // A bare head's single station is the gap after it in its own row — or its
  // right flank where no row holds it (T5). Never the void station inside the
  // empty args row: standing there is what lets a later `)` mint `sin()`.
  const to: Caret =
    spilled.length === 0
      ? ref.at === 'cell'
        ? { kind: 'row', path: ref.path, index: ref.index + 1 }
        : (stations(env).stationOf({ kind: 'node', path: at, side: 'right' })?.caret ?? { kind: 'node', path: at })
      : { kind: 'row', path: at, index: 1 + spilled.length };
  return { ops: [{ op: 'place', node: rebuilt, at: replacePosOfRef(ref), to }], caret: to };
}

/** BS at a station whose left-adjacent element is the fn at `path`: the
 *  movable `)` un-fences the call, or — already open-ended — the chain descends
 *  into the content; the empty point takes the whole container. */
function fencedTail(env: Envelope, path: Path, node: NodeJson, station: Caret, ctx: BsCtx): BackspaceDecision {
  const args = rowArgs(node);
  if (isClosed(node)) {
    const unfenced = unfence(env, path, node);
    return { kind: 'close-fence', ops: unfenced.ops, caret: unfenced.caret };
  }
  if (args.length > 1 && args[args.length - 1] === null) {
    // The trailing argument emptied (the chain reached it from behind, the
    // close already gone) — no placeholder beyond the first argument; the
    // argument (and its comma) collapse.
    return argCollapse(env, path, args.length - 1);
  }
  if (args.length === 0 || args[args.length - 1] === null) {
    // The bare head (empty argument row) or the FIRST argument's □: BS deletes
    // the ENTIRE function.
    return outrightDeath(env, path, 'container-death', ctx.functions);
  }
  return tail(env, [...path, args.length - 1], station, ctx);
}

/** The outright structure death: at an args cell the freed spot is the
 *  PENDING NULL — only the dying node goes, the left neighbor keeps dangling;
 *  root/slot refs keep the plain deleteAt. One op. */
function outrightDeath(
  env: Envelope,
  path: Path,
  kind: BackspaceKind,
  functions: ReadonlySet<string> = dfltFunctions(),
): BackspaceDecision {
  const death = tokenDeath(env, path, functions);
  return { kind, ops: death.ops, caret: death.caret };
}

// ——— the assign's `=` glyph ———
//
// BS/Del at the `=` glyph removes the glyph; the lhs and rhs splice back into
// ONE flat row at the assign's position (the insertion undone; one undo unit).
// The slots hold exprs, so the splice is plain cell concatenation — lhs cells
// + rhs cells in ONE expr (a non-expr side contributes its single cell; both
// empty → outright death). The caret lands at the splice seam (the lhs cell
// count) when the result is an expr, else at the promoted content's facing
// station.

/** The flat cells a side contributes to the splice: an expr its cells, any
 *  other node itself, null nothing. */
const sideCells = (side: NodeJson | null): NodeJson[] =>
  side === null ? [] : side.type === 'expr' ? (side as { cells: NodeJson[] }).cells : [side];

/** Splice the assign's two sides into one flat row (or null when both are
 *  empty). Returns the payload plus where the splice caret lands. */
function spliceAssignSides(
  lhs: NodeJson | null,
  rhs: NodeJson | null,
): { readonly node: NodeJson; readonly seam: number | null; readonly facing: 'left' | 'right' } | null {
  const cells = [...sideCells(lhs), ...sideCells(rhs)];
  if (cells.length === 0) return null;
  if (cells.length === 1) return { node: cells[0], seam: null, facing: lhs === null ? 'left' : 'right' };
  return { node: { type: 'expr', cells } as NodeJson, seam: sideCells(lhs).length, facing: 'right' };
}

/** Remove the assign's `=` glyph, splicing lhs+rhs into one flat row at
 *  the assign's position. One place op = one undo unit. */
function assignGlyphDelete(env: Envelope, assignPath: Path, functions: ReadonlySet<string>): BackspaceDecision {
  const node = nodeAt(env, assignPath) as NodeJson;
  const spliced = spliceAssignSides(slotValue(node, 'lhs'), slotValue(node, 'rhs'));
  const ref = refOfPath(assignPath);
  if (spliced === null) return outrightDeath(env, assignPath, 'glyph', functions); // both slots empty: outright death
  const after = withRefSet(env, ref, spliced.node);
  const contentPath = pathOfRef(ref);
  const to: Caret = spliced.seam !== null
    ? { kind: 'row', path: contentPath, index: spliced.seam }
    : spliceStation(after, ref, spliced.facing);
  return { kind: 'glyph', ops: [{ op: 'place', node: spliced.node, at: replacePosOfRef(ref), to }], caret: to };
}

/** The assign-glyph removal's forward mirror as a DeleteDecision. */
function assignGlyphDeleteFwd(env: Envelope, assignPath: Path, functions: ReadonlySet<string>): DeleteDecision {
  const d = assignGlyphDelete(env, assignPath, functions);
  return { kind: 'glyph', ops: d.ops, caret: d.caret };
}

/** True when `caret` stands at the assign's rhs-start glyph zone (BS's glyph
 *  trigger): the rhs slot is the caret's addressed slot of an assign parent. */
const atAssignRhsStart = (env: Envelope, caret: Caret): Path | null => {
  if (caret.kind !== 'slot' && caret.kind !== 'token' && caret.kind !== 'row' && caret.kind !== 'node') return null;
  const path = (caret as { path: Path }).path;
  const ref = refOfPath(path);
  if (ref.at !== 'slot' || ref.slot !== 'rhs') return null;
  const parent = nodeAt(env, ref.path);
  return parent !== null && parent.type === 'assign' ? ref.path : null;
};

/** The assign's lhs-end glyph zone (Del's glyph mirror): the place whose right
 *  side is the `=`. ONE reader — the question goes to the STATION INVENTORY
 *  ("is this caret's place the lhs content's own end?"), never to the caret's
 *  shape. A token's in-token exit, a row's end seam and a container's right
 *  flank are three sides of one place; asked by shape, the lhs row whose last
 *  cell is a token fell through to the named no-op, because by the time the
 *  walk reaches that place the caret spells it IN-TOKEN. */
const atAssignLhsEnd = (env: Envelope, inv: Inventory, caret: Caret): Path | null => {
  if (caret.kind === 'empty') return null;
  const path = caret.path;
  // EVERY enclosing slot is asked, innermost first: the side of a bare token
  // (`['lhs']`), a place inside the side's own row (`['lhs', 2]`), the exit of
  // a structure inside it (`['lhs', 'exp']`) — a nearer slot that is not the
  // lhs (a power's exponent, a numerator) must not hide the assign above it.
  for (let len = path.length; len > 0; len -= 1) {
    const ref = refOfPath(path.slice(0, len));
    if (ref.at !== 'slot' || ref.slot !== 'lhs') continue;
    const parent = nodeAt(env, ref.path);
    if (parent === null || parent.type !== 'assign') continue;
    if (slotValue(parent, 'lhs') === null) continue; // the lhs □ itself: Del keeps the named no-op
    const lhsPath: Path = [...ref.path, 'lhs'];
    // The lhs content's own END (`x`, `a+b`, `(a+b)`) — or, when the side IS
    // one bare structure, that structure's right FLANK: a fraction's or a
    // power's region end is drawn INSIDE it (the □ under the bar, the
    // exponent's exit), while the `=` stands beside its flank. Both spellings
    // of one place, so both answer with the glyph.
    if (inv.keyOf(caret) === inv.lastAt(lhsPath)?.key) return ref.path;
    if (caret.kind === 'node' && caret.side === 'right' && samePath(caret.path, lhsPath)) return ref.path;
  }
  return null;
};

// ——— fn head + argument collapse ———

/** The canonical rest state at the freed position after a pending-cell
 *  splice: the cell at `index`'s left entry, or — at the row end — the row's
 *  own border station; null when neither resolves (a null cell or an empty
 *  row keeps its seam caret). */
function spliceLand(after: Envelope, rowPath: Path, index: number): Caret | null {
  const row = nodeAt(after, rowPath) as NodeJson | null;
  if (row === null || !isRowNode(row)) return null;
  const args = rowArgs(row);
  const inv = stations(after);
  if (index < args.length) {
    return args[index] === null ? null : (inv.firstAt([...rowPath, index])?.caret ?? null);
  }
  if (args.length > 0 && args[args.length - 1] !== null) {
    // At the row end the landing is the row's own last station — a text-like
    // end cell ends in-token, a trailing structure keeps the seam behind it.
    return inv.lastAt(rowPath)?.caret ?? null;
  }
  return null;
}

/** An empty fn argument BEYOND the first is no placeholder territory — BS
 *  collapses the argument cell WITH its separator (the comma goes, the
 *  remaining arguments close ranks: `sin(x,□)` → `sin(x)`), the caret at the
 *  removed cell's seam. One op. */
function argCollapse(env: Envelope, rowPath: Path, drop: number): BackspaceDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  const cells = rowArgs(row).filter((_, i) => i !== drop);
  const to: Caret = { kind: 'row', path: rowPath, index: Math.min(drop, cells.length) };
  const node = rowClone(row, cells);
  const after = withRefSet(env, refOfPath(rowPath), node);
  const land = spliceLand(after, rowPath, Math.min(drop, cells.length)) ?? to;
  return { kind: 'glyph', ops: [{ op: 'place', node, at: replacePosOfRef(refOfPath(rowPath)), to: land }], caret: land };
}

/** The head rule at the fn's argument start: with an EMPTY first argument the
 *  □ reading wins (the whole fn dies). With content, the head `sin(` deletes
 *  and the single argument promotes in its place (the fn unwraps — a fence
 *  token cannot survive); multiple arguments cannot promote into one flat
 *  row, so that press is a silent no-op. */
function headDelete(env: Envelope, fnPath: Path, fn: NodeJson, station: Caret, functions: ReadonlySet<string>): BackspaceDecision {
  const args = rowArgs(fn);
  if (args.length > 1) return noopDecision(station);
  const arg = args[0] ?? null;
  if (arg === null) return outrightDeath(env, fnPath, 'container-death', functions);
  const ref = refOfPath(fnPath);
  // A row CELL never takes an expr as a cell: the promoted argument's CELLS
  // splice into the row in its place (`sin(a+b)` at the argument start minus
  // the head reads `a+b` in the row, never a nested row).
  if (ref.at === 'cell') {
    const row = nodeAt(env, ref.path);
    if (row === null || row.type !== 'expr') return noopDecision(station);
    const cells = rowArgs(row) as NodeJson[]; // an expr's cells are never null
    const promoted = (arg.type === 'expr' ? rowArgs(arg) : [arg]).filter((c): c is NodeJson => c !== null);
    const spliced = [...cells.slice(0, ref.index), ...promoted, ...cells.slice(ref.index + 1)];
    const first = promoted[0];
    const to: Caret = first !== undefined && isTokenNode(first)
      ? { kind: 'token', path: [...ref.path, ref.index], index: 0 }
      : { kind: 'row', path: ref.path, index: ref.index };
    return {
      kind: 'open-fence',
      ops: [{ op: 'place', node: { type: 'expr', cells: spliced } as NodeJson, at: replacePosOfRef(refOfPath(ref.path)), to }],
      caret: to,
    };
  }
  const after = withRefSet(env, ref, arg);
  const to = spliceStation(after, ref, 'left');
  return { kind: 'open-fence', ops: [{ op: 'place', node: arg, at: replacePosOfRef(ref), to }], caret: to };
}

// ——— the tail dispatch ———

/** The node at `path` is the left-adjacent VISUAL element of the BS station:
 *  dispatch by class — token surgery, the outside-station highlight for
 *  fenceless structures, the close-fence flip for closed containers
 *  (descending when open-ended), whole-fence deletion, and args-row edge
 *  transparency (the nested dangling glyph included). */
function tail(env: Envelope, path: Path, station: Caret, ctx: BsCtx): BackspaceDecision {
  const node = nodeAt(env, path) as NodeJson | null;
  if (node === null) return noopDecision(station);
  switch (node.type) {
    case 'num':
    case 'sym': {
      if (tokenText(node) === '') return noopDecision(station); // nothing visible to take
      if (ctx.ctrl) return tokenDeath(env, path, ctx.functions); // word-delete at a gap
      return charDrop(env, node, path, tokenText(node).length - 1, station, ctx);
    }
    case 'unit': {
      // A unit label is ATOMIC: BS deletes the cell whole (like a structure),
      // never a letter of it. An emptied label is not a state the AST holds, so
      // there is no per-character run to re-validate.
      const ref = refOfPath(path);
      return ref.at === 'cell'
        ? exprCellDeath(env, ref, 'token-death', ctx.functions)
        : tokenDeath(env, path, ctx.functions);
    }
    case 'sub':
    case 'frac':
    case 'pow':
    case 'root':
      return d5Gate(env, path, station, ctx);
    case 'fn':
      return fencedTail(env, path, node, station, ctx);
    case 'assign': {
      // BS with the assign as the left-adjacent visual element descends into
      // its rhs; an empty rhs takes the assign glyph rule (the rhs □ reading).
      const rhs = slotValue(node, 'rhs');
      if (rhs === null) return assignGlyphDelete(env, path, ctx.functions);
      return tail(env, [...path, 'rhs'], station, ctx);
    }
    case 'glyph': {
      // A flat glyph cell (an expr row cell) dies whole — the expr analog of
      // the fence-token death: one deleteAt splice, never a char peel, never
      // a manufacturing splice.
      const ref = refOfPath(path);
      if (ref.at !== 'cell') return noopDecision(station); // unreachable: glyphs live only as expr cells
      return exprCellDeath(env, ref, 'glyph', ctx.functions);
    }
    case 'expr': {
      // The expr as the left-adjacent element of a parent row seam, or a node
      // caret on the expr itself: transparent at its right edge — descend to
      // the last cell; an empty expr (renders nothing) dies whole.
      const args = rowArgs(node);
      if (args.length === 0) return tokenDeath(env, path, ctx.functions);
      return tail(env, [...path, args.length - 1], station, ctx);
    }
    default:
      return noopDecision(station);
  }
}

// ——— the seam: an ILLEGAL adjacency's two flanks ———

/** The two operand cells of an ILLEGAL seam at boundary `index` of an expr
 *  row: both cells filled, no glyph between them, and the gate refusing the
 *  pair. Null for a legal adjacency, a glyph separator and a row edge. */
function illegalSeamPair(
  row: NodeJson,
  index: number,
): { readonly left: NodeJson; readonly right: NodeJson } | null {
  if (row.type !== 'expr') return null;
  const args = rowArgs(row);
  const left = index > 0 ? args[index - 1] : null;
  const right = index < args.length ? args[index] : null;
  if (left === null || right === null) return null;
  if (left.type === 'glyph' || right.type === 'glyph') return null;
  return exprAdjacencyLegal(left, right) ? null : { left, right };
}

/** The same-kind re-join of an illegal seam: two numbers or two symbols become
 *  ONE cell again, the caret at the join. Null when the pair does not merge —
 *  mixed kinds, a unit pair (units are atomic and never merge), or an
 *  unrepresentable sum. */
function seamJoin(
  env: Envelope,
  rowPath: Path,
  index: number,
  pair: { readonly left: NodeJson; readonly right: NodeJson },
): { readonly ops: readonly Op[]; readonly caret: Caret } | null {
  const { left, right } = pair;
  if (left.type !== right.type || (left.type !== 'num' && left.type !== 'sym')) return null;
  const head = tokenText(left);
  const merged = left.type === 'num' ? numFromText(head + tokenText(right)) : symOf(head + tokenText(right));
  if (merged === null) return null;
  const cells = rowArgs(nodeAt(env, rowPath) as NodeJson);
  const next = [...cells.slice(0, index - 1), merged, ...cells.slice(index + 1)];
  const to: Caret = { kind: 'token', path: [...rowPath, index - 1], index: head.length };
  return {
    ops: [
      {
        op: 'place',
        node: { type: 'expr', cells: next } as NodeJson,
        at: replacePosOfRef(refOfPath(rowPath)),
        to,
      },
    ],
    caret: to,
  };
}

/** The one-press STEP off an illegal seam's flank: no deletion, only the caret
 *  moving to the other flank (the ruling's "backspace sets it to the left
 *  flank"). A structure facing the caret keeps its own highlight seat, so the
 *  step only fires for a text token on the far side. */
const seamStep = (
  dir: 'left' | 'right',
  caret: Caret,
): { readonly ops: readonly Op[]; readonly caret: Caret } => ({ ops: [{ op: 'move', dir }], caret });

/** The flank station the step lands on: the facing text cell's own exit (the
 *  right flank, offset 0) or its in-token end (the left flank). */
const flankStation = (path: Path, node: NodeJson, side: 'left' | 'right'): Caret =>
  side === 'left'
    ? { kind: 'token', path, index: 0 }
    : { kind: 'token', path, index: tokenText(node).length };

// ——— row stations (the shared gap) ———

/** BS at row station `index` of the fn/expr row at `rowPath` (also the
 *  dispatch target of node-on-token / token-at-0 left edges). */
function rowSeam(env: Envelope, rowPath: Path, index: number, station: Caret, ctx: BsCtx): BackspaceDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  const args = rowArgs(row);
  // An expr's flat row: the seam's left-adjacent CELL is the deletable
  // object — char-wise inside text cells, whole-cell for glyphs, the
  // structure rules (the outside-station highlight / the slot unwrap / the
  // fn chain) for structure cells. No gap objects, no glyph bonds, no
  // pending nulls.
  // At the row start a cell-hosted expr defers to the parent row's seam at
  // its cell; a root/slot expr falls through to the shared region-start rules.
  if (row.type === 'expr') {
    // A glyph cell left of the seam is a plain cell: BS takes the character
    // left of the caret — the glyph — and the neighbours bond into whatever
    // seam their own gate gives, the caret at that seam (never on the right
    // operand's start, which is the pixel the glyph already occupied). The
    // shared tail dispatch makes that call for the glyph cell.
    if (index > 0) {
      const pair = illegalSeamPair(row, index);
      if (pair !== null) {
        const joined = seamJoin(env, rowPath, index, pair);
        if (joined !== null) return { kind: 'char', ops: joined.ops, caret: joined.caret };
        // Different kinds: BS nibbles the cell on the LEFT of the seam — the
        // seat it stands on is that cell's own exit, so the old one-press STEP
        // onto that very same flank was a key that only moved the caret and
        // deleted nothing ("backspace just moved me"). Deleting IS the press.
        // (Del keeps its step: on the forward key the far face is a DIFFERENT
        // station, so the move is visible there.)
      }
      return tail(env, [...rowPath, index - 1], station, ctx);
    }
    const ref = refOfPath(rowPath);
    if (ref.at === 'cell') return rowSeam(env, ref.path, ref.index, station, ctx);
  }
  const fn = row.type === 'fn';

  // The argument start: with an EMPTY first argument the □ reading wins;
  // with content the head deletes (single-arg promote).
  if (fn && index === 0) {
    return headDelete(env, rowPath, row, station, ctx.functions);
  }

  // An empty fn argument left of the seam: the argument cell (and its comma)
  // collapse (the argCollapse helper).
  if (fn && index > 0 && args[index - 1] === null) {
    return argCollapse(env, rowPath, index - 1);
  }

  if (index === 0) {
    // Row start: nothing stands left — except the RADICAND's start strips the
    // root glyph (the radical is the container's opening fence).
    const ref = refOfPath(rowPath);
    if (ref.at === 'slot') {
      const parent = nodeAt(env, ref.path) as NodeJson;
      if (ref.slot === 'radicand' && parent.type === 'root') return rootStrip(env, ref.path, parent, station);
      // The assign glyph rule: the rhs row's start seam is the glyph zone
      // right of the `=`.
      if (ref.slot === 'rhs' && parent.type === 'assign') return assignGlyphDelete(env, ref.path, ctx.functions);
    }
    // The function-argument start station and the row seam painting at the
    // same spot are ONE station — the head rule extends to the
    // arg-content-start landing.
    if (ref.at === 'cell' && ref.index === 0) {
      const parent = nodeAt(env, ref.path) as NodeJson | null;
      if (parent !== null && parent.type === 'fn') return rowSeam(env, ref.path, 0, station, ctx);
    }
    return noopDecision(station); // rejection pattern (region start)
  }
  if (args[index - 1] === undefined || args[index - 1] === null) {
    return noopDecision(station); // an empty cell with nothing to its left
  }
  return tail(env, [...rowPath, index - 1], station, ctx);
}

// ——— caret-kind entries ———

function stationLeftOf(env: Envelope, caret: Caret, ctx: BsCtx): BackspaceDecision {
  // The caret sits at a content start with nothing of its own to take.
  const path = (caret as { path?: Path }).path ?? [];
  const ref = refOfPath(path);
  if (ref.at === 'cell') {
    // An ILLEGAL split's RIGHT face: this is the right cell's own start, one red
    // seam away from the left cell's end — a DIFFERENT station, so BS first hops
    // across the gap onto it (the ruled step-then-nibble, visible because the
    // caret really moves), and the next press deletes. The seam's own seat is
    // the OTHER face and nibbles at once (rowSeam below): one key, one answer
    // per face, and a noop never moves the caret.
    const row = nodeAt(env, ref.path);
    const pair = row !== null && isRowNode(row) ? illegalSeamPair(row, ref.index) : null;
    if (
      pair !== null &&
      seamJoin(env, ref.path, ref.index, pair) === null &&
      isTokenNode(pair.left) &&
      pair.left.type !== 'sub' &&
      pair.left.type !== 'unit'
    ) {
      return { kind: 'step', ...seamStep('left', flankStation([...ref.path, ref.index - 1], pair.left, 'right')) };
    }
    return rowSeam(env, ref.path, ref.index, caret, ctx);
  }
  if (ref.at === 'slot') {
    const parent = nodeAt(env, ref.path) as NodeJson;
    if (parent.type === 'root' && ref.slot === 'radicand') {
      // The RADICAND start strips the root glyph — the radicand promotes
      // inline, caret still in front of it.
      return rootStrip(env, ref.path, parent, caret);
    }
    if (parent.type === 'assign' && ref.slot === 'rhs') {
      // BS at the rhs start (a token's offset 0 landing here) is the `=`
      // glyph zone — the glyph rule fires.
      return assignGlyphDelete(env, ref.path, ctx.functions);
    }
  }
  return noopDecision(caret); // rejection pattern (region start)
}

function tokenStation(env: Envelope, caret: Extract<Caret, { kind: 'token' }>, ctx: BsCtx, bounds?: ParsedBounds): BackspaceDecision {
  const node = nodeAt(env, caret.path) as NodeJson;
  if (node.type === 'sub') {
    if (caret.label === undefined) return noopDecision(caret);
    if (caret.index > 0) return subLabelChar(node, caret.path, caret.label, caret.index);
    return subLabelAtStart(env, node, caret.path, caret.label, ctx);
  }
  // An ATOMIC cell (a unit label) has no in-token carriage: a state fed into
  // its text deletes the WHOLE cell, exactly like the gap behind it.
  if (node.type === 'unit') {
    const ref = refOfPath(caret.path);
    return ref.at === 'cell'
      ? exprCellDeath(env, ref, 'token-death', ctx.functions)
      : tokenDeath(env, caret.path, ctx.functions);
  }
  if (caret.index > 0) {
    if (ctx.ctrl) return ctrlLeftRun(env, node, caret.path, caret.index, ctx);
    const to: Caret = { kind: 'token', path: caret.path, index: caret.index - 1 };
    return charDrop(env, node, caret.path, caret.index - 1, to, ctx);
  }
  // A token START that IS a row boundary belongs to the ROW — the same reading
  // typing and forward Delete take from `bounds`. A flush structure's content
  // start (a bare power's base, the shape the `^` key mints) is the boundary in
  // front of the POWER, so BS is that seam's own rule (`5+|x²` + BS → `5|x²`,
  // the glyph left of the power); it used to dive into the base's one-cell row
  // and come back a silent dead key. At the row start the seam's own no-op
  // stands. A label's start keeps its own path (the sub rules above), and an
  // illegal split's right face claims no boundary at all, so its nibble stands.
  if (caret.label === undefined && bounds !== undefined) return rowSeam(env, bounds.path, bounds.index, caret, ctx);
  return stationLeftOf(env, caret, ctx);
}

function nodeStation(env: Envelope, caret: Extract<Caret, { kind: 'node' }>, ctx: BsCtx): BackspaceDecision {
  const node = nodeAt(env, caret.path) as NodeJson;
  const to: Caret = { kind: 'node', path: caret.path };
  if (caret.side !== undefined) {
    // The flank/border stations of a whole container (lone roots as well as
    // mid-row): BS from the AFTER-station fires the structure highlight for a
    // fenceless 2D structure (highlight, then delete WITH content — the
    // subscript included) and removes the movable closing fence for a fenced
    // container (`1/(a+b)|` + BS → `1/(a+b` — the two spots collapse once the
    // fence is gone). The BEFORE-station takes the ORDINARY left-consume
    // rules (the gap rules — the binding-glyph delete at a glyph zone; the
    // example: nothing to its left at a bare region = the silent no-op).
    if (caret.side === 'left') {
      const ref = refOfPath(caret.path);
      if (ref.at === 'cell') return rowSeam(env, ref.path, ref.index, caret, ctx);
      // The left flank of the rhs content (the slot-boundary station in
      // front of the rhs) is the glyph zone right of the `=`.
      const assignPath = atAssignRhsStart(env, caret);
      if (assignPath !== null) return assignGlyphDelete(env, assignPath, ctx.functions);
      return noopDecision(caret);
    }
    switch (node.type) {
      case 'frac':
      case 'pow':
      case 'root':
      case 'sub':
        return d5Gate(env, caret.path, caret, ctx);
      case 'fn':
        return fencedTail(env, caret.path, node, caret, ctx);
      default:
        return noopDecision(caret);
    }
  }
  switch (node.type) {
    case 'num':
    case 'sym':
    case 'unit': {
      // The node caret on a leaf reads as the token's right edge.
      if (ctx.ctrl) return tokenDeath(env, caret.path, ctx.functions);
      if (tokenText(node) === '') return tokenDeath(env, caret.path, ctx.functions);
      return charDrop(env, node, caret.path, tokenText(node).length - 1, to, ctx);
    }
    case 'fn':
    case 'sub':
    case 'frac':
    case 'pow':
    case 'root':
    case 'assign':
    case 'expr': // a node caret on the expr reads as its end seam — tail descends to the last cell
      return tail(env, caret.path, caret, ctx);
    case 'glyph': {
      // A side-less node caret on a glyph cell IS the seam in FRONT of it: the
      // glyph's drawn edge paints on that seam (OA-glyph-stations — the twin
      // OA-visual-trumps forbids), and a click or a seeded state may still
      // carry the caret there. BS takes the seam's rules, never the glyph under
      // the caret: the cell left of the seam, which for a fenceless 2D
      // structure means the D5 highlight — the same key at the same pixel.
      const ref = refOfPath(caret.path);
      return ref.at === 'cell' ? rowSeam(env, ref.path, ref.index, caret, ctx) : tail(env, caret.path, caret, ctx);
    }
    default:
      return noopDecision(caret);
  }
}

function slotStation(env: Envelope, caret: Extract<Caret, { kind: 'slot' }>, functions: ReadonlySet<string>): BackspaceDecision {
  const parent = nodeAt(env, caret.path) as NodeJson;
  switch (parent.type) {
    case 'frac':
    case 'pow':
    case 'root':
      return unwrap(env, caret.path, parent, caret, functions);
    case 'assign':
      // BS at either □ of an assign is the `=` glyph rule — the splice with
      // the other side empty coincides with the unwrap-promote, and
      // both-empty is the outright death inside assignGlyphDelete.
      return assignGlyphDelete(env, caret.path, functions);
    default:
      return noopDecision(caret); // an unaddressed slot: rejection pattern
  }
}

/** The cells a surviving content contributes when the structure it sat in
 *  stood as a CELL of an expr row. Null when the plain node placement is the
 *  legal shape already (a non-expr content, an fn argument cell — an args row
 *  holds exprs as arguments — or a root/slot ref). */
function promoteCells(env: Envelope, ref: Extract<Ref, { at: 'cell' }>, content: NodeJson): (NodeJson | null)[] | null {
  if (content.type !== 'expr') return null;
  const row = nodeAt(env, ref.path);
  if (row === null || row.type !== 'expr') return null;
  return rowArgs(content);
}

/** The promotion as the enclosing row's own CELLS — one place op rebuilding
 *  the row: the cells left of the dead structure, the promoted content, the
 *  cells right of it; the caret lands at the splice seam on the `facing` side
 *  of the promoted cells. Null when the plain node placement is the legal
 *  shape already: an expr never becomes a cell inside an expr, and the
 *  refusal of that nested shape is the silent death of the key (flagged
 *  2026-12-17; the row-valued unit label hit the same hole on 2026-12-18). */
function splicePromote(
  env: Envelope,
  ref: Extract<Ref, { at: 'cell' }>,
  content: NodeJson,
  facing: 'left' | 'right',
): { readonly ops: readonly Op[]; readonly caret: Caret } | null {
  const promoted = promoteCells(env, ref, content);
  if (promoted === null) return null;
  const cells = rowArgs(nodeAt(env, ref.path) as NodeJson);
  const newCells = [...cells.slice(0, ref.index), ...promoted, ...cells.slice(ref.index + 1)];
  const to: Caret = { kind: 'row', path: ref.path, index: ref.index + (facing === 'left' ? 0 : promoted.length) };
  return {
    ops: [{ op: 'place', node: { type: 'expr', cells: newCells } as NodeJson, at: replacePosOfRef(refOfPath(ref.path)), to }],
    caret: to,
  };
}

/** BS at a □ slot of a fenceless structure — the structure dies and the
 *  surviving sibling splices inline at its position, caret on the side the
 *  deleted slot faces; an empty sibling means outright death. Content that is
 *  itself an expr row splices in as the enclosing row's own CELLS: an expr
 *  never becomes a cell inside an expr, and the refusal of that nested shape
 *  was the flagged silent death of the key. */
function unwrap(env: Envelope, parentPath: Path, parent: NodeJson, station: Caret, functions: ReadonlySet<string>): BackspaceDecision {
  if (station.kind !== 'slot') return noopDecision(station);
  const slot = station.slot;
  const flow = slotsOf(parent); // declaration order == the flow order (frac/pow/root)
  const siblingSlot = flow.find((s) => s !== slot) ?? null; // a two-slot structure: the one other slot
  const sibling = siblingSlot === null ? null : slotValue(parent, siblingSlot);
  const ref = refOfPath(parentPath);
  if (siblingSlot === null || sibling === null) {
    // The sibling slot does not exist or is empty too → outright death,
    // nothing promoted (both slots empty → the structure dies) — pending-null
    // at an args cell (x + sqrt(□) → x+, ONLY the root structure dies).
    return outrightDeath(env, parentPath, 'unwrap', functions);
  }
  const facing = SLOT_PROMOTE_SIDE[slot] ?? 'left'; // the DELETED slot's side
  const spliced = ref.at === 'cell' ? splicePromote(env, ref, sibling, facing) : null;
  if (spliced !== null) return { kind: 'unwrap', ops: spliced.ops, caret: spliced.caret };
  const after = withRefSet(env, ref, sibling);
  const to = spliceStation(after, ref, facing);
  return { kind: 'unwrap', ops: [{ op: 'place', node: sibling, at: replacePosOfRef(ref), to }], caret: to };
}

function rowStationEntry(env: Envelope, caret: Extract<Caret, { kind: 'row' }>, ctx: BsCtx): BackspaceDecision {
  const row = nodeAt(env, caret.path) as NodeJson | null;
  if (row === null || !isRowNode(row)) return noopDecision(caret);
  const args = rowArgs(row);
  if (row.type === 'fn' && caret.index < args.length && args[caret.index] === null) {
    // The FIRST argument's □ kills the ENTIRE function; an empty argument
    // BEYOND the first carries NO placeholder — it collapses WITH its comma
    // instead.
    return caret.index === 0
      ? outrightDeath(env, caret.path, 'container-death', ctx.functions)
      : argCollapse(env, caret.path, caret.index);
  }
  return rowSeam(env, caret.path, caret.index, caret, ctx);
}

// ——— decideBackspace / backspace ———

/**
 * The pure BS decision at `caret` in `env`: the rule kind, at most one
 * mechanical op, the caret afterward, and the structure-highlight target (kind
 * 'highlight' applies nothing — the controller arms the transient UI state).
 * Throws caret-invalid on an unresolvable caret.
 */
export function decideBackspace(env: Envelope, caret: Caret, opts: BackspaceOpts = {}): BackspaceDecision {
  const ctx: BsCtx = {
    ctrl: opts.ctrl === true,
    highlighted: opts.highlighted,
    functions: opts.functions ?? dfltFunctions(),
  };
  // ONE reader: the key acts on the STATION's spot, never on the shape the
  // caller's caret happens to be spelled in. The same place answered two ways
  // before — reached at its token edge it deleted the character, reached as the
  // row junction on the same pixel it returned a noop that moved the caret and
  // deleted nothing (the flagged "backspace just moved me") — so every spelling
  // of a place now deletes the same thing, and the decision hands back that
  // place's own spelling.
  // An ATOMIC label (a unit) has no interior state at all: a caret fed INSIDE
  // one — a host, a stale store — is the WHOLE cell's death, exactly like the
  // gap behind it, never the left neighbour's character. Asked BEFORE the
  // inventory, because the in-label offset is an alias of the row edge beside
  // it and that edge's own rule would take the cell on its left.
  if (caret.kind === 'token' && nodeAt(env, caret.path)?.type === 'unit') {
    return tokenStation(env, caret, ctx);
  }
  const seat = stations(env).stationOf(caret);
  if (seat === null) {
    throw new EngineError('caret-invalid', `decideBackspace: caret does not resolve (${JSON.stringify(caret)})`);
  }
  const key = seat.caret;
  switch (seat.spot.kind) {
    case 'tok':
      return tokenStation(env, key as Extract<Caret, { kind: 'token' }>, ctx, seat.bounds);
    case 'seam':
      return rowStationEntry(env, key as Extract<Caret, { kind: 'row' }>, ctx);
    case 'after':
      return nodeStation(env, key as Extract<Caret, { kind: 'node' }>, ctx);
    case 'void':
      return key.kind === 'slot'
        ? slotStation(env, key, ctx.functions)
        : key.kind === 'row'
          ? rowStationEntry(env, key, ctx)
          : noopDecision(caret); // the empty formula: the silent no-op
    case 'none':
      return noopDecision(caret); // a place no key acts on (an atomic document)
  }
}

/** Apply one Backspace to the session: decide + apply the emitted op (the
 *  highlight decision applies nothing — the same state object comes back for
 *  the controller to arm its transient UI state). Pure. */
export function backspace(state: EditingState, opts: BackspaceOpts = {}): EditingState {
  const decision = decideBackspace(envelopeOf(state), state.caret, {
    ...opts,
    functions: opts.functions ?? new Set(state.vocabulary?.functions ?? defaultStaticVocabulary.functions),
  });
  return applyOps(state, decision.ops); // one key = one undo unit
}

// ——— Forward Delete (the mirrors + the named no-op defaults) ———

export interface DeleteOpts {
  readonly ctrl?: boolean;
  /** The armed highlight target (the confirming Del deletes it with content). */
  readonly highlighted?: Path | null;
  /** The session's function names for the call-adjacency fold; the
   *  `forwardDelete` wrapper derives this from the state. */
  readonly functions?: ReadonlySet<string>;
}

export type DeleteKind =
  | 'noop'
  | 'gap' // Del at the left-edge station of an illegal pair's gap merges the sides
  | 'char'
  | 'token-death'
  | 'glyph' // the binding operator glyph removed (Del at an operator gap)
  | 'close-fence' // the movable close glyph removed (Del at a fenced content end)
  | 'open-fence' // the opening fence removed (Del at a group's left flank)
  | 'container-death' // an empty fenced container dies whole (the empty-group reading, via Del)
  | 'highlight' // the forward structure highlight's first press (transient, nothing logs)
  | 'step' // the one move an illegal seam demands before the nibble
  | 'delete-structure'; // confirm: the highlighted structure deletes WITH its content

export interface DeleteDecision {
  readonly kind: DeleteKind;
  readonly ops: readonly Op[];
  readonly caret: Caret;
  /** The target structure's path (present on highlight + delete-structure). */
  readonly target?: Path;
}

const delNoop = (caret: Caret): DeleteDecision => ({ kind: 'noop', ops: [], caret });

/** The decision-wide context: the armed highlight, the session's function
 *  names, the inventory the seat came from, and the `=` glyph zone (the place
 *  whose right side is an assign's `=` — asked once per key, of the inventory). */
interface DelCtx {
  readonly ctrl: boolean;
  readonly highlighted?: Path | null;
  readonly functions: ReadonlySet<string>;
  readonly lhsEnd: Path | null;
}

/** Del's whole-token death: the word-delete mirror's freeing mechanics (identical to BS). */
function delTokenDeath(env: Envelope, path: Path, functions: ReadonlySet<string>): DeleteDecision {
  const decision = tokenDeath(env, path, functions);
  return { kind: 'token-death', ops: decision.ops, caret: decision.caret };
}

/** Forward mirror of exprCellDeath: Del at an expr seam splices the facing
 *  glyph cell out with one deleteAt (the seam caret stays put — adjustRowCaret
 *  keeps the index); the expr's last cell kills the expr node itself. Never a
 *  manufacturing splice. A death that leaves a function name directly before a
 *  `(` glyph hands the paren span to the call (the same adjacency fold the
 *  leftward death applies), the caret at the seam after the completed call. */
function delExprCell(
  env: Envelope,
  ref: Extract<Ref, { at: 'cell' }>,
  caret: Caret,
  functions: ReadonlySet<string> = dfltFunctions(),
): DeleteDecision {
  const spill = baseFenceSpill(env, ref);
  if (spill !== null) return { kind: 'open-fence', ops: spill.ops, caret: spill.caret };
  const row = nodeAt(env, ref.path);
  if (row !== null && row.type === 'expr') {
    const cells = rowArgs(row);
    if (cells.length === 1) {
      const death = tokenDeath(env, ref.path);
      return { kind: 'glyph', ops: death.ops, caret: death.caret };
    }
    const spliced = [...cells.slice(0, ref.index), ...cells.slice(ref.index + 1)];
    const fold = ref.index > 0 ? callFoldAt(spliced, ref.index - 1, (name) => functions.has(name)) : null;
    if (fold !== null) {
      const to: Caret = { kind: 'row', path: ref.path, index: ref.index };
      return {
        kind: 'glyph',
        ops: [{ op: 'place', node: { type: 'expr', cells: fold.cells } as NodeJson, at: replacePosOfRef(refOfPath(ref.path)), to }],
        caret: to,
      };
    }
  }
  return { kind: 'glyph', ops: [{ op: 'deleteAt', at: posOfRef(ref) }], caret };
}

/** The forward surgery on a num/sym/unit token: `keep` is the surviving text
 *  (the char at the caret for the char-delete, everything right for the
 *  word-delete within the token / everything after the first char at gaps).
 *  The unit label re-validates; empty/unrepresentable remains are the death. */
function forwardText(
  env: Envelope,
  node: NodeJson,
  path: Path,
  keep: string,
  to: Caret,
  ctx: { ctrl: boolean; functions: ReadonlySet<string> },
): DeleteDecision {
  const ref = refOfPath(path);
  if (node.type === 'sym') {
    if (keep === '') return delTokenDeath(env, path, ctx.functions);
    const replacement = symOf(keep);
    const fold = foldIntoCall(env, ref, replacement, ctx.functions);
    if (fold !== null) return { kind: 'char', ops: fold.ops, caret: fold.to };
    return { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  if (node.type === 'num') {
    if (keep === '') return delTokenDeath(env, path, ctx.functions);
    const replacement = numFromText(keep);
    return replacement === null
      ? delTokenDeath(env, path, ctx.functions)
      : { kind: 'char', ops: [{ op: 'place', node: replacement, at: replacePosOfRef(ref), to }], caret: to };
  }
  return delNoop(to);
}

// ——— the spot dispatch ———
//
// The key acts on the PLACE, never on the shape the caller's caret happens to
// be spelled in — the same four spots Backspace routes on, because a place has
// one left side and one right side and the two keys are the two halves of one
// mirror. Measured on the shared corpus, forty of the places Del can stand on
// answered two ways by spelling; the worst of them were dead keys at live
// pixels (`5|1/2` did nothing, the same pixel reached as a row junction
// highlighted the fraction) and keys deleting BACKWARDS (a caret fed into the
// right half of a unit label deleted the label to its LEFT). The forward half
// of a place is what the caret looks at: the character at an in-token offset,
// the cell in front of a seam, the whole structure a left flank faces.

/** Del at an IN-TOKEN place: the character AT the offset leaves the token
 *  (caret stays); at the token's END the place looks ahead into its row.
 *  A token edge can SPELL a row boundary (`bounds`) — the place then belongs to
 *  the ROW, exactly as it does for typing: a flush structure's content start
 *  (a bare-token base, a sub's base label) is the boundary in front of the
 *  power, so what stands ahead is the whole STRUCTURE and the key is the D5
 *  gate, never the first letter of the base. */
function delTokenSpot(env: Envelope, seat: Station, ctx: DelCtx): DeleteDecision {
  const caret = seat.caret as Extract<Caret, { kind: 'token' }>;
  const node = nodeAt(env, caret.path) as NodeJson;
  if (node.type === 'sub') return delSubSpot(env, node, caret, seat.bounds, ctx);
  if (caret.index === 0 && seat.bounds !== undefined) {
    return forwardAt(env, seat.bounds.path, seat.bounds.index, caret, ctx);
  }
  const text = tokenText(node);
  if (caret.index >= text.length) return forwardGap(env, caret, ctx); // the token's right edge: the gap right of it
  const keep = ctx.ctrl ? text.slice(0, caret.index) : text.slice(0, caret.index) + text.slice(caret.index + 1);
  return forwardText(env, node, caret.path, keep, caret, ctx);
}

/** Del in a subscript: the character at the offset leaves the label, and the
 *  empty shrink is legal (the □ state) — only a shape-breaking non-empty
 *  remainder no-ops. A label's own END is a named no-op: the script sits on a
 *  line of its own and the base's end is followed by that line, not by the
 *  row's next cell (the cross-label order is unruled — see RULES). */
function delSubSpot(
  env: Envelope,
  node: NodeJson,
  caret: Extract<Caret, { kind: 'token' }>,
  bounds: { readonly path: Path; readonly index: number } | undefined,
  ctx: DelCtx,
): DeleteDecision {
  if (caret.label === undefined) return delNoop(caret);
  // the label's START spells the row boundary in front of the sub's cell — the
  // row owns that key (a letter still edits the name; everything else is the row's)
  if (caret.index === 0 && bounds !== undefined) return forwardAt(env, bounds.path, bounds.index, caret, ctx);
  const text = subLabelText(node, caret.label);
  if (caret.index >= text.length) {
    // the SCRIPT's end is the sub's own content end, and as an assign's lhs it
    // faces the `=` — the glyph zone, exactly like every other lhs end
    return ctx.lhsEnd !== null ? assignGlyphDeleteFwd(env, ctx.lhsEnd, ctx.functions) : delNoop(caret);
  }
  const next = shrinkSubLabel(node, caret.label, caret.index);
  if (next === null) return delNoop(caret);
  return { kind: 'char', ops: [{ op: 'place', node: next, at: replacePosOfRef(refOfPath(caret.path)), to: caret }], caret };
}

/** Del at a row's own SEAM: the cell in front of the place (the shared
 *  boundary rule set). The pending-cell readings are the VOID spot's, and the
 *  row's end is the same place whether it is spelled as the seam or in-token. */
function delSeamSpot(env: Envelope, caret: Extract<Caret, { kind: 'row' }>, ctx: DelCtx): DeleteDecision {
  return forwardAt(env, caret.path, caret.index, caret, ctx);
}

/** Del at a whole structure's FLANK: the structure is what the caret faces, so
 *  a fenceless 2D one arms the highlight (the confirming Del deletes it WITH
 *  its content) and the fn head stays atomic (named no-op). The AFTER-station
 *  looks past the structure — the ordinary forward rules of the gap ahead. */
function delFlankSpot(env: Envelope, caret: Extract<Caret, { kind: 'node' }>, ctx: DelCtx): DeleteDecision {
  if (caret.side !== 'left') return forwardGap(env, caret, ctx);
  const node = nodeAt(env, caret.path) as NodeJson;
  return isD5Structure(node) ? d5Gate(env, caret.path, caret, ctx) : delNoop(caret);
}

/** Del at a VOID place — an empty fixed slot (□), a pending argument cell, the
 *  empty formula. A □ slot and the empty formula have nothing to their right
 *  (named no-ops); a pending argument cell is `delPendingCell`'s. */
function delVoidSpot(env: Envelope, caret: Caret, ref: Ref, ctx: DelCtx): DeleteDecision {
  if (ref.at !== 'cell') return delNoop(caret);
  return delPendingCell(env, ref.path, ref.index, caret, ctx);
}

/** Del at a PENDING argument cell: the FIRST one kills the whole call, one
 *  BEYOND it collapses WITH its comma (the arguments close ranks, `sin(x,□)` →
 *  `sin(x)` — no placeholder past the first). One rule for both places the same
 *  border can be reached on: the □'s own void station and the neighbour's edge
 *  a fed caret spells it as. */
function delPendingCell(env: Envelope, rowPath: Path, index: number, caret: Caret, ctx: DelCtx): DeleteDecision {
  const row = nodeAt(env, rowPath);
  if (row === null || row.type !== 'fn') return delNoop(caret);
  if (index === 0) return { kind: 'container-death', ops: tokenDeath(env, rowPath, ctx.functions).ops, caret };
  const collapsed = argCollapse(env, rowPath, index);
  return { kind: 'glyph', ops: collapsed.ops, caret: collapsed.caret };
}

/**
 * The pure forward-Delete decision. It reads the STATION (the place the caret
 * stands on) and routes on the place's spot — the char-delete and word-delete
 * mirrors (the character right of the caret, caret stays put; everything right
 * within the token, the whole right-adjacent TEXT token at a gap), the forward
 * structure highlight before a fenceless 2D structure (kind 'highlight',
 * nothing logs; the confirming Del, opts.highlighted = the armed target,
 * deletes the structure WITH its content), the `=` glyph zone at an assign's
 * lhs end, the movable close fence at a container's content end.
 * UNRULED mirrors are NAMED silent no-ops (the rejection pattern): Del at a □
 * slot, Del facing a nested row, Del past the rightmost right-adjacent token, a
 * label's own end. A dangling close fence node still dies whole.
 */
export function decideDelete(env: Envelope, caret: Caret, opts: DeleteOpts = {}): DeleteDecision {
  const inv = stations(env);
  const seat = inv.stationOf(caret);
  if (seat === null) {
    // An ATOMIC label (a unit) has no interior place at all: a caret fed INSIDE
    // one — a host, a stale store — is the WHOLE cell's death, exactly like the
    // gap behind it (a unit's in-label caret elsewhere resolves onto the row
    // edge it rests on, and then the edge's own rule runs).
    if (caret.kind === 'token' && nodeAt(env, caret.path)?.type === 'unit') {
      const ref = refOfPath(caret.path);
      const functions = opts.functions ?? dfltFunctions();
      return ref.at === 'cell'
        ? delExprCell(env, ref, caret, functions)
        : delTokenDeath(env, caret.path, functions);
    }
    throw new EngineError('caret-invalid', `decideDelete: caret does not resolve (${JSON.stringify(caret)})`);
  }
  // The `=` glyph zone is asked of the PLACE's spelling, never the caller's: a
  // caret reached through an alias must not answer differently from the place.
  const ctx: DelCtx = {
    ctrl: opts.ctrl === true,
    highlighted: opts.highlighted,
    functions: opts.functions ?? dfltFunctions(),
    lhsEnd: atAssignLhsEnd(env, inv, seat.caret),
  };
  const key = seat.caret;
  switch (seat.spot.kind) {
    case 'tok':
      return delTokenSpot(env, seat, ctx);
    case 'seam':
      return delSeamSpot(env, key as Extract<Caret, { kind: 'row' }>, ctx);
    case 'after':
      return delFlankSpot(env, key as Extract<Caret, { kind: 'node' }>, ctx);
    case 'void':
      return delVoidSpot(env, key, seat.spot.ref, ctx);
    case 'none':
      return delNoop(caret); // a place no key acts on (an atomic document)
  }
}


/** Del at a closed fn's content end: the movable close glyph dies and the call
 *  unfences (see `unfence`) — `sin(a+b|)` + Del → `sin(<seam>|a+b`, the caret
 *  staying at the seam where the `)` stood. One op. */
function flipCloseFwd(env: Envelope, containerPath: Path, container: NodeJson): DeleteDecision {
  const unfenced = unfence(env, containerPath, container);
  return { kind: 'close-fence', ops: unfenced.ops, caret: unfenced.caret };
}

/** The ONE boundary rule set: Del where a cell stands ahead in the row at
 *  `rowPath` (`index` = that cell). Every forward entry point funnels here —
 *  a row's own seam, a token's in-token exit, a flank's after-station, the
 *  ancestor walk — so the same pixel can never answer two ways. */
function forwardAt(env: Envelope, rowPath: Path, index: number, caret: Caret, ctx: DelCtx): DeleteDecision {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return delNoop(caret);
  const args = rowArgs(row);
  if (index < args.length) {
    const target = args[index];
    return target === null ? delPendingCell(env, rowPath, index, caret, ctx) : forwardCell(env, rowPath, index, target, caret, ctx);
  }
  // The row's own END: a CLOSED call standing there loses its movable `)`
  // (the nearest character ahead, `sin(a+b|)` + Del → `sin(<seam>a+b`); an
  // assign's lhs end is the `=` glyph zone; anything else continues in the
  // ANCESTOR row past this row's cell — a bare row end has nothing ahead.
  if (row.type === 'fn') return isClosed(row) ? flipCloseFwd(env, rowPath, row) : delNoop(caret);
  if (ctx.lhsEnd !== null) return assignGlyphDeleteFwd(env, ctx.lhsEnd, ctx.functions);
  const ref = refOfPath(rowPath);
  return ref.at === 'cell' ? forwardAscend(env, ref, caret, ctx) : delNoop(caret);
}

/** Del facing the CELL at `index` — the row's own next cell. */
function forwardCell(
  env: Envelope,
  rowPath: Path,
  index: number,
  target: NodeJson,
  caret: Caret,
  ctx: DelCtx,
): DeleteDecision {
  const row = nodeAt(env, rowPath) as NodeJson;
  // An ILLEGAL seam facing the caret: same-kind cells re-join into one, a
  // different kind steps the caret onto the far flank first (both keys mirror).
  const pair = illegalSeamPair(row, index);
  // The caret may already BE the pair's right face: where the left cell claims
  // no edge (an atomic unit label) the boundary has ONE station, spelled at the
  // right cell's own start, and the step would move the caret onto itself.
  const atRightFace = caret.kind === 'token' && caret.index === 0 && samePath(caret.path, [...rowPath, index]);
  if (pair !== null && !atRightFace) {
    const joined = seamJoin(env, rowPath, index, pair);
    if (joined !== null) return { kind: 'gap', ops: joined.ops, caret: joined.caret };
    if (isTokenNode(pair.right) && pair.right.type !== 'sub' && pair.right.type !== 'unit') {
      return { kind: 'step', ...seamStep('right', flankStation([...rowPath, index], pair.right, 'left')) };
    }
  }
  // A flat glyph cell and an ATOMIC unit label ahead die WHOLE (one deleteAt
  // splice), never a char peel — the forward mirror of the cell's own death.
  if (target.type === 'glyph' || target.type === 'unit') {
    return delExprCell(env, { at: 'cell', path: rowPath, index }, caret, ctx.functions);
  }
  // A fenceless 2D structure ahead arms the highlight (the forward gate); a
  // nested row or a container ahead stays a named no-op.
  if (isD5Structure(target)) return d5Gate(env, [...rowPath, index], caret, ctx);
  if (isRowNode(target) || target.type === 'fn') return delNoop(caret);
  if (!isTokenNode(target)) return delNoop(caret);
  if (ctx.ctrl) return delTokenDeath(env, [...rowPath, index], ctx.functions);
  return forwardText(env, target, [...rowPath, index], tokenText(target).slice(1), caret, ctx);
}

/** Del at the place the caret stands on, looking right: the `=` glyph zone of
 *  an assign's lhs end first, then the gap into its own row. Root and slot
 *  content ends sit past the tree edge (named no-ops). */
function forwardGap(
  env: Envelope,
  caret: Caret,
  ctx: DelCtx,
): DeleteDecision {
  if (caret.kind === 'empty') return delNoop(caret);
  const ref = refOfPath(caret.path);
  if (ref.at === 'cell') return forwardAt(env, ref.path, ref.index + 1, caret, ctx);
  // A slot's own content end has nothing of its own to the right — that is
  // where the assign's `=` stands, and the glyph zone takes the key. Never
  // before the ROW rules of a cell: a call's movable `)` and an illegal pair
  // are drawn nearer than the `=` behind them.
  return ctx.lhsEnd !== null ? assignGlyphDeleteFwd(env, ctx.lhsEnd, ctx.functions) : delNoop(caret);
}

/** The ancestor walk: the caret at a cell's right edge whose own row ends
 *  there, but the visual gap continues in the parent row past that cell.
 *  Ascend cell-by-cell: a closed call whose content ends at this gap loses its
 *  movable close (opening up, `unfence`); the first cell actually ahead is the
 *  boundary rule set's. */
function forwardAscend(
  env: Envelope,
  startRef: Extract<Ref, { at: 'cell' }>,
  caret: Caret,
  ctx: DelCtx,
): DeleteDecision {
  let cellRef: Extract<Ref, { at: 'cell' }> = startRef;
  for (;;) {
    const row = nodeAt(env, cellRef.path) as NodeJson | null;
    if (row === null || !isRowNode(row)) return delNoop(caret);
    const args = rowArgs(row);
    const next = cellRef.index + 1;
    // The cell the caret climbed OUT of: its content ends at this gap, so a
    // CLOSED call standing there loses its movable `)` — the nearest character
    // ahead (`1+sin(2)|` + Del). Checked before the row's own close: the
    // innermost fence is the first one the caret faces.
    const holder = args[cellRef.index];
    if (holder !== null && holder !== undefined && holder.type === 'fn' && isClosed(holder)) {
      return flipCloseFwd(env, [...cellRef.path, cellRef.index], holder);
    }
    if (row.type === 'fn' && next >= args.length && isClosed(row)) {
      return flipCloseFwd(env, cellRef.path, row);
    }
    // A PENDING argument ahead is nearer than any fence behind it: it collapses
    // with its comma before the climb reaches the call's own `)`.
    if (next < args.length && args[next] === null) {
      return delPendingCell(env, cellRef.path, next, caret, ctx);
    }
    if (next < args.length && args[next] !== null) {
      return forwardCell(env, cellRef.path, next, args[next] as NodeJson, caret, ctx);
    }
    const rowRef = refOfPath(cellRef.path);
    if (rowRef.at === 'cell') {
      cellRef = rowRef;
      continue;
    }
    return delNoop(caret); // the tree edge: named no-op
  }
}

/** Apply one forward Delete to the session (the mirrors; the no-op decisions
 *  change nothing). Pure. */
export function forwardDelete(state: EditingState, opts: DeleteOpts = {}): EditingState {
  const decision = decideDelete(envelopeOf(state), state.caret, {
    ctrl: opts.ctrl,
    highlighted: opts.highlighted,
    functions: opts.functions ?? new Set(state.vocabulary?.functions ?? defaultStaticVocabulary.functions),
  });
  return applyOps(state, decision.ops); // one key = one undo unit
}
