// AST node classes of the v2 node set: structure nodes
// (fn/frac/pow/root/sub/unit/assign) plus the flat `expr` node with its glyph
// cells. Nodes are dumb data: structure, serialization, and conversions only —
// no editing methods.

import { numText, type ExprGlyph, type NodeJson } from './json.js';
import type { MathNode as MathJsNode } from 'mathjs';
import {
  AssignmentNode as MathAssignmentNode,
  ConstantNode as MathConstantNode,
  FunctionNode as MathFunctionNode,
  OperatorNode as MathOperatorNode,
  SymbolNode as MathSymbolNode,
  Unit as MathUnit,
  parse as mathParse,
} from 'mathjs';

/** The closed node-tag alphabet — the single source of truth for the union
 *  and for fromJSON's tag lookup. */
export const NODE_TAGS = [
  'num', 'sym', 'fn', 'frac', 'pow', 'root', 'sub', 'unit', 'assign', 'expr', 'glyph',
] as const;

export type NodeTag = (typeof NODE_TAGS)[number];

const incomplete = (what: string): Error => new Error(`toMathNode: incomplete tree (${what})`);

/**
 * A valueless mathjs unit value — what a unit label projects to, and what a
 * power over one folds to. `Unit`'s constructor types its value as a number,
 * but null IS the valueless form mathjs itself builds for a bare unit name;
 * the cast states exactly that. The value (never a symbol) is the carrier:
 * a bare `SymbolNode('mm')` would be shadowed by a scope variable named `mm`,
 * a unit VALUE is not.
 */
const valuelessUnit = (unit: string): MathUnit => new MathUnit(null as unknown as number, unit);

/**
 * A unit VALUE as a projection node. mathjs's `ConstantNode` typing does not
 * list Unit among its value types (its own parser reaches a unit through a
 * SymbolNode), but a Unit IS a constant value at runtime — it formats,
 * multiplies, powers and compares like one. The cast states that one fact;
 * the choice of a unit VALUE over a symbol is the whole point (a unit value
 * cannot be shadowed by a scope variable, a `SymbolNode('mm')` can).
 */
const unitConstant = (unit: string): MathJsNode =>
  new MathConstantNode(valuelessUnit(unit) as unknown as number);

/** The unit name a slot node names as a BARE unit — the node itself, or a
 *  one-cell expr holding it (structure slots hold exprs). Null otherwise: a
 *  valued quantity, a structure and a multi-cell row are no unit base. The
 *  classifier reads it too, so a unit power paints by the same test it folds. */
export function bareUnitName(node: MathNode | null): string | null {
  if (node === null) return null;
  if (node.type === 'expr') {
    const cells = (node as ExprNode).cells;
    return cells.length === 1 ? bareUnitName(cells[0]) : null;
  }
  if (node.type === 'unit') {
    const unit = (node as UnitNode).unit;
    return unit === '' ? null : unit;
  }
  return null;
}

/** The exponents that name ONE unit: surface (²) and volume (³) tie a length
 *  straight into the units built on it — `mm^2`, `mm^3`. Every other exponent
 *  is an ordinary power over the unit VALUE: `mm^4` is not a unit anyone
 *  writes, and a variable exponent (`mm^x`) keeps a unit's exponent drivable
 *  by a variable. */
const UNIT_POWERS = new Set(['2', '3']);

/** The exponent a unit power folds on — '2' or '3', else null. The exponent's
 *  TEXT must BE '2' or '3' (the lit-aware reader): a typed `02`, `2.0` or `2.`
 *  is the number two but not the surface glyph ², so it stays a power over the
 *  unit value. A plain number only, or a one-cell expr around one (structure
 *  slots hold exprs); any other number or shape is null. */
export function unitPowerExponent(node: MathNode | null): string | null {
  if (node === null) return null;
  if (node.type === 'expr') {
    const cells = (node as ExprNode).cells;
    return cells.length === 1 ? unitPowerExponent(cells[0]) : null;
  }
  if (node.type !== 'num') return null;
  const text = (node as NumberNode).text();
  return UNIT_POWERS.has(text) ? text : null;
}

// ——— MathML Core rendering (visual-first: display, not evaluation) ———
//
// Every legal envelope renders; incomplete trees never throw — a null slot
// shows a visible placeholder, an empty-string field renders empty. Parens
// live in the flat layer as glyph cells (or on the fn structure); precedence
// comes from mathjs at projection, the renderer never re-derives it. Layout
// constructs (mspace) are injected here, never stored in the tree.

/** Visible empty-slot glyph: U+25A1 WHITE SQUARE (rendering-side only, never stored). */
const EMPTY_SLOT = '<mi>□</mi>';

/**
 * The seam marker: rendered between two adjacent cells of an
 * implicit-multiply row whose pair is ILLEGAL (num-num, sym-before-X,
 * fn/unit-before-X — the illegal-pair splits). An illegal split is an
 * error state and renders as one: the carrier is VISIBLY WIDE (the two edge
 * stations are two distinct visual spots) and RED by default (inline style,
 * so it renders as an error even where the host styles nothing). The mspace
 * carries explicit MathML Core height/depth (its default height is 0 — a
 * background-only paint would render a zero-height strip). Styling-level only
 * — never stored.
 */
const SEAM_MARKER =
  '<mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/>';

