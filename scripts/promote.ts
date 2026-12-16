// promote — turn a triage bucket into a replay scenario draft (dogfood loop v3).
//
// Usage:
//   pnpm promote                       list the newest triage artifact's buckets
//   pnpm promote <bucket-id>           write tests/scenarios/drafts/<slug>.ts
//   pnpm promote <bucket-id> --force   overwrite an existing draft
//   pnpm promote --artifact <file>     read a specific triage artifact
//   pnpm promote --dir <dir>           read a different log directory
//
// The durable testlog stays the source of truth for the states: the artifact
// carries the shrunk repro, the log carries the entries the repro points at. The
// seeded files are plain data — see scripts/promote-core.ts.
//
// Run via `pnpm promote` — the .mjs runner loads this module through vite's SSR
// pipeline (Node cannot resolve the repo's .js→.ts specifiers directly).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseBatch, type LogBatch } from '../demo/logger-core.js';
import { draftFromBucket, draftSource } from './promote-core.js';
import { sessionsFromIncidents, type TriageArtifact } from './triage-core.js';

const LOG_FILE_RE = /^testlog-.*\.jsonl$/;
const ARTIFACT_RE = /^triage-.*\.json$/;
const DRAFTS_DIR = join('tests', 'scenarios', 'drafts');
const DRAFT_IMPORT = '../../scenario.js';

/** Load every batch line of the testlog dir. */
export function loadBatches(dir: string, files: readonly string[]): { batches: LogBatch[]; warnings: string[] } {
  const batches: LogBatch[] = [];
  const warnings: string[] = [];
  for (const f of files) {
    const lines = readFileSync(join(dir, f), 'utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line === '') continue;
      try {
        batches.push(parseBatch(line));
      } catch (e) {
        warnings.push(`${f}:${i + 1}: ${(e as Error).message}`);
      }
    }
  }
  return { batches, warnings };
}

/** The newest triage artifact in the dir, or the one named. */
export function newestArtifact(dir: string, named: string | undefined): string {
  if (named !== undefined) return resolve(named);
  const files = readdirSync(dir)
    .filter((f) => ARTIFACT_RE.test(f))
    .sort();
  if (files.length === 0) throw new Error(`promote: no triage-*.json artifact in ${dir} — run \`pnpm triage\` first`);
  return join(dir, files[files.length - 1]);
}

/** Positional args plus the value flags, so `--dir`/`--artifact` take a value. */
function parseArgs(argv: readonly string[]): { positional: string[]; flags: Record<string, string | true> } {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') {
      flags.force = true;
    } else if (arg === '--dir' || arg === '--artifact') {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`promote: ${arg} needs a value`);
      flags[arg.slice(2)] = value;
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

export function main(argv: readonly string[]): void {
  const { positional, flags } = parseArgs(argv);
  const dir = resolve(typeof flags.dir === 'string' ? flags.dir : join(process.cwd(), 'testlog'));
  const artifactPath = newestArtifact(dir, typeof flags.artifact === 'string' ? flags.artifact : undefined);
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as TriageArtifact;
  const logFiles = readdirSync(dir).filter((f) => LOG_FILE_RE.test(f));
  const { batches, warnings } = loadBatches(dir, logFiles);
  for (const w of warnings) console.warn(`warning: ${w}`);
  const sessions = sessionsFromIncidents(batches);
  const bucketId = positional[0];

  if (bucketId === undefined) {
    console.log(`promote: ${artifact.buckets.length} bucket(s) in ${artifactPath}`);
    for (const bucket of artifact.buckets) {
      const session = sessions.find((s) => s.id === bucket.repro.sessionId);
      const head = `  ${bucket.id} [${bucket.signature.opClass} | ${bucket.signature.outcome}] ${bucket.flags.length} flag(s), ${bucket.repro.shrunkTo} entries`;
      if (session === undefined) {
        console.log(`${head} — session not in the log`);
        continue;
      }
      const { refusals } = draftFromBucket(session, bucket);
      const state =
        refusals.length === 0
          ? 'promotable'
          : `partial — ${refusals.length} entr${refusals.length === 1 ? 'y' : 'ies'} not replayable as keys (${refusals
              .map((r) => `${r.seq}:${r.reason}`)
              .join(', ')})`;
      console.log(`${head} — ${state}`);
    }
    console.log('promote: `pnpm promote <bucket-id>` writes the draft scenario');
    return;
  }

  const bucket = artifact.buckets.find((b) => b.id === bucketId);
  if (bucket === undefined) throw new Error(`promote: no bucket ${JSON.stringify(bucketId)} in ${artifactPath}`);
  const session = sessions.find((s) => s.id === bucket.repro.sessionId);
  if (session === undefined) throw new Error(`promote: session ${bucket.repro.sessionId} is not in the log (pruned?)`);
  const { draft, refusals } = draftFromBucket(session, bucket);
  const draftsDir = join(process.cwd(), DRAFTS_DIR);
  const target = join(draftsDir, `${draft.id}.ts`);
  if (existsSync(target) && flags.force !== true) {
    throw new Error(`promote: ${target} exists — pass --force to overwrite`);
  }
  mkdirSync(draftsDir, { recursive: true });
  writeFileSync(target, draftSource(draft, bucket.comments, DRAFT_IMPORT), 'utf8');
  console.log(`promote: wrote ${target}`);
  console.log(`promote: ${draft.keys.length} key(s) from ${bucket.repro.shrunkTo} repro entries`);
  if (refusals.length > 0) {
    console.warn('promote: not replayable as keys — finish the script by hand:');
    for (const r of refusals) console.warn(`  seq ${r.seq}: ${r.reason}`);
  }
  console.log('promote: confirm with `pnpm test:drafts`, then FREEZE=1 once fixed');
}
