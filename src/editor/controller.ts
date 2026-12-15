// EditorController — the plain-TS DOM wiring behind the Svelte component (and
// directly usable by non-Svelte hosts). Owns the editing-engine state and the
// container's DOM:
//
//  - full rebuild per tree change: buildMathML produces a fresh <math> tree that
//    replaceChild's the old one (never surgical MathML mutation — Blink does not
//    reliably repaint after surgical MathML DOM changes);
//  - the caret is an overlay div (never inside the MathML), positioned from the
//    UID-mapped element rects;
//  - clicks map through the UID maps to structural carets — pure state, never an
//    undo-log entry (movement never logs).

import type { Envelope } from '../ast/json.js';
import { toJSON } from '../ast/serialize.js';
import { defaultStaticVocabulary, type ContextualVocabulary, type StaticVocabulary } from '../ast/vocabulary.js';

import { assignLhsName, AssignNode } from '../ast/nodes.js';
import { ValidationError } from '../ast/validation.js';

import {
  applyOp,
  applyOps,
  birthsImplicitPair,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  EngineError,
  envelopeOf,
  fenceAtCaret,
  fencePartnerOf,
  initSession,
  insertRoot as engineInsertRoot,
  insertSubscript as engineInsertSubscript,
  insertSuggestion as engineInsertSuggestion,
  nodeAt,
  noopReportCount,
  parenAtCaret,
  parenPartnerOf,
  redo as engineRedo,
  reportNoop,
  resolveBoundary,
  sameCaret,
  serializeOpLog,
  settleUnits,
  typeToken,
  undo,
  unitSetOf,
  type Caret,
  type EditingState,
  type FenceRef,
  type NavDir,
  type Op,
  type OpLog,
  type Path,
  type TypedToken,
} from '../engine/index.js';

import { caretAnchor, updateCaretOverlay } from './caret-overlay.js';
import { buildClassifier, buildJsonClassifier, CLASSIFY_CSS, variableNameOfJson } from './classify.js';
import { caretFromHit, hitFromMouseEvent } from './click.js';
import { charFromCode, classifyKey, deadComposedBase, deadCompositionBase, isTypingToken, KEYMAP } from './keys.js';
import { buildMathML, fenceRefKey, pathKey, type RenderedMath } from './mathml-dom.js';
import { candidatesFor, paintSuggestBand, paintSuggestBox, SUGGEST_CSS, suggestionPrefix, type Suggestion, type SuggestUIState } from './suggest.js';
import { applyVerticalKey, wipeSideways, type VerticalMemory } from './vertical-memory.js';

/** A typing op rejected by the reducer's fromJSON gate (session-5 rider):
 *  classified + reported through EditorController.getLastRejection instead of
 *  silently swallowed — still a no-op on the tree. The known live shape:
 *  typing at an `mroot` □ index fills the index, leaves the `mroot` flag, and
 *  the gate rejects (the flag-drop fix itself is banked for the consolidated
 *  cleanup session). */
export interface ControllerRejection {
  readonly kind: 'validation';
  readonly name: string;
  readonly message: string;
  readonly token: TypedToken | undefined;
}

/** The host-facing selection handle: the engine's caret value itself — plain,
 *  serializable data (JSON-round-trippable; no UIDs, no DOM). Read it with
 *  `getSelectionState()`, restore it with `setSelectionState()` or
 *  `reset(envelope, selection)`. */
export type SelectionState = Caret;

export interface EditorControllerOptions {
  /** Initial formula envelope (validated through fromJSON); omitted = empty formula. */
  readonly envelope?: unknown;
  /** Static vocabulary the session validates against (units gate). */
  readonly vocabulary?: StaticVocabulary;
  /** Fired after every state change (ops AND pure caret placement). */
  readonly onStateChange?: (state: EditingState) => void;
  /** Fired on caret placement (clicks); ops report through onStateChange. */
  readonly onCaretChange?: (caret: Caret) => void;
  /** Fired after every undo that leaves the internal op log EMPTY — the
   *  editor's own history is spent and any further walk-back belongs to the
   *  outer layer. Fires on the undo that takes the log from non-empty to
   *  empty AND on a no-op undo of an already-empty log (amended U5,
   *  2026-12-05: a reseeded session's first Ctrl+Z must still reach the
   *  outer layer) — not at mount, not on a non-emptying undo, not on reset;
   *  re-fires whenever a later undo leaves the log empty again. */
  readonly onUndoExhausted?: () => void;
  /** Contextual vocabulary: the document's defined names (variables) — drives
   *  the glyph classification (styling seam) and the hover callback. */
  readonly contextual?: ContextualVocabulary;
  /** Fired (change-only) when the pointer enters/leaves a variable glyph:
   *  the variable's name, or null on leave. Units/constants never fire. */
  readonly onvariablehover?: (name: string | null) => void;
  /** The variable washed from outside (e.g. a panel-row hover) — its glyphs
   *  get the wash class. Initial value; later changes go through setWashedVariable. */
  readonly washedVariable?: string | null;
  /** Owner ruling 2026-12-12 (fixing round 3): name paint (variable /
   *  undefined / wash classes) is deferred to settle — a LIVE editor passes
   *  false and its syms stay unpainted while typing; on blur/commit the host's
   *  resting render (default true) paints them (a name is then a unit, a
   *  defined variable, or an undefined one). Unit/constant classes apply
   *  either way. Default true. */
  readonly paintNames?: boolean;
  /** Fixing round 4 (2026-12-12): with paintNames:true, suppress the name
   *  paint of exactly the name node the caret sits inside — a name paints the
   *  moment the caret LEAVES the node (not only on cell commit/blur). The
   *  suppression follows pure caret placements surgically (no MathML
   *  rebuild). Default false (no suppression — every name paints). */
  readonly suppressActiveName?: boolean;
  /** View-only state (demo step inspector, ruled 2026-12-14): the caret
   *  overlay paints STATIC — red, no blink — at the seeded caret even while
   *  the container is unfocused (the old case browser's recorded-state
   *  caret). Default false: a live editor paints the caret only while
   *  focused (OA-caret-focus, rec-mwes87dv-3). */
  readonly staticCaret?: boolean;
}

const CARET_CSS = `
.integral-caret {
  position: absolute;
  width: 2px;
  border-radius: 1px;
  background: currentColor;
  pointer-events: none;
  z-index: 100;
  animation: integral-caret-blink 1s infinite;
}
@keyframes integral-caret-blink {
  0% { opacity: 1; }
  50% { opacity: 0; }
  100% { opacity: 1; }
}
.integral-caret-static {
  background: #c62828;
  animation: none;
}
.integral-highlight {
  background: rgba(255, 0, 0, 0.25);
  border-radius: 2px;
}
.integral-fence-paint {
  color: #2d6247;
}
.integral-fence-hover {
  color: #2d6247;
  background-color: #b9f1df;
  border-radius: 2px;
}
`;

const styledDocs = new WeakSet<Document>();

/** Inject the caret overlay stylesheet once per document (blink animation included,
 *  so the controller is self-contained without the Svelte component). */
export function ensureCaretStyles(doc: Document): void {
  if (styledDocs.has(doc)) return;
  styledDocs.add(doc);
  const style = doc.createElement('style');
  style.textContent = CARET_CSS + CLASSIFY_CSS + SUGGEST_CSS;
  doc.head.appendChild(style);
}

