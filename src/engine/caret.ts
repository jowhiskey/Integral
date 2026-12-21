// Caret geography: paths into the tree and the caret as a pure data value.
//
// The spec owns the representation decision: "Caret = path into the tree
// (node + index), owned by the editing engine; no UIDs, no caret state in
// JSON." A path is a list of steps from the root — a numeric step indexes an
// args row (fn args, or an expr's cells), a string step names a fixed-arity
// slot by its JSON field name. Everything here works on the JSON envelope
// (NodeJson), not on node class instances: the reducer transforms envelopes and
// this module is the one tree walk over them, so no second implementation ever
// duplicates fromJSON's parse.
//
// Where the caret may STAND is not answered here: the station inventory owns the
// places (`stations(env).stationOf`) and `caretResolvesIn` is its answer.

import { numText, type Envelope, type NodeJson } from '../ast/json.js';
import { isEmptyExprRow } from '../ast/nodes.js';

/** Fixed-arity child slots by their JSON field name. */
export type SlotName = 'num' | 'den' | 'base' | 'exp' | 'radicand' | 'index' | 'lhs' | 'rhs';

/** One step down the tree: an args-row index (number) or a slot name (string). */
export type Step = number | SlotName;

/** Path from the root to a node. `[]` is the root node itself. */
export type Path = readonly Step[];

/** Which slots each node type owns. A slot name only addresses a node of the
 *  owning type — `frac.num` is valid on a frac, never on a pow. */
const SLOTS: Readonly<Record<NodeJson['type'], readonly SlotName[]>> = {
  num: [],
  sym: [],
  fn: [],
  frac: ['num', 'den'],
  pow: ['base', 'exp'],
  root: ['radicand', 'index'],
  sub: [],
  // a unit label is a leaf: its text is addressed in-token, it owns no slot
  unit: [],
  // assign (the `=` key): lhs/rhs slots, each any single node or null
  assign: ['lhs', 'rhs'],
  // expr/glyph: an expr's cells are addressed by numeric steps (like an args
  // row), so it owns no named slots; a glyph cell is a leaf.
  expr: [],
  glyph: [],
};

/**
 * The caret, as engine-owned data:
 * - `empty`   — the whole formula is empty (root null); the one defined
 *               empty-formula caret state.
 * - `node`    — on the node at `path` (leaf or container, `[]` = root). A
 *               side-less node caret on a num/sym reads as the token's START
 *               (its cell's left face); the token's own offsets are the `token`
 *               kind.
 *               Additive `side`: `side: 'left'` = the station directly
 *               against the structure's left edge (the glyph zone between
 *               the preceding separator and the structure), `side: 'right'`
 *               = the mirror against its right edge (the outside station
 *               the delete-structure highlight fires from). Valid on whole
 *               containers (group/fn/frac/pow/root + sub). Produced by the
 *               movement spine at mid-row glyph zones and slot/root
 *               boundaries (a lone root's border included); never
 *               serialized.
 * - `slot`    — in an empty fixed slot of the node at `path`.
 * - `row`     — insertion point into a row (fn args, or an expr's cells):
 *               index 0..row.length (row.length = after the last cell). A
 *               null entry in an fn row is not addressed by this — it is
 *               an empty slot like any other, addressed structurally by
 *               index when an op targets it. Expr cells are never null.
 * - `token`   — inside a text-like token: on the node at `path`, at character
 *               offset `index` (0..len of the addressed text). Numbers and
 *               symbols glue/split at any caret offset; the trailing decimal
 *               dot of a `dot`-flagged number is part of the text. A unit's
 *               label is letter-wise addressable exactly like a symbol name.
 *               A `sub` node's two label strings are addressable one at a
 *               time: a token caret on a `sub` carries `label` choosing the
 *               string `index` addresses ('base' | 'sub' — additive field,
 *               present exactly for sub nodes; its absence addresses the
 *               plain token text of num/sym/unit). Function heads stay
 *               atomic.
 * - `boundary` — pure additive flag (on every non-empty kind): armed by the
 *               Space key at a SLOT token edge (sub labels);
 *               at root/row-cell edges and row seams the Space key splices
 *               the gap cell eagerly instead; the NEXT same-type input
 *               starts a new node instead of gluing; no visible mark, never
 *               serialized. Any caret relocation or movement produces fresh
 *               carets without the flag, disarming it.
 */
