// Caret overlay — browser-only. The caret is NEVER inside the MathML: an
// absolutely-positioned blinking div over the editor container, anchored from
// getBoundingClientRect() of the UID-mapped elements. In-token positions paint
// at the per-CHARACTER boundary (a collapsed Range over the token's text node)
// when the platform measures ranges; with no range layout (jsdom) they fall
// back to linear interpolation over the token's extent rect.
//
// Anchor per caret kind (all coordinates in the same space as the rects, i.e.
// page/client coordinates; updateCaretOverlay re-bases them onto the container):
// - empty          → left edge of the <math> element (the empty formula's caret).
// - node           → left edge of the node's rendered extent (first..last
//                    fragment); a `side: 'right'` border station anchors at the
//                    extent's RIGHT edge (the whole-structure after-station,
//                    shifted by AFTER_STRUCTURE_SHIFT_PX); a `side: 'left'`
//                    flank whose left edge is an open fence glyph pads
//                    BEFORE_FENCE_SHIFT_PX left of the paren.
// - slot           → left edge of the <mi>□</mi> placeholder element (a valueless
//                    unit renders no placeholder — its value slot anchors at
//                    the label element instead).
// - row, index < n → left edge of cell index's extent; a placeholder cell at its
//                    □; a BARE op-row cell at the flanking separator glyph's edge
//                    (preceding glyph's right edge, then the following glyph's
//                    left edge; glyph-less rows anchor at the row owner with the
//                    <math> height — the caret is never invisible).
// - row, index = n → right edge of the last cell's extent (row owner's left edge
//                    when the row is empty).
// - token, index  → the character boundary inside the token's rect (left
//                    edge + index/len of the width): a sub label within its
//                    own label element, a unit label within the unit's own
//                    element — the upright label mi; numbers and symbols
//                    interpolate over their own extent (typed syms rest
//                    in-token). The UNIT SEAM (the label's offset 0 and the
//                    value's end, the seam's twin states) paints MID-WAY
//                    between value and label.

import type { Envelope, NodeJson } from '../ast/json.js';
import { exprSeamIndicesJson } from '../ast/validation.js';

import { isRowNode, nodeAt, rowArgs, tokenText, type Caret, type Path } from '../engine/caret.js';

import { fenceRefKey, caretKey, pathKey, type RenderedMath } from './mathml-dom.js';

/** A pixel anchor for the caret div: left edge, top, height. */
export interface CaretAnchor {
  readonly x: number;
  readonly y: number;
  readonly height: number;
}

/** The after-structure station's overlay anchor shifts a small distance to
 *  the right, so it stays visually distinguishable from the structure's
 *  inner content end sharing the same horizontal space. Overlay anchor
 *  rule only — no engine state change. */
export const AFTER_STRUCTURE_SHIFT_PX = 2;

/** The LEFT flank station of a fenced container whose left edge IS the
 *  open paren glyph (a group) pads a small distance to the LEFT of the
 *  glyph — the caret never paints view-blocked under the paren. Overlay
 *  anchor rule only — no engine state change. The mirror of the
 *  after-structure shift on the right side. */
export const BEFORE_FENCE_SHIFT_PX = 2;

// ——— The seam-station caret height rule ———
//
// The seam-station anchor rule, as a PURE selection from (state + tree):
// a seam station's caret paints at the HEIGHT of its LEFT-ADJACENT
// element — the separator glyph for a flank/pending station at a glyph
// zone ("normal text height behind the +"; explicitly unwanted: a caret
// as tall as the fraction while standing LEFT of it), the last cell for
// the end-of-row seam (`1+1/2|` → the fraction's full height). Fallback
// with no left neighbor (the row start, a bare root): the CURRENT
// element's height (the offset-0-of-current exception — a row
// starting with a fraction paints the caret at fraction height).

import { refOfPath } from '../engine/caret.js';

/** The element a seam station's caret takes its height from (the pure
 *  rule; the x coordinate stays the station's own geometry). */
export type SeamAnchorSpec =
  | { readonly kind: 'separator'; readonly rowPath: Path; readonly index: number }
  | { readonly kind: 'element'; readonly path: Path };

/** True iff the node's own left/right edge is a station state (`side`). */
const hasSide = (caret: Caret): caret is Extract<Caret, { kind: 'node' }> & { side: 'left' | 'right' } =>
  caret.kind === 'node' && caret.side !== undefined;

