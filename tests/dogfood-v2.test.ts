// @vitest-environment jsdom
// Dogfood loop v2 (task ddb22f92, 2026-12-14) — chunk A pins: the continuous
// dev-only emitter (always-on session behind import.meta.env.DEV, buffered
// in-page, flushed batched/async to the dev-server sink — serialization only
// inside the flush callback), replay anchors (session-open / commit / case-load
// full snapshots), flags, import-as-pre-flagged-windows, and the batch schema.
// Chunk C: flag hotkey (Ctrl+Alt+F) + flag inbox UI. Chunk D: step inspector —
// snapshot-only review + input lock + jump-to-HEAD. Chunk E: triage pipeline
// (scripts/). Chunk F: engine noop classification (src/engine/noop.ts) wired
// into the demo — pill + auto-flag on gate/silent + the entry noop tag.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

import App from '../demo/App.svelte';
import { INGEST_URL, Recorder } from '../demo/recorder.js';
import {
  LOG_VERSION,
  parseBatch,
  recordingsFromLogFile,
  preflaggedWindow,
  sliceWindow,
  windowEntries,
  inputSummary,
  type Flag,
  type TestEntry,
} from '../demo/logger-core.js';
import type { EditorController } from '../src/editor/index.js';
import { envelopeOf } from '../src/engine/index.js';

interface AppExports {
  getActiveCaseId(): string | null;
  getController(): EditorController | null;
  getRecorder(): Recorder | null;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Poll (with a tick between tries) until `cond` holds — Svelte flushes are
 *  macro-task based, so a single tick can fire before the flush lands. */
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

interface FetchMock {
  (url: string, init: { method: string; headers: Record<string, string>; body: string }): Promise<{ ok: boolean; status: number }>;
  calls: { url: string; body: string }[];
  ok: boolean;
}

/** Install a controllable fetch mock on the app's recorder. */
function mockFetch(rec: Recorder): FetchMock {
  const mock = ((url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    mock.calls.push({ url, body: init.body });
    return Promise.resolve({ ok: mock.ok, status: mock.ok ? 204 : 500 });
  }) as FetchMock;
  mock.calls = [];
  mock.ok = true;
  rec.fetchFn = mock;
  return mock;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dogfood v2 chunk A — continuous session (dev emitter)', () => {
  it('starts on mount in dev (import.meta.env.DEV): seq 0 is a FULL session-open baseline; manual recording stays off', async () => {
    const { target, app } = mountApp();
    await tick();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    expect(rec.isRecording()).toBe(false); // manual Record untouched
    const ses = rec.continuousSession()!;
    expect(ses).not.toBeNull();
    expect(ses.id).toMatch(/^ses-/);
    expect(ses.entries.length).toBe(1);
    const base = ses.entries[0];
    expect(base.seq).toBe(0);
    expect(base.input).toEqual({ kind: 'session-open' });
    // full baseline: every field present
    expect(base.ast).toEqual({ v: 2, root: null });
    expect(base.caret).toEqual({ kind: 'empty' });
    expect(base.rects).toHaveProperty('math');
    expect(base.styles).toHaveProperty('math');
    expect(base.mathml).toBe('');
    await unmount(app as never);
    void target;
  });

  it('every key appends one diff entry synchronously; the flush is batched/async — fetch fires only on flushNow, with a schema-stable batch', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '5');
    press(editor, '0');
    // synchronous per-input entries (bubble flush), no fetch on the keypress path
    expect(ses.entries.length).toBe(3); // baseline + 2 keys
    expect(mock.calls.length).toBe(0);
    const e1 = ses.entries[1];
    expect(e1.input).toMatchObject({ kind: 'key', key: '5' });
    expect(e1.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    expect(ses.entries[2].ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    expect(ses.entries[2].rects).toBeUndefined(); // diff rule holds on the session too

    await rec.flushNow();
    expect(mock.calls.length).toBe(1);
    expect(mock.calls[0].url).toBe(INGEST_URL);
    const batch = parseBatch(mock.calls[0].body);
    expect(batch.sessionId).toBe(ses.id);
    expect(batch.entries.length).toBe(3);
    expect(batch.entries[0].input).toEqual({ kind: 'session-open' });
    expect(batch.flags).toEqual([]);
    // acknowledged → outbox drained: a second flush sends nothing
    await rec.flushNow();
    expect(mock.calls.length).toBe(1);
    await unmount(app as never);
  });

  it('unmount destroys the recorder (parent listeners, pagehide beacon, flush/safety timers — no leak)', async () => {
    const destroySpy = vi.spyOn(Recorder.prototype, 'destroy');
    const { target, app } = mountApp();
    await tick();
    expect(destroySpy).not.toHaveBeenCalled();
    await unmount(app as never);
    expect(destroySpy).toHaveBeenCalled();
    destroySpy.mockRestore();
    void target;
  });

  it('a click whose handler stops propagation inside the editor (the suggestion band) still gets its OWN entry — the next input is not swallowed into it', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    // 'mm' opens the suggestion band (several matches — a band click opens the
    // box, changing no engine state)
    press(editor, 'm');
    press(editor, 'm');
    await tick();
    const band = editor.querySelector('.integral-suggest-band') as HTMLElement;
    expect(band).not.toBeNull();
    click(band); // the controller's band click handler stops propagation — no bubble flush
    await tick(); // the capture-side safety flush lands the click entry (macrotask, ahead of any next input)
    press(editor, '1');
    // every input is its own entry: baseline + m + m + click + '1'
    expect(ses.entries.length).toBe(5);
    const clickEntry = ses.entries[3];
    expect(clickEntry.input).toMatchObject({ kind: 'click' });
    // the click entry sampled at CLICK time: the box-open changes no engine
    // state — a header-only entry, with NO trace of the later '1'
    expect(clickEntry.ast).toBeUndefined();
    const keyEntry = ses.entries[4];
    expect(keyEntry.input).toMatchObject({ kind: 'key', key: '1' });
    expect(keyEntry.ast).toBeDefined();
    await unmount(app as never);
  });