export class EditorController {
  private state: EditingState;
  private readonly container: HTMLElement;
  private readonly caretDiv: HTMLElement;
  private rendered: RenderedMath | null = null;
  private mathEl: Element | null = null;
  private readonly onStateChange?: (state: EditingState) => void;
  private readonly onCaretChange?: (caret: Caret) => void;
  private readonly onUndoExhausted?: () => void;
  /** Vertical positional memory V2 (never logged): one stored caret per child
   *  region of every vertically aligned parent, keyed by (parent path, slot) —
   *  path-keyed, so it is immune to full rebuilds; nothing ever clears it
   *  (stores are caretResolvesIn-validated on read and discarded only when
   *  dangling). */
  private vmem: VerticalMemory = new Map();
  /** T8 dead-key pending (session 2b-1): controller-side and transient — a
   *  dead-key press (any layout — the owner directive 2026-11-09 overruled the
   *  positional event.code identification) gives no live feedback and the
   *  power materializes with the NEXT key press. Never a tree change, never
   *  serialized, never logged; one-shot (owner ruling 2026-11-09): it survives
   *  until the very next key press of any kind — a typing key resolves it,
   *  every other input (non-typing keys, clicks, blur) discards it and does
   *  its ordinary job untouched, EXCEPT the two-character composed emission
   *  (Firefox/Windows, rework session 3: `keydown key="^2"`, no composition
   *  events at all) which resolves it with the character after the dead
   *  accent. */
  private pendingDeadPow = false;
  /** D5 highlight-then-delete (rework session 3): the armed target structure
   *  path — a TRANSIENT controller/UI state derived from the engine's
   *  highlight decision kind, never serialized, NEVER an undo-log entry
   *  (U2). Any input that is not the confirming BS clears it and behaves as
   *  if it never had happened; the confirming BS deletes the structure WITH
   *  its content. Survives only caret movement (the visual-state roll). */
  private highlighted: Path | null = null;
  /** Paren redesign chunk 2 (2026-12-14): the fence glyph pair the caret
   *  touches, currently carrying the `.integral-fence-paint` class — keyed by
   *  fence ref key, valued by the stamped element (so the unstamp always hits
   *  the exact element that was stamped, even across surgical re-stamps).
   *  Transient UI state, never logged, never serialized. */
  private fencePainted: ReadonlyMap<string, Element> = new Map();
  /** Paren redesign chunk 3 (2026-12-14): the fence glyph under the pointer
   *  (null = none), plus the currently washed hover pair — keyed by fence ref
   *  key, valued by the stamped element, mirroring fencePainted. Transient
   *  UI state, never logged, never serialized. */
  private hoveredFence: FenceRef | null = null;
  private fenceHovered: ReadonlyMap<string, Element> = new Map();
  /** U1 run-closing (rework session 5): the last action kind. A consecutive
   *  typing run coalesces into ONE log entry; any non-typing action (structure
   *  key, Backspace, arrow, Home/End, click, undo/redo, blur-commit) closes
   *  the open run and becomes its own unit. Controller-side by the mechanical
   *  ruling — run boundaries are NOT derivable from the op log. */
  private lastAction: 'typing' | 'other' = 'other';
  /** The last classified typing-op rejection (session-5 rider) — reported,
   *  never swallowed; a no-op on the tree. */
  private lastRejection: ControllerRejection | null = null;
  /** OA-caret-focus (rec-mwes87dv-3, 2026-11-13): the overlay caret paints only
   *  while the editor container is focused (the keydown handler already acts
   *  only while focused; the caret div now hides on blur too). */
  private focused = false;
  /** Static view-only caret (ruled 2026-12-14): when true the overlay paints
   *  regardless of focus, styled `.integral-caret-static` (red, no blink). */
  private readonly staticCaret: boolean;
  /** Styling seam (2026-12-11): the contextual names (defined variables), the
   *  washed variable, and the hover callback — host data driving the glyph
   *  classification; plain fields, never logged, never serialized. */
  private contextual: ContextualVocabulary | undefined;
  private washedVariable: string | null;
  /** Fixing round 3 (2026-12-12): false = this controller is a live editor —
   *  name-based classes (variable/undefined/wash) are suppressed until the
   *  host's resting render paints them. Plain field, never logged. */
  private readonly paintNames: boolean;
  /** Fixing round 4 (2026-12-12): true = the name node containing the caret
   *  stays unpainted while every other name paints (paint-on-node-leave).
   *  Plain field, never logged. */
  private readonly suppressActiveName: boolean;
  /** Fixing round 5 (2026-12-12): path keys painted DESPITE containing the
   *  caret — set by confirmSuggestion when the confirmed entry is a variable
   *  (a name-list pick is known-defined, so the inserted node paints at once,
   *  not only after the caret leaves it); cleared by any other tree change or
   *  caret placement. Plain field, never logged. */
  private forcePaint: ReadonlySet<string> = new Set();
  private pendingForcePaint: string | null = null;
  /** Fixing round 4: suggestion-box mouse/keyboard priority — the last seen
   *  mouse position in the box, and whether the keyboard owns the selection
   *  (set by ↑↓; cleared by the next actual mouse movement). */
  private suggestMouse: { x: number; y: number } | null = null;
  private suggestKeysWon = false;
  private readonly onVariableHover?: (name: string | null) => void;
  /** The variable name currently under the pointer (null = none) — the hover
   *  callback fires on CHANGE only. */
  private hoveredVariable: string | null = null;
  /** Suggestion band + box (T9 keyboard path, ruled 2026-12-12): the live
   *  suggestion state (prefix + matches + box/selection), null = no band.
   *  Transient UI state — never logged, never serialized. */
  private suggest: SuggestUIState | null = null;
  private readonly bandDiv: HTMLElement;
  private readonly boxDiv: HTMLElement;
  /** Set by a confirm so the post-insert render does not immediately reopen
   *  the band on the fresh token's own text; consumed by the next refresh. */
  private suppressSuggest = false;
  /** Band trigger provenance (owner ruling 2026-12-12): the band opens ONLY
   *  from a text edit (typing/Backspace/Delete) whose caret still sits in the
   *  symbol token that edit session is in. `editCarry` is set by the editing
   *  key handlers and consumed by the next refresh (a placement clears it);
   *  `suggestToken` is the path-key of that token, `suggestFresh` records
   *  that the caret has not left it since — any placement away from it burns
   *  it. Consequences: a caret click placement NEVER opens the band, and a
   *  Backspace reopens it only while the caret never left the symbol
   *  (typing mmi then backspacing to mm opens; leaving and returning does not). */
  private editCarry = false;
  private suggestToken: string | null = null;
  private suggestFresh = false;

