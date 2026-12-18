// Visual-test case catalog — DEV-ONLY seed data for the demo case browser.
// Not part of the published package (package.json exports/files pin that).
//
// The catalog holds REAL-WORLD formulas: the starting states an engineer
// actually edits. Elementary mechanics are not catalogued — simple sequences
// are typed by hand in the browser, which is also where they get logged. A case
// is a formula you would not want to type from scratch just to reach the state
// under inspection: a voltage divider, a discharge curve, a unit-heavy
// dimensioning chain.
//
// Each case is a defined starting state: a seed envelope (legal through
// fromJSON) plus a seed caret that resolves in it (checked by
// tests/demo-cases.test.ts, together with the case's `value` oracle where it
// has one). Instruction cases seed the EMPTY formula and carry a `keys`
// sequence — the instruction is the seed.
//
// NO expected-behavior annotations anywhere in this file. A case carries: ID,
// category, label (the formula in words), `stress` (the structures it holds and
// the edit to perform), seed envelope, seed caret, optionally a `keys`
// instruction and a `value` oracle. Expected behavior comes from the rules in
// RULES.md, never from this file.
//
// Symbol names are ASCII (`isSymNameLegal`): Greek letters cannot be seeds, so
// formulas spell `alpha`, `dL`, `sigma`. Units must be single identifier tokens
// mathjs resolves — `kohm`, `nF`, `mH`, `uF` are prefix+base forms; compound
// units (`N/mm`) come from the host vocabulary via DEMO_HOST_UNITS.
//
// ID scheme: <DOMAIN>-<NN>, zero-padded, stable — struck IDs are retired, never
// reused.

import type { Envelope, NodeJson, StaticVocabulary } from '../src/ast/index.js';
import { defaultStaticVocabulary, defineUnits } from '../src/ast/index.js';
import type { Caret } from '../src/engine/index.js';
import {
  EMPTY,
  EMPTY_ENV,
  asg,
  env,
  expr,
  frac,
  glyph,
  group,
  num,
  op,
  pow,
  root,
  rw,
  sub,
  sym,
  tk,
  unit,
} from './builders.js';

export interface CatalogCategory {
  readonly key: string;
  readonly title: string;
}

export interface CatalogCase {
  /** Stable ID: `<domain>-<NN>`. */
  readonly id: string;
  /** Category key (must be declared in CATEGORIES). */
  readonly category: string;
  /** Display label: the formula in words (no outcomes). */
  readonly label: string;
  /** One line: the structures this seed holds + the edit to perform (no outcomes). */
  readonly stress: string;
  /** Seed AST (envelope v2). */
  readonly envelope: Envelope;
  /** Seed caret — must resolve in the seed envelope. */
  readonly caret: Caret;
  /** Typed-from-empty instruction (instruction cases only; the seed is empty). */
  readonly keys?: string;
  /**
   * Evaluated-value oracle for a fully numeric seed: an expression the mathjs
   * parser evaluates and the seed's projection must equal (units compare after
   * conversion). A wrong unit spelling fails here instead of seeding a symbol.
   */
  readonly value?: string;
}

/** Host compound units the demo registers at startup (identifier-shaped names
 *  only — a unit token is one identifier). The host-vocabulary path, exercised
 *  by the engineering cases below. */
export const DEMO_HOST_UNITS: Readonly<Record<string, string>> = { Nmm: 'N/mm' };

/**
 * The demo's static vocabulary: the stock mathjs lists plus the host units.
 * Registering a host unit is only half the path — fromJSON's unit gate reads
 * the vocabulary it is HANDED, so the host must list its own names (the
 * default listing stays untouched by design). Idempotent; safe to call per
 * editor construction.
 */
export function demoVocabulary(): StaticVocabulary {
  defineUnits(DEMO_HOST_UNITS);
  return { ...defaultStaticVocabulary, units: [...defaultStaticVocabulary.units, ...Object.keys(DEMO_HOST_UNITS)] };
}

/** Demo contextual vocabulary (defined names) — drives the variable pills in the
 *  suggestion band/box and the green glyph classification. The names are the ones
 *  the catalog's engineering formulas use. Shared by the demo browser and the
 *  lean testing page so both paint names the same way. */