  it('a failed flush keeps the batch buffered (retried on the next flush); the batch-size threshold flushes immediately without flushNow', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    const ses = rec.continuousSession()!;
    mock.ok = false;
    press(editor, '5');
    await rec.flushNow();
    expect(mock.calls.length).toBe(1); // attempted
    mock.ok = true;
    await rec.flushNow(); // retry carries the same entries
    expect(mock.calls.length).toBe(2);
    const retried = parseBatch(mock.calls[1].body);
    expect(retried.entries.map((e) => e.seq)).toEqual([0, 1]); // nothing lost, nothing duplicated
    expect(ses.entries.length).toBe(2);

    // batch-size immediate flush: 50 more keys → a fetch fires synchronously, no flushNow
    const before = mock.calls.length;
    for (let i = 0; i < 50; i += 1) press(editor, '1');
    expect(mock.calls.length).toBeGreaterThan(before);
    await rec.flushNow();
    await unmount(app as never);
  });

  it('replay anchors: recordCommit logs a FULL-snapshot commit entry (even with no state change); a case load is a full-snapshot load op', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '5');
    rec.recordCommit();
    let last = ses.entries[ses.entries.length - 1];
    expect(last.input).toEqual({ kind: 'commit' });
    expect(last.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } }); // full snapshot present
    expect(last.rects).toBeDefined();
    rec.recordCommit(); // no state change since — a plain diff would carry NO ast
    last = ses.entries[ses.entries.length - 1];
    expect(last.input).toEqual({ kind: 'commit' });
    expect(last.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } }); // anchor: still full

    // case-load anchor: loading the SAME case twice — the second load changes
    // nothing, so only a full-snapshot anchor carries ast
    click(target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement);
    click(target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement);
    const loads = ses.entries.filter((e) => e.input.kind === 'case-load');
    expect(loads.length).toBe(2);
    expect(loads[0].ast).toBeDefined();
    expect(loads[1].ast).toBeDefined(); // anchor, not a diff
    expect(loads[1].input).toEqual({ kind: 'case-load', caseId: 'K-16' });
    await unmount(app as never);
  });

  it('the engine noop tag rides the in-flight input\'s entry (noteNoop → next flushed entry carries it, then clears)', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    rec.noteNoop({ cls: 'rule', rule: 'not-a-typing-point' });
    press(editor, '5');
    expect(ses.entries[1].noop).toEqual({ cls: 'rule', rule: 'not-a-typing-point' });
    press(editor, '0');
    expect(ses.entries[2].noop).toBeUndefined();
    await unmount(app as never);
  });
});

