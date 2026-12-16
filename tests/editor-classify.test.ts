// @vitest-environment jsdom
// Styling seam: the per-node classifier stamps classes on glyph elements
// (attributes only — the tags+text parity pin is untouched), and the controller
// wires the contextual names / washed variable / hover callback end to end.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON } from '../src/ast/index.js';
import { buildClassifier, buildJsonClassifier, CONSTANT_CLASS, UNDEFINED_CLASS, UNIT_CLASS, VARIABLE_CLASS, WASHED_CLASS, variableNameOfJson } from '../src/editor/classify.js';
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
    { type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' },
    glyph('+'),
    { type: 'sym', name: 'pi' },
    glyph('+'),
    { type: 'sym', name: 'y' },
    glyph('+'),
    { type: 'sub', base: 'x', sub: 'max' },
    glyph('+'),
    { type: 'pow', base: { type: 'unit', value: null, unit: 'mm' }, exp: { type: 'num', value: 2 } },
    glyph('+'),
    { type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } },
  ),
} as const;

const NAMES = { names: ['x', 'x_max'] };

describe('buildClassifier + buildMathML: glyph classes (attributes only)', () => {
  const build = (washed: string | null = null) =>
    buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed }) });



  it('a pow whose base is a unit-named SYM (the HARD-RULE split base) carries the unit class on the whole msup', () => {
    const r = buildMathML(fromJSON({ v: 2, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(r.elementByPath.get(pathKey([]))!.tagName.toLowerCase()).toBe('msup');
    expect(r.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNIT_CLASS);
  });

  it('paintNames:false (a live editor): name paint is off — no variable/undefined/wash on syms or subs; unit-named syms and units still paint', () => {
    const r = buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed: 'x', paintNames: false }) });
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBeNull(); // x: no variable paint mid-typing
    expect(r.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBeNull(); // y: no undefined paint mid-typing
    expect(r.elementByPath.get(pathKey([8]))!.getAttribute('class')).toBeNull(); // x_max sub: none
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(UNIT_CLASS); // unit node still paints
    expect(r.elementByPath.get(pathKey([10]))!.getAttribute('class')).toBe(UNIT_CLASS); // pow(unit) still paints
    const powSym = buildMathML(fromJSON({ v: 2, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } }), document, {
      classify: buildClassifier({ paintNames: false }),
    });
    expect(powSym.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNIT_CLASS); // pow of a unit-named sym paints even live
    // constants still paint; functions stay plain
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
    const fn = buildMathML(fromJSON({ v: 2, root: { type: 'sym', name: 'sin' } }), document, { classify: buildClassifier({}) });
    expect(fn.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
  });

  it('owner ruling 2026-12-12 (msup): a pow carries its base class on the WHOLE <msup> — pow(unit) → unit class, pow(variable) → variable/wash; the exponent glyph carries none', () => {
    const r = build();
    expect(r.elementByPath.get(pathKey([10]))!.tagName.toLowerCase()).toBe('msup');
    expect(r.elementByPath.get(pathKey([10]))!.getAttribute('class')).toBe(UNIT_CLASS);
    expect(r.elementByPath.get(pathKey([10, 'exp']))!.getAttribute('class')).toBeNull();
    expect(r.elementByPath.get(pathKey([12]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    const rw = build('x');
    expect(rw.elementByPath.get(pathKey([12]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`);
    // a pow of a non-classifying base (num) gets no class
    const plain = buildMathML(fromJSON({ v: 2, root: { type: 'pow', base: { type: 'num', value: 2 }, exp: { type: 'num', value: 3 } } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(plain.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
  });

  it('no classifier → no class attributes anywhere (the pre-seam render)', () => {
    const r = buildMathML(fromJSON(ENV), document);
    expect([...r.math.querySelectorAll('[class]')].length).toBe(0);
  });


  it('variableNameOfJson: sym name / sub projected name / pow base name / null for the rest', () => {
    expect(variableNameOfJson({ type: 'sym', name: 'x' })).toBe('x');
    expect(variableNameOfJson({ type: 'sub', base: 'x', sub: 'max' })).toBe('x_max');
    expect(variableNameOfJson({ type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } })).toBe('x');
    expect(variableNameOfJson({ type: 'pow', base: { type: 'unit', value: null, unit: 'mm' }, exp: { type: 'num', value: 2 } })).toBeNull();
    expect(variableNameOfJson({ type: 'num', value: 5 })).toBeNull();
    expect(variableNameOfJson({ type: 'unit', value: null, unit: 'mm' })).toBeNull();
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