export const DEMO_CONTEXTUAL = { names: ['U2', 'uC', 'tau', 'sigma', 'XL', 'XC'] };

// ——— categories (display order) ———

export const CATEGORIES: readonly CatalogCategory[] = [
  { key: 'MA', title: 'Mathematics' },
  { key: 'EL', title: 'Electrotechnics — values, RC, resonance' },
  { key: 'MB', title: 'Mechanics — moments, stress, deflection' },
  { key: 'TH', title: 'Thermodynamics' },
  { key: 'UN', title: 'Unit chains — value arithmetic across units' },
];

// ——— the catalog ———

export const CASES: readonly CatalogCase[] = [
  // ——— MA: mathematics ———
  {
    id: 'MA-01',
    category: 'MA',
    label: 'x = (−b + √(b² − 4·a·c)) / (2·a) — quadratic formula',
    stress: 'frac + root + pow base + paren glyph cells; caret at the discriminant seam — type `+`, Backspace, Ctrl+Z.',
    envelope: env(
      asg(
        expr(sym('x')),
        frac(
          group(
            op(
              'add',
              op('unaryMinus', sym('b')),
              root(
                op(
                  'add',
                  pow(sym('b'), num(2)),
                  op('unaryMinus', op('multiply', num(4), op('multiply', sym('a'), sym('c')))),
                ),
              ),
            ),
          ),
          op('multiply', num(2), sym('a')),
        ),
      ),
    ),
    caret: rw(['rhs', 'num', 4, 'radicand'], 1),
  },
  {
    id: 'MA-02',
    category: 'MA',
    label: '(a + b)² = a² + 2·a·b + b² — second binomial',
    stress: 'pow base IS a paren group (the pow-base contract) + a flat three-term right row; caret inside the squared group.',
    envelope: env(
      asg(
        pow(group(op('add', sym('a'), sym('b'))), num(2)),
        op(
          'add',
          pow(sym('a'), num(2)),
          op('add', op('multiply', num(2), op('multiply', sym('a'), sym('b'))), pow(sym('b'), num(2))),
        ),
      ),
    ),
    caret: rw(['lhs', 'base'], 2),
  },
  {
    id: 'MA-03',
    category: 'MA',
    label: 'pH = −log(cH) — pH definition',
    stress: 'fn arg behind a leading unary glyph; caret at the row end — Backspace on the log, Delete into the arg.',
    envelope: env(asg(expr(sym('pH')), expr(glyph('-'), { type: 'fn', name: 'log', args: [sym('cH')] }))),
    caret: rw(['rhs'], 2),
  },
  {
    id: 'MA-04',
    category: 'MA',
    label: 'type `4*a*c` — the discriminant’s product',
    stress: 'Typed-from-empty instruction — digits and multiply glyphs in one flat row; type it, then `b^2` in front.',
    keys: '4*a*c',
    envelope: EMPTY_ENV,
    caret: EMPTY,
    value: '4*a*c',
  },

  // ——— EL: electrotechnics ———
  {
    id: 'EL-01',
    category: 'EL',
    label: 'U2 = U · R2 / (R1 + R2) — voltage divider',
    stress: 'sub labels + frac + a parenthesised denominator row; caret at the denominator seam — Backspace, arrows.',
    envelope: env(
      asg(
        sub('U', '2'),
        frac(
          op('multiply', sym('U'), sub('R', '2')),
          op('add', sub('R', '1'), sub('R', '2')),
        ),
      ),
    ),
    caret: rw(['rhs', 'den'], 1),
  },
  {
    id: 'EL-02',
    category: 'EL',
    label: 'uC = U0 · e^(−t / (R · C)) — capacitor discharge',
    stress: 'pow whose exponent is a frac over a unary row; caret in the exponent denominator — Down/Up, Backspace.',
    envelope: env(
      asg(
        sub('u', 'C'),
        op(
          'multiply',
          sub('U', '0'),
          pow(sym('e'), frac(op('unaryMinus', sym('t')), op('multiply', sym('R'), sym('C')))),
        ),
      ),
    ),
    caret: rw(['rhs', 2, 'exp', 'den'], 1),
  },
  {
    id: 'EL-03',
    category: 'EL',
    label: 'Z = √(R² + (XL − XC)²) — impedance magnitude',
    stress: 'root of a sum whose second term is a paren-pow; caret at the radicand seam — type `+`, arrow into the parens.',
    envelope: env(
      asg(
        expr(sym('Z')),
        root(
          op(
            'add',
            pow(sym('R'), num(2)),
            pow(group(op('subtract', sym('XL'), sym('XC'))), num(2)),
          ),
        ),
      ),
    ),
    caret: rw(['rhs', 'radicand'], 1),
  },
  {
    id: 'EL-04',
    category: 'EL',
    label: 'P = 230 V · 2 A — electrical power with values',
    stress: 'two unit nodes in a flat row; caret at the first unit label’s end — type a digit, Backspace.',
    envelope: env(asg(expr(sym('P')), op('multiply', unit(num(230), 'V'), unit(num(2), 'A')))),
    caret: tk(['rhs', 1], 1),
    value: '230 V * 2 A',
  },
  {
    id: 'EL-05',
    category: 'EL',
    label: 'U = 4.7 kohm · 0.02 A — Ohm’s law with prefixed units',
    stress: 'decimal coefficient × prefixed unit; caret at the row end — type `=` or `*`, Ctrl+Z.',
    envelope: env(asg(expr(sym('U')), op('multiply', unit(num(4.7), 'kohm'), unit(num(0.02), 'A')))),
    caret: tk(['rhs', 4], 1),
    value: '4.7 kohm * 0.02 A',
  },
  {
    id: 'EL-06',
    category: 'EL',
    label: 'tau = 10 kohm · 100 nF — RC time constant',
    stress: 'prefixed units on both sides of a multiply; caret between them — Backspace, Del, type a digit.',
    envelope: env(asg(expr(sym('tau')), op('multiply', unit(num(10), 'kohm'), unit(num(100), 'nF')))),
    caret: tk(['rhs', 3], 0),
    value: '10 kohm * 100 nF',
  },
  {
    id: 'EL-07',
    category: 'EL',
    label: 'f = 1 / (2 · pi · √(10 mH · 100 nF)) — resonance',
    stress: 'frac over a row holding a root whose radicand is a unit product; caret in the radicand — type `+`, arrows.',
    envelope: env(
      asg(
        expr(sym('f')),
        frac(
          num(1),
          op(
            'multiply',
            num(2),
            sym('pi'),
            root(op('multiply', unit(num(10), 'mH'), unit(num(100), 'nF'))),
          ),
        ),
      ),
    ),
    caret: rw(['rhs', 'den', 4, 'radicand'], 3),
    value: '1 / (2 pi sqrt(10 mH * 100 nF))',
  },
  {
    id: 'EL-08',
    category: 'EL',
    label: 'W = ½ · 470 uF · (400 V)² — capacitor energy',
    stress: 'frac(1,2) + unit + a paren-pow whose base is a unit; caret before the pow — Del, type `*`.',
    envelope: env(
      asg(
        expr(sym('W')),
        op('multiply', frac(num(1), num(2)), unit(num(470), 'uF'), pow(group(unit(num(400), 'V')), num(2))),
      ),
    ),
    caret: tk(['rhs', 3], 2),
    value: '0.5 * 470 uF * (400 V)^2',
  },
  {
    id: 'EL-09',
    category: 'EL',
    label: 'E = ½ · 20 Nmm · (30 mm)² — spring energy with a host unit',
    stress: 'host compound unit `Nmm` (host vocabulary) + paren-pow; caret inside the parens.',
    envelope: env(
      asg(
        expr(sym('E')),
        op('multiply', frac(num(1), num(2)), unit(num(20), 'Nmm'), pow(group(unit(num(30), 'mm')), num(2))),
      ),
    ),
    caret: rw(['rhs', 5, 'base'], 1),
    // NO value oracle on purpose: mathjs 15.2.0 throws on a unit defined with a
    // division (`createUnit('Nmm', 'N/mm')` — even a bare `20 Nmm` fails inside
    // mathjs), so there is no oracle expression to agree with. The seed still
    // exercises the host-vocabulary unit token and the paren pow.
  },
  {
    id: 'EL-10',
    category: 'EL',
    label: 'type `U/R` — Ohm’s law rearranged',
    stress: 'Typed-from-empty instruction — two names and a `/` key, which builds the frac.',
    keys: 'U/R',
    envelope: EMPTY_ENV,
    caret: EMPTY,
    value: 'U/R',
  },

  // ——— MB: mechanics ———
  {
    id: 'MB-01',
    category: 'MB',
    label: 'f = (5 · q · l⁴) / (384 · E · I) — beam deflection',
    stress: 'large frac with a pow in the numerator row; caret before `l⁴` — type `*`, Backspace at the pow.',
    envelope: env(
      asg(
        expr(sym('f')),
        frac(
          op('multiply', num(5), sym('q'), pow(sym('l'), num(4))),
          op('multiply', num(384), sym('E'), sym('I')),
        ),
      ),
    ),
    caret: rw(['rhs', 'num'], 4),
  },
  {
    id: 'MB-02',
    category: 'MB',
    label: 'E = ½ · m · v² — kinetic energy',
    stress: 'frac(1,2) + juxtaposed symbols + pow; caret after the ½ — Del, arrows.',
    envelope: env(asg(expr(sym('E')), op('multiply', frac(num(1), num(2)), sym('m'), pow(sym('v'), num(2))))),
    caret: tk(['rhs', 2], 0),
  },
  {
    id: 'MB-03',
    category: 'MB',
    label: 'M = 250 N · 0.8 m — bending moment',
    stress: 'unit × unit with a decimal coefficient; caret at the row end.',
    envelope: env(asg(expr(sym('M')), op('multiply', unit(num(250), 'N'), unit(num(0.8), 'm')))),
    caret: tk(['rhs', 4], 1),
    value: '250 N * 0.8 m',
  },
  {
    id: 'MB-04',
    category: 'MB',
    label: 'sigma = 1200 N / (20 mm · 12 mm) — compressive stress',
    stress: 'frac whose denominator is a parenthesised unit product; caret at the denominator seam.',
    envelope: env(
      asg(
        expr(sym('sigma')),
        frac(unit(num(1200), 'N'), op('multiply', unit(num(20), 'mm'), unit(num(12), 'mm'))),
      ),
    ),
    caret: rw(['rhs', 'den'], 2),
    value: '1200 N / (20 mm * 12 mm)',
  },

  // ——— TH: thermodynamics ———
  {
    id: 'TH-01',
    category: 'TH',
    label: 'p · V = n · Rm · T — ideal gas law',
    stress: 'flat rows on both sides of an assign; caret at the left row’s seam — type `*`, Ctrl+Z.',
    envelope: env(
      asg(
        op('multiply', sym('p'), sym('V')),
        op('multiply', sym('n'), sym('Rm'), sym('T')),
      ),
    ),
    caret: rw(['lhs'], 1),
  },
  {
    id: 'TH-02',
    category: 'TH',
    label: 'dL = alpha · L0 · dT — thermal expansion',
    stress: 'multi-character symbol names beside a sub label; caret inside the `L0` label — type `2`.',
    envelope: env(
      asg(
        expr(sym('dL')),
        op('multiply', sym('alpha'), sub('L', '0'), sym('dT')),
      ),
    ),
    caret: tk(['rhs', 2], 1, 'sub'),
  },

  // ——— UN: unit chains ———
  {
    id: 'UN-01',
    category: 'UN',
    label: 'v = (12 m) / (4 s) — speed from a unit chain',
    stress: 'unit nodes inside a frac, compound dimension out; caret in the numerator label — Backspace.',
    envelope: env(asg(expr(sym('v')), frac(unit(num(12), 'm'), unit(num(4), 's')))),
    caret: tk(['rhs', 'num', 1], 1),
    value: '12 m / 4 s',
  },
];
