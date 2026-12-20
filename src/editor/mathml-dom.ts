// MathML DOM builder for the editing view — browser-only (this subpath owns DOM).
//
// Architecture (decided): the editable view is structure-aware MathML. A plain-TS
// DOM builder mirrors the AST to MathML Core DOM; EVERY AST node gets exactly one
// element carrying a unique id (UID) — node identity for click mapping and later
// hover features. The emitted tags/text mirror the ratified toMathML() conventions
// exactly (upright mathvariant="normal" units, fence="true" mo pairs, <mi>□</mi>
// null-slot placeholders, ASCII /, Unicode −/×, slot wrappers), so the editing view
// cannot drift from the AST's string output — a parity test pins tags+text equality
// against the parsed toMathML(root) output.
//
// Full rebuild per state change (never surgical mutation — Blink does not reliably
// repaint after surgical MathML DOM changes): buildMathML produces a fresh <math>
// tree every call; the controller replaceChild's it.

import type { ExprGapPaint, MathNode } from '../ast/nodes.js';
import {
  AssignNode,
  ExprNode,
  GLYPH_DISPLAY,
  exprRenderedGaps,
  isOpenCall,
  FunctionNode,
  GlyphNode,
  isEmptyExprRow,
  NumberNode,
  PowerNode,
  RootNode,
  FractionNode,
  SubscriptNode,
  SymbolNode,
  UnitNode,
} from '../ast/nodes.js';

import type { Caret, Path, SlotName } from '../engine/caret.js';

export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

/** Visible empty-slot glyph (U+25A1) — same constant as the AST string renderer. */
export const EMPTY_SLOT_TEXT = '□';

/** A small trailing margin on the root's own element (msqrt/mroot) so the
 *  after-root station (painted at extent.right + AFTER_STRUCTURE_SHIFT_PX) has
 *  its own visible space instead of overlapping the following glyph (e.g. a
 *  group's close paren) — inside-root vs after-root becomes a horizontal
 *  difference, not just a height one. A MARGIN, not an <mspace> sibling:
 *  getBoundingClientRect excludes margins, so the root's extent — and every
 *  caret anchor derived from it — stays pixel-identical; and the parity pin
 *  (tags+text, attributes ignored) is untouched, so the AST toMathML string
 *  contract does not move. Editor styling only — no engine state change. */
export const ROOT_TRAILING_GAP = 'margin-right:0.35em';

/** The seam marker (styling-level): the classed mspace at an illegal
 * operand juxtaposition boundary of an expr row (rendered from the gate's
 * seam indices — fences never seam). The illegal split renders as an error
 * state: VISIBLY WIDE + RED by default (inline style — mirrors the string
 * renderer's SEAM_MARKER bytes; the parity pin catches drift). The carrier
 * carries its own height/depth (mspace defaults to height 0 — a plain
 * background paint needs a box). */
const SEAM_CLASS = 'integral-seam';
const SEAM_WIDTH = '0.5em';
const SEAM_HEIGHT = '0.75em';
const SEAM_DEPTH = '0.2em';
const SEAM_STYLE = 'background:#c62828';

/** The legal-gap carrier (styling-level): the classed mspace at the ONE legal
 *  adjacency that is not a product — the SI value-unit bond (mirrors the string
 *  renderer's GAP_MARKER bytes; the parity pin catches drift). It paints
 *  nothing — a quantity is not an error state — but it carries the height of a
 *  digit so the gap itself is what the pointer hits (a box-less carrier lets a
 *  click in the hairline fall through to the row's coarse fraction and land two
 *  stations away). Matching a digit's own box and taking no depth keeps the
 *  row's metrics unchanged. */
const GAP_CLASS = 'integral-gap';
const GAP_WIDTH = '0.1667em';
const GAP_HEIGHT = '0.65em';

/** The product dot (styling-level): the classed mo at every LEGAL implicit
 *  multiplication — juxtaposition abbreviates the multiplication sign, so the
 *  sign is painted (mirrors the string renderer's DOT_MARKER bytes; the parity
 *  pin catches drift). U+22C5 DOT OPERATOR is a binary operator in the MathML
 *  Core dictionary, so the layout supplies its spacing: no attributes needed,
 *  and the element is its own click box (the pointer that used to hit the
 *  invisible gap now hits the sign). Purely visual — the row stores no cell for
 *  it, so the caret may paint over it. */
