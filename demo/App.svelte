<script lang="ts">
  // Demo: the visual-test case browser + the dogfood-loop logger (dev-only).
  //
  // ONE editor (the case editor below): free typing into an empty document by
  // default; clicking a case in the grid loads that case's content INTO this
  // same editor (content replaced, same on-screen surface). No second editor.
  //
  // The test logger (demo/recorder.ts + demo/logger-core.ts) wraps that editor
  // passively as ONE ALWAYS-ON CONTINUOUS SESSION (dev only): seq 0 is the full
  // baseline (input `session-open`); every user action (keydown, click, case
  // load, commit) appends one unified-diff entry — a field appears only when
  // changed. There is NO record/stop UI: the old manual-recording chrome
  // (Record button, name input, paint toggle, saved-recordings list, unload)
  // is gone from the surface — the recorder keeps that API for tests and file
  // imports only. The logger column shows, top to bottom: the live readout
  // line (caret / rejection / transient no-op pill), the FLAG INBOX (Ctrl+Alt+F
  // or "flag now" flags the step currently being viewed — HEAD when none, one
  // flag per step; each row is clickable to view, with a remove button; old
  // exported bug files import as pre-flagged rows), and the SESSION STEP LIST —
  // every step of the continuous session, live, NEWEST ON TOP, flagged steps
  // carry a "flagged" pill, no record/stop needed.
  // Clicking a step or a flag row loads the recorded state at that point INTO
  // THE EDITOR (per-channel walk-up via resolveAt); while an old step (seq <
  // HEAD) or an imported flag is shown, the editor is INPUT-LOCKED (a
  // document-capture guard swallows every key/click/composition event aimed
  // at the editor — nothing applied, nothing logged). Jump-to-HEAD (or
  // clicking the viewed step again) restores the HEAD snapshot + caret into
  // the editor, focuses it, and lifts the lock. Focus moves inside the logger
  // panel never log a commit anchor — view-only clicks append no steps.
  // Annotations live on the flags (comment), not on steps.
  //
  // Capture is KEYDOWN-ONLY: keyup is never captured, and a bare modifier keydown
  // (Shift/Control/Alt/Meta) is no step of its own — its state rides on the next
  // keydown's modifier flags.
  //
  // Below the editor: the stored AST envelope (pretty JSON) + the generated
  // MathML source — both live from the current engine state.
  //
  // Dev-only — not part of the published package.
  import { onDestroy, onMount } from 'svelte';
  import { toMathML, type Envelope } from '../src/ast/index.js';
  import { EditorController } from '../src/editor/index.js';
  import { caretResolvesIn, envelopeOf, setNoopClassifier, type Caret, type EditingState, type NoopEvent } from '../src/engine/index.js';
  import { CATEGORIES, CASES, demoVocabulary, type CatalogCase } from './cases.js';
  import { Recorder } from './recorder.js';
  import {
    deriveMechanicalNoop,
    inputSummary,
    resolveAt,
    type Flag,
    type StoredRecording,
    type TestEntry,
  } from './logger-core.js';

  let caseContainer: HTMLDivElement | undefined = $state();
  let controller: EditorController | null = null;
  let recorder: Recorder | null = null;
  let activeId: string | null = $state(null);
  /** Demo contextual vocabulary (defined names) — drives the variable pills
   *  in the suggestion band/box and the green glyph classification. The names
   *  are the ones the catalog's engineering formulas use. */
  const DEMO_CONTEXTUAL = { names: ['U2', 'uC', 'tau', 'sigma', 'XL', 'XC'] };
  /** Static vocabulary: stock units + the host compound units the engineering
   *  cases use. The unit gate reads the vocabulary it is handed, so the host
   *  names must be listed here. */
  const DEMO_VOCAB = demoVocabulary();
  /** Compact live line (kept from the old readouts, now inside the logger header). */
  let caretText = $state('—');
  let rejectionText = $state('—');
  /** Live no-op pill (chunk F): the engine swallow point's classification of the
   *  last no-op keystroke — 'rule' shows the rule id, 'gate' the gate code.
   *  'silent' shows no pill (the recorder auto-flags it at flush instead). */
  let noopPill: { cls: string; rule?: string } | null = $state(null);
  let noopPillTimer: ReturnType<typeof setTimeout> | null = null;
  /** Live readouts below the editor: the stored AST envelope as pretty JSON
   *  and the generated MathML as pretty source. */
  let jsonText = $state('—');
  let mathmlText = $state('—');

  // ——— logger UI state: the continuous session + its flag inbox (dev-only) ———
  /** The session's entries, NEWEST FIRST, synced into the $state proxy by
   *  UNSHIFTING one new item per flush: the keyed each-block then reuses all
   *  existing rows (handing it a fresh array per flush re-renders the whole
   *  list per step — quadratic and painfully slow in jsdom at a few hundred
   *  steps). Seq-indexed lookups go through entryAt()/rawEntries(), which
   *  account for the reversed order. */
  let sesEntries: TestEntry[] = $state([]);
  let flags: Flag[] = $state([]);
  let importedFlags: { recording: StoredRecording; flag: Flag }[] = $state([]);
  /** The recorded state currently shown IN the editor (view-only): one session
   *  step, or one imported recording's flag. null = the editor is live at HEAD.
   *  `old` is decided AT CLICK TIME (seq < HEAD then) — the HEAD moves as new
   *  entries land, so the lock must NOT be recomputed against the moving HEAD
   *  (otherwise one input after jump-to-HEAD would re-lock the editor). */
  type Viewing = { source: 'session'; seq: number; old: boolean } | { source: 'imported'; id: string };
  let viewing: Viewing | null = $state(null);
  /** The step row flash-highlighted by the last flag-row click. */
  let flagTargetSeq: number | null = $state(null);
  let loggerCol: HTMLElement | undefined = $state();
  const viewingSessionSeq = $derived(viewing !== null && viewing.source === 'session' ? viewing.seq : null);
  const viewingImportedId = $derived(viewing !== null && viewing.source === 'imported' ? viewing.id : null);
  /** Seqs of the session flags — the step list marks those rows "flagged". */
  const flagSeqs = $derived(new Set(flags.map((f) => f.seq)));
  /** While an OLD step (old at click time) or an imported flag is shown in the
   *  editor, the editor is input-locked — a view of a recorded state, not the
   *  live formula. Viewing HEAD is live — no lock, and it stays unlocked as new
   *  entries arrive. */
  const inspectingNow = $derived(viewing !== null && (viewing.source === 'imported' || viewing.old));
  /** Cleanup for the document-level flag-chord listener (set in onMount, dev). */
  let removeFlagChord: (() => void) | null = null;
  /** Cleanup for the document-level input-lock guard (set in onMount). */
  let removeLockGuard: (() => void) | null = null;

  const activeCase = $derived(CASES.find((c) => c.id === activeId) ?? null);

  /** The recorder's raw entries (oldest first) — what resolveAt walks. */
  const rawEntries = (): readonly TestEntry[] => recorder?.continuousSession()?.entries ?? [];
  /** Seq-indexed lookup into the NEWEST-FIRST display array. */
  const entryAt = (seq: number): TestEntry | undefined => sesEntries[sesEntries.length - 1 - seq];

  /** Re-read the recorder into the panel state. The session entries sync
   *  newest-first by unshifting one new item per flush (see above); the flag
   *  lists are small — fresh reversed slices (newest flag on top). */
  function refreshPanel(): void {
    if (recorder === null) return;
    const src = rawEntries();
    if (src.length < sesEntries.length) {
      sesEntries.length = 0; // session replaced
      if (viewing !== null && viewing.source === 'session') viewing = null;
    }
    // prepend the not-yet-synced tail (src[have..n-1]) newest-first: unshift
    // ASCENDING so the newest of the batch ends up at the front (descending
    // unshifts invert the batch's order when 2+ entries land at once)
    const have = sesEntries.length;
    for (let i = have; i < src.length; i += 1) sesEntries.unshift(src[i]);
    if (viewing !== null && viewing.source === 'session') {
      if (viewing.seq >= sesEntries.length) viewing = null; // session replaced
      else if (!viewing.old) viewing = { ...viewing, seq: sesEntries.length - 1 }; // live view follows HEAD
    }
    flags = recorder.listFlags().slice().reverse();
    importedFlags = recorder.listImported().slice().reverse();
  }

  /** Citable caret readout: kind + position path (+ slot / row index / token offset). */
  function formatCaret(c: Caret): string {
    const path = 'path' in c ? JSON.stringify(c.path) : '[]';
    const at =
      c.kind === 'slot' ? ` .${c.slot}`
      : c.kind === 'row' ? ` #${c.index}`
      : c.kind === 'token' ? ` @${c.index}`
      : '';
    return `${c.kind} ${path}${at}${c.boundary === true ? ' boundary' : ''}`;
  }

  /** Pretty-print the generated MathML string: one tag per line, indented by
   *  depth (text content on its own line). Demo-only source view. */
  function prettyMathml(src: string): string {
    const tokens = src.match(/<[^>]*>|[^<]+/g) ?? [];
    let depth = 0;
    const lines: string[] = [];
    for (const t of tokens) {
      if (t.startsWith('</')) {
        depth = Math.max(0, depth - 1);
        lines.push(`${'  '.repeat(depth)}${t}`);
      } else if (t.startsWith('<')) {
        lines.push(`${'  '.repeat(depth)}${t}`);
        if (!t.endsWith('/>')) depth += 1;
      } else if (t.trim() !== '') {
        lines.push(`${'  '.repeat(depth)}${t.trim()}`);
      }
    }
    return lines.join('\n');
  }

  /** Live readouts from the current engine state (wired to onStateChange):
   * pretty AST JSON, pretty MathML source, caret state, rejection line. */
  function refresh(state: EditingState): void {
    caretText = formatCaret(state.caret);
    jsonText = JSON.stringify(envelopeOf(state), null, 2);
    const mathml = toMathML(state.root);
    mathmlText = mathml === '' ? '(empty formula)' : prettyMathml(mathml);
    const rej = controller?.getLastRejection() ?? null;
    rejectionText = rej === null ? '—' : `${rej.name} [${rej.kind}]: ${rej.message}`;
  }

  /** Re-seed the one editor in place with an envelope + caret — THE restore
   *  path: case loads, recording load (closing state), unload (empty formula),
   *  and step-click restore all go through here. */
  function restoreEditor(envelope: Envelope, caret: Caret, staticCaret = false): void {
    if (!caseContainer) return;
    controller?.destroy();
    caseContainer.replaceChildren();
    controller = new EditorController(caseContainer, {
      envelope,
      vocabulary: DEMO_VOCAB,
      contextual: DEMO_CONTEXTUAL,
      onStateChange: refresh,
      staticCaret, // view-only state: static red caret even while the editor is unfocused
    });
    controller.placeCaret(caret); // seed caret applied (validated, never logged)
    refresh(controller.getState());
  }

  function loadCaseInner(c: CatalogCase): void {
    restoreEditor(c.envelope, c.caret);
    activeId = c.id;
    caseContainer?.focus();
  }

  /** Case-grid click: loads the case INTO the one editor; mid-recording this
   *  logs as one normal entry (input = case load). */
  function loadCase(c: CatalogCase): void {
    if (recorder !== null) recorder.recordAction(() => loadCaseInner(c), { kind: 'case-load', caseId: c.id });
    else loadCaseInner(c);
  }

  /** Type the case's instruction through the real DOM keydown path. */
  function typeKeys(c: CatalogCase): void {
    if (!caseContainer || c.keys === undefined) return;
    caseContainer.focus();
    for (const ch of c.keys) {
      caseContainer.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
    }
  }

  // ——— recorder wiring ———

  /** Step click: load the recorded state at that step INTO the editor. An old
   *  step (seq < HEAD) re-seeds the editor via resolveAt and locks it
   *  (view-only); HEAD keeps the live editor. Clicking the viewed step again
   *  jumps back to HEAD. Nothing is logged — a view-only click appends no step. */
  function onEntryClick(seq: number): void {
    if (viewing?.source === 'session' && viewing.seq === seq) {
      onJumpHead();
      return;
    }
    const wasInspecting = inspectingNow;
    const old = seq < sesEntries.length - 1;
    viewing = { source: 'session', seq, old };
    flagTargetSeq = null;
    // restore on old steps (view-only, static caret) AND on a HEAD click while
    // inspecting — otherwise the editor stays stuck on the previously viewed
    // state while the lock lifts
    if (old || wasInspecting) {
      const res = resolveAt(rawEntries(), seq);
      restoreEditor(res.ast as Envelope, res.caret as Caret, old);
    }
    caseContainer?.focus();
  }

  /** Jump to HEAD: restore the HEAD snapshot + caret into the editor (when a
   *  recorded state was being viewed), mark the HEAD step as viewed, focus the
   *  editor. HEAD is not "old" — the input lock lifts. No step is appended. */
  function onJumpHead(): void {
    if (sesEntries.length === 0) return;
    const head = sesEntries.length - 1;
    if (inspectingNow) {
      const res = resolveAt(rawEntries(), head);
      restoreEditor(res.ast as Envelope, res.caret as Caret);
    }
    viewing = { source: 'session', seq: head, old: false };
    flagTargetSeq = null;
    caseContainer?.focus();
  }

  // ——— flag inbox (dogfood loop v2, dev-only continuous session) ———

  /** The manual flag button — same as the Ctrl+Alt+F chord, for mouse users:
   *  flags the step currently being viewed (HEAD when none). */
  function onFlagNow(): void {
    recorder?.flag(undefined, viewing?.source === 'session' ? viewing.seq : undefined);
    refreshPanel();
  }

  /** Flag-row click: load the flagged step's recorded state into the editor
   *  (locked when old) and scroll the matching step row into view, highlighted. */
  function onFlagClick(f: Flag): void {
    const wasInspecting = inspectingNow;
    const old = f.seq < sesEntries.length - 1;
    viewing = { source: 'session', seq: f.seq, old };
    flagTargetSeq = f.seq;
    // a flag at HEAD clicked while inspecting restores live HEAD (same rule as onEntryClick)
    if (old || wasInspecting) {
      const res = resolveAt(rawEntries(), f.seq);
      restoreEditor(res.ast as Envelope, res.caret as Caret, old);
    }
    const row = caseContainer?.ownerDocument.querySelector(`button[data-entry-seq="${f.seq}"]`);
    (row as HTMLElement | null)?.scrollIntoView?.({ block: 'center' });
    caseContainer?.focus();
  }

  /** Imported-flag-row click: load the imported recording's state at the flag
   *  into the editor (always locked — it is not the live session). */
  function onImportedClick(imp: { recording: StoredRecording; flag: Flag }): void {
    viewing = { source: 'imported', id: imp.flag.id };
    flagTargetSeq = null;
    try {
      const res = resolveAt(imp.recording.entries, imp.flag.seq);
      restoreEditor(res.ast as Envelope, res.caret as Caret, true);
    } catch {
      // unresolvable import (not a full baseline) — the editor stays as is, still locked
    }
    caseContainer?.focus();
  }

  /** Remove a session flag (tombstone re-sent to the sink). */
  function onFlagRemove(id: string): void {
    recorder?.deleteFlag(id);
    refreshPanel();
  }

  /** Remove an imported row — if it was being viewed, go back to live HEAD. */
  function onImportedRemove(id: string): void {
    recorder?.removeImported(id);
    if (viewing?.source === 'imported' && viewing.id === id) onJumpHead();
    refreshPanel();
  }

  function onFlagComment(id: string, text: string): void {
    recorder?.setFlagComment(id, text);
    refreshPanel();
  }

  /** Import an old exported bug/cluster file — it lands as pre-flagged rows. */
  async function onImportLog(ev: Event): Promise<void> {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // reset so the same file can be imported again
    if (file === undefined || recorder === null) return;
    recorder.importLogFile(await file.text());
    refreshPanel();
  }

  /** One-line label for the step a session flag sits on. */
  const flagInputSummary = (f: Flag): string => {
    const e = entryAt(f.seq);
    return e === undefined ? '?' : inputSummary(e.input);
  };

  /** Leaving the logger chrome releases a held caret — unless focus stays
   *  inside the panel or returns to the editor, whose own focus handler
   *  supersedes the hold. */
  function onLoggerFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && loggerCol != null && loggerCol.contains(next)) return;
    if (next === caseContainer) return;
    controller?.holdCaret(false);
  }

  onMount(() => {
    if (!caseContainer) return;
    controller = new EditorController(caseContainer, {
      envelope: { v: 2, root: null },
      vocabulary: DEMO_VOCAB,
      contextual: DEMO_CONTEXTUAL,
      onStateChange: refresh,
    });
    refresh(controller.getState());
    // S-106 demo default (session 5): blur-commit ends the editing session
    // and the undo history dies with it — resume the committed envelope in a
    // fresh session (discard). The controller's own blur handler (commit)
    // runs idempotently alongside. The recorder reads the controller through
    // its closure, so it survives the re-creation.
    caseContainer.addEventListener('blur', () => {
      const container = caseContainer;
      if (!container) return;
      // Defer one macrotask: when focus moves to another control INSIDE the
      // logger panel (step/flag rows, jump-to-HEAD, the comment box) — or
      // while a recorded state is being viewed — the blur is a UI-internal
      // focus move: no commit, no log anchor, no controller re-creation.
      // View-only clicks must not append steps to the session.
      setTimeout(() => {
        if (inspectingNow) return;
        const ctl = controller;
        if (!ctl) return;
        const active = container.ownerDocument.activeElement;
        if (active instanceof Node && loggerCol != null && loggerCol.contains(active)) {
          // Focus moved into the logger chrome: still no commit — and the caret
          // keeps painting (ordinary blink) so the formula stays locatable while
          // a flag comment is typed.
          ctl.holdCaret(true);
          return;
        }
        const committed = ctl.commit();
        recorder?.recordCommit(); // replay anchor: full snapshot after every commit
        const caret = ctl.getState().caret; // blur must not move the caret
        ctl.destroy();
        container.replaceChildren();
        controller = new EditorController(container, { envelope: committed, vocabulary: DEMO_VOCAB, contextual: DEMO_CONTEXTUAL, onStateChange: refresh });
        if (caretResolvesIn(committed, caret)) controller.placeCaret(caret); // resume where the caret was
        refresh(controller.getState());
      }, 0);
    });
    // The usability-test recorder: capture-phase input capture + per-entry
    // diff logging around the ONE editor above. Dogfood loop v2: in dev the
    // CONTINUOUS session starts here and is the logger's only surface — every
    // input is buffered in-page and flushed batched/async to the dev-server
    // sink (never on the keypress path).
    recorder = new Recorder({
      container: caseContainer,
      getController: () => controller,
      onChange: () => refreshPanel(),
      isInputLocked: () => inspectingNow,
    });
    if (import.meta.env.DEV) {
      recorder.startContinuous();
      // The flag chord — Ctrl+Alt+F — is a DOCUMENT-level CAPTURE listener: it
      // fires before the recorder's own capture listener (and long before the
      // editor's bubble-phase handlers), so preventDefault +
      // stopImmediatePropagation make the keystroke invisible to BOTH the
      // editor and the log — one keystroke flags the viewed step (or HEAD).
      const onFlagChord = (ev: KeyboardEvent): void => {
        if (ev.key !== 'f' && ev.key !== 'F') return;
        if (!ev.ctrlKey || !ev.altKey) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        // flag the step currently being viewed — an old step can be flagged
        // after the fact; HEAD when nothing is viewed
        recorder?.flag(undefined, viewing?.source === 'session' ? viewing.seq : undefined);
      };
      document.addEventListener('keydown', onFlagChord, true);
      removeFlagChord = () => document.removeEventListener('keydown', onFlagChord, true);
    }
    // Engine no-op classifier (dogfood loop v2, chunk F): the swallow points
    // report their classification here. The tag is pinned on the recorder's
    // in-flight entry (noteNoop — the recorder auto-flags gate/silent at flush
    // time), and rule/gate no-ops flash a pill next to the rejection readout.
    setNoopClassifier((ev: NoopEvent) => {
      recorder?.noteNoop({ cls: ev.cls, ...(ev.rule === undefined ? {} : { rule: ev.rule }) });
      if (ev.cls === 'silent') return; // silent: auto-flag only, no pill
      noopPill = { cls: ev.cls, ...(ev.rule === undefined ? {} : { rule: ev.rule }) };
      if (noopPillTimer !== null) clearTimeout(noopPillTimer);
      noopPillTimer = setTimeout(() => {
        noopPill = null;
        noopPillTimer = null;
      }, 2000);
    });
    // Step-inspector input lock (dogfood loop v2): while an OLD step (seq <
    // HEAD) or an imported flag is being viewed in the editor, every input
    // event aimed at the editor is swallowed at DOCUMENT capture — ahead of
    // the recorder's container capture listener and the controller's
    // at-target handlers — so nothing is applied and nothing is logged.
    // Registered AFTER the flag chord, so Ctrl+Alt+F still flags while locked.
    const lockGuard = (ev: Event): void => {
      if (!inspectingNow) return;
      if (!caseContainer || !(ev.target instanceof Node) || !caseContainer.contains(ev.target)) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
    };
    const lockTypes = ['keydown', 'keyup', 'click', 'compositionend'];
    for (const type of lockTypes) document.addEventListener(type, lockGuard, true);
    removeLockGuard = () => {
      for (const type of lockTypes) document.removeEventListener(type, lockGuard, true);
    };
    refreshPanel();
  });

  onDestroy(() => {
    removeFlagChord?.();
    removeLockGuard?.();
    recorder?.destroy(); // parent listeners, the pagehide beacon, the flush/safety timers
    if (noopPillTimer !== null) clearTimeout(noopPillTimer);
    setNoopClassifier(null);
  });

  // test/host accessors (the mounted component exposes these)
  export function getActiveCaseId(): string | null {
    return activeId;
  }
  export function getController(): EditorController | null {
    return controller;
  }
  export function getRecorder(): Recorder | null {
    return recorder;
  }
