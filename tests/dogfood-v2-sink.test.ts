// Dogfood loop v2 (task ddb22f92, 2026-12-14) — chunk B pins: the dev-server
// testlog sink (demo/vite.config.ts helpers, driven directly — no HTTP): weekly
// JSONL files, one append-only line per batch with session id + client flush
// timestamp + sink receivedAt, schema validation, and 1-week rotation.
// Node environment (fs only). The temp store lives inside the worktree and is
// removed after the run.

import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  handleIngest,
  isoWeekOf,
  pruneTestlog,
  weekFileName,
  weekStartMs,
  KEEP_WEEKS,
} from '../demo/vite.config.js';

// repo rule: scratch files never leave the worktree — the store fixture is a
// mkdtemp under the repo root, deleted in afterEach.
const repoRoot = joinPath(dirname(fileURLToPath(import.meta.url)), '..');

let dirs: string[] = [];
function makeStore(): string {
  const dir = mkdtempSync(joinPath(repoRoot, 'testlog-sink-tmp-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const batch = (sessionId: string, n = 1) =>
  JSON.stringify({
    sessionId,
    flushedAt: '2026-12-14T10:00:00.000Z',
    entries: Array.from({ length: n }, (_, seq) => ({ seq, t: seq, input: { kind: 'key', type: 'keydown', key: '5', code: 'Digit5', mods: '' } })),
    flags: [],
  });

describe('dogfood v2 chunk B — sink: weekly files, append-only JSONL, validation', () => {
  it('ISO week math: 2026-12-14 is Monday of W51; 2027-01-01 belongs to 2026-W53', () => {
    expect(isoWeekOf(new Date('2026-12-14T12:00:00Z'))).toEqual({ year: 2026, week: 51 });
    expect(weekFileName(new Date('2026-12-14T12:00:00Z'))).toBe('testlog-2026-W51.jsonl');
    expect(isoWeekOf(new Date('2027-01-01T00:00:00Z'))).toEqual({ year: 2026, week: 53 });
    expect(weekStartMs(new Date('2026-12-14T12:00:00Z'))).toBe(Date.UTC(2026, 11, 14));
  });

  it('a valid POST batch is appended as ONE JSONL line carrying sessionId, flushedAt and the sink receivedAt; a second batch appends to the same weekly file', () => {
    const dir = makeStore();
    const now = new Date('2026-12-14T12:00:00Z');
    const r1 = handleIngest(dir, 'POST', batch('ses-1', 2), now);
    expect(r1.status).toBe(204);
    const r2 = handleIngest(dir, 'POST', batch('ses-1', 1), new Date('2026-12-15T09:00:00Z'));
    expect(r2.status).toBe(204);
    const file = joinPath(dir, 'testlog-2026-W51.jsonl');
    expect(existsSync(file)).toBe(true);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.length).toBe(2); // append-only: two batches, two lines
    const first = JSON.parse(lines[0]);
    expect(first.sessionId).toBe('ses-1');
    expect(first.flushedAt).toBe('2026-12-14T10:00:00.000Z');
    expect(first.receivedAt).toBe('2026-12-14T12:00:00.000Z'); // sink timestamp added per line
    expect(first.entries.length).toBe(2);
    expect(JSON.parse(lines[1]).receivedAt).toBe('2026-12-15T09:00:00.000Z');
  });

  it('batches landing in different weeks go to different files', () => {
    const dir = makeStore();
    handleIngest(dir, 'POST', batch('ses-a'), new Date('2026-12-14T12:00:00Z')); // W51
    handleIngest(dir, 'POST', batch('ses-b'), new Date('2026-12-21T12:00:00Z')); // W52
    expect(existsSync(joinPath(dir, 'testlog-2026-W51.jsonl'))).toBe(true);
    expect(existsSync(joinPath(dir, 'testlog-2026-W52.jsonl'))).toBe(true);
  });

  it('validation: non-POST → 405; junk body → 400 and nothing written; a batch missing entries → 400', () => {
    const dir = makeStore();
    const now = new Date('2026-12-14T12:00:00Z');
    expect(handleIngest(dir, 'GET', batch('s'), now).status).toBe(405);
    expect(handleIngest(dir, 'POST', 'not json', now).status).toBe(400);
    expect(handleIngest(dir, 'POST', JSON.stringify({ sessionId: 's', flushedAt: 't', entries: 'nope', flags: [] }), now).status).toBe(400);
    expect(handleIngest(dir, 'POST', JSON.stringify({ flushedAt: 't', entries: [], flags: [] }), now).status).toBe(400);
    expect(existsSync(joinPath(dir, weekFileName(now)))).toBe(false); // nothing appended
  });
});

describe('dogfood v2 chunk B — sink: rotation keeps the last KEEP_WEEKS weeks', () => {
  it('prune deletes weekly files whose week starts more than KEEP_WEEKS*7 days before the current week; keeps newer files and foreign files; missing dir is fine', () => {
    expect(KEEP_WEEKS).toBe(1); // owner ruling 2026-12-14: 1 week is enough
    const dir = makeStore();
    const files = [
      'testlog-2026-W44.jsonl', // old — deleted
      'testlog-2026-W49.jsonl', // week start 2026-12-07 - 7d? cutoff = W51 start (12-14) - 7d = 12-07 → W49 start 11-30 < cutoff → deleted
      'testlog-2026-W50.jsonl', // start 2026-12-07 >= cutoff → kept
      'testlog-2026-W51.jsonl', // current → kept
      'notes.txt', // foreign → kept
      'testlog-2026-W99.jsonl', // invalid week → kept (not a weekly file)
    ];
    for (const f of files) writeFileSync(joinPath(dir, f), 'x\n');
    const deleted = pruneTestlog(dir, new Date('2026-12-14T12:00:00Z'));
    expect(deleted.sort()).toEqual(['testlog-2026-W44.jsonl', 'testlog-2026-W49.jsonl']);
    expect(existsSync(joinPath(dir, 'testlog-2026-W50.jsonl'))).toBe(true);
    expect(existsSync(joinPath(dir, 'testlog-2026-W51.jsonl'))).toBe(true);
    expect(existsSync(joinPath(dir, 'notes.txt'))).toBe(true);
    expect(existsSync(joinPath(dir, 'testlog-2026-W99.jsonl'))).toBe(true);
    // a missing dir prunes to nothing, no throw
    expect(pruneTestlog(joinPath(dir, 'does-not-exist'), new Date())).toEqual([]);
  });

  it('handleIngest prunes on every ingest (rotation runs per write, not only at start)', () => {
    const dir = makeStore();
    writeFileSync(joinPath(dir, 'testlog-2026-W40.jsonl'), 'old\n');
    handleIngest(dir, 'POST', batch('ses-x'), new Date('2026-12-14T12:00:00Z'));
    expect(existsSync(joinPath(dir, 'testlog-2026-W40.jsonl'))).toBe(false);
    expect(existsSync(joinPath(dir, 'testlog-2026-W51.jsonl'))).toBe(true);
  });
});
