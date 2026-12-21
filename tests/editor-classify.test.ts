// @vitest-environment jsdom
// Styling seam: the per-node classifier stamps classes on glyph elements
// (attributes only — the tags+text parity pin is untouched), and the controller
// wires the contextual names / washed variable / hover callback end to end.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON } from '../src/ast/index.js';
import { buildClassifier, buildJsonClassifier, CLASSIFY_CSS, CONSTANT_CLASS, UNDEFINED_CLASS, UNIT_CLASS, VARIABLE_CLASS, WASHED_CLASS, variableNameOfJson } from '../src/editor/classify.js';
import { EditorController, ensureCaretStyles } from '../src/editor/controller.js';
import { buildMathML, pathKey } from '../src/editor/mathml-dom.js';
import { shape, stubRects } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

// expr row (v2): the + glyphs are cells, so operand i sits at cell 2i —
// [0] sym x (variable), [2] unit 5 mm, [4] sym pi (constant),
// [6] sym y (undefined on a settled render), [8] sub x_max (projected name =
// variable), [10] pow of a valueless unit (mm²), [12] pow of a variable (x²)
const glyph = (g: string) => ({ type: 'glyph', glyph: g }) as const;
const expr = (...cells: unknown[]) => ({ type: 'expr', cells }) as const;
const ENV = {
  v: 2,
  root: expr(
    { type: 'sym', name: 'x' },
    glyph('+'),
    { type: 'num', value: 5 },
    { type: 'unit', unit: 'mm' },
    glyph('+'),
    { type: 'sym', name: 'pi' },
    glyph('+'),
    { type: 'sym', name: 'y' },
    glyph('+'),
    { type: 'sub', base: 'x', sub: 'max' },
    glyph('+'),
    { type: 'pow', base: { type: 'unit', unit: 'mm' }, exp: { type: 'num', value: 2 } },
    glyph('+'),
    { type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } },
  ),
} as const;

const NAMES = { names: ['x', 'x_max'] };

