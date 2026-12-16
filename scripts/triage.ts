// triage — the mechanical triage CLI (dogfood loop v2, scope item 6): scan a
// cycle's testlog JSONL (weekly append-only files written by the dev-server
// sink), load the sessions, and emit one triage artifact per run to
// <dir>/triage-<timestamp>.json — buckets of identical signatures with a
// ddmin-shrunk repro, structured facts, and verbatim comments per bucket;
// stale flags (replay no longer reproduces on current HEAD) are auto-pruned
// into artifact.pruned.
//
// Run via `pnpm triage [dir]` — the .mjs runner loads this module through
// vite's SSR pipeline (Node cannot resolve the repo's .js→.ts specifiers
// directly). Dev-only tooling; scripts/ is not part of the published package.
//
// Usage: node scripts/triage.mjs [testlogDir]   (default: <repo>/testlog)

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseBatch, type LogBatch } from '../demo/logger-core.js';
import { sessionsFromIncidents, triageSessions, type TriageArtifact } from './triage-core.js';

const FILE_RE = /^testlog-.*\.jsonl$/;

/** Load one JSONL file into batches; unparseable lines are collected as
// warnings (the sink validates on write, so this is belt-and-braces). */
export function loadBatches(file: string): { batches: LogBatch[]; warnings: string[] } {
  const batches: LogBatch[] = [];
  const warnings: string[] = [];
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') continue;
    try {
      batches.push(parseBatch(line));
    } catch (e) {
      warnings.push(`${file}:${i + 1}: ${(e as Error).message}`);
    }
  }
  return { batches, warnings };
}

/** Run the triage over one testlog dir; returns the artifact (also written to
// <dir>/triage-<timestamp>.json). */
export function runTriage(dir: string, now: () => Date = () => new Date()): { artifact: TriageArtifact; artifactPath: string; warnings: string[] } {
  const files = readdirSync(dir).filter((f) => FILE_RE.test(f)).sort();
  const batches: LogBatch[] = [];
  const warnings: string[] = [];
  for (const f of files) {
    const r = loadBatches(join(dir, f));
    batches.push(...r.batches);
    warnings.push(...r.warnings);
  }
  const sessions = sessionsFromIncidents(batches);
  const artifact = triageSessions(sessions, { now, files });
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const artifactPath = join(dir, `triage-${stamp}.json`);
  writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  return { artifact, artifactPath, warnings };
}

export function main(argv: readonly string[]): void {
  const dir = resolve(argv[0] ?? join(process.cwd(), 'testlog'));
  const { artifact, artifactPath, warnings } = runTriage(dir);
  for (const w of warnings) console.warn(`warning: ${w}`);
  const b = artifact.buckets;
  console.log(
    `triage: ${artifact.source.incidents} incident(s), ${artifact.source.entries} entries, ${artifact.source.flags} flag(s) ` +
      `→ ${b.length} bucket(s), ${artifact.pruned.length} stale flag(s) pruned`,
  );
  for (const bucket of b) {
    console.log(
      `  ${bucket.id} [${bucket.signature.opClass} | ${bucket.signature.outcome}] ${bucket.flags.length} flag(s), ` +
        `repro ${bucket.repro.shrunkTo}/${bucket.repro.shrunkFrom} entries (flag seq ${bucket.repro.flagSeq})`,
    );
  }
  console.log(`artifact: ${artifactPath}`);
}