export interface CaretBoundary {
  readonly boundary?: true;
}

/** Which of a `sub` node's two label strings a token caret addresses
 *  (required exactly on sub nodes). */
export type SubLabel = 'base' | 'sub';

/** The whole-structure border sides of a lone container's node caret
 *  (additive — `before` reads as left in JSON). */
export type NodeSide = 'left' | 'right';

export type Caret =
  | ({ readonly kind: 'empty' } & CaretBoundary)
  | ({ readonly kind: 'node'; readonly path: Path; readonly side?: NodeSide } & CaretBoundary)
  | ({ readonly kind: 'slot'; readonly path: Path; readonly slot: SlotName } & CaretBoundary)
  | ({ readonly kind: 'row'; readonly path: Path; readonly index: number } & CaretBoundary)
  | ({ readonly kind: 'token'; readonly path: Path; readonly index: number; readonly label?: SubLabel } & CaretBoundary);

/** Byte-level caret equality (JSON of the caret value) — the reducer's
 *  same-state clamp, the nav resolvers, and the controller's run-boundary
 *  checks share it. */
export function sameCaret(a: Caret, b: Caret): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The rendered text of a number or symbol token (what the editor shows and
 * what the in-token offset addresses). A number's text is the text it was
 * typed with (`50.0` stays `50.0`) plus an in-progress trailing decimal point
 * (`5.` has length 2) — see `numText`. A unit's text is its label (addressed
 * exactly like a symbol name). A `sub` node's text depends on which label a
 * specific caret carries — see `subLabelText`; plain `tokenText` does not
 * address sub. Everything else is not an in-token token (0).
 */
export function tokenText(node: NodeJson): string {
  if (node.type === 'num') return numText(node);
  if (node.type === 'sym') return node.name;
  if (node.type === 'unit') return node.unit;
  return '';
}

/** The one sub label string a token caret addresses: the caret's
 *  `label` field selects it; it is required on sub nodes. */
export function subLabelText(node: NodeJson, label: SubLabel): string {
  if (node.type !== 'sub') return '';
  return label === 'base' ? (node as { base: string }).base : (node as { sub: string }).sub;
}

/** True iff the node is a text-like in-token token (num, sym, or a unit,
 *  whose label is the addressed text). Sub labels are addressed caret-wise,
 *  not by this predicate. */
export function isTokenNode(node: NodeJson): boolean {
  return node.type === 'num' || node.type === 'sym' || node.type === 'unit';
}

// ——— Refs: where content sits or will land (the envelope-level analog of a
// caret, used by the policy layers to address insertion/swap targets) ———

/** Where content sits or will land: the root, a fixed slot, an args cell. */
export type Ref =
  | { readonly at: 'root' }
  | { readonly at: 'slot'; readonly path: Path; readonly slot: SlotName }
  | { readonly at: 'cell'; readonly path: Path; readonly index: number };

/** The ref of the node at `path` (its container position in the envelope). */
export function refOfPath(path: Path): Ref {
  if (path.length === 0) return { at: 'root' };
  const step = path[path.length - 1];
  return typeof step === 'number'
    ? { at: 'cell', path: path.slice(0, -1), index: step }
    : { at: 'slot', path: path.slice(0, -1), slot: step };
}

/** The absolute path a ref addresses. */
export function pathOfRef(ref: Ref): Path {
  switch (ref.at) {
    case 'root':
      return [];
    case 'slot':
      return [...ref.path, ref.slot];
    case 'cell':
      return [...ref.path, ref.index];
  }
}

