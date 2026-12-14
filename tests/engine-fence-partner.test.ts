// The paren-highlight matcher (paren redesign 2026-12-14, chunk 1): the pure
// fencePartnerOf / fenceAtCaret functions over the JSON envelope. Pairing of
// container fences (group/fn open+close glyphs) and movable fence tokens
// (fence.open), dangling = null, and the caret-touch rule — right-of-caret
// wins when parens touch both sides (`)|)` paints the second), the left side
// counts when no other paren touches, innermost enclosing pair only. Every
// fixture is gated through fromJSON via initSession (the contract boundary),
// every caret is checked with caretResolvesIn.

import { describe, expect, it } from 'vitest';
import type { Envelope, NodeJson } from '../src/ast/index.js';
import {
  caretResolvesIn,
  envelopeOf,
  fenceAtCaret,
  fencePartnerOf,
  initSession,
  type Caret,
  type FenceRef,
  type Path,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const op = (name: string, ...args: (NodeJson | null)[]): NodeJson => ({ type: 'op', op: name, args });
const imp = (...args: (NodeJson | null)[]): NodeJson => ({ type: 'op', op: 'multiply', args, implicit: true });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const group = (child: NodeJson | null, close = true): NodeJson =>
  close ? { type: 'group', parens: 'always', child } : { type: 'group', parens: 'always', child, close: false };
const fence = (open?: Path | null): NodeJson =>
  open === undefined ? { type: 'fence', side: 'close' } : ({ type: 'fence', side: 'close', open } as NodeJson);
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });

/** A fixture envelope gated through fromJSON (initSession), normalized. */
const envOf = (root: NodeJson | null): Envelope => envelopeOf(initSession({ v: 1, root }));

const node = (path: Path): Caret => ({ kind: 'node', path });
const nodeSide = (path: Path, side: 'left' | 'right'): Caret => ({ kind: 'node', path, side });
const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: Path, index: number): Caret => ({ kind: 'token', path, index });
const slotc = (path: Path): Caret => ({ kind: 'slot', path, slot: 'child' });

const j = (x: unknown): string => JSON.stringify(x);
const expectFence = (actual: FenceRef | null, expected: FenceRef | null): void => {
  expect(j(actual)).toBe(j(expected));
};
const resolving = (env: Envelope, caret: Caret): void => {
  expect(caretResolvesIn(env, caret)).toBe(true);
};

describe('fencePartnerOf', () => {
  it('pairs a closed group\'s own two glyphs, at root and nested', () => {
    const env = envOf(group(op('add', sym('a'), sym('b'))));
    expectFence(fencePartnerOf(env, [], 'open'), { path: [], side: 'close' });
    expectFence(fencePartnerOf(env, [], 'close'), { path: [], side: 'open' });

    const nested = envOf(op('add', group(sym('a')), num(1)));
    expectFence(fencePartnerOf(nested, [0], 'open'), { path: [0], side: 'close' });
    expectFence(fencePartnerOf(nested, [0], 'close'), { path: [0], side: 'open' });
  });

  it('pairs a closed fn\'s parens around its args row', () => {
    const env = envOf(op('add', fn('sin', [sym('a')]), num(1)));
    expectFence(fencePartnerOf(env, [0], 'open'), { path: [0], side: 'close' });
    expectFence(fencePartnerOf(env, [0], 'close'), { path: [0], side: 'open' });
  });

  it('returns null for a close:false container with no referencing fence token', () => {
    const env = envOf(op('add', group(sym('a'), false), num(1)));
    expectFence(fencePartnerOf(env, [0], 'open'), null);
    expectFence(fencePartnerOf(env, [0], 'close'), null);
  });

  it('pairs a close:false container with the fence token referencing it (and back)', () => {
    // (a  with a movable `)` elsewhere: implicit pair [group close:false, fence open:[0]]
    const env = envOf(imp(group(sym('a'), false), fence([0])));
    expectFence(fencePartnerOf(env, [0], 'open'), { path: [1], side: 'close' });
    expectFence(fencePartnerOf(env, [1], 'close'), { path: [0], side: 'open' });
  });

  it('resolves a fence.open path through deep nesting (frac den)', () => {
    const env = envOf(imp(frac(null, group(sym('a'), false)), fence([0, 'den'])));
    expectFence(fencePartnerOf(env, [0, 'den'], 'open'), { path: [1], side: 'close' });
    expectFence(fencePartnerOf(env, [1], 'close'), { path: [0, 'den'], side: 'open' });
  });

  it('returns null for a dangling fence token (open omitted or null)', () => {
    const env = envOf(imp(sym('a'), fence()));
    expectFence(fencePartnerOf(env, [1], 'close'), null);
    const envNull = envOf(imp(sym('a'), fence(null)));
    expectFence(fencePartnerOf(envNull, [1], 'close'), null);
  });

  it('is total on gate-rejected shapes: open side on a fence token, non-fence node, unresolvable path, open at a closed container', () => {
    // raw envelopes — fromJSON would reject the fence.open targets, the matcher still answers
    const closedTarget: Envelope = { v: 1, root: imp(group(sym('a')), fence([0])) };
    expectFence(fencePartnerOf(closedTarget, [1], 'close'), null);
    const nonContainer: Envelope = { v: 1, root: imp(num(1), fence([0])) };
    expectFence(fencePartnerOf(nonContainer, [1], 'close'), null);

    const env = envOf(imp(sym('a'), fence()));
    expectFence(fencePartnerOf(env, [1], 'open'), null); // fence tokens have no open glyph
    expectFence(fencePartnerOf(env, [0], 'close'), null); // a sym is not a fence
    expectFence(fencePartnerOf(env, [9], 'open'), null); // unresolvable path
  });
});

