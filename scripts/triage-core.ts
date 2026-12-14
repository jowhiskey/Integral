// triage-core — the PURE core of the mechanical triage pipeline (dogfood loop
// v2, scope item 6): load a cycle's JSONL batches into sessions, slice each
// flag's incident window, re-replay the window against the CURRENT engine
// (verdict: reproduces / stale — stale flags auto-prune), attach a per-incident
// signature (op class, structure class, outcome incl. the engine noop tag),
// bucket identical signatures, ddmin-shrink one representative per bucket, and
// build the triage artifact (shrunk repro + structured facts + verbatim
// comments) that a triage session consumes instead of raw JSONL.
//
// Dev-only tooling — scripts/ is not part of the published package (only dist
// is), and nothing here is imported by src/ or demo/. Pure data in / data out:
// no fs, no DOM — the CLI (scripts/triage.ts) owns the filesystem.
//
// REPLAY MODEL: the recorder logs one entry per input with the resulting
// machine state as a diff chain. The replayer walks a window entry by entry,
// mapping each InputEvent to the same engine calls the controller's keydown
// path makes (classifyKey → typeToken / applyOp move / resolveBoundary /
// decideBackspace+applyOps / decideDelete+applyOps / undo / redo /
// insertSubscript), carrying the small controller-transient state the key path
// owns (pending dead-^, the D5 highlight arm, the typing-run marker, the V2
// vertical memory). Anchor entries (session-open / record-start / commit /
// case-load — full snapshots) re-seed the replayed state verbatim from the
// record, so controller effects outside this model (suggest box, settle on
// click) never poison the window: the next anchor re-syncs. After every step
// the replayed (ast, caret) is compared with the recorded resolveAt state —
// the flag verdict is the match at the flag's own seq.

import { toJSON } from '../src/ast/serialize.js';
import { ValidationError } from '../src/ast/validation.js';
import {
  applyOp,
  applyOps,
  birthsImplicitPair,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  EngineError,
  envelopeOf,
  initSession,
  insertSubscript,
  redo,
  resolveBoundary,
  sameCaret,
  settleUnits,
  typeToken,
  undo,
  unitSetOf,
  type Caret,
  type EditingState,
  type NavDir,
  type Path,
} from '../src/engine/index.js';
import { charFromCode, classifyKey, deadComposedBase, deadCompositionBase, isTypingToken, KEYMAP } from '../src/editor/keys.js';
import { applyVerticalKey, wipeSideways, type VerticalMemory } from '../src/editor/vertical-memory.js';
import {
  deriveMechanicalNoop,
  resolveAt,
  sliceWindow,
  type Flag,
  type InputEvent,
  type LogBatch,
  type ResolvedState,
  type TestEntry,
} from '../demo/logger-core.js';

// ——— sessions from sink batches ———

/** One triage session: the entries of one continuous session (deduped by seq,
// in seq order) plus its flags (deduped by id, last write wins — the sink is
// append-only and flag edits/deletes are re-sent; a `deleted` tombstone wins
// and the flag is dropped). */
export interface TriageSession {
  readonly id: string;
  readonly entries: TestEntry[];
  readonly flags: Flag[];
}

export function sessionsFromBatches(batches: readonly LogBatch[]): TriageSession[] {
  const byId = new Map<string, { entries: Map<number, TestEntry>; flags: Map<string, Flag> }>();
  for (const b of batches) {
    let s = byId.get(b.sessionId);
    if (s === undefined) {
      s = { entries: new Map(), flags: new Map() };
      byId.set(b.sessionId, s);
    }
    for (const e of b.entries) s.entries.set(e.seq, e);
    for (const f of b.flags) s.flags.set(f.id, f);
  }
  return [...byId.entries()].map(([id, s]) => ({
    id,
    entries: [...s.entries.values()].sort((a, b) => a.seq - b.seq),
    flags: [...s.flags.values()].filter((f) => f.deleted !== true).sort((a, b) => a.seq - b.seq || (a.createdAt < b.createdAt ? -1 : 1)),
  }));
}

