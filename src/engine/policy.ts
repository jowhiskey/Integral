// The literal typing surface — digit-glue, juxtaposition pairing and the
// structure keys included. The governing principle: a formula row behaves
// like a text editor — a typed token appears at the caret, nothing
// restructures at edit time, and every resulting state is fromJSON-legal
// (storable + renders); evaluation refusals live in the structural gates,
// never here. One typed token = exactly one mechanical op = one log entry;
// typing-run coalescing folds consecutive typed tokens into the open unit.
//
// TypingStation model: every key reads the STATION the caret addresses
// (`stations(env)`), never the caret's shape. Each place is one of four spots
// — a VOID (operand-expected: empty root, empty fixed slot, null args cell),
// a TOKEN (a num/sym/label at a text offset), a SEAM (a row's junction), or an
// AFTER flank (against a structure as a whole) — plus `bounds`: the row
// boundary a token edge spells. So every spelling of one place types one
// formula, and a token whose edge IS a boundary types the ROW there (a digit
// joins the number, a letter the symbol, a key the name cannot take lands in
// the sibling cell at the cell's exit).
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
  isTokenNode,
  nodeAt,
  pathOfRef,
  refOfPath,
  rowArgs,
  sameCaret,
  slotIsBroken,
  slotValue,
  soloBaseRowOf,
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
  enclosingRowCell,
  isStandardPoweredUnit,
  nearestAt,
  seatOrNearest,
  stations,
  type Spot,
  type Station as Place,
} from './stations.js';

import {
  refPosition,
  replacePosOfRef,
  containerClosed,
  glyphOf,
  samePath,
  subLabelShapeOk,
  subOf as subJson,
  subWithLabel,
  symOf as symFromText,
  withRefSet,
} from './internal.js';