describe('dogfood v2 chunk A — flags + incident windows + import', () => {
  it('flag() marks the current seq; comment/title edits re-send the flag (append-only sink, dedupe by id last-wins downstream)', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '5');
    press(editor, '0');
    const f = rec.flag('caret jumped weird')!;
    expect(f.seq).toBe(ses.entries.length - 1);
    expect(f.comment).toBe('caret jumped weird');
    expect(rec.listFlags().map((x) => x.id)).toEqual([f.id]);
    rec.setFlagTitle(f.id, 'caret bug');
    rec.setFlagComment(f.id, 'caret jumped weird here');
    const flags = rec.listFlags();
    expect(flags[0].title).toBe('caret bug');
    expect(flags[0].comment).toBe('caret jumped weird here');
    // an explicit seq flags an OLD step after the fact (default stays HEAD);
    // out-of-range seqs clamp to the log
    const fOld = rec.flag('flagged later', 1)!;
    expect(fOld.seq).toBe(1);
    expect(rec.flag('clamp', 999)!.seq).toBe(ses.entries.length - 1);
    await rec.flushNow();
    const sent = mock.calls.flatMap((c) => parseBatch(c.body).flags);
    const forFlag = sent.filter((x) => x.id === f.id);
    expect(forFlag.length).toBe(3); // create + title edit + comment edit, appended
    expect(forFlag[2].comment).toBe('caret jumped weird here');
    expect(forFlag[2].title).toBe('caret bug');
    await unmount(app as never);
  });

  it('sliceWindow: default 20/20 clamped to the log; a flag window override wins; windowEntries returns the contiguous slice', () => {
    const entries = Array.from({ length: 100 }, (_, seq): TestEntry => ({ seq, t: seq, input: { kind: 'key', type: 'keydown', key: 'x', code: 'KeyX', mods: '' } }));
    const mid: Pick<Flag, 'seq' | 'window'> = { seq: 50 };
    expect(sliceWindow(entries.length, mid)).toEqual({ from: 30, to: 70 });
    expect(sliceWindow(entries.length, { seq: 2 })).toEqual({ from: 0, to: 22 });
    expect(sliceWindow(entries.length, { seq: 99 })).toEqual({ from: 79, to: 99 });
    expect(sliceWindow(entries.length, { seq: 100 })).toBeNull(); // outside the log
    const custom: Pick<Flag, 'seq' | 'window'> = { seq: 50, window: { before: 3, after: 1 } };
    expect(sliceWindow(entries.length, custom)).toEqual({ from: 47, to: 51 });
    expect(windowEntries(entries, custom).map((e) => e.seq)).toEqual([47, 48, 49, 50, 51]);
  });

  it('import: an exported bug file lands as ONE pre-flagged window covering the whole log; a cluster file lands one per recording', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    // make a manual recording via the recorder API (no record UI anymore) and export it as a bug file
    rec.startRecording('old bug');
    press(editor, '5');
    press(editor, '0');
    rec.stopRecording('old bug');
    const id = rec.listRecordings()[0].id;
    const bugText = rec.exportOne(id)!;
    // a SECOND recording, so the cluster file carries a distinct recording
    // (importing the same recording id twice must dedupe — see below)
    rec.startRecording('second bug');
    press(editor, '7');
    rec.stopRecording('second bug');
    const clusterText = rec.exportAll();
    expect(JSON.parse(clusterText).recordings.length).toBe(2);

    const imported = rec.importLogFile(bugText);
    expect(imported.length).toBe(1);
    expect(imported[0].entries.length).toBe(3);
    const list = rec.listImported();
    expect(list.length).toBe(1);
    const flag = list[0].flag;
    expect(flag.id).toBe(`${imported[0].id}-imported`);
    expect(flag.title).toBe('old bug');
    // pre-flagged window = the whole recording
    const w = sliceWindow(list[0].recording.entries.length, flag)!;
    expect(w).toEqual({ from: 0, to: 2 });
    expect(windowEntries(list[0].recording.entries, flag).length).toBe(3);

    // a cluster file lands one row per recording — the 'old bug' recording it
    // shares with the bug file is deduped by id, only 'second bug' is new
    rec.importLogFile(clusterText);
    expect(rec.listImported().map((x) => x.flag.title).sort()).toEqual(['old bug', 'second bug']);
    // re-importing the same files adds NOTHING (idempotent by recording id —
    // duplicate pre-flagged ids would break the keyed inbox render)
    rec.importLogFile(bugText);
    rec.importLogFile(clusterText);
    expect(rec.listImported().length).toBe(2);
    expect(new Set(rec.listImported().map((x) => x.flag.id)).size).toBe(2);
    await unmount(app as never);
  });

  it('schema: parseBatch rejects junk; recordingsFromLogFile reads bug + cluster; inputSummary covers the new kinds', () => {
    expect(() => parseBatch('{"nope":true}')).toThrow();
    expect(() => parseBatch('not json')).toThrow();
    expect(parseBatch(JSON.stringify({ sessionId: 's', flushedAt: 't', entries: [], flags: [] })).sessionId).toBe('s');
    const bug = JSON.stringify({ format: 'integral-testlog', version: LOG_VERSION, kind: 'bug', id: 'r1', title: 't', recordedAt: '2026-12-13T00:00:00.000Z', entries: [{ seq: 0, t: 1, input: { kind: 'record-start' } }] });
    const recs = recordingsFromLogFile(bug);
    expect(recs.length).toBe(1);
    expect(recs[0].id).toBe('r1');
    expect(recs[0].entries.length).toBe(1);
    // a v1 testlog blob is rejected at the cutover (no v1 reader — stored v1 data is wiped)
    const bugV1 = JSON.stringify({ format: 'integral-testlog', version: 1, kind: 'bug', id: 'r0', title: 't', recordedAt: '2026-12-13T00:00:00.000Z', entries: [{ seq: 0, t: 1, input: { kind: 'record-start' } }] });
    expect(() => recordingsFromLogFile(bugV1)).toThrow();
    const pf = preflaggedWindow(recs[0], '2026-12-14T00:00:00.000Z');
    expect(pf.seq).toBe(0);
    expect(pf.window).toEqual({ before: 1, after: 0 });
    expect(inputSummary({ kind: 'session-open' })).toBe('session open');
    expect(inputSummary({ kind: 'commit' })).toBe('commit');
  });
});