/** A session is honestly replayable: its entries are DENSE (entries[i].seq ===
 *  i — every consumer indexes by seq positionally) and entry 0 is a full
 *  baseline. Gaps are reachable by design (a lost batch, the in-page outbox
 *  cap dropping the oldest entries first — the baseline goes first — or a
 *  failed pagehide beacon), and a gapped or baseline-less session can only
 *  produce wrong verdicts or a resolveAt throw; triage prunes its flags with
 *  an explicit reason instead. */
export function isReplayableSession(session: TriageSession): boolean {
  const es = session.entries;
  if (es.length === 0) return false;
  if (es[0].ast === undefined || es[0].rects === undefined || es[0].styles === undefined) return false;
  return es.every((e, i) => e.seq === i);
}

// ——— signatures ———

/** The per-incident signature: op class (what was pressed), structure class
// (the shape of the formula at the flag), outcome (what the step did — the
// rejection name, the engine noop tag, or the diff class). */
export interface Signature {
  readonly opClass: string;
  readonly structureClass: string;
  readonly outcome: string;
}

/** The recorded InputEvent's key fields as a classifyKey input. */
function keyEventOf(input: Extract<InputEvent, { readonly kind: 'key' }>): {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
} {
  return {
    key: input.key,
    code: input.code === '' ? undefined : input.code,
    altKey: input.mods.includes('A'),
    ctrlKey: input.mods.includes('C'),
    metaKey: input.mods.includes('M'),
    shiftKey: input.mods.includes('S'),
  };
}

/** Op class of one input event: `key:<action-kind>[:<token-kind>]` for keys,
// the raw kind for everything else. */
export function opClassOf(input: InputEvent): string {
  if (input.kind !== 'key') return input.kind;
  const a = classifyKey(keyEventOf(input));
  if (a.kind !== 'type') return `key:${a.kind}`;
  return `key:type:${a.token === undefined ? 'unknown' : a.token.t}`;
}

/** Structure class of a resolved AST: root type + sorted node-type counts +
// depth + empty-cell count — a stable string for bucketing. */
export function structureClassOf(ast: unknown): string {
  const counts = new Map<string, number>();
  let depth = 0;
  let nulls = 0;
  const walk = (node: unknown, d: number): void => {
    if (node === null || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (typeof n.type === 'string') {
      counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
      depth = Math.max(depth, d);
    }
    if (n.args !== undefined && Array.isArray(n.args)) {
      for (const cell of n.args) {
        if (cell === null) nulls += 1;
        else walk(cell, d + 1);
      }
    }
    for (const key of Object.keys(n)) {
      if (key === 'type' || key === 'args') continue;
      const v = n[key];
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) walk(v, d + 1);
    }
  };
  const root = (ast as { root?: unknown } | null)?.root ?? null;
  if (root !== null) walk(root, 1);
  const countStr = [...counts.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([t, c]) => `${t}:${c}`).join(',');
  return `root=${root === null ? 'null' : ((root as { type?: string }).type ?? '?')};${countStr};d${depth};n${nulls}`;
}

/** Outcome class of one recorded entry: the rejection name, the engine noop
// tag, the derived mechanical-noop flag, or which diff fields the entry
// carries. */
export function outcomeOf(entry: TestEntry): string {
  if (entry.rejection !== undefined) return `reject:${entry.rejection.name}`;
  if (entry.noop !== undefined) return `noop:${entry.noop.cls}${entry.noop.rule !== undefined ? `:${entry.noop.rule}` : ''}`;
  if (deriveMechanicalNoop(entry)) return 'mech-noop'; // caret-only diff = the mechanical no-op candidate
  if (entry.ast !== undefined) return 'tree';
  return 'none';
}

export function signatureOf(session: TriageSession, flag: Flag): Signature {
  const entry = session.entries[flag.seq];
  const resolved = resolveAt(session.entries, flag.seq);
  return {
    opClass: opClassOf(entry.input),
    structureClass: structureClassOf(resolved.ast),
    outcome: outcomeOf(entry),
  };
}

// ——— mechanical replay ———

/** Input kinds that carry a full snapshot and re-seed the replay (anchors). */
const ANCHOR_KINDS: ReadonlySet<string> = new Set(['session-open', 'record-start', 'commit', 'case-load']);
export const isAnchorInput = (input: InputEvent): boolean => ANCHOR_KINDS.has(input.kind);

