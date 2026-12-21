// THE VALIDITY ORACLE IS THE INVENTORY — the last reader, and the last opinion.
//
// `caretResolvesIn` answers one question: may the caret stand here? Every
// reader trusts the answer — the reducer guards every op with it, typing and
// deletion refuse an unresolvable caret, the controller discards a host's
// stored caret when it fails, and `caretResolves` hands it to host
// applications.
//
// It used to answer by walking the caret's SHAPE: is this a token offset inside
// a text-like node? a row index inside a row container? a slot that is empty or
// broken? Every one of those is a guess about where places live, so it
// disagreed with the inventory in BOTH directions:
//
//   - spellings the walk ACCEPTED and the inventory names no place for — a plain
//     square root's phantom index slot, a caret inside an atomic unit label's
//     text. A host could store one, restore it, and then sit on a pixel where
//     nothing happens.
//   - the station the inventory MINTS whose own caret the walk REFUSED. A
//     document whose whole content owns no place (a lone glyph, a lone unit
//     label) is one station, and it was spelled as a row caret on a root that is
//     not a row — so the one place such a document has named nothing, and the
//     caret was not even painted (the overlay has no `row` anchor there).
//
// Both directions are one bug: two opinions about one question. The cure is one
// opinion — the oracle asks the inventory (`stations(env).stationOf`), and that
// one answer is compared with the old reader in pin 1.
//
// The pins:
//   1. every spelling a tree can spell: valid exactly when it names a place.
//      This is a FENCE, not a proof — the oracle IS that comparison, so it only
//      fails if `stations()` stops being deterministic. Pins 2 and 3 are what
//      bite: pin 2 catches a station the oracle refuses (an unreachable place),
//      pin 3 catches a document whose one place is spelled in a caret that names
//      nothing else, and pin 4 names the shapes that must stay refused;
//   2. every station: its own caret is valid, and seats on ITSELF — a station
//      that resolves onto a DIFFERENT station is two opinions about one spot;
//   3. the documents that own no place of their own: ONE station, spelled as the
//      document node, and nothing typed or deleted there (an unruled key);
//   4. the defined empty-formula caret, and the shapes that stay refused.

import { describe, expect, it } from 'vitest';

import { ASSIGN_SIDES, ATOMIC_DOCS, CORPUS, PENDING_END_DOCS, spellingsOf, storable } from './corpus.js';
import { env, expr, fn, glyph, num, root, sym, unit } from '../demo/builders.js';
import {
  EngineError,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  initSession,
  stations,
  typeToken,
  type Caret,
} from '../src/engine/index.js';

const show = (caret: Caret): string => JSON.stringify(caret);

/** Every document the geography pins read, in one list. */
const DOCS: readonly (readonly [string, ReturnType<typeof env>])[] = [
  ...CORPUS,
  ...ASSIGN_SIDES,
  ...ATOMIC_DOCS,
  ...PENDING_END_DOCS,
];

describe('the validity oracle answers with the inventory', () => {
  it('accepts a spelling exactly when the spelling names a place', () => {
    for (const [name, doc] of DOCS) {
      const inv = stations(doc);
      for (const caret of spellingsOf(doc)) {
        const seat = inv.stationOf(caret);
        expect(
          caretResolvesIn(doc, caret),
          `${name}: ${show(caret)} — the oracle says ${caretResolvesIn(doc, caret) ? 'valid' : 'invalid'}, ` +
            `the inventory ${seat === null ? 'names no place there' : `names ${seat.key}`}`,
        ).toBe(seat !== null);
      }
    }
  });

  it('accepts the caret of every station, and seats it on itself', () => {
    for (const [name, doc] of DOCS) {
      const inv = stations(doc);
      for (const station of inv.stations) {
        expect(caretResolvesIn(doc, station.caret), `${name}: ${show(station.caret)} is an invalid caret`).toBe(true);
        expect(inv.stationOf(station.caret)?.id, `${name}: ${show(station.caret)} does not seat on itself`).toBe(
          station.id,
        );
      }
    }
  });

  it('spells a document whose content owns no place as the document node, once', () => {
    for (const [name, doc] of ATOMIC_DOCS) {
      const inv = stations(doc);
      expect(inv.stations.length, `${name}: station count`).toBe(1);
      const only = inv.stations[0];
      expect(only.caret, `${name}: the one station's spelling`).toEqual({ kind: 'node', path: [] });
      expect(caretResolvesIn(doc, only.caret), `${name}: its one place does not resolve`).toBe(true);
      // The place types nothing: no key has a ruled meaning there, so typing is
      // refused with the TYPED code the controller swallows, and both deletions
      // are silent no-ops.
      expect(only.spot.kind, `${name}: the place types nothing`).toBe('none');
      // Only a document the contract ACCEPTS has a session to type into (a lone
      // glyph is a host-seeded shape `fromJSON` refuses); its geography is the
      // same, and the engine's answer at it is the same no-op.
      if (!storable(doc)) continue;
      const state = { ...initSession(doc), caret: only.caret };
      expect(() => typeToken(state, { t: 'leaf', node: sym('k') }), `${name}: typing`).toThrow(EngineError);
      for (const decide of [decideBackspace, decideDelete]) {
        const decision = decide(doc, only.caret);
        expect(decision.kind, `${name}: ${decide.name}`).toBe('noop');
        expect(decision.ops, `${name}: ${decide.name} ops`).toEqual([]);
      }
    }
  });

  it('keeps the empty formula a caret of its own, and the defined refusals refused', () => {
    const empty = env(null);
    expect(caretResolvesIn(empty, { kind: 'empty' })).toBe(true);
    expect(caretResolvesIn(empty, { kind: 'row', path: [], index: 0 })).toBe(false);
    expect(caretResolvesIn(env(sym('x')), { kind: 'empty' })).toBe(false);
    // A bare head owns no interior station (T5): its own empty args row is no
    // caret target, so a row caret there stays refused.
    expect(caretResolvesIn(env({ type: 'fn', name: 'sin', args: [], close: false }), { kind: 'row', path: [], index: 0 })).toBe(false);
    // A plain square root deleted its phantom index (R2): the slot is no place.
    expect(caretResolvesIn(env(root(sym('x'))), { kind: 'slot', path: [], slot: 'index' })).toBe(false);
    // An atomic label has no interior: inside a row the in-label offset rests on
    // the row edge it belongs to, at the root it is no place at all.
    expect(caretResolvesIn(env(expr(num(5), unit(null, 'mm'))), { kind: 'token', path: [1], index: 1 })).toBe(true);
    expect(caretResolvesIn(env(unit(null, 'mm')), { kind: 'token', path: [], index: 1 })).toBe(false);
    // A bare head beside a glyph is crossed, so the gap on its left is a place.
    const bare = { type: 'fn', name: 'sin', args: [], close: false } as const;
    expect(caretResolvesIn(env(expr(num(2), glyph('*'), bare)), { kind: 'row', path: [], index: 2 })).toBe(true);
  });
});
