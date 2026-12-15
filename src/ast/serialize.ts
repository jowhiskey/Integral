// Envelope-level serialization: toJSON(root) wraps a node in { v: 1, root };
// fromJSON validates the structural invariants and rejects invalid trees.
// Missing/omitted empty slots are accepted on read; toJSON always emits null
// (except root index, which the spec omits when null).
//
// fromJSON is the validation boundary for untrusted JSON: every rejection is
// a typed ValidationError (ValidationLimitError for budget overruns), the
// walk is preceded by an iterative budget pre-pass so no envelope can crash
// the process with a stack overflow, and the emitted tree is guaranteed to
// stay inside budgets its own evaluation engine can handle.

import type { Envelope, ExprGlyph, FencePath, NodeJson } from './json.js';
import {
  AssignNode,
  ExprNode,
  FenceNode,
  FractionNode,
  FunctionNode,
  GlyphNode,
  GroupNode,
  MathNode,
  NumberNode,
  OperatorNode,
  PLACEHOLDER_NAME_PATTERN,
  PowerNode,
  RootNode,
  SUB_BASE_PATTERN,
  SUB_LABEL_PATTERN,
  SubscriptNode,
  SymbolNode,
  SYM_NAME_PATTERN,
  UNARY_OPS,
  UnitNode,
} from './nodes.js';
import { defaultStaticVocabulary, isParserShadowed, isUnitSymbolShape, type StaticVocabulary } from './vocabulary.js';
import { AST_LIMITS, unfencedOperandViolation, ValidationError, ValidationLimitError } from './validation.js';

export function toJSON(root: MathNode | null): Envelope {
  return { v: 1, root: root === null ? null : root.toJSON() };
}

/**
 * MathML for a whole formula. Scene-side display mapping: never throws on
 * incomplete trees (isEvaluable plays no role here — rendering is display,
 * not evaluation). The empty formula (root null) is the empty string.
 */
export function toMathML(root: MathNode | null): string {
  return root === null ? '' : root.toMathML();
}

/**
 * Deserialize a formula envelope.
 *
 * Non-empty UnitNode.unit strings must be members of the vocabulary's unit
 * set — shape-only validation let arbitrary identifiers pass as units. Empty
 * strings stay legal (incomplete-tree rule: empty `unit.unit` is a legal
 * in-progress state, like an empty fraction slot).
 *
 * Vocabulary parameter semantics: omitted → default static vocabulary (the
 * prefix-aware derived list). When a vocabulary IS passed, its `units` list
 * fully replaces the default gate, and omitting `units` means the host
 * declares no units (never a silent fallback to the 2770-entry default).
 * Custom entries are format-guarded: each must be identifier-shaped (the
 * frozen SymbolNode projection cannot carry anything else) and must not be
 * a name the expression parser resolves as a function or constant first.
 * Strings mathjs does not know are accepted on the host's authority — the
 * host is responsible for defining them (e.g. via createUnit) in the mathjs
 * instance it evaluates with.
 *
 * Structural budgets (AST_LIMITS): depth and node count are enforced with
 * typed ValidationLimitError, so an oversized envelope is a validation
 * error, never an uncontrolled stack-overflow crash, and the layer never
 * emits a tree its own evaluation engine cannot evaluate (an n-ary chain
 * folds to a binary chain as deep as its arg count).
 *
 * Non-finite `num` values (NaN, ±Infinity) reject: JSON.stringify collapses
 * them to null, so such an envelope cannot survive one persistence cycle.
 * `-0` is normalized to `0` — the JSON contract cannot carry the sign, so a
 * numerically valid value is normalized instead of rejected.
 *
 * Subscript labels (`sub.base`, `sub.sub`) must be identifier-shaped and
 * `_`-free when non-empty: the projection `base + '_' + sub` is injective
 * (and display-stable) only under that rule. Empty stays legal (incomplete
 * tree).
 */