/**
 * The legal-gap carrier: rendered at the ONE legal adjacency that is not a
 * product — the SI value-unit bond (`50 mm`, `50x² mm`). It paints nothing (a
 * quantity is not an error state) but it must still be a real BOX: it carries
 * the height of a digit (`0.65em`, no depth) so a pointer lands on the gap
 * itself instead of falling through to the row's coarse fraction, and matching
 * a digit's own box keeps a `50 mm` row's height/depth exactly as they were.
 * Styling-level only — never stored; byte-parallel with the editor DOM
 * builder's classed mspace.
 */
const GAP_MARKER = '<mspace class="integral-gap" width="0.1667em" height="0.65em"/>';

/**
 * The product dot: rendered at every LEGAL implicit multiplication (`5x`,
 * `5(x+1)`, `(a+b)(c+d)`, `x√2`, `½ x`). ISO 80000-2 makes the multiplication
 * sign omissible — juxtaposition is an ABBREVIATION of the sign, not a
 * different operation — and the dot is that sign, painted: it is what tells
 * `x·y` from one name and it is why a licensed pair needs no red. Purely
 * visual, never stored (the row has no cell for it), so the caret may paint
 * over it. U+22C5 DOT OPERATOR is a binary operator in the MathML Core
 * dictionary, which supplies its own spacing — no inline style needed, and a
 * host that styles nothing still renders a proper half-high dot.
 * Byte-parallel with the editor DOM builder's classed mo.
 */
const DOT_MARKER = '<mo class="integral-dot">\u22C5</mo>';

/** The carrier of each gap paint — the string renderer's one lookup, so a
 *  painted boundary can only ever be one of these three. */
const GAP_MARKERS: Readonly<Record<ExprGapPaint, string>> = {
  dot: DOT_MARKER,
  space: GAP_MARKER,
  seam: SEAM_MARKER,
};

/** XML-escape text content — sym/fn names and unit strings are host-provided. */
const escapeMathml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * True when the fragment is exactly one balanced top-level element: the math
 * wrapper stays bare in that case and gains an mrow otherwise (a flat row
 * renders its cells as loose siblings at the top level).
 */
function isSingleMathmlElement(fragment: string): boolean {
  let depth = 0;
  let roots = 0;
  let i = 0;
  while (i < fragment.length) {
    if (fragment[i] !== '<') {
      if (depth === 0) return false; // stray top-level text
      i = fragment.indexOf('<', i);
      continue;
    }
    const close = fragment.indexOf('>', i);
    if (close === -1) return false;
    const tag = fragment.slice(i, close + 1);
    if (tag.startsWith('</')) {
      depth -= 1;
    } else if (!tag.endsWith('/>')) {
      if (depth === 0) roots += 1;
      depth += 1;
    } else if (depth === 0) {
      roots += 1;
    }
    i = close + 1;
  }
  return depth === 0 && roots === 1;
}

export abstract class MathNode {
  abstract readonly type: NodeTag;
  abstract toJSON(): NodeJson;
  abstract toMathNode(): MathJsNode;

  /** MathML Core markup for this node: `<math>…</math>`, fragment wrapped in an mrow. */
  toMathML(): string {
    const fragment = this.mathmlContent();
    return isSingleMathmlElement(fragment)
      ? `<math>${fragment}</math>`
      : `<math><mrow>${fragment}</mrow></math>`;
  }

  /** The node as a MathML fragment (possibly loose siblings, no outer element). */
  protected abstract mathmlContent(): string;

  /** Render a child slot: null = empty slot → visible placeholder. */
  protected childMathml(child: MathNode | null): string {
    return child === null ? EMPTY_SLOT : child.mathmlContent();
  }

  /**
   * Render a child into a fixed-arity slot (<mfrac>, <msup>, <msqrt>, <mroot>):
   * null = empty slot → visible placeholder. A multi-element fragment (an expr
   * row renders its cells as loose siblings) is wrapped in a single mrow, so
   * the slot always holds exactly one child element.
   */
  protected slotMathml(child: MathNode | null): string {
    if (child === null) return EMPTY_SLOT;
    // A BROKEN slot (an empty row where content had to leave) is a pending
    // operand, not a gap: it paints the seam where its content belongs. The □
    // stays the mark of a slot still WAITING for its first key.
    if (isEmptyExprRow(child)) return SEAM_MARKER;
    const fragment = child.mathmlContent();
    return isSingleMathmlElement(fragment) ? fragment : `<mrow>${fragment}</mrow>`;
  }
}

const jsonOrNull = (node: MathNode | null): NodeJson | null => (node === null ? null : node.toJSON());

export class NumberNode extends MathNode {
  readonly type = 'num' as const;
  /** `dot` is the in-progress trailing decimal point: renders `5.`, and the
   *  in-token offsets address the dot. Evaluates as its value — visual/editing
   *  state only, never evaluation semantics.
   *  `lit` is the literal text the number was typed with when it is not the
   *  value's canonical text (`50.0`, `5.10`): the typed text is what renders
   *  and what the in-token offsets address, so those digits stay addressable.
   *  Null for a canonical number. Also visual/editing state only. */
  constructor(readonly value: number, readonly dot: boolean = false, readonly lit: string | null = null) {
    super();
  }
  /** The text the node addresses (canonical value text, the typed literal, dot). */
  text(): string {
    return numText({ value: this.value, dot: this.dot, lit: this.lit ?? undefined });
  }
  toJSON(): NodeJson {
    const base = this.dot
      ? ({ type: 'num', value: this.value, dot: true } as NodeJson)
      : ({ type: 'num', value: this.value } as NodeJson);
    return this.lit === null ? base : ({ ...base, lit: this.lit } as NodeJson);
  }
  toMathNode(): MathJsNode {
    // A dotted number evaluates as its value (`5.` = 5) — math-style
    // projection principle, mathjs parity.
    return new MathConstantNode(this.value);
  }
  protected mathmlContent(): string {
    return `<mn>${escapeMathml(this.text())}</mn>`;
  }
}

