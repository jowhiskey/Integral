// Glyph classification for the styling seam (render-only): which rendered
// glyph carries which CSS class. Classification is data-in/decisions-in-
// Integral: the host supplies the static vocabulary, the contextual names (the
// document's defined variables) and the washed name; the classifier maps a
// node to class names. Classes are ATTRIBUTES on the glyph elements only —
// the tags+text parity pin against toMathML() and the AST string contract are
// untouched.

import type { NodeJson } from '../ast/json.js';
import { MathNode, PowerNode, SubscriptNode, SymbolNode, UnitNode } from '../ast/nodes.js';
import { defaultStaticVocabulary, type ContextualVocabulary, type StaticVocabulary } from '../ast/vocabulary.js';
import type { Path } from '../engine/caret.js';

import { cssVar } from './tokens.js';

export const VARIABLE_CLASS = 'integral-variable';
export const WASHED_CLASS = 'integral-washed';
export const UNIT_CLASS = 'integral-unit';
export const CONSTANT_CLASS = 'integral-constant';
export const UNDEFINED_CLASS = 'integral-undefined';

/** The classification inputs — all plain host data. */
export interface ClassifyContext {
  /** Static vocabulary (units/constants/functions classification); defaults to
   *  the standard set. */
  readonly vocabulary?: StaticVocabulary;
  /** Contextual names: a sym/sub whose name is listed renders as a variable. */
  readonly contextual?: ContextualVocabulary;
  /** The variable washed from outside (e.g. a panel row hover) — its glyphs
   *  additionally get WASHED_CLASS. */
  readonly washed?: string | null;
  /** Owner ruling 2026-12-12 (fixing round 3): name-based paint — the variable
   *  class, the undefined class, and the wash — applies only on a SETTLED
   *  (blurred/committed) render. A live editor passes false: mid-typing a sym's
   *  identity (unit? variable? undefined?) is not yet decided, so names stay
   *  unpainted; unit/constant classes apply either way. Default true. */
  readonly paintNames?: boolean;
}

export type NodeClassifier = (node: MathNode, path: Path) => string | null;

/**
 * Build the per-node classifier. A `sym` whose name is a contextual name is a
 * VARIABLE (a defined name is a variable everywhere), a static-vocabulary
 * constant is a CONSTANT, a unit-named sym (e.g. a pow base after the
 * HARD-RULE split — `mm` in `mm²`) is a UNIT, a function name stays plain, and
 * — on a settled render only — any other sym is UNDEFINED (an undefined
 * variable: not defined, not a unit). A `unit`'s label is a UNIT; a `sub` is
 * classified by its projected name (`base_sub`). The washed name's class
 * string carries WASHED_CLASS in addition (variables and undefined names
 * alike — the cross-highlight wash covers both).
 * Owner rulings 2026-12-12: a sub's class lands on the whole <msub> element
 * (buildMathML stamps the node's own element for subs), so the wash is one
 * continuous background behind base+script — never a per-glyph pair. The
 * same ruling holds for a pow: its class lands on the whole <msup> element,
 * delegated from the base (a unit base → UNIT_CLASS, a variable base → the
 * variable class/wash) — mm² tints as one glyph group, exponent included.
 * Fixing round 3: `paintNames: false` (a live editor) suppresses the
 * name-based classes (variable/undefined/wash) — names paint on blur/settle,
 * when the resting render takes over.
 */
export function buildClassifier(ctx: ClassifyContext): NodeClassifier {
  const vocabulary = ctx.vocabulary ?? defaultStaticVocabulary;
  const constants = new Set(vocabulary.constants);
  const units = new Set(vocabulary.units);
  const functions = new Set(vocabulary.functions);
  const names = new Set(ctx.contextual?.names ?? []);
  const washed = ctx.washed ?? null;
  const paintNames = ctx.paintNames ?? true;
  const variableClass = (name: string): string =>
    name === washed ? `${VARIABLE_CLASS} ${WASHED_CLASS}` : VARIABLE_CLASS;
  const undefinedClass = (name: string): string =>
    name === washed ? `${UNDEFINED_CLASS} ${WASHED_CLASS}` : UNDEFINED_CLASS;
  const classifyNode = (node: MathNode): string | null => {
    if (node instanceof SymbolNode) {
      if (paintNames && names.has(node.name)) return variableClass(node.name);
      if (units.has(node.name)) return UNIT_CLASS;
      if (constants.has(node.name)) return CONSTANT_CLASS;
      if (functions.has(node.name)) return null;
      if (paintNames) return undefinedClass(node.name);
      return null;
    }
    if (node instanceof UnitNode) return UNIT_CLASS;
    if (node instanceof SubscriptNode) {
      if (!paintNames) return null;
      return names.has(node.projectedName) ? variableClass(node.projectedName) : undefinedClass(node.projectedName);
    }
    return null;
  };
  return (node) => {
    // A pow carries its base's class (the msup is stamped with it — one
    // continuous wash behind base+exponent, like the msub ruling).
    if (node instanceof PowerNode) return node.base === null ? null : classifyNode(node.base);
    return classifyNode(node);
  };
}

/** The variable name a JSON node carries — a sym's name / a sub's projected
 *  name / a pow's base name (the msup hovers as one glyph group) — null for
 *  every non-variable glyph (units, numbers, rows, …). */
export function variableNameOfJson(node: NodeJson | null): string | null {
  if (node === null) return null;
  if (node.type === 'sym') return node.name;
  if (node.type === 'sub') return `${node.base}_${node.sub}`;
  if (node.type === 'pow') return variableNameOfJson(node.base);
  return null;
}

/** The classifier stylesheet (injected with the caret styles). Colors come from
 *  the host's CSS custom properties with Integral's fallbacks inlined. The
 *  wash + the glyph-local hover share the tint; units get a local hover tint
 *  only (no wash — units never cross-highlight). Undefined variables are
 *  danger-red and wash with the danger tint (fixing round 3, 2026-12-12). */
export const CLASSIFY_CSS = `
.${VARIABLE_CLASS} { color: ${cssVar('variable-text')}; }
.${VARIABLE_CLASS}:hover, .${VARIABLE_CLASS}.${WASHED_CLASS} { background: ${cssVar('variable-tint')}; border-radius: 2px; }
.${UNIT_CLASS} { color: ${cssVar('unit-text')}; }
.${UNIT_CLASS}:hover { background: ${cssVar('unit-tint')}; border-radius: 2px; }
.${CONSTANT_CLASS} { color: ${cssVar('constant-text')}; }
.${UNDEFINED_CLASS} { color: ${cssVar('danger-text')}; }
.${UNDEFINED_CLASS}:hover, .${UNDEFINED_CLASS}.${WASHED_CLASS} { background: ${cssVar('danger-tint')}; border-radius: 2px; }
`;
