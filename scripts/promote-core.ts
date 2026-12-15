// promote-core — the mechanical half of "a fixed bug becomes a test".
//
// A triage bucket already holds a ddmin-shrunk repro: the entries that still
// reproduce a flagged incident. Everything a replay scenario needs is in there —
// the seed state at `seedSeq`, the key presses that followed, and the state the
// bug was seen in at `flagSeq`. This module lifts that out into a DRAFT scenario
// and renders it as a source file. It never guesses the ruled result: a draft
// carries the RECORDED (pre-fix) state as `origin.observed`, which is what makes
// it a tripwire — it fails the moment the behaviour changes, and that failure is
// the signal to freeze the new state as the expectation.
//
// Clicks, IME commits and case loads cannot be expressed as a key script; those
// incidents are refused with a reason instead of being promoted half-blind (a
// click's meaning is a position, not a character).

import type { Envelope } from '../src/ast/index.js';
import type { Caret } from '../src/engine/index.js';
import { resolveAt, type InputEvent, type TestEntry } from '../demo/logger-core.js';
import type { ScenarioDraft, ScenarioState } from '../tests/scenario.js';
import type { TriageBucket, TriageSession } from './triage-core.js';

/** One entry of a repro that cannot be replayed by a key script. */
export interface PromoteRefusal {
  readonly seq: number;
  readonly reason: string;
}

/** The script entry for one recorded key input; null for anything else. */
export function scriptSpecOf(input: InputEvent): string | null {
  if (input.kind !== 'key') return null;
  const mods =
    (input.mods.includes('C') ? 'Ctrl+' : '') +
    (input.mods.includes('S') ? 'Shift+' : '') +
    (input.mods.includes('A') ? 'Alt+' : '') +
    (input.mods.includes('M') ? 'Meta+' : '');
  return `${mods}${input.key === ' ' ? 'Space' : input.key}`;
}

/** A state at one entry, resolved through the recorder's cumulative diff walk. */
function stateAt(entries: readonly TestEntry[], seq: number): ScenarioState {
  const resolved = resolveAt(entries, seq);
  return { envelope: resolved.ast as Envelope, caret: resolved.caret as Caret };
}

/** A file-name-safe slug for a bucket signature. */
export function slugOf(bucket: TriageBucket): string {
  const part = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const op = part(bucket.signature.opClass) || 'op';
  const outcome = part(bucket.signature.outcome) || 'outcome';
  return `scn-${op}-${outcome}`;
}

/**
 * Lift a bucket's repro into a draft: the seed state, the key script, and the
 * recorded pre-fix state as `origin.observed`. Refusals name every entry that
 * could not be expressed as a key press — a non-empty list means the draft
 * replays only part of the incident and must be finished by hand.
 */
export function draftFromBucket(
  session: TriageSession,
  bucket: TriageBucket,
): { draft: ScenarioDraft; refusals: PromoteRefusal[] } {
  const entries = session.entries;
  const kept = bucket.repro.entries.map((e) => e.seq);
  const seedSeq = bucket.repro.seedSeq;
  const refusals: PromoteRefusal[] = [];
  if (kept.length === 0 || kept[0] !== seedSeq) {
    refusals.push({ seq: seedSeq, reason: 'seed-not-in-repro' });
  }
  const keys: string[] = [];
  for (const seq of kept) {
    if (seq <= seedSeq) continue;
    const spec = scriptSpecOf(entries[seq].input);
    if (spec === null) refusals.push({ seq, reason: `input:${entries[seq].input.kind}` });
    else keys.push(spec);
  }
  const draft: ScenarioDraft = {
    id: slugOf(bucket),
    rules: [],
    note: '',
    seed: stateAt(entries, seedSeq),
    keys,
    origin: {
      bucket: bucket.id,
      session: session.id,
      flagSeq: bucket.repro.flagSeq,
      observed: stateAt(entries, bucket.repro.flagSeq),
    },
  };
  return { draft, refusals };
}

/** JSON with unquoted object keys and a caller-chosen indent, so a generated
 *  file reads like the hand-written scenarios next to it. */
