// The paren-highlight matchers (paren redesign 2026-12-14, chunk 1; v2 port
// 2026-12-15 expr-node rework): the pure matchers over the JSON envelope.
// v2 split: fencePartnerOf / fenceAtCaret cover the fn container's own open
// + close parens (groups and movable fence tokens are gone); the expr's paren
// GLYPH CELLS pair through parenPartnerOf / parenAtCaret (a local stack-scan
// per expr). Dangling = null partner (a dangling touch still resolves at the
// caret; the partner decides the paint). The caret-touch rule — right-of-caret
// wins when parens touch both sides (`)|)` paints the second), the left side
// counts when no other paren touches, innermost enclosing pair only. Every
// fixture is gated through fromJSON via initSession (the contract boundary),
// every caret is checked with caretResolvesIn.

import { describe, expect, it } from 'vitest';
import type { Envelope, ExprGlyph, NodeJson } from '../src/ast/index.js';
import {
  caretResolvesIn,
  envelopeOf,
  fenceAtCaret,
  fencePartnerOf,
  initSession,
  parenAtCaret,
  parenPartnerOf,
  type Caret,
  type FenceRef,
  type Path,
} from '../src/engine/index.js';

const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });

/** A fixture envelope gated through fromJSON (initSession), normalized. */
const envOf = (root: NodeJson | null): Envelope => envelopeOf(initSession({ v: 2, root }));

const node = (path: Path): Caret => ({ kind: 'node', path });
const nodeSide = (path: Path, side: 'left' | 'right'): Caret => ({ kind: 'node', path, side });
const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
const tokc = (path: Path, index: number): Caret => ({ kind: 'token', path, index });

const j = (x: unknown): string => JSON.stringify(x);
const expectFence = (actual: FenceRef | null, expected: FenceRef | null): void => {
  expect(j(actual)).toBe(j(expected));
};
const expectParen = (actual: Path | null, expected: Path | null): void => {
  expect(j(actual)).toBe(j(expected));
};
const resolving = (env: Envelope, caret: Caret): void => {
  expect(caretResolvesIn(env, caret)).toBe(true);
};

describe('fencePartnerOf (fn container fences)', () => {
  it('pairs a closed fn\'s two parens, at root and nested in an expr cell', () => {
    const env = envOf(fn('sin', [sym('a'), sym('b')]));
    expectFence(fencePartnerOf(env, [], 'open'), { path: [], side: 'close' });
    expectFence(fencePartnerOf(env, [], 'close'), { path: [], side: 'open' });

    const nested = envOf(expr(sym('x'), glyph('+'), fn('sin', [sym('a')]), glyph('+'), num(1)));
    expectFence(fencePartnerOf(nested, [2], 'open'), { path: [2], side: 'close' });
    expectFence(fencePartnerOf(nested, [2], 'close'), { path: [2], side: 'open' });
  });

  it('returns null for a close:false fn (no close glyph renders)', () => {
    const env = envOf(expr(sym('x'), glyph('+'), fn('sin', [], false), sym('a'), num(1)));
    expectFence(fencePartnerOf(env, [2], 'open'), null);
    expectFence(fencePartnerOf(env, [2], 'close'), null);
  });

  it('is total on gate-rejected shapes: non-fn node, unresolvable path, expr row, glyph cell', () => {
    const env = envOf(expr(sym('a'), glyph('+'), fn('sin', [sym('x')])));
    expectFence(fencePartnerOf(env, [0], 'open'), null); // a sym is not a fence owner
    expectFence(fencePartnerOf(env, [], 'open'), null); // the expr row is not an fn
    expectFence(fencePartnerOf(env, [1], 'close'), null); // a glyph cell is not an fn
    expectFence(fencePartnerOf(env, [9], 'open'), null); // unresolvable path
    expectFence(fencePartnerOf(env, [2, 0], 'open'), null); // an fn ARG is not a fence owner
  });
});

