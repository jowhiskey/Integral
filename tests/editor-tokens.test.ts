// Fallback design tokens + the classifier stylesheet: the styling seam's
// hand-written fallback values (host CSS custom properties win; Integral only
// references them via var(--name, fallback)) and the CSS built from them.

import { describe, expect, it } from 'vitest';

import { CLASSIFY_CSS, CONSTANT_CLASS, UNDEFINED_CLASS, UNIT_CLASS, VARIABLE_CLASS, WASHED_CLASS } from '../src/editor/classify.js';
import { SUGGEST_CSS } from '../src/editor/suggest.js';
import { cssVar, FALLBACK_TOKENS } from '../src/editor/tokens.js';

const FORMULA_TOKENS = {
  'variable-text': '#2d6247',
  'variable-tint': '#d9ece0',
  'unit-text': '#5c3178',
  'unit-tint': '#efe6f5',
  'constant-text': '#2f3237',
} as const;

// danger tokens (fixing round 3): the undefined-variable glyph, classifier-only
const DANGER_TOKENS = {
  'danger-text': '#c0261f',
  'danger-tint': '#fdecea',
} as const;

// overlay chrome tokens (suggestion band/box) consumed by SUGGEST_CSS
const CHROME_TOKENS = {
  'surface-panel': '#ffffff',
  'surface-hover': 'rgba(0, 0, 0, 0.05)',
  'border-default': '#cecece',
  'shadow-popup': '2px 2px 20px 0px rgba(0, 0, 0, 0.25)',
  'graphite-900': '#16181b',
  'graphite-100': '#f2f3f5',
  'accent-tint': '#e3f0e9',
} as const;

describe('fallback tokens', () => {
  it('pins the five formula-layer + two danger + seven overlay fallback values', () => {
    expect(FALLBACK_TOKENS).toEqual({ ...FORMULA_TOKENS, ...DANGER_TOKENS, ...CHROME_TOKENS });
  });

  it('cssVar inlines the fallback into a var() reference', () => {
    expect(cssVar('variable-text')).toBe('var(--variable-text, #2d6247)');
    expect(cssVar('constant-text')).toBe('var(--constant-text, #2f3237)');
    expect(cssVar('surface-panel')).toBe('var(--surface-panel, #ffffff)');
  });

  it('CLASSIFY_CSS consumes every formula-layer + danger token via var() with fallback and names every class', () => {
    for (const [name, value] of Object.entries({ ...FORMULA_TOKENS, ...DANGER_TOKENS })) {
      expect(CLASSIFY_CSS).toContain(`var(--${name}, ${value})`);
    }
    for (const cls of [VARIABLE_CLASS, WASHED_CLASS, UNIT_CLASS, CONSTANT_CLASS, UNDEFINED_CLASS]) {
      expect(CLASSIFY_CSS).toContain(cls);
    }
    // the wash and the glyph-local hover share the variable tint
    expect(CLASSIFY_CSS).toContain(`.${VARIABLE_CLASS}:hover, .${VARIABLE_CLASS}.${WASHED_CLASS}`);
    // the undefined wash + hover share the danger tint (fixing round 3)
    expect(CLASSIFY_CSS).toContain(`.${UNDEFINED_CLASS}:hover, .${UNDEFINED_CLASS}.${WASHED_CLASS}`);
  });

  it('SUGGEST_CSS consumes every overlay token via var() with fallback and names both overlays', () => {
    for (const [name, value] of Object.entries(CHROME_TOKENS)) {
      expect(SUGGEST_CSS).toContain(`var(--${name}, ${value})`);
    }
    for (const name of Object.keys(FORMULA_TOKENS)) {
      expect(SUGGEST_CSS).toContain(`var(--${name},`); // kind pill/entry colors reuse the formula tokens
    }
    expect(SUGGEST_CSS).toContain('.integral-suggest-band');
    expect(SUGGEST_CSS).toContain('.integral-suggest-box');
  });
});
