// @vitest-environment jsdom
// Styling seam: the per-node classifier stamps classes on glyph elements
// (attributes only — the tags+text parity pin is untouched), and the controller
// wires the contextual names / washed variable / hover callback end to end.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fromJSON } from '../src/ast/index.js';
import { buildClassifier, CONSTANT_CLASS, UNDEFINED_CLASS, UNIT_CLASS, VARIABLE_CLASS, WASHED_CLASS, variableNameOfJson } from '../src/editor/classify.js';
import { EditorController, ensureCaretStyles } from '../src/editor/controller.js';
import { buildMathML, pathKey } from '../src/editor/mathml-dom.js';
import { shape, stubRects } from './editor-support.js';

afterEach(() => vi.restoreAllMocks());

// add-row: [0] sym x (variable), [1] unit 5 mm, [2] sym pi (constant),
// [3] sym y (undefined on a settled render), [4] sub x_max (projected name =
// variable), [5] pow of a valueless unit (mm²), [6] pow of a variable (x²)
const ENV = {
  v: 1,
  root: {
    type: 'op',
    op: 'add',
    args: [
      { type: 'sym', name: 'x' },
      { type: 'unit', value: { type: 'num', value: 5 }, unit: 'mm' },
      { type: 'sym', name: 'pi' },
      { type: 'sym', name: 'y' },
      { type: 'sub', base: 'x', sub: 'max' },
      { type: 'pow', base: { type: 'unit', value: null, unit: 'mm' }, exp: { type: 'num', value: 2 } },
      { type: 'pow', base: { type: 'sym', name: 'x' }, exp: { type: 'num', value: 2 } },
    ],
  },
} as const;

const NAMES = { names: ['x', 'x_max'] };

