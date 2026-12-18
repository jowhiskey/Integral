// Suggestion band + box (the keyboard path). Pure candidate logic lives
// here (prefix extraction, matching over the static vocabulary + contextual
// names + the command set); the DOM painters build the two HTML overlays.
// Data in, decisions in Integral: the host supplies the vocabularies, the
// matching and the insertion node/caret per candidate are decided here.
//
// Behavior: from the 2nd typed character the band opens under the caret; a
// single match confirms directly on Tab/Enter, multiple matches open the box
// on Tab (↑↓ navigate, Enter/Tab insert, Esc dismisses). The typed prefix
// stays an ordinary symbol until the confirm — insertSuggestion (engine)
// REPLACES it in one op = one undo unit.

import type { Envelope, NodeJson } from '../ast/json.js';
import { defaultStaticVocabulary, unitGroups, type ContextualVocabulary, type StaticVocabulary, type UnitGroup } from '../ast/vocabulary.js';
import { nodeAt, tokenText, type Caret } from '../engine/index.js';
import type { SuggestionCaret } from '../engine/index.js';

import { inlineIcon, type IconName } from './assets/icons.js';
import { cssVar } from './tokens.js';

/** The band triggers from the 2nd typed character. */
export const MIN_PREFIX = 2;

export type SuggestionKind = 'variable' | 'constant' | 'unit' | 'command';

export interface Suggestion {
  readonly kind: SuggestionKind;
  /** Match key + display text (the candidate's name / unit label / command id). */
  readonly label: string;
  /** The node a confirm inserts (replacing the typed token). */
  readonly node: NodeJson;
  /** Where the caret lands after the insert. */
  readonly caret: SuggestionCaret;
  /** Command icons (structures); functions/variables/units/constants show text. */
  readonly icon?: IconName;
}

/** The prefix being typed at the caret: the in-token text left of a token
 *  caret on a plain sym (the band's only trigger — letter runs build syms).
 *  Null below MIN_PREFIX, on non-token carets, on sub labels, and on
 *  non-symbol tokens. */
export function suggestionPrefix(env: Envelope, caret: Caret): string | null {
  if (caret.kind !== 'token' || caret.label !== undefined) return null;
  const node = nodeAt(env, caret.path);
  if (node === null || node.type !== 'sym') return null;
  const text = tokenText(node);
  if (caret.index < MIN_PREFIX || caret.index > text.length) return null;
  return text.slice(0, caret.index);
}

interface CommandSuggestion {
  readonly label: string;
  readonly icon: IconName;
  readonly aliases: readonly string[];
  readonly node: NodeJson;
  readonly caret: SuggestionCaret;
}

/** The structure commands (the insertion vocabulary, same as the palette):
 *  fresh templates a confirm drops in place of the typed prefix. Functions
 *  fold into the same Commands group (sin() is the same group as fraction) —
 *  they match by their function name and insert an fn with one □ argument.
 */
export const COMMAND_SUGGESTIONS: readonly CommandSuggestion[] = [
  {
    label: 'frac',
    icon: 'fraction',
    aliases: ['frac', 'fraction', 'divide'],
    node: { type: 'frac', num: null, den: null },
    caret: { at: 'slot', slot: 'num' },
  },
  {
    label: 'sqrt',
    icon: 'squareroot',
    aliases: ['sqrt', 'squareroot', 'sq'],
    node: { type: 'root', radicand: null },
    caret: { at: 'slot', slot: 'radicand' },
  },
  {
    label: 'root',
    icon: 'root',
    aliases: ['root', 'nthroot', 'nth'],
    node: { type: 'root', radicand: null, index: null, mroot: true },
    caret: { at: 'slot', slot: 'radicand' },
  },
  {
    label: 'sub',
    icon: 'subscript',
    aliases: ['sub', 'subscript'],
    node: { type: 'sub', base: '', sub: '' },
    caret: { at: 'label', label: 'base' },
  },
  {
    label: 'sup',
    icon: 'superscript',
    aliases: ['sup', 'superscript', 'pow'],
    node: { type: 'pow', base: null, exp: null },
    caret: { at: 'slot', slot: 'base' },
  },
];

