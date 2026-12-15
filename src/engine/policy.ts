// The literal typing surface (rework session 2a) — T1–T6 + the owner
// amendments (digit-glue, juxtaposition pairing, S-098; see
// docs/context/interaction.md). The governing principle: a formula row behaves
// like a text editor — a typed token appears at the caret, nothing
// restructures at edit time, and every resulting state is fromJSON-legal
// (storable + renders); evaluation refusals live in the structural gates,
// never here. One typed token = exactly one mechanical op = one log entry
// (U1 run coalescing is session 5).
//
// Station model: every resolvable caret is one of four typing stations —
// a VOID (operand-expected: empty root, empty fixed slot, null args cell —
// also the natural-continue dive of a node caret on an incomplete container),
// a TOKEN (a num/sym at a text offset; a node caret on a leaf reads as the
// token's right edge), a SEAM (an args-row station, the N2 one-station gap),
// or an AFTER station (directly after a complete non-row node — a caret on a
// complete group/fn/frac keeps typing against it as a whole).
//
// Seam adjacency (N2): a typed character lands directly before the
// right-adjacent cell (the one-station gap around a glyph has no glyph
// between it and that cell); gluing crosses glyphs and commas (a letter
// glues into the right token, a digit joins the left symbol's name), while
// juxtaposition — glyph-less adjacency materialized as an implicit-multiply
// pair — bonds the typed token with the closest glyph-free-adjacent cell:
// number/right-side pairs first where both sides are free, the left partner
// at row ends. Juxtaposition never shares an n-ary row with explicit glyphs
// (owner-confirmed mixed-row definition): pairs materialize as their own
// `implicit` subrows nested in the untouched row.
//
// The Space key arms a boundary flag on the caret (S-021/S-022): the next
// same-type input starts a new node instead of gluing — no visible mark, no
// tree change, no log entry (movement-like state); inside a token it splits
// it (S-098's forced number-number adjacency included, as the S-098 editing
// state: storable, rendered with the seam marker, refused at evaluation
// while it persists).

import type { Envelope, ExprGlyph, NodeJson } from '../ast/json.js';
import { exprSeamIndicesJson, exprUnitTokensJson, type ExprUnitTokenJson } from '../ast/validation.js';
import { defaultStaticVocabulary, isSymNameLegal } from '../ast/vocabulary.js';
import {
  caretResolvesIn,
  isRowNode,
  isTokenNode,
  nodeAt,
  pathOfRef,
  refOfPath,
  rowArgs,
  slotValue,
  slotsOf,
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
  closeFenceToken,
  edgeCell,
  isImplicitRow as rowImplicit,
  pairLegalJson,
  refPosition,
  replacePosOfRef,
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

/** Row-kind operator glyphs the typing surface inserts literally (T1).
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

/** A head-less re-bind pair (D7's own retyping surface, S-077/S-086): an
 *  implicit juxtaposition row whose LAST cell is a dangling close-fence
 *  token — the surviving payload of a head/open-fence delete. Its cells
 *  are waiting for the re-typed `name(`: letters SEED the head symbol as a
 *  fresh leading cell (the head-swap workflow, the owner's B-22 live
 *  check), and `(` then re-heads the content over the waiting fence. */
const rebindTail = (row: NodeJson): boolean => {
  if (!rowImplicit(row)) return false;
  const args = rowArgs(row);
  return args.length >= 2 && args[args.length - 1] !== null &&
    (args[args.length - 1] as { type?: string }).type === 'fence';
};

export const fnJson = (name: string, args: (NodeJson | null)[], close: boolean): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };

export const groupJson = (child: NodeJson | null, close: boolean): NodeJson =>
  ({ type: 'group', parens: 'always', child, ...(close ? {} : { close: false }) }) as NodeJson;

/** The glyph-less juxtaposition pair: its own implicit-multiply subrow. */
export const implicitPair = (a: NodeJson | null, b: NodeJson | null): NodeJson =>
  ({ type: 'op', op: 'multiply', args: [a, b], implicit: true }) as NodeJson;

/** A num from literal text (digits + one dot; a trailing dot is the
 *  in-progress `dot` state, T4). Null when unrepresentable. */
export const numFromText = (text: string): NodeJson | null => {
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return text.endsWith('.') ? ({ type: 'num', value, dot: true } as NodeJson) : ({ type: 'num', value } as NodeJson);
};

/** The session's unit name set (S-051: the vocabulary the conversion and
 *  fromJSON both gate against — the session's own list, never the default
 *  when a custom vocabulary was opened with). */
export const unitSetOf = (state: EditingState): ReadonlySet<string> =>
  new Set(state.vocabulary?.units ?? defaultStaticVocabulary.units);

/** ——— Unit label runs (S-104) ———
 *  Attached units are granular: the label is a letter run addressed by
 *  in-token carets. Typing letters/digits into the label EXTENDS the run —
 *  unit-ness re-validates at the edit (fromJSON gates unit labels, so the
 *  knot cannot survive an unknown label): a still-known label stays an
 *  attached unit; an unknown label reverts to the ordinary symbol pair
 *  (the derived reversion — the value juxtaposed with the grown run,
 *  a fresh pair that REPLACES the unit, so its symbol lives one level
 *  deeper: `toReverted` addresses it). */
function unitGrow(
  ctx: Ctx,
  target: { readonly node: NodeJson | null; readonly path: Path },
  grown: string,
  toKept: Caret,
  toReverted: Caret,
): EditingState {
  const value = (target.node as { value: NodeJson | null }).value;
  if (value === null) return ctx.state;
  const at = replacePosOf(refOfPath(target.path));
  if (unitSetOf(ctx.state).has(grown)) {
    return place(ctx, unitJson(value, grown), at, toKept);
  }
  return place(ctx, implicitPair(value, symFromText(grown)), at, toReverted);
}

/** An op row (n-ary, so same-op glyphs render between the cells). */
const opRow = (fn: OperatorFn, args: (NodeJson | null)[]): NodeJson =>
  ({ type: 'op', op: fn, args }) as NodeJson;

/** Clone an op/fn row with new cells, preserving name/implicit/close. */
export function rowClone(kind: NodeJson, cells: readonly (NodeJson | null)[]): NodeJson {
  if (kind.type === 'fn') {
    return fnJson((kind as { name: string }).name, [...cells], (kind as { close?: boolean }).close !== false);
  }
  const implicit = rowImplicit(kind);
  return {
    type: 'op',
    op: (kind as { op: string }).op,
    args: [...cells],
    ...(implicit ? { implicit: true } : {}),
  } as NodeJson;
}

// ——— Positions ———

/** The insert-position a ref addresses (an args cell fills its pending null). */
const posOf = (ref: Ref): Position => refPosition(ref, 'fill');

const replacePosOf = replacePosOfRef;

const pathOf = pathOfRef;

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

/** The innermost unclosed open fence to the caret's left (S-097): the
 *  deepest group/fn ancestor carrying close === false. */