const DOT_CLASS = 'integral-dot';
const DOT_TEXT = '\u22C5';

/** How the carrier at a boundary seats a click.
 *  - `pair`: a LEGAL juxtaposition's one seam station — the left cell's own
 *    exit when that cell is a token, the gap after it (the right cell's entry,
 *    or the row gap) when it is a structure, whose content end is a station of
 *    its own interior.
 *  - `open-edge`: an open call's own after-call station.
 *  - `flanks`: an illegal split's two edge stations, by click half. */
export type GapSeat = 'pair' | 'open-edge' | 'flanks';

/**
 * A bare-cell caret anchor (a null fn arg cell beyond the first renders NO
 * element): the flanking comma glyph (which edge) or the row owner element
 * whose rect supplies x (a visible height comes from the <math> element).
 */
export interface BareAnchor {
  readonly glyphEl: Element | null;
  readonly side: 'left' | 'right';
  readonly rowEl: Element;
}

/** Stable map key for a path / caret (JSON of the step list / tagged union). */
export const pathKey = (path: Path): string => JSON.stringify(path);
export const caretKey = (caret: Caret): string => JSON.stringify(caret);

/** Stable map key for a fence ref (`pathKey(path)/side`) — the reverse-lookup
 *  key of fenceByRef, matching the engine's FenceRef shape structurally. */
export const fenceRefKey = (ref: { readonly path: Path; readonly side: string }): string =>
  `${pathKey(ref.path)}/${ref.side}`;

/** buildMathML options (additive). */
export interface BuildMathOptions {
  /** The row gap an ARMED boundary opened (a space press at a cell edge): a
   *  plain `.integral-gap` separation painted at that seam — no dot (the pair
   *  is not licensed yet), no red seam (nothing is illegal yet) — until the
   *  next key decides. A paint only: the tree does not change on the space
   *  press, so the gap cannot come from the AST's own carriers. */
  readonly armedGap?: { readonly path: Path; readonly index: number };
  /** Optional styling-seam classifier: returns the CSS class(es) to stamp on the
   *  node's glyph element — sym <mi>, unit label <mi>, a sub's WHOLE <msub>
   *  element, a pow's WHOLE <msup> element (the class of a
   *  subscripted/superscripted name lands on the script element, not per label
   *  glyph — one continuous wash, no seam between base and script).
   *  Classes are attributes only, so the tags+text parity pin against
   *  toMathML() is untouched. Omitted = no classes (the pre-seam render). */
  readonly classify?: (node: MathNode, path: Path) => string | null;
}

