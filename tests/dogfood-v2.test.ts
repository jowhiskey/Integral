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

    // a near-miss chord (Ctrl without Alt) does not flag
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(rec.listFlags().length).toBe(1);
    await unmount(app as never);
    void target;
  });

  it('flag inbox: the flag-now button flags; the row shows the step; expanding shows the sliced incident window; title/comment edits persist', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    press(editor, '5');
    press(editor, '0');
    expect(ses.entries.length).toBe(3);

    expect(target.querySelector('[data-flag-inbox]')).not.toBeNull(); // dev session on → inbox visible
    click(target.querySelector('button[data-flag-now]') as HTMLButtonElement);
    const f = rec.listFlags()[0];
    expect(f).toBeDefined();
    await waitFor(() => target.querySelector(`li[data-flag-id="${f.id}"]`) !== null);
    const rowText = target.querySelector(`li[data-flag-id="${f.id}"]`)!.textContent ?? '';
    expect(rowText).toContain(`#${f.seq}`);
    expect(rowText).toContain('keydown "0"'); // inputSummary of the flagged step
    expect(target.querySelector('[data-flag-inbox]')!.textContent).toContain('flag inbox (1)');

    // expand → the incident window (default 20/20 clamped to the 3-entry log)
    click(target.querySelector(`button[data-flag-open="${f.id}"]`) as HTMLButtonElement);
    await waitFor(() => target.querySelector(`ol[data-flag-window="${f.id}"]`) !== null);
    const winRows = target.querySelectorAll(`ol[data-flag-window="${f.id}"] li[data-flag-entry-seq]`);
    expect(winRows.length).toBe(3);
    expect(winRows[0].getAttribute('data-flag-entry-seq')).toBe('0');
    expect(winRows[2].getAttribute('data-flag-entry-seq')).toBe('2');

    // title + comment edits land on the flag (re-sent to the sink on flush)
    const ti = target.querySelector(`input[data-flag-title="${f.id}"]`) as HTMLInputElement;
    ti.value = 'caret bug';
    ti.dispatchEvent(new Event('change', { bubbles: true }));
    const ta = target.querySelector(`textarea[data-flag-comment="${f.id}"]`) as HTMLTextAreaElement;
    ta.value = 'weird jump';
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => rec.listFlags()[0].title === 'caret bug');
    expect(rec.listFlags()[0].comment).toBe('weird jump');
    await rec.flushNow();
    await unmount(app as never);
  });

  it('import: the file input loads an old export as a pre-flagged window shown in the inbox (whole recording = the window)', async () => {
    const { target, app } = mountApp();
    await tick();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const bugText = JSON.stringify({
      format: 'integral-testlog',
      version: 1,
      kind: 'bug',
      id: 'r9',
      title: 'old bug',
      recordedAt: '2026-12-13T00:00:00.000Z',
      entries: [
        { seq: 0, t: 1, input: { kind: 'record-start' } },
        { seq: 1, t: 2, input: { kind: 'key', type: 'keydown', key: '5', code: 'Digit5', mods: '' } },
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
    const rowText = target.querySelector(`li[data-imported-id="${imp.flag.id}"]`)!.textContent ?? '';
    expect(rowText).toContain('imported old bug');
    expect(target.querySelector('[data-flag-inbox]')!.textContent).toContain('flag inbox (1)');

    click(target.querySelector(`button[data-imported-open="${imp.flag.id}"]`) as HTMLButtonElement);
    await waitFor(() => target.querySelector(`ol[data-imported-window="${imp.flag.id}"]`) !== null);
    const rows = target.querySelectorAll(`ol[data-imported-window="${imp.flag.id}"] li[data-imported-entry-seq]`);
    expect(rows.length).toBe(2); // pre-flagged window = the whole recording
    await unmount(app as never);
  });
});

describe('dogfood v2 chunk D — step inspector: snapshot-only review + input lock + jump-to-HEAD', () => {
  /** Record a two-key session, stop, load it — the entries panel shows its steps. */
  async function recordAndLoad(target: HTMLElement, app: AppExports, title: string): Promise<string> {
    const editor = editorOf(target);
    const rec = app.getRecorder()!;
    const ti = target.querySelector('input[data-title]') as HTMLInputElement;
    ti.value = title;
    ti.dispatchEvent(new Event('input', { bubbles: true }));
    click(target.querySelector('button[data-record]') as HTMLButtonElement);
    press(editor, '5');
    press(editor, '0');
    click(target.querySelector('button[data-record]') as HTMLButtonElement); // stop
    await tick(); // let the recordings list render the new row
    const id = rec.listRecordings()[0].id;
    click(target.querySelector(`button[data-rec-open="${id}"]`) as HTMLButtonElement); // load → panel + closing state
    await tick();
    return id;
  }

  it('while an old step is expanded the editor is input-locked: keys/clicks are swallowed before recorder + controller (no entries, no state change), recordAction buttons no-op, the flag chord still flags, and jump-to-HEAD lifts the lock', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    const ses = rec.continuousSession()!;
    await recordAndLoad(target, app, 'inspect me');
    // closing state restored by the load: num 50, caret token@2
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 50 } });

    // expand step 1 (an old step) → locked
    click(target.querySelector('button[data-entry-seq="1"]') as HTMLButtonElement);
    await waitFor(() => target.querySelector('[data-entry-detail="1"]') !== null);
    expect(editor.classList.contains('input-locked')).toBe(true);
    expect(target.querySelector('[data-input-lock]')).not.toBeNull();
    expect(target.querySelector('button[data-jump-head]')).not.toBeNull();
    // the preview shows the step-1 snapshot (num 5); the live editor does not change
    const detail = target.querySelector('[data-entry-detail="1"]') as HTMLElement;
    expect(detail.querySelector('.log-preview math mn')!.textContent).toBe('5');
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 50 } });

    // locked: keydown + click aimed at the editor are swallowed at document capture
    const contBefore = ses.entries.length;
    const keyEv = new KeyboardEvent('keydown', { key: '7', bubbles: true, cancelable: true });
    editor.dispatchEvent(keyEv);
    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    editor.dispatchEvent(clickEv);
    await tick();
    expect(keyEv.defaultPrevented).toBe(true);
    expect(clickEv.defaultPrevented).toBe(true);
    expect(ses.entries.length).toBe(contBefore); // nothing logged
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 50 } });
    // a programmatic editor action (recordAction) no-ops while locked — no unlogged state jump
    click(target.querySelector('button[data-insert-root]') as HTMLButtonElement);
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 50 } });
    expect(ses.entries.length).toBe(contBefore);
    // the flag chord still fires while locked (document-level, ahead of the guard)
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    expect(rec.listFlags().length).toBe(1);

    // jump to HEAD → the lock lifts; typing lands again (cont entry + live change)
    click(target.querySelector('button[data-jump-head]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(target.querySelector('button[data-jump-head]')).toBeNull();
    press(editor, '7'); // caret token@2 (end of 50) → 507
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 507 } });
    expect(ses.entries.length).toBe(contBefore + 1);
    await unmount(app as never);
  });

  it('HEAD itself is not an old step (no lock); collapsing the expanded step lifts the lock too', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    await recordAndLoad(target, app, 'head test');

    // expand HEAD (the last step) → no lock, input flows
    click(target.querySelector('button[data-entry-seq="2"]') as HTMLButtonElement);
    await waitFor(() => target.querySelector('[data-entry-detail="2"]') !== null);
    expect(editor.classList.contains('input-locked')).toBe(false);
    expect(target.querySelector('button[data-jump-head]')).toBeNull();
    press(editor, '7'); // caret token@2 (end of 50) → 507
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 507 } });

    // expand an old step → locked; click the same step again (collapse) → unlocked
    click(target.querySelector('button[data-entry-seq="1"]') as HTMLButtonElement);
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(true);
    click(target.querySelector('button[data-entry-seq="1"]') as HTMLButtonElement); // toggle off
    await tick();
    expect(editor.classList.contains('input-locked')).toBe(false);
    press(editor, '8'); // caret token@3 (end of 507) → 5078
    await tick();
    expect(envelopeOf(app.getController()!.getState())).toEqual({ v: 1, root: { type: 'num', value: 5078 } });
    await unmount(app as never);
  });
});

