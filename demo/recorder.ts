// recorder — the demo usability-test logger's capture side: a PASSIVE
// instrument around the one case editor. It observes the input stream
// (capture-phase listeners on the editor container's parent, so the editor's
// own handlers always run first), samples the full machine state after each
// input, and appends one unified-diff entry per input to the open recording.
// It never calls preventDefault, never mutates editor state, never touches the
// engine — instrumentation only.
//
// Capture mechanics (keydown-only since the 2026-11-11 dogfood ruling — the
// engine has no keyup-driven behavior, so keyup events are not captured at all):
//  - a CAPTURE listener on the container's PARENT fires before the container's
//    own handlers (true capture order), records the pending input (keys only
//    while the editor is focused — mirroring the controller's focus gate;
//    clicks always), and
//  - a BUBBLE listener on the same parent fires after every container handler
//    for that event, flushing one entry from the controller's then-current
//    state (synchronous per event, so synthetic key loops still log per key).
//  - a bare modifier keydown (Shift/Control/Alt/Meta) records NOTHING — its
//    state rides on the following steps via each keydown's modifier flags.
//  - programmatic editor actions from demo UI outside the container (case
//    loads, the T9 vocabulary buttons) go through recordAction(), which wraps
//    the action and flushes synchronously — a case load mid-recording is one
//    normal entry (input = case load).
//
// Element identity across the per-change MathML rebuild: the renderer assigns
// fresh uids per rebuild, so entries key elements by their STABLE AST path
// (pathKey) plus semantic keys for the uid-less elements (fences, separators,
// placeholders, fn heads, sub labels, seam markers).
//
// Dev-only demo code — NOT part of the published package.

import { toMathML, type Envelope } from '../src/ast/index.js';
import {
  caretAnchor,
  caretKey,
  classifyKey,
  pathKey,
  seamAnchorSpec,
  type EditorController,
  type RenderedMath,
  type SeamAnchorSpec,
} from '../src/editor/index.js';
import { envelopeOf, isRowNode, nodeAt, rowArgs, type Caret, type Path } from '../src/engine/index.js';

import {
  LOG_VERSION,
  buildIncident,
  diffSnapshots,
  serializeBatch,
  serializeBugFile,
  serializeClusterFile,
  serializeStorage,
  parseStorage,
  recordingsFromLogFile,
  preflaggedWindow,
  STYLE_WHITELIST,
  type Flag,
  type Incident,
  type InputEvent,
  type NoopTag,
  type PaintState,
  type Rect,
  type RejectionInfo,
  type Snapshot,
  type StoredRecording,
  type TestEntry,
} from './logger-core.js';

export const STORAGE_KEY = 'integral-testlog:v1';

/** The caret overlay div's painted width (mirrors CARET_CSS in the controller). */
const CARET_OVERLAY_WIDTH = 2;

/** Injectable geometry/style sampling — jsdom has no layout, so tests inject a
 *  key-based fake; the default samples the real DOM. */
export interface GeometrySampler {
  containerRect(): { left: number; top: number };
  /** Container-relative rect of one rendered element (key = the entry's element key). */
  rect(el: Element, key: string): Rect;
  styleValue(el: Element, prop: string): string;
}

export function domGeometrySampler(container: HTMLElement): GeometrySampler {
  return {
    containerRect: () => {
      const r = container.getBoundingClientRect();
      return { left: r.left, top: r.top };
    },
    rect: (el, _key) => {
      const r = el.getBoundingClientRect();
      const c = container.getBoundingClientRect();
      return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height };
    },
    styleValue: (el, prop) => container.ownerDocument.defaultView?.getComputedStyle(el).getPropertyValue(prop) ?? '',
  };
}

/**
 * Element → stable entry key for one rendered tree. Path keys come first and
 * win (every uid element keeps its AST path across rebuilds); the uid-less
 * special elements get semantic keys; seam markers key by document order.
 */
export function elementKeys(rendered: RenderedMath): Map<Element, string> {
  const keys = new Map<Element, string>();
  keys.set(rendered.math, 'math');
  for (const [key, el] of rendered.elementByPath) {
    if (!keys.has(el)) keys.set(el, key);
  }
  const add = (el: Element | undefined | null, key: string): void => {
    if (el != null && !keys.has(el)) keys.set(el, key);
  };
  for (const [el, info] of rendered.fenceGlyphs) add(el, `fence:${pathKey(info.path)}:${info.side}`);
  for (const [el, info] of rendered.separators) add(el, `sep:${pathKey(info.path)}/${info.index}`);
  for (const [el, caret] of rendered.placeholders) add(el, `ph:${caretKey(caret)}`);
  for (const [el, path] of rendered.fnHeads) add(el, `fnhead:${pathKey(path)}`);
  for (const [key, labels] of rendered.subLabels) {
    add(labels.base, `sublabel:${key}:base`);
    add(labels.script, `sublabel:${key}:script`);
  }
  rendered.math.querySelectorAll('.integral-seam').forEach((el, i) => add(el as Element, `seam#${i}`));
  return keys;
}

