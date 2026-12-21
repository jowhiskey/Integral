// Vocabulary interface (second versioned contract, alongside the JSON format).
// Symbol classification comes from host-provided data at use time: data in,
// decisions stay in Integral. Both layers are plain data — no host callbacks.

import { all, create, createUnit, Unit } from 'mathjs';

import { PLACEHOLDER_NAME_PATTERN, SYM_NAME_PATTERN } from './nodes.js';

/** Static vocabulary: constants, units, built-in functions. Passed once at editor init. */
export interface StaticVocabulary {
  constants: readonly string[];
  units: readonly string[];
  functions: readonly string[];
}

/** Contextual vocabulary: dynamic per-context names (per document, possibly per cursor position). */
export interface ContextualVocabulary {
  names: readonly string[];
}

// The standard mathjs constant set (all resolvable in the expression parser).
const MATHJS_CONSTANTS = ['pi', 'tau', 'e', 'phi', 'i', 'Infinity', 'NaN'] as const;

/** mathjs unit tables used for the default units list: base definitions + prefix-aware lookup. */
type MathUnit = {
  UNITS: Record<string, { prefixes?: Record<string, unknown> }>;
  isValuelessUnit: (name: string) => boolean;
};

const math = create(all) as unknown as Record<string, unknown> & { Unit: MathUnit };

/** Unit symbols live in the frozen SymbolNode projection: a unit string must be
 *  a single identifier token (letters/digits only, no operator, space, slash,
 *  or underscore characters) or the projected tree cannot survive display
 *  round-trips. Every entry of the derived default list satisfies this shape. */
const UNIT_SYMBOL_PATTERN = /^[\p{L}\p{N}]+$/u;

/** True iff `name` is identifier-shaped so it can act as a unit symbol. */
export function isUnitSymbolShape(name: string): boolean {
  return UNIT_SYMBOL_PATTERN.test(name);
}

/** True iff the expression parser resolves `name` as a known function or
 *  constant before it could ever resolve it as a unit symbol (mathjs resolves
 *  imported names first, so `5 min` multiplies by the function `min` and
 *  throws, never reaching the unit `min`). Such strings cannot be units. */
/** A trailing digit marks a derived unit variant (square/cube: `m2`, `s3`). */
const TRAILING_DIGIT = /\d$/u;

export function isParserShadowed(name: string): boolean {
  return math[name] !== undefined;
}

/**
 * True iff `name` is a legal flat symbol name: one mathjs identifier token
 *  (ASCII letter, then letters/digits — the shape mathjs tokenizes as a
 *  single symbol), not the reserved `_i<n>` placeholder
 *  prefix (the expr→mathjs splice addresses structure cells as `_i<n>` symbols),
 *  and not a name the expression parser resolves as a function or constant
 *  first. Unit-named runs are NOT refused here — a run that spells a unit
 *  name is an ordinary symbol until the suggestion band's confirm replaces it
 *  with a unit node (typing never converts; the AST alone decides what a unit
 *  is, owner ruling 2026-12-18, AST lock). The identifier pattern +
 *  reservation are enforced at fromJSON for expr-cell syms; the full
 *  predicate is the typing-layer gate.
 */
export function isSymNameLegal(name: string): boolean {
  return SYM_NAME_PATTERN.test(name) && !PLACEHOLDER_NAME_PATTERN.test(name) && !isParserShadowed(name);
}

/**
 * Default units list: every symbol mathjs itself accepts as a unit.
 *
 * mathjs stores prefixed units as prefix x base, not as standalone `UNITS` keys,
 * so `Object.keys(UNITS)` alone misses forms like `km`, `mm`, `kN`, `MPa`. This
 * derives prefix x base combinations from each unit's own prefix table and
 * keeps only candidates mathjs recognizes (`isValuelessUnit`), so the list
 * cannot drift from what mathjs actually parses. The base entries are kept
 * unchanged; prefixed forms extend the list. Candidates the expression parser
 * resolves as functions or constants first (e.g. `chain`, `min`, `sec`) are
 * dropped: `isValuelessUnit` only checks the unit tables, while the parser
 * resolves those names as imports first, so a UnitNode carrying them would
 * pass validation and throw at evaluation.
 */
function deriveDefaultUnits(): string[] {
  // The mathjs square/cube convention — unit names with a TRAILING digit
  // (`m2`, `m3` and every prefixed form `mm2`, `cm3`, …) — is BLOCKED as a
  // unit: a trailing digit is not mathematically sound formatting for
  // squares/cubes, and a digit-glued run (`mm2`) is an ordinary symbol like
  // `Friction1`, never a flat unit label. Only trailing digits are
  // excluded; units with a digit mid-string (`mmH2O`) stay units.
  const units = new Set<string>();
  for (const [symbol, definition] of Object.entries(math.Unit.UNITS)) {
    if (!isParserShadowed(symbol) && !TRAILING_DIGIT.test(symbol)) units.add(symbol);
    const prefixes = definition.prefixes;
    if (!prefixes) continue;
    for (const prefix of Object.keys(prefixes)) {
      if (prefix === '') continue; // identity prefix: the base entry itself
      const candidate = prefix + symbol;
      if (!isParserShadowed(candidate) && !TRAILING_DIGIT.test(candidate) && math.Unit.isValuelessUnit(candidate)) {
        units.add(candidate);
      }
    }
  }
  return [...units].sort();
}

