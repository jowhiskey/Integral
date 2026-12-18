// A number renders the text it was typed with.
//
// The recorded root defect: typing `50.01` landed `501`, and `0.02` could not
// be typed at all. A `num` carried only its value, and every reader regenerated
// the text as `String(value)` — so the intermediate `50.0` regenerated as `50`,
// the typed zero vanished, the caret clamped onto the shorter text and the next
// digit appended to `50`. The same regeneration made a Backspace inside a
// number whose text shrank below the caret throw `engine invariant: caret
// normalization failed` straight out of the reducer (a plain Error, so the
// controller's rejection classification never sees it).
//
// The criterion: every intermediate state of a typed literal IS that literal,
// with the caret at its end — the typed text lives on the node (`lit`), so no
// key is swallowed and no edit lands a caret past the text it addresses. A
// number whose typed text IS its value's canonical text carries no `lit` at
// all (every pre-existing canonical state stays byte-identical).

import { describe, expect, it } from 'vitest';
import { parse } from 'mathjs';

import { asg, env, expr, frac, glyph, num, rw, sym, tk, unit } from '../demo/builders.js';
import { fromJSON, toJSON } from '../src/ast/index.js';
import type { NodeJson } from '../src/ast/index.js';
import {
  applyOps,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  envelopeOf,
  initSession,
  tokenText,
  typeToken,
  type Caret,
  type EditingState,
  type Op,
  type Path,
  type TypedToken,
} from '../src/engine/index.js';

/** The keymap's token for one character (digits, the dot key). */
const tok = (ch: string): TypedToken =>
  ch === '.' ? { t: 'dot' } : { t: 'leaf', node: { type: 'num', value: Number(ch) } };

/** The single number an empty-formula typing walk leaves behind. */
const typedNum = (keys: string): { node: NodeJson; caret: Caret } => {
  let state: EditingState = { ...initSession(env(null)), caret: { kind: 'empty' } };
  for (const ch of keys) state = typeToken(state, tok(ch));
  const root = envelopeOf(state).root as NodeJson;
  const cell = root.type === 'expr' ? root.cells[0] : root;
  return { node: cell, caret: state.caret };
};

const applied = (root: NodeJson, caret: Caret, ops: readonly Op[]): EditingState =>
  applyOps({ ...initSession(env(root)), caret }, ops);

describe('every intermediate state of a typed literal is that literal', () => {
  const literals = ['50.01', '0.02', '5.10', '1.500', '0.10', '10.05', '00', '007', '1000000000000000000000'];

  for (const keys of literals) {
    it(`types ${keys} key by key`, () => {
      let state: EditingState = { ...initSession(env(null)), caret: { kind: 'empty' } };
      for (let i = 0; i < keys.length; i += 1) {
        const before = envelopeOf(state).root;
        state = typeToken(state, tok(keys[i]!));
        const root = envelopeOf(state).root;
        // every press types something: the tree changes, the text grows by one
        expect(root).not.toEqual(before);
        if (root === null || root.type !== 'expr') throw new Error('expected a flat row');
        expect(tokenText(root.cells[0]!)).toBe(keys.slice(0, i + 1));
        // and the caret sits at the end of exactly that text
        expect(state.caret).toEqual({ kind: 'token', path: [0], index: i + 1 });
      }
    });
  }
});

describe('the value text is derived once, from the typed text', () => {
  it('a canonical literal carries no lit (byte-unchanged states)', () => {
    const { node } = typedNum('50.01');
    expect(node).toEqual({ type: 'num', value: 50.01 });
  });

  it('trailing fraction zeros are the typed precision, kept on the node', () => {
    expect(typedNum('5.10').node).toEqual({ type: 'num', value: 5.1, lit: '5.10' });
    expect(typedNum('1.500').node).toEqual({ type: 'num', value: 1.5, lit: '1.500' });
    expect(typedNum('50.0').node).toEqual({ type: 'num', value: 50, lit: '50.0' });
  });

  it('a literal too long for canonical notation keeps its digits', () => {
    const { node } = typedNum('1000000000000000000000');
    expect(node).toEqual({ type: 'num', value: 1e21, lit: '1000000000000000000000' });
    expect(tokenText(node)).toHaveLength(22);
  });

  it('leading zeros are the typed text too, not silently normalised away', () => {
    expect(typedNum('007').node).toEqual({ type: 'num', value: 7, lit: '007' });
  });
});

