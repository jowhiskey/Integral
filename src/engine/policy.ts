// The literal typing surface — digit-glue, juxtaposition pairing and the
// structure keys included. The governing principle: a formula row behaves
// like a text editor — a typed token appears at the caret, nothing
// restructures at edit time, and every resulting state is fromJSON-legal
// (storable + renders); evaluation refusals live in the structural gates,
// never here. One typed token = exactly one mechanical op = one log entry;
// typing-run coalescing folds consecutive typed tokens into the open unit.
//
// Station model: every resolvable caret is one of four typing stations —
// a VOID (operand-expected: empty root, empty fixed slot, null args cell —
// also the natural-continue dive of a node caret on an incomplete container),
// a TOKEN (a num/sym at a text offset; a node caret on a leaf reads as the
// token's right edge), a SEAM (an args-row station, the one-station gap),
// or an AFTER station (directly after a complete non-row node — a caret on a
// complete group/fn/frac keeps typing against it as a whole).
//
// Seam adjacency: a typed character lands directly before the
// right-adjacent cell (the one-station gap around a glyph has no glyph
// between it and that cell); gluing crosses glyphs and commas (a letter
// glues into the right token, a digit joins the left symbol's name), while
// juxtaposition — glyph-less adjacency materialized as an implicit-multiply
// pair — bonds the typed token with the closest glyph-free-adjacent cell:
// number/right-side pairs first where both sides are free, the left partner
// at row ends. Juxtaposition never shares an n-ary row with explicit glyphs
// (the mixed-row definition): pairs materialize as their own `implicit`
// subrows nested in the untouched row.
//
// The Space key arms a boundary flag on the caret: the next same-type input
// starts a new node instead of gluing — no visible mark, no tree change, no
// log entry (movement-like state); inside a token it splits it (a forced
// number-number adjacency included, as an editing state: storable, rendered
// with the seam marker, refused at evaluation while it persists).

import type { Envelope, ExprGlyph, NodeJson } from '../ast/json.js';
import { exprSeamIndicesJson, exprUnitTokensJson, type ExprUnitTokenJson } from '../ast/validation.js';
import { defaultStaticVocabulary, isSymNameLegal } from '../ast/vocabulary.js';
import {
  caretResolvesIn,
  isTokenNode,
  nodeAt,
  pathOfRef,
  refOfPath,
  rowArgs,
  slotValue,
  subLabelText,
  tokenText,
  type Caret,
  type Path,
  type Ref,
  type SlotName,
  type SubLabel,
} from './caret.js';
import { EngineError } from './errors.js';
import { reportNoop } from './noop.js';

import {
  refPosition,
  replacePosOfRef,
  containerClosed,
  samePath,
  subLabelShapeOk,
  subOf as subJson,
  subWithLabel,
  symOf as symFromText,
  unitOf as unitJson,
  withRefSet,
} from './internal.js';

import { edgeStation, entryStation, exitStation } from './nav.js';
import {
  applyOp,
  envelopeOf,
  firstEmpty,
  type EditingState,
  type Op,
  type PlaceOp,
  type Position,
} from './ops.js';

/** Row-kind operator glyphs the typing surface inserts literally.
 *  Divide and pow are structure tokens (frac/pow), not row ops. */
export type OperatorFn = 'add' | 'subtract' | 'multiply';

/** Structure-making and special typed tokens. Leaves are separate: a leaf
 *  typed into a VOID fills it mechanically; at TOKEN/SEAM stations the
 *  text rules here handle them. */
export type StructureToken =
  | { readonly t: 'operator'; readonly fn: OperatorFn }
  | { readonly t: 'divide' }
  | { readonly t: 'pow' }
  | { readonly t: 'groupOpen' }
  | { readonly t: 'groupClose' }
  | { readonly t: 'comma' }
  | { readonly t: 'dot' }
  | { readonly t: 'space' }
  | { readonly t: 'assign' };

/** One typed item: a structure token or a leaf value. Leaves are single
 *  characters in practice (the keymap sends one char per key): a leaf num
 *  types as its digits, a leaf sym as its name text. */
export type TypedToken = StructureToken | { readonly t: 'leaf'; readonly node: NodeJson };

// ——— Node JSON helpers (fromJSON gates every produced tree) ———

export const fnJson = (name: string, args: (NodeJson | null)[], close: boolean): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };

/** Clone an fn row with new cells, preserving name/close. */
export function rowClone(kind: NodeJson, cells: readonly (NodeJson | null)[]): NodeJson {
  return fnJson((kind as { name: string }).name, [...cells], (kind as { close?: boolean }).close !== false);
}

/** A num from literal text (digits + one dot; a trailing dot is the
 *  in-progress `dot` state). Null when unrepresentable.
 *
 *  The typed text is KEPT as the node's `lit` whenever the value's canonical
 *  text would render differently: `50.0` and `5.10` keep their fraction
 *  zeros, a literal too long for canonical notation keeps its digits. The
 *  in-token offsets address that text, so a number that regenerated shorter
 *  would place the caret past its own end and swallow the next key — the
 *  reason a typed `50.0` could not be typed at all and a Backspace inside
 *  `0.02` threw. A text that already IS the canonical text carries no `lit`
 *  (every canonical number stays byte-identical on disk). */
export const numFromText = (text: string): NodeJson | null => {
  const dot = text.endsWith('.');
  // A number's text always starts with a digit (the dot key auto-prefixes the
  // zero): a leading-dot remainder reads as `0.<fraction>`.
  const typed = (dot ? text.slice(0, -1) : text).replace(/^\./, '0.');
  if (typed === '') return null;
  const value = Number(typed);
  if (!Number.isFinite(value)) return null;
  const node: { type: 'num'; value: number; dot?: true; lit?: string } = { type: 'num', value };
  if (dot) node.dot = true;
  if (typed !== String(value)) node.lit = typed;
  return node as NodeJson;
};

/** The session's unit name set: the vocabulary the conversion and
 *  fromJSON both gate against — the session's own list, never the
 *  default when a custom vocabulary was opened with. */
export const unitSetOf = (state: EditingState): ReadonlySet<string> =>
  new Set(state.vocabulary?.units ?? defaultStaticVocabulary.units);

/** The session's function name set: the served list a typed symbol run may
 *  reach and a `(`-adjacency may turn into a call — the session's own list,
 *  never the default when a custom vocabulary was opened with. */
export const functionSetOf = (state: EditingState): ReadonlySet<string> =>
  new Set(state.vocabulary?.functions ?? defaultStaticVocabulary.functions);

/** The assign node JSON (lhs/rhs each any single node or null). */
const assignJson = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson =>
  ({ type: 'assign', lhs, rhs }) as NodeJson;

// ——— Positions ———

/** The insert-position a ref addresses (an args cell fills its pending null). */
const posOf = (ref: Ref): Position => refPosition(ref, 'fill');

// ——— Ancestor walks (caret-path prefixes, deepest first) ———

interface Ancestor {
  readonly node: NodeJson;
  readonly path: Path;
}

function* ancestorsOf(env: Envelope, caret: Caret): Generator<Ancestor> {
  const path = caret.kind === 'empty' ? [] : caret.path;
  for (let len = path.length; len >= 0; len -= 1) {
    const node = len === 0 ? env.root : nodeAt(env, path.slice(0, len));
    if (node !== null) yield { node, path: path.slice(0, len) };
  }
}

/** The innermost unclosed open fence to the caret's left: the
 *  deepest fn ancestor carrying close === false. */
function unclosedOf(env: Envelope, caret: Caret): Ancestor | null {
  for (const anc of ancestorsOf(env, caret)) {
    if (anc.node.type === 'fn' && (anc.node as { close?: boolean }).close === false) {
      return anc;
    }
  }
  return null;
}

/** The deepest fn ancestor (commas append to ITS args). */
function nearestFnOf(env: Envelope, caret: Caret): Ancestor | null {
  for (const anc of ancestorsOf(env, caret)) {
    if (anc.node.type === 'fn') return anc;
  }
  return null;
}

// ——— Stations ———

interface TokenStation {
  readonly kind: 'tok';
  readonly node: NodeJson;
  readonly ref: Ref;
  readonly path: Path;
  readonly offset: number;
  /** Which sub label string the caret addresses (present exactly on sub
   *  nodes — the station's text is then that label). */
  readonly label?: SubLabel;
}

interface SeamStation {
  readonly kind: 'seam';
  readonly row: NodeJson;
  readonly path: Path;
  readonly index: number;
  readonly args: readonly (NodeJson | null)[];
}

interface AfterStation {
  readonly kind: 'after';
  readonly node: NodeJson;
  readonly ref: Ref;
  readonly path: Path;
  /** Typing at the LEFT flank wraps the fresh token directly BEFORE the
   *  structure (v2: as the expr's first cell). */
  readonly before?: boolean;
}

interface VoidStation {
  readonly kind: 'void';
  readonly ref: Ref;
  readonly path: Path;
}

type Station = TokenStation | SeamStation | AfterStation | VoidStation;

/** The text a token station addresses: the caret's sub label when the node
 *  is a sub, else the node's own token text. */
const stationText = (station: TokenStation): string =>
  station.label !== undefined ? subLabelText(station.node, station.label) : tokenText(station.node);

/** The juxtapose side a token offset reads as (edge before/after, interior split). */
const juxtaposeSide = (offset: number, len: number): 'before' | 'after' | 'split' =>
  offset === 0 ? 'before' : offset === len ? 'after' : 'split';

function stationOf(env: Envelope, caret: Caret): Station {
  switch (caret.kind) {
    case 'empty':
      return { kind: 'void', ref: { at: 'root' }, path: [] };
    case 'slot':
      return { kind: 'void', ref: { at: 'slot', path: caret.path, slot: caret.slot }, path: caret.path };
    case 'row': {
      const row = nodeAt(env, caret.path) as NodeJson;
      const args = rowArgs(row);
      if (caret.index < args.length && args[caret.index] === null) {
        return { kind: 'void', ref: { at: 'cell', path: caret.path, index: caret.index }, path: caret.path };
      }
      return { kind: 'seam', row, path: caret.path, index: caret.index, args };
    }
    case 'node': {
      const node = nodeAt(env, caret.path) as NodeJson;
      if (caret.side !== undefined) {
        // The flank is a typing station against the structure AS A WHOLE —
        // a typed token wraps directly adjacent (before/after per the
        // side); the void natural-continue never applies through a flank
        // (the side field wins).
        return {
          kind: 'after',
          node,
          ref: refOfPath(caret.path),
          path: caret.path,
          before: caret.side === 'left',
        };
      }
      if (isTokenNode(node)) {
        return { kind: 'tok', node, ref: refOfPath(caret.path), path: caret.path, offset: tokenText(node).length };
      }
      const empty = firstEmpty(node);
      if (empty !== null) {
        // Natural continue: typing at a container with a pending
        // slot/cell continues inside it.
        return 'slot' in empty
          ? { kind: 'void', ref: { at: 'slot', path: caret.path, slot: empty.slot }, path: caret.path }
          : { kind: 'void', ref: { at: 'cell', path: caret.path, index: empty.index }, path: caret.path };
      }
      if (node.type === 'fn' || node.type === 'expr') {
        // An expr's cells are never null, so a node caret on the expr itself
        // always reads as the row's END seam.
        return { kind: 'seam', row: node, path: caret.path, index: rowArgs(node).length, args: rowArgs(node) };
      }
      return { kind: 'after', node, ref: refOfPath(caret.path), path: caret.path };
    }
    case 'token':
      return {
        kind: 'tok',
        node: nodeAt(env, caret.path) as NodeJson,
        ref: refOfPath(caret.path),
        path: caret.path,
        offset: caret.index,
        ...(caret.label !== undefined ? { label: caret.label } : {}),
      };
  }
}

// ——— Fn fence pairing: the paren-highlight matcher for fn containers ———
//
// Pure read-only matchers over the envelope — no DOM, no state change, no log
// entry. The editor resolves the glyph pair these return for the caret paint
// and the hover wash. (v2: groups and fence tokens are gone; the fn's own
// parens plus the expr paren glyph cells — parenPartnerOf/parenAtCaret below —
// are the only fence glyphs left.)

/** Which edge of an fn: its open paren or its close paren. */
export type FenceSide = 'open' | 'close';

/** A fence glyph addressed by owning node path + side — the same key shape
 *  the editor's fenceGlyphs element map carries. */
export interface FenceRef {
  readonly path: Path;
  readonly side: FenceSide;
}

/** The partner glyph of the fn's fence at `path`/`side`, or null when the
 *  side renders no glyph (a close side on a close:false fn). */
export function fencePartnerOf(env: Envelope, path: Path, side: FenceSide): FenceRef | null {
  const node = nodeAt(env, path);
  if (node === null || node.type !== 'fn') return null;
  if (side === 'open') return containerClosed(node) ? { path, side: 'close' } : null;
  return containerClosed(node) ? { path, side: 'open' } : null;
}

/** The fn fence glyph the caret touches: when parens touch both sides of
 *  the caret the RIGHT one wins; with no paren on the right, the left one
 *  counts. Expr paren glyph cells resolve through parenAtCaret (checked
 *  first by the caller). */
export function fenceAtCaret(env: Envelope, caret: Caret): FenceRef | null {
  if (caret.kind !== 'node' && caret.kind !== 'row' && caret.kind !== 'token') return null;
  const path = caret.path;
  const node = nodeAt(env, path);
  if (node === null) return null;
  if (caret.kind === 'node') {
    // a side-less node caret on the fn reads as its right edge; a flank side
    // addresses that side's glyph directly
    if (node.type !== 'fn') return null;
    if (caret.side === 'left') return containerClosed(node) ? { path, side: 'open' } : null;
    return containerClosed(node) ? { path, side: 'close' } : null;
  }
  // a row caret on the fn's args row: the ends touch the fn's own fences
  if (caret.kind === 'row' && node.type === 'fn') {
    const args = rowArgs(node);
    if (caret.index === 0) return containerClosed(node) ? { path, side: 'open' } : null;
    if (caret.index >= args.length) return containerClosed(node) ? { path, side: 'close' } : null;
    return null;
  }
  // a token caret: the cell's edges touch the row's fences at the row ends only
  if (caret.kind === 'token') {
    const ref = refOfPath(path);
    if (ref.at !== 'cell') return null;
    const row = nodeAt(env, ref.path);
    if (row === null || row.type !== 'fn' || !containerClosed(row)) return null;
    const len = tokenText(node).length;
    if (ref.index === 0 && caret.index === 0) return { path: ref.path, side: 'open' };
    if (ref.index === rowArgs(row).length - 1 && caret.index === len) return { path: ref.path, side: 'close' };
  }
  return null;
}