/**
 * The element the caret overlay anchors at — a demo-local mirror of
 * caret-overlay.ts's anchor selection (the anchor element itself is not
 * exported; the exported caretAnchor yields coordinates only). Used ONLY by
 * the paint-geometry toggle. Returns the element plus its entry key.
 */
function anchorElementOf(
  env: Envelope,
  caret: Caret,
  rendered: RenderedMath,
  keyOf: (el: Element) => string | undefined,
): { el: Element; key: string } | null {
  const keyFor = (el: Element): string => keyOf(el) ?? `el#${el.localName}`;
  const sepEl = (spec: Extract<SeamAnchorSpec, { readonly kind: 'separator' }>): Element | null =>
    rendered.separatorBySeam.get(`${pathKey(spec.rowPath as Path)}/${spec.index}`) ?? null;
  switch (caret.kind) {
    case 'empty':
      return { el: rendered.math, key: 'math' };
    case 'node': {
      const ext = rendered.extents.get(pathKey(caret.path));
      if (ext === undefined) return null;
      if (caret.side === 'left') {
        const spec = seamAnchorSpec(env, caret);
        if (spec !== null) {
          const el = spec.kind === 'separator' ? sepEl(spec) : (rendered.elementByPath.get(pathKey(spec.path)) ?? null);
          if (el !== null) return { el, key: keyFor(el) };
        }
      }
      const el = caret.side === 'right' ? ext.last : ext.first;
      return { el, key: keyFor(el) };
    }
    case 'slot': {
      const ph = rendered.placeholderByCaret.get(caretKey(caret));
      return ph === undefined ? null : { el: ph, key: keyFor(ph) };
    }
    case 'row': {
      const row = nodeAt(env, caret.path);
      if (row === null || !isRowNode(row)) return null;
      const args = rowArgs(row);
      const rowCaret = { kind: 'row', path: caret.path, index: caret.index } as const;
      if (caret.index < args.length) {
        const ph = rendered.placeholderByCaret.get(caretKey(rowCaret));
        if (ph !== undefined) return { el: ph, key: keyFor(ph) };
        const bare = rendered.bareAnchors.get(caretKey(rowCaret));
        if (bare !== undefined && bare !== null) {
          const el = bare.glyphEl ?? bare.rowEl;
          return { el, key: keyFor(el) };
        }
        const spec = seamAnchorSpec(env, caret);
        if (spec !== null && spec.kind === 'separator') {
          const el = sepEl(spec);
          if (el !== null) return { el, key: keyFor(el) };
        }
        const ext = rendered.extents.get(pathKey([...caret.path, caret.index]));
        return ext === undefined ? null : { el: ext.first, key: keyFor(ext.first) };
      }
      if (args.length === 0) {
        const owner = rendered.elementByPath.get(pathKey(caret.path));
        return owner === undefined ? null : { el: owner, key: keyFor(owner) };
      }
      const ext = rendered.extents.get(pathKey([...caret.path, args.length - 1]));
      return ext === undefined ? null : { el: ext.last, key: keyFor(ext.last) };
    }
    case 'token': {
      const node = nodeAt(env, caret.path);
      if (node === null) return null;
      if (node.type === 'sub') {
        const labels = rendered.subLabels.get(pathKey(caret.path));
        const el = caret.label === 'sub' ? labels?.script : labels?.base;
        return el === undefined ? null : { el, key: keyFor(el) };
      }
      if (node.type === 'unit') {
        const el = rendered.elementByPath.get(pathKey(caret.path));
        return el === undefined ? null : { el, key: keyFor(el) };
      }
      const ext = rendered.extents.get(pathKey(caret.path));
      return ext === undefined ? null : { el: ext.first, key: keyFor(ext.first) };
    }
  }
}

export interface RecordingSummary {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly entryCount: number;
  readonly commentCount: number;
}

