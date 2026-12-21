// @vitest-environment jsdom
// LIVE SMOKE — the browser's own transcript, replayed through the real controller.
//
// The five live/jsdom disagreements of this arc all had one shape: the ENGINE was
// right and the world the test lived in was not. The engine pins build a tree by
// hand and call the reducer; the live editor gets its tree from KEYS, renders it,
// and holds a caret the state machine produced. Between those two worlds sit the
// controller's key mapping, the vocabulary gates, the suggestion band and the
// re-render — and that is where the disagreements were.
//
// So: record what the BROWSER did, replay it here. Each `tests/live/*.json` is a
// transcript of one sitting in the lean demo page — the keys pressed, and the
// engine state (root + caret) after every one of them, captured from the page:
//
//   window.__ctl → getEnvelope().root / getState().caret, pushed by a keydown
//   listener installed AFTER the controller's own (same element, bubble phase,
//   so it reads the state the key LEFT BEHIND).
//
// Re-recording is a deliberate, visible act: drive `/lean.html` over the live
// harness, type the sequence, save the states. A transcript only changes when
// the behaviour does, and then the diff says exactly which key changed.
//
// This runs in the normal gate. It needs no browser — the browser already
// answered; the golden is the answer.

import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEMO_CONTEXTUAL, demoVocabulary } from '../demo/cases.js';
import { EditorController } from '../src/editor/controller.js';
import { stubRects } from './editor-support.js';

interface Transcript {
  readonly name: string;
  readonly keys: readonly string[];
  readonly states: readonly unknown[];
}

// The jsdom environment gives `import.meta.url` an http scheme, so the
// transcripts are read from the suite root instead (vitest runs from it).
const DIR = resolve(process.cwd(), 'tests/live');

const TRANSCRIPTS: Transcript[] = readdirSync(DIR)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .map((file) => JSON.parse(readFileSync(resolve(DIR, file), 'utf8')) as Transcript);

/** The state as the transcript stores it: the host-visible envelope, not the
 *  engine's node instances. */
const stateOf = (controller: EditorController): unknown => ({
  root: JSON.parse(JSON.stringify(controller.getEnvelope().root)),
  caret: controller.getState().caret,
});

const mount = (): { controller: EditorController; container: HTMLDivElement } => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  stubRects({ container: { left: 0, top: 0, width: 600, height: 40 } });
  // The lean demo page's own configuration — the vocabulary and the contextual
  // names decide which keys open a call or a suggestion, so a replay without
  // them would be a different editor.
  const controller = new EditorController(container, { vocabulary: demoVocabulary(), contextual: DEMO_CONTEXTUAL });
  container.focus();
  return { controller, container };
};

describe('live smoke: the browser transcript, replayed', () => {
  it('has transcripts to replay', () => {
    expect(TRANSCRIPTS.length).toBeGreaterThanOrEqual(5);
  });

  it.each(TRANSCRIPTS.map((t) => [t.name, t] as const))('%s', (_name, transcript) => {
    const { controller, container } = mount();
    expect(stateOf(controller)).toEqual({ root: null, caret: { kind: 'empty' } });
    transcript.keys.forEach((key, i) => {
      container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      expect(stateOf(controller), `key ${i + 1} “${key}”`).toEqual(transcript.states[i]);
    });
  });
});
