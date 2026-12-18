// The triage replayer (`scripts/triage-core.ts`) is the fix-session entry
// point: it replays a recorded log against the CURRENT engine. An entry kind
// the replayer cannot handle must fail here, never in the session that needs
// it — the leave-settle's removal (2026-12-18) left three `settleUnits` calls
// behind and broke `pnpm triage` outright with nothing to catch it.

import { describe, expect, it } from 'vitest';

import { replaySeqs } from '../scripts/triage-core.js';
import type { TestEntry } from '../demo/logger-core.js';

/** The replay seed: `50 mm`, the caret at the row start. */
const anchor = (): TestEntry => ({
  seq: 0,
  t: 0,
  input: { kind: 'session-open' },
  caret: { kind: 'row', path: [], index: 0 },
  ast: { v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 50 }, { type: 'unit', unit: 'mm' }] } },
  rects: {},
  styles: {},
});

const session = (entries: TestEntry[]) => ({ id: 'ses-pin-0', entries, flags: [] });

describe('the replay survives every entry kind it can meet', () => {
  it('a commit key and a tree-changing click replay without touching the tree', () => {
    const entries: TestEntry[] = [
      anchor(),
      { seq: 1, t: 1, input: { kind: 'key', type: 'keydown', key: 'Enter', code: 'Enter', mods: '' } },
      // A click that recorded a tree change: the old click-away settle, which
      // the engine no longer has. Nothing to replay — and never a throw.
      { seq: 2, t: 2, input: { kind: 'click' }, ast: { v: 2, root: null } },
    ];
    const { steps } = replaySeqs(session(entries), [0, 1, 2]);
    expect(steps.map((s) => s.replayOutcome)).toEqual(['none', 'none']);
    // The commit key leaves the recorded state exactly as it was: a match. The
    // click's recorded tree change cannot be reproduced, so it does not.
    expect(steps[0].match).toBe(true);
    expect(steps[1].match).toBe(false);
  });
});