export interface RecorderOptions {
  readonly container: HTMLElement;
  /** Live controller lookup — survives the demo's controller re-creation (case load, blur-resume). */
  readonly getController: () => EditorController | null;
  readonly onChange?: () => void;
  /** Injectable for tests (jsdom localStorage by default). */
  readonly storage?: Storage | null;
  /** Injectable geometry sampler (real DOM by default). */
  sampler?: GeometrySampler;
  readonly now?: () => number;
  /** While true, captured inputs are dropped BEFORE capture (the step inspector's
   *  input-lock: no entries, no pending input — the keypress is not logged at all). */
  readonly isInputLocked?: () => boolean;
  /** Injectable network for the continuous emitter (real fetch by default). */
  readonly fetchFn?: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;
  /** Injectable beacon for the pagehide flush (navigator.sendBeacon by default). */
  readonly beaconFn?: (url: string, body: string) => boolean;
  /** Batched-flush interval in ms (default 300); a full batch flushes immediately. */
  readonly flushIntervalMs?: number;
}

/** The ingest endpoint the dev-server sink (demo/vite.config.ts) answers on. */
export const INGEST_URL = '/__testlog/ingest';

/** Hard cap on buffered incidents: a dead server never grows the in-page buffer
 *  without bound (the in-page session itself stays whole — only the sink copy is
 *  capped). */
const INCIDENT_CAP = 200;

interface PendingInput {
  readonly input: InputEvent;
  readonly t: number;
  /** classifyKey kind at capture time (the rejection in the header belongs to typing-class keys only). */
  readonly actionKind: string;
}

export class Recorder {
  private readonly container: HTMLElement;
  private readonly getController: () => EditorController | null;
  private readonly onChange?: () => void;
  private readonly storage: Storage | null;
  private readonly now: () => number;
  private readonly parent: HTMLElement;
  sampler: GeometrySampler;
  /** Paint-geometry toggle (off by default). */
  paintOn = false;
  private recordings: StoredRecording[] = [];
  private recording: StoredRecording | null = null;
  private lastSnap: Snapshot | null = null;
  private pending: PendingInput | null = null;
  private idCounter = 0;
  // ——— continuous session (dogfood loop v2, dev-only) ———
  private readonly isInputLocked: () => boolean;
  /** Injectable (tests swap it like `sampler`): the batch POST. */
  fetchFn: NonNullable<RecorderOptions['fetchFn']>;
  private readonly beaconFn: ((url: string, body: string) => boolean) | null;
  private readonly flushIntervalMs: number;
  /** The always-on continuous session (null until startContinuous). */
  private cont: { id: string; entries: TestEntry[]; flags: Flag[] } | null = null;
  private contSnap: Snapshot | null = null;
  /** Incidents not yet acknowledged by the sink (the only payload the sink
   *  ever sees — the step stream stays in the page). */
  private outIncidents: Incident[] = [];
  private outFlags: Flag[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private outboxWarned = false;
  /** The engine swallow point's classification of the in-flight input (set by
   *  the classifier between capture and bubble; attached to the flushed entry). */
  private pendingNoop: NoopTag | null = null;
  /** Old exported files imported as pre-flagged windows. */
  private imported: { recording: StoredRecording; flag: Flag }[] = [];

  constructor(options: RecorderOptions) {
    this.container = options.container;
    this.getController = options.getController;
    this.onChange = options.onChange;
    this.now = options.now ?? (() => Date.now());
    this.sampler = options.sampler ?? domGeometrySampler(options.container);
    const view = options.container.ownerDocument.defaultView;
    this.storage = options.storage !== undefined ? options.storage : (view?.localStorage ?? null);
    this.isInputLocked = options.isInputLocked ?? (() => false);
    this.fetchFn =
      options.fetchFn ??
      ((url, init) => fetch(url, init) as unknown as Promise<{ ok: boolean; status: number }>);
    this.flushIntervalMs = options.flushIntervalMs ?? 300;
    const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as Navigator | undefined;
    this.beaconFn =
      options.beaconFn ??
      (typeof nav?.sendBeacon === 'function' ? (url, body) => nav.sendBeacon(url, body) : null);
    const parent = options.container.parentElement;
    if (parent === null) throw new Error('Recorder: the editor container needs a parent element');
    this.parent = parent;
    this.load();
    parent.addEventListener('keydown', this.onCapture, true);
    parent.addEventListener('compositionend', this.onCapture, true);
    parent.addEventListener('click', this.onCapture, true);
    parent.addEventListener('keydown', this.onBubble);
    parent.addEventListener('compositionend', this.onBubble);
    parent.addEventListener('click', this.onBubble);
    if (this.beaconFn !== null && typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.onPageHide);
    }
  }

  // ——— state machine ———

  isRecording(): boolean {
    return this.recording !== null;
  }

  /** The open recording (live view — the panel lists its entries). */
  currentRecording(): StoredRecording | null {
    return this.recording;
  }

