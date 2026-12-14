// Demo dev-server config. Besides the svelte plugin it wires the dogfood-loop
// v2 TESTLOG SINK: a dev-only middleware appending the continuous emitter's
// JSON batches to an append-only JSONL store under <repo>/testlog/ (gitignored)
// — weekly files testlog-YYYY-Www.jsonl, one line per batch, each line carrying
// the session id, the client flush timestamp, and the sink's receivedAt.
// Rotation keeps the last 1 week (owner ruling 2026-12-14): files whose ISO
// week starts more than 7 days ago are deleted on server start and per ingest.
//
// The pure helpers are exported so tests pin them directly (tests/dogfood-v2-sink).
import { appendFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { parseBatch } from './logger-core.js';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The JSONL store lives at the repo root, gitignored — dev data, never committed. */
export const TESTLOG_DIR = join(HERE, '..', 'testlog');
export const INGEST_PATH = '/__testlog/ingest';
/** Rotation: keep the last N weeks (owner 2026-12-14: 1 week is enough). */
export const KEEP_WEEKS = 1;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** ISO-8601 week number of a date (UTC). */
export function isoWeekOf(date: Date): { year: number; week: number } {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day + 3); // Thursday of this week
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const fd = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - fd + 3);
  const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86400000));
  return { year: d.getUTCFullYear(), week };
}

/** The weekly JSONL file name for a date. */
export function weekFileName(date: Date): string {
  const { year, week } = isoWeekOf(date);
  return `testlog-${year}-W${String(week).padStart(2, '0')}.jsonl`;
}

/** Monday 00:00 UTC of the ISO week named by a file name (null if not a weekly file). */
export function weekStartOfFile(name: string): number | null {
  const m = /^testlog-(\d{4})-W(\d{2})\.jsonl$/.exec(name);
  if (m === null) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = Date.UTC(year, 0, 4); // always in ISO week 1
  const jan4monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86400000;
  return jan4monday + (week - 1) * 7 * 86400000;
}

/** Monday 00:00 UTC of the date's ISO week (the file's retention timestamp). */
export function weekStartMs(date: Date): number {
  return weekStartOfFile(weekFileName(date))!;
}

/** Delete weekly files whose week starts more than KEEP_WEEKS*7 days before the
 *  current week's start — i.e. rotation keeps the last KEEP_WEEKS weeks (owner
 *  2026-12-14: 1). Returns the deleted file names; runs on start and per ingest. */
export function pruneTestlog(dir: string, now: Date = new Date()): string[] {
  const cutoff = weekStartMs(now) - KEEP_WEEKS * 7 * 86400000;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const deleted: string[] = [];
  for (const name of names) {
    const start = weekStartOfFile(name);
    if (start === null || start >= cutoff) continue;
    try {
      unlinkSync(join(dir, name));
      deleted.push(name);
    } catch {
      // raced with another process — fine
    }
  }
  return deleted;
}

export interface IngestResult {
  readonly status: number;
  readonly line?: string;
}

/** Validate one batch body and append it as one JSONL line (append-only).
 *  Pure apart from the single appendFileSync — the tests drive this directly. */
export function handleIngest(dir: string, method: string | undefined, body: string, now: Date = new Date()): IngestResult {
  if (method !== 'POST') return { status: 405 };
  if (body.length > MAX_BODY_BYTES) return { status: 413 };
  let batch;
  try {
    batch = parseBatch(body);
  } catch {
    return { status: 400 };
  }
  const line = `${JSON.stringify({ ...batch, receivedAt: now.toISOString() })}\n`;
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, weekFileName(now)), line, 'utf8');
  pruneTestlog(dir, now);
  return { status: 204, line };
}

/** The connect middleware: reads the body, hands it to handleIngest. */
export function testlogIngestMiddleware(dir: string): (req: { method?: string; on: (ev: string, cb: (c?: unknown) => void) => void }, res: { statusCode: number; end: (msg?: string) => void }) => void {
  return (req, res) => {
    let body = '';
    let tooBig = false;
    req.on('data', (chunk?: unknown) => {
      body += String(chunk ?? '');
      if (body.length > MAX_BODY_BYTES) tooBig = true;
    });
    req.on('end', () => {
      if (tooBig) {
        res.statusCode = 413;
        res.end('batch too large');
        return;
      }
      const result = handleIngest(dir, req.method, body);
      res.statusCode = result.status;
      res.end(result.status === 204 ? undefined : `ingest ${result.status}`);
    });
  };
}

function testlogSinkPlugin(): Plugin {
  return {
    name: 'integral-testlog-sink',
    configureServer(server) {
      pruneTestlog(TESTLOG_DIR);
      server.middlewares.use(INGEST_PATH, testlogIngestMiddleware(TESTLOG_DIR));
    },
  };
}

export default defineConfig({
  plugins: [svelte(), testlogSinkPlugin()],
});
