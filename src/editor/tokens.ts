// Design-token fallbacks for the styling seam. Integral CONSUMES host-provided
// CSS custom properties (declared by the host on its own :root, cascading down)
// and falls back to the hand-written values below when the host does not define
// them. Integral never DECLARES the variables itself — every use is a
// `var(--name, fallback)` reference, so host values always win.

/** Fallback values for the formula-layer tokens Integral's CSS consumes. */
export const FALLBACK_TOKENS = {
  'variable-text': '#2d6247',
  'variable-tint': '#d9ece0',
  'unit-text': '#5c3178',
  'unit-tint': '#efe6f5',
  'constant-text': '#2f3237',
} as const;

export type TokenName = keyof typeof FALLBACK_TOKENS;

/** The CSS `var()` reference for a token, with Integral's fallback inlined. */
export const cssVar = (name: TokenName): string => `var(--${name}, ${FALLBACK_TOKENS[name]})`;