  /** Start recording: the first entry is the FULL baseline (seq 0). The title
   *  passed here is only the live draft — the record's final name is read from
   *  the name input at STOP time (stopRecording), verbatim. */
  startRecording(title: string): void {
    if (this.recording !== null) return;
    const ctl = this.getController();
    if (ctl === null) return;
    const nowIso = new Date(this.now()).toISOString();
    const rec: StoredRecording = {
      id: `rec-${this.now().toString(36)}-${(this.idCounter++).toString(36)}`,
      title,
      createdAt: nowIso,
      updatedAt: nowIso,
      paintGeometry: this.paintOn,
      entries: [],
      comments: {},
    };
    this.recording = rec;
    this.lastSnap = this.sample(ctl);
    const baseline: TestEntry = { seq: 0, t: this.now(), input: { kind: 'record-start' }, ...diffSnapshots(null, this.lastSnap) };
    rec.entries.push(baseline);
    this.persist();
    this.onChange?.();
  }

  /** Stop recording. The record takes its name from `name` — the name input's
   *  content at stop time, verbatim (empty input → empty title; the createdAt
   *  timestamp stays) — and joins the saved list. */
  stopRecording(name: string): StoredRecording | null {
    const rec = this.recording;
    if (rec === null) return null;
    const stopped: StoredRecording = { ...rec, title: name, updatedAt: new Date(this.now()).toISOString() };
    // the stopped recording joins the saved list (it was only the live one until now)
    this.recordings = [...this.recordings.filter((r) => r.id !== rec.id), stopped];
    this.recording = null;
    this.pending = null;
    this.lastSnap = null;
    this.persist();
    this.onChange?.();
    return stopped;
  }

  /** Rename a recording (the demo's one name input is the rename surface). */
  renameRecording(id: string, title: string): void {
    const rec = this.allRecordings().find((r) => r.id === id);
    if (rec === undefined) return;
    const updated: StoredRecording = { ...rec, title, updatedAt: new Date(this.now()).toISOString() };
    this.recordings = this.recordings.map((r) => (r.id === id ? updated : r));
    if (this.recording?.id === id) this.recording = updated;
    this.persist();
    this.onChange?.();
  }

  setPaint(on: boolean): void {
    this.paintOn = on;
    if (this.recording !== null) {
      this.recording = { ...this.recording, paintGeometry: on, updatedAt: new Date(this.now()).toISOString() };
    }
  }

  // ——— capture ———

  /** Capture-phase: record the pending input (before the editor's handlers).
   *  Captures for the open manual recording AND/OR the continuous session;
   *  while the input-lock is on (step inspector viewing an old step) nothing
   *  is captured at all. A one-macrotask SAFETY FLUSH backs the bubble
   *  listener up: an inner handler may stop the event's propagation (the
   *  controller's suggestion band/box click does), which would otherwise
   *  swallow this input's own entry and merge it into the next one — the
   *  safety flush samples after every handler ran and is a no-op when the
   *  bubble listener already flushed. */
  private readonly onCapture = (ev: Event): void => {
    if (this.recording === null && this.cont === null) return;
    if (this.pending !== null) return;
    if (this.isInputLocked()) return;
    const target = ev.target;
    if (!(target instanceof Node) || !this.container.contains(target)) return;
    const input = this.inputFromEvent(ev);
    if (input === null) return;
    const actionKind = ev instanceof KeyboardEvent ? classifyKey(ev).kind : 'other';
    this.pending = { input, t: this.now(), actionKind };
    if (this.safetyTimer !== null) clearTimeout(this.safetyTimer);
    this.safetyTimer = setTimeout(() => {
      this.safetyTimer = null;
      this.flush();
    }, 0);
  };

  /** Bubble-phase: after every container handler for the event — flush one entry. */
  private readonly onBubble = (ev: Event): void => {
    if (this.pending === null) return;
    const target = ev.target;
    if (!(target instanceof Node) || !this.container.contains(target)) return;
    this.flush();
  };

