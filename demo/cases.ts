// Visual-test case catalog (DOM-layer arc session 5) — DEV-ONLY seed data for the
// demo case browser. Not part of the published package (package.json exports/files
// pin that). The same catalog can later feed regression tests.
//
// Every case is a defined starting state: a seed envelope (legal through fromJSON,
// including incomplete trees) plus a seed caret that resolves in it (checked by
// tests/demo-case-catalog.test.ts). Instruction cases (keys) seed the EMPTY formula
// and carry the typed key sequence — the instruction is the seed.
//
// NO expected-behavior annotations anywhere in this file (session close-out: the
// live check falsified the interaction model the earlier annotations encoded).
// Each case carries only: ID, category, label (the seed formula in words), seed
// envelope, seed caret, and a one-line `stress` note saying what the case stresses
// and what action to perform — never what the editor is expected to do. Expected
// behavior comes from a separate owner-authored spec, not from this repo.
//
// ID scheme: <CATEGORY>-<NN>, zero-padded, stable — struck IDs are retired, never
// reused. The globally FIRST case (E-01) is the empty starting point.

import type { Envelope, ExprGlyph, NodeJson } from '../src/ast/index.js';
import type { Caret, Path, SlotName } from '../src/engine/index.js';

export interface CatalogCategory {
  readonly key: string;
  readonly title: string;
}

export interface CatalogCase {
  /** Stable ID: `<category>-<NN>`. */
  readonly id: string;
  /** Category key (must be declared in CATEGORIES). */
  readonly category: string;
  /** Display label: the seed formula / scenario in words (no outcomes). */
  readonly label: string;
  /** One line: what this case stresses + the action to perform (no outcomes). */
  readonly stress: string;
  /**
   * Contract rule-ID REFERENCES (rework session 1): the ruled entries this case
   * exercises — T/N/C/D/U/K family IDs, S-scenario IDs, and OA-* for the
   * owner amendments (digit-glue, juxtaposition, projection, fence). References
   * only, NEVER behavior predictions — expected behavior lives in the contract
   * (docs/context/interaction.md), not here.
   */
  readonly rules: readonly string[];
  /** Seed AST (envelope v2). */
  readonly envelope: Envelope;
  /** Seed caret — must resolve in the seed envelope. */
  readonly caret: Caret;
  /** Typed-from-empty instruction (instruction cases only; the seed is empty). */
  readonly keys?: string;
}

// ——— compact node builders (dev-only) ———
// v2 (2026-12-15 expr-node rework): a flat row is ONE expr node whose cells
// interleave operands with glyph cells; nested rows splice flat into the
// parent (precedence comes from mathjs at projection); juxtaposition is plain
// cell adjacency; a paren pair is `(`/`)` glyph cells around the spliced
// content; a dangling close is a bare `)` glyph cell. Structure slots
// (frac/pow/root/unit/fn args/assign) hold whole exprs — only a DIRECT expr
// cell may not be an expr/assign.

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
/** The cells a row argument contributes: an expr splices flat, anything else
 *  is one cell, null contributes nothing (expr cells are never null — a
 *  dangling operator is just the trailing glyph cell). */
const cellsOf = (node: NodeJson | null): NodeJson[] =>
  node === null ? [] : node.type === 'expr' ? node.cells : [node];
const OP_GLYPH: Readonly<Record<string, ExprGlyph>> = { add: '+', subtract: '-', multiply: '*' };
/** An operator row: the args interleaved with the separator glyph cells. */
const op = (name: string, ...args: (NodeJson | null)[]): NodeJson => {
  if (name === 'unaryMinus') return expr(glyph('-'), ...args.flatMap(cellsOf));
  const cells: NodeJson[] = [];
  args.forEach((arg, i) => {
    if (i > 0) cells.push(glyph(OP_GLYPH[name] ?? '+'));
    cells.push(...cellsOf(arg));
  });
  return expr(...cells);
};
const fn = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
/** A paren pair: `(`/`)` glyph cells around the child's spliced cells
 *  (close=false: the dangling open paren). */
const group = (child: NodeJson | null, close = true): NodeJson =>
  close ? expr(glyph('('), ...cellsOf(child), glyph(')')) : expr(glyph('('), ...cellsOf(child));
/** Juxtaposition: plain cell adjacency (no × glyph). */
const jmp = (...args: (NodeJson | null)[]): NodeJson => expr(...args.flatMap(cellsOf));
/** A dangling close paren: a bare `)` glyph cell (the v1 movable-fence token
 *  and its open-path pairing are gone at the v2 cutover). */
const fence = (_open?: (number | string)[]): NodeJson => glyph(')');
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
const root = (radicand: NodeJson | null, index?: NodeJson | null): NodeJson =>
  index == null ? { type: 'root', radicand } : { type: 'root', radicand, index };
const sub = (base: string, s: string): NodeJson => ({ type: 'sub', base, sub: s });
const unit = (value: NodeJson | null, u: string): NodeJson => ({ type: 'unit', value, unit: u });
/** Assignment (the `=` key, 2026-11-11): lhs/rhs slots, each any single node or null. */
const asg = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson => ({ type: 'assign', lhs, rhs });

const EMPTY_ENV: Envelope = { v: 2, root: null };
const env = (rootNode: NodeJson | null): Envelope => ({ v: 2, root: rootNode });

// ——— caret builders ———

const EMPTY: Caret = { kind: 'empty' };
const nd = (path: Path): Caret => ({ kind: 'node', path });
const rw = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
const sl = (path: Path, slot: SlotName): Caret => ({ kind: 'slot', path, slot });
const tk = (path: Path, index: number): Caret => ({ kind: 'token', path, index });

// ——— categories (display order; E first so the globally first case is E-01) ———

export const CATEGORIES: readonly CatalogCategory[] = [
  { key: 'E', title: 'Entry states (empty + freshly typed)' },
  { key: 'N', title: 'Node types alone (all 10) + stressed variants' },
  { key: 'X', title: 'Nesting combinations' },
  { key: 'C', title: 'Caret-reachability classes' },
  { key: 'T', title: 'Typing from empty (instruction cases)' },
  { key: 'I', title: 'Insertion at position classes' },
  { key: 'S', title: 'Operator swap at mid-row positions' },
  { key: 'B', title: 'Backspace & Delete (the D1-D9 ruled family + Ctrl variants)' },
  { key: 'M', title: 'Navigation (horizontal + vertical with memory)' },
  { key: 'K', title: 'Click placement' },
  { key: 'U', title: 'Undo/redo walk-backs' },
  { key: 'R', title: 'Real-world formulas (typed + prebuilt to edit)' },
  { key: 'P', title: 'Known-suspect probes' },
  { key: 'V', title: 'Contract rendering states (v2: glyph cells, juxtaposition seams, dangling parens)' },
  { key: 'A', title: 'Assignment — the `=` key (rules A1–A7, 2026-11-11)' },
  { key: 'G', title: 'Suggestion band + box (T9 keyboard path, 2026-12-12)' },
];

// ——— the catalog ———

