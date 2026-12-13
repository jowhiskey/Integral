// Vocabulary interface (second versioned contract, alongside the JSON format).
// Symbol classification comes from host-provided data at use time: data in,
// decisions stay in Integral. Both layers are plain data — no host callbacks.

import { all, create, createUnit, Unit } from 'mathjs';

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
export function isParserShadowed(name: string): boolean {
  return math[name] !== undefined;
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
  // Owner ruling 2026-12-12 (units & exponents hardening): the mathjs
  // square/cube convention — unit names with a TRAILING digit (`m2`, `m3` and
  // every prefixed form `mm2`, `cm3`, …) — is BLOCKED as a unit: a trailing
  // digit is not mathematically sound formatting for squares/cubes, and a
  // digit-glued run (`mm2`) is an ordinary symbol like `Friction1`, never a
  // flat unit label. Only trailing digits are excluded; units with a digit
  // mid-string (`mmH2O`) stay units.
  const TRAILING_DIGIT = /\d$/u;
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
 * Host-facing compound-unit registration (owner decision 2026-12-12, units &
 * exponents hardening chunk 3): defines compound units (e.g. `Nm` =
 * `'1 N*m'` — a single named token whose quantity is a product of base
 * units) on the mathjs instance the AST's `toMathNode()` output evaluates with
 * — the default instance the node classes belong to. mathjs units are
 * per-instance, so this is the ONLY way a host-defined unit resolves at
 * evaluation; registering on any other instance (e.g. a `create(all)` copy)
 * would not reach the eval fold.
 *
 * Purely additive to the versioned vocabulary contract: `defaultStaticVocabulary`
 * is NOT extended (standalone Integral is unaffected); the host serves its own
 * static vocabulary listing the returned names, which is what the editor,
 * autocomplete, highlighting, and the fromJSON unit gate then accept.
 *
 * Guards mirror the fromJSON unit gate plus the 2026-12-12 square/cube ruling:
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
    if (/\d$/u.test(name)) {
      throw new Error(
        `defineUnits: ${JSON.stringify(name)} ends in a digit — the square/cube convention is blocked as a unit (owner ruling 2026-12-12)`,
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
