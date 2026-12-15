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

import { exprSeamLegal, type ExprOperandKind } from './nodes.js';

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

// ——— Operand hard rules (2026-12-13, owner ruling) ———
//
// A pow base and the two sides of a multiply must each be ONE node; a
// multi-cell row or a valued unit standing there unfenced is ambiguous
// (`5x^2` reads 5·x², never (5x)²; `2+3*4` reads 14, never 20 — only typed
// parens, a group, fence it). Fractions/roots are immune: their 2D structure
// shows the grouping without parens. This predicate walks raw JSON (unknown
// input at the contract boundary AND the reducer's working copy alike) and
// returns a human-readable description of the FIRST violation, or null.

/** True when `node` is a multi-cell op row — the unfenced multi-node shape
 *  the hard rules reject as an operand/base — excluding the ops named in
 *  `except` (a legacy op-pow row is one structure; a multiply row as a
 *  multiply operand is associative juxtaposition, never precedence-ambiguous).
 *  Unary ops are single-arg by contract. */
function isMultiCellRow(
  node: unknown,
  except: readonly string[] = ['pow'],
): node is Record<string, unknown> & { op: unknown; args: unknown[] } {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return false;
  const n = node as Record<string, unknown>;
  return n.type === 'op' && !except.includes(n.op as string) && Array.isArray(n.args) && n.args.length >= 2;
}

/** Raw-JSON glyph-cell check (the walk here is on untrusted JSON, not nodes). */
function isGlyphJson(value: unknown, glyph?: string): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.type !== 'glyph') return false;
  return glyph === undefined || rec.glyph === glyph;
}

/** One token of the raw expr-cell scan: an operand unit (num / sym /
 *  structure / an atomic paren span) or a non-unit glyph class ('sep' for
 *  + - * mod ,; 'fence' for unmatched fences and every ')'). Mirrors the
 *  nodes.ts gate tokenization — a paren span is atomic via a LOCAL
 *  stack-scan; cross-expr parens never match. `start`/`end` are the cell
 *  index range the token covers (end exclusive) — the engine's span-aware
 *  structure-key grab uses it (2026-12-15 rework, chunk 5). */
type ExprTokenJson = ExprOperandKind | 'sep' | 'fence';

export interface ExprUnitTokenJson {
  readonly kind: ExprTokenJson;
  readonly start: number;
  readonly end: number;
}

/** The operand-unit kind of a non-glyph raw cell (mirrors nodes.ts
 *  exprCellUnitKind: num; sym + sub; every other node is a structure cell). */
function exprCellKindJson(cell: unknown): ExprOperandKind {
  const t = (cell as { type?: unknown }).type;
  if (t === 'num') return 'num';
  if (t === 'sym' || t === 'sub') return 'sym';
  return 'structure';
}

/** The operand-unit scan of a raw expr cells array (2026-12-15 rework): each
 *  token carries its kind and the cell range it covers (a span reports its
 *  opening cell through its closing cell, end exclusive). Separator glyphs
 *  and fences are not units. Exported for the engine's structure-key grab. */