/** The seam-anchor selection (seam state + tree → anchor element path):
 *  the left-adjacent separator when the station's boundary carries one,
 *  else the current element (the no-left-neighbor fallback). Row seams
 *  anchor per the row collapse rules: the end seam rides the last cell's
 *  extent, the start seam and bare cells ride the current element. */
export function seamAnchorSpec(env: Envelope, caret: Caret): SeamAnchorSpec | null {
  if (caret.kind === 'empty') return null;
  if (hasSide(caret)) {
    if (caret.side === 'right') return { kind: 'element', path: caret.path };
    const ref = refOfPath(caret.path);
    if (ref.at === 'cell') return { kind: 'separator', rowPath: ref.path, index: ref.index };
    return { kind: 'element', path: caret.path }; // no left neighbor: the current element
  }
  if (caret.kind === 'row') {
    const row = nodeAt(env, caret.path);
    if (row === null || !isRowNode(row)) return null;
    const args = rowArgs(row);
    if (caret.index >= args.length) {
      return args.length > 0 && args[args.length - 1] !== null
        ? { kind: 'element', path: [...caret.path, args.length - 1] } // the end seam: the last cell's extent (left-adjacent)
        : { kind: 'element', path: caret.path };
    }
    if (args[caret.index] === null) {
      return { kind: 'separator', rowPath: caret.path, index: caret.index }; // the bare anchor: the left glyph first
    }
    // An INTERIOR row seam with a separator glyph on its left anchors at
    // that glyph (its height; the overlay puts x at its right edge) — never
    // the following cell's full extent (a caret as tall as the fraction
    // while standing LEFT of it at the flank's x is the excluded shape).
    if (caret.index > 0 && row.type === 'fn') {
      return { kind: 'separator', rowPath: caret.path, index: caret.index };
    }
    return { kind: 'element', path: [...caret.path, caret.index] }; // the row start: the current element (the offset-0-of-current exception)
  }
  return null;
}

/** Resolve the spec against the rendered maps (the anchor element only —
 *  the caller projects its rect onto the caret's own x). */
function seamAnchorElement(caret: Caret, spec: SeamAnchorSpec | null, rendered: RenderedMath): Element | null {
  if (spec === null) return null;
  if (spec.kind === 'separator') {
    return rendered.separatorBySeam.get(`${pathKey(spec.rowPath)}/${spec.index}`) ?? null;
  }
  void caret;
  return rendered.elementByPath.get(pathKey(spec.path)) ?? null;
}

/** The open fence glyph rendered for the container at `path` (a group/fn),
 *  null when the node renders no open fence. */
const openFenceAt = (rendered: RenderedMath, path: Path): Element | null =>
  rendered.fenceByRef.get(fenceRefKey({ path, side: 'open' })) ?? null;

interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly height: number;
}

const rectOf = (e: Element): RectLike => e.getBoundingClientRect();

/** The union of two rects: the horizontal/vertical envelope of both. */
export const unionRect = (a: RectLike, b: RectLike): RectLike => {
  const top = Math.min(a.top, b.top);
  const bottom = Math.max(a.bottom, b.bottom);
  return { left: Math.min(a.left, b.left), top, right: Math.max(a.right, b.right), bottom, height: bottom - top };
};

/** The extent rect of a node path: union of its first/last fragment element rects. */
const extentRect = (rendered: RenderedMath, path: Path): RectLike | null => {
  const ext = rendered.extents.get(pathKey(path));
  if (!ext) return null;
  return unionRect(rectOf(ext.first), rectOf(ext.last));
};

/** The unit-seam caret paints MID-WAY between the value's right edge and
 *  the label's left edge (equal spacing) — the preferred position, applied
 *  consistently to BOTH seam states (the label's offset 0 and the value's
 *  end, the seam's twin). Overlay anchor choice only — no engine state
 *  change. Null when either side has no rendered element (a valueless unit
 *  keeps the plain label anchor). */
function unitSeamMidX(rendered: RenderedMath, unitPath: Path): number | null {
  const valueRect = extentRect(rendered, [...unitPath, 'value']);
  const labelEl = rendered.elementByPath.get(pathKey(unitPath));
  if (valueRect === null || labelEl === undefined) return null;
  const labelRect = rectOf(labelEl);
  return (valueRect.right + labelRect.left) / 2;
}

/** A legal juxtaposition pair of expr cells: no illegal seam between the
 *  two — the gate's own pairwise check (exprSeamIndicesJson) run on the
 *  two-cell row. */
