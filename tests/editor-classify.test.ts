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

  it('sym in contextual names → variable; static constant → constant; unit label → unit; a neither-defined-nor-unit sym → UNDEFINED (settled render); sub with projected name → the msub element itself (not per label)', () => {
    const r = build();
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(UNIT_CLASS); // the unit's own element is its label mi
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
    // fixing round 3: on a settled render a plain sym is an undefined variable (danger red)
    expect(r.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
    // owner ruling 2026-12-12: the sub's class/wash is on the whole msub —
    // one continuous wash behind base+script, labels carry no class.
    expect(r.elementByPath.get(pathKey([8]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    const labels = r.subLabels.get(pathKey([8]))!;
    expect(labels.base.getAttribute('class')).toBeNull();
    expect(labels.script.getAttribute('class')).toBeNull();
  });

  it('the washed variable carries the extra wash class (sym and sub alike — the sub on its msub); an UNDEFINED name washes too (danger tint)', () => {
    const r = build('x_max');
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS);
    expect(r.elementByPath.get(pathKey([8]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`);
    const labels = r.subLabels.get(pathKey([8]))!;
    expect(labels.base.getAttribute('class')).toBeNull();
    expect(labels.script.getAttribute('class')).toBeNull();
    // fixing round 3: the wash covers undefined names as well (cross-highlight)
    const ru = build('y');
    expect(r.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(UNDEFINED_CLASS);
    expect(ru.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(`${UNDEFINED_CLASS} ${WASHED_CLASS}`);
  });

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
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(UNIT_CLASS);
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
  });

  it('onvariablehover fires on entering/leaving a variable glyph, change-only; units and constants never fire', () => {
    const events: (string | null)[] = [];
    const { controller, container } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    const xMi = r.elementByPath.get(pathKey([0]))!;
    const unitLabel = r.elementByPath.get(pathKey([2]))!;
    const piMi = r.elementByPath.get(pathKey([4]))!;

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

  it('a sub glyph hovers by its projected name', () => {
    const events: (string | null)[] = [];
    const { controller } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const labels = controller.getRendered()!.subLabels.get(pathKey([8]))!;
    labels.script.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x_max']);
  });

  it('a pow glyph hovers by its base name — the exponent cell included (the msup is one hover group)', () => {
    const events: (string | null)[] = [];
    const { controller } = make({ contextual: NAMES, onvariablehover: (n) => events.push(n) });
    const r = controller.getRendered()!;
    r.elementByPath.get(pathKey([12, 'exp']))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']);
    // a pow of a unit never fires (units do not cross-highlight)
    r.elementByPath.get(pathKey([10, 'exp']))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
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
    expect(r.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBeNull(); // y: no undefined red while live
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(UNIT_CLASS); // units still paint
    r.elementByPath.get(pathKey([0]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']); // hover flows out regardless (the wash shows post-commit)
  });
});

describe('fixing round 4 (2026-12-12): activePath suppression + paint-on-node-leave + hover teardown', () => {
  it('activePath suppresses exactly the name node containing the caret — every other name still paints; units/constants unaffected', () => {
    const active = pathKey([0]); // caret inside the sym x
    const r = buildMathML(fromJSON(ENV), document, {
      classify: buildClassifier({ contextual: NAMES, washed: 'x_max', activePath: active }),
    });
    expect(r.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBeNull(); // the caret's own name: plain
    expect(r.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(UNDEFINED_CLASS); // y: painted
    expect(r.elementByPath.get(pathKey([8]))!.getAttribute('class')).toBe(`${VARIABLE_CLASS} ${WASHED_CLASS}`); // sub painted (wash unaffected by suppression elsewhere)
    expect(r.elementByPath.get(pathKey([12]))!.getAttribute('class')).toBe(VARIABLE_CLASS); // pow(x,2) painted
    expect(r.elementByPath.get(pathKey([2]))!.getAttribute('class')).toBe(UNIT_CLASS);
    expect(r.elementByPath.get(pathKey([4]))!.getAttribute('class')).toBe(CONSTANT_CLASS);
  });

  it('a caret in a pow exponent suppresses the pow base name too (the msup is one glyph group); a sub caret suppresses the msub', () => {
    const inExp = buildMathML(fromJSON(ENV), document, {
      classify: buildClassifier({ contextual: NAMES, activePath: pathKey([12, 'exp']) }),
    });
    expect(inExp.elementByPath.get(pathKey([12]))!.getAttribute('class')).toBeNull(); // pow(x,2) suppressed — caret in the exponent
    expect(inExp.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS); // sibling sym still paints
    const inSub = buildMathML(fromJSON(ENV), document, {
      classify: buildClassifier({ contextual: NAMES, activePath: pathKey([8]) }),
    });
    expect(inSub.elementByPath.get(pathKey([8]))!.getAttribute('class')).toBeNull(); // msub suppressed
  });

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

  it('controller suppressActiveName: names paint live EXCEPT the caret node; a pure caret placement repaints surgically (no MathML rebuild)', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const controller = new EditorController(container, { envelope: ENV, contextual: NAMES, paintNames: true, suppressActiveName: true });
    const clsAt = (p: (number | string)[]) => controller.getRendered()!.elementByPath.get(pathKey(p))!.getAttribute('class');

    // every name paints except the one the initial caret sits in
    const initial = controller.getState().caret;
    expect(initial.kind).not.toBe('empty');
    if (initial.kind !== 'empty') {
      expect(clsAt(initial.path)).toBeNull(); // the caret's own node: plain
    }
    expect(clsAt([0]) === null ? clsAt([6]) : clsAt([0])).not.toBeNull(); // the other names painted

    // move the caret into the x sym: x unpaints, everything else stays painted — without a rebuild
    const mathBefore = controller.getRendered()!.math;
    controller.placeCaret({ kind: 'token', path: [0], index: 1 });
    expect(controller.getRendered()!.math).toBe(mathBefore); // surgical: same <math> element
    expect(clsAt([0])).toBeNull(); // x now contains the caret → plain
    expect(clsAt([6])).toBe(UNDEFINED_CLASS); // y still painted
    expect(clsAt([8])).toBe(VARIABLE_CLASS);

    // move the caret out to y: x paints again, y unpaints — again surgically
    controller.placeCaret({ kind: 'token', path: [6], index: 1 });
    expect(controller.getRendered()!.math).toBe(mathBefore);
    expect(clsAt([0])).toBe(VARIABLE_CLASS); // caret left x → painted
    expect(clsAt([6])).toBeNull(); // caret in y → plain
    controller.destroy();
  });

  it('commit() and destroy() clear a pending variable hover (no stuck wash at rest)', () => {
    const events: (string | null)[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    stubRects({ container: { left: 0, top: 0, width: 300, height: 40 } });
    const controller = new EditorController(container, { envelope: ENV, contextual: NAMES, onvariablehover: (n) => events.push(n) });
    controller.getRendered()!.elementByPath.get(pathKey([0]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x']);
    controller.commit(); // the session ends while the pointer still rests on the glyph
    expect(events).toEqual(['x', null]); // the hover is cleared — nothing sticks at rest
    controller.getRendered()!.elementByPath.get(pathKey([0]))!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(events).toEqual(['x', null, 'x']);
    controller.destroy();
    expect(events).toEqual(['x', null, 'x', null]); // teardown clears too
  });
});

describe('fixing round 5 (2026-12-12): defining LHS names + suggestion-insert force-paint', () => {
  it('paintDespiteActive overrides the activePath suppression for exactly the listed path keys', () => {
    const forced = buildMathML(fromJSON(ENV), document, {
      classify: buildClassifier({ contextual: NAMES, activePath: pathKey([0]), paintDespiteActive: new Set([pathKey([0])]) }),
    });
    expect(forced.elementByPath.get(pathKey([0]))!.getAttribute('class')).toBe(VARIABLE_CLASS); // caret inside, still painted
    expect(forced.elementByPath.get(pathKey([6]))!.getAttribute('class')).toBe(UNDEFINED_CLASS); // others unaffected
    const jsonForced = buildJsonClassifier({ contextual: NAMES, activePath: pathKey([0]), paintDespiteActive: new Set([pathKey([0])]) });
    expect(jsonForced({ type: 'sym', name: 'x' }, [0])).toBe(VARIABLE_CLASS);
    // a DIFFERENT active node is still suppressed when not in the set
    const other = buildJsonClassifier({ contextual: NAMES, activePath: pathKey([6]), paintDespiteActive: new Set([pathKey([0])]) });
    expect(other({ type: 'sym', name: 'y' }, [6])).toBeNull();
    expect(other({ type: 'sym', name: 'x' }, [0])).toBe(VARIABLE_CLASS);
  });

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
