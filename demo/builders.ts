// Compact node + caret builders for dev-only seed data: the demo case catalog
// (demo/cases.ts) and the replay scenarios (tests/scenarios/). Not part of the
// published package.
//
// Envelope v2: a flat row is ONE expr node whose cells interleave operands with
// glyph cells; nested rows splice flat into the parent (precedence comes from
// mathjs at projection); juxtaposition is plain cell adjacency; a paren pair is
// `(`/`)` glyph cells around the spliced content; a dangling close is a bare
// `)` glyph cell. Structure slots (frac/pow/root/fn args/assign) hold any
// single node — a row, a token, or another structure.

import type { Envelope, ExprGlyph, NodeJson } from '../src/ast/index.js';
import type { Caret, Path, SlotName } from '../src/engine/index.js';

export const num = (value: number, lit?: string): NodeJson =>
  lit === undefined ? { type: 'num', value } : { type: 'num', value, lit };
export const sym = (name: string): NodeJson => ({ type: 'sym', name });
export const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
export const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });

/** The cells a row argument contributes: an expr splices flat, anything else
 *  is one cell, null contributes nothing (expr cells are never null — a
 *  dangling operator is just the trailing glyph cell). */
export const cellsOf = (node: NodeJson | null): NodeJson[] =>
  node === null ? [] : node.type === 'expr' ? node.cells : [node];

const OP_GLYPH: Readonly<Record<string, ExprGlyph>> = { add: '+', subtract: '-', multiply: '*' };

/** An operator row: the args interleaved with the separator glyph cells. */
export const op = (name: string, ...args: (NodeJson | null)[]): NodeJson => {
  if (name === 'unaryMinus') return expr(glyph('-'), ...args.flatMap(cellsOf));
  const cells: NodeJson[] = [];
  args.forEach((arg, i) => {
    if (i > 0) cells.push(glyph(OP_GLYPH[name] ?? '+'));
    cells.push(...cellsOf(arg));
  });
  return expr(...cells);
};

export const fn = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });

/** A paren pair: `(`/`)` glyph cells around the child's spliced cells
 *  (close=false: the dangling open paren). */
export const group = (child: NodeJson | null, close = true): NodeJson =>
  close ? expr(glyph('('), ...cellsOf(child), glyph(')')) : expr(glyph('('), ...cellsOf(child));

/** Juxtaposition: plain cell adjacency (no × glyph). */
export const jmp = (...args: (NodeJson | null)[]): NodeJson => expr(...args.flatMap(cellsOf));

/** A dangling close paren: a bare `)` glyph cell. */
export const fence = (): NodeJson => glyph(')');

export const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });
export const pow = (b: NodeJson | null, e: NodeJson | null): NodeJson => ({ type: 'pow', base: b, exp: e });
export const root = (radicand: NodeJson | null, index?: NodeJson | null): NodeJson =>
  index == null ? { type: 'root', radicand } : { type: 'root', radicand, index };
export const sub = (base: string, s: string): NodeJson => ({ type: 'sub', base, sub: s });
/** A unit label (one identifier token). The number a quantity belongs to is
 *  the cell BESIDE it: `unit(num(230), 'V')` builds the quantity row
 *  `230 V`, and `unit(null, 'V')` the bare label. */
export const unit = (value: NodeJson | null, u: string): NodeJson =>
  value === null ? { type: 'unit', unit: u } : expr(value, { type: 'unit', unit: u });
/** Assignment (the `=` key): lhs/rhs slots, each any single node or null. */
export const asg = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson => ({ type: 'assign', lhs, rhs });

export const EMPTY_ENV: Envelope = { v: 2, root: null };
export const env = (rootNode: NodeJson | null): Envelope => ({ v: 2, root: rootNode });

export const EMPTY: Caret = { kind: 'empty' };
export const nd = (path: Path, side?: 'left' | 'right'): Caret =>
  side === undefined ? { kind: 'node', path } : { kind: 'node', path, side };
export const rw = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
export const sl = (path: Path, slot: SlotName): Caret => ({ kind: 'slot', path, slot });
export const tk = (path: Path, index: number, label?: 'base' | 'sub'): Caret =>
  label === undefined ? { kind: 'token', path, index } : { kind: 'token', path, index, label };
