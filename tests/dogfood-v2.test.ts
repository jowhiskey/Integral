// @vitest-environment jsdom
// Dogfood loop v2 (task ddb22f92, 2026-12-14) — chunk A pins: the continuous
// dev-only emitter (always-on session behind import.meta.env.DEV, buffered
// in-page, flushed batched/async to the dev-server sink — serialization only
// inside the flush callback), replay anchors (session-open / commit / case-load
// full snapshots), flags, import-as-pre-flagged-windows, and the batch schema.
// Later chunks add: flag hotkey + inbox UI, input-lock inspector, triage, noop
// classification.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

import App from '../demo/App.svelte';
import { INGEST_URL, type Recorder } from '../demo/recorder.js';
import {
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

interface AppExports {
  getActiveCaseId(): string | null;
  getController(): EditorController | null;
  getRecorder(): Recorder | null;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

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
    expect(base.ast).toEqual({ v: 1, root: null });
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
    expect(e1.ast).toEqual({ v: 1, root: { type: 'num', value: 5 } });
    expect(ses.entries[2].ast).toEqual({ v: 1, root: { type: 'num', value: 50 } });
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
    expect(last.ast).toEqual({ v: 1, root: { type: 'num', value: 5 } }); // full snapshot present
    expect(last.rects).toBeDefined();
    rec.recordCommit(); // no state change since — a plain diff would carry NO ast
    last = ses.entries[ses.entries.length - 1];
    expect(last.input).toEqual({ kind: 'commit' });
    expect(last.ast).toEqual({ v: 1, root: { type: 'num', value: 5 } }); // anchor: still full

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
    // make a manual recording and export it as a bug file
    const ti = target.querySelector('input[data-title]') as HTMLInputElement;
    ti.value = 'old bug';
    ti.dispatchEvent(new Event('input', { bubbles: true }));
    click(target.querySelector('button[data-record]') as HTMLButtonElement);
    press(editor, '5');
    press(editor, '0');
    click(target.querySelector('button[data-record]') as HTMLButtonElement); // stop
    const id = rec.listRecordings()[0].id;
    const bugText = rec.exportOne(id)!;
    const clusterText = rec.exportAll();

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

    rec.importLogFile(clusterText);
    expect(rec.listImported().length).toBe(2);
    await unmount(app as never);
  });

  it('schema: parseBatch rejects junk; recordingsFromLogFile reads bug + cluster; inputSummary covers the new kinds', () => {
    expect(() => parseBatch('{"nope":true}')).toThrow();
    expect(() => parseBatch('not json')).toThrow();
    expect(parseBatch(JSON.stringify({ sessionId: 's', flushedAt: 't', entries: [], flags: [] })).sessionId).toBe('s');
    const bug = JSON.stringify({ format: 'integral-testlog', version: 1, kind: 'bug', id: 'r1', title: 't', recordedAt: '2026-12-13T00:00:00.000Z', entries: [{ seq: 0, t: 1, input: { kind: 'record-start' } }] });
    const recs = recordingsFromLogFile(bug);
    expect(recs.length).toBe(1);
    expect(recs[0].id).toBe('r1');
    expect(recs[0].entries.length).toBe(1);
    const pf = preflaggedWindow(recs[0], '2026-12-14T00:00:00.000Z');
    expect(pf.seq).toBe(0);
    expect(pf.window).toEqual({ before: 1, after: 0 });
    expect(inputSummary({ kind: 'session-open' })).toBe('session open');
    expect(inputSummary({ kind: 'commit' })).toBe('commit');
  });
});