export const CASES: readonly CatalogCase[] = [
  // ——— E: entry states ———
  {
    id: 'E-01',
    rules: ['T1', 'T4', 'D4', 'C5'],
    category: 'E',
    label: 'empty formula',
    stress: 'The empty starting point — type `5+3`, arrows, Backspace, click the background.',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'E-02',
    rules: ['T4', 'D1', 'N1'],
    category: 'E',
    label: '5 (freshly typed single digit)',
    stress: 'Single number leaf at root — type `7`, Backspace, Left/Right.',
    envelope: env(num(5)),
    caret: tk([], 1), // 4a reseed (OA-token-end): the in-token end
  },
  {
    id: 'E-03',
    rules: ['OA-empty-caret', 'OA-caret-focus', 'D4', 'C5'],
    category: 'E',
    label: 'empty formula, focused vs blurred (log rec-mwes87dv-3)',
    stress: 'Focused: a full-height caret line paints at the math element’s left edge; blur the editor (click outside / Tab) — the caret disappears; focus again — it returns. Type `x` — the caret rides the token end.',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },

  // ——— N: node types alone + stressed variants ———
  {
    id: 'N-01',
    rules: ['T4', 'D1', 'D3', 'N1'],
    category: 'N',
    label: '42 (number alone)',
    stress: 'Number leaf with an in-token caret at offset 1 — Left/Right inside the token, type `+` at the offset, Ctrl+Backspace.',
    envelope: env(num(42)),
    caret: tk([], 1),
  },
  {
    id: 'N-02',
    rules: ['T3', 'D1', 'C1', 'OA-digit-glue'],
    category: 'N',
    label: 'x (symbol alone)',
    stress: 'Symbol leaf at root — type `a`, click the glyph, Backspace.',
    envelope: env(sym('x')),
    caret: tk([], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'N-03',
    rules: ['T1', 'N2', 'C1'],
    category: 'N',
    label: 'a + b (binary op row)',
    stress: 'Op row, caret on the interior seam (the `+` glyph position) — type `*`, arrows across, click the `+` separator mo.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 2),
  },
  {
    id: 'N-04',
    rules: ['T1', 'D2', 'S-001'],
    category: 'N',
    label: 'a + b + c (n-ary chain)',
    stress: 'Flat n-ary row, caret on the last interior seam — type `+`, Backspace at the seam.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 4),
  },
  {
    id: 'N-05',
    rules: ['OA-projection', 'S-004'],
    category: 'N',
    label: '−x (unary op row)',
    stress: 'Unary op row, caret after the operand — type `+`, Backspace twice.',
    envelope: env(op('unaryMinus', sym('x'))),
    caret: rw([], 2),
  },
  {
    id: 'N-06',
    rules: ['T5', 'N7', 'C4', 'D7'],
    category: 'N',
    label: 'sin(x, 0.5) (two-arg function)',
    stress: 'Function row with a comma separator, caret on the seam — click the comma mo, type `+` at the seam, Left/Right through the cells.',
    envelope: env(fn('sin', sym('x'), num(0.5))),
    caret: rw([], 1),
  },
  {
    id: 'N-07',
    rules: ['T6', 'C4', 'D8'],
    category: 'N',
    label: '(a + b) (paren row alone)',
    stress: 'Paren row, caret at the row end — type `)`, Left/Right, click the right edge zone.',
    envelope: env(group(op('add', sym('a'), sym('b')))),
    caret: rw([], 5), // v2: the paren row's end seam (the whole-structure after-station)
  },
  {
    id: 'N-08',
    rules: ['T7', 'N4', 'N5', 'C3'],
    category: 'N',
    label: 'a/b (fraction alone)',
    stress: 'Fraction, caret in the numerator — Down, Up, Left/Right, click the mfrac halves.',
    envelope: env(frac(sym('a'), sym('b'))),
    caret: tk(['num'], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'N-09',
    rules: ['T7', 'S-018', 'N5', 'D6'],
    category: 'N',
    label: 'x² (power alone)',
    stress: 'Power, caret in the base — Right, Left, Up, Down.',
    envelope: env(pow(sym('x'), num(2))),
    caret: tk(['base'], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'N-10',
    rules: ['T7', 'N8', 'D6'],
    category: 'N',
    label: '√x (square root alone)',
    stress: 'Square root (no index in the tree), caret in the radicand — Up, Right, Backspace.',
    envelope: env(root(sym('x'))),
    caret: tk(['radicand'], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'N-11',
    rules: ['T9', 'N6', 'D6', 'S-101'],
    category: 'N',
    label: '³√x (indexed root)',
    stress: 'Root with an index, caret in the index — Down, Up, Left/Right, click the index.',
    envelope: env(root(sym('x'), num(3))),
    caret: tk(['index'], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'N-12',
    rules: ['T9'],
    category: 'N',
    label: 'x_max (subscript alone)',
    stress: 'Subscript leaf at root — arrows, Backspace, click the msub.',
    envelope: env(sub('x', 'max')),
    caret: { kind: 'token', path: [], index: 3, label: 'sub' }, // 4a reseed: the script label's end
  },
  {
    id: 'N-13',
    rules: ['S-051', 'S-104', 'C1', 'D1'],
    category: 'N',
    label: '50 mm (unit alone)',
    stress: 'Unit, caret in the value — click the upright mm symbol, Right, Backspace on the value.',
    envelope: env(unit(num(50), 'mm')),
    caret: tk(['value'], 2), // 4a reseed (OA-token-end)
  },
  {
    id: 'N-14',
    rules: ['S-051', 'N6', 'C1'],
    category: 'N',
    label: '(a/b) m (unit on a complex operand)',
    stress: 'Unit wrapping a fraction, caret in the value’s numerator — Down, click the upright unit symbol.',
    envelope: env(unit(frac(sym('a'), sym('b')), 'm')),
    caret: tk(['value', 'num'], 1), // 4a reseed
  },
  {
    id: 'N-15',
    rules: ['T7', 'OA-projection', 'D2'],
    category: 'N',
    label: 'a + (dangling trailing + glyph cell)',
    stress: 'Row ending in a dangling + glyph, caret after it — type `b`, Backspace, Ctrl+Backspace.',
    envelope: env(op('add', sym('a'), null)),
    caret: rw([], 2),
  },

  // ——— X: nesting combinations ———
  {
    id: 'X-01',
    rules: ['T7', 'N4', 'N6'],
    category: 'X',
    label: '(a/b)/c (fraction inside fraction)',
    stress: 'Two stacked fraction levels, caret on the inner fraction — Down ×2, Up ×2, click the inner mfrac edge zone.',
    envelope: env(frac(frac(sym('a'), sym('b')), sym('c'))),
    caret: tk(['num', 'num'], 1), // 4a reseed: the inner fraction's num content end
  },
  {
    id: 'X-02',
    rules: ['T6', 'T7', 'N2'],
    category: 'X',
    label: '((a+b) + x)/y (paren span in a row inside a fraction)',
    stress: 'Paren span as a row operand inside a numerator, caret on the seam — type `*` at the seam, Left, Down.',
    envelope: env(frac(op('add', group(op('add', sym('a'), sym('b'))), sym('x')), sym('y'))),
    caret: rw(['num'], 6),
  },
  {
    id: 'X-03',
    rules: ['T5', 'N4', 'T7'],
    category: 'X',
    label: 'sin(x)² (function inside a power)',
    stress: 'Function row as a power base, caret on the base — Right, Up, Left into the fn args.',
    envelope: env(pow(fn('sin', sym('x')), num(2))),
    caret: tk(['base', 0], 1), // 4a reseed: the fn argument's content end
  },
  {
    id: 'X-04',
    rules: ['T7', 'S-018', 'N6'],
    category: 'X',
    label: 'x^(2^3) (power inside power)',
    stress: 'Nested power in the exponent, caret on the inner power — Down, click the exp msup.',
    envelope: env(pow(sym('x'), pow(num(2), num(3)))),
    caret: tk(['exp', 'exp'], 1), // 4a reseed: the inner power's exponent content end
  },

  // ——— C: caret-reachability classes ———
  {
    id: 'C-01',
    rules: ['T1', 'S-003', 'N2', 'C1'],
    category: 'C',
    label: 'a + b, row start seam (index 0)',
    stress: 'Row start seam — Left, Backspace, Right.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 0),
  },
  {
    id: 'C-02',
    rules: ['T1', 'N2', 'S-006'],
    category: 'C',
    label: 'a + b + c, interior seam (index 1)',
    stress: 'Interior seam over the first `+` glyph — arrows, type `−` at the seam.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 2),
  },
  {
    id: 'C-03',
    rules: ['T1', 'S-005', 'T7'],
    category: 'C',
    label: 'a + b, row end seam (index 2)',
    stress: 'Filled end seam after the last operand — Right, type `^`, type `+`.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 3),
  },
  {
    id: 'C-04',
    rules: ['T4', 'N1', 'D1'],
    category: 'C',
    label: '123 + b, in-token caret at offset 2',
    stress: 'In-token caret mid-number — Left, type `+` (structure token at an interior offset), type `7`.',
    envelope: env(op('add', num(123), sym('b'))),
    caret: tk([0], 2),
  },
  {
    id: 'C-05',
    rules: ['T7', 'S-026', 'C2', 'N8', 'S-027'],
    category: 'C',
    label: 'a/□, slot placeholder caret in the denominator',
    stress: 'Empty slot (□) caret — type `5`, Backspace, click the □.',
    envelope: env(frac(sym('a'), null)),
    caret: sl([], 'den'),
  },
  {
    id: 'C-06',
    rules: ['T7', 'OA-projection'],
    category: 'C',
    label: 'a + (dangling +), caret at the row end after it',
    stress: 'Row-end caret after the dangling + — type `+`, Left/Right.',
    envelope: env(op('add', sym('a'), null)),
    caret: rw([], 2), // v2: after the dangling + glyph — the row's natural continue
  },

  // ——— T: typing from empty (instruction cases; seed = empty formula) ———
  {
    id: 'T-01',
    rules: ['T1', 'T4', 'S-002'],
    category: 'T',
    label: 'type `5+3*2` from empty',
    stress: 'Typed-from-empty sequence: digit, `+`, digit, `*` (higher-precedence operator last), digit.',
    keys: '5+3*2',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-02',
    rules: ['T3', 'T7', 'S-018'],
    category: 'T',
    label: 'type `a/b^c` from empty',
    stress: 'Typed-from-empty sequence: `/` then `^` (structure tokens in a row).',
    keys: 'a/b^c',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-03',
    rules: ['T6', 'T1', 'S-002'],
    category: 'T',
    label: 'type `(a+b)*c` from empty',
    stress: 'Typed-from-empty sequence: group open, row inside, group close, `*`, operand.',
    keys: '(a+b)*c',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-04',
    rules: ['T1', 'S-004', 'T3', 'OA-projection'],
    category: 'T',
    label: 'type `-x+2` from empty',
    stress: 'Typed-from-empty sequence: `-` as the very first token, then letter, `+`, digit.',
    keys: '-x+2',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-05',
    rules: ['T7', 'S-018'],
    category: 'T',
    label: 'type `x^2^3` from empty',
    stress: 'Typed-from-empty sequence: `^` typed twice in a row.',
    keys: 'x^2^3',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-06',
    rules: ['T1', 'S-002', 'T4'],
    category: 'T',
    label: 'type `2*3+4` from empty',
    stress: 'Typed-from-empty sequence: `*` first, then `+` (lower-precedence operator last).',
    keys: '2*3+4',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },

  {
    id: 'T-07',
    rules: ['T4', 'S-011', 'S-012'],
    category: 'T',
    label: 'type `5.5` from empty',
    stress: 'Typed-from-empty sequence: digit, decimal point, digit (the trailing-dot state passes through `5.`).',
    keys: '5.5',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-08',
    rules: ['T3', 'OA-digit-glue', 'OA-juxtaposition'],
    category: 'T',
    label: 'type `5x3` from empty',
    stress: 'Typed-from-empty sequence: digit, letter (juxtaposition), digit after the symbol (digit-glue vs juxtaposition).',
    keys: '5x3',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-09',
    rules: ['T5', 'S-014', 'T1'],
    category: 'T',
    label: 'type `sin(a+b` from empty',
    stress: 'Typed-from-empty sequence: the paren-conversion builds the head and fence; the row then types inside the argument.',
    keys: 'sin(a+b',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-10',
    rules: ['T7', 'S-019'],
    category: 'T',
    label: 'type `a/b` from empty',
    stress: 'Typed-from-empty sequence: the structure key creates the fraction over the typed `a`, the `b` lands in the denominator slot.',
    keys: 'a/b',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-11',
    rules: ['T7', 'S-018'],
    category: 'T',
    label: 'type `a^2` from empty',
    stress: 'Typed-from-empty sequence: the power key creates pow(a, □) with the caret in the exponent, the digit lands inside it.',
    keys: 'a^2',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-12',
    rules: ['T7', 'S-025'],
    category: 'T',
    label: 'type `a+/` from empty',
    stress: 'The dangling-operator derived reading: the structure key fires with no preceding node while the + operand pends.',
    keys: 'a+/',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-13',
    rules: ['S-051', 'S-104', 'T4'],
    category: 'T',
    label: 'type `50mm` + Space from empty',
    stress: 'The typed unit run: digits, then the known-unit letter run `mm`, then Space as the LEAVE key — the S-051 conversion fires on leaving the run (vocabulary-dependent, longest match `mm`).',
    keys: '50mm ',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-14',
    rules: ['S-051', 'T3'],
    category: 'T',
    label: 'type `50mmx` + Space from empty',
    stress: 'The unknown-run variant: the letter run does not match the session vocabulary — the leave key decides whether it stays an ordinary symbol run.',
    keys: '50mmx ',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-15',
    rules: ['S-051', 'T1'],
    category: 'T',
    label: 'type `2*3mm` + Space from empty',
    stress: 'A unit run inside an explicit row: the run rides a glyph-less juxtaposed pair within the `*` row; the leave key fires the S-051 conversion (the mixed-row rule never flattens the pair into the row).',
    keys: '2*3mm ',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'T-16',
    rules: ['T9', 'OA-sub-label'],
    category: 'T',
    label: 'type `x_5` from empty — the `_` key (Shift+Slash) triggers the subscript (log rec-mwesdgob-6)',
    stress: 'Type x, then `_` (shift+Slash), then 5 — the subscript converts over x and the digit lands in the script label; Backspace twice peels the script to □ and then unwraps the sub; one undo per step.',
    keys: 'x_5',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },

  // ——— I: insertion at position classes ———
  {
    id: 'I-01',
    rules: ['T7', 'C2'],
    category: 'I',
    label: '□/b, caret in the empty numerator slot',
    stress: 'Empty fixed slot — type `5`.',
    envelope: env(frac(null, sym('b'))),
    caret: sl([], 'num'),
  },
  {
    id: 'I-02',
    rules: ['T1', 'T3', 'OA-projection'],
    category: 'I',
    label: 'a + (dangling + — renders `a+`), caret at the row end',
    stress: 'Row end after the dangling + — type `b`.',
    envelope: env(op('add', sym('a'), null)),
    caret: rw([], 2),
  },
  {
    id: 'I-03',
    rules: ['T4', 'T1'],
    category: 'I',
    label: 'x + 5, end seam after the trailing number',
    stress: 'Filled end seam after a number operand — type `6`.',
    envelope: env(op('add', sym('x'), num(5))),
    caret: rw([], 3),
  },
  {
    id: 'I-04',
    rules: ['T1', 'OA-projection'],
    category: 'I',
    label: 'a + (dangling +), caret at the row end (operators)',
    stress: 'Row end after the dangling + — type `*`, then `-`.',
    envelope: env(op('add', sym('a'), null)),
    caret: rw([], 2),
  },
  {
    id: 'I-05',
    rules: ['T6', 'S-097', 'T5'],
    category: 'I',
    label: 'a + b, caret on b (last operand)',
    stress: 'Held last operand — type `(`, then `)`.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: tk([2], 1), // v2: cell 2 (OA-token-end)
  },
  {
    id: 'I-06',
    rules: ['T7', 'S-019'],
    category: 'I',
    label: 'a/b, caret on the numerator',
    stress: 'Left side of a fraction (numerator slot) — type `/`.',
    envelope: env(frac(sym('a'), sym('b'))),
    caret: tk(['num'], 1), // 4a reseed (OA-token-end)
  },

  {
    id: 'I-07',
    rules: ['T1', 'S-003', 'OA-projection'],
    category: 'I',
    label: 'a+b, caret at the row-start seam',
    stress: 'Leading operator — type `+` at the seam before `a` (leading glyph, math-style projection reading).',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 0),
  },
  {
    id: 'I-08',
    rules: ['T1', 'S-001', 'OA-projection'],
    category: 'I',
    label: 'a+b+c, caret between the second `+` and `c`',
    stress: 'Operators insert alongside — type `+` (the `a+b++c` doubled-operator state and its projection reading).',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 4),
  },
  {
    id: 'I-09',
    rules: ['T1', 'S-006'],
    category: 'I',
    label: 'a×b, caret at the × glyph seam',
    stress: 'A glyph before an existing operator — type `-` at the seam (the typed glyph inserts before the ×).',
    envelope: env(op('multiply', sym('a'), sym('b'))),
    caret: rw([], 2),
  },
  {
    id: 'I-10',
    rules: ['T3', 'OA-digit-glue', 'N2'],
    category: 'I',
    label: 'x+y, caret at the end seam',
    stress: 'A digit at the shared gap after a symbol — digit-glue joins the left name (`y3`).',
    envelope: env(op('add', sym('x'), sym('y'))),
    caret: rw([], 3),
  },
  {
    id: 'I-11',
    rules: ['T3', 'S-032', 'OA-juxtaposition'],
    category: 'I',
    label: 'x+50, caret at the end seam',
    stress: 'A letter after a number — type `z` (the glyph-less 50·z juxtaposition pair).',
    envelope: env(op('add', sym('x'), num(50))),
    caret: rw([], 3),
  },
  {
    id: 'I-12',
    rules: ['T4', 'S-011', 'S-012'],
    category: 'I',
    label: 'a+5, caret at the end seam',
    stress: 'A decimal point after a number — type `.` (the `5.` trailing-dot state).',
    envelope: env(op('add', sym('a'), num(5))),
    caret: rw([], 3),
  },
  {
    id: 'I-13',
    rules: ['T3', 'S-021', 'S-022', 'S-098'],
    category: 'I',
    label: 'the number 12, caret between the digits',
    stress: 'Space inside a token — press Space (the split into adjacent numbers; the silent S-098 refusal + the wide red seam marker).',
    envelope: env(num(12)),
    caret: tk([], 1),
  },
  {
    id: 'I-14',
    rules: ['T3', 'S-021', 'S-022'],
    category: 'I',
    label: 'the symbol ab, caret after it',
    stress: 'Space at a token edge, then type `c` (the boundary separates same-type input; no visible mark).',
    envelope: env(sym('ab')),
    caret: tk([], 2), // 4a reseed: the symbol's in-token end
  },
  {
    id: 'I-15',
    rules: ['T7', 'S-019', 'S-083'],
    category: 'I',
    label: 'a+b, seam after b',
    stress: 'Structure key at a row seam — press `/`, then undo (Ctrl+Z): only the b is grabbed, and one undo returns it to the row with the caret restored.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 3),
  },
  {
    id: 'I-16',
    rules: ['T7', 'S-019'],
    category: 'I',
    label: 'the group (a+b), caret on it',
    stress: 'A caret directly after a complete group — press `/`: the grab reads the whole group as one node.',
    envelope: env(group(op('add', sym('a'), sym('b')))),
    caret: rw([], 5), // v2: the paren row's end seam (the after-station)
  },
  {
    id: 'I-17',
    rules: ['T7'],
    category: 'I',
    label: 'the number 123, caret after the first digit',
    stress: 'The mid-token caret position — press `/`, then press `^` on a sibling state (the token-split reading; the caret lands in the right slot). Dead-key layouts: `^` shows nothing at first — the split materializes at the NEXT keystroke (SPACE yields the split; S-034/S-035).',
    envelope: env(num(123)),
    caret: tk([], 1),
  },
  {
    id: 'I-18',
    rules: ['S-051', 'S-104'],
    category: 'I',
    label: 'the as-typed letter run `50·mm` before any leave',
    stress: 'The S-051 pre-conversion state (exactly what 2b-2 typing produces): leave the run — a non-letter key (e.g. `+`), an arrow, or a click elsewhere — then compare against T-13; letters left alone keep extending the run.',
    envelope: env(jmp(num(50), sym('mm'))),
    // 4b-1 reseed (OA-visual-trumps, twin elimination): the end seam
    // painted where the run's own end paints.
    caret: tk([1], 2),
  },
  {
    id: 'I-19',
    rules: ['S-104', 'N1', 'S-051'],
    category: 'I',
    label: 'the attached unit `50 mm`, caret in the label',
    stress: 'The granular attached unit (S-104): Left/Right walk the label letter-wise and exit at both ends; type a letter inside/after the label; type a DIGIT inside it — the label re-validated at the edit.',
    envelope: env(unit(num(50), 'mm')),
    caret: tk([], 2),
  },
  {
    id: 'I-20',
    rules: ['T9', 'T7', 'OA-root-grab'],
    category: 'I',
    label: 'root insertion at a mid-token caret (T9 vocabulary)',
    stress: 'The T9 forward grab: with the caret inside `123`, click the √ button (then re-seed and try the ⁿ√ button) — the vocabulary op wraps the content right of the caret into the radicand; type into the radicand after the insert.',
    envelope: env(num(123)),
    caret: tk([], 1),
  },
  {
    id: 'I-21',
    rules: ['T9', 'OA-sub-label'],
    category: 'I',
    label: 'subscript insertion at a symbol (T9 vocabulary)',
    stress: 'Click the x₍₎ button: the symbol converts into the base; then type a script label on the keyboard, Left/Right across the base and script labels, type a digit in each (the label caret); Backspace on the node is deletion-batch territory (session 3).',
    envelope: env(sym('x')),
    caret: tk([], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'I-22',
    rules: ['OA-unit-single-seam', 'OA-unit-seam-paint', 'S-104', 'S-051', 'N1'],
    category: 'I',
    label: 'the attached unit `50 mm`, caret at the label end',
    stress: 'Left/Right walk (one stop at 50|mm — no double step, painted MID-WAY between value and label); type a digit at 50|mm and at 50 mm| (continues the value); type a letter at 50|mm (the label channel); type a digit inside the label; Backspace and Delete at 50|mm.',
    envelope: env(unit(num(50), 'mm')),
    caret: tk([], 2),
  },

  // ——— S: operator token at mid-row positions ———
  {
    id: 'S-01',
    rules: ['T2', 'T1', 'S-006'],
    category: 'S',
    label: 'a + b×c, seam on the +',
    stress: 'Mid-row seam in a mixed-precedence row — type `*` at the seam.',
    envelope: env(op('add', sym('a'), op('multiply', sym('b'), sym('c')))),
    caret: rw([], 2),
  },
  {
    id: 'S-02',
    rules: ['T2', 'T1'],
    category: 'S',
    label: 'a×(b + c), seam on the ×',
    stress: 'Mid-row seam with a nested row as the right operand — type `+` at the seam.',
    // v2 operand rule: a multi-cell row operand must be paren-wrapped —
    // the paren glyph span is the required fence.
    envelope: env(op('multiply', sym('a'), group(op('add', sym('b'), sym('c'))))),
    caret: rw([], 2),
  },
  {
    id: 'S-03',
    rules: ['T2', 'T1', 'S-001'],
    category: 'S',
    label: 'a + b + c, seam on the first + (same operator retyped)',
    stress: 'Mid-row seam — type `+` at the seam (the same operator), then Ctrl+Z.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 2),
  },
  {
    id: 'S-04',
    rules: ['T2', 'T1', 'S-005'],
    category: 'S',
    label: 'a + b + c, seam on the second +',
    stress: 'Second seam of a 3-operand row — type `*` at seam 2.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 4),
  },
  {
    id: 'S-05',
    rules: ['T2', 'T1'],
    category: 'S',
    label: 'a + b + c, caret on b (mid-row operand)',
    stress: 'Node caret on a mid-row operand — type `-` while standing on b.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: tk([2], 1), // v2: cell 2
  },
  {
    id: 'S-06',
    rules: ['T2', 'T7', 'T1'],
    category: 'S',
    label: 'a + b, seam on the + (structure token)',
    stress: 'Mid-row seam — type `/` at the seam.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 2),
  },
  {
    id: 'S-07',
    rules: ['T2', 'T7', 'S-018'],
    category: 'S',
    label: 'a×b, caret on a (first operand, structure token)',
    stress: 'Node caret on the first operand — type `^` while standing on a.',
    envelope: env(op('multiply', sym('a'), sym('b'))),
    caret: tk([0], 1), // 4a reseed
  },

  // ——— B: backspace ———
  {
    id: 'B-01',
    rules: ['D1', 'S-063'],
    category: 'B',
    label: '123 alone, caret on the number',
    stress: 'Number at root — Backspace ×3.',
    envelope: env(num(123)),
    caret: tk([], 3), // 4a reseed (OA-token-end)
  },
  {
    id: 'B-02',
    rules: ['D1', 'N1'],
    category: 'B',
    label: '123 + b, in-token caret at offset 2',
    stress: 'In-token caret — Backspace at offset 2.',
    envelope: env(op('add', num(123), sym('b'))),
    caret: tk([0], 2),
  },
  {
    id: 'B-03',
    rules: ['D2', 'S-066'],
    category: 'B',
    label: 'x + y, end seam',
    stress: 'End seam with a node left of it — Backspace.',
    envelope: env(op('add', sym('x'), sym('y'))),
    caret: rw([], 3),
  },
  {
    id: 'B-04',
    rules: ['D6', 'S-073', 'C2'],
    category: 'B',
    label: 'a/□, caret in the denominator placeholder',
    stress: 'Fraction with one empty slot — Backspace at the placeholder, then on the numerator, then again.',
    envelope: env(frac(sym('a'), null)),
    caret: sl([], 'den'),
  },
  {
    id: 'B-05',
    rules: ['T7', 'OA-projection', 'D2'],
    category: 'B',
    label: 'zero-cell expr row (degenerate), caret at its only seam',
    stress: 'An expr with no cells at all — Backspace at its seam.',
    envelope: env(op('add', null)),
    caret: rw([], 0),
  },
  {
    id: 'B-06',
    rules: ['D3', 'S-067'],
    category: 'B',
    label: '123 + b, in-token caret at offset 1',
    stress: 'Ctrl+Backspace inside a number token.',
    envelope: env(op('add', num(123), sym('b'))),
    caret: tk([0], 1),
  },
  {
    id: 'B-07',
    rules: ['D6', 'S-074', 'D3'],
    category: 'B',
    label: 'x², caret on the base',
    stress: 'Slot content node — Ctrl+Backspace, then Backspace at the base slot.',
    envelope: env(pow(sym('x'), num(2))),
    caret: tk(['base'], 1), // 4a reseed
  },

  // ——— backspace / forward delete under the ruled contract (rework session 3) ———
  {
    id: 'B-08',
    rules: ['D1', 'S-104', 'S-051'],
    category: 'B',
    label: '50mm attached unit, in-label caret',
    stress: 'Granular unit label — Backspace ×2 (the emptied label reverts the unit to its bare number), then keep deleting into the value digits.',
    envelope: env(unit(num(50), 'mm')),
    caret: tk([], 2),
  },
  {
    id: 'B-09',
    rules: ['D1', 'S-104'],
    category: 'B',
    label: 'x + 50mm in a row, end seam',
    stress: 'Unit tail at the row end — Backspace through the label, watch the value follow.',
    envelope: env(op('add', sym('x'), unit(num(50), 'mm'))),
    caret: rw([], 3),
  },
  {
    id: 'B-10',
    rules: ['D2', 'S-066'],
    category: 'B',
    label: '−x+ (leading − glyph, dangling trailing +)',
    stress: 'The dangling trailing operator — Backspace at the row end, then continue into x.',
    envelope: env(op('subtract', null, op('add', sym('x'), null))),
    caret: rw([], 3),
  },
  {
    id: 'B-11',
    rules: ['D2', 'S-066'],
    category: 'B',
    label: '2−−3 doubled interior, caret between the minuses',
    stress: 'BS between the two minus glyphs, then again from the other station.',
    envelope: env(op('subtract', num(2), null, num(3))),
    caret: rw([], 2),
  },
  {
    id: 'B-12',
    rules: ['D3', 'S-067'],
    category: 'B',
    label: 'abc alone, in-token caret at offset 2',
    stress: 'Ctrl+Backspace (the left run), then Ctrl+Backspace again at offset 0 of the remainder — plus the plain Backspace contrast.',
    envelope: env(sym('abc')),
    caret: tk([], 2),
  },
  {
    id: 'B-13',
    rules: ['D2', 'S-077'],
    category: 'B',
    label: 'x + abc, shared gap',
    stress: 'Backspace at the gap — the + glyph deletes and the operands juxtapose (the binding-glyph rule); Ctrl+Backspace does the same.',
    envelope: env(op('add', sym('x'), sym('abc'))),
    caret: rw([], 2),
  },
  {
    id: 'B-14',
    rules: ['D5', 'S-072', 'U2'],
    category: 'B',
    label: 'x + 1/2, end seam after the fraction',
    stress: 'Backspace (the red highlight), Backspace again (the whole fraction with content goes; the + stays dangling) — then Ctrl+Z.',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)))),
    caret: rw([], 3),
  },
  {
    id: 'B-15',
    rules: ['D2', 'S-077'],
    category: 'B',
    label: 'x + 1/2, shared gap BEFORE the fraction',
    stress: 'Backspace at the gap left of the fraction — the + glyph deletes, x juxtaposes with the fraction; NO red highlight fires from this side.',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)))),
    caret: rw([], 2),
  },
  {
    id: 'B-16',
    rules: ['D5', 'S-109', 'D6'],
    category: 'B',
    label: '1/2 with the caret INSIDE the denominator (the from-inside contrast)',
    stress: 'Backspace at the denominator char-wise — the □ appears — Backspace again (the unwrap keeps the numerator).',
    envelope: env(frac(num(1), num(25))),
    caret: tk(['den'], 2),
  },
  {
    id: 'B-17',
    rules: ['D6', 'S-073'],
    category: 'B',
    label: 'x + □/2, caret in the empty numerator',
    stress: 'Backspace at the numerator □ — the denominator promotes inline, caret at the splice point.',
    envelope: env(op('add', sym('x'), frac(null, num(2)))),
    caret: sl([2], 'num'),
  },
  {
    id: 'B-18',
    rules: ['D6', 'S-101', 'S-074'],
    category: 'B',
    label: 'mroot ∛a with its empty index slot + an a^□ power (both unwrap shapes)',
    stress: 'Backspace at the mroot index □ — the radicand a promotes inline with the caret IN FRONT of it (x + |a); load again and Backspace at the exponent □.',
    envelope: env(op('add', sym('x'), { type: 'root', radicand: sym('a'), mroot: true } as NodeJson)),
    caret: sl([2], 'index'),
  },
  {
    id: 'B-19',
    rules: ['D6', 'S-102', 'S-100'],
    category: 'B',
    label: 'a with an empty script label (x + a□ in a row)',
    stress: 'Backspace at the empty script — the sub dies, the base stays a plain symbol.',
    envelope: env(op('add', sym('x'), sub('a', ''))),
    caret: { kind: 'token', path: [2], index: 0, label: 'sub' },
  },
  {
    id: 'B-20',
    rules: ['D6', 'S-109', 'S-073'],
    category: 'B',
    label: 'frac(frac(□, b), 2) — the unwrap at depth',
    stress: 'Backspace at the inner numerator □ — the inner fraction splices its denominator into the outer numerator.',
    envelope: env(frac(frac(null, sym('b')), num(2))),
    caret: sl(['num'], 'num'),
  },
  {
    id: 'B-21',
    rules: ['D7', 'S-075', 'C4'],
    category: 'B',
    label: 'sin(a+b), caret after the whole function',
    stress: 'Backspace (the closing paren goes), keep pressing through the letter-wise chain to the □ and the whole-function death.',
    envelope: env(fn('sin', op('add', sym('a'), sym('b')))),
    caret: { kind: 'node', path: [], side: 'right' }, // 4a reseed: the after-fn station
  },
  {
    id: 'B-22',
    rules: ['D7', 'S-077', 'T10'],
    category: 'B',
    label: 'sin(a+b), caret at the argument start',
    stress: 'Backspace at the argument start — the atomic head goes, content + close survive — retype cos( : the letters seed the head, the ( re-heads the content (cos(a+b)).',
    envelope: env(fn('sin', op('add', sym('a'), sym('b')))),
    caret: rw([], 0),
  },
  {
    id: 'B-23',
    rules: ['D7', 'S-075', 'S-023'],
    category: 'B',
    label: 'sin(x, y) — the empty-argument chain (B-23 re-ruled)',
    stress: 'Backspace chain: y goes, the emptied SECOND argument (no placeholder, just the comma) collapses with it, then x — the first argument shows its □ — then the whole function dies.',
    envelope: env(fn('sin', sym('x'), sym('y'))),
    caret: rw([], 2),
  },
  {
    id: 'B-24',
    rules: ['D8', 'S-076'],
    category: 'B',
    label: '(a+b), caret after the paren row',
    stress: 'Backspace (the `)` glyph cell), then the letter-wise rundown to the `(` glyph and the whole-row death.',
    envelope: env(group(op('add', sym('a'), sym('b')))),
    caret: rw([], 5), // v2: the paren row's end seam (the after-station)
  },
  {
    id: 'B-25',
    rules: ['D8', 'S-076', 'C4'],
    category: 'B',
    label: '(a+b), caret at the content start (inside the parens)',
    stress: 'Backspace at the content start — the `(` glyph goes, content + `)` survive.',
    envelope: env(group(op('add', sym('a'), sym('b')))),
    caret: rw([], 1), // v2: the content start, inside the open paren glyph
  },
  {
    id: 'B-26',
    rules: ['D9', 'S-103', 'S-079'],
    category: 'B',
    label: '() — the empty paren row, caret between the paren glyphs',
    stress: 'Backspace between the paren glyphs — the row dies in one stroke.',
    envelope: env(op('add', sym('x'), group(null))),
    caret: rw([], 3), // v2: between the two paren glyph cells of the row
  },
  {
    id: 'B-27',
    rules: ['D1', 'D4'],
    category: 'B',
    label: 'forward Delete: abc + 5, caret inside abc at offset 1',
    stress: 'Delete (the char right of the caret), Ctrl+Delete (everything right within the token), Delete at the row-end seam.',
    envelope: env(op('add', sym('abc'), num(5))),
    caret: tk([0], 1),
  },
  {
    id: 'B-28',
    rules: ['D1', 'S-063'],
    category: 'B',
    label: 'forward Delete at the gap: x + |abc',
    stress: 'Delete (the first char right of the station), Ctrl+Delete (the whole token), then Delete against the fraction — nothing.',
    envelope: env(op('add', sym('x'), sym('abc'))),
    caret: rw([], 2),
  },

  {
    id: 'B-29',
    rules: ['D8', 'S-076'],
    category: 'B',
    label: '√a, caret in front of a inside the root (the FIRST position)',
    stress: 'Backspace deletes the radical glyph — a stands bare at the root\'s position, the caret still in front of it.',
    envelope: env(root(sym('a'))),
    caret: tk(['radicand'], 0),
  },
  {
    id: 'B-30',
    rules: ['D1', 'D6', 'S-073'],
    category: 'B',
    label: '√a, caret directly behind the radicand content (position 1)',
    stress: 'Backspace deletes a (the □ appears), Backspace again deletes the ENTIRE root structure.',
    envelope: env(root(sym('a'))),
    caret: tk(['radicand'], 1), // 4a reseed
  },
  {
    id: 'B-31',
    rules: ['D5', 'S-072'],
    category: 'B',
    label: 'x + √a, caret directly behind the whole root (position 2)',
    stress: 'Backspace highlights the root red; Backspace again deletes the entire root with its content.',
    envelope: env(op('add', sym('x'), root(sym('a')))),
    caret: rw([], 3),
  },
  {
    id: 'B-32',
    rules: ['D6', 'S-073'],
    category: 'B',
    label: 'x + √□ — the EMPTY radicand, caret inside it',
    stress: "Backspace deletes ONLY the root structure — the + keeps dangling (x + |), nothing else goes (the owner's B-18 follow-up).",
    envelope: env(op('add', sym('x'), root(null))),
    caret: sl([2], 'radicand'),
  },
  {
    id: 'B-33',
    rules: ['OA-del-glyph', 'D2', 'S-077'],
    category: 'B',
    label: 'x + 1/2, caret at the formula start — forward Delete through a pending cell',
    stress: 'Delete (removes x → |+1/2), Delete again (the dangling + goes → |1/2); reload and Delete at the fraction’s right-edge flank in x + 1/2 + y (the glyph ahead goes, the cells bond). Compare with Backspace at the same stations.',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)), sym('y'))),
    caret: rw([], 2),
  },
  {
    id: 'B-34',
    rules: ['OA-del-glyph', 'D2', 'S-077'],
    category: 'B',
    label: 'x + 1/2, caret at the end of x — directly before the + (the before-glyph station)',
    stress: 'Delete here (the glyph ahead goes, the cells bond, the caret stays at x’s end); reload, walk Right to x+|1/2 and Backspace (the glyph goes, the caret lands at x|1/2 — the left operand’s right edge).',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)))),
    caret: tk([0], 1),
  },
  {
    id: 'B-35',
    rules: ['OA-invisible-death', 'D1', 'D2', 'OA-visual-trumps'],
    category: 'B',
    label: 'single-cell row holding 50mm, caret at the unit label start (log rec-mwcb3stc-6)',
    stress: 'Type x at the seam (a 50·x juxtaposition forms), walk to the run’s end, Backspace everything away — the formula ends EMPTY: no leftover zero-cell rows in the AST, caret at the empty start.',
    envelope: env(jmp(null, unit(num(50), 'mm'))),
    caret: tk([0], 0),
  },
  {
    id: 'B-36',
    rules: ['OA-promote-border', 'OA-del-glyph', 'D2', 'OA-flank-stations'],
    category: 'B',
    label: 'a + 1/2, caret at a’s start (log rec-mwcb8j6u-7)',
    stress: 'Delete (removes a → |+1/2), Delete again (the dangling + goes, the fraction promotes to the root) — the caret rests at the fraction’s LEFT border station, in front of it, not inside the numerator.',
    envelope: env(op('add', sym('a'), frac(num(1), num(2)))),
    caret: tk([0], 0),
  },
  {
    id: 'B-37',
    rules: ['OA-del-highlight', 'D5', 'OA-del-glyph'],
    category: 'B',
    label: '1 + 1/2, caret at the seam before the fraction (log rec-mwe0xrj1-0)',
    stress: 'Delete once — the fraction arms the red highlight (nothing logged); Delete again — the structure deletes with its content and the `+` dangles; one undo restores it whole.',
    envelope: env(op('add', num(1), frac(num(1), num(2)))),
    caret: rw([], 2),
  },
  {
    id: 'B-38',
    rules: ['OA-promote-row-end', 'OA-promote-border', 'D2', 'D5'],
    category: 'B',
    label: '1 + √50 with a dangling trailing +, caret at the trailing pending cell (log rec-mwe11hta-1)',
    stress: 'Backspace — the outer row collapses and the caret rests at the row END (behind the ·√50), not inside the radicand; Backspace again — the root highlights red; once more — it deletes.',
    envelope: env(op('add', op('add', num(1), jmp(null, root(num(50)))), null)),
    caret: rw([], 4),
  },
  {
    id: 'B-39',
    rules: ['OA-sub-label-empty', 'OA-sub-right-exit', 'D1', 'D6', 'N4'],
    category: 'B',
    label: 'x₅ in a single-cell row, caret at the script’s end (log rec-mwesfxub-7)',
    stress: 'Backspace — the script peels to the □ placeholder; Backspace again — the sub unwraps, the base x stays. ArrowRight from the script end — the caret exits to behind the subscript (the D5 seat), then typing continues the formula.',
    envelope: env(jmp(null, sub('x', '5'))),
    caret: { kind: 'token', path: [0], index: 1, label: 'sub' },
  },
  {
    id: 'B-40',
    rules: ['OA-promote-row-end', 'D2', 'D5', 'OA-visual-trumps'],
    category: 'B',
    label: '2×(1·√50·) — the dangling trailing × inside a paren-wrapped × row (log rec-mwe11hta-1)',
    stress: 'Backspace at the trailing dangling × (inside the paren row) or at the parent seam behind the paren span — the caret rests at the row END behind the ×√50, never inside the radicand; Backspace again — the root highlights red; once more — it deletes with content.',
    // v2: the nested × row stays visible as a paren span inside the outer × row
    // (rows flatten; the paren glyphs keep the inner row atomic).
    envelope: env(op('multiply', num(2), group(op('multiply', num(1), jmp(null, root(num(50))), null)))),
    caret: rw([], 7), // v2: after the trailing dangling × glyph, inside the paren span
  },

  // ——— M: navigation (horizontal + vertical) ———
  {
    id: 'M-01',
    rules: ['N4', 'N2', 'N1'],
    category: 'M',
    label: 'a + b×c + d, caret on a',
    stress: 'Horizontal walk across a row containing a nested row — Right ×4, then Left ×4.',
    envelope: env(op('add', sym('a'), op('multiply', sym('b'), sym('c')), sym('d'))),
    caret: tk([0], 1), // 4a reseed (OA-token-end)
  },
  {
    id: 'M-02',
    rules: ['N6', 'S-040', 'N4'],
    category: 'M',
    label: '(x+y)/(c+d), caret on x',
    stress: 'Vertical move between fraction slots with horizontal moves in between — Down, Left, Left, Up.',
    envelope: env(frac(op('add', sym('x'), sym('y')), op('add', sym('c'), sym('d')))),
    caret: tk(['num', 0], 1), // 4a reseed
  },
  {
    id: 'M-03',
    rules: ['N6', 'N1'],
    category: 'M',
    label: '(12+x)/(3+y), in-token caret at offset 1 in the numerator number',
    stress: 'Vertical move with an in-token origin — Down, Left, Left, Up.',
    envelope: env(frac(op('add', num(12), sym('x')), op('add', num(3), sym('y')))),
    caret: tk(['num', 0], 1),
  },
  {
    id: 'M-04',
    rules: ['N5', 'S-043', 'S-044'],
    category: 'M',
    label: '(x+y)², caret after y in the base row',
    stress: 'Power with a fenced base — Right, Left, Up, Down around the base/exp edge.',
    // v2 pow-base rule: a multi-cell pow base must be fully paren-wrapped —
    // the unfenced pow base is rejected at the contract boundary (powBaseViolation).
    envelope: env(pow(group(op('add', sym('x'), sym('y'))), num(2))),
    caret: tk(['base', 3], 1), // v2: the base paren row's b cell
  },
  {
    id: 'M-05',
    rules: ['N6', 'S-045', 'N5'],
    category: 'M',
    label: '³√(a+b), caret after b in the radicand row',
    stress: 'Indexed root — Up, Down between the radicand and index regions.',
    envelope: env(root(op('add', sym('a'), sym('b')), num(3))),
    caret: tk(['radicand', 2], 1), // v2: cell 2 of the radicand row
  },
  {
    id: 'M-06',
    rules: ['N6', 'N4'],
    category: 'M',
    label: '(x²)/y, caret on the exponent',
    stress: 'Vertical move out of a power nested in a fraction numerator — Down, Down.',
    envelope: env(frac(pow(sym('x'), num(2)), sym('y'))),
    caret: tk(['num', 'exp'], 1), // 4a reseed
  },
  {
    id: 'M-07',
    rules: ['N4', 'N3', 'D5', 'S-109', 'OA-visual-trumps'],
    category: 'M',
    label: '1/2 (fraction alone), caret after the 2',
    stress: 'Lone fraction at the root — Right (the outside), Right again, Left (the re-entry), Backspace, Backspace.',
    envelope: env(frac(num(1), num(2))),
    caret: tk(['den'], 1),
  },
  {
    id: 'M-08',
    rules: ['S-095', 'N3', 'OA-visual-trumps'],
    category: 'M',
    label: '1/2 (fraction alone), caret before the 2',
    stress: 'The denominator start — Left (the outside before the fraction), Left again, Right (the re-entry).',
    envelope: env(frac(num(1), num(2))),
    caret: tk(['den'], 0),
  },
  {
    id: 'M-09',
    rules: ['D5', 'S-109', 'OA-visual-trumps', 'N4'],
    category: 'M',
    label: 'x + 1/2, end of row (right after the fraction)',
    stress: 'Backspace at the station right after the fraction, then the structure death; Right, Left.',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)))),
    caret: rw([], 3),
  },
  {
    id: 'M-10',
    rules: ['S-094', 'N5', 'OA-visual-trumps', 'N1'],
    category: 'M',
    label: 'x + 1/2 + y, caret before the y',
    stress: "Left from the y start (the fraction's right interface), Left/Right around the fraction.",
    envelope: env(op('add', sym('x'), frac(num(1), num(2)), sym('y'))),
    caret: tk([4], 0),
  },
  {
    id: 'M-11',
    rules: ['S-042', 'N5', 'N2', 'OA-visual-trumps'],
    category: 'M',
    label: 'x + 1/2 + y, caret after the x',
    stress: 'Right into the fraction, Left back out, Right again — the glyph crossings.',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)), sym('y'))),
    caret: tk([0], 1),
  },
  {
    id: 'M-12',
    rules: ['N6', 'S-040', 'OA-vertical-default', 'OA-visual-trumps'],
    category: 'M',
    label: "1/(a+b), caret after the denominator group's b",
    stress: 'Vertical arrival into a slot holding a fenced group — Up from below the fraction, Down, Left/Right within.',
    envelope: env(frac(num(1), group(op('add', sym('a'), sym('b'))))),
    caret: tk(['den', 3], 1),
  },
  {
    id: 'M-13',
    rules: ['N6', 'S-040', 'OA-vertical-default'],
    category: 'M',
    label: 'q over (a + 1/2), caret after the q',
    stress: 'Vertical arrival into a denominator whose row ends in a fraction — Down, Left/Right at the seam after it.',
    envelope: env(frac(sym('q'), op('add', sym('a'), frac(num(1), num(2))))),
    caret: tk(['num'], 1),
  },
  {
    id: 'M-14',
    rules: ['N1', 'N2', 'OA-token-end', 'OA-visual-trumps'],
    category: 'M',
    label: 'a full walk: abc + de, caret before the a',
    stress: 'Hold Right to the formula end, then hold Left back — watch each visible position exactly once.',
    envelope: env(op('add', sym('abc'), sym('de'))),
    caret: tk([0], 0),
  },
  {
    id: 'M-15',
    rules: ['OA-flank-stations', 'S-042', 'S-094', 'OA-visual-trumps'],
    category: 'M',
    label: 'x + 1/2 + y, caret after the x — the flank stations',
    stress: 'The mid-row fraction-edge stations: Right (stop against the fraction), Right again (into the numerator), hold Right through the denominator exit, the right-edge flank, and y; Backspace from the right-edge flank, then from the left-edge flank.',
    envelope: env(op('add', sym('x'), frac(num(1), num(2)), sym('y'))),
    caret: tk([0], 1),
  },
  {
    id: 'M-16',
    rules: ['OA-fence-flank', 'C4', 'OA-seam-caret-height', 'OA-visual-trumps'],
    category: 'M',
    label: 'x + (a+b) + y, caret after the b — the paren flanks',
    stress: 'The outside stations flanking a paren span: Right (the post-`)` station), Right again (over the glyph), Delete at the paren content end, then reload and Backspace at the left-of-`(` station (reach it from the x end).',
    envelope: env(op('add', sym('x'), group(op('add', sym('a'), sym('b'))), sym('y'))),
    caret: tk([5], 1),
  },
  {
    id: 'M-17',
    rules: ['OA-vmem-nesting', 'N6', 'S-040', 'OA-vertical-default'],
    category: 'M',
    label: '1/(2+(3/4)), caret after the 2 — nested vertical memory',
    stress: "Up, Down (back at the plus); then Right into the nested 3/4, Up, Down (the nested layer's own memory); reload, Right into the nested fraction, Left back out (the sideways exit clears), Up, Down.",
    envelope: env(frac(num(1), group(op('add', num(2), frac(num(3), num(4)))))),
    caret: tk(['den', 1], 1),
  },
  {
    id: 'M-18',
    rules: ['OA-index-horizontal', 'N4', 'T9', 'OA-root-grab'],
    category: 'M',
    label: 'x + ⁿ√a with an empty index slot, caret in the radicand row',
    stress: 'Left from the radicand start (into the empty index), Right back out, Up into the index — the index joined the horizontal step-through.',
    envelope: env(op('add', sym('x'), { type: 'root', radicand: sym('a'), mroot: true } as NodeJson)),
    caret: tk([2, 'radicand'], 1),
  },
  {
    id: 'M-19',
    rules: ['OA-closeparen-exit', 'S-097', 'C4', 'OA-token-end'],
    category: 'M',
    label: "1/(a+b with the `)` glyph missing, caret after the b — the retyped `)`",
    stress: 'Type `)` — the paren span completes and the caret lands at the row’s right end INSIDE the denominator (never right of the whole fraction); walk Right/Left from there.',
    envelope: env(frac(num(1), group(op('add', sym('a'), sym('b')), false))),
    caret: tk(['den', 3], 1),
  },
  {
    id: 'M-20',
    rules: ['OA-sub-right-exit', 'N4', 'OA-flank-stations', 'D5'],
    category: 'M',
    label: 'x₅ in a single-cell row at the row end — the script end’s Right exit (log rec-mwesfxub-7, the N-12 trap)',
    stress: 'From the script label’s end, ArrowRight must leave the subscript to the row-end seam behind it (never a no-op trap); from there Backspace arms the D5 highlight on the sub; ArrowRight again is the formula-end no-op.',
    envelope: env(jmp(null, sub('x', '5'))),
    caret: { kind: 'token', path: [0], index: 1, label: 'sub' },
  },

  // ——— K: click placement (seed + precise click target in `stress`) ———
  {
    id: 'K-01',
    rules: ['C5', 'C1'],
    category: 'K',
    label: 'a + b — background clicks',
    stress: 'Click the math background at fractions 0.04 / 0.4 / 0.6 / 0.96 of the math extent.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: tk([2], 1), // v2: cell 2 — a reachable row end
  },
  {
    id: 'K-02',
    rules: ['C1'],
    category: 'K',
    label: '(a+b) + c — paren-span container clicks',
    stress: 'Click the paren span’s mrow at fractions 0.9 / 0.1 / 0.5 of its extent.',
    envelope: env(op('add', group(op('add', sym('a'), sym('b'))), sym('c'))),
    caret: rw([], 6), // v2: the seam right after the paren span
  },
  {
    id: 'K-03',
    rules: ['C1', 'S-058'],
    category: 'K',
    label: '1234 + b — number glyph click',
    stress: 'Click the number glyph (mn) at fraction 0.3 of its extent.',
    envelope: env(op('add', num(1234), sym('b'))),
    caret: tk([0], 4), // 4a reseed (OA-token-end)
  },
  {
    id: 'K-04',
    rules: ['C1', 'S-053', 'N2'],
    category: 'K',
    label: 'a + b + c — separator glyph click',
    stress: 'Click the second `+` separator mo.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 2),
  },
  {
    id: 'K-05',
    rules: ['C2', 'S-057'],
    category: 'K',
    label: '□/b — placeholder click',
    stress: 'Click the □ placeholder mi.',
    envelope: env(frac(null, sym('b'))),
    caret: sl([], 'num'),
  },
  {
    id: 'K-06',
    rules: ['C1', 'S-104'],
    category: 'K',
    label: '50 mm + x — unit symbol click',
    stress: 'Click the upright mm symbol mi at middle fractions of its extent.',
    envelope: env(op('add', unit(num(50), 'mm'), sym('x'))),
    caret: tk([0, 'value'], 2), // 4a reseed
  },
  {
    id: 'K-07',
    rules: ['C3', 'S-056', 'C1'],
    category: 'K',
    label: 'x + 12/34 + y — fraction bar clicks',
    stress: 'Click the mfrac bar at fractions 0.3 / 0.5 / 0.7 of its extent; also click the numerator and denominator glyphs mid-token.',
    envelope: env(op('add', sym('x'), frac(num(12), num(34)), sym('y'))),
    caret: { kind: 'node', path: [2], side: 'right' }, // 4b-1 flank station
  },
  {
    id: 'K-08',
    rules: ['C4', 'S-054', 'OA-fence-flank'],
    category: 'K',
    label: 'x + sin(a) + y — function head and fence glyph clicks',
    stress: 'Click the sin name mi; click the ( and ) fence glyphs at both halves of each glyph; click the fn mrow’s left edge zone.',
    envelope: env(op('add', sym('x'), fn('sin', sym('a')), sym('y'))),
    caret: tk([2, 0], 1),
  },
  {
    id: 'K-09',
    rules: ['C1', 'S-058', 'S-060'],
    category: 'K',
    label: '1234 + ab — number and symbol glyph clicks',
    stress: 'Click the 1234 mn and the ab mi at fractions 0.1 / 0.5 / 0.9 of their extents.',
    envelope: env(op('add', num(1234), sym('ab'))),
    caret: tk([0], 4), // 4a reseed (OA-token-end)
  },
  {
    id: 'K-10',
    rules: ['C1', 'S-104', 'OA-sub-label'],
    category: 'K',
    label: '50 mm + b_max — unit label and sub label clicks',
    stress: 'Click the upright mm label at fractions 0.25 / 0.75 of its extent; click the 50 value glyph; click the subscript’s base and script mi at fractions.',
    envelope: env(op('add', unit(num(50), 'mm'), sub('b', 'max'))),
    caret: tk([0], 2), // the unit label's in-token end
  },
  {
    id: 'K-11',
    rules: ['C2', 'S-057', 'S-023'],
    category: 'K',
    label: 'sin(□) — the first argument’s □ click',
    stress: 'Click the □ placeholder in the first argument; also click the sin name and the parens.',
    envelope: env(fn('sin', null)),
    caret: rw([], 0),
  },
  {
    id: 'K-12',
    rules: ['C2', 'S-057', 'T9'],
    category: 'K',
    label: 'ⁿ√5 with an empty □ index — the index □ click',
    stress: 'Click the □ index placeholder; click the radicand glyph; arrows between index and radicand.',
    envelope: env({ type: 'root', radicand: num(5), mroot: true }),
    caret: sl([], 'index'),
  },
  {
    id: 'K-13',
    rules: ['C4', 'S-097', 'OA-fence-flank', 'C1'],
    category: 'K',
    label: '(x) + ) — paren glyph cells and the dangling `)` glyph cell',
    stress: 'Click the ( and ) glyph cells at both halves of each; click the dangling ) glyph cell at fractions 0.2 / 0.8; click the x inside the parens.',
    envelope: env(op('add', group(sym('x')), fence())),
    caret: rw([], 5),
  },
  {
    id: 'K-14',
    rules: ['C5', 'S-061'],
    category: 'K',
    label: '1/2 + y — background snap clicks',
    stress: 'Click the math background at fractions 0.04 / 0.5 / 0.96 of the math extent.',
    envelope: env(op('add', frac(num(1), num(2)), sym('y'))),
    caret: rw([], 3),
  },
  {
    id: 'K-15',
    rules: ['K1', 'S-089', 'S-090', 'S-091', 'S-105'],
    category: 'K',
    label: 'x + 1/(2+abc) + z — Home/End escalation walk from inside the denominator',
    stress: 'From mid-`abc`: End ×3 (abc end → row end z → no-op), Home ×3 back (z start → x start → no-op); also Home/End from the numerator and from the `2`; Ctrl+Home passes through.',
    envelope: env(
      op('add', sym('x'), frac(num(1), op('add', num(2), sym('abc'))), sym('z')),
    ),
    caret: tk([2, 'den', 2], 1),
  },
  {
    id: 'K-16',
    rules: ['K2', 'K3', 'S-092', 'S-093', 'S-106'],
    category: 'K',
    label: 'a + b — the blur-commit family',
    stress: 'Type a letter, then press Enter, then Tab, then Escape (refocus between): each commits and blurs — the formula persists in the JSON panel and the undo history dies with the session (demo default, S-106); type after refocus starts a new undo unit.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 3),
  },
  {
    id: 'K-17',
    rules: ['T9', 'OA-index-horizontal'],
    category: 'K',
    label: 'ⁿ√5 with an empty □ index — type into the □ index',
    stress: 'With the caret in the □ index, type a digit: the index fills and the mroot flag drops (typed index content sticks); then arrows between index and radicand.',
    envelope: env({ type: 'root', radicand: num(5), mroot: true }),
    caret: sl([], 'index'),
  },
  {
    id: 'K-18',
    rules: ['OA-glyph-click-halves', 'C1', 'S-053', 'N2'],
    category: 'K',
    label: 'x + 1/2 + y — operator glyph halves',
    stress: 'Click the LEFT half and the RIGHT half of each `+` separator glyph; type a letter at each result.',
    envelope: env(op('add', sym('x'), frac(num(12), num(34)), sym('y'))),
    caret: rw([], 2),
  },
  {
    id: 'K-19',
    rules: ['C5', 'S-061', 'C4'],
    category: 'K',
    label: 'x + sin(a) + y — background clicks near the head',
    stress: 'Click the math background just left of sin (the + glyph zone and the fn mrow’s left edge zone); type a letter at each result.',
    envelope: env(op('add', sym('x'), fn('sin', sym('a')), sym('y'))),
    caret: tk([2, 0], 1),
  },

  // ——— U: undo/redo walk-backs ———
  {
    id: 'U-01',
    rules: ['U1', 'U3', 'T1'],
    category: 'U',
    label: 'type `a+b*c`, then undo/redo',
    stress: 'Multi-step typed sequence, then Ctrl+Z ×3 and Ctrl+Y ×3.',
    keys: 'a+b*c',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'U-02',
    rules: ['U1', 'U2', 'T1'],
    category: 'U',
    label: 'a + b, seam on the + — type then undo',
    stress: 'Type `*` at the seam, then Ctrl+Z.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: rw([], 2),
  },
  {
    id: 'U-03',
    rules: ['U3', 'U1'],
    category: 'U',
    label: 'type `a+b`, undo ×2, type `x`, redo',
    stress: 'Ctrl+Z ×2, type `x`, then Ctrl+Y.',
    keys: 'a+b',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'U-04',
    rules: ['U1', 'S-082'],
    category: 'U',
    label: 'type `xyz`, Backspace, retype `w` — the typo-fix chain',
    stress: 'Run the instruction, then Backspace once and type `w`; Ctrl+Z ×3 walks the retype, the Backspace, then the original run (each unit byte-exact); Ctrl+Y ×3 forward.',
    keys: 'xyz',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'U-05',
    rules: ['U1', 'S-085', 'T5', 'T10'],
    category: 'U',
    label: 'type `a+sin(a` — the function-conversion undo chain',
    stress: 'Run the instruction; Ctrl+Z ×4 walks `a+sin(a|)` → `a+sin(|□)` → `a+sin|` → `a+|` → empty (the `(`-press + conversion is ONE unit reverting to the bare symbol). Variant: arrow between `a+` and `sin(` to split the first run.',
    keys: 'a+sin(a',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'U-06',
    rules: ['U1', 'U2', 'S-086', 'D7'],
    category: 'U',
    label: 'sin(a+b), caret at the argument start — the head-swap undo pair',
    stress: 'Backspace (the head dies), type `cos(` (re-binds the pair), then Ctrl+Z ×2: the typed `cos(` head goes in one undo, the `sin(` head is restored by the next — the swap is two ordinary edits.',
    envelope: env(fn('sin', op('add', sym('a'), sym('b')))),
    caret: rw([], 0),
  },
  {
    id: 'U-07',
    rules: ['OA-undo-burst', 'U1', 'S-081'],
    category: 'U',
    label: 'type `a++b`, then undo/redo',
    stress: 'Ctrl+Z ×4 walks the four units one by one (the b run, the second +, the first +, the a run); Ctrl+Y ×4 forward.',
    keys: 'a++b',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },

  // ——— R: real-world formulas ———
  {
    id: 'R-01',
    rules: ['T1', 'OA-projection', 'T7', 'D2'],
    category: 'R',
    label: '(−b+√(b²−4ac))/(2a) — quadratic formula, caret on the discriminant’s − seam',
    stress: 'Prebuilt quadratic formula — type `+` at the radicand seam, Backspace, arrows, Ctrl+Z.',
    envelope: env(
      frac(
        group(op('add', op('unaryMinus', sym('b')), root(op('add', pow(sym('b'), num(2)), op('unaryMinus', op('multiply', num(4), op('multiply', sym('a'), sym('c')))))))),
        op('multiply', num(2), sym('a')),
      ),
    ),
    caret: rw(['num', 4, 'radicand'], 2),
  },
  {
    id: 'R-02',
    rules: ['T7', 'T1', 'T3'],
    category: 'R',
    label: 'type `b^2-4*a*c` (discriminant) from empty',
    stress: 'Typed-from-empty instruction `b^2-4*a*c`.',
    keys: 'b^2-4*a*c',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'R-03',
    rules: ['T9', 'S-002', 'D6'],
    category: 'R',
    label: '√(a²+b²) — Pythagorean root, caret on the + seam',
    stress: 'Type `×` at the radicand seam, Backspace on an exponent, Down/Up.',
    envelope: env(root(op('add', pow(sym('a'), num(2)), pow(sym('b'), num(2))))),
    caret: rw(['radicand'], 2),
  },
  {
    id: 'R-04',
    rules: ['T7', 'T1'],
    category: 'R',
    label: 'type `a^2+b^2` from empty',
    stress: 'Typed-from-empty instruction `a^2+b^2`.',
    keys: 'a^2+b^2',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'R-05',
    rules: ['S-002', 'T7'],
    category: 'R',
    label: 'π·r² (pi·r²) — area of a circle, caret on the × seam',
    stress: 'Type `/` at the seam, Right.',
    envelope: env(op('multiply', sym('pi'), pow(sym('r'), num(2)))), // pi is the flat expr spelling of π
    caret: rw([], 2),
  },
  {
    id: 'R-06',
    rules: ['T7', 'D6', 'N5'],
    category: 'R',
    label: 'V/R — Ohm’s law, caret in the denominator',
    stress: 'Type `2` in the den; arrows to V; Ctrl+Backspace; Backspace at the num slot.',
    envelope: env(frac(sym('V'), sym('R'))),
    caret: tk(['den'], 1), // 4a reseed
  },
  {
    id: 'R-07',
    rules: ['T7'],
    category: 'R',
    label: 'type `V/R` from empty',
    stress: 'Typed-from-empty instruction `V/R`.',
    keys: 'V/R',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },

  // ——— P: known-suspect probes ———
  {
    id: 'P-01',
    rules: ['T7', 'S-019', 'N4'],
    category: 'P',
    label: 'x + a/b, end seam after the fraction',
    stress: 'Probe: end seam after a non-row operand — Right, type `^`; reset; type `+`.',
    envelope: env(op('add', sym('x'), frac(sym('a'), sym('b')))),
    caret: rw([], 3),
  },
  {
    id: 'P-02',
    rules: ['N3', 'N4'],
    category: 'P',
    label: 'a + b at root, caret on b',
    stress: 'Probe: Right out of the root row’s last cell.',
    envelope: env(op('add', sym('a'), sym('b'))),
    caret: tk([2], 1), // v2: cell 2
  },
  {
    id: 'P-03',
    rules: ['N4', 'S-044'],
    category: 'P',
    label: '(a+b)², caret after b in the base row',
    stress: 'Probe: Right out of the base row’s last cell (the row is nested in a power).',
    // v2 pow-base rule: the multi-cell pow base is paren-wrapped.
    envelope: env(pow(group(op('add', sym('a'), sym('b'))), num(2))),
    caret: tk(['base', 3], 1), // v2: the base paren row's b cell
  },
  {
    id: 'P-04',
    rules: ['C1'],
    category: 'P',
    label: '(a+b) + c — paren-span edge-zone clicks',
    stress: 'Probe: click the paren span’s mrow at fractions 0.74 / 0.76 / 0.9 of its extent (edge-zone boundary).',
    envelope: env(op('add', group(op('add', sym('a'), sym('b'))), sym('c'))),
    caret: rw([], 6), // v2: the seam right after the paren span
  },
  {
    id: 'P-05',
    rules: ['C1', 'S-058', 'S-060'],
    category: 'P',
    label: '1234 + 56/78 — row-cell number vs slot number clicks',
    stress: 'Probe: click the row-cell 1234 vs the numerator 56.',
    envelope: env(op('add', num(1234), frac(num(56), num(78)))),
    caret: tk([0], 4), // 4a reseed (OA-token-end)
  },
  {
    id: 'P-06',
    rules: ['C2', 'S-025', 'N8'],
    category: 'P',
    label: '□/□, caret on the fraction itself',
    stress: 'Probe: self-on-container caret on a fraction with both slots empty — Down, Up, Left, Right.',
    envelope: env(frac(null, null)),
    caret: { kind: 'node', path: [], side: 'right' }, // 4a reseed: the after-station of the empty fraction
  },
  {
    id: 'P-07',
    rules: ['N2', 'C1'],
    category: 'P',
    label: 'a + b + c, caret on the first + seam',
    stress: 'Probe: watch the overlay caret div’s pixel position at the seam.',
    envelope: env(op('add', sym('a'), sym('b'), sym('c'))),
    caret: rw([], 2),
  },
  {
    id: 'P-08',
    rules: ['C3', 'S-056'],
    category: 'P',
    label: '(a+b)/(c+d) — stacked-layout click',
    stress: 'Probe: click the outer mfrac’s left half at denominator height.',
    envelope: env(frac(op('add', sym('a'), sym('b')), op('add', sym('c'), sym('d')))),
    caret: tk(['num', 0], 1), // 4a reseed
  },
  {
    id: 'P-09',
    rules: ['OA-token-glyph-paint', 'N1'],
    category: 'P',
    label: 'the symbol smmm — caret per letter width (log rec-mwes18zj-1)',
    stress: 'Walk Right through smmm — the caret must step at each glyph’s own width (s is narrow, m wide), not at even fractions of the whole symbol.',
    envelope: env(sym('smmm')),
    caret: tk([], 0),
  },

  // ——— V: contract rendering states (rework session 1) ———
  {
    id: 'V-01',
    rules: ['T7', 'OA-projection', 'S-004'],
    category: 'V',
    label: '−x (leading − glyph cell — nothing before it)',
    stress: 'Leading − glyph with no cell before it — probe the caret anchor at the glyph edge, arrows, typing.',
    envelope: env(op('subtract', null, sym('x'))),
    caret: rw([], 0),
  },
  {
    id: 'V-02',
    rules: ['T1', 'OA-projection', 'S-006'],
    category: 'V',
    label: '−x+ (leading − glyph, dangling trailing +)',
    stress: 'Flat glyphs: leading −, then x, then a dangling trailing + — probe arrows and the seam/caret anchors.',
    envelope: env(op('add', op('subtract', null, sym('x')), null)),
    caret: rw([], 3),
  },
  {
    id: 'V-03',
    rules: ['T1', 'OA-projection'],
    category: 'V',
    label: '2−−3 (two adjacent − glyph cells)',
    stress: 'Two adjacent − glyph cells — probe the caret anchor between them.',
    envelope: env(op('subtract', num(2), null, num(3))),
    caret: rw([], 2),
  },
  {
    id: 'V-04',
    rules: ['T1', 'OA-projection', 'S-001'],
    category: 'V',
    label: 'a+b++c (doubled + at an interior seam)',
    stress: 'Two adjacent + glyph cells mid-row — probe seams, arrows, Backspace.',
    envelope: env(op('add', sym('a'), sym('b'), null, sym('c'))),
    caret: rw([], 4),
  },
  {
    id: 'V-05',
    rules: ['T1', 'OA-projection'],
    category: 'V',
    label: '+ (a lone + glyph cell — the degenerate row)',
    stress: 'The single + glyph is the whole row — probe the caret anchors on both sides of the glyph.',
    envelope: env(op('add', null, null)),
    caret: rw([], 0),
  },
  {
    id: 'V-06',
    rules: ['OA-juxtaposition', 'S-098'],
    category: 'V',
    label: '5x (juxtaposition — adjacent cells, no × glyph)',
    stress: 'Renders with NO operator glyph between the nodes — probe the seam caret, arrows, evaluation reading.',
    envelope: env(jmp(num(5), sym('x'))),
    caret: rw([], 1),
  },
  {
    id: 'V-07',
    rules: ['OA-juxtaposition'],
    category: 'V',
    label: '5(a+b) (juxtaposition of a number and a paren span)',
    stress: 'Number before a paren span, no glyph between — same probing shape as 5x one level up.',
    envelope: env(jmp(num(5), group(op('add', sym('a'), sym('b'))))),
    caret: tk([4], 1), // v2: the b cell of the spliced paren span
  },
  {
    id: 'V-08',
    rules: ['OA-juxtaposition'],
    category: 'V',
    label: 'x3 (symbol before number — REFUSAL seam state)',
    stress: 'Ambiguous with the name x3 — evaluation refuses at projection; the red seam marker renders.',
    envelope: env(jmp(sym('x'), num(3))),
    caret: rw([], 1),
  },
  {
    id: 'V-09',
    rules: ['OA-juxtaposition', 'S-098'],
    category: 'V',
    label: '5 next to 3 (number-number — forbidden adjacency with the S-098 seam)',
    stress: 'The wide RED `.integral-seam` carrier renders between the two nodes (OA-seam-family: an illegal split is an error state) — probe its visibility, the two edge stations, and gap deletion (live-check item).',
    envelope: env(jmp(num(5), num(3))),
    caret: rw([], 1),
  },
  {
    id: 'V-10',
    rules: ['OA-fence', 'S-097', 'C4'],
    category: 'V',
    label: '(a+b (dangling open paren — unbalanced, storable, refused)',
    stress: 'The dangling `(` glyph state: open paren stands, no closing glyph — probe rendering, refusal annotation.',
    envelope: env(group(op('add', sym('a'), sym('b')), false)),
    caret: rw([], 4), // v2: the row end after the dangling open paren's content
  },
  {
    id: 'V-11',
    rules: ['OA-fence', 'S-097', 'T10'],
    category: 'V',
    label: 'sin(x (function missing its close fence)',
    stress: 'The atomic head + open fence stand alone — probe rendering, arrow out at the end, refusal annotation.',
    envelope: env({ type: 'fn', name: 'sin', args: [sym('x')], close: false }),
    caret: tk([0], 1), // 4a reseed: the argument's content end
  },
  {
    id: 'V-12',
    rules: ['OA-fence', 'S-097', 'C4'],
    category: 'V',
    label: 'x+) (dangling close in a row — nothing unclosed to its left)',
    stress: 'A standalone ) glyph cell with no open paren — error-annotated per the contract, storable and rendering.',
    envelope: env(op('add', sym('x'), fence())),
    caret: nd([2]),
  },
  {
    id: 'V-13',
    rules: ['OA-fence', 'S-097'],
    category: 'V',
    label: '(a+b over 2+) (a dangling ) glyph cell in the denominator row, a dangling ( in the numerator)',
    stress: 'The ) glyph cell sits in the denominator row; cross-row parens never pair — it stays a dangling close — probe rendering + refusal.',
    envelope: env(
      frac(
        group(op('add', sym('a'), sym('b')), false),
        op('add', num(2), fence(['num'])),
      ),
    ),
    caret: nd(['den', 2]),
  },
  {
    id: 'V-14',
    rules: ['T7', 'T9'],
    category: 'V',
    label: 'mroot with an EMPTY index slot (renders □ — not the square-root form)',
    stress: 'Additive mroot state: the index slot exists and shows its □ although index is null — probe rendering, clicks, refusal.',
    envelope: env({ type: 'root', radicand: num(2), mroot: true }),
    caret: sl([], 'index'),
  },
  {
    id: 'V-15',
    rules: ['T4', 'S-011', 'S-012', 'OA-dot-eval'],
    category: 'V',
    label: 'the in-progress `5.` number (trailing decimal dot)',
    stress: 'Session-2a state: the dotted number renders 5. with the caret behind the dot; a second dot is a silent no-op, a digit completes it (evaluation reads it as 5).',
    envelope: env({ type: 'num', value: 5, dot: true }),
    caret: tk([], 2),
  },
  {
    id: 'V-16',
    rules: ['T1', 'OA-juxtaposition', 'OA-mixed', 'OA-visual-trumps'],
    category: 'V',
    label: '5x×3 (a juxtaposed pair inside an explicit × row — flat cells)',
    stress: 'The 5x juxtaposition sits as plain adjacent cells inside the × row (rows flatten in v2) — probe rendering and evaluation.',
    envelope: env(op('multiply', jmp(num(5), sym('x')), num(3))),
    // 4b-1 reseed (OA-visual-trumps, twin elimination): the row-end seam
    // painted exactly where 3's in-token end paints — the canonical state.
    caret: tk([3], 1),
  },
  {
    id: 'V-17',
    rules: ['T3', 'S-021', 'S-022', 'S-098'],
    category: 'V',
    label: 'the number 12 split by Space: 1·2 glyph-less adjacency',
    stress: 'The Space-forced number-number editing state: storable, renders the wide red S-098 seam carrier, refused at evaluation while it persists.',
    envelope: env(jmp(num(1), num(2))),
    // the right-edge station of the wide gap — OA-seam-family (2): on an
    // ILLEGAL split both edge stations survive as distinct states.
    caret: tk([1], 0),
  },
  {
    id: 'V-18',
    rules: ['S-097', 'C4', 'OA-fence'],
    category: 'V',
    label: 'a dangling ) glyph cell after a complete paren span: (x) with a stray )',
    stress: 'A typed ) with nothing unclosed to its left is a literal dangling ) glyph cell — renders, refuses at projection.',
    envelope: env(jmp(group(sym('x')), fence())),
    caret: rw([], 4),
  },
  {
    id: 'V-19',
    rules: ['T7', 'S-025', 'S-027'],
    category: 'V',
    label: 'the empty fraction (both slots □)',
    stress: 'The S-025 A state: caret in the numerator before its □; type in either slot, move out and back — the □ persists wherever the caret goes (the standing affordance).',
    envelope: env(frac(null, null)),
    caret: sl([], 'num'),
  },
  {
    id: 'V-20',
    rules: ['T7', 'S-026', 'S-027', 'N8'],
    category: 'V',
    label: 'a fraction with the caret outside its empty denominator',
    stress: 'S-027 persistence probe: the den keeps its □ while the caret sits in the row after the fraction; click back into the □ (C2), navigate out (N8).',
    envelope: env(op('add', frac(sym('a'), null), num(2))),
    caret: rw([], 2),
  },
  {
    id: 'V-21',
    rules: ['T8', 'S-034'],
    category: 'V',
    label: 'dead-^ RESULT: a^2 with the caret on the exponent character',
    stress: 'Dead-key result state (the run-keys replay cannot fire real dead keys — a real dead-key keyboard is needed): press your keyboard’s dead-^ key (any position — Event.code identification was overruled), then `2` — the seeded state is that landing: the 2 in the exponent.',
    envelope: env(pow(sym('a'), num(2))),
    caret: tk(['exp'], 1),
  },
  {
    id: 'V-22',
    rules: ['T8', 'S-035'],
    category: 'V',
    label: 'dead-^ RESULT: a^ with the empty □ exponent (the Space answer)',
    stress: 'Dead-key result state (needs a real dead-key keyboard): press the dead-^ key (any position), then SPACE — the power is created with the empty □ exponent (the OS-emitted literal ^ is swallowed as intent). The seeded state is that landing.',
    envelope: env(pow(sym('a'), null)),
    caret: sl([], 'exp'),
  },
  {
    id: 'V-23',
    rules: ['S-051', 'S-104'],
    category: 'V',
    label: 'the attached unit `50 mm` (render state)',
    stress: 'The converted attached unit: upright label with the tight value spacing (the standing render conventions); the value stays a separately navigable node.',
    envelope: env(unit(num(50), 'mm')),
    caret: tk([], 2), // 4a reseed: the label's in-token end
  },
  {
    id: 'V-24',
    rules: ['T9', 'T7'],
    category: 'V',
    label: 'the general root with an empty □ index (mroot)',
    stress: 'The mroot state: the index slot exists but is empty — it renders the □ index (T7 □-territory); the radicand carries content. Reachable via the ⁿ√ T9 button. Type into the index, navigate radicand↔index (N6).',
    envelope: env({ type: 'root', radicand: num(5), mroot: true }),
    caret: sl([], 'index'),
  },
  {
    id: 'V-25',
    rules: ['T9', 'S-025'],
    category: 'V',
    label: 'the square-root empty template (radicand □)',
    stress: 'The T9 empty-square-root landing state (nothing to grab): the radicand renders □ and the caret sits in it; type into it, navigate out.',
    envelope: env({ type: 'root', radicand: null }),
    caret: sl([], 'radicand'),
  },

  // ——— A: assignment, the `=` key (2026-11-11, rules A1–A7) ———
  {
    id: 'A-01',
    rules: ['A1', 'A6'],
    category: 'A',
    label: 'type `x=5+3` from empty',
    stress: 'The headline assign scenario typed from empty: symbol, `=`, then the RHS row. Watch the `=` split the root row eagerly and the caret land at the RHS start.',
    keys: 'x=5+3',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'A-02',
    rules: ['A1', 'A3'],
    category: 'A',
    label: 'type `=` from empty (the □=□ template)',
    stress: 'The empty-formula `=` press: both slots □, caret in the LHS. Type into the LHS, then into the RHS; BS at the RHS □.',
    keys: '=',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },
  {
    id: 'A-03',
    rules: ['A1', 'A4'],
    category: 'A',
    label: 'mid-row split result `a+b = c` (caret at the RHS start)',
    stress: 'The `a+b|c` + `=` landing: the WHOLE `a+b` is the LHS. Walk lhs↔rhs across the `=` glyph; BS at the RHS start removes the assign and the junction becomes a plain juxtaposition gap (`a+(b c)` adjacent cells, no `+`) — BS at that gap then merges the symbols (`a+bc`) (rec-mwcq61uh-0).',
    envelope: env(asg(op('add', sym('a'), sym('b')), sym('c'))),
    caret: tk(['rhs'], 0),
  },
  {
    id: 'A-04',
    rules: ['A3', 'A5'],
    category: 'A',
    label: '□=□ (both slots empty, caret in the LHS)',
    stress: 'The both-empty assign: □ persists in both slots regardless of caret. Rename the LHS into a symbol (assignment-ness flips live); press `=` again inside a slot (silent no-op); BS at a □.',
    envelope: env(asg(null, null)),
    caret: sl([], 'lhs'),
  },
  {
    id: 'A-05',
    rules: ['A3', 'A4'],
    category: 'A',
    label: '`x = □` (empty RHS, caret at the RHS □)',
    stress: 'The token-end `=` landing: LHS grabbed whole, RHS □. Type the value; BS at the RHS □ takes the A4 glyph rule.',
    envelope: env(asg(sym('x'), null)),
    caret: sl([], 'rhs'),
  },
  {
    id: 'A-06',
    rules: ['A1', 'A4'],
    category: 'A',
    label: 'the split number `12 = 3` (from `12|3` + `=`)',
    stress: 'A number token split mid-token by `=`. BS/Del at the `=` glyph splices the halves back into one number (merge table).',
    envelope: env(asg(num(12), num(3))),
    caret: tk(['rhs'], 0),
  },
  {
    id: 'A-07',
    rules: ['A2', 'A5'],
    category: 'A',
    label: 'multi-node LHS `a+b = 5` (declined evaluation, stored)',
    stress: 'A row LHS is a normal storable state: edit it letter-wise, rename it into a bare symbol (assignment-ness flips declined→live), or break it (live→declined). No dissolve either way.',
    envelope: env(asg(op('add', sym('a'), sym('b')), num(5))),
    caret: rw(['lhs'], 2),
  },
  {
    id: 'A-08',
    rules: ['A5', 'A6'],
    category: 'A',
    label: 'an assign nested in a fraction slot `(a = b)/y`',
    stress: 'The assign inside a structure slot (v2: assign is not a flat row cell): walk → through lhs→rhs→den; `=` inside its slots is a silent no-op; BS from the num slot descends into the lhs.',
    envelope: env(frac(asg(sym('a'), sym('b')), sym('y'))),
    caret: tk(['num', 'lhs'], 0),
  },
  {
    id: 'A-09',
    rules: ['A1', 'A4', 'C1'],
    category: 'A',
    label: 'structure RHS `x = ½` (caret in front of the fraction)',
    stress: 'The `=` with a container RHS: the caret at the RHS start is the slot-boundary flank. Click the `=` glyph halves (lhs end / rhs start); BS at the rhs start splices lhs+rhs into one expr (a plain juxtaposition).',
    envelope: env(asg(sym('x'), frac(num(1), num(2)))),
    caret: { kind: 'node', path: ['rhs'], side: 'left' }, // the slot-boundary flank in front of the fraction
  },
  {
    id: 'A-10',
    rules: ['A1', 'A5', 'S-051'],
    category: 'A',
    label: 'type `5m=` from empty (unit settle, then split — unit LHS)',
    stress: 'The S-051 leave fires on `=`: the `5m` run converts to an attached unit first, then the `=` splits — a unit LHS is DECLINED evaluation but stores and renders.',
    keys: '5m=',
    envelope: EMPTY_ENV,
    caret: EMPTY,
  },

  // ——— G: suggestion band + box (T9 keyboard path) ———
  {
    id: 'G-01',
    rules: ['T9'],
    category: 'G',
    label: 'typed `mm` — multiple matches (units + the demo variables)',
    stress: 'The band opens at the 2nd char with a match count. Tab opens the box; ↑↓ navigate (wrap); Enter/Tab inserts the selected match; Esc dismisses; typing extends the prefix and repaints.',
    envelope: env(sym('mm')),
    caret: tk([], 2),
  },
  {
    id: 'G-02',
    rules: ['T9'],
    category: 'G',
    label: 'typed `phi` — single match (the constant)',
    stress: 'Single match: the band shows the kind pill directly — Tab inserts it in one op (one undo unit) without opening the box.',
    envelope: env(sym('phi')),
    caret: tk([], 3),
  },
  {
    id: 'G-03',
    rules: ['T9', 'S-051'],
    category: 'G',
    label: 'typed `50·mm` — confirming a unit MERGES the value pair',
    stress: 'After a number, the band still opens on the letter run; confirming the `mm` unit merges the [50, mm] pair into unit{50, mm} (like the S-051 settle — no dangling □). The guard runs before the S-051 settle: Tab must not convert the run first. One Ctrl+Z removes the merge whole. Try `mm2`: it inserts pow(unit, 2) — a real superscript.',
    envelope: env(jmp(num(50), sym('mm'))),
    caret: tk([1], 2),
  },
  {
    id: 'G-04',
    rules: ['T9'],
    category: 'G',
    label: 'typed `sq` — the sqrt command (icon entry, shadows the same-named function)',
    stress: 'Commands match by alias and show their icon; Tab → box → Enter inserts the √□ template, caret in the radicand. Also try `frac`, `sub`, `sup`, `root`.',
    envelope: env(sym('sq')),
    caret: tk([], 2),
  },
];