  private inputFromEvent(ev: Event): InputEvent | null {
    const doc = this.container.ownerDocument;
    if (ev.type === 'click') {
      const me = ev as MouseEvent;
      const t = me.target as Element | null;
      const el = t !== null && typeof t.closest === 'function' ? t.closest('[id]') : null;
      let target = t === null ? 'background' : (el?.id ?? t.localName ?? 'background');
      if (el !== null) {
        const rendered = this.getController()?.getRendered();
        const path = rendered?.pathByUid.get(el.id);
        if (path !== undefined) target = pathKey(path);
      }
      return { kind: 'click', x: me.clientX, y: me.clientY, target };
    }
    if (ev.type === 'keydown' || ev.type === 'compositionend') {
      // mirror the controller's focus gate: keys while the editor is not
      // focused are not actions on the editor — no entry
      if (doc.activeElement !== this.container) return null;
      const ke = ev as KeyboardEvent;
      // keydown-only capture: a bare modifier keydown is not an action — no
      // step of its own; the modifier state rides on the next keydown's mods
      if (ev.type === 'keydown' && (ke.key === 'Shift' || ke.key === 'Control' || ke.key === 'Alt' || ke.key === 'Meta')) return null;
      const mods = `${ke.altKey ? 'A' : ''}${ke.ctrlKey ? 'C' : ''}${ke.metaKey ? 'M' : ''}${ke.shiftKey ? 'S' : ''}`;
      return { kind: 'key', type: ev.type, key: ke.key, code: ke.code ?? '', mods };
    }
    return null;
  }

  /** Wrap a programmatic editor action (case load, vocabulary buttons) so it
   *  logs as one entry when recording and/or the continuous session is on.
   *  While the input-lock is on (step inspector viewing an old step) the
   *  action is SKIPPED entirely — no state change, no log entry, so the log
   *  never carries an unlogged jump. */
  recordAction(fn: () => void, input: InputEvent): void {
    if (this.isInputLocked()) return;
    if (this.recording === null && this.cont === null) {
      fn();
      return;
    }
    this.pending = { input, t: this.now(), actionKind: 'other' };
    try {
      fn();
    } finally {
      this.flush();
    }
  }

  // ——— continuous session + flags (dogfood loop v2, dev-only) ———

  /** Start the always-on continuous session: seq 0 is the FULL baseline with
   *  input `session-open` (a replay anchor). Returns the session id. */
  startContinuous(): string | null {
    if (this.cont !== null) return this.cont.id;
    const ctl = this.getController();
    if (ctl === null) return null;
    const id = `ses-${this.now().toString(36)}-${(this.idCounter++).toString(36)}`;
    this.cont = { id, entries: [], flags: [] };
    this.contSnap = this.sample(ctl);
    const baseline: TestEntry = { seq: 0, t: this.now(), input: { kind: 'session-open' }, ...diffSnapshots(null, this.contSnap) };
    this.cont.entries.push(baseline);
    this.onChange?.();
    return id;
  }

  /** The live continuous session (null until started). */
  continuousSession(): { readonly id: string; readonly entries: TestEntry[]; readonly flags: Flag[] } | null {
    return this.cont === null ? null : { id: this.cont.id, entries: this.cont.entries, flags: this.cont.flags };
  }

  /** Log a commit anchor on the CONTINUOUS session: a FULL snapshot entry with
   *  input `commit` (replay anchor after every commit — the editor session
   *  boundary). The manual Record mode keeps its pure input-entry semantics.
   *  While the input-lock is on (a recorded state is being viewed in the
   *  editor) no anchor is logged — viewing is not an edit. */
  recordCommit(): void {
    if (this.cont === null) return;
    if (this.isInputLocked()) return;
    const ctl = this.getController();
    if (ctl === null) return;
    const snap = this.sample(ctl);
    const entry: TestEntry = { seq: this.cont.entries.length, t: this.now(), input: { kind: 'commit' }, ...diffSnapshots(null, snap) };
    this.cont.entries.push(entry);
    this.contSnap = snap;
    this.onChange?.();
  }

  /** The engine swallow point reports its noop classification here (the demo
   *  installs the classifier); the tag rides the in-flight input's entry, and
   *  gate/silent tags additionally auto-flag the continuous session at flush. */
  noteNoop(tag: NoopTag): void {
    this.pendingNoop = tag;
  }

  /** Timer handle of the pending capture-side safety flush (see onCapture). */
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Flag a moment of the continuous session (the Ctrl+Alt+F chord): HEAD by
   *  default, or an explicit `seq` — an old step can be flagged after the fact
   *  while it is being viewed. The flag slices an incident window around its
   *  seq at read time. ONE FLAG PER STEP: flagging an already-flagged seq
   *  returns the existing flag (no duplicate lands in the inbox or the sink). */
  flag(comment?: string, seq?: number): Flag | null {
    if (this.cont === null) return null;
    const head = Math.max(0, this.cont.entries.length - 1);
    const target = seq === undefined ? head : Math.max(0, Math.min(seq, head));
    const existing = this.cont.flags.find((x) => x.seq === target);
    if (existing !== undefined) return existing;
    const f: Flag = {
      id: `flag-${this.now().toString(36)}-${(this.idCounter++).toString(36)}`,
      seq: target,
      createdAt: new Date(this.now()).toISOString(),
      ...(comment !== undefined && comment !== '' ? { comment } : {}),
    };
    this.cont.flags.push(f);
    this.emitIncident(f);
    this.onChange?.();
    return f;
  }

