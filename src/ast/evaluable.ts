// Evaluation gate: a pure tree walk checking that all slots are filled and no
// operator is dangling. Incomplete trees are legal JSON but not evaluable.
//
// Scope (structural, by definition): isEvaluable() answers "is this tree
// structurally complete — every slot filled, every operator known and used
// with a legal arity?" — nothing more. Two structural cases are refused here
// because no evaluator can produce a value for them: an UNCLOSED call
// (close:false) and a call with an EMPTY args row (`sin()`), which is a call
// with no argument — the same incompleteness, not an arity question. It is
// still NOT a guarantee that evaluation succeeds: an unknown function name
// passes this gate and throws at evaluation, because function EXISTENCE is a
// runtime concern of the evaluating scope (host-defined functions may be
// unknown to this layer). Hosts that need a semantic guarantee must attempt
// the evaluation or check names against their own scope. This boundary is
// deliberate and pinned by tests.

import {
  AssignNode,
  ExprNode,
  FractionNode,
  FunctionNode,
  MathNode,
  PowerNode,
  RootNode,
  SubscriptNode,
  SymbolNode,
  UnitNode,
  assignLhsName,
  exprGatePasses,
} from './nodes.js';

/**
 * A node that carries a unit's LABEL but no value of its own: a bare unit
 * cell, or a power over one. Such a node is no value by itself — the
 * valueless rule is a rule about the ROW, so it becomes a quantity only beside
 * another evaluable operand (`50 [mm]` evaluates, `[mm]`, `[mm]^2` and `[mm]^x`
 * alone do not). A one-cell expr unwraps: structure slots hold exprs. An
 * exponent slot holding nothing is INCOMPLETE, not valueless — no value stands
 * anywhere in that row yet.
 * Exported for the host's evaluation boundary (its DAG): a host that
 * reports WHY a tree declines must apply exactly this rule, never a copy.
 */
export function unitOnly(node: MathNode | null): boolean {
  if (node === null) return false;
  if (node.type === 'expr') {
    const cells = (node as ExprNode).cells;
    return cells.length === 1 && unitOnly(cells[0]);
  }
  if (node.type === 'unit') return (node as UnitNode).unit !== '';
  if (node.type === 'pow') {
    const pow = node as PowerNode;
    return pow.exp !== null && pow.base !== null && unitOnly(pow.base);
  }
  return false;
}

/**
 * The evaluation gate. `atRoot` marks the envelope's root call: assignment-ness
 * is an eval state that lives only at the ROOT (an assign nested in a slot —
 * seedable via fromJSON — refuses per this structural gate).
 */
export function isEvaluable(node: MathNode | null): boolean {
  return isEvaluableAt(node, true);
}

function isEvaluableAt(node: MathNode | null, atRoot: boolean): boolean {
  if (node === null) {
    return false;
  }
  switch (node.type) {
    case 'num':
      return true;
    case 'sym':
      return (node as SymbolNode).name !== '';
    case 'fn': {
      const fn = node as FunctionNode;
      // close === false: the movable closing fence is absent — unbalanced
      // states stand structurally refused (the existing gate, no new rule).
      // An EMPTY args row is refused the same way: `sin()` is not a call the
      // evaluator can compute (`Too few arguments`), so the gate must not
      // promise a value for it either.
      return (
        fn.close !== false &&
        fn.name !== '' &&
        fn.args.length > 0 &&
        fn.args.every((arg) => isEvaluableAt(arg, false))
      );
    }
    case 'frac':
      return isEvaluableAt((node as FractionNode).num, false) && isEvaluableAt((node as FractionNode).den, false);
    case 'pow':
      return isEvaluableAt((node as PowerNode).base, false) && isEvaluableAt((node as PowerNode).exp, false);
    case 'root': {
      const root = node as RootNode;
      // mroot with a null index is the empty-index-slot state — incomplete.
      return (
        isEvaluableAt(root.radicand, false) &&
        !(root.mroot && root.index === null) &&
        (root.index === null || isEvaluableAt(root.index, false))
      );
    }
    case 'sub':
      return (node as SubscriptNode).base !== '' && (node as SubscriptNode).sub !== '';
    case 'unit':
      // A unit label is never a value by itself — it is the label half of a
      // quantity whose number is the cell beside it (see the expr case).
      return false;
    case 'assign': {
      // Assignment-ness is an EVAL STATE at the ROOT only — an assign
      // nested in a slot (seedable via fromJSON) refuses here. At the root:
      // the lhs one bare SymbolNode with a non-empty name OR one label-legal
      // SubscriptNode (assignLhsName), + the rhs evaluable. Every other lhs
      // shape (empty, number, multi-node row, group, structure, unit) is
      // DECLINED evaluation — storable, renders, the node persists (no
      // structural dissolve); the state flips live with the lhs content, so a
      // label that frees the lhs re-arms evaluation in the same keystroke.
      if (!atRoot) return false;
      const assign = node as AssignNode;
      return assignLhsName(assign.lhs) !== null && isEvaluableAt(assign.rhs, false);
    }
    case 'glyph':
      // A flat glyph cell is never a value by itself — the enclosing expr
      // parses the row (see the expr case).
      return false;
    case 'expr': {
      // isEvaluable(expr) = the pairwise gate passes + every non-glyph cell
      // is evaluable or a bare unit + at least one cell actually carries a
      // value (the valueless-unit rule: `50 [mm]` is a quantity, `[mm]` alone
      // is a label) + a try-toMathNode succeeds (a mathjs parse throw —
      // dangling fence, trailing glyph, … — means incomplete, never a value).
      const expr = node as ExprNode;
      if (expr.cells.length === 0 || !exprGatePasses(expr.cells)) return false;
      if (!expr.cells.every((cell) => cell.type === 'glyph' || isEvaluableAt(cell, false) || unitOnly(cell))) {
        return false;
      }
      if (!expr.cells.some((cell) => cell.type !== 'glyph' && !unitOnly(cell))) return false;
      try {
        expr.toMathNode();
        return true;
      } catch {
        return false;
      }
    }
  }
}
