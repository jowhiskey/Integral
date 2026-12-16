// The replay harness: a scenario is a seed state, a key script, and the ruled
// result. It drives the REAL controller through the DOM keydown path — the same
// route a browser takes — and checks the invariants after EVERY key, not just
// at the end.
//
// Why a scenario instead of a unit pin: caret stations and keystroke effects are
// only meaningful as a whole sequence through the editor. The reference for the
// expected result is the labelled rule in RULES.md (T/N/C/D/U/K/A), never a
// coordinate recorded from one run.
//
// The six invariants, per key:
//   1. the caret resolves in the current envelope;
//   2. the envelope survives fromJSON (the structural contract never sees an
//      illegal intermediate);
//   3. the caret paints (the overlay is anchored, not hidden);
//   4. where the row is evaluable, its projection is stable;
//   5. every swallow carries a no-op classification (no silent dead key);
//   6. a full re-render of the resulting envelope is byte-identical.
// Then: the final state equals `expect`, and (when `undoToSeed`) repeated undo
// restores the seed envelope and caret byte-exactly, with one more undo a
// harmless no-op.
//
// The same format carries a DRAFT: what the promoter lifts out of a recorded
// incident (`scripts/promote-core.ts`). A draft has no `expect` — it asserts the
// recorded pre-fix state, so it turns red the moment the bug is fixed (see
// tests/scenario-drafts.test.ts).

import { expect } from 'vitest';

import { fromJSON, isEvaluable, type Envelope, type StaticVocabulary } from '../src/ast/index.js';
import { EditorController } from '../src/editor/controller.js';
import {
  caretResolvesIn,
  envelopeOf,
  setNoopClassifier,
  type Caret,
  type NoopEvent,
} from '../src/engine/index.js';
import { shape } from './editor-support.js';

export interface ScenarioState {
  readonly envelope: Envelope;
  readonly caret: Caret;
}

/** Where a scenario came from. `observed` is the recorded PRE-FIX state —
 *  documentation for the fix, never asserted by a pinned scenario. */
export interface ScenarioOrigin {
  readonly bucket?: string;
  readonly session?: string;
  readonly flagSeq?: number;
  readonly observed?: ScenarioState;
}

export interface Scenario {
  /** Stable slug: `scn-<bug or rule>-<detail>`. */
  readonly id: string;
  /** The ruled labels this pins (RULES.md: T / N / C / D / U / K / A / OA-). */
  readonly rules: readonly string[];
  /** One line: the ruled behaviour, in the rule's own terms. */
  readonly note: string;
  readonly seed: ScenarioState;
  /** The key script. Plain characters are typed; named keys are used as-is
   *  (`Backspace`, `ArrowLeft`, `Space`, `Tab`); modifiers prefix with `+`
   *  (`Ctrl+Backspace`, `Ctrl+z`). */
  readonly keys: readonly string[];
  readonly expect: ScenarioState;
  /** True when the whole script must undo back to the seed byte-exactly. */
  readonly undoToSeed: boolean;
  readonly origin?: ScenarioOrigin;
}

/** A promoted recording, before the ruled result is known: everything a
 *  scenario has except `expect`, plus the state the bug was recorded in. */
export type ScenarioDraft = Omit<Scenario, 'expect' | 'undoToSeed'> & { readonly undoToSeed?: boolean };

/** The script-shaped part of a scenario or draft: what `driveScript` needs. */
export type ScriptSpec = Pick<Scenario, 'id' | 'seed' | 'keys'>;

const NAMED_KEYS: Readonly<Record<string, string>> = { Space: ' ' };

const MODIFIER_PREFIX = /^(Ctrl|Shift|Alt|Meta)\+(.*)$/;

/** A DOM keydown for one script entry. Typing keys carry no shift state: the
 *  key map reads `event.key`, so `*` is `*` on every layout.
 *
 *  Modifiers are peeled off the front rather than split on every `+`: `+` is a
 *  script key itself, so `'+'` means the plus key and `'Ctrl++'` still parses. */
function keyEvent(spec: string): KeyboardEvent {
  const mods = new Set<string>();
  let raw = spec;
  for (let m = MODIFIER_PREFIX.exec(raw); m !== null; m = MODIFIER_PREFIX.exec(raw)) {
    mods.add(m[1].toLowerCase());
    raw = m[2];
  }
  return new KeyboardEvent('keydown', {
    key: NAMED_KEYS[raw] ?? raw,
    ctrlKey: mods.has('ctrl'),
    shiftKey: mods.has('shift'),
    altKey: mods.has('alt'),
    metaKey: mods.has('meta'),
    bubbles: true,
    cancelable: true,
  });
}

/** Byte form of a state — the undo and no-op claims are byte claims. */
export const stateBytes = (state: ScenarioState): string => JSON.stringify(state);