  /** Queue the incident of one flag for the sink: the seed anchor, the window
   *  entries and the flag, repsliced from the CURRENT stream — so a comment edit
   *  also refreshes the window. Re-sent incidents are deduped by flag id at the
   *  reader (append-only store, last write wins). */
  private emitIncident(flag: Flag): void {
    if (this.cont === null) return;
    const incident = buildIncident(this.cont.entries, flag);
    if (incident === null) {
      this.outFlags.push(flag); // no window to send (the flag sits outside the stream): the flag alone
      this.scheduleFlush();
      return;
    }
    this.outIncidents.push(incident);
    if (this.outIncidents.length > INCIDENT_CAP) this.outIncidents.splice(0, this.outIncidents.length - INCIDENT_CAP);
    this.scheduleFlush();
  }

  listFlags(): Flag[] {
    return this.cont?.flags.slice() ?? [];
  }

  /** Delete a flag: removed locally and re-sent to the sink as a tombstone
   *  (`deleted: true` — the sink is append-only; consumers dedupe by id,
   *  last write wins, and drop tombstoned flags). */
  deleteFlag(id: string): void {
    if (this.cont === null) return;
    const i = this.cont.flags.findIndex((f) => f.id === id);
    if (i < 0) return;
    const [removed] = this.cont.flags.splice(i, 1);
    this.outFlags.push({ ...removed, deleted: true });
    this.scheduleFlush();
    this.onChange?.();
  }

  /** Remove an imported (pre-flagged file) row from the inbox — local only,
   *  imports are never sent to the sink. */
  removeImported(id: string): void {
    const before = this.imported.length;
    this.imported = this.imported.filter((x) => x.flag.id !== id);
    if (this.imported.length !== before) this.onChange?.();
  }

  /** Edit a flag's comment/title after the fact — the updated flag is re-sent
   *  (the sink is append-only; consumers dedupe by id, last wins). */
  private updateFlag(id: string, patch: Partial<Pick<Flag, 'comment' | 'title'>>): void {
    if (this.cont === null) return;
    const i = this.cont.flags.findIndex((f) => f.id === id);
    if (i < 0) return;
    const updated: Flag = { ...this.cont.flags[i], ...patch };
    if (updated.comment === '') delete (updated as { comment?: string }).comment;
    if (updated.title === '') delete (updated as { title?: string }).title;
    this.cont.flags.splice(i, 1, updated);
    this.emitIncident(updated);
    this.onChange?.();
  }

  setFlagComment(id: string, text: string): void {
    this.updateFlag(id, { comment: text });
  }

  setFlagTitle(id: string, title: string): void {
    this.updateFlag(id, { title });
  }

  /** Import an old exported bug/cluster file: every recording lands as a
   *  pre-flagged window (one flag covering its whole log). Idempotent per
   *  recording id — re-importing the same file (or a file sharing recording
   *  ids) adds nothing, because the pre-flagged id is derived from the
   *  recording id and duplicated keyed rows would break the inbox render. */
  importLogFile(text: string): StoredRecording[] {
    const recs = recordingsFromLogFile(text);
    const nowIso = new Date(this.now()).toISOString();
    let added = 0;
    for (const rec of recs) {
      if (this.imported.some((x) => x.recording.id === rec.id)) continue;
      this.imported.push({ recording: rec, flag: preflaggedWindow(rec, nowIso) });
      added += 1;
    }
    if (added > 0) this.onChange?.();
    return recs;
  }

  listImported(): { recording: StoredRecording; flag: Flag }[] {
    return this.imported.slice();
  }

  // ——— batched async flush to the dev-server sink ———