export class SymbolNode extends MathNode {
  readonly type = 'sym' as const;
  constructor(readonly name: string) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'sym', name: this.name };
  }
  toMathNode(): MathJsNode {
    return new MathSymbolNode(this.name);
  }
  protected mathmlContent(): string {
    return `<mi>${escapeMathml(this.name)}</mi>`;
  }
}

/** n-ary function call. `close = false` = the movable closing fence is absent
 * (unbalanced state: storable + renders; refused by the structural gate). */
export class FunctionNode extends MathNode {
  readonly type = 'fn' as const;
  constructor(
    readonly name: string,
    readonly args: (MathNode | null)[],
    readonly close: boolean = true,
  ) {
    super();
  }
  toJSON(): NodeJson {
    return this.close
      ? { type: 'fn', name: this.name, args: this.args.map(jsonOrNull) }
      : { type: 'fn', name: this.name, args: this.args.map(jsonOrNull), close: false };
  }
  toMathNode(): MathJsNode {
    if (this.close === false) throw incomplete('function is missing its closing fence');
    if (this.name === '') throw incomplete('function name is empty');
    const args = this.args.map((arg) => {
      if (arg === null) throw incomplete(`fn '${this.name}' has an empty slot`);
      return arg.toMathNode();
    });
    return new MathFunctionNode(this.name, args);
  }
  protected mathmlContent(): string {
    // Name + fenced args; commas separate multiple args, a zero-arg call
    // (complete, evaluable — host zero-arg functions are legal) shows (). The
    // FIRST argument is placeholder territory (its null cell renders exactly
    // one □); an argument BEYOND the first renders BARE when empty (the
    // trailing comma carries the state). close = false: the movable closing
    // fence is absent — the row stands open, and the call paints its own
    // open-edge ownership marker at the open edge (T5).
    const args = this.args
      .map((a, i) => (a === null && i > 0 ? '' : this.childMathml(a)))
      .join('<mo>,</mo>');
    const openEdge = this.close ? '' : SEAM_MARKER;
    const close = this.close ? '<mo fence="true">)</mo>' : '';
    return `<mrow><mi>${escapeMathml(this.name)}</mi><mo fence="true">(</mo>${openEdge}${args}${close}</mrow>`;
  }
}

/** An OPEN call: the movable close fence is absent (`close: false`). Its open
 *  edge is the ownership marker's home — that marker is drawn by the CALL, and
 *  the enclosing row must not paint a second one at the same pixel. */
export function isOpenCall(node: MathNode): boolean {
  return node.type === 'fn' && (node as FunctionNode).close === false;
}

/** True iff an expr row holds NO cells — the BROKEN spelling of a slot whose
 *  content had to leave (a power's base whose content was expelled into the
 *  row). A slot holding one is a PENDING OPERAND: it paints the seam where its
 *  content belongs, never the □ (a □ is a slot waiting for a key; a broken base
 *  is a slot whose content is standing beside it), it is ONE place, and
 *  evaluation refuses it (`expr has no cells`). Takes the class or the JSON
 *  node, because the engine reads shapes as JSON and must ask the same
 *  question — this is the one reading of "broken". */
export function isEmptyExprRow(node: MathNode | NodeJson | null): boolean {
  return node !== null && node.type === 'expr' && (node as ExprNode).cells.length === 0;
}

/** True iff this cell is a power whose BASE is broken — the structure that
 *  paints its own seam at its leading edge, so the enclosing row must not paint
 *  a second carrier at that pixel (one carrier per pixel, like an open call). */
function hasBrokenBase(cell: MathNode): boolean {
  return cell.type === 'pow' && isEmptyExprRow((cell as PowerNode).base);
}

export class FractionNode extends MathNode {
  readonly type = 'frac' as const;
  constructor(readonly num: MathNode | null, readonly den: MathNode | null) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'frac', num: jsonOrNull(this.num), den: jsonOrNull(this.den) };
  }
  toMathNode(): MathJsNode {
    if (this.num === null || this.den === null) throw incomplete('fraction slot is empty');
    return new MathOperatorNode('/', 'divide', [this.num.toMathNode(), this.den.toMathNode()]);
  }
  protected mathmlContent(): string {
    return `<mfrac>${this.slotMathml(this.num)}${this.slotMathml(this.den)}</mfrac>`;
  }
}