/** All candidates for `prefix`: contextual names (variables — a name with
 *  `_` inserts its subscript form), static constants, units (ONE row per
 *  SI-equal name group — a VALUELESS unit whose caret lands at the label's
 *  end, NO □ placeholder), functions (Commands group), and the structure
 *  commands by alias. Unit case rule: every name matches
 *  case-sensitively — unit symbols stay case-sensitive (nm is not Nm) — and
 *  full-name members (group.names) additionally match case-insensitively
 *  from MIN_PREFIX chars (newtonmeter ≡ Newtonmeter).
 *  No two rows share an insert target. Exact label match sorts first, then
 *  label codepoint order (the design box is alphabetical). */
export function candidatesFor(
  prefix: string,
  vocabulary: StaticVocabulary = defaultStaticVocabulary,
  contextual?: ContextualVocabulary,
): Suggestion[] {
  const out: Suggestion[] = [];
  for (const name of contextual?.names ?? []) {
    if (!name.startsWith(prefix)) continue;
    const underscore = name.indexOf('_');
    if (underscore > 0) {
      const base = name.slice(0, underscore);
      const sub = name.slice(underscore + 1);
      out.push({
        kind: 'variable',
        label: name,
        node: { type: 'sub', base, sub },
        caret: { at: 'label', label: 'sub', index: sub.length },
      });
    } else {
      out.push({ kind: 'variable', label: name, node: { type: 'sym', name }, caret: { at: 'token-end' } });
    }
  }
  for (const name of vocabulary.constants) {
    if (name.startsWith(prefix)) {
      out.push({ kind: 'constant', label: name, node: { type: 'sym', name }, caret: { at: 'token-end' } });
    }
  }
  const unitSet = new Set(vocabulary.units);
  // One row per insert-target GROUP: names denoting the same quantity (mm /
  // millimeter / millimeters) collapse to a single row — the label is the
  // group's full singular name, the insert is the group's canonical symbol.
  // Plural names still MATCH a prefix (they start with it); they just no
  // longer get a row of their own.
  const groups = unitGroups(vocabulary.units);
  const seenGroups = new Set<UnitGroup>();
  const lowerPrefix = prefix.toLowerCase();
  for (const unit of vocabulary.units) {
    // Digit-suffixed unit names (the m2/m3 square/cube convention — mm2,
    // mm3, …) are BLOCKED as units; a host vocabulary listing one is not
    // offered either — such runs are ordinary symbols.
    if (/\d$/u.test(unit)) continue;
    const group = groups.get(unit);
    if (group === undefined || seenGroups.has(group)) continue;
    // Case rule: every member matches case-sensitively — unit symbols stay
    // case-sensitive (nm is not Nm, they are different quantities). Full-name
    // members (group.names) additionally match case-insensitively from
    // MIN_PREFIX chars on, so newtonmeter / Newtonmeter / NEWTONMETER all
    // trigger the Newtonmeter row.
    const hit =
      unit.startsWith(prefix) ||
      (prefix.length >= MIN_PREFIX && group.names.includes(unit) && unit.toLowerCase().startsWith(lowerPrefix));
    if (!hit) continue;
    seenGroups.add(group);
    out.push({ kind: 'unit', label: group.label, node: { type: 'unit', unit: group.canonical }, caret: { at: 'token-end' } });
  }
  // Pow-unit alias entry, synthesized from the typed run itself: a prefix
  // `letters + 2|3` whose letter base is a known unit offers the pow of that
  // base unit (mm2 → mm²) — never a flat "mm2" label. The confirm inserts
  // pow{unit{base}, exp} with the caret behind the WHOLE msup — no □.
  // The box list label stays the plain typed string.
  const powAlias = /^(\p{L}+)([23])$/u.exec(prefix);
  if (powAlias !== null && unitSet.has(powAlias[1])) {
    out.push({
      kind: 'unit',
      label: prefix,
      node: {
        type: 'pow',
        base: { type: 'unit', unit: powAlias[1] },
        exp: { type: 'num', value: Number(powAlias[2]) },
      },
      caret: { at: 'node-end' },
    });
  }
  // Functions fold into the Commands group. A function whose name is also a
  // structure command's label OR ALIAS (sqrt, pow, divide, fraction) is
  // dropped: the command entry (with its icon) owns the name — one box row
  // per insert target.
  const commandNames = new Set(COMMAND_SUGGESTIONS.flatMap((c) => [c.label, ...c.aliases]));
  for (const name of vocabulary.functions) {
    if (name.startsWith(prefix) && !commandNames.has(name)) {
      out.push({ kind: 'command', label: name, node: { type: 'fn', name, args: [null] }, caret: { at: 'arg' } });
    }
  }
  for (const c of COMMAND_SUGGESTIONS) {
    if (c.aliases.some((a) => a.startsWith(prefix))) {
      out.push({ kind: 'command', label: c.label, node: c.node, caret: c.caret, icon: c.icon });
    }
  }
  // Safety net: no two rows may confirm to the same inserted tree — dedupe by
  // node JSON, keeping the first (stable).
  const seenNodes = new Set<string>();
  const unique = out.filter((c) => {
    const key = JSON.stringify(c.node);
    if (seenNodes.has(key)) return false;
    seenNodes.add(key);
    return true;
  });
  unique.sort((a, b) => {
    if (a.label === prefix && b.label !== prefix) return -1;
    if (b.label === prefix && a.label !== prefix) return 1;
    return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  });
  return unique;
}