  /** Buffer → schedule a flush. Serialization happens ONLY inside runFlush
   *  (a timer/await callback), never on the keypress path. */
  private scheduleFlush(): void {
    if (this.cont === null) return;
    if (this.flushTimer === null) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.runFlush();
      }, this.flushIntervalMs);
    }
  }

  /** One batched POST of the pending entries/flags. On failure the batch goes
   *  back to the front of the outbox (retried on the next flush); the in-page
   *  cap drops the oldest entries if the server stays unreachable. */
  async runFlush(): Promise<void> {
    if (this.flushing || this.cont === null) return;
    if (this.outIncidents.length === 0 && this.outFlags.length === 0) return;
    this.flushing = true;
    const incidents = this.outIncidents;
    const flags = this.outFlags;
    this.outIncidents = [];
    this.outFlags = [];
    try {
      const body = serializeBatch({
        sessionId: this.cont.id,
        flushedAt: new Date(this.now()).toISOString(),
        incidents,
        flags,
      });
      const res = await this.fetchFn(INGEST_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      if (!res.ok) throw new Error(`ingest ${res.status}`);
    } catch {
      this.outIncidents = [...incidents, ...this.outIncidents];
      this.outFlags = [...flags, ...this.outFlags];
      if (this.outIncidents.length > INCIDENT_CAP) {
        this.outIncidents.splice(0, this.outIncidents.length - INCIDENT_CAP);
        if (!this.outboxWarned) {
          this.outboxWarned = true;
          console.warn('Recorder: testlog sink unreachable — dropping oldest buffered incidents');
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  /** Test/manual hook: flush the buffer now and await the round-trip. */
  flushNow(): Promise<void> {
    return this.runFlush();
  }

  /** Last-chance flush when the page goes away. */
  private readonly onPageHide = (): void => {
    if (this.cont === null || this.beaconFn === null) return;
    if (this.outIncidents.length === 0 && this.outFlags.length === 0) return;
    const body = serializeBatch({
      sessionId: this.cont.id,
      flushedAt: new Date(this.now()).toISOString(),
      incidents: this.outIncidents,
      flags: this.outFlags,
    });
    this.outIncidents = [];
    this.outFlags = [];
    this.beaconFn(INGEST_URL, body);
  };

  /** One entry from the controller's current state, diffed against the last —
   *  appended to the open manual recording and/or the continuous session (one
   *  sample, two diff chains). Anchor inputs (case-load, commit) store the
   *  FULL snapshot in both chains — they are the replay anchors. */
  private flush(): void {
    const pending = this.pending;
    if (pending === null) return;
    // The noop tag rides the in-flight input's entry; consumed here even when
    // nothing is being recorded (dropped instead of leaking into a later entry).
    const noop = this.pendingNoop;
    this.pendingNoop = null;
    if (this.recording === null && this.cont === null) return;
    this.pending = null;
    const ctl = this.getController();
    if (ctl === null) return;
    const snap = this.sample(ctl);
    const rejection = this.readRejection(pending, ctl);
    const anchor = pending.input.kind === 'case-load' || pending.input.kind === 'commit';
    const header = {
      t: pending.t,
      input: pending.input,
      ...(rejection === null ? {} : { rejection }),
      ...(noop === null ? {} : { noop }),
    };
    if (this.recording !== null) {
      const rec = this.recording;
      rec.entries.push({ seq: rec.entries.length, ...header, ...(anchor ? diffSnapshots(null, snap) : diffSnapshots(this.lastSnap, snap)) });
      this.lastSnap = snap;
    }
    if (this.cont !== null) {
      const entry: TestEntry = {
        seq: this.cont.entries.length,
        ...header,
        ...(anchor ? diffSnapshots(null, snap) : diffSnapshots(this.contSnap, snap)),
      };
      this.cont.entries.push(entry);
      this.contSnap = snap;
      // gate no-ops auto-flag the continuous session at THIS entry's seq (the
      // entry was just pushed, so flag()'s seq lands exactly on it): "the user
      // did something and nothing happened" at the contract gate is the
      // reportable class. silent no-ops are tag-only (the noop badge in the
      // step list) — the owner flags them manually.
      if (noop !== null && noop.cls === 'gate') {
        this.flag(`auto-noop ${noop.cls}${noop.rule !== undefined ? ` ${noop.rule}` : ''}`);
      }
    }
    this.persist();
    this.onChange?.();
  }

  /** getLastRejection-class info, but only when THIS input was a typing-class
   *  key (the controller keeps the last rejection across non-typing keys). */
  private readRejection(pending: PendingInput, ctl: EditorController): RejectionInfo | null {
    if (pending.input.kind !== 'key' || pending.input.type !== 'keydown' || pending.actionKind !== 'type') return null;
    const r = ctl.getLastRejection();
    if (r === null) return null;
    return { kind: r.kind, name: r.name, message: r.message, ...(r.token !== undefined ? { token: r.token } : {}) };
  }

  // ——— sampling ———

  private sample(ctl: EditorController): Snapshot {
    const state = ctl.getState();
    const env = envelopeOf(state) as Envelope;
    const rendered = ctl.getRendered();
    const caret = JSON.parse(JSON.stringify(state.caret)) as unknown;
    const mathml = toMathML(state.root);
    let caretRect: Rect | null = null;
    const rects: Record<string, Rect> = {};
    const styles: Record<string, Record<string, string>> = {};
    let paint: PaintState | null = null;
    if (rendered !== null) {
      const anchor = caretAnchor(env, state.caret, rendered);
      if (anchor !== null) {
        const cr = this.sampler.containerRect();
        caretRect = { x: anchor.x - cr.left, y: anchor.y - cr.top, w: CARET_OVERLAY_WIDTH, h: anchor.height };
      }
      const keys = elementKeys(rendered);
      for (const [el, key] of keys) {
        rects[key] = this.sampler.rect(el, key);
        const s: Record<string, string> = {};
        for (const prop of STYLE_WHITELIST) s[prop] = this.sampler.styleValue(el, prop);
        styles[key] = s;
      }
      if (this.paintOn) {
        const caretDiv = this.container.querySelector('.integral-caret');
        const anchorEl = anchorElementOf(env, state.caret, rendered, (el) => keys.get(el));
        paint = {
          caretRect: caretDiv !== null ? this.sampler.rect(caretDiv, 'caret-overlay') : null,
          anchorRect: anchorEl !== null ? this.sampler.rect(anchorEl.el, anchorEl.key) : null,
          anchorKey: anchorEl?.key ?? null,
        };
      }
    }
    return { caret, caretRect, ast: env, mathml, rects, styles, paint };
  }

  // ——— persistence (localStorage) + management ———

  private allRecordings(): StoredRecording[] {
    return this.recording !== null ? [...this.recordings, this.recording] : this.recordings;
  }

  private persist(): void {
    if (this.storage === null) return;
    try {
      this.storage.setItem(STORAGE_KEY, serializeStorage({ version: LOG_VERSION, recordings: this.allRecordings() }));
    } catch {
      // private mode / quota — the recording still lives in memory
    }
  }

  private load(): void {
    if (this.storage === null) return;
    try {
      const text = this.storage.getItem(STORAGE_KEY);
      if (text !== null) this.recordings = parseStorage(text).recordings;
    } catch {
      this.recordings = [];
    }
  }

  listRecordings(): RecordingSummary[] {
    return this.allRecordings()
      .map((r) => ({
        id: r.id,
        title: r.title,
        createdAt: r.createdAt,
        entryCount: r.entries.length,
        commentCount: Object.keys(r.comments).length,
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  getRecording(id: string): StoredRecording | null {
    return this.allRecordings().find((r) => r.id === id) ?? null;
  }

  deleteRecording(id: string): void {
    this.recordings = this.recordings.filter((r) => r.id !== id);
    if (this.recording?.id === id) this.recording = null;
    this.persist();
    this.onChange?.();
  }

  setComment(id: string, seq: number, text: string): void {
    const rec = this.allRecordings().find((r) => r.id === id);
    if (rec === undefined) return;
    const comments = { ...rec.comments };
    if (text === '') delete comments[String(seq)];
    else comments[String(seq)] = text;
    const updated: StoredRecording = { ...rec, comments, updatedAt: new Date(this.now()).toISOString() };
    this.recordings = this.recordings.map((r) => (r.id === id ? updated : r));
    if (this.recording?.id === id) this.recording = updated;
    this.persist();
    this.onChange?.();
  }

  getComment(id: string, seq: number): string | undefined {
    return this.getRecording(id)?.comments[String(seq)];
  }

  // ——— export (text-only JSON bug files; downloads land wherever the browser saves) ———

  exportOne(id: string): string | null {
    const rec = this.getRecording(id);
    return rec === null ? null : serializeBugFile(rec, new Date(this.now()).toISOString());
  }

  exportAll(): string {
    return serializeClusterFile(this.allRecordings(), new Date(this.now()).toISOString());
  }

  destroy(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.safetyTimer !== null) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    if (this.beaconFn !== null && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.onPageHide);
    }
    this.parent.removeEventListener('keydown', this.onCapture, true);
    this.parent.removeEventListener('compositionend', this.onCapture, true);
    this.parent.removeEventListener('click', this.onCapture, true);
    this.parent.removeEventListener('keydown', this.onBubble);
    this.parent.removeEventListener('compositionend', this.onBubble);
    this.parent.removeEventListener('click', this.onBubble);
  }
}

/** Browser download of a text file (export-one / export-all). */
export function downloadText(filename: string, text: string): void {
  const a = document.createElement('a');
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch {
    // jsdom / no createObjectURL: data-URL fallback
    a.href = `data:application/json;charset=utf-8,${encodeURIComponent(text)}`;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}
