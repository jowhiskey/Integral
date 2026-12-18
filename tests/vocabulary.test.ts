import { describe, expect, it } from 'vitest';
import { Unit, create, all, evaluate, parse } from 'mathjs';
import {
  defaultStaticVocabulary,
  defineUnits,
  fromJSON,
  isParserShadowed,
  isUnitSymbolShape,
  type ContextualVocabulary,
  type Envelope,
  type StaticVocabulary,
} from '../src/ast/index.js';

describe('vocabulary interface', () => {
  it('default static vocabulary covers the standard mathjs set', () => {
    expect(defaultStaticVocabulary.constants).toEqual(['pi', 'tau', 'e', 'phi', 'i', 'Infinity', 'NaN']);
    for (const name of defaultStaticVocabulary.constants) {
      expect(() => evaluate(name)).not.toThrow();
    }
    expect(defaultStaticVocabulary.units).toContain('m');
    expect(defaultStaticVocabulary.units).toContain('g');
    expect(defaultStaticVocabulary.units).toContain('s');
    expect(defaultStaticVocabulary.functions).toContain('sin');
    expect(defaultStaticVocabulary.functions).toContain('add');
    expect(defaultStaticVocabulary.functions).toContain('sqrt');
    expect(new Set(defaultStaticVocabulary.units).size).toBe(defaultStaticVocabulary.units.length);
  });

  it('default units list includes prefixed forms (prefix x base)', () => {
    for (const prefixed of ['km', 'cm', 'mm', 'kg', 'kN', 'MPa']) {
      expect(defaultStaticVocabulary.units).toContain(prefixed);
    }
  });

  it('every default unit entry is recognized by mathjs as a valueless unit', () => {
    for (const entry of defaultStaticVocabulary.units) {
      expect(Unit.isValuelessUnit(entry)).toBe(true);
    }
  });

  it('default units list size is plausible (derived, not empty or exploded)', () => {
    const baseCount = Object.keys(Unit.UNITS).length;
    // Prefix expansion must multiply the base set substantially...
    expect(defaultStaticVocabulary.units.length).toBeGreaterThan(baseCount * 4);
    // ...but not explode into garbage combinations.
    expect(defaultStaticVocabulary.units.length).toBeLessThan(baseCount * 30);
  });

  it('accepts host-provided data for both layers (data in, no callbacks)', () => {
    const staticLayer: StaticVocabulary = { constants: ['g'], units: ['m', 's'], functions: ['f'] };
    const contextualLayer: ContextualVocabulary = { names: ['v_0', 'x_max'] };
    expect(staticLayer.constants).toEqual(['g']);
    expect(contextualLayer.names).toHaveLength(2);
  });
});

