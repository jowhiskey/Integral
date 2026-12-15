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



});
