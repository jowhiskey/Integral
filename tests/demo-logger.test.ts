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

describe('test logger — recording state machine, baseline, per-action entries', () => {
  it('Record → full baseline entry (seq 0); every key → one diff entry; Stop persists to localStorage', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    expect(rec.isRecording()).toBe(false);
    startRecording(app, 'baseline bug');
    expect(rec.isRecording()).toBe(true);
    const live = rec.currentRecording()!;
    expect(live.title).toBe('baseline bug');
    expect(live.entries.length).toBe(1);
    const base = live.entries[0];
    expect(base.seq).toBe(0);
    expect(base.input).toEqual({ kind: 'record-start' });
    // the baseline carries EVERY field in full
    expect(base.ast).toEqual({ v: 2, root: null });
    expect(base.mathml).toBe('');
    expect(base.caret).toEqual({ kind: 'empty' });
    // OA-empty-caret re-pin (rec-mwes87dv-3, 2026-11-13): the empty formula's
    // caret is VISIBLE — the 0-height math rect falls back to the computed font
    // metrics (jsdom default 16px font, 'normal' line ≈ 1.2em → y = (19.2−16)/2)
    expect(base.caretRect!.x).toBe(0);
    expect(base.caretRect!.y).toBeCloseTo((16 * 1.2 - 16) / 2, 10);
    expect(base.caretRect!.w).toBe(2);
    expect(base.caretRect!.h).toBe(16);
    expect(base.rects).toHaveProperty('math');
    expect(Object.keys(base.styles!.math as Record<string, string>).sort()).toEqual([...STYLE_WHITELIST].sort());

    press(editor, '5');
    expect(live.entries.length).toBe(2); // synchronous flush per input event
    const e1 = live.entries[1];
    expect(e1.input).toMatchObject({ kind: 'key', type: 'keydown', key: '5' });
    expect(e1.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    expect(e1.mathml).toContain('<mn>5</mn>');
    expect(e1.caret).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(e1.rects).toHaveProperty('[0]'); // the new cell element appeared
    expect(headerKeys(e1)).toContain('ast');

    press(editor, '0');
    const e2 = live.entries[2];
    expect(e2.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    expect(e2.rects).toBeUndefined(); // same element keys, zero rects — unchanged → absent
    expect(e2.styles).toBeUndefined();
    expect(e2.caretRect).toBeUndefined();

    stopRecording(app, 'baseline bug');
    expect(rec.isRecording()).toBe(false);
    const summaries = rec.listRecordings();
    expect(summaries.length).toBe(1);
    expect(summaries[0].entryCount).toBe(3);
    // persisted — and the STORED entries carry no derived flag
    const raw = localStorage.getItem(STORAGE_KEY)!;
    expect(raw).not.toContain('mechanicalNoop');
    const stored = parseStorage(raw);
    expect(stored.recordings.length).toBe(1);
    expect(stored.recordings[0].entries.length).toBe(3);
    expect(stored.recordings[0].title).toBe('baseline bug');
    await unmount(app as never);
  });

  it('diff rule on live entries: unchanged absent; a silent no-op key → header-only entry; a case load mid-recording → one entry', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app);
    press(editor, 'ArrowLeft'); // formula-end no-op on the empty formula
    let entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(2);
    expect(headerKeys(entries[1])).toEqual([]); // header only — nothing changed
    expect(entries[1].rejection).toBeUndefined(); // EngineError-class silent no-ops carry no classified rejection
    expect(entries[1].noop).toEqual({ cls: 'silent' }); // chunk F: the swallow point's classification rides the header

    click(target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement);
    entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(3); // the case load is ONE normal entry
    const cl = entries[2];
    expect(cl.input).toEqual({ kind: 'case-load', caseId: 'K-16' });
    expect(cl.ast).toEqual({
      v: 2,
      root: { type: 'expr', cells: [{ type: 'sym', name: 'a' }, { type: 'glyph', glyph: '+' }, { type: 'sym', name: 'b' }] },
    });
    expect(cl.mathml).toContain('<mi>a</mi>');
    expect(cl.caret).toEqual({ kind: 'row', path: [], index: 3 }); // K-16’s seed caret: the 3-cell expr’s end seam

    press(editor, 'ArrowLeft'); // caret-only move (jsdom rects zero → no caret-rect diff)
    entries = rec.currentRecording()!.entries;
    const mv = entries[3];
    expect(headerKeys(mv)).toEqual(['caret']);
    expect(deriveMechanicalNoop(mv)).toBe(true);
    await unmount(app as never);
  });

  it('rejection header: a classified rejection (getLastRejection-class) on a no-change typing key → header + rejection only', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app);
    press(editor, '5');
    press(editor, '.'); // 5. — a real change
    // stub the controller's rejection readout (the live ValidationError path was
    // resolved in the cleanup session — the wiring is what this pins)
    const ctl = app.getController()!;
    const original = ctl.getLastRejection.bind(ctl);
    ctl.getLastRejection = () => ({ kind: 'validation', name: 'ValidationError', message: 'simulated gate rejection', token: undefined });
    press(editor, '.'); // second dot: a silent no-op typing key
    ctl.getLastRejection = original;
    const entries = rec.currentRecording()!.entries;
    const rej = entries[3];
    expect(rej.input).toMatchObject({ kind: 'key', key: '.' });
    expect(headerKeys(rej)).toEqual([]); // changed nothing
    expect(rej.noop).toEqual({ cls: 'silent' }); // chunk F: same-state typing classifies silent
    expect(rej.rejection).toEqual({ kind: 'validation', name: 'ValidationError', message: 'simulated gate rejection' });
    await unmount(app as never);
  });

  it('click capture: a click inside the editor logs one click entry', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app);
    press(editor, '5');
    const mn = editor.querySelector('math [id]') as Element; // the num's uid element
    click(mn as unknown as HTMLElement);
    const entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(3);
    const ce = entries[2];
    expect(ce.input.kind).toBe('click');
    expect((ce.input as { target: string }).target).toBe('[]'); // resolved to the stable path key
    await unmount(app as never);
  });

  it('the SESSION step list renders live — rows appear with every key, no record/stop anywhere; no keylogger panel', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    await tick();
    expect(target.querySelectorAll('button[data-entry-seq]').length).toBe(1); // the session-open baseline row
    press(editor, '5');
    await tick();
    expect(target.querySelectorAll('button[data-entry-seq]').length).toBe(2); // appears immediately, nothing to stop
    press(editor, '0');
    await tick();
    expect(target.querySelectorAll('button[data-entry-seq]').length).toBe(3);
    // newest on top: the first row in the list is the highest seq
    expect(target.querySelector('ol.entries button[data-entry-seq]')!.getAttribute('data-entry-seq')).toBe('2');
    expect(target.querySelector('[data-ime-lines]')).toBeNull(); // the bottom keylogger panel is gone
    await unmount(app as never);
  });

  it('layout (chunk G): the logger column carries NO old case-browser chrome — no Record button, name input, paint toggle, unload, recordings list, per-step comment box, T9 insert buttons, flag title input, or expandable flag/step windows; it is the live line + flag inbox (row = #step + comment box) + session step list; AST/MathML readouts below the editor update live', async () => {
    const { target, app } = mountApp();
    await tick();
    const col = target.querySelector('.logger-col') as HTMLElement;
    expect(col.querySelector('.live-line')).not.toBeNull();
    expect(col.querySelector('[data-flag-inbox]')).not.toBeNull(); // dev continuous session → inbox present
    expect(col.querySelector('ol.entries')).not.toBeNull(); // the session step list
    // the old manual-recording chrome is gone from the DOM…
    expect(target.querySelector('button[data-record]')).toBeNull();
    expect(target.querySelector('input[data-title]')).toBeNull();
    expect(target.querySelector('input[data-paint-toggle]')).toBeNull();
    expect(target.querySelector('button[data-unload]')).toBeNull();
    expect(target.querySelector('button[data-export-all]')).toBeNull();
    expect(target.querySelector('.rec-head')).toBeNull();
    expect(target.querySelectorAll('li[data-rec-id]').length).toBe(0);
    expect(target.querySelector('textarea[data-comment-input]')).toBeNull();
    // …the T9 insert buttons below the editor are gone…
    expect(target.querySelector('button[data-insert-root]')).toBeNull();
    expect(target.querySelector('button[data-insert-mroot]')).toBeNull();
    expect(target.querySelector('button[data-insert-sub]')).toBeNull();
    expect(target.querySelector('.vocab-ops')).toBeNull();
    // …and the flag rows carry no title input / expandable window, the step
    // list no expandable detail/preview…
    expect(target.querySelector('input[data-flag-title]')).toBeNull();
    expect(target.querySelector('ol[data-flag-window]')).toBeNull();
    expect(target.querySelector('ol[data-imported-window]')).toBeNull();
    expect(target.querySelector('[data-entry-detail]')).toBeNull();
    expect(target.querySelector('.log-preview')).toBeNull();
    // …and from the source (guards against the leftovers creeping back)
    const src = readFileSync(join(repoRoot, 'demo/App.svelte'), 'utf8');
    for (const gone of ['data-record', 'data-title', 'data-paint-toggle', 'data-unload', 'data-export-all', 'data-rec-open', 'data-comment-input',
      'data-insert-root', 'data-insert-mroot', 'data-insert-sub', 'vocab-ops', 'data-flag-title', 'data-flag-window', 'data-imported-window', 'data-entry-detail', 'log-preview']) {
      expect(src).not.toContain(gone);
    }
    const css = readFileSync(join(repoRoot, 'demo/index.html'), 'utf8');
    for (const gone of ['.logger-head', '.rec-head', 'ul.recordings', '.unload-btn', '.paint-toggle', '.comment-row', '.comment-pin',
      '.vocab-ops', 'flag-window', '.entry-detail', '.log-preview', '.log-caret']) {
      expect(css).not.toContain(gone);
    }
    // live readouts below the editor, splitting the column, both present
    const editor = editorOf(target);
    const ecol = editor.closest('.editor-col') as HTMLElement;
    const json = ecol.querySelector('pre[data-json]') as HTMLElement;
    const mml = ecol.querySelector('pre[data-mathml]') as HTMLElement;
    expect(json).not.toBeNull();
    expect(mml).not.toBeNull();
    expect(json.textContent).toContain('"v": 2'); // empty baseline envelope
    expect(mml.textContent).toContain('(empty formula)');
    editor.focus();
    press(editor, '5');
    await tick();
    expect(json.textContent).toContain('"value": 5'); // AST JSON live
    expect(mml.textContent).toContain('<math'); // MathML source live
    await unmount(app as never);
  });

  it('a case-grid button mid-recording logs exactly one entry (input = the case load) — the demo’s remaining programmatic action', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app);
    click(target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement);
    const entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(2);
    expect(entries[1].input).toEqual({ kind: 'case-load', caseId: 'K-16' });
    expect((entries[1].ast as { root: { type: string } }).root.type).toBe('expr'); // v2: a+b is one flat expr row
    await unmount(app as never);
  });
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