export class PowerNode extends MathNode {
  readonly type = 'pow' as const;
  constructor(readonly base: MathNode | null, readonly exp: MathNode | null) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'pow', base: jsonOrNull(this.base), exp: jsonOrNull(this.exp) };
  }
  toMathNode(): MathJsNode {
    if (this.base === null || this.exp === null) throw incomplete('power slot is empty');
    // A power over a BARE UNIT is one unit in mathjs and one node in the tree:
    // a unit exponent (2, surface or 3, volume) folds the label into a single
    // unit value (`mm^2` → Unit(null,'mm^2'), which mathjs itself reports equal
    // to pow(Unit(null,'mm'),2)). Any other exponent — a variable above all —
    // stays a power over the unit VALUE, so a unit's exponent can be driven by
    // a variable by design.
    const unit = bareUnitName(this.base);
    const exp = unitPowerExponent(this.exp);
    if (unit !== null && exp !== null) return unitConstant(`${unit}^${exp}`);
    return new MathOperatorNode('^', 'pow', [this.base.toMathNode(), this.exp.toMathNode()]);
  }
  protected mathmlContent(): string {
    return `<msup>${this.slotMathml(this.base)}${this.slotMathml(this.exp)}</msup>`;
  }
}

/** index null (default) means square root. `mroot = true` marks an nth root
 * whose index slot exists — index null then renders mroot with a □ index slot
 * (an empty 2D-slot state) instead of collapsing to the square-root form. */
export class RootNode extends MathNode {
  readonly type = 'root' as const;
  constructor(
    readonly radicand: MathNode | null,
    readonly index: MathNode | null = null,
    readonly mroot: boolean = false,
  ) {
    super();
  }
  toJSON(): NodeJson {
    // Spec: index is omitted when null (square root).
    const json: NodeJson = { type: 'root', radicand: jsonOrNull(this.radicand) };
    const withIndex = this.index === null ? json : { ...json, index: this.index.toJSON() };
    return this.mroot ? { ...withIndex, mroot: true } : withIndex;
  }
  toMathNode(): MathJsNode {
    if (this.mroot && this.index === null) throw incomplete('root index slot is empty');
    if (this.radicand === null) throw incomplete('root radicand is empty');
    if (this.index === null) {
      return new MathFunctionNode('sqrt', [this.radicand.toMathNode()]);
    }
    return new MathFunctionNode('nthRoot', [this.radicand.toMathNode(), this.index.toMathNode()]);
  }
  protected mathmlContent(): string {
    // index null without mroot = square root: msqrt; an mroot with an empty
    // index slot keeps the structure — the □ index is a standing affordance.
    if (this.index === null && !this.mroot) {
      return `<msqrt>${this.slotMathml(this.radicand)}</msqrt>`;
    }
    return `<mroot>${this.slotMathml(this.radicand)}${this.slotMathml(this.index)}</mroot>`;
  }
}

// Subscript name identity is the projected SymbolNode name `base + '_' + sub`.
// The projection is injective (distinct stored trees, distinct names) and
// display-stable (the name re-parses as one symbol) only if neither part can
// contain the separator `_` or any character that breaks the flat symbol
// channel. The base must additionally start with a letter — a name like
// `2x_max` would tokenize as a product. Empty parts stay legal (incomplete
// tree); fromJSON enforces these patterns at the boundary (serialize.ts).
export const SUB_BASE_PATTERN = /^\p{L}[\p{L}\p{N}]*$/u;
export const SUB_LABEL_PATTERN = /^[\p{L}\p{N}]+$/u;

/** Label mode: base and sub are plain strings; projects to a flat
 *  SymbolNode (e.g. x_max). */
export class SubscriptNode extends MathNode {
  readonly type = 'sub' as const;
  constructor(readonly base: string, readonly sub: string) {
    super();
  }
  /** The projection identity: the flat SymbolNode name this subscript projects to. */
  get projectedName(): string {
    return `${this.base}_${this.sub}`;
  }
  toJSON(): NodeJson {
    return { type: 'sub', base: this.base, sub: this.sub };
  }
  toMathNode(): MathJsNode {
    if (this.base === '' || this.sub === '') throw incomplete('subscript label is empty');
    // Flat SymbolNode — name identity: two symbols are the same name iff these are equal.
    return new MathSymbolNode(this.projectedName);
  }
  protected mathmlContent(): string {
    // Label mode: both parts are strings. An EMPTY label carries the standing
    // □ affordance, the base exactly like a power's base slot and the script
    // like its exponent (OA-sub-placeholder; the editor renderer mirrors this).
    return `<msub><mi>${this.base === '' ? '□' : escapeMathml(this.base)}</mi><mi>${this.sub === '' ? '□' : escapeMathml(this.sub)}</mi></msub>`;
  }
}

/**
 * The assign-LHS name channel: one bare SymbolNode with a non-empty name,
 * OR one SubscriptNode in label mode with non-empty base/sub under the
 * `_`-free identifier-shape guard above — returning the projected name
 * `base_sub` (sub(x, max) ≡ SymbolNode x_max, one name, one identity).
 * Every other LHS shape returns null (declined evaluation). Shared by the
 * eval gate (evaluable.ts) and the projection (AssignNode.toMathNode).
 */
export function assignLhsName(node: MathNode | null): string | null {
  if (node === null) return null;
  // A slot holds an expr — a single-cell expr unwraps to its cell, so an
  // expr-wrapped LHS keeps the same name channel (x = … with lhs expr[sym x]
  // evaluates exactly like the bare-symbol lhs).
  if (node.type === 'expr') {
    const cells = (node as ExprNode).cells;
    return cells.length === 1 ? assignLhsName(cells[0]) : null;
  }
  if (node.type === 'sym') {
    const name = (node as SymbolNode).name;
    return name !== '' ? name : null;
  }
  if (node.type === 'sub') {
    const sub = node as SubscriptNode;
    if (sub.base !== '' && sub.sub !== '' && SUB_BASE_PATTERN.test(sub.base) && SUB_LABEL_PATTERN.test(sub.sub)) {
      return sub.projectedName;
    }
  }
  return null;
}