// ——— Expr paren pairing + seam: cell-ref matchers ———
//
// Pure read-only matchers over the envelope — no DOM, no state change, no log
// entry. Paren pairing is a LOCAL stack-scan per expr (multiple pairs per expr
// fine; cross-expr parens never match — both sides unbalanced resolve to
// null). The seam is not a typing state — it is rendered FROM THE GATE
// (exprSeamIndices) wherever two operand units sit adjacent illegally; fences
// never seam. The editor's paint/hover consumes these exactly like
// fencePartnerOf/fenceAtCaret.

/** The expr row the caret DIRECTLY addresses (its cells / row / a glyph
 *  cell), or null when the caret is outside any expr or nested deeper
 *  inside a structure cell of one (those keep the non-expr readings). */
function exprRowAt(env: Envelope, caret: Caret): Path | null {
  switch (caret.kind) {
    case 'row':
      return nodeAt(env, caret.path)?.type === 'expr' ? caret.path : null;
    case 'node': {
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      if (node.type === 'expr') return caret.path;
      // Any cell of an expr (glyph, token, structure: a flank/node caret
      // standing on a cell also types into the flat row).
      const ref = refOfPath(caret.path);
      if (ref.at === 'cell' && nodeAt(env, ref.path)?.type === 'expr') return ref.path;
      return null;
    }
    case 'token': {
      if (caret.label !== undefined) return null;
      const ref = refOfPath(caret.path);
      return ref.at === 'cell' && nodeAt(env, ref.path)?.type === 'expr' ? ref.path : null;
    }
    default:
      return null;
  }
}

/** The partner glyph cell of the paren at `path` (a '(' or ')' glyph cell of
 *  an expr), via a LOCAL stack-scan inside that one expr. Null when `path` is
 *  not a fence glyph cell of an expr, or its paren is unmatched (dangling
 *  parens get no paint). */
export function parenPartnerOf(env: Envelope, path: Path): Path | null {
  const ref = refOfPath(path);
  if (ref.at !== 'cell') return null;
  const expr = nodeAt(env, ref.path);
  if (expr === null || expr.type !== 'expr') return null;
  const cells = rowArgs(expr);
  const cell = cells[ref.index];
  if (cell === null || cell.type !== 'glyph') return null;
  const g = (cell as { glyph: string }).glyph;
  const step = (c: NodeJson | null): number => {
    if (c === null || c.type !== 'glyph') return 0;
    const gg = (c as { glyph: string }).glyph;
    return gg === '(' ? 1 : gg === ')' ? -1 : 0;
  };
  if (g === '(') {
    let depth = 0;
    for (let j = ref.index; j < cells.length; j += 1) {
      depth += step(cells[j]);
      if (depth === 0 && j > ref.index) return [...ref.path, j];
    }
    return null;
  }
  if (g === ')') {
    let depth = 0;
    for (let j = ref.index; j >= 0; j -= 1) {
      depth -= step(cells[j]);
      if (depth === 0 && j < ref.index) return [...ref.path, j];
    }
    return null;
  }
  return null;
}

/** The paren glyph cell the caret touches (the expr analog of fenceAtCaret):
 *  right side wins when parens touch both sides; a node caret standing on a
 *  glyph cell touches that glyph itself. Null when no fence glyph cell is
 *  adjacent — a dangling touch still resolves here, parenPartnerOf decides the
 *  paint (null = no paint). */
export function parenAtCaret(env: Envelope, caret: Caret): Path | null {
  if (caret.kind === 'node') {
    const node = nodeAt(env, caret.path);
    if (node !== null && node.type === 'glyph') return caret.path;
  }
  const exprPath = exprRowAt(env, caret);
  if (exprPath === null) return null;
  const cells = rowArgs(nodeAt(env, exprPath) as NodeJson);
  const fenceAt = (i: number): Path | null => {
    const c = i >= 0 && i < cells.length ? cells[i] : null;
    if (c === null || c.type !== 'glyph') return null;
    const g = (c as { glyph: string }).glyph;
    return g === '(' || g === ')' ? [...exprPath, i] : null;
  };
  switch (caret.kind) {
    case 'row':
      return fenceAt(caret.index) ?? fenceAt(caret.index - 1);
    case 'token': {
      const ref = refOfPath(caret.path);
      if (ref.at !== 'cell' || !samePath(ref.path, exprPath)) return null;
      const node = nodeAt(env, caret.path) as NodeJson;
      const len = tokenText(node).length;
      if (caret.index === 0) return fenceAt(ref.index - 1);
      if (caret.index === len) return fenceAt(ref.index + 1);
      return null;
    }
    default:
      return null;
  }
}

/** The illegal-juxtaposition seam indices of the expr at `exprPath` — the
 *  gate's own pairwise check per boundary, computed on the raw cells
 *  (ast/validation.ts exprSeamIndicesJson). The editor renders the seam
 *  markers at exactly these indices. Null when `exprPath` is not an
 *  expr. */
export function exprSeamIndices(env: Envelope, exprPath: Path): readonly number[] | null {
  const node = nodeAt(env, exprPath);
  if (node === null || node.type !== 'expr') return null;
  return exprSeamIndicesJson((node as { cells: unknown[] }).cells);
}

// ——— Dispatch context and emission helpers ———

interface Ctx {
  readonly env: Envelope;
  readonly state: EditingState;
  readonly caret: Caret;
  readonly flagged: boolean;
  /** The controller asked for typing-run coalescing (the last action was
   *  typing and this token is typing-class). Structural emissions (the
   *  function conversion) pass `structural` and split the run regardless —
   *  the `(`-press + conversion is its own unit. */
  readonly coalesce: boolean;
}

const armed = (ctx: Ctx): EditingState =>
  ({ ...ctx.state, caret: { ...ctx.caret, boundary: true } as Caret });

const apply1 = (ctx: Ctx, op: Op, opts: { readonly structural?: boolean } = {}): EditingState =>
  applyOp(ctx.state, op, { extendOpenUnit: ctx.coalesce && opts.structural !== true });

const place = (
  ctx: Ctx,
  node: NodeJson | null,
  at: Position,
  to: Caret,
  opts?: { readonly structural?: boolean },
): EditingState => {
  // The mroot □-index flag-drop: filling an mroot's empty □ index slot drops
  // the `mroot: true` flag — the flag marks the EMPTY index only and
  // fromJSON rejects it combined with content. The slot fill becomes a
  // whole-owner replace without the flag; the tree shape at the index path
  // is unchanged, so the op's `to` caret resolves as-is.
  if (at.at === 'slot' && at.slot === 'index' && node !== null) {
    const owner = nodeAt(ctx.env, at.path);
    if (owner !== null && owner.type === 'root' && (owner as { mroot?: boolean }).mroot === true) {
      const rebuilt = { ...(owner as unknown as Record<string, unknown>) };
      delete rebuilt.mroot;
      rebuilt.index = node;
      return applyPlace(ctx, { op: 'place', node: rebuilt as NodeJson, at: replacePosOfRef(refOfPath(at.path)), to }, opts);
    }
  }
  return applyPlace(ctx, { op: 'place', node, at, to }, opts);
};

/** place through the reducer, with the pow-base backstop folded in: an op
 *  that would produce an unfenced multi-unit pow base is a defined silent
 *  no-op here (the same state object back, nothing logged) — the reducer's
 *  EngineError('contract-rejected') is caught; every other error propagates. */
const applyPlace = (
  ctx: Ctx,
  op: PlaceOp,
  opts?: { readonly structural?: boolean },
): EditingState => {
  try {
    return apply1(ctx, op, opts);
  } catch (e) {
    if (e instanceof EngineError && e.code === 'contract-rejected') {
      reportNoop('gate', 'contract-rejected'); // swallow point: classified for observers
      return ctx.state;
    }
    throw e;
  }
};

/** The in-token end state of a freshly typed leaf token — typing never
 *  leaves a whole-node caret on the fresh token (the state that painted
 *  at the element's left edge). Non-text leaves keep the node caret. */
function tokenEndCaret(path: Path, node: NodeJson): Caret {
  if (isTokenNode(node)) return { kind: 'token', path, index: tokenText(node).length };
  return { kind: 'node', path };
}

// ——— v2 juxtaposition: the pair is ONE expr ———

/** The juxtaposition pair as one expr node with two cells. */
const exprPair = (a: NodeJson, b: NodeJson): NodeJson => ({ type: 'expr', cells: [a, b] }) as NodeJson;

/** The caret for a freshly juxtaposed token inside the wrapping expr: inside
 *  a `0.` number after its dot, at a fresh subscript's base label, the row
 *  seam behind a fresh glyph cell, else the IN-TOKEN end of the inserted
 *  token. */
function pairCaret(base: Path, cell: number, newTok: NodeJson): Caret {
  if (newTok.type === 'num' && (newTok as { dot?: boolean }).dot === true) {
    return { kind: 'token', path: [...base, cell], index: 2 };
  }
  if (newTok.type === 'sub') {
    return { kind: 'token', path: [...base, cell], index: 0, label: 'base' };
  }
  if (newTok.type === 'glyph') {
    return { kind: 'row', path: base, index: cell + 1 };
  }
  return { kind: 'token', path: [...base, cell], index: tokenText(newTok).length };
}

/** A leaf typed into a VOID station fills it mechanically, caret at the
 *  fresh token's end. (The void intercept wraps leaves in an expr first,
 *  so this is the bare-fill backstop.) */
const voidPlace = (ctx: Ctx, station: VoidStation, payload: NodeJson): EditingState =>
  place(ctx, payload, posOf(station.ref), tokenEndCaret(pathOfRef(station.ref), payload));

/** Pair the station's node with a freshly typed token, wrapped in ONE expr
 *  (v2): the ordinary after-station pairs node→token (caret on the fresh
 *  token, cell 1); the LEFT flank pairs token→node (caret on the fresh
 *  token, cell 0). */
function pairAgainst(
  ctx: Ctx,
  station: { readonly node: NodeJson; readonly ref: Ref; readonly before?: boolean },
  newTok: NodeJson,
  caretAt: (cell: number) => Caret,
): EditingState {
  const at = replacePosOfRef(station.ref);
  return station.before
    ? place(ctx, exprPair(newTok, station.node), at, caretAt(0))
    : place(ctx, exprPair(station.node, newTok), at, caretAt(1));
}

/** Juxtapose `newTok` against the token station's node — before, after, or
 *  as the flat interior split — all wrapped in ONE expr (v2: no implicit
 *  rows, no pending nulls). */
function juxtaposeToken(ctx: Ctx, station: TokenStation, newTok: NodeJson, side: 'before' | 'after' | 'split'): EditingState {
  const { node, ref, offset } = station;
  const text = stationText(station);
  const base = pathOfRef(ref);
  if (side === 'split' && offset > 0 && offset < text.length) {
    const split = tokenSplitAt(node, text, offset);
    if (split === null) return ctx.state;
    const { left, right } = split;
    return place(ctx, { type: 'expr', cells: [left, newTok, right] } as NodeJson, replacePosOfRef(ref), pairCaret(base, 1, newTok));
  }
  const after = side === 'after' || (side === 'split' && offset === text.length);
  if (after) {
    return place(ctx, exprPair(node, newTok), replacePosOfRef(ref), pairCaret(base, 1, newTok));
  }
  return place(ctx, exprPair(newTok, node), replacePosOfRef(ref), pairCaret(base, 0, newTok));
}

/** One half of a split num/sym token text; null when unrepresentable. */
const tokenHalf = (node: NodeJson, s: string): NodeJson | null =>
  node.type === 'sym' ? symFromText(s) : numFromText(s);

/** Split a token's text at `offset` into its two representable halves: both
 *  must be representable, else null (the caller's defined no-op). `half` is
 *  tokenHalf for a bare token, exprTokenHalf for an expr cell. */
function tokenSplitAt(
  node: NodeJson,
  text: string,
  offset: number,
  half: (n: NodeJson, s: string) => NodeJson | null = tokenHalf,
): { readonly left: NodeJson; readonly right: NodeJson } | null {
  const left = half(node, text.slice(0, offset));
  const right = half(node, text.slice(offset));
  return left === null || right === null ? null : { left, right };
}

/** One half of a split EXPR token cell: a sym half must keep the identifier
 *  shape — a digit-leading half (`b2` split at offset 1) reads as a number
 *  cell instead; anything else unrepresentable refuses. */
const exprTokenHalf = (node: NodeJson, s: string): NodeJson | null => {
  if (node.type !== 'sym') return tokenHalf(node, s);
  if (isSymNameLegal(s)) return symFromText(s);
  return /^\d+$/.test(s) ? { type: 'num', value: Number(s) } as NodeJson : null;
};

/** tokenSplitAt with the expr-cell half rule (used by the expr assign key). */
function exprTokenSplitAt(node: NodeJson, text: string, offset: number): { left: NodeJson | null; right: NodeJson | null } | null {
  if (node.type === 'unit' || node.type === 'sub') {
    if (offset === 0) return { left: null, right: node };
    if (offset === text.length) return { left: node, right: null };
    return null; // interior label offset: silent no-op
  }
  const left = offset > 0 ? exprTokenHalf(node, text.slice(0, offset)) : null;
  const right = offset < text.length ? exprTokenHalf(node, text.slice(offset)) : null;
  if ((offset > 0 && left === null) || (offset < text.length && right === null)) return null;
  return { left, right };
}

// ——— fn-row seams: delegate into the adjacent expr arg, else splice a fresh
//      expr-wrapped arg cell (v2 — the args are exprs or pending nulls) ———

/** The expr arg adjacent to an fn-row seam (left at the row end preferred),
 *  as the flat-row target with its edge seam, or null. */
function fnSeamExprTarget(station: SeamStation): { readonly exprPath: Path; readonly index: number } | null {
  if (station.row.type !== 'fn') return null;
  const args = station.args;
  const left = station.index > 0 ? args[station.index - 1] : null;
  if (left !== null && left.type === 'expr') {
    return { exprPath: [...station.path, station.index - 1], index: rowArgs(left).length };
  }
  const right = station.index < args.length ? args[station.index] : null;
  if (right !== null && right.type === 'expr') {
    return { exprPath: [...station.path, station.index], index: 0 };
  }
  return null;
}

/** A typed token at an fn-row seam with an adjacent expr arg: the arg's flat
 *  row absorbs it at its edge (the seam's own index inside that expr). */
function fnSeamType(ctx: Ctx, station: SeamStation, token: TypedToken): EditingState | null {
  const target = fnSeamExprTarget(station);
  if (target === null) return null;
  const exprNode = nodeAt(ctx.env, target.exprPath) as NodeJson;
  return exprTypeToken(ctx, target.exprPath, {
    kind: 'seam',
    row: exprNode,
    path: target.exprPath,
    index: target.index,
    args: rowArgs(exprNode),
  }, token);
}

