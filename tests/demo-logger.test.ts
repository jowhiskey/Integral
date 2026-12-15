// @vitest-environment jsdom
// The demo usability-test logger (demo/recorder.ts + demo/logger-core.ts wired
// into demo/App.svelte): the recording state machine (start/stop via the
// recorder API — the surface has no record UI since chunk G, 2026-12-14 — full
// baseline, one entry per action), the unified diff rule on live entries, the
// derived mechanical no-op flag (with injected rect values — jsdom has no
// layout), the last-known-value resolution, persistence across a remount, export
// serialization, the session step-list interactions (live rows, snapshot-only
// preview, input lock), the style whitelist, the element-level diff, and the
// I-22 dogfood (the twin step flagged).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import App from '../demo/App.svelte';
import { STORAGE_KEY, elementKeys, type Recorder } from '../demo/recorder.js';
import {
  LOG_VERSION,
  STYLE_WHITELIST,
  deriveMechanicalNoop,
  inputSummary,
  parseLogFile,
  parseStorage,
  resolveAt,
  serializeStorage,
  type Rect,
  type StoredRecording,
  type TestEntry,
} from '../demo/logger-core.js';
import { fromJSON } from '../src/ast/index.js';
import { applyOp, initSession, settleUnits, typeToken, envelopeOf } from '../src/engine/index.js';
import { KEYMAP } from '../src/editor/keys.js';
import { buildMathML } from '../src/editor/mathml-dom.js';
import type { EditorController } from '../src/editor/index.js';
import { stubRects } from './editor-support.js';

interface AppExports {
  getActiveCaseId(): string | null;
  getController(): EditorController | null;
  getRecorder(): Recorder | null;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function waitFor(cond: () => boolean, tries = 50): Promise<void> {
  for (let i = 0; i < tries; i += 1) {
    if (cond()) return;
    await tick();
  }
}

function mountApp(): { target: HTMLDivElement; app: AppExports } {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(App, { target }) as unknown as AppExports;
  return { target, app };
}

const click = (el: HTMLElement): void => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};

const press = (editor: HTMLElement, key: string): void => {
  editor.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};

const editorOf = (target: HTMLDivElement): HTMLElement => target.querySelector('#case-editor') as HTMLElement;

/** Start a manual recording through the recorder API (the demo surface has no
 *  record/stop UI anymore — chunk G; the API stays for tests and imports). */
function startRecording(app: AppExports, title = 'test bug'): void {
  app.getRecorder()!.startRecording(title);
}

const stopRecording = (app: AppExports, title = 'test bug'): void => {
  app.getRecorder()!.stopRecording(title);
};

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// Header fields: seq/t/input/rejection plus the engine noop tag (chunk F —
// a classified swallow-point report, a header field like rejection, not a diff).
const headerKeys = (e: TestEntry): string[] => Object.keys(e).filter((k) => !['seq', 't', 'input', 'rejection', 'noop'].includes(k));

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});