/**
 * A unit label: one unit NAME of the session vocabulary (e.g. 'mm'), a flat
 * identifier. A power over a unit is a `pow` node — never part of the string —
 * and the number a unit belongs to is the cell BESIDE it: a unit carries no
 * value of its own, so it is closed under hovering, typing and re-labelling
 * exactly like a symbol, and projects to one mathjs unit VALUE.
 */
export class UnitNode extends MathNode {
  readonly type = 'unit' as const;
  constructor(readonly unit: string) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'unit', unit: this.unit };
  }
  toMathNode(): MathJsNode {
    if (this.unit === '') throw incomplete('unit name is empty');
    return unitConstant(this.unit);
  }
  protected mathmlContent(): string {
    // Engineering convention: the unit symbol is upright. An empty unit
    // string is the incomplete state — an empty upright mi.
    return `<mi mathvariant="normal">${escapeMathml(this.unit)}</mi>`;
  }
}

/**
 * Assignment (the `=` key — additive). The lhs and rhs slots each hold ANY
 * single expression node or null (an empty slot renders □). Assignment-ness
 * is an EVAL STATE, not a structure flip: isEvaluable reads it live (the
 * assign at the ROOT + the lhs one bare SymbolNode with a non-empty name OR
 * one label-legal SubscriptNode + the rhs evaluable); every other lhs shape
 * (empty, number, multi-node row, group, structure, unit) is DECLINED
 * evaluation — storable, renders, the node persists, no structural dissolve.
 * fromJSON validates shape only, never identifier validity. Definition vs.
 * reference stays positional (lhs vs. anywhere else) — the same SymbolNode
 * class, no new symbol semantics.
 */
export class AssignNode extends MathNode {
  readonly type = 'assign' as const;
  constructor(readonly lhs: MathNode | null, readonly rhs: MathNode | null) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'assign', lhs: jsonOrNull(this.lhs), rhs: jsonOrNull(this.rhs) };
  }
  toMathNode(): MathJsNode {
    // Standalone parity with mathjs's AssignmentNode — but only for the live
    // shape; the declined shapes refuse here too (same pattern as the
    // implicit-row refusal: a host skipping the gate cannot evaluate them).
    if (this.lhs === null || this.rhs === null) throw incomplete('assign slot is empty');
    const lhsName = assignLhsName(this.lhs);
    if (lhsName === null) {
      throw incomplete('assign lhs is not a bare symbol or label subscript (declined evaluation)');
    }
    // A subscript LHS projects to its flat name — one AssignmentNode
    // either way.
    return new MathAssignmentNode(new MathSymbolNode(lhsName), this.rhs.toMathNode());
  }
  protected mathmlContent(): string {
    // Inline `lhs = rhs` row; an empty slot renders the standing □ (both
    // renderers byte-parallel).
    return `<mrow>${this.childMathml(this.lhs)}<mo>=</mo>${this.childMathml(this.rhs)}</mrow>`;
  }
}

// ——— The expr node: the flat layer ———
//
// One expr node holds a whole flat row — num/sym cells, glyph cells
// (+ − × mod ( ) ,) and structure cells — renders as a plain <mrow>, and is
// parsed by mathjs at projection time: the flat cells stringify space-joined
// (structure cells as parenthesized `_i<n>` placeholders) into math.parse,
// then each placeholder is spliced with the recursive cell fold via
// Node.transform. Structure nodes never pass through a string.

/**
 * Flat symbol-name pattern: one mathjs identifier token — an ASCII letter,
 * then letters/digits (a1 ok, a+b never). Enforced
 * at typing AND at fromJSON for expr-cell syms. The `_i<n>` placeholder
 * prefix is RESERVED — the expr→mathjs splice addresses structure cells as
 * `_i<n>` symbols — and refused as a sym name.
 */
export const SYM_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/;
export const PLACEHOLDER_NAME_PATTERN = /^_i(\d+)$/;

/** True iff `name` is the reserved `_i<n>` splice-placeholder shape. */
export function isReservedPlaceholderName(name: string): boolean {
  return PLACEHOLDER_NAME_PATTERN.test(name);
}

/** Displayed glyph for a stored flat glyph cell (ASCII stored, Unicode shown).
 *  Shared with the DOM renderer, which cannot read this module's private const. */
export const GLYPH_DISPLAY: Readonly<Record<ExprGlyph, string>> = {
  '+': '+',
  '-': '\u2212', // −
  '*': '\u00D7', // ×
  mod: 'mod',
  '(': '(',
  ')': ')',
  ',': ',',
};

/** A flat glyph cell of an expr. Never a value by itself — toMathNode throws;
 *  the enclosing expr parses the whole row. */
export class GlyphNode extends MathNode {
  readonly type = 'glyph' as const;
  constructor(readonly glyph: ExprGlyph) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'glyph', glyph: this.glyph };
  }
  toMathNode(): MathJsNode {
    throw incomplete('a glyph cell is not a value by itself');
  }
  protected mathmlContent(): string {
    const fence = this.glyph === '(' || this.glyph === ')';
    return `<mo${fence ? ' fence="true"' : ''}>${GLYPH_DISPLAY[this.glyph]}</mo>`;
  }
}