describe('dogfood v2 chunk F — engine noop classification in the demo (pill + auto-flag + entry tag)', () => {
  /** add[5, x^2] — the pow base token's right edge rejects `+` at the contract gate. */
  const addPowEnvelope = {
    v: 1,
    root: {
      type: 'op',
      op: 'add',
      args: [
        { type: 'num', value: 5 },
        { type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } },
      ],
    },
  } as const;

  it('gate no-op (`+` at the pow base flank): pill with the gate code, the entry is tagged, and an auto-flag lands on exactly that seq', async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    const mock = mockFetch(rec);
    app.getController()!.reset(addPowEnvelope, { kind: 'token', path: [1, 'base'], index: 1 });
    press(editor, '+');
    const ses = rec.continuousSession()!;
    const entry = ses.entries[ses.entries.length - 1];
    expect((entry.input as { key?: string }).key).toBe('+');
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

  it('silent no-op (ArrowLeft on the empty formula): entry tagged silent, auto-flag, and NO pill', async () => {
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
    const flags = rec.listFlags();
    expect(flags.length).toBe(1);
    expect(flags[0].seq).toBe(entry.seq);
    expect(flags[0].comment).toBe('auto-noop silent');
    await tick();
    expect(target.querySelector('[data-noop-pill]')).toBeNull(); // silent: auto-flag only
    await rec.flushNow();
    const sentEntries = mock.calls.flatMap((c) => parseBatch(c.body).entries);
    expect(sentEntries.some((e) => e.noop?.cls === 'silent')).toBe(true);
    await unmount(app as never);
  });

  it('rule no-op (typing past the depth budget): pill with the rule id, entries tagged, but NO auto-flag (rule rejections stay pill-only)', { timeout: 30000 }, async () => {
    const { target, app } = mountApp();
    await tick();
    const editor = editorOf(target);
    editor.focus();
    const rec = app.getRecorder()!;
    mockFetch(rec);
    for (let i = 0; i < 130; i += 1) press(editor, '(');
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
    expect(last.ast).toEqual({ v: 1, root: { type: 'num', value: 5 } });
    await tick();
    expect(target.querySelector('[data-noop-pill]')).toBeNull();
    await unmount(app as never);
  });
});
