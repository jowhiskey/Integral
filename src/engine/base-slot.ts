// The base slot is an operand slot. A power's base holds ONE legal operand — a
// number, a symbol, a unit, a structure, or one closed paren span with content
// between the parens (ast/validation.ts baseAcceptsValue) — or the PENDING
// OPERAND, the empty row that paints the seam and types as the operand's own
// home, or the □ (null: the slot waiting for its first key). Nothing else may
// stand there, and this module is the one place that keeps it so — for every
// key, not per key.
//
// It keeps it with ONE move in two directions: a run of cells crossing the
// boundary between the base slot and the row in front of the power.
//
//   EXPEL — a base holding anything else lets go of its content into that row
//   and the slot is left pending. A dangling fence, an operator, half a fence:
//   none of them is a base, so none of them stays in one, and the seam then
//   says exactly what is true — this exponent has no base.
//
//   ADOPT — a pending base takes back the closed paren span standing flush in
//   front of the power, and the exponent reattaches. That is what a paren in a
//   power's base is FOR: `x/y|^2`, a `(` in front of the fraction, `+5` at the
//   base's end, `)` — and the document is `(x/y+5)^2` without deleting and
//   retyping the exponent. `)` `^` `2` typed on an empty page is the same
//   document, built from the right.
//
// ops.ts runs the settlement on every mutating op, so no key can leave an
// illegal base behind and no key has to know either rule: the keyboard types,
// the settlement makes the base honest, the seam paints.

import type { Envelope, NodeJson } from '../ast/json.js';
import { baseAcceptsValue } from '../ast/validation.js';
import { isRowNode, rowArgs, slotIsBroken, slotValue, slotsOf, setSlot, type Caret, type Path } from './caret.js';
import { glyphOf, samePath } from './internal.js';

/** The pending-operand spelling of a slot: the empty row, never a □. */
const pendingBase = (): NodeJson => ({ type: 'expr', cells: [] } as NodeJson);

/** The row at the power's base, as a node JSON. */
const baseRow = (content: (NodeJson | null)[]): NodeJson => ({ type: 'expr', cells: content } as NodeJson);

/**
 * Settle every power in the tree, and return the caret mapped onto the pixel it
 * held. Both repairs move whole cells, so the caret crosses the boundary with
 * them; nothing else in the tree is touched.
 */
export function settleBaseSlots(env: Envelope, caret: Caret): Caret {
  let to = caret;
  const map = (remap: (at: Caret) => Caret): void => {
    to = remap(to);
  };
  const visit = (node: NodeJson | null, path: Path): void => {
    if (node === null) return;
    if (isRowNode(node)) {
      const cells = rowArgs(node);
      if (node.type === 'expr') settleRow(cells, path, map);
      cells.forEach((cell, i) => visit(cell, [...path, i]));
      return;
    }
    for (const slot of slotsOf(node)) visit(slotValue(node, slot), [...path, slot]);
  };
  visit(env.root, []);
  return to;
}

/**
 * One flat row, right to left. A move at cell `i` rewrites only indices ≥ i —
 * the expelled run lands AT `i`, the adopted span ends at `i` — so a single
 * right-to-left pass reads every power on a settled index. A move can open the
 * next one (an expel can leave a span closed in front of the power it spilled
 * past), so the pass repeats while anything moves: every move strictly
 * decreases illegal bases and pending-bases-with-a-span-in-front, so it ends.
 */
function settleRow(
  cells: (NodeJson | null)[],
  rowPath: Path,
  map: (remap: (at: Caret) => Caret) => void,
): void {
  while (settlePass(cells, rowPath, map)) {
    /* one move can open another */
  }
}

/** One right-to-left pass over the row's powers; true when it moved anything. */
function settlePass(
  cells: (NodeJson | null)[],
  rowPath: Path,
  map: (remap: (at: Caret) => Caret) => void,
): boolean {
  let moved = false;
  for (let i = cells.length - 1; i >= 0; i -= 1) {
    const cell = cells[i];
    // `undefined` after a move that shortened the row: the index is past it.
    if (cell === null || cell === undefined) continue;
    if (cell.type === 'pow' && settlePower(cells, i, rowPath, map)) moved = true;
  }
  return moved;
}

/** One power at cell `i`: let go of what is no base, or take back the span that
 *  is. True when the row changed. */
function settlePower(
  cells: (NodeJson | null)[],
  i: number,
  rowPath: Path,
  map: (remap: (at: Caret) => Caret) => void,
): boolean {
  const pow = cells[i] as NodeJson;
  if (!baseAcceptsValue(slotValue(pow, 'base'))) return expelBase(cells, i, rowPath, map);
  if (!slotIsBroken(pow, 'base')) return false;
  const start = spanStartEndingAt(cells, i);
  if (start === null) return false;
  const run = cells.splice(start, i - start); // the span leaves the row …
  const power = cells[start] as NodeJson; // … and the power takes its place
  setSlot(power, 'base', baseRow(run));
  map((at) => intoBase(at, rowPath, start, i, start));
  return true;
}

/** The base lets go: its cells land in the row where the power stood, and the
 *  slot is left pending. One splice — the seam says the exponent has no base. */