</script>

<div class="browser">
  <div class="browser-head">
    <h2>Case browser — active case: {activeId ?? 'none yet'}</h2>
    <details class="hint">
      <summary>how to use</summary>
      <p>
        Click a case to load its seed (formula + starting caret) into the case editor; click the active case again
        to reset to the seed. Cases with a <code>keys</code> instruction seed the empty formula — use the “type
        instruction” button (or just type) to run it. The logger panel right of the editor is one always-on
        session: every key, click, and case load lands as one step in the step list — click a step (or a flag in
        the inbox above it) to load that recorded state into the editor, view-only; “jump to HEAD” returns to the
        live state with the caret in place. Ctrl+Alt+F flags the step you are viewing into the flag inbox.
        The step list is the live browser session; the durable log is the weekly JSONL in <code>testlog/</code>
        on the dev server (import an old file via “import log”).
      </p>
    </details>
  </div>
  <div class="case-scroll">
    {#each CATEGORIES as cat}
      <section class="cat">
        <h3>{cat.key} — {cat.title}</h3>
        <ul>
          {#each CASES.filter((c) => c.category === cat.key) as c}
            <li>
              <button
                type="button"
                data-case-id={c.id}
                class:active={c.id === activeId}
                disabled={inspectingNow}
                title={inspectingNow ? 'viewing a recorded state — jump to HEAD first' : undefined}
                onclick={() => loadCase(c)}
              >
                <span class="cid">{c.id}</span> {c.label}
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>
</div>

<div class="stage">
  <div class="editor-col">
    <div class="label">case editor — click a case to load it, click it again to reset, or just type</div>
    <div id="case-editor" bind:this={caseContainer} class="integral-editor" class:input-locked={inspectingNow} tabindex="0" role="textbox" aria-label="case editor"></div>
    {#if activeCase?.keys !== undefined}
      <button type="button" data-run-keys disabled={inspectingNow} onclick={() => activeCase && typeKeys(activeCase)}>
        type instruction `{activeCase.keys}`
      </button>
    {/if}
    {#if activeCase}
      <div class="note">
        <strong>{activeCase.id}</strong> — {activeCase.label}
        <span class="rules">{activeCase.stress}</span>
      </div>
    {/if}
    <div class="readouts">
      <div class="readout">
        <div class="label">stored AST envelope — pretty JSON (live)</div>
        <pre class="src" data-json>{jsonText}</pre>
      </div>
      <div class="readout">
        <div class="label">generated MathML — pretty source (live)</div>
        <pre class="src" data-mathml>{mathmlText}</pre>
      </div>
    </div>
  </div>
  <div class="logger-col" bind:this={loggerCol} onfocusout={onLoggerFocusOut}>
    <div class="live-line">
      <span class="caret-readout" data-caret>caret {caretText}</span>
      <span class="rejection-readout" class:ok={rejectionText === '—'} data-rejection>rejection {rejectionText}</span>
      {#if noopPill !== null}
        <span class="noop-pill {noopPill.cls}" data-noop-pill>noop {noopPill.cls}{#if noopPill.rule} {noopPill.rule}{/if}</span>
      {/if}
    </div>
    {#if sesEntries.length > 0}
      <div class="flag-inbox" data-flag-inbox>
        <div class="flag-head">
          <span class="label rec-label">flags ({flags.length + importedFlags.length}) — Ctrl+Alt+F marks the step you are viewing</span>
          <button type="button" data-flag-now onclick={onFlagNow}>flag now</button>
          <label class="import-label">
            import log
            <input type="file" data-import-log accept=".json,application/json" onchange={onImportLog} />
          </label>
        </div>
        <ul class="flags">
          {#each flags as f (f.id)}
            <li
              data-flag-id={f.id}
              data-flag-open={f.id}
              class:viewing={viewingSessionSeq === f.seq}
              role="button"
              tabindex="0"
              onclick={(ev) => { if ((ev.target as HTMLElement).closest('textarea, .flag-remove') !== null) return; onFlagClick(f); }}
              onkeydown={(ev) => { if ((ev.target as HTMLElement).closest('textarea, .flag-remove') !== null) return; if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onFlagClick(f); } }}
            >
              <div class="flag-left">
                <span class="flag-label"><span class="seq">#{f.seq}</span>{flagInputSummary(f)}</span>
                <button
                  type="button"
                  class="flag-remove"
                  data-flag-remove={f.id}
                  onclick={(ev) => { ev.stopPropagation(); onFlagRemove(f.id); }}
                >remove</button>
              </div>
              <textarea
                data-flag-comment={f.id}
                rows="2"
                placeholder="comment…"
                value={f.comment ?? ''}
                onclick={(ev) => ev.stopPropagation()}
                onchange={(ev) => onFlagComment(f.id, (ev.currentTarget as HTMLTextAreaElement).value)}
              ></textarea>
            </li>
          {/each}
          {#each importedFlags as imp (imp.flag.id)}
            <li
              data-imported-id={imp.flag.id}
              data-imported-open={imp.flag.id}
              class:viewing={viewingImportedId === imp.flag.id}
              role="button"
              tabindex="0"
              onclick={(ev) => { if ((ev.target as HTMLElement).closest('.flag-remove') !== null) return; onImportedClick(imp); }}
              onkeydown={(ev) => { if ((ev.target as HTMLElement).closest('.flag-remove') !== null) return; if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onImportedClick(imp); } }}
            >
              <div class="flag-left">
                <span class="flag-label imported">imported {imp.flag.title ?? imp.recording.id} — #{imp.flag.seq} of {imp.recording.entries.length}</span>
                <button
                  type="button"
                  class="flag-remove"
                  data-imported-remove={imp.flag.id}
                  onclick={(ev) => { ev.stopPropagation(); onImportedRemove(imp.flag.id); }}
                >remove</button>
              </div>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if sesEntries.length > 0}
      <div class="label entries-label">
        steps ({sesEntries.length}) — newest on top, click one to view it
        {#if inspectingNow}
          <span class="lock-note" data-input-lock>viewing a recorded state — input locked</span>
          <button type="button" class="jump-head" data-jump-head onclick={onJumpHead}>jump to HEAD</button>
        {/if}
      </div>
      <ol class="entries">
        {#each sesEntries as e (e.seq)}
          <li>
            <button type="button" class="entry" data-entry-seq={e.seq}
              class:viewing={viewingSessionSeq === e.seq}
              class:flag-target={flagTargetSeq === e.seq}
              onclick={() => onEntryClick(e.seq)}>
              <span class="seq">#{e.seq}</span> {inputSummary(e.input)}
              {#if flagSeqs.has(e.seq)}<span class="flagged" data-flagged={e.seq}>flagged</span>{/if}
              {#if e.rejection}<span class="rej">rejected</span>{/if}
              {#if e.noop}<span class="noop eng">noop {e.noop.cls}{#if e.noop.rule} {e.noop.rule}{/if}</span>{/if}
              {#if deriveMechanicalNoop(e)}<span class="noop" data-noop={e.seq}>mechanical no-op</span>{/if}
            </button>
          </li>
        {/each}
      </ol>
    {/if}
  </div>
</div>