describe('parenPartnerOf (expr paren glyph cells)', () => {
  it('pairs a paren span\'s two glyph cells, at root and nested in a slot', () => {
    const env = envOf(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    expectParen(parenPartnerOf(env, [0]), [4]);
    expectParen(parenPartnerOf(env, [4]), [0]);

    const nested = envOf(frac(num(1), expr(glyph('('), sym('a'), glyph(')'))));
    expectParen(parenPartnerOf(nested, ['den', 0]), ['den', 2]);
    expectParen(parenPartnerOf(nested, ['den', 2]), ['den', 0]);
  });

  it('pairs nested and multiple spans independently (local stack-scan per expr)', () => {
    const nested = envOf(expr(glyph('('), glyph('('), sym('a'), glyph(')'), glyph(')')));
    expectParen(parenPartnerOf(nested, [0]), [4]);
    expectParen(parenPartnerOf(nested, [1]), [3]);
    expectParen(parenPartnerOf(nested, [3]), [1]);
    expectParen(parenPartnerOf(nested, [4]), [0]);

    // (1+2)*(3+4): two pairs in one expr
    const two = envOf(
      expr(
        glyph('('), num(1), glyph('+'), num(2), glyph(')'),
        glyph('*'),
        glyph('('), num(3), glyph('+'), num(4), glyph(')'),
      ),
    );
    expectParen(parenPartnerOf(two, [0]), [4]);
    expectParen(parenPartnerOf(two, [6]), [10]);
    expectParen(parenPartnerOf(two, [10]), [6]);
  });

  it('returns null for dangling paren glyph cells (open or close unmatched)', () => {
    const close = envOf(expr(sym('a'), glyph(')')));
    expectParen(parenPartnerOf(close, [1]), null);
    const open = envOf(expr(glyph('('), sym('a')));
    expectParen(parenPartnerOf(open, [0]), null);
    // cross-expr parens never match
    const cross = envOf(frac(expr(glyph('('), sym('a')), expr(sym('b'), glyph(')'))));
    expectParen(parenPartnerOf(cross, ['num', 0]), null);
    expectParen(parenPartnerOf(cross, ['den', 1]), null);
  });

  it('is total on non-glyph cells and non-expr paths', () => {
    const env = envOf(expr(glyph('('), sym('a'), glyph(')')));
    expectParen(parenPartnerOf(env, [1]), null); // a sym cell is not a paren
    expectParen(parenPartnerOf(env, [0, 0]), null); // path into a cell
    const fnEnv = envOf(fn('sin', [sym('a')]));
    expectParen(parenPartnerOf(fnEnv, [0]), null); // fn args are not expr cells
  });
});

describe('fenceAtCaret — the fn touch rule', () => {
  it('touches the fn parens at the args-row ends, incl. the void first argument', () => {
    const env = envOf(fn('sin', [sym('a'), sym('b')]));
    expectFence(fenceAtCaret(env, rowc([], 0)), { path: [], side: 'open' }); // sin(|a,b)
    expectFence(fenceAtCaret(env, rowc([], 1)), null); // sin(a|,b) — the comma is not a fence
    expectFence(fenceAtCaret(env, rowc([], 2)), { path: [], side: 'close' }); // sin(a,b|)
    const voidArg = envOf(fn('sin', [null]));
    resolving(voidArg, rowc([], 0));
    expectFence(fenceAtCaret(voidArg, rowc([], 0)), { path: [], side: 'open' }); // sin(|□)
    const openFn = envOf(expr(fn('sin', [], false), sym('a')));
    // close:false paints NO fence at all (v2: the whole fn is fence-inert while
    // unbalanced) — neither the row seam after it nor a node side touches
    expectFence(fenceAtCaret(openFn, rowc([], 1)), null);
    expectFence(fenceAtCaret(openFn, nodeSide([0], 'left')), null);
  });

  it('touches the arg cells\' outer edges (first arg start, last arg end)', () => {
    const env = envOf(expr(sym('x'), glyph('+'), fn('sin', [sym('a')]), glyph('+'), sym('z')));
    resolving(env, tokc([2, 0], 0));
    expectFence(fenceAtCaret(env, tokc([2, 0], 0)), { path: [2], side: 'open' }); // sin(|a)
    expectFence(fenceAtCaret(env, tokc([2, 0], 1)), { path: [2], side: 'close' }); // sin(a|)
    expectFence(fenceAtCaret(env, rowc([2], 0)), { path: [2], side: 'open' });
    expectFence(fenceAtCaret(env, rowc([2], 1)), { path: [2], side: 'close' });
    // an interior arg offset touches nothing
    const two = envOf(fn('sin', [sym('ab'), sym('c')]));
    expectFence(fenceAtCaret(two, tokc([0], 1)), null);
  });

  it('a node caret on the fn reads its edges: side-less = right edge, side addresses that glyph', () => {
    const env = envOf(fn('sin', [sym('a')]));
    resolving(env, node([]));
    expectFence(fenceAtCaret(env, node([])), { path: [], side: 'close' });
    expectFence(fenceAtCaret(env, nodeSide([], 'left')), { path: [], side: 'open' });
    expectFence(fenceAtCaret(env, nodeSide([], 'right')), { path: [], side: 'close' });
    const openFn = envOf(expr(fn('sin', [], false), sym('a')));
    expectFence(fenceAtCaret(openFn, nodeSide([0], 'left')), null); // close:false: no fence touch
    expectFence(fenceAtCaret(openFn, node([0])), null);
  });

  it('plain expr rows and tokens touch no fn fence; the empty formula touches nothing', () => {
    const env = envOf(expr(num(5), glyph('+'), sym('x')));
    expectFence(fenceAtCaret(env, rowc([], 1)), null);
    expectFence(fenceAtCaret(env, tokc([0], 1)), null);
    expectFence(fenceAtCaret(env, tokc([2], 0)), null);
    const empty = envOf(null);
    expectFence(fenceAtCaret(empty, { kind: 'empty' }), null);
  });
});

describe('parenAtCaret — the expr paren-glyph touch rule', () => {
  it('`)|)` paints the paren RIGHT of the caret (the second one)', () => {
    const env = envOf(expr(sym('a'), glyph(')'), glyph(')')));
    resolving(env, rowc([], 1));
    expectParen(parenAtCaret(env, rowc([], 1)), [1]);
    expectParen(parenAtCaret(env, rowc([], 2)), [2]);
    // caret past both: no paren on the right, the left one counts
    expectParen(parenAtCaret(env, rowc([], 3)), [2]);
  });

  it('touches the paren glyph cells at the span\'s content edges, not mid-content', () => {
    const env = envOf(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')));
    resolving(env, rowc([], 0));
    expectParen(parenAtCaret(env, rowc([], 0)), [0]);
    expectParen(parenAtCaret(env, rowc([], 5)), [4]);
    expectParen(parenAtCaret(env, rowc([], 2)), null); // a|+|b — no paren adjacent
    expectParen(parenAtCaret(env, tokc([3], 1)), [4]); // (a+b|)
    expectParen(parenAtCaret(env, tokc([1], 0)), [0]); // (|a+b)
  });

  it('touches a paren glyph cell from the surrounding row seams; a node caret on the glyph touches itself', () => {
    const env = envOf(expr(sym('a'), glyph('+'), glyph('('), sym('b'), glyph(')'), glyph('+'), sym('c')));
    expectParen(parenAtCaret(env, rowc([], 2)), [2]); // a + |(b)
    expectParen(parenAtCaret(env, rowc([], 5)), [4]); // a + (b)|
    expectParen(parenAtCaret(env, node([2])), [2]);
    expectParen(parenAtCaret(env, node([4])), [4]);
  });

  it('empty span `(|)`: right-first paints the close; a dangling open `(|` paints the open only', () => {
    const closed = envOf(expr(glyph('('), glyph(')')));
    resolving(closed, rowc([], 1));
    expectParen(parenAtCaret(closed, rowc([], 1)), [1]); // (|) — right-first
    const open = envOf(expr(glyph('(')));
    // (| — nothing on the right, so the left open counts
    expectParen(parenAtCaret(open, rowc([], 1)), [0]);
    expectParen(parenAtCaret(open, rowc([], 0)), [0]);
  });

  it('caret inside nested parens touches the INNERMOST pair only', () => {
    const env = envOf(expr(glyph('('), glyph('('), sym('a'), glyph(')'), glyph(')')));
    resolving(env, tokc([2], 1));
    expectParen(parenAtCaret(env, tokc([2], 1)), [3]);
    expectParen(parenAtCaret(env, tokc([2], 0)), [1]);
    // between the two opens: the inner open is on the right and wins
    expectParen(parenAtCaret(env, rowc([], 1)), [1]);
    expectParen(parenAtCaret(env, rowc([], 0)), [0]);
  });

  it('a dangling touch resolves at the caret; parenPartnerOf decides the paint (null = no paint)', () => {
    const env = envOf(expr(sym('a'), glyph(')')));
    expectParen(parenAtCaret(env, rowc([], 1)), [1]);
    expectParen(parenPartnerOf(env, [1]), null);
    const nodeTouch = envOf(expr(sym('a'), glyph(')')));
    expectParen(parenAtCaret(nodeTouch, node([1])), [1]); // node caret ON the dangling glyph
    expectParen(parenPartnerOf(nodeTouch, [1]), null);
  });

  it('plain tokens and non-paren glyphs touch nothing; the empty formula touches nothing', () => {
    const env = envOf(expr(num(5), glyph('+'), sym('x'), glyph('*'), num(3)));
    expectParen(parenAtCaret(env, rowc([], 1)), null); // the + cell is not a paren
    expectParen(parenAtCaret(env, tokc([0], 1)), null);
    expectParen(parenAtCaret(env, tokc([2], 0)), null);
    // a node caret standing on a glyph cell touches that cell itself (a
    // non-paren glyph: the touch resolves, the partner is null — no paint)
    expectParen(parenAtCaret(env, node([1])), [1]);
    expectParen(parenPartnerOf(env, [1]), null);
    const empty = envOf(null);
    expectParen(parenAtCaret(empty, { kind: 'empty' }), null);
  });
});
