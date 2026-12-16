// @vitest-environment jsdom
// The promoted drafts: scenarios lifted out of recorded incidents
// (`pnpm promote`). A draft carries the RECORDED pre-fix state, so it asserts
// "the bug still reproduces" — the moment a fix lands it fails, and that failure
// is the signal to freeze the new state.
//
// Not part of the default suite: run it with `pnpm test:drafts`. Freezing is
// `FREEZE=1 pnpm test:drafts`, which writes `tests/scenarios/<id>.frozen.ts` for
// review — adopting the behaviour is a deliberate move into `scenarios/` plus one
// line in its index, never a silent snapshot update.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { demoVocabulary } from '../demo/cases.js';
import { frozenSource } from '../scripts/promote-core.js';
import { driveScript, type ScenarioDraft } from './scenario.js';

const RUN = process.env.DRAFTS === '1';
const FREEZE = process.env.FREEZE === '1';
const VOCAB = demoVocabulary();

const modules = import.meta.glob<{ draft: ScenarioDraft }>('./scenarios/drafts/*.ts', { eager: true });
const DRAFTS = Object.entries(modules).map(([path, mod]) => ({ path, draft: mod.draft }));

describe.runIf(RUN)('replay drafts — recorded pre-fix state', () => {
  it('has drafts to run', () => {
    expect(DRAFTS.length, 'no drafts in tests/scenarios/drafts — promote a bucket first').toBeGreaterThan(0);
  });

  it.each(DRAFTS.map((d) => [d.draft.id, d] as const))('%s', (_id, { draft }) => {
    driveScript(draft, { vocabulary: VOCAB }, (final) => {
      if (FREEZE) {
        const target = join(process.cwd(), 'tests', 'scenarios', `${draft.id}.frozen.ts`);
        writeFileSync(target, frozenSource(draft, final, '../scenario.js'), 'utf8');
        console.info(`froze ${draft.id} → ${target} (review the diff vs origin.observed, then move it)`);
        return;
      }
      expect(
        final,
        `${draft.id} no longer reproduces the recorded state — the behaviour changed; freeze it with FREEZE=1 pnpm test:drafts`,
      ).toEqual(draft.origin?.observed);
    });
  });
});