describe('default units match what the expression parser actually resolves', () => {
  it('every default unit evaluates like a mathjs unit', () => {
    // The derivation gate (isValuelessUnit) is not the same predicate as
    // "mathjs evaluates 5 <unit> to a Unit": chain/min/sec used to pass
    // validation and throw at evaluation. The list is now filtered by
    // parser resolution; this sweep pins zero broken entries.
    const broken: string[] = [];
    for (const unit of defaultStaticVocabulary.units) {
      try {
        const result = parse(`5 ${unit}`).evaluate();
        if (result === undefined || typeof result === 'function') broken.push(unit);
      } catch {
        broken.push(unit);
      }
    }
    expect(broken).toEqual([]);
  });

  it.each(['chain', 'min', 'sec'])('%s is reclassified: a function, not a unit', (name) => {
    // The expression parser resolves these as imports first, so a UnitNode
    // carrying them passed fromJSON, reported evaluable, and threw at
    // evaluation. They are gone from the unit list and rejected in the
    // unit channel.
    expect(defaultStaticVocabulary.units).not.toContain(name);
    expect(defaultStaticVocabulary.functions).toContain(name);
    expect(() =>
      fromJSON({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }, { type: 'unit', unit: name }] } }),
    ).toThrow(/not a unit in the vocabulary/);
  });

  it('no unit string is also a default function name', () => {
    const units = new Set(defaultStaticVocabulary.units);
    const collisions = defaultStaticVocabulary.functions.filter((fn) => units.has(fn));
    expect(collisions).toEqual([]);
  });

  it('unit set contains no constants', () => {
    const units = new Set(defaultStaticVocabulary.units);
    const collisions = defaultStaticVocabulary.constants.filter((c) => units.has(c));
    expect(collisions).toEqual([]);
  });

  it('every default unit is identifier-shaped (format-guard parity)', () => {
    // The same shape the custom-vocabulary format guard enforces must hold
    // for every derived entry.
    for (const unit of defaultStaticVocabulary.units) {
      expect(isUnitSymbolShape(unit), unit).toBe(true);
    }
  });

  it('no mathjs-derivable prefix×unit candidate is missing (parser-shadowed and square/cube ones excepted)', () => {
    // Exhaustive cross-check against the mathjs prefix tables: every
    // valueless-unit candidate is in the list, unless the expression parser
    // resolves it as a function/constant first (the deliberate filter) or it
    // ends in a digit — the m2/m3 square/cube convention (m2, mm2, cm3, …) is
    // BLOCKED as a unit by owner ruling 2026-12-12 (such runs are ordinary
    // symbols like Friction1, never flat unit labels).
    const math = create(all) as unknown as {
      Unit: { UNITS: Record<string, { prefixes?: Record<string, unknown> }>; isValuelessUnit: (s: string) => boolean };
    };
    const vocab = new Set(defaultStaticVocabulary.units);
    const prefixes = new Set<string>(['']);
    for (const def of Object.values(math.Unit.UNITS)) {
      if (def.prefixes) for (const p of Object.keys(def.prefixes)) prefixes.add(p);
    }
    const missing: string[] = [];
    for (const symbol of Object.keys(math.Unit.UNITS)) {
      for (const prefix of prefixes) {
        const candidate = prefix + symbol;
        if (!vocab.has(candidate) && math.Unit.isValuelessUnit(candidate) && !isParserShadowed(candidate) && !/\d$/.test(candidate)) {
          missing.push(candidate);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('owner ruling 2026-12-12: no default unit ends in a digit (the square/cube convention is blocked); mid-string digits stay (mmH2O)', () => {
    expect(defaultStaticVocabulary.units.filter((u) => /\d$/u.test(u))).toEqual([]);
    for (const blocked of ['m2', 'm3', 'mm2', 'mm3', 'cm2', 'nm3']) {
      expect(defaultStaticVocabulary.units).not.toContain(blocked);
    }
    expect(defaultStaticVocabulary.units).toContain('mmH2O');
    expect(defaultStaticVocabulary.units).toContain('mm');
    // the fromJSON default gate follows the same list: a flat mm2 unit label is rejected
    expect(() => fromJSON({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }, { type: 'unit', unit: 'mm2' }] } })).toThrow(
      /not a unit in the vocabulary/,
    );
  });

  it('every parser-shadowed valueless-unit candidate is excluded from the list', () => {
    const math = create(all) as unknown as {
      Unit: { UNITS: Record<string, { prefixes?: Record<string, unknown> }>; isValuelessUnit: (s: string) => boolean };
    };
    const vocab = new Set(defaultStaticVocabulary.units);
    const prefixes = new Set<string>(['']);
    for (const def of Object.values(math.Unit.UNITS)) {
      if (def.prefixes) for (const p of Object.keys(def.prefixes)) prefixes.add(p);
    }
    for (const symbol of Object.keys(math.Unit.UNITS)) {
      for (const prefix of prefixes) {
        const candidate = prefix + symbol;
        if (isParserShadowed(candidate) && math.Unit.isValuelessUnit(candidate)) {
          expect(vocab.has(candidate), candidate).toBe(false);
        }
      }
    }
  });

  it('isParserShadowed agrees with actual parser resolution', () => {
    // The cheap derivation-time filter must not drift from the real
    // predicate (throws-or-not at evaluation).
    expect(isParserShadowed('min')).toBe(true);
    expect(isParserShadowed('sec')).toBe(true);
    expect(isParserShadowed('chain')).toBe(true);
    expect(isParserShadowed('mm')).toBe(false);
    expect(isParserShadowed('banana')).toBe(false);
    expect(() => parse('5 min').evaluate()).toThrow();
    expect(() => parse('5 mm').evaluate()).not.toThrow();
  });
});