describe('test logger — I-22 dogfood (OA-seam-family (1) re-pin 2026-11-11: the legal-pair gap is ONE station)', () => {
  it('record `50mm` + `x` + ←←←←: the num–sym adjacency has NO seam (expr cells) — ← from sym@0 crosses in ONE step to the number’s end station (num@2)', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app, 'I-22 twin');
    for (const ch of ['5', '0', 'm', 'm', 'x']) press(editor, ch);
    for (let i = 0; i < 4; i += 1) press(editor, 'ArrowLeft');
    const live = rec.currentRecording()!;
    const entries = live.entries;
    expect(entries.length).toBe(10); // baseline + 5 keys + 4 arrows
    expect(entries.map((e) => e.input.kind)).toEqual(['record-start', 'key', 'key', 'key', 'key', 'key', 'key', 'key', 'key', 'key']);
    // the x glued into the letter run: 50mmx is an UNKNOWN unit, so the run
    // stays a plain [num, sym] adjacency of expr cells (no implicit pair in v2)
    expect(entries[5].ast).toEqual({
      v: 2,
      root: { type: 'expr', cells: [{ type: 'num', value: 50 }, { type: 'sym', name: 'mmx' }] },
    });
    // engine replay of the same keys+arrows — the recorded carets match byte-exactly
    let expected = initSession({ v: 2, root: null });
    for (const ch of ['5', '0', 'm', 'm', 'x']) {
      const token = KEYMAP[ch]!;
      const isLetter = token.t === 'leaf' && token.node.type === 'sym';
      if (!isLetter) expected = settleUnits(expected);
      expected = typeToken(expected, token);
    }
    expect(entries[5].caret).toEqual(expected.caret);
    for (let i = 6; i < 10; i += 1) {
      expected = applyOp(expected, { op: 'move', dir: 'left' });
      expect(entries[i].caret).toEqual(expected.caret);
    }
    // OA-seam-family (1), expr rework reading: 50mmx is a num–sym adjacency of
    // expr cells — a LEGAL juxtaposition, so the gap has NO seam station at
    // all. The ← walk rests on sym@0 (the sym's start, cell 1) and the next ←
    // crosses the whole adjacency in ONE step to the number's end station
    // (num@2 = token [0] index 2, the value's end — no old twin: in the flat
    // expr there is no pair seam to skip it). In jsdom (zero rects) every
    // caret-only entry is still flag-derived, so the pin here is the walk
    // itself; live, the num@2 step paints at the number's right edge (a rect
    // diff) and goes quiet.
    const gapStop = entries[8];
    const pastGap = entries[9];
    expect(gapStop.caret).toEqual({ kind: 'token', path: [1], index: 0 }); // sym@0 — the adjacency's left border
    expect(pastGap.caret).toEqual({ kind: 'token', path: [0], index: 2 }); // num@2 — one step across the adjacency, the value's end
    expect(headerKeys(gapStop)).toEqual(['caret']);
    expect(headerKeys(pastGap)).toEqual(['caret']);
    expect(deriveMechanicalNoop(gapStop)).toBe(true);
    expect(deriveMechanicalNoop(pastGap)).toBe(true); // jsdom zero rects → no caret-rect diff → flagged
    // the exported bug file shows the same (derived at export, not stored)
    const file = parseLogFile(rec.exportOne(live.id)!);
    const exported = file.entries as Array<Record<string, unknown>>;
    expect(exported[8].mechanicalNoop).toBe(true);
    expect(exported[9].mechanicalNoop).toBe(true);
    expect(exported[9].caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(exported[0].mechanicalNoop).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).not.toContain('mechanicalNoop');
    await unmount(app as never);
  });
});





describe('test logger — whitelist-as-data and element-level diff on live entries', () => {



  it('element keys: the semantic keys — fn comma (sep:), container fences, seam markers (v2 inventory)', () => {
    // fn comma: the only remaining separator glyph
    const fnRendered = buildMathML(fromJSON({ v: 2, root: { type: 'fn', name: 'f', args: [{ type: 'sym', name: 'a' }, { type: 'sym', name: 'b' }] } }), document);
    const fnKeys = [...elementKeys(fnRendered).values()];
    expect(fnKeys).toContain('sep:[]/1'); // the comma between the two args
    expect(fnKeys).toContain('fence:[]:open'); // the fn's own parens (uid-less fence glyphs)
    expect(fnKeys).toContain('fence:[]:close');
    // …while paren glyph CELLS of an expr carry uids — path keys win over the fence map
    const parenRendered = buildMathML(fromJSON({ v: 2, root: { type: 'expr', cells: [{ type: 'glyph', glyph: '(' }, { type: 'sym', name: 'a' }, { type: 'glyph', glyph: ')' }] } }), document);
    const parenKeys = [...elementKeys(parenRendered).values()];
    expect(parenKeys).toContain('[0]');
    expect(parenKeys).toContain('[2]');
    expect(parenKeys.some((k) => k.startsWith('fence:'))).toBe(false);
    // …and an illegal juxtaposition renders the seam marker with its document-order key
    const seamRendered = buildMathML(fromJSON({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }, { type: 'num', value: 3 }] } }), document);
    const seamKeys = [...elementKeys(seamRendered).values()];
    expect(seamKeys).toContain('seam#0');
  });
});