describe('dogfood v2 chunk C — flag chord (Ctrl+Alt+F) + flag inbox UI', () => {
  it('the chord is a document-capture listener: it flags the current step, and the editor AND the log never see the key', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '5');
    expect(ses.entries.length).toBe(2); // baseline + one key
    const astBefore = JSON.stringify(envelopeOf(app.getController()!.getState()));

    const chord = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    editor.dispatchEvent(chord);
    expect(chord.defaultPrevented).toBe(true); // swallowed at capture
    const flags = rec.listFlags();
    expect(flags.length).toBe(1);
    expect(flags[0].seq).toBe(1); // the step the flag sits on = last entry
    expect(ses.entries.length).toBe(2); // no log entry for the chord itself
    expect(JSON.stringify(envelopeOf(app.getController()!.getState()))).toBe(astBefore); // editor never saw it

    // a near-miss chord (Ctrl without Alt) does not flag (it IS logged as a
    // normal key entry, so HEAD moves to seq 2)
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(rec.listFlags().length).toBe(1);
    expect(ses.entries.length).toBe(3); // the near-miss keystroke was logged
    // one flag per step: flagging the same seq again returns the existing flag
    const fa = rec.flag('x')!;
    const fb = rec.flag('y')!;
    expect(fa.seq).toBe(2);
    expect(fb.id).toBe(fa.id); // no duplicate
    expect(rec.listFlags().length).toBe(2); // seq 1 (chord) + seq 2
    await unmount(app as never);
    void target;
  });

  it('flag inbox: the flag-now button flags HEAD; the row is #seq + key event on the left + comment box on the right (no title input, no expandable window); clicking the row loads the flagged state into the editor and highlights the step; comment edits persist', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '5');
    press(editor, '0');
    expect(ses.entries.length).toBe(3);

    expect(target.querySelector('[data-flag-inbox]')).not.toBeNull(); // dev session on → inbox visible
    click(target.querySelector('button[data-flag-now]') as HTMLButtonElement);
    const f = rec.listFlags()[0];
    expect(f).toBeDefined();
    expect(f.seq).toBe(2); // HEAD at flag time
    await waitFor(() => target.querySelector(`li[data-flag-id="${f.id}"]`) !== null);
    const li = target.querySelector(`li[data-flag-id="${f.id}"]`) as HTMLElement;
    const rowText = li.textContent ?? '';
    expect(rowText).toContain(`#${f.seq}`);
    expect(rowText).toContain('keydown "0"'); // inputSummary of the flagged step
    expect(li.querySelector('textarea[data-flag-comment]')).not.toBeNull(); // comment box on the right
    expect(li.querySelector('input[data-flag-title]')).toBeNull(); // no title input
    expect(li.querySelector('ol[data-flag-window]')).toBeNull(); // no expandable window
    expect(target.querySelector('[data-flag-inbox]')!.textContent).toContain('flag inbox (1)');

    // comment edit lands on the flag (re-sent to the sink on flush)
    const ta = li.querySelector(`textarea[data-flag-comment="${f.id}"]`) as HTMLTextAreaElement;
    ta.value = 'weird jump';
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => rec.listFlags()[0].comment === 'weird jump');
    await rec.flushNow();

    // one more key → the flag is now on an OLD step; clicking the flag row loads
    // that state into the editor (locked) and highlights the step row
    press(editor, 'ArrowLeft'); // e3: caret-only; HEAD = 3, flag seq = 2
    await tick();
    click(target.querySelector(`li[data-flag-open="${f.id}"]`) as HTMLElement);
    await tick();
    const row2 = target.querySelector('button[data-entry-seq="2"]') as HTMLButtonElement;
    expect(row2.classList.contains('flag-target')).toBe(true); // scrolled-to + highlighted
    expect(editor.classList.contains('input-locked')).toBe(true);
    const st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 2 }); // the flagged step's caret
    expect(li.classList.contains('viewing')).toBe(true);
    expect(ses.entries.length).toBe(4); // the row click appended nothing
    // the flagged step carries the "flagged" pill in the step list
    expect(target.querySelector('button[data-entry-seq="2"] [data-flagged="2"]')).not.toBeNull();

    // inbox newest on top: a second flag (at HEAD seq 3) renders as the FIRST row
    const f2 = rec.flag('second')!;
    expect(f2.seq).toBe(3);
    await waitFor(() => target.querySelectorAll('ul.flags > li').length === 2);
    expect(target.querySelector('ul.flags > li')!.getAttribute('data-flag-id')).toBe(f2.id);

    // remove button (below the id/type on the left) deletes the flag: row gone,
    // listFlags shrinks, and the flush re-sends the flag as a deleted tombstone
    click(target.querySelector(`button[data-flag-remove="${f2.id}"]`) as HTMLButtonElement);
    await waitFor(() => target.querySelectorAll('ul.flags > li').length === 1);
    expect(rec.listFlags().map((x) => x.id)).toEqual([f.id]);
    await rec.flushNow();
    const sentFlags = mock.calls.flatMap((c) => parseBatch(c.body).flags);
    expect(sentFlags.some((x) => x.id === f2.id && x.deleted === true)).toBe(true);
    await unmount(app as never);
  });

  it('typing Space/Enter in the comment textarea does NOT activate the row (no focus steal, no state load, nothing logged); Enter/Space on the row itself still opens it', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    press(editor, '5');
    const f = rec.flag('note')!;
    expect(f.seq).toBe(1);
    await waitFor(() => target.querySelector(`li[data-flag-id="${f.id}"]`) !== null);
    const li = target.querySelector(`li[data-flag-id="${f.id}"]`) as HTMLElement;
    const ta = li.querySelector(`textarea[data-flag-comment="${f.id}"]`) as HTMLTextAreaElement;
    ta.focus();
    expect(document.activeElement).toBe(ta);

    // Space inside the comment box must stay there: the row's keydown
    // activation must ignore events coming from the textarea / remove button
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await tick();
    expect(document.activeElement).toBe(ta); // the editor did NOT steal focus
    expect(li.classList.contains('viewing')).toBe(false); // no state load
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(rec.continuousSession()!.entries.length).toBe(2); // baseline + '5', nothing more

    // Enter/Space on the row itself (target = the row, not the textarea) still opens it
    li.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await tick();
    expect(li.classList.contains('viewing')).toBe(true);
    expect(document.activeElement).toBe(editor); // row activation focuses the editor, as designed
    await unmount(app as never);
  });

  it('a viewed (non-live) state paints a STATIC red caret at the recorded position even while the editor is unfocused (old case-browser behavior); jump-to-HEAD returns to the live caret', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    press(editor, '5');
    press(editor, '0'); // HEAD = 2, ast = 50
    const f = rec.flag('note')!;
    expect(f.seq).toBe(2);
    press(editor, 'ArrowLeft'); // HEAD = 3 — the flag's step is now OLD
    await tick();
    await waitFor(() => target.querySelector(`li[data-flag-id="${f.id}"]`) !== null);

    // the static-caret style ships with the controller's injected stylesheet
    expect([...document.head.querySelectorAll('style')].some((s) => (s.textContent ?? '').includes('.integral-caret-static'))).toBe(true);

    // clicking the flag row loads the old state view-only: locked + static caret
    click(target.querySelector(`li[data-flag-open="${f.id}"]`) as HTMLElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(true);
    const caretDiv = editor.querySelector('.integral-caret') as HTMLElement;
    expect(caretDiv.classList.contains('integral-caret-static')).toBe(true);
    expect(caretDiv.style.display).not.toBe('none'); // editor focused by the click

    // focusing the comment box blurs the editor — the static caret STAYS
    const ta = target.querySelector(`textarea[data-flag-comment="${f.id}"]`) as HTMLTextAreaElement;
    ta.focus();
    await tick();
    expect(document.activeElement).toBe(ta);
    expect(caretDiv.classList.contains('integral-caret-static')).toBe(true);
    expect(caretDiv.style.display).not.toBe('none'); // still painted while unfocused

    // jump-to-HEAD re-seeds a LIVE controller: no static class, caret follows focus again
    click(target.querySelector('button[data-jump-head]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(document.activeElement).toBe(editor);
    const liveCaret = editor.querySelector('.integral-caret') as HTMLElement;
    expect(liveCaret.classList.contains('integral-caret-static')).toBe(false);
    expect(liveCaret.style.display).not.toBe('none'); // focused → live caret visible
    await unmount(app as never);
  });

  it('import: the file input loads an old export as a pre-flagged ROW in the inbox (no expandable window); clicking it loads the imported state into the editor, locked', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const bugText = JSON.stringify({
      format: 'integral-testlog',
      version: LOG_VERSION,
      kind: 'bug',
      id: 'r9',
      title: 'old bug',
      recordedAt: '2026-12-13T00:00:00.000Z',
      entries: [
        {
          seq: 0, t: 1, input: { kind: 'record-start' },
          caret: { kind: 'empty' }, caretRect: { x: 0, y: 0, w: 2, h: 16 },
          ast: { v: 2, root: null }, mathml: '',
          rects: { math: { x: 0, y: 0, w: 100, h: 20 } }, styles: { math: { display: 'block' } },
        },
        { seq: 1, t: 2, input: { kind: 'key', type: 'keydown', key: '5', code: 'Digit5', mods: '' }, caret: { kind: 'token', path: [0], index: 1 }, ast: { v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } } },
      ],
    });
    const input = target.querySelector('input[data-import-log]') as HTMLInputElement;
    expect(input).not.toBeNull();
    Object.defineProperty(input, 'files', {
      value: [new File([bugText], 'bug.testlog.json', { type: 'application/json' })],
      configurable: true,
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => rec.listImported().length === 1);
    const imp = rec.listImported()[0];
    expect(imp.flag.title).toBe('old bug');
    await waitFor(() => target.querySelector(`li[data-imported-id="${imp.flag.id}"]`) !== null);
    const li = target.querySelector(`li[data-imported-id="${imp.flag.id}"]`) as HTMLElement;
    expect(li.textContent ?? '').toContain('imported old bug');
    expect(li.querySelector('ol[data-imported-window]')).toBeNull(); // no expandable window
    expect(target.querySelector('[data-flag-inbox]')!.textContent).toContain('flag inbox (1)');

    // clicking the imported row loads the imported recording's state at the flag
    // (the pre-flagged seq = the recording's LAST entry) into the editor — locked, view-only
    click(target.querySelector(`li[data-imported-open="${imp.flag.id}"]`) as HTMLElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(li.classList.contains('viewing')).toBe(true);
    const impSt = app.getController()!.getState();
    expect(envelopeOf(impSt)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } }); // the imported end state
    expect(impSt.caret).toEqual({ kind: 'token', path: [0], index: 1 });
    // jump-to-HEAD returns to the live session state and lifts the lock
    click(target.querySelector('button[data-jump-head]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: null }); // live session baseline (empty)
    expect(document.activeElement).toBe(editor);
    await unmount(app as never);
  });
});