function unclosedOf(env: Envelope, caret: Caret): Ancestor | null {
  for (const anc of ancestorsOf(env, caret)) {
    if ((anc.node.type === 'group' || anc.node.type === 'fn') && (anc.node as { close?: boolean }).close === false) {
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

// ——— Edge descent: op rows are transparent at their flanks ———

// ——— Stations ———

interface TokenStation {
  readonly kind: 'tok';
  readonly node: NodeJson;
  readonly ref: Ref;
  readonly path: Path;
  readonly offset: number;
  /** Which sub label string the caret addresses (T9; present exactly on
   *  sub nodes — the station's text is then that label). */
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
  /** 4b-1 OA-flank-stations: typing at the LEFT flank pairs the fresh
   *  token directly BEFORE the structure (inserts a node directly
   *  adjacent); absent/`false` = the ordinary after-station pairing. */
  readonly before?: boolean;
}

interface VoidStation {
  readonly kind: 'void';
  readonly ref: Ref;
  readonly path: Path;
}

type Station = TokenStation | SeamStation | AfterStation | VoidStation;

/** The text a token station addresses: the caret's sub label when the node
 *  is a sub (T9), else the node's own token text. */
const stationText = (station: TokenStation): string =>
  station.label !== undefined ? subLabelText(station.node, station.label) : tokenText(station.node);

/** One half of a split num/sym token text; null when unrepresentable. */
const tokenHalf = (node: NodeJson, s: string): NodeJson | null =>
  node.type === 'sym' ? symFromText(s) : numFromText(s);

/** One half of a split EXPR token cell (chunk 6 rewire): a sym half must keep
 *  ruling 6's identifier shape — a digit-leading half (`b2` split at offset 1)
 *  reads as a number cell instead; anything else unrepresentable refuses. */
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
        // 4b-1 OA-flank-stations: the flank is a typing station against the
        // structure AS A WHOLE — a typed token pairs directly adjacent
        // (before/after per the side); the void natural-continue never
        // applies through a flank (the side field wins).
        return {
          kind: 'after',
          node,
          ref: refOfPath(caret.path),
          path: caret.path,
          before: caret.side === 'left',
        };
      }
      if (node.type === 'fence') {
        // 2026-12-14 testlog (flag seq 480): a side-less node caret on a fence
        // glyph paints IN FRONT of it (the closeKey landing) — typing pairs
        // against the left edge; an operator never crosses the glyph.
        return { kind: 'after', node, ref: refOfPath(caret.path), path: caret.path, before: true };
      }
      if (isTokenNode(node)) {
        return { kind: 'tok', node, ref: refOfPath(caret.path), path: caret.path, offset: tokenText(node).length };
      }
      const empty = firstEmpty(node);
      if (empty !== null) {
        // Natural continue (session-3): typing at a container with a
        // pending slot/cell continues inside it.
        return 'slot' in empty
          ? { kind: 'void', ref: { at: 'slot', path: caret.path, slot: empty.slot }, path: caret.path }
          : { kind: 'void', ref: { at: 'cell', path: caret.path, index: empty.index }, path: caret.path };
      }
      if (node.type === 'op' || node.type === 'fn' || node.type === 'expr') {
        // An expr's cells are never null, so a node caret on the expr itself
        // always reads as the row's END seam (2026-12-15 rework, chunk 2).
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

/** OA-seam-family (2): a token edge standing at a LEGAL implicit pair's gap
 *  IS the pair's seam — every typed key re-dispatches through the row seam,
 *  where the key class decides the channel (digit/`.` → the left number,
 *  letter → the right side — glue into a symbol or seed a new symbol before a
 *  group/structure, operator → an ordinary glyph insert between). Both edge
 *  twins (the right cell's offset 0, the left cell's in-token end) redirect to
 *  the same seam index. Illegal pairs keep their edge stations' own behavior
 *  (the key class cannot disambiguate the side there). */
function legalSeamRedirect(env: Envelope, station: TokenStation): SeamStation | null {
  const ref = station.ref;
  if (ref.at !== 'cell') return null;
  const row = nodeAt(env, ref.path);
  if (row === null || !rowImplicit(row)) return null;
  const args = rowArgs(row);
  const text = stationText(station);
  if (
    station.offset === 0 &&
    ref.index > 0 &&
    args[ref.index - 1] !== null &&
    args[ref.index] !== null &&
    pairLegalJson(args[ref.index - 1] as NodeJson, args[ref.index] as NodeJson)
  ) {
    return { kind: 'seam', row, path: ref.path, index: ref.index, args };
  }
  if (
    station.offset === text.length &&
    ref.index + 1 < args.length &&
    args[ref.index] !== null &&
    args[ref.index + 1] !== null &&
    pairLegalJson(args[ref.index] as NodeJson, args[ref.index + 1] as NodeJson)
  ) {
    return { kind: 'seam', row, path: ref.path, index: ref.index + 1, args };
  }
  return null;
}

/** 2026-12-13 testlog cluster 2 (rec-mxlw8pmu-1): a token edge at offset 0 of
 *  a pow's BASE slot — with a bare-token base and the pow itself in a row
 *  cell — is the pixel twin of the pow cell's left seam (that flank station
 *  was retired in the same cluster's chunk 2), so every typed key
 *  re-dispatches to the seam, where the key class decides the channel
 *  (digit → juxtapose before the pow cell, operator → the flat row splice,
 *  Space → the eager gap). Guards: offset 0 only, no sub label, bare-token
 *  base only, cell-ref pow only (a lone-root / in-slot pow has no seam to
 *  redirect to — its base@0 keeps the in-token behavior). */
function powBaseSeamRedirect(env: Envelope, station: TokenStation): SeamStation | null {
  const ref = station.ref;
  if (ref.at !== 'slot' || ref.slot !== 'base' || station.offset !== 0 || station.label !== undefined) return null;
  const pow = nodeAt(env, ref.path);
  if (pow === null || pow.type !== 'pow') return null;
  const base = slotValue(pow, 'base');
  if (base === null || !isTokenNode(base)) return null;
  const powRef = refOfPath(ref.path);
  if (powRef.at !== 'cell') return null;
  const row = nodeAt(env, powRef.path);
  if (row === null || (row.type !== 'op' && row.type !== 'fn')) return null;
  return { kind: 'seam', row, path: powRef.path, index: powRef.index, args: rowArgs(row) };
}

/** The token-edge → row-seam redirects, in precedence order. */
const tokenSeamRedirect = (env: Envelope, station: TokenStation): SeamStation | null =>
  legalSeamRedirect(env, station) ?? powBaseSeamRedirect(env, station);

// ——— Fence pairing: the paren-highlight matcher (2026-12-14 redesign) ———
//
// Pure read-only matchers over the envelope — no DOM, no state change, no log
// entry. The editor resolves the glyph pair these return for the caret paint
// and the hover wash. A dangling fence resolves to null and gets no paint.

/** Which edge of a fenced container: its open paren or its close paren. */
export type FenceSide = 'open' | 'close';

/** A fence glyph addressed by owning node path + side — the same key shape
 *  the editor's fenceGlyphs element map carries. */
export interface FenceRef {
  readonly path: Path;
  readonly side: FenceSide;
}

const samePath = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((step, i) => step === b[i]);

/** A group/fn renders its own close fence exactly when close !== false. */
const containerClosed = (node: NodeJson): boolean => (node as { close?: boolean }).close !== false;

/** DFS pre-order for the first fence token whose `open` addresses `target`
 *  (deterministic scan order; the fromJSON gate bounds `open` to an unclosed
 *  container, but several tokens may reference it — the first wins). */
function fenceTokenWithOpen(env: Envelope, target: Path): Path | null {
  const visit = (node: NodeJson | null, path: Path): Path | null => {
    if (node === null) return null;
    if (node.type === 'fence') {
      const open = (node as { open?: unknown }).open;
      return Array.isArray(open) && samePath(open as Path, target) ? path : null;
    }
    if (isRowNode(node)) {
      const args = rowArgs(node);
      for (let i = 0; i < args.length; i += 1) {
        const hit = visit(args[i], [...path, i]);
        if (hit !== null) return hit;
      }
      return null;
    }
    for (const slot of slotsOf(node)) {
      const hit = visit(slotValue(node, slot), [...path, slot]);
      if (hit !== null) return hit;
    }
    return null;
  };
  return visit(env.root, []);
}

/** The partner glyph of the fence at `path`/`side`, or null when dangling:
 *  a close:false group/fn with no referencing fence token, a fence token
 *  whose `open` is omitted/null (or resolves to anything but an unclosed
 *  group/fn), a close side on a close:false container (no glyph renders
 *  there), an open side on a fence token, or a non-fence node. */
export function fencePartnerOf(env: Envelope, path: Path, side: FenceSide): FenceRef | null {
  const node = nodeAt(env, path);
  if (node === null) return null;
  if (node.type === 'fence') {
    if (side !== 'close') return null;
    const open = (node as { open?: unknown }).open;
    if (!Array.isArray(open)) return null; // dangling close token
    const target = nodeAt(env, open as Path);
    if (target === null || (target.type !== 'group' && target.type !== 'fn')) return null;
    if (containerClosed(target)) return null; // open must address an UNclosed container
    return { path: open as Path, side: 'open' };
  }
  if (node.type === 'group' || node.type === 'fn') {
    if (side === 'open') {
      if (containerClosed(node)) return { path, side: 'close' };
      const token = fenceTokenWithOpen(env, path);
      return token === null ? null : { path: token, side: 'close' };
    }
    if (!containerClosed(node)) return null;
    return { path, side: 'open' };
  }
  return null;
}

/** The fence glyph a row cell exposes at the given edge: a fence token is one
 *  close glyph (both edges address it); a group/fn exposes its open paren at
 *  the left edge and its close paren at the right edge (only when the close
 *  renders). */
function cellFence(env: Envelope, cellPath: Path, edge: 'left' | 'right'): FenceRef | null {
  const node = nodeAt(env, cellPath);
  if (node === null) return null;
  if (node.type === 'fence') return { path: cellPath, side: 'close' };
  if (node.type === 'group' || node.type === 'fn') {
    if (edge === 'left') return { path: cellPath, side: 'open' };
    return containerClosed(node) ? { path: cellPath, side: 'close' } : null;
  }
  return null;
}

/** The fence glyph the row at `rowPath` itself exposes at the given edge — an
 *  fn's parens around its args row, a group's parens around its child row
 *  ([...groupPath, 'child']). Other rows (root, op cells, structure slots)
 *  have no fence of their own. */
function rowEdgeFence(env: Envelope, rowPath: Path, edge: 'left' | 'right'): FenceRef | null {
  const row = nodeAt(env, rowPath);
  if (row !== null && row.type === 'fn') {
    if (edge === 'left') return { path: rowPath, side: 'open' };
    return containerClosed(row) ? { path: rowPath, side: 'close' } : null;
  }
  if (rowPath[rowPath.length - 1] === 'child') {
    const groupPath = rowPath.slice(0, -1);
    const parent = nodeAt(env, groupPath);
    if (parent !== null && parent.type === 'group') {
      if (edge === 'left') return { path: groupPath, side: 'open' };
      return containerClosed(parent) ? { path: groupPath, side: 'close' } : null;
    }
  }
  return null;
}

/** The fence glyph touching seam `index` of the row at `rowPath` on the given
 *  side: the adjacent cell's edge fence, or the row container's own fence at
 *  the row's ends. */
function seamTouch(env: Envelope, rowPath: Path, index: number, edge: 'left' | 'right'): FenceRef | null {
  const row = nodeAt(env, rowPath);
  if (row === null || !isRowNode(row)) return null;
  const args = rowArgs(row);
  if (edge === 'right') {
    return index < args.length ? cellFence(env, [...rowPath, index], 'left') : rowEdgeFence(env, rowPath, 'right');
  }
  return index > 0 ? cellFence(env, [...rowPath, index - 1], 'right') : rowEdgeFence(env, rowPath, 'left');
}

/** A group's child slot exposes the group's parens: open at the content
 *  start, close at the content end (when the close renders). */
function childSlotFence(env: Envelope, groupPath: Path, edge: 'left' | 'right'): FenceRef | null {
  const parent = nodeAt(env, groupPath);
  if (parent === null || parent.type !== 'group') return null;
  if (edge === 'left') return { path: groupPath, side: 'open' };
  return containerClosed(parent) ? { path: groupPath, side: 'close' } : null;
}

/** The fence glyph the caret touches (owner rulings 2026-12-14): when parens
 *  touch both sides of the caret the RIGHT one wins (`)|)` paints the second);
 *  with no paren on the right, the left one counts; a caret inside nested
 *  groups touches only the innermost enclosing pair (adjacency makes that
 *  automatic). A side-less node caret standing on a fence token touches that
 *  glyph itself. A dangling touch still resolves here — fencePartnerOf decides
 *  the paint (null = no paint). */
export function fenceAtCaret(env: Envelope, caret: Caret): FenceRef | null {
  if (caret.kind === 'node') {
    const onNode = nodeAt(env, caret.path);
    if (onNode !== null && onNode.type === 'fence') return { path: caret.path, side: 'close' };
  }
  const station = stationOf(env, caret);
  let left: FenceRef | null = null;
  let right: FenceRef | null = null;
  switch (station.kind) {
    case 'void': {
      const ref = station.ref;
      if (ref.at === 'cell') {
        left = seamTouch(env, ref.path, ref.index, 'left');
        right = seamTouch(env, ref.path, ref.index + 1, 'right');
      } else if (ref.at === 'slot' && ref.slot === 'child') {
        left = childSlotFence(env, ref.path, 'left');
        right = childSlotFence(env, ref.path, 'right');
      }
      break;
    }
    case 'seam': {
      left = seamTouch(env, station.path, station.index, 'left');
      right = seamTouch(env, station.path, station.index, 'right');
      break;
    }
    case 'tok': {
      const ref = station.ref;
      const len = stationText(station).length;
      if (ref.at === 'cell') {
        if (station.offset === 0) left = seamTouch(env, ref.path, ref.index, 'left');
        if (station.offset === len) right = seamTouch(env, ref.path, ref.index + 1, 'right');
      } else if (ref.at === 'slot' && ref.slot === 'child') {
        if (station.offset === 0) left = childSlotFence(env, ref.path, 'left');
        if (station.offset === len) right = childSlotFence(env, ref.path, 'right');
      }
      break;
    }
    case 'after': {
      if (station.before === true) {
        right = cellFence(env, station.path, 'left');
      } else {
        const ref = station.ref;
        left = cellFence(env, station.path, 'right');
        if (ref.at === 'cell') right = seamTouch(env, ref.path, ref.index + 1, 'right');
        else if (ref.at === 'slot' && ref.slot === 'child') right = childSlotFence(env, ref.path, 'right');
      }
      break;
    }
  }
  return right ?? left;
}

// ——— Expr paren pairing + seam: cell-ref matchers (2026-12-15 rework, chunk 2) ———
//
// Pure read-only matchers over the envelope — no DOM, no state change, no log
// entry. Ruling 4: paren pairing is a LOCAL stack-scan per expr (multiple
// pairs per expr fine; cross-expr parens never match — both sides unbalanced
// resolve to null). Ruling 5: the seam is not a typing state — it is rendered
// FROM THE GATE (exprSeamIndices) wherever two operand units sit adjacent
// illegally; fences never seam. The editor's paint/hover (chunk 4) consumes
// these exactly like fencePartnerOf/fenceAtCaret.

/** The expr row the caret DIRECTLY addresses (its cells / row / a glyph
 *  cell), or null when the caret is outside any expr or nested deeper inside
 *  a structure cell of one (those keep the v1 station readings until the
 *  structure-interop chunk). */
function exprRowAt(env: Envelope, caret: Caret): Path | null {
  switch (caret.kind) {
    case 'row':
      return nodeAt(env, caret.path)?.type === 'expr' ? caret.path : null;
    case 'node': {
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      if (node.type === 'expr') return caret.path;
      // Any cell of an expr (glyph, token, structure — chunk 6 rewire: a
      // flank/node caret standing on a cell also types into the flat row).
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
 *  gate's own pairwise check per boundary (ruling 5), computed on the raw
 *  cells (ast/validation.ts exprSeamIndicesJson). The editor renders the
 *  seam markers at exactly these indices. Null when `exprPath` is not an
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
  /** U1 (rework session 5): the controller asked for typing-run coalescing
   *  (the last action was typing and this token is typing-class). Structural
   *  emissions (the T5 function conversion) pass `structural` and split the
   *  run regardless — the `(`-press + conversion is its own unit (S-085). */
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
  // The mroot □-index flag-drop (consolidated cleanup session, 2026-11-10;
  // supersedes the session-5 rider's ValidationError rejection): filling an
  // mroot's empty □ index slot drops the `mroot: true` flag — the flag marks
  // the EMPTY index only and fromJSON rejects it combined with content. The
  // slot fill becomes a whole-owner replace without the flag; the tree shape
  // at the index path is unchanged, so the op's `to` caret resolves as-is.
  if (at.at === 'slot' && at.slot === 'index' && node !== null) {
    const owner = nodeAt(ctx.env, at.path);
    if (owner !== null && owner.type === 'root' && (owner as { mroot?: boolean }).mroot === true) {
      const rebuilt = { ...(owner as unknown as Record<string, unknown>) };
      delete rebuilt.mroot;
      rebuilt.index = node;
      return applyPlace(ctx, { op: 'place', node: rebuilt as NodeJson, at: replacePosOf(refOfPath(at.path)), to }, opts);
    }
  }
  return applyPlace(ctx, { op: 'place', node, at, to }, opts);
};

/** place through the reducer, with the operand hard-rule backstop folded in:
 *  an op that would produce an unfenced multi-node pow base / multiply
 *  operand is a defined silent no-op here (the same state object back, nothing
 *  logged) — the reducer's EngineError('contract-rejected') is caught; every
 *  other error propagates. */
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

/** OA-token-end (rework 4a): the in-token end state of a freshly typed
 *  leaf token — typing never leaves a whole-node caret on the fresh token
 *  (the state that painted at the element's left edge). Non-text leaves
 *  keep the node caret. */
function tokenEndCaret(path: Path, node: NodeJson): Caret {
  if (isTokenNode(node)) return { kind: 'token', path, index: tokenText(node).length };
  return { kind: 'node', path };
}

/** The caret for a freshly juxtaposed token: inside a `0.`
 *  number after its dot (S-012/S-033), inside a fresh group's content slot
 *  (T6 — typing continues between the fences), at a fresh subscript's base
 *  label (T9 — the template's first empty string), the fresh fence's pair
 *  seam (the position right after the glyph token), else the IN-TOKEN end
 *  of the inserted token (OA-token-end — never a whole-node caret, and
 *  never the pair's trailing seam, which would duplicate the token end's
 *  visual spot). */
function pairCaret(base: Path, cell: number, newTok: NodeJson): Caret {
  if (newTok.type === 'num' && (newTok as { dot?: boolean }).dot === true) {
    return { kind: 'token', path: [...base, cell], index: 2 };
  }
  if (newTok.type === 'group') {
    return { kind: 'slot', path: [...base, cell], slot: 'child' };
  }
  if (newTok.type === 'sub') {
    return { kind: 'token', path: [...base, cell], index: 0, label: 'base' };
  }
  if (newTok.type === 'fence') {
    return { kind: 'row', path: base, index: cell + 1 };
  }
  return { kind: 'token', path: [...base, cell], index: tokenText(newTok).length };
}

/** A leaf typed into a VOID station fills it mechanically, caret at the
 *  fresh token's end (OA-token-end). */
const voidPlace = (ctx: Ctx, station: VoidStation, payload: NodeJson): EditingState =>
  place(ctx, payload, posOf(station.ref), tokenEndCaret(pathOf(station.ref), payload));

/** The shared before/after flag of the flank stations (4b-1 OA-flank-stations):
 *  true = the LEFT flank pairs a typed token directly BEFORE the structure. */
interface FlankPair {
  readonly before?: boolean;
}

/** Pair the station's node with a freshly typed token (4b-1 OA-flank-stations):
 *  the ordinary after-station pairs node→token with the caret on the fresh
 *  token (cell 1); the LEFT flank pairs token→node — typing inserts a node
 *  directly BEFORE the structure — with the caret on the fresh token
 *  (cell 0). */
function pairAgainst(ctx: Ctx, station: { readonly node: NodeJson; readonly ref: Ref } & FlankPair, newTok: NodeJson, caretAt: (cell: number) => Caret): EditingState {
  const at = replacePosOf(station.ref);
  // HARD RULE (2026-12-13): juxtaposition onto a multi-cell row pairs with the
  // row's EDGE cell only — the row is never an unfenced multiply operand
  // (`2+3` flank + `5` → add[2, imp(3,5)], never imp{add(2,3), 5}).
  if (station.node.type === 'op') {
    const split = mulRowEdgeSplit(station.node, station.before === true);
    if (split !== null) {
      const pair = station.before === true
        ? implicitPair(newTok, split.edge)
        : implicitPair(split.edge, newTok);
      const cells = [...split.cells.slice(0, split.index), pair, ...split.cells.slice(split.index + 1)];
      const newNode = cells.length === 1 ? pair : rowClone(station.node, cells);
      const base = pathOf(station.ref);
      const pairPath = cells.length === 1 ? base : [...base, split.index];
      return place(ctx, newNode, at, pairCaret(pairPath, station.before === true ? 0 : 1, newTok));
    }
  }
  return station.before
    ? place(ctx, implicitPair(newTok, station.node), at, caretAt(0))
    : place(ctx, implicitPair(station.node, newTok), at, caretAt(1));
}

/** Juxtapose `newTok` against the token station's node — before, after, or
 *  as the flat interior split (a different-type key between the halves,
 *  T3/S-029-style; S-031's number·symbol·number shape). */
function juxtaposeToken(ctx: Ctx, station: TokenStation, newTok: NodeJson, side: 'before' | 'after' | 'split'): EditingState {
  const { node, ref, offset } = station;
  const text = stationText(station);
  const at = replacePosOf(ref);
  const base = pathOf(ref);
  if (side === 'split' && offset > 0 && offset < text.length) {
    const left = tokenHalf(node, text.slice(0, offset));
    const right = tokenHalf(node, text.slice(offset));
    if (left === null || right === null) return ctx.state;
    const payload = { type: 'op', op: 'multiply', args: [left, newTok, right], implicit: true } as NodeJson;
    return place(ctx, payload, at, pairCaret(base, 1, newTok));
  }
  const after = side === 'after' || (side === 'split' && offset === text.length);
  if (after) {
    return place(ctx, implicitPair(node, newTok), at, pairCaret(base, 1, newTok));
  }
  return place(ctx, implicitPair(newTok, node), at, pairCaret(base, 0, newTok));
}

// ——— The seam core (shared leaf/juxtaposition mechanics) ———

interface Seam {
  readonly station: SeamStation;
  readonly atEnd: boolean;
  readonly atStart: boolean;
  readonly left: { readonly node: NodeJson | null; readonly path: Path } | null;
  readonly right: { readonly node: NodeJson | null; readonly path: Path } | null;
  readonly freeLeft: boolean;
}

function seamOf(env: Envelope, station: SeamStation): Seam {
  const { args, index, row } = station;
  const atEnd = index === args.length;
  // Digits/dots bond LEFT only across glyph-free adjacency — a separator
  // glyph at the station forbids extending the left neighbor's text.
  const freeLeft = index > 0 && (rowImplicit(row) || atEnd);
  return {
    station,
    atEnd,
    atStart: index === 0,
    left: index > 0 ? edgeCell(env, [...station.path, index - 1], 'last') : null,
    right: index < args.length ? edgeCell(env, [...station.path, index], 'first') : null,
    freeLeft,
  };
}

/** Glue a letter into the right symbol's front (crosses glyphs/commas — N2),
 *  the caret directly after the inserted text. */
function glueFront(ctx: Ctx, target: { node: NodeJson | null; path: Path }, text: string): EditingState {
  const name = tokenText(target.node as NodeJson);
  return place(ctx, symFromText(text + name), replacePosOf(refOfPath(target.path)), {
    kind: 'token', path: target.path, index: text.length,
  });
}

/** Glue into the left symbol's name / extend the left number's text (the
 *  seam survives the replace — still directly after the grown token). */
function growLeft(
  ctx: Ctx,
  target: { node: NodeJson | null; path: Path },
  grown: NodeJson,
): EditingState {
  return apply1(ctx, { op: 'insert', node: grown, at: replacePosOf(refOfPath(target.path)) });
}

/** A typed leaf at a seam fills a PENDING null when one sits adjacent:
 *  the null cell directly left of the seam (S-003's flow — `+|a` + typing
 *  `1` yields `1+a`), or the right edge's leading pending cell (S-006's
 *  continuation — the relocated glyph waits for its left operand). Returns
 *  null when neither applies (the caller walks its own rules on). */
function seamPendingFill(
  ctx: Ctx,
  station: SeamStation,
  seam: Seam,
  leaf: NodeJson,
  cellTo: (path: Path) => Caret,
): EditingState | null {
  if (station.index > 0 && station.args[station.index - 1] === null) {
    return place(ctx, leaf, { at: 'fill', path: station.path, index: station.index - 1 }, cellTo([...station.path, station.index - 1]));
  }
  if (seam.right !== null && seam.right.node === null) {
    // the right edge descends into a row whose first cell is pending
    return place(ctx, leaf, { at: 'fill', path: seam.right.path, index: 0 }, cellTo([...seam.right.path, 0]));
  }
  return null;
}

/** Juxtapose `payload` before the seam's right-adjacent cell. */
const juxtaposeRight = (
  ctx: Ctx,
  target: { readonly node: NodeJson | null; readonly path: Path },
  payload: NodeJson,
  to: Caret,
): EditingState => place(ctx, implicitPair(payload, target.node), replacePosOf(refOfPath(target.path)), to);

/** Juxtapose `payload` after the seam's left-adjacent cell (the mirror). */
const juxtaposeLeft = (
  ctx: Ctx,
  target: { readonly node: NodeJson | null; readonly path: Path },
  payload: NodeJson,
  to: Caret,
): EditingState => place(ctx, implicitPair(target.node, payload), replacePosOf(refOfPath(target.path)), to);

/** Splice `payload` in as a fresh cell at the seam. */
const spliceCell = (ctx: Ctx, station: SeamStation, payload: NodeJson, to: (path: Path) => Caret): EditingState =>
  place(ctx, payload, { at: 'row', path: station.path, index: station.index }, to([...station.path, station.index]));

// ——— Digits ———

function digitKey(ctx: Ctx, station: Station, digits: string): EditingState {
  const num = numFromText(digits);
  if (num === null) return ctx.state;
  switch (station.kind) {
    case 'void':
      return voidPlace(ctx, station, num);
    case 'tok':
      return digitAtToken(ctx, station, digits, num);
    case 'after':
      // 4b-1 OA-flank-stations: the left flank pairs the digit directly
      // BEFORE the structure.
      return pairAgainst(ctx, station, num, (cell) => ({
        kind: 'token', path: [...pathOf(station.ref), cell], index: digits.length,
      }));
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      // 0. a pending null — left of the seam (S-003's `+|a` + `1` → 1+a) or
      //    at the right edge (S-006's continuation: `−|×b` + `2` → 2×b) —
      //    takes the leaf first.
      const filled = seamPendingFill(ctx, station, seam, num, (path) => tokenEndCaret(path, num));
      if (filled !== null) return filled;
      // 1. digit-glue: join the left symbol's name (letters to its left) —
      //    or append onto a left unit label (S-104's run; the grown label
      //    re-validates at the edit).
      if (seam.left !== null && seam.left.node !== null && !ctx.flagged) {
        if (seam.left.node.type === 'sym') {
          return growLeft(ctx, seam.left, symFromText(tokenText(seam.left.node) + digits));
        }
        if (seam.left.node.type === 'unit') {
          return unitGrow(ctx, seam.left, tokenText(seam.left.node) + digits, ctx.caret, ctx.caret);
        }
      }
      // 2. extend the left number's text (glyph-free adjacency only).
      if (seam.freeLeft && seam.left !== null && seam.left.node !== null && seam.left.node.type === 'num' && !ctx.flagged) {
        const grown = numFromText(tokenText(seam.left.node) + digits);
        if (grown !== null) return growLeft(ctx, seam.left, grown);
      }
      // 3. merge with a right-hand number (the chars land directly before it).
      if (seam.right !== null && seam.right.node !== null && seam.right.node.type === 'num') {
        const merged = numFromText(digits + tokenText(seam.right.node));
        if (merged !== null) {
          return place(ctx, merged, replacePosOf(refOfPath(seam.right.path)), {
            kind: 'token', path: seam.right.path, index: digits.length,
          });
        }
      }
      // 4. juxtapose onto the right cell — the number-before-X pair; the
      //    caret is the typed number's in-token end (OA-token-end — the
      //    pair seam right of it painted at the same spot).
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, num, { kind: 'token', path: [...seam.right.path, 0], index: digits.length });
      }
      // 5. row end: juxtapose onto the left cell ([x, 5] + `7` → x+5·7 —
      //    with the Space flag on, the S-098 editing state).
      if (seam.left !== null && seam.left.node !== null) {
        return juxtaposeLeft(ctx, seam.left, num, { kind: 'token', path: [...seam.left.path, 1], index: digits.length });
      }
      // 6. no neighbor at all (an empty row): a fresh cell.
      return spliceCell(ctx, station, num, (p) => ({ kind: 'token', path: p, index: digits.length }));
    }
  }
}

function digitAtToken(ctx: Ctx, station: TokenStation, digits: string, num: NodeJson): EditingState {
  const { node, ref, offset } = station;
  const text = stationText(station);
  if (node.type === 'sym') {
    // Digit-glue: digits are symbol-name characters wherever letters exist
    // to their left; before letters (offset 0) a digit starts a number.
    if (offset > 0 && !ctx.flagged) {
      return growLeft(ctx, { node, path: station.path }, symFromText(text.slice(0, offset) + digits + text.slice(offset)));
    }
    return juxtaposeToken(ctx, station, num, offset === 0 ? 'before' : 'after');
  }
  if (node.type === 'unit') {
    // S-104 + the digit-glue amendment: a digit inside a unit label extends
    // the run text (the label re-validates at the edit — a digit adding an
    // unknown label reverts to the symbol pair). Against the armed boundary a
    // digit juxtaposes instead.
    // Amended 2026-12-14 (testlog flag seq 23, owner ruling): at the label's
    // RIGHT edge (offset len, the unit's right edge `50 mm|`) EVERY digit
    // glues into the LABEL — text-editor behavior, the digit lands at the
    // caret (`50 mm|` + `5` → `50·mm5`, never the `505 mm` reorder).
    // Digit-suffixed names (m2/m3/m5/…) are blocked as units, so the run
    // reverts to the [value, symbol] pair; for `2`/`3` the suggestion band
    // additionally opens with the pow-unit alias (Tab converts the m2 to a
    // structural m^2) — the other digits are ordinary legal symbol names.
    // OA-unit-single-seam (ruled live 2026-11-10, amended 2026-12-14): at the
    // label's LEFT edge (offset 0 — the value/label seam `50|mm`) a digit
    // keeps the VALUE channel instead — that IS the caret position: the
    // number continues (`50|mm` + `5` → `505|mm`), the caret lands in the
    // value at its new end. Only an interior label offset grows the run.
    if (!ctx.flagged && offset === text.length) {
      const grown = text + digits;
      return unitGrow(
        ctx, station, grown,
        { kind: 'token', path: station.path, index: offset + digits.length },
        { kind: 'token', path: [...pathOf(ref), 1], index: offset + digits.length },
      );
    }
    if (!ctx.flagged && offset === 0) {
      const value = slotValue(node, 'value');
      if (value !== null && value.type === 'num') {
        const grown = numFromText(tokenText(value) + digits);
        if (grown !== null) {
          return place(ctx, unitJson(grown, text), replacePosOf(ref), {
            kind: 'token', path: [...pathOf(ref), 'value'], index: tokenText(grown).length,
          });
        }
      }
      return juxtaposeToken(ctx, station, num, 'split');
    }
    if (ctx.flagged) {
      return juxtaposeToken(ctx, station, num, offset === text.length ? 'after' : 'split');
    }
    const grown = text.slice(0, offset) + digits + text.slice(offset);
    return unitGrow(
      ctx, station, grown,
      { kind: 'token', path: station.path, index: offset + digits.length },
      { kind: 'token', path: [...pathOf(ref), 1], index: offset + digits.length },
    );
  }
  if (node.type === 'sub' && !ctx.flagged && station.label !== undefined) {
    // T9: digits glue into the addressed label while the shape holds
    // (the base needs a leading letter; the script label is alnum).
    const grown = text.slice(0, offset) + digits + text.slice(offset);
    if (subLabelShapeOk(station.label, grown)) {
      return place(ctx, subWithLabel(node, station.label, grown), replacePosOf(ref), {
        kind: 'token', path: station.path, index: offset + digits.length, label: station.label,
      });
    }
    return ctx.state;
  }
  if (ctx.flagged) {
    // Space-forced number-number adjacency (S-098): the state is legal and
    // renders the subtle seam marker; evaluation refuses while it persists.
    return place(ctx, implicitPair(node, num), replacePosOf(ref), {
      kind: 'row', path: pathOf(ref), index: 2,
    });
  }
  const next = numFromText(text.slice(0, offset) + digits + text.slice(offset));
  if (next === null) return ctx.state;
  return growLeft(ctx, { node, path: station.path }, next);
}

// ——— Letters ———

function letterKey(ctx: Ctx, station: Station, letters: string): EditingState {
  const sym = symFromText(letters);
  switch (station.kind) {
    case 'void':
      return voidPlace(ctx, station, sym);
    case 'tok':
      return letterAtToken(ctx, station, letters, sym);
    case 'after':
      // 4b-1 OA-flank-stations: the left flank pairs the letters directly
      // BEFORE the structure.
      return pairAgainst(ctx, station, sym, (cell) => ({
        kind: 'token', path: [...pathOf(station.ref), cell], index: letters.length,
      }));
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      // 0. a pending null takes the leaf (S-003's leading flow, or a right
      //    edge waiting for its first operand).
      const filled = seamPendingFill(ctx, station, seam, sym, (path) => tokenEndCaret(path, sym));
      if (filled !== null) return filled;
      // 0.5 a head-less re-bind pair: letters SEED the future head symbol
      //     as a fresh leading cell — they never glue into the content that
      //     is waiting for its head (`|a+b)` + `cos` → [cos, a+b, `)`]);
      //     its inner seams then grow the standing head (rule 2), with the
      //     front-glue below suspended inside the pair.
      if (rebindTail(station.row)) {
        if (station.index === 0) {
          return place(ctx, sym, { at: 'row', path: station.path, index: 0 }, {
            kind: 'row', path: station.path, index: 1,
          });
        }
      } else if (seam.right !== null && seam.right.node !== null && !ctx.flagged) {
        // 1. glue into the right symbol's front (N2) — or into a right unit
        //    label's front (S-104: inside a unit label extends the run).
        if (seam.right.node.type === 'sym') {
          return glueFront(ctx, seam.right, letters);
        }
        if (seam.right.node.type === 'unit') {
          const grown = letters + tokenText(seam.right.node);
          return unitGrow(
            ctx, seam.right, grown,
            { kind: 'token', path: seam.right.path, index: letters.length },
            { kind: 'token', path: [...seam.right.path, 1], index: letters.length },
          );
        }
      }
      // 2. glue onto the left symbol (behind — T3's "front or behind") — or
      //    append onto a left unit label (S-104).
      if (seam.left !== null && seam.left.node !== null && !ctx.flagged) {
        if (seam.left.node.type === 'sym') {
          return growLeft(ctx, seam.left, symFromText(tokenText(seam.left.node) + letters));
        }
        if (seam.left.node.type === 'unit') {
          return unitGrow(ctx, seam.left, tokenText(seam.left.node) + letters, ctx.caret, ctx.caret);
        }
      }
      // 3/4. juxtapose onto the right / left cell (letters never merge with
      // numbers: S-032's juxtaposed symbol; symbol-before-X refuses at
      // evaluation — the ruling annotation, not a typing restriction). The
      // caret is the fresh symbol's in-token end (OA-token-end).
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, sym, { kind: 'token', path: [...seam.right.path, 0], index: letters.length });
      }
      if (seam.left !== null && seam.left.node !== null) {
        return juxtaposeLeft(ctx, seam.left, sym, { kind: 'token', path: [...seam.left.path, 1], index: letters.length });
      }
      return spliceCell(ctx, station, sym, (p) => ({ kind: 'token', path: p, index: letters.length }));
    }
  }
}