// ——— JSON-level resolution (NodeJson, never node instances) ———

type JsonRecord = Record<string, unknown> & { type: NodeJson['type'] };

/** The fixed slots a node type owns. The ORDER here is the declaration order of
 *  the JSON fields and nothing more: the traversal order (what the caret walks,
 *  what pends first) is the inventory's slot layout, one table in
 *  `stations.ts`. */
export function slotsOf(node: NodeJson): readonly SlotName[] {
  return SLOTS[node.type];
}

/** True iff `node` owns the given slot. */
export function hasSlot(node: NodeJson, slot: SlotName): boolean {
  return slotsOf(node).includes(slot);
}

/** True iff the slot holds the BROKEN spelling — an empty row. A broken slot
 *  is a PENDING OPERAND: its content left, it is ONE place (the slot itself),
 *  and evaluation refuses it. The void spelling (null) is the other half of the
 *  same place: it paints a □ and fills the same way. */
export function slotIsBroken(node: NodeJson, slot: SlotName): boolean {
  return node.type === 'pow' && slot === 'base' && isEmptyExprRow(slotValue(node, slot));
}

/** Slot content: undefined and null are the same empty slot (the spec's
 *  empty-slot rule — root.index omitted = null = square root). */
export function slotValue(node: NodeJson, slot: SlotName): NodeJson | null {
  const value = (node as JsonRecord)[slot];
  return value === undefined || value === null ? null : (value as NodeJson);
}

/** Set a slot's content on a JSON node (working copy only — envelopes handed
 *  to the reducer are fresh clones the reducer owns). */
export function setSlot(node: NodeJson, slot: SlotName, content: NodeJson | null): void {
  (node as JsonRecord)[slot] = content;
}

/** True iff the node is an n-ary row container (fn args — and expr, whose
 *  flat cells are addressed by numeric steps exactly like an args row). */
export function isRowNode(node: NodeJson): boolean {
  return node.type === 'fn' || node.type === 'expr';
}

/** The child row of a row container, as a mutable array (working copy):
 *  an fn's `args`, an expr's `cells` (never null entries there — expr
 *  cells are never empty slots, so a `fill` position always rejects). */
export function rowArgs(node: NodeJson): (NodeJson | null)[] {
  const args = node.type === 'expr' ? (node as JsonRecord).cells : (node as JsonRecord).args;
  if (!Array.isArray(args)) {
    throw new Error('engine: row node without args/cells array (fromJSON output always has one)');
  }
  return args as (NodeJson | null)[];
}

/** Resolve a path against an envelope. Null when any step leaves the tree —
 *  a node that is not a row container, an out-of-range index, an unowned
 *  slot, or a null slot along the way. */
export function nodeAt(env: Envelope, path: Path): NodeJson | null {
  let current: NodeJson | null = env.root;
  for (const step of path) {
    if (current === null) return null;
    if (typeof step === 'number') {
      if (!isRowNode(current)) return null;
      const args = rowArgs(current);
      if (step < 0 || step >= args.length) return null;
      current = args[step] ?? null;
    } else {
      if (!hasSlot(current, step)) return null;
      current = slotValue(current, step);
    }
  }
  return current;
}

/** The ONE cell of a row that is a power's BARE base spelled as a one-cell
 *  row — `base: expr([cell])`, the shape the `^` key mints — as opposed to the
 *  bare spelling `base: cell`. The two are ONE place: a base holds one operand
 *  and takes no second cell, so such a row is TRANSPARENT — it owns no place
 *  of its own, the inventory builds through it to the cell, and its boundaries
 *  are the power's (the enclosing row's boundary in front of the POWER, and no
 *  boundary behind it). Null for every other row. Live here, not in the
 *  inventory: the typing surface asks the same question, and one reading is
 *  what keeps the two from disagreeing about which spelling it is. */