function expelBase(
  cells: (NodeJson | null)[],
  i: number,
  rowPath: Path,
  map: (remap: (at: Caret) => Caret) => void,
): boolean {
  const pow = cells[i] as NodeJson;
  const base = slotValue(pow, 'base');
  if (base === null) return false;
  const run = base.type === 'expr' ? [...rowArgs(base)] : [base];
  if (run.length === 0) return false;
  setSlot(pow, 'base', pendingBase());
  cells.splice(i, 0, ...run);
  map((at) => outOfBase(at, rowPath, i, run.length));
  return true;
}

/**
 * The `(` index of the closed paren span ENDING at `end` (exclusive) of a row,
 * when the span holds content and stands at the row's own fence depth 0 — the
 * group flush in front of a power must be a group of THIS row, never one that
 * is itself inside a fence the user just opened (or opening a fence in front of
 * `(a+b)^2`'s base would instantly unwrap again). Null when the cell left of
 * `end` closes no group at all.
 */
function spanStartEndingAt(cells: readonly (NodeJson | null)[], end: number): number | null {
  if (end < 3 || glyphOf(cells[end - 1] ?? null) !== ')') return null;
  let depth = 0;
  for (let j = end - 1; j >= 0; j -= 1) {
    const glyph = glyphOf(cells[j]);
    if (glyph === ')') depth += 1;
    else if (glyph === '(') {
      depth -= 1;
      if (depth === 0) {
        // `()` holds nothing a base could be; a nested `(` means this is no group.
        return end - j > 2 && fenceDepthBefore(cells, j) === 0 ? j : null;
      }
    }
  }
  return null;
}

/** The fence depth standing at index `at` of a row: its `(` minus its `)` to the
 *  left. A stray `)` never digs below zero — it is no fence of this row. */
function fenceDepthBefore(cells: readonly (NodeJson | null)[], at: number): number {
  let depth = 0;
  for (let j = 0; j < at; j += 1) {
    const glyph = glyphOf(cells[j]);
    if (glyph === '(') depth += 1;
    else if (glyph === ')') depth = Math.max(0, depth - 1);
  }
  return depth;
}

/** The step `path` takes below `rowPath`, or null when it is not under it. */
const stepUnder = (path: Path, rowPath: Path): { readonly step: unknown; readonly rest: Path } | null => {
  if (path.length <= rowPath.length) return null;
  if (!samePath(path.slice(0, rowPath.length), rowPath)) return null;
  return { step: path[rowPath.length], rest: path.slice(rowPath.length + 1) };
};

/**
 * A caret crossing INTO the base slot: the run `[from, to)` of the row at
 * `rowPath` becomes the content of the power standing at `at`, so a caret in
 * the run follows it in, a caret further right keeps its own cell (only its
 * index shifts), and everything else stays put. `|` = the caret:
 *
 *   adopt  [ ( x | + y ) pw([ ]^2) ]  →  [ pw([ ( x | + y ) ]^2) ]
 */
function intoBase(caret: Caret, rowPath: Path, from: number, to: number, at: number): Caret {
  if (caret.kind === 'empty') return caret;
  const lost = to - from - 1; // cells the row loses: the run becomes one cell
  if (caret.kind === 'row' && samePath(caret.path, rowPath)) {
    if (caret.index < from) return caret;
    if (caret.index <= to) return { ...caret, path: [...rowPath, at, 'base'], index: caret.index - from };
    return { ...caret, index: caret.index - lost };
  }
  const under = stepUnder(caret.path, rowPath);
  if (under === null || typeof under.step !== 'number') return caret;
  const step = under.step;
  if (step > to) return { ...caret, path: [...rowPath, step - lost, ...under.rest] };
  if (step === to) return { ...caret, path: [...rowPath, at, ...under.rest] };
  if (step < from) return caret;
  return { ...caret, path: [...rowPath, at, 'base', step - from, ...under.rest] };
}

/**
 * A caret crossing OUT of the base slot: the slot's content leaves for the row
 * at `at` (n cells, the power then standing at `at + n`). A caret in the slot —
 * its own row's gaps included — follows the content out; a caret at or left of
 * the power keeps its gap; a caret further right shifts by the cells the row
 * gained. `|` = the caret:
 *
 *   expel  [ pw([ ( x | ) ^2) ]  →  [ ( x | ) pw([ ]^2) ]
 */
function outOfBase(caret: Caret, rowPath: Path, at: number, n: number): Caret {
  if (caret.kind === 'empty') return caret;
  const gained = n - 1; // cells the row gains: one cell becomes the run
  if (caret.kind === 'row') {
    if (samePath(caret.path, rowPath)) {
      return caret.index > at ? { ...caret, index: caret.index + gained } : caret;
    }
    if (samePath(caret.path, [...rowPath, at, 'base'])) {
      return { ...caret, path: rowPath, index: at + caret.index };
    }
  }
  const under = stepUnder(caret.path, rowPath);
  if (under === null || typeof under.step !== 'number') return caret;
  const step = under.step;
  if (step > at) return { ...caret, path: [...rowPath, step + gained, ...under.rest] };
  if (step < at) return caret;
  // The power's own cell: the slot's content becomes the row's cells around it.
  if (under.rest[0] === 'base') {
    const inner = under.rest.slice(1);
    return typeof inner[0] === 'number'
      ? { ...caret, path: [...rowPath, at + inner[0], ...inner.slice(1)] }
      : { ...caret, path: [...rowPath, at, ...inner] }; // the bare spelling: the token becomes the cell
  }
  return { ...caret, path: [...rowPath, at + n, ...under.rest] };
}