/** Splice a fresh cell (wrapped in one expr) as a new arg cell at the seam. */
function fnSeamSplice(ctx: Ctx, station: SeamStation, cell: NodeJson): EditingState {
  const wrapped = { type: 'expr', cells: [cell] } as NodeJson;
  const to: Caret = cell.type === 'glyph'
    ? { kind: 'row', path: station.path, index: station.index + 1 }
    : tokenEndCaret([...station.path, station.index, 0], cell);
  return place(ctx, wrapped, { at: 'row', path: station.path, index: station.index }, to);
}

// ——— Unit label runs on a standalone unit (v2 reversion) ———

/** A standalone unit's grown label: a still-known run stays attached; an
 *  unknown run reverts to the flat [value, sym] cells wrapped in ONE expr
 *  (v2); a valueless unit's unknown run reverts to a bare sym in place. */
function unitGrowV2(
  ctx: Ctx,
  target: { readonly node: NodeJson | null; readonly path: Path },
  grown: string,
  toKept: Caret,
  toReverted: Caret,
): EditingState {
  const value = (target.node as { value: NodeJson | null }).value;
  if (unitSetOf(ctx.state).has(grown)) {
    return place(ctx, unitJson(value, grown), replacePosOfRef(refOfPath(target.path)), toKept);
  }
  if (value === null) {
    if (!isSymNameLegal(grown)) return ctx.state;
    return place(ctx, symFromText(grown), replacePosOfRef(refOfPath(target.path)), toKept);
  }
  if (!isSymNameLegal(grown)) return ctx.state;
  return place(ctx, exprPair(value, symFromText(grown)), replacePosOfRef(refOfPath(target.path)), toReverted);
}

// ——— The non-expr typing surface (v2: stations outside expr rows are voids,
//      fn-row seams, bare seeded tokens, and whole-structure flanks) ———

function nonExprLeaf(ctx: Ctx, station: Station, tok: NodeJson, text: string): EditingState {
  switch (station.kind) {
    case 'void':
      return voidPlace(ctx, station, tok);
    case 'tok': {
      const { node, ref, offset } = station;
      const label = stationText(station);
      if (node.type === 'sym' && tok.type === 'sym' && !ctx.flagged) {
        return place(ctx, symFromText(label.slice(0, offset) + text + label.slice(offset)), replacePosOfRef(ref), {
          kind: 'token', path: station.path, index: offset + text.length,
        });
      }
      if (node.type === 'num' && tok.type === 'num' && !ctx.flagged) {
        const next = numFromText(label.slice(0, offset) + text + label.slice(offset));
        if (next !== null) {
          return place(ctx, next, replacePosOfRef(ref), { kind: 'token', path: station.path, index: offset + text.length });
        }
        return ctx.state;
      }
      if (node.type === 'unit' && !ctx.flagged) {
        const grown = label.slice(0, offset) + text + label.slice(offset);
        return unitGrowV2(ctx, { node, path: station.path }, grown, {
          kind: 'token', path: station.path, index: offset + text.length,
        }, {
          kind: 'token', path: [...pathOfRef(ref), 1], index: offset + text.length,
        });
      }
      if (node.type === 'sub' && !ctx.flagged && station.label !== undefined) {
        const grown = label.slice(0, offset) + text + label.slice(offset);
        if (subLabelShapeOk(station.label, grown)) {
          return place(ctx, subWithLabel(node, station.label, grown), replacePosOfRef(ref), {
            kind: 'token', path: station.path, index: offset + text.length, label: station.label,
          });
        }
        return ctx.state;
      }
      return juxtaposeToken(ctx, station, tok, juxtaposeSide(offset, label.length));
    }
    case 'after':
      return pairAgainst(ctx, station, tok, (cell) => tokenEndCaret([...pathOfRef(station.ref), cell], tok));
    case 'seam': {
      const delegated = fnSeamType(ctx, station, { t: 'leaf', node: tok });
      if (delegated !== null) return delegated;
      return fnSeamSplice(ctx, station, tok);
    }
  }
}

/** The dot key outside exprs (`0.` birth / decimal join). */
function nonExprDot(ctx: Ctx, station: Station): EditingState {
  const dotted = numFromText('0.');
  if (dotted === null) return ctx.state;
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    const text = stationText(station);
    if (node.type === 'num' && !ctx.flagged) {
      if (text.includes('.')) return ctx.state; // second dot: silent no-op
      const next = numFromText(text.slice(0, offset) + '.' + text.slice(offset));
      if (next === null) return ctx.state;
      return place(ctx, next, replacePosOfRef(ref), { kind: 'token', path: station.path, index: offset + 1 });
    }
    if (node.type === 'unit' && !ctx.flagged && (offset === 0 || offset === text.length)) {
      const value = slotValue(node, 'value');
      if (value !== null && value.type === 'num' && !tokenText(value).includes('.')) {
        const joined = numFromText(tokenText(value) + '.');
        if (joined !== null) {
          return place(ctx, unitJson(joined, text), replacePosOfRef(ref), {
            kind: 'token', path: [...pathOfRef(ref), 'value'], index: tokenText(joined).length,
          });
        }
      }
    }
    return juxtaposeToken(ctx, station, dotted, juxtaposeSide(offset, text.length));
  }
  return nonExprLeaf(ctx, station, dotted, '0');
}

/** A glyph token (operator / paren) outside exprs: splices into the wrapping
 *  expr at the station's edge; an interior token offset splits the token
 *  around the glyph cell. */
function nonExprGlyph(ctx: Ctx, station: Station, glyph: ExprGlyph): EditingState {
  const cell = glyphJson(glyph);
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    const text = stationText(station);
    if (offset > 0 && offset < text.length) {
      const split = tokenSplitAt(node, text, offset);
      if (split === null) return ctx.state;
      return place(ctx, { type: 'expr', cells: [split.left, cell, split.right] } as NodeJson, replacePosOfRef(ref), {
        kind: 'row', path: pathOfRef(ref), index: 2,
      });
    }
    return juxtaposeToken(ctx, station, cell, juxtaposeSide(offset, text.length));
  }
  if (station.kind === 'seam') {
    const delegated = fnSeamType(ctx, station, glyphTokenOf(glyph));
    if (delegated !== null) return delegated;
    return fnSeamSplice(ctx, station, cell);
  }
  if (station.kind === 'after') {
    return pairAgainst(ctx, station, cell, (c) => ({ kind: 'row', path: pathOfRef(station.ref), index: c + 1 }));
  }
  return voidPlace(ctx, station, cell); // unreachable post-intercept (voids wrap glyphs)
}

/** The typed token for a glyph cell, for fn-seam delegation. */
function glyphTokenOf(glyph: ExprGlyph): TypedToken {
  switch (glyph) {
    case '+': return { t: 'operator', fn: 'add' };
    case '-': return { t: 'operator', fn: 'subtract' };
    case '*': return { t: 'operator', fn: 'multiply' };
    case '(': return { t: 'groupOpen' };
    case ')': return { t: 'groupClose' };
    default: return { t: 'leaf', node: glyphJson(glyph) };
  }
}

// ——— Outside exprs: seeded bare symbols / structure flanks ———

/** The typing-layer symbol gate: the contract's flat-name rule PLUS the served
 *  function names. A function name must be typeable letter by letter — the
 *  paren conversion is what turns it into a call, so refusing the run would
 *  leave that conversion unreachable. Only the TYPING layer widens: the
 *  vocabulary/unit gates keep `isSymNameLegal` (a unit named `sin` stays
 *  illegal), and constants stay refused (`pi` is never a typed symbol). */
const legalTypedSym = (state: EditingState, name: string): boolean =>
  isSymNameLegal(name) || functionSetOf(state).has(name);

/** The paren-conversion of a known-function symbol head into the atomic fn
 *  (caret in the first □ argument); structural: its own undo unit. Content
 *  right of the caret: the head arrives BARE — an EMPTY argument row, no □ —
 *  with the caret at its single seam, the row's gap after the head (T5, the
 *  same shape the expr path mints for an authored head). */
function convertHead(ctx: Ctx, node: NodeJson, path: Path, ref: Ref): EditingState {
  const bareAt = ref.at === 'cell' && contentRightOf(ctx.env, ref) ? ref : null;
  return place(
    ctx,
    fnJson(tokenText(node), bareAt === null ? [null] : [], bareAt === null),
    replacePosOfRef(ref),
    bareAt === null ? { kind: 'row', path, index: 0 } : foldedCaret(bareAt.path, bareAt.index),
    { structural: true },
  );
}

/** The auto closing fence is added ONLY when no elements stand to the
 *  right of the caret (content right of the symbol inside its fn row). */
function contentRightOf(env: Envelope, ref: Ref): boolean {
  if (ref.at !== 'cell') return false;
  const row = nodeAt(env, ref.path);
  if (row === null || row.type !== 'fn') return false;
  return rowArgs(row).slice(ref.index + 1).some((cell) => cell !== null);
}

/** `(` outside an expr: head conversion for a known-function symbol, else
 *  the ordinary `(` glyph cell (v2: no group is created — parens are flat
 *  glyph cells). */
function nonExprOpen(ctx: Ctx, station: Station): EditingState {
  if (station.kind === 'tok' && station.node.type === 'sym' && functionSetOf(ctx.state).has(tokenText(station.node))) {
    return convertHead(ctx, station.node, station.path, station.ref);
  }
  return nonExprGlyph(ctx, station, '(');
}

/** Close the unclosed fn at cell `headIndex` of the row at `rowPath`: the
 *  cells standing between the call's open paren and the fence point become
 *  its argument (what a later `)` fences in), the fn closes, and the caret
 *  lands directly after the completed call. One place op = one undo unit. */
function fenceCall(ctx: Ctx, rowPath: Path, headIndex: number, fenceIndex: number): EditingState {
  const cells = rowArgs(nodeAt(ctx.env, rowPath) as NodeJson);
  const head = cells[headIndex] as NodeJson & { name: string };
  const span = spanArgs(cells.slice(headIndex + 1, fenceIndex));
  // The span fills the call's LAST argument slot: a pending □ takes the span's
  // first segment whole. A FILLED slot continues with it only when the join
  // reads as one expression there (the gate's own pairwise check — `2x` joins,
  // `23` does not): a typed fence never mints a refused juxtaposition, the
  // segment becomes a NEW argument instead (`sin(2|3` + `)` → `sin(2,3)`).
  const open = [...rowArgs(head)];
  const last = open.length === 0 ? null : open[open.length - 1];
  const held = argCells(last);
  const args =
    last !== null && !joinsCleanly(held, span[0])
      ? [...open, ...span.map(exprWrap)]
      : [...open.slice(0, -1), exprWrap([...held, ...span[0]]), ...span.slice(1).map(exprWrap)];
  const closed = fnJson(head.name, args, true);
  const row = { type: 'expr', cells: [...cells.slice(0, headIndex), closed, ...cells.slice(fenceIndex)] } as NodeJson;
  const to: Caret = { kind: 'row', path: rowPath, index: headIndex + 1 };
  return place(ctx, row, replacePosOfRef(refOfPath(rowPath)), to);
}

/** Close an unclosed fn whose owner is not a row cell (root or a fixed slot):
 *  nothing stands beside it to fence, so only its own close fence flips. */
function fenceInPlace(ctx: Ctx, target: Ancestor): EditingState {
  const args = rowArgs(target.node);
  // A bare head closes on ONE □ argument, never on an EMPTY args row: `sin()` is
  // the one shape the projection gate calls evaluable while the evaluator throws
  // on it, and it is no state T5 admits. Every other closer writes the same □.
  const rebuilt = fnJson((target.node as { name: string }).name, args.length === 0 ? [null] : args, true);
  const ref = refOfPath(target.path);
  const after = withRefSet(ctx.env, ref, rebuilt);
  // The retyped close paren lands the caret immediately after the completed
  // fn — its RIGHT FLANK station, INSIDE the enclosing structure, never
  // right of the whole structure.
  const to =
    edgeStation(after, target.path, 'right') ??
    exitStation(after, target.path, 'right') ??
    { kind: 'node', path: target.path };
  return place(ctx, rebuilt, replacePosOfRef(ref), to);
}

/** The station directly after the call at `fnPath`, inside its own row. */
function afterCall(env: Envelope, fnPath: Path): Caret {
  const ref = refOfPath(fnPath);
  if (ref.at === 'cell') return { kind: 'row', path: ref.path, index: ref.index + 1 };
  return edgeStation(env, fnPath, 'right') ?? exitStation(env, fnPath, 'right') ?? { kind: 'node', path: fnPath };
}

/** The call a typed `)` completes, and the content that `)` fences: the
 *  innermost unclosed fn to the caret's left — an ANCESTOR (the caret inside
 *  the call) or a sibling cell left of the caret's seam in its row. A call that
 *  is already CLOSED has nothing to fence: the `)` leashes nothing, so it
 *  leaves the call (caret directly after it) rather than becoming a glyph cell
 *  inside the argument. Null when no call stands around the caret: the `)` is
 *  then an ordinary glyph cell. */
function closeFence(ctx: Ctx): EditingState | null {
  // A `(` glyph standing open in the caret's OWN row takes the `)` first: the
  // typed paren pairs with the glyph, whatever call surrounds it.
  if (openGlyphLeft(ctx.env, ctx.caret)) return null;
  // A bare head standing as a direct cell of the caret's own args row is the
  // innermost open fence there, and its single station is that row's gap after
  // it — the one the caret occupies. A `)` typed on it closes the call on an
  // EMPTY first argument, the arguments right of it staying outside (T5: the
  // fence point is the caret; an args row holds no glyph to pair with).
  const authored = closeAuthoredHead(ctx);
  if (authored !== null) return authored;
  const ancestor = unclosedOf(ctx.env, ctx.caret);
  if (ancestor !== null) {
    const ref = refOfPath(ancestor.path);
    const row = ref.at === 'cell' ? nodeAt(ctx.env, ref.path) : null;
    if (ref.at !== 'cell' || row === null || row.type !== 'expr') return fenceInPlace(ctx, ancestor);
    return fenceCall(ctx, ref.path, ref.index, rowArgs(row).length);
  }
  const rowPath = exprRowAt(ctx.env, ctx.caret);
  if (rowPath !== null) {
    const cells = rowArgs(nodeAt(ctx.env, rowPath) as NodeJson);
    const fence = exprSeamOfStation(stationOf(ctx.env, ctx.caret), rowPath, cells.length);
    if (fence !== null) {
      for (let i = fence - 1; i >= 0; i -= 1) {
        const cell = cells[i];
        if (cell === null || cell.type !== 'fn' || containerClosed(cell)) continue;
        // The fence point IS the caret, always: a `)` at the head's own seam
        // fences nothing and closes the call on an empty first argument, the
        // content right of the head staying outside it. To fence that content
        // the caret stands after it first — the glyph inserts where the caret is.
        return fenceCall(ctx, rowPath, i, fence);
      }
    }
  }
  // A call that is already closed re-fences at the CARET: what stands between
  // the head and the caret becomes its argument, the tail spills out, the old
  // close dangles as its own `)` glyph. With nothing to split at (or nothing
  // to spill) the `)` closes nothing new and only the caret leaves the call.
  const closed = nearestFnOf(ctx.env, ctx.caret);
  if (closed !== null && insideCall(ctx.caret, closed.path)) {
    return refenceClosedCall(ctx, closed) ?? { ...ctx.state, caret: afterCall(ctx.env, closed.path) };
  }
  return null;
}

