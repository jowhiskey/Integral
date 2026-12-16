// recorder — the demo test logger's capture side: a PASSIVE instrument around
// the one case editor. It observes the input stream (capture-phase listeners on
// the editor container's parent, so the editor's own handlers always run first),
// samples the full machine state after each input, and appends one unified-diff
// entry per input to the in-page session. It never calls preventDefault, never
// mutates editor state, never touches the engine — instrumentation only.
//
// What leaves the page: INCIDENTS only. The step stream itself stays in the
// page — it feeds the step list and the incident slicer. A flagged moment is
// sliced into a self-contained incident (the seed anchor's full snapshot, the
// window's entries, the flag) and that is what the dev-server sink stores, so
// the durable log grows per flag, not per keystroke.
//
// Capture mechanics (keydown-only: the engine has no keyup-driven behavior):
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
//    the action and flushes synchronously — a case load mid-session is one
//    normal entry (input = case load).
//
// Element identity across the per-change MathML rebuild: the renderer assigns
// fresh uids per rebuild, so entries key elements by their STABLE AST path
// (pathKey) plus semantic keys for the uid-less elements (fences, separators,
// placeholders, fn heads, sub labels, seam markers).
//
// Dev-only demo code — NOT part of the published package.

import { toMathML, type Envelope } from '../src/ast/index.js';
import { caretAnchor, caretKey, classifyKey, pathKey, type EditorController, type RenderedMath } from '../src/editor/index.js';
import { envelopeOf } from '../src/engine/index.js';

import {
  buildIncident,
  diffSnapshots,
  serializeBatch,
  STYLE_WHITELIST,
  type Flag,
  type Incident,
  type InputEvent,
  type NoopTag,
  type Rect,
  type RejectionInfo,
  type Snapshot,
  type TestEntry,
} from './logger-core.js';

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

export interface RecorderOptions {
  readonly container: HTMLElement;
  /** Live controller lookup — survives the demo's controller re-creation (case load, blur-resume). */
  readonly getController: () => EditorController | null;
  readonly onChange?: () => void;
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
  private readonly now: () => number;
  private readonly parent: HTMLElement;
  sampler: GeometrySampler;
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
  constructor(options: RecorderOptions) {
    this.container = options.container;
    this.getController = options.getController;
    this.onChange = options.onChange;
    this.now = options.now ?? (() => Date.now());
    this.sampler = options.sampler ?? domGeometrySampler(options.container);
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
    if (this.cont === null) return;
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
    if (this.cont === null) {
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
    if (this.cont === null) return;
    this.pending = null;
    const ctl = this.getController();
    if (ctl === null) return;
    const snap = this.sample(ctl);
    const rejection = this.readRejection(pending, ctl);
    const anchor = pending.input.kind === 'case-load' || pending.input.kind === 'commit';
    const entry: TestEntry = {
      seq: this.cont.entries.length,
      t: pending.t,
      input: pending.input,
      ...(rejection === null ? {} : { rejection }),
      ...(noop === null ? {} : { noop }),
      ...(anchor ? diffSnapshots(null, snap) : diffSnapshots(this.contSnap, snap)),
    };
    this.cont.entries.push(entry);
    this.contSnap = snap;
    // gate no-ops auto-flag the session at THIS entry's seq (the entry was just
    // pushed, so flag()'s seq lands exactly on it): "the user did something and
    // nothing happened" at the contract gate is the reportable class. silent
    // no-ops are tag-only (the noop badge in the step list).
    if (noop !== null && noop.cls === 'gate') {
      this.flag(`auto-noop ${noop.cls}${noop.rule !== undefined ? ` ${noop.rule}` : ''}`);
    }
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
    }
    return { caret, caretRect, ast: env, mathml, rects, styles };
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