export function soloBaseRowOf(env: Envelope, rowPath: Path): NodeJson | null {
  const row = nodeAt(env, rowPath);
  if (row === null || row.type !== 'expr') return null;
  const args = rowArgs(row);
  if (args.length !== 1) return null;
  const cell = args[0];
  if (cell === null || cell === undefined) return null;
  const owner = refOfPath(rowPath);
  if (owner.at !== 'slot' || owner.slot !== 'base') return null;
  return nodeAt(env, owner.path)?.type === 'pow' ? cell : null;
}

// ——— Splice adjustment ———
//
// When an args row splices (insert at index i / delete at index i) every
// position addressed through that row shifts with it. Without adjustment a
// caret that pointed at arg n would silently end up addressing a different
// node after the splice — validity alone would not catch it. The rule:
// coordinates in the spliced row's address space move with the splice; a
// position that lived inside the deleted arg falls back to the seam (the
// insertion point where the removal happened).

export const samePrefix = (path: Path, prefix: Path): boolean =>
  prefix.length <= path.length && prefix.every((step, i) => step === path[i]);

/** The path a caret addresses a node through: the node itself for `node`, the
 *  owning parent for `slot`, the row container for `row` (empty: no node at
 *  all). Shared with ops.ts, whose removal fallbacks ask "was whatever the
 *  caret pointed at inside this subtree?" */
export function entryPath(caret: Caret): Path {
  switch (caret.kind) {
    case 'empty':
      return [];
    case 'node':
    case 'slot':
    case 'row':
    case 'token':
      return caret.path;
  }
}

/** Numeric step by which a caret's address enters the spliced row, or null
 *  when it does not pass through the row's coordinate space. */
function throughRow(entry: Path, row: Path): number | null {
  if (entry.length <= row.length || !samePrefix(entry, row)) return null;
  const step = entry[row.length];
  return typeof step === 'number' ? step : null;
}

/** Rebuild a caret with the numeric step at `depth` of its path replaced. */
function withStep(caret: Caret, depth: number, step: number): Caret {
  switch (caret.kind) {
    case 'empty':
      throw new Error('engine: empty caret cannot pass through a row');
    case 'node':
    case 'slot':
    case 'row':
    case 'token': {
      const path = [...caret.path];
      path[depth] = step;
      return { ...caret, path };
    }
  }
}

/**
 * Adjust a caret for a splice (insert: delta +1, delete: delta -1) of the
 * args row at `row`, index `i`. Positions addressed through the row shift
 * with the splice; anything inside a deleted arg falls back to the seam
 * (row insertion point at the removal position). Carets that survive
 * byte-identically are returned as-is (reference-stable, never rebuilt).
 */
export function adjustRowCaret(caret: Caret, row: Path, i: number, delta: -1 | 1): Caret {
  const entry = entryPath(caret);
  const n = throughRow(entry, row);
  if (n === null) {
    // The address does not pass through the spliced row. Only a row caret
    // ON the row itself (container == row) still lives in its coordinate.
    if (caret.kind === 'row' && caret.path.length === row.length && samePrefix(caret.path, row)) {
      const m = caret.index;
      if (delta === 1) return m >= i ? { ...caret, index: m + 1 } : caret;
      // deleting index i: before it stays, at/after it moves down; a caret
      // exactly at the seam stays (the seam index remains in range — i was
      // a valid arg index, so i <= length-1 still holds after removal).
      return m > i ? { ...caret, index: m - 1 } : caret;
    }
    return caret;
  }
  // The address enters the row at numeric step n.
  if (delta === 1) {
    return n >= i ? withStep(caret, row.length, n + 1) : caret;
  }
  if (n > i) return withStep(caret, row.length, n - 1);
  if (n < i) return caret;
  // n === i: the whole address (at any depth) lived inside the deleted arg.
  return { kind: 'row', path: row, index: i };
}