function letterAtToken(ctx: Ctx, station: TokenStation, letters: string, sym: NodeJson): EditingState {
  const { node, ref, offset } = station;
  const text = stationText(station);
  if (node.type === 'sym') {
    if (!ctx.flagged) {
      const glued = symFromText(text.slice(0, offset) + letters + text.slice(offset));
      return apply1(ctx, { op: 'insert', node: glued, at: replacePosOf(ref) });
    }
    return juxtaposeToken(ctx, station, sym, offset === 0 ? 'before' : 'after');
  }
  if (node.type === 'unit') {
    // S-104: a letter inside/after a unit label extends the run (against
    // the armed boundary it juxtaposes a separate symbol instead, S-021).
    if (ctx.flagged) {
      return juxtaposeToken(ctx, station, sym, juxtaposeSide(offset, text.length));
    }
    const grown = text.slice(0, offset) + letters + text.slice(offset);
    return unitGrow(
      ctx, station, grown,
      { kind: 'token', path: station.path, index: offset + letters.length },
      { kind: 'token', path: [...pathOf(ref), 1], index: offset + letters.length },
    );
  }
  if (node.type === 'sub' && !ctx.flagged && station.label !== undefined) {
    // T9: letters glue into the addressed label; a shape-breaking glue is
    // a silent no-op (fromJSON would reject the grown label).
    const grown = text.slice(0, offset) + letters + text.slice(offset);
    if (subLabelShapeOk(station.label, grown)) {
      return place(ctx, subWithLabel(node, station.label, grown), replacePosOf(ref), {
        kind: 'token', path: station.path, index: offset + letters.length, label: station.label,
      });
    }
    return ctx.state;
  }
  // OA-unit-single-seam: a letter at a unit VALUE's end (the `50| mm` seam,
  // reachable by click) goes to the LABEL channel — it prepends to the run at
  // label offset 0, re-validating per S-104 (a still-known run stays an
  // attached unit, an unknown run reverts to the symbol pair).
  if (node.type === 'num' && !ctx.flagged && offset === text.length && ref.at === 'slot' && ref.slot === 'value') {
    const owner = nodeAt(ctx.env, ref.path);
    if (owner !== null && owner.type === 'unit' && tokenText(owner).length > 0) {
      return unitGrow(
        ctx, { node: owner, path: ref.path }, letters + tokenText(owner),
        { kind: 'token', path: ref.path, index: letters.length },
        // the reverted pair replaces the unit at its own ref — the grown run
        // is the pair's cell 1 (one level under the unit's path, not under
        // the value slot)
        { kind: 'token', path: [...ref.path, 1], index: letters.length },
      );
    }
  }
  // A letter into a number: S-031's number·symbol·number split inside,
  // S-032's juxtaposed symbol at the edges — a letter never joins a number.
  return juxtaposeToken(ctx, station, sym, juxtaposeSide(offset, text.length));
}

// ——— The dot key (T4) ———

function dotKey(ctx: Ctx, station: Station): EditingState {
  const dotted = numFromText('0.');
  if (dotted === null) return ctx.state;
  switch (station.kind) {
    case 'void':
      return voidPlace(ctx, station, dotted);
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      if (node.type === 'num') {
        if (text.includes('.')) return ctx.state; // second dot: silent no-op (S-013)
        const next = numFromText(text.slice(0, offset) + '.' + text.slice(offset));
        if (next === null) return ctx.state;
        return growLeft(ctx, { node, path: station.path }, next);
      }
      // OA-unit-single-seam: at the label's edges a dot joins the VALUE number
      // (`50 mm|` + `.` → `50. mm`); inside the label the old split/no-op path.
      if (node.type === 'unit' && !ctx.flagged && (offset === 0 || offset === text.length)) {
        const value = slotValue(node, 'value');
        if (value !== null && value.type === 'num' && !tokenText(value).includes('.')) {
          const joined = numFromText(tokenText(value) + '.');
          if (joined !== null) {
            return place(ctx, unitJson(joined, text), replacePosOf(ref), {
              kind: 'token', path: [...pathOf(ref), 'value'], index: tokenText(joined).length,
            });
          }
        }
      }
      // Symbols never absorb dots: the `0.` is born adjacent (S-012/S-033).
      return juxtaposeToken(ctx, station, dotted, juxtaposeSide(offset, text.length));
    }
    case 'after':
      // 4b-1 OA-flank-stations: the left flank pairs the fresh `0.` directly
      // BEFORE the structure (caret inside it, after the dot).
      return pairAgainst(ctx, station, dotted, (cell) => ({
        kind: 'token', path: [...pathOf(station.ref), cell], index: 2,
      }));
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      // 0. a pending null births the `0.` there (everywhere a new number
      //    is born, S-012/S-033).
      const filled = seamPendingFill(ctx, station, seam, dotted, (path) => ({ kind: 'token', path, index: 2 }));
      if (filled !== null) return filled;
      // 1. join the left number as its decimal point (glyph-free only).
      if (seam.freeLeft && seam.left !== null && seam.left.node !== null && seam.left.node.type === 'num' && !ctx.flagged) {
        const text = tokenText(seam.left.node);
        if (text.includes('.')) return ctx.state; // silent no-op
        const joined = numFromText(text + '.');
        if (joined !== null) return growLeft(ctx, seam.left, joined);
      }
      // 2. juxtapose onto the right cell — the caret sits in the new `0.`
      //    directly after its dot.
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, dotted, { kind: 'token', path: [...seam.right.path, 0], index: 2 });
      }
      // 3. row end: juxtapose onto the left cell (S-012: `a` ” juxtaposed
      //    with `0.`).
      if (seam.left !== null && seam.left.node !== null) {
        return juxtaposeLeft(ctx, seam.left, dotted, { kind: 'token', path: [...seam.left.path, 1], index: 2 });
      }
      return spliceCell(ctx, station, dotted, (p) => ({ kind: 'token', path: p, index: 2 }));
    }
  }
}

// ——— Operator glyphs (T1) ———
//
// No exponent breakout (owner correction 2026-12-13, superseding the chunk-2
// Fix 2 of 2026-12-12): an operator typed at an exponent's right edge stays
// INSIDE the exponent — `2^3|` + `+` → pow(2, add[3, □]) (the nested 128
// reading), never a sibling of the whole msup. The only premature jump out of
// an exponent is a pow-unit confirm from the suggestion band/list (chunk 1).

