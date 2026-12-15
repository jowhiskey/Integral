// @vitest-environment jsdom
// Suggestion band + box (T9 keyboard path, ruled 2026-12-12; amended fixing
// rounds 3–4): prefix extraction, candidate matching, the three-stage confirm
// (single match → Tab inserts directly; multiple → Tab opens the box, ↑↓
// navigate, Tab/Enter insert, Esc dismisses; with only the BAND open, Enter
// ignores it and commits; box-row hover preselects only on actual mouse
// movement — a still mouse lets the keyboard win),
// the key guard atop handleKeydown, one-op inserts, and the valueless-unit pin.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultStaticVocabulary, defineUnits, fromJSON, toMathML, type StaticVocabulary } from '../src/ast/index.js';
import { isEvaluable } from '../src/ast/evaluable.js';
import { UNDEFINED_CLASS, VARIABLE_CLASS } from '../src/editor/classify.js';
import { EditorController, ensureCaretStyles } from '../src/editor/controller.js';
import { candidatesFor, COMMAND_SUGGESTIONS, MIN_PREFIX, SUGGEST_CSS, suggestionPrefix } from '../src/editor/suggest.js';
import { initSession, insertSuggestion, typeToken } from '../src/engine/index.js';
import { stubRects } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

const sym = (name: string) => ({ type: 'sym', name }) as const;
const num = (value: number) => ({ type: 'num', value }) as const;
const unit = (value: unknown, u: string) => ({ type: 'unit', value, unit: u }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const pow = (base: unknown, exp: unknown) => ({ type: 'pow', base, exp }) as const;

function make(envelope: unknown, extra: Partial<ConstructorParameters<typeof EditorController>[1]> = {}) {
  const container = document.createElement('div');
  container.id = 'sg';
  document.body.appendChild(container);
  stubRects({ sg: { left: 0, top: 0, width: 300, height: 40 } });
  const controller = new EditorController(container, { envelope, ...extra });
  container.focus(); // the keydown handler acts only while the root is focused
  const band = container.querySelector('.integral-suggest-band') as HTMLElement;
  const box = container.querySelector('.integral-suggest-box') as HTMLElement;
  return { controller, container, band, box };
}

function press(container: HTMLElement, key: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  container.dispatchEvent(ev);
  return ev;
}

const visible = (el: HTMLElement): boolean => el.style.display !== 'none';

describe('suggestionPrefix (pure)', () => {
  const env = fromJSON({ v: 2, root: expr(sym('mm'), sym('b')) })!;
  const envOf = (root: unknown) => ({ v: 2, root: root as never });


  it('null on non-token carets, non-sym tokens, and sub labels', () => {
    expect(suggestionPrefix(envOf(env), { kind: 'row', path: [], index: 1 })).toBeNull();
    expect(suggestionPrefix(envOf({ v: 2, root: { type: 'num', value: 12 } }), { kind: 'token', path: [], index: 2 })).toBeNull();
    expect(
      suggestionPrefix(envOf({ v: 2, root: { type: 'sub', base: 'x', sub: 'ma' } }), { kind: 'token', path: [], index: 2, label: 'sub' }),
    ).toBeNull();
  });
});

describe('candidatesFor (pure)', () => {
  const NAMES = { names: ['mmyVariable', 'Length', 'x_max'] };

  it('units match by prefix and insert a VALUELESS unit (caret at the label end — no □); variables incl. subscripted names', () => {
    const cs = candidatesFor('mm', defaultStaticVocabulary, NAMES);
    // one row per insert-target group (2026-12-14 cleanup): the mm group's row
    // is labeled by the full singular name, the insert stays the canonical symbol
    const unit = cs.find((c) => c.kind === 'unit' && c.label === 'millimeter')!;
    expect(unit.node).toEqual({ type: 'unit', value: null, unit: 'mm' });
    expect(unit.caret).toEqual({ at: 'token-end' });
    const v = cs.find((c) => c.label === 'mmyVariable')!;
    expect(v.kind).toBe('variable');
    expect(v.node).toEqual(sym('mmyVariable'));
    expect(cs.some((c) => c.label === 'Length')).toBe(false); // no prefix match
    // alphabetical by label ('mi…' sorts before 'mm…'); an exact label match sorts first
    expect(cs[0].label).toBe('millimeter');
    expect(candidatesFor('millimeter', defaultStaticVocabulary, NAMES)[0].label).toBe('millimeter');
  });

  it('a subscripted variable name inserts the sub form, caret at the script label end', () => {
    const cs = candidatesFor('x_', defaultStaticVocabulary, NAMES);
    const v = cs.find((c) => c.label === 'x_max')!;
    expect(v.node).toEqual({ type: 'sub', base: 'x', sub: 'max' });
    expect(v.caret).toEqual({ at: 'label', label: 'sub', index: 3 });
  });

  it('functions fold into the Commands group (fn node, one □ arg); constants are constants; commands match by alias', () => {
    const si = candidatesFor('si', defaultStaticVocabulary, NAMES);
    const sin = si.find((c) => c.label === 'sin')!;
    expect(sin.kind).toBe('command'); // same group as the structure commands
    expect(sin.node).toEqual({ type: 'fn', name: 'sin', args: [null] });
    expect(sin.caret).toEqual({ at: 'arg' });
    const pi = candidatesFor('pi', defaultStaticVocabulary, NAMES);
    expect(pi.every((c) => c.kind === 'constant' || c.label !== 'pi')).toBe(true);
    expect(pi.find((c) => c.label === 'pi')!.kind).toBe('constant');
    const sq = candidatesFor('sq', defaultStaticVocabulary, NAMES);
    // the sqrt function and the sqrt command share a label — the command
    // (with its icon) owns it: exactly one box row per label
    const sqrts = sq.filter((c) => c.label === 'sqrt');
    expect(sqrts.length).toBe(1);
    expect(sqrts[0].kind).toBe('command');
    expect(sqrts[0].icon).toBe('squareroot');
    expect(sqrts[0].node).toEqual({ type: 'root', radicand: null });
    expect(candidatesFor('zz', defaultStaticVocabulary, NAMES)).toEqual([]);
  });
});

describe('EditorController: band trigger + three-stage confirm', () => {



  it('the guard runs BEFORE the S-051 leave-settle: opening the box settles nothing; the confirm itself merges the [num, sym] cells into unit{5, mm} in ONE op (v2 exprUnitMerge) — one undo unit walks the confirm back to the typed run', () => {
    const { controller, container } = make({ v: 2, root: null });
    press(container, '5');
    for (const ch of 'millim') press(container, ch);
    expect(controller.suggestionOpen()).toBe(true);
    press(container, 'Tab'); // open the box (two unit rows for "millim")
    // the typed run 5·millim must NOT have been settled into a unit by the guarded Tab
    expect(controller.getEnvelope().root).toEqual(expr(num(5), sym('millim')));
    press(container, 'ArrowUp'); // wrap to the last entry
    press(container, 'ArrowDown'); // back to 0 = the millimeter row (label "millimeter", inserts mm)
    press(container, 'Tab');
    // v2: the confirm replaces the sym cell with the valueless unit cell AND merges
    // the adjacent [num, unit] cells into one unit{5, mm} cell — no dangling □, one op
    expect(controller.getEnvelope().root).toEqual(expr(unit(num(5), 'mm')));
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 }); // the unit label's end
    expect(controller.suggestionOpen()).toBe(false);
    controller.undo(); // ONE undo unit removes the whole confirm-merge
    expect(controller.getEnvelope().root).toEqual(expr(num(5), sym('millim')));
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [1], index: 6 });
  });




});

