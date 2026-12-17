// @vitest-environment jsdom
// The fence element map (v2, 2026-12-15 rework ruling 4): every rendered fence
// glyph is bound to its address — the fn OPEN/CLOSE parens keyed by the FN path
// + side (rendered by the fn itself, no uid of their own), and the expr PAREN
// GLYPH CELLS keyed by their CELL path + side (the mo carries the cell's own
// uid, so the click path's same-path guard keeps it a node hit). A close:false
// fn renders NO close element and appears in the missing-close inventory
// instead. The map is pure rendering data: nothing in the markup changes (the
// builder-vs-toMathML parity pin lives in editor-render.test.ts and stays
// untouched).

import { describe, expect, it } from 'vitest';

import { fromJSON, type ExprGlyph, type NodeJson } from '../src/ast/index.js';

import { buildMathML, fenceRefKey, pathKey } from '../src/editor/mathml-dom.js';

const doc = () => document;

const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fn = (name: string, args: (NodeJson | null)[], close = true): NodeJson =>
  close ? { type: 'fn', name, args } : { type: 'fn', name, args, close: false };
const frac = (n: NodeJson | null, d: NodeJson | null): NodeJson => ({ type: 'frac', num: n, den: d });

const glyphSet = (seed: unknown): Set<string> => {
  const rendered = buildMathML(fromJSON({ v: 2, root: seed as NodeJson | null }), doc());
  return new Set([...rendered.fenceGlyphs.entries()].map(([el, info]) =>
    JSON.stringify([el.textContent, info.path, info.side])));
};

describe('the fence element map — glyph coverage (v2: fn parens + expr paren glyph cells)', () => {
  it('an expr paren span binds BOTH its glyph cells, keyed by their cell paths', () => {
    expect(glyphSet(expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')))).toEqual(new Set([
      JSON.stringify(['(', [0], 'open']),
      JSON.stringify([')', [4], 'close']),
    ]));
  });

  it('a function binds its open paren and its container-rendered close paren (the previously unaddressable glyph)', () => {
    expect(glyphSet(fn('sin', [sym('a')]))).toEqual(new Set([
      JSON.stringify(['(', [], 'open']),
      JSON.stringify([')', [], 'close']),
    ]));
  });

  it('nested + in-row cells bind through their full paths; a dangling close glyph cell binds its own cell path', () => {
    // x + cos(b) (a) ) — an fn cell, an in-row paren span, and a dangling ')'
    expect(glyphSet(expr(sym('x'), glyph('+'), fn('cos', [sym('b')]), glyph('('), sym('a'), glyph(')'), glyph(')')))).toEqual(new Set([
      JSON.stringify(['(', [2], 'open']),
      JSON.stringify([')', [2], 'close']),
      JSON.stringify(['(', [3], 'open']),
      JSON.stringify([')', [5], 'close']),
      JSON.stringify([')', [6], 'close']),
    ]));
  });

  it('paren glyph cells inside a structure slot bind through the slot path (frac den expr)', () => {
    expect(glyphSet(frac(null, expr(glyph('('), sym('a'), glyph(')'))))).toEqual(new Set([
      JSON.stringify(['(', ['den', 0], 'open']),
      JSON.stringify([')', ['den', 2], 'close']),
    ]));
  });

  it('operator glyph cells are NOT fence glyphs — only parens join the map', () => {
    const rendered = buildMathML(fromJSON({ v: 2, root: expr(sym('a'), glyph('+'), sym('b')) }), doc());
    expect(rendered.fenceGlyphs.size).toBe(0);
    expect(rendered.fenceByRef.has(fenceRefKey({ path: [1], side: 'open' }))).toBe(false);
  });
});

describe('the fence element map — the missing-close states (close:false fn)', () => {
  it('a close:false fn records the state bound to its own container element; no close glyph renders', () => {
    const seed = expr(fn('sin', [], false), sym('a'), fn('cos', [sym('b')]));
    const rendered = buildMathML(fromJSON({ v: 2, root: seed }), doc());
    expect(rendered.fencesMissingClose.size).toBe(1);
    expect(rendered.fencesMissingClose.has(pathKey([0]))).toBe(true);
    const owner = rendered.fencesMissingClose.get(pathKey([0]))!;
    expect(owner.querySelectorAll('[fence="true"]').length).toBe(1); // only the open glyph remains
    expect([...rendered.fenceGlyphs.values()].filter((f) => f.side === 'close')).toEqual([{ path: [2], side: 'close' }]);
    expect([...rendered.fenceGlyphs.values()].filter((f) => f.side === 'open')).toEqual([
      { path: [0], side: 'open' },
      { path: [2], side: 'open' },
    ]);
  });

  it('an unbalanced seed with one closed and one open fn splits the inventories cleanly at the same depth', () => {
    const seed = expr(fn('sin', [sym('a')]), fn('cos', [], false), sym('b'));
    const rendered = buildMathML(fromJSON({ v: 2, root: seed }), doc());
    expect([...rendered.fenceGlyphs.values()].filter((f) => f.side === 'close')).toEqual([{ path: [0], side: 'close' }]);
    expect(rendered.fencesMissingClose.has(pathKey([1]))).toBe(true);
  });
});

describe('the fence element map is pure rendering data (no markup drift)', () => {
  it('the fn paren glyphs are bare mo children — fence="true", no id, no class (the map adds nothing)', () => {
    const rendered = buildMathML(fromJSON({ v: 2, root: fn('sin', [sym('a')]) }), doc());
    for (const [el] of rendered.fenceGlyphs) {
      expect(el.tagName).toBe('mo');
      expect(el.getAttribute('fence')).toBe('true');
      expect(el.getAttribute('id')).toBe(null);
      expect(el.getAttribute('class')).toBe(null);
      expect(el.hasAttribute('class')).toBe(false);
    }
  });

  it('an expr paren glyph cell keeps its own cell uid (the click path\'s node hit) and gains no class from the map', () => {
    const rendered = buildMathML(fromJSON({ v: 2, root: expr(glyph('('), sym('a'), glyph(')')) }), doc());
    const open = rendered.fenceByRef.get(fenceRefKey({ path: [0], side: 'open' }))!;
    const close = rendered.fenceByRef.get(fenceRefKey({ path: [2], side: 'close' }))!;
    for (const el of [open, close]) {
      expect(el.tagName).toBe('mo');
      expect(el.getAttribute('fence')).toBe('true');
      expect(el.getAttribute('id')).not.toBe(null); // the cell's own uid — pre-existing, not added by the map
      expect(el.getAttribute('class')).toBe(null);
      expect(el.hasAttribute('class')).toBe(false);
    }
    // the builder parity pin lives in editor-render.test.ts and is untouched —
    // this suite adds no rendering behavior, only the map.
  });
});