function pairLegal(l: NodeJson, r: NodeJson): boolean {
  return exprSeamIndicesJson([l, r]).length === 0;
}

/** The gap a caret stands at when it is a legal expr juxtaposition's
 *  seam or one of its edge twins — the right cell's offset 0, the left
 *  cell's in-token end, or the row gap between the two cells. Null
 *  otherwise (illegal splits keep both edge stations — no midway paint
 *  there; the wide red gap separates them).
 *
 *  A sub's labels are stations of their own on their own line — each label
 *  anchors in its own element, base on the base line and script one line
 *  down — so neither label end is a pair seam's edge twin
 *  (OA-sub-label-stations). */
function pairSeamGap(env: Envelope, caret: Caret): { readonly rowPath: Path; readonly i: number } | null {
  if (caret.kind === 'token') {
    const ref = refOfPath(caret.path);
    if (ref.at !== 'cell') return null;
    const row = nodeAt(env, ref.path);
    if (row === null || row.type !== 'expr') return null;
    const args = rowArgs(row);
    const node = nodeAt(env, caret.path);
    if (node === null || node.type === 'sub') return null;
    const text = tokenText(node);
    if (
      caret.index === 0 && ref.index > 0 && args[ref.index - 1] !== null &&
      pairLegal(args[ref.index - 1] as NodeJson, node)
    ) {
      return { rowPath: ref.path, i: ref.index };
    }
    if (
      caret.index === text.length && ref.index + 1 < args.length && args[ref.index + 1] !== null &&
      pairLegal(node, args[ref.index + 1] as NodeJson)
    ) {
      return { rowPath: ref.path, i: ref.index + 1 };
    }
    return null;
  }
  if (caret.kind === 'row') {
    const row = nodeAt(env, caret.path);
    if (row === null || row.type !== 'expr') return null;
    const args = rowArgs(row);
    // The midway paint belongs to the EDGE-TWIN family: the gap and both
    // cells' content ends are one spot, so all of them paint at the midpoint
    // and at the left cell's height. A flush structure's content end is a
    // station of its own INSIDE its box (a sub's script, a power's exponent
    // column), so the gap beside it is not that family — borrowing the midway
    // painted it one pixel from the content end at the box's full height (a
    // jitter, not a move). Left to the seam rules below, it anchors at the
    // separator glyph on its right, at the glyph's own height.
    const left = args[caret.index - 1];
    if (left !== null && left !== undefined && (left.type === 'sub' || left.type === 'pow')) return null;
    if (
      caret.index > 0 && caret.index < args.length &&
      args[caret.index - 1] !== null && args[caret.index] !== null &&
      pairLegal(args[caret.index - 1] as NodeJson, args[caret.index] as NodeJson)
    ) {
      return { rowPath: caret.path, i: caret.index };
    }
  }
  return null;
}

/** The caret anchor of a LEGAL pair seam — the row gap between two cells
 *  and both of its edge twins (the right cell's offset 0, the left cell's
 *  in-token end): midway between the two cells (the unit-seam rule
 *  generalized), at the left cell's height (the seam-height rule). Null when
 *  the caret is not on a legal pair seam or either cell has no rendered
 *  element. */
function pairSeamAnchor(
  env: Envelope,
  caret: Caret,
  rendered: RenderedMath,
): { x: number; y: number; height: number } | null {
  const gap = pairSeamGap(env, caret);
  if (gap === null) return null;
  const mid = pairSeamMidX(rendered, gap.rowPath, gap.i);
  return mid === null ? null : { x: mid.x, y: mid.top, height: mid.height };
}

/** The midway x between a pair gap's two cells (the unit-seam rule
 *  generalized: the legal seam paints midway between the left cell's right
 *  edge and the right cell's left edge). */
function pairSeamMidX(rendered: RenderedMath, rowPath: Path, i: number): { x: number; top: number; height: number } | null {
  const l = extentRect(rendered, [...rowPath, i - 1]);
  const r = extentRect(rendered, [...rowPath, i]);
  if (l === null || r === null) return null;
  return { x: (l.right + r.left) / 2, top: l.top, height: l.height };
}

/** The element + text length a token caret interpolates over (a sub's own
 *  label element, the unit's upright label mi, a num/sym's extent rect). */