  constructor(container: HTMLElement, options: EditorControllerOptions = {}) {
    this.container = container;
    const doc = container.ownerDocument;
    ensureCaretStyles(doc);
    if (getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }
    // 24px line-box floor: the container keeps one line of height even when empty.
    container.style.minHeight = '24px';
    if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '0');
    this.staticCaret = options.staticCaret ?? false;
    this.caretDiv = doc.createElement('div');
    this.caretDiv.className = this.staticCaret ? 'integral-caret integral-caret-static' : 'integral-caret';
    container.appendChild(this.caretDiv);
    this.bandDiv = doc.createElement('div');
    this.bandDiv.className = 'integral-suggest-band';
    container.appendChild(this.bandDiv);
    this.boxDiv = doc.createElement('div');
    this.boxDiv.className = 'integral-suggest-box';
    container.appendChild(this.boxDiv);
    this.state = initSession(options.envelope, options.vocabulary);
    this.onStateChange = options.onStateChange;
    this.onCaretChange = options.onCaretChange;
    this.onUndoExhausted = options.onUndoExhausted;
    this.contextual = options.contextual;
    this.washedVariable = options.washedVariable ?? null;
    this.paintNames = options.paintNames ?? true;
    this.suppressActiveName = options.suppressActiveName ?? false;
    this.onVariableHover = options.onvariablehover;
    container.addEventListener('click', this.handleClick);
    container.addEventListener('keydown', this.handleKeydown);
    container.addEventListener('keyup', this.handleKeyup);
    container.addEventListener('compositionend', this.handleCompositionEnd);
    container.addEventListener('focus', this.handleFocus);
    container.addEventListener('blur', this.handleBlur);
    container.addEventListener('mouseover', this.handleMouseOver);
    container.addEventListener('mouseleave', this.handleMouseLeave);
    this.bandDiv.addEventListener('click', this.handleSuggestClick);
    this.boxDiv.addEventListener('click', this.handleSuggestClick);
    // Fixing round 4: row preselection rides mousemove (actual movement), not
    // mouseover — a stationary mouse never re-asserts its row over a keyboard
    // selection, and a repaint's element replacement fires no event.
    this.boxDiv.addEventListener('mousemove', this.handleSuggestRowHover);
    this.render();
  }

  /** Replace the contextual vocabulary (the defined names) — re-renders so the
   *  glyph classes follow; no tree/caret change, nothing logged. Same
   *  reference = no-op. (Fixing round 3: a hovered name that leaves the
   *  contextual set does NOT clear the hover — it is hoverable as an
   *  undefined variable now; hover clearing is mouse-event-driven only.) */
  setContextual(contextual: ContextualVocabulary | undefined): void {
    if (contextual === this.contextual) return;
    this.contextual = contextual;
    this.render();
  }

  /** Wash (or clear) one variable from outside — its glyphs get/lose the wash
   *  class; re-render only, no tree/caret change, nothing logged. */
  setWashedVariable(name: string | null): void {
    if (name === this.washedVariable) return;
    this.washedVariable = name;
    this.render();
  }

  /** The variable name under the pointer (null = none): the deepest
   *  uid-carrying element's node, resolved to its variable name. Any name
   *  that is neither a unit, a constant, nor a function qualifies — defined
   *  variables AND undefined ones (fixing round 3, 2026-12-12: same-name
   *  undefined variables cross-highlight on hover too). Units/constants/
   *  functions never qualify. */
  private variableNameAt(event: MouseEvent): string | null {
    if (this.rendered === null) return null;
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const holder = target.closest('[id]');
    if (holder === null) return null;
    const path = this.rendered.pathByUid.get(holder.getAttribute('id')!);
    if (path === undefined) return null;
    const json = toJSON(this.state.root);
    let name = variableNameOfJson(nodeAt(json, path));
    if (name === null && path.length > 0) {
      // A pow's exponent resolves to the exp cell, not the msup — the pow
      // hovers as one group (msup ruling 2026-12-12): fall back to the parent.
      const parent = nodeAt(json, path.slice(0, -1));
      if (parent !== null && parent.type === 'pow') name = variableNameOfJson(parent);
    }
    if (name === null) return null;
    const vocab = this.state.vocabulary ?? defaultStaticVocabulary;
    if (vocab.units.includes(name) || vocab.constants.includes(name) || vocab.functions.includes(name)) return null;
    return name;
  }

  /** Fire the hover callback on change only. */
  private setHovered(name: string | null): void {
    if (name === this.hoveredVariable) return;
    this.hoveredVariable = name;
    this.onVariableHover?.(name);
  }

  private readonly handleMouseOver = (event: MouseEvent): void => {
    this.setHovered(this.variableNameAt(event));
    this.setFenceHovered(this.fenceAtPointer(event)); // paren redesign chunk 3: the fence hover wash
  };

  private readonly handleMouseLeave = (): void => {
    this.setHovered(null);
    this.setFenceHovered(null);
  };

  // ——— Suggestion band + box (T9 keyboard path, ruled 2026-12-12) ———

  /** Whether the suggestion band/box is currently open — the host seam: a
   *  grid cell checks this BEFORE its own Tab/Escape interception, so a
   *  confirm/dismiss reaches the editor instead of committing the cell.
   *  Enter is band-owned ONLY while the box is open (fixing round 4) — see
   *  suggestionBoxOpen(); otherwise it commits and the band dies with it. */
  suggestionOpen(): boolean {
    return this.suggest !== null;
  }

  /** Whether the suggestion BOX (the list overlay) is open — fixing round 4
   *  (2026-12-12): Enter is band-owned ONLY while the box is open (it confirms
   *  the selected row); with just the band open, Enter ignores the band and
   *  commits. The host seam mirrors this for its own Enter interception. */
  suggestionBoxOpen(): boolean {
    return this.suggest?.boxOpen ?? false;
  }

  /** The caret's path key when name suppression is active (suppressActiveName
   *  and a non-empty caret) — the activePath the classifier suppresses on. */
  private activePathKey(): string | null {
    if (!this.suppressActiveName) return null;
    const caret = this.state.caret;
    return caret.kind === 'empty' ? null : pathKey(caret.path);
  }

  /** Fixing round 5 (2026-12-12): the effective contextual names = the host's
   *  defined names PLUS the root assign's LHS name — a defining variable is
   *  by definition never undefined, so it classifies as a VARIABLE (green) as
   *  soon as the caret leaves it, never danger-red. An assign exists only at
   *  the root (nesting is impossible by construction — policy.assignKey). */
  private effectiveContextual(): ContextualVocabulary | undefined {
    const root = this.state.root;
    if (root === null || root.type !== 'assign') return this.contextual;
    const defining = assignLhsName((root as AssignNode).lhs);
    if (defining === null) return this.contextual;
    const names = this.contextual?.names ?? [];
    if (names.includes(defining)) return this.contextual;
    return { names: [...names, defining] };
  }

  /** Fixing round 4: a PURE caret placement does not rebuild the MathML — the
   *  name paint follows surgically instead: every node on the old and new
   *  caret's ancestor chains is re-stamped with the current classifier
   *  (activePath included), so a name paints the moment the caret leaves it
   *  and stays plain while the caret sits inside it. No tree/caret/log
   *  change, nothing logged. */
  private repaintNamesAround(prev: Caret): void {
    if (!this.suppressActiveName || this.rendered === null) return;
    const classify = buildJsonClassifier({
      vocabulary: this.state.vocabulary,
      contextual: this.effectiveContextual(),
      washed: this.washedVariable,
      paintNames: this.paintNames,
      activePath: this.activePathKey(),
      paintDespiteActive: this.forcePaint.size > 0 ? this.forcePaint : undefined,
    });
    const env = toJSON(this.state.root);
    const seen = new Set<string>();
    for (const c of [prev, this.state.caret]) {
      if (c.kind === 'empty') continue;
      for (let i = 1; i <= c.path.length; i++) {
        const sub = c.path.slice(0, i);
        const key = pathKey(sub);
        if (seen.has(key)) continue;
        seen.add(key);
        const el = this.rendered.elementByPath.get(key);
        const node = nodeAt(env, sub);
        if (el === undefined || node === null) continue;
        const cls = classify(node, sub);
        if (cls === null) el.removeAttribute('class');
        else el.setAttribute('class', cls);
      }
    }
  }

  /** Recompute the suggestion state from (tree, caret) — called after every
   *  render and every caret placement. Closes the UI when the change was not
   *  a text edit in a still-fresh symbol token (owner ruling 2026-12-12: only
   *  typing/Backspace can open the band, never a caret placement), when there
   *  is no ≥MIN_PREFIX-char symbol prefix, or when there is no match. */
  private refreshSuggestions(): void {
    if (this.suppressSuggest) {
      this.suppressSuggest = false;
      this.closeSuggest();
      return;
    }
    const fromEdit = this.editCarry;
    this.editCarry = false;
    const caret = this.state.caret;
    const tokenKey = caret.kind === 'token' && caret.label === undefined ? pathKey(caret.path) : null;
    if (!fromEdit) {
      this.closeSuggest(); // clicks / arrows / Home-End / seed never open the band
      return;
    }
    if (tokenKey === null) {
      this.suggestToken = null;
      this.suggestFresh = false;
      this.closeSuggest();
      return;
    }
    if (this.suggestToken !== tokenKey) {
      this.suggestToken = tokenKey;
      this.suggestFresh = true;
    }
    if (!this.suggestFresh) {
      this.closeSuggest(); // the caret left the symbol since the last edit there
      return;
    }
    const prefix = suggestionPrefix(toJSON(this.state.root), caret);
    if (prefix === null) {
      this.closeSuggest();
      return;
    }
    const matches = candidatesFor(prefix, this.state.vocabulary ?? defaultStaticVocabulary, this.effectiveContextual());
    if (matches.length === 0) {
      this.closeSuggest();
      return;
    }
    const prev = this.suggest;
    this.suggest = {
      prefix,
      matches,
      boxOpen: prev?.boxOpen ?? false,
      selected: prev !== null && prev.prefix === prefix ? Math.min(prev.selected, matches.length - 1) : 0,
    };
    this.paintSuggest();
  }

  private closeSuggest(): void {
    this.suggest = null;
    this.suggestMouse = null;
    this.suggestKeysWon = false;
    this.bandDiv.style.display = 'none';
    this.boxDiv.style.display = 'none';
  }

  private paintSuggest(): void {
    const s = this.suggest;
    if (s === null) return;
    const doc = this.container.ownerDocument;
    paintSuggestBand(doc, this.bandDiv, s);
    paintSuggestBox(doc, this.boxDiv, s);
    this.updateSuggestOverlay();
  }

  /** Anchor the overlays at the caret, below the caret line; hidden while
   *  unfocused or without a resolvable anchor. */
  private updateSuggestOverlay(): void {
    const s = this.suggest;
    if (s === null || this.rendered === null || !this.focused) {
      this.bandDiv.style.display = 'none';
      this.boxDiv.style.display = 'none';
      return;
    }
    const anchor = caretAnchor(toJSON(this.state.root), this.state.caret, this.rendered);
    if (anchor === null) {
      this.bandDiv.style.display = 'none';
      this.boxDiv.style.display = 'none';
      return;
    }
    const cr = this.container.getBoundingClientRect();
    this.bandDiv.style.display = 'flex';
    this.bandDiv.style.left = `${anchor.x - cr.left}px`;
    this.bandDiv.style.top = `${anchor.y - cr.top + anchor.height + 4}px`;
    if (s.boxOpen) {
      const br = this.bandDiv.getBoundingClientRect();
      this.boxDiv.style.display = 'flex';
      this.boxDiv.style.left = `${anchor.x - cr.left}px`;
      this.boxDiv.style.top = `${br.bottom - cr.top + 4}px`;
    } else {
      this.boxDiv.style.display = 'none';
    }
  }

  /** One keydown while the suggestion UI is open. Returns true when
   *  consumed: Esc dismisses; Tab confirms (box open → the selected
   *  match; band with a single match → it directly; band with several →
   *  opens the box); ↑↓ navigate an open box (wrap-around, and take the
   *  selection over from a stationary mouse — fixing round 4); ENTER confirms
   *  the selected row WHILE THE BOX IS OPEN (fixing round 4) — with just the
   *  band open, Enter ignores the band (round 3) and falls through to the
   *  ordinary commit+blur, and the band dies with the commit. NOT consumed
   *  (owner rulings 2026-12-12): Space cancels the band and falls through to
   *  the ordinary gap insertion, ←/→ cancel the band and fall through to
   *  the ordinary caret movement. */
  private handleSuggestKey(event: KeyboardEvent): boolean {
    const s = this.suggest!;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      this.closeSuggest();
      return true;
    }
    if (key === 'Enter' && s.boxOpen) {
      // Fixing round 4: only an OPEN BOX owns Enter — confirm the selected row.
      event.preventDefault();
      this.confirmSuggestion(s.matches[s.selected] ?? s.matches[0]);
      return true;
    }
    if (key === 'Tab') {
      event.preventDefault();
      if (s.boxOpen) {
        this.confirmSuggestion(s.matches[s.selected] ?? s.matches[0]);
      } else if (s.matches.length === 1) {
        this.confirmSuggestion(s.matches[0]);
      } else {
        this.suggest = { ...s, boxOpen: true, selected: 0 };
        this.paintSuggest();
      }
      return true;
    }
    if (key === ' ') {
      // Space inserts the gap as usual — the band cancels and stays closed
      // across the gap render; the key itself is not consumed here.
      this.suppressSuggest = true;
      this.closeSuggest();
      return false;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      // Horizontal arrows cancel the band and move the caret normally.
      this.closeSuggest();
      return false;
    }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault();
      if (s.boxOpen) {
        const n = s.matches.length;
        const selected = (s.selected + (key === 'ArrowDown' ? 1 : -1) + n) % n;
        this.suggest = { ...s, selected };
        this.suggestKeysWon = true; // fixing round 4: the keyboard owns the selection until the mouse moves
        this.paintSuggest();
      }
      return true;
    }
    return false;
  }

  /** Mouse path (owner ruling 2026-12-12): the band/box are clickable — a band
   *  click behaves like Tab (single match confirms, several open the box), a
   *  box-row click confirms that row. The click is stopped so the
   *  container's caret-placement click handler never fires. */
  private readonly handleSuggestClick = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const s = this.suggest;
    if (s === null) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = target.closest('.integral-suggest-entry');
    if (row !== null && this.boxDiv.contains(row)) {
      const i = Number((row as HTMLElement).dataset.index);
      if (Number.isInteger(i) && i >= 0 && i < s.matches.length) this.confirmSuggestion(s.matches[i]);
      return;
    }
    if (target.closest('.integral-suggest-band') === this.bandDiv) {
      if (s.boxOpen) {
        this.confirmSuggestion(s.matches[s.selected] ?? s.matches[0]);
      } else if (s.matches.length === 1) {
        this.confirmSuggestion(s.matches[0]);
      } else {
        this.suggest = { ...s, boxOpen: true, selected: 0 };
        this.paintSuggest();
      }
    }
  };

  /** Moving the mouse over a box row preselects it (the click then confirms
   *  it) — but ONLY on actual movement (mousemove, fixing round 4): while the
   *  mouse is still, the keyboard wins the selection (↑↓ set suggestKeysWon);
   *  the next real mouse movement re-enables the hover preselection. A
   *  selection repaint replaces the rows, which fires no mousemove — so a
   *  stationary mouse can never snap the selection back. */
  private readonly handleSuggestRowHover = (event: MouseEvent): void => {
    const s = this.suggest;
    if (s === null || !s.boxOpen) return;
    const pos = { x: event.clientX, y: event.clientY };
    const moved = this.suggestMouse === null || this.suggestMouse.x !== pos.x || this.suggestMouse.y !== pos.y;
    this.suggestMouse = pos;
    if (this.suggestKeysWon && !moved) return; // stationary mouse: the keyboard wins
    this.suggestKeysWon = false;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = target.closest('.integral-suggest-entry');
    if (row === null) return;
    const i = Number((row as HTMLElement).dataset.index);
    if (Number.isInteger(i) && i !== s.selected && i >= 0 && i < s.matches.length) {
      this.suggest = { ...s, selected: i };
      this.paintSuggest();
    }
  };

  /** Confirm one suggestion: one insertSuggestion op = one undo unit; the
   *  band closes and stays closed across the post-insert render (the fresh
   *  token's own text must not immediately reopen it). */
  private confirmSuggestion(s: Suggestion): void {
    const next = this.tryEngine(() => engineInsertSuggestion(this.state, s.node, s.caret));
    if (next === null || next === this.state) {
      this.closeSuggest();
      return;
    }
    this.lastAction = 'other'; // a suggestion insert is a non-typing action (U1)
    this.suppressSuggest = true;
    this.closeSuggest();
    // Fixing round 5: a VARIABLE confirmed from the name list is known-defined —
    // the inserted node paints immediately (forcePaint overrides the active-
    // caret suppression; the result caret rests inside it at token/label end).
    this.pendingForcePaint = s.kind === 'variable' && next.caret.kind !== 'empty' ? pathKey(next.caret.path) : null;
    this.commitState(next);
  }

  getState(): EditingState {
    return this.state;
  }

  /** Set the state, rebuild, notify — the one commit path for tree changes. */
  private commitState(next: EditingState): void {
    this.state = next;
    // Fixing round 5: only a suggestion-confirm insert arms a force-paint path;
    // every other tree change clears it (the caret's own typed name stays plain).
    this.forcePaint = this.pendingForcePaint === null ? new Set() : new Set([this.pendingForcePaint]);
    this.pendingForcePaint = null;
    this.render();
    this.onStateChange?.(this.state);
  }

  /** Placement provenance bookkeeping (owner ruling 2026-12-12), shared by
   *  setCaretState and the direct move path: a placement never opens the band
   *  (it supersedes any pending edit carry), and leaving the band-eligible
   *  token burns it until the caret re-enters via a fresh edit. */
  private notePlacement(caret: Caret): void {
    this.editCarry = false;
    this.forcePaint = new Set(); // fixing round 5: a placement drops the insert force-paint (the node paints normally once the caret is out)
    const key = caret.kind === 'token' && caret.label === undefined ? pathKey(caret.path) : null;
    if (key !== this.suggestToken) this.suggestFresh = false;
  }

  /** Pure caret placement (movement/clicks): no log entry, overlay re-anchor
   *  only (no MathML rebuild), notify. A placement never opens the suggestion
   *  band, and it burns the band-eligible token when the caret leaves it
   *  (owner ruling 2026-12-12). */
  private setCaretState(caret: Caret): void {
    this.notePlacement(caret);
    const prev = this.state.caret;
    this.state = { root: this.state.root, caret, log: this.state.log, redo: this.state.redo, vocabulary: this.state.vocabulary };
    this.updateCaret();
    this.repaintNamesAround(prev); // fixing round 4: name paint follows the caret surgically
    this.refreshFencePaint(); // paren redesign chunk 2: fence paint follows the caret surgically too
    this.refreshFenceHover(); // chunk 3: the hover wash heals the same surgical wipe
    this.refreshSuggestions();
    this.onCaretChange?.(caret);
    this.onStateChange?.(this.state);
  }

  /** Run an engine call, swallowing typed EngineError rejections (defined
   *  no-ops at the DOM boundary); anything else propagates. Null = rejected.
   *  2026-12-15 rework (chunk 3): a ValidationError from the reducer's
   *  fromJSON contract gate is likewise a classified defined no-op (the same
   *  session-5 rider the typing path carries) — e.g. a v1 deletion rule that
   *  could still misfire on an expr-hosted structure; nothing reaches the DOM. */
  private tryEngine<T>(fn: () => T): T | null {
    try {
      return fn();
    } catch (e) {
      if (e instanceof EngineError) return null;
      if (e instanceof ValidationError) {
        reportNoop('rule', 'validation');
        return null;
      }
      throw e;
    }
  }

  /** The current tree envelope (what the host persists). */
  getEnvelope(): Envelope {
    return envelopeOf(this.state);
  }

  /** The session's op log as a versioned host-facing serialization (OpLog
   *  v1): every logged op paired with its compact reverse step, so the log
   *  plus the current envelope is enough to walk the session back op by op.
   *  Serializes the LIVE undo stack — an entry popped by undo() leaves the
   *  log until a redo() re-logs it. */
  getOpLog(): OpLog {
    return serializeOpLog(this.state);
  }

  /** The latest rendered tree's UID maps (null before the first render). */
  getRendered(): RenderedMath | null {
    return this.rendered;
  }

  /** Apply an editing op (logs; undoable) and rebuild. */
  apply(op: Op): void {
    this.lastAction = 'other'; // a host-applied op is a non-typing action (U1)
    this.commitState(applyOp(this.state, op));
  }

  /** Step the history back one unit and rebuild — a pure op-log walkback
   *  (OA-undo-units, 2026-12-05): no caret-based unit check, no settle, no
   *  unlogged edit. The unit granularity lives IN the log: a value–symbol
   *  pair's halves are separate undo units (the pair birth splits the
   *  typing run — `birthsImplicitPair`), and a settle while the run is open
   *  joins the run's unit, so undoing a unit operation removes the unit /
   *  symbol run wholesale and keeps the value, and redo replays it with its
   *  unit-ness intact. An empty-log walkback is a defined no-op. The
   *  keyboard's Ctrl+Z path flows through here too, unguarded.
   *  onUndoExhausted fires on EVERY undo that leaves the log empty —
   *  including an already-empty log (amended U5) — after the commit, so the
   *  callback sees the post-undo state. An undo that changes nothing
   *  commits nothing. */
  undo(): void {
    this.lastAction = 'other'; // history keys are non-typing actions (U1)
    this.takeHighlight(); // any input that is not the confirming BS clears it (D5)
    const next = undo(this.state);
    if (next !== this.state) this.commitState(next);
    if (next.log.length === 0) this.onUndoExhausted?.();
  }

  /** Step the redo list forward one entry and rebuild. */
  redo(): void {
    this.lastAction = 'other'; // history keys are non-typing actions (U1)
    this.takeHighlight(); // any input that is not the confirming BS clears it (D5)
    this.commitState(engineRedo(this.state));
  }

  /**
   * Reseed the live controller in place from a stored envelope (the same
   * shape the constructor accepts): the content becomes the envelope's
   * document on THIS instance — the mount lifecycle (style injection,
   * listeners, caret div) does not re-fire, and onStateChange fires once for
   * the new content. The envelope goes through the same versioned fromJSON
   * gate as the mount; an invalid, corrupted, or unknown-version envelope
   * throws the typed ValidationError / ValidationLimitError and the live
   * content is left untouched — nothing is half-applied.
   *
   * Internal-state semantics (each pinned in tests/editor-reset.test.ts):
   * reset opens a FRESH session state — the undo log and the redo list are
   * cleared (their `before` snapshots address the replaced document; walking
   * back across a reseed would resurrect replaced content, so from here the
   * history is the reseeded session's own) and the reset itself is NOT
   * logged (undo right after a reset is a defined no-op). The caret is the
   * mount-equivalent initial caret of the new document; the session
   * vocabulary is kept. All transient controller state — the pending
   * dead-key, the armed D5 highlight, the vertical memory, the last action
   * kind, the last rejection — is discarded with the session it belonged to.
   * Omitted envelope = the empty formula, mirroring mount.
   *
   * An optional `selection` (a SelectionState previously read through
   * getSelectionState) places the reseeded document's caret at exactly that
   * position instead of the mount-equivalent initial caret. It is validated
   * against the NEW document before any live state is touched — the same
   * validate-first philosophy as the envelope gate: a selection that does
   * not resolve there throws the typed EngineError('caret-invalid') and the
   * live content is left untouched. Omitted selection = the mount-equivalent
   * initial caret.
   */
  reset(envelope?: unknown, selection?: SelectionState): void {
    // Validate FIRST through the existing versioned path: a rejected envelope
    // throws here and this.state is never touched.
    let next = initSession(envelope, this.state.vocabulary);
    if (selection !== undefined) {
      next = { ...next, caret: this.checkedSelection(selection, toJSON(next.root)) };
    }
    this.pendingDeadPow = false;
    this.takeHighlight();
    this.vmem = new Map();
    this.lastAction = 'other';
    this.lastRejection = null;
    this.suppressSuggest = false;
    this.editCarry = false;
    this.suggestToken = null;
    this.suggestFresh = false;
    this.closeSuggest();
    this.commitState(next);
  }

  /** The live vertical-memory map (read-only view; tests/hosts may inspect it). */
  getVerticalMemory(): ReadonlyMap<unknown, unknown> {
    return this.vmem;
  }

  /** The last classified typing-op rejection (session-5 rider) — null when
   *  the last typing key applied cleanly. Visible to hosts / demo readouts. */
  getLastRejection(): ControllerRejection | null {
    return this.lastRejection;
  }

  // ——— S-051: the unit-run conversion fires on LEAVING the run ———

  /**
   * Settle every convertible unit run (S-051 C): the leave events are
   * controller-side — any non-letter key press, arrow (all movement keys),
   * any click (its target caret set first, so the mapping carries it), and
   * blur. One converted run = one logged place op; nothing convertible = no
   * state change at all. Letters never fire it (they extend the run), and
   * neither do the undo/redo keys — history commands are not content keys,
   * and a settle landing with them would clobber the redo list for a no-op
   * keystroke. While the typing run is still open (last action typing) the
   * conversion op JOINS the run's undo unit (OA-undo-units, 2026-12-05) —
   * undo then walks back to before the run (the bare value) and redo
   * replays typing + conversion, so the unit itself is redoable.
   */
  private settle(triggerCaret?: Caret): boolean {
    const base: EditingState =
      triggerCaret === undefined ? this.state : { ...this.state, caret: triggerCaret };
    const next = settleUnits(base, { extendOpenUnit: this.lastAction === 'typing' });
    if (next === base) return false;
    this.lastAction = 'other'; // the settle is a non-typing edit — it closes the run (U1)
    this.commitState(next);
    return true;
  }

  /** Whether the pressed key LEAVES a unit run (S-051's "any non-letter
   *  key"): every key except KEYMAP letters, the undo/redo history
   *  commands, and the BARE MODIFIER keys — a lone Control/Shift/Alt/Meta
   *  keydown is not a content key and never settles the run (OA-undo-units,
   *  2026-12-05: the Ctrl of a Ctrl+Z must not convert the run before the
   *  undo fires). */
  private readonly keyLeavesRun = (event: KeyboardEvent): boolean => {
    if (event.key === 'Control' || event.key === 'Shift' || event.key === 'Alt' || event.key === 'Meta') return false;
    if (event.ctrlKey || event.metaKey) {
      const k = event.key.toLowerCase();
      return k !== 'z' && k !== 'y';
    }
    const token = KEYMAP[event.key];
    if (event.key.length !== 1 || token === undefined || token.t !== 'leaf') return true;
    // Letters extend the run; a DIGIT also stays — T3 digit-glue joins it
    // into a symbol name (`mm` + `2` → the one run `mm2`). Settling first on
    // the digit would convert the [num, sym] pair and land the digit in the
    // settled unit's value slot — the `50mm2` → `502mm` reorder (owner
    // 2026-12-12). Operators and every other key still leave (settle first).
    return token.node.type !== 'sym' && token.node.type !== 'num';
  };

  private settleIfLeaving(event: KeyboardEvent): void {
    if (this.keyLeavesRun(event)) this.settle();
  }

  // ——— D5 highlight-then-delete (transient, never logged) ———

  /** The highlight element of an armed target path (null before the first render). */
  private highlightElement(path: Path): Element | null {
    const el = this.rendered?.elementByPath.get(pathKey(path));
    return el ?? null;
  }

  private paintHighlight(path: Path, on: boolean): void {
    const el = this.highlightElement(path);
    if (el === null) return;
    if (on) el.classList.add('integral-highlight');
    else el.classList.remove('integral-highlight');
  }

  /** Clear the armed highlight (paint off, state gone); returns the armed
   *  path for the one consumer that confirms (the BS key). */
  private takeHighlight(): Path | null {
    const armed = this.highlighted;
    if (armed !== null) this.paintHighlight(armed, false);
    this.highlighted = null;
    return armed;
  }

  /** 2026-12-15 rework (ruling 4): the fence ref of an expr PAREN GLYPH
   *  CELL path — keyed by cell path + side like any container fence ref, so
   *  the fenceByRef element lookup is shared. Null for non-paren paths. */
  private glyphFenceRef(env: Envelope, path: Path): FenceRef | null {
    const node = nodeAt(env, path);
    if (node === null || node.type !== 'glyph') return null;
    const g = (node as { glyph: string }).glyph;
    return g === '(' || g === ')'
      ? { path, side: g === '(' ? 'open' : 'close' }
      : null;
  }

  /** The partner ref of a fence ref: an expr paren glyph cell pairs by the
   *  LOCAL stack-scan (parenPartnerOf); v1 container/fence refs keep
   *  fencePartnerOf. Null when the pair is DANGLING. */
  private partnerRefOf(env: Envelope, ref: FenceRef): FenceRef | null {
    if (this.glyphFenceRef(env, ref.path) !== null) {
      const partner = parenPartnerOf(env, ref.path);
      return partner === null ? null : this.glyphFenceRef(env, partner);
    }
    return fencePartnerOf(env, ref.path, ref.side);
  }

  /** Paren redesign chunk 2 (2026-12-14): the fence pair the caret touches —
   *  the touched glyph plus its partner per the engine matchers; null when
   *  the caret touches no fence or the touch is DANGLING (no partner —
   *  dangling parens get no paint). 2026-12-15 rework (chunk 4): an expr's
   *  paren glyph cells resolve FIRST (parenAtCaret, cell-ref keyed); v1
   *  container fences keep fenceAtCaret. */
  private caretFencePair(): readonly [FenceRef, FenceRef] | null {
    const env = toJSON(this.state.root);
    const parenPath = parenAtCaret(env, this.state.caret);
    const at: FenceRef | null =
      parenPath === null ? fenceAtCaret(env, this.state.caret) : this.glyphFenceRef(env, parenPath);
    if (at === null) return null;
    const partner = this.partnerRefOf(env, at);
    if (partner === null) return null;
    return [at, partner];
  }

  /** Re-stamp the fence paint: the caret's touched pair gets
   *  `.integral-fence-paint` (#2d6247), everything previously painted but no
   *  longer wanted loses it. Called after every full rebuild AND after every
   *  caret-only move (surgical — no MathML rebuild), and on focus/blur: the
   *  paint shows exactly while the caret overlay shows (focused, or always on
   *  a static view-only caret) and clears on blur. Re-asserts (never skips) the
   *  wanted classes, so a same-key wipe by repaintNamesAround is healed by the
   *  refresh that follows it. */
  private refreshFencePaint(): void {
    const want = new Map<string, Element>();
    if ((this.focused || this.staticCaret) && this.rendered !== null) {
      for (const ref of this.caretFencePair() ?? []) {
        const el = this.rendered.fenceByRef.get(fenceRefKey(ref));
        if (el !== undefined) want.set(fenceRefKey(ref), el);
      }
    }
    for (const [key, el] of this.fencePainted) {
      if (!want.has(key)) el.classList.remove('integral-fence-paint');
    }
    for (const [key, el] of want) el.classList.add('integral-fence-paint');
    this.fencePainted = want;
  }

  /** Paren redesign chunk 3 (2026-12-14): the fence glyph under the pointer
   *  (null = none) — the event target resolved through fenceGlyphs, the same
   *  map the click path hit-tests with. */
  private fenceAtPointer(event: MouseEvent): FenceRef | null {
    if (this.rendered === null) return null;
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const info = this.rendered.fenceGlyphs.get(target);
    return info === undefined ? null : { path: info.path, side: info.side };
  }

  /** Set the hovered fence (change-only, compared by ref key) and re-stamp. */
  private setFenceHovered(ref: FenceRef | null): void {
    const key = ref === null ? null : fenceRefKey(ref);
    const prev = this.hoveredFence === null ? null : fenceRefKey(this.hoveredFence);
    if (key === prev) return;
    this.hoveredFence = ref;
    this.refreshFenceHover();
  }

  /** The hover pair: the hovered glyph plus its partner (partnerRefOf —
   *  paren glyph cells of an expr pair by the local stack-scan, container
   *  fences by fencePartnerOf); null when nothing is hovered or the hover
   *  is DANGLING (no paint/wash). */
  private hoverFencePair(): readonly [FenceRef, FenceRef] | null {
    if (this.hoveredFence === null) return null;
    const env = toJSON(this.state.root);
    const partner = this.partnerRefOf(env, this.hoveredFence);
    if (partner === null) return null;
    return [this.hoveredFence, partner];
  }

  /** Re-stamp the fence hover: the hovered pair gets `.integral-fence-hover`
   *  (#2d6247 paint + #b9f1df wash), everything previously washed but no
   *  longer wanted loses it. Unlike the caret paint this is NOT focus-gated
   *  — the pointer drives it, like the variable hover/wash — and there is no
   *  right-of-caret ambiguity: the hovered glyph is the definite target.
   *  Called on hover change, after every full rebuild (fresh elements), and
   *  after every surgical caret move (heals a same-key wipe by
   *  repaintNamesAround). Coexists with the caret paint: a different class,
   *  both may be present on one glyph. */
  private refreshFenceHover(): void {
    const want = new Map<string, Element>();
    if (this.rendered !== null) {
      for (const ref of this.hoverFencePair() ?? []) {
        const el = this.rendered.fenceByRef.get(fenceRefKey(ref));
        if (el !== undefined) want.set(fenceRefKey(ref), el);
      }
    }
    for (const [key, el] of this.fenceHovered) {
      if (!want.has(key)) el.classList.remove('integral-fence-hover');
    }
    for (const [key, el] of want) el.classList.add('integral-fence-hover');
    this.fenceHovered = want;
  }

  /** One Backspace key (D1–D9; Ctrl = the D3 variants): at most one engine
   *  decision = at most one op = one log entry; the first-press D5 highlight
   *  arms the transient UI state (nothing applied, nothing logged — U2) and
   *  the confirming BS deletes the structure with its content. A defined
   *  no-op changes nothing; a rejected decision (typed EngineError) is a
   *  no-op, never thrown to the DOM. */
  private backspaceKey(ctrl: boolean, confirm: Path | null): void {
    this.editCarry = true; // a Backspace can (re)open the band if the caret never left the symbol
    this.lastAction = 'other'; // Backspace is a non-typing action — it closes the run (U1)
    const decision = this.tryEngine(() =>
      decideBackspace(toJSON(this.state.root), this.state.caret, {
        ctrl,
        highlighted: confirm,
        units: unitSetOf(this.state),
      }),
    );
    if (decision === null) return;
    if (decision.kind === 'highlight' && decision.target !== undefined) {
      this.highlighted = decision.target;
      this.paintHighlight(this.highlighted, true);
      return;
    }
    // U1: one key = one undo unit ({ops:[...]})
    const next = this.tryEngine(() => applyOps(this.state, decision.ops));
    if (next === null || next === this.state) return; // rejected or defined no-op
    this.commitState(next);
  }

  /** One forward Delete key (the D1/D3 mirrors + the named no-op defaults +
   *  the D5 forward mirror, OA-del-highlight rec-mwe0xrj1-0): at the station
   *  immediately BEFORE a fenceless 2D structure the first Del arms the
   *  transient highlight (nothing applied, nothing logged — U2) and the
   *  confirming Del (the armed target passed back through opts) deletes the
   *  structure WITH its content. At most one op = one log entry. */
  private deleteKey(ctrl: boolean, confirm: Path | null): void {
    this.editCarry = true;
    this.lastAction = 'other'; // Delete is a non-typing action — it closes the run (U1)
    const decision = this.tryEngine(() =>
      decideDelete(toJSON(this.state.root), this.state.caret, {
        ctrl,
        highlighted: confirm,
        units: unitSetOf(this.state),
      }),
    );
    if (decision === null) return;
    if (decision.kind === 'highlight' && decision.target !== undefined) {
      this.highlighted = decision.target;
      this.paintHighlight(this.highlighted, true);
      return;
    }
    // U1: one key = one undo unit ({ops:[...]})
    const next = this.tryEngine(() => applyOps(this.state, decision.ops));
    if (next === null || next === this.state) return; // rejected or defined no-op
    this.commitState(next);
  }
  /**
   * Pure caret placement (the click path): validated against the tree, applied as
   * state WITHOUT a log entry — movement never logs. Pending dead-^ (T8) does not
   * survive a caret placement — the click discards it and places the caret
   * (one-shot, owner ruling 2026-11-09). Only the overlay is updated;
   * the MathML is not rebuilt for a caret-only change.
   */
  placeCaret(caret: Caret): void {
    const env = toJSON(this.state.root);
    if (!caretResolvesIn(env, caret)) {
      throw new EngineError('caret-invalid', `placeCaret: caret does not resolve in this tree (${JSON.stringify(caret)})`);
    }
    this.pendingDeadPow = false;
    this.takeHighlight(); // a click is not the confirming BS (D5)
    this.lastAction = 'other'; // a click closes the open typing run (U1)
    // clicks write no memory entries (and V2 never clears anything)
    this.setCaretState(caret);
  }

  /**
   * The current selection as host-facing data: a JSON-round-trip snapshot of
   * the live caret, decoupled from the session — later movement does not
   * mutate a snapshot already taken.
   */
  getSelectionState(): SelectionState {
    return JSON.parse(JSON.stringify(this.state.caret)) as SelectionState;
  }

  /**
   * Restore a selection previously read with getSelectionState(): pure caret
   * placement through the click path — validated against the live tree,
   * never a log entry. A selection that does not resolve in the current tree
   * (or is not a caret value at all) throws the typed
   * EngineError('caret-invalid') and the live state is left untouched.
   */
  setSelectionState(selection: SelectionState): void {
    this.placeCaret(this.checkedSelection(selection, toJSON(this.state.root)));
  }

  /** Snapshot + validate a host-supplied selection against `env`: the JSON
   *  round-trip decouples the stored caret from the caller's object;
   *  anything that is not a caret resolving in `env` throws the typed
   *  EngineError('caret-invalid'). */
  private checkedSelection(selection: SelectionState, env: Envelope): Caret {
    if (typeof selection !== 'object' || selection === null) {
      throw new EngineError('caret-invalid', `selection is not a caret value (${JSON.stringify(selection)})`);
    }
    const candidate = JSON.parse(JSON.stringify(selection)) as Caret;
    if (!caretResolvesIn(env, candidate)) {
      throw new EngineError('caret-invalid', `selection does not resolve in this tree (${JSON.stringify(selection)})`);
    }
    return candidate;
  }

  /**
   * Full rebuild: a fresh <math> element replaces the old one via replaceChild
   * (no child-level reuse), then the caret overlay is re-anchored.
   */
  render(): void {
    const rendered = buildMathML(this.state.root, this.container.ownerDocument, {
      classify: buildClassifier({
        vocabulary: this.state.vocabulary,
        contextual: this.effectiveContextual(),
        washed: this.washedVariable,
        paintNames: this.paintNames,
        activePath: this.activePathKey(), // fixing round 4: the caret's own name stays plain
        paintDespiteActive: this.forcePaint.size > 0 ? this.forcePaint : undefined, // fixing round 5
      }),
    });
    if (this.mathEl !== null && this.mathEl.parentNode === this.container) {
      this.container.replaceChild(rendered.math, this.mathEl);
    } else {
      this.container.insertBefore(rendered.math, this.caretDiv);
    }
    this.mathEl = rendered.math;
    this.rendered = rendered;
    this.refreshFencePaint(); // fresh elements: re-stamp the caret's fence pair
    this.refreshFenceHover(); // ...and the hovered fence pair
    this.updateCaret();
    this.refreshSuggestions();
  }

  /** Re-anchor the caret overlay against the current rendered tree (e.g. after a
   *  resize/scroll changed element rects). Does not rebuild the MathML. The
   *  caret div is visible while the container is focused (OA-caret-focus,
   *  rec-mwes87dv-3) — or ALWAYS on a static view-only state (staticCaret,
   *  ruled 2026-12-14), painted red without the blink. */
  updateCaret(): void {
    if (this.rendered === null) return;
    if (!this.focused && !this.staticCaret) {
      this.caretDiv.style.display = 'none';
      return;
    }
    updateCaretOverlay(this.caretDiv, this.container, toJSON(this.state.root), this.state.caret, this.rendered);
    this.updateSuggestOverlay();
  }

  private readonly handleClick = (event: MouseEvent): void => {
    if (this.rendered === null) return;
    const hit = hitFromMouseEvent(event, this.rendered);
    const caret = caretFromHit(toJSON(this.state.root), hit);
    this.pendingDeadPow = false; // the click discards the pending (T8, one-shot)
    if (this.settle(caret)) return; // S-051 click away: the mapped caret is placed
    this.placeCaret(caret);
  };

  // ——— Keyboard (sessions 2–3): the handler lives on the focusable root and
  // acts only while the root is focused; handled keys are preventDefault'ed,
  // everything else passes through untouched. ———

  /** Insertion vocabulary (T9): one insert = one op = one undo step; the
   *  caret lands per the ruled shapes (the radicand's beginning / the base
   *  label). EngineError rejections are defined no-ops. */
  insertRoot(opts: { readonly mroot?: boolean } = {}): void {
    this.applyEngineFn(() => engineInsertRoot(this.state, opts));
  }

  insertSubscript(): void {
    this.applyEngineFn(() => engineInsertSubscript(this.state));
  }

  /** Apply one engine-level editing function (vocabulary insertions): a
   *  rejected call is a defined no-op — no state change, no exception to the
   *  DOM (the typeKey pattern). */
  private applyEngineFn(fn: () => EditingState): void {
    const next = this.tryEngine(fn);
    if (next === null || next === this.state) return;
    this.lastAction = 'other'; // a vocabulary insertion is a non-typing action (U1)
    this.commitState(next);
  }

  /** K2/K3 blur-commit (rework session 5): end the editing session — discard
   *  the dead-key pending (T8 one-shot) and the D5 highlight, settle pending
   *  unit conversions (S-051's blur-leave lands before the host takes the
   *  envelope), close any open typing run (U1) — and return the committed
   *  envelope (what the host persists). Idempotent; fires onStateChange only
   *  when the settle changes the state.
   *
   *  The settle fires only when this session has logged edits since it was
   *  opened/reseeded (`log` non-empty): a reseeded envelope — e.g. the host
   *  undo walk-back landing a pre-settle pair — is committed VERBATIM.
   *  Re-settling it would convert the pair back into a unit, log a fresh op,
   *  and clobber the walked-back state, wedging the host walk at the unit
   *  (offsheet regression 2026-12-11). */
  commit(): Envelope {
    this.pendingDeadPow = false;
    this.takeHighlight(); // blur is not the confirming BS (D5)
    this.setHovered(null); // fixing round 4: the hover dies with the session — a commit while the pointer still rests on the glyph must not leave a stuck wash at rest
    this.setFenceHovered(null); // chunk 3: the fence hover wash dies with the session too
    this.closeSuggest(); // the band dies with the session
    if (this.state.log.length > 0) this.settle(); // S-051: blur leaves a TYPED run — the conversion lands first
    this.lastAction = 'other'; // blur closes the run (U1)
    return envelopeOf(this.state);
  }

  /** Enter/Tab/Escape (K2/K3): commit + blur — Integral ends the session and
   *  fires the blur event; the post-blur behavior (the next-row/next-cell
   *  handoff for Enter/Tab; none for Escape) is the HOST's convention — an
   *  unlogged boundary, no Integral-side action. */
  private commitAndBlur(): void {
    this.commit();
    this.container.blur();
  }

  private readonly handleFocus = (): void => {
    this.focused = true; // OA-caret-focus (rec-mwes87dv-3): show the caret while focused
    this.updateCaret();
    this.refreshFencePaint(); // the fence pair paints with the caret
  };

  private readonly handleBlur = (): void => {
    this.focused = false; // OA-caret-focus (rec-mwes87dv-3): hide the caret on blur
    this.commit();
    this.updateCaret(); // re-anchors → hidden while unfocused
    this.refreshFencePaint(); // ...and the fence pair clears with it
  };

  /** Resolve a pending dead-^ with (at most) one typed character: the power
   *  materializes first (its own op — undo parity with a live layout's `^`
   *  followed by this key), then the character lands at the fresh exponent
   *  caret. Ch null/'' = the empty □ exponent (the character could not be
   *  recovered — retyped by hand); KEYMAP-unknown characters are swallowed
   *  (never re-dispatched). */
  /** Resolve the pending dead-^ with (at most) one typed token: the power
   *  materializes first, then the token lands at the fresh exponent caret.
   *  Undefined token = the empty □ exponent; a `pow` token is the swallow case. */
  private resolvePendingPowToken(token: TypedToken | undefined): void {
    if (!this.pendingDeadPow) return;
    this.pendingDeadPow = false;
    this.typeKey({ t: 'pow' });
    if (token !== undefined && token.t !== 'pow') this.typeKey(token);
  }

  private resolvePendingPow(ch: string | null): void {
    this.resolvePendingPowToken(ch === null || ch === '' ? undefined : KEYMAP[ch]);
  }

  private readonly handleCompositionEnd = (event: CompositionEvent): void => {
    // Firefox/Windows: the character completing a dead-key composition never
    // surfaces as a usable keydown (preventDefault does not cancel Firefox's
    // composition, and the composed keystroke bypasses keydown) — the composed
    // data in compositionend is the only character carrier left.
    if (!this.pendingDeadPow) return;
    this.resolvePendingPow(deadCompositionBase(event.data));
  };

  private readonly handleKeyup = (event: KeyboardEvent): void => {
    // Last-resort resolution: some platforms deliver the dead-composition's
    // character only on keyup. Guarded by the pending flag, so it can never
    // double-fire after a keydown/compositionend resolution.
    if (!this.pendingDeadPow) return;
    const ch = event.key === 'Process' ? charFromCode(event.code) : event.key.length === 1 ? event.key : null;
    if (ch === null) return;
    this.resolvePendingPow(ch);
  };

  private readonly handleKeydown = (event: KeyboardEvent): void => {
    if (this.container.ownerDocument.activeElement !== this.container) return; // only while focused
    // Suggestion guard (T9, ruled 2026-12-12, amended fixing rounds 3–4):
    // while the band/box is open, Tab/Escape/↑↓ belong to it — consumed
    // BEFORE the S-051 leave-settle and the K2/K3 commit, so a confirm
    // reaches the editor instead of converting the letter run or
    // committing+blurring. ENTER IS CONSUMED ONLY WHILE THE BOX IS OPEN
    // (fixing round 4 — it confirms the selected row); with just the band
    // open it ignores the band and falls through to the ordinary commit+blur
    // (the band dies with the commit). Space and ←/→ are NOT consumed
    // either: they cancel the band and do their ordinary job (gap insertion
    // / caret movement).
    if (this.suggest !== null && this.handleSuggestKey(event)) return;
    this.settleIfLeaving(event); // S-051: leaving fires the conversion first
    // D5: any input that is not the confirming BS clears the armed highlight
    // (behaving as if it never happened) — the BS key consumes it as the
    // confirmation. A tree-changing settle invalidates the negotiation too
    // (the armed path comparison then simply mismatches — a fresh decision).
    const confirmHighlight = this.takeHighlight();
    if (this.pendingDeadPow && event.key === 'Process') {
      // Firefox on Windows may report the second keystroke of a dead-key
      // composition as 'Process' (no character identity in `key` — the
      // physical code carries it instead).
      event.preventDefault();
      this.resolvePendingPow(charFromCode(event.code));
      return;
    }
    let action = classifyKey(event);
    if (action.kind === 'deadPow') {
      // T8: no live feedback (S-034) — the OS composition is suppressed; the
      // power materializes with the NEXT key press. A re-press re-arms
      // (idempotent, nothing visible, nothing logged).
      event.preventDefault();
      this.pendingDeadPow = true;
      return;
    }
    if (this.pendingDeadPow) {
      const composed = deadComposedBase(event.key);
      if (event.key === '=' || composed === '=') {
        // A5 (2026-11-11): an armed dead-^ pending + `=` DISCARDS the pending
        // — an exponent never receives the `=` (the pre-ruling "resolve" was
        // a settle-machinery artifact). The key then does its ordinary job
        // below: the root-row assign insertion.
        this.pendingDeadPow = false;
        if (event.key !== '=') action = { kind: 'type', token: KEYMAP['='] }; // the composed emission's base is `=`
      } else if (action.kind === 'type') {
        // The next typing key resolves the pending: the deferred `^` op runs
        // first (its own log entry — undo parity with a non-dead layout's `^`
        // followed by this key), then the key itself lands at the fresh
        // exponent caret — the character lands in the exponent (S-034), SPACE
        // resolves to the empty □ exponent (S-035 B). The OS-emitted literal
        // `^` is the swallow case: its whole job was the creation.
        event.preventDefault();
        this.resolvePendingPowToken(action.token);
        return;
      } else if (composed !== null) {
        // The Firefox/Windows rider (owner live reading 2026-11-09, rework
        // session 3): with the pending armed, NO composition ever fires and
        // the composed output rides the follow-up keydown as a two-character
        // key value (`key === "^2"`). Consume it: the character after the
        // dead accent resolves the pending power per S-034. (The token
        // variant of resolvePendingPow — the pending flag is consumed inside.)
        event.preventDefault();
        this.resolvePendingPowToken(KEYMAP[composed]);
        return;
      }
      // Any other key press discards the pending — the key then does its
      // ordinary job ("as if ^ had never been pressed"): fall through.
      this.pendingDeadPow = false;
    }
    switch (action.kind) {
      case 'ignore':
        return; // unhandled keys pass through untouched
      case 'undo':
        event.preventDefault();
        this.undo(); // unguarded (amended U5): an empty-log undo still fires the exhaustion signal
        return;
      case 'redo':
        event.preventDefault();
        if (this.state.redo.length > 0) this.redo();
        return;
      case 'move':
        event.preventDefault();
        this.moveKey(action.dir);
        return;
      case 'boundary':
        // K1 (session 5): Home/End — local boundary first, then one level
        // outward per press (S-105 A). Movement: never logged.
        event.preventDefault();
        this.moveBoundary(action.side);
        return;
      case 'commit':
        // K2/K3 (session 5): Enter/Tab/Escape commit + blur; the host takes over.
        event.preventDefault();
        this.commitAndBlur();
        return;
      case 'backspace':
        event.preventDefault();
        this.backspaceKey(action.ctrl, confirmHighlight);
        return;
      case 'delete':
        event.preventDefault();
        this.deleteKey(action.ctrl, confirmHighlight);
        return;
      case 'insertSubscript':
        // T9 entry key (rec-mwesdgob-6, 2026-11-13): `_` → the subscript
        // insertion vocabulary call; one op = one undo step.
        event.preventDefault();
        this.insertSubscript();
        return;
      case 'type':
        // A typing key is handled (preventDefault) even when the token ends up
        // rejected or unknown — both are defined no-ops, never thrown.
        event.preventDefault();
        if (action.token !== undefined) this.typeKey(action.token);
        return;
    }
  };

  /** One arrow key (movement is never logged). Vertical keys go through the
   *  V2 positional memory: the leaving region stores the current caret, the
   *  arrival region's store wins when it still resolves; horizontal keys
   *  never touch the memory. */
  private moveKey(dir: NavDir): void {
    this.lastAction = 'other'; // an arrow closes the open typing run (U1)
    const caret = this.state.caret;
    if (dir === 'up' || dir === 'down') {
      const res = applyVerticalKey(toJSON(this.state.root), caret, dir, this.vmem);
      this.vmem = res.mem;
      if (res.caret === caret) {
        reportNoop('silent'); // defined no-op: nothing written, nothing moved
        return;
      }
      if (res.fired) {
        // Stored position won: pure caret placement, never logged, no MathML rebuild.
        this.setCaretState(res.caret);
        return;
      }
    }
    const next = applyOp(this.state, { op: 'move', dir });
    if (next !== this.state) {
      // OA-vmem-nesting (4b-1): a ←/→ press that EXITS a structure wipes
      // that structure's layer memory — the one clearing trigger; horizontal
      // movement never STORES anything (only vertical presses write).
      if (dir === 'left' || dir === 'right') {
        this.vmem = wipeSideways(toJSON(this.state.root), caret, next.caret, this.vmem);
      }
      this.notePlacement(next.caret); // a move is a placement: it never opens the band
      this.state = next;
      this.updateCaret();
      this.repaintNamesAround(caret); // fixing round 4: name paint follows the caret surgically
      this.refreshFencePaint(); // paren redesign chunk 2: fence paint follows the caret surgically too
      this.refreshFenceHover(); // chunk 3: the hover wash heals the same surgical wipe
      this.onCaretChange?.(next.caret);
      this.onStateChange?.(this.state);
    } else {
      reportNoop('silent'); // defined no-op: the move landed on the same caret
    }
  }

  /** One Home/End press (K1): resolveBoundary in the engine — the start/end
   *  of the current row/slot first; when already at that boundary, one level
   *  outward per press, DIRECTLY to the enclosing row's start/end (S-105 A),
   *  iterating to the formula start/end (further presses: defined no-ops).
   *  Movement: never logged; closes any open typing run (U1). */
  private moveBoundary(side: 'start' | 'end'): void {
    this.lastAction = 'other';
    const target = resolveBoundary(toJSON(this.state.root), this.state.caret, side);
    if (target === null || sameCaret(target, this.state.caret)) {
      reportNoop('silent'); // N3-class no-op at the formula ends
      return;
    }
    this.setCaretState(target);
  }

  /** One printable key → exactly one engine typeToken (the literal typing
   *  surface). U1 (session 5): a typing-class key whose predecessor action
   *  was also typing COALESCES into the open undo unit (coalesce flag — the
   *  engine may still split on a structural conversion, S-085); every other
   *  action kind closes the run and logs its own unit. A rejected token
   *  (typed EngineError) is a defined no-op: no state change, no log growth,
   *  no exception escaping to the DOM. A ValidationError from the reducer's
   *  fromJSON gate (session-5 rider) is classified into lastRejection —
   *  reported, still a no-op on the tree. */
  private typeKey(token: TypedToken): void {
    this.editCarry = true; // typing is the band's (only) trigger channel
    const typingClass = isTypingToken(token);
    // OA-undo-units (2026-12-05): a pair birth (a letter into a number, a
    // digit at a symbol's start) is a run BOUNDARY — the symbol run becomes
    // its own undo unit, so Ctrl+Z removes it wholesale and keeps the value.
    const coalesce = typingClass && this.lastAction === 'typing' && !birthsImplicitPair(this.state, token);
    const logLen = this.state.log.length;
    this.lastRejection = null;
    const reportsBefore = noopReportCount();
    let next: EditingState;
    try {
      next = typeToken(this.state, token, { coalesce });
    } catch (e) {
      if (e instanceof EngineError) {
        reportNoop('rule', e.code); // typed engine rejection: defined no-op
        return;
      }
      if (e instanceof ValidationError) {
        // Session-5 rider: the fromJSON-gate rejection is classified + reported
        // (e.g. the mroot □-index shape), not silently swallowed — no-op on the tree.
        reportNoop('rule', 'validation');
        this.lastRejection = { kind: 'validation', name: e.name, message: e.message, token };
        this.onStateChange?.(this.state); // readouts refresh (state unchanged)
        return;
      }
      throw e;
    }
    if (next === this.state) {
      // byte-identical no-op: the run state is untouched — classified 'silent'
      // unless a deeper swallow point (the contract gate) already reported
      if (noopReportCount() === reportsBefore) reportNoop('silent');
      return;
    }
    // coalesce requested but the log grew anyway → the engine split the unit
    // (a structural conversion, S-085) — the run is closed.
    this.lastAction = typingClass && !(coalesce && next.log.length > logLen) ? 'typing' : 'other';
    this.commitState(next);
  }

  /** Detach the listeners (the rendered DOM stays as-is). */
  destroy(): void {
    this.setHovered(null); // fixing round 4: teardown never leaves a stuck hover/wash behind
    this.setFenceHovered(null); // chunk 3: ...and no stuck fence wash either
    this.container.removeEventListener('click', this.handleClick);
    this.container.removeEventListener('keydown', this.handleKeydown);
    this.container.removeEventListener('keyup', this.handleKeyup);
    this.container.removeEventListener('compositionend', this.handleCompositionEnd);
    this.container.removeEventListener('focus', this.handleFocus);
    this.container.removeEventListener('blur', this.handleBlur);
    this.container.removeEventListener('mouseover', this.handleMouseOver);
    this.container.removeEventListener('mouseleave', this.handleMouseLeave);
    this.bandDiv.removeEventListener('click', this.handleSuggestClick);
    this.boxDiv.removeEventListener('click', this.handleSuggestClick);
    this.boxDiv.removeEventListener('mousemove', this.handleSuggestRowHover);
  }
}
