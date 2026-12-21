// Click → caret against the same station inventory the arrow walk uses: a
// glyph cell owns no station, so a click on it resolves to the gap on its
// clicked half. The flagged case: a click in the void RIGHT of a formula that
// ends in an operator snapped to the trailing glyph cell and landed on the gap
// in FRONT of it (between the last operand and the operator) — the one position
// the arrow keys deliberately skipped. The formula's own end seam is the
// station there.
import { describe, expect, it } from 'vitest';

import { env, expr, fn, frac, glyph, num, pow, sub, sym, unit } from '../demo/builders.js';
import { nodeAt } from '../src/engine/caret.js';
import { initSession, typeToken } from '../src/engine/index.js';
import { stations } from '../src/engine/stations.js';
import { caretFromHit } from '../src/editor/index.js';
import type { ClickHit } from '../src/editor/index.js';

/** The place a caret rests on — two spellings of one spot share this key. */
const place = (e: Parameters<typeof stations>[0], caret: Parameters<typeof caretFromHit>[1]): string | null => {
  const inv = stations(e);
  return inv.keyOf(caret as never);
};

const click = (path: (string | number)[], fraction: number): ClickHit => ({
  kind: 'node',
  path: path as never,
  fraction,
});

describe('click on a glyph cell resolves to a neighbouring gap', () => {
  it('lands on the formula end when the formula ends in an operator', () => {
    const e = env(expr(num(5), glyph('*'), sub('x', '2'), glyph('+')));
    // the void right of the formula, snapped to the trailing `+` cell
    expect(caretFromHit(e, click([3], 1.4))).toEqual({ kind: 'row', path: [], index: 4 });
    // the glyph's left half keeps the gap in front of it
    expect(caretFromHit(e, click([3], 0.2))).toEqual({ kind: 'row', path: [], index: 3 });
  });

  it('lands on the formula end past a trailing power', () => {
    const e = env(expr(num(5), glyph('*'), pow(expr(sym('x')), expr(num(2)))));
    expect(caretFromHit(e, click([2], 1.4))).toEqual({ kind: 'row', path: [], index: 3 });
  });
});

describe('a gap carrier seats the gap it paints', () => {
  const gapHit = (index: number, seat: 'pair' | 'open-edge' | 'flanks', fraction: number): ClickHit => ({
    kind: 'seamGap',
    path: [],
    index,
    seat,
    fraction,
  });

  it('a LEGAL pair with a TOKEN on the left seats that token\'s own exit, on either half', () => {
    const e = env(expr(num(5), sym('a')));
    const station = { kind: 'token', path: [0], index: 1 };
    expect(caretFromHit(e, gapHit(1, 'pair', 0.1))).toEqual(station);
    expect(caretFromHit(e, gapHit(1, 'pair', 0.9))).toEqual(station);
  });

  it('a LEGAL pair with a STRUCTURE on the left seats the gap after it — the right cell\'s entry', () => {
    // The structure's content end is a station of its own interior (end of the
    // argument / the exponent / the denominator); the SEAM is the gap after the
    // whole cell, and that is what a carrier click must seat.
    for (const e of [
      env(expr(fn('sin', expr(sym('x'))), sym('y'))),
      env(expr(pow(sym('x'), num(2)), sym('y'))),
      env(expr(frac(num(1), num(2)), sym('y'))),
    ]) {
      expect(caretFromHit(e, gapHit(1, 'pair', 0.1))).toEqual({ kind: 'token', path: [1], index: 0 });
      expect(caretFromHit(e, gapHit(1, 'pair', 0.9))).toEqual({ kind: 'token', path: [1], index: 0 });
    }
  });

  it('a LEGAL pair ending in a non-token seats the boundary — spelled by the fraction', () => {
    // The row gap and the fraction's own left flank are ONE place; the click
    // answers in the inventory's spelling, which is the flank (the structure
    // owns the boundary its box edge faces).
    const e = env(expr(pow(sym('x'), num(2)), frac(num(1), num(2))));
    const hit = caretFromHit(e, gapHit(1, 'pair', 0.5));
    expect(hit).toEqual({ kind: 'node', path: [1], side: 'left' });
    expect(place(e, { kind: 'row', path: [], index: 1 })).toBe(place(e, hit));
  });

  it('an ILLEGAL seam seats the nearer flank by half', () => {
    const e = env(expr(sym('a'), num(5)));
    expect(caretFromHit(e, gapHit(1, 'flanks', 0.1))).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(caretFromHit(e, gapHit(1, 'flanks', 0.9))).toEqual({ kind: 'token', path: [1], index: 0 });
  });

  it('an open call\'s own open-edge carrier seats the after-call station, not a half', () => {
    // The gap after the bare head is the number's own start (the number owns
    // its left edge), so that is the one station there — on either half.
    const e = env(expr({ type: 'fn', name: 'sin', args: [], close: false }, num(1), glyph('+'), num(2)));
    const hit = caretFromHit(e, gapHit(1, 'open-edge', 0.9));
    expect(hit).toEqual({ kind: 'token', path: [1], index: 0 });
    expect(place(e, { kind: 'row', path: [], index: 1 })).toBe(place(e, hit));
    expect(caretFromHit(e, gapHit(1, 'open-edge', 0.1))).toEqual(hit);
  });
});

