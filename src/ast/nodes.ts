// AST node classes per the spec v1 node set. Nodes are dumb data:
// structure, serialization, and conversions only — no editing methods.

import type { ExprGlyph, FencePath, NodeJson } from './json.js';
import type { MathNode as MathJsNode } from 'mathjs';
import {
  AssignmentNode as MathAssignmentNode,
  ConstantNode as MathConstantNode,
  FunctionNode as MathFunctionNode,
  OperatorNode as MathOperatorNode,
  ParenthesisNode as MathParenthesisNode,
  SymbolNode as MathSymbolNode,
  parse as mathParse,
} from 'mathjs';

export type NodeTag =
  | 'num' | 'sym' | 'op' | 'fn' | 'group' | 'frac' | 'pow' | 'root' | 'sub' | 'unit' | 'fence' | 'assign'
  | 'expr' | 'glyph';

/** mathjs function name → operator symbol (for mathjs OperatorNode construction). */
type MathJsOperatorFn = ConstructorParameters<typeof MathOperatorNode>[1];

export const OPERATOR_SYMBOLS: Readonly<Record<string, InstanceType<typeof MathOperatorNode>['op']>> = {
  add: '+',
  subtract: '-',
  multiply: '*',
  divide: '/',
  unaryMinus: '-',
  unaryPlus: '+',
  pow: '^',
  mod: 'mod',
};

export const UNARY_OPS = new Set(['unaryMinus', 'unaryPlus']);

const incomplete = (what: string): Error => new Error(`toMathNode: incomplete tree (${what})`);

// ——— MathML Core rendering (visual-first: display, not evaluation) ———
//
// Every legal envelope renders; incomplete trees never throw — a null slot
// shows a visible placeholder, an empty-string field renders empty. Fences
// exist only where the tree has a GroupNode: precedence is structural, the
// renderer never re-derives it. Layout constructs (mspace) are injected here,
// never stored in the tree.

/** mathjs fn name → displayed operator symbol (Unicode minus/times, not ASCII). */
const OP_DISPLAY: Readonly<Record<string, string>> = {
  add: '+',
  subtract: '\u2212', // −
  multiply: '\u00D7', // ×
  divide: '/',
  unaryMinus: '\u2212', // −
  unaryPlus: '+',
  pow: '^',
  mod: 'mod',
};

/** Visible empty-slot glyph: U+25A1 WHITE SQUARE (rendering-side only, never stored). */
const EMPTY_SLOT = '<mi>□</mi>';

/**
 * OA-seam-family (2) seam marker: rendered between two adjacent cells of an
 * implicit-multiply row whose pair is ILLEGAL (num-num S-098, sym-before-X,
 * fn/unit-before-X — the `!implicitPairLegal` splits). An illegal split is an
 * error state and renders as one: the carrier is VISIBLY WIDE (the two edge
 * stations are two distinct visual spots) and RED by default (inline style,
 * so it renders as an error even where the host styles nothing). The mspace
 * carries explicit MathML Core height/depth (its default height is 0 — a
 * background-only paint would render a zero-height strip). Legal pairs render
 * glyph-less with plain spacing and NO marker. Styling-level only — never
 * stored.
 */
const SEAM_MARKER =
  '<mspace class="integral-seam" width="0.5em" height="0.75em" depth="0.2em" style="background:#c62828"/>';

/** Thin space between a unit's value and its symbol (MathML Core mspace, ~0.167em). */
const UNIT_SPACE = '<mspace width="0.1667em"/>';

