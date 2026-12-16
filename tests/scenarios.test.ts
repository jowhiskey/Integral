// @vitest-environment jsdom
// The pinned replay scenarios: one execution per scenario, each driving the
// real controller through a key script and asserting the invariants after every
// key plus the ruled end state (see tests/scenario.ts).

import { describe, it } from 'vitest';

import { demoVocabulary } from '../demo/cases.js';
import { runScenario } from './scenario.js';
import { SCENARIOS } from './scenarios/index.js';

const VOCAB = demoVocabulary();

describe('replay scenarios', () => {
  it('has a scenario list to run', () => {
    if (SCENARIOS.length === 0) throw new Error('no scenarios pinned');
  });

  it('pins unique ids', () => {
    const ids = SCENARIOS.map((s) => s.id);
    if (new Set(ids).size !== ids.length) throw new Error(`duplicate scenario id in ${ids.join(', ')}`);
  });

  it.each(SCENARIOS.map((s) => [s.id, s] as const))('%s', (_id, scenario) => {
    runScenario(scenario, { vocabulary: VOCAB });
  });
});