/** The replay carry: the engine state plus the controller-transient key-path
// state the replayer models (pending dead-^, D5 highlight arm, typing-run
// marker, V2 vertical memory). Reset at every anchor. */
interface Carry {
  state: EditingState;
  pendingDeadPow: boolean;
  highlighted: Path | null;
  lastAction: 'typing' | 'other';
  vmem: VerticalMemory;
}

const freshCarry = (): Carry => ({ state: initSession(), pendingDeadPow: false, highlighted: null, lastAction: 'other', vmem: new Map() });

/** Re-seed the carry from a recorded anchor entry (full snapshot). */
function seedFrom(resolved: ResolvedState): Carry {
  const carry = freshCarry();
  try {
    let state = initSession(resolved.ast);
    const caret = resolved.caret as Caret;
    if (caretResolvesIn(toJSON(state.root), caret)) {
      try {
        state = applyOp(state, { op: 'moveCaret', to: caret });
      } catch {
        // unresolvable recorded caret: keep initSession's — the step comparison reports it
      }
    }
    carry.state = state;
  } catch {
    // invalid recorded envelope: the carry stays empty — the step comparison reports it
  }
  return carry;
}

/** One typing token through the engine, mirroring the controller's typeKey:
// EngineError / ValidationError rejections are defined no-ops (state
// unchanged); the coalesce flag only groups undo units, so the tree/caret
// result is identical with or without it — the replayer passes it for parity. */
function applyTypeToken(carry: Carry, token: Parameters<typeof typeToken>[1]): { carry: Carry; outcome: string } {
  const coalesce = isTypingToken(token) && carry.lastAction === 'typing' && !birthsImplicitPair(carry.state, token);
  const logLen = carry.state.log.length;
  try {
    const next = typeToken(carry.state, token, { coalesce });
    if (next === carry.state) return { carry, outcome: 'silent' };
    const typingClass = isTypingToken(token);
    return {
      carry: { ...carry, state: next, lastAction: typingClass && !(coalesce && next.log.length > logLen) ? 'typing' : 'other' },
      outcome: 'tree',
    };
  } catch (e) {
    if (e instanceof EngineError) return { carry, outcome: `rule:${e.code}` };
    if (e instanceof ValidationError) return { carry, outcome: 'rule:validation' };
    throw e;
  }
}

/** Resolve an armed pending dead-^ with (at most) one typed token — the
// controller's resolvePendingPowToken: the power materializes first, then the
// token lands at the fresh exponent caret. */
function resolvePendingPowToken(carry: Carry, token: Parameters<typeof typeToken>[1] | undefined): { carry: Carry; outcome: string } {
  let c = { ...carry, pendingDeadPow: false };
  let r = applyTypeToken(c, { t: 'pow' });
  c = r.carry;
  if (token !== undefined && token.t !== 'pow') {
    r = applyTypeToken(c, token);
    c = r.carry;
  }
  return { carry: c, outcome: r.outcome };
}

/** The S-051 "key leaves the run" predicate (controller keyLeavesRun),
// re-derived from the raw key fields. */
function keyLeavesRun(ev: { key: string; ctrlKey: boolean; metaKey: boolean }): boolean {
  if (ev.key === 'Control' || ev.key === 'Shift' || ev.key === 'Alt' || ev.key === 'Meta') return false;
  if (ev.ctrlKey || ev.metaKey) {
    const k = ev.key.toLowerCase();
    return k !== 'z' && k !== 'y';
  }
  const token = KEYMAP[ev.key];
  if (ev.key.length !== 1 || token === undefined || token.t !== 'leaf') return true;
  return token.node.type !== 'sym' && token.node.type !== 'num';
}

/** One arrow key — the controller's moveKey: V2 vertical memory for up/down,
// the engine move op otherwise, wipe-on-sideways-exit. */
function applyMoveKey(carry: Carry, dir: NavDir): Carry {
  let c: Carry = { ...carry, lastAction: 'other' };
  const caret = c.state.caret;
  if (dir === 'up' || dir === 'down') {
    const res = applyVerticalKey(toJSON(c.state.root), caret, dir, c.vmem);
    c = { ...c, vmem: res.mem };
    if (sameCaret(res.caret, caret)) return c; // defined no-op
    if (res.fired) return { ...c, state: { ...c.state, caret: res.caret } }; // stored position won: pure placement
  }
  const next = applyOp(c.state, { op: 'move', dir });
  if (next !== c.state) {
    const vmem = dir === 'left' || dir === 'right' ? wipeSideways(toJSON(c.state.root), caret, next.caret, c.vmem) : c.vmem;
    return { ...c, state: next, vmem };
  }
  return c;
}