export function fromJSON(envelope: unknown, vocabulary?: StaticVocabulary): MathNode | null {
  if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new ValidationError('fromJSON: envelope must be an object');
  }
  const { v, root } = envelope as { v?: unknown; root?: unknown };
  if (v !== 1) {
    throw new ValidationError(
      `fromJSON: unsupported envelope version ${JSON.stringify(v) ?? 'undefined'} (expected 1)`,
    );
  }
  if (root === null || root === undefined) {
    return null; // empty formula: empty-slot rule extended to the root
  }
  const allowedUnits = allowedUnitsFor(vocabulary);
  validateBudgets(root);
  validateFencePairs(root);
  // Operand hard rules (2026-12-13): a pow base and a multiply operand must be
  // single nodes — no unfenced multi-cell rows, no valued units as a pow base.
  // The editing reducer applies the same predicate as a no-op backstop on
  // every op result, so a stored/reseeded tree can never carry the cheat shape.
  const operandViolation = unfencedOperandViolation(root, 'root');
  if (operandViolation !== null) {
    throw new ValidationError(`fromJSON: ${operandViolation}`);
  }
  return parseNode(root, 'root', allowedUnits) as MathNode;
}

/** Default unit gate, computed once — the derived default list is trusted
 *  (its shape and parser-alignment are pinned by tests). */
const defaultUnits = new Set(defaultStaticVocabulary.units);

/**
 * Resolve the unit gate from the optional vocabulary argument.
 *
 * Omitted vocabulary → derived default list. Provided vocabulary → its units
 * list fully replaces the gate; a missing `units` field means no units. Every
 * custom entry is format-guarded (identifier shape, not parser-shadowed) so a
 * listed string cannot be something the projection can never treat as a unit.
 */
function allowedUnitsFor(vocabulary?: StaticVocabulary): ReadonlySet<string> {
  if (vocabulary === undefined) {
    return defaultUnits;
  }
  const units = (vocabulary.units as readonly string[] | undefined) ?? [];
  for (const entry of units) {
    if (typeof entry !== 'string' || !isUnitSymbolShape(entry)) {
      throw new ValidationError(
        `fromJSON: vocabulary.units entry ${JSON.stringify(entry)} is not a unit symbol (identifier shape required)`,
      );
    }
    if (isParserShadowed(entry)) {
      throw new ValidationError(
        `fromJSON: vocabulary.units entry ${JSON.stringify(entry)} is resolved by the expression parser as a function or constant, not a unit`,
      );
    }
  }
  return new Set(units);
}

/**
 * Iterative budget pre-pass: bounds depth and node count BEFORE the recursive
 * parse, so the recursion can never overflow the stack (its depth is already
 * known to be within budget) and the built tree can never exceed what the
 * fold + evaluation engine can handle. Malformed shapes are left to parseNode
 * — this walk only follows node objects it can descend into.
 */
function validateBudgets(root: unknown): void {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 1 }];
  let count = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    const tag = (value as { type?: unknown }).type;
    if (typeof tag !== 'string') continue; // parseNode rejects with the exact shape error
    count += 1;
    if (count > AST_LIMITS.maxNodes) {
      throw new ValidationLimitError(
        'maxNodes',
        AST_LIMITS.maxNodes,
        `fromJSON: envelope exceeds the node budget of ${AST_LIMITS.maxNodes}`,
      );
    }
    if (depth > AST_LIMITS.maxDepth) {
      throw new ValidationLimitError(
        'maxDepth',
        AST_LIMITS.maxDepth,
        `fromJSON: envelope exceeds the depth budget of ${AST_LIMITS.maxDepth} (node at depth ${depth})`,
      );
    }
    const node = value as Record<string, unknown> & { type: string };
    const push = (child: unknown): void => {
      stack.push({ value: child, depth: depth + 1 });
    };
    switch (node.type) {
      case 'expr': {
        const cells = node.cells;
        if (Array.isArray(cells)) {
          // A single cells list longer than the whole budget is over budget
          // no matter what it contains — reject before allocating frames.
          if (cells.length > AST_LIMITS.maxNodes) {
            throw new ValidationLimitError(
              'maxNodes',
              AST_LIMITS.maxNodes,
              `fromJSON: a cells list of ${cells.length} entries alone exceeds the node budget of ${AST_LIMITS.maxNodes}`,
            );
          }
          for (const cell of cells) push(cell);
        }
        break;
      }
      case 'op':
      case 'fn': {
        const args = node.args;
        if (Array.isArray(args)) {
          // A single args list longer than the whole budget is over budget
          // no matter what it contains — reject before allocating frames.
          if (args.length > AST_LIMITS.maxNodes) {
            throw new ValidationLimitError(
              'maxNodes',
              AST_LIMITS.maxNodes,
              `fromJSON: an args list of ${args.length} entries alone exceeds the node budget of ${AST_LIMITS.maxNodes}`,
            );
          }
          for (const arg of args) push(arg);
        }
        break;
      }
      case 'group':
        push(node.child);
        break;
      case 'frac':
        push(node.num);
        push(node.den);
        break;
      case 'pow':
        push(node.base);
        push(node.exp);
        break;
      case 'root':
        push(node.radicand);
        if (node.index !== undefined) push(node.index);
        break;
      case 'unit':
        push(node.value);
        break;
      case 'assign':
        push(node.lhs);
        push(node.rhs);
        break;
      default:
        break; // num/sym/sub are leaves; unknown tags are rejected by parseNode
    }
  }
}