describe('the reported walks', () => {
  it('50.01 types as 50.01', () => {
    const { node, caret } = typedNum('50.01');
    expect(tokenText(node)).toBe('50.01');
    expect(caret).toEqual({ kind: 'token', path: [0], index: 5 });
  });

  it('0.02 types as 0.02', () => {
    const { node, caret } = typedNum('0.02');
    expect(tokenText(node)).toBe('0.02');
    expect(caret).toEqual({ kind: 'token', path: [0], index: 4 });
  });

  it('Backspace walks a typed 0.02 back out without ever shrinking the caret past the text', () => {
    const { node, caret } = typedNum('0.02');
    let state: EditingState = { ...initSession(env(expr(node))), caret: caret };
    const seen: string[] = [];
    for (let press = 0; press < 6; press += 1) {
      if (state.caret.kind !== 'token') break;
      const root = envelopeOf(state).root as NodeJson;
      const decision = decideBackspace(env(root), state.caret);
      expect(decision.ops).toHaveLength(1);
      const next = applyOps(state, decision.ops);
      expect(envelopeOf(next).root).not.toEqual(root); // never a silent no-op
      state = next;
      const after = envelopeOf(state).root;
      seen.push(after !== null && after.type === 'expr' ? tokenText(after.cells[0]!) : '<empty>');
    }
    expect(seen).toEqual(['0.0', '0.', '0', '<empty>']);
  });
});