/** The operand-unit kinds of the pairwise seam gate: num; sym (sym + sub —
 *  both project to one flat symbol); unit (a value/label quantity token, which
 *  never juxtaposes from the left — `10 kohm 100 nF` is a wide red seam);
 *  structure (frac/pow/root/fn and any other non-leaf cell, read by the factor
 *  it BEGINS with); span (a paren span, atomic).
 *
 *  `num` therefore means "this factor is numeral-LED", not "this cell is a
 *  num": a power on a numeral base (`5²`, `0.²`) and a fraction on a numeral
 *  numerator (`½`) read as `num`, because the hardened convention refuses a
 *  numeral-led factor on the RIGHT of any juxtaposition — a numeral is a
 *  coefficient and goes in FRONT, and `a½` reads as a mixed number. Reading a
 *  power by its BASE is why `a·x²` stays licensed while `a·5²` does not; and it
 *  is why a power never reads as `sym`: `x²(a+b)` and `50x² mm` are products
 *  and a quantity, not a call and not a seam. */
export type ExprOperandKind = 'num' | 'sym' | 'unit' | 'structure' | 'span';

/** True when the factor this slot/chain BEGINS with is a numeral. Follows the
 *  one chain that can start a rendered factor — a power's base, a fraction's
 *  numerator, a slot expr's first cell — so it costs one loop and no stack. */
function numeralLed(cell: unknown): boolean {
  let cur = cell;
  while (cur !== null && typeof cur === 'object') {
    const node = cur as { readonly type: string; readonly base?: unknown; readonly num?: unknown; readonly cells?: readonly unknown[] };
    if (node.type === 'num') return true;
    if (node.type === 'pow') cur = node.base ?? null;
    else if (node.type === 'frac') cur = node.num ?? null;
    else if (node.type === 'expr') cur = node.cells !== undefined && node.cells.length > 0 ? node.cells[0] : null;
    else return false;
  }
  return false;
}

/** The pairwise seam rule over operand units — the hardened convention on
 *  juxtaposition, nothing more. Juxtaposition abbreviates the multiplication
 *  sign, so a pair is refused only where the missing sign is genuinely
 *  ambiguous or where the reading would be WRONG:
 *   - a NUMBER (or numeral-led factor) on the right: `x5`, `(a+b)2`, `5·5²`,
 *     `a·½` — a numeral is a coefficient and goes in front, and a numeral after
 *     a numeral is the mixed-number reading (addition, not a product);
 *   - a SYMBOL immediately before a paren span: `a(b+c)` is a product or a
 *     function application and nothing on screen says which;
 *   - a UNIT on the left: `10 kohm 100 nF` is not a product, and the SI space
 *     binds a value to its unit (`mm 5` is not `mm·5`);
 *   - a SYMBOL before a unit label: `x mm` is either x millimetres or x·mm.
 *  Every other pair is a licensed product — including `x·y`, which the painted
 *  dot tells apart from one name `xy`. Fences never seam. */
export function exprSeamLegal(left: ExprOperandKind, right: ExprOperandKind): boolean {
  if (right === 'num') return false;
  if (left === 'unit') return false;
  return left !== 'sym' || (right !== 'span' && right !== 'unit');
}

export function exprOperandKindOf(cell: { readonly type: string }): ExprOperandKind | null {
  switch (cell.type) {
    case 'num':
      return 'num';
    case 'sym':
    case 'sub':
      return 'sym';
    case 'unit':
      return 'unit';
    case 'glyph':
      return null;
    default:
      return numeralLed(cell) ? 'num' : 'structure';
  }
}

/** True iff two adjacent cells stand in a LEGAL no-glyph adjacency — the
 *  multiplication seam. Glyph cells never seam: they are the row's separators. */
export function exprAdjacencyLegal(left: { readonly type: string }, right: { readonly type: string }): boolean {
  const l = exprOperandKindOf(left);
  const r = exprOperandKindOf(right);
  return l !== null && r !== null && exprSeamLegal(l, r);
}

/** One token of the expr-cell operand scan: an operand unit (num / sym /
 *  structure / an atomic paren span), or a non-unit glyph class ('sep' for
 *  + - * mod ,; 'fence' for unmatched fences and every ')'). `start`/`end` are
 *  the cell index range the token covers (end exclusive) — the engine's
 *  span-aware structure-key grab uses it. */
export interface ExprUnitToken {
  readonly kind: ExprOperandKind | 'sep' | 'fence';
  readonly start: number;
  readonly end: number;
}

/** The operand-unit scan over an expr cells array, for either representation:
 *  `glyphOf` reads a flat glyph cell (null for every other cell), `kindOf`
 *  answers the kind of non-glyph cells only. A paren span is atomic via a
 *  LOCAL stack-scan — cross-expr parens never match, and an unmatched fence is
 *  a plain fence token that breaks adjacency and never seams. */
