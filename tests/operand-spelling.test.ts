// ONE slot, TWO legal spellings, ONE stored shape.
//
// A slot's atomic operand — a unit label, the one kind of slot content with no
// interior place of its own — is stored as the one-cell row the keys mint
// (`expr([unit])`, what a structure key's grab and `exprWrap` write). The bare
// spelling stays legal input and reads identically, but it used to be a
// DIFFERENT document: `x^mm` exposed 3 stations against `x^[mm]`'s 5, because an
// atomic cell owns nothing inside and the row's own two junctions were the only
// stations around it. So the station set was a property of who wrote the JSON.
//
// N11 makes it a property of the formula: every entry (a host's seed, the undo
// log, an undo restore) parses through `fromJSON`, and what comes out is the one
// shape. Non-atomic operands are stored as written — a token spells its own
// edges, so the two spellings already agree there (measured 7 vs 7, 10 vs 10,
// 6 vs 6) and wrapping the whole contract would rewrite every stored document
// for no behaviour.

import { describe, expect, it } from 'vitest';

import { env, expr, fn, frac, glyph, num, pow, root, sym, unit } from '../demo/builders.js';
import { toJSON, type Envelope } from '../src/ast/index.js';
import { envelopeOf, initSession } from '../src/engine/index.js';
import { stations } from '../src/engine/stations.js';

const loaded = (seed: Envelope): Envelope => envelopeOf(initSession(seed));
const keys = (seed: Envelope): string[] => stations(loaded(seed)).stations.map((s) => s.key);
const row = (u = 'mm'): Envelope => env(expr(unit(null, u)));

describe('a slot stores its atomic operand as the canonical one-cell row', () => {
  it('reads both spellings into the same document, in every slot', () => {
    const pairs: [string, Envelope, Envelope][] = [
      [
        'a power exponent',
        env(expr(pow(sym('x'), unit(null, 'mm')), glyph('+'), sym('y'))),
        env(expr(pow(sym('x'), expr(unit(null, 'mm'))), glyph('+'), sym('y'))),
      ],
      ['a power base', env(pow(unit(null, 'mm'), num(2))), env(pow(expr(unit(null, 'mm')), num(2)))],
      ['a numerator', env(frac(unit(null, 'mm'), num(2))), env(frac(expr(unit(null, 'mm')), num(2)))],
      ['a radicand', env(root(unit(null, 'mm'))), env(root(expr(unit(null, 'mm'))))],
      ['a call argument', env(expr(fn('sin', unit(null, 'mm')))), env(expr(fn('sin', expr(unit(null, 'mm')))))],
      [
        'an assign side',
        env({ type: 'assign', lhs: sym('x'), rhs: unit(null, 'mm') }),
        env({ type: 'assign', lhs: sym('x'), rhs: expr(unit(null, 'mm')) }),
      ],
    ];
    for (const [name, bare, rowed] of pairs) {
      expect(loaded(bare), name).toEqual(loaded(rowed));
      expect(keys(bare), name).toEqual(keys(rowed));
    }
    // The stored shape is the row, in the bare seed too.
    expect(toJSON(initSession(env(pow(sym('x'), unit(null, 'mm')))).root!)).toEqual({
      v: 2,
      root: { type: 'pow', base: { type: 'sym', name: 'x' }, exp: row('mm').root },
    });
  });

  it('leaves a non-atomic operand exactly as written', () => {
    const state = initSession(env(expr(pow(sym('x'), num(2)), glyph('+'), sym('y'))));
    expect(toJSON(state.root!)).toEqual(env(expr(pow(sym('x'), num(2)), glyph('+'), sym('y'))));
  });

  it('the round trip is stable: a loaded document saves the shape it was loaded as', () => {
    const once = loaded(env(pow(unit(null, 'mm'), num(2))));
    expect(loaded(once)).toEqual(once);
  });
});
