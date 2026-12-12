// Fallback design tokens + the classifier stylesheet: the styling seam's
// hand-written fallback values (host CSS custom properties win; Integral only
// references them via var(--name, fallback)) and the CSS built from them.

import { describe, expect, it } from 'vitest';

import { CLASSIFY_CSS, CONSTANT_CLASS, UNIT_CLASS, VARIABLE_CLASS, WASHED_CLASS } from '../src/editor/classify.js';
import { cssVar, FALLBACK_TOKENS } from '../src/editor/tokens.js';

describe('fallback tokens', () => {
  it('pins the five formula-layer fallback values', () => {
    expect(FALLBACK_TOKENS).toEqual({
      'variable-text': '#2d6247',
      'variable-tint': '#d9ece0',
      'unit-text': '#5c3178',
      'unit-tint': '#efe6f5',
      'constant-text': '#2f3237',
    });
  });

  it('cssVar inlines the fallback into a var() reference', () => {
    expect(cssVar('variable-text')).toBe('var(--variable-text, #2d6247)');
    expect(cssVar('constant-text')).toBe('var(--constant-text, #2f3237)');
  });

  it('CLASSIFY_CSS consumes every token via var() with fallback and names every class', () => {
    for (const [name, value] of Object.entries(FALLBACK_TOKENS)) {
      expect(CLASSIFY_CSS).toContain(`var(--${name}, ${value})`);
    }
    for (const cls of [VARIABLE_CLASS, WASHED_CLASS, UNIT_CLASS, CONSTANT_CLASS]) {
      expect(CLASSIFY_CSS).toContain(cls);
    }
    // the wash and the glyph-local hover share the variable tint
    expect(CLASSIFY_CSS).toContain(`.${VARIABLE_CLASS}:hover, .${VARIABLE_CLASS}.${WASHED_CLASS}`);
  });
});