/** One rendered formula: the fresh <math> element plus the UID maps. */
export interface RenderedMath {
  /** The fresh <math> root element (empty when the formula is empty). */
  readonly math: Element;
  /** path key → uid (the id attribute of the node's own element). */
  readonly uidByPath: ReadonlyMap<string, string>;
  /** uid → path. */
  readonly pathByUid: ReadonlyMap<string, Path>;
  /** path key → the node's own element (carries the uid). */
  readonly elementByPath: ReadonlyMap<string, Element>;
  /** path key → [first, last] of the node's loose fragment (its rendered extent;
   *  differs from the own element for multi-element fragments like UnitNode). */
  readonly extents: ReadonlyMap<string, { readonly first: Element; readonly last: Element }>;
  /** <mi>□</mi> placeholder element → the caret it represents (a slot caret for a
   *  null fixed slot, a row caret for a null args cell). */
  readonly placeholders: ReadonlyMap<Element, Caret>;
  /** caret key → placeholder element (for caret anchoring). */
  readonly placeholderByCaret: ReadonlyMap<string, Element>;
  /** row separator <mo> element (operator glyphs, fn commas) → the seam it sits on. */
  readonly separators: ReadonlyMap<Element, { readonly path: Path; readonly index: number }>;
  /** The gap-carrier mspace element of an expr row → the gap it carries
   *  (row path + the boundary index, i.e. between cells index-1 and
   *  index) and how a click on it seats (`seat`). */
  readonly seamGaps: ReadonlyMap<Element, { readonly path: Path; readonly index: number; readonly seat: GapSeat }>;
  /** Seam key (`pathKey(rowPath)/index`) → the gap-carrier element at that
   *  boundary (thin legal gap or wide red seam marker; includes pending-null
   *  gaps). */
  readonly gapBySeam: ReadonlyMap<string, Element>;
  /** Seam key (`pathKey(rowPath)/index`) → the separator element rendered AT
   *  that boundary — the left-adjacent element whose height a seam station's
   *  caret paints at. */
  readonly separatorBySeam: ReadonlyMap<string, Element>;
  /** caret key → the bare-cell anchor (op-row null cells — no placeholder element). */
  readonly bareAnchors: ReadonlyMap<string, BareAnchor>;
  /** path key → a sub node's two label <mi> elements (label token carets
   *  anchor within their own label element, not the msub extent). */
  readonly subLabels: ReadonlyMap<string, { readonly base: Element; readonly script: Element }>;
  /** THE FENCE ELEMENT MAP: every rendered fence glyph → its owning node +
   *  side. Covers the fn OPEN/CLOSE parens (rendered by the fn itself — no
   *  uid of their own, which is why the map exists) and the expr PAREN GLYPH
   *  CELLS, keyed by their cell path + side (the mo carries the cell's own
   *  uid, so the click path's same-path guard keeps it a node hit; the
   *  paint/hover read it through fenceByRef). A `close: false` fn renders NO
   *  close element — it appears in `fencesMissingClose` bound to its own
   *  container element. */
  readonly fenceGlyphs: ReadonlyMap<Element, { readonly path: Path; readonly side: 'open' | 'close' }>;
  /** Fence ref key (`fenceRefKey`) → the glyph element — the reverse of
   *  fenceGlyphs, for ref-driven paint (the caret/hover fence pair). */
  readonly fenceByRef: ReadonlyMap<string, Element>;
  /** path key → the fn element whose close fence is absent (close: false). */
  readonly fencesMissingClose: ReadonlyMap<string, Element>;
  /** The fn NAME <mi> element → the fn's path — the head's name area is its
   *  own click target (the name carries no uid of its own; closest('[id]')
   *  would otherwise resolve it to the fn's mrow). */
  readonly fnHeads: ReadonlyMap<Element, Path>;
  /** An assign node's `=` glyph <mo> element → the assign's path. The binding
   *  glyph is the shared gap between the lhs and rhs slots — its click target
   *  (left half → the lhs end, right half → the rhs start). */
  readonly assignGlyphs: ReadonlyMap<Element, Path>;
}

/** Module-level UID counter: ids stay unique across rebuilds and across trees
 *  built into the same document (full rebuild swaps the old tree out, but a
 *  document-wide unique id set keeps stale-element lookups impossible). */
let uidCounter = 0;

/**
 * Build the MathML DOM for `root` (null = empty formula → an empty <math> element).
 * Pure DOM construction: returns a fresh tree; nothing is attached to the document.
 */