function opKey(ctx: Ctx, station: Station, fn: OperatorFn): EditingState {
  switch (station.kind) {
    case 'void': {
      // A null args cell of a SAME-op parent row extends the flat chain:
      // one more pending cell, the glyph between it and the old one (`2−−`
      // builds toward the pinned flat [2,∅,3] shape — T1 alongside, the
      // math-style projection's own example). Everything else inserts the
      // [null, null] glyph template into the void.
      if (station.ref.at === 'cell') {
        const parent = nodeAt(ctx.env, station.ref.path) as NodeJson;
        if (parent.type === 'op' && !rowImplicit(parent) && (parent as { op: string }).op === fn) {
          const idx = station.ref.index + 1;
          return place(ctx, null, { at: 'row', path: station.ref.path, index: idx }, {
            kind: 'row', path: station.ref.path, index: idx,
          });
        }
      }
      return place(ctx, opRow(fn, [null, null]), posOf(station.ref), {
        kind: 'row', path: pathOf(station.ref), index: 1,
      });
    }
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      const at = replacePosOf(ref);
      // OA-mixed + OA-visual-trumps (4a): a token edge inside a GLYPH-LESS
      // (implicit) row IS the pair's seam — the same visual spot takes the
      // same typed-operator behavior (the glyph wraps the pair, which nests;
      // `5x|` + `*` → multiply[implicit{5,x}, null]). The row-caret seams
      // pre-4a reached the same tree through the seam station; typed results
      // now end in-token (OA-token-end), so the edge re-dispatches here.
      if (ref.at === 'cell' && (offset === 0 || offset === text.length)) {
        const parent = nodeAt(ctx.env, ref.path) as NodeJson;
        if (parent.type === 'op' && rowImplicit(parent)) {
          return opKey(ctx, {
            kind: 'seam',
            row: parent,
            path: ref.path,
            index: offset === 0 ? ref.index : ref.index + 1,
            args: rowArgs(parent),
          }, fn);
        }
      }
      // A token sitting in a SAME-op parent row extends the flat chain
      // (structural rule 3): the glyph splices another pending cell in at
      // the caret's side — before the token at offset 0 (a leading glyph),
      // after the token at offset len (the row keeps growing flat).
      if (ref.at === 'cell') {
        const parent = nodeAt(ctx.env, ref.path) as NodeJson;
        if (parent.type === 'op' && !rowImplicit(parent) && (parent as { op: string }).op === fn) {
          if (offset === 0 || offset === text.length) {
            const at2 = offset === 0 ? ref.index : ref.index + 1;
            return place(ctx, null, { at: 'row', path: ref.path, index: at2 }, {
              kind: 'row', path: ref.path, index: ref.index + 1,
            });
          }
        }
      }
      // HARD RULE twin (2026-12-13, rec-mxlrvbn0-1): a token edge in a cell of
      // an EXPLICIT multiply row is the cell flank's twin — a different glyph
      // lifts out and wraps the WHOLE multiply row, exactly like the
      // after-station's lift-out (`5N×m|` + `+` → add[mul(5N,m), □]). The
      // generic in-cell place below would nest the row inside the multiply
      // cell, which the contract gate rejects (a defined silent noop).
      // `*` keeps the same-op flat extend above; the before-side edge wraps
      // as add[□, mul].
      if (ref.at === 'cell' && (offset === 0 || offset === text.length)) {
        const parent = nodeAt(ctx.env, ref.path) as NodeJson;
        if (parent.type === 'op' && !rowImplicit(parent) && (parent as { op: string }).op === 'multiply' && fn !== 'multiply') {
          return opKey(ctx, {
            kind: 'after',
            node: parent,
            ref: refOfPath(ref.path),
            path: ref.path,
            before: offset === 0,
          }, fn);
        }
      }
      if (offset === 0) {
        return place(ctx, opRow(fn, [null, node]), at, { kind: 'row', path: pathOf(ref), index: 1 });
      }
      if (offset === text.length) {
        return place(ctx, opRow(fn, [node, null]), at, { kind: 'row', path: pathOf(ref), index: 1 });
      }
      // Interior offset: different-type input splits the token (T3/S-029) —
      // and a same-op parent row extends its flat chain instead of nesting.
      const left = tokenHalf(node, text.slice(0, offset));
      const right = tokenHalf(node, text.slice(offset));
      if (left === null || right === null) return ctx.state;
      if (ref.at === 'cell') {
        const parent = nodeAt(ctx.env, ref.path) as NodeJson;
        if (parent.type === 'op' && !rowImplicit(parent) && (parent as { op: string }).op === fn) {
          const cells = [...rowArgs(parent)];
          cells.splice(ref.index, 1, left, right);
          return place(ctx, opRow(fn, cells), replacePosOf(refOfPath(ref.path)), {
            kind: 'token', path: [...ref.path, ref.index + 1], index: 0,
          });
        }
      }
      return place(ctx, opRow(fn, [left, right]), at, {
        kind: 'token', path: [...pathOf(ref), 1], index: 0,
      });
    }
    case 'after': {
      // 4a twin (2026-12-12 follow-up): an after-station on a cell of a
      // GLYPH-LESS (implicit) row is the pair's seam at that side — the same
      // visual spot as the cell's token edge, which re-dispatches to the seam
      // above. The operator therefore wraps the WHOLE pair, never nests
      // inside the cell (`50mm2`+Tab + `+` → add[implicit{50,pow}, null],
      // not [50, add[pow, null]] — the nesting evaluated as 50·(mm²+…), the
      // wrong math).
      if (station.ref.at === 'cell') {
        const parent = nodeAt(ctx.env, station.ref.path) as NodeJson;
        if (parent.type === 'op' && rowImplicit(parent)) {
          return opKey(ctx, {
            kind: 'seam',
            row: parent,
            path: station.ref.path,
            index: station.before === true ? station.ref.index : station.ref.index + 1,
            args: rowArgs(parent),
          }, fn);
        }
        // HARD RULE (2026-12-13): a cell of an EXPLICIT multiply row is never
        // wrapped in place — an operator nested there would put a row inside a
        // multiply operand unfenced. `*` extends the row flat (same-op seam);
        // any other glyph lifts out and wraps the whole multiply row
        // (`2×(3)|` + `+` → add[mul(2,(3)), □], never mul(2, add((3),□))).
        if (parent.type === 'op' && !rowImplicit(parent) && (parent as { op: string }).op === 'multiply') {
          if (fn === 'multiply') {
            return opKey(ctx, {
              kind: 'seam',
              row: parent,
              path: station.ref.path,
              index: station.before === true ? station.ref.index : station.ref.index + 1,
              args: rowArgs(parent),
            }, fn);
          }
          return opKey(ctx, {
            kind: 'after',
            node: parent,
            ref: refOfPath(station.ref.path),
            path: station.ref.path,
            before: false,
          }, fn);
        }
      }
      // HARD RULE: a multi-cell row grabbed whole as a multiply operand
      // splits at the row's edge — the edge cell becomes the operand, the
      // remaining prefix stays a sibling (`2+3` flank + `*` → add[2, mul(3,□)],
      // never mul{add(2,3), □} = the 20 reading).
      if (fn === 'multiply' && station.node.type === 'op') {
        const split = mulRowEdgeSplit(station.node, station.before === true);
        if (split !== null) {
          const newNode = split.cells.length === 1 ? split.cells[0] : rowClone(station.node, split.cells);
          const base = pathOf(station.ref);
          const cellPath = split.cells.length === 1 ? base : [...base, split.index];
          return place(ctx, newNode, replacePosOf(station.ref), {
            kind: 'row', path: cellPath, index: station.before === true ? 0 : 1,
          });
        }
      }
      // 4b-1 OA-flank-stations: at the left flank the glyph template gets a
      // null LEFT cell (the structure rides as its right operand, the glyph
      // directly before it); the caret rests in both shapes' pending cell.
      const cells = station.before
        ? [null, station.node as NodeJson | null]
        : [station.node as NodeJson | null, null];
      return place(ctx, opRow(fn, cells), replacePosOf(station.ref), {
        kind: 'row', path: pathOf(station.ref), index: 1,
      });
    }
    case 'seam': {
      const { row, path, index, args } = station;
      const sameOp = row.type === 'op' && !rowImplicit(row) && (row as { op: string }).op === fn;
      if (sameOp) {
        // Null-cell splice: the row gains a separator slot whose operand
        // stays pending — leading, interior, trailing all legal (T1).
        // Interior: the caret sits directly after the new glyph; at a row
        // end it rests IN the fresh pending cell (the natural continue).
        return place(ctx, null, { at: 'row', path, index }, {
          kind: 'row', path, index: index === args.length ? index : index + 1,
        });
      }
      return wrapAtSeam(ctx, station, fn);
    }
  }
}

/** HARD RULE split for a multiply glyph at a row seam/flank (2026-12-13): the
 *  multiply's operand is the single cell adjacent to the station — never the
 *  whole multi-cell row. Returns the row's cells with the new
 *  `multiply[operand, □]` (right edge) resp. `multiply[□, operand]` (left
 *  edge) cell spliced in at the edge position, or null when the row is not
 *  a splittable multi-cell row (single cells, nested rows, all-pending rows —
 *  those fall through to the generic wrap and the contract gate). */
function mulRowEdgeSplit(
  row: NodeJson,
  left: boolean,
): { readonly cells: (NodeJson | null)[]; readonly index: number; readonly edge: NodeJson } | null {
  if (row.type !== 'op') return null;
  const args = rowArgs(row);
  if (args.length < 2) return null; // a single-cell row is one node and grabs whole
  let i = left ? 0 : args.length - 1;
  const step = left ? 1 : -1;
  while (i >= 0 && i < args.length && args[i] === null) i += step;
  if (i < 0 || i >= args.length) return null;
  const edge = args[i] as NodeJson;
  if (edge.type === 'op') return null; // nested row cell: not a splittable edge here
  const mul = left ? opRow('multiply', [null, edge]) : opRow('multiply', [edge, null]);
  return { cells: [...args.slice(0, i), mul, ...args.slice(i + 1)], index: i, edge };
}

/** A different-op glyph at a seam wraps: the row's left part becomes the
 *  glyph's left operand, the right part (carrying the station's own
 *  separator as a leading pending cell — S-006: the glyph inserts BEFORE an
 *  existing operator) its right operand. Implicit rows have no glyph to
 *  relocate: their juxtaposed pairs simply fall apart into the segments. */
function wrapAtSeam(ctx: Ctx, station: SeamStation, fn: OperatorFn): EditingState {
  const { row, path, index, args } = station;
  // HARD RULE (2026-12-13): `*` at a seam never wraps a multi-cell segment row
  // as an operand — when the generic wrap below would put a multi-cell row into
  // the multiply, the adjacent single cell takes the glyph instead and the row
  // stays flat around the new mul cell (`2+3|` + `*` → add[2, mul(3,□)] = the
  // 14 reading; `|` + `*` on `2+3` → add[mul(□,2), 3]). Single-cell segments keep
  // the ordinary wrap (their operands are single nodes already).
  if (fn === 'multiply' && row.type === 'op') {
    const leftMulti = index === args.length ? args.length >= 2 : index >= 2;
    const rightMulti = rowImplicit(row) ? args.length - index >= 2 : index < args.length;
    if (leftMulti || rightMulti) {
      const left = index > 0 && args[index - 1] !== null ? index - 1 : -1;
      const right = index < args.length && args[index] !== null ? index : -1;
      const i = left >= 0 ? left : right;
      if (i >= 0 && (args[i] as NodeJson).type !== 'op') {
        const mul = left >= 0 ? opRow('multiply', [args[i], null]) : opRow('multiply', [null, args[i]]);
        const cells = [...args.slice(0, i), mul, ...args.slice(i + 1)];
        return place(ctx, rowClone(row, cells), replacePosOf(refOfPath(path)), {
          kind: 'row', path: [...path, i], index: left >= 0 ? 1 : 0,
        });
      }
    }
  }
  const rowRef = refOfPath(path);
  const rowAt = replacePosOf(rowRef);
  const rowPath = pathOf(rowRef);
  // 2026-12-14 testlog (flag seq 113): a non-multiply glyph wrapped at a seam of
  // a row that sits as a MULTIPLY operand would nest an explicit multi-cell row
  // inside the product — the contract gate rejects that (a defined silent
  // noop). Lift the wrap out one level instead: the operator applies at the
  // parent seam right after the nested cell (ascending again there if the
  // parent is itself a multiply operand). A rebind-tail pair's cells are not
  // operands (validation.ts), and `*` wraps stay legal — both keep the wrap.
  if (fn !== 'multiply' && row.type === 'op' && rowRef.at === 'cell') {
    const parent = nodeAt(ctx.env, rowRef.path);
    if (
      parent !== null && parent.type === 'op' && (parent as { op: string }).op === 'multiply' &&
      !rebindTail(parent)
    ) {
      return opKey(ctx, {
        kind: 'seam',
        row: parent,
        path: rowRef.path,
        index: rowRef.index + 1,
        args: rowArgs(parent),
      }, fn);
    }
  }
  if (index === args.length) {
    return place(ctx, opRow(fn, [rowClone(row, args), null]), rowAt, { kind: 'row', path: rowPath, index: 1 });
  }
  if (index === 0) {
    return place(ctx, opRow(fn, [null, rowClone(row, args)]), rowAt, { kind: 'row', path: rowPath, index: 1 });
  }
  if (row.type === 'fn') {
    // Fenced row: cells keep their commas — only the right cell wraps,
    // carrying the glyph as a leading pending cell inside it.
    const next = [...args.slice(0, index), opRow(fn, [null, args[index]]), ...args.slice(index + 1)];
    return place(ctx, rowClone(row, next), rowAt, { kind: 'row', path: [...path, index], index: 1 });
  }
  const leftCells = args.slice(0, index);
  const rightCells = args.slice(index);
  const leftSeg = leftCells.length === 1 ? leftCells[0] : rowClone(row, leftCells);
  const rightSeg = rowImplicit(row)
    ? rightCells.length === 1 ? rightCells[0] : rowClone(row, rightCells)
    : opRow((row as { op: string }).op as OperatorFn, [null, ...rightCells]);
  const newRow = opRow(fn, [leftSeg, rightSeg]);
  // 2026-12-08 dogfood cluster (rec-mxf2lmxk-2): the caret lands at the RIGHT
  // segment's left-entry station (OA-token-end) — the raw row seam paints at
  // that same spot (the seam IS the entry's twin), so the next arrow key
  // would be a mechanical no-op. 2026-12-14 testlog (flag seq 326): the twin
  // holds only for fenceless content — when the right segment's left edge is a
  // FENCED node (group/fn/fence), the entry station paints INSIDE the parens,
  // a different spot from the seam, so the caret stays at the seam (5+|().
  const env2 = withRefSet(ctx.env, rowRef, newRow);
  const edge = edgeCell(env2, [...rowPath, 1], 'first');
  const fencedEdge =
    edge.node !== null && (edge.node.type === 'group' || edge.node.type === 'fn' || edge.node.type === 'fence');
  const to = fencedEdge
    ? { kind: 'row' as const, path: rowPath, index: 1 }
    : entryStation(env2, [...rowPath, 1], 'left') ?? { kind: 'row' as const, path: rowPath, index: 1 };
  return place(ctx, newRow, rowAt, to);
}

// ——— Group open: T5 paren-conversion, else T6 group creation ———

const knownFunctions = (state: EditingState): ReadonlySet<string> =>
  new Set(state.vocabulary?.functions ?? defaultStaticVocabulary.functions);

/** The T5 paren-conversion of a known-function symbol head into the atomic
 *  fn (caret in the first arg); structural (U1/S-085): its own undo unit. */
function convertHead(ctx: Ctx, node: NodeJson, path: Path, ref: Ref): EditingState {
  const bare = contentRightOf(ctx.env, ref);
  return place(
    ctx,
    fnJson(tokenText(node), [null], !bare),
    replacePosOf(ref),
    { kind: 'row', path, index: 0 },
    { structural: true },
  );
}

/** T10: the auto closing fence is added ONLY when no elements stand to the
 *  right of the caret (content right of the symbol inside its row). */
function contentRightOf(env: Envelope, ref: Ref): boolean {
  if (ref.at !== 'cell') return false;
  const row = nodeAt(env, ref.path);
  if (row === null || (row.type !== 'op' && row.type !== 'fn')) return false;
  return rowArgs(row).slice(ref.index + 1).some((cell) => cell !== null);
}

/** `(` at the seam directly after a seeded head symbol inside a head-less
 *  re-bind pair re-heads the content (the ruled D7 swap workflow, S-086;
 *  the owner's B-22 live check): the WHOLE pair becomes one fenced fn —
 *  the cells between the symbol and the waiting fence are its single
 *  argument (the fence token re-binds as the fn's close — the S-097
 *  completion shape): `|a+b)` + `cos(` → `cos(a+b)`. Non-matching names and
 *  other seams take the ordinary T5/T6 paths. One op — undo unwinds the
 *  whole re-heading. */
function rebindHeadOf(ctx: Ctx, station: SeamStation): EditingState | null {
  if (!rebindTail(station.row) || station.index !== 1) return null;
  const args = rowArgs(station.row);
  const head = args[0];
  if (head === null || head.type !== 'sym' || !knownFunctions(ctx.state).has(tokenText(head))) return null;
  const argCells = args.slice(1, -1);
  const arg: NodeJson | null =
    argCells.length === 0
      ? null
      : argCells.length === 1
        ? (argCells[0] as NodeJson | null)
        : ({ type: 'op', op: 'multiply', args: argCells, implicit: true } as NodeJson);
  const made = fnJson(tokenText(head), argCells.length === 0 ? [null] : [arg], true);
  return place(ctx, made, replacePosOf(refOfPath(station.path)), {
    kind: 'row', path: station.path, index: 0,
  });
}