describe('test logger — the no-op flag with INJECTED rect values (pure derivation over real captured entries)', () => {
  it('zero rects (jsdom default): the caret-only arrow entry is flagged', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    press(editor, '5'); // build `5` before recording
    const rec = app.getRecorder()!;
    startRecording(app);
    press(editor, 'ArrowLeft'); // token[0]@1 → token[0]@0, rects all zero → caretRect unchanged
    const mv = rec.currentRecording()!.entries[1];
    expect(mv.caret).toEqual({ kind: 'token', path: [0], index: 0 });
    expect(mv.caretRect).toBeUndefined();
    expect(deriveMechanicalNoop(mv)).toBe(true);
    await unmount(app as never);
  });

  it('injected rects: the same arrow move with a real caret-rect change is NOT flagged', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    press(editor, '5');
    const stub = stubRects({ 'case-editor': { left: 0, top: 0, width: 300, height: 40 } });
    stub.setMath({ left: 0, top: 0, width: 100, height: 20 });
    stub.syncPath(app.getController()!.getRendered()!, { '[0]': { left: 0, top: 0, width: 10, height: 20 } });
    const rec = app.getRecorder()!;
    startRecording(app);
    const base = rec.currentRecording()!.entries[0];
    expect(base.caretRect).toEqual({ x: 10, y: 0, w: 2, h: 20 }); // token[0]@1 over a 10px extent
    expect(base.rects!['[0]']).toEqual({ x: 0, y: 0, w: 10, h: 20 });
    press(editor, 'ArrowLeft');
    const mv = rec.currentRecording()!.entries[1];
    expect(mv.caret).toEqual({ kind: 'token', path: [0], index: 0 });
    expect(mv.caretRect).toEqual({ x: 0, y: 0, w: 2, h: 20 }); // the injected rect DID change
    expect(deriveMechanicalNoop(mv)).toBe(false); // caret-rect diff present → not a pure caret-only entry
    await unmount(app as never);
  });
});