describe('fenceAtCaret — the touch rule', () => {
  it('`)|)` paints the paren RIGHT of the caret (the second one)', () => {
    const env = envOf(imp(fence(), fence()));
    resolving(env, rowc([], 1));
    expectFence(fenceAtCaret(env, rowc([], 1)), { path: [1], side: 'close' });
    expectFence(fenceAtCaret(env, rowc([], 0)), { path: [0], side: 'close' });
    // caret past both: no paren on the right, the left one counts
    expectFence(fenceAtCaret(env, rowc([], 2)), { path: [1], side: 'close' });
  });

  it('touches the parens of a group at its content edges, not mid-content', () => {
    const env = envOf(group(op('add', sym('a'), sym('b'))));
    resolving(env, rowc(['child'], 0));
    expectFence(fenceAtCaret(env, rowc(['child'], 0)), { path: [], side: 'open' });
    expectFence(fenceAtCaret(env, rowc(['child'], 2)), { path: [], side: 'close' });
    expectFence(fenceAtCaret(env, rowc(['child'], 1)), null); // a+|b — no paren adjacent
    expectFence(fenceAtCaret(env, tokc(['child', 1], 1)), { path: [], side: 'close' }); // (a+b|)
    expectFence(fenceAtCaret(env, tokc(['child', 0], 0)), { path: [], side: 'open' }); // (|a+b)
  });

  it('touches a group cell from the surrounding row seams and flank stations', () => {
    const env = envOf(imp(sym('a'), group(sym('b'))));
    expectFence(fenceAtCaret(env, rowc([], 1)), { path: [1], side: 'open' }); // a |(b)
    expectFence(fenceAtCaret(env, rowc([], 2)), { path: [1], side: 'close' }); // a (b)|
    expectFence(fenceAtCaret(env, nodeSide([1], 'left')), { path: [1], side: 'open' });
    expectFence(fenceAtCaret(env, nodeSide([1], 'right')), { path: [1], side: 'close' });
  });

  it('empty group `(|)`: right-first paints the close; unclosed `(|` paints the open only', () => {
    const closed = envOf(group(null));
    resolving(closed, slotc([]));
    expectFence(fenceAtCaret(closed, slotc([])), { path: [], side: 'close' });
    const open = envOf(group(null, false));
    expectFence(fenceAtCaret(open, slotc([])), { path: [], side: 'open' });
  });

  it('caret inside nested groups touches the INNERMOST pair only', () => {
    const env = envOf(group(group(sym('a'))));
    resolving(env, tokc(['child', 'child'], 1));
    expectFence(fenceAtCaret(env, tokc(['child', 'child'], 1)), { path: ['child'], side: 'close' });
    expectFence(fenceAtCaret(env, tokc(['child', 'child'], 0)), { path: ['child'], side: 'open' });
    // between the two opens: the inner open is on the right and wins
    expectFence(fenceAtCaret(env, slotc(['child'])), { path: ['child'], side: 'close' });
  });

  it('touches fn parens at the args-row ends, incl. the void first argument', () => {
    const env = envOf(fn('sin', [sym('a')]));
    expectFence(fenceAtCaret(env, rowc([], 0)), { path: [], side: 'open' }); // sin(|a)
    expectFence(fenceAtCaret(env, rowc([], 1)), { path: [], side: 'close' }); // sin(a|)
    const voidArg = envOf(fn('sin', [null]));
    resolving(voidArg, rowc([], 0));
    expectFence(fenceAtCaret(voidArg, rowc([], 0)), { path: [], side: 'close' }); // sin(|□) — right-first
    const openFn = envOf(fn('sin', [sym('a')], false));
    expectFence(fenceAtCaret(openFn, rowc([], 0)), { path: [], side: 'open' });
    expectFence(fenceAtCaret(openFn, rowc([], 1)), null); // no close glyph renders at the end
  });

  it('a side-less node caret on a fence token touches the glyph itself', () => {
    const env = envOf(imp(sym('a'), fence()));
    resolving(env, node([1]));
    expectFence(fenceAtCaret(env, node([1])), { path: [1], side: 'close' });
    // ...and its partner is null: dangling gets no paint
    expectFence(fencePartnerOf(env, [1], 'close'), null);
  });

  it('a paired movable `)` completes the unclosed group from both touch sides', () => {
    const env = envOf(imp(group(sym('a'), false), fence([0])));
    const inside = fenceAtCaret(env, tokc([0, 'child'], 0)); // (|a ...
    expectFence(inside, { path: [0], side: 'open' });
    if (inside !== null) {
      expectFence(fencePartnerOf(env, inside.path, inside.side), { path: [1], side: 'close' });
    }
    const before = fenceAtCaret(env, rowc([], 0)); // |(a ... )
    expectFence(before, { path: [0], side: 'open' });
    expectFence(fencePartnerOf(env, [0], 'open'), { path: [1], side: 'close' });
  });

  it('right-first also wins over a closed group\'s close on the left (`)|` order)', () => {
    const env = envOf(imp(group(sym('a')), fence()));
    expectFence(fenceAtCaret(env, rowc([], 1)), { path: [1], side: 'close' }); // the dangling right one
  });

  it('plain tokens and seams touch nothing; the empty formula touches nothing', () => {
    const env = envOf(op('add', num(5), sym('x')));
    expectFence(fenceAtCaret(env, rowc([], 1)), null);
    expectFence(fenceAtCaret(env, tokc([0], 1)), null);
    expectFence(fenceAtCaret(env, tokc([1], 0)), null);
    const empty = envOf(null);
    expectFence(fenceAtCaret(empty, { kind: 'empty' }), null);
  });
});