function openKey(ctx: Ctx, station: Station): EditingState {
  switch (station.kind) {
    case 'void':
      return place(ctx, groupJson(null, true), posOf(station.ref), {
        kind: 'slot', path: pathOf(station.ref), slot: 'child',
      });
    case 'tok': {
      const { node, ref, offset } = station;
      // T5: `(` after a symbol whose name matches a known function converts
      // it into the atomic head (the caret inside the first argument).
      if (node.type === 'sym' && knownFunctions(ctx.state).has(tokenText(node))) {
        // structural (U1/S-085): the `(`-press + conversion is its own undo
        // unit — it never coalesces into the preceding typing run.
        return convertHead(ctx, node, station.path, ref);
      }
      // T6: a group with both fences at the caret; content to the left
      // stays outside (the juxtaposition pairing handles that).
      const group = groupJson(null, true);
      return juxtaposeToken(ctx, station, group, juxtaposeSide(offset, stationText(station).length));
    }
    case 'after':
      // 4b-1 OA-flank-stations: at the left flank the fresh group pairs
      // directly BEFORE the structure (T6's content-to-the-left reading
      // mirrored: the structure becomes the group's right content).
      return pairAgainst(ctx, station, groupJson(null, true), (cell) => ({
        kind: 'slot', path: [...pathOf(station.ref), cell], slot: 'child',
      }));
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      const reHead = rebindHeadOf(ctx, station);
      if (reHead !== null) return reHead;
      // T5 at a glyph-free gap: the left-adjacent symbol converts.
      if (seam.left !== null && seam.left.node !== null && seam.left.node.type === 'sym' &&
          knownFunctions(ctx.state).has(tokenText(seam.left.node))) {
        // structural (U1/S-085): the `(`-press + conversion is its own unit.
        return convertHead(ctx, seam.left.node, seam.left.path, refOfPath(seam.left.path));
      }
      const group = groupJson(null, true);
      // T6's content-to-the-left reading: the left partner wins where both
      // sides are free.
      if (seam.left !== null && seam.left.node !== null && seam.freeLeft) {
        return juxtaposeLeft(ctx, seam.left, group, { kind: 'slot', path: [...seam.left.path, 1], slot: 'child' });
      }
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, group, { kind: 'slot', path: [...seam.right.path, 0], slot: 'child' });
      }
      return spliceCell(ctx, station, group, (p) => ({ kind: 'slot', path: p, slot: 'child' }));
    }
  }
}

// ——— Group close: S-097 pairing, else the dangling fence token ———

/** Complete the innermost unclosed open fence to the caret's left: flip its
 *  close to true (one op), land directly after the container. */
function completeFence(ctx: Ctx, target: Ancestor): EditingState {
  const rebuilt =
    target.node.type === 'group'
      ? groupJson((target.node as { child: NodeJson | null }).child, true)
      : fnJson((target.node as { name: string }).name, rowArgs(target.node), true);
  const ref = refOfPath(target.path);
  const after = withRefSet(ctx.env, ref, rebuilt);
  // OA-closeparen-exit (ruled 2026-11-10, the M-12/S-097 case): the retyped
  // close paren that completes a fence lands the caret immediately after the
  // completed group — its RIGHT FLANK station, INSIDE the enclosing structure
  // (the slot-boundary or mid-row flank via edgeStation), never right of the
  // whole enclosing structure (the exitStation climb). Consistent with
  // OA-token-end: typing leaves the caret right after what was typed.
  const to =
    edgeStation(after, target.path, 'right') ??
    exitStation(after, target.path, 'right') ??
    { kind: 'node', path: target.path };
  return place(ctx, rebuilt, replacePosOf(ref), to);
}

function closeKey(ctx: Ctx, station: Station): EditingState {
  const unclosed = unclosedOf(ctx.env, ctx.caret);
  if (unclosed !== null) return completeFence(ctx, unclosed);
  const fence: NodeJson = closeFenceToken;
  switch (station.kind) {
    case 'void': {
      // 2026-12-14 testlog (flag seq 479): `)` filling a pending row cell lands
      // the caret at the row seam BEHIND the new fence — matching every other
      // closeKey branch (pairCaret / pairAgainst / spliceCell all rest behind
      // the glyph); the old side-less node caret painted IN FRONT of the `)`.
      // A root/slot void has no seam behind a lone fence, so it keeps the
      // side-less node caret (a flank side is not a resolvable caret on a
      // fence — caretResolvesIn guards sides to whole containers).
      const ref = station.ref;
      const to: Caret = ref.at === 'cell'
        ? { kind: 'row', path: ref.path, index: ref.index + 1 }
        : { kind: 'node', path: pathOf(ref) };
      return place(ctx, fence, posOf(ref), to);
    }
    case 'tok':
      return juxtaposeToken(ctx, station, fence, juxtaposeSide(station.offset, stationText(station).length));
    case 'after':
      // 4b-1 OA-flank-stations: at the left flank the dangling close token
      // pairs directly BEFORE the structure (caret on the fence cell's
      // seam; the ordinary after-station seats it after its pair).
      return pairAgainst(ctx, station, fence, (cell) => ({
        kind: 'row', path: pathOf(station.ref), index: cell + 1,
      }));
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      if (seam.left !== null && seam.left.node !== null && seam.freeLeft) {
        return juxtaposeLeft(ctx, seam.left, fence, { kind: 'row', path: seam.left.path, index: 2 });
      }
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, fence, { kind: 'row', path: seam.right.path, index: 1 });
      }
      // The dangling fence splices in as a fresh cell; the caret rests at the
      // seam right after it (the ROW's end, not the new cell's path — the cell
      // itself is the fence, not a row; 2026-12-13 rec-mxlslofl-8 exposed the
      // end seam behind a trailing pending null, where the old landing did
      // not resolve).
      return spliceCell(ctx, station, fence, () => ({ kind: 'row', path: station.path, index: station.index + 1 }));
    }
  }
}

// ——— Comma (T5): append an argument cell to the nearest fn ———

function commaKey(ctx: Ctx): EditingState {
  const fn = nearestFnOf(ctx.env, ctx.caret);
  if (fn === null) return ctx.state; // outside any call: silent no-op
  const args = rowArgs(fn.node);
  return place(ctx, rowClone(fn.node, [...args, null]), replacePosOf(refOfPath(fn.path)), {
    kind: 'row', path: fn.path, index: args.length,
  });
}

// ——— Space (T3, S-021/S-022) ———

function spaceKey(ctx: Ctx, station: Station): EditingState {
  switch (station.kind) {
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      if (node.type === 'unit' && offset > 0 && offset < text.length) {
        // Space splits a unit label run like a symbol (S-098's separation
        // family): the value keeps its own glyph-less cell (a unit needs a
        // value — it never flies apart into the split), both label halves
        // revert to ordinary symbols; the result is NOT a convertible pair
        // (a settle never touches it — the explicit break stands).
        const value = (node as { value: NodeJson }).value;
        const payload = {
          type: 'op', op: 'multiply',
          args: [value, symFromText(text.slice(0, offset)), symFromText(text.slice(offset))],
          implicit: true,
        } as NodeJson;
        return place(ctx, payload, replacePosOf(ref), {
          kind: 'row', path: pathOf(ref), index: 2,
        });
      }
      if (offset > 0 && offset < text.length) {
        // Inside a token: split it into two glyph-less adjacent nodes —
        // two symbols (S-021's same-type state) or S-098's forced
        // number-number adjacency (the editing state; refuses evaluation).
        // (A sub label's halves are unrepresentable — a silent no-op.)
        const left = tokenHalf(node, text.slice(0, offset));
        const right = tokenHalf(node, text.slice(offset));
        if (left === null || right === null) return ctx.state;
        return place(ctx, implicitPair(left, right), replacePosOf(ref), {
          kind: 'row', path: pathOf(ref), index: 1,
        });
      }
      // Token edge (2026-12-13, rec-mxlslofl-8): the gap is created AT the
      // keypress — one logged place op (its own undo unit, structural), the
      // caret at the gap's right end; the red seam marker renders
      // immediately (the renderers carry a pending null adjacent to
      // content). Root and row-cell tokens only; a slot token edge (unit
      // value, sub labels, slot contents) keeps the armed boundary.
      if (ref.at === 'slot') return armed(ctx); // slot token edge: arm the boundary — never logged
      if (ref.at === 'root') {
        return offset === 0
          ? place(ctx, implicitPair(null, node), replacePosOf(ref), { kind: 'row', path: pathOf(ref), index: 1 }, { structural: true })
          : place(ctx, implicitPair(node, null), replacePosOf(ref), { kind: 'row', path: pathOf(ref), index: 2 }, { structural: true });
      }
      // 2026-12-14 testlog (flag seq 439): in an EXPLICIT row (op glyphs / fn
      // commas) a spliced null cell would render as the row glyph's pending
      // operand — a "plus", not a red gap. The gap belongs INSIDE the edge
      // cell: the token wraps into an implicit pair with the null on the caret
      // side, caret at the pair's gap right-end seam (one logged structural
      // op, same as the root case).
      const row = nodeAt(ctx.env, ref.path);
      if (row !== null && isRowNode(row) && !rowImplicit(row)) {
        return offset === 0
          ? place(ctx, implicitPair(null, node), replacePosOf(ref), { kind: 'row', path: pathOf(ref), index: 1 }, { structural: true })
          : place(ctx, implicitPair(node, null), replacePosOf(ref), { kind: 'row', path: pathOf(ref), index: 2 }, { structural: true });
      }
      const at = offset === 0 ? ref.index : ref.index + 1;
      return place(ctx, null, { at: 'row', path: ref.path, index: at }, { kind: 'row', path: ref.path, index: at + 1 }, { structural: true });
    }
    case 'seam':
      // The shared gap too (2026-12-13, rec-mxlslofl-8): a pending null cell
      // splices in at the seam, caret at its right end — one logged op.
      return place(ctx, null, { at: 'row', path: station.path, index: station.index }, { kind: 'row', path: station.path, index: station.index + 1 }, { structural: true });
    default:
      return ctx.state; // a void/after has nothing to separate
  }
}

// ——— Structure keys: the T7 fraction/power contract (rework session 2b) ———
//
// T7 + the owner's uniform split ruling (2026-11-09): a structure key reads
// the caret as a split point of the visual row — the content left of the
// caret becomes the numerator/base, the content right fills or pends in the
// denominator/exponent, and the caret lands at the START of the right slot
// (S-018/S-019): before the □ when the right side is empty (a slot caret),
// at the right half's first character when it exists (a token caret). The
// station readings:
//  TOKEN  — the token splits; `12|3` + `/` → frac(12, 3). Offset len is the
//           ordinary whole-node grab + □, offset 0 the □ left slot with the
//           token in the right slot — the same uniform reading's edges.
//  AFTER  — a caret directly after a complete non-row node grabs it whole
//           (`(a+b)|` grabs the group — the owner's example).
//  SEAM   — the immediately preceding NODE (the left edge cell, op rows
//           transparent at their flanks) is grabbed, the rest of the row
//           untouched (`a+b|` grabs only b).
//  VOID   — no node exists to grab (empty formula, empty fixed slot, a
//           pending null): the empty template — a fraction with BOTH slots
//           □ and the caret in the numerator (S-025 A), a power with the
//           empty base □ and the caret in the exponent. The same template
//           serves a seam without a left node: it fills the pending
//           operand to its left (`a+|`) or juxtaposes before the right
//           cell at a row start.

/** HARD RULE (owner, 2026-12-12): an exponent's base is NEVER a multi-glyph
 *  node. A unit carrying a value is the only whole-node grab that renders as
 *  several glyphs (value + label), and under an msup it would square the
 *  value too — `50mm^2` read as (50mm)². A grabbed unit-with-value therefore
 *  splits: the value returns as a preceding sibling and the pow's base
 *  becomes the bare unit symbol — `50mm^2` → 50·mm². Parens stay the only way
 *  to exponentiate a product: `(50mm)^2` grabs the group — one node. Null
 *  when the base needs no split. */
function powBaseSplit(base: NodeJson): { readonly value: NodeJson; readonly sym: NodeJson } | null {
  if (base.type !== 'unit' || base.value === null || base.unit === '') return null;
  return { value: base.value, sym: symFromText(base.unit) };
}

/** A row with its single non-null cell promoted out, when that is all that
 *  remains: null when nothing remains, the cell itself when exactly one
 *  non-null cell remains, else the row cloned with the given cells. */
function promoteRow(kind: NodeJson, cells: readonly (NodeJson | null)[]): NodeJson | null {
  const nonNull = cells.filter((c): c is NodeJson => c !== null);
  if (nonNull.length === 0) return null;
  if (nonNull.length === 1) return nonNull[0];
  return rowClone(kind, cells);
}

/** HARD RULE sweep (chunk 2, 2026-12-12): a row grabbed as a pow base splits
 *  at its right edge — the edge cell becomes the base, the remaining prefix
 *  stays outside as a sibling (`(ab)3` gap-grab → a·b^(3), never pow{imp{a,b},
 *  3}). Descends through nested rows to the right-edge content; trailing
 *  pending nulls are skipped. Null when the node is not a multi-cell row —
 *  a single-cell row is one node and grabs whole. */
function powBaseRowSplit(base: NodeJson): { readonly edge: NodeJson; readonly prefix: NodeJson | null } | null {
  if (base.type !== 'op') return null;
  const args = rowArgs(base);
  let i = args.length - 1;
  while (i >= 0 && args[i] === null) i -= 1;
  if (i < 0) return null;
  const last = args[i] as NodeJson;
  if (last.type === 'op') {
    const sub = powBaseRowSplit(last);
    if (sub !== null) {
      const cells = [...args.slice(0, i), ...(sub.prefix === null ? [] : [sub.prefix]), ...args.slice(i + 1)];
      return { edge: sub.edge, prefix: promoteRow(base, cells) };
    }
    return null; // nested row with a single content cell: not multi-node
  }
  const others = args.slice(0, i).some((c) => c !== null) || args.slice(i + 1).some((c) => c !== null);
  if (!others) return null;
  const cells = [...args.slice(0, i), ...args.slice(i + 1)];
  return { edge: last, prefix: promoteRow(base, cells) };
}

/** HARD RULE (2026-12-13): an after-station grabbing a multi-cell row whole
 *  as a pow base splits at the row's right edge — the last content cell becomes
 *  the base, the remaining cells stay a flat sibling row around the fresh
 *  pow. Null when the grabbed node is not a splittable multi-cell row (the
 *  generic whole-node grab / the contract gate handles those). */
function placePowRowGrab(ctx: Ctx, station: AfterStation): EditingState | null {
  const row = station.node;
  if (row.type !== 'op') return null;
  const args = rowArgs(row);
  let i = args.length - 1;
  while (i >= 0 && args[i] === null) i -= 1;
  if (i < 0) return null;
  const edge = args[i] as NodeJson;
  if (edge.type === 'op') return null; // nested row cell: not a shallow edge split
  const others = args.slice(0, i).some((c) => c !== null) || args.slice(i + 1).some((c) => c !== null);
  if (!others) return null; // single-cell row: one node, grabs whole
  const powNode = { type: 'pow', base: edge, exp: null } as NodeJson;
  const cells = [...args.slice(0, i), powNode, ...args.slice(i + 1)];
  const newNode = cells.length === 1 ? powNode : rowClone(row, cells);
  const base = pathOf(station.ref);
  const powPath = cells.length === 1 ? base : [...base, i];
  return place(ctx, newNode, replacePosOf(station.ref), { kind: 'slot', path: powPath, slot: 'exp' });
}

/** Place a pow whose base was split per the hard rule: [value, pow] as one
 *  implicit pair. Inside an implicit-multiply row the two splice in flat as
 *  sibling cells; everywhere else (root, slot, a cell of an explicit row or
 *  fn) the pair nests as the single replacement of the base node. The caret
 *  lands in the pow's exponent slot. One place op = one undo unit. */
function placeSplitPow(
  ctx: Ctx,
  split: { readonly value: NodeJson; readonly sym: NodeJson },
  exp: NodeJson | null,
  baseRef: Ref,
): EditingState {
  const powNode = { type: 'pow', base: split.sym, exp } as NodeJson;
  const expCaret = (powPath: Path): Caret => ({ kind: 'slot', path: powPath, slot: 'exp' });
  if (baseRef.at === 'cell') {
    const row = nodeAt(ctx.env, baseRef.path);
    if (row !== null && row.type === 'op' && rowImplicit(row)) {
      const cells = rowArgs(row);
      const i = baseRef.index;
      const newCells = [...cells.slice(0, i), split.value, powNode, ...cells.slice(i + 1)];
      return place(ctx, rowClone(row, newCells), replacePosOf(refOfPath(baseRef.path)), expCaret([...baseRef.path, i + 1]));
    }
  }
  return place(ctx, implicitPair(split.value, powNode), replacePosOf(baseRef), expCaret([...pathOf(baseRef), 1]));
}

