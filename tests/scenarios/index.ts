// The pinned scenarios. Explicit imports, one file per fixed bug — a new entry
// is one line here plus its own file, and the diff is reviewable on its own.
//
// Drafts live in `drafts/` and are NOT listed here: they assert the recorded
// pre-fix state (a tripwire) and run under their own command until they are
// frozen into a pinned scenario.
import type { Scenario } from '../scenario.js';
import { scenario as assignFromRow } from './scn-assign-from-row.js';
import { scenario as numberSplitGap } from './scn-number-split-gap.js';
import { scenario as trailingOperator } from './scn-trailing-operator.js';

export const SCENARIOS: readonly Scenario[] = [trailingOperator, numberSplitGap, assignFromRow];