describe('buildClassifier + buildMathML: glyph classes (attributes only)', () => {
  const build = (washed: string | null = null) =>
    buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed }) });



  it('owner ruling 2026-12-18 (AST lock): a sym that merely SPELLS a unit name is never a unit — not bare, not as a pow base', () => {
    // Bare: settled → UNDEFINED (danger red) even though `mm` is in the
    // vocabulary units; a unit paints here only as a `unit` NODE.
    const bare = buildMathML(fromJSON({ v: 2, root: { type: 'sym', name: 'mm' } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(bare.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
    // Defined → a variable, as any other defined name.
    const defined = buildMathML(fromJSON({ v: 2, root: { type: 'sym', name: 'mm' } }), document, {
      classify: buildClassifier({ contextual: { names: ['mm'] } }),
    });
    expect(defined.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    // The unit NODE with the same label IS a unit.
    const node = buildMathML(fromJSON({ v: 2, root: { type: 'unit', unit: 'mm' } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(node.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNIT_CLASS);
    // As a pow base: a power of an undefined variable (one red glyph group).
    const powered = buildMathML(fromJSON({ v: 2, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(powered.elementByPath.get(pathKey([]))!.tagName.toLowerCase()).toBe('msup');
    expect(powered.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
  });

  it('paintNames:false (a live editor): name paint is off — no variable/undefined/wash on syms or subs; a unit NODE still paints', () => {
    const r = buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed: 'x', paintNames: false }) });
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBeNull(); // x: no variable paint mid-typing
    expect(r.elementByPath.get(pathKey([7]))!.getAttribute('class')).toBeNull(); // y: no undefined paint mid-typing
    expect(r.elementByPath.get(pathKey([9]))!.getAttribute('class')).toBeNull(); // x_max sub: none
    expect(r.elementByPath.get(pathKey([3]))!.getAttribute('class')).toBe(UNIT_CLASS); // unit label still paints
    expect(r.elementByPath.get(pathKey([11]))!.getAttribute('class')).toBe(UNIT_CLASS); // pow(unit) still paints
    // A sym spelling a unit name paints nothing mid-typing (it is a name, and
    // names wait for the settle) — it is never a unit.
    const powSym = buildMathML(fromJSON({ v: 2, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } }), document, {
      classify: buildClassifier({ paintNames: false }),
    });
    expect(powSym.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
    // constants still paint; functions stay plain
    expect(r.elementByPath.get(pathKey([5]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
    const fn = buildMathML(fromJSON({ v: 2, root: { type: 'sym', name: 'sin' } }), document, { classify: buildClassifier({}) });
    expect(fn.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
  });

  it('owner ruling 2026-12-12 (msup): a pow carries its base class on the WHOLE <msup> — pow(unit) → unit class, pow(variable) → variable/wash; the exponent glyph carries none', () => {
    const r = build();
    expect(r.elementByPath.get(pathKey([11]))!.tagName.toLowerCase()).toBe('msup');
    expect(r.elementByPath.get(pathKey([11]))!.getAttribute('class')).toBe(UNIT_CLASS);
    expect(r.elementByPath.get(pathKey([11, 'exp']))!.getAttribute('class')).toBeNull();
    expect(r.elementByPath.get(pathKey([13]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    const rw = build('x');
    expect(rw.elementByPath.get(pathKey([13]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`);
    // a pow of a non-classifying base (num) gets no class
    const plain = buildMathML(fromJSON({ v: 2, root: { type: 'pow', base: { type: 'num', value: 2 }, exp: { type: 'num', value: 3 } } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(plain.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
  });

  it('owner ruling 2026-12-18 (msup): only a unit EXPONENT (², ³) paints the whole msup — mm⁴ and mm^x backfill the label alone', () => {
    const pow = (base: unknown, exp: unknown) => ({ v: 2, root: { type: 'pow', base, exp } }) as const;
    const mm = { type: 'unit', unit: 'mm' } as const;
    const cls = (env: { v: number; root: unknown }, p: (number | string)[]) => {
      const r = buildMathML(fromJSON(env as never), document, { classify: buildClassifier({ contextual: NAMES }) });
      return r.elementByPath.get(pathKey(p))!.getAttribute('class');
    };
    // ² and ³ ARE the unit: one glyph group, exponent included.
    expect(cls(pow(mm, { type: 'num', value: 2 }), [])).toBe(UNIT_CLASS);
    expect(cls(pow(mm, { type: 'num', value: 3 }), [])).toBe(UNIT_CLASS);
    // Any other exponent is an ordinary power: the label paints, the msup does not.
    for (const exp of [{ type: 'num', value: 4 }, { type: 'sym', name: 'x' }]) {
      expect(cls(pow(mm, exp), [])).toBeNull();
      // A unit in a slot is stored as the canonical one-cell row (N11), so the
      // element that paints the class is the label INSIDE the row's mrow.
      expect(cls(pow(mm, exp), ['base', 0])).toBe(UNIT_CLASS);
      expect(cls(pow(mm, exp), ['exp'])).not.toBe(UNIT_CLASS);
    }
  });

  it('a DEFINED unit-named sym is a VARIABLE (pow base included); an undefined one paints UNDEFINED — never a unit', () => {
    const powered = { v: 2, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } } as const;
    const withName = buildMathML(fromJSON(powered as never), document, { classify: buildClassifier({ contextual: { names: ['mm'] } }) });
    expect(withName.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    const undefinedName = buildMathML(fromJSON(powered as never), document, { classify: buildClassifier({ contextual: NAMES }) });
    expect(undefinedName.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
  });

  it('the unit class carries weight 600 (colour alone does not separate a unit from a variable)', () => {
    expect(CLASSIFY_CSS).toMatch(new RegExp(`\\.${UNIT_CLASS} \\{[^}]*font-weight: 600`));
  });

  it('no classifier → no styling classes (the row\'s structural gap carrier is the only class)', () => {
    const r = buildMathML(fromJSON(ENV), document);
    // `5 mm` is a legal adjacency, so the row paints its gap carrier — that
    // class is structural, not a styling classifier.
    expect([...r.math.querySelectorAll('[class]')].map((e) => e.getAttribute('class'))).toEqual(['integral-gap']);
  });


  it('variableNameOfJson: sym name / sub projected name / pow base name / null for the rest', () => {
    expect(variableNameOfJson({ type: 'sym', name: 'x' })).toBe('x');
    expect(variableNameOfJson({ type: 'sub', base: 'x', sub: 'max' })).toBe('x_max');
    expect(variableNameOfJson({ type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } })).toBe('x');
    expect(variableNameOfJson({ type: 'pow', base: { type: 'unit', unit: 'mm' }, exp: { type: 'num', value: 2 } })).toBeNull();
    expect(variableNameOfJson({ type: 'num', value: 5 })).toBeNull();
    expect(variableNameOfJson({ type: 'unit', unit: 'mm' })).toBeNull();
    expect(variableNameOfJson(null)).toBeNull();
  });
});

describe('EditorController: styling-seam options, setters, hover', () => {
  function make(extra: Partial<ConstructorParameters<typeof EditorController>[1]> = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const controller = new EditorController(container, { envelope: ENV, ...extra });
    return { controller, container };
  }




  it('fixing round 3: an UNDEFINED name hovers too (the cross-highlight wash covers it); a function-named sym never fires', () => {
    const events: (string | null)[] = [];
    const env = { v: 2, root: expr({ type: 'sym', name: 'y' }, glyph('+'), { type: 'sym', name: 'sin' }) } as const;
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const controller = new EditorController(container, { envelope: env, contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    r.elementByPath.get(pathKey([0]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // y: undefined → fires
    expect(events).toEqual(['y']);
    r.elementByPath.get(pathKey([2]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // sin: function → never fires
    expect(events).toEqual(['y', null]);
    controller.destroy();
  });



  it('setWashedVariable washes the glyph (extra class) and clears; same value is a no-op (no rebuild)', () => {
    const { controller } = make({ contextual: NAMES });
    const before = controller.getRendered()!.math;
    controller.setWashedVariable('x');
    expect(controller.getRendered()!.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`);
    controller.setWashedVariable('x'); // unchanged → no rebuild
    expect(controller.getRendered()!.math).not.toBe(before); // (the first set rebuilt)
    const afterWash = controller.getRendered()!.math;
    controller.setWashedVariable('x');
    expect(controller.getRendered()!.math).toBe(afterWash);
    controller.setWashedVariable(null);
    expect(controller.getRendered()!.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
  });


});

describe('fixing round 4 (2026-12-12): activePath suppression + paint-on-node-leave + hover teardown', () => {


  it('buildJsonClassifier mirrors buildClassifier on JSON nodes (incl. activePath suppression and the pow delegation)', () => {
    const c = buildJsonClassifier({ contextual: NAMES });
    expect(c({ type: 'sym', name: 'x' }, [0])).toBe(VARIABLE_CLASS);
    expect(c({ type: 'sym', name: 'y' }, [6])).toBe(UNDEFINED_CLASS);
    expect(c({ type: 'sub', base: 'x', sub: 'max' }, [8])).toBe(VARIABLE_CLASS);
    expect(c({ type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } }, [12])).toBe(VARIABLE_CLASS);
    expect(c({ type: 'num', value: 1 }, [0])).toBeNull();
    const suppressed = buildJsonClassifier({ contextual: NAMES, activePath: pathKey([0]) });
    expect(suppressed({ type: 'sym', name: 'x' }, [0])).toBeNull(); // caret inside → plain
    expect(suppressed({ type: 'sym', name: 'y' }, [6])).toBe(UNDEFINED_CLASS); // elsewhere → painted
    const inExp = buildJsonClassifier({ contextual: NAMES, activePath: pathKey([12, 'exp']) });
    expect(inExp({ type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } }, [12])).toBeNull();
  });


});

describe('fixing round 5 (2026-12-12): defining LHS names + suggestion-insert force-paint', () => {

  it('controller: the root assign LHS is a defining variable — it paints VARIABLE on caret-leave even when the host contextual does NOT list it (never UNDEFINED)', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const env = {
      v: 2,
      root: {
        type: 'assign',
        lhs: { type: 'sym', name: 'qq' },
        rhs: expr({ type: 'sym', name: 'zz' }, glyph('+'), { type: 'num', value: 5 }),
      },
    } as const;
    const controller = new EditorController(container, { envelope: env, contextual: { names: ['x'] }, paintNames: true, suppressActiveName: true });
    const clsAt = (p: (number | string)[]) => controller.getRendered()!.elementByPath.get(pathKey(p))!.getAttribute('class');
    controller.placeCaret({ kind: 'token', path: ['rhs', 0], index: 1 }); // caret inside zz on the RHS
    expect(clsAt(['lhs'])).toBe(VARIABLE_CLASS); // defining LHS: green, not danger red
    expect(clsAt(['rhs', 0])).toBeNull(); // the caret's own node: plain
    controller.placeCaret({ kind: 'token', path: ['rhs', 2], index: 1 }); // caret leaves zz (into the num)
    expect(clsAt(['rhs', 0])).toBe(UNDEFINED_CLASS); // zz is defined nowhere → red
    expect(clsAt(['lhs'])).toBe(VARIABLE_CLASS); // the LHS stays green
    controller.destroy();
  });
});