describe('dogfood v2 chunk D — step inspector: click loads the recorded state into the editor (view-only) + input lock + jump-to-HEAD', () => {
  it('while an old step is viewed the editor is input-locked: keys/clicks are swallowed before recorder + controller (no entries, no state change), recordAction buttons no-op, the flag chord flags the VIEWED step, and jump-to-HEAD restores HEAD + caret + focus without appending a step', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    // the session step list is live with no record/stop: baseline + 2 keys render as rows
    press(editor, '5');
    press(editor, '0');
    expect(ses.entries.length).toBe(3);
    await tick();
    expect(target.querySelectorAll('button[data-entry-seq]').length).toBe(3);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });

    // click step 1 (an old step) → the EDITOR loads the step-1 snapshot (expr[num 5],
    // caret token[0]@1) and locks; the click appends no entry (row takes focus first)
    const contBefore = ses.entries.length;
    const row1 = target.querySelector('button[data-entry-seq="1"]') as HTMLButtonElement;
    row1.focus();
    click(row1);
    await tick();
    expect(ses.entries.length).toBe(contBefore); // no phantom commit step
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(row1.classList.contains('viewing')).toBe(true);
    expect(target.querySelector('[data-input-lock]')).not.toBeNull();
    expect(target.querySelector('button[data-jump-head]')).not.toBeNull();
    // the case-grid buttons are VISIBLY inert while locked (disabled, not silently dead)
    expect((target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement).disabled).toBe(true);
    let st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } }); // the viewed state
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 1 });
    expect(editor.querySelector('mn')!.textContent).toBe('5');

    // locked: keydown + click aimed at the editor are swallowed at document capture
    const keyEv = new KeyboardEvent('keydown', { key: '7', bubbles: true, cancelable: true });
    editor.dispatchEvent(keyEv);
    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    editor.dispatchEvent(clickEv);
    await tick();
    expect(keyEv.defaultPrevented).toBe(true);
    expect(clickEv.defaultPrevented).toBe(true);
    expect(ses.entries.length).toBe(contBefore); // nothing logged
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    // a programmatic editor action (recordAction — a case load) no-ops while locked — no unlogged state jump
    click(target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement);
    await tick();
    expect(app.getActiveCaseId()).toBeNull();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    expect(ses.entries.length).toBe(contBefore);
    // the flag chord still fires while locked (document-level, ahead of the guard) — on the VIEWED step
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    expect(rec.listFlags().length).toBe(1);
    expect(rec.listFlags()[0].seq).toBe(1);

    // jump to HEAD → restores HEAD structure + caret, focuses the editor, lifts
    // the lock — and appends NO step itself
    click(target.querySelector('button[data-jump-head]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(target.querySelector('button[data-jump-head]')).toBeNull();
    expect((target.querySelector('button[data-case-id="K-16"]') as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(editor);
    st = app.getController()!.getState();
    expect(envelopeOf(st)).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    expect(st.caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(ses.entries.length).toBe(contBefore); // the jump logged nothing

    // typing lands again (cont entry + live change) — and stays unlocked: the
    // viewed HEAD is not re-compared against the moving HEAD, so the next input
    // does NOT re-lock the editor
    press(editor, '7'); // caret token[0]@2 (end of 50) → 507
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 507 }] } });
    expect(ses.entries.length).toBe(contBefore + 1);
    expect(editor.classList.contains('input-locked')).toBe(false);
    press(editor, '8'); // one more input after jump-to-HEAD → 5078, still unlocked
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5078 }] } });
    expect(ses.entries.length).toBe(contBefore + 2);
    await unmount(app as never);
  });

  it('HEAD itself is not an old step (no lock, editor untouched); clicking the viewed step again restores live HEAD and lifts the lock', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    press(editor, '5');
    press(editor, '0'); // session steps 1 and 2; HEAD = seq 2
    await tick(); // let the step list render the rows

    // click HEAD (the last step) → no lock, the live editor is untouched, input flows
    click(target.querySelector('button[data-entry-seq="2"]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(target.querySelector('button[data-jump-head]')).toBeNull();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }] } });
    press(editor, '7'); // caret token[0]@2 (end of 50) → 507
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 507 }] } });

    // click an old step → locked, editor loads the step-1 state; click it again (collapse) → HEAD restored, unlocked
    const row1 = target.querySelector('button[data-entry-seq="1"]') as HTMLButtonElement;
    click(row1);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    click(row1); // toggle off → back to HEAD
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 507 }] } }); // HEAD = seq 3 now
    expect(app.getController()!.getState().caret).toEqual({ kind: 'token', path: [0], index: 3 });
    press(editor, '8'); // caret token[0]@3 (end of 507) → 5078
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5078 }] } });
    await unmount(app as never);
  });

  it('clicking the HEAD entry while an old step is viewed restores the live HEAD state (not stuck on the old one) — same for a flag row sitting at HEAD', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '1');
    press(editor, '+');
    press(editor, '1'); // HEAD = seq 3, ast = 1+1
    await tick();
    const headAst = JSON.stringify(envelopeOf(app.getController()!.getState()));
    const headCaret = JSON.stringify(app.getController()!.getState().caret);

    // view the "1+" step (seq 2) → locked, editor shows the old state
    click(target.querySelector('button[data-entry-seq="2"]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(JSON.stringify(envelopeOf(app.getController()!.getState()))).not.toBe(headAst);

    // click the HEAD entry (seq 3) → restores HEAD live: unlocked, HEAD ast + caret, typing flows
    click(target.querySelector('button[data-entry-seq="3"]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(JSON.stringify(envelopeOf(app.getController()!.getState()))).toBe(headAst);
    expect(JSON.stringify(app.getController()!.getState().caret)).toBe(headCaret);
    const n = ses.entries.length;
    press(editor, '5');
    await tick();
    expect(ses.entries.length).toBe(n + 1); // a real entry, not swallowed
    expect(editor.classList.contains('input-locked')).toBe(false);
    const headAst2 = JSON.stringify(envelopeOf(app.getController()!.getState()));

    // a flag sitting AT HEAD: view an old step again, then click the flag row → HEAD restored live
    const f = rec.flag('at head')!;
    expect(f.seq).toBe(ses.entries.length - 1);
    click(target.querySelector('button[data-entry-seq="2"]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(true);
    await waitFor(() => target.querySelector(`li[data-flag-open="${f.id}"]`) !== null);
    click(target.querySelector(`li[data-flag-open="${f.id}"]`) as HTMLElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(JSON.stringify(envelopeOf(app.getController()!.getState()))).toBe(headAst2);
    await unmount(app as never);
  });
});

describe('dogfood v2 chunk F — engine noop classification in the demo (pill + auto-flag + entry tag)', () => {
  /** 5 + x+^2 (v2: one flat expr row; the pow's slots hold exprs) — the pow
   *  base expr carries a dangling `+` (one operand unit, legal); a leaf at
   *  its end seam would make the base a multi-unit unfenced expr —
   *  powBaseViolation, rejected at the contract gate. */
  const addPowEnvelope = {
    v: 2,
    root: {
      type: 'expr',
      cells: [
        { type: 'num', value: 5 },
        { type: 'glyph', glyph: '+' },
        {
          type: 'pow',
          base: { type: 'expr', cells: [{ type: 'sym', name: 'x' }, { type: 'glyph', glyph: '+' }] },
          exp: { type: 'expr', cells: [{ type: 'num', value: 2 }] },
        },
      ],
    },
  } as const;

  it('gate no-op (a leaf at the pow base expr’s end seam): pill with the gate code, the entry is tagged, and an auto-flag lands on exactly that seq', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    // caret at the pow base expr's end seam (path [2,'base'] row index 2) — a `5`
    // there would splice a second operand unit into the base → gate rejection
    app.getController()!.reset(addPowEnvelope, { kind: 'row', path: [2, 'base'], index: 2 });
    press(editor, '5');
    const ses = rec.continuousSession()!;
    const entry = ses.entries[ses.entries.length - 1];
    expect((entry.input as { key?: string }).key).toBe('5');
    expect(entry.noop).toEqual({ cls: 'gate', rule: 'contract-rejected' });
    // auto-flag on the continuous session at the tagged entry's seq
    const flags = rec.listFlags();
    expect(flags.length).toBe(1);
    expect(flags[0].seq).toBe(entry.seq);
    expect(flags[0].comment).toBe('auto-noop gate contract-rejected');
    // the transient pill next to the rejection readout
    await waitFor(() => target.querySelector('[data-noop-pill]') !== null);
    const pill = target.querySelector('[data-noop-pill]') as HTMLElement;
    expect(pill.classList.contains('gate')).toBe(true);
    expect(pill.textContent).toContain('gate');
    expect(pill.textContent).toContain('contract-rejected');
    // the flushed batch carries both the tagged entry and the auto-flag
    await rec.flushNow();
    const sentEntries = mock.calls.flatMap((c) => parseBatch(c.body).entries);
    const sentFlags = mock.calls.flatMap((c) => parseBatch(c.body).flags);
    expect(sentEntries.some((e) => e.noop?.cls === 'gate' && e.noop.rule === 'contract-rejected')).toBe(true);
    expect(sentFlags.some((f) => f.comment === 'auto-noop gate contract-rejected' && f.seq === entry.seq)).toBe(true);
    await unmount(app as never);
  });

  it('silent no-op (ArrowLeft on the empty formula): entry tagged silent and shown as a noop badge in the step list — but NO auto-flag (the owner flags silent no-ops manually) and NO pill', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    press(editor, 'ArrowLeft');
    const ses = rec.continuousSession()!;
    const entry = ses.entries[ses.entries.length - 1];
    expect(entry.noop).toEqual({ cls: 'silent' });
    expect(rec.listFlags()).toEqual([]); // silent: tag-only, no inbox entry
    await tick();
    expect(target.querySelector('[data-noop-pill]')).toBeNull(); // silent: no pill
    // the noop badge rides the step row in the log list
    expect(target.querySelector(`button[data-entry-seq="${entry.seq}"] .noop.eng`)!.textContent).toContain('silent');
    await rec.flushNow();
    const sent = mock.calls.flatMap((c) => parseBatch(c.body));
    expect(sent.flatMap((c) => c.entries).some((e) => e.noop?.cls === 'silent')).toBe(true);
    expect(sent.flatMap((c) => c.flags).some((f) => f.comment === 'auto-noop silent')).toBe(false);
    await unmount(app as never);
  });

  it('rule no-op (typing past the depth budget): pill with the rule id, entries tagged, but NO auto-flag (rule rejections stay pill-only)', { timeout: 30000 }, async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    // expr rework: '(' is a plain glyph cell (no auto-close, no fence) and never
    // grows the depth budget — the structure key '/' nests a frac per press, so
    // it is what drives the tree past the fromJSON depth budget now
    for (let i = 0; i < 130; i += 1) press(editor, '/');
    const ses = rec.continuousSession()!;
    const tagged = ses.entries.filter((e) => e.noop !== undefined);
    expect(tagged.length).toBeGreaterThan(0);
    expect(tagged.every((e) => e.noop!.cls === 'rule' && e.noop!.rule === 'validation')).toBe(true);
    expect(rec.listFlags()).toEqual([]); // rule class does not auto-flag
    await waitFor(() => target.querySelector('[data-noop-pill]') !== null);
    const pill = target.querySelector('[data-noop-pill]') as HTMLElement;
    expect(pill.classList.contains('rule')).toBe(true);
    expect(pill.textContent).toContain('rule');
    expect(pill.textContent).toContain('validation');
    await unmount(app as never);
  });

  it('a normal key after no-ops produces a clean entry (no noop tag) and no pill', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    press(editor, 'ArrowLeft'); // silent no-op
    press(editor, '5'); // real insert
    const ses = rec.continuousSession()!;
    const arrow = ses.entries.find((e) => (e.input as { key?: string }).key === 'ArrowLeft')!;
    const last = ses.entries[ses.entries.length - 1];
    expect(arrow.noop).toEqual({ cls: 'silent' });
    expect(last.noop).toBeUndefined();
    expect(last.ast).toEqual({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }] } });
    await tick();
    expect(target.querySelector('[data-noop-pill]')).toBeNull();
    await unmount(app as never);
  });
});