function jsonish(value: unknown, indent: string): string {
  return JSON.stringify(value, null, 2)
    .replace(/"([A-Za-z_][A-Za-z0-9_]*)":/g, '$1:')
    .replace(/\n/g, `\n${indent}`);
}

/** One recorded state as a source block (`envelope` expanded, `caret` inline —
 *  a caret is short and reads better on one line). */
function stateBlock(state: ScenarioState, indent: string): string {
  const inner = `${indent}  `;
  return `{\n${inner}envelope: ${jsonish(state.envelope, inner)},\n${inner}caret: ${JSON.stringify(state.caret)},\n${indent}}`;
}

/** A single-quoted source string. */
const str = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** A key script as a one-line TS array. */
const keysBlock = (keys: readonly string[]): string =>
  `[${keys.map((k) => `'${k.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(', ')}]`;

/** The file header: provenance, how to use the draft, and the flag comments
 *  (verbatim — they are the operator's words about the incident). */
function header(draft: ScenarioDraft, comments: readonly string[]): string {
  const lines = [
    `// Promoted from ${draft.origin?.bucket ?? '?'} — session ${draft.origin?.session ?? '?'}, flag #${draft.origin?.flagSeq ?? '?'}.`,
    '// `origin.observed` is the state the incident was RECORDED in: this draft',
    '// fails when that state changes, which is how a fix announces itself.',
    '// Fill `rules` and `note` from the ruling, then confirm it still reproduces',
    '// with `pnpm test:drafts`; once the fix lands, freeze the new state with',
    '// `FREEZE=1 pnpm test:drafts` and move the frozen file into scenarios/.',
  ];
  if (comments.length > 0) {
    lines.push('//', '// Flag comments:');
    for (const c of comments) lines.push(`//   ${c.replace(/\n/g, ' ')}`);
  }
  return lines.join('\n');
}

/**
 * The draft source file (what `pnpm promote <bucket>` writes). `importPath` is
 * the relative path to tests/scenario.js from where the file will live.
 */
export function draftSource(draft: ScenarioDraft, comments: readonly string[], importPath: string): string {
  return `${header(draft, comments)}
import type { ScenarioDraft } from '${importPath}';

export const draft: ScenarioDraft = {
  id: ${str(draft.id)},
  rules: [],
  note: '',
  seed: ${stateBlock(draft.seed, '  ')},
  keys: ${keysBlock(draft.keys)},
  origin: {
    bucket: ${str(draft.origin?.bucket ?? '')},
    session: ${str(draft.origin?.session ?? '')},
    flagSeq: ${draft.origin?.flagSeq ?? 0},
    observed: ${stateBlock(draft.origin?.observed ?? draft.seed, '    ')},
  },
};
`;
}

/**
 * The frozen source file: the draft with its expectation filled from the state
 * the script produces now. Still a file for review — the human moves it into
 * `tests/scenarios/` and lists it in the index, so the adopted behaviour is an
 * explicit diff and never a silent snapshot update.
 */
export function frozenSource(draft: ScenarioDraft, expectState: ScenarioState, importPath: string): string {
  return `${header(draft, [])}
//
// FROZEN: \`expect\` is the state this script produces now. Review the diff
// against \`origin.observed\` — it must be exactly the ruled change.
// \`undoToSeed\` asserts the whole script undoes back to the seed byte-exactly;
// turn it off only when the ruling says an op of this script is not undoable.
import type { Scenario } from '${importPath}';

export const scenario: Scenario = {
  id: ${str(draft.id)},
  rules: [],
  note: '',
  seed: ${stateBlock(draft.seed, '  ')},
  keys: ${keysBlock(draft.keys)},
  expect: ${stateBlock(expectState, '  ')},
  undoToSeed: true,
  origin: {
    bucket: ${str(draft.origin?.bucket ?? '')},
    session: ${str(draft.origin?.session ?? '')},
    flagSeq: ${draft.origin?.flagSeq ?? 0},
    observed: ${stateBlock(draft.origin?.observed ?? draft.seed, '    ')},
  },
};
`;
}