const NODE_TAGS = new Set<NodeJson['type']>([
  'num', 'sym', 'op', 'fn', 'group', 'frac', 'pow', 'root', 'sub', 'unit', 'fence', 'assign', 'expr', 'glyph',
]);

/** The flat glyph cells an expr may carry (json.ts ExprGlyph, as a lookup set). */
const EXPR_GLYPHS = new Set<string>(['+', '-', '*', 'mod', '(', ')', ',']);

/** Tags that are never legal as a DIRECT cell of an expr (2026-12-15 rework):
 *  op rows / groups / fence tokens / nested exprs / assign dissolve into the
 *  flat row; only leaves, glyphs and structure cells are cells. */
const EXPR_CELL_FORBIDDEN_TAGS = new Set<string>(['op', 'group', 'fence', 'expr', 'assign']);

/**
 * Parse a node. `inExpr` marks "inside an expr node (at any depth)": glyph
 * cells are legal only there, and sym names carry the flat identifier pattern
 * + the `_i<n>` reservation. Cell-tag restrictions (op/group/fence/expr/assign
 * as direct cells, null cells) are enforced by parseExprCells, which calls
 * this with inExpr = true.
 */
function parseNode(value: unknown, path: string, allowedUnits: ReadonlySet<string>, inExpr = false): MathNode | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    throw new ValidationError(`fromJSON: ${path} must be a single node — a flat token row is an invalid state`);
  }
  if (typeof value !== 'object') {
    throw new ValidationError(`fromJSON: ${path} must be a node object`);
  }
  const tag = (value as { type?: unknown }).type;
  if (typeof tag !== 'string' || !NODE_TAGS.has(tag as NodeJson['type'])) {
    throw new ValidationError(`fromJSON: ${path} has unknown type tag ${JSON.stringify(tag)}`);
  }
  const node = value as Record<string, unknown> & { type: NodeJson['type'] };
  switch (node.type) {
    case 'num':
      // dot: the in-progress trailing decimal point (T4/S-012, additive) —
      // boolean-validated; a dotted number evaluates as its value.
      return new NumberNode(requireNumber(node.value, `${path}.value`), optBoolean(node.dot, `${path}.dot`, false));
    case 'sym': {
      const name = optString(node.name, `${path}.name`);
      // Flat sym names (2026-12-15 ruling 6) inside an expr: the identifier
      // pattern plus the reserved `_i<n>` placeholder prefix. Outside exprs
      // the v1 sym gate is unchanged (any string; empty = incomplete state).
      if (inExpr && name !== '' && (!SYM_NAME_PATTERN.test(name) || PLACEHOLDER_NAME_PATTERN.test(name))) {
        throw new ValidationError(
          `fromJSON: ${path}.name ${JSON.stringify(name)} is not a legal expr symbol name (identifier pattern; _i<n> reserved)`,
        );
      }
      return new SymbolNode(name);
    }
    case 'glyph':
      // A flat glyph cell is legal only as a DIRECT cell of an expr — the
      // only path that builds one is parseExprCells; anywhere else (a structure
      // slot, the root, …) the tag rejects.
      throw new ValidationError(`fromJSON: ${path} a glyph cell is legal only inside expr cells`);
    case 'expr':
      // Exprs nest through structure slots (layers alternate: expr →
      // structure cell → expr in its slot); only a DIRECT expr cell is
      // rejected (parseExprCells' forbidden-tag check).
      return new ExprNode(parseExprCells(node.cells, `${path}.cells`, allowedUnits));
    case 'op': {
      const op = optString(node.op, `${path}.op`);
      const args = parseArgs(node.args, `${path}.args`, allowedUnits, inExpr);
      // The implicit marker (glyph-less juxtaposition) is a multiply-row-only
      // representation: rendering/storability only, never evaluation semantics.
      const implicit = optBoolean(node.implicit, `${path}.implicit`, false);
      if (implicit && op !== 'multiply') {
        throw new ValidationError(
          `fromJSON: ${path}.implicit is legal only on multiply rows (got '${op}')`,
        );
      }
      // Unary operators take exactly one arg — no user-typed state produces
      // any other arity, and the evaluation fold would throw.
      if (UNARY_OPS.has(op) && args.length !== 1) {
        throw new ValidationError(
          `fromJSON: ${path} unary operator '${op}' takes exactly one arg (got ${args.length})`,
        );
      }
      // A >2-arg pow chain has no unambiguous association: the fold is
      // left-associative but every mathjs user types right-associative
      // (`2^3^4` = 2^(3^4)) — a 21-orders-of-magnitude divergence. No editor
      // path produces this shape, so the boundary rejects it.
      if (op === 'pow' && args.length > 2) {
        throw new ValidationError(
          `fromJSON: ${path} pow chains longer than two args have no unambiguous association (got ${args.length})`,
        );
      }
      return new OperatorNode(op, args, implicit);
    }
    case 'fn': {
      const close = optBoolean(node.close, `${path}.close`, true);
      // A false close is only meaningful while the closing fence could be
      // absent; `true` normalizes away (balanced states stay byte-unchanged).
      return new FunctionNode(
        optString(node.name, `${path}.name`),
        parseArgs(node.args, `${path}.args`, allowedUnits, inExpr),
        close,
      );
    }
    case 'group': {
      if (node.parens !== 'always') {
        throw new ValidationError(`fromJSON: ${path}.parens must be 'always' in v1 (got ${JSON.stringify(node.parens)})`);
      }
      const close = optBoolean(node.close, `${path}.close`, true);
      return new GroupNode(parseNode(node.child, `${path}.child`, allowedUnits, inExpr), close);
    }
    case 'fence': {
      if (node.side !== 'close') {
        throw new ValidationError(`fromJSON: ${path}.side must be 'close' in v1 (got ${JSON.stringify(node.side)})`);
      }
      const open = parseFencePath(node.open, `${path}.open`);
      return new FenceNode(open);
    }
    case 'frac':
      return new FractionNode(
        parseNode(node.num, `${path}.num`, allowedUnits, inExpr),
        parseNode(node.den, `${path}.den`, allowedUnits, inExpr),
      );
    case 'pow':
      return new PowerNode(
        parseNode(node.base, `${path}.base`, allowedUnits, inExpr),
        parseNode(node.exp, `${path}.exp`, allowedUnits, inExpr),
      );
    case 'root': {
      const mroot = optBoolean(node.mroot, `${path}.mroot`, false);
      const index = parseNode(node.index, `${path}.index`, allowedUnits, inExpr);
      if (mroot && index !== null) {
        throw new ValidationError(
          `fromJSON: ${path}.mroot marks an EMPTY index slot — it cannot combine with a filled index (drop mroot)`,
        );
      }
      return new RootNode(parseNode(node.radicand, `${path}.radicand`, allowedUnits, inExpr), index, mroot);
    }
    case 'sub': {
      const base = optString(node.base, `${path}.base`);
      const sub = optString(node.sub, `${path}.sub`);
      requireSubLabel(base, `${path}.base`, SUB_BASE_PATTERN);
      requireSubLabel(sub, `${path}.sub`, SUB_LABEL_PATTERN);
      return new SubscriptNode(base, sub);
    }
    case 'unit': {
      const unit = optString(node.unit, `${path}.unit`);
      if (unit !== '' && !allowedUnits.has(unit)) {
        throw new ValidationError(`fromJSON: ${path}.unit is not a unit in the vocabulary (got ${JSON.stringify(unit)})`);
      }
      return new UnitNode(parseNode(node.value, `${path}.value`, allowedUnits, inExpr), unit);
    }
    case 'assign':
      // Shape only (added 2026-11-11, the `=` key): each slot is any single
      // node or null (missing = null, the empty-slot rule). Identifier
      // validity is NOT validated — assignment-ness lives in isEvaluable.
      return new AssignNode(
        parseNode(node.lhs, `${path}.lhs`, allowedUnits, inExpr),
        parseNode(node.rhs, `${path}.rhs`, allowedUnits, inExpr),
      );
  }
}