/** The `)` typed on an authored head's single station: a `close:false` head
 *  sitting as a direct cell of the caret's own args row — the shape the `(`
 *  press mints outside expr rows (T10). Arguments right of the head stay
 *  siblings of the call it closes; the caret does not move, since it already
 *  stands directly after the completed call. Null when no bare head stands
 *  left of the caret in its own row. */
function closeAuthoredHead(ctx: Ctx): EditingState | null {
  if (ctx.caret.kind !== 'row') return null;
  const owner = nodeAt(ctx.env, ctx.caret.path);
  if (owner === null || owner.type !== 'fn') return null;
  const args = rowArgs(owner);
  const at = ctx.caret.index - 1;
  const head = args[at];
  if (head === null || head === undefined || head.type !== 'fn' || containerClosed(head)) return null;
  if (rowArgs(head).length !== 0) return null; // a bare head only: an unclosed call owns no arguments
  const next = [...args];
  next[at] = fnJson((head as { name: string }).name, [null], true);
  return place(ctx, rowClone(owner, next), replacePosOfRef(refOfPath(ctx.caret.path)), ctx.caret, {
    structural: true,
  });
}

/** Re-fence a call that is ALREADY closed at the caret (T5): the argument
 *  becomes the cells between the head and the caret, the tail spills out as
 *  the call's following cells, and the old close becomes a dangling `)` glyph
 *  after it — never a second close, never a glyph cell inside the argument,
 *  never a jump past the call. Null when the caret reads as no seam of the
 *  call's own arguments (a caret buried in a structure there splits nothing, a
 *  caret between two arguments of the call includes no flat row at all, and a
 *  call that is itself an argument of another call has no expr row to spill
 *  into) and when no tail spills (the typed `)` then closes nothing new). */
function refenceClosedCall(ctx: Ctx, call: Ancestor): EditingState | null {
  const ref = refOfPath(call.path);
  if (ref.at !== 'cell') return null; // root / fixed slot: no row to spill into
  // The spilled tail lands in the row the call SITS in, so that row has to be
  // an expr: an fn args row holds argument nodes, never flat cells, and a glyph
  // cannot stand there at all. A call nested as a direct argument therefore has
  // nothing to spill into — the `)` closes nothing new and only the caret leaves.
  const owner = nodeAt(ctx.env, ref.path);
  if (owner === null || owner.type !== 'expr') return null;
  const rowPath = exprRowAt(ctx.env, ctx.caret);
  if (rowPath === null) return null;
  const seam = exprSeamOfStation(stationOf(ctx.env, ctx.caret), rowPath, rowArgs(nodeAt(ctx.env, rowPath) as NodeJson).length);
  if (seam === null) return null;
  const args = rowArgs(call.node as NodeJson);
  // The split sits in the argument the caret's row belongs to, cut at the
  // caret's seam inside it. The row can only be an ARGUMENT's cells (one step
  // below the call): the call's own args row is no expr row — it holds argument
  // nodes, never flat cells — so a caret between two arguments reaches the
  // caret-leaves fallback, not a split.
  const i = rowPath.length === call.path.length + 1 ? (rowPath[call.path.length] as number) : -1;
  if (i < 0 || i >= args.length) return null;
  const cells = argCells(args[i]);
  if (seam > cells.length) return null;
  const spill: NodeJson[] = [...(cells.slice(seam) as NodeJson[])];
  args.slice(i + 1).forEach((arg) => {
    spill.push(glyphJson(','));
    spill.push(...(argCells(arg) as NodeJson[]));
  });
  if (spill.length === 0) return null; // nothing spills: only the caret moves
  const kept = [...args.slice(0, i), exprWrap(cells.slice(0, seam))];
  const closed = fnJson((call.node as { name: string }).name, kept, true);
  const rowCells = rowArgs(owner);
  const merged = [
    ...rowCells.slice(0, ref.index),
    closed,
    ...spill,
    glyphJson(')'),
    ...rowCells.slice(ref.index + 1),
  ];
  // A spilled bare head may end up directly before the dangling `)` — the one
  // shape that is never stable (adopt), so the head takes it in this keypress
  // and its own landing (the argument start) replaces the after-call one.
  const adopt = adoptFoldAt(merged);
  const rebuilt = { type: 'expr', cells: adopt?.cells ?? merged } as NodeJson;
  const to: Caret =
    adopt !== null
      ? argEdgeCaret(ref.path, adopt.head, adopt.args, 0, 'start')
      : { kind: 'row', path: ref.path, index: ref.index + 1 };
  return place(ctx, rebuilt, replacePosOfRef(refOfPath(ref.path)), to);
}

/** True when the caret is inside the call at `fnPath` (the args row itself, or
 *  anything nested in it) rather than standing on the call as a whole. */
const insideCall = (caret: Caret, fnPath: Path): boolean =>
  caret.kind === 'empty'
    ? false
    : caret.kind === 'row'
      ? caret.path.length >= fnPath.length
      : caret.path.length > fnPath.length;

/** True when an open `(` glyph cell of the caret's own row stands unmatched to
 *  its left — a `)` typed there belongs to that glyph, not to a call. */
function openGlyphLeft(env: Envelope, caret: Caret): boolean {
  const rowPath = exprRowAt(env, caret);
  if (rowPath === null) return false;
  const cells = rowArgs(nodeAt(env, rowPath) as NodeJson);
  const seam = exprSeamOfStation(stationOf(env, caret), rowPath, cells.length);
  if (seam === null) return false;
  let depth = 0;
  for (let i = 0; i < seam; i += 1) {
    const glyph = glyphOf(cells[i]);
    if (glyph === '(') depth += 1;
    else if (glyph === ')') depth -= 1;
  }
  return depth > 0;
}

/** Comma: append an argument cell to the nearest fn. */
function commaKey(ctx: Ctx): EditingState {
  const fn = nearestFnOf(ctx.env, ctx.caret);
  if (fn === null) return ctx.state; // outside any call: silent no-op
  const args = rowArgs(fn.node);
  // A bare head owns no arguments and no interior station (T5, T10): a comma
  // separates nothing there, and splicing a □ in would mint the very shape the
  // bare head replaced. Nothing to split — the key does nothing.
  if (args.length === 0) return ctx.state;
  return place(ctx, rowClone(fn.node, [...args, null]), replacePosOfRef(refOfPath(fn.path)), {
    kind: 'row', path: fn.path, index: args.length,
  });
}

// ——— Structure keys outside exprs (re-expressed for v2: slots hold exprs) ———

/** HARD RULE: a valued unit grabbed as the pow's base splits — the value
 *  stays a preceding cell, the base is the valueless unit (`50mm^2` → 50·mm²,
 *  never (50mm)²). Null when the base needs no split. */
function powBaseSplit(base: NodeJson): { readonly value: NodeJson; readonly label: string } | null {
  if (base.type !== 'unit' || base.value === null || base.unit === '') return null;
  return { value: base.value, label: base.unit };
}

/** Place a pow whose valued-unit base split: [value, pow] as one expr. */
function placeSplitPow(
  ctx: Ctx,
  split: { readonly value: NodeJson; readonly label: string },
  exp: NodeJson | null,
  baseRef: Ref,
): EditingState {
  const powNode = { type: 'pow', base: exprWrap([unitJson(null, split.label)]), exp } as NodeJson;
  const expCaret = (powPath: Path): Caret => ({ kind: 'slot', path: powPath, slot: 'exp' });
  return place(ctx, exprPair(split.value, powNode), replacePosOfRef(baseRef), expCaret([...pathOfRef(baseRef), 1]));
}

function nonExprStructureKey(ctx: Ctx, station: Station, kind: 'divide' | 'pow'): EditingState {
  const mk = (a: NodeJson | null, b: NodeJson | null): NodeJson => structJsonOf(kind, a, b);
  const { left: leftSlot, right: rightSlot, entry: entrySlot } = STRUCT_SLOTS[kind];
  switch (station.kind) {
    case 'void':
      return place(ctx, mk(null, null), posOf(station.ref), {
        kind: 'slot', path: pathOfRef(station.ref), slot: entrySlot,
      });
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      // A valued unit grabbed as the pow base splits (value out, bare unit base).
      if (kind === 'pow' && offset === text.length && node.type === 'unit') {
        const split = powBaseSplit(node);
        if (split !== null) return placeSplitPow(ctx, split, null, ref);
      }
      if ((node.type === 'unit' || node.type === 'sub') && (offset === 0 || offset === text.length)) {
        // whole-node grab at the edges; slots hold exprs (exprWrap)
        const structPath = pathOfRef(ref);
        const struct = offset === 0 ? mk(null, exprWrap([node])) : mk(exprWrap([node]), null);
        const to: Caret = offset === 0
          ? { kind: 'row', path: [...structPath, rightSlot], index: 0 }
          : { kind: 'slot', path: structPath, slot: rightSlot };
        return place(ctx, struct, replacePosOfRef(ref), to);
      }
      const halves = exprTokenSplitAt(node, text, offset);
      if (halves === null) return ctx.state;
      const structPath = pathOfRef(ref);
      const to: Caret = halves.right === null
        ? { kind: 'slot', path: structPath, slot: rightSlot }
        : { kind: 'row', path: [...structPath, rightSlot], index: 0 };
      return place(ctx, mk(exprWrap(halves.left === null ? [] : [halves.left]), exprWrap(halves.right === null ? [] : [halves.right])), replacePosOfRef(ref), to);
    }
    case 'after': {
      if (!station.before && kind === 'pow' && station.node.type === 'unit') {
        const split = powBaseSplit(station.node);
        if (split !== null) return placeSplitPow(ctx, split, null, station.ref);
      }
      return station.before
        ? place(ctx, mk(null, exprWrap([station.node])), replacePosOfRef(station.ref), {
            kind: 'slot', path: pathOfRef(station.ref), slot: leftSlot,
          })
        : place(ctx, mk(exprWrap([station.node]), null), replacePosOfRef(station.ref), {
            kind: 'slot', path: pathOfRef(station.ref), slot: rightSlot,
          });
    }
    case 'seam': {
      // an fn-row seam grabs the adjacent arg whole (args are exprs already)
      const args = station.args;
      const left = station.index > 0 ? args[station.index - 1] : null;
      const right = station.index < args.length ? args[station.index] : null;
      if (left !== null) {
        const at = replacePosOfRef(refOfPath([...station.path, station.index - 1]));
        return place(ctx, mk(left, null), at, { kind: 'slot', path: [...station.path, station.index - 1], slot: rightSlot });
      }
      if (right !== null) {
        const at = replacePosOfRef(refOfPath([...station.path, station.index]));
        return place(ctx, mk(null, right), at, { kind: 'row', path: [...station.path, station.index, rightSlot], index: 0 });
      }
      return place(ctx, mk(null, null), { at: 'row', path: station.path, index: station.index }, {
        kind: 'slot', path: [...station.path, station.index], slot: entrySlot,
      });
    }
  }
}

// ——— The `=` key outside exprs (root void / bare seeded token / root
//      structure flank; inside a root expr the exprAssignKey path fires) ———

function nonExprAssign(ctx: Ctx, station: Station): EditingState {
  const root = ctx.env.root;
  if (root !== null && root.type === 'assign') return ctx.state; // nesting impossible by construction
  let lhs: NodeJson | null = null;
  let rhs: NodeJson | null = null;
  let at: Position | null = null;
  switch (station.kind) {
    case 'void': {
      if (station.ref.at === 'root') {
        return place(ctx, assignJson(null, null), { at: 'root' }, { kind: 'slot', path: [], slot: 'lhs' });
      }
      return ctx.state; // a slot void inside a root structure: not the root row
    }
    case 'tok': {
      const { node, ref, offset } = station;
      if (ref.at !== 'root') return ctx.state;
      const halves = exprTokenSplitAt(node, stationText(station), offset);
      if (halves === null) return ctx.state;
      lhs = exprWrap(halves.left === null ? [] : [halves.left]);
      rhs = exprWrap(halves.right === null ? [] : [halves.right]);
      at = { at: 'replaceRoot' };
      break;
    }
    case 'after': {
      const ref = station.ref;
      if (ref.at !== 'root') return ctx.state;
      if (station.before === true) {
        lhs = null;
        rhs = exprWrap([station.node]);
      } else {
        lhs = exprWrap([station.node]);
        rhs = null;
      }
      at = { at: 'replaceRoot' };
      break;
    }
    default:
      return ctx.state;
  }
  const assignNode = assignJson(lhs, rhs);
  const afterEnv: Envelope = { v: 2, root: assignNode };
  // Caret at the RHS start: the content's left entry, else the rhs □.
  const to: Caret =
    rhs === null
      ? { kind: 'slot', path: [], slot: 'rhs' }
      : (edgeStation(afterEnv, ['rhs'], 'left') ??
        entryStation(afterEnv, ['rhs'], 'left') ??
        { kind: 'slot', path: [], slot: 'rhs' });
  return place(ctx, assignNode, at as Position, to);
}

// ——— Root / subscript insertion outside exprs ———

/** The insertion guard typeToken uses: an unresolvable caret is a typed
 *  rejection, never a silent wrong placement. */
function resolvableStationOf(state: EditingState): { ctx: Ctx; station: Station } {
  const env = envelopeOf(state);
  if (!caretResolvesIn(env, state.caret)) {
    throw new EngineError(
      'not-a-typing-point',
      `caret does not resolve in this envelope (${JSON.stringify(state.caret)})`,
    );
  }
  return {
    ctx: { env, state, caret: state.caret, flagged: state.caret.boundary === true, coalesce: false },
    station: stationOf(env, state.caret),
  };
}

/** Shift a caret that pointed at/into the grabbed subtree one level down:
 *  after the grab the content sits under the fresh radicand slot of the
 *  root that replaced it in place. */
function underRadicand(caret: Caret, at: number): Caret {
  if (caret.kind === 'empty') return caret; // unreachable: a grabbed entry caret is never empty
  const path = [...caret.path];
  path.splice(at, 0, 'radicand');
  return { ...caret, path };
}

