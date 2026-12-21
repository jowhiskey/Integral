// Typed validation errors and structural budgets for the fromJSON boundary.
//
// The JSON envelope is untrusted input: every rejection at the boundary is a
// typed ValidationError (still an Error for plain catch paths), and budget
// overruns are ValidationLimitError so hosts can distinguish "this payload is
// over a documented budget" from other malformed input. The budgets exist so
// the layer never emits a tree its own evaluation engine cannot evaluate:
// an n-ary op chain folds to a binary chain as deep as its arg count, and
// mathjs evaluate() recurses per fold level (measured: a left-folded add
// chain dies with a stack overflow between 1500 and 2000 levels on this
// runtime), so the node budget must stay well below that.

import { scanExprUnits, tokenSeams, type ExprOperandKind, type ExprUnitToken } from './nodes.js';

/** Structural budgets enforced by fromJSON. Exported so hosts can apply the
 *  same limits at their own input seams (text import, paste, API payloads). */
export const AST_LIMITS = {
  /** Maximum node depth (root = depth 1) of a deserialized tree. */
  maxDepth: 100,
  /** Maximum number of node objects in one envelope. */
  maxNodes: 500,
} as const;

/** Base class of every fromJSON rejection: a typed validation error. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** A payload exceeded a structural budget (depth or node count). */
export class ValidationLimitError extends ValidationError {
  readonly kind: 'maxDepth' | 'maxNodes';
  readonly limit: number;

  constructor(kind: 'maxDepth' | 'maxNodes', limit: number, message: string) {
    super(message);
    this.name = 'ValidationLimitError';
    this.kind = kind;
    this.limit = limit;
  }
}

// ——— The pow-base rule ———
//
// A pow base must be ONE operand unit: a multi-unit expr base must be fully
// paren-wrapped (the paren span is the only way to exponentiate a product —
// `2+3` as a base reads ambiguously, `(2+3)^2` is explicit). A unit label IS
// one operand unit, so `mm^2` needs no exception: the number a unit belongs to
// is never inside it (a unit carries no value), which is what keeps
// `50mm^2` reading 50·mm² and never (50mm)². Fractions/roots are immune: their
// 2D structure shows the grouping without parens. This predicate walks raw
// JSON (unknown input at the contract boundary AND the reducer's working copy
// alike) and returns a human-readable description of the FIRST violation, or
// null.

/** Raw-JSON glyph-cell check (the walk here is on untrusted JSON, not nodes). */
function isGlyphJson(value: unknown, glyph?: string): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.type !== 'glyph') return false;
  return glyph === undefined || rec.glyph === glyph;
}

/** One token of the raw expr-cell scan — the nodes.ts scan, applied to
 *  untrusted JSON. Exported for the engine's span-aware structure-key grab. */
export type ExprUnitTokenJson = ExprUnitToken;

/** True when the factor a raw slot/chain BEGINS with is a numeral — the
 *  byte-parallel mirror of nodes.ts numeralLed (a power's base, a fraction's
 *  numerator, a slot expr's first cell). */
function numeralLedJson(cell: unknown): boolean {
  let cur = cell;
  while (cur !== null && typeof cur === 'object') {
    const node = cur as { readonly type?: unknown; readonly base?: unknown; readonly num?: unknown; readonly cells?: unknown };
    if (node.type === 'num') return true;
    if (node.type === 'pow') cur = node.base ?? null;
    else if (node.type === 'frac') cur = node.num ?? null;
    else if (node.type === 'expr') cur = Array.isArray(node.cells) && node.cells.length > 0 ? node.cells[0] : null;
    else return false;
  }
  return false;
}

/** The operand-unit kind of a non-glyph raw cell (mirrors nodes.ts
 *  exprOperandKindOf: num; sym + sub; unit; every other node is a structure
 *  cell — read as `num` when the factor it begins with is numeral-led). */
function exprCellKindJson(cell: unknown): ExprOperandKind {
  const t = (cell as { type?: unknown }).type;
  if (t === 'num') return 'num';
  if (t === 'sym' || t === 'sub') return 'sym';
  if (t === 'unit') return 'unit';
  return numeralLedJson(cell) ? 'num' : 'structure';
}

/** The operand-unit scan of a raw expr cells array (a span reports its opening
 *  cell through its closing cell, end exclusive). Separator glyphs and fences
 *  are not units. Exported for the engine's structure-key grab. */
export function exprUnitTokensJson(cells: readonly unknown[]): ExprUnitTokenJson[] {
  return scanExprUnits(
    cells,
    (cell) => (isGlyphJson(cell) ? (cell as { glyph: string }).glyph : null),
    exprCellKindJson,
  );
}

/** The illegal-juxtaposition seams of a raw expr cells array. The seam is
 *  rendered FROM THE GATE — this is the gate's own pairwise check per
 *  boundary. Exported so the editing engine's matchers (and the editor's seam
 *  paint) consume the same predicate the projection gate runs. */
export function exprSeamIndicesJson(cells: readonly unknown[]): number[] {
  return Array.isArray(cells) ? tokenSeams(exprUnitTokensJson(cells)) : [];
}