function tokenRect(
  rendered: RenderedMath,
  caret: Extract<Caret, { kind: 'token' }>,
  node: NodeJson,
): { rect: RectLike; len: number } | null {
  if (node.type === 'sub') {
    if (caret.label !== 'base' && caret.label !== 'sub') return null;
    const labels = rendered.subLabels.get(pathKey(caret.path));
    if (labels === undefined) return null;
    const el = caret.label === 'base' ? labels.base : labels.script;
    return { rect: rectOf(el), len: (caret.label === 'base' ? node.base : node.sub).length };
  }
  if (node.type === 'unit') {
    if (caret.label !== undefined) return null;
    const el = rendered.elementByPath.get(pathKey(caret.path));
    if (el === undefined) return null;
    return { rect: rectOf(el), len: node.unit.length };
  }
  if (node.type === 'num' || node.type === 'sym') {
    if (caret.label !== undefined) return null;
    // Symbols interpolate over their own extent like numbers
    // (typed syms rest in-token).
    const rect = extentRect(rendered, caret.path);
    if (rect === null) return null;
    return { rect, len: tokenText(node).length };
  }
  return null;
}

/** The element whose text node carries a token caret's text (a sub's own label
 *  element, the unit's upright label mi, a num/sym's extent-first fragment). */
function tokenElement(
  rendered: RenderedMath,
  caret: Extract<Caret, { kind: 'token' }>,
  node: NodeJson,
): Element | null {
  if (node.type === 'sub') {
    if (caret.label !== 'base' && caret.label !== 'sub') return null;
    const labels = rendered.subLabels.get(pathKey(caret.path));
    if (labels === undefined) return null;
    return caret.label === 'base' ? labels.base : labels.script;
  }
  if (node.type === 'unit') {
    return rendered.elementByPath.get(pathKey(caret.path)) ?? null;
  }
  if (node.type === 'num' || node.type === 'sym') {
    return rendered.extents.get(pathKey(caret.path))?.first ?? null;
  }
  return null;
}

/** The first descendant text node of an element (MathML tokens carry their
 *  text in a direct child). */
function firstTextNode(el: Element): Text | null {
  for (const child of el.childNodes) {
    if (child.nodeType === 3) return child as Text;
    if (child.nodeType === 1) {
      const t = firstTextNode(child as Element);
      if (t !== null) return t;
    }
  }
  return null;
}

/** The x of an in-token caret is the CHARACTER boundary — a collapsed Range
 *  at the offset over the token's own text node — whenever the platform
 *  measures range rects (a real layout: height > 0). Null when no per-glyph
 *  measurement is available (jsdom: Range.getBoundingClientRect is absent;
 *  the caller then interpolates linearly over the extent). */
function glyphBoundaryX(
  rendered: RenderedMath,
  caret: Extract<Caret, { kind: 'token' }>,
  node: NodeJson,
  index: number,
): number | null {
  const el = tokenElement(rendered, caret, node);
  if (el === null) return null;
  const text = firstTextNode(el);
  if (text === null || index > text.length) return null;
  const doc = rendered.math.ownerDocument;
  if (typeof doc.createRange !== 'function') return null;
  const range = doc.createRange();
  if (typeof range.getBoundingClientRect !== 'function') return null;
  try {
    range.setStart(text, index);
    range.collapse(true);
    const r = range.getBoundingClientRect();
    if (r.height > 0) return r.left; // real layout; a 0-height rect = no layout → fallback
  } catch {
    return null;
  }
  return null;
}

/**
 * Pixel anchor for a caret in a rendered tree. Returns null when the caret does
 * not resolve against the rendered maps (should not happen for engine-valid
 * carets — the caller then hides the caret div).
 */