/** Grab the node at `targetPath` into a fresh root, replacing it in place;
 *  the caret lands at the radicand's beginning. */
function grabCell(ctx: Ctx, targetPath: Path, mk: (radicand: NodeJson | null) => NodeJson): EditingState {
  const target = nodeAt(ctx.env, targetPath) as NodeJson;
  const entry = entryStation(ctx.env, targetPath, 'left') ?? { kind: 'node', path: targetPath };
  return place(ctx, mk(target), replacePosOfRef(refOfPath(targetPath)), underRadicand(entry, targetPath.length));
}

/** The row-cell FORWARD of a ref (insertions at after-stations): the args
 *  cell after the ref's own — null when the node sits at a slot/root (no
 *  row cell follows); `drop: true` when that cell pends or the row ended
 *  (the □ template fills it instead of grabbing). */
function forwardCellOf(
  env: Envelope,
  ref: Ref,
): { readonly path: Path; readonly index: number; readonly drop: boolean } | null {
  if (ref.at !== 'cell') return null;
  const args = rowArgs(nodeAt(env, ref.path) as NodeJson);
  const i = ref.index + 1;
  return { path: ref.path, index: i, drop: i >= args.length || args[i] === null };
}

/** Root insertion outside an expr. */
export function insertRoot(state: EditingState, opts: { readonly mroot?: boolean } = {}): EditingState {
  const rootOf = (radicand: NodeJson | null): NodeJson =>
    (opts.mroot === true
      ? { type: 'root', radicand, index: null, mroot: true }
      : { type: 'root', radicand }) as NodeJson;
  const emptyInto = (rootPath: Path): Caret => ({ kind: 'slot', path: rootPath, slot: 'radicand' });
  const { ctx, station } = resolvableStationOf(state);
  const exprPath = exprRowAt(ctx.env, state.caret);
  if (exprPath !== null) return insertRootInExpr(ctx, exprPath, station, rootOf);
  switch (station.kind) {
    case 'void':
      return place(ctx, rootOf(null), posOf(station.ref), emptyInto(pathOfRef(station.ref)));
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      const base = pathOfRef(ref);
      if (offset === 0) {
        return place(ctx, rootOf(exprWrap([node])), replacePosOfRef(ref), {
          kind: 'row', path: [...base, 'radicand'], index: 0,
        });
      }
      if (offset < text.length) {
        const split = tokenSplitAt(node, text, offset);
        if (split === null) return ctx.state;
        return place(ctx, exprPair(split.left, rootOf(exprWrap([split.right]))), replacePosOfRef(ref), {
          kind: 'row', path: [...base, 1, 'radicand'], index: 0,
        });
      }
      return place(ctx, exprPair(node, rootOf(null)), replacePosOfRef(ref), {
        kind: 'slot', path: [...base, 1], slot: 'radicand',
      });
    }
    case 'after': {
      if (station.before) {
        return grabCell(ctx, station.path, rootOf);
      }
      const fwd = forwardCellOf(ctx.env, station.ref);
      if (fwd !== null) {
        if (fwd.drop) {
          return place(ctx, rootOf(null), { at: 'fill', path: fwd.path, index: fwd.index }, emptyInto([...fwd.path, fwd.index]));
        }
        return grabCell(ctx, [...fwd.path, fwd.index], rootOf);
      }
      return place(ctx, exprPair(station.node, rootOf(null)), replacePosOfRef(station.ref), {
        kind: 'slot', path: [...pathOfRef(station.ref), 1], slot: 'radicand',
      });
    }
    case 'seam': {
      const args = station.args;
      const right = station.index < args.length ? args[station.index] : null;
      if (right !== null) {
        return grabCell(ctx, [...station.path, station.index], rootOf);
      }
      if (station.index > 0 && args[station.index - 1] === null) {
        return place(ctx, rootOf(null), { at: 'fill', path: station.path, index: station.index - 1 }, emptyInto([...station.path, station.index - 1]));
      }
      return place(ctx, rootOf(null), { at: 'row', path: station.path, index: station.index }, emptyInto([...station.path, station.index]));
    }
  }
}

/** Subscript insertion outside an expr: the left-adjacent symbol converts
 *  into the base (the shape the `(` key's known-function conversion uses);
 *  anywhere else the empty template juxtaposes as an expr-wrapped cell. */
export function insertSubscript(state: EditingState): EditingState {
  const empty = subJson('', '');
  const { ctx, station } = resolvableStationOf(state);
  const exprPath = exprRowAt(ctx.env, state.caret);
  if (exprPath !== null) return insertSubscriptInExpr(ctx, exprPath, station);
  const baseCaret = (path: Path): Caret => ({ kind: 'token', path, index: 0, label: 'base' });
  const scriptCaret = (path: Path): Caret => ({ kind: 'token', path, index: 0, label: 'sub' });
  switch (station.kind) {
    case 'void':
      return place(ctx, empty, posOf(station.ref), baseCaret(pathOfRef(station.ref)));
    case 'tok': {
      const { node, ref, offset } = station;
      if (node.type === 'sym' && subLabelShapeOk('base', tokenText(node))) {
        return place(ctx, subJson(tokenText(node), ''), replacePosOfRef(ref), scriptCaret(station.path));
      }
      return juxtaposeToken(ctx, station, empty, juxtaposeSide(offset, stationText(station).length));
    }
    case 'after':
      return pairAgainst(ctx, station, empty, (cell) => ({
        kind: 'token', path: [...pathOfRef(station.ref), cell], index: 0, label: 'base',
      }));
    case 'seam': {
      const args = station.args;
      const left = station.index > 0 ? args[station.index - 1] : null;
      if (left !== null && left.type === 'sym' && subLabelShapeOk('base', (left as { name: string }).name)) {
        return place(ctx, subJson((left as { name: string }).name, ''), replacePosOfRef(refOfPath([...station.path, station.index - 1])), scriptCaret([...station.path, station.index - 1]));
      }
      return place(ctx, empty, { at: 'row', path: station.path, index: station.index }, baseCaret([...station.path, station.index]));
    }
  }
}

// ——— Suggestion insertion (the keyboard path's confirm) ———

/** Where a suggestion confirm puts the caret after the inserted node — the
 *  caller (editor suggestion surface) picks the useful landing spot per kind:
 *  the in-token end of a fresh symbol, a structure's first empty slot, the
 *  fn's first argument, a sub label, or the whole-structure after-station. */
export type SuggestionCaret =
  | { readonly at: 'token-end' }
  | { readonly at: 'slot'; readonly slot: SlotName; /** Descend into this slot first (a pow's base unit's value slot). */ readonly via?: SlotName }
  | { readonly at: 'arg' }
  | { readonly at: 'label'; readonly label: SubLabel; readonly index?: number }
  | { readonly at: 'node-end' };

/** A valueless-unit suggestion confirmed on a sym cell right of a num cell
 *  inside an expr merges rather than splicing: the adjacent [num, sym] cells
 *  collapse into ONE unit cell (one whole-expr place op). */
function exprUnitMerge(ctx: Ctx, station: TokenStation, node: NodeJson): EditingState | null {
  const ref = station.ref;
  if (ref.at !== 'cell' || station.label !== undefined || station.node.type !== 'sym') return null;
  const row = nodeAt(ctx.env, ref.path);
  if (row === null || row.type !== 'expr') return null;
  const cells = rowArgs(row);
  if (ref.index < 1) return null;
  const left = cells[ref.index - 1];
  if (left === null || left.type !== 'num') return null;
  if (node.type === 'unit' && node.value === null && node.unit !== '') {
    const unitNode = { type: 'unit', value: left, unit: node.unit } as NodeJson;
    const newCells = [...cells.slice(0, ref.index - 1), unitNode, ...cells.slice(ref.index + 1)];
    return replaceExprCells(ctx, ref.path, newCells, { kind: 'token', path: [...ref.path, ref.index - 1], index: node.unit.length });
  }
  return null;
}

/**
 * Suggestion insertion (the keyboard path's confirm): the typed prefix
 *  stays an ordinary symbol until the conversion — confirming REPLACES the
 *  token at the caret with the suggested node in ONE place op = one undo
 *  unit. The result caret is the suggestion's caret spec resolved against the
 *  inserted node's path. Stations that are not a token insert at the station's
 *  own position: void → an expr-wrapped fill, seam → a fresh row cell,
 *  after → the forward cell or an expr-wrapped juxtaposition.
 */
export function insertSuggestion(state: EditingState, node: NodeJson, caret: SuggestionCaret): EditingState {
  const { ctx, station } = resolvableStationOf(state);
  const env = ctx.env;
  const caretAt = (base: Path): Caret => {
    switch (caret.at) {
      case 'token-end':
        return { kind: 'token', path: base, index: tokenText(node).length };
      case 'slot':
        return { kind: 'slot', path: caret.via !== undefined ? [...base, caret.via] : base, slot: caret.slot };
      case 'arg':
        // The fn node IS its args row — the first argument cell is index 0 OF
        // the node itself.
        return { kind: 'row', path: base, index: 0 };
      case 'label':
        return { kind: 'token', path: base, index: caret.index ?? 0, label: caret.label };
      case 'node-end':
        return { kind: 'node', path: base, side: 'right' };
    }
  };
  switch (station.kind) {
    case 'tok': {
      // A valueless-unit confirm right of a num cell inside an expr merges
      // the [num, sym] cells into one unit cell (in one op).
      const merged = exprUnitMerge(ctx, station, node);
      if (merged !== null) return merged;
      return place(ctx, node, replacePosOfRef(station.ref), caretAt(station.path));
    }
    case 'void': {
      const base = pathOfRef(station.ref);
      // At a v2 void (root / structure slot / fn arg) the suggestion lands
      // wrapped in an expr, caret one step deeper.
      return place(ctx, { type: 'expr', cells: [node] } as NodeJson, posOf(station.ref), caretAt([...base, 0]));
    }
    case 'after': {
      const fwd = forwardCellOf(env, station.ref);
      if (fwd !== null) {
        const at: Position = fwd.drop
          ? { at: 'fill', path: fwd.path, index: fwd.index }
          : { at: 'row', path: fwd.path, index: fwd.index };
        return place(ctx, node, at, caretAt([...fwd.path, fwd.index]));
      }
      return place(ctx, exprPair(station.node, node), replacePosOfRef(station.ref), caretAt([...pathOfRef(station.ref), 1]));
    }
    case 'seam': {
      // A fresh row cell: fn args and expr cells alike take the node directly
      // (structure cells and leaves are legal cells; an fn arg splices as an
      // expr-wrapped cell — the first keystroke into a fresh arg wraps).
      const row = nodeAt(env, station.path);
      if (row !== null && row.type === 'fn') {
        return place(ctx, { type: 'expr', cells: [node] } as NodeJson, { at: 'row', path: station.path, index: station.index }, caretAt([...station.path, station.index, 0]));
      }
      return place(ctx, node, { at: 'row', path: station.path, index: station.index }, caretAt([...station.path, station.index]));
    }
  }
}

// ——— Expr cells: the flat-row typing surface ———
//
// Inside an expr the flat row behaves like a text editor: one typed token lands
// at the caret as literal cells — digits/letters/dots glue into the addressed
// token cell, operators/parens splice in as GLYPH cells, and juxtaposition is
// plain cell adjacency (no implicit rows, no pending nulls: expr cells are
// never empty). Parens are glyph cells paired by the local stack-scan
// (parenPartnerOf); closeKey never mints fence tokens inside an expr (an open
// fn/group ancestor still completes first). The seam is not a typing state —
// it is rendered from the gate (exprSeamIndices) wherever two operand units sit
// adjacent illegally; the state stays storable and refuses evaluation only.
// Space only arms the boundary flag (the next same-type input splices a fresh
// cell instead of gluing).
//
// Structure interop: structure keys (/ ^) grab the left-adjacent operand unit
// of the expr into a structure CELL whose slots hold exprs (slots hold expr
// nodes; a paren span grabs whole — a fully-paren-wrapped pow base; a valued
// unit as a pow base splits its value out). `=` at a ROOT expr splits the row
// into the assign's lhs/rhs exprs (the uniform cell split; non-root: a no-op,
// assign being root-only). `(` after a known-function sym cell converts it into
// an fn CELL (its close fence follows the no-content-right rule); a comma in a
// direct fn-arg expr splits the arg into two expr args. Structure slots inside
// an expr subtree hold exprs: typing into their empty slots wraps the fresh
// content in one (exprWrap).

const glyphJson = (glyph: ExprGlyph): NodeJson => ({ type: 'glyph', glyph });

/** The row glyph an operator fn types as a flat cell (row ops only; mod has
 *  no key — it arrives via stored JSON / the suggestion path). */
const OP_GLYPH: Readonly<Record<OperatorFn, ExprGlyph>> = { add: '+', subtract: '-', multiply: '*' };

/** Splice one fresh cell into the expr row at `exprPath` at seam `index`. */
const spliceExprCell = (
  ctx: Ctx,
  exprPath: Path,
  index: number,
  cell: NodeJson,
  to: Caret,
): EditingState => place(ctx, cell, { at: 'row', path: exprPath, index }, to);

/** The token caret at the fresh cell's in-token end. */
const freshCellCaret = (exprPath: Path, index: number, cell: NodeJson): Caret =>
  tokenEndCaret([...exprPath, index], cell);

/** The row caret directly after a freshly spliced glyph cell. */
const afterGlyphCaret = (exprPath: Path, index: number): Caret => ({ kind: 'row', path: exprPath, index: index + 1 });

/** Replace the whole expr node with a rebuilt cells array (the multi-cell
 *  rebuilds: a token split, a unit reversion, a structure-key grab — one
 *  place op = one unit). */
const replaceExprCells = (
  ctx: Ctx,
  exprPath: Path,
  newCells: (NodeJson | null)[],
  to: Caret,
  opts?: { readonly structural?: boolean },
): EditingState =>
  place(ctx, { type: 'expr', cells: newCells } as NodeJson, replacePosOfRef(refOfPath(exprPath)), to, opts);

/** Place a grown symbol name as an expr cell: a run exactly matching a unit
 *  AUTOCONVERTS to a valueless unit; an illegal name (identifier pattern,
 *  `_i<n>` reservation) is a silent no-op — the fromJSON gate would reject
 *  the op. A served function name is legal, and completing one directly
 *  before a `(` glyph forms the call. */
function placeExprSymCell(ctx: Ctx, ref: Ref, grown: string, to: Caret): EditingState {
  if (unitSetOf(ctx.state).has(grown)) {
    return place(ctx, unitJson(null, grown), replacePosOfRef(ref), to);
  }
  if (!legalTypedSym(ctx.state, grown)) return ctx.state;
  const folded = foldCallAfter(ctx, ref, grown);
  if (folded !== null) return folded;
  return place(ctx, symFromText(grown), replacePosOfRef(ref), to);
}