/**
 * Parse the cells of an expr node: an array of nodes — never null (the v1
 * pending-null row machinery does not exist here) and never an
 * op/group/fence/expr/assign (those are not flat cells). Glyph cells are
 * built here (the only legal position); every other cell parses with
 * inExpr = true, so sym names carry the flat pattern + reservation (nested
 * slots included, at any depth).
 */
function parseExprCells(value: unknown, path: string, allowedUnits: ReadonlySet<string>): MathNode[] {
  if (!Array.isArray(value)) {
    throw new ValidationError(`fromJSON: ${path} must be an array of cells`);
  }
  if (value.length > AST_LIMITS.maxNodes) {
    throw new ValidationLimitError(
      'maxNodes',
      AST_LIMITS.maxNodes,
      `fromJSON: a cells list of ${value.length} entries alone exceeds the node budget of ${AST_LIMITS.maxNodes}`,
    );
  }
  return value.map((cell, i) => {
    const cellPath = `${path}[${i}]`;
    if (cell === null || cell === undefined) {
      throw new ValidationError(`fromJSON: ${cellPath} must not be null — expr cells are never empty slots`);
    }
    if (typeof cell === 'object' && !Array.isArray(cell)) {
      const tag = (cell as { type?: unknown }).type;
      if (typeof tag === 'string') {
        if (tag === 'glyph') {
          const glyph = (cell as { glyph?: unknown }).glyph;
          if (typeof glyph !== 'string' || !EXPR_GLYPHS.has(glyph)) {
            throw new ValidationError(
              `fromJSON: ${cellPath}.glyph is not a flat glyph (got ${JSON.stringify(glyph)})`,
            );
          }
          return new GlyphNode(glyph as ExprGlyph);
        }
        if (EXPR_CELL_FORBIDDEN_TAGS.has(tag)) {
          throw new ValidationError(`fromJSON: ${cellPath} a '${tag}' node is not legal as an expr cell`);
        }
      }
    }
    return parseNode(cell, cellPath, allowedUnits, true) as MathNode;
  });
}