function structureKey(ctx: Ctx, station: Station, kind: 'divide' | 'pow'): EditingState {
  const mk = (a: NodeJson | null, b: NodeJson | null): NodeJson =>
    kind === 'divide' ? ({ type: 'frac', num: a, den: b } as NodeJson) : ({ type: 'pow', base: a, exp: b } as NodeJson);
  const leftSlot: SlotName = kind === 'divide' ? 'num' : 'base';
  const rightSlot: SlotName = kind === 'divide' ? 'den' : 'exp';
  /** The empty template's entry slot: the numerator (S-025 A) / the
   *  exponent (the session-2b-1 derived reading). */
  const entrySlot: SlotName = kind === 'divide' ? leftSlot : rightSlot;
  switch (station.kind) {
    case 'void':
      return place(ctx, mk(null, null), posOf(station.ref), {
        kind: 'slot', path: pathOf(station.ref), slot: entrySlot,
      });
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      const base = pathOf(ref);
      // A unit label or sub label never splits into halves (a unit cannot
      // fly apart from its value; a sub is atomic node-wise): its edges read
      // as whole-node grabs for the T7 split instead, interior label offsets
      // are silent no-ops (the halves below cannot represent them).
      if ((node.type === 'unit' || node.type === 'sub') && (offset === 0 || offset === text.length)) {
        // Hard rule: the whole-node grab at the unit's END is the pow's base —
        // a valued unit splits (value out, bare symbol as base).
        if (kind === 'pow' && offset === text.length) {
          const split = powBaseSplit(node);
          if (split !== null) return placeSplitPow(ctx, split, null, ref);
        }
        const structPath = base;
        const to: Caret = offset === 0
          ? node.type === 'unit'
            ? { kind: 'token', path: [...structPath, rightSlot], index: 0 }
            : { kind: 'token', path: [...structPath, rightSlot], index: 0, label: 'base' }
          : { kind: 'slot', path: structPath, slot: rightSlot };
        return place(ctx, mk(offset === 0 ? null : node, offset === 0 ? node : null), replacePosOf(ref), to);
      }
      // Dogfood cluster 2026-11-11 (rec-mwcmo3bd-6 / rec-mwcmq3pj-7): a structure
      // key at an EDGE station of an ILLEGAL implicit pair's gap grabs BOTH
      // cells across the gap — the pair collapses into the structure; the
      // caret keeps its side of the splice (left-edge press → the left slot's
      // end, right-edge press → the right slot's start). Legal pairs redirect
      // to the seam station in typeToken and keep the seam reading above.
      if (ref.at === 'cell') {
        const row = nodeAt(ctx.env, ref.path);
        if (row !== null && rowImplicit(row)) {
          const args = rowArgs(row);
          const i = ref.index;
          const rightEdge =
            offset === 0 && i > 0 && args[i - 1] !== null && args[i] !== null &&
            !pairLegalJson(args[i - 1] as NodeJson, args[i] as NodeJson);
          const leftEdge =
            offset === text.length && i + 1 < args.length && args[i] !== null && args[i + 1] !== null &&
            !pairLegalJson(args[i] as NodeJson, args[i + 1] as NodeJson);
          if (rightEdge || leftEdge) {
            const lo = rightEdge ? i - 1 : i;
            // Hard rule: a valued-unit base at the gap splits — value cell in
            // front of the struct, bare symbol as the struct's base. A ROW
            // base splits the same way (chunk 2): its right-edge cell becomes
            // the base, the remaining prefix stays as a sibling cell — a
            // multi-node pow base is never constructible.
            let baseNode: NodeJson = rightEdge ? (args[lo] as NodeJson) : node;
            let baseExtra: NodeJson | null = null;
            if (kind === 'pow' && rightEdge) {
              const split = powBaseSplit(baseNode);
              if (split !== null) {
                baseNode = split.sym;
                baseExtra = split.value;
              } else {
                const rowSplit = powBaseRowSplit(baseNode);
                if (rowSplit !== null) {
                  baseNode = rowSplit.edge;
                  baseExtra = rowSplit.prefix;
                }
              }
            }
            const struct = rightEdge ? mk(baseNode, node) : mk(node, args[lo + 1] as NodeJson);
            const cells = rightEdge
              ? [...args.slice(0, lo), ...(baseExtra !== null ? [baseExtra] : []), struct, ...args.slice(lo + 2)]
              : [...args.slice(0, lo), struct, ...args.slice(lo + 2)];
            const rowRef = refOfPath(ref.path);
            const promoted = cells.length === 1;
            const newNode = promoted ? struct : rowClone(row, cells);
            const structPath = promoted ? pathOf(rowRef) : [...ref.path, lo + (rightEdge && baseExtra !== null ? 1 : 0)];
            const to: Caret = rightEdge
              ? { kind: 'token', path: [...structPath, rightSlot], index: 0 }
              : { kind: 'token', path: [...structPath, leftSlot], index: text.length };
            return place(ctx, newNode, replacePosOf(rowRef), to);
          }
        }
      }
      let left: NodeJson | null = null;
      if (offset > 0) {
        left = tokenHalf(node, text.slice(0, offset));
        if (left === null) return ctx.state; // unrepresentable half: silent no-op
      }
      let right: NodeJson | null = null;
      if (offset < text.length) {
        right = tokenHalf(node, text.slice(offset));
        if (right === null) return ctx.state; // unrepresentable half: silent no-op
      }
      const structPath = pathOf(ref);
      // Uniform split: caret at the START of the right slot — before the
      // right half's content when it exists, before the □ otherwise.
      const to: Caret =
        right === null
          ? { kind: 'slot', path: structPath, slot: rightSlot }
          : { kind: 'token', path: [...structPath, rightSlot], index: 0 };
      return place(ctx, mk(left, right), replacePosOf(ref), to);
    }
    case 'after':
      // 4b-1 OA-flank-stations: the AFTER station grabs the structure whole
      // as the left slot (T7's ruled `(a+b)|` grab); the LEFT flank mirrors
      // it — the structure becomes the RIGHT slot with a □ left slot and
      // the caret in it (the OA-both-halves uniform reading's edges).
      // Hard rule: a valued unit grabbed as the pow's base splits.
      if (!station.before && kind === 'pow') {
        const split = powBaseSplit(station.node);
        if (split !== null) return placeSplitPow(ctx, split, null, station.ref);
        // Hard rule: a multi-cell row grabbed whole as the pow's base splits at
        // its right edge — the edge cell becomes the base, the prefix stays a
        // sibling (`2+3` flank + `^` → add[2, pow(3, □)], never pow{add(2,3), □}).
        const rowGrab = placePowRowGrab(ctx, station);
        if (rowGrab !== null) return rowGrab;
      }
      return station.before
        ? place(ctx, mk(null, station.node), replacePosOf(station.ref), {
            kind: 'slot', path: pathOf(station.ref), slot: leftSlot,
          })
        : place(ctx, mk(station.node, null), replacePosOf(station.ref), {
            kind: 'slot', path: pathOf(station.ref), slot: rightSlot,
          });
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      if (seam.left !== null && seam.left.node !== null) {
        // Hard rule: a valued unit grabbed as the pow's base splits.
        if (kind === 'pow') {
          const split = powBaseSplit(seam.left.node);
          if (split !== null) return placeSplitPow(ctx, split, null, refOfPath(seam.left.path));
        }
        return place(ctx, mk(seam.left.node, null), replacePosOf(refOfPath(seam.left.path)), {
          kind: 'slot', path: seam.left.path, slot: rightSlot,
        });
      }
      const empty = mk(null, null);
      // No preceding node — the derived empty template. A pending null
      // directly left of the seam takes it (the dangling operator's
      // operand); so does the right edge's leading pending cell; at a row
      // start the template juxtaposes before the right cell; with nothing
      // adjacent at all it splices in as a fresh cell at the seam.
      const filled = seamPendingFill(ctx, station, seam, empty, (p) => ({ kind: 'slot', path: p, slot: entrySlot }));
      if (filled !== null) return filled;
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, empty, { kind: 'slot', path: [...seam.right.path, 0], slot: entrySlot });
      }
      return spliceCell(ctx, station, empty, (p) => ({ kind: 'slot', path: p, slot: entrySlot }));
    }
  }
}

// ——— A1: the `=` key — eager assign insertion at the root row (2026-11-11) ———
//
// Ruling A1: `=` inserts EAGERLY at the root row (the unit-style trigger). At
// ANY caret position in the root row it splits EVERYTHING — all content left
// of the caret becomes the assign node's lhs slot, all content right of it the
// rhs slot (the OA-both-halves uniform reading: at `a+b|c` the WHOLE `a+b` is
// the lhs, not the preceding node; at `12|3` the number halves split; at
// offset 0 the lhs starts empty) — with ZERO insertion-time validation of
// either side (T1 text-editor parity: `=` inserts wherever `+` inserts). The
// caret lands at the rhs start (the after-the-glyph position); from the
// completely empty formula both slots are □ with the caret in the lhs (the
// S-025 A template). Insertion + split + grab = ONE place op = one undo unit,
// reverting to the unsplit row. A5: `=` fires only at the root row — at any
// deeper position (a slot, a nested row/token) it is a silent no-op, and once
// an assign exists at the root every caret sits inside its slots, so nesting
// and chaining are impossible BY CONSTRUCTION (no insertion-time refusal
// list exists). Judgment calls (announced): a pair-gap station splits at the
// caret like any root-row position — the gap dissolves into the two slots
// (OA-seam-family (5) only requires that gaps never block input); a pending
// null cell of the root row splits at the caret's index (the null goes right);
// a unit/sub token station splits whole at its edges and no-ops at interior
// label offsets (the structure-key reading — a unit cannot fly apart from its
// value).

/** The assign node JSON (A6: lhs/rhs each any single node or null). */
const assignJson = (lhs: NodeJson | null, rhs: NodeJson | null): NodeJson =>
  ({ type: 'assign', lhs, rhs }) as NodeJson;

/** Collapse the split cells of a row into one slot node: none → null, one →
 *  the cell itself, more → the row cloned with just those cells. */
const cellsToSlot = (row: NodeJson, cells: readonly (NodeJson | null)[]): NodeJson | null =>
  cells.length === 0 ? null : cells.length === 1 ? cells[0] : rowClone(row, cells);

/** Split a token at `offset` into its halves: whole node at the edges for
 *  unsplittable tokens (unit/sub labels), text halves for num/sym; null when
 *  an interior offset is unrepresentable (the caller no-ops silently). */
function tokenSplitAt(node: NodeJson, text: string, offset: number): { left: NodeJson | null; right: NodeJson | null } | null {
  if (node.type === 'unit' || node.type === 'sub') {
    if (offset === 0) return { left: null, right: node };
    if (offset === text.length) return { left: node, right: null };
    return null; // interior label offset: silent no-op
  }
  const left = offset > 0 ? tokenHalf(node, text.slice(0, offset)) : null;
  const right = offset < text.length ? tokenHalf(node, text.slice(offset)) : null;
  if ((offset > 0 && left === null) || (offset < text.length && right === null)) return null;
  return { left, right };
}

function assignKey(ctx: Ctx, station: Station): EditingState {
  const env = ctx.env;
  const root = env.root;
  // A5: an assign at the root + `=` = silent no-op (nesting impossible by
  // construction — every caret of an existing assign sits inside its slots or
  // on the node itself, all covered by this one guard).
  if (root !== null && root.type === 'assign') return ctx.state;
  let lhs: NodeJson | null = null;
  let rhs: NodeJson | null = null;
  let at: Position | null = null;
  switch (station.kind) {
    case 'void': {
      if (station.ref.at === 'root') {
        // The completely empty formula: □=□, caret in the LHS (the S-025 A template).
        return place(ctx, assignJson(null, null), { at: 'root' }, { kind: 'slot', path: [], slot: 'lhs' });
      }
      if (station.ref.at === 'cell' && station.ref.path.length === 0) {
        // A pending null cell of the root row: the split runs at the caret's
        // index (the null cell itself goes right).
        const row = root as NodeJson;
        const args = rowArgs(row);
        const i = station.ref.index;
        lhs = cellsToSlot(row, args.slice(0, i));
        rhs = cellsToSlot(row, args.slice(i));
        at = { at: 'replaceRoot' };
        break;
      }
      return ctx.state; // a slot void (inside a root structure): not the root row
    }
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      const halves = tokenSplitAt(node, text, offset);
      if (halves === null) return ctx.state;
      if (ref.at === 'root') {
        // A lone token at the root: the token itself halves at the caret
        // (offset 0 → □ lhs + the token as rhs; the end → the token as lhs + □ rhs).
        lhs = halves.left;
        rhs = halves.right;
      } else if (ref.at === 'cell' && ref.path.length === 0) {
        // A token cell of the root row: the row splits around the caret, the
        // token's halves joining their sides.
        const row = root as NodeJson;
        const args = rowArgs(row);
        const c = ref.index;
        const leftCells = [...args.slice(0, c), ...(halves.left !== null ? [halves.left] : [])];
        const rightCells = [...(halves.right !== null ? [halves.right] : []), ...args.slice(c + 1)];
        lhs = cellsToSlot(row, leftCells);
        rhs = cellsToSlot(row, rightCells);
      } else {
        return ctx.state; // a token inside a slot/nested structure: not the root row
      }
      at = { at: 'replaceRoot' };
      break;
    }
    case 'seam': {
      if (station.path.length !== 0) return ctx.state; // a nested row's seam
      lhs = cellsToSlot(station.row, station.args.slice(0, station.index));
      rhs = cellsToSlot(station.row, station.args.slice(station.index));
      at = { at: 'replaceRoot' };
      break;
    }
    case 'after': {
      const ref = station.ref;
      if (ref.at === 'root') {
        // A lone non-row root: whole-node grab at the caret's side — after/right
        // flank → lhs = the node + □ rhs (the token-end reading); left flank
        // → □ lhs + the node as rhs (the offset-0 reading).
        if (station.before === true) {
          lhs = null;
          rhs = station.node;
        } else {
          lhs = station.node;
          rhs = null;
        }
      } else if (ref.at === 'cell' && ref.path.length === 0) {
        // A mid-row after/flank station on a root-row cell: the row splits at
        // the caret (left flank → before the cell, else after it).
        const row = root as NodeJson;
        const args = rowArgs(row);
        const i = station.before === true ? ref.index : ref.index + 1;
        lhs = cellsToSlot(row, args.slice(0, i));
        rhs = cellsToSlot(row, args.slice(i));
      } else {
        return ctx.state; // an after-station inside a slot/nested structure
      }
      at = { at: 'replaceRoot' };
      break;
    }
  }
  const assignNode = assignJson(lhs, rhs);
  const afterEnv: Envelope = { v: 1, root: assignNode };
  // Caret at the RHS start (A1): in front of a container rhs (its slot-boundary
  // flank), else the content's left entry (token offset 0 / row dive / …),
  // else the rhs □ slot.
  const to: Caret =
    rhs === null
      ? { kind: 'slot', path: [], slot: 'rhs' }
      : (edgeStation(afterEnv, ['rhs'], 'left') ??
        entryStation(afterEnv, ['rhs'], 'left') ??
        { kind: 'slot', path: [], slot: 'rhs' });
  return place(ctx, assignNode, at as Position, to);
}

// ——— T9: the keyless-structure insertion vocabulary (rework session 2b-2) ———
//
// Root and subscript have no entry keys (the suggestion box and the palette
// ride on this surface). Owner ruling 2026-11-09 (forward-grab): the root
// OPENS at the caret — it wraps the content that FOLLOWS the caret; the
// left-of-caret content stays in the row before it (a mid-token insert
// splices: the right half goes under the radical, the left half juxtaposes
// before the root). The caret comes to rest at the BEGINNING of the radicand
// (its first text position when the radicand is a token); with nothing to
// grab the radicand is a □ the caret sits in; a caret in a PENDING null
// cell grabs the right operand (a+|b → a+√b). Square root = the v1
// index-omitted form; the general root (mroot) grabs the same way and leaves
// the index an EMPTY □ slot (the flag never combines with a filled
// index — fromJSON's contract). The subscript converts the left-adjacent
// symbol into the base (T5's conversion shape); its label strings are
// caret-addressable one at a time (T9 ruling: a token caret on a sub
// carries `label` — letters/digits glue into the addressed label while
// its contracted identifier shape holds). One insert = one op = one log
// entry; undo unwinds the whole creation (S-083).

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
 *  the caret lands at the radicand's beginning (T7's right-slot rule: the
 *  entry station of the still-unchanged subtree, one level deeper). */
function grabCell(ctx: Ctx, targetPath: Path, mk: (radicand: NodeJson | null) => NodeJson): EditingState {
  const target = nodeAt(ctx.env, targetPath) as NodeJson;
  const entry = entryStation(ctx.env, targetPath, 'left') ?? { kind: 'node', path: targetPath };
  return place(ctx, mk(target), replacePosOf(refOfPath(targetPath)), underRadicand(entry, targetPath.length));
}

/** Root insertion (T9): `opts.mroot` selects the n-th-root form (empty □
 *  index slot); default = square root (index omitted, the v1 rule). Pure:
 *  returns the next state. */
