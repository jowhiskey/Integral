// Envelope-level serialization: toJSON(root) wraps a node in { v: 2, root };
// fromJSON validates the structural invariants and rejects invalid trees.
// Missing/omitted empty slots are accepted on read; toJSON always emits null
// (except root index, which the spec omits when null).
//
// fromJSON is the validation boundary for untrusted JSON: every rejection is
// a typed ValidationError (ValidationLimitError for budget overruns), the
// walk is preceded by an iterative budget pre-pass so no envelope can crash
// the process with a stack overflow, and the emitted tree is guaranteed to
// stay inside budgets its own evaluation engine can handle.
//
// v2 is non-additive: the op/group/fence tags are gone — fromJSON accepts v2
// envelopes only, with flat content in expr cells. There is no v1 reader and
// no migration.

import { EXPR_GLYPHS, type Envelope, type ExprGlyph, type NodeJson } from './json.js';
import {
  AssignNode,
  ExprNode,
  NODE_TAGS,
  FractionNode,
  FunctionNode,
  GlyphNode,
  MathNode,
  NumberNode,
  PLACEHOLDER_NAME_PATTERN,
  PowerNode,
  RootNode,
  SUB_BASE_PATTERN,
  SUB_LABEL_PATTERN,
  SubscriptNode,
  SymbolNode,
  SYM_NAME_PATTERN,
  UnitNode,
} from './nodes.js';
import { defaultStaticVocabulary, isParserShadowed, isUnitSymbolShape, type StaticVocabulary } from './vocabulary.js';
import { AST_LIMITS, powBaseViolation, ValidationError, ValidationLimitError } from './validation.js';

export function toJSON(root: MathNode | null): Envelope {
  return { v: 2, root: root === null ? null : root.toJSON() };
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
  if (v !== 2) {
    throw new ValidationError(
      `fromJSON: unsupported envelope version ${JSON.stringify(v) ?? 'undefined'} (expected 2)`,
    );
  }
  if (root === null || root === undefined) {
    return null; // empty formula: empty-slot rule extended to the root
  }
  const allowedUnits = allowedUnitsFor(vocabulary);
  validateBudgets(root);
  // Pow-base rule: a pow base must be a single operand — a multi-unit expr
  // base must be fully paren-wrapped, and a valued unit is not a base. The
  // editing reducer applies the same predicate as a no-op backstop on
  // every op result, so a stored/reseeded tree can never carry the
  // unfenced shape.
  const baseViolation = powBaseViolation(root, 'root');
  if (baseViolation !== null) {
    throw new ValidationError(`fromJSON: ${baseViolation}`);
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
          assertListBudget(cells, 'cells');
          for (const cell of cells) push(cell);
        }
        break;
      }
      case 'fn': {
        const args = node.args;
        if (Array.isArray(args)) {
          assertListBudget(args, 'args');
          for (const arg of args) push(arg);
        }
        break;
      }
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
        push(node.index);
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

/** The node tags, derived from the closed alphabet nodes.ts declares. */
/** A single cells/args list longer than the whole budget is over budget no
 *  matter what it contains — reject before allocating frames or children. */
function assertListBudget(list: readonly unknown[], label: 'cells' | 'args'): void {
  if (list.length <= AST_LIMITS.maxNodes) return;
  const article = label === 'args' ? 'an' : 'a';
  throw new ValidationLimitError(
    'maxNodes',
    AST_LIMITS.maxNodes,
    `fromJSON: ${article} ${label} list of ${list.length} entries alone exceeds the node budget of ${AST_LIMITS.maxNodes}`,
  );
}

const TAG_SET = new Set<string>(NODE_TAGS);

/** The flat glyph cells an expr may carry, derived from the json.ts alphabet. */
const GLYPH_SET = new Set<string>(EXPR_GLYPHS);

/** Tags that are never legal as a DIRECT cell of an expr: nested exprs and
 *  assign dissolve into the flat row; only leaves, glyphs and structure cells
 *  are cells. */
const EXPR_CELL_FORBIDDEN_TAGS = new Set<string>(['expr', 'assign']);