export function caretAnchor(env: Envelope, caret: Caret, rendered: RenderedMath): CaretAnchor | null {
  switch (caret.kind) {
    case 'empty': {
      const r = rectOf(rendered.math);
      if (r.height > 0) return { x: r.left, y: r.top, height: r.height };
      // The empty <math> carries no layout height (a 0-height rect) — paint a
      // full caret line from the computed font metrics instead (the em box
      // centered in the line box), anchored at the math element's left edge
      // where the first glyph lands.
      const view = rendered.math.ownerDocument.defaultView;
      const style = view !== null ? view.getComputedStyle(rendered.math) : null;
      const fsRaw = style !== null ? parseFloat(style.fontSize) : NaN;
      const font = Number.isFinite(fsRaw) && fsRaw > 0 ? fsRaw : 16;
      const lhRaw = style !== null ? parseFloat(style.lineHeight) : NaN;
      const line = Number.isFinite(lhRaw) && lhRaw > 0 ? lhRaw : font * 1.2; // 'normal' ≈ 1.2em
      return { x: r.left, y: r.top + Math.max(0, (line - font) / 2), height: font };
    }
    case 'node': {
      const r = extentRect(rendered, caret.path);
      if (r === null) return null;
      // The border stations: side 'right' is the whole-structure
      // after-station (the extent's right edge — the spot that
      // highlight-then-delete fires from), painted with the
      // after-structure small right shift.
      if (caret.side === 'right') return { x: r.right + AFTER_STRUCTURE_SHIFT_PX, y: r.top, height: r.height };
      // The LEFT flank paints at its LEFT-ADJACENT element's height
      // (the separator glyph in a glyph zone, e.g. normal text height
      // behind the `+`); without one (the row start, a bare root) the
      // current element's full height (the offset-0-of-current
      // exception).
      if (caret.side === 'left') {
        const anchorEl = seamAnchorElement(caret, seamAnchorSpec(env, caret), rendered);
        // When the container's left edge IS the open fence glyph (a
        // group), the flank caret pads LEFT of the paren instead of
        // painting under it. A fence past the left edge (a fn's head
        // leads) and fenceless containers keep the plain extent-left
        // anchor.
        let x = r.left;
        const fence = openFenceAt(rendered, caret.path);
        if (fence !== null) {
          const f = rectOf(fence);
          if (f.right > f.left && f.left <= r.left + 0.5) x = f.left - BEFORE_FENCE_SHIFT_PX;
        }
        if (anchorEl !== null) {
          const g = rectOf(anchorEl);
          return { x, y: g.top, height: g.height };
        }
        return { x, y: r.top, height: r.height };
      }
      return { x: r.left, y: r.top, height: r.height };
    }
    case 'slot': {
      const ph = rendered.placeholderByCaret.get(caretKey(caret));
      if (ph) {
        const r = rectOf(ph);
        return { x: r.left, y: r.top, height: r.height };
      }
      // A valueless unit renders no □ placeholder, so its value slot
      // caret anchors at the unit's own label element (left edge) — the
      // plain label anchor, never invisible.
      const owner = nodeAt(env, caret.path);
      if (owner !== null && owner.type === 'unit' && caret.slot === 'value') {
        const labelEl = rendered.elementByPath.get(pathKey(caret.path));
        if (labelEl !== undefined) {
          const r = rectOf(labelEl);
          return { x: r.left, y: r.top, height: r.height };
        }
      }
      return null;
    }
    case 'row': {
      const row = nodeAt(env, caret.path);
      if (row === null || !isRowNode(row)) return null;
      const args = rowArgs(row);
      if (caret.index < args.length) {
        if (args[caret.index] === null) {
          // Placeholder cells (fn args, power-op slots) anchor at the □;
          // BARE op-row cells have no element — anchor at the flanking
          // separator glyph's edge (the anchor fallback).
          const ph = rendered.placeholderByCaret.get(caretKey({ kind: 'row', path: caret.path, index: caret.index }));
          if (ph) {
            const r = rectOf(ph);
            return { x: r.left, y: r.top, height: r.height };
          }
          const bare = rendered.bareAnchors.get(caretKey({ kind: 'row', path: caret.path, index: caret.index }));
          if (bare) {
            if (bare.glyphEl !== null) {
              const r = rectOf(bare.glyphEl);
              return { x: bare.side === 'right' ? r.right : r.left, y: r.top, height: r.height };
            }
            // No flanking separator glyph (an implicit row, or the
            // row's border): anchor at the nearest FILLED cell's facing
            // edge — a bare gap cell paints at the previous cell's right
            // edge, not the row owner's left edge. Only an all-null
            // (glyph-less) row keeps that fallback; the <math> rect
            // supplies a visible height there.
            let k = caret.index - 1;
            while (k >= 0 && args[k] === null) k--;
            if (k >= 0) {
              const pr = extentRect(rendered, [...caret.path, k]);
              if (pr !== null) return { x: pr.right, y: pr.top, height: pr.height };
            }
            k = caret.index + 1;
            while (k < args.length && args[k] === null) k++;
            if (k < args.length) {
              const nr = extentRect(rendered, [...caret.path, k]);
              if (nr !== null) return { x: nr.left, y: nr.top, height: nr.height };
            }
            const rowR = rectOf(bare.rowEl);
            const mathR = rectOf(rendered.math);
            return { x: rowR.left, y: mathR.top, height: mathR.height };
          }
          return null;
        }
        const r = extentRect(rendered, [...caret.path, caret.index]);
        if (r === null) return null;
        const pairMid = pairSeamAnchor(env, caret, rendered);
        if (pairMid !== null) return pairMid;
        // An interior seam with a separator glyph on its left anchors at
        // the glyph — x at its RIGHT edge (the after-glyph spot, not
        // touching the right neighbor), y/height at the glyph's rect —
        // never the following cell's full extent.
        const spec = seamAnchorSpec(env, caret);
        if (spec !== null && spec.kind === 'separator') {
          const g = seamAnchorElement(caret, spec, rendered);
          if (g !== null) {
            const gr = rectOf(g);
            return { x: gr.right, y: gr.top, height: gr.height };
          }
        }
        return { x: r.left, y: r.top, height: r.height };
      }
      // the seam after the last cell — behind TRAILING nulls too (a
      // trailing pending cell renders nothing, so the end seam anchors
      // at the last FILLED cell's right edge)
      let last = args.length - 1;
      while (last >= 0 && args[last] === null) last--;
      if (last < 0) {
        const owner = rendered.elementByPath.get(pathKey(caret.path));
        if (!owner) return null;
        const r = rectOf(owner);
        return { x: r.left, y: r.top, height: r.height };
      }
      const r = extentRect(rendered, [...caret.path, last]);
      if (r === null) return null;
      // A trailing pending cell renders the gap marker — the end seam
      // paints at the marker's RIGHT edge (the gap's end), not the last
      // filled cell's own edge.
      const gapEl = rendered.gapBySeam.get(`${pathKey(caret.path)}/${last + 1}`);
      if (gapEl !== undefined) {
        const g = rectOf(gapEl);
        return { x: g.right, y: g.top, height: g.height };
      }
      return { x: r.right, y: r.top, height: r.height };
    }
    case 'token': {
      // in-token: the character boundary within the token's rect — measured
      // per glyph via a collapsed Range; the linear interpolation over the
      // extent is the no-layout fallback (stubbed-rect tests).
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      const tr = tokenRect(rendered, caret, node);
      if (tr === null) return null;
      const { rect, len } = tr;
      if (!Number.isInteger(caret.index) || caret.index < 0 || caret.index > len) return null;
      // The unit seam's two states — the label's offset 0 and the
      // value's end (a token caret on the unit's 'value' slot) — both
      // anchor at the midway x between value and label.
      {
        const lastStep = caret.path[caret.path.length - 1];
        const unitPath: Path | null =
          node.type === 'unit' && caret.index === 0 && len > 0
            ? caret.path
            : node.type !== 'unit' && caret.index === len && lastStep === 'value'
              ? caret.path.slice(0, -1)
              : null;
        if (unitPath !== null && nodeAt(env, unitPath)?.type === 'unit') {
          const mid = unitSeamMidX(rendered, unitPath);
          if (mid !== null) return { x: mid, y: rect.top, height: rect.height };
        }
      }
      const pairMid = pairSeamAnchor(env, caret, rendered);
      if (pairMid !== null) return pairMid;
      // Per-glyph x when the platform measures ranges; linear
      // interpolation over the extent otherwise.
      const gx = glyphBoundaryX(rendered, caret, node, caret.index);
      const x = gx ?? (len === 0 ? rect.left : rect.left + (caret.index / len) * (rect.right - rect.left));
      return { x, y: rect.top, height: rect.height };
    }
  }
}

/**
 * Position the overlay caret div for the current state. The div is absolutely
 * positioned inside the (position:relative) container; coordinates are re-based
 * from client space onto the container's rect. A null anchor hides the div.
 */
export function updateCaretOverlay(
  caretDiv: HTMLElement,
  container: HTMLElement,
  env: Envelope,
  caret: Caret,
  rendered: RenderedMath,
): void {
  const anchor = caretAnchor(env, caret, rendered);
  if (anchor === null) {
    caretDiv.style.display = 'none';
    return;
  }
  const cr = container.getBoundingClientRect();
  caretDiv.style.display = 'block';
  caretDiv.style.left = `${anchor.x - cr.left}px`;
  caretDiv.style.top = `${anchor.y - cr.top}px`;
  caretDiv.style.height = `${anchor.height}px`;
}