/** The DIRECT conversion a caret ENTERING an existing unit-named symbol offers
 *  (owner ruling 2026-12-18): the unit whose own vocabulary name is exactly
 *  the symbol's text — ONE candidate, no list, even when sibling candidates
 *  share the prefix (`mm` next to `mmol` still offers `mm` alone). Null when
 *  no unit carries that exact name (a prefix-only match has no unambiguous
 *  conversion — typing is the path to the list), when the name is a defined
 *  variable (a defined name is a variable everywhere), and for the
 *  digit-suffixed names units never offer. The offer never touches the tree;
 *  the insert happens only on a confirm. */
export function directUnitConversion(
  text: string,
  vocabulary: StaticVocabulary = defaultStaticVocabulary,
  contextual?: ContextualVocabulary,
): Suggestion | null {
  if (!vocabulary.units.includes(text)) return null;
  if (/\d$/u.test(text)) return null; // the m2/m3 convention is never a unit
  if ((contextual?.names ?? []).includes(text)) return null;
  const group = unitGroups(vocabulary.units).get(text);
  if (group === undefined) return null;
  return {
    kind: 'unit',
    // The offer names the unit it WILL INSERT (the group's canonical symbol),
    // not the group's long name — the band reads "Tab for mm" on the symbol.
    label: group.canonical,
    node: { type: 'unit', unit: group.canonical },
    caret: { at: 'token-end' },
  };
}

/** The live suggestion-UI state the painters render. */
export interface SuggestUIState {
  readonly prefix: string;
  readonly matches: readonly Suggestion[];
  readonly boxOpen: boolean;
  readonly selected: number;
}

const iconSpan = (doc: Document, name: IconName): HTMLElement => {
  const span = doc.createElement('span');
  span.className = 'integral-suggest-icon';
  span.appendChild(inlineIcon(doc, name));
  return span;
};

const kindClass = (kind: SuggestionKind): string => `kind-${kind}`;

/** The band: [tab icon] "Tab for" + either the single match's kind pill (icon
 *  for commands, label otherwise) or "N suggestions". Rebuilt per paint. */