/**
 * Drive a key script through a real controller and assert the per-key
 * invariants. `check` runs before teardown with the end state and an undo
 * helper, so a caller can assert its own expectation (pinned scenario) or freeze
 * one (draft).
 */
export function driveScript(
  spec: ScriptSpec,
  opts: { vocabulary?: StaticVocabulary } = {},
  check?: (final: ScenarioState, undoToSeed: (seed: ScenarioState) => void) => void,
): void {
  const where = `scenario ${spec.id}`;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const controller = new EditorController(container, {
    envelope: spec.seed.envelope,
    ...(opts.vocabulary === undefined ? {} : { vocabulary: opts.vocabulary }),
  });
  const tags: string[] = [];
  const at = (): ScenarioState => ({ envelope: envelopeOf(controller.getState()), caret: controller.getState().caret });

  try {
    // The seed itself must be a legal state with a resolvable caret.
    expect(caretResolvesIn(spec.seed.envelope, spec.seed.caret), `${where}: seed caret does not resolve`).toBe(true);
    controller.placeCaret(spec.seed.caret);
    container.focus();
    expect(stateBytes(at()), `${where}: the seed is not a stable starting state`).toBe(stateBytes(spec.seed));

    setNoopClassifier((ev: NoopEvent) => {
      tags.push(ev.rule === undefined ? ev.cls : `${ev.cls}:${ev.rule}`);
    });

    let prev = spec.seed;
    spec.keys.forEach((key, i) => {
      const step = `${where}: key ${i + 1} \`${key}\``;
      tags.length = 0;
      container.dispatchEvent(keyEvent(key));

      const state = controller.getState();
      const next: ScenarioState = { envelope: envelopeOf(state), caret: state.caret };
      const caretDiv = container.querySelector('.integral-caret') as HTMLElement | null;

      // 1. the caret resolves — a script may not end a key outside the tree
      expect(caretResolvesIn(next.envelope, next.caret), `${step}: caret does not resolve`).toBe(true);
      // 2. the envelope survives its own contract
      expect(() => fromJSON(next.envelope, opts.vocabulary), `${step}: envelope rejected by fromJSON`).not.toThrow();
      // 3. the caret paints (an anchored overlay, not a hidden one)
      expect(caretDiv, `${step}: no caret overlay`).not.toBeNull();
      expect(caretDiv?.style.display, `${step}: caret overlay hidden`).not.toBe('none');
      // 4. an evaluable row projects stably
      if (isEvaluable(state.root)) {
        const project = (): string => state.root!.toMathNode().toString();
        expect(project(), `${step}: projection is not stable`).toBe(project());
      }
      // 5. a key that changed nothing is a classified no-op, never a silent one
      if (stateBytes(next) === stateBytes(prev)) {
        expect(tags.length, `${step}: state unchanged with no no-op classification`).toBeGreaterThan(0);
      }
      prev = next;
    });

    const final = at();
    // 6. the resulting envelope renders byte-identically from a fresh controller
    const fresh = document.createElement('div');
    document.body.appendChild(fresh);
    const rebuilt = new EditorController(fresh, {
      envelope: final.envelope,
      ...(opts.vocabulary === undefined ? {} : { vocabulary: opts.vocabulary }),
    });
    expect(shape(fresh.querySelector('math')!), `${where}: render is not reproducible`).toBe(
      shape(container.querySelector('math')!),
    );
    rebuilt.destroy();
    fresh.remove();

    const undoToSeed = (seed: ScenarioState): void => {
      // One undo per op: the script's keys are the upper bound (no key is more
      // than one op), plus a little slack.
      const limit = spec.keys.length + 3;
      let steps = 0;
      while (stateBytes(at()) !== stateBytes(seed) && steps < limit) {
        container.dispatchEvent(keyEvent('Ctrl+z'));
        steps += 1;
      }
      expect(stateBytes(at()), `${where}: undo did not restore the seed byte-exactly`).toBe(stateBytes(seed));
      container.dispatchEvent(keyEvent('Ctrl+z')); // exhausted: no-op, no throw
      expect(stateBytes(at()), `${where}: undo past the seed changed the state`).toBe(stateBytes(seed));
    };

    check?.(final, undoToSeed);
  } finally {
    setNoopClassifier(null);
    controller.destroy();
    container.remove();
  }
}

/** Drive one PINNED scenario: the script's end state must equal `expect`. */
export function runScenario(scenario: Scenario, opts: { vocabulary?: StaticVocabulary } = {}): void {
  driveScript(scenario, opts, (final, undoToSeed) => {
    const where = `scenario ${scenario.id}`;
    expect(fromJSON(final.envelope, opts.vocabulary)?.toJSON(), `${where}: envelope after the script`).toEqual(
      scenario.expect.envelope.root,
    );
    expect(final.caret, `${where}: caret after the script`).toEqual(scenario.expect.caret);
    if (scenario.undoToSeed) undoToSeed(scenario.seed);
  });
}
