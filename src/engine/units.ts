// Unit-run settlement (rework session 2b-2) — the S-051 typing half.
//
// The contract: a letter run typed after a number is an ordinary symbol run
// WHILE it is typed (the glyph-less implicit pair the typing surface
// produces); the vocabulary-dependent conversion into an attached UnitNode
// fires ON LEAVING the run — any non-letter key, arrow away, click away
// (docs/context/interaction.md, S-051 C; S-104 granularizes the units it
// makes). The leave events are editor-layer moments, so this module is a
// pure engine function the CONTROLLER (or any host harnessing the engine)
// calls at its leave points; the typing surface itself stays one-token-one-
// op. One converted run = exactly one place op = one log entry; undo
// restores the symbol run and its caret byte-exactly (S-083 patterns).
//
// Converted shape (the ruled, minimal, deterministic one): adjacent expr
// cells [num, sym] whose symbol name is a unit of the session's vocabulary
// (the whole run — the longest match, `mm` → the unit `mm`, never a shorter
// suffix) collapse into one unit cell unit{value: num, unit: sym.name}
// (a whole-expr place op). Unknown runs and every other layout stay exactly
// as typed (the legal fallback); a settle never matches prefix-blind or
// partial runs.
//
// Undo discipline (OA-undo-units, 2026-12-05): a settle is one place op.
// By default it is its OWN log entry (undo restores the symbol run and its
// caret byte-exactly, S-083); with `extendOpenUnit` (the controller passes
// it while the typing run is still open) the op JOINS the run's undo unit —
// undo then walks back to before the run (the bare value) and redo replays
// typing + conversion, so the unit-ness itself is redoable.

import type { Envelope, NodeJson } from '../ast/json.js';
import {
  caretResolvesIn,
  nodeAt,
  refOfPath,
  rowArgs,
  slotValue,
  slotsOf,
  type Caret,
  type Path,
} from './caret.js';
import { exitStation } from './nav.js';
import { withRefSet } from './internal.js';
import { applyOp, envelopeOf, type EditingState, type Position } from './ops.js';
import { unitSetOf } from './policy.js';

/** A convertible unit run, in pre-order: adjacent expr cells
 *  [num, sym-known] or [num, valueless-unit-known] (2026-12-15 rework,
 *  ruling 7's re-expression — the typed form of a run that autoconverted
 *  to a valueless unit cell). Null when none exists. */
interface SettleTarget {
  readonly path: Path;
  readonly index: number;
}

function findSettle(env: Envelope, units: ReadonlySet<string>): SettleTarget | null {
  const visit = (node: NodeJson, path: Path): SettleTarget | null => {
    if (node.type === 'expr') {
      const cells = rowArgs(node);
      for (let i = 0; i + 1 < cells.length; i += 1) {
        const a = cells[i];
        const b = cells[i + 1];
        if (a === null || b === null || a.type !== 'num') continue; // number-followed-only (OA-unit-attach)
        if (b.type === 'sym' && units.has((b as { name: string }).name)) return { path, index: i };
        if (
          b.type === 'unit' && (b as { value?: unknown }).value == null &&
          units.has((b as { unit: string }).unit)
        ) {
          return { path, index: i };
        }
      }
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        if (cell === null) continue;
        const found = visit(cell, [...path, i]);
        if (found !== null) return found;
      }
      return null;
    }
    if (node.type === 'fn') {
      const args = rowArgs(node);
      for (let i = 0; i < args.length; i++) {
        const cell = args[i];
        if (cell === null) continue;
        const found = visit(cell, [...path, i]);
        if (found !== null) return found;
      }
      return null;
    }
    for (const slot of slotsOf(node)) {
      const child = slotValue(node, slot);
      if (child === null) continue;
      const found = visit(child, [...path, slot]);
      if (found !== null) return found;
    }
    return null;
  };
  return env.root === null ? null : visit(env.root, []);
}

/** Whether `path` starts with the given prefix steps. */
const hasPrefix = (path: Path, prefix: Path): boolean =>
  prefix.length <= path.length && prefix.every((step, i) => step === path[i]);