/** Length-unit classification, cached per symbol: the answer is a pure function
 *  of a frozen unit table, and the station builder asks it on every keypress
 *  that stands beside a powered unit. */
const LENGTH_UNITS = new Map<string, boolean>();

/**
 * True iff `symbol` is a unit of dimension LENGTH (L¹) — the units whose square
 * is an area and whose cube a volume.
 *
 * This is the SI convention, not a whitelist: a prefix binds to the unit BEFORE
 * an exponent (`mm²` is (mm)², not 10⁻³ m²), so every length unit has a standard
 * square and cube. Derived from the same mathjs instance the AST evaluates with,
 * so a host unit registered through `defineUnits` is classified by the same rule
 * (`Nmm` is force/length, never a length), and `in`/`ft` are length exactly as
 * `mm`/`m` are. Units that are ALREADY an area or a volume (`l`, `L`, `sqft`,
 * `acre`) are not length units and can never be squared into something standard.
 */
export function isLengthUnit(symbol: string): boolean {
  const cached = LENGTH_UNITS.get(symbol);
  if (cached !== undefined) return cached;
  let length = false;
  try {
    const unit = (math as unknown as { unit: (name: string) => { dimensions: readonly number[] } }).unit(symbol);
    const dims = unit.dimensions;
    length = dims.length > 1 && dims.every((power, i) => power === (i === 1 ? 1 : 0));
  } catch {
    length = false; // not a resolvable unit: never a length
  }
  LENGTH_UNITS.set(symbol, length);
  return length;
}

/** Default static vocabulary — standard mathjs constant/unit set; hosts override once. */
export const defaultStaticVocabulary: StaticVocabulary = {
  constants: [...MATHJS_CONSTANTS],
  units: deriveDefaultUnits(),
  // Lowercase functions of the mathjs namespace (classes are uppercase).
  functions: Object.keys(math)
    .filter((key) => typeof math[key] === 'function' && /^[a-z]/.test(key))
    .sort(),
};

/** Host-defined compound units per mathjs instance (Unit class → name →
 *  definition). Keyed on the instance's Unit class (each mathjs instance has
 *  its own class object) through a globalThis registry, so the bookkeeping
 *  survives this module being loaded twice in one process (e.g. a linked
 *  package resolved through two paths in a test/bundle graph) while staying
 *  strictly per-instance: a fresh `create(all)` copy never sees host units.
 *  This is what makes a repeat defineUnits call idempotent and keeps a stock
 *  mathjs unit from being silently overwritten. */
const HOST_UNITS_KEY = Symbol.for('integral.defineUnits.hostUnits');
type HostUnitRegistry = Map<object, Map<string, string>>;

function hostUnitsOf(unitClass: object): Map<string, string> {
  const g = globalThis as unknown as Record<symbol, unknown>;
  let perInstance = g[HOST_UNITS_KEY] as HostUnitRegistry | undefined;
  if (perInstance === undefined) {
    perInstance = new Map();
    g[HOST_UNITS_KEY] = perInstance;
  }
  let map = perInstance.get(unitClass);
  if (map === undefined) {
    map = new Map();
    perInstance.set(unitClass, map);
  }
  return map;
}

/**
 * Host-facing compound-unit registration: defines compound units (e.g.
 * `Nm` = `'1 N*m'` — a single named token whose quantity is a product of
 * base units) on the mathjs instance the AST's `toMathNode()` output
 * evaluates with — the default instance the node classes belong to. mathjs
 * units are per-instance, so this is the ONLY way a host-defined unit
 * resolves at evaluation; registering on any other instance (e.g. a
 * `create(all)` copy) would not reach the eval fold.
 *
 * Purely additive to the versioned vocabulary contract: `defaultStaticVocabulary`
 * is NOT extended (standalone Integral is unaffected); the host serves its own
 * static vocabulary listing the returned names, which is what the editor,
 * autocomplete, highlighting, and the fromJSON unit gate then accept.
 *
 * Guards mirror the fromJSON unit gate plus the square/cube rule:
 * identifier-shaped names only, never a parser-shadowed name (a function or
 * constant resolves first), never a trailing-digit name, and never a stock
 * mathjs unit (`createUnit` would silently overwrite it). Re-registering the
 * same name with the same definition is a no-op; a different definition
 * throws. Matching stays case-SENSITIVE, aligning with mathjs (`Nm` torque
 * is not `nm` nanometer).
 *
 * Returns the registered names in definition order.
 */
