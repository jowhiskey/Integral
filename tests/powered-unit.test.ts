// A STANDARD POWERED UNIT — `mm²`, `m³`, `in²` — is ONE atomic quantity.
//
// Owner ruling 2026-12-20: a length unit raised to a literal 2 or 3 is an area or
// a volume, not a power with an editable exponent. The exponent owns no place,
// the whole structure is deleted as one thing, and the unit itself is entered
// through the band — never by standing in the exponent.
//
// The classification is DIMENSIONAL, not a whitelist: the SI binds a prefix to
// the unit before the exponent (`mm²` is (mm)², not 10⁻³ m²), so every length
// unit has a standard square and cube — `in` and `ft` exactly as `mm` and `m`.
// A unit that is ALREADY an area or a volume (`l`, `L`, `sqft`, `acre`) and a
// non-length quantity (`kg`, `N`) can never be sealed, and a non-standard
// exponent (`mm^4`) stays an ordinary power with an editable exponent.
//
// The two spellings are pinned together: the band mints `exp: num` (bare) and
// the `^` key mints `exp: expr([num])` (a one-cell row), and no reader may care
// which one it reads.

import { describe, expect, it } from 'vitest';

import { env, expr, num, pow, sym, unit } from '../demo/builders.js';
import { fromJSON, toMathML, type NodeJson } from '../src/ast/index.js';
import { isLengthUnit } from '../src/ast/vocabulary.js';
import { decideBackspace, resolveMove, stations, type Caret } from '../src/engine/index.js';

const bare = (): ReturnType<typeof env> => env(pow(unit(null, 'mm'), num(2)));
const rowed = (): ReturnType<typeof env> => env(pow(unit(null, 'mm'), expr(num(2))));
const count = (e: ReturnType<typeof env>): number => stations(e).stations.length;

describe('a standard powered unit is atomic', () => {
  it('owns exactly two places — its flanks — in both spellings', () => {
    expect(stations(bare()).stations.map((s) => s.paint)).toEqual(['flank', 'flank']);
    expect(stations(rowed()).stations.map((s) => s.paint)).toEqual(['flank', 'flank']);
    // One place, one spelling: the bare and the one-cell-row exponent produce the
    // same carets, so a host's JSON and a key-built tree read alike.
    expect(stations(rowed()).stations.map((s) => s.caret)).toEqual(
      stations(bare()).stations.map((s) => s.caret),
    );
  });

  it('seals 2 and 3 only, for length units only', () => {
    expect(count(bare())).toBe(2);
    expect(count(env(pow(unit(null, 'mm'), num(3))))).toBe(2);
    // Non-standard powers keep an editable exponent: four places.
    expect(count(env(pow(unit(null, 'mm'), num(4))))).toBe(4);
    expect(count(env(pow(unit(null, 'kg'), num(2))))).toBe(4);
    expect(count(env(pow(unit(null, 'l'), num(2))))).toBe(4); // a litre is a volume
    // A symbol is not a unit yet: an ordinary power with an editable exponent.
    const symPow = env(pow(sym('mm'), num(2)));
    expect(stations(symPow).stations.map((s) => s.key)).toContain('t:exp#0');
    expect(stations(symPow).stations.map((s) => s.key)).toContain('t:exp#1');
  });

  it('classifies by dimension, not by a whitelist', () => {
    for (const symbol of ['mm', 'cm', 'dm', 'm', 'km', 'um', 'nm', 'in', 'ft', 'yd', 'mi']) {
      expect(isLengthUnit(symbol), symbol).toBe(true);
    }
    for (const symbol of ['kg', 's', 'N', 'l', 'L', 'sqft', 'acre', 'Nmm', 'nope']) {
      expect(isLengthUnit(symbol), symbol).toBe(false);
    }
  });

  it('walks across the unit in one step and leaves on both sides', () => {
    const left: Caret = { kind: 'node', path: [], side: 'left' };
    const right: Caret = { kind: 'node', path: [], side: 'right' };
    expect(resolveMove(bare(), left, 'right')).toEqual(right);
    expect(resolveMove(bare(), right, 'left')).toEqual(left);
  });

  it('deletes as ONE structure on the FIRST press — no arming step', () => {
    // Owner ruling 2026-12-20 (late): an atomic quantity has no interior to
    // step into, so a highlight would ask the user to confirm what the formula
    // already reads as one glyph. Both spellings, one press, one op.
    for (const doc of [bare(), rowed()]) {
      const right: Caret = { kind: 'node', path: [], side: 'right' };
      const dead = decideBackspace(doc, right);
      expect(dead.kind).toBe('delete-structure');
      expect(dead.ops).toHaveLength(1);
      // An armed highlight from an earlier press confirms it exactly as before.
      expect(decideBackspace(doc, right, { highlighted: [] }).kind).toBe('delete-structure');
      // The left flank has nothing to delete: a defined no-op, never a dead key.
      expect(decideBackspace(doc, { kind: 'node', path: [], side: 'left' }).kind).toBe('noop');
    }
  });
});

describe('a unit never takes the product dot', () => {
  // Owner ruling 2026-12-20 (late): a unit is not a factor. The value-unit bond
  // covers a POWERED unit whatever its exponent — `5 mm²` is one quantity, not
  // 5 times an area — so a unit expression paints the space, never the dot.
  const paint = (root: NodeJson): string => toMathML(fromJSON({ v: 2, root }) as never);

  it('the bond covers a powered unit, sealed or not', () => {
    for (const exp of [num(2), num(4), sym('x')]) {
      const mml = paint(expr(num(5), pow(unit(null, 'mm'), exp)));
      expect(mml).toContain('integral-gap');
      expect(mml).not.toContain('integral-dot');
    }
  });

  it('an ordinary power is still a product', () => {
    const mml = paint(expr(num(5), pow(sym('x'), num(2))));
    expect(mml).toContain('integral-dot');
    expect(mml).not.toContain('integral-gap');
  });
});