/** One Home/End press — the controller's moveBoundary (resolveBoundary). */
function applyBoundaryKey(carry: Carry, side: 'start' | 'end'): Carry {
  const c: Carry = { ...carry, lastAction: 'other' };
  const target = resolveBoundary(toJSON(c.state.root), c.state.caret, side);
  if (target === null || sameCaret(target, c.state.caret)) return c;
  return { ...c, state: { ...c.state, caret: target } };
}

/** One Backspace/Delete press — decide + applyOps with the D5 highlight arm
// carried across steps exactly like the controller (arm on 'highlight',
// confirm on the next BS/Del, any other input disarms). */
function applyDeleteKey(carry: Carry, backspace: boolean, ctrl: boolean, confirm: Path | null): { carry: Carry; outcome: string } {
  const c: Carry = { ...carry, lastAction: 'other', highlighted: null };
  const env = toJSON(c.state.root);
  try {
    const decision = backspace
      ? decideBackspace(env, c.state.caret, { ctrl, highlighted: confirm, units: unitSetOf(c.state) })
      : decideDelete(env, c.state.caret, { ctrl, highlighted: confirm, units: unitSetOf(c.state) });
    if (decision.kind === 'highlight' && decision.target !== undefined) {
      return { carry: { ...c, highlighted: decision.target }, outcome: 'highlight' };
    }
    const next = applyOps(c.state, decision.ops);
    if (next === c.state) return { carry: c, outcome: 'silent' };
    return { carry: { ...c, state: next }, outcome: 'tree' };
  } catch (e) {
    if (e instanceof EngineError) return { carry: c, outcome: `rule:${e.code}` };
    if (e instanceof ValidationError) return { carry: c, outcome: 'rule:validation' };
    throw e;
  }
}