export function defineUnits(definitions: Readonly<Record<string, string>>): string[] {
  const registered: string[] = [];
  const hostUnits = hostUnitsOf(Unit);
  for (const [name, definition] of Object.entries(definitions)) {
    if (!isUnitSymbolShape(name)) {
      throw new Error(`defineUnits: ${JSON.stringify(name)} is not a unit symbol (identifier letters/digits only)`);
    }
    if (TRAILING_DIGIT.test(name)) {
      throw new Error(
        `defineUnits: ${JSON.stringify(name)} ends in a digit — the square/cube convention is not a legal unit name`,
      );
    }
    if (isParserShadowed(name)) {
      throw new Error(
        `defineUnits: ${JSON.stringify(name)} is resolved by the expression parser as a function or constant, not a unit`,
      );
    }
    const existing = hostUnits.get(name);
    if (existing !== undefined) {
      if (existing !== definition) {
        throw new Error(`defineUnits: ${JSON.stringify(name)} is already registered with a different definition`);
      }
      continue; // idempotent re-registration
    }
    if (Unit.isValuelessUnit(name)) {
      throw new Error(`defineUnits: ${JSON.stringify(name)} is already a stock mathjs unit — refusing to overwrite it`);
    }
    createUnit(name, definition);
    hostUnits.set(name, definition);
    registered.push(name);
  }
  return registered;
}

// ——— Suggestion grouping: one insert target per SI-equal unit group ———

/** One suggestion row's unit group: several served unit names can denote
 *  the SAME quantity (`mm` / `millimeter` / `millimeters`) — they are ONE
 *  insert target, displayed under ONE label, not one row per name. */
export interface UnitGroup {
  /** The inserted unit symbol: the shortest member (codepoint asc on ties). */
  readonly canonical: string;
  /** The display label: the longest non-plural member (codepoint asc on ties). */
  readonly label: string;
  /** Full-name members: non-plural and longer than the canonical symbol.
   *  These additionally match a typed prefix CASE-INSENSITIVELY (newtonmeter
   *  / Newtonmeter / NEWTONMETER all trigger the row); canonical-length
   *  members are unit symbols and stay case-sensitive (nm is not Nm —
   *  different quantities). */
  readonly names: readonly string[];
}

/** Irregular plurals the suffix rules cannot derive (verified against the
 *  served list): `feet`/`sqfeet` have no `foot`/`sqft` long-form
 *  sibling inside their groups at suffix distance, and `coulombs`' singular
 *  is not a member — the map names the singular explicitly. */
const IRREGULAR_PLURALS: Readonly<Record<string, string>> = {
  feet: 'foot',
  sqfeet: 'sqft',
  coulombs: 'coulomb',
};

/** True iff `name` is the plural of another group member (suffix rules
 *  s/es/ies, plus the irregular map). */
function isPluralOf(name: string, members: readonly string[]): boolean {
  const irregular = IRREGULAR_PLURALS[name];
  if (irregular !== undefined && members.includes(irregular)) return true;
  return members.some(
    (other) =>
      other !== name &&
      (name === other + 's' ||
        name === other + 'es' ||
        (other.endsWith('y') && name === other.slice(0, -1) + 'ies')),
  );
}

/** The group key of one served name: host-flagged SI factor + dimensions, or
 *  a name-unique key when the name does not parse as a unit (a singleton). */
function unitGroupKey(name: string): string {
  const host = hostUnitsOf(Unit).has(name) ? 'H|' : 'S|';
  try {
    const si = Unit.parse(`1 ${name}`).toSI();
    return host + JSON.stringify([si.value, si.dimensions]);
  } catch {
    return host + 'unparseable|' + name;
  }
}

/** The unit-group index of a served units list: name → its group. Memoized on
 *  the array itself (WeakMap), so per-keystroke candidate scans pay for the
 *  2.7k `Unit.parse` calls once per vocabulary. */
const unitGroupCache = new WeakMap<readonly string[], ReadonlyMap<string, UnitGroup>>();

export function unitGroups(units: readonly string[]): ReadonlyMap<string, UnitGroup> {
  const cached = unitGroupCache.get(units);
  if (cached !== undefined) return cached;
  const byKey = new Map<string, string[]>();
  for (const name of units) {
    const key = unitGroupKey(name);
    const members = byKey.get(key);
    if (members === undefined) byKey.set(key, [name]);
    else members.push(name);
  }
  const index = new Map<string, UnitGroup>();
  for (const members of byKey.values()) {
    const nonPlural = members.filter((m) => !isPluralOf(m, members));
    const labelPool = nonPlural.length > 0 ? nonPlural : members;
    const label = labelPool.reduce((a, b) => (b.length > a.length || (b.length === a.length && b < a) ? b : a));
    const canonical = members.reduce((a, b) => (b.length < a.length || (b.length === a.length && b < a) ? b : a));
    const names = nonPlural.filter((m) => m.length > canonical.length);
    const group: UnitGroup = { canonical, label, names };
    for (const name of members) index.set(name, group);
  }
  unitGroupCache.set(units, index);
  return index;
}