export function insertRoot(state: EditingState, opts: { readonly mroot?: boolean } = {}): EditingState {
  const rootOf = (radicand: NodeJson | null): NodeJson =>
    (opts.mroot === true
      ? { type: 'root', radicand, index: null, mroot: true }
      : { type: 'root', radicand }) as NodeJson;
  const emptyInto = (rootPath: Path): Caret => ({ kind: 'slot', path: rootPath, slot: 'radicand' });
  const { ctx, station } = resolvableStationOf(state);
  // Chunk 5: inside an expr the forward-grab takes the right cell run as the
  // radicand expr (slots hold exprs).
  const exprPath = exprRowAt(ctx.env, state.caret);
  if (exprPath !== null) return insertRootInExpr(ctx, exprPath, station, rootOf);
  switch (station.kind) {
    case 'void': {
      if (station.ref.at === 'cell') {
        const args = rowArgs(nodeAt(ctx.env, station.ref.path) as NodeJson);
        const after = station.ref.index + 1;
        if (after < args.length && args[after] !== null) {
          // A caret IN a pending null cell grabs the right operand.
          return grabCell(ctx, [...station.ref.path, after], rootOf);
        }
        return place(
          ctx, rootOf(null),
          { at: 'fill', path: station.ref.path, index: station.ref.index },
          emptyInto([...station.ref.path, station.ref.index]),
        );
      }
      return place(ctx, rootOf(null), posOf(station.ref), emptyInto(pathOf(station.ref)));
    }
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      const base = pathOf(ref);
      if (offset === 0) {
        // Whole-token grab at the token's left end: the radicand's
        // beginning is the token's own offset 0.
        return place(ctx, rootOf(node), replacePosOf(ref), {
          kind: 'token', path: [...base, 'radicand'], index: 0,
        });
      }
      if (offset < text.length) {
        const left = tokenHalf(node, text.slice(0, offset));
        const right = tokenHalf(node, text.slice(offset));
        if (left === null || right === null) return ctx.state; // unrepresentable half: silent no-op
        return place(ctx, implicitPair(left, rootOf(right)), replacePosOf(ref), {
          kind: 'token', path: [...base, 1, 'radicand'], index: 0,
        });
      }
      // Nothing right of the caret: the □ template juxtaposes after.
      return place(ctx, implicitPair(node, rootOf(null)), replacePosOf(ref), {
        kind: 'slot', path: [...base, 1], slot: 'radicand',
      });
    }
    case 'after': {
      if (station.before) {
        // 4b-1 OA-flank-stations: the structure right of the left flank
        // goes under the radical (the forward-grab's uniform reading) —
        // the caret at the radicand's beginning.
        return grabCell(ctx, station.path, rootOf);
      }
      const fwd = forwardCellOf(ctx.env, station.ref);
      if (fwd !== null) {
        if (fwd.drop) {
          return place(ctx, rootOf(null), { at: 'fill', path: fwd.path, index: fwd.index }, emptyInto([...fwd.path, fwd.index]));
        }
        return grabCell(ctx, [...fwd.path, fwd.index], rootOf);
      }
      // A complete structure at a slot/root with no following cell: the □
      // template juxtaposes after the node.
      const base = pathOf(station.ref);
      return place(ctx, implicitPair(station.node, rootOf(null)), replacePosOf(station.ref), {
        kind: 'slot', path: [...base, 1], slot: 'radicand',
      });
    }
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      if (seam.right !== null && seam.right.node !== null) {
        return grabCell(ctx, seam.right.path, rootOf);
      }
      if (seam.right !== null) {
        // The right edge descends into a row whose leading cell pends.
        return place(ctx, rootOf(null), { at: 'fill', path: seam.right.path, index: 0 }, emptyInto([...seam.right.path, 0]));
      }
      if (station.index > 0 && station.args[station.index - 1] === null) {
        // The row's own pending cell just left of the seam takes the □.
        return place(ctx, rootOf(null), { at: 'fill', path: station.path, index: station.index - 1 }, emptyInto([...station.path, station.index - 1]));
      }
      // Row end: the □ template splices in as a fresh cell.
      return place(ctx, rootOf(null), { at: 'row', path: station.path, index: station.index }, emptyInto([...station.path, station.index]));
    }
  }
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

/** Subscript insertion (T9, v1 label mode): the left-adjacent symbol
 *  converts into the base (T5's conversion shape, offset irrelevant) with
 *  the caret in the empty script label; anywhere else the empty
 *  sub{base:'', sub:''} template is placed with the caret in the BASE label
 *  (the first thing typed). A symbol whose name is not identifier-shaped
 *  cannot become a base — the template juxtaposes instead. */
export function insertSubscript(state: EditingState): EditingState {
  const empty = subJson('', '');
  const { ctx, station } = resolvableStationOf(state);
  // Chunk 5: inside an expr the left-adjacent sym cell converts into the sub
  // cell (the template splices in as a fresh cell otherwise).
  const exprPath = exprRowAt(ctx.env, state.caret);
  if (exprPath !== null) return insertSubscriptInExpr(ctx, exprPath, station);
  const baseCaret = (path: Path): Caret => ({ kind: 'token', path, index: 0, label: 'base' });
  const scriptCaret = (path: Path): Caret => ({ kind: 'token', path, index: 0, label: 'sub' });
  switch (station.kind) {
    case 'void':
      return place(ctx, empty, posOf(station.ref), baseCaret(pathOf(station.ref)));
    case 'tok': {
      const { node, ref, offset } = station;
      if (node.type === 'sym' && subLabelShapeOk('base', tokenText(node))) {
        return place(ctx, subJson(tokenText(node), ''), replacePosOf(ref), scriptCaret(station.path));
      }
      return juxtaposeToken(ctx, station, empty, juxtaposeSide(offset, stationText(station).length));
    }
    case 'after':
      return pairAgainst(ctx, station, empty, (cell) => ({
        kind: 'token', path: [...pathOf(station.ref), cell], index: 0, label: 'base',
      }));
    case 'seam': {
      const seam = seamOf(ctx.env, station);
      if (seam.left !== null && seam.left.node !== null && seam.left.node.type === 'sym' &&
          subLabelShapeOk('base', tokenText(seam.left.node))) {
        return place(ctx, subJson(tokenText(seam.left.node), ''), replacePosOf(refOfPath(seam.left.path)), scriptCaret(seam.left.path));
      }
      const filled = seamPendingFill(ctx, station, seam, empty, baseCaret);
      if (filled !== null) return filled;
      if (seam.right !== null && seam.right.node !== null) {
        return juxtaposeRight(ctx, seam.right, empty, { kind: 'token', path: [...seam.right.path, 0], index: 0, label: 'base' });
      }
      return spliceCell(ctx, station, empty, baseCaret);
    }
  }
}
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

/** The [num, sym] implicit pair the token station sits in as its RIGHT cell
 *  — the same shape settleUnits converts — or null (not a cell, not index 1,
 *  not an implicit 2-row, left not a number, right not a symbol, sub label). */
function valuePairAt(env: Envelope, station: TokenStation): { readonly value: NodeJson; readonly pairPath: Path } | null {
  const ref = station.ref;
  if (ref.at !== 'cell' || ref.index !== 1 || station.label !== undefined) return null;
  const row = nodeAt(env, ref.path);
  if (row === null || !rowImplicit(row)) return null;
  const args = rowArgs(row);
  if (args.length !== 2) return null;
  const [a, b] = args;
  if (a === null || a.type !== 'num' || b === null || b.type !== 'sym') return null;
  return { value: a, pairPath: ref.path };
}

/** Fold a left-adjacent value into a valueless-unit suggestion node: a plain
 *  unit takes the value directly; a pow (the mm2 form) keeps the value OUTSIDE
 *  the exponent — the pair becomes [num, pow(sym(unit), exp)] (HARD RULE,
 *  owner 2026-12-12: an exponent's base is never a multi-glyph node, so
 *  `50mm²` is 50·mm², never (50mm)²). The caret lands at the label's end for a
 *  plain unit (the settle's mapping) and at the PAIR'S RIGHT-END SEAM for a pow
 *  (behind the whole product — the ArrowRight-settled position, owner follow-up
 *  2026-12-12; never between base and exponent). Anything
 *  else returns null — the caller inserts the node as-is. */
function mergedUnitInsert(
  env: Envelope,
  station: TokenStation,
  node: NodeJson,
): { readonly node: NodeJson; readonly pairPath: Path; readonly caret: Caret } | null {
  const pair = valuePairAt(env, station);
  if (pair === null) return null;
  if (node.type === 'unit' && node.value === null && node.unit !== '') {
    return {
      node: { type: 'unit', value: pair.value, unit: node.unit },
      pairPath: pair.pairPath,
      caret: { kind: 'token', path: pair.pairPath, index: node.unit.length },
    };
  }
  if (
    node.type === 'pow' && node.exp !== null && node.base !== null &&
    node.base.type === 'unit' && node.base.value === null && node.base.unit !== ''
  ) {
    const pairRow = nodeAt(env, pair.pairPath);
    return {
      node: implicitPair(pair.value, { type: 'pow', base: symFromText(node.base.unit), exp: node.exp } as NodeJson),
      pairPath: pair.pairPath,
      // Behind the whole product — the pair's right-end seam, exactly where an
      // ArrowRight settles the caret (owner follow-up 2026-12-12): from the
      // msup's own right edge a following operator nested inside the pair cell
      // ([50, add[pow, null]] — the wrong math); from the pair end it wraps
      // the pair (add[implicit{50,pow}, null]). Never between base and
      // exponent (the earlier node-end ruling).
      caret: { kind: 'row', path: pair.pairPath, index: pairRow === null ? 2 : rowArgs(pairRow).length },
    };
  }
  return null;
}

/** A valueless unit (or a pow of one — the mm2 form) confirmed directly after
 *  an EXPLICIT multiply glyph (a × in front of the token cell) inserts in its
 *  bare-symbol form — sym(label) / pow(sym(label), exp) — never with a □: the
 *  product already carries the unit semantics (the `5mm * cm` resolution — the
 *  bare unit symbol folds to a mathjs Unit), and a valueless UnitNode would
 *  paint its placeholder right between the × and the label (owner ruling
 *  2026-12-12). The caret lands at the label's end / at the end of the msup.
 *  Null when no × is in front — the caller inserts the node as-is. */
function bareUnitAfterMultiply(
  env: Envelope,
  station: TokenStation,
  node: NodeJson,
): { readonly node: NodeJson; readonly caret: Caret } | null {
  const ref = station.ref;
  if (ref.at !== 'cell' || ref.index < 1 || station.label !== undefined) return null;
  const row = nodeAt(env, ref.path);
  if (row === null || row.type !== 'op' || (row as { op: string }).op !== 'multiply' || rowImplicit(row)) return null;
  if (node.type === 'unit' && node.value === null && node.unit !== '') {
    return {
      node: symFromText(node.unit),
      caret: { kind: 'token', path: station.path, index: node.unit.length },
    };
  }
  if (
    node.type === 'pow' && node.exp !== null && node.base !== null &&
    node.base.type === 'unit' && node.base.value === null && node.base.unit !== ''
  ) {
    return {
      node: { type: 'pow', base: symFromText(node.base.unit), exp: node.exp },
      caret: { kind: 'node', path: station.path, side: 'right' },
    };
  }
  return null;
}

/**
 * Suggestion insertion (the T9 keyboard path's confirm): the typed prefix
 * stays an ordinary symbol until the conversion — confirming REPLACES the
 * token at the caret with the suggested node in ONE place op = one undo
 * unit. The result caret is the suggestion's caret spec resolved against the
 * inserted node's path. Stations that are not a token (the band normally
 * guarantees a sym token, but hosts may call with any caret) insert at the
 * station's own position: void → fill, seam → a fresh row cell, after →
 * the forward cell, else a glyph-less juxtaposition pair.
 */
export function insertSuggestion(state: EditingState, node: NodeJson, caret: SuggestionCaret): EditingState {
  const env = envelopeOf(state);
  if (!caretResolvesIn(env, state.caret)) {
    throw new EngineError('not-a-typing-point', `caret does not resolve in this envelope (${JSON.stringify(state.caret)})`);
  }
  const ctx: Ctx = { env, state, caret: state.caret, flagged: state.caret.boundary === true, coalesce: false };
  const caretAt = (base: Path): Caret => {
    switch (caret.at) {
      case 'token-end':
        return { kind: 'token', path: base, index: tokenText(node).length };
      case 'slot':
        return { kind: 'slot', path: caret.via !== undefined ? [...base, caret.via] : base, slot: caret.slot };
      case 'arg':
        // The fn node IS its args row (isRowNode: op/fn) — the first argument
        // cell is index 0 OF the node itself. [...base, 0] addressed the null
        // arg cell as if it were a row and never resolved (fix 2026-12-14:
        // every function suggestion row was dead on confirm).
        return { kind: 'row', path: base, index: 0 };
      case 'label':
        return { kind: 'token', path: base, index: caret.index ?? 0, label: caret.label };
      case 'node-end':
        return { kind: 'node', path: base, side: 'right' };
    }
  };
  const station = stationOf(env, state.caret);
  switch (station.kind) {
    case 'tok': {
      // A valueless-unit confirm (or a pow of one — the mm2 form) directly
      // right of a value cell merges exactly like the S-051 settle: the
      // [num, sym] implicit pair becomes unit{value: num, unit} (or the pow
      // of it) in ONE place op — no dangling □ in front of a value that
      // already exists (owner ruling 2026-12-12).
      const merged = mergedUnitInsert(env, station, node);
      if (merged !== null) {
        return place(ctx, merged.node, replacePosOf(refOfPath(merged.pairPath)), merged.caret);
      }
      // Directly after an explicit × the valueless unit inserts in its
      // bare-symbol form — no □ between the glyph and the label (owner
      // ruling 2026-12-12).
      const bare = bareUnitAfterMultiply(env, station, node);
      if (bare !== null) {
        return place(ctx, bare.node, replacePosOf(station.ref), bare.caret);
      }
      return place(ctx, node, replacePosOf(station.ref), caretAt(station.path));
    }
    case 'void': {
      const base = pathOf(station.ref);
      // Chunk 6 rewire: at a v2 void (root/structure slot/fn arg) the
      // suggestion lands wrapped in an expr, caret one step deeper.
      if (voidHoldsExpr(env, station.ref)) {
        return place(ctx, { type: 'expr', cells: [node] } as NodeJson, posOf(station.ref), caretAt([...base, 0]));
      }
      return place(ctx, node, posOf(station.ref), caretAt(base));
    }
    case 'after': {
      const fwd = forwardCellOf(env, station.ref);
      if (fwd !== null) {
        const at: Position = fwd.drop
          ? { at: 'fill', path: fwd.path, index: fwd.index }
          : { at: 'row', path: fwd.path, index: fwd.index };
        return place(ctx, node, at, caretAt([...fwd.path, fwd.index]));
      }
      return place(ctx, implicitPair(station.node, node), replacePosOf(station.ref), caretAt([...pathOf(station.ref), 1]));
    }
    case 'seam':
      return place(ctx, node, { at: 'row', path: station.path, index: station.index }, caretAt([...station.path, station.index]));
  }
}

// ——— Expr cells: the flat-row typing surface (2026-12-15 rework, chunks 2 + 5) ———
//
// Inside an expr the flat row behaves like a text editor: one typed token lands
// at the caret as literal cells — digits/letters/dots glue into the addressed
// token cell, operators/parens splice in as GLYPH cells, and juxtaposition is
// plain cell adjacency (no implicit rows, no pending nulls: expr cells are
// never empty). Parens are glyph cells paired by the local stack-scan
// (parenPartnerOf); closeKey never mints fence tokens inside an expr (an open
// fn/group ancestor still completes first — chunk 5). The seam is not a
// typing state — it is rendered from the gate (exprSeamIndices) wherever two
// operand units sit adjacent illegally; the state stays storable and refuses
// evaluation only. Space only arms the boundary flag (the next same-type input
// splices a fresh cell instead of gluing).
//
// Chunk 5 — structure interop: structure keys (/ ^) grab the left-adjacent
// operand unit of the expr into a structure CELL whose slots hold exprs
// (ruling 1: slots hold expr nodes; a paren span grabs whole = ruling 8's
// fully-paren-wrapped pow base; a valued unit as a pow base splits its value
// out). `=` at a ROOT expr splits the row into the assign's lhs/rhs exprs
// (A1's uniform reading; non-root: no-op per A5). `(` after a known-function
// sym cell converts it into an fn CELL (T5, T10's close rule); a comma in a
// direct fn-arg expr splits the arg into two expr args. Structure slots inside
// an expr subtree hold exprs: typing into their empty slots wraps the fresh
// content in one (exprWrap).

const glyphJson = (glyph: ExprGlyph): NodeJson => ({ type: 'glyph', glyph });

/** The row glyph an operator fn types as a flat cell (T1's row ops; mod has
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

/** The token caret at the fresh cell's in-token end (OA-token-end). */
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
  place(ctx, { type: 'expr', cells: newCells } as NodeJson, replacePosOf(refOfPath(exprPath)), to, opts);

