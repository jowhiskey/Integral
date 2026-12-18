// Glyph classification for the styling seam (render-only): which rendered
// glyph carries which CSS class. Classification is data-in/decisions-in-
// Integral: the host supplies the static vocabulary, the contextual names (the
// document's defined variables) and the washed name; the classifier maps a
// node to class names. Classes are ATTRIBUTES on the glyph elements only —
// the tags+text parity pin against toMathML() and the AST string contract are
// untouched.

import type { NodeJson } from '../ast/json.js';
import {
  bareUnitName,
  MathNode,
  PowerNode,
  SubscriptNode,
  SymbolNode,
  UnitNode,
  unitPowerExponent,
} from '../ast/nodes.js';
import { defaultStaticVocabulary, type ContextualVocabulary, type StaticVocabulary } from '../ast/vocabulary.js';
import type { Path } from '../engine/caret.js';

import { pathKey } from './mathml-dom.js';
import { cssVar } from './tokens.js';

export const VARIABLE_CLASS = 'integral-variable';
export const WASHED_CLASS = 'integral-washed';
export const UNIT_CLASS = 'integral-unit';
export const CONSTANT_CLASS = 'integral-constant';
export const UNDEFINED_CLASS = 'integral-undefined';

/** The classification inputs — all plain host data. */
export interface ClassifyContext {
  /** Static vocabulary (constant/function classification; a unit name has no
   *  class of its own — only a `unit` node paints as a unit); defaults to the
   *  standard set. */
  readonly vocabulary?: StaticVocabulary;
  /** Contextual names: a sym/sub whose name is listed renders as a variable. */
  readonly contextual?: ContextualVocabulary;
  /** The variable washed from outside (e.g. a panel row hover) — its glyphs
   *  additionally get WASHED_CLASS. */
  readonly washed?: string | null;
  /** Name-based paint — the variable class, the undefined class, and the wash
   *  — applies only on a SETTLED (blurred/committed) render. A live editor
   *  passes false: mid-typing a sym's identity (variable? undefined?) is not
   *  yet decided, so names stay unpainted; the constant class and a unit
   *  node's class apply either way. Default true. */
  readonly paintNames?: boolean;
  /** The caret's path key — name paint is suppressed for exactly the name node
   *  the caret sits INSIDE of (its path equals `activePath` or is a prefix of
   *  it): the name being edited stays plain while every other name paints (a
   *  name paints as soon as the caret leaves it, not only on cell commit).
   *  Unit/constant classes are unaffected. Used together with paintNames:true
   *  by a live editor. Default null. */
  readonly activePath?: string | null;
  /** Path keys whose name paint is NOT suppressed even when they contain the
   *  caret — used for the node a suggestion confirm just inserted from the
   *  name list (a name-list pick is known-defined, so it paints immediately
   *  instead of waiting for the caret to leave). Exact path keys only.
   *  Default empty. */
  readonly paintDespiteActive?: ReadonlySet<string>;
}

export type NodeClassifier = (node: MathNode, path: Path) => string | null;

/**
 * Build the per-node classifier. The AST is the ONLY authority on what a glyph
 * IS (owner ruling 2026-12-18, AST lock): a `unit` node's label is a UNIT and nothing
 * else ever is. A `sym` whose text happens to spell a unit name is a VARIABLE
 * like any other name — defined by the contextual names, else UNDEFINED
 * (danger red); spelling alone never makes a symbol a unit, so a typed `mm`
 * stays red until the tree holds a unit node for it. A `sym` whose name is a
 * contextual name is a VARIABLE (a defined name is a variable everywhere), a
 * static-vocabulary constant is a CONSTANT, a function name stays plain, and —
 * on a settled render only — any other sym is UNDEFINED (an undefined
 * variable). A `unit`'s label is a UNIT; a `sub` is classified by its
 * projected name (`base_sub`). The washed name's class
 * string carries WASHED_CLASS in addition (variables and undefined names
 * alike — the cross-highlight wash covers both).
 * A sub's class lands on the whole <msub> element (buildMathML stamps the
 * node's own element for subs), so the wash is one continuous background
 * behind base+script — never a per-glyph pair. A pow delegates its base's
 * class to the whole <msup> element (a variable base → the variable class/wash)
 * — but a unit-NODE base only when the exponent names a unit too: `mm²` and
 * `mm³` tint as one glyph group, while `mm⁴` or `mm^x` backfill the label
 * alone and the exponent paints as itself (owner ruling 2026-12-18). A pow
 * over a sym that merely SPELLS a unit name is a power of a variable.
 * `paintNames: false` (a live editor) suppresses the name-based classes
 * (variable/undefined/wash) — names paint on blur/settle, when the resting
 * render takes over. `activePath` (the caret's path key) suppresses the name
 * paint of exactly the node containing the caret — a live editor passes
 * paintNames:true + activePath, so a name paints as soon as the caret leaves
 * it. `paintDespiteActive` (exact path keys) overrides the suppression for
 * those nodes — a name-list suggestion confirm paints immediately.
 */