describe('test logger — resolveAt (state in effect at entry N) on a live recording', () => {
  it('last-known-value per field, skipping entries that change nothing', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app);
    for (const ch of ['5', '0', 'm', 'm', 'x']) press(editor, ch);
    press(editor, 'ArrowLeft'); // no-change? no — moves; then a true no-op:
    press(editor, 'ArrowLeft');
    const entries = rec.currentRecording()!.entries;
    const n = entries.length - 1;
    const res = resolveAt(entries, n);
    expect(res.caret).toEqual(entries[n].caret); // the last caret change
    expect(res.ast).toEqual(entries[5].ast); // look-back over the caret-only entries to the x entry
    expect(res.mathml).toBe(entries[5].mathml);
    expect(res.rects).toHaveProperty('[]'); // cumulative from the baseline
    // a header-only/no-change entry resolves to exactly the previous state
    const resMid = resolveAt(entries, 6);
    expect(resMid.caret).toEqual(entries[6].caret);
    expect(resMid.ast).toEqual(entries[5].ast);
    await unmount(app as never);
  });
});

describe('test logger — persistence across a remount + export serialization', () => {
  it('recordings persist in localStorage across reloads (remount); comments persist; export-one/export-all are schema-stable JSON', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app, 'persist me');
    press(editor, '5');
    press(editor, '0');
    const liveId = rec.currentRecording()!.id;
    rec.setComment(liveId, 1, 'the 5 landed here');
    stopRecording(app, 'persist me');
    await unmount(app as never);

    // "reload": a fresh mount in the same document — localStorage survives
    const second = mountApp();
    await tick();
    const rec2 = second.app.getRecorder()!;
    const summaries = rec2.listRecordings();
    expect(summaries.length).toBe(1);
    expect(summaries[0].id).toBe(liveId);
    expect(summaries[0].entryCount).toBe(3);
    expect(summaries[0].commentCount).toBe(1);
    const loaded = rec2.getRecording(liveId)!;
    expect(loaded.entries.length).toBe(3);
    expect(loaded.comments['1']).toBe('the 5 landed here');

    // export-one: the bug file
    const bug = parseLogFile(rec2.exportOne(liveId)!);
    expect(bug.kind).toBe('bug');
    expect(bug.title).toBe('persist me');
    const bugEntries = bug.entries as Array<Record<string, unknown>>;
    expect(bugEntries.length).toBe(3);
    expect(bugEntries[1].comment).toBe('the 5 landed here');
    expect(typeof bugEntries[1].mechanicalNoop).toBe('boolean');
    // export-all: the cluster file
    const cluster = parseLogFile(rec2.exportAll());
    expect(cluster.kind).toBe('cluster');
    expect((cluster.recordings as unknown[]).length).toBe(1);
    // schema-stable parse rejects foreign files
    expect(() => parseLogFile('{"format":"nope","version":1}')).toThrow();
    // rename via the recorder API (no name input on the surface anymore) — persisted
    rec2.renameRecording(liveId, 'renamed');
    expect(parseStorage(localStorage.getItem(STORAGE_KEY)!).recordings[0].title).toBe('renamed');
    expect(rec2.getRecording(liveId)!.title).toBe('renamed');
    await unmount(second.app as never);
  });
});