export function exprUnitTokensJson(cells: readonly unknown[]): ExprUnitTokenJson[] {
  const tokens: ExprUnitTokenJson[] = [];
  let i = 0;
  while (i < cells.length) {
    const cell = cells[i];
    if (isGlyphJson(cell, '(')) {
      let depth = 0;
      let j = i;
      for (; j < cells.length; j += 1) {
        if (isGlyphJson(cells[j], '(')) depth += 1;
        else if (isGlyphJson(cells[j], ')')) {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (j < cells.length) {
        tokens.push({ kind: 'span', start: i, end: j + 1 });
        i = j + 1;
        continue;
      }
      tokens.push({ kind: 'fence', start: i, end: i + 1 }); // unmatched open fence
      i += 1;
      continue;
    }
    if (isGlyphJson(cell)) {
      tokens.push({ kind: (cell as { glyph: string }).glyph === ')' ? 'fence' : 'sep', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    tokens.push({ kind: exprCellKindJson(cell), start: i, end: i + 1 });
    i += 1;
  }
  return tokens;
}

/** The illegal-juxtaposition seams of a raw expr cells array (2026-12-15
 *  ruling 5): the cell indices where an operand unit directly follows
 *  another with no separator glyph between and exprSeamLegal rejects the
 *  pair. The seam is rendered FROM THE GATE — this is the gate's own pairwise
 *  check per boundary; fences never seam. Exported so the editing engine's
 *  matchers (and the editor's seam paint) consume the same predicate the
 *  projection gate runs. */
export function exprSeamIndicesJson(cells: readonly unknown[]): number[] {
  if (!Array.isArray(cells)) return [];
  const tokens = exprUnitTokensJson(cells);
  const seams: number[] = [];
  for (let t = 1; t < tokens.length; t += 1) {
    const prev = tokens[t - 1].kind;
    const cur = tokens[t].kind;
    if (prev !== 'sep' && prev !== 'fence' && cur !== 'sep' && cur !== 'fence' && !exprSeamLegal(prev, cur)) {
      seams.push(tokens[t].start);
    }
  }
  return seams;
}

/** True iff the raw expr cells pass the pairwise gate (no illegal seam) —
 *  the raw-JSON mirror of nodes.ts exprGatePasses. */
export function exprGatePassesJson(cells: readonly unknown[]): boolean {
  return exprSeamIndicesJson(cells).length === 0;
}

/** Top-level operand-unit scan of a raw expr cells array (2026-12-15 rework):
 *  returns the unit count and whether the whole expr is one paren span
 *  (fully paren-wrapped). */
function rawExprUnits(cells: unknown): { count: number; singleSpan: boolean } {
  if (!Array.isArray(cells)) return { count: 0, singleSpan: false };
  const tokens = exprUnitTokensJson(cells);
  const count = tokens.filter((t) => t.kind !== 'sep' && t.kind !== 'fence').length;
  return { count, singleSpan: count === 1 && tokens.length === 1 && tokens[0].kind === 'span' };
}

/** The pow-base violation of a candidate base, or null. A valued unit counts
 *  as two factors (value × label) and is rejected the same way. An expr base
 *  (2026-12-15 rework) must be a single operand unit — a multi-unit expr
 *  base must be fully paren-wrapped. */
function powBaseViolation(base: unknown, at: string): string | null {
  if (isMultiCellRow(base)) {
    return `${at} is a '${base.op}' row of ${base.args.length} cells — a pow base must be a single node (fence multi-node bases in a group)`;
  }
  if (base !== null && typeof base === 'object' && !Array.isArray(base)) {
    const b = base as Record<string, unknown>;
    if (b.type === 'unit' && b.value !== null && b.value !== undefined) {
      return `${at} is a valued unit — the value is a separate factor and must stay outside the exponent`;
    }
    if (b.type === 'expr') {
      const { count, singleSpan } = rawExprUnits(b.cells);
      if (count > 1 && !singleSpan) {
        return `${at} is an expr of ${count} operand units — a pow base must be a single node (fully paren-wrap a multi-cell base)`;
      }
    }
  }
  return null;
}

/**
 * Find the first unfenced-operand violation in a JSON tree: a multi-cell
 * non-multiply row standing as a pow base / legacy op-pow base, a valued unit
 * as a pow base, or a multi-cell non-multiply row standing as a multiply
 * operand (implicit juxtaposition subrows are multiply rows and stay legal).
 * Returns a description of the violation, or null when the tree is clean.
 * Exported so the editing engine's reducer can apply the same rule as a
 * no-op backstop on every op result (the fromJSON boundary rejects loudly).
 */
export function unfencedOperandViolation(root: unknown, path = 'root'): string | null {
  const visit = (value: unknown, at: string): string | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const node = value as Record<string, unknown> & { type?: unknown };
    if (typeof node.type !== 'string') return null;
    switch (node.type) {
      case 'pow': {
        const base = powBaseViolation(node.base, `${at}.base`);
        if (base !== null) return base;
        return visit(node.base, `${at}.base`) ?? visit(node.exp, `${at}.exp`);
      }
      case 'op': {
        const args = Array.isArray(node.args) ? node.args : [];
        if (node.op === 'pow' && args.length > 0) {
          const base = powBaseViolation(args[0], `${at}.args[0]`);
          if (base !== null) return base;
        }
        if (node.op === 'multiply') {
          // A head-less re-bind pair (an implicit row whose LAST cell is a
          // dangling close fence — the S-077/S-086 head-swap state) is not a
          // product: the fence is never a value, so its cells are not multiply
          // operands and the row declines evaluation while it dangles.
          const rebindTail =
            node.implicit === true && args.length >= 2 &&
            args[args.length - 1] !== null &&
            (args[args.length - 1] as Record<string, unknown>).type === 'fence';
          if (!rebindTail) {
            for (let i = 0; i < args.length; i += 1) {
              if (isMultiCellRow(args[i], ['multiply', 'pow'])) {
                const arg = args[i] as unknown as Record<string, unknown> & { op: unknown; args: unknown[] };
                return `${at}.args[${i}] is a '${arg.op}' row of ${arg.args.length} cells — a multiply operand must be a single node (fence it in a group)`;
              }
            }
          }
        }
        for (let i = 0; i < args.length; i += 1) {
          const found = visit(args[i], `${at}.args[${i}]`);
          if (found !== null) return found;
        }
        return null;
      }
      case 'fn': {
        const args = Array.isArray(node.args) ? node.args : [];
        for (let i = 0; i < args.length; i += 1) {
          const found = visit(args[i], `${at}.args[${i}]`);
          if (found !== null) return found;
        }
        return null;
      }
      case 'group':
        return visit(node.child, `${at}.child`);
      case 'frac':
        return visit(node.num, `${at}.num`) ?? visit(node.den, `${at}.den`);
      case 'root':
        return visit(node.radicand, `${at}.radicand`) ?? (node.index !== undefined ? visit(node.index, `${at}.index`) : null);
      case 'unit':
        return visit(node.value, `${at}.value`);
      case 'assign':
        return visit(node.lhs, `${at}.lhs`) ?? visit(node.rhs, `${at}.rhs`);
      case 'expr': {
        // 2026-12-15 rework: the flat row's cells are visited like any args
        // row (cell-tag restrictions are parseNode's job, not this walk).
        const cells = Array.isArray(node.cells) ? node.cells : [];
        for (let i = 0; i < cells.length; i += 1) {
          const found = visit(cells[i], `${at}.cells[${i}]`);
          if (found !== null) return found;
        }
        return null;
      }
      default:
        return null; // num/sym/sub/fence/glyph are leaves
    }
  };
  return visit(root, path);
}