describe('every click answer is a station, in the inventory’s own spelling', () => {
  // The click's contract with the walk: whatever a hit means — a token, a
  // structure, a glyph, a gap, the background — the answer is a place the arrow
  // keys can rest on, written the one way the inventory writes it. A second
  // spelling of a spot is not a second position.
  const corpus = [
    expr(num(5), sym('a')),
    expr(sym('a'), sym('b')),
    expr(num(5), glyph('+'), pow(sym('x'), num(2))),
    expr(fn('sin', expr(sym('x'))), sym('y')),
    expr(pow(sym('x'), num(2)), frac(num(1), num(2))),
    expr(num(50), unit(null, 'mm')),
    expr({ type: 'fn', name: 'sin', args: [], close: false } as never, num(1), glyph('+'), num(2)),
    frac(num(1), frac(num(2), num(3))),
    pow(expr(glyph('('), sym('x'), glyph(')')), num(2)),
    expr(sub('x', 'max'), pow(sym('y'), num(3))),
    { type: 'assign', lhs: expr(sym('a')), rhs: expr(num(2)) } as never,
  ];

  /** Every node path in a tree (the click's own node-hit addresses). */
  const nodePaths = (node: unknown, path: (string | number)[] = [], out: (string | number)[][] = []): (string | number)[][] => {
    if (node === null || typeof node !== 'object') return out;
    const rec = node as Record<string, unknown>;
    out.push(path);
    for (const key of ['base', 'exp', 'num', 'den', 'lhs', 'rhs', 'radicand', 'index']) {
      if (key in rec && rec[key] !== null) nodePaths(rec[key], [...path, key], out);
    }
    for (const key of ['cells', 'args']) {
      const arr = rec[key];
      if (Array.isArray(arr)) arr.forEach((cell, i) => nodePaths(cell, [...path, i], out));
    }
    return out;
  };

  for (const root of corpus) {
    it(`holds for ${JSON.stringify(root).slice(0, 60)}…`, () => {
      const e = env(root as never);
      const inv = stations(e);
      const hits: ClickHit[] = [];
      for (const path of nodePaths(root)) {
        for (const fraction of [0, 0.1, 0.3, 0.7, 0.9, 1.4]) hits.push({ kind: 'node', path: path as never, fraction });
        const node = nodeAt(e, path as never);
        if (node !== null && (node.type === 'expr' || node.type === 'fn')) {
          for (let i = 0; i <= (node.type === 'expr' ? (node.cells ?? []).length : (node.args ?? []).length); i += 1) {
            for (const seat of ['pair', 'flanks', 'open-edge'] as const) {
              hits.push({ kind: 'seamGap', path: path as never, index: i, seat, fraction: 0.25 });
              hits.push({ kind: 'seamGap', path: path as never, index: i, seat, fraction: 0.75 });
            }
          }
        }
      }
      hits.push({ kind: 'none', fraction: 0.2 }, { kind: 'none', fraction: 0.8 });
      for (const hit of hits) {
        const caret = caretFromHit(e, hit);
        const station = inv.stationOf(caret);
        expect(station, `no station for ${JSON.stringify(hit)}`).not.toBeNull();
        expect(station?.caret, `not canonical for ${JSON.stringify(hit)}`).toEqual(caret);
      }
    });
  }
});

