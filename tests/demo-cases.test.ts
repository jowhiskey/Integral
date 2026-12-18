// @vitest-environment jsdom
// The demo catalog check: every seed state the browser can load is a legal,
// byte-stable envelope whose caret resolves, every instruction case actually
// types its formula, and every `value` oracle agrees with the mathjs parser.
// A dead seed (a misspelled unit, a stale path) fails here instead of failing
// silently in the browser.
//
// This pins the CATALOG, not caret or typing mechanics: no station positions,
// no expected caret after a keypress. The one thing it drives is the
// instruction cases' own key scripts, because a key script that does not reach
// its formula is a broken seed.

import { Unit, parse as mathParse, type MathNode as MathJsNode } from 'mathjs';
import { describe, expect, it } from 'vitest';

import { fromJSON, toJSON, type Envelope } from '../src/ast/index.js';
import { EditorController } from '../src/editor/controller.js';
import { caretResolvesIn, type Caret } from '../src/engine/index.js';
import { CASES, CATEGORIES, demoVocabulary } from '../demo/cases.js';

/** The demo's static vocabulary (stock units + the host compound units). */
const VOCAB = demoVocabulary();

/** The key script of an instruction case, typed through the real DOM path. */
function typeKeys(envelope: Envelope, caret: Caret, keys: string): MathJsNode | null {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const controller = new EditorController(container, { envelope, vocabulary: VOCAB });
  controller.placeCaret(caret);
  container.focus(); // the keydown handler acts only while the container is focused
  for (const ch of keys) {
    // Shifted characters travel with their shift state, as a browser sends them.
    const shifted = ['*', '^', '(', ')', '_', '+'].includes(ch);
    container.dispatchEvent(
      new KeyboardEvent('keydown', { key: ch, shiftKey: shifted, bubbles: true, cancelable: true }),
    );
  }
  const root = controller.getState().root;
  controller.destroy();
  return root === null ? null : root.toMathNode();
}

/** A number scope for the formula text: every symbol the parser sees gets a
 *  distinct value, so symbolic formulas compare numerically. Unit names are
 *  NOT bound — a unit is the quantity, never a variable, and binding `V` to a
 *  number is exactly the shadowing this suite exists to catch. */
function scopeFor(text: string): Record<string, number> {
  const names = new Set<string>();
  mathParse(text).traverse((n, _path, parent) => {
    // A function's name is a SymbolNode child of its FunctionNode — it is the
    // function itself, never a variable to bind.
    if (n.type === 'SymbolNode' && parent?.type !== 'FunctionNode') {
      const name = (n as unknown as { name: string }).name;
      if (!Unit.isValuelessUnit(name)) names.add(name);
    }
  });
  const scope: Record<string, number> = {};
  let i = 2;
  for (const name of names) scope[name] = i++;
  return scope;
}

interface Compiled {
  compile: () => { evaluate: (scope: unknown) => unknown };
}

/** Assert the projection of `node` computes the same value as `text`. */
function expectAgrees(node: MathJsNode | null, text: string): void {
  expect(node).not.toBeNull();
  const scope = scopeFor(text);
  const left = (node as unknown as Compiled).compile().evaluate(scope);
  const right = (mathParse(text) as unknown as Compiled).compile().evaluate(scope);
  const asUnit = left as { equals?: (other: unknown) => boolean };
  if (typeof asUnit.equals === 'function') {
    expect(asUnit.equals(right)).toBe(true);
    return;
  }
  expect(left as number).toBeCloseTo(right as number, 9);
}

describe('demo catalog — seed states', () => {
  it('declares every case category and gives each category a case', () => {
    const keys = new Set(CATEGORIES.map((c) => c.key));
    for (const c of CASES) expect(keys.has(c.category)).toBe(true);
    for (const key of keys) expect(CASES.some((c) => c.category === key)).toBe(true);
  });

  it('has unique, well-formed ids', () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Z]{2}-\d{2}$/);
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s: the seed envelope is legal and byte-stable', (_id, c) => {
    expect(toJSON(fromJSON(c.envelope, VOCAB))).toEqual(c.envelope);
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s: the seed caret resolves', (_id, c) => {
    expect(caretResolvesIn(toJSON(fromJSON(c.envelope, VOCAB)), c.caret)).toBe(true);
  });
});

describe('demo catalog — instruction cases', () => {
  const instruction = CASES.filter((c) => c.keys !== undefined);

  it('every instruction case carries its formula as the oracle', () => {
    expect(instruction.length).toBeGreaterThan(0);
    for (const c of instruction) expect(c.value).toBeDefined();
  });

  it.each(instruction.map((c) => [c.id, c] as const))('%s: the key script types the formula', (_id, c) => {
    expectAgrees(typeKeys(c.envelope, c.caret, c.keys ?? ''), c.value ?? '');
  });
});

describe('demo catalog — value oracles', () => {
  const valued = CASES.filter((c) => c.value !== undefined && c.keys === undefined);

  it.each(valued.map((c) => [c.id, c] as const))('%s: the projection evaluates to the oracle', (_id, c) => {
    const root = fromJSON(c.envelope, VOCAB);
    expect(root).not.toBeNull();
    expectAgrees(root?.toMathNode() ?? null, c.value ?? '');
  });
});
