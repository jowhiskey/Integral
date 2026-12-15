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
// Converted shape (the ruled, minimal, deterministic one): an implicit
// multiply row of EXACTLY [num, sym] whose symbol name is a unit of the
// session's vocabulary (the whole run — the longest match, `mm` → the unit
// `mm`, never a shorter suffix) becomes unit{value: num, unit: sym.name}.
// Unknown runs and every other layout stay exactly as typed (the legal
// fallback); a settle never matches prefix-blind or partial runs.
// 2026-12-15 rework (ruling 7's re-expression): inside an expr the same
// conversion matches ADJACENT CELLS [num, sym-known] / [num, valueless-unit-
// known] and collapses them into one unit cell (a whole-expr place op).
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
import { isImplicitRow, withRefSet } from './internal.js';
import { applyOp, envelopeOf, type EditingState, type Position } from './ops.js';
import { unitSetOf } from './policy.js';

/** A convertible unit run, in pre-order: the v1 shape (an implicit multiply
 *  row of exactly [num, sym-known]) or the expr shape (2026-12-15 rework,
 *  ruling 7's re-expression: adjacent expr cells [num, sym-known] or
 *  [num, valueless-unit-known] — the typed form of a run that autoconverted
 *  to a valueless unit cell). Null when none exists. */
type SettleTarget =
  | { readonly kind: 'pair'; readonly path: Path }
  | { readonly kind: 'expr'; readonly path: Path; readonly index: number };

function findSettle(env: Envelope, units: ReadonlySet<string>): SettleTarget | null {
  const visit = (node: NodeJson, path: Path): SettleTarget | null => {
    if (node.type === 'expr') {
      const cells = rowArgs(node);
      for (let i = 0; i + 1 < cells.length; i += 1) {
        const a = cells[i];
        const b = cells[i + 1];
        if (a === null || b === null || a.type !== 'num') continue; // number-followed-only (OA-unit-attach)
        if (b.type === 'sym' && units.has((b as { name: string }).name)) return { kind: 'expr', path, index: i };
        if (
          b.type === 'unit' && (b as { value?: unknown }).value == null &&
          units.has((b as { unit: string }).unit)
        ) {
          return { kind: 'expr', path, index: i };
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
    if (node.type === 'op' || node.type === 'fn') {
      const args = rowArgs(node);
      if (isImplicitRow(node) && args.length === 2) {
        const [a, b] = args as readonly (NodeJson | null)[];
        if (
          a !== null && b !== null && a.type === 'num' && b.type === 'sym' &&
          units.has((b as { name: string }).name)
        ) {
          return { kind: 'pair', path };
        }
      }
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

/** Map a caret that lived around/inside the pair onto the converted unit:
 *  label-position token carets carry their offset onto the unit's label,
 *  in-number token carets onto the unit's value, the pair seam between
 *  value and run maps to the label start, and the seam after the run maps
 *  to the label's END token caret — the text-editor right edge of the
 *  token: typing extends the run, Left steps letter-wise, Right exits.
 *  The seam before maps to the station left of the whole unit; every other
 *  caret survives where it still resolves (a replace never shifts). */
function mappedCaret(caret: Caret, pairPath: Path, runLen: number, after: Envelope): Caret {
  if (caret.kind === 'token' && caret.path.length === pairPath.length + 1 && hasPrefix(caret.path, pairPath)) {
    const step = caret.path[pairPath.length];
    if (step === 1) return { kind: 'token', path: pairPath, index: caret.index }; // in the run's letters
    if (step === 0) return { kind: 'token', path: [...pairPath, 'value'], index: caret.index }; // in the number
  }
  if (caret.kind === 'row' && caret.path.length === pairPath.length && hasPrefix(caret.path, pairPath)) {
    if (caret.index >= 2) return { kind: 'token', path: pairPath, index: runLen }; // right after the run
    if (caret.index === 1) return { kind: 'token', path: pairPath, index: 0 }; // between value and run
    return outsideCaret(after, pairPath, 'left');
  }
  return caretResolvesIn(after, caret) ? caret : outsideCaret(after, pairPath, 'right');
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
    if (target.kind === 'pair') {
      const pair = nodeAt(env, target.path) as NodeJson;
      const [value, run] = rowArgs(pair) as readonly (NodeJson | null)[];
      const unitNode = {
        type: 'unit',
        value: value as NodeJson,
        unit: (run as { name: string }).name,
      } as NodeJson;
      const after = withRefSet(env, ref, unitNode);
      state = applyOp(state, {
        op: 'place',
        node: unitNode,
        at,
        to: mappedCaret(state.caret, target.path, (run as { name: string }).name.length, after),
      }, { extendOpenUnit: opts.extendOpenUnit === true });
      continue;
    }
    // The expr shape (ruling 7): adjacent cells [num, run] collapse into one
    // unit cell — the whole expr rebuilds in a single place op.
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