describe('what a click seats is what typing acts on', () => {
  // The two halves of the same contract: the click hands back a station, and the
  // key policy reads that station's place. So a click at a flush structure's
  // base edge types like the base's own start (a letter grows the name), while a
  // click on the gap AFTER the structure types on the row.
  const typed = (root: unknown, caret: Parameters<typeof caretFromHit>[1], letter: string): string => {
    const state = { ...initSession({ v: 2, root } as never), caret: caretFromHit(env(root as never), caret) };
    return JSON.stringify(typeToken(state, { t: 'leaf', node: { type: 'sym', name: letter } as never }).root?.toJSON());
  };

  it('the base edge grows the name, the gap behind the structure adds a cell', () => {
    const root = expr(num(5), glyph('+'), pow(sym('x'), num(2)));
    expect(typed(root, { kind: 'node', path: [2], fraction: 0.01 }, 'a')).toBe(
      JSON.stringify(expr(num(5), glyph('+'), pow(sym('ax'), num(2)))),
    );
    expect(typed(root, { kind: 'node', path: [2], fraction: 0.99 }, 'a')).toBe(
      JSON.stringify(expr(num(5), glyph('+'), pow(sym('x'), num(2)), sym('a'))),
    );
  });
});

describe('a standard powered unit is ONE atomic block', () => {
  // N10: the exponent of `mm²` is part of the unit's identity and owns no place.
  // A click anywhere on the block therefore resolves to one of its TWO places —
  // its left flank or the boundary behind it — split by halves across the box,
  // which is the rule the fraction bar and the fence glyphs already use. The
  // flagged bug: a click on the right half (the exponent, or the block's right
  // zone) fell through to the document's LAST place, and a right-zone click
  // stepped one station too far and crossed the `+` into the next cell.
  const doc = env(expr(pow(unit(null, 'mm'), num(2)), glyph('+'), sym('y')));
  const left = { kind: 'node', path: [0], side: 'left' };
  const behind = { kind: 'row', path: [], index: 1 };

  it('splits the block’s own box by halves', () => {
    expect(caretFromHit(doc, click([0], 0.2))).toEqual(left);
    expect(caretFromHit(doc, click([0], 0.8))).toEqual(behind);
  });

  it('resolves a click on the label or the sealed exponent to the same two places', () => {
    for (const path of [[0, 'base'], [0, 'exp']] as const) {
      expect(caretFromHit(doc, click([...path], 0.2))).toEqual(left);
      expect(caretFromHit(doc, click([...path], 0.8))).toEqual(behind);
    }
  });

  it('leaves an ordinary power’s zones exactly as they were', () => {
    const plain = env(expr(pow(sym('x'), num(2)), glyph('+'), sym('y')));
    expect(caretFromHit(plain, click([0], 0.2))).toEqual({ kind: 'token', path: [0, 'base'], index: 0 });
    expect(caretFromHit(plain, click([0], 0.8))).toEqual({ kind: 'row', path: [], index: 1 });
    // and a click past a TRAILING power still means "past the formula"
    const trailing = env(expr(num(5), glyph('*'), pow(expr(sym('x')), expr(num(2)))));
    expect(caretFromHit(trailing, click([2], 1.4))).toEqual({ kind: 'row', path: [], index: 3 });
  });
});
