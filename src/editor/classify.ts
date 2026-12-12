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

/** The classification inputs — all plain host data. */
export interface ClassifyContext {
  /** Static vocabulary (constants classification); defaults to the standard set. */
  readonly vocabulary?: StaticVocabulary;
  /** Contextual names: a sym/sub whose name is listed renders as a variable. */
  readonly contextual?: ContextualVocabulary;
  /** The variable washed from outside (e.g. a panel row hover) — its glyphs
   *  additionally get WASHED_CLASS. */
  readonly washed?: string | null;
}

export type NodeClassifier = (node: MathNode, path: Path) => string | null;

/**
 * Build the per-node classifier: a `sym` whose name is a contextual name is a
 * VARIABLE (a defined name is a variable everywhere — live and resting),
 * else a static-vocabulary constant is a CONSTANT; a `unit`'s label is a UNIT; a
 * `sub` whose projected name (`base_sub`) is a contextual name is a VARIABLE.
 * The washed variable's class string carries WASHED_CLASS in addition.
 * Owner ruling 2026-12-12: a sub's class lands on the whole <msub> element
 * (buildMathML stamps the node's own element for subs), so the wash is one
 * continuous background behind base+script — never a per-glyph pair. The
 * same ruling holds for a pow: its class lands on the whole <msup> element,
 * delegated from the base (a unit base → UNIT_CLASS, a variable base → the
 * variable class/wash) — mm² tints as one glyph group, exponent included.
 */
export function buildClassifier(ctx: ClassifyContext): NodeClassifier {
  const constants = new Set(ctx.vocabulary?.constants ?? defaultStaticVocabulary.constants);
  const names = new Set(ctx.contextual?.names ?? []);
  const washed = ctx.washed ?? null;
  const variableClass = (name: string): string =>
    name === washed ? `${VARIABLE_CLASS} ${WASHED_CLASS}` : VARIABLE_CLASS;
  const classifyNode = (node: MathNode): string | null => {
    if (node instanceof SymbolNode) {
      if (names.has(node.name)) return variableClass(node.name);
      if (constants.has(node.name)) return CONSTANT_CLASS;
      return null;
    }
    if (node instanceof UnitNode) return UNIT_CLASS;
    if (node instanceof SubscriptNode && names.has(node.projectedName)) return variableClass(node.projectedName);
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
 *  only (no wash — units never cross-highlight). */
export const CLASSIFY_CSS = `
.${VARIABLE_CLASS} { color: ${cssVar('variable-text')}; }
.${VARIABLE_CLASS}:hover, .${VARIABLE_CLASS}.${WASHED_CLASS} { background: ${cssVar('variable-tint')}; border-radius: 2px; }
.${UNIT_CLASS} { color: ${cssVar('unit-text')}; }
.${UNIT_CLASS}:hover { background: ${cssVar('unit-tint')}; border-radius: 2px; }
.${CONSTANT_CLASS} { color: ${cssVar('constant-text')}; }
`;