export function paintSuggestBand(doc: Document, band: HTMLElement, state: SuggestUIState): void {
  band.replaceChildren();
  band.appendChild(iconSpan(doc, 'tab'));
  const hint = doc.createElement('span');
  hint.className = 'integral-suggest-hint';
  hint.textContent = 'Tab for';
  band.appendChild(hint);
  if (state.matches.length === 1) {
    const m = state.matches[0];
    const pill = doc.createElement('span');
    pill.className = `integral-suggest-pill ${kindClass(m.kind)}`;
    if (m.icon !== undefined) pill.appendChild(iconSpan(doc, m.icon));
    const label = doc.createElement('span');
    label.textContent = m.label;
    pill.appendChild(label);
    band.appendChild(pill);
  } else {
    const n = doc.createElement('span');
    n.className = 'integral-suggest-hint';
    n.textContent = `${state.matches.length} suggestions`;
    band.appendChild(n);
  }
}

/** The box: one row per match (icon for commands, label, kind tag); the
 *  selected row carries the `selected` class (kind-tinted background).
 *  Empty when the box is closed. */
export function paintSuggestBox(doc: Document, box: HTMLElement, state: SuggestUIState): void {
  box.replaceChildren();
  if (!state.boxOpen) return;
  state.matches.forEach((m, i) => {
    const row = doc.createElement('div');
    row.className = `integral-suggest-entry ${kindClass(m.kind)}${i === state.selected ? ' selected' : ''}`;
    row.dataset.index = String(i); // the click/hover handlers confirm/select by index
    if (m.icon !== undefined) row.appendChild(iconSpan(doc, m.icon));
    const name = doc.createElement('span');
    name.className = 'integral-suggest-name';
    name.textContent = m.label;
    row.appendChild(name);
    const tag = doc.createElement('span');
    tag.className = 'integral-suggest-tag';
    tag.textContent = m.kind;
    row.appendChild(tag);
    box.appendChild(row);
  });
}

/** The suggestion-overlay stylesheet (injected with the caret styles).
 *  Geometry follows the Penpot frames (2px radius, 1px border, tab icon +
 *  "Tab for" hint, kind pill / entry list, selected row tinted by kind);
 *  colors come from the host's custom properties with Integral's fallbacks.
 *  The overlays are CLICKABLE: band click = Tab, box-row click = confirm
 *  that row, hover selects — cursor: pointer. */
export const SUGGEST_CSS = `
.integral-suggest-band, .integral-suggest-box {
  position: absolute;
  z-index: 101;
  display: none;
  cursor: pointer;
  user-select: none;
  background: ${cssVar('surface-panel')};
  border: 1px solid ${cssVar('border-default')};
  border-radius: 2px;
  box-shadow: ${cssVar('shadow-popup')};
  color: ${cssVar('graphite-900')};
  font-size: 0.85em;
  line-height: 20px;
}
.integral-suggest-band {
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  white-space: nowrap;
}
.integral-suggest-box {
  flex-direction: column;
  align-items: stretch;
  padding: 2px;
  min-width: 120px;
  max-height: 168px;
  overflow-y: auto;
}
.integral-suggest-hint { white-space: nowrap; }
.integral-suggest-pill, .integral-suggest-entry {
  display: flex;
  align-items: center;
  gap: 5px;
  border-radius: 2px;
  padding: 0 6px;
}
.integral-suggest-icon { display: inline-flex; }
.integral-suggest-icon svg { width: 16px; height: 16px; display: block; }
.integral-suggest-pill.kind-variable { background: ${cssVar('variable-tint')}; color: ${cssVar('variable-text')}; }
.integral-suggest-pill.kind-unit { background: ${cssVar('unit-tint')}; color: ${cssVar('unit-text')}; }
.integral-suggest-pill.kind-constant { background: ${cssVar('graphite-100')}; color: ${cssVar('constant-text')}; }
.integral-suggest-pill.kind-command { background: ${cssVar('accent-tint')}; color: ${cssVar('graphite-900')}; }
.integral-suggest-entry.selected { background: ${cssVar('surface-hover')}; }
.integral-suggest-entry.selected.kind-variable { background: ${cssVar('variable-tint')}; color: ${cssVar('variable-text')}; }
.integral-suggest-entry.selected.kind-unit { background: ${cssVar('unit-tint')}; color: ${cssVar('unit-text')}; }
.integral-suggest-tag { margin-left: auto; padding-left: 8px; opacity: 0.65; font-size: 0.9em; }
`;