describe('a loaded number is not a trap', () => {
  // The crash repro: a document arrives as JSON (never normalised through the
  // typing text), the caret lands by click at the number's right edge, then a
  // Backspace. Every station here must land a legal tree.
  const docs: { readonly label: string; readonly root: NodeJson; readonly path: Path; readonly text: string }[] = [
    { label: 'root number', root: num(0.02), path: [], text: '0.02' },
    { label: 'row cell', root: expr(num(2), glyph('+'), num(0.02)), path: [2], text: '0.02' },
    { label: 'lit in a row', root: expr(num(50, '50.0')), path: [0], text: '50.0' },
    { label: 'beside a unit label', root: expr(num(4.7, '4.70'), unit(null, 'kohm')), path: [0], text: '4.70' },
    { label: 'assign rhs', root: asg(expr(sym('U')), expr(num(10, '10.0'))), path: ['rhs', 0], text: '10.0' },
    { label: 'fraction slot', root: frac(num(1.5, '1.500'), num(2)), path: ['num'], text: '1.500' },
  ];

  const keys = [
    { label: 'Backspace', decide: (e: ReturnType<typeof env>, c: Caret) => decideBackspace(e, c) },
    { label: 'Ctrl+Backspace', decide: (e: ReturnType<typeof env>, c: Caret) => decideBackspace(e, c, { ctrl: true }) },
    { label: 'Delete', decide: (e: ReturnType<typeof env>, c: Caret) => decideDelete(e, c) },
    { label: 'Ctrl+Delete', decide: (e: ReturnType<typeof env>, c: Caret) => decideDelete(e, c, { ctrl: true }) },
  ] as const;

  it('a Backspace at the right edge of a loaded 0.02 lands 0.0', () => {
    const root = expr(num(0.02));
    const caret: Caret = tk([0], 4);
    const decision = decideBackspace(env(root), caret);
    const state = applied(root, caret, decision.ops);
    expect(envelopeOf(state).root).toEqual(expr(num(0, '0.0')));
    expect(state.caret).toEqual(tk([0], 3));
  });

  it('every key at every offset of every loaded number lands a legal tree', () => {
    let checked = 0;
    for (const doc of docs) {
      const envelope = env(doc.root);
      for (let index = 0; index <= doc.text.length; index += 1) {
        const caret: Caret = tk(doc.path, index);
        for (const key of keys) {
          const decision = key.decide(envelope, caret);
          expect(decision.ops.length).toBeLessThanOrEqual(1);
          if (decision.ops.length === 0) continue;
          // the reducer must accept it, and the caret must resolve in the result
          const state = applied(doc.root, caret, decision.ops);
          const after = envelopeOf(state).root as NodeJson;
          expect(caretResolvesIn(env(after), state.caret)).toBe(true);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(60);
  });
});

describe('the text is what renders and what folds', () => {
  it('renders the typed text', () => {
    const ast = fromJSON({ v: 2, root: { type: 'num', value: 50, lit: '50.0' } })!;
    expect(ast.toMathML()).toContain('<mn>50.0</mn>');
  });

  it('folds to the value, never to the text', () => {
    const ast = fromJSON({ v: 2, root: { type: 'num', value: 1.5, lit: '1.500' } })!;
    expect(ast.toMathNode().evaluate()).toBe(parse('1.5').evaluate());
  });

  it('a lit number inside a row folds with its siblings', () => {
    const root = expr(num(50, '50.0'), glyph('+'), num(0.02));
    const ast = fromJSON({ v: 2, root })!;
    expect(ast.toMathNode().evaluate()).toBe(parse('50.0 + 0.02').evaluate());
  });

  it('a 22-digit literal folds without blowing up', () => {
    const root = expr(num(1e21, '1000000000000000000000'));
    const ast = fromJSON({ v: 2, root })!;
    expect(ast.toMathNode().evaluate()).toBe(1e21);
  });
});

describe('the lit contract at the fromJSON boundary', () => {
  it('round-trips a lit number', () => {
    const envelope = { v: 2 as const, root: { type: 'num' as const, value: 50, lit: '50.0' } };
    expect(toJSON(fromJSON(envelope))).toEqual(envelope);
  });

  it('emits no lit key for a canonical number (byte-unchanged on disk)', () => {
    const envelope = { v: 2 as const, root: { type: 'num' as const, value: 50 } };
    expect(toJSON(fromJSON(envelope))).toEqual(envelope);
  });

  it('normalises a redundant canonical lit away', () => {
    expect(toJSON(fromJSON({ v: 2, root: { type: 'num', value: 50, lit: '50' } }))).toEqual({
      v: 2,
      root: { type: 'num', value: 50 },
    });
  });

  it('keeps lit and dot independent', () => {
    const envelope = { v: 2 as const, root: { type: 'num' as const, value: 5, dot: true as const, lit: '5.0' } };
    const ast = fromJSON(envelope)!;
    expect(ast.toMathML()).toContain('<mn>5.0.</mn>');
    expect(toJSON(ast)).toEqual(envelope);
  });

  it('rejects a lit that does not read as the node value', () => {
    expect(() => fromJSON({ v: 2, root: { type: 'num', value: 51, lit: '50.0' } })).toThrow(
      /does not read as the node's value/,
    );
  });

  for (const lit of ['', '5x', '50.0.', '-5.0', '5.0.0', '1e3', '.5', ' 5.0']) {
    it(`rejects ${JSON.stringify(lit)} as a lit`, () => {
      expect(() => fromJSON({ v: 2, root: { type: 'num', value: 50, lit } })).toThrow(/not a plain decimal literal/);
    });
  }

  it('rejects a non-string lit', () => {
    expect(() => fromJSON({ v: 2, root: { type: 'num', value: 50, lit: 50.0 } })).toThrow(/must be a string/);
  });
});