export function buildClassifier(ctx: ClassifyContext): NodeClassifier {
  const vocabulary = ctx.vocabulary ?? defaultStaticVocabulary;
  const constants = new Set(vocabulary.constants);
  const functions = new Set(vocabulary.functions);
  const names = new Set(ctx.contextual?.names ?? []);
  const washed = ctx.washed ?? null;
  const paintNames = ctx.paintNames ?? true;
  const active = ctx.activePath ?? null;
  const despite = ctx.paintDespiteActive ?? null;
  const variableClass = (name: string): string =>
    name === washed ? `${VARIABLE_CLASS} ${WASHED_CLASS}` : VARIABLE_CLASS;
  const undefinedClass = (name: string): string =>
    name === washed ? `${UNDEFINED_CLASS} ${WASHED_CLASS}` : UNDEFINED_CLASS;
  /** The caret sits inside the node at `active` — a node whose path key equals
   *  it or is a proper prefix of it CONTAINS the caret, so its name paint is
   *  suppressed (the name being edited stays plain). Path keys are JSON arrays,
   *  so "[6]" is a proper prefix of '[6,"exp"]' via "[6,". */
  const suppressedAt = (path: Path): boolean => {
    if (active === null) return false;
    const key = pathKey(path);
    // A force-painted key (a just-confirmed name-list insert) paints despite
    // the caret resting inside it.
    if (despite !== null && despite.has(key)) return false;
    return key === active || active.startsWith(`${key.slice(0, -1)},`);
  };
  /** The name-class decision for a sym/sub name at `path` (constants paint
   *  regardless of paintNames/suppression; functions never classify; a name
   *  that spells a unit has no class of its own — only a `unit` node is a
   *  unit). */
  const classifyName = (name: string, path: Path): string | null => {
    const paint = paintNames && !suppressedAt(path);
    if (paint && names.has(name)) return variableClass(name);
    if (constants.has(name)) return CONSTANT_CLASS;
    if (functions.has(name)) return null;
    if (paint) return undefinedClass(name);
    return null;
  };
  const classifyNode = (node: MathNode, path: Path): string | null => {
    if (node instanceof SymbolNode) return classifyName(node.name, path);
    if (node instanceof UnitNode) return UNIT_CLASS;
    if (node instanceof SubscriptNode) return classifyName(node.projectedName, path);
    return null;
  };
  return (node, path) => {
    // A pow carries its base's class (the msup is stamped with it — one
    // continuous wash behind base+exponent, like the msub). The pow's own
    // path drives the suppression: a caret in the exponent suppresses
    // the base's name paint too (the msup is one glyph group).
    if (node instanceof PowerNode) {
      // A unit base means a unit NODE (bare, or a one-cell expr around one) —
      // never a sym that spells a unit name: `pow(sym mm, 2)` is a power of a
      // variable like any other and paints by its name.
      if (bareUnitName(node.base) !== null) {
        // A powered unit backfills as ONE glyph group only where the exponent
        // names a unit — surface (²) and volume (³). Any other exponent is an
        // ordinary power: the label alone carries the unit class and the
        // exponent paints as itself (`mm^x`: only `mm` backfills).
        return unitPowerExponent(node.exp) === null ? null : UNIT_CLASS;
      }
      return node.base === null ? null : classifyNode(node.base, path);
    }
    return classifyNode(node, path);
  };
}

/** The JSON twin of the classifier — same decisions for NodeJson values, by
 *  lifting sym/sub/pow/unit to their node classes and delegating. For
 *  surgical repaints of single rendered glyphs (the live editor's
 *  caret-leaves-node repaint) without a full MathML rebuild. */
export function buildJsonClassifier(ctx: ClassifyContext): (node: NodeJson, path: Path) => string | null {
  const classify = buildClassifier(ctx);
  const lift = (node: NodeJson): MathNode | null => {
    switch (node.type) {
      case 'sym':
        return new SymbolNode(node.name);
      case 'sub':
        return new SubscriptNode(node.base, node.sub);
      case 'unit':
        return new UnitNode(node.unit);
      case 'pow':
        return new PowerNode(node.base === null ? null : lift(node.base), node.exp === null ? null : lift(node.exp));
      default:
        return null;
    }
  };
  return (node, path) => {
    const lifted = lift(node);
    return lifted === null ? null : classify(lifted, path);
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
 *  only (no wash — units never cross-highlight) and carry their identity in
 *  weight as well as colour (600 — a unit label is a unit at a glance).
 *  Undefined variables are danger-red and wash with the danger tint. */
export const CLASSIFY_CSS = `
.${VARIABLE_CLASS} { color: ${cssVar('variable-text')}; }
.${VARIABLE_CLASS}:hover, .${VARIABLE_CLASS}.${WASHED_CLASS} { background: ${cssVar('variable-tint')}; border-radius: 2px; }
.${UNIT_CLASS} { color: ${cssVar('unit-text')}; font-weight: 600; }
.${UNIT_CLASS}:hover { background: ${cssVar('unit-tint')}; border-radius: 2px; }
.${CONSTANT_CLASS} { color: ${cssVar('constant-text')}; }
.${UNDEFINED_CLASS} { color: ${cssVar('danger-text')}; }
.${UNDEFINED_CLASS}:hover, .${UNDEFINED_CLASS}.${WASHED_CLASS} { background: ${cssVar('danger-tint')}; border-radius: 2px; }
`;