/** Place a grown symbol name as an expr cell: a run exactly matching a unit
 *  AUTOCONVERTS to a valueless unit (ruling 6); an illegal name (identifier
 *  pattern, `_i<n>` reservation, parser-shadowed) is a silent no-op — the
 *  fromJSON gate would reject the op. */
function placeExprSymCell(ctx: Ctx, ref: Ref, grown: string, to: Caret): EditingState {
  if (unitSetOf(ctx.state).has(grown)) {
    return place(ctx, unitJson(null, grown), replacePosOf(ref), to);
  }
  if (!isSymNameLegal(grown)) return ctx.state;
  return place(ctx, symFromText(grown), replacePosOf(ref), to);
}

/** Splice a fresh symbol cell at seam `at` (unit-autoconvert + legality gate
 *  applied to the fresh run, same as a grown one). */
function spliceExprSym(ctx: Ctx, exprPath: Path, at: number, letters: string): EditingState {
  const cell = unitSetOf(ctx.state).has(letters)
    ? unitJson(null, letters)
    : isSymNameLegal(letters)
      ? symFromText(letters)
      : null;
  if (cell === null) return ctx.state;
  return spliceExprCell(ctx, exprPath, at, cell, freshCellCaret(exprPath, at, cell));
}

/** Grow a unit cell's label run (S-104): a still-known label stays an
 *  attached unit (one replaceCell); an unknown label reverts to the flat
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
    return place(ctx, unitJson(value, grown), replacePosOf(cellRef), toKept);
  }
  if (value === null) {
    // a valueless unit whose grown label is unknown reverts to a bare sym cell
    // IN PLACE (same cell index — the caret stays on the cell, `toKept`)
    if (!isSymNameLegal(grown)) return ctx.state;
    return place(ctx, symFromText(grown), replacePosOf(cellRef), toKept);
  }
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

// ——— Structure interop inside exprs (2026-12-15 rework, chunk 5) ———
//
// Ruling 1: structure nodes keep their slots and hold expr nodes in them —
// the layers alternate expr ↔ structure. A structure key fired inside an
// expr wraps the grabbed flat cells in an expr in the structure's slot; the
// root expr itself is the root of the alternation (root = expr | assign |
// null).

/** Wrap a run of flat cells as the expr a structure slot holds: null when
 *  empty (the □ slot), otherwise ONE expr node — single cells included. */
const exprWrap = (cells: readonly (NodeJson | null)[]): NodeJson | null => {
  const nonNull = cells.filter((c): c is NodeJson => c !== null);
  return nonNull.length === 0 ? null : ({ type: 'expr', cells: [...nonNull] } as NodeJson);
};

/** True when `path` lies inside an expr subtree — some node on the path
 *  (inclusive) is an expr. Empty slots of structures inside such a subtree
 *  hold exprs: typing into them wraps the fresh content in one. */
function exprSubtreeAt(env: Envelope, path: Path): boolean {
  for (let len = path.length; len >= 0; len -= 1) {
    const node = len === 0 ? env.root : nodeAt(env, path.slice(0, len));
    if (node !== null && node.type === 'expr') return true;
  }
  return false;
}

/** True when a void position holds flat content as an expr in the v2 model
 *  (chunk 6 rewire): the root and every fixed slot wrap; a CELL void wraps
 *  unless its host is a v1 op row (a pending glyph operand keeps the bare
 *  null semantics while v1 shapes still read). */
function voidHoldsExpr(env: Envelope, ref: Ref): boolean {
  if (ref.at !== 'cell') return true;
  const host = nodeAt(env, ref.path);
  return host === null || host.type !== 'op';
}

/** The operand unit nearest left of seam `i` of the expr's cells — the unit
 *  the structure keys grab (v1's seam reading: the immediately preceding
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

/** Structure key (`/` or `^`) inside an expr (chunk 5): the v1 T7 readings
 *  re-expressed on cells. TOKEN interior splits the token into the two
 *  slots; a SEAM grabs the left-adjacent operand unit (a paren span grabs
 *  whole — that is ruling 8's fully-paren-wrapped pow base; a multi-unit base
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
      const left = exprTokenHalf(node, text.slice(0, offset));
      const right = exprTokenHalf(node, text.slice(offset));
      if (left === null || right === null) return ctx.state;
      const struct = structJsonOf(kind, exprWrap([left]), exprWrap([right]));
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
    // HARD RULE (ruling 8's unit case): a valued unit grabbed as the pow base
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

/** `=` inside a root expr (chunk 5): the A1 uniform split on cells — all
 *  content left of the caret becomes the lhs expr (null when empty), all
 *  right the rhs expr; the root becomes the assign (the v2 root stays
 *  `expr | assign | null`). Caret at the rhs start. A token interior splits
 *  the token into the two sides. In a NON-root expr the key is a silent no-op
 *  (A5: assign only at the root). One place op = one undo unit. */
function exprAssignKey(ctx: Ctx, exprPath: Path, station: Station): EditingState {
  if (exprPath.length !== 0) return ctx.state; // A5: not the root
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

/** T5-in-expr: `(` directly after a sym cell whose name matches a known
 *  function converts that cell into an fn CELL (T10: the closing fence is
 *  added only when no content stands right of the caret in the expr).
 *  Returns the converted state, or null to take the ordinary `(` glyph path.
 *  Structural (U1/S-085): the conversion is its own undo unit. */
function exprT5Convert(ctx: Ctx, exprPath: Path, station: Station): EditingState | null {
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  let headIndex: number | null = null;
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at === 'cell' && samePath(ref.path, exprPath) && offset === stationText(station).length &&
        node.type === 'sym' && knownFunctions(ctx.state).has(tokenText(node))) {
      headIndex = ref.index;
    }
  } else {
    const i = exprSeamOfStation(station, exprPath, cells.length);
    if (i !== null) {
      const unit = leftUnitAt(cells, i);
      if (unit !== null && unit.start + 1 === unit.end) {
        const cell = cells[unit.start];
        if (cell !== null && cell.type === 'sym' && knownFunctions(ctx.state).has((cell as { name: string }).name)) {
          headIndex = unit.start;
        }
      }
    }
  }
  if (headIndex === null) return null;
  const head = cells[headIndex] as NodeJson;
  const close = headIndex + 1 >= cells.length; // T10: no content right of the caret
  const fnCell = fnJson(tokenText(head), [null], close);
  const newCells = [...cells.slice(0, headIndex), fnCell, ...cells.slice(headIndex + 1)];
  return replaceExprCells(ctx, exprPath, newCells, { kind: 'row', path: [...exprPath, headIndex], index: 0 }, { structural: true });
}

/** Comma inside an expr that is a direct fn argument cell (chunk 5): fn args
 *  are exprs — the comma SPLITS the arg at the caret, the left run stays in
 *  the arg, the right run becomes a fresh following arg (null when empty —
 *  the B-23 bare-render rule); the caret lands at the new arg's start. */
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
  return place(ctx, rowClone(fn, newArgs), replacePosOf(refOfPath(ref.path)), to);
}

/** Root insertion inside an expr (chunk 5): the forward-grab takes the whole
 *  cell RUN right of the caret as the radicand expr (the left content stays
 *  in the row); a token splits, its right half going under the radical; with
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
      const left = exprTokenHalf(node, text.slice(0, offset));
      const right = exprTokenHalf(node, text.slice(offset));
      if (left === null || right === null) return ctx.state;
      const newCells = [...cells.slice(0, ref.index), left, rootOf(exprWrap([right])), ...cells.slice(ref.index + 1)];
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

/** Subscript insertion inside an expr (chunk 5): the left-adjacent sym cell
 *  converts into the sub cell (T9's conversion shape); anywhere else the empty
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
 *  arg cell) inside an expr subtree (chunk 5): flat content only — leaves,
 *  the dot, and glyph tokens. Null for the tokens that keep their v1 void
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
      // below the typed length (the v1 growLeft path relies on the reducer's
      // token-caret clamp — the explicit caret here must clamp the same way)
      const at = Math.min(offset + digits.length, tokenText(next).length);
      return place(ctx, next, replacePosOf(ref), { kind: 'token', path: station.path, index: at });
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
      // S-104's granular label: the run re-validates at the edit (a digit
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
        return place(ctx, grown, replacePosOf(refOfPath([...exprPath, i - 1])), {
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
      return place(ctx, merged, replacePosOf(refOfPath([...exprPath, i])), {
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
      // S-031/S-032 in the flat row: at the edges a fresh sym cell splices in;
      // interior the number splits around the symbol ([5, x, 3] — the gate
      // seams the sym-num pair, storable, refuses evaluation).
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
    // glue into the right symbol's front (N2)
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

/** The dot key inside an expr (T4's `0.` birth / decimal join). */
function exprDotKey(ctx: Ctx, exprPath: Path, station: Station): EditingState {
  const dotted = numFromText('0.');
  if (dotted === null) return ctx.state;
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  if (station.kind === 'tok') {
    const { node, ref, offset } = station;
    if (ref.at !== 'cell') return ctx.state; // exprRowAt guarantees a cell ref into the expr
    const text = stationText(station);
    if (node.type === 'num' && !ctx.flagged) {
      if (text.includes('.')) return ctx.state; // second dot: silent no-op (S-013)
      const next = numFromText(text.slice(0, offset) + '.' + text.slice(offset));
      if (next === null) return ctx.state;
      return place(ctx, next, replacePosOf(ref), { kind: 'token', path: station.path, index: offset + 1 });
    }
    if (node.type === 'unit' && !ctx.flagged && (offset === 0 || offset === text.length)) {
      const value = slotValue(node, 'value');
      if (value !== null && value.type === 'num' && !tokenText(value).includes('.')) {
        const joined = numFromText(tokenText(value) + '.');
        if (joined !== null) {
          return place(ctx, unitJson(joined, text), replacePosOf(ref), {
            kind: 'token', path: [...pathOf(ref), 'value'], index: tokenText(joined).length,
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
      return place(ctx, joined, replacePosOf(refOfPath([...exprPath, i - 1])), {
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
    const left = exprTokenHalf(node, text.slice(0, offset));
    const right = exprTokenHalf(node, text.slice(offset));
    if (left === null || right === null) return ctx.state;
    const newCells = [...cells.slice(0, ref.index), left, glyphJson(glyph), right, ...cells.slice(ref.index + 1)];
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
      // fn args are exprs (chunk 5): the comma splits the arg at the caret.
      return exprCommaKey(ctx, exprPath, station);
    case 'operator':
      return exprGlyphKey(ctx, exprPath, station, OP_GLYPH[token.fn]);
    case 'groupOpen': {
      // T5-in-expr: `(` after a known-function sym cell converts it into an
      // fn cell (chunk 5); otherwise the ordinary `(` glyph splice.
      const converted = exprT5Convert(ctx, exprPath, station);
      if (converted !== null) return converted;
      return exprGlyphKey(ctx, exprPath, station, '(');
    }
    case 'groupClose': {
      // An open fn/group ancestor (close = false) completes first — its `)`
      // is the container's own fence, never a flat glyph (chunk 5); otherwise
      // the ')' splices as a glyph cell and never mints a fence token
      // (ruling 4; the v1 closeKey path stays for v1 rows).
      const unclosed = unclosedOf(ctx.env, ctx.caret);
      if (unclosed !== null) return completeFence(ctx, unclosed);
      return exprGlyphKey(ctx, exprPath, station, ')');
    }
    case 'dot':
      return exprDotKey(ctx, exprPath, station);
    case 'leaf':
      if (token.node.type === 'num') return exprDigitKey(ctx, exprPath, station, String(token.node.value));
      if (token.node.type === 'sym') return exprLetterKey(ctx, exprPath, station, token.node.name);
      return ctx.state;
    case 'divide':
    case 'pow':
      // Structure keys grab the left-adjacent unit into a structure cell
      // whose slots hold exprs (chunk 5).
      return exprStructureKey(ctx, exprPath, station, token.t);
    case 'assign':
      // `=` splits a ROOT expr into the assign's lhs/rhs exprs (chunk 5).
      return exprAssignKey(ctx, exprPath, station);
    default:
      return ctx.state;
  }
}

// ——— The typing surface ———

/** Whether typing `token` at the current caret BIRTHS a glyph-less implicit
 *  pair — the num↔sym juxtaposition `juxtaposeToken` answers with an
 *  implicit row: a letter into a number (S-032's juxtaposed symbol at the
 *  edges, S-031's three-cell split inside), or a digit at a symbol's start
 *  (or against an armed boundary). The controller uses this as a typing-run
 *  BOUNDARY (OA-undo-units, 2026-12-05): the pair's halves are separate
 *  undo units, so undo removes the symbol run wholesale and keeps the value,
 *  and redo replays the run — no caret-based special case needed. A letter
 *  into a unit's VALUE is not a birth (OA-unit-single-seam: it grows the
 *  label); digit-glue into a symbol name is not a birth either. Pure. */
export function birthsImplicitPair(state: EditingState, token: TypedToken): boolean {
  if (token.t !== 'leaf') return false;
  const env = envelopeOf(state);
  if (!caretResolvesIn(env, state.caret)) return false;
  const station0 = stationOf(env, state.caret);
  const station = station0.kind === 'tok' ? (tokenSeamRedirect(env, station0) ?? station0) : station0;
  if (station.kind !== 'tok') return false;
  if (token.node.type === 'sym') {
    if (station.node.type !== 'num') return false;
    const ref = station.ref;
    if (ref.at === 'slot' && ref.slot === 'value') {
      const owner = nodeAt(env, ref.path);
      if (owner !== null && owner.type === 'unit') return false; // grows the unit label instead
    }
    return true;
  }
  if (token.node.type === 'num') {
    return station.node.type === 'sym' && (station.offset === 0 || state.caret.boundary === true);
  }
  return false;
}

/** Type one token into the session (the T1–T6 rules + amendments). Pure:
 *  returns the next state. Rejected keys are silent no-ops (the standing
 *  rejection pattern): the same state object comes back, nothing is logged.
 *  Throws EngineError only on an unresolvable caret (the editor treats the
 *  typed rejections as defined no-ops). `opts.coalesce` (U1, rework session
 *  5): when set by the controller (last action was typing), the emitted op
 *  extends the open undo unit instead of starting a new one — except at the
 *  structural emission sites (the T5 function conversion), which always
 *  split the run (S-085: the `(`-press + conversion is one unit of its own). */
export function typeToken(state: EditingState, token: TypedToken, opts: { readonly coalesce?: boolean } = {}): EditingState {
  const env = envelopeOf(state);
  if (!caretResolvesIn(env, state.caret)) {
    throw new EngineError(
      'not-a-typing-point',
      `caret does not resolve in this envelope (${JSON.stringify(state.caret)})`,
    );
  }
  const ctx: Ctx = { env, state, caret: state.caret, flagged: state.caret.boundary === true, coalesce: opts.coalesce === true };
  const station0 = stationOf(env, state.caret);
  // The flat-row surface (2026-12-15 rework, chunk 2): a caret directly
  // inside an expr's cells types literal cells (glyphs included); the v1
  // station readings run only outside exprs.
  const exprPath = exprRowAt(env, state.caret);
  if (exprPath !== null) return exprTypeToken(ctx, exprPath, station0, token);
  // Chunk 6 rewire: an empty position that holds flat content in the v2
  // model fills with ONE expr wrapping the fresh content (ruling 1 — root =
  // expr | assign | null, slots hold exprs) — the root, any structure slot,
  // fn arg cells, and anything inside an expr subtree; only a pending cell
  // of a v1 op row keeps the bare fill until the cutover chunk.
  if (station0.kind === 'void' && (exprSubtreeAt(env, station0.path) || voidHoldsExpr(env, station0.ref))) {
    const wrapped = voidExprCell(token);
    if (wrapped !== null) {
      const hostPath = pathOfRef(station0.ref);
      const to: Caret = wrapped.cell.type === 'glyph'
        ? { kind: 'row', path: hostPath, index: 1 }
        : tokenEndCaret([...hostPath, 0], wrapped.cell);
      return place(ctx, wrapped.expr, posOf(station0.ref), to);
    }
  }
  // OA-seam-family (2): at a legal implicit pair's gap the token edge IS the
  // seam — the typed key decides the channel via the row seam's rules.
  const station = station0.kind === 'tok' ? (tokenSeamRedirect(env, station0) ?? station0) : station0;
  switch (token.t) {
    case 'space':
      return spaceKey(ctx, station);
    case 'comma':
      return commaKey(ctx);
    case 'dot':
      return dotKey(ctx, station);
    case 'groupOpen':
      return openKey(ctx, station);
    case 'groupClose':
      return closeKey(ctx, station);
    case 'operator':
      return opKey(ctx, station, token.fn);
    case 'divide':
    case 'pow':
      return structureKey(ctx, station, token.t);
    case 'assign':
      return assignKey(ctx, station);
    case 'leaf':
      if (token.node.type === 'num') return digitKey(ctx, station, String(token.node.value));
      if (token.node.type === 'sym') return letterKey(ctx, station, token.node.name);
      return ctx.state; // other leaf kinds: outside the typing keymap (no-op)
  }
}
