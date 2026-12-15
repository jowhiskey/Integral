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

import { expect } from 'vitest';

import { fromJSON, isEvaluable, toMathML, type Envelope, type StaticVocabulary } from '../src/ast/index.js';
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
  /** Where the scenario came from. `observed` is the recorded PRE-FIX state —
   *  documentation for the fix, never asserted. */
  readonly origin?: {
    readonly bucket?: string;
    readonly session?: string;
    readonly flagSeq?: number;
    readonly observed?: ScenarioState;
  };
}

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

const byteOf = (state: ScenarioState): string => JSON.stringify(state);

/** Drive one scenario. All assertions live here so a scenario file stays data. */
export function runScenario(scenario: Scenario, opts: { vocabulary?: StaticVocabulary } = {}): void {
  const where = `scenario ${scenario.id}`;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const controller = new EditorController(container, {
    envelope: scenario.seed.envelope,
    ...(opts.vocabulary === undefined ? {} : { vocabulary: opts.vocabulary }),
  });

  const tags: string[] = [];
  try {
    // The seed itself must be a legal state with a resolvable caret.
    expect(caretResolvesIn(scenario.seed.envelope, scenario.seed.caret), `${where}: seed caret does not resolve`).toBe(
      true,
    );
    controller.placeCaret(scenario.seed.caret);
    container.focus();
    expect(byteOf({ envelope: envelopeOf(controller.getState()), caret: controller.getState().caret })).toBe(
      byteOf(scenario.seed),
    );

    setNoopClassifier((ev: NoopEvent) => {
      tags.push(ev.rule === undefined ? ev.cls : `${ev.cls}:${ev.rule}`);
    });

    let prev = scenario.seed;
    scenario.keys.forEach((spec, i) => {
      const step = `${where}: key ${i + 1} \`${spec}\``;
      tags.length = 0;
      container.dispatchEvent(keyEvent(spec));

      const state = controller.getState();
      const next: ScenarioState = { envelope: envelopeOf(state), caret: state.caret };
      const caretDiv = container.querySelector('.integral-caret') as HTMLElement | null;

      // 1. the caret resolves — a scenario may not end a key outside the tree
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
      if (byteOf(next) === byteOf(prev)) {
        expect(tags.length, `${step}: state unchanged with no no-op classification`).toBeGreaterThan(0);
      }
      prev = next;
    });

    const final: ScenarioState = { envelope: envelopeOf(controller.getState()), caret: controller.getState().caret };
    const got = { envelope: fromJSON(final.envelope, opts.vocabulary), caret: final.caret };
    expect(got.envelope?.toJSON(), `${where}: envelope after the script`).toEqual(scenario.expect.envelope.root);
    expect(got.caret, `${where}: caret after the script`).toEqual(scenario.expect.caret);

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
    expect(toMathML(fromJSON(final.envelope, opts.vocabulary)), `${where}: MathML is not reproducible`).toBe(
      toMathML(fromJSON(scenario.expect.envelope, opts.vocabulary)),
    );
    rebuilt.destroy();
    fresh.remove();

    if (scenario.undoToSeed) {
      // One undo per op: the script's keys are the upper bound (some keys are one
      // op, none is more), plus a little slack.
      const limit = scenario.keys.length + 3;
      let steps = 0;
      const at = (): ScenarioState => ({ envelope: envelopeOf(controller.getState()), caret: controller.getState().caret });
      while (byteOf(at()) !== byteOf(scenario.seed) && steps < limit) {
        container.dispatchEvent(keyEvent('Ctrl+z'));
        steps += 1;
      }
      expect(byteOf(at()), `${where}: undo did not restore the seed byte-exactly`).toBe(byteOf(scenario.seed));
      container.dispatchEvent(keyEvent('Ctrl+z')); // exhausted: no-op, no throw
      expect(byteOf(at()), `${where}: undo past the seed changed the state`).toBe(byteOf(scenario.seed));
    }
  } finally {
    setNoopClassifier(null);
    controller.destroy();
    container.remove();
  }
}