describe('insertSuggestion (engine, one op = one undo unit)', () => {
  it('replaces the token at the caret (sym → sym, caret at the new token end), one log entry', () => {
    const state = initSession({ v: 2, root: sym('ab') });
    const s0 = { ...state, caret: { kind: 'token', path: [], index: 2 } as never };
    const next = insertSuggestion(s0, sym('abc'), { at: 'token-end' });
    expect(next.root!.toJSON()).toEqual(sym('abc'));
    expect(next.caret).toEqual({ kind: 'token', path: [], index: 3 });
    expect(next.log.length).toBe(1);
  });

  it('inserts at non-token stations: empty root (expr-wrapped), a row seam, an after-station', () => {
    const empty = initSession({ v: 2, root: null });
    const frac = { type: 'frac', num: null, den: null } as const;
    const n1 = insertSuggestion(empty, frac as never, { at: 'slot', slot: 'num' });
    // chunk 6 rewire: a void root holds the suggestion wrapped in one expr, caret one step deeper
    expect(n1.root!.toJSON()).toEqual(expr(frac));
    expect(n1.caret).toEqual({ kind: 'slot', path: [0], slot: 'num' });

    const row = initSession({ v: 2, root: expr(sym('a'), sym('b')) });
    const s1 = { ...row, caret: { kind: 'row', path: [], index: 2 } as never };
    const n2 = insertSuggestion(s1, sym('x'), { at: 'token-end' });
    expect(n2.root!.toJSON()).toEqual(expr(sym('a'), sym('b'), sym('x')));
    expect(n2.caret).toEqual({ kind: 'token', path: [2], index: 1 });
    expect(n2.log.length).toBe(1);
  });
});