export function scanExprUnits<T>(
  cells: readonly T[],
  glyphOf: (cell: T) => string | null,
  kindOf: (cell: T) => ExprOperandKind,
): ExprUnitToken[] {
  const tokens: ExprUnitToken[] = [];
  let i = 0;
  while (i < cells.length) {
    const glyph = glyphOf(cells[i]);
    if (glyph === '(') {
      let depth = 0;
      let j = i;
      for (; j < cells.length; j += 1) {
        const inner = glyphOf(cells[j]);
        if (inner === '(') depth += 1;
        else if (inner === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (j < cells.length) {
        tokens.push({ kind: 'span', start: i, end: j + 1 });
        i = j + 1;
        continue;
      }
      tokens.push({ kind: 'fence', start: i, end: i + 1 }); // unmatched open fence: not a unit, never a seam
      i += 1;
      continue;
    }
    if (glyph !== null) {
      tokens.push({ kind: glyph === ')' ? 'fence' : 'sep', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    tokens.push({ kind: kindOf(cells[i]), start: i, end: i + 1 });
    i += 1;
  }
  return tokens;
}

/** An interior adjacency of a token scan: the RIGHT cell's index plus the two
 *  operand kinds. Only operand units pair — a separator glyph or a fence
 *  between them is the row's own separator, never a seam. */
interface ExprTokenPair {
  readonly index: number;
  readonly left: ExprOperandKind;
  readonly right: ExprOperandKind;
}

function tokenPairs(tokens: readonly ExprUnitToken[]): ExprTokenPair[] {
  const pairs: ExprTokenPair[] = [];
  for (let t = 1; t < tokens.length; t += 1) {
    const prev = tokens[t - 1].kind;
    const cur = tokens[t].kind;
    if (prev === 'sep' || prev === 'fence' || cur === 'sep' || cur === 'fence') continue;
    pairs.push({ index: tokens[t].start, left: prev, right: cur });
  }
  return pairs;
}

/** The seams of a token scan: the cell index where an operand unit directly
 *  follows another with no separator glyph between and exprSeamLegal rejects
 *  the pair. Fences never seam. This is the gate's own pairwise check. */
export function tokenSeams(tokens: readonly ExprUnitToken[]): number[] {
  return tokenPairs(tokens)
    .filter((pair) => !exprSeamLegal(pair.left, pair.right))
    .map((pair) => pair.index);
}

/** The token scan of an expr's cells — the cell readers both projections use. */
const exprCellTokens = (cells: readonly MathNode[]): ExprUnitToken[] =>
  scanExprUnits(
    cells,
    (cell) => (cell.type === 'glyph' ? (cell as GlyphNode).glyph : null),
    (cell) => exprOperandKindOf(cell)!,
  );

/** The illegal-juxtaposition seam indices of an expr's cells: the gate's
 *  pairwise check, byte-parallel with validation.ts exprSeamIndicesJson. */
export function exprSeamIndicesOf(cells: readonly MathNode[]): number[] {
  return tokenSeams(exprCellTokens(cells));
}

/** How a row paints the gap before a cell — the three painterly outcomes of the
 *  pairwise gate:
 *  - `dot`: a LEGAL product. Juxtaposition abbreviates the multiplication sign,
 *    so the sign is painted: `5·x`. Purely visual, never stored.
 *  - `space`: the ONE legal adjacency that is not a product — the SI value-unit
 *    bond. A space, never a dot: `50 mm` is one quantity, not 50 times mm.
 *  - `seam`: a REJECTED pair, or a broken structure. The wide red marker: a
 *    required sign (or a structure) is missing here. */
export type ExprGapPaint = 'dot' | 'space' | 'seam';

/** One gap a row PAINTS: the boundary index (the right cell's) and the carrier
 *  that boundary gets. */
export interface ExprGap {
  readonly index: number;
  readonly paint: ExprGapPaint;
}

/** The single operand a slot-like value holds: the value itself, or the one cell
 *  of a one-cell row (the spelling the keys mint for a structure's slot). */
const soleOperand = (node: MathNode | null): MathNode | null => {
  if (node === null) return null;
  if (node.type !== 'expr') return node;
  const cells = (node as ExprNode).cells;
  return cells.length === 1 ? cells[0] : null;
};

/** True for an atomic UNIT EXPRESSION: a label, or a power over a label —
 *  `mm`, `mm²`, `mm⁴`, `mm^x`. A unit is not a factor in a product, so the
 *  value-unit bond applies to it whatever the exponent is (`5 mm²` is one
 *  quantity, not 5 times an area), and the vocabulary's standard ²/³ squares
 *  are only the special case whose exponent is sealed. */
const isUnitExpression = (cell: MathNode): boolean =>
  cell.type === 'unit' || (cell.type === 'pow' && soleOperand((cell as PowerNode).base)?.type === 'unit');

/** The carrier of one no-glyph adjacency: the gate's verdict, minus the
 *  quantity bond (a UNIT EXPRESSION on the right is always the value-unit
 *  space, whatever the value is, and only ever legal when the gate says so).
 *  A unit never takes the product dot: `5 mm²`, not `5 · mm²`. */
function gapPaintOf(left: ExprOperandKind, right: ExprOperandKind, rightCell: MathNode): ExprGapPaint {
  if (!exprSeamLegal(left, right)) return 'seam';
  return isUnitExpression(rightCell) ? 'space' : 'dot';
}

/** The gaps an expr row MARKS, as rendered: every no-glyph adjacency, minus
 *  the one an OPEN call owns — that call paints its own open-edge ownership
 *  marker at the same pixel (T5), so the row must not paint a second carrier
 *  there. The gate decides the carrier each remaining gap gets: the product dot
 *  at a licensed juxtaposition, the value-unit space at a quantity's number,
 *  the wide red seam marker at a rejected pair.
 *  Marking only: legality for evaluation keeps reading exprSeamIndicesOf. */
export function exprRenderedGaps(cells: readonly MathNode[]): ExprGap[] {
  return tokenPairs(exprCellTokens(cells))
    .filter((pair) => !isOpenCall(cells[pair.index - 1]))
    .filter((pair) => !hasBrokenBase(cells[pair.index]))
    .map((pair) => ({ index: pair.index, paint: gapPaintOf(pair.left, pair.right, cells[pair.index]) }));
}

/**
 * The pairwise gate of an expr: no illegal juxtaposition among the
 * directly adjacent operand units (no operator glyph between).
 */
export function exprGatePasses(cells: readonly MathNode[]): boolean {
  return exprSeamIndicesOf(cells).length === 0;
}

/**
 * Stringify one cell into the mathjs source text of the enclosing expr:
 * num as the text it addresses (`5.` parses as 5, `50.0` as 50), sym name,
 * glyph token, sub via its projected name (`x_max`). Structure cells
 * (frac/pow/root/fn, a unit label — and any hand-built non-leaf cell)
 * stringify as a parenthesized `_i<n>` placeholder and are recorded in
 * `structureCells`; the parens make the spliced subtree bind as one unit
 * inside the parsed row. A unit label is a structure cell on purpose: spliced
 * as a unit VALUE it juxtaposes like the quantity it is, while the bare name
 * would read as a symbol and could be shadowed by a scope variable.
 */
function exprCellString(cell: MathNode, structureCells: MathNode[]): string {
  switch (cell.type) {
    case 'num':
      return (cell as NumberNode).text();
    case 'sym': {
      const name = (cell as SymbolNode).name;
      if (name === '') throw incomplete('expr cell symbol name is empty');
      if (isReservedPlaceholderName(name)) throw incomplete(`symbol name '${name}' is a reserved _i<n> placeholder`);
      return name;
    }
    case 'glyph':
      return (cell as GlyphNode).glyph;
    case 'sub': {
      const sub = cell as SubscriptNode;
      if (sub.base === '' || sub.sub === '') throw incomplete('subscript label is empty');
      return sub.projectedName;
    }
    default: {
      const index = structureCells.length;
      structureCells.push(cell);
      return `(_i${index})`;
    }
  }
}

/**
 * The flat row: num/sym/glyph cells plus structure cells, rendered as a plain
 * <mrow>. Projection: pairwise gate → space-joined stringify → math.parse →
 * Node.transform splice of each `_i<n>` placeholder with the recursive
 * structure-cell fold.
 */
export class ExprNode extends MathNode {
  readonly type = 'expr' as const;
  constructor(readonly cells: MathNode[]) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'expr', cells: this.cells.map((cell) => cell.toJSON()) };
  }
  toMathNode(): MathJsNode {
    if (this.cells.length === 0) throw incomplete('expr has no cells');
    if (!exprGatePasses(this.cells)) {
      throw incomplete('expr has an illegal operand juxtaposition (seam)');
    }
    // An adjacency the gate allows is implicit MULTIPLICATION, and the fold
    // spells the sign out: space-joined, mathjs reads `a (_i0)` and `a ( b )`
    // as a FUNCTION CALL (a SymbolNode followed by a paren span is an
    // application, not a product), so `a·5²` would fold to `a(5^2)`. The gate
    // has already accepted every pair spelled here, so the explicit `*` is the
    // same product the row means — and no cell can stringify to a `/`, so no
    // division precedence can shift.
    const structureCells: MathNode[] = [];
    const products = new Set(tokenPairs(exprCellTokens(this.cells)).map((pair) => pair.index));
    const parts: string[] = [];
    this.cells.forEach((cell, i) => {
      if (products.has(i)) parts.push('*');
      parts.push(exprCellString(cell, structureCells));
    });
    const text = parts.join(' ');
    let parsed: MathJsNode;
    try {
      parsed = mathParse(text);
    } catch (error) {
      throw incomplete(`expr does not parse (${(error as Error).message})`);
    }
    return parsed.transform((node) => {
      if (node.type === 'SymbolNode') {
        const match = PLACEHOLDER_NAME_PATTERN.exec((node as MathSymbolNode).name);
        if (match !== null) {
          const cell = structureCells[Number(match[1])];
          if (cell === undefined) throw incomplete(`placeholder '${(node as MathSymbolNode).name}' has no structure cell`);
          return cell.toMathNode();
        }
      }
      return node;
    });
  }
  protected mathmlContent(): string {
    // A no-glyph adjacency renders its carrier (rendered from the gate at
    // exprRenderedGaps): the product dot at a licensed juxtaposition, the
    // unpainted space at a quantity's value-unit bond, the wide red seam marker
    // at a rejected pair — byte-parallel with the editor DOM builder's elements.
    const gaps = new Map(exprRenderedGaps(this.cells).map((gap) => [gap.index, gap.paint]));
    const parts: string[] = [];
    this.cells.forEach((cell, i) => {
      const paint = gaps.get(i);
      if (paint !== undefined) parts.push(GAP_MARKERS[paint]);
      parts.push(this.childMathml(cell));
    });
    return `<mrow>${parts.join('')}</mrow>`;
  }
}