export function buildMathML(root: MathNode | null, doc: Document, opts: BuildMathOptions = {}): RenderedMath {
  const classify = opts.classify ?? null;
  /** Stamp the classifier's classes on the node's glyph element(s). */
  const classed = (el: Element, node: MathNode, path: Path): void => {
    const cls = classify?.(node, path);
    if (cls !== null && cls !== undefined) el.setAttribute('class', cls);
  };
  const uidByPath = new Map<string, string>();
  const pathByUid = new Map<string, Path>();
  const elementByPath = new Map<string, Element>();
  const extents = new Map<string, { first: Element; last: Element }>();
  const placeholders = new Map<Element, Caret>();
  const placeholderByCaret = new Map<string, Element>();
  const separators = new Map<Element, { path: Path; index: number }>();
  const seamGaps = new Map<Element, { path: Path; index: number; seat: GapSeat }>();
  const gapBySeam = new Map<string, Element>();
  const separatorBySeam = new Map<string, Element>();
  const bareAnchors = new Map<string, BareAnchor>();
  const subLabels = new Map<string, { base: Element; script: Element }>();
  const fenceGlyphs = new Map<Element, { path: Path; side: 'open' | 'close' }>();
  const fenceByRef = new Map<string, Element>();
  const fencesMissingClose = new Map<string, Element>();
  const fnHeads = new Map<Element, Path>();
  const assignGlyphs = new Map<Element, Path>();

  const el = (tag: string): Element => doc.createElementNS(MATHML_NS, tag);
  const mo = (text: string, fence: boolean): Element => {
    const m = el('mo');
    if (fence) m.setAttribute('fence', 'true');
    m.textContent = text;
    return m;
  };
  /** Register a separator glyph (operator glyph, fn comma) as its seam. */
  const registerSeparator = (sep: Element, path: Path, index: number): void => {
    separators.set(sep, { path, index });
    separatorBySeam.set(`${pathKey(path)}/${index}`, sep);
  };

  /** Register a fence glyph in both directions (element map + ref-key reverse map). */
  const registerFence = (glyph: Element, path: Path, side: 'open' | 'close'): void => {
    fenceGlyphs.set(glyph, { path, side });
    fenceByRef.set(fenceRefKey({ path, side }), glyph);
  };

  /** True iff the ARMED boundary the caret opened stands at `index` of the row
   *  at `path` — the neutral separation a space press paints until the next key
   *  decides (a paint only; the tree has no carrier there yet). */
  const armedAt = (path: Path, index: number): boolean =>
    opts.armedGap !== undefined && opts.armedGap.index === index && pathKey(opts.armedGap.path) === pathKey(path);

  /** The bare seam-marker mspace: the wide red carrier, byte-parallel with the
   *  string renderer's SEAM_MARKER bytes (the parity pin catches drift). */
  const seamMspace = (): Element => {
    const seam = el('mspace');
    seam.setAttribute('class', SEAM_CLASS);
    seam.setAttribute('width', SEAM_WIDTH);
    seam.setAttribute('height', SEAM_HEIGHT);
    seam.setAttribute('depth', SEAM_DEPTH);
    seam.setAttribute('style', SEAM_STYLE);
    return seam;
  };

  /** The bare legal-gap mspace: the thin unpainted value-unit carrier,
   *  byte-parallel with the string renderer's GAP_MARKER bytes (the parity pin
   *  catches drift). */
  const legalMspace = (): Element => {
    const gap = el('mspace');
    gap.setAttribute('class', GAP_CLASS);
    gap.setAttribute('width', GAP_WIDTH);
    gap.setAttribute('height', GAP_HEIGHT);
    return gap;
  };

  /** The product dot: the classed mo at a licensed juxtaposition,
   *  byte-parallel with the string renderer's DOT_MARKER bytes. */
  const dotMo = (): Element => {
    const dot = el('mo');
    dot.setAttribute('class', DOT_CLASS);
    dot.textContent = DOT_TEXT;
    return dot;
  };

  /** The gap carrier at boundary `index` of the expr row at `path` — the
   *  product dot at a licensed juxtaposition, the thin value-unit space, the
   *  wide red seam marker at a rejected pair. Registered as the gap's own click
   *  target (seamGaps + gapBySeam); `seat` tells the click resolver which
   *  station(s) the carrier stands for. */
  const gapMarker = (path: Path, index: number, seat: GapSeat, paint: ExprGapPaint): Element => {
    const gap = paint === 'dot' ? dotMo() : paint === 'space' ? legalMspace() : seamMspace();
    seamGaps.set(gap, { path, index, seat });
    gapBySeam.set(`${pathKey(path)}/${index}`, gap);
    return gap;
  };

  /** The open-edge ownership marker of an OPEN call (T5), appended directly
   *  after its `(`. Where the call is a ROW CELL that pixel IS the row's
   *  after-call station, so the marker is that station's click target — the
   *  same slot the row's suppressed duplicate pair marker would have taken.
   *  It carries no gapBySeam entry: caret geometry keeps anchoring at the cell
   *  extents, and this marker is not the row's own gap. */
  const openEdgeMarker = (path: Path): Element => {
    const seam = seamMspace();
    const index = path[path.length - 1];
    if (typeof index === 'number') seamGaps.set(seam, { path: path.slice(0, -1), index: index + 1, seat: 'open-edge' });
    return seam;
  };

  /** The fn's close fence: appended when present; close:false binds the
   *  container element to the missing-close map instead. */
  const appendCloseFence = (mrow: Element, path: Path, close: boolean): void => {
    if (close) {
      const closeEl = mo(')', true);
      registerFence(closeEl, path, 'close');
      mrow.appendChild(closeEl);
    } else {
      fencesMissingClose.set(pathKey(path), mrow);
    }
  };

  const placeholder = (caret: Caret): Element => {
    const mi = el('mi');
    mi.textContent = EMPTY_SLOT_TEXT;
    placeholders.set(mi, caret);
    placeholderByCaret.set(caretKey(caret), mi);
    return mi;
  };
  /** Register a node: stamp its own element with a fresh uid, record the maps. */
  const own = (path: Path, frag: Element[], ownEl: Element): Element[] => {
    const uid = `in-${uidCounter++}`;
    ownEl.setAttribute('id', uid);
    const key = pathKey(path);
    uidByPath.set(key, uid);
    pathByUid.set(uid, path);
    elementByPath.set(key, ownEl);
    extents.set(key, { first: frag[0], last: frag[frag.length - 1] });
    return frag;
  };

  // ——— fragments ———
  // A node's loose fragment: the elements its mathmlContent() would produce,
  // without any contextual wrapper. Slots/rows/root add the wrappers.

  /** Loose child in a fn args row. The FIRST argument cell is placeholder
   *  territory (null → □ with a ROW caret); an empty argument beyond the
   *  first renders BARE at the fn case, never through this helper. */
  const rowChild = (path: Path, index: number, child: MathNode | null): Element[] =>
    child === null
      ? [placeholder({ kind: 'row', path, index })]
      : fragment(child, [...path, index]);

  /** slotMathml: a fixed-arity slot child as ONE element (multi-element fragments
   *  wrapped in a single mrow). null → placeholder with a SLOT caret. */
  const slotChild = (path: Path, slot: SlotName, child: MathNode | null): Element =>
    child === null
      ? placeholder({ kind: 'slot', path, slot })
      : isEmptyExprRow(child)
        ? brokenSlot({ kind: 'slot', path, slot })
        : wrapSlot(fragment(child, [...path, slot]));

  /** A BROKEN slot (an empty row where content had to leave): the seam marker
   *  takes the □'s place — the pending operand renders as the error it is, not
   *  as a slot waiting for a key — and it carries the □'s role as the slot's own
   *  click/caret target, so the place is unchanged and only the paint moved. */
  const brokenSlot = (caret: Caret): Element => {
    const seam = seamMspace();
    placeholders.set(seam, caret);
    placeholderByCaret.set(caretKey(caret), seam);
    return seam;
  };

  /** Anchor a bare null arg cell after the row is fully built: the comma
   *  before the cell wins (caret right after it), then the comma after it
   *  (caret at its left edge), then the row owner's left edge (the <math>
   *  rect supplies a visible height). */
  const anchorBareCells = (
    path: Path,
    rowEl: Element,
    bareCells: number[],
    sepEls: (Element | undefined)[],
  ): void => {
    for (const i of bareCells) {
      const left = sepEls[i];
      const right = i + 1 < sepEls.length ? sepEls[i + 1] : undefined;
      bareAnchors.set(caretKey({ kind: 'row', path, index: i }), {
        glyphEl: left ?? right ?? null,
        side: left !== undefined ? 'right' : 'left',
        rowEl,
      });
    }
  };

  /** The node's loose fragment; registers the node's uid/extent. */
  const fragment = (node: MathNode, path: Path): Element[] => {
    switch (node.type) {
      case 'num': {
        const mn = el('mn');
        mn.textContent = (node as NumberNode).text();
        return own(path, [mn], mn);
      }
      case 'sym': {
        const mi = el('mi');
        mi.textContent = (node as SymbolNode).name;
        classed(mi, node, path);
        return own(path, [mi], mi);
      }
      case 'fn': {
        const fn = node as FunctionNode;
        const mrow = el('mrow');
        const name = el('mi');
        name.textContent = fn.name;
        fnHeads.set(name, path);
        mrow.appendChild(name);
        const open = mo('(', true);
        registerFence(open, path, 'open');
        mrow.appendChild(open);
        // close = false: the call stands open and paints its own open-edge
        // ownership marker at that edge (T5), directly after the `(`.
        if (isOpenCall(fn)) mrow.appendChild(openEdgeMarker(path));
        // An empty argument BEYOND the first renders BARE — no placeholder
        // (the trailing comma carries the state, the caret anchors at it
        // like a bare op-row cell); the FIRST argument keeps its □.
        const sepEls: (Element | undefined)[] = [];
        const bareCells: number[] = [];
        fn.args.forEach((arg, i) => {
          // The armed gap is the row's, call argument rows included: the press
          // opens a cell at this boundary and the next key fills it.
          if (armedAt(path, i) && !(i === 0 && isOpenCall(fn))) {
            mrow.appendChild(gapMarker(path, i, 'pair', 'space'));
          }
          if (i > 0) {
            const comma = mo(',', false);
            registerSeparator(comma, path, i);
            sepEls[i] = comma;
            mrow.appendChild(comma);
            if (arg === null) bareCells.push(i);
          }
          if (arg !== null || i === 0) {
            for (const f of rowChild(path, i, arg)) mrow.appendChild(f);
          }
        });
        if (armedAt(path, fn.args.length)) mrow.appendChild(gapMarker(path, fn.args.length, 'pair', 'space'));
        anchorBareCells(path, mrow, bareCells, sepEls);
        // close = false: the closing fence is absent — the row stands
        // open (the missing-close state stays addressable through the map).
        appendCloseFence(mrow, path, fn.close);
        return own(path, [mrow], mrow);
      }
      case 'frac': {
        const frac = node as FractionNode;
        const mfrac = el('mfrac');
        mfrac.appendChild(slotChild(path, 'num', frac.num));
        mfrac.appendChild(slotChild(path, 'den', frac.den));
        return own(path, [mfrac], mfrac);
      }
      case 'pow': {
        const pow = node as PowerNode;
        const msup = el('msup');
        msup.appendChild(slotChild(path, 'base', pow.base));
        msup.appendChild(slotChild(path, 'exp', pow.exp));
        // Like the sub's msub: the pow's class (delegated from its base —
        // unit/variable/wash) goes on the WHOLE <msup> — one continuous
        // wash behind base+exponent, never a per-glyph pair. A UNIT base
        // delegates only where the exponent names a unit (`mm²`, `mm³`); any
        // other exponent classifies the pow as null and the base label paints
        // itself (`mm⁴`, `mm^x`).
        classed(msup, node, path);
        return own(path, [msup], msup);
      }
      case 'root': {
        const root = node as RootNode;
        // mroot keeps the mroot form with a placeholder index even when the
        // index slot is empty (the □ territory); without it a null index is
        // the complete v1 square root.
        if (root.index === null && !root.mroot) {
          const msqrt = el('msqrt');
          msqrt.setAttribute('style', ROOT_TRAILING_GAP);
          msqrt.appendChild(slotChild(path, 'radicand', root.radicand));
          return own(path, [msqrt], msqrt);
        }
        const mroot = el('mroot');
        mroot.setAttribute('style', ROOT_TRAILING_GAP);
        mroot.appendChild(slotChild(path, 'radicand', root.radicand));
        mroot.appendChild(slotChild(path, 'index', root.index));
        return own(path, [mroot], mroot);
      }
      case 'sub': {
        const sub = node as SubscriptNode;
        const msub = el('msub');
        // An EMPTY label carries the standing □ affordance — the base exactly
        // like the power's base slot, the script like the exponent
        // (OA-sub-placeholder; parity with the AST renderer).
        const base = el('mi');
        base.textContent = sub.base === '' ? EMPTY_SLOT_TEXT : sub.base;
        const script = el('mi');
        script.textContent = sub.sub === '' ? EMPTY_SLOT_TEXT : sub.sub;
        msub.appendChild(base);
        msub.appendChild(script);
        // The sub's class (variable/wash) goes on the msub itself — the whole
        // subscript is one variable glyph group: the text color inherits to
        // both labels and the wash paints one continuous box behind them.
        classed(msub, node, path);
        subLabels.set(pathKey(path), { base, script });
        return own(path, [msub], msub);
      }
      case 'unit': {
        const unit = node as UnitNode;
        // The label IS the node: one upright <mi>, no inner slot and no
        // placeholder (a unit carries no value; the number it belongs to is
        // the cell beside it). An empty unit string is the incomplete state —
        // an empty upright mi.
        const label = el('mi');
        label.setAttribute('mathvariant', 'normal');
        label.textContent = unit.unit;
        classed(label, node, path);
        return own(path, [label], label);
      }
      case 'assign': {
        // Inline `lhs = rhs` row; an empty slot renders the standing □
        // (slotChild's placeholder, parity with the string renderer). The `=`
        // glyph is the binding-glyph click target (no uid of its own —
        // registered in assignGlyphs instead).
        const assign = node as AssignNode;
        const mrow = el('mrow');
        mrow.appendChild(slotChild(path, 'lhs', assign.lhs));
        const eq = mo('=', false);
        assignGlyphs.set(eq, path);
        mrow.appendChild(eq);
        mrow.appendChild(slotChild(path, 'rhs', assign.rhs));
        return own(path, [mrow], mrow);
      }
      case 'expr': {
        // The expr node: the plain mrow of its cell fragments, each cell
        // addressed by its index step; a no-glyph adjacency renders its carrier
        // (the gate's own exprRenderedGaps) — the product dot at a licensed
        // juxtaposition, the unpainted value-unit space, the wide red seam
        // marker at a rejected pair, byte-parallel with the string renderer. A
        // boundary an open call owns is not marked here: that call paints the
        // marker itself.
        const expr = node as ExprNode;
        const gapByIndex = new Map(exprRenderedGaps(expr.cells).map((gap) => [gap.index, gap.paint]));
        const mrow = el('mrow');
        expr.cells.forEach((cell, i) => {
          const paint = gapByIndex.get(i);
          if (paint !== undefined) mrow.appendChild(gapMarker(path, i, paint === 'seam' ? 'flanks' : 'pair', paint));
          // An ARMED seam paints the neutral separation the space press opened:
          // the tree has no carrier there yet (the next key decides whether the
          // pair is licensed — dot — rejected — red — or joined away).
          else if (armedAt(path, i)) mrow.appendChild(gapMarker(path, i, 'pair', 'space'));
          for (const f of fragment(cell, [...path, i])) mrow.appendChild(f);
        });
        if (armedAt(path, expr.cells.length)) mrow.appendChild(gapMarker(path, expr.cells.length, 'pair', 'space'));
        return own(path, [mrow], mrow);
      }
      case 'glyph': {
        // A flat glyph cell of an expr: one mo (fence="true" for parens). A
        // PAREN glyph cell joins the fence element map keyed by its CELL path
        // + side — the click path's same-path guard keeps the mo's own uid
        // as a node hit; the caret/hover paint resolves the pair through
        // fenceByRef like any container fence.
        const glyph = (node as GlyphNode).glyph;
        const fence = glyph === '(' || glyph === ')';
        const m = mo(fence ? glyph : GLYPH_DISPLAY[glyph], fence);
        if (fence) registerFence(m, path, glyph === '(' ? 'open' : 'close');
        return own(path, [m], m);
      }
    }
  };

  /** slotMathml's single-element wrap for a fragment. */
  const wrapSlot = (frag: Element[]): Element => {
    if (frag.length === 1) return frag[0];
    const mrow = el('mrow');
    for (const f of frag) mrow.appendChild(f);
    return mrow;
  };

  const math = el('math');
  if (root !== null) math.appendChild(wrapSlot(fragment(root, [])));

  return { math, uidByPath, pathByUid, elementByPath, extents, placeholders, placeholderByCaret, separators, seamGaps, gapBySeam, separatorBySeam, bareAnchors, subLabels, fenceGlyphs, fenceByRef, fencesMissingClose, fnHeads, assignGlyphs };
}