/** The caret's station directly outside the converted unit — the mapped
 *  position for a caret that lived ON the pair's seams. */
function outsideCaret(after: Envelope, pairPath: Path, side: 'left' | 'right'): Caret {
  return exitStation(after, pairPath, side) ?? { kind: 'node', path: pairPath };
}

/** The expr-shape caret mapping (ruling 7's re-expression): the adjacent
 *  [num, run] cells at `exprPath[index..index+1]` become ONE unit cell at
 *  `index` — in-number carets map onto the unit's value, in-run carets onto
 *  its label, the seam before the pair stays, the seam between the two
 *  maps to the label start, the seam after the run to the label end, and
 *  deeper seams shift down with the splice. */
function mappedExprCaret(caret: Caret, exprPath: Path, index: number, runLen: number, after: Envelope): Caret {
  if (caret.kind === 'token' && caret.path.length === exprPath.length + 1 && hasPrefix(caret.path, exprPath)) {
    const step = caret.path[exprPath.length];
    if (step === index) return { kind: 'token', path: [...exprPath, index, 'value'], index: caret.index }; // in the number
    if (step === index + 1) return { kind: 'token', path: [...exprPath, index], index: caret.index }; // in the run → the label
  }
  if (caret.kind === 'row' && caret.path.length === exprPath.length && hasPrefix(caret.path, exprPath)) {
    if (caret.index <= index) return caret; // the seam before the pair keeps its index (the unit sits at index)
    if (caret.index === index + 1) return { kind: 'token', path: [...exprPath, index], index: 0 }; // between num and run
    if (caret.index === index + 2) return { kind: 'token', path: [...exprPath, index], index: runLen }; // after the run
    return { kind: 'row', path: exprPath, index: caret.index - 1 }; // deeper seams shift with the splice
  }
  return caretResolvesIn(after, caret) ? caret : outsideCaret(after, [...exprPath, index], 'right');
}

/**
 * Settle every convertible unit run in the state (S-051 conversion on
 * leave). Pure: returns the next state — the SAME object when nothing is
 * convertible (no op, no log growth, no caret change). Every conversion is
 * one place op; the caret maps onto the unit per the position it addressed
 * in the run. `opts.extendOpenUnit` (OA-undo-units, 2026-12-05): when true
 * and the log is non-empty, each conversion op JOINS the last log entry
 * instead of appending its own — the controller sets it while the typing
 * run is open, so undo walks back to before the run (the bare value) and
 * redo replays the conversion (the unit), keeping unit undo fully
 * redoable. Default: one log entry per conversion (S-083).
 */
export function settleUnits(state: EditingState, opts: { readonly extendOpenUnit?: boolean } = {}): EditingState {
  const units = unitSetOf(state);
  for (;;) {
    const env = envelopeOf(state);
    const target = findSettle(env, units);
    if (target === null) return state;
    const ref = refOfPath(target.path);
    const at: Position = ref.at === 'root'
      ? { at: 'replaceRoot' }
      : ref.at === 'slot'
        ? { at: 'replaceSlot', path: ref.path, slot: ref.slot }
        : { at: 'replaceCell', path: ref.path, index: ref.index };
    // Adjacent cells [num, run] collapse into one unit cell — the whole expr
    // rebuilds in a single place op.
    const exprNode = nodeAt(env, target.path) as NodeJson;
    const cells = rowArgs(exprNode);
    const value = cells[target.index] as NodeJson;
    const runCell = cells[target.index + 1] as NodeJson;
    const runName = runCell.type === 'sym'
      ? (runCell as { name: string }).name
      : (runCell as { unit: string }).unit;
    const unitNode = { type: 'unit', value, unit: runName } as NodeJson;
    const node = {
      type: 'expr',
      cells: [...cells.slice(0, target.index), unitNode, ...cells.slice(target.index + 2)],
    } as NodeJson;
    const after = withRefSet(env, ref, node);
    state = applyOp(state, {
      op: 'place',
      node,
      at,
      to: mappedExprCaret(state.caret, target.path, target.index, runName.length, after),
    }, { extendOpenUnit: opts.extendOpenUnit === true });
  }
}
