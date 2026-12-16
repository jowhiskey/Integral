// @vitest-environment jsdom
// EditorController.reset(envelope): in-place reseed from a stored envelope —
// the same controller instance survives, the mount lifecycle does not
// re-fire, invalid envelopes reject loudly through the versioned fromJSON
// gate with the content unchanged, and the internal-state semantics are
// pinned (fresh session: log/redo cleared, the reset itself not undoable,
// mount-equivalent caret, kept vocabulary, transient state discarded,
// omitted envelope = the empty formula).

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubRects } from './editor-support.js';
import { ValidationError, ValidationLimitError } from '../src/ast/validation.js';
import type { StaticVocabulary } from '../src/ast/vocabulary.js';
import type { Caret, Path, SlotName } from '../src/engine/index.js';
import { EditorController, type EditorControllerOptions } from '../src/editor/controller.js';

afterEach(() => vi.restoreAllMocks());

const num = (value: number) => ({ type: 'num', value }) as const;
const sym = (name: string) => ({ type: 'sym', name }) as const;
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;
const frac = (n: unknown, d: unknown) => ({ type: 'frac', num: n, den: d }) as const;
const j = (x: unknown): string => JSON.stringify(x);

const nod = (path: Path, side: 'left' | 'right' = 'right'): Caret => ({ kind: 'node', path, side });
const rowc = (path: Path, index: number): Caret => ({ kind: 'row', path, index });
const sl = (path: Path, slot: SlotName): Caret => ({ kind: 'slot', path, slot });

const SEED_A = { v: 2, root: expr(sym('a'), glyph('+'), sym('b')) };
const SEED_B = { v: 2, root: frac(num(1), num(2)) };
// incomplete tree: the mount caret pends in the first empty station (the den slot)
const SEED_PEND = { v: 2, root: frac(num(1), null) };
// an expr row with a fenceless structure at the last cell: BS at the row end arms the D5 highlight
const SEED_HL = { v: 2, root: expr(sym('a'), glyph('+'), frac(num(1), num(2))) };
const FRAC = {
  v: 2,
  root: frac(expr(sym('x'), glyph('+'), sym('y')), expr(sym('c'), glyph('+'), sym('d'))),
};

function make(
  envelope: unknown,
  options: Omit<EditorControllerOptions, 'envelope'> = {},
): { controller: EditorController; container: HTMLDivElement } {
  const container = document.createElement('div');
  container.id = 'container';
  document.body.appendChild(container);
  stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope, ...options });
  return { controller, container };
}

function press(container: HTMLElement, key: string, opts: { ctrl?: boolean; code?: string } = {}): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', {
    key,
    code: opts.code,
    bubbles: true,
    cancelable: true,
    ctrlKey: !!opts.ctrl,
  });
  container.dispatchEvent(ev);
  return ev;
}


describe('reset: validation through the versioned envelope path (loud typed rejection, content unchanged)', () => {
  it('unknown-version / corrupted / non-envelope payloads throw ValidationError and change nothing', () => {
    const { controller } = make(SEED_A);
    controller.apply({ op: 'insert', node: num(7), at: { at: 'row', path: [], index: 2 } });
    const stateBefore = controller.getState();
    const envBefore = j(controller.getEnvelope());
    const bad: [string, unknown][] = [
      ['unknown version (v1, wiped at the 2026-12-15 cutover)', { v: 1, root: null }],
      ['missing version', { root: null }],
      ['unknown node tag', { v: 2, root: { type: 'bogus' } }],
      ['string payload', 'not an envelope'],
      ['non-finite number', { v: 2, root: { type: 'num', value: Number.NaN } }],
    ];
    for (const [label, payload] of bad) {
      let caught: unknown;
      try {
        controller.reset(payload);
      } catch (e) {
        caught = e;
      }
      expect(caught, label).toBeInstanceOf(ValidationError);
      expect(controller.getState(), label).toBe(stateBefore); // the live state object is untouched
      expect(j(controller.getEnvelope()), label).toBe(envBefore); // content unchanged — nothing half-applied
    }
  });

});

