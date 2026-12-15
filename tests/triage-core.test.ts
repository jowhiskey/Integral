// Dogfood loop v2 (task ddb22f92, 2026-12-14) — chunk E pins: the mechanical
// triage pipeline's pure core (scripts/triage-core.ts). Sessions are built by
// driving the real engine with the same inputs the recorder would log; replay
// must reproduce them (verdict reproduces), hand-corrupted records must go
// stale (auto-prune), signatures bucket, and ddmin shrinks the representative
// repro. Node environment (no DOM). The CLI fixture store is a mkdtemp inside
// the worktree, removed after the run.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { toJSON } from '../src/ast/serialize.js';
import {
  applyOp,
  applyOps,
  decideBackspace,
  envelopeOf,
  initSession,
  redo as engineRedo,
  typeToken,
  undo as engineUndo,
  unitSetOf,
  type EditingState,
} from '../src/engine/index.js';
import { KEYMAP } from '../src/editor/keys.js';
import { serializeBatch, type Flag, type InputEvent, type LogBatch, type TestEntry } from '../demo/logger-core.js';
import {
  ddminShrink,
  isAnchorInput,
  isReplayableSession,
  opClassOf,
  outcomeOf,
  replaySeqs,
  replayWindow,
  sessionsFromBatches,
  signatureOf,
  structureClassOf,
  triageSessions,
  type TriageSession,
} from '../scripts/triage-core.js';
import { loadBatches, runTriage } from '../scripts/triage.js';

const repoRoot = joinPath(dirname(fileURLToPath(import.meta.url)), '..');