/** Apply one recorded entry to the carry, mirroring the controller's handlers.
// `resolved` is the recorded post-state of this very entry — anchor inputs
// re-seed from it; every input's result is compared against it by the caller. */
function applyInput(carry: Carry, entry: TestEntry, resolved: ResolvedState): { carry: Carry; outcome: string } {
  if (isAnchorInput(entry.input)) return { carry: seedFrom(resolved), outcome: 'anchor' };
  if (entry.input.kind === 'click') {
    // Click path: discards the pending dead-^ and the highlight arm. The
    // mapped caret is not derivable without layout; the recorded entry says
    // which branch the real click took — a recorded tree change is the S-051
    // click-away settle (replayed as settleUnits, caret NOT placed), otherwise
    // the click placed the recorded post-caret (adopted, validated).
    let c: Carry = { ...carry, pendingDeadPow: false, highlighted: null, lastAction: 'other' };
    if (entry.ast !== undefined) {
      const settled = settleUnits(c.state);
      if (settled !== c.state) c = { ...c, state: settled };
      return { carry: c, outcome: 'tree' };
    }
    const caret = resolved.caret as Caret;
    if (caretResolvesIn(toJSON(c.state.root), caret)) {
      c = { ...c, state: { ...c.state, caret } };
    }
    return { carry: c, outcome: 'caret' };
  }
  if (entry.input.kind !== 'key') return { carry, outcome: 'none' };
  const input = entry.input;
  const ev = keyEventOf(input);
  if (input.type === 'compositionend') {
    if (!carry.pendingDeadPow) return { carry, outcome: 'none' };
    const base = deadCompositionBase(input.key);
    return resolvePendingPowToken(carry, base === null || base === '' ? undefined : KEYMAP[base]);
  }
  // S-051: a key that leaves the run settles first.
  let c = carry;
  if (keyLeavesRun(ev)) {
    const settled = settleUnits(c.state, { extendOpenUnit: c.lastAction === 'typing' });
    if (settled !== c.state) c = { ...c, state: settled, lastAction: 'other' };
  }
  // D5: every input disarms the highlight; only BS/Del receive it as confirm.
  const confirm = c.highlighted;
  c = { ...c, highlighted: null };
  if (c.pendingDeadPow && ev.key === 'Process') {
    const ch = charFromCode(input.code);
    return resolvePendingPowToken(c, ch === null ? undefined : KEYMAP[ch]);
  }
  let action = classifyKey(ev);
  if (action.kind === 'deadPow') {
    return { carry: { ...c, pendingDeadPow: true }, outcome: 'none' };
  }
  if (c.pendingDeadPow) {
    const composed = deadComposedBase(ev.key);
    if (ev.key === '=' || composed === '=') {
      c = { ...c, pendingDeadPow: false };
      if (ev.key !== '=') action = { kind: 'type', token: KEYMAP['='] };
    } else if (action.kind === 'type') {
      return resolvePendingPowToken(c, action.token);
    } else if (composed !== null) {
      return resolvePendingPowToken(c, KEYMAP[composed]);
    } else {
      c = { ...c, pendingDeadPow: false };
    }
  }
  switch (action.kind) {
    case 'ignore':
      return { carry: c, outcome: 'none' };
    case 'undo':
      return { carry: { ...c, state: undo(c.state), lastAction: 'other' }, outcome: 'tree' };
    case 'redo':
      return { carry: { ...c, state: c.state.redo.length > 0 ? redo(c.state) : c.state, lastAction: 'other' }, outcome: 'tree' };
    case 'move':
      return { carry: applyMoveKey(c, action.dir), outcome: 'caret' };
    case 'boundary':
      return { carry: applyBoundaryKey(c, action.side), outcome: 'caret' };
    case 'commit': {
      // K2/K3 commit key: the engine-side effect is the blur-settle (the
      // recorder logs the following 'commit' anchor entry, which re-seeds).
      const next = c.state.log.length > 0 ? settleUnits(c.state) : c.state;
      return { carry: { ...c, state: next, lastAction: 'other' }, outcome: next === c.state ? 'none' : 'tree' };
    }
    case 'backspace':
      return applyDeleteKey(c, true, action.ctrl, confirm);
    case 'delete':
      return applyDeleteKey(c, false, action.ctrl, confirm);
    case 'insertSubscript': {
      try {
        const next = insertSubscript(c.state);
        if (next === c.state) return { carry: { ...c, lastAction: 'other' }, outcome: 'silent' };
        return { carry: { ...c, state: next, lastAction: 'other' }, outcome: 'tree' };
      } catch (e) {
        if (e instanceof EngineError) return { carry: { ...c, lastAction: 'other' }, outcome: `rule:${e.code}` };
        throw e;
      }
    }
    case 'type': {
      if (action.token === undefined) return { carry: c, outcome: 'silent' }; // unknown token: handled key, no-op
      return applyTypeToken(c, action.token);
    }
  }
}

// ——— window replay + verdict ———

export interface ReplayStep {
  readonly seq: number;
  readonly input: InputEvent;
  readonly match: boolean;
  readonly replayOutcome: string;
  readonly recordedOutcome: string;
}

export interface ReplayResult {
  readonly from: number;
  readonly to: number;
  readonly seedSeq: number;
  readonly steps: ReplayStep[];
  /** The match at the flag's own seq — the verdict input. */
  readonly flagMatch: boolean;
  readonly firstMismatchSeq: number | null;
}

/** Replay the seq list `seqs` (ascending, seed first) and compare each step
// against the recorded resolveAt state. */
export function replaySeqs(
  session: TriageSession,
  seqs: readonly number[],
): { steps: ReplayStep[]; matchAt: (seq: number) => boolean } {
  const entries = session.entries;
  const steps: ReplayStep[] = [];
  let carry = seedFrom(resolveAt(entries, seqs[0]));
  for (let i = 1; i < seqs.length; i += 1) {
    const seq = seqs[i];
    const entry = entries[seq];
    const resolved = resolveAt(entries, seq);
    const r = applyInput(carry, entry, resolved);
    carry = r.carry;
    const match =
      JSON.stringify(envelopeOf(carry.state)) === JSON.stringify(resolved.ast) &&
      JSON.stringify(carry.state.caret) === JSON.stringify(resolved.caret);
    steps.push({ seq, input: entry.input, match, replayOutcome: r.outcome, recordedOutcome: outcomeOf(entry) });
  }
  return { steps, matchAt: (seq) => steps.find((s) => s.seq === seq)?.match ?? true };
}