describe('test logger — review panel interactions', () => {
  it('click a session step → the EDITOR loads that step’s recorded state (view-only, locked) — no expandable detail/preview anywhere; the mechanical no-op badge rides the caret-only row; paint fields via the recorder API (no toggle on the surface)', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    // the continuous session IS the step list — no record/stop needed
    press(editor, '5');
    press(editor, '0');
    press(editor, 'ArrowLeft'); // caret-only → flagged
    await tick();

    // entries listed live
    const rows = target.querySelectorAll('button[data-entry-seq]');
    expect(rows.length).toBe(4); // session-open baseline + 5 + 0 + arrow
    // the no-op badge on the caret-only arrow entry
    expect(target.querySelector('button[data-entry-seq="3"] [data-noop="3"]')).not.toBeNull();
    expect(target.querySelector('button[data-entry-seq="1"] [data-noop]')).toBeNull();

    // click entry 2 (an old step) → the EDITOR re-seeds to the state in effect
    // there (expr[num 50], caret token[0]@2 — zero-diff steps walk up per
    // channel via resolveAt) and locks; no detail/preview container appears,
    // and the view-only click appends NO session entry (even with the row
    // taking focus)
    const ses = rec.continuousSession()!;
    const before = ses.entries.length;
    const row2 = target.querySelector('button[data-entry-seq="2"]') as HTMLButtonElement;
    row2.focus(); // browser-like: the click moves focus off the editor → blur
    click(row2);
    await tick();
    expect(ses.entries.length).toBe(before); // no phantom commit anchor
    expect(target.querySelector('[data-entry-detail]')).toBeNull();
    expect(target.querySelector('.log-preview')).toBeNull();
    let st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 2 }); // the viewed step's caret, not the live token[0]@1
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(row2.classList.contains('viewing')).toBe(true);
    expect(editor.querySelector('mn')!.textContent).toBe('50'); // the editor itself shows the recorded MathML

    // click the viewed step again → back to live HEAD (expr[num 50], caret token[0]@1 after the ArrowLeft)
    click(row2);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(ses.entries.length).toBe(before); // still no phantom entry

    // paint fields via the recorder API (the surface has no paint toggle):
    // on → entries additionally carry the paint fields (diff rule applies)
    rec.setPaint(true);
    startRecording(app, 'paint bug');
    await tick();
    const live = rec.currentRecording()!;
    expect(live.paintGeometry).toBe(true);
    const base = live.entries[0];
    expect(base.paint).toBeDefined();
    expect(Object.keys(base.paint!).sort()).toEqual(['anchorKey', 'anchorRect', 'caretRect']);
    expect(base.paint!.anchorKey).toBe('[0]'); // caret token[0]@1 on the num cell → extent element key
    // the step clicks above restored HEAD (expr[num 50], caret token[0]@1
    // after the ArrowLeft), so the new recording's baseline sits there → 570, not 507
    press(editor, '7'); // caret still at token[0]@1 → 570
    const e1 = live.entries[1];
    expect(e1.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 570 }] } });
    await unmount(app as never);
  });
});

