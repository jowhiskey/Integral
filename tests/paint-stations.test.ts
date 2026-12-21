// @vitest-environment jsdom
// ONE PLACE, ONE PAINT — the last of the five caret readers.
//
// Movement, click, typing and deletion each read the station inventory. The
// overlay is the fifth: it reads a caret's SHAPE and turns it into pixels. This
// file pins the property that makes the fifth reader belong to the same model —
// **a place paints where that place is**, never where its spelling points.
//
// The bug family it exists for, seen live in the editor: a Backspace leaves the
// caret spelled `row['den']#1` where the inventory says the `1`'s own end. The
// two are ONE place. Painting the spelling put the blinking caret on the red
// gap's right face (x=59) while every key acted on its left face (x=44) — a
// caret drawn beside the place you are typing into. Five live/jsdom
// disagreements this arc, each a reader that derived geography from a spelling.
//
// The pins:
//   1. every station paints (a station with no anchor is an invisible caret);
//   2. every caret that resolves to a station paints at THAT station's anchor,
//      which is what makes the paint a function of the place.

import { describe, expect, it } from 'vitest';

import { ATOMIC_DOCS, CORPUS, spellingsOf, storable } from './corpus.js';
import { stubRects } from './editor-support.js';
import { fromJSON, type Envelope } from '../src/ast/index.js';
import { stations, type Caret } from '../src/engine/index.js';
import { caretAnchor } from '../src/editor/caret-overlay.js';
import { buildMathML, type RenderedMath } from '../src/editor/mathml-dom.js';

const show = (caret: Caret): string => JSON.stringify(caret);

/** The documents `fromJSON` accepts (the paint runs on rendered trees), plus the
 *  atomic ones — a document whose whole content owns no place of its own is ONE
 *  station, and an invisible caret is exactly what the pin forbids. A lone GLYPH
 *  document stays out: `fromJSON` refuses a glyph root, so there is no tree to
 *  render (the validity pin reads its geography instead). */
const DOCS = [...CORPUS.filter(([, doc]) => storable(doc)), ...ATOMIC_DOCS.filter(([, doc]) => storable(doc))];

/**
 * The rendered tree under a synthetic layout: every element gets its own
 * horizontal band and its own height, in document order. jsdom has no layout, so
 * a paint rule that reaches for the WRONG element — the row's separator where it
 * wanted the token, last cell where it wanted the seam — lands on different
 * pixels here, which is exactly what the pins need to see. (A realistic layout
 * would also work, but it would tie the pins to one font metric.)
 */
const laidOut = (doc: Envelope): RenderedMath => {
  const rendered = buildMathML(fromJSON(doc)!, document);
  const stub = stubRects();
  stub.set(rendered.math, { left: 0, top: 0, width: 40, height: 40 });
  let i = 0;
  for (const el of rendered.math.querySelectorAll('*')) {
    i += 1;
    stub.set(el, { left: 20 + 24 * i, top: (i % 3) * 2, width: 16, height: 12 + (i % 5) * 4 });
  }
  return rendered;
};

describe('one place, one paint', () => {
  it('paints every station — no place in the inventory is invisible', () => {
    let painted = 0;
    for (const [name, doc] of DOCS) {
      const rendered = laidOut(doc);
      for (const station of stations(doc).stations) {
        const anchor = caretAnchor(doc, station.caret, rendered);
        expect(anchor, `${name}: ${show(station.caret)} (${station.paint}) paints nowhere`).not.toBeNull();
        expect(anchor!.height, `${name}: ${show(station.caret)} paints zero height`).toBeGreaterThan(0);
        painted += 1;
      }
    }
    expect(painted).toBeGreaterThan(120); // the corpus really is being walked
  });

  it('paints a place at ITS anchor, however the caret spells it', () => {
    let aliases = 0;
    for (const [name, doc] of DOCS) {
      const rendered = laidOut(doc);
      const inv = stations(doc);
      for (const caret of spellingsOf(doc)) {
        const station = inv.stationOf(caret);
        if (station === null) continue; // a careless spelling addresses no place
        const own = caretAnchor(doc, station.caret, rendered);
        expect(own, `${name}: ${show(station.caret)} paints nowhere`).not.toBeNull();
        const spelled = caretAnchor(doc, caret, rendered);
        expect(
          spelled,
          `${name}: ${show(caret)} is ${show(station.caret)} but paints elsewhere (${JSON.stringify(spelled)} vs ${JSON.stringify(own)})`,
        ).toEqual(own);
        if (show(caret) !== show(station.caret)) aliases += 1;
      }
    }
    // The corpus has to keep reaching the alias shapes; a zero here would mean
    // every spelling happens to be canonical and the pin had stopped biting.
    expect(aliases).toBeGreaterThan(50);
  });

  it('answers a caret that addresses no place without throwing', () => {
    // A host bug, not an engine state: there is no station to normalise onto, so
    // the shape rules answer — and never by inventing a place. (The engine's own
    // contract for such a caret is `not-a-typing-point`; the overlay is total.)
    const doc: Envelope = { v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } };
    const rendered = laidOut(doc);
    expect(caretAnchor(doc, { kind: 'token', path: [0], index: 9 }, rendered)).toBeNull();
    expect(caretAnchor(doc, { kind: 'node', path: [9] }, rendered)).toBeNull();
  });
});