/** XML-escape text content — sym/fn names and unit strings are host-provided. */
const escapeMathml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * True when the fragment is exactly one balanced top-level element: the math
 * wrapper stays bare in that case and gains an mrow otherwise (a UnitNode
 * renders value + mspace + unit symbol — loose siblings at the top level).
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

  /**
   * Loose flat-row form of this node — the token row without its own mrow — or
   * null when the node is not a flat operator row. Only a parent that hosts
   * the row as the sole content of its own row (GroupNode's fence row) uses
   * this: fences + the wrapped op's row are one mrow, never two.
   */
  protected flatRow(): string | null {
    return null;
  }

  /** Render a child slot: null = empty slot → visible placeholder. */
  protected childMathml(child: MathNode | null): string {
    return child === null ? EMPTY_SLOT : child.mathmlContent();
  }

  /** Render a row cell: null renders BARE (T7 split — a row-level missing
   *  operand shows no placeholder; the neighboring glyphs carry the state). */
  protected bareMathml(child: MathNode | null): string {
    return child === null ? '' : child.mathmlContent();
  }

  /**
   * Render a child into a fixed-arity slot (<mfrac>, <msup>, <msqrt>, <mroot>):
   * null = empty slot → visible placeholder. A multi-element fragment (a
   * UnitNode renders value + mspace + unit label as loose siblings) is wrapped
   * in a single mrow, so the slot always holds exactly one child element.
   */
  protected slotMathml(child: MathNode | null): string {
    if (child === null) return EMPTY_SLOT;
    const fragment = child.mathmlContent();
    return isSingleMathmlElement(fragment) ? fragment : `<mrow>${fragment}</mrow>`;
  }

  /**
   * Render the sole child this node's own row hosts (GroupNode's fence row):
   * a flat operator row inlines directly, everything else renders wrapped.
   */
  protected hostedChildMathml(child: MathNode | null): string {
    return child === null ? EMPTY_SLOT : (child.flatRow() ?? child.mathmlContent());
  }
}

const jsonOrNull = (node: MathNode | null): NodeJson | null => (node === null ? null : node.toJSON());