// ——— Movable-fence pairing (session 1, additive) ———
//
// A close-fence token's `open` field is a path from the root to the group/fn
// it pairs with. The boundary validates every pairing: the path must resolve
// and must land on an unbalanced container (a group/fn carrying consent via
// close === false). Dangling closes (no open field) stand as-is — storable and
// rendering, refused by the structural gate.

const isFenceRecord = (value: unknown): value is { type: 'fence'; side: 'close'; open?: unknown } =>
  typeof value === 'object' && value !== null && (value as Record<string, unknown>).type === 'fence';

/** Resolve a fence path against a raw envelope node (same step grammar as the
 * engine's caret paths; implemented locally — src/ast never imports src/engine). */
function fenceTarget(root: unknown, path: FencePath): Record<string, unknown> | null {
  let current: unknown = root;
  for (const step of path) {
    if (current === null || typeof current !== 'object') return null;
    const rec = current as Record<string, unknown>;
    if (typeof step === 'number') {
      if (rec.type !== 'op' && rec.type !== 'fn') return null;
      const args = rec.args;
      if (!Array.isArray(args) || step < 0 || step >= args.length) return null;
      current = args[step];
    } else {
      const slots: Record<string, boolean> = { child: true, num: true, den: true, base: true, exp: true, radicand: true, index: true, value: true, lhs: true, rhs: true };
      if (!slots[step]) return null;
      current = rec[step];
    }
  }
  return current === null || typeof current !== 'object' ? null : (current as Record<string, unknown>);
}