describe('valueless unit (owner ruling 2026-12-12: dangling unit declines evaluation, a value resolves)', () => {
  it('a valueless unit validates in-vocabulary but declines evaluation; with a value the pair evaluates to a Unit', () => {
    const vocab = defaultStaticVocabulary;
    // v2: juxtaposition is plain cell adjacency — [5mm, cm] cells of one expr
    const dangling = {
      v: 2,
      root: expr({ type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' }, { type: 'unit', value: null, unit: 'cm' }),
    } as const;
    const root = fromJSON(dangling as never, vocab)!;
    expect(root).not.toBeNull(); // shape-valid, unit label in vocabulary
    expect(isEvaluable(root)).toBe(false); // valueless cm: evaluation declined (the structural gate)
    const valued = {
      v: 2,
      root: expr({ type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' }, { type: 'unit', value: { type: 'num', value: 1 }, unit: 'cm' }),
    } as const;
    const ok = fromJSON(valued as never, vocab)!;
    expect(isEvaluable(ok)).toBe(true);
    const result = (ok.toMathNode() as unknown as { compile: () => { evaluate: () => unknown } }).compile().evaluate();
    expect((result as { type: string }).type).toBe('Unit'); // 5 mm · 1 cm resolves to a mathjs Unit
  });
});

describe('fixing round 2026-12-12 (owner live check): trigger provenance, keys, mouse', () => {




  it('the band and box are mouse-operable: band click = Tab, hover selects a row, row click confirms it', () => {
    // single match: a band click confirms directly
    const a = make({ v: 2, root: null });
    press(a.container, 'p');
    press(a.container, 'h');
    expect(a.controller.suggestionOpen()).toBe(true);
    expect(visible(a.box)).toBe(false);
    a.band.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(a.controller.getEnvelope().root).toEqual(expr(sym('phi')));
    expect(a.controller.suggestionOpen()).toBe(false);

    // multiple matches: band click opens the box, hover selects, row click confirms
    const b = make({ v: 2, root: null });
    for (const ch of 'millim') press(b.container, ch); // sym run — two unit rows (millimeter, millimole)
    b.band.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(visible(b.box)).toBe(true);
    const entries = () => [...b.box.children] as HTMLElement[];
    expect(entries()[0].classList.contains('selected')).toBe(true);
    entries()[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 })); // fixing round 4: row hover rides mousemove
    expect(entries()[1].classList.contains('selected')).toBe(true);
    expect(entries()[0].classList.contains('selected')).toBe(false);
    entries()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    // row 0 = the millimeter row (inserts mm); no value precedes → valueless unit cell, caret at the label END (no □ — Fix 1)
    expect(b.controller.getEnvelope().root).toEqual(expr(unit(null, 'mm')));
    expect(b.controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(toMathML(fromJSON(b.controller.getEnvelope())!)).not.toContain('□');
    expect(b.controller.suggestionOpen()).toBe(false);
    // the overlay click never reached the container's caret-placement handler
    expect(b.controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
  });

});

describe('chunk 1 (2026-12-12): square/cube runs alias-match a pow-unit entry; mm2/mm3 are BLOCKED as flat units', () => {
  it('candidatesFor: a typed mm2/mm3 run synthesizes pow(unit(mm), num) with the caret behind the WHOLE msup (node-end, no □); plain mm stays flat at the label end; no digit-suffixed units are listed', () => {
    const cs = candidatesFor('mm2', defaultStaticVocabulary);
    const u = cs.find((c) => c.label === 'mm2')!;
    expect(u.kind).toBe('unit');
    expect(u.node).toEqual({
      type: 'pow',
      base: { type: 'unit', value: null, unit: 'mm' },
      exp: { type: 'num', value: 2 },
    });
    expect(u.caret).toEqual({ at: 'node-end' });
    const u3 = candidatesFor('mm3', defaultStaticVocabulary).find((c) => c.label === 'mm3')!;
    expect(u3.node).toEqual({
      type: 'pow',
      base: { type: 'unit', value: null, unit: 'mm' },
      exp: { type: 'num', value: 3 },
    });
    expect(u3.caret).toEqual({ at: 'node-end' });
    // the square/cube convention is blocked as a UNIT: no digit-suffixed entry is
    // offered at any prefix, and a digit run whose base is no unit gets no pow entry
    const mm = candidatesFor('mm', defaultStaticVocabulary);
    expect(mm.some((c) => c.label === 'mm2' || c.label === 'mm3')).toBe(false);
    expect(mm.find((c) => c.label === 'millimeter')!.caret).toEqual({ at: 'token-end' });
    expect(candidatesFor('mm23', defaultStaticVocabulary).some((c) => c.kind === 'unit' && c.label === 'mm23')).toBe(false);
    expect(candidatesFor('xy2', defaultStaticVocabulary).some((c) => c.kind === 'unit')).toBe(false);
    expect(defaultStaticVocabulary.units.some((u) => /\d$/u.test(u))).toBe(false);
    expect(defaultStaticVocabulary.units).toContain('mmH2O'); // digit mid-string stays a unit
  });

  it('Fix 3 acceptance: typing 50mm2 + Tab converts the run to mm² BEHIND the value — [50, pow(unit mm, 2)] cells, caret at the END of the msup; the digit glued into the run (no 502mm reorder)', () => {
    const { controller, container } = make({ v: 2, root: null });
    press(container, '5');
    press(container, '0');
    press(container, 'm');
    press(container, 'm');
    press(container, '2'); // digit-glue: the run is one symbol `mm2`, NOT settled into a unit first
    expect(controller.getEnvelope().root).toEqual(expr(num(50), sym('mm2')));
    expect(controller.suggestionOpen()).toBe(true); // prefix "mm2" — the pow-unit alias match
    press(container, 'Tab'); // single match: confirm directly
    expect(controller.getEnvelope().root).toEqual(expr(num(50), pow(unit(null, 'mm'), num(2))));
    // caret behind the whole msup cell — ArrowRight walks to the row seam
    // (owner follow-up 2026-12-12): from there a following operator splices a
    // glyph after the whole cell instead of nesting inside the msup
    expect(controller.getState().caret).toEqual({ kind: 'node', path: [1], side: 'right' });
    press(container, 'ArrowRight');
    expect(controller.getState().caret).toEqual({ kind: 'row', path: [], index: 2 });
    press(container, '+');
    expect(controller.getEnvelope().root).toEqual(expr(num(50), pow(unit(null, 'mm'), num(2)), glyph('+')));
    controller.undo();
    controller.undo();
    expect(controller.getEnvelope().root).toEqual(expr(num(50), sym('mm2')));
  });

  it('2026-12-14 testlog W51 flag seq 23 — the SETTLED path: 50mm + Backspace settles unit{50,m}; typing "2" at the label edge glues into the label (m2 is blocked as a unit → the pair 50·m2, NOT the value channel 502m), the band opens with the pow alias, Tab converts to a structural m^2', () => {
    const { controller, container } = make({ v: 2, root: null });
    press(container, '5');
    press(container, '0');
    press(container, 'm');
    press(container, 'm');
    press(container, 'Backspace'); // mm → m, the run settles → expr[unit{50, m}], caret at the label end
    expect(controller.getEnvelope().root).toEqual(expr(unit(num(50), 'm')));
    press(container, '2');
    expect(controller.getEnvelope().root).toEqual(expr(num(50), sym('m2')));
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [1], index: 2 });
    expect(controller.suggestionOpen()).toBe(true); // prefix "m2" — the pow-unit alias match
    press(container, 'Tab'); // single match: confirm directly → [50, pow(unit m, 2)] cells
    expect(controller.getEnvelope().root).toEqual(expr(num(50), pow(unit(null, 'm'), num(2))));
  });

  it('a pow of a valueless unit is fromJSON-valid, declines evaluation while dangling, folds to a Unit once valued', () => {
    const dangling = fromJSON(
      { v: 2, root: { type: 'pow', base: { type: 'unit', value: null, unit: 'mm' }, exp: { type: 'num', value: 2 } } } as never,
      defaultStaticVocabulary,
    )!;
    expect(dangling).not.toBeNull();
    expect(isEvaluable(dangling)).toBe(false);
    expect(() => dangling.toMathNode()).toThrow();
    // 2026-12-13 operand hard rule: a VALUED unit as pow base is rejected —
    // the value is a separate factor and stays outside the exponent.
    expect(() => fromJSON(
      { v: 2, root: { type: 'pow', base: { type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' }, exp: { type: 'num', value: 2 } } } as never,
      defaultStaticVocabulary,
    )).toThrowError(/valued unit/);
    // the legal valued shape is the juxtaposed pair with the BARE unit symbol
    // (the merged-confirm form): 5·mm² as expr cells folds to a Unit
    const valued = fromJSON(
      { v: 2, root: expr(num(5), pow(sym('mm'), num(2))) } as never,
      defaultStaticVocabulary,
    )!;
    expect(isEvaluable(valued)).toBe(true);
    const res = (valued.toMathNode() as unknown as { compile: () => { evaluate: () => unknown } }).compile().evaluate() as { type: string };
    expect(res.type).toBe('Unit'); // 5 mm^2
  });

  it('insertSuggestion: the via-slot caret lands inside the pow base unit value slot; a left value merges (one op); without a pair the insert stays valueless', () => {
    const powNode = pow(unit(null, 'mm'), num(2));
    // a bare root sym is replaced directly at the root (the expr wrap only happens at void stations)
    const solo = initSession({ v: 2, root: sym('mm2') });
    const s0 = { ...solo, caret: { kind: 'token', path: [], index: 3 } as never };
    const n0 = insertSuggestion(s0, powNode as never, { at: 'slot', slot: 'value', via: 'base' });
    expect(n0.root!.toJSON()).toEqual(powNode);
    expect(n0.caret).toEqual({ kind: 'slot', path: ['base'], slot: 'value' });
    expect(n0.log.length).toBe(1);

    // a left num cell in the same expr merges into the unit's value (one op)
    const pair = initSession({ v: 2, root: expr(num(5), sym('mm')) });
    const s1 = { ...pair, caret: { kind: 'token', path: [1], index: 2 } as never };
    const n1 = insertSuggestion(s1, { type: 'unit', value: null, unit: 'cm' } as never, { at: 'slot', slot: 'value' });
    expect(n1.root!.toJSON()).toEqual(expr(unit(num(5), 'cm')));
    expect(n1.caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(n1.log.length).toBe(1);

    // a bare root sym (not inside an expr) is replaced directly — no expr wrap
    const solo2 = initSession({ v: 2, root: sym('mm') });
    const s2 = { ...solo2, caret: { kind: 'token', path: [], index: 2 } as never };
    const n2 = insertSuggestion(s2, { type: 'unit', value: null, unit: 'mm' } as never, { at: 'slot', slot: 'value' });
    expect(n2.root!.toJSON()).toEqual({ type: 'unit', value: null, unit: 'mm' });
    expect(n2.caret).toEqual({ kind: 'slot', path: [], slot: 'value' });
  });
});

describe('fixing round 2 (2026-12-12): msup caret + no placeholder after an explicit ×', () => {
  const powMm2 = pow(unit(null, 'mm'), num(2));

  it('a merged pow-unit confirm keeps the value outside the msup (HARD RULE): the pair becomes [5, pow(unit mm, 2)] cells; caret in the base unit value slot', () => {
    const pair = initSession({ v: 2, root: expr(num(5), sym('mm2')) });
    const s = { ...pair, caret: { kind: 'token', path: [1], index: 3 } as never };
    const n = insertSuggestion(s, powMm2 as never, { at: 'slot', slot: 'value', via: 'base' });
    // the 5 stays a sibling cell — the pow base is the VALUELESS unit (a valued unit is not a legal base)
    expect(n.root!.toJSON()).toEqual(expr(num(5), powMm2));
    expect(n.caret).toEqual({ kind: 'slot', path: [1, 'base'], slot: 'value' });
    expect(n.log.length).toBe(1);
  });

  it('a valueless pow-unit confirm (placeholder in front of the unit) still lands the caret IN the placeholder', () => {
    const solo = initSession({ v: 2, root: sym('mm2') });
    const s = { ...solo, caret: { kind: 'token', path: [], index: 3 } as never };
    const n = insertSuggestion(s, powMm2 as never, { at: 'slot', slot: 'value', via: 'base' });
    expect(n.root!.toJSON()).toEqual(powMm2);
    expect(n.caret).toEqual({ kind: 'slot', path: ['base'], slot: 'value' });
  });

  it('after an explicit ×, a valueless-unit confirm replaces the sym cell with the valueless unit cell — no □ between the × and the label; one op', () => {
    const root = expr(sym('N'), glyph('*'), sym('mm')) as const;
    const s = { ...initSession({ v: 2, root: root as never }), caret: { kind: 'token', path: [2], index: 2 } as never };
    const n = insertSuggestion(s, { type: 'unit', value: null, unit: 'mm' } as never, { at: 'slot', slot: 'value' });
    expect(n.root!.toJSON()).toEqual(expr(sym('N'), glyph('*'), unit(null, 'mm')));
    expect(n.caret).toEqual({ kind: 'slot', path: [2], slot: 'value' });
    expect(n.log.length).toBe(1);
    expect(toMathML(n.root)).not.toContain('□');
  });

  it('after an explicit ×, a pow-unit confirm splices pow(unit mm, 2) as the cell — no □ inside the msup; caret in the base value slot', () => {
    const root = expr(sym('N'), glyph('*'), sym('mm2')) as const;
    const s = { ...initSession({ v: 2, root: root as never }), caret: { kind: 'token', path: [2], index: 3 } as never };
    const n = insertSuggestion(s, powMm2 as never, { at: 'slot', slot: 'value', via: 'base' });
    expect(n.root!.toJSON()).toEqual(expr(sym('N'), glyph('*'), powMm2));
    expect(n.caret).toEqual({ kind: 'slot', path: [2, 'base'], slot: 'value' });
    expect(n.log.length).toBe(1);
    expect(toMathML(n.root)).not.toContain('□');
  });

  it('no × in front (index 0 of the row, or a different glyph): the valueless unit inserts as-is with its □ slot caret', () => {
    const root = expr(sym('mm'), glyph('*'), sym('N')) as const;
    const s = { ...initSession({ v: 2, root: root as never }), caret: { kind: 'token', path: [0], index: 2 } as never };
    const n = insertSuggestion(s, { type: 'unit', value: null, unit: 'mm' } as never, { at: 'slot', slot: 'value' });
    expect(n.root!.toJSON()).toEqual(expr(unit(null, 'mm'), glyph('*'), sym('N')));
    expect(n.caret).toEqual({ kind: 'slot', path: [0], slot: 'value' });

    const addRoot = expr(sym('N'), glyph('+'), sym('mm')) as const;
    const s2 = { ...initSession({ v: 2, root: addRoot as never }), caret: { kind: 'token', path: [2], index: 2 } as never };
    const n2 = insertSuggestion(s2, { type: 'unit', value: null, unit: 'mm' } as never, { at: 'slot', slot: 'value' });
    expect(n2.root!.toJSON()).toEqual(expr(sym('N'), glyph('+'), unit(null, 'mm')));
  });
});

describe('chunk 1 (2026-12-12) Fix 1: unit/pow confirms insert NO □ — caret behind the element; a value typed later lands as a juxtaposed sibling cell, never inside the base', () => {
  const powMm2 = { type: 'pow', base: { type: 'unit', value: null, unit: 'mm' }, exp: { type: 'num', value: 2 } } as const;

  it('engine: a valueless pow-unit confirm with the node-end spec lands the caret behind the whole msup; the render has no □; typing 10 after splices it as a sibling cell', () => {
    const solo = initSession({ v: 2, root: sym('mm2') });
    const s0 = { ...solo, caret: { kind: 'token', path: [], index: 3 } as never };
    const n0 = insertSuggestion(s0, powMm2 as never, { at: 'node-end' });
    expect(n0.root!.toJSON()).toEqual(powMm2);
    expect(n0.caret).toEqual({ kind: 'node', path: [], side: 'right' });
    expect(n0.log.length).toBe(1);
    expect(toMathML(n0.root)).not.toContain('□');
    // a value typed later lands as a sibling cell via plain juxtaposition — never inside the base
    const n1 = typeToken(typeToken(n0, { t: 'leaf', node: { type: 'num', value: 1 } }), { t: 'leaf', node: { type: 'num', value: 0 } });
    expect(n1.root!.toJSON()).toEqual(expr(powMm2, num(10)));
    expect(n1.caret).toEqual({ kind: 'token', path: [1], index: 2 });
  });

  it('engine: a valueless unit confirm with the token-end spec lands at the label end; no □ in the render', () => {
    const solo = initSession({ v: 2, root: sym('mm') });
    const s0 = { ...solo, caret: { kind: 'token', path: [], index: 2 } as never };
    const n0 = insertSuggestion(s0, { type: 'unit', value: null, unit: 'mm' } as never, { at: 'token-end' });
    expect(n0.root!.toJSON()).toEqual({ type: 'unit', value: null, unit: 'mm' });
    expect(n0.caret).toEqual({ kind: 'token', path: [], index: 2 });
    expect(toMathML(n0.root)).not.toContain('□');
    expect(toMathML(n0.root)).toBe('<math><mi mathvariant="normal">mm</mi></math>');
  });

});


describe('candidatesFor — case-sensitive matching (chunk 3, 2026-12-13: nm is not Nm)', () => {
  it('prefix Nm offers only the Nm unit (never nm); prefix nM offers nothing; the Nm entry inserts a valueless unit', () => {
    const vocab: StaticVocabulary = { constants: [], units: ['nm', 'Nm'], functions: [] };
    const upper = candidatesFor('Nm', vocab);
    expect(upper.map((c) => c.label)).toEqual(['Nm']);
    expect(upper[0].kind).toBe('unit');
    expect(upper[0].node).toEqual({ type: 'unit', value: null, unit: 'Nm' });
    expect(candidatesFor('nm', vocab).map((c) => c.label)).toEqual(['nm']);
    expect(candidatesFor('nM', vocab)).toEqual([]);
  });
});

describe('candidatesFor — case rule (2026-12-14): full names match case-insensitively, unit symbols stay case-sensitive', () => {
  // Registered on the default mathjs instance so Nm + Newtonmeter form ONE
  // group (per-file module state, same as tests/vocabulary.test.ts).
  defineUnits({ Nm: '1 N*m', Newtonmeter: '1 N*m' });
  const vocab: StaticVocabulary = { constants: [], units: ['N', 'nm', 'Nm', 'Newtonmeter'], functions: [] };
  const row = { kind: 'unit', label: 'Newtonmeter', node: { type: 'unit', value: null, unit: 'Nm' }, caret: { at: 'token-end' } } as const;



  it('stock units: MILLIMETER / Millimeter trigger the single millimeter row (inserts mm); MM offers nothing — mm is a symbol', () => {
    for (const p of ['MILLIMETER', 'Millimeter']) {
      const cs = candidatesFor(p, defaultStaticVocabulary);
      expect(cs.length, p).toBe(1);
      expect(cs[0]).toMatchObject({ kind: 'unit', label: 'millimeter', node: { type: 'unit', value: null, unit: 'mm' } });
    }
    // MM is not mm: the symbol match stays case-sensitive (MM may match the
    // all-caps symbol MMBTU, but never the millimeter row)
    expect(candidatesFor('MM', defaultStaticVocabulary).map((c) => c.label)).not.toContain('millimeter');
  });

});

describe('suggestion-box cleanup (2026-12-14): one row per insert target, full names as labels', () => {
  const NAMES = { names: ['mmyVariable', 'Length', 'x_max'] };

  it('millime → exactly one row: label "millimeter", inserts unit mm; plurals still match a prefix but get no row of their own', () => {
    const cs = candidatesFor('millime', defaultStaticVocabulary, NAMES);
    expect(cs.length).toBe(1);
    expect(cs[0]).toMatchObject({
      kind: 'unit',
      label: 'millimeter',
      node: { type: 'unit', value: null, unit: 'mm' },
      caret: { at: 'token-end' },
    });
    // the plural name still matches — it shares the group's single row
    const plural = candidatesFor('millimeters', defaultStaticVocabulary, NAMES);
    expect(plural.length).toBe(1);
    expect(plural[0].label).toBe('millimeter');
    // a prefix spanning two groups (millimeter + millimole) yields exactly two rows
    expect(candidatesFor('millim', defaultStaticVocabulary, NAMES).map((c) => c.label)).toEqual(['millimeter', 'millimole']);
  });

  it('frac → one row; pow → the sup command only (the pow fn is shadowed); squar → sqrt command + square fn, both insert', () => {
    expect(candidatesFor('frac', defaultStaticVocabulary).map((c) => c.label)).toEqual(['frac']);
    expect(candidatesFor('pow', defaultStaticVocabulary).map((c) => c.label)).toEqual(['sup']);
    const squar = candidatesFor('squar', defaultStaticVocabulary);
    expect(squar.map((c) => c.label).sort()).toEqual(['sqrt', 'square']);
    expect(squar.find((c) => c.label === 'sqrt')!.node).toEqual({ type: 'root', radicand: null });
    expect(squar.find((c) => c.label === 'square')!.node).toEqual({ type: 'fn', name: 'square', args: [null] });
  });

  it('confirming a function row lands the caret on the fn args row (path = base, index 0) — one op, one undo unit', () => {
    const state = initSession({ v: 2, root: sym('sign') });
    const s0 = { ...state, caret: { kind: 'token', path: [], index: 4 } as never };
    const next = insertSuggestion(s0, { type: 'fn', name: 'sign', args: [null] } as never, { at: 'arg' });
    expect(next.root!.toJSON()).toEqual({ type: 'fn', name: 'sign', args: [null] });
    expect(next.caret).toEqual({ kind: 'row', path: [], index: 0 });
    expect(next.log.length).toBe(1);
  });

  it('full sweep: no prefix (len ≥ 2) of any served name or command alias yields two rows with the same insert target', () => {
    const names = [
      ...defaultStaticVocabulary.units,
      ...defaultStaticVocabulary.functions,
      ...defaultStaticVocabulary.constants,
      ...NAMES.names,
      ...COMMAND_SUGGESTIONS.flatMap((c) => [c.label, ...c.aliases]),
    ];
    const prefixes = new Set<string>();
    for (const name of names) {
      for (let i = MIN_PREFIX; i <= name.length; i++) prefixes.add(name.slice(0, i));
    }
    for (const prefix of prefixes) {
      // the case rule (2026-12-14) must not create duplicate targets either:
      // sweep every prefix as typed AND uppercased
      for (const p of [prefix, prefix.toUpperCase()]) {
        const keys = candidatesFor(p, defaultStaticVocabulary, NAMES).map((c) => JSON.stringify(c.node));
        expect(new Set(keys).size, `prefix "${p}"`).toBe(keys.length);
      }
    }
  }, 30000);

  it('controller: a single distinct target never opens the box — millime → band only, Tab inserts unit mm directly', () => {
    const { controller, container, band, box } = make({ v: 2, root: null });
    for (const ch of 'millime') press(container, ch);
    expect(controller.suggestionOpen()).toBe(true);
    expect(visible(band)).toBe(true);
    expect(band.textContent).toContain('millimeter');
    expect(visible(box)).toBe(false);
    press(container, 'Tab');
    expect(visible(box)).toBe(false); // no box — single target confirms directly
    expect(controller.getEnvelope().root).toEqual(expr(unit(null, 'mm')));
    expect(controller.getState().caret).toEqual({ kind: 'token', path: [0], index: 2 });
    expect(controller.suggestionOpen()).toBe(false);
  });
});