export class NumberNode extends MathNode {
  readonly type = 'num' as const;
  /** The in-progress trailing decimal point (T4/S-012): renders `5.`; the
   *  in-token offsets address the dot. Evaluates as its value — visual/editing
   *  state only, never evaluation semantics. */
  readonly dot: boolean;
  constructor(readonly value: number, dot: boolean = false) {
    super();
    this.dot = dot;
  }
  toJSON(): NodeJson {
    return this.dot ? { type: 'num', value: this.value, dot: true } : { type: 'num', value: this.value };
  }
  toMathNode(): MathJsNode {
    // A dotted number evaluates as its value (`5.` = 5) — owner ruling
    // (math-style projection principle; mathjs parity).
    return new MathConstantNode(this.value);
  }
  protected mathmlContent(): string {
    return `<mn>${escapeMathml(String(this.value))}${this.dot ? '.' : ''}</mn>`;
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

/**
 * True when the cells form the math-style unary-projection pattern (Owner
 * amendment, empty-slot operator rows): a null cell means the glyph FOLLOWING
 * it applies unary to the cell after it — leading `−` negates, leading `+` is
 * identity, a doubled operator acts on what follows (one null cell between
 * two glyphs). Trailing null, two consecutive nulls, and rows with fewer
 * than two cells do not project.
 */
export function projectsUnaryRow(args: readonly (MathNode | null)[]): boolean {
  if (args.length < 2) return false;
  if (args[args.length - 1] === null) return false;
  for (let i = 0; i + 1 < args.length; i += 1) {
    if (args[i] === null && args[i + 1] === null) return false;
  }
  return true;
}

/**
 * Glyph-less juxtaposition adjacency (Owner amendment + the widened pair rule,
 * session-2a): a pair is legal iff its left cell is a number or a GROUP and
 * its right cell is not a number — a number before a symbol/group/structure is
 * implicit multiplication, and (ruled 2026-11-08) a group before X reads the
 * same way; any other left cell refuses (evaluation annotation, not a typing
 * restriction); number next to number stays forbidden (S-098).
 */
export function implicitPairLegal(left: MathNode, right: MathNode): boolean {
  return (left.type === 'num' || left.type === 'group') && right.type !== 'num';
}

/** n-ary operator; `op` is a mathjs function name (add, subtract, multiply, unaryMinus, ...).
 * `implicit` marks glyph-less juxtaposition: the row stores as multiply, renders
 * without × glyphs, and folds as implicit multiplication. The marker is
 * rendering/storability only — never evaluation semantics. */
export class OperatorNode extends MathNode {
  readonly type = 'op' as const;
  constructor(
    readonly op: string,
    readonly args: (MathNode | null)[],
    readonly implicit: boolean = false,
  ) {
    super();
  }
  toJSON(): NodeJson {
    return this.implicit
      ? { type: 'op', op: this.op, args: this.args.map(jsonOrNull), implicit: true }
      : { type: 'op', op: this.op, args: this.args.map(jsonOrNull) };
  }
  toMathNode(): MathJsNode {
    const symbol = OPERATOR_SYMBOLS[this.op];
    if (symbol === undefined) {
      throw new Error(`toMathNode: unknown operator '${this.op}'`);
    }
    if (UNARY_OPS.has(this.op)) {
      const cells = this.args.map((arg) => {
        if (arg === null) throw incomplete(`op '${this.op}' has an empty slot`);
        return arg.toMathNode();
      });
      if (cells.length !== 1) throw incomplete(`unary op '${this.op}' takes exactly one arg, got ${cells.length}`);
      return new MathOperatorNode(symbol, this.op as MathJsOperatorFn, cells);
    }
    if (this.implicit) {
      // Glyph-less adjacency folds as plain implicit multiplication (like
      // mathjs's own parse of `5x`). The juxtaposition REFUSALS live in
      // isEvaluable (the gate), and the projection throws on them so a host
      // skipping the gate cannot evaluate a refused state.
      if (this.op !== 'multiply') throw incomplete(`op '${this.op}' cannot carry the implicit marker`);
      const cells = this.args.map((arg) => {
        if (arg === null) throw incomplete(`implicit multiply row has an empty slot`);
        return arg;
      });
      for (let i = 1; i < cells.length; i += 1) {
        if (!implicitPairLegal(cells[i - 1], cells[i])) {
          throw incomplete(`implicit adjacency (${cells[i - 1].type} next to ${cells[i].type}) refuses evaluation`);
        }
      }
      return cells
        .map((cell) => cell.toMathNode())
        .reduce((left, right) => new MathOperatorNode(symbol, 'multiply' as MathJsOperatorFn, [left, right], true));
    }
    if ((this.op === 'add' || this.op === 'subtract') && this.args.some((a) => a === null)) {
      // Math-style projection of empty-slot operator rows: a null cell means
      // the following glyph applies unary to the cell after it. Non-projecting
      // shapes (trailing null, consecutive nulls) throw — the editor never
      // stores unary nodes; the projection alone creates them.
      if (!projectsUnaryRow(this.args)) {
        throw incomplete(`op '${this.op}' row with empty cells does not project (trailing or consecutive empty cell)`);
      }
      const unaryFn = (this.op === 'subtract' ? 'unaryMinus' : 'unaryPlus') as MathJsOperatorFn;
      let acc: MathJsNode | null = null;
      let pendingUnary = false;
      for (const cell of this.args) {
        if (cell === null) {
          pendingUnary = true;
          continue;
        }
        let term = cell.toMathNode();
        if (pendingUnary) term = new MathOperatorNode(symbol, unaryFn, [term]);
        acc = acc === null ? term : new MathOperatorNode(symbol, this.op as MathJsOperatorFn, [acc, term]);
        pendingUnary = false;
      }
      return acc as MathJsNode; // non-null: >=2 cells, no trailing/consecutive nulls
    }
    const args = this.args.map((arg) => {
      if (arg === null) throw incomplete(`op '${this.op}' has an empty slot`);
      return arg.toMathNode();
    });
    if (args.length < 2) throw incomplete(`op '${this.op}' needs at least two args, got ${args.length}`);
    // Fold the n-ary chain left-associatively into binary OperatorNodes.
    return args.reduce((left, right) => new MathOperatorNode(symbol, this.op as MathJsOperatorFn, [left, right]));
  }
  protected mathmlContent(): string {
    if (UNARY_OPS.has(this.op)) {
      // The unary glyph leads; a null cell renders BARE (T7 split: row-level
      // missing operands show no placeholder).
      return `<mrow><mo>${this.opDisplay()}</mo>${this.args.map((a) => this.bareMathml(a)).join('')}</mrow>`;
    }
    // A ≤2-arg pow op is stored-legal and must display like PowerNode (msup);
    // longer chains are TS-only shapes (fromJSON rejects >2) and fall back to
    // a flat row so the renderer never throws.
    if (this.op === 'pow' && this.args.length <= 2) {
      return `<msup>${this.slotMathml(this.args[0] ?? null)}${this.slotMathml(this.args[1] ?? null)}</msup>`;
    }
    return `<mrow>${this.rowTokens()}</mrow>`;
  }
  protected flatRow(): string | null {
    return UNARY_OPS.has(this.op) || (this.op === 'pow' && this.args.length <= 2)
      ? null
      : this.rowTokens();
  }
  /**
   * Flat token row (the T7 split): a null cell renders BARE — the neighboring
   * separator glyphs carry the visual state (leading `+`, trailing `−x+`,
   * interior doubles like `a+b++c` all fall out of the join; an operand-less
   * row renders nothing). Implicit (glyph-less) multiply rows render NO
   * separator glyphs; an ILLEGAL pair (OA-seam-family (2): not
   * implicitPairLegal — num-num S-098, sym-before-X, fn/unit-before-X)
   * renders the wide red seam marker between the two nodes; legal pairs
   * render plain glyph-less spacing with no marker. A PENDING null cell
   * adjacent to content carries the marker too (2026-12-13, rec-mxlslofl-8):
   * the Space-created gap renders at keypress, not on the next input.
   */
  private rowTokens(): string {
    const sep = this.implicit ? '' : `<mo>${this.opDisplay()}</mo>`;
    let out = '';
    this.args.forEach((arg, i) => {
      const prev = i > 0 ? this.args[i - 1] : null;
      if (this.implicit && i > 0) {
        const illegal = prev !== null && arg !== null && !implicitPairLegal(prev, arg);
        const pending = (prev !== null) !== (arg !== null); // exactly one side pending
        if (illegal || pending) out += SEAM_MARKER;
      }
      if (i > 0) out += sep;
      out += this.bareMathml(arg);
    });
    return out;
  }
  /** Displayed glyph; unknown op names (host-built junk) render as their name. */
  private opDisplay(): string {
    return OP_DISPLAY[this.op] ?? escapeMathml(this.op);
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
    // (complete, evaluable — host zero-arg functions are legal) shows ().
    // The FIRST argument is placeholder territory (T7/S-023 A: its null
    // cell renders exactly one □); an argument BEYOND the first renders BARE
    // when empty (the owner's B-23 live re-ruling: no placeholder — the
    // trailing comma carries the state). close = false: the movable closing
    // fence is absent — the row stands open.
    const args = this.args
      .map((a, i) => (a === null && i > 0 ? this.bareMathml(a) : this.childMathml(a)))
      .join('<mo>,</mo>');
    const close = this.close ? '<mo fence="true">)</mo>' : '';
    return `<mrow><mi>${escapeMathml(this.name)}</mi><mo fence="true">(</mo>${args}${close}</mrow>`;
  }
}

/** Order-of-operations marker with exactly one child; the only v1 parens value is 'always'.
 * `close = false` = the movable closing fence is absent (unbalanced state:
 * storable + renders; refused by the structural gate). */
export type GroupParens = 'always';

export class GroupNode extends MathNode {
  readonly type = 'group' as const;
  readonly parens: GroupParens = 'always';
  constructor(
    readonly child: MathNode | null,
    readonly close: boolean = true,
  ) {
    super();
  }
  toJSON(): NodeJson {
    return this.close
      ? { type: 'group', parens: this.parens, child: jsonOrNull(this.child) }
      : { type: 'group', parens: this.parens, child: jsonOrNull(this.child), close: false };
  }
  toMathNode(): MathJsNode {
    if (this.close === false) throw incomplete('group is missing its closing fence');
    if (this.child === null) throw incomplete('group child is empty');
    return new MathParenthesisNode(this.child.toMathNode());
  }
  protected mathmlContent(): string {
    // parens: 'always' — user-expressed parens, the only fence source; the
    // open fence always renders. A bare flat operator row as the child is the
    // fence row's own content: one mrow. Emptied content shows the standing
    // □ affordance (S-079). close = false: the row stands open.
    const close = this.close ? '<mo fence="true">)</mo>' : '';
    return `<mrow><mo fence="true">(</mo>${this.hostedChildMathml(this.child)}${close}</mrow>`;
  }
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
    // index slot keeps the structure — the □ index is the T7 standing affordance.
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

/** Label mode only in v1: base and sub are plain strings; projects to a flat SymbolNode (e.g. x_max). */
export class SubscriptNode extends MathNode {
  readonly type = 'sub' as const;
  constructor(readonly base: string, readonly sub: string) {
    super();
  }
  /** Rule-4 projection identity: the flat SymbolNode name this subscript projects to. */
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
    // Label mode: both parts are strings. An empty SCRIPT carries the
    // standing □ affordance (the owner's rework-session-3 live note, B-19 —
    // the power's exponent parity; the editor renderer mirrors this); an
    // empty BASE stays the bare incomplete state: the caret channel carries
    // its typing and the sub dies as soon as its script fills.
    return `<msub><mi>${escapeMathml(this.base)}</mi><mi>${this.sub === '' ? '□' : escapeMathml(this.sub)}</mi></msub>`;
  }
}

/**
 * The assign-LHS name channel (A5, amended OA-sub-lhs): one bare SymbolNode
 * with a non-empty name, OR one SubscriptNode in label mode with non-empty
 * base/sub under the `_`-free identifier-shape guard above — returning the
 * projected name `base_sub` (structural rule 4: sub(x, max) ≡ SymbolNode
 * x_max, one name, one identity). Every other LHS shape returns null
 * (declined evaluation). Shared by the eval gate (evaluable.ts) and the
 * projection (AssignNode.toMathNode).
 */
export function assignLhsName(node: MathNode | null): string | null {
  if (node === null) return null;
  // 2026-12-15 rework (chunk 5): a slot holds an expr — a single-cell expr
  // unwraps to its cell, so an expr-wrapped LHS keeps the same name channel
  // (x = … with lhs expr[sym x] evaluates exactly like the bare-symbol lhs).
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

// ——— Movable close-fence tokens (session 1, additive) ———

/**
 * A close-fence glyph token (the movable-paren model, C4/S-097): the ')' the
 * user can delete, re-type, and insert elsewhere. `open` = the path to the
 * open fence this token belongs to (a group/fn carrying `close: false`);
 * null (and the omitted `open` field) = a DANGLING close — nothing unclosed
 * to its left. A fence glyph is never a value: it stores and renders, and the
 * existing structural gate refuses every state that contains one.
 */
export class FenceNode extends MathNode {
  readonly type = 'fence' as const;
  readonly side = 'close' as const;
  constructor(readonly open: FencePath | null = null) {
    super();
  }
  toJSON(): NodeJson {
    return this.open === null
      ? { type: 'fence', side: 'close' }
      : { type: 'fence', side: 'close', open: this.open };
  }
  toMathNode(): MathJsNode {
    throw incomplete('close fence glyph is not a value');
  }
  protected mathmlContent(): string {
    return '<mo fence="true">)</mo>';
  }
}

/** `unit` is a mathjs unit syntax string (e.g. 'mm'). */
export class UnitNode extends MathNode {
  readonly type = 'unit' as const;
  constructor(readonly value: MathNode | null, readonly unit: string) {
    super();
  }
  toJSON(): NodeJson {
    return { type: 'unit', value: jsonOrNull(this.value), unit: this.unit };
  }
  toMathNode(): MathJsNode {
    if (this.value === null) throw incomplete('unit value is empty');
    if (this.unit === '') throw incomplete('unit name is empty');
    // Spike-verified unit-bearing construct: implicit multiply with a unit symbol
    // evaluates to a mathjs Unit (identical to what math.parse produces for '50 mm').
    return new MathOperatorNode('*', 'multiply', [this.value.toMathNode(), new MathSymbolNode(this.unit)], true);
  }
  protected mathmlContent(): string {
    // Engineering convention: the unit symbol is upright, separated from the
    // value by a thin mspace (implicit multiply, no × glyph). An empty unit
    // string is the incomplete state — empty upright mi, and no separator
    // (nothing to separate). A NULL value renders the BARE label — no □
    // placeholder (owner ruling 2026-12-12, Fix 1: the valueless state carries
    // it; a dangling unit declines evaluation).
    if (this.unit === '') {
      return `${this.value === null ? '' : this.childMathml(this.value)}<mi mathvariant="normal"></mi>`;
    }
    if (this.value === null) {
      return `<mi mathvariant="normal">${escapeMathml(this.unit)}</mi>`;
    }
    return `${this.childMathml(this.value)}${UNIT_SPACE}<mi mathvariant="normal">${escapeMathml(this.unit)}</mi>`;
  }
}

/**
 * Assignment (added 2026-11-11, the `=` key — the 12th node class, additive;
 * the JSON envelope stays v1). The lhs and rhs slots each hold ANY single
 * expression node or null (an empty slot renders □). Assignment-ness is an
 * EVAL STATE, not a structure flip: isEvaluable reads it live (the assign at
 * the ROOT + the lhs one bare SymbolNode with a non-empty name OR one
 * label-legal SubscriptNode (OA-sub-lhs) + the rhs evaluable); every other
 * lhs shape (empty, number, multi-node row, group, structure, unit) is
 * DECLINED evaluation — storable, renders, the
 * node persists, no structural dissolve. fromJSON validates shape only, never
 * identifier validity. Definition vs. reference stays positional (lhs vs.
 * anywhere else) — the same SymbolNode class, no new symbol semantics.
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
    // OA-sub-lhs: a subscript LHS projects to its flat name (rule 4) — one
    // AssignmentNode either way.
    return new MathAssignmentNode(new MathSymbolNode(lhsName), this.rhs.toMathNode());
  }
  protected mathmlContent(): string {
    // Inline `lhs = rhs` row; an empty slot renders the standing □ (T7 split
    // reading, both renderers byte-parallel).
    return `<mrow>${this.childMathml(this.lhs)}<mo>=</mo>${this.childMathml(this.rhs)}</mrow>`;
  }
}

// ——— The expr node: the flat layer (2026-12-15 expr-node rework, chunk 1) ———
//
// One expr node holds a whole flat row — num/sym cells, glyph cells
// (+ − × mod ( ) ,) and structure cells — renders as a plain <mrow>, and is
// parsed by mathjs at projection time (rule 7 amendment, commit 134cacf):
// the flat cells stringify space-joined (structure cells as parenthesized
// `_i<n>` placeholders) into math.parse, then each placeholder is spliced
// with the recursive cell fold via Node.transform. Structure nodes never
// pass through a string.

/**
 * Flat symbol-name pattern (2026-12-15 ruling 6): one mathjs identifier
 * token — an ASCII letter, then letters/digits (a1 ok, a+b never). Enforced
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

/** Displayed glyph for a stored flat glyph cell (ASCII stored, Unicode shown). */
const GLYPH_DISPLAY: Readonly<Record<ExprGlyph, string>> = {
  '+': '+',
  '-': '\u2212', // −
  '*': '\u00D7', // ×
  mod: 'mod',
  '(': '(',
  ')': ')',
  ',': ',',
};

/** The mathjs token a glyph cell stringifies to (identity — mathjs parses the ASCII forms). */
const GLYPH_TOKEN: Readonly<Record<ExprGlyph, string>> = {
  '+': '+',
  '-': '-',
  '*': '*',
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

/** The operand-unit kinds of the pairwise seam gate (ruling 5): num; sym
 *  (sym + sub — both project to one flat symbol); structure (frac/pow/root/
 *  fn/unit and any other non-leaf cell); span (a paren span, atomic). */
export type ExprOperandKind = 'num' | 'sym' | 'structure' | 'span';

/** The pairwise seam rule over operand units (2026-12-15 ruling 5): a
 *  juxtaposed pair is legal iff the left unit is a number, a paren span, or
 *  a structure cell AND the right unit is not a number. Fences never seam. */
export function exprSeamLegal(left: ExprOperandKind, right: ExprOperandKind): boolean {
  return (left === 'num' || left === 'span' || left === 'structure') && right !== 'num';
}

function exprCellUnitKind(cell: MathNode): ExprOperandKind | null {
  switch (cell.type) {
    case 'num':
      return 'num';
    case 'sym':
    case 'sub':
      return 'sym';
    case 'glyph':
      return null;
    default:
      return 'structure';
  }
}

/** The expr cells tokenized into operand units and glyphs (the shared scan
 *  of the pairwise gate): each token's kind + starting cell index. A paren
 *  span is atomic via a LOCAL stack-scan (cross-expr parens never match; an
 *  unmatched fence is a plain fence token that breaks adjacency and never
 *  seams). The MathNode mirror of validation.ts exprUnitTokensJson. */
function exprCellTokens(cells: readonly MathNode[]): { kind: ExprOperandKind | 'sep' | 'fence'; start: number }[] {
  const tokens: { kind: ExprOperandKind | 'sep' | 'fence'; start: number }[] = [];
  let i = 0;
  while (i < cells.length) {
    const cell = cells[i];
    if (cell.type === 'glyph') {
      const glyph = (cell as GlyphNode).glyph;
      if (glyph === '(') {
        let depth = 0;
        let j = i;
        for (; j < cells.length; j += 1) {
          const inner = cells[j];
          if (inner.type === 'glyph') {
            const g = (inner as GlyphNode).glyph;
            if (g === '(') depth += 1;
            else if (g === ')') {
              depth -= 1;
              if (depth === 0) break;
            }
          }
        }
        if (j < cells.length) {
          tokens.push({ kind: 'span', start: i });
          i = j + 1;
          continue;
        }
        tokens.push({ kind: 'fence', start: i }); // unmatched open fence: not a unit, never a seam
        i += 1;
        continue;
      }
      tokens.push({ kind: glyph === ')' ? 'fence' : 'sep', start: i });
      i += 1;
      continue;
    }
    tokens.push({ kind: exprCellUnitKind(cell) ?? 'fence', start: i });
    i += 1;
  }
  return tokens;
}

/** The illegal-juxtaposition seam indices of an expr's cells (ruling 5 —
 *  the MathNode mirror of validation.ts exprSeamIndicesJson): the cell index
 *  where an operand unit directly follows another with no separator glyph
 *  between and exprSeamLegal rejects the pair. Fences never seam. Both
 *  renderers (string + editor DOM) place the seam marker at exactly these
 *  indices — the gate's own pairwise check, byte-parallel. */
export function exprSeamIndicesOf(cells: readonly MathNode[]): number[] {
  const tokens = exprCellTokens(cells);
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

/**
 * The pairwise gate of an expr (rules 2/5): no illegal juxtaposition among
 * the directly adjacent operand units (no operator glyph between).
 */
export function exprGatePasses(cells: readonly MathNode[]): boolean {
  return exprSeamIndicesOf(cells).length === 0;
}

/**
 * Stringify one cell into the mathjs source text of the enclosing expr
 * (ruling 10, leaf stringification): num incl. the dot flag (`5.` parses as
 * 5), sym name, glyph token, sub via its projected name (`x_max`), unit as
 * `50 mm` (a valueless unit as the bare unit name). Structure cells
 * (frac/pow/root/fn — and any hand-built non-leaf cell) stringify as a
 * parenthesized `_i<n>` placeholder and are recorded in `structureCells`; the
 * parens make the spliced subtree bind as one unit inside the parsed row.
 */
function exprCellString(cell: MathNode, structureCells: MathNode[]): string {
  switch (cell.type) {
    case 'num': {
      const n = cell as NumberNode;
      return String(n.value) + (n.dot ? '.' : '');
    }
    case 'sym': {
      const name = (cell as SymbolNode).name;
      if (name === '') throw incomplete('expr cell symbol name is empty');
      if (isReservedPlaceholderName(name)) throw incomplete(`symbol name '${name}' is a reserved _i<n> placeholder`);
      return name;
    }
    case 'glyph':
      return GLYPH_TOKEN[(cell as GlyphNode).glyph];
    case 'sub': {
      const sub = cell as SubscriptNode;
      if (sub.base === '' || sub.sub === '') throw incomplete('subscript label is empty');
      return sub.projectedName;
    }
    case 'unit': {
      const unit = cell as UnitNode;
      if (unit.unit === '') throw incomplete('unit name is empty');
      return unit.value === null ? unit.unit : `${exprCellString(unit.value, structureCells)} ${unit.unit}`;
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
 * <mrow>. Projection (ruling 2): pairwise gate → space-joined stringify →
 * math.parse → Node.transform splice of each `_i<n>` placeholder with the
 * recursive structure-cell fold.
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
    const structureCells: MathNode[] = [];
    const text = this.cells.map((cell) => exprCellString(cell, structureCells)).join(' ');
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
    // An ILLEGAL juxtaposition boundary renders the OA-seam-family (2) marker
    // (2026-12-15, ruling 5 — rendered from the gate at exprSeamIndicesOf),
    // byte-parallel with the editor DOM builder's classed mspace.
    const seams = new Set(exprSeamIndicesOf(this.cells));
    const parts: string[] = [];
    this.cells.forEach((cell, i) => {
      if (i > 0 && seams.has(i)) parts.push(SEAM_MARKER);
      parts.push(this.childMathml(cell));
    });
    return `<mrow>${parts.join('')}</mrow>`;
  }
}