describe('test logger — whitelist-as-data and element-level diff on live entries', () => {
  it('a property outside the whitelist never appears in any entry — the sampler offers non-whitelist values on purpose', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    // the fake style reader answers for EVERY prop it is asked — including
    // non-whitelisted ones, which the recorder must never even query
    const offered: Record<string, string> = { color: 'rgb(0, 0, 0)', margin: '7px', 'z-index': '5', display: 'block' };
    rec.sampler = {
      containerRect: () => ({ left: 0, top: 0 }),
      rect: () => ({ x: 0, y: 0, w: 0, h: 0 }),
      styleValue: (_el, prop) => offered[prop] ?? '',
    };
    startRecording(app);
    click(target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement); // a+b, rebuilds + samples
    offered.color = 'rgb(9, 9, 9)'; // a whitelisted prop changes AFTER the load
    press(editor, 'ArrowLeft'); // caret-only move, no rebuild — styles re-sampled
    const entries = rec.currentRecording()!.entries;
    const last = entries[entries.length - 1];
    // every styles value across every entry is whitelist-only; the offered
    // non-whitelist values (margin 7px, z-index 5) never appear anywhere
    const raw = JSON.stringify(entries);
    expect(raw).not.toContain('7px');
    expect(raw).not.toContain('z-index');
    for (const e of entries) {
      for (const elStyles of Object.values(e.styles ?? {})) {
        if (elStyles === null) continue;
        for (const prop of Object.keys(elStyles)) {
          expect(STYLE_WHITELIST).toContain(prop);
        }
      }
    }
    // the changed whitelisted prop surfaces as a PARTIAL diff (changed prop only)
    expect(last.styles!['math']).toEqual({ color: 'rgb(9, 9, 9)' });
    expect(last.ast).toBeUndefined(); // the arrow changed no tree
    await unmount(app as never);
  });

  it('element-level diff: changed elements only, keyed by stable path keys (injected sampler)', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const fake: Record<string, Rect> = { math: { x: 0, y: 0, w: 100, h: 20 } };
    rec.sampler = {
      containerRect: () => ({ left: 0, top: 0 }),
      rect: (_el, key) => fake[key] ?? { x: 0, y: 0, w: 0, h: 0 },
      styleValue: () => '',
    };
    startRecording(app);
    const base = rec.currentRecording()!.entries[0];
    expect(base.rects).toEqual({ math: { x: 0, y: 0, w: 100, h: 20 } }); // baseline full
    fake['[]'] = { x: 0, y: 0, w: 20, h: 20 }; // the expr mrow wrapper (new with the first cell)
    fake['[0]'] = { x: 0, y: 0, w: 10, h: 20 }; // the num cell inside the expr
    press(editor, '5');
    const e1 = rec.currentRecording()!.entries[1];
    expect(e1.rects).toEqual({ '[]': { x: 0, y: 0, w: 20, h: 20 }, '[0]': { x: 0, y: 0, w: 10, h: 20 } }); // only the NEW elements
    fake['[0]'] = { x: 0, y: 0, w: 12, h: 20 };
    press(editor, '0');
    const e2 = rec.currentRecording()!.entries[2];
    expect(e2.rects).toEqual({ '[0]': { x: 0, y: 0, w: 12, h: 20 } }); // only the CHANGED element; math + mrow absent
    await unmount(app as never);
  });

  it('element keys: stable AST path keys plus semantic keys, surviving the per-change rebuild', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    click(target.querySelector('button[data-case-id="K-18"]') as HTMLButtonElement); // x + 12/34 + y — v2: expr cells [0]=x [1]='+' [2]=frac [3]=y
    const keys1 = [...elementKeys(app.getController()!.getRendered()!).values()];
    expect(keys1).toContain('math');
    expect(keys1).toContain('[]');
    expect(keys1).toContain('[0]');
    expect(keys1).toContain('[1]'); // the '+' glyph CELL is a uid node with a path key in v2…
    expect(keys1).toContain('[2]');
    expect(keys1).toContain('[2,"num"]');
    expect(keys1).toContain('[2,"den"]');
    expect(keys1).toContain('[3]');
    expect(keys1.some((k) => k.startsWith('sep:'))).toBe(false); // …not a sep: key — only fn commas remain separators
    // a tree change rebuilds the whole MathML (fresh uids) — the unchanged prefix paths keep their keys
    press(editor, 'z'); // splices a sym cell at the seed seam (row [] #2) → the frac shifts to cell 3
    const keys2 = [...elementKeys(app.getController()!.getRendered()!).values()];
    for (const k of ['math', '[]', '[0]', '[1]']) {
      expect(keys2).toContain(k);
    }
    expect(keys2).toContain('[3,"num"]'); // the frac's slots moved WITH their cell
    expect(keys2).toContain('[3,"den"]');
    await unmount(app as never);
  });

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