/**
 * Parse a node. `inExpr` marks "inside an expr node (at any depth)": glyph
 * cells are legal only there, and sym names carry the flat identifier pattern
 * + the `_i<n>` reservation. Cell-tag restrictions (expr/assign as direct
 * cells, null cells) are enforced by parseExprCells, which calls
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
  if (typeof tag !== 'string' || !TAG_SET.has(tag)) {
    throw new ValidationError(`fromJSON: ${path} has unknown type tag ${JSON.stringify(tag)}`);
  }
  const node = value as Record<string, unknown> & { type: NodeJson['type'] };
  switch (node.type) {
    case 'num': {
      // dot: the in-progress trailing decimal point (additive) —
      // boolean-validated; a dotted number evaluates as its value.
      const value = requireNumber(node.value, `${path}.value`);
      return new NumberNode(value, optBoolean(node.dot, `${path}.dot`, false), optLit(node.lit, `${path}.lit`, value));
    }
    case 'sym': {
      const name = optString(node.name, `${path}.name`);
      // Every sym name carries the identifier pattern plus the reserved `_i<n>`
      // placeholder prefix — in a flat row and in a structure slot alike. The
      // empty name stays the legal incomplete state. (Owner ruling 2026-12-19:
      // the pattern used to bind inside exprs only; a digit-leading name is
      // untypeable, so no document can depend on the wider id.)
      if (name !== '' && (!SYM_NAME_PATTERN.test(name) || PLACEHOLDER_NAME_PATTERN.test(name))) {
        throw new ValidationError(
          `fromJSON: ${path}.name ${JSON.stringify(name)} is not a legal symbol name (identifier pattern; _i<n> reserved)`,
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
    case 'fn': {
      const close = optBoolean(node.close, `${path}.close`, true);
      const args = parseArgs(node.args, `${path}.args`, allowedUnits, inExpr);
      // A `close:false` call is an OPEN call: its movable fence is absent, and so
      // is every argument that fence could hold — the fence IS what makes an
      // argument (T5), and no engine path leaves content inside an unclosed
      // call. The combination is therefore no state at all, and the boundary
      // refuses it rather than carrying a shape nothing can repair.
      if (!close && args.length > 0) {
        throw new ValidationError(
          `fromJSON: ${path} a 'fn' with close:false must have an EMPTY args row — an unclosed call holds no arguments`,
        );
      }
      return new FunctionNode(optString(node.name, `${path}.name`), args, close);
    }
    case 'frac':
      return new FractionNode(
        parseSlot(node.num, `${path}.num`, allowedUnits, inExpr),
        parseSlot(node.den, `${path}.den`, allowedUnits, inExpr),
      );
    case 'pow':
      return new PowerNode(
        parseSlot(node.base, `${path}.base`, allowedUnits, inExpr),
        parseSlot(node.exp, `${path}.exp`, allowedUnits, inExpr),
      );
    case 'root': {
      const mroot = optBoolean(node.mroot, `${path}.mroot`, false);
      const index = parseSlot(node.index, `${path}.index`, allowedUnits, inExpr);
      if (mroot && index !== null) {
        throw new ValidationError(
          `fromJSON: ${path}.mroot marks an EMPTY index slot — it cannot combine with a filled index (drop mroot)`,
        );
      }
      return new RootNode(parseSlot(node.radicand, `${path}.radicand`, allowedUnits, inExpr), index, mroot);
    }
    case 'sub': {
      const base = optString(node.base, `${path}.base`);
      const sub = optString(node.sub, `${path}.sub`);
      requireSubLabel(base, `${path}.base`, SUB_BASE_PATTERN);
      requireSubLabel(sub, `${path}.sub`, SUB_LABEL_PATTERN);
      return new SubscriptNode(base, sub);
    }
    case 'unit': {
      // A unit label carries no value: the number it belongs to is the cell
      // beside it, and a power over it is a pow node. The retired `value`
      // field is REFUSED by name — there is no migration, and a stored pair
      // must read as a clean validation error, never as a silently reshaped
      // tree (the host surfaces it per block).
      if (node.value !== undefined) {
        throw new ValidationError(
          `fromJSON: ${path}.value is not part of a unit node — a unit carries no value (drop the field; a quantity's number is its own cell)`,
        );
      }
      const unit = optString(node.unit, `${path}.unit`);
      if (unit !== '' && !allowedUnits.has(unit)) {
        throw new ValidationError(`fromJSON: ${path}.unit is not a unit in the vocabulary (got ${JSON.stringify(unit)})`);
      }
      return new UnitNode(unit);
    }
    case 'assign':
      // Shape only (the `=` key): each slot is any single node or null
      // (missing = null, the empty-slot rule). Identifier validity is NOT
      // validated — assignment-ness lives in isEvaluable.
      return new AssignNode(
        parseSlot(node.lhs, `${path}.lhs`, allowedUnits, inExpr),
        parseSlot(node.rhs, `${path}.rhs`, allowedUnits, inExpr),
      );
  }
}

/**
 * Parse a SLOT's content — the single operand a structure slot, an assignment
 * slot or a call argument holds.
 *
 * An ATOMIC operand — a unit label, a cell with no interior place of its own —
 * is stored as the one-cell row the keys mint (`expr([unit])`, what a structure
 * key's grab and `exprWrap` write). Both spellings stay legal input, but they
 * were not the same DOCUMENT: measured, a slot holding an atomic label exposed
 * fewer stations bare than as a row (`x^mm` 3 against `x^[mm]` 5), because an
 * atomic cell owns nothing inside and the row's own two junctions were the only
 * stations around it. Storing the row makes the station set a property of the
 * formula instead of a property of who wrote the JSON.
 *
 * Every other operand is stored as written: a token spells its own edges, so the
 * row's junctions land on places the bare spelling has anyway (measured equal:
 * `x^2` 7 against `x^[2]` 7, a nested numerator 10 against 10, a call argument
 * 6 against 6), and wrapping the whole contract would churn every stored
 * document for no behaviour.
 */