/** Replay a flag's incident window; the verdict is the match at the flag seq. */
export function replayWindow(session: TriageSession, flag: Flag): ReplayResult {
  const entries = session.entries;
  const w = sliceWindow(entries.length, flag);
  if (w === null) {
    return { from: 0, to: entries.length - 1, seedSeq: 0, steps: [], flagMatch: false, firstMismatchSeq: null };
  }
  let seedSeq = 0;
  for (let i = w.from; i >= 0; i -= 1) {
    if (i === 0 || isAnchorInput(entries[i].input)) {
      seedSeq = i;
      break;
    }
  }
  const seqs: number[] = [];
  for (let i = seedSeq; i <= w.to; i += 1) seqs.push(i);
  const { steps, matchAt } = replaySeqs(session, seqs);
  const firstMismatch = steps.find((s) => !s.match) ?? null;
  return {
    from: w.from,
    to: w.to,
    seedSeq,
    steps,
    flagMatch: matchAt(flag.seq),
    firstMismatchSeq: firstMismatch?.seq ?? null,
  };
}

// ——— ddmin shrink ———

/** ddmin-shrink the window's removable entries (non-anchor, not the flagged
// step) while the flagged step still reproduces. Returns the kept seqs. */
export function ddminShrink(session: TriageSession, flag: Flag, result: ReplayResult): { kept: number[]; seedSeq: number; windowFrom: number; windowTo: number } {
  const entries = session.entries;
  const w = sliceWindow(entries.length, flag);
  const seedSeq = result.seedSeq;
  if (w === null) return { kept: [], seedSeq, windowFrom: 0, windowTo: entries.length - 1 };
  const universe: number[] = [];
  for (let i = seedSeq; i <= w.to; i += 1) universe.push(i);
  const removable = universe.filter((s) => s !== flag.seq && !isAnchorInput(entries[s].input));
  const reproduces = (kept: ReadonlySet<number>): boolean => {
    const seqs = universe.filter((s) => kept.has(s));
    return replaySeqs(session, seqs).matchAt(flag.seq);
  };
  let kept = new Set(universe);
  if (!reproduces(kept)) return { kept: universe, seedSeq, windowFrom: w.from, windowTo: w.to };
  let list = removable.slice();
  let n = 2;
  while (list.length > 0) {
    const size = Math.min(n, list.length);
    const chunks: number[][] = [];
    for (let i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
    let reduced = false;
    for (const chunk of chunks) {
      const trial = new Set(universe);
      for (const s of chunk) trial.delete(s);
      if (reproduces(trial)) {
        kept = trial;
        list = list.filter((s) => !chunk.includes(s));
        n = Math.max(2, n - 1);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (n >= list.length) break;
      n = Math.min(list.length, n * 2);
    }
  }
  return { kept: universe.filter((s) => kept.has(s)), seedSeq, windowFrom: w.from, windowTo: w.to };
}

// ——— artifact ———

export interface PrunedFlag {
  readonly sessionId: string;
  readonly flagId: string;
  readonly seq: number;
  readonly reason: string;
  readonly firstMismatchSeq?: number;
}

export interface BucketFlag {
  readonly sessionId: string;
  readonly flagId: string;
  readonly seq: number;
  readonly title?: string;
  readonly comment?: string;
}

export interface TriageBucket {
  readonly id: string;
  readonly signature: Signature;
  readonly verdict: 'reproduces';
  readonly flags: BucketFlag[];
  readonly repro: {
    readonly sessionId: string;
    readonly seedSeq: number;
    readonly flagSeq: number;
    readonly windowFrom: number;
    readonly windowTo: number;
    readonly shrunkFrom: number;
    readonly shrunkTo: number;
    readonly entries: TestEntry[];
  };
  readonly facts: {
    readonly windowSize: number;
    readonly steps: number;
    readonly matched: number;
    readonly firstMismatchSeq: number | null;
  };
  /** Verbatim owner comments: the flags' comments plus any per-step comments
  // carried on the repro's entries (imported exports pin them there). */
  readonly comments: string[];
}

export interface TriageArtifact {
  readonly format: 'integral-triage';
  readonly version: 1;
  readonly generatedAt: string;
  readonly source: {
    readonly files: readonly string[];
    readonly sessions: number;
    readonly entries: number;
    readonly flags: number;
  };
  readonly pruned: PrunedFlag[];
  readonly buckets: TriageBucket[];
}

/** Run the full triage over the loaded sessions. */
export function triageSessions(
  sessions: readonly TriageSession[],
  opts: { readonly now?: () => Date; readonly files?: readonly string[] } = {},
): TriageArtifact {
  const now = opts.now ?? (() => new Date());
  const pruned: PrunedFlag[] = [];
  const buckets = new Map<string, { signature: Signature; flags: BucketFlag[]; first: { session: TriageSession; flag: Flag; result: ReplayResult } }>();
  let entryCount = 0;
  let flagCount = 0;
  for (const session of sessions) {
    entryCount += session.entries.length;
    flagCount += session.flags.length;
    if (!isReplayableSession(session)) {
      // incomplete durable log (gaps / missing baseline): every verdict would
      // be a guess — prune the session's flags with an explicit reason
      for (const flag of session.flags) {
        pruned.push({ sessionId: session.id, flagId: flag.id, seq: flag.seq, reason: 'incomplete-log' });
      }
      continue;
    }
    for (const flag of session.flags) {
      const result = replayWindow(session, flag);
      if (!result.flagMatch) {
        pruned.push({
          sessionId: session.id,
          flagId: flag.id,
          seq: flag.seq,
          reason: sliceWindow(session.entries.length, flag) === null ? 'flag-seq-outside-log' : 'replay-mismatch',
          ...(result.firstMismatchSeq !== null ? { firstMismatchSeq: result.firstMismatchSeq } : {}),
        });
        continue;
      }
      const signature = signatureOf(session, flag);
      const key = JSON.stringify(signature);
      let b = buckets.get(key);
      if (b === undefined) {
        b = { signature, flags: [], first: { session, flag, result } };
        buckets.set(key, b);
      }
      b.flags.push({
        sessionId: session.id,
        flagId: flag.id,
        seq: flag.seq,
        ...(flag.title !== undefined ? { title: flag.title } : {}),
        ...(flag.comment !== undefined ? { comment: flag.comment } : {}),
      });
    }
  }
  const bucketList: TriageBucket[] = [...buckets.values()]
    .sort((a, b) => b.flags.length - a.flags.length)
    .map((b, i) => {
      const { session, flag, result } = b.first;
      const shrunk = ddminShrink(session, flag, result);
      const reproEntries = shrunk.kept.map((seq) => session.entries[seq]);
      const comments: string[] = [];
      for (const f of b.flags) if (f.comment !== undefined && f.comment !== '') comments.push(f.comment);
      for (const e of reproEntries) {
        const c = (e as { comment?: unknown }).comment;
        if (typeof c === 'string' && c !== '' && !comments.includes(c)) comments.push(c);
      }
      return {
        id: `bucket-${i + 1}`,
        signature: b.signature,
        verdict: 'reproduces' as const,
        flags: b.flags,
        repro: {
          sessionId: session.id,
          seedSeq: shrunk.seedSeq,
          flagSeq: flag.seq,
          windowFrom: shrunk.windowFrom,
          windowTo: shrunk.windowTo,
          shrunkFrom: result.to - result.seedSeq + 1,
          shrunkTo: shrunk.kept.length,
          entries: reproEntries,
        },
        facts: {
          windowSize: result.to - result.from + 1,
          steps: result.steps.length,
          matched: result.steps.filter((s) => s.match).length,
          firstMismatchSeq: result.firstMismatchSeq,
        },
        comments,
      };
    });
  return {
    format: 'integral-triage',
    version: 1,
    generatedAt: now().toISOString(),
    source: {
      files: opts.files ?? [],
      sessions: sessions.length,
      entries: entryCount,
      flags: flagCount,
    },
    pruned,
    buckets: bucketList,
  };
}
