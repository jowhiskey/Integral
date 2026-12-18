// Versioned JSON contract (envelope v2). Short field names are machine-owned;
// the TS class API is the human-readable layer. v2 is a NON-additive change:
// the `op`/`group`/`fence` tags are gone — flat content lives in `expr` cells —
// and fromJSON accepts v2 only (there is no v1 reader and no migration).

/**
 * Flat glyph cells of an `expr`: + − × mod ( ) , stored ASCII, rendered with
 * the display glyphs. The structure keys / ^ √ stay 2D structure nodes and
 * are never glyphs.
 */
export const EXPR_GLYPHS = ['+', '-', '*', 'mod', '(', ')', ','] as const;

export type ExprGlyph = (typeof EXPR_GLYPHS)[number];

export type NodeJson =
  // dot: the in-progress trailing decimal point — the number renders `5.` and
  // the in-token offsets address the dot (storable; additive, emitted only
  // when true so balanced states stay byte-unchanged). A dotted number
  // evaluates as its value (`5.` = 5) — the flag is visual/editing state only,
  // never evaluation semantics.
  // lit: the literal text the number was typed with, when the value's
  // canonical text would render differently (`50.0`, `5.10`, a literal too
  // long for canonical notation) — the in-token offsets address THIS text, so
  // a number that regenerated shorter would swallow the next key. Additive,
  // emitted only when present (canonical numbers stay byte-unchanged) and
  // always reading as the same `value`; it never changes evaluation.
  | { type: 'num'; value: number; dot?: true; lit?: string }
  | { type: 'sym'; name: string }
  // fn (structure): close false = the closing paren is absent (an unbalanced
  // state: storable + renders, refused by the structural gate). close is
  // emitted only when false so balanced states stay byte-unchanged.
  | { type: 'fn'; name: string; args: (NodeJson | null)[]; close?: boolean }
  | { type: 'frac'; num: NodeJson | null; den: NodeJson | null }
  | { type: 'pow'; base: NodeJson | null; exp: NodeJson | null }
  // mroot: an nth root whose index SLOT exists — with index null it renders
  // mroot with a □ index slot (an empty 2D-slot state). Without the flag,
  // index null stays the plain complete square root. Additive, emitted only
  // when true so existing byte output is unchanged.
  | { type: 'root'; radicand: NodeJson | null; index?: NodeJson | null; mroot?: boolean }
  | { type: 'sub'; base: string; sub: string }
  // unit: ONE unit-name label (a flat identifier of the session vocabulary).
  // A power over a unit is a `pow` node and the number it belongs to is the
  // cell beside it — a unit carries no value of its own, so a `value` key is
  // not part of the contract (fromJSON rejects it).
  | { type: 'unit'; unit: string }
  // assign (the `=` key feature — additive): lhs/rhs each hold ANY single
  // expression node or null (empty slot). Shape-only validation — identifier
  // validity is NOT checked here; assignment-ness lives in isEvaluable (the
  // root-only gate).
  | { type: 'assign'; lhs: NodeJson | null; rhs: NodeJson | null }
  // glyph: a flat glyph cell — legal ONLY as a direct cell of an expr (the
  // fromJSON boundary rejects it anywhere else).
  // A glyph is never a value by itself; the enclosing expr parses the row.
  | { type: 'glyph'; glyph: ExprGlyph }
  // expr: the flat layer — ONE node holding a whole flat row (num/sym/glyph
  // cells plus structure cells), rendered as a plain <mrow> and parsed by
  // mathjs at projection time. cells holds nodes only (never null);
  // expr/assign are not legal cells — all cell restrictions are enforced at
  // the fromJSON boundary, the type stays shape-only like the rest of the
  // contract.
  | { type: 'expr'; cells: NodeJson[] };

/** Envelope per formula: { "v": 2, "root": …node }. root null = entirely empty formula. */
export interface Envelope {
  v: 2;
  root: NodeJson | null;
}

/**
 * The text a `num` node addresses: the literal it was typed with when that
 * differs from the value's canonical text (`lit`), else the canonical text;
 * a dotted number carries its trailing dot. Every reader of number text goes
 * through this — rendering, projection and the in-token caret offsets must
 * agree on one string.
 */
export function numText(node: { value: number; dot?: boolean; lit?: string }): string {
  return `${node.lit ?? String(node.value)}${node.dot === true ? '.' : ''}`;
}

/**
 * True for the entirely-empty formula envelope `{ v: 2, root: null }` — the
 * canonical empty state a session commits for a cleared formula. Exported so
 * hosts canonicalize at their own storage seams without hand-matching the
 * envelope shape: the shape knowledge lives here, next to the contract.
 * Accepts unknown (JSON-boundary input) and narrows to Envelope.
 */
export function isEmptyEnvelope(value: unknown): value is Envelope {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<Envelope>;
  return candidate.v === 2 && candidate.root === null;
}