describe('unit gate integrity (ported pins)', () => {
  it.each([
    ['a plain variable name', 'x'],
    ['a function name', 'sin'],
    ['a numeric literal', '5'],
    ['prototype key', '__proto__'],
    ['constructor key', 'constructor'],
  ])('fromJSON rejects %s in the unit channel', (_label, unit) => {
    expect(() =>
      fromJSON({ v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }, { type: 'unit', unit: unit }] } }),
    ).toThrow();
  });
});

describe('defineUnits — host compound units (units & exponents hardening, chunk 3, 2026-12-13)', () => {
  const NM_ENV: Envelope = { v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }, { type: 'unit', unit: 'Nm' }] } };
  const NM_VOCAB: StaticVocabulary = { constants: [], units: ['Nm', 'nm'], functions: [] };

  it('registers a compound unit on the evaluating mathjs instance: 5 Nm folds via toMathNode and evaluates equal to 5 N*m', () => {
    expect(defineUnits({ Nm: '1 N*m' })).toEqual(['Nm']);
    expect(Unit.isValuelessUnit('Nm')).toBe(true);
    // The fromJSON unit gate is vocabulary-scoped: the default list rejects Nm,
    // a host vocabulary listing it accepts.
    expect(() => fromJSON(NM_ENV)).toThrow(/not a unit in the vocabulary/);
    const ast = fromJSON(NM_ENV, NM_VOCAB);
    expect(ast).not.toBeNull();
    const value = ast!.toMathNode().evaluate({}) as Unit;
    expect(value.isUnit).toBe(true);
    expect(value.toNumber('Nm')).toBeCloseTo(5, 12);
    // Same quantity as the derived expression 5 N*m — a compound unit is a
    // single named token, not a coalesced expression.
    expect(value.equals(Unit.parse('5 N*m'))).toBe(true);
  });

  it('matching is case-sensitive, aligning with mathjs: Nm (torque) is not nm (nanometer), nM is no unit', () => {
    expect(Unit.isValuelessUnit('nm')).toBe(true); // stock nanometer — a distinct entry
    expect(Unit.isValuelessUnit('nM')).toBe(false);
    const nmEnv: Envelope = { v: 2, root: { type: 'expr', cells: [{ type: 'num', value: 5 }, { type: 'unit', unit: 'nm' }] } };
    const nmValue = fromJSON(nmEnv, NM_VOCAB)!.toMathNode().evaluate({}) as Unit;
    expect(nmValue.toNumber('m')).toBeCloseTo(5e-9, 12);
    const nmTokValue = fromJSON(NM_ENV, NM_VOCAB)!.toMathNode().evaluate({}) as Unit;
    expect(nmTokValue.toNumber('Nm')).toBeCloseTo(5, 12);
    expect(nmTokValue.equals(nmValue)).toBe(false);
  });

  it('guards: identifier shape, no trailing digit, no parser-shadowed name, no stock-unit overwrite; idempotent same-definition re-registration', () => {
    expect(() => defineUnits({ 'N/m': '1 N/m' })).toThrow(/not a unit symbol/);
    expect(() => defineUnits({ mm2: '1 mm^2' })).toThrow(/ends in a digit/);
    expect(() => defineUnits({ min: '1 min' })).toThrow(/parser/);
    expect(() => defineUnits({ mm: '1e-3 m' })).toThrow(/stock mathjs unit/);
    expect(defineUnits({ Nm: '1 N*m' })).toEqual([]); // already registered above — idempotent
    expect(() => defineUnits({ Nm: '2 N*m' })).toThrow(/different definition/);
  });

  it('standalone Integral is unaffected: the default vocabulary and other mathjs instances never see host units', () => {
    expect(defaultStaticVocabulary.units).not.toContain('Nm');
    const fresh = create(all) as unknown as { Unit: { isValuelessUnit: (s: string) => boolean } };
    expect(fresh.Unit.isValuelessUnit('Nm')).toBe(false); // registration is per-instance
    // The default fromJSON gate still rejects the host unit after registration.
    expect(() => fromJSON(NM_ENV)).toThrow(/not a unit in the vocabulary/);
  });
});