/** True iff the raw expr cells pass the pairwise gate (no illegal seam) —
 *  the raw-JSON mirror of nodes.ts exprGatePasses. */
export function exprGatePassesJson(cells: readonly unknown[]): boolean {
  return exprSeamIndicesJson(cells).length === 0;
}

/** Top-level operand-unit scan of a raw expr cells array: returns the unit
 *  count and whether the whole expr is one paren span (fully
 *  paren-wrapped). */
function rawExprUnits(cells: unknown): { count: number; singleSpan: boolean } {
  if (!Array.isArray(cells)) return { count: 0, singleSpan: false };
  const tokens = exprUnitTokensJson(cells);
  const count = tokens.filter((t) => t.kind !== 'sep' && t.kind !== 'fence').length;
  return { count, singleSpan: count === 1 && tokens.length === 1 && tokens[0].kind === 'span' };
}

/** The pow-base violation of a candidate base, or null. An expr base must be
 *  a single operand unit — a multi-unit expr base must be fully
 *  paren-wrapped. */
function powBaseViolationOf(base: unknown, at: string): string | null {
  if (base !== null && typeof base === 'object' && !Array.isArray(base)) {
    const b = base as Record<string, unknown>;
    if (b.type === 'expr') {
      const { count, singleSpan } = rawExprUnits(b.cells);
      if (count > 1 && !singleSpan) {
        return `${at} is an expr of ${count} operand units — a pow base must be a single node (fully paren-wrap a multi-cell base)`;
      }
    }
  }
  return null;
}

/** True iff a pow base's raw value is what a base may HOLD: ONE operand — a
 *  number, a symbol (a sub included), a unit, or a structure — or the row
 *  spelling of exactly one closed paren span with something between the
 *  parens. The two readings that are not content answer true as well: `null`
 *  (a □ waiting for its first key) and the EMPTY ROW (the pending operand — the
 *  seam, nodes.ts isEmptyExprRow).
 *
 *  This is the TIGHT reading of the rule below, and the engine keeps this one,
 *  not the boundary: `powBaseViolation` may never be tightened (the JSON
 *  contract is additive — a document that loads today must load tomorrow), so
 *  a dangling fence inside a base is storable while being no base at all. The
 *  engine repairs that shape into the pending operand instead — one place, one
 *  answer (engine/base-slot.ts) — which is what makes the seam mean "this base
 *  is not a legal operand" and not merely "this base is empty". */
export function baseAcceptsValue(base: unknown): boolean {
  if (base === null || base === undefined) return true;
  if (typeof base !== 'object' || Array.isArray(base)) return false;
  const node = base as Record<string, unknown>;
  if (node.type !== 'expr') return node.type !== 'glyph';
  const cells = node.cells;
  if (!Array.isArray(cells)) return false;
  if (cells.length === 0) return true;
  if (cells.some((cell) => cell === null)) return false;
  const tokens = exprUnitTokensJson(cells);
  if (tokens.length !== 1) return false;
  const [token] = tokens;
  // `()` is a fence, not an operand: an empty span holds nothing to be a base.
  return token.kind === 'span' ? token.end - token.start > 2 : token.kind !== 'sep' && token.kind !== 'fence';
}

/**
 * Find the first pow-base violation in a JSON tree (re-expressed on expr
 * cells): a pow whose base is a multi-unit unfenced expr. Returns a
 * description of the violation, or null when the tree is clean.
 * Exported so the editing engine's reducer can apply the same rule as a
 * no-op backstop on every op result (the fromJSON boundary rejects loudly).
 */
export function powBaseViolation(root: unknown, path = 'root'): string | null {
  const visit = (value: unknown, at: string): string | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const node = value as Record<string, unknown> & { type?: unknown };
    if (typeof node.type !== 'string') return null;
    switch (node.type) {
      case 'pow': {
        const base = powBaseViolationOf(node.base, `${at}.base`);
        if (base !== null) return base;
        return visit(node.base, `${at}.base`) ?? visit(node.exp, `${at}.exp`);
      }
      case 'fn': {
        const args = Array.isArray(node.args) ? node.args : [];
        for (let i = 0; i < args.length; i += 1) {
          const found = visit(args[i], `${at}.args[${i}]`);
          if (found !== null) return found;
        }
        return null;
      }
      case 'frac':
        return visit(node.num, `${at}.num`) ?? visit(node.den, `${at}.den`);
      case 'root':
        return visit(node.radicand, `${at}.radicand`) ?? visit(node.index, `${at}.index`);
      case 'assign':
        return visit(node.lhs, `${at}.lhs`) ?? visit(node.rhs, `${at}.rhs`);
      case 'expr': {
        // the flat row's cells are visited like any args row (cell-tag
        // restrictions are parseNode's job, not this walk)
        const cells = Array.isArray(node.cells) ? node.cells : [];
        for (let i = 0; i < cells.length; i += 1) {
          const found = visit(cells[i], `${at}.cells[${i}]`);
          if (found !== null) return found;
        }
        return null;
      }
      default:
        return null; // num/sym/sub/glyph are leaves
    }
  };
  return visit(root, path);
}