function parseSlot(value: unknown, path: string, allowedUnits: ReadonlySet<string>, inExpr = false): MathNode | null {
  const node = parseNode(value, path, allowedUnits, inExpr);
  return node === null || node.type !== 'unit' ? node : new ExprNode([node]);
}

/**
 * Parse the cells of an expr node: an array of nodes — never null and never
 * an expr/assign (those are not flat cells). Glyph cells are
 * built here (the only legal position); every other cell parses with
 * inExpr = true, so sym names carry the flat pattern + reservation (nested
 * slots included, at any depth).
 */
function parseExprCells(value: unknown, path: string, allowedUnits: ReadonlySet<string>): MathNode[] {
  if (!Array.isArray(value)) {
    throw new ValidationError(`fromJSON: ${path} must be an array of cells`);
  }
  assertListBudget(value, 'cells');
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
          if (typeof glyph !== 'string' || !GLYPH_SET.has(glyph)) {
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
  return value.map((arg, i) => parseSlot(arg, `${path}[${i}]`, allowedUnits, inExpr));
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

/** A plain decimal literal, the only text a `num` can carry as `lit`: digits
 *  with an optional fraction, no sign, no exponent, no bare trailing dot —
 *  the dot flag carries that. */
const NUM_LIT_PATTERN = /^\d+(?:\.\d+)?$/;

/** Optional `lit` (additive): the literal text a number was typed with when
 * it is not its value's canonical text. Validated to READ as the node's value
 * (so the two carriers of the number can never disagree), and the canonical
 * text normalizes away (canonical numbers stay byte-unchanged on disk). */
function optLit(value: unknown, path: string, num: number): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ValidationError(`fromJSON: ${path} must be a string (got ${JSON.stringify(value)})`);
  }
  if (!NUM_LIT_PATTERN.test(value)) {
    throw new ValidationError(`fromJSON: ${path} ${JSON.stringify(value)} is not a plain decimal literal`);
  }
  if (Number(value) !== num) {
    throw new ValidationError(
      `fromJSON: ${path} ${JSON.stringify(value)} does not read as the node's value ${JSON.stringify(num)}`,
    );
  }
  return value === String(num) ? null : value;
}


