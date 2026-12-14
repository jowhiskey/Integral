// Injectable no-op classifier (dogfood loop v2, 2026-12-14): the engine's
// swallow points — a typed rejection that is a defined no-op, the operand
// hard-rule contract gate folded into a same-state return, a movement that
// lands on the same caret — report their classification here. The DEFAULT IS
// PROD-SAFE: with no classifier installed, reportNoop does nothing beyond a
// counter increment — no listener allocation, no logging, no DOM — so the
// published bundle carries an inert hook. Embedding layers (the demo's test
// logger) install a classifier with setNoopClassifier; null detaches.

/** Why the input was a no-op. */
export type NoopClass =
  /** A named rule rejected the input (rule = the EngineError code, or
   *  'validation' for a fromJSON contract-gate rejection). */
  | 'rule'
  /** The operand hard-rule contract gate folded the op into the same-state
   *  return (rule = the gate code, 'contract-rejected'). */
  | 'gate'
  /** The outcome is byte-identical: same-state typing, same-caret movement. */
  | 'silent';

export interface NoopEvent {
  readonly cls: NoopClass;
  readonly rule?: string;
}

export type NoopClassifier = (event: NoopEvent) => void;

let classifier: NoopClassifier | null = null;
/** Total reports since module load. A swallow point wraps a deeper engine
 *  call (e.g. typeKey around typeToken) and can use this to tell whether the
 *  deeper layer already classified the very same input — no double-report. */
let reportCount = 0;

/** Install (or detach, with null) the no-op observer. Prod-safe: the default
 *  is null and reportNoop stays inert. */
export function setNoopClassifier(fn: NoopClassifier | null): void {
  classifier = fn;
}

/** Reports since module load — read-only counter for the no-double-report
 *  check at wrapping swallow points. */
export function noopReportCount(): number {
  return reportCount;
}

/** Report a swallowed no-op at an engine swallow point. Inert when no
 *  classifier is installed. */
export function reportNoop(cls: NoopClass, rule?: string): void {
  reportCount += 1;
  const fn = classifier;
  if (fn === null) return;
  fn(rule === undefined ? { cls } : { cls, rule });
}
