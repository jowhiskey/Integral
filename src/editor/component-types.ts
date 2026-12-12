// Host-facing props of the IntegralEditor component — plain data/types only.

import type { Envelope } from '../ast/json.js';
import type { ContextualVocabulary, StaticVocabulary } from '../ast/vocabulary.js';
import type { Caret } from '../engine/caret.js';

export interface EditorProps {
  /** Initial formula envelope (validated through fromJSON); omitted = empty formula. */
  readonly envelope?: unknown;
  /** Static vocabulary the session validates against. */
  readonly vocabulary?: StaticVocabulary;
  /** Fired with the current envelope after every state change. */
  readonly onchange?: (envelope: Envelope) => void;
  /** Fired with the caret after pure caret placement (clicks). */
  readonly oncaret?: (caret: Caret) => void;
  /** Contextual vocabulary: the document's defined names (variables) — drives
   *  the glyph classification (styling seam) and the hover callback. */
  readonly contextual?: ContextualVocabulary;
  /** Fired (change-only) when the pointer enters/leaves a variable glyph:
   *  the variable's name, or null on leave. Units/constants never fire. */
  readonly onvariablehover?: (name: string | null) => void;
  /** The variable washed from outside (e.g. a panel-row hover) — its glyphs
   *  get the wash tint. */
  readonly washedVariable?: string | null;
}