function validateFencePairs(root: unknown): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    if (isFenceRecord(value)) {
      const open = rec.open;
      if (open === undefined || open === null) continue; // dangling close
      if (!Array.isArray(open)) {
        throw new ValidationError(
          `fromJSON: fence.open must be an array of path steps (got ${JSON.stringify(open)})`,
        );
      }
      const target = fenceTarget(root, open as unknown as FencePath);
      const balanced = target === null || target.close !== false;
      if (balanced || (target?.type !== 'group' && target?.type !== 'fn')) {
        throw new ValidationError(
          `fromJSON: fence.open must address a group/fn missing its own closing fence (got ${JSON.stringify(open)})`,
        );
      }
      continue;
    }
    const tag = rec.type;
    if (typeof tag !== 'string') continue; // parseNode rejects with the exact shape error
    switch (tag) {
      case 'op':
      case 'fn':
        if (Array.isArray(rec.args)) stack.push(...rec.args);
        break;
      case 'expr':
        if (Array.isArray(rec.cells)) stack.push(...rec.cells);
        break;
      default:
        for (const key of ['child', 'num', 'den', 'base', 'exp', 'radicand', 'index', 'value', 'lhs', 'rhs']) {
          if (rec[key] !== undefined) stack.push(rec[key]);
        }
        break;
    }
  }
}

// The label-shape guards live in nodes.ts (SUB_BASE_PATTERN/SUB_LABEL_PATTERN,
// shared with the assign-LHS gate via assignLhsName). Empty parts stay legal
// here (incomplete tree).
function requireSubLabel(value: string, path: string, pattern: RegExp): void {
  if (value !== '' && !pattern.test(value)) {
    throw new ValidationError(`fromJSON: ${path} is not a legal subscript label part (got ${JSON.stringify(value)})`);
  }
}

function parseArgs(value: unknown, path: string, allowedUnits: ReadonlySet<string>, inExpr = false): (MathNode | null)[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`fromJSON: ${path} must be an array`);
  }
  return value.map((arg, i) => parseNode(arg, `${path}[${i}]`, allowedUnits, inExpr));
}

function requireNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`fromJSON: ${path} must be a finite number (got ${JSON.stringify(value)})`);
  }
  // -0 cannot survive a persistence cycle (JSON.stringify collapses it to
  // 0), so the boundary normalizes it to the only zero the JSON contract can
  // carry rather than rejecting a numerically valid value.
  return Object.is(value, -0) ? 0 : value;
}

function optString(value: unknown, path: string): string {
  if (value === undefined) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ValidationError(`fromJSON: ${path} must be a string (got ${JSON.stringify(value)})`);
  }
  return value;
}

/** Optional boolean with a default (omitted/type-wrong are distinct: the
 * latter rejects — the additive state fields are validated, not ignored). */
function optBoolean(value: unknown, path: string, defaultValue: boolean): boolean {
  if (value === undefined) {
    return defaultValue;
  }
  if (typeof value !== 'boolean') {
    throw new ValidationError(`fromJSON: ${path} must be a boolean (got ${JSON.stringify(value)})`);
  }
  return value;
}

/** A fence pairing path: an array of args-row indices (numbers) and slot
 * names (strings) from the root; the target validation is validateFencePairs'. */
function parseFencePath(value: unknown, path: string): FencePath | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`fromJSON: ${path} must be an array of path steps (got ${JSON.stringify(value)})`);
  }
  for (const step of value) {
    if (typeof step !== 'number' && typeof step !== 'string') {
      throw new ValidationError(`fromJSON: ${path} contains a non-step entry ${JSON.stringify(step)}`);
    }
  }
  return value as FencePath;
}