let dirs: string[] = [];
function makeStore(): string {
  const dir = mkdtempSync(joinPath(repoRoot, 'testlog-triage-tmp-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

// ——— test driver: record a session by driving the engine per input ———

const key = (k: string, mods = ''): InputEvent => ({ kind: 'key', type: 'keydown', key: k, code: '', mods });

/** Apply one input to the state the way the controller's key path does. */
function drive(state: EditingState, input: InputEvent): EditingState {
  if (input.kind !== 'key') throw new Error('test driver: keys only');
  const token = KEYMAP[input.key];
  if (input.mods.includes('C') || input.mods.includes('M')) {
    const k = input.key.toLowerCase();
    if (k === 'z') return engineUndo(state);
    if (k === 'y') return engineRedo(state);
    return state; // every other modified key: ignore
  }
  switch (input.key) {
    case 'ArrowLeft':
      return applyOp(state, { op: 'move', dir: 'left' });
    case 'ArrowRight':
      return applyOp(state, { op: 'move', dir: 'right' });
    case 'Backspace': {
      const d = decideBackspace(toJSON(state.root), state.caret, { units: unitSetOf(state) });
      if (d.kind === 'highlight') return state;
      return applyOps(state, d.ops);
    }
    default: {
      if (token === undefined) return state;
      try {
        return typeToken(state, token);
      } catch {
        return state; // defined no-op rejection
      }
    }
  }
}

/** Record a session: seq 0 is the full baseline (session-open), then one
// diff entry per input (a field appears only when changed — the recorder's
// diff rule). */
function record(inputs: InputEvent[], sessionId = 'ses-test'): TriageSession {
  let state = initSession();
  const entries: TestEntry[] = [];
  const baseAst = envelopeOf(state);
  const baseCaret = JSON.parse(JSON.stringify(state.caret)) as unknown;
  entries.push({ seq: 0, t: 0, input: { kind: 'session-open' }, caret: baseCaret, ast: baseAst, rects: {}, styles: {} });
  let prevAst = JSON.stringify(baseAst);
  let prevCaret = JSON.stringify(baseCaret);
  let t = 1;
  for (const input of inputs) {
    if (input.kind === 'commit') {
      // anchor entry: the FULL snapshot, like the recorder's recordCommit
      const ast = envelopeOf(state);
      const caret = JSON.parse(JSON.stringify(state.caret)) as unknown;
      entries.push({ seq: entries.length, t: t++, input, caret, ast });
      prevAst = JSON.stringify(ast);
      prevCaret = JSON.stringify(caret);
      continue;
    }
    state = drive(state, input);
    const ast = envelopeOf(state);
    const caret = JSON.parse(JSON.stringify(state.caret)) as unknown;
    const entry: TestEntry = { seq: entries.length, t: t++, input };
    const astS = JSON.stringify(ast);
    const caretS = JSON.stringify(caret);
    if (astS !== prevAst) (entry as Record<string, unknown>).ast = ast;
    if (caretS !== prevCaret) (entry as Record<string, unknown>).caret = caret;
    prevAst = astS;
    prevCaret = caretS;
    entries.push(entry);
  }
  return { id: sessionId, entries, flags: [] };
}

const flagAt = (session: TriageSession, seq: number, extra: Partial<Flag> = {}): Flag => ({
  id: `flag-${seq}`,
  seq,
  createdAt: '2026-12-14T12:00:00.000Z',
  ...extra,
});

// ——— sessions from batches ———

describe('sessionsFromBatches', () => {
  it('groups by session id, dedupes entries by seq and flags by id (last wins)', () => {
    const s1 = record([key('2'), key('+')], 'ses-a');
    const b1: LogBatch = { sessionId: 'ses-a', flushedAt: 't1', entries: s1.entries.slice(0, 2), flags: [flagAt(s1, 1, { comment: 'first' })] };
    const b2: LogBatch = {
      sessionId: 'ses-a',
      flushedAt: 't2',
      entries: [...s1.entries.slice(1), s1.entries[1]], // seq 1 re-sent (outbox retry) + seq 2
      flags: [flagAt(s1, 1, { comment: 'edited' })], // flag edit re-sent: last wins
    };
    const s2 = record([key('x')], 'ses-b');
    const b3: LogBatch = { sessionId: 'ses-b', flushedAt: 't3', entries: s2.entries, flags: [flagAt(s2, 1)] };
    const sessions = sessionsFromBatches([b1, b2, b3]);
    expect(sessions.map((s) => s.id).sort()).toEqual(['ses-a', 'ses-b']);
    const a = sessions.find((s) => s.id === 'ses-a')!;
    expect(a.entries.map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(a.flags).toHaveLength(1);
    expect(a.flags[0].comment).toBe('edited');
  });

  it('a deleted tombstone (last write) drops the flag', () => {
    const s1 = record([key('2'), key('+')], 'ses-c');
    const f = flagAt(s1, 1, { comment: 'bug' });
    const b1: LogBatch = { sessionId: 'ses-c', flushedAt: 't1', entries: s1.entries, flags: [f] };
    const b2: LogBatch = { sessionId: 'ses-c', flushedAt: 't2', entries: [], flags: [{ ...f, deleted: true }] };
    const sessions = sessionsFromBatches([b1, b2]);
    expect(sessions[0].flags).toHaveLength(0);
    // a tombstone followed by a re-flag (same id) revives it — last write wins
    const b3: LogBatch = { sessionId: 'ses-c', flushedAt: 't3', entries: [], flags: [f] };
    expect(sessionsFromBatches([b1, b2, b3])[0].flags).toHaveLength(1);
  });

  it('isReplayableSession: dense with a full baseline — gaps, a dropped baseline, or an empty log fail it', () => {
    expect(isReplayableSession(record([key('2'), key('+')], 'ses-ok'))).toBe(true);
    const full = record([key('2'), key('+'), key('3')], 'ses-x');
    // seq gap (a lost batch): entries 0,2,3
    expect(isReplayableSession({ id: 'ses-gap', entries: [full.entries[0], full.entries[2], full.entries[3]], flags: [] })).toBe(false);
    // baseline dropped (the outbox cap drops oldest first — the full baseline goes first)
    expect(isReplayableSession({ id: 'ses-nb', entries: full.entries.slice(1), flags: [] })).toBe(false);
    expect(isReplayableSession({ id: 'ses-empty', entries: [], flags: [] })).toBe(false);
  });

  it('triage over a gapped or baseline-less session prunes its flags as incomplete-log — no crash, no wrong-entry verdicts, intact sessions untouched', () => {
    const good = record([key('2'), key('+')], 'ses-good');
    const flagGood = flagAt(good, 2);
    good.flags = [flagGood];
    const full = record([key('2'), key('+'), key('3')], 'ses-x');
    const gapped: TriageSession = {
      id: 'ses-gap',
      entries: [full.entries[0], full.entries[2], full.entries[3]],
      flags: [flagAt(full, 2, { id: 'flag-gap' })],
    };
    const baselineless: TriageSession = {
      id: 'ses-nb',
      entries: full.entries.slice(1),
      flags: [flagAt(full, 1, { id: 'flag-nb' })],
    };
    const artifact = triageSessions([good, gapped, baselineless], { now: () => new Date('2026-12-14T12:00:00Z') });
    // both broken sessions' flags pruned with the explicit reason
    const pruned = artifact.pruned.filter((p) => p.reason === 'incomplete-log');
    expect(pruned.map((p) => p.flagId).sort()).toEqual(['flag-gap', 'flag-nb']);
    expect(pruned.every((p) => p.seq >= 0)).toBe(true);
    // the intact session still buckets normally
    expect(artifact.buckets.flatMap((b) => b.flags.map((f) => f.flagId))).toEqual([flagGood.id]);
    expect(artifact.source.flags).toBe(3);
  });
});

// ——— replay verdicts ———

describe('replayWindow', () => {
  it('reproduces a driven session (typing, moves, backspace, undo) end to end', () => {
    const inputs = [key('2'), key('+'), key('3'), key('ArrowLeft'), key('5'), key('Backspace'), key('ArrowRight'), key('c', 'C'), key('z')];
    const s = record(inputs);
    const flag = flagAt(s, s.entries.length - 1);
    const r = replayWindow(s, flag);
    expect(r.flagMatch).toBe(true);
    expect(r.firstMismatchSeq).toBeNull();
    expect(r.steps.every((st) => st.match)).toBe(true);
  });

  it('a hand-corrupted post-state at the flag goes stale with the mismatch seq', () => {
    const s = record([key('2'), key('+'), key('3')]);
    const flag = flagAt(s, 3);
    // corrupt the recorded ast at the flag entry (as if HEAD used to produce this)
    (s.entries[3] as Record<string, unknown>).ast = { v: 1, root: { type: 'num', value: 9 } };
    const r = replayWindow(s, flag);
    expect(r.flagMatch).toBe(false);
    expect(r.firstMismatchSeq).toBe(3);
  });

  it('a flag whose seq is outside the log is a mismatch (pruned as outside-log)', () => {
    const s = record([key('2')]);
    const r = replayWindow(s, flagAt(s, 99));
    expect(r.flagMatch).toBe(false);
  });

  it('re-seeds at a mid-stream commit anchor (full snapshot)', () => {
    const s = record([key('2'), key('+'), key('3'), { kind: 'commit' }, key('4'), key('5')]);
    expect(isAnchorInput({ kind: 'commit' })).toBe(true);
    expect(isAnchorInput(key('2'))).toBe(false);
    // entries: 0 baseline, 1 '2', 2 '+', 3 '3', 4 commit anchor, 5 '4', 6 '5' —
    // a window starting after the anchor (seq 4) uses the anchor as its seed
    const flag = flagAt(s, s.entries.length - 1, { window: { before: 1, after: 0 } });
    const r = replayWindow(s, flag);
    expect(r.seedSeq).toBe(4);
    expect(r.flagMatch).toBe(true);
    // and with the default window the in-window anchor still re-seeds mid-replay
    const flagAll = flagAt(s, s.entries.length - 1);
    const rAll = replayWindow(s, flagAll);
    expect(rAll.seedSeq).toBe(0);
    expect(rAll.flagMatch).toBe(true);
  });
});

// ——— signatures + bucketing ———

describe('signatures and buckets', () => {
  it('opClass / outcome / structureClass classify the flagged step', () => {
    const s = record([key('2'), key('+'), key('3'), key('ArrowLeft')]);
    expect(opClassOf(key('+'))).toBe('key:type:operator');
    expect(opClassOf(key('ArrowLeft'))).toBe('key:move');
    expect(opClassOf(key('~'))).toBe('key:type:unknown');
    expect(outcomeOf(s.entries[1])).toBe('tree');
    expect(outcomeOf(s.entries[4])).toBe('mech-noop'); // arrow: caret-only diff = the mechanical no-op candidate
    const noopEntry: TestEntry = { seq: 9, t: 9, input: key('ArrowLeft') }; // header-only: changed nothing
    expect(outcomeOf(noopEntry)).toBe('none');
    expect(structureClassOf(envelopeOf(initSession())).startsWith('root=null')).toBe(true);
    const sig = signatureOf(s, flagAt(s, 4));
    expect(sig.opClass).toBe('key:move');
    expect(sig.outcome).toBe('mech-noop');
    expect(sig.structureClass).toContain('expr:1'); // typed `2+3` is one expr cell row (glyph cell for +)
  });

  it('identical signatures bucket together; differing outcomes split', () => {
    const a = record([key('2'), key('+'), key('3')], 'ses-a');
    const b = record([key('5'), key('+'), key('7')], 'ses-b');
    const c = record([key('2'), key('+'), key('3'), key('ArrowLeft')], 'ses-c');
    a.flags = [flagAt(a, 3)];
    b.flags = [flagAt(b, 3)];
    c.flags = [flagAt(c, 4)];
    const artifact = triageSessions([a, b, c], { now: () => new Date('2026-12-14T13:00:00.000Z') });
    expect(artifact.format).toBe('integral-triage');
    expect(artifact.version).toBe(1);
    expect(artifact.pruned).toHaveLength(0);
    expect(artifact.buckets).toHaveLength(2);
    const treeBucket = artifact.buckets.find((bk) => bk.signature.outcome === 'tree')!;
    expect(treeBucket.flags.map((f) => f.sessionId).sort()).toEqual(['ses-a', 'ses-b']);
    expect(artifact.buckets.find((bk) => bk.signature.outcome === 'mech-noop')).toBeDefined();
  });

  it('stale flags auto-prune into artifact.pruned and never reach buckets', () => {
    const good = record([key('2'), key('+'), key('3')], 'ses-good');
    good.flags = [flagAt(good, 3, { comment: 'still broken' })];
    const stale = record([key('4'), key('+'), key('6')], 'ses-stale');
    (stale.entries[3] as Record<string, unknown>).ast = { v: 1, root: { type: 'num', value: 1 } };
    stale.flags = [flagAt(stale, 3, { comment: 'fixed already' })];
    const artifact = triageSessions([good, stale]);
    expect(artifact.buckets).toHaveLength(1);
    expect(artifact.buckets[0].flags[0].comment).toBe('still broken');
    expect(artifact.buckets[0].comments).toContain('still broken');
    expect(artifact.pruned).toHaveLength(1);
    expect(artifact.pruned[0]).toMatchObject({ sessionId: 'ses-stale', flagId: 'flag-3', reason: 'replay-mismatch', firstMismatchSeq: 3 });
  });
});

// ——— ddmin shrink ———

describe('ddminShrink', () => {
  it('shrinks removable no-op entries while the flag still reproduces', () => {
    // '2' then ArrowLeft at the left edge is a defined no-op — repeated no-ops
    // are removable without changing the flagged step's outcome.
    const inputs = [key('2'), key('ArrowLeft'), key('ArrowLeft'), key('ArrowLeft')];
    const s = record(inputs);
    // find the no-op tail entries (header-only: no ast, no caret diff)
    const noopSeqs = s.entries.slice(1).filter((e) => e.ast === undefined && e.caret === undefined).map((e) => e.seq);
    expect(noopSeqs.length).toBeGreaterThan(0);
    const flag = flagAt(s, s.entries.length - 1);
    const r = replayWindow(s, flag);
    expect(r.flagMatch).toBe(true);
    const shrunk = ddminShrink(s, flag, r);
    const universeSize = r.to - r.seedSeq + 1;
    expect(shrunk.kept).toContain(flag.seq);
    expect(shrunk.kept[0]).toBe(r.seedSeq);
    expect(shrunk.kept.length).toBeLessThan(universeSize);
    // the shrunk repro still reproduces the flag
    const seqs = shrunk.kept.slice().sort((x, y) => x - y);
    expect(replaySeqs(s, seqs).matchAt(flag.seq)).toBe(true);
  });
});

// ——— artifact shape ———

describe('triageSessions artifact', () => {
  it('emits the artifact shape: repro entries verbatim + facts + verbatim comments', () => {
    const s = record([key('2'), key('+'), key('3')], 'ses-art');
    s.flags = [flagAt(s, 3, { title: 'op gap', comment: 'plus landed in the wrong slot' })];
    const artifact = triageSessions([s], { now: () => new Date('2026-12-14T14:00:00.000Z'), files: ['testlog-2026-W50.jsonl'] });
    expect(artifact.generatedAt).toBe('2026-12-14T14:00:00.000Z');
    expect(artifact.source).toEqual({ files: ['testlog-2026-W50.jsonl'], sessions: 1, entries: 4, flags: 1 });
    const b = artifact.buckets[0];
    expect(b.verdict).toBe('reproduces');
    expect(b.repro.sessionId).toBe('ses-art');
    expect(b.repro.flagSeq).toBe(3);
    expect(b.repro.entries.every((e) => s.entries.includes(e))).toBe(true); // verbatim entries
    expect(b.repro.shrunkTo).toBeLessThanOrEqual(b.repro.shrunkFrom);
    expect(b.facts.steps).toBe(b.repro.entries.length - 1);
    expect(b.facts.matched).toBe(b.facts.steps);
    expect(b.comments).toEqual(['plus landed in the wrong slot']);
    expect(b.flags[0].title).toBe('op gap');
  });
});

// ——— CLI (fs fixtures inside the worktree, removed after) ———

describe('triage CLI', () => {
  it('loadBatches parses lines and collects warnings on bad lines', () => {
    const dir = makeStore();
    const s = record([key('2'), key('+')], 'ses-cli');
    const f = joinPath(dir, 'testlog-2026-W50.jsonl');
    writeFileSync(f, `${serializeBatch({ sessionId: 'ses-cli', flushedAt: 't1', entries: s.entries, flags: [flagAt(s, 2)] })}\nnot-json\n`, 'utf8');
    const { batches, warnings } = loadBatches(f);
    expect(batches).toHaveLength(1);
    expect(batches[0].entries).toHaveLength(3);
    expect(warnings).toHaveLength(1);
  });

  it('runTriage writes triage-<ts>.json into the dir and summarizes', () => {
    const dir = makeStore();
    const s = record([key('2'), key('+'), key('3')], 'ses-cli');
    writeFileSync(
      joinPath(dir, 'testlog-2026-W50.jsonl'),
      `${serializeBatch({ sessionId: 'ses-cli', flushedAt: 't1', entries: s.entries, flags: [flagAt(s, 3, { comment: 'wobbly' })] })}\n`,
      'utf8',
    );
    const { artifact, artifactPath, warnings } = runTriage(dir, () => new Date('2026-12-14T15:00:00.000Z'));
    expect(warnings).toHaveLength(0);
    expect(readdirSync(dir).some((f) => f.startsWith('triage-2026-12-14T15-00-00'))).toBe(true);
    const onDisk = JSON.parse(readFileSync(artifactPath, 'utf8'));
    expect(onDisk.format).toBe('integral-triage');
    expect(onDisk.buckets).toHaveLength(1);
    expect(onDisk.buckets[0].comments).toContain('wobbly');
    expect(artifact.source.files).toEqual(['testlog-2026-W50.jsonl']);
  });
});