import {
  applyOp,
  envelopeOf,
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

type TypingStation = TokenStation | SeamStation | AfterStation | VoidStation;

/** The text a token station addresses: the caret's sub label when the node
 *  is a sub, else the node's own token text. */
const stationText = (station: TokenStation): string =>
  station.label !== undefined ? subLabelText(station.node, station.label) : tokenText(station.node);

/** The juxtapose side a token offset reads as (edge before/after, interior split). */
const juxtaposeSide = (offset: number, len: number): 'before' | 'after' | 'split' =>
  offset === 0 ? 'before' : offset === len ? 'after' : 'split';

/** The typing station a SPOT is, with the nodes the handlers read attached.
 *  This is the whole of the policy's station reading: the inventory says which
 *  kind the place is, the tree supplies the node the key edits. Nothing here
 *  re-derives a station from the caret's shape. */
function stationFromSpot(env: Envelope, spot: Spot): TypingStation {
  switch (spot.kind) {
    case 'void':
      return { kind: 'void', ref: spot.ref, path: pathOfRef(spot.ref) };
    case 'tok':
      return {
        kind: 'tok',
        node: nodeAt(env, spot.path) as NodeJson,
        ref: refOfPath(spot.path),
        path: spot.path,
        offset: spot.offset,
        ...(spot.label === undefined ? {} : { label: spot.label }),
      };
    case 'seam': {
      const row = nodeAt(env, spot.path) as NodeJson;
      return { kind: 'seam', row, path: spot.path, index: spot.index, args: rowArgs(row) };
    }
    case 'after':
      return {
        kind: 'after',
        node: nodeAt(env, spot.path) as NodeJson,
        ref: refOfPath(spot.path),
        path: spot.path,
        before: spot.before,
      };
    case 'none':
      // A place no key acts on: the document whose whole content is atomic has
      // one station, and typing there is refused like any other unruled key.
      throw new EngineError('not-a-typing-point', 'the caret rests on a place no key acts on');
  }
}

/** The row gap a seam station types at. */
const seamStation = (row: NodeJson, path: Path, index: number): SeamStation => ({
  kind: 'seam',
  row,
  path,
  index,
  args: rowArgs(row),
});

/** The row boundary a station's typing acts on, when the station is that
 *  boundary's own one station: the gap itself (a `seam` spot), or the token
 *  edge that spells it (a legal seam's left cell end, a structure's content
 *  start — `bounds`). Null for a flank (typing there acts against the
 *  structure as a whole) and for a void.
 *
 *  A structure's content start is a boundary for the ROW: a cell-adding key
 *  there must splice beside the structure, never inside a sealed slot. A legal
 *  seam's one station is a boundary for the same reason — drifting into the
 *  token edge it is spelled as would make one spot type two formulas. */
function boundaryOf(seat: Place): { readonly path: Path; readonly index: number } | null {
  if (seat.spot.kind === 'seam') return { path: seat.spot.path, index: seat.spot.index };
  if (seat.spot.kind === 'tok' && seat.bounds !== undefined) return seat.bounds;
  return null;
}

/** The power whose SEALED base holds the node at `path`, in either spelling of
 *  a bare base: the node standing in the slot itself (`base: node`, what
 *  hand-built JSON and a fill write) or the one cell of a one-cell row
 *  (`base: expr([node])`, what the `^` key mints). The two are ONE place — a
 *  base holds a single operand and takes no second cell — so every sealed
 *  reader asks here instead of testing the path's shape. Null for every other
 *  path. */
function sealedBaseAt(env: Envelope, path: Path): { readonly powPath: Path } | null {
  const ref = refOfPath(path);
  if (ref.at === 'slot') {
    return ref.slot === 'base' && nodeAt(env, ref.path)?.type === 'pow' ? { powPath: ref.path } : null;
  }
  if (ref.at !== 'cell' || ref.index !== 0) return null;
  // The one-cell spelling of a bare base is the same place as the bare one, and
  // it is read in ONE place (`soloBaseRowOf`) by both this module and the
  // inventory — a second copy here is how the two came to disagree about a
  // null cell.
  if (soloBaseRowOf(env, ref.path) === null) return null;
  const owner = refOfPath(ref.path);
  return owner.at === 'slot' && owner.slot === 'base' ? { powPath: owner.path } : null;
}

/** The power whose sealed base this TOKEN sits in — the token-spot reading of
 *  `sealedBaseAt`, with the subscript's label strings excluded (a label is a
 *  name channel, never a base). */
function sealedBaseOf(
  env: Envelope,
  spot: Spot & { readonly kind: 'tok' },
): { readonly powPath: Path; readonly path: Path } | null {
  if (spot.label !== undefined) return null;
  const at = sealedBaseAt(env, spot.path);
  return at === null ? null : { powPath: at.powPath, path: spot.path };
}

/** The ref a bare base's replacement takes: the base SLOT, in both spellings.
 *  A one-cell base row's cell can never hold an expr, and the base — not the
 *  row around it — is the place the token really is. Null for every ordinary
 *  token (its own ref is the target). */
function baseSlotRef(env: Envelope, station: TokenStation): Ref | null {
  const sealed = sealedBaseOf(env, { kind: 'tok', path: station.path, offset: station.offset });
  return sealed === null ? null : refOfPath([...sealed.powPath, 'base']);
}

/** True iff the token place is a SEALED slot's content: a power's bare base or
 *  a subscript's label strings. One operand unit as a token, no second cell. */
function isSealedToken(env: Envelope, spot: Spot & { readonly kind: 'tok' }): boolean {
  if (spot.label !== undefined) return refOfPath(spot.path).at === 'cell';
  return sealedBaseOf(env, spot) !== null;
}

/** Whether a text key EDITS the sealed token in place — the flat row's cell
 *  interior rules, which are the only ones a name accepts: letters and digits
 *  of a symbol name (never a leading digit), the digits and the single dot of a
 *  number, whatever a label's shape allows. False means the key has no home
 *  inside the slot — it belongs to the cell's exit, never to a silent no-op. */
function nameEdit(
  station: TokenStation,
  token: TypedToken,
): boolean {
  const text = stationText(station);
  const offset = station.offset;
  if (token.t === 'dot') return station.node.type === 'num' && !text.includes('.');
  if (token.t !== 'leaf') return false;
  const typed = token.node.type === 'sym'
    ? token.node.name
    : token.node.type === 'num'
      ? String(token.node.value)
      : null;
  if (typed === null) return false;
  if (station.label !== undefined) return subLabelShapeOk(station.label, text.slice(0, offset) + typed + text.slice(offset));
  if (station.node.type === 'num') return /^[\d.]*$/.test(typed) && !(typed.includes('.') && text.includes('.'));
  if (station.node.type === 'sym') return offset > 0 || !/^\d/.test(typed);
  return false;
}

/** The row gap AFTER the row cell a sealed token belongs to — where a
 *  cell-adding key at the token acts (the cell's own exit), or null when the
 *  cell is not a row cell (a lone structure at the root or in a slot). A bare
 *  base, either spelling, belongs to the POWER's cell, and a label inside a
 *  one-cell base row belongs to the cell the POWER stands in: the row around a
 *  bare base is not a row, so the exit can never point back inside the sealed
 *  box (which would re-enter the same station and never terminate). */
function sealedCellExit(env: Envelope, spot: Spot & { readonly kind: 'tok' }): Caret | null {
  const base = sealedBaseOf(env, spot);
  const cell = base === null ? enclosingRowCell(env, spot.path) : enclosingRowCell(env, base.powPath);
  return cell === null ? null : { kind: 'row', path: cell.path, index: cell.index + 1 };
}

/** A key at a power's sealed BASE token that the base cannot take lands in the
 *  BASE's own cell position — a key lands where the caret is, and the typed key
 *  never leaves the structure it stands in:
 *   - an OPERAND (a leaf, the dot) becomes the new base, and the old base
 *     content is EXPELLED into the enclosing row in front of the power:
 *     `5+5|²` + `a` → `5+5·a²` (a is the only base), `xy|²` + `.` →
 *     `xy·0.|²` (the seam sits at the juxtaposition, and `0.²` is a legal base);
 *   - a GLYPH (`+`, `−`, `*`, `(`, `)`) or `space` is the ROW's key, in front
 *     of the power, and it leaves the base BROKEN — an empty row, which paints
 *     the seam in the base slot and is that slot's ONE place: `x|²` + `+` →
 *     `x+⟨seam⟩²`, then `y` at the seam → `x+y²`; `x|²` + `)` → `x)⟨seam⟩²`.
 *     A paren goes where an operator goes because a base takes no second cell:
 *     before this rule it escaped to the row gap BEHIND the power (a bare
 *     token base) or spliced into the base row itself (a structure base), both
 *     of them places the caret was not.
 *  Null for every other sealed slot (a subscript's labels keep the cell exit)
 *  and for a power that is not a row cell (nothing to expel into — the callers
 *  answer that themselves: the base-END station no-ops, the token path falls
 *  through to the gate, which reports it). */
function sealedBaseKey(ctx: Ctx, spot: Spot & { readonly kind: 'tok' }, token: TypedToken): EditingState | null {
  const sealed = sealedBaseOf(ctx.env, spot);
  return sealed === null ? null : sealedBaseReplace(ctx, sealed.powPath, token);
}

/** The flat GLYPH cell a typed token contributes to a row — an operator, or a
 *  paren. `null` for the space (the key that only breaks the base), undefined
 *  for every token that is not a row glyph (operands, structure keys). */
function rowGlyphOf(token: TypedToken): ExprGlyph | null | undefined {
  switch (token.t) {
    case 'operator': return OP_GLYPH[token.fn];
    case 'groupOpen': return '(';
    case 'groupClose': return ')';
    case 'space': return null;
    default: return undefined;
  }
}

/** The replacement itself, shared by the base token and the base's own END
 *  station (a structure base's right flank, where no name exists to edit). */
function sealedBaseReplace(ctx: Ctx, powPath: Path, token: TypedToken): EditingState | null {
  const pow = nodeAt(ctx.env, powPath);
  if (pow === null || pow.type !== 'pow') return null;
  const cell = refOfPath(powPath);
  if (cell.at !== 'cell') return null;
  const row = nodeAt(ctx.env, cell.path);
  if (row === null || row.type !== 'expr') return null;
  const base = (pow as { readonly base: NodeJson | null }).base;
  const operand: NodeJson | null =
    token.t === 'leaf' ? token.node : token.t === 'dot' ? ({ type: 'num', value: 0, dot: true } as NodeJson) : null;
  const glyph = rowGlyphOf(token);
  if (operand === null && glyph === undefined) return null;
  const cells = rowArgs(row);
  const expelled: (NodeJson | null)[] = base === null ? [] : base.type === 'expr' ? [...rowArgs(base)] : [base];
  const spliced: NodeJson[] = glyph === null || glyph === undefined ? [] : [{ type: 'glyph', glyph } as NodeJson];
  const next: NodeJson = {
    type: 'pow',
    base: operand ?? ({ type: 'expr', cells: [] } as NodeJson),
    exp: (pow as { readonly exp: NodeJson | null }).exp,
  } as NodeJson;
  const nextCells: (NodeJson | null)[] = [...cells.slice(0, cell.index), ...expelled, ...spliced, next, ...cells.slice(cell.index + 1)];
  const powIndex = cell.index + expelled.length + spliced.length;
  const to: Caret = operand === null
    ? { kind: 'row', path: cell.path, index: powIndex }
    : tokenEndCaret([...cell.path, powIndex, 'base'], operand);
  return replaceExprCells(ctx, cell.path, nextCells, to, { structural: true });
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
  /** The ONE spelling of the place the state's caret addresses. */
  readonly caret: Caret;
  /** The typing station that place is — read once per key, so no handler
   *  re-derives it (or rebuilds the inventory) from the caret's shape. */
  readonly spot: Spot;
  /** The row boundary the place IS, when it is one (`boundaryOf`). */
  readonly bounds: { readonly path: Path; readonly index: number } | null;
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
  place(
    ctx,
    payload,
    posOf(station.ref),
    unitCompletionCaret(ctx.env, station.ref, payload) ?? tokenEndCaret(pathOfRef(station.ref), payload),
  );

/** The landing a void fill leaves when it COMPLETES a standard powered unit. The
 *  unit is one quantity, so the caret lands BESIDE it — never inside the exponent
 *  the very fill just sealed (`sin(mm)` + `^` + `2` → the caret behind `mm²`,
 *  the same landing the band's unit entry takes). Null for every other fill. */
function unitCompletionCaret(env: Envelope, ref: Ref, payload: NodeJson): Caret | null {
  if (ref.at !== 'slot' || ref.slot !== 'exp') return null;
  const owner = nodeAt(env, ref.path);
  if (owner === null || owner.type !== 'pow') return null;
  const filled = { ...owner, exp: payload } as NodeJson;
  return isStandardPoweredUnit(filled) ? { kind: 'node', path: ref.path, side: 'right' } : null;
}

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
  const { node, offset } = station;
  const text = stationText(station);
  // A bare base spelled as a one-cell ROW is still the power's BASE: the pair
  // replaces the base's content, never the row's cell (an expr is not a legal
  // expr cell). The slot spelling resolves to the same ref, so both spellings
  // write one shape.
  const ref = baseSlotRef(ctx.env, station) ?? station.ref;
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

// ——— The non-expr typing surface (v2: stations outside expr rows are voids,
//      fn-row seams, bare seeded tokens, and whole-structure flanks) ———

function nonExprLeaf(ctx: Ctx, station: TypingStation, tok: NodeJson, text: string): EditingState {
  switch (station.kind) {
    case 'void':
      return voidPlace(ctx, station, tok);
    case 'tok': {
      const { node, ref, offset } = station;
      const label = stationText(station);
      // A symbol NAME takes letters and digits alike (the flat row's digit-glue
      // rule); a name can never lead with a digit, so the contract gate refuses
      // that one and the key stays the defined no-op.
      if (node.type === 'sym' && (tok.type === 'sym' || tok.type === 'num') && !ctx.flagged) {
        const name = label.slice(0, offset) + text + label.slice(offset);
        const grown = legalTypedSym(ctx.state, name) ? symFromText(name) : null;
        if (grown !== null) {
          return place(ctx, grown, replacePosOfRef(ref), {
            kind: 'token', path: station.path, index: offset + text.length,
          });
        }
      }
      if (node.type === 'num' && tok.type === 'num' && !ctx.flagged) {
        const next = numFromText(label.slice(0, offset) + text + label.slice(offset));
        if (next !== null) {
          return place(ctx, next, replacePosOfRef(ref), { kind: 'token', path: station.path, index: offset + text.length });
        }
        return ctx.state;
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
function nonExprDot(ctx: Ctx, station: TypingStation): EditingState {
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
    return juxtaposeToken(ctx, station, dotted, juxtaposeSide(offset, text.length));
  }
  return nonExprLeaf(ctx, station, dotted, '0');
}

/** A glyph token (operator / paren) outside exprs: splices into the wrapping
 *  expr at the station's edge; an interior token offset splits the token
 *  around the glyph cell. */
function nonExprGlyph(ctx: Ctx, station: TypingStation, glyph: ExprGlyph): EditingState {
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
function nonExprOpen(ctx: Ctx, station: TypingStation): EditingState {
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
  // An unclosed call holds NO arguments of its own (T5: the fence is what makes
  // an argument, and `fromJSON` refuses the combination), so the span IS the
  // argument list — split on its top-level comma glyphs, one argument each.
  const args = spanArgs(cells.slice(headIndex + 1, fenceIndex)).map(exprWrap);
  const closed = fnJson(head.name, args, true);
  const row = { type: 'expr', cells: [...cells.slice(0, headIndex), closed, ...cells.slice(fenceIndex)] } as NodeJson;
  const to: Caret = { kind: 'row', path: rowPath, index: headIndex + 1 };
  return place(ctx, row, replacePosOfRef(refOfPath(rowPath)), to);
}

/** Close the call at `fnPath` on ONE □ argument — the single closer for every
 *  call that is not a row cell of an expr: `sin()` is no state T5 admits (the
 *  projection gate would call it evaluable while the evaluator throws), so an
 *  empty args row closes on the placeholder, never on nothing. Two closers
 *  disagreeing about this is exactly how `sin()` appeared, so there is one.
 *  The caret lands at the call's after-call station: the parent row's gap after
 *  it when a row holds it, its right flank inside the enclosing structure
 *  otherwise — never right of the whole structure. */
function closeCallAt(ctx: Ctx, fnPath: Path): EditingState {
  const node = nodeAt(ctx.env, fnPath) as NodeJson;
  const args = rowArgs(node);
  const rebuilt = fnJson((node as { name: string }).name, args.length === 0 ? [null] : args, true);
  const ref = refOfPath(fnPath);
  const after = withRefSet(ctx.env, ref, rebuilt);
  const to: Caret =
    ref.at === 'cell'
      ? { kind: 'row', path: ref.path, index: ref.index + 1 }
      : (stations(after).stationOf({ kind: 'node', path: fnPath, side: 'right' })?.caret ??
        { kind: 'node', path: fnPath });
  return place(ctx, rebuilt, replacePosOfRef(ref), to);
}

/** The station directly after the call at `fnPath`, inside its own row — the
 *  call's own right flank, or the row gap behind it when a row holds it. */
function afterCall(env: Envelope, fnPath: Path): Caret {
  const ref = refOfPath(fnPath);
  if (ref.at === 'cell') return { kind: 'row', path: ref.path, index: ref.index + 1 };
  return stations(env).stationOf({ kind: 'node', path: fnPath, side: 'right' })?.caret ?? { kind: 'node', path: fnPath };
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
  if (openGlyphLeft(ctx)) return null;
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
    if (ref.at !== 'cell' || row === null || row.type !== 'expr') return closeCallAt(ctx, ancestor.path);
    return fenceCall(ctx, ref.path, ref.index, rowArgs(row).length);
  }
  const rowPath = exprRowAt(ctx.env, ctx.caret);
  if (rowPath !== null) {
    const cells = rowArgs(nodeAt(ctx.env, rowPath) as NodeJson);
    const fence = exprSeamOfStation(stationFromSpot(ctx.env, ctx.spot), rowPath, cells.length);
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

/** The flat row the caret types into one step below a call, with the seam index
 *  in it: the expr arg the caret's place belongs to. A fn-row boundary
 *  delegates into the adjacent argument (left at the row end, right at its
 *  start) — the same delegation the non-expr surface uses, so a `)` typed on a
 *  bare head's seam fences inside the call whichever cell spells the spot. */
function flatSeamAt(ctx: Ctx): { readonly exprPath: Path; readonly seam: number } | null {
  const exprPath = exprRowAt(ctx.env, ctx.caret);
  if (exprPath !== null) {
    const seam = exprSeamOfStation(
      stationFromSpot(ctx.env, ctx.spot),
      exprPath,
      rowArgs(nodeAt(ctx.env, exprPath) as NodeJson).length,
    );
    return seam === null ? null : { exprPath, seam };
  }
  if (ctx.spot.kind === 'seam') {
    const station = stationFromSpot(ctx.env, ctx.spot);
    if (station.kind === 'seam') {
      const target = fnSeamExprTarget(station);
      if (target !== null) return { exprPath: target.exprPath, seam: target.index };
    }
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
  // The boundary the caret is on, whatever spells it: a bare head owns no
  // station of its own, so its single seam is the boundary in front of the next
  // cell as often as not (T5).
  const bounds = ctx.bounds;
  if (bounds === null) return null;
  const owner = nodeAt(ctx.env, bounds.path);
  if (owner === null || owner.type !== 'fn') return null;
  const args = rowArgs(owner);
  const head = bounds.index > 0 ? args[bounds.index - 1] : undefined;
  if (head === null || head === undefined || head.type !== 'fn' || containerClosed(head)) return null;
  if (rowArgs(head).length !== 0) return null; // a bare head only: an unclosed call owns no arguments
  return closeCallAt(ctx, [...bounds.path, bounds.index - 1]);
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
  const flat = flatSeamAt(ctx);
  if (flat === null) return null;
  const { exprPath: rowPath, seam } = flat;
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
function openGlyphLeft(ctx: Ctx): boolean {
  const rowPath = exprRowAt(ctx.env, ctx.caret);
  if (rowPath === null) return false;
  const cells = rowArgs(nodeAt(ctx.env, rowPath) as NodeJson);
  const seam = exprSeamOfStation(stationFromSpot(ctx.env, ctx.spot), rowPath, cells.length);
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
  // GUARD, not a live path: no caret reaches a bare head as its nearest call any
  // more — the station reading answers its after-call edge (never a seam inside
  // the head), the resolver refuses the head's own args row, and the contract
  // refuses the open-call-with-a-□ shape this would mint. Kept because the
  // reducer is an API: a comma must never be the way that shape comes back.
  if (args.length === 0) return ctx.state;
  return place(ctx, rowClone(fn.node, [...args, null]), replacePosOfRef(refOfPath(fn.path)), {
    kind: 'row', path: fn.path, index: args.length,
  });
}

// ——— Structure keys outside exprs (re-expressed for v2: slots hold exprs) ———

function nonExprStructureKey(ctx: Ctx, station: TypingStation, kind: 'divide' | 'pow'): EditingState {
  const mk = (a: NodeJson | null, b: NodeJson | null): NodeJson => structJsonOf(kind, a, b);
  const { left: leftSlot, right: rightSlot, entry: entrySlot } = STRUCT_SLOTS[kind];
  /** The caret the built structure leaves: the □ this key itself minted — the
   *  slot the grab left EMPTY — never a slot the grab filled, because typing has
   *  to continue into the slot that waits. Only when the grab filled BOTH slots
   *  (a token split) is the right side's own start the landing. Asked of the tree
   *  the key PRODUCES, never hand-built: an atomic neighbour (a bare unit label,
   *  a glyph) has no row to stand in, so `f(|mm)` + `^` used to throw `caret
   *  normalization failed` with the caret naming a place that was not there —
   *  and once the grabbed side is spelled as a row (which the contract now
   *  stores), preferring it would silently put the caret in front of the content
   *  the key just moved. */
  const seat = (structPath: Path, node: NodeJson, slots: readonly SlotName[]): Caret => {
    const empty = slots.find((slot) => slotValue(node, slot) === null);
    if (empty !== undefined) return { kind: 'slot', path: structPath, slot: empty };
    const inv = stations({ v: 2, root: node });
    for (const slot of slots) {
      const at = inv.firstAt([slot]);
      if (at === null || at.caret.kind === 'empty') continue;
      return { ...at.caret, path: [...structPath, ...at.caret.path] } as Caret;
    }
    return { kind: 'slot', path: structPath, slot: slots[0] };
  };
  switch (station.kind) {
    case 'void':
      return place(ctx, mk(null, null), posOf(station.ref), {
        kind: 'slot', path: pathOfRef(station.ref), slot: entrySlot,
      });
    case 'tok': {
      const { node, ref, offset } = station;
      const text = stationText(station);
      if ((node.type === 'unit' || node.type === 'sub') && (offset === 0 || offset === text.length)) {
        // whole-node grab at the edges; slots hold exprs (exprWrap)
        const structPath = pathOfRef(ref);
        const struct = offset === 0 ? mk(null, exprWrap([node])) : mk(exprWrap([node]), null);
        return place(ctx, struct, replacePosOfRef(ref), seat(structPath, struct, [rightSlot, leftSlot]));
      }
      const halves = exprTokenSplitAt(node, text, offset);
      if (halves === null) return ctx.state;
      const structPath = pathOfRef(ref);
      const struct = mk(exprWrap(halves.left === null ? [] : [halves.left]), exprWrap(halves.right === null ? [] : [halves.right]));
      return place(ctx, struct, replacePosOfRef(ref), seat(structPath, struct, [rightSlot, leftSlot]));
    }
    case 'after': {
      const structPath = pathOfRef(station.ref);
      const struct = station.before ? mk(null, exprWrap([station.node])) : mk(exprWrap([station.node]), null);
      return place(ctx, struct, replacePosOfRef(station.ref), seat(structPath, struct, [leftSlot, rightSlot]));
    }
    case 'seam': {
      // an fn-row seam grabs the adjacent arg whole (args are exprs already)
      const args = station.args;
      const left = station.index > 0 ? args[station.index - 1] : null;
      const right = station.index < args.length ? args[station.index] : null;
      if (left !== null) {
        const structPath = [...station.path, station.index - 1];
        const struct = mk(left, null);
        return place(ctx, struct, replacePosOfRef(refOfPath(structPath)), seat(structPath, struct, [rightSlot, leftSlot]));
      }
      if (right !== null) {
        const structPath = [...station.path, station.index];
        const struct = mk(null, right);
        return place(ctx, struct, replacePosOfRef(refOfPath(structPath)), seat(structPath, struct, [rightSlot, leftSlot]));
      }
      return place(ctx, mk(null, null), { at: 'row', path: station.path, index: station.index }, {
        kind: 'slot', path: [...station.path, station.index], slot: entrySlot,
      });
    }
  }
}

// ——— The `=` key outside exprs (root void / bare seeded token / root
//      structure flank; inside a root expr the exprAssignKey path fires) ———

function nonExprAssign(ctx: Ctx, station: TypingStation): EditingState {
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
      : (stations(afterEnv).firstAt(['rhs'])?.caret ?? { kind: 'slot', path: [], slot: 'rhs' });
  return place(ctx, assignNode, at as Position, to);
}

// ——— Root / subscript insertion outside exprs ———

/** The dispatch context of one keyboard read. `caret` is the ONE spelling of
 *  the place the state's caret addresses (`stations(env)`), so every handler
 *  works on the station and a host's alias types the same formula as the
 *  walk's own spelling. A caret that addresses no place is a refused read —
 *  never a silent wrong placement. */
function typingCtx(
  state: EditingState,
  opts: { readonly coalesce?: boolean } = {},
): { readonly ctx: Ctx; readonly spot: Spot } {
  const env = envelopeOf(state);
  const seat = stations(env).stationOf(state.caret);
  if (seat === null) {
    throw new EngineError(
      'not-a-typing-point',
      `caret does not resolve in this envelope (${JSON.stringify(state.caret)})`,
    );
  }
  const flagged = state.caret.boundary === true;
  const ctx: Ctx = {
    env,
    state,
    caret: flagged ? ({ ...seat.caret, boundary: true } as Caret) : seat.caret,
    spot: seat.spot,
    bounds: boundaryOf(seat),
    flagged,
    coalesce: opts.coalesce === true,
  };
  return { ctx, spot: seat.spot };
}

/** The station a programmatic insertion starts from: the same context every
 *  typed key reads (`typingCtx`), with the caret's own station attached. */
function resolvableStationOf(state: EditingState): { ctx: Ctx; station: TypingStation } {
  const { ctx, spot } = typingCtx(state);
  return { ctx, station: stationFromSpot(ctx.env, spot) };
}

/** The same, for an insertion that acts on the ROW: a structure key or `_` at
 *  a boundary splices/grasp around the boundary, exactly like a typed key, so
 *  the station is the boundary rather than the token edge that spells it. */
function resolvableRowStationOf(state: EditingState): { ctx: Ctx; station: TypingStation } {
  const { ctx, spot } = typingCtx(state);
  const bounds = ctx.bounds;
  if (bounds !== null) {
    const row = nodeAt(ctx.env, bounds.path);
    if (row !== null && row.type === 'expr') return { ctx, station: seamStation(row, bounds.path, bounds.index) };
  }
  return { ctx, station: stationFromSpot(ctx.env, spot) };
}



/** Shift a caret that pointed at/into the grabbed subtree one level down:
 *  after the grab the content sits under the fresh radicand slot of the
 *  root that replaced it in place. */
/** Grab the node at `targetPath` into a fresh root, replacing it in place; the
 *  caret lands at the radicand's beginning — asked of the tree the grab
 *  PRODUCES, so a grabbed node that owns no place of its own (an atomic label)
 *  leaves the caret on the nearest rest position beside it. */
function grabCell(ctx: Ctx, targetPath: Path, mk: (radicand: NodeJson | null) => NodeJson): EditingState {
  const target = nodeAt(ctx.env, targetPath) as NodeJson;
  const rebuilt = mk(target);
  const after = withRefSet(ctx.env, refOfPath(targetPath), rebuilt);
  const seat = nearestAt(stations(after), [...targetPath, 'radicand']);
  return place(ctx, rebuilt, replacePosOfRef(refOfPath(targetPath)), seat?.caret ?? { kind: 'node', path: targetPath });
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

/** A LANDING, seated: a caret an insertion built by hand rests on the nearest
 *  place when the shape it names is not one (an atomic neighbour — a bare unit
 *  label, a glyph — owns no row to stand in). The reducer's invariant then holds
 *  by construction for every insertion surface. Typing is deliberately NOT
 *  wrapped: a typed key must name the place it acts on, and the corpus property
 *  pin asserts exactly that, so a seating there would hide the bug it looks for. */
const seatedLanding = (state: EditingState): EditingState => {
  const caret = seatOrNearest(envelopeOf(state), state.caret);
  if (caret === null || sameCaret(caret, state.caret)) return state;
  return { ...state, caret };
};

/** Root insertion outside an expr. */
export function insertRoot(state: EditingState, opts: { readonly mroot?: boolean } = {}): EditingState {
  return seatedLanding(insertRootAt(state, opts));
}

function insertRootAt(state: EditingState, opts: { readonly mroot?: boolean }): EditingState {
  const rootOf = (radicand: NodeJson | null): NodeJson =>
    (opts.mroot === true
      ? { type: 'root', radicand, index: null, mroot: true }
      : { type: 'root', radicand }) as NodeJson;
  const emptyInto = (rootPath: Path): Caret => ({ kind: 'slot', path: rootPath, slot: 'radicand' });
  const { ctx, station } = resolvableRowStationOf(state);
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
  return seatedLanding(insertSubscriptAt(state));
}

function insertSubscriptAt(state: EditingState): EditingState {
  const empty = subJson('', '');
  const { ctx, station } = resolvableRowStationOf(state);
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
  | { readonly at: 'slot'; readonly slot: SlotName }
  | { readonly at: 'arg' }
  | { readonly at: 'label'; readonly label: SubLabel; readonly index?: number }
  | { readonly at: 'node-end' };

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
  return seatedLanding(insertSuggestionAt(state, node, caret));
}

function insertSuggestionAt(state: EditingState, node: NodeJson, caret: SuggestionCaret): EditingState {
  const { ctx, station } = resolvableStationOf(state);
  const env = ctx.env;
  const caretAt = (base: Path): Caret => {
    switch (caret.at) {
      case 'token-end':
        return { kind: 'token', path: base, index: tokenText(node).length };
      case 'slot':
        return { kind: 'slot', path: base, slot: caret.slot };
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
      // The confirm REPLACES the token under the caret — the conversion is
      // one cell changing identity, never a reshape of its neighbors (the
      // number beside a unit label stays the separate cell it is).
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
): EditingState => place(ctx, cell, { at: 'row', path: exprPath, index }, unitSpliceCaret(ctx.env, exprPath, index, cell) ?? to);

/** The landing a freshly spliced cell leaves when the splice COMPLETES a standard
 *  powered unit: beside the unit, never inside the exponent it just sealed
 *  (`sin(mm)` + `^` + `2`). Null for every other splice. */
function unitSpliceCaret(env: Envelope, exprPath: Path, index: number, cell: NodeJson): Caret | null {
  if (index !== 0) return null;
  const ref = refOfPath(exprPath);
  if (ref.at !== 'slot' || ref.slot !== 'exp') return null;
  const row = nodeAt(env, exprPath);
  if (row === null || row.type !== 'expr' || rowArgs(row).length !== 0) return null;
  const owner = nodeAt(env, ref.path);
  if (owner === null || owner.type !== 'pow') return null;
  return isStandardPoweredUnit({ ...owner, exp: cell } as NodeJson)
    ? { kind: 'node', path: ref.path, side: 'right' }
    : null;
}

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

/** Place a grown symbol name as an expr cell: the run stays an ordinary
 *  SYMBOL — typing never converts a name into a unit (a unit appears only
 *  through the suggestion confirm, one cell changing identity in one op). An
 *  illegal name (identifier pattern, `_i<n>` reservation) is a silent no-op —
 *  the fromJSON gate would reject the op. A served function name is legal,
 *  and completing one directly before a `(` glyph forms the call. */
function placeExprSymCell(ctx: Ctx, ref: Ref, grown: string, to: Caret): EditingState {
  if (!legalTypedSym(ctx.state, grown)) return ctx.state;
  const folded = foldCallAfter(ctx, ref, grown);
  if (folded !== null) return folded;
  return place(ctx, symFromText(grown), replacePosOfRef(ref), to);
}

/** Splice a fresh symbol cell at seam `at` (the legality gate applies to the
 *  fresh run exactly as to a grown one). */
function spliceExprSym(ctx: Ctx, exprPath: Path, at: number, letters: string): EditingState {
  if (!legalTypedSym(ctx.state, letters)) return ctx.state;
  const cell = symFromText(letters);
  return spliceExprCell(ctx, exprPath, at, cell, freshCellCaret(exprPath, at, cell));
}

/** Grow a unit cell's label run: a still-known label stays a unit; an unknown
 *  label is an ordinary symbol again — in place, same cell index (the caret
 *  stays on the cell), so the identity change never reshapes the row. */

/** The seam index a station reads as inside the expr row: a row seam is its
 *  own index; a token edge is the adjacent seam (offset 0 → before the cell,
 *  end → after it); a node caret on a glyph cell is the seam after the glyph.
 *  Null for interior token offsets (the caller splits the token there). */
function exprSeamOfStation(station: TypingStation, exprPath: Path, cellCount: number): number | null {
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

/** The flat cells a call's arguments leave behind when its movable `)` dies:
 *  every argument back to flat cells, a `,` glyph between them — exactly the
 *  span a `)` typed later fences again (the inverse of `spanArgs`). An unclosed
 *  call holds NO content of its own (`close:false` with an EMPTY args row, the
 *  one shape an open head has (T5)), so the content it fenced lands as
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
  // A closed call lands directly after it; an open head has no interior station
  // at all, so that same gap is its single seam (T5) — one landing serves both.
  return replaceExprCells(ctx, ref.path, fold.cells, foldedCaret(ref.path, ref.index), { structural: true });
}

/** The operand unit ENDING at seam `i` of the expr's cells — the unit a
 *  structure key grabs. A glyph cell standing immediately left of the seam is
 *  not an operand, so nothing is grabbed across it: `2+|` + `/` splices an
 *  empty template at the caret and moves NOTHING into it (the structure key
 *  never restructures something it does not stand on). A paren span is atomic
 *  and covers its whole cell range. Null when no unit ends at the seam (row
 *  start, an operator or fence left of it). */
function leftUnitAt(cells: readonly (NodeJson | null)[], i: number): ExprUnitTokenJson | null {
  const tok = exprUnitTokensJson(cells).find((t) => t.end === i);
  if (tok === undefined || tok.kind === 'sep' || tok.kind === 'fence') return null;
  return tok;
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
 *  slots; a SEAM grabs the operand unit ENDING at it (a paren span grabs
 *  whole — that is the fully-paren-wrapped pow base; a multi-unit base
 *  never arises, and the contract backstop refuses seeded ones); no unit
 *  ending at the seam (row start, a glyph cell left of it) splices the empty
 *  template and moves nothing.
 *  Slots hold exprs (exprWrap). One place op = one undo unit. */
function exprStructureKey(ctx: Ctx, exprPath: Path, station: TypingStation, kind: 'divide' | 'pow'): EditingState {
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
    // Nothing grabbed: a fresh cell at the seam, caret in the entry slot. When a
    // FENCE stands at the seam, the pow's base arrives PENDING instead of □ —
    // the `)` of `)` `^` `2` is the right half of the base's own paren, so the
    // seam paints where the operand belongs and the fence stays in the row until
    // it closes (engine/base-slot.ts adopts the span). The □ is for the slot
    // that nothing beside it promises to fill (an operator, an empty row).
    const leftGlyph = seam > 0 ? glyphOf(cells[seam - 1] ?? null) : null;
    const pending = kind === 'pow' && (leftGlyph === '(' || leftGlyph === ')');
    const struct = structJsonOf(kind, pending ? ({ type: 'expr', cells: [] } as NodeJson) : null, null);
    const newCells = [...cells.slice(0, seam), struct, ...cells.slice(seam)];
    return replaceExprCells(ctx, exprPath, newCells, {
      kind: 'slot', path: [...exprPath, seam], slot: slots.entry,
    });
  }
  const grabbed = cells.slice(unit.start, unit.end) as NodeJson[];
  // A unit label IS one operand unit, so it grabs whole like any other — no
  // value is ever inside it (`50 mm` + `^` reads 50·mm², never (50mm)²). The
  // grabbed unit becomes the left slot (an expr); the right slot is the fresh
  // □; the rest of the row stays right of the structure cell.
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
function exprAssignKey(ctx: Ctx, exprPath: Path, station: TypingStation): EditingState {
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
function exprT5Convert(ctx: Ctx, exprPath: Path, station: TypingStation): EditingState | null {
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
function exprCommaKey(ctx: Ctx, exprPath: Path, station: TypingStation): EditingState {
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
  station: TypingStation,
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
function insertSubscriptInExpr(ctx: Ctx, exprPath: Path, station: TypingStation): EditingState {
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
function exprDigitKey(ctx: Ctx, exprPath: Path, station: TypingStation, digits: string): EditingState {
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
function exprLetterKey(ctx: Ctx, exprPath: Path, station: TypingStation, letters: string): EditingState {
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
  // Plain adjacency, for EVERY right-hand cell kind: a letter at the boundary
  // in front of a structure is a fresh symbol CELL, never a reach through the
  // cell's own edge into its content. Growing `x²` into the variable `ax²` is
  // a different formula than the `a·x²` the user typed — and the same boundary
  // in front of a number, a fraction or a call already splices a cell, so a
  // reach-through would also be the one place the seam gate never sees.
  return spliceExprSym(ctx, exprPath, i, letters);
}

/** The dot key inside an expr (`0.` birth / decimal join). */
function exprDotKey(ctx: Ctx, exprPath: Path, station: TypingStation): EditingState {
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
function exprGlyphKey(ctx: Ctx, exprPath: Path, station: TypingStation, glyph: ExprGlyph): EditingState {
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

/** Space on the flat row: inside a text-like token it CUTS the token in two
 *  cells of the same kind at the caret, the caret on the new seam's right
 *  flank — so the separation appears on the keystroke itself. At a cell edge
 *  (the row's ends INCLUDED — `x|` + space is the one-token case of the same
 *  thing) it arms the boundary flag, the force-a-fresh-cell channel: the next
 *  key either joins, or starts the new cell the space opened. The paint is the
 *  overlay's job (a NEUTRAL gap — no dot, no red — until the key decides).
 *  Units and subs are atomic cells, never cut. */
function exprSpaceKey(ctx: Ctx, exprPath: Path, station: TypingStation): EditingState {
  const cells = rowArgs(nodeAt(ctx.env, exprPath) as NodeJson);
  // A row with no cell has nothing to separate from: the defined no-op.
  if (cells.length === 0) return ctx.state;
  if (station.kind === 'seam') return armed(ctx);
  if (station.kind !== 'tok' || station.ref.at !== 'cell') return ctx.state;
  const { node, ref, offset } = station;
  const text = stationText(station);
  if (offset <= 0 || offset >= text.length) return armed(ctx);
  if (node.type === 'unit' || node.type === 'sub') return armed(ctx);
  const split = tokenSplitAt(node, text, offset, exprTokenHalf);
  if (split === null) return armed(ctx);
  const newCells = [...cells.slice(0, ref.index), split.left, split.right, ...cells.slice(ref.index + 1)];
  return replaceExprCells(ctx, exprPath, newCells, {
    kind: 'token',
    path: [...exprPath, ref.index + 1],
    index: 0,
  });
}

/** One typed token inside an expr row (the flat surface). */
function exprTypeToken(ctx: Ctx, exprPath: Path, station: TypingStation, token: TypedToken): EditingState {
  switch (token.t) {
    case 'space':
      return exprSpaceKey(ctx, exprPath, station);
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

// ——— A BROKEN base is a pending operand ———

/** The power whose BROKEN base stands at the caret's boundary, as the power's
 *  own `{row path, index}` — the pending operand the caret types into. Every
 *  spelling of that boundary answers (the row gap, the left cell's exit, the
 *  power's own left flank): one place, one answer. Null when the cell right of
 *  the caret is not a broken-base power. */
function brokenBaseBefore(ctx: Ctx): { readonly path: Path; readonly index: number } | null {
  const rowAt = (path: Path, index: number): { readonly path: Path; readonly index: number } | null => {
    const row = nodeAt(ctx.env, path);
    if (row === null || row.type !== 'expr') return null;
    const cell = rowArgs(row)[index];
    if (cell === null || cell === undefined || !slotIsBroken(cell, 'base')) return null;
    return { path, index };
  };
  const bounds = ctx.bounds;
  if (bounds !== null) {
    const at = rowAt(bounds.path, bounds.index);
    if (at !== null) return at;
  }
  const caret = ctx.caret;
  if (caret.kind === 'row') return rowAt(caret.path, caret.index);
  if (caret.kind === 'node' && caret.side === 'left' && caret.path.length > 0) {
    const ref = refOfPath(caret.path);
    if (ref.at === 'cell') return rowAt(ref.path, ref.index);
  }
  return null;
}

/** An operand typed at a broken base's place FILLS the base — the pending
 *  operand takes the key and the caret lands in it. Null for every other key:
 *  an operator beside a broken base is the ROW's (`x+⟨seam⟩²` + `+` →
 *  `x++⟨seam⟩²`). */
function fillBrokenBase(
  ctx: Ctx,
  at: { readonly path: Path; readonly index: number },
  token: TypedToken,
): EditingState | null {
  const operand: NodeJson | null =
    token.t === 'leaf' ? token.node : token.t === 'dot' ? ({ type: 'num', value: 0, dot: true } as NodeJson) : null;
  if (operand === null) return null;
  const row = nodeAt(ctx.env, at.path);
  if (row === null || row.type !== 'expr') return null;
  const cells = rowArgs(row);
  const cell = cells[at.index];
  if (cell === null || cell === undefined || cell.type !== 'pow') return null;
  const filled = { ...cell, base: operand } as NodeJson;
  const nextCells: (NodeJson | null)[] = [...cells.slice(0, at.index), filled, ...cells.slice(at.index + 1)];
  return replaceExprCells(ctx, at.path, nextCells, tokenEndCaret([...at.path, at.index, 'base'], operand), { structural: true });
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
  const seat = stations(env).stationOf(state.caret);
  if (seat === null || seat.spot.kind !== 'tok') return false;
  const station = stationFromSpot(env, seat.spot);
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

/** Whether a typed token asks for a CELL of its own beside the cell it stands
 *  in. The text keys (a letter, a digit, the dot) edit the token they sit in
 *  and add nothing; a space arms a boundary. */
function addsCell(token: TypedToken): boolean {
  switch (token.t) {
    case 'operator':
    case 'groupOpen':
    case 'groupClose':
    case 'divide':
    case 'pow':
    case 'assign':
    case 'comma':
      return true;
    default:
      return false;
  }
}

/** Type one token into the session. Pure: returns the next state. Rejected
 *  keys are silent no-ops (the standing rejection pattern): the same state
 *  object comes back, nothing is logged. Throws EngineError only on an
 *  unresolvable caret (the editor treats the typed rejections as defined
 *  no-ops). `opts.coalesce`: when set by the controller (last action was
 *  typing), the emitted op extends the open undo unit instead of starting a
 *  new one — except at the structural emission sites (the function
 *  conversion), which always split the run (the `(`-press + conversion is one
 *  unit of its own).
 *
 *  The reading runs on the STATION the caret addresses, never on the caret's
 *  own shape: `stations(env)` says which place it is, and every spelling of
 *  that place (a row gap, the token edge it is spelled as, a node caret on the
 *  cell, a host's seeded state) types the same formula. So the four spot kinds
 *  are the whole dispatch:
 *  - a TOKEN: the key edits that token's text — except at a token whose edge
 *    IS a row boundary, where the key acts on the row (a legal seam's one
 *    station, a sealed structure's content start);
 *  - a SEAM: the key acts at the row gap (glue left, glue right, splice);
 *  - an AFTER flank: the key pairs against the structure as a whole;
 *  - a VOID: the key fills the empty cell/slot.
 */
export function typeToken(state: EditingState, token: TypedToken, opts: { readonly coalesce?: boolean } = {}): EditingState {
  const { ctx, spot } = typingCtx(state, opts);
  const seat = stations(ctx.env).stationOf(state.caret) as Place;
  // A `)` with a call open to the caret's left completes THAT call and fences
  // in the content standing between — ahead of every station reading, so the
  // fence never becomes a flat `)` glyph and never fills a □ argument.
  if (token.t === 'groupClose') {
    const fenced = closeFence(ctx);
    if (fenced !== null) return fenced;
  }
  const station0 = stationFromSpot(ctx.env, spot);
  // A SEALED slot (a power's bare base, a subscript's label strings) holds one
  // operand as a token: a text key belongs to the NAME — `5+x²` + `a` →
  // `5+ax²`, the base's own inner offsets included. A key the name cannot take
  // (a letter into a NUMBER base, a dot into a symbol) never leaves the
  // structure the caret stands in: inside a power's BASE it lands in the base
  // (see sealedBaseKey); in a subscript's label it acts at the cell's exit.
  // Only a spot that is NOT the row boundary does any of that — at a boundary
  // the row's own reading decides.
  const sealed = spot.kind === 'tok' && isSealedToken(ctx.env, spot) ? spot : null;
  if (sealed !== null && station0.kind === 'tok') {
    const atBoundary = seat.bounds !== undefined;
    // At the ROW boundary only a same-type LETTER joins the name (the ruled
    // reversal); every other key is the row's — a digit in front of a number
    // reads as a new factor (`7·5²`), never as the number growing.
    const edit = atBoundary
      ? !ctx.flagged && token.t === 'leaf' && token.node.type === 'sym' &&
        (station0.node.type === 'sym' || station0.label !== undefined)
      : !ctx.flagged && nameEdit(station0, token);
    if (edit) {
      if (token.t === 'dot') return nonExprDot(ctx, station0);
      if (token.t === 'leaf') {
        if (token.node.type === 'num') return nonExprLeaf(ctx, station0, token.node, String(token.node.value));
        if (token.node.type === 'sym') return nonExprLeaf(ctx, station0, token.node, token.node.name);
      }
    }
    if (!atBoundary) {
      const inBase = sealedBaseKey(ctx, sealed, token);
      if (inBase !== null) return inBase;
    }
    if (!atBoundary && token.t !== 'space' && (addsCell(token) || token.t === 'leaf' || token.t === 'dot')) {
      const exit = sealedCellExit(ctx.env, sealed);
      if (exit !== null) return typeToken({ ...state, caret: exit }, token, opts);
    }
  }
  // A STRUCTURE base has no name to edit: its own right flank — the full-height
  // station between the base and the exponent (R4) — is the base's END, so a key
  // there obeys the same sealed rules. An operand becomes the base and expels
  // the old content; anything else is the row's key and leaves the base BROKEN,
  // the caret on the seam's left side: `(x/y)|²` + `+` → `(x/y)+⟨seam⟩²`, then
  // `y` at the seam → `(x/y)+y²`. The flank is NOT a row cell of the base row
  // (one operand, or a fenced row: the contract's base rule).
  if (spot.kind === 'after' && spot.before !== true) {
    const baseEnd = sealedBaseAt(ctx.env, spot.path);
    if (baseEnd !== null) {
      // A power that IS the document (or a bare slot content) has no row in
      // front of it to expel a broken base into, and minting one is a structure
      // rule nobody has ruled. Every key here is a defined no-op — the
      // fall-through this replaces spliced a cell INSIDE the sealed base, which
      // holds one operand.
      if (refOfPath(baseEnd.powPath).at !== 'cell') return ctx.state;
      const inBase = sealedBaseReplace(ctx, baseEnd.powPath, token);
      if (inBase !== null) return inBase;
    }
  }
  // The row boundary this place IS: typing acts on the ROW there — a digit
  // joins the number on the left, a letter the symbol on either flank, an
  // operator splices a glyph cell between the two cells, a structure key grabs
  // the operand unit ending at the boundary.
  const bounds = ctx.bounds;
  // A BROKEN base is a PENDING OPERAND: the boundary in front of the power is
  // its one typing place, so an operand typed there FILLS the base instead of
  // splicing a new row cell (`5⟨seam⟩²` + `x` → `5·x|²`), never a cell beside it.
  const pending = brokenBaseBefore(ctx);
  if (pending !== null) {
    const filled = fillBrokenBase(ctx, pending, token);
    if (filled !== null) return filled;
  }
  if (bounds !== null) {
    const row = nodeAt(ctx.env, bounds.path);
    if (row !== null && row.type === 'expr') {
      return exprTypeToken(ctx, bounds.path, seamStation(row, bounds.path, bounds.index), token);
    }
  }
  // A flat row holds the caret: a token's interior offset, a flank on a cell of
  // it, a pending cell. The station is what the handlers read. A sealed base's
  // row is NOT one of these: a one-cell base row is the power's base, so its
  // token never reads as a row cell (the sealed block above said so).
  const exprPath = sealed !== null ? null : exprRowAt(ctx.env, seat.caret);
  if (exprPath !== null) return exprTypeToken(ctx, exprPath, station0, token);
  // An empty position holds flat content as ONE expr (root = expr | assign |
  // null, slots hold exprs) — the root, any structure slot, fn arg cells,
  // anything inside an expr subtree. Leaves, the dot, and glyph tokens wrap;
  // structure keys / assign / comma / space fall through to the non-expr
  // handlers below.
  if (spot.kind === 'void') {
    const wrapped = voidExprCell(token);
    if (wrapped !== null) {
      const hostPath = pathOfRef(spot.ref);
      const to: Caret = wrapped.cell.type === 'glyph'
        ? { kind: 'row', path: hostPath, index: 1 }
        : (unitCompletionCaret(ctx.env, spot.ref, wrapped.cell) ?? tokenEndCaret([...hostPath, 0], wrapped.cell));
      // A BROKEN slot still holds a row (the empty one), so it is REPLACED —
      // filling a pending operand, not inserting into an empty slot. It fills
      // with the BARE token, the spelling a sealed base keeps, so every
      // spelling of the fill (row gap, flank, slot) mints one shape.
      const owner = spot.ref.at === 'slot' ? nodeAt(ctx.env, spot.ref.path) : null;
      const broken = owner !== null && slotIsBroken(owner as NodeJson, (spot.ref as { slot: SlotName }).slot);
      if (broken) return place(ctx, wrapped.cell, replacePosOfRef(spot.ref), tokenEndCaret(hostPath, wrapped.cell));
      return place(ctx, wrapped.expr, posOf(spot.ref), to);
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