/** Splice a fresh symbol cell at seam `at` (unit-autoconvert + legality gate
 *  applied to the fresh run, same as a grown one). */
function spliceExprSym(ctx: Ctx, exprPath: Path, at: number, letters: string): EditingState {
  const cell = unitSetOf(ctx.state).has(letters)
    ? unitJson(null, letters)
    : legalTypedSym(ctx.state, letters)
      ? symFromText(letters)
      : null;
  if (cell === null) return ctx.state;
  return spliceExprCell(ctx, exprPath, at, cell, freshCellCaret(exprPath, at, cell));
}

/** Grow a unit cell's label run: a still-known label stays an attached
 *  unit (one replaceCell); an unknown label reverts to the flat
 *  [value, sym] cell pair (a whole-expr rebuild — exprs have no implicit
 *  rows). */
function exprUnitGrow(
  ctx: Ctx,
  exprPath: Path,
  cellIndex: number,
  grown: string,
  toKept: Caret,
  toReverted: Caret,
): EditingState {
  const unitNode = nodeAt(ctx.env, [...exprPath, cellIndex]) as (NodeJson & { value?: NodeJson | null }) | null;
  const value = unitNode?.value ?? null;
  const cellRef = refOfPath([...exprPath, cellIndex]);
  if (unitSetOf(ctx.state).has(grown)) {
    return place(ctx, unitJson(value, grown), replacePosOfRef(cellRef), toKept);
  }
  if (value === null) {
    // a valueless unit whose grown label is unknown reverts to a bare sym cell
    // IN PLACE (same cell index — the caret stays on the cell, `toKept`)
    if (!isSymNameLegal(grown)) return ctx.state;
    return place(ctx, symFromText(grown), replacePosOfRef(cellRef), toKept);
  }
  // a grown label that is not a legal sym name (e.g. a digit at the label's
  // offset 0: `50|mm` + `7` → `7mm`) is a silent no-op, never a ValidationError
  if (!isSymNameLegal(grown)) return ctx.state;
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  const newCells = [...cells.slice(0, cellIndex), value, symFromText(grown), ...cells.slice(cellIndex + 1)];
  return replaceExprCells(ctx, exprPath, newCells, toReverted);
}

/** The seam index a station reads as inside the expr row: a row seam is its
 *  own index; a token edge is the adjacent seam (offset 0 → before the cell,
 *  end → after it); a node caret on a glyph cell is the seam after the glyph.
 *  Null for interior token offsets (the caller splits the token there). */
function exprSeamOfStation(station: Station, exprPath: Path, cellCount: number): number | null {
  switch (station.kind) {
    case 'seam':
      return samePath(station.path, exprPath) ? station.index : null;
    case 'tok': {
      const ref = station.ref;
      if (ref.at !== 'cell' || !samePath(ref.path, exprPath)) return null;
      const len = stationText(station).length;
      if (station.offset === 0) return ref.index;
      if (station.offset === len) return ref.index + 1;
      return null;
    }
    case 'after': {
      const ref = refOfPath(station.path);
      if (ref.at === 'cell' && samePath(ref.path, exprPath)) {
        // on a cell of the expr: the flank side decides before/after the cell
        return station.before === true ? ref.index : ref.index + 1;
      }
      return samePath(station.path, exprPath) ? cellCount : null; // on the expr itself
    }
    default:
      return null;
  }
}

// ——— Structure interop inside exprs ———
//
// Structure nodes keep their slots and hold expr nodes in them — the layers
// alternate expr ↔ structure. A structure key fired inside an expr wraps
// the grabbed flat cells in an expr in the structure's slot; the root expr
// itself is the root of the alternation (root = expr | assign | null).

/** Wrap a run of flat cells as the expr a structure slot holds: null when
 *  empty (the □ slot), otherwise ONE expr node — single cells included. */
const exprWrap = (cells: readonly (NodeJson | null)[]): NodeJson | null => {
  const nonNull = cells.filter((c): c is NodeJson => c !== null);
  return nonNull.length === 0 ? null : ({ type: 'expr', cells: [...nonNull] } as NodeJson);
};

/** The glyph a flat cell carries, null for anything that is not a glyph cell. */
const glyphOf = (cell: NodeJson | null): string | null =>
  cell !== null && cell.type === 'glyph' ? (cell as { glyph: string }).glyph : null;

/** The fn cell a symbol cell FORMS with a `(` glyph standing directly right of
 *  it — the same call the `(`-press builds, reached retroactively (a name
 *  completed by typing, a `)` typed at a seam later). The span between the
 *  parens becomes the argument, split on its top-level comma glyphs; with no
 *  matching `)` the call stays UNCLOSED (close:false) carrying an EMPTY
 *  argument row — no □, no implicit argument — and its content stays as the
 *  following sibling cells. Null when the cell is not a served function name
 *  or is not followed by `(`. */
export function callFoldAt(
  cells: readonly (NodeJson | null)[],
  i: number,
  isFn: (name: string) => boolean,
): { readonly cells: (NodeJson | null)[]; readonly closed: boolean } | null {
  const head = cells[i];
  if (head === null || head.type !== 'sym' || glyphOf(cells[i + 1] ?? null) !== '(') return null;
  const name = (head as { name: string }).name;
  if (!isFn(name)) return null;
  let depth = 0;
  let close = -1;
  for (let j = i + 1; j < cells.length; j += 1) {
    const glyph = glyphOf(cells[j]);
    if (glyph === '(') {
      depth += 1;
      continue;
    }
    if (glyph !== ')') continue;
    depth -= 1;
    if (depth === 0) {
      close = j;
      break;
    }
  }
  if (close === -1) {
    // The `(` glyph IS the call's own fence: it is consumed, its content stays
    // as the following siblings (nothing fences it yet).
    return { cells: [...cells.slice(0, i), fnJson(name, [], false), ...cells.slice(i + 2)], closed: false };
  }
  const args = spanArgs(cells.slice(i + 2, close)).map(exprWrap);
  return {
    cells: [...cells.slice(0, i), fnJson(name, args, true), ...cells.slice(close + 1)],
    closed: true,
  };
}

/**
 * ADOPT (T5): a bare head with an unmatched `)` glyph in the same expr row is
 *  NOT a stable state — the call takes that `)` as its close fence in the same
 *  keypress, fencing what stands between them (`sin(<seam>1+2)` IS `sin(1+2)`).
 *  Every producer of the shape obeys it: the `(` press with content right, the
 *  retroactive call fold, and the unfence. A `)` closes the INNERMOST open
 *  fence of either kind — a head or a `(` glyph — so a head nested inside a
 *  glyph pair takes the `)` and leaves the glyph dangling (`(x+sin(<seam>5+3)`
 *  → `(x+sin(5+3)`), while a head outside the pair does not reach into it.
 *  Returns the folded cells (one cell shorter: the `)` became the call's close
 *  fence) with the head's cell index and its new argument list, or null when no
 *  bare head has an unmatched `)` right of it.
 */
export function adoptFoldAt(
  cells: readonly (NodeJson | null)[],
): { readonly cells: (NodeJson | null)[]; readonly head: number; readonly args: (NodeJson | null)[] } | null {
  // The one open-fence stack of the row: a head index, or -1 for a `(` glyph.
  const open: number[] = [];
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    if (cell === null) continue;
    const glyph = glyphOf(cell);
    if (glyph === '(') {
      open.push(-1);
      continue;
    }
    if (cell.type === 'fn' && !containerClosed(cell) && rowArgs(cell).length === 0) {
      open.push(i);
      continue;
    }
    if (glyph !== ')') continue;
    const fence = open.pop(); // innermost-first: the nearest open fence to the left
    if (fence === undefined || fence === -1) continue;
    const args = spanArgs(cells.slice(fence + 1, i)).map(exprWrap);
    const closed = fnJson((cells[fence] as { name: string }).name, args, true);
    return { cells: [...cells.slice(0, fence), closed, ...cells.slice(i + 1)], head: fence, args };
  }
  return null;
}

/** The station at argument `i` of the call standing as cell `head` of the row
 *  at `rowPath`: the argument's own start/end seam when it is filled, the args
 *  row's gap when it pends. */
export const argEdgeCaret = (
  rowPath: Path,
  head: number,
  args: readonly (NodeJson | null)[],
  i: number,
  side: 'start' | 'end',
): Caret => {
  const arg = args[i] ?? null;
  if (arg === null) return { kind: 'row', path: [...rowPath, head], index: i };
  if (arg.type !== 'expr') return { kind: 'node', path: [...rowPath, head, i] };
  return { kind: 'row', path: [...rowPath, head, i], index: side === 'start' ? 0 : rowArgs(arg).length };
};

/** Split a flat cell run into call arguments on its TOP-LEVEL comma glyphs
 *  (a comma inside a nested paren span stays in its argument). */
function spanArgs(cells: readonly (NodeJson | null)[]): (NodeJson | null)[][] {
  const args: (NodeJson | null)[][] = [[]];
  let nested = 0;
  for (const cell of cells) {
    const glyph = glyphOf(cell);
    if (glyph === '(') nested += 1;
    else if (glyph === ')') nested -= 1;
    else if (glyph === ',' && nested === 0) {
      args.push([]);
      continue;
    }
    args[args.length - 1].push(cell);
  }
  return args;
}

/** The caret after a fold that turns cell `i` of the row at `path` into a call:
 *  the row's gap directly after it. A closed call lands after its close fence;
 *  a bare head has no interior station, so its single seam IS that same gap
 *  (T5) — one landing serves both shapes. */
export const foldedCaret = (path: Path, i: number): Caret => ({ kind: 'row', path, index: i + 1 });

/** The flat cells an fn argument contributes when a fenced span continues it
 *  (an expr argument contributes its cells, every other node is one cell). */
const argCells = (arg: NodeJson | null): (NodeJson | null)[] =>
  arg === null ? [] : arg.type === 'expr' ? rowArgs(arg) : [arg];

/** True when gluing two flat cell runs yields an argument the gate ACCEPTS:
 *  the pairwise check runs on the joined run, never on the boundary alone. A
 *  boundary test is unsound — concatenation re-tokenizes paren spans, so a seam
 *  can appear away from the boundary (`x`+`(`+`)` reads `x()` and is refused
 *  there). A run that is refused even before the join stays a separate argument
 *  rather than continuing this one; where the joined run is refused (`2`+`3`),
 *  the span starts a NEW argument. */
const joinsCleanly = (left: readonly (NodeJson | null)[], right: readonly (NodeJson | null)[]): boolean =>
  exprSeamIndicesJson([...left, ...right]).length === 0;

/** The flat cells a call's arguments leave behind when its movable `)` dies:
 *  every argument back to flat cells, a `,` glyph between them — exactly the
 *  span a `)` typed later fences again (the inverse of `spanArgs`). An unclosed
 *  call holds NO content of its own (`close:false` plus one □ argument, the
 *  shape the `(` press leaves), so the content it fenced has to land as
 *  siblings: heredity never decides a call's argument span, the parens do. */
export const unfencedCells = (call: NodeJson): (NodeJson | null)[] => {
  const cells: (NodeJson | null)[] = [];
  rowArgs(call).forEach((arg, i) => {
    if (i > 0) cells.push(glyphJson(','));
    cells.push(...argCells(arg));
  });
  return cells;
};

/** A symbol grown into a served function name directly before a `(` glyph IS
 *  that call — the paren span is the call whenever the adjacency arises, not
 *  only at the `(` press. Null when the grown name forms no call (the caller
 *  then places the plain symbol cell). Structural: its own undo unit. */
function foldCallAfter(ctx: Ctx, ref: Ref, grown: string): EditingState | null {
  const fns = functionSetOf(ctx.state);
  if (ref.at !== 'cell' || !fns.has(grown)) return null;
  const row = nodeAt(ctx.env, ref.path);
  if (row === null || row.type !== 'expr') return null;
  const cells = [...rowArgs(row)];
  cells[ref.index] = symFromText(grown);
  const fold = callFoldAt(cells, ref.index, (name) => fns.has(name));
  if (fold === null) return null;
  // An unclosed call keeps the caret inside its □ argument (the `(`-press
  // reading); a closed one lands directly after the call.
  return replaceExprCells(ctx, ref.path, fold.cells, foldedCaret(ref.path, ref.index), { structural: true });
}

/** The operand unit nearest left of seam `i` of the expr's cells — the unit
 *  the structure keys grab (the seam reading: the immediately preceding
 *  OPERAND, separator/fence glyphs skipped — `2+|` + `/` grabs the 2). A paren
 *  span is atomic and covers its whole cell range. Null when no unit stands
 *  left of the seam (row start, glyphs only). */
function leftUnitAt(cells: readonly (NodeJson | null)[], i: number): ExprUnitTokenJson | null {
  const tokens = exprUnitTokensJson(cells);
  for (let t = tokens.length - 1; t >= 0; t -= 1) {
    const tok = tokens[t];
    if (tok.end > i || tok.kind === 'sep' || tok.kind === 'fence') continue;
    return tok;
  }
  return null;
}

/** The structure node JSON for a structure key. */
const structJsonOf = (kind: 'divide' | 'pow', a: NodeJson | null, b: NodeJson | null): NodeJson =>
  kind === 'divide' ? ({ type: 'frac', num: a, den: b } as NodeJson) : ({ type: 'pow', base: a, exp: b } as NodeJson);

const STRUCT_SLOTS: Readonly<Record<'divide' | 'pow', { left: SlotName; right: SlotName; entry: SlotName }>> = {
  divide: { left: 'num', right: 'den', entry: 'num' },
  pow: { left: 'base', right: 'exp', entry: 'exp' },
};

/** Structure key (`/` or `^`) inside an expr: the outside-expr readings
 *  re-expressed on cells. TOKEN interior splits the token into the two
 *  slots; a SEAM grabs the left-adjacent operand unit (a paren span grabs
 *  whole — that is the fully-paren-wrapped pow base; a multi-unit base
 *  never arises, and the contract backstop refuses seeded ones); no unit left
 *  of the seam at all (row start, glyphs only) splices the empty template.
 *  Slots hold exprs (exprWrap). One place op = one undo unit. */