describe('test logger — step inspector + capture semantics on the continuous session (re-pinned 2026-12-14 chunk G: no load/unload/name-input UI — the step list is the live session; keydown-only capture; stop-time naming via the recorder API)', () => {
  it('naming at stop (recorder API — no name input on the surface): the stopped record takes the name passed at stop time verbatim; empty → empty title with the timestamp kept', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;

    // (1) stop with "X" → titled "X"
    startRecording(app, 'draft X');
    press(editor, '5');
    stopRecording(app, 'X');
    expect(rec.listRecordings()[0].title).toBe('X');

    // (2) the stop-time name wins over the start draft; the timestamp stays
    startRecording(app, 'A');
    press(editor, '6');
    const liveId = rec.currentRecording()!.id;
    const createdAt = rec.currentRecording()!.createdAt;
    stopRecording(app, 'B');
    const second = rec.getRecording(liveId)!;
    expect(second.title).toBe('B');
    expect(second.createdAt).toBe(createdAt); // the timestamp stays

    // (3) empty name at stop → empty title (timestamp kept)
    startRecording(app, 'draft');
    press(editor, '7');
    const live3 = rec.currentRecording()!;
    stopRecording(app, '');
    const third = rec.getRecording(live3.id)!;
    expect(third.title).toBe('');
    expect(third.createdAt).toBe(live3.createdAt);
    await unmount(app as never);
  });

  it('input isolation: keystrokes typed into a flag’s comment box (outside the editor container) produce ZERO session steps — and the blur onto it logs NO commit anchor (focus moves inside the logger panel are not edits)', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    press(editor, '5');
    const ses = rec.continuousSession()!;
    expect(ses.entries.length).toBe(2);
    rec.flag('iso');
    await waitFor(() => target.querySelector('textarea[data-flag-comment]') !== null);
    const ta = target.querySelector('textarea[data-flag-comment]') as HTMLTextAreaElement;
    ta.focus(); // blurs the editor — but focus stays inside the logger panel → no commit anchor
    await tick();
    expect(ses.entries.length).toBe(2); // the blur added nothing
    expect(ses.entries.some((e) => e.input.kind === 'commit')).toBe(false);
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
    ta.dispatchEvent(new KeyboardEvent('keyup', { key: 'x', bubbles: true, cancelable: true }));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true, cancelable: true }));
    await tick();
    expect(ses.entries.length).toBe(2); // nothing logged
    expect(JSON.stringify(ses.entries)).not.toContain('"key":"x"');
    await unmount(app as never);
  });

  it('STEP-CLICK loads the recorded state INTO the editor (view-only, locked) on the SESSION step list: clicking an old step re-seeds the editor via resolveAt (zero-diff steps walk up per channel) and appends NO entry; while locked, keys/clicks are swallowed at capture (nothing applied, nothing logged) and the flag chord flags the VIEWED step; clicking a flag row scrolls to + highlights its step; jump-to-HEAD restores HEAD structure + caret, focuses the editor, appends no step — then typing appends one', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const ses = rec.continuousSession()!;
    press(editor, '5'); // e1: ast expr[num 5], caret token[0]@1
    press(editor, '0'); // e2: ast expr[num 50], caret token[0]@2
    press(editor, 'ArrowLeft'); // e3: caret-only — zero ast/mathml diff (the walk-up case)
    await tick();
    const entries = ses.entries;
    expect(entries.length).toBe(4);
    expect(entries[3].ast).toBeUndefined();
    expect(entries[3].mathml).toBeUndefined();

    // click step 1 (an old step, expr[num 5], caret token[0]@1) → the EDITOR
    // re-seeds to the recorded state (walk-up: the mn comes from e1) and locks;
    // the click itself (with the row taking focus first, browser-like) appends NO entry
    const contBefore = ses.entries.length;
    const row1 = target.querySelector('button[data-entry-seq="1"]') as HTMLButtonElement;
    row1.focus();
    click(row1);
    await tick();
    expect(ses.entries.length).toBe(contBefore); // no phantom commit step
    let st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } }); // the viewed state, not live 50
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(editor.querySelector('mn')!.textContent).toBe('5'); // the editor itself renders the recorded MathML
    expect(editor.classList.contains('input-locked')).toBe(true); // old step viewed → locked
    expect(row1.classList.contains('viewing')).toBe(true);
    expect(target.querySelector('[data-input-lock]')).not.toBeNull();
    expect(target.querySelector('button[data-jump-head]')).not.toBeNull();

    // locked: a keydown on the editor is swallowed at document capture — no state
    // change, no session entry
    const keyEv = new KeyboardEvent('keydown', { key: '7', bubbles: true, cancelable: true });
    editor.dispatchEvent(keyEv);
    await tick();
    expect(keyEv.defaultPrevented).toBe(true);
    st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } }); // the viewed state is untouched
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(rec.continuousSession()!.entries.length).toBe(contBefore);
    // a click inside the editor is swallowed too
    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    editor.dispatchEvent(clickEv);
    await tick();
    expect(clickEv.defaultPrevented).toBe(true);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });

    // the flag chord still fires while locked (document-level, ahead of the
    // guard) — and flags the VIEWED step (flagging an old step after the fact)
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    const flags = rec.listFlags();
    expect(flags.length).toBe(1);
    expect(flags[0].seq).toBe(1); // the inspected step, not HEAD
    // one flag per step: the chord again on the same step adds NO duplicate
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    expect(rec.listFlags().length).toBe(1);
    // the flagged step carries the "flagged" pill in the step list
    await tick();
    expect(target.querySelector('button[data-entry-seq="1"] [data-flagged="1"]')).not.toBeNull();
    expect(target.querySelector('button[data-entry-seq="2"] [data-flagged]')).toBeNull();

    // clicking the flag row loads the flagged state into the editor (already
    // viewed) and highlights the matching step row (scroll-to is a no-op in jsdom)
    await waitFor(() => target.querySelector(`li[data-flag-open="${flags[0].id}"]`) !== null);
    click(target.querySelector(`li[data-flag-open="${flags[0].id}"]`) as HTMLElement);
    await tick();
    expect(row1.classList.contains('flag-target')).toBe(true);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    expect(editor.classList.contains('input-locked')).toBe(true);

    // jump to HEAD → restores the HEAD snapshot + caret into the editor, focuses
    // it, lifts the lock — and appends NO step itself
    click(target.querySelector('button[data-jump-head]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(target.querySelector('button[data-jump-head]')).toBeNull(); // HEAD viewed → no lock UI
    expect(document.activeElement).toBe(editor); // the editor is focused
    st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } }); // HEAD structure
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 1 }); // HEAD caret (after the ArrowLeft)
    expect(rec.continuousSession()!.entries.length).toBe(contBefore); // the jump logged nothing
    expect(target.querySelector('button[data-entry-seq="3"]')!.classList.contains('viewing')).toBe(true);

    // typing works again and appends a session step — and the lock STAYS off:
    // one more input after jump-to-HEAD must not re-lock (the viewed seq is not
    // re-compared against the moving HEAD)
    press(editor, '7'); // caret token[0]@1 in 50 → 570
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 570 }] } });
    expect(rec.continuousSession()!.entries.length).toBe(contBefore + 1);
    expect(editor.classList.contains('input-locked')).toBe(false);
    press(editor, '8'); // caret token[0]@2 in 570 → 5780, still unlocked
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5780 }] } });
    expect(rec.continuousSession()!.entries.length).toBe(contBefore + 2);
    await unmount(app as never);
  });

  it('KEYDOWN-ONLY capture: keyup events produce no entries; a bare Shift press is no step; Shift+Home is ONE Home entry carrying the shift flag', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    startRecording(app, 'keys');
    press(editor, '5');
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: '5', bubbles: true, cancelable: true }));
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true, cancelable: true }));
    let entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(2); // baseline + the one keydown — the keyups added nothing
    expect(entries.some((e) => e.input.kind === 'key' && e.input.type === 'keyup')).toBe(false);

    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true, cancelable: true }));
    entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(2); // a bare modifier keydown is no step of its own

    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', code: 'Home', shiftKey: true, bubbles: true, cancelable: true }));
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Home', code: 'Home', shiftKey: true, bubbles: true, cancelable: true }));
    entries = rec.currentRecording()!.entries;
    expect(entries.length).toBe(3); // exactly ONE entry for Shift+Home
    expect(entries[2].input).toEqual({ kind: 'key', type: 'keydown', key: 'Home', code: 'Home', mods: 'S' });
    await unmount(app as never);
  });

  it('persisted recordings with keyup steps keep their format — importing the exported file lands a pre-flagged ROW (no expandable window); clicking it loads the imported state into the editor (locked), and resolveAt still walks the legacy log', async () => {
    const baseline: TestEntry = {
      seq: 0,
      t: 1,
      input: { kind: 'record-start' },
      caret: { kind: 'empty' },
      caretRect: { x: 0, y: 0, w: 2, h: 0 },
      ast: { v: 2, root: null },
      mathml: '',
      rects: { math: { x: 0, y: 0, w: 100, h: 20 } },
      styles: { math: { display: 'block' } },
    };
    const keyupEntry: TestEntry = {
      seq: 1,
      t: 2,
      input: { kind: 'key', type: 'keyup', key: '5', code: 'Digit5', mods: '' },
      caret: { kind: 'token', path: [], index: 1 },
      ast: { v: 2, root: { type: 'num', value: 5 } },
      mathml: '<math><mn>5</mn></math>',
    };
    const legacy: StoredRecording = {
      id: 'rec-legacy',
      title: 'legacy keyup log',
      createdAt: '2026-11-10T10:00:00.000Z',
      updatedAt: '2026-11-10T10:00:00.000Z',
      paintGeometry: false,
      entries: [baseline, keyupEntry],
      comments: {},
    };
    localStorage.setItem(STORAGE_KEY, serializeStorage({ version: LOG_VERSION, recordings: [legacy] }));
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    const rec = app.getRecorder()!;
    const stored = rec.getRecording('rec-legacy')!;
    const res = resolveAt(stored.entries, 1);
    expect(res.ast).toEqual({ v: 2, root: { type: 'num', value: 5 } });
    expect(res.caret).toEqual({ kind: 'token', path: [], index: 1 });
    // import the exported bug file → a pre-flagged ROW (no expandable window);
    // clicking it loads the imported state into the editor, view-only (locked)
    rec.importLogFile(rec.exportOne('rec-legacy')!);
    await waitFor(() => target.querySelector('li[data-imported-id]') !== null);
    const imp = rec.listImported()[0];
    const rowText = target.querySelector(`li[data-imported-id="${imp.flag.id}"]`)!.textContent ?? '';
    expect(rowText).toContain('imported legacy keyup log');
    expect(target.querySelector('ol[data-imported-window]')).toBeNull(); // no expandable window
    click(target.querySelector(`li[data-imported-open="${imp.flag.id}"]`) as HTMLElement);
    await tick();
    // the imported flag sits on the recording's LAST seq (pre-flagged end
    // state) → the editor shows that state, locked
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(target.querySelector('[data-input-lock]')).not.toBeNull();
    const impSt = app.getController()!.getState();
    expect(envelopeOf(impSt)).toEqual({ v: 2, root: { type: 'num', value: 5 } });
    expect(impSt.caret).toEqual({ kind: 'token', path: [], index: 1 });
    // the keyup step itself is still intact in the imported log (no migration)
    const res1 = resolveAt(imp.recording.entries, 1);
    expect(res1.ast).toEqual({ v: 2, root: { type: 'num', value: 5 } });
    expect(inputSummary(imp.recording.entries[1].input)).toContain('keyup "5"');
    await unmount(app as never);
  });

});