describe('buildClassifier + buildMathML: glyph classes (attributes only)', () => {
  const build = (washed: string | null = null) =>
    buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed }) });

  it('sym in contextual names → variable; static constant → constant; unit label → unit; a neither-defined-nor-unit sym → UNDEFINED (settled render); sub with projected name → the msub element itself (not per label)', () => {
    const r = build();
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    expect(r.elementByPath.get(pathKey([1]))!.getAttribute('class')).toBe(UNIT_CLASS); // the unit's own element is its label mi
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
    // fixing round 3: on a settled render a plain sym is an undefined variable (danger red)
    expect(r.elementByPath.get(pathKey([3]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
    // owner ruling 2026-12-12: the sub's class/wash is on the whole msub —
    // one continuous wash behind base+script, labels carry no class.
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    const labels = r.subLabels.get(pathKey([4]))!;
    expect(labels.base.getAttribute('class')).toBeNull();
    expect(labels.script.getAttribute('class')).toBeNull();
  });

  it('the washed variable carries the extra wash class (sym and sub alike — the sub on its msub); an UNDEFINED name washes too (danger tint)', () => {
    const r = build('x_max');
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`);
    const labels = r.subLabels.get(pathKey([4]))!;
    expect(labels.base.getAttribute('class')).toBeNull();
    expect(labels.script.getAttribute('class')).toBeNull();
    // fixing round 3: the wash covers undefined names as well (cross-highlight)
    const ru = build('y');
    expect(r.elementByPath.get(pathKey([3]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
    expect(ru.elementByPath.get(pathKey([3]))!.getAttribute('class')).toBe(`${UNDEFINED_CLASS} ${WASHED_CLASS}`);
  });

  it('a pow whose base is a unit-named SYM (the HARD-RULE split base) carries the unit class on the whole msup', () => {
    const r = buildMathML(fromJSON({ v: 1, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(r.elementByPath.get(pathKey([]))!.tagName.toLowerCase()).toBe('msup');
    expect(r.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNIT_CLASS);
  });

  it('paintNames:false (a live editor): name paint is off — no variable/undefined/wash on syms or subs; unit-named syms and units still paint', () => {
    const r = buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed: 'x', paintNames: false }) });
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBeNull(); // x: no variable paint mid-typing
    expect(r.elementByPath.get(pathKey([3]))!.getAttribute('class')).toBeNull(); // y: no undefined paint mid-typing
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBeNull(); // x_max sub: none
    expect(r.elementByPath.get(pathKey([1]))!.getAttribute('class')).toBe(UNIT_CLASS); // unit node still paints
    expect(r.elementByPath.get(pathKey([5]))!.getAttribute('class')).toBe(UNIT_CLASS); // pow(unit) still paints
    const powSym = buildMathML(fromJSON({ v: 1, root: { type: 'pow', base: { type: 'sym', name: 'mm' }, exp: { type: 'num', value: 2 } } }), document, {
      classify: buildClassifier({ paintNames: false }),
    });
    expect(powSym.elementByPath.get(pathKey([]))!.getAttribute('class')).toBe(UNIT_CLASS); // pow of a unit-named sym paints even live
    // constants still paint; functions stay plain
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
    const fn = buildMathML(fromJSON({ v: 1, root: { type: 'sym', name: 'sin' } }), document, { classify: buildClassifier({}) });
    expect(fn.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
  });

  it('owner ruling 2026-12-12 (msup): a pow carries its base class on the WHOLE <msup> — pow(unit) → unit class, pow(variable) → variable/wash; the exponent glyph carries none', () => {
    const r = build();
    expect(r.elementByPath.get(pathKey([5]))!.tagName.toLowerCase()).toBe('msup');
    expect(r.elementByPath.get(pathKey([5]))!.getAttribute('class')).toBe(UNIT_CLASS);
    expect(r.elementByPath.get(pathKey([5, 'exp']))!.getAttribute('class')).toBeNull();
    expect(r.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    const rw = build('x');
    expect(rw.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`);
    // a pow of a non-classifying base (num) gets no class
    const plain = buildMathML(fromJSON({ v: 1, root: { type: 'pow', base: { type: 'num', value: 2 }, exp: { type: 'num', value: 3 } } }), document, {
      classify: buildClassifier({ contextual: NAMES }),
    });
    expect(plain.elementByPath.get(pathKey([]))!.getAttribute('class')).toBeNull();
  });

  it('no classifier → no class attributes anywhere (the pre-seam render)', () => {
    const r = buildMathML(fromJSON(ENV), document);
    expect([...r.math.querySelectorAll('[class]')].length).toBe(0);
  });

  it('parity pin: classes are attributes — shape() (tags+text) is identical with and without the classifier', () => {
    const withCls = buildMathML(fromJSON(ENV), document, { classify: buildClassifier({ contextual: NAMES, washed: 'x' }) });
    const without = buildMathML(fromJSON(ENV), document);
    expect(shape(withCls.math)).toBe(shape(without.math));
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

  it('the injected stylesheet carries the classifier CSS with var() fallbacks (incl. the undefined/danger rules)', () => {
    ensureCaretStyles(document);
    expect(document.head.textContent).toContain('.integral-variable');
    expect(document.head.textContent).toContain('var(--variable-text, #2d6247)');
    expect(document.head.textContent).toContain('.integral-undefined');
    expect(document.head.textContent).toContain('var(--danger-text, #c0261f)');
    expect(document.head.textContent).toContain('var(--danger-tint, #fdecea)');
  });

  it('initial render classifies glyphs from the contextual prop', () => {
    const { controller } = make({ contextual: NAMES });
    const r = controller.getRendered()!;
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    expect(r.elementByPath.get(pathKey([1]))!.getAttribute('class')).toBe(UNIT_CLASS);
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
  });

  it('onvariablehover fires on entering/leaving a variable glyph, change-only; units and constants never fire', () => {
    const events: (string | null)[] = [];
    const { controller, container } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    const xMi = r.elementByPath.get(pathKey([0]))!;
    const unitLabel = r.elementByPath.get(pathKey([1]))!;
    const piMi = r.elementByPath.get(pathKey([2]))!;

    xMi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']);
    xMi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // same glyph: no refire
    expect(events).toEqual(['x']);
    piMi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // constant: never fires
    unitLabel.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // unit: no cross highlight
    expect(events).toEqual(['x', null]);
    xMi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x', null, 'x']);
    container.dispatchEvent(new MouseEvent('mouseleave')); // leaving the editor clears
    expect(events).toEqual(['x', null, 'x', null]);
  });

  it('fixing round 3: an UNDEFINED name hovers too (the cross-highlight wash covers it); a function-named sym never fires', () => {
    const events: (string | null)[] = [];
    const env = { v: 1, root: { type: 'op', op: 'add', args: [{ type: 'sym', name: 'y' }, { type: 'sym', name: 'sin' }] } } as const;
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const controller = new EditorController(container, { envelope: env, contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    r.elementByPath.get(pathKey([0]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // y: undefined → fires
    expect(events).toEqual(['y']);
    r.elementByPath.get(pathKey([1]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); // sin: function → never fires
    expect(events).toEqual(['y', null]);
    controller.destroy();
  });

  it('a sub glyph hovers by its projected name', () => {
    const events: (string | null)[] = [];
    const { controller } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const labels = controller.getRendered()!.subLabels.get(pathKey([4]))!;
    labels.script.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x_max']);
  });

  it('a pow glyph hovers by its base name — the exponent cell included (the msup is one hover group)', () => {
    const events: (string | null)[] = [];
    const { controller } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    r.elementByPath.get(pathKey([6, 'exp']))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']);
    // a pow of a unit never fires (units do not cross-highlight)
    r.elementByPath.get(pathKey([5, 'exp']))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x', null]);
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

  it('setContextual reclassifies; a name that leaves the contextual set becomes UNDEFINED (still hoverable — the hover is not cleared)', () => {
    const events: (string | null)[] = [];
    const { controller } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const xMi = controller.getRendered()!.elementByPath.get(pathKey([0]))!;
    xMi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']);

    controller.setContextual({ names: [] });
    // fixing round 3: no longer defined → undefined class (danger), and the
    // hover STAYS (an undefined name is still a cross-highlight target)
    expect(controller.getRendered()!.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
    expect(events).toEqual(['x']);

    controller.setContextual(NAMES); // back: reclassified
    expect(controller.getRendered()!.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
  });

  it('fixing round 3: paintNames:false (live editor) — the controller renders no name classes, but hover detection still fires', () => {
    const events: (string | null)[] = [];
    const { controller } = make({ contextual: NAMES, paintNames: false, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBeNull(); // x: unpainted while live
    expect(r.elementByPath.get(pathKey([3]))!.getAttribute('class')).toBeNull(); // y: no undefined red while live
    expect(r.elementByPath.get(pathKey([1]))!.getAttribute('class')).toBe(UNIT_CLASS); // units still paint
    r.elementByPath.get(pathKey([0]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']); // hover flows out regardless (the wash shows post-commit)
  });
});