function exprStructureKey(ctx: Ctx, exprPath: Path, station: Station, kind: 'divide' | 'pow'): EditingState {
  const slots = STRUCT_SLOTS[kind];
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  let i: number | null = null;
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell' || !samePath(ref.path, exprPath)) return ctx.state;
    const text = stationText(station);
    if (offset === 0) {
      // Token left edge: the □ left slot, the whole token in the right slot.
      const struct = structJsonOf(kind, null, exprWrap([node]));
      const newCells = [...cells.slice(0, ref.index), struct, ...cells.slice(ref.index + 1)];
      return replaceExprCells(ctx, exprPath, newCells, {
        kind: 'row', path: [...exprPath, ref.index, slots.right], index: 0,
      });
    }
    if (offset < text.length) {
      // Interior: the token splits into the two slots; the structure replaces it.
      const split = tokenSplitAt(node, text, offset, exprTokenHalf);
      if (split === null) return ctx.state;
      const struct = structJsonOf(kind, exprWrap([split.left]), exprWrap([split.right]));
      const newCells = [...cells.slice(0, ref.index), struct, ...cells.slice(ref.index + 1)];
      return replaceExprCells(ctx, exprPath, newCells, {
        kind: 'row', path: [...exprPath, ref.index, slots.right], index: 0,
      });
    }
    i = ref.index + 1; // token end: the seam path grabs the token itself
  } else {
    i = exprSeamOfStation(station, exprPath, cells.length);
    if (i === null) return ctx.state;
  }
  const seam = i as number;
  const unit = leftUnitAt(cells, seam);
  if (unit === null) {
    // Empty template spliced as a fresh cell at the seam; caret in the entry slot.
    const struct = structJsonOf(kind, null, null);
    const newCells = [...cells.slice(0, seam), struct, ...cells.slice(seam)];
    return replaceExprCells(ctx, exprPath, newCells, {
      kind: 'slot', path: [...exprPath, seam], slot: slots.entry,
    });
  }
  const grabbed = cells.slice(unit.start, unit.end) as NodeJson[];
  if (kind === 'pow' && unit.start + 1 === unit.end) {
    // HARD RULE (the unit case): a valued unit grabbed as the pow base
    // splits — the value stays a preceding cell, the base is the valueless
    // unit (`50mm^2` → 50·mm², never (50mm)²).
    const cell = grabbed[0];
    if (cell.type === 'unit' && cell.value !== null && cell.unit !== '') {
      const split = { value: cell.value as NodeJson, label: cell.unit };
      const powCell = structJsonOf('pow', exprWrap([unitJson(null, split.label)]), null);
      const newCells = [...cells.slice(0, unit.start), split.value, powCell, ...cells.slice(unit.end)];
      return replaceExprCells(ctx, exprPath, newCells, {
        kind: 'slot', path: [...exprPath, unit.start + 1], slot: slots.right,
      });
    }
  }
  // The grabbed unit becomes the left slot (an expr); the right slot is the
  // fresh □; the rest of the row stays right of the structure cell.
  const struct = structJsonOf(kind, exprWrap(grabbed), null);
  const newCells = [...cells.slice(0, unit.start), struct, ...cells.slice(unit.end)];
  return replaceExprCells(ctx, exprPath, newCells, {
    kind: 'slot', path: [...exprPath, unit.start], slot: slots.right,
  });
}

/** `=` inside a root expr: the uniform split on cells — all content left of
 *  the caret becomes the lhs expr (null when empty), all right the rhs expr;
 *  the root becomes the assign (the v2 root stays `expr | assign | null`).
 *  Caret at the rhs start. A token interior splits the token into the two
 *  sides. In a NON-root expr the key is a silent no-op (assign only at the
 *  root). One place op = one undo unit. */
function exprAssignKey(ctx: Ctx, exprPath: Path, station: Station): EditingState {
  if (exprPath.length !== 0) return ctx.state; // not the root
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  let i: number;
  let leftCells: (NodeJson | null)[] = [];
  let rightCells: (NodeJson | null)[] = [];
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell' || !samePath(ref.path, exprPath)) return ctx.state;
    const halves = exprTokenSplitAt(node, stationText(station), offset);
    if (halves === null) return ctx.state;
    i = ref.index;
    leftCells = [...cells.slice(0, i), halves.left];
    rightCells = [halves.right, ...cells.slice(i + 1)];
  } else {
    const seam = exprSeamOfStation(station, exprPath, cells.length);
    if (seam === null) return ctx.state;
    i = seam;
    leftCells = [...cells.slice(0, i)];
    rightCells = [...cells.slice(i)];
  }
  const rhs = exprWrap(rightCells);
  const assignNode = assignJson(exprWrap(leftCells), rhs);
  const to: Caret = rhs === null ? { kind: 'slot', path: [], slot: 'rhs' } : { kind: 'row', path: ['rhs'], index: 0 };
  return place(ctx, assignNode, { at: 'replaceRoot' }, to);
}

/** `(` in an expr: directly after a sym cell whose name matches a known
 *  function it converts that cell into an fn CELL (the closing fence is
 *  added only when no content stands right of the caret in the expr).
 *  Returns the converted state, or null to take the ordinary `(` glyph path.
 *  Structural: the conversion is its own undo unit. */
function exprT5Convert(ctx: Ctx, exprPath: Path, station: Station): EditingState | null {
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  let headIndex: number | null = null;
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at === 'cell' && samePath(ref.path, exprPath) && offset === stationText(station).length &&
        node.type === 'sym' && functionSetOf(ctx.state).has(tokenText(node))) {
      headIndex = ref.index;
    }
  } else {
    const i = exprSeamOfStation(station, exprPath, cells.length);
    if (i !== null) {
      const unit = leftUnitAt(cells, i);
      if (unit !== null && unit.start + 1 === unit.end) {
        const cell = cells[unit.start];
        if (cell !== null && cell.type === 'sym' && functionSetOf(ctx.state).has((cell as { name: string }).name)) {
          headIndex = unit.start;
        }
      }
    }
  }
  if (headIndex === null) return null;
  const head = cells[headIndex] as NodeJson;
  const close = headIndex + 1 >= cells.length; // no content right of the caret
  // Nothing right of the caret: the close fence arrives with the call, one □
  // argument, caret at the argument start. Content right: the head arrives
  // BARE — an EMPTY argument row, no □ — and the caret rests at its single
  // seam (the row's gap after the head).
  const fnCell = fnJson(tokenText(head), close ? [null] : [], close);
  const placed = [...cells.slice(0, headIndex), fnCell, ...cells.slice(headIndex + 1)];
  // A `)` already standing right of the layer is adopted in the SAME keypress
  // (T5 adopt) — `sin(` typed before `1+2)` IS `sin(1+2)`, never a bare head
  // left stranded beside a dangling glyph.
  const adopt = adoptFoldAt(placed);
  const to: Caret = adopt !== null
    ? argEdgeCaret(exprPath, adopt.head, adopt.args, 0, 'start')
    : close
      ? { kind: 'row', path: [...exprPath, headIndex], index: 0 }
      : foldedCaret(exprPath, headIndex);
  return replaceExprCells(ctx, exprPath, adopt?.cells ?? placed, to, { structural: true });
}

/** Comma inside an expr that is a direct fn argument cell: fn args are
 *  exprs — the comma SPLITS the arg at the caret, the left run stays in the
 *  arg, the right run becomes a fresh following arg (null when empty — the
 *  bare-render rule); the caret lands at the new arg's start. */
function exprCommaKey(ctx: Ctx, exprPath: Path, station: Station): EditingState {
  const ref = refOfPath(exprPath);
  if (ref.at !== 'cell') return ctx.state;
  const fn = nodeAt(ctx.env, ref.path);
  if (fn === null || fn.type !== 'fn') return ctx.state;
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  const i = exprSeamOfStation(station, exprPath, cells.length);
  if (i === null) return ctx.state;
  const args = rowArgs(fn);
  const left = exprWrap(cells.slice(0, i));
  const right = exprWrap(cells.slice(i));
  const newArgs = [...args.slice(0, ref.index), left, right, ...args.slice(ref.index + 1)];
  // Caret at the new arg's start: on the fn's args row when it pends (□),
  // on the fresh arg expr itself (the flat surface) when filled.
  const to: Caret = right === null
    ? { kind: 'row', path: ref.path, index: ref.index + 1 }
    : { kind: 'row', path: [...ref.path, ref.index + 1], index: 0 };
  // replace the FN node itself (the arg expr sits at cell ref.index of the fn's args row)
  return place(ctx, rowClone(fn, newArgs), replacePosOfRef(refOfPath(ref.path)), to);
}

/** Root insertion inside an expr: the forward-grab takes the whole cell
 *  RUN right of the caret as the radicand expr (the left content stays in
 *  the row); a token splits, its right half going under the radical; with
 *  nothing right of the caret the □ template splices in as a fresh cell.
 *  The caret lands at the radicand's start. */
function insertRootInExpr(
  ctx: Ctx,
  exprPath: Path,
  station: Station,
  rootOf: (radicand: NodeJson | null) => NodeJson,
): EditingState {
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell' || !samePath(ref.path, exprPath)) return ctx.state;
    const text = stationText(station);
    if (offset < text.length) {
      if (offset === 0) {
        // whole-token grab
        const newCells = [...cells.slice(0, ref.index), rootOf(exprWrap([node])), ...cells.slice(ref.index + 1)];
        return replaceExprCells(ctx, exprPath, newCells, { kind: 'row', path: [...exprPath, ref.index, 'radicand'], index: 0 });
      }
      const split = tokenSplitAt(node, text, offset, exprTokenHalf);
      if (split === null) return ctx.state;
      const newCells = [...cells.slice(0, ref.index), split.left, rootOf(exprWrap([split.right])), ...cells.slice(ref.index + 1)];
      return replaceExprCells(ctx, exprPath, newCells, {
        kind: 'row', path: [...exprPath, ref.index + 1, 'radicand'], index: 0,
      });
    }
    // token end: nothing right — the □ template splices in after the cell
    const newCells = [...cells.slice(0, ref.index + 1), rootOf(null), ...cells.slice(ref.index + 1)];
    return replaceExprCells(ctx, exprPath, newCells, {
      kind: 'slot', path: [...exprPath, ref.index + 1], slot: 'radicand',
    });
  }
  const i = exprSeamOfStation(station, exprPath, cells.length);
  if (i === null) return ctx.state;
  const radicand = exprWrap(cells.slice(i));
  const newCells = [...cells.slice(0, i), rootOf(radicand)];
  return replaceExprCells(
    ctx, exprPath, newCells,
    radicand === null
      ? { kind: 'slot', path: [...exprPath, i], slot: 'radicand' }
      : { kind: 'row', path: [...exprPath, i, 'radicand'], index: 0 },
  );
}

/** Subscript insertion inside an expr: the left-adjacent sym cell converts
 *  into the sub cell (the `(`-key conversion shape); anywhere else the empty
 *  sub template splices in as a fresh cell at the seam. */
function insertSubscriptInExpr(ctx: Ctx, exprPath: Path, station: Station): EditingState {
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  const baseCaret = (p: Path): Caret => ({ kind: 'token', path: p, index: 0, label: 'base' });
  const scriptCaret = (p: Path): Caret => ({ kind: 'token', path: p, index: 0, label: 'sub' });
  let headIndex: number | null = null;
  if (station.kind === 'tok') {
    const { node, ref } = station;
    if (ref.at === 'cell' && samePath(ref.path, exprPath) && station.label === undefined &&
        node.type === 'sym' && subLabelShapeOk('base', tokenText(node))) {
      headIndex = ref.index;
    }
  } else {
    const i = exprSeamOfStation(station, exprPath, cells.length);
    if (i === null) return ctx.state;
    const unit = leftUnitAt(cells, i);
    if (unit !== null && unit.start + 1 === unit.end) {
      const cell = cells[unit.start];
      if (cell !== null && cell.type === 'sym' && subLabelShapeOk('base', (cell as { name: string }).name)) {
        headIndex = unit.start;
      }
    }
    if (headIndex === null) {
      // no convertible head: the empty template splices in at the seam
      const newCells = [...cells.slice(0, i), subJson('', ''), ...cells.slice(i)];
      return replaceExprCells(ctx, exprPath, newCells, baseCaret([...exprPath, i]));
    }
  }
  if (headIndex === null) return ctx.state;
  const head = cells[headIndex] as NodeJson;
  const newCells = [...cells.slice(0, headIndex), subJson(tokenText(head), ''), ...cells.slice(headIndex + 1)];
  return replaceExprCells(ctx, exprPath, newCells, scriptCaret([...exprPath, headIndex]));
}

/** The expr cell a typed token wraps into at a void (empty slot / pending
 *  arg cell) inside an expr subtree: flat content only — leaves, the dot,
 *  and glyph tokens. Null for the tokens that keep their non-expr void
 *  behavior (structure keys, assign, comma, space). */
function voidExprCell(token: TypedToken): { readonly expr: NodeJson; readonly cell: NodeJson } | null {
  let cell: NodeJson | null = null;
  switch (token.t) {
    case 'leaf':
      if (token.node.type === 'num' || token.node.type === 'sym') cell = token.node;
      break;
    case 'dot':
      cell = numFromText('0.');
      break;
    case 'operator':
      cell = glyphJson(OP_GLYPH[token.fn]);
      break;
    case 'groupOpen':
      cell = glyphJson('(');
      break;
    case 'groupClose':
      cell = glyphJson(')');
      break;
    default:
      return null;
  }
  if (cell === null) return null;
  return { expr: { type: 'expr', cells: [cell] } as NodeJson, cell };
}

/** Digits inside an expr (leaf num token). */
function exprDigitKey(ctx: Ctx, exprPath: Path, station: Station, digits: string): EditingState {
  const num = numFromText(digits);
  if (num === null) return ctx.state;
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell') return ctx.state; // exprRowAt guarantees a cell ref into the expr
    const text = stationText(station);
    if (node.type === 'num' && !ctx.flagged) {
      const next = numFromText(text.slice(0, offset) + digits + text.slice(offset));
      if (next === null) return ctx.state;
      // clamp: past 1e21 String(value) renders exponential and the text shrinks
      // below the typed length (the reducer's token-caret clamp does the
      // same — the explicit caret here must clamp the same way)
      const at = Math.min(offset + digits.length, tokenText(next).length);
      return place(ctx, next, replacePosOfRef(ref), { kind: 'token', path: station.path, index: at });
    }
    if (node.type === 'sym') {
      if (offset > 0 && !ctx.flagged) {
        const grown = text.slice(0, offset) + digits + text.slice(offset);
        return placeExprSymCell(ctx, ref, grown, { kind: 'token', path: station.path, index: offset + digits.length });
      }
      const at = offset === 0 ? ref.index : ref.index + 1;
      return spliceExprCell(ctx, exprPath, at, num, freshCellCaret(exprPath, at, num));
    }
    if (node.type === 'unit' && !ctx.flagged) {
      // The granular label: the run re-validates at the edit (a digit
      // adding an unknown label reverts to the [value, sym] cells).
      const grown = text.slice(0, offset) + digits + text.slice(offset);
      const kept: Caret = { kind: 'token', path: station.path, index: offset + digits.length };
      const reverted: Caret = { kind: 'token', path: [...exprPath, ref.index + 1], index: offset + digits.length };
      return exprUnitGrow(ctx, exprPath, ref.index, grown, kept, reverted);
    }
    const at = offset === 0 ? ref.index : ref.index + 1;
    return spliceExprCell(ctx, exprPath, at, num, freshCellCaret(exprPath, at, num));
  }
  const i = exprSeamOfStation(station, exprPath, cells.length);
  if (i === null) return ctx.state;
  const left = i > 0 ? cells[i - 1] : null;
  const right = i < cells.length ? cells[i] : null;
  const freeLeft = left !== null && left.type !== 'glyph'; // glyph-free adjacency only
  if (!ctx.flagged && left !== null) {
    if (left.type === 'sym') {
      return placeExprSymCell(ctx, refOfPath([...exprPath, i - 1]), tokenText(left) + digits, {
        kind: 'token', path: [...exprPath, i - 1], index: tokenText(left).length + digits.length,
      });
    }
    if (left.type === 'num' && freeLeft) {
      const grown = numFromText(tokenText(left) + digits);
      if (grown !== null) {
        return place(ctx, grown, replacePosOfRef(refOfPath([...exprPath, i - 1])), {
          kind: 'token', path: [...exprPath, i - 1], index: tokenText(grown).length,
        });
      }
    }
    if (left.type === 'unit') {
      return exprUnitGrow(ctx, exprPath, i - 1, tokenText(left) + digits, ctx.caret, ctx.caret);
    }
  }
  if (right !== null && right.type === 'num') {
    // the chars land directly before the right number (text-editor merge)
    const merged = numFromText(digits + tokenText(right));
    if (merged !== null) {
      return place(ctx, merged, replacePosOfRef(refOfPath([...exprPath, i])), {
        kind: 'token', path: [...exprPath, i], index: digits.length,
      });
    }
  }
  return spliceExprCell(ctx, exprPath, i, num, freshCellCaret(exprPath, i, num));
}

/** Letters inside an expr (leaf sym token). */
function exprLetterKey(ctx: Ctx, exprPath: Path, station: Station, letters: string): EditingState {
  const sym = symFromText(letters);
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell') return ctx.state; // exprRowAt guarantees a cell ref into the expr
    const text = stationText(station);
    if (node.type === 'sym' && !ctx.flagged) {
      const grown = text.slice(0, offset) + letters + text.slice(offset);
      return placeExprSymCell(ctx, ref, grown, { kind: 'token', path: station.path, index: offset + letters.length });
    }
    if (node.type === 'unit' && !ctx.flagged) {
      const grown = text.slice(0, offset) + letters + text.slice(offset);
      return exprUnitGrow(
        ctx, exprPath, ref.index, grown,
        { kind: 'token', path: station.path, index: offset + letters.length },
        { kind: 'token', path: [...exprPath, ref.index + 1], index: offset + letters.length },
      );
    }
    if (node.type === 'num') {
      // In the flat row: at the edges a fresh sym cell splices in; interior
      // the number splits around the symbol ([5, x, 3] — the gate seams the
      // sym-num pair, storable, refuses evaluation).
      if (offset === 0 || offset === text.length) {
        return spliceExprSym(ctx, exprPath, offset === 0 ? ref.index : ref.index + 1, letters);
      }
      const left = numFromText(text.slice(0, offset));
      const right = numFromText(text.slice(offset));
      if (left === null || right === null) return ctx.state;
      const newCells = [...cells.slice(0, ref.index), left, sym, right, ...cells.slice(ref.index + 1)];
      return replaceExprCells(ctx, exprPath, newCells, {
        kind: 'token', path: [...exprPath, ref.index + 1], index: letters.length,
      });
    }
    const at = offset === 0 ? ref.index : ref.index + 1;
    return spliceExprSym(ctx, exprPath, at, letters);
  }
  const i = exprSeamOfStation(station, exprPath, cells.length);
  if (i === null) return ctx.state;
  const left = i > 0 ? cells[i - 1] : null;
  const right = i < cells.length ? cells[i] : null;
  if (!ctx.flagged && right !== null && right.type === 'sym') {
    // glue into the right symbol's front
    return placeExprSymCell(ctx, refOfPath([...exprPath, i]), letters + tokenText(right), {
      kind: 'token', path: [...exprPath, i], index: letters.length,
    });
  }
  if (!ctx.flagged && left !== null && left.type === 'sym') {
    const grown = tokenText(left) + letters;
    return placeExprSymCell(ctx, refOfPath([...exprPath, i - 1]), grown, {
      kind: 'token', path: [...exprPath, i - 1], index: grown.length,
    });
  }
  if (!ctx.flagged && right !== null && right.type === 'unit') {
    const grown = letters + tokenText(right);
    return exprUnitGrow(ctx, exprPath, i, grown, {
      kind: 'token', path: [...exprPath, i], index: letters.length,
    }, { kind: 'token', path: [...exprPath, i + 1], index: letters.length });
  }
  if (!ctx.flagged && left !== null && left.type === 'unit') {
    return exprUnitGrow(ctx, exprPath, i - 1, tokenText(left) + letters, ctx.caret, ctx.caret);
  }
  // plain adjacency: splice a fresh sym cell at the seam
  return spliceExprSym(ctx, exprPath, i, letters);
}

/** The dot key inside an expr (`0.` birth / decimal join). */
function exprDotKey(ctx: Ctx, exprPath: Path, station: Station): EditingState {
  const dotted = numFromText('0.');
  if (dotted === null) return ctx.state;
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell') return ctx.state; // exprRowAt guarantees a cell ref into the expr
    const text = stationText(station);
    if (node.type === 'num' && !ctx.flagged) {
      if (text.includes('.')) return ctx.state; // second dot: silent no-op
      const next = numFromText(text.slice(0, offset) + '.' + text.slice(offset));
      if (next === null) return ctx.state;
      return place(ctx, next, replacePosOfRef(ref), { kind: 'token', path: station.path, index: offset + 1 });
    }
    if (node.type === 'unit' && !ctx.flagged && (offset === 0 || offset === text.length)) {
      const value = slotValue(node, 'value');
      if (value !== null && value.type === 'num' && !tokenText(value).includes('.')) {
        const joined = numFromText(tokenText(value) + '.');
        if (joined !== null) {
          return place(ctx, unitJson(joined, text), replacePosOfRef(ref), {
            kind: 'token', path: [...pathOfRef(ref), 'value'], index: tokenText(joined).length,
          });
        }
      }
    }
    const at = offset === 0 ? ref.index : ref.index + 1;
    return spliceExprCell(ctx, exprPath, at, dotted, { kind: 'token', path: [...exprPath, at], index: 2 });
  }
  const i = exprSeamOfStation(station, exprPath, cells.length);
  if (i === null) return ctx.state;
  const left = i > 0 ? cells[i - 1] : null;
  if (!ctx.flagged && left !== null && left.type === 'num' && !tokenText(left).includes('.')) {
    const joined = numFromText(tokenText(left) + '.');
    if (joined !== null) {
      return place(ctx, joined, replacePosOfRef(refOfPath([...exprPath, i - 1])), {
        kind: 'token', path: [...exprPath, i - 1], index: tokenText(joined).length,
      });
    }
  }
  return spliceExprCell(ctx, exprPath, i, dotted, { kind: 'token', path: [...exprPath, i], index: 2 });
}

/** Splice one glyph cell into the expr at the caret's seam (operators, parens);
 *  an interior token offset splits the token around the glyph cell. */
function exprGlyphKey(ctx: Ctx, exprPath: Path, station: Station, glyph: ExprGlyph): EditingState {
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  const i = exprSeamOfStation(station, exprPath, cells.length);
  if (i !== null) return spliceExprCell(ctx, exprPath, i, glyphJson(glyph), afterGlyphCaret(exprPath, i));
  if (station.kind === 'tok' && station.ref.at === 'cell') {
    // interior token offset: split the token around the glyph cell
    const { node, ref, offset } = station;
    const text = stationText(station);
    const split = tokenSplitAt(node, text, offset, exprTokenHalf);
    if (split === null) return ctx.state;
    const newCells = [...cells.slice(0, ref.index), split.left, glyphJson(glyph), split.right, ...cells.slice(ref.index + 1)];
    return replaceExprCells(ctx, exprPath, newCells, { kind: 'row', path: exprPath, index: ref.index + 2 });
  }
  return ctx.state;
}

/** One typed token inside an expr row (the flat surface). */
function exprTypeToken(ctx: Ctx, exprPath: Path, station: Station, token: TypedToken): EditingState {
  switch (token.t) {
    case 'space':
      // No gap cell is spliced (expr cells are never null) — Space only arms
      // the boundary flag; the seam renders from the gate while it persists.
      return armed(ctx);
    case 'comma':
      // fn args are exprs: the comma splits the arg at the caret.
      return exprCommaKey(ctx, exprPath, station);
    case 'operator':
      return exprGlyphKey(ctx, exprPath, station, OP_GLYPH[token.fn]);
    case 'groupOpen': {
      // `(` after a known-function sym cell converts it into an fn cell;
      // otherwise the ordinary `(` glyph splice.
      const converted = exprT5Convert(ctx, exprPath, station);
      if (converted !== null) return converted;
      return exprGlyphKey(ctx, exprPath, station, '(');
    }
    case 'groupClose':
      // A `)` with a call open to the caret's left (handled ahead of the
      // dispatch, see typeToken) is the fn's own fence; anywhere else it
      // splices as a glyph cell and never mints a fence token.
      return exprGlyphKey(ctx, exprPath, station, ')');
    case 'dot':
      return exprDotKey(ctx, exprPath, station);
    case 'leaf':
      if (token.node.type === 'num') return exprDigitKey(ctx, exprPath, station, String(token.node.value));
      if (token.node.type === 'sym') return exprLetterKey(ctx, exprPath, station, token.node.name);
      return ctx.state;
    case 'divide':
    case 'pow':
      // Structure keys grab the left-adjacent unit into a structure cell
      // whose slots hold exprs.
      return exprStructureKey(ctx, exprPath, station, token.t);
    case 'assign':
      // `=` splits a ROOT expr into the assign's lhs/rhs exprs.
      return exprAssignKey(ctx, exprPath, station);
    default:
      return ctx.state;
  }
}

// ——— The typing surface ———

/** Whether typing `token` at the current caret BIRTHS a fresh juxtaposed
 *  cell: in the flat row a letter into a number at an edge or a digit at a
 *  symbol's start (or against an armed boundary) splices a fresh cell instead
 *  of gluing, and that split is the typing-run BOUNDARY: the fresh symbol run
 *  is its own undo unit, so undo removes it wholesale and keeps the value.
 *  Pure. */
export function birthsImplicitPair(state: EditingState, token: TypedToken): boolean {
  if (token.t !== 'leaf') return false;
  const env = envelopeOf(state);
  if (!caretResolvesIn(env, state.caret)) return false;
  const station = stationOf(env, state.caret);
  if (station.kind !== 'tok') return false;
  const offset = station.offset;
  const len = stationText(station).length;
  if (token.node.type === 'sym') {
    if (station.node.type !== 'num') return false;
    return offset === 0 || offset === len; // edges splice, interior splits the number
  }
  if (token.node.type === 'num') {
    return station.node.type === 'sym' && (offset === 0 || state.caret.boundary === true);
  }
  return false;
}

/** Type one token into the session. Pure: returns the next state. Rejected
 *  keys are silent no-ops (the standing rejection pattern): the same state
 *  object comes back, nothing is logged. Throws EngineError only on an
 *  unresolvable caret (the editor treats the typed rejections as defined
 *  no-ops). `opts.coalesce`: when set by the controller (last action was
 *  typing), the emitted op extends the open undo unit instead of starting a
 *  new one — except at the structural emission sites (the function
 *  conversion), which always split the run (the `(`-press + conversion is one
 *  unit of its own). */
export function typeToken(state: EditingState, token: TypedToken, opts: { readonly coalesce?: boolean } = {}): EditingState {
  const env = envelopeOf(state);
  if (!caretResolvesIn(env, state.caret)) {
    throw new EngineError(
      'not-a-typing-point',
      `caret does not resolve in this envelope (${JSON.stringify(state.caret)})`,
    );
  }
  const ctx: Ctx = { env, state, caret: state.caret, flagged: state.caret.boundary === true, coalesce: opts.coalesce === true };
  // A `)` with a call open to the caret's left completes THAT call and fences
  // in the content standing between — ahead of every station reading, so the
  // fence never becomes a flat `)` glyph and never fills a □ argument.
  if (token.t === 'groupClose') {
    const fenced = closeFence(ctx);
    if (fenced !== null) return fenced;
  }
  const station0 = stationOf(env, state.caret);
  // The flat-row surface: a caret directly inside an expr's cells types
  // literal cells (glyphs included).
  const exprPath = exprRowAt(env, state.caret);
  if (exprPath !== null) return exprTypeToken(ctx, exprPath, station0, token);
  // An empty position holds flat content as ONE expr (root = expr | assign |
  // null, slots hold exprs) — the root, any structure slot, fn arg cells,
  // anything inside an expr subtree. Leaves, the dot, and glyph tokens wrap;
  // structure keys / assign / comma / space fall through to the non-expr
  // handlers below.
  if (station0.kind === 'void') {
    const wrapped = voidExprCell(token);
    if (wrapped !== null) {
      const hostPath = pathOfRef(station0.ref);
      const to: Caret = wrapped.cell.type === 'glyph'
        ? { kind: 'row', path: hostPath, index: 1 }
        : tokenEndCaret([...hostPath, 0], wrapped.cell);
      return place(ctx, wrapped.expr, posOf(station0.ref), to);
    }
  }
  switch (token.t) {
    case 'space':
      return station0.kind === 'tok' ? armed(ctx) : ctx.state;
    case 'comma':
      return commaKey(ctx);
    case 'dot':
      return nonExprDot(ctx, station0);
    case 'groupOpen':
      return nonExprOpen(ctx, station0);
    case 'groupClose':
      return nonExprGlyph(ctx, station0, ')');
    case 'operator':
      return nonExprGlyph(ctx, station0, OP_GLYPH[token.fn]);
    case 'divide':
    case 'pow':
      return nonExprStructureKey(ctx, station0, token.t);
    case 'assign':
      return nonExprAssign(ctx, station0);
    case 'leaf':
      if (token.node.type === 'num') return nonExprLeaf(ctx, station0, token.node, String(token.node.value));
      if (token.node.type === 'sym') return nonExprLeaf(ctx, station0, token.node, token.node.name);
      return ctx.state; // other leaf kinds: outside the typing keymap (no-op)
  }
}
