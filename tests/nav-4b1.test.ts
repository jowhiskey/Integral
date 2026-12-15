// Rework session 4b-1 — caret-geometry completion, the engine-side
// acceptance, v2 port (2026-12-15 expr-node rework): the flank stations
// (OA-flank-stations), the fence flanks (OA-fence-flank), the
// twin-elimination corollary pins, the OA-index-horizontal reach, and the
// M-04 D5 pin. Every pin names its rule.
//
// v2 geometry notes: op rows are expr rows — the operator glyphs are CELLS of
// the row, so the "glyph zone" station between two operands is a node caret
// ON the glyph cell (there is no separate flank state mid-row; flank node
// carets with `side` still resolve on flankable structure cells —
// fn/frac/pow/root/sub — and in slots). Groups are gone: parens are glyph
// cells of the enclosing expr, and a fn's own parens (close:false = the
// movable close) are the only container fences left.

import { describe, expect, it } from 'vitest';

import { isEvaluable, type ExprGlyph, type NodeJson } from '../src/ast/index.js';
import {
  applyOp,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  initSession,
  insertRoot,
  insertSubscript,
  resolveMove,
  settleUnits,
  typeToken,
  type Caret,
  type EditingState,
  type Envelope,
  type NavDir,
} from '../src/engine/index.js';

const j = (x: unknown): string => JSON.stringify(x);
const num = (value: number): NodeJson => ({ type: 'num', value });
const sym = (name: string): NodeJson => ({ type: 'sym', name });
const glyph = (g: ExprGlyph): NodeJson => ({ type: 'glyph', glyph: g });
const expr = (...cells: NodeJson[]): NodeJson => ({ type: 'expr', cells });
const fn = (name: string, args: (NodeJson | null)[]): NodeJson => ({ type: 'fn', name, args });
const tok = (path: (number | string)[], index: number, label?: 'base' | 'sub'): Caret => ({
  kind: 'token', path: path as never, index, ...(label !== undefined ? { label } : {}),
});
const seam = (path: (number | string)[], index: number): Caret => ({ kind: 'row', path: path as never, index });
const slot = (path: (number | string)[], s: string): Caret => ({ kind: 'slot', path: path as never, slot: s as never });
const node = (path: (number | string)[], side?: 'left' | 'right'): Caret =>
  ({ kind: 'node', path: path as never, ...(side !== undefined ? { side } : {}) });

const seed = (root: unknown, caret?: Caret): EditingState => {
  const s = initSession({ v: 2, root: root as never });
  return caret === undefined ? s : { ...s, caret };
};
const envOf = (state: EditingState): Envelope => ({ v: 2, root: JSON.parse(j(state.root)) as never });
const envRoot = (root: unknown): Envelope => ({ v: 2, root: root as never });
const moved = (state: EditingState, dir: NavDir): Caret | null => resolveMove(envOf(state), state.caret, dir);
const envMoved = (root: unknown, caret: Caret, dir: NavDir): Caret | null => resolveMove(envRoot(root), caret, dir);

const MID_ROW = (structure: unknown): unknown =>
  expr(sym('x'), glyph('+'), structure as NodeJson, glyph('+'), sym('y'));

describe('4b-1 — OA-flank-stations: mid-row edge stations exist, are restable, insertable, D5-reachable', () => {
  it('every structure kind owns valid flank stations in mid-row positions (frac/pow/root/sub/fn)', () => {
    const structures = [
      { type: 'frac', num: num(1), den: num(2) },
      { type: 'pow', base: sym('a'), exp: num(2) },
      { type: 'root', radicand: sym('a'), index: num(3) },
      { type: 'sub', base: 'b', sub: 'm' },
      fn('sin', [sym('a'), sym('b')]),
    ];
    for (const structure of structures) {
      const env = envRoot(MID_ROW(structure)); // structure is cell 2
      expect(caretResolvesIn(env, node([2], 'left'))).toBe(true); // OA-flank-stations
      expect(caretResolvesIn(env, node([2], 'right'))).toBe(true);
      expect(initSession(env as never).root).toBeTruthy(); // fromJSON-legal throughout
    }
  });

  it('← / → rest at the glyph-cell stations around the structure — the full mid-row walk stops once per visible spot', () => {
    const root = MID_ROW({ type: 'frac', num: num(1), den: num(2) });
    expect(envMoved(root, tok([0], 1), 'right')).toEqual(node([1])); // the + glyph cell
    expect(envMoved(root, node([1]), 'right')).toEqual(tok([2, 'num'], 0)); // S-042: → into the numerator
    expect(envMoved(root, node([1]), 'left')).toEqual(tok([0], 1)); // back to the x end
    expect(envMoved(root, tok([2, 'den'], 1), 'right')).toEqual(node([3])); // the following + glyph cell
    expect(envMoved(root, node([3]), 'right')).toEqual(tok([4], 0));
    expect(envMoved(root, node([3]), 'left')).toEqual(tok([2, 'num'], 1)); // S-094 re-entry
    expect(envMoved(root, node([2], 'left'), 'down')).toBe(null); // N6: vertical keys never leave a flank cursor-first
  });

  it('typing at the edge stations splices cells DIRECTLY ADJACENT (the pinned trees)', () => {
    // at the LEFT flank (node [2] left): the token splices directly BEFORE the structure cell
    const leftFr = seed(MID_ROW({ type: 'frac', num: num(1), den: num(2) }), node([2], 'left'));
    const a = typeToken(leftFr, { t: 'leaf', node: sym('c') });
    expect(j(a.root)).toBe(j(expr(sym('x'), glyph('+'), sym('c'), { type: 'frac', num: num(1), den: num(2) }, glyph('+'), sym('y'))));
    expect(a.caret).toEqual(tok([2], 1));
    const d = typeToken(leftFr, { t: 'leaf', node: num(7) });
    expect(j(d.root)).toBe(j(expr(sym('x'), glyph('+'), num(7), { type: 'frac', num: num(1), den: num(2) }, glyph('+'), sym('y'))));
    expect(d.caret).toEqual(tok([2], 1));
    // an operator glyph splices a glyph cell directly before the structure
    const g = typeToken(leftFr, { t: 'operator', fn: 'multiply' });
    expect(j(g.root)).toBe(j(expr(sym('x'), glyph('+'), glyph('*'), { type: 'frac', num: num(1), den: num(2) }, glyph('+'), sym('y'))));
    expect(g.caret).toEqual(seam([], 3));
    // a structure key wraps the LEFT segment (the ÷ rule at a cell boundary)
    const s = typeToken(leftFr, { t: 'divide' });
    expect(j(s.root)).toBe(j(expr(
      { type: 'frac', num: expr(sym('x')), den: null },
      glyph('+'),
      { type: 'frac', num: num(1), den: num(2) },
      glyph('+'),
      sym('y'),
    )));
    expect(s.caret).toEqual(slot([0], 'den'));
    // the T9 root forward-grab: the content right of the caret goes under the radical
    const r = insertRoot(leftFr);
    expect(JSON.parse(j(r.root))).toEqual(expr(
      sym('x'),
      glyph('+'),
      { type: 'root', radicand: expr({ type: 'frac', num: num(1), den: num(2) }, glyph('+'), sym('y')) },
    ));
    expect(caretResolvesIn(envOf(r), r.caret)).toBe(true);
    // at the RIGHT flank: the token splices directly AFTER the structure cell
    const rightFr = seed(MID_ROW({ type: 'frac', num: num(1), den: num(2) }), node([2], 'right'));
    const b = typeToken(rightFr, { t: 'leaf', node: sym('c') });
    expect(j(b.root)).toBe(j(expr(sym('x'), glyph('+'), { type: 'frac', num: num(1), den: num(2) }, sym('c'), glyph('+'), sym('y'))));
    expect(b.caret).toEqual(tok([3], 1));
    const f = insertSubscript(rightFr);
    expect(j(f.root)).toBe(j(expr(sym('x'), glyph('+'), { type: 'frac', num: num(1), den: num(2) }, { type: 'sub', base: '', sub: '' }, glyph('+'), sym('y'))));
  });

  it('D5 highlight fires from the RIGHT-edge station for every fenceless kind (the returned decision kind)', () => {
    const forKind = (structure: unknown) => decideBackspace(envRoot(MID_ROW(structure)), node([2], 'right')).kind;
    expect(forKind({ type: 'frac', num: num(1), den: num(2) })).toBe('highlight');
    expect(forKind({ type: 'pow', base: sym('a'), exp: num(2) })).toBe('highlight');
    expect(forKind({ type: 'root', radicand: sym('a') })).toBe('highlight');
    expect(forKind({ type: 'sub', base: 'b', sub: 'm' })).toBe('highlight');
    // and the confirming BS deletes the structure WITH its content (the cell splices out of the expr)
    const root = MID_ROW({ type: 'frac', num: num(1), den: num(2) });
    const confirm = decideBackspace(envRoot(root), node([2], 'right'), { highlighted: [2] });
    expect(confirm.kind).toBe('delete-structure');
    let st = seed(root, node([2], 'right'));
    for (const op of confirm.ops) st = applyOp(st, op as never);
    expect(JSON.parse(j(st.root))).toEqual(expr(sym('x'), glyph('+'), glyph('+'), sym('y')));
    expect(caretResolvesIn(envOf(st), st.caret)).toBe(true);
  });

  it('BS at the LEFT-edge station takes the ordinary D2 glyph rules (OA-glyph-delete; the highlight never fires)', () => {
    const root = MID_ROW({ type: 'frac', num: num(1), den: num(2) });
    const d = decideBackspace(envRoot(root), node([2], 'left'));
    expect(d.kind).toBe('glyph'); // the + glyph cell dies, the cells bond — never a highlight from the before side
    const sub = decideBackspace(envRoot(MID_ROW({ type: 'sub', base: 'b', sub: 'm' })), node([2], 'left'));
    expect(sub.kind).toBe('glyph');
  });

  it('the subscript flanks keep their walk: base/script edges rest at the glyph cells (OA-flank-stations names sub)', () => {
    const root = MID_ROW({ type: 'sub', base: 'b', sub: 'm' });
    expect(envMoved(root, tok([0], 1), 'right')).toEqual(node([1]));
    expect(envMoved(root, node([1]), 'right')).toEqual(tok([2], 0, 'base'));
    expect(envMoved(root, tok([2], 1, 'sub'), 'right')).toEqual(node([3]));
    expect(envMoved(root, node([3]), 'left')).toEqual(tok([2], 1, 'sub'));
  });
});


describe('4b-1 — OA-fence-flank, v2: the expr paren glyph cells and the fn close fence', () => {
  const theParens = () => ({
    type: 'frac',
    num: num(1),
    den: expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')),
  });

  it('example 1: `1/(a+b|)` + Del → `1/(a+b|` — the closing paren glyph cell removed, caret at the content end', () => {
    const d = decideDelete(envRoot(theParens()), tok(['den', 3], 1));
    expect(d.kind).toBe('glyph'); // the `)` glyph cell dies
    let st = seed(theParens(), tok(['den', 3], 1));
    for (const op of d.ops) st = applyOp(st, op as never);
    expect(JSON.parse(j(st.root))).toEqual({
      type: 'frac',
      num: num(1),
      den: expr(glyph('('), sym('a'), glyph('+'), sym('b')),
    });
    expect(st.caret).toEqual(tok(['den', 3], 1)); // the caret stays at the content end
    // the unbalanced-but-legal state: storable, refused at the structural gate
    expect(() => initSession({ v: 2, root: JSON.parse(j(st.root)) })).not.toThrow();
    expect(isEvaluable(st.root as never)).toBe(false);
  });

  it('example 2: `1/(a+b)|` + BS → `1/(a+b` — the outside station (the `)` glyph cell) removes the close; the spots collapse', () => {
    const st = seed(theParens(), tok(['den', 3], 1));
    const flank = moved(st, 'right'); // → from the content end reaches the `)` glyph cell station
    expect(flank).toEqual(node(['den', 4]));
    const d = decideBackspace(envOf(st), flank!);
    expect(d.kind).toBe('glyph');
    let after = st;
    for (const op of d.ops) after = applyOp(after, op as never);
    expect(JSON.parse(j(after.root))).toEqual({
      type: 'frac',
      num: num(1),
      den: expr(glyph('('), sym('a'), glyph('+'), sym('b')),
    });
    expect(after.caret).toEqual(seam(['den'], 4)); // the freed seam where the `)` cell stood
    expect(isEvaluable(after.root as never)).toBe(false);
  });

  it('example 3: `1/|(a+b)` + Del → removes the OPENING paren glyph cell (content promotes into the row)', () => {
    const st = seed(theParens());
    const beforeOpen = { ...st, caret: seam(['den'], 0) as Caret }; // |(a+b) — the seam before the `(` cell
    expect(caretResolvesIn(envOf(beforeOpen), beforeOpen.caret)).toBe(true);
    const d = decideDelete(envOf(beforeOpen), beforeOpen.caret);
    expect(d.kind).toBe('glyph');
    let after = st;
    for (const op of d.ops) after = applyOp(after, op as never);
    expect(JSON.parse(j(after.root))).toEqual({
      type: 'frac',
      num: num(1),
      den: expr(sym('a'), glyph('+'), sym('b'), glyph(')')),
    });
    expect(isEvaluable(after.root as never)).toBe(false);
  });

  it('example 4: BS at the left-of-`(` glyph station mid-row = the ordinary left-consume rule (the + dies); at a lone span a no-op', () => {
    const root = expr(sym('x'), glyph('+'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), glyph('+'), sym('y'));
    const g = decideBackspace(envRoot(root), node([2])); // the `(` glyph cell station
    expect(g.kind).toBe('glyph'); // the + before it dies
    // at a lone span the `(` cell station deletes the open paren glyph itself
    const lone = decideBackspace(envRoot(expr(glyph('('), sym('a'), glyph(')'))), node([0]));
    expect(lone.kind).toBe('glyph');
  });

  it('the mid-row fence walk: `x + (a+b) + y` rests on every glyph cell, both parens included', () => {
    const root = expr(sym('x'), glyph('+'), glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')'), glyph('+'), sym('y'));
    expect(envMoved(root, tok([0], 1), 'right')).toEqual(node([1])); // the + before `(`
    expect(envMoved(root, node([1]), 'right')).toEqual(node([2])); // the `(` cell
    expect(envMoved(root, node([2]), 'right')).toEqual(tok([3], 0)); // → enters the content
    expect(envMoved(root, tok([5], 1), 'right')).toEqual(node([6])); // the `)` cell
    expect(envMoved(root, node([6]), 'right')).toEqual(node([7])); // the + after `)`
    expect(envMoved(root, node([7]), 'right')).toEqual(tok([8], 0));
    expect(envMoved(root, seam([], 7), 'left')).toEqual(node([6])); // ← from the seam rests on `)`
    expect(envMoved(root, node([6]), 'left')).toEqual(tok([5], 1)); // ← crosses back over `)`
  });

  it('the fn close fence keeps its movable-close rules: Del at the last arg end flips close:false; BS at the right border does the same', () => {
    const root = fn('sin', [sym('a'), sym('b')]);
    const d = decideDelete(envRoot(root), tok([1], 1));
    expect(d.kind).toBe('close-fence');
    let st = seed(root, tok([1], 1));
    for (const op of d.ops) st = applyOp(st, op as never);
    expect(JSON.parse(j(st.root))).toEqual({ type: 'fn', name: 'sin', args: [sym('a'), sym('b')], close: false });
    expect(st.caret).toEqual(tok([1], 1)); // the caret stays at the content end
    expect(() => initSession({ v: 2, root: JSON.parse(j(st.root)) })).not.toThrow();
    expect(isEvaluable(st.root as never)).toBe(false);
    const bs = decideBackspace(envRoot(root), node([], 'right'));
    expect(bs.kind).toBe('close-fence');
    expect(decideBackspace(envRoot(root), node([], 'left')).kind).toBe('noop');
  });
});

describe('4b-1 — the twin-elimination corollary (the nav-key corollary, OA-visual-trumps)', () => {
  /** The paint-spot key of a rest state — the overlay-anchor equivalence:
   *  whichever element/edge the caret div anchors at, two carets with the
   *  same key paint at the same spot (the corollary's "one visual spot"). */
  const paintKey = (c: Caret): string => {
    switch (c.kind) {
      case 'empty': return 'E';
      case 'token': return `T:${j(c.path)}:${c.index}:${c.label ?? ''}`;
      case 'slot': return `S:${j(c.path)}:${c.slot}`;
      case 'node': return `N:${j(c.path)}:${c.side ?? ''}`;
      case 'row': {
        const row = (c.path).reduce<unknown>((acc, step) => (acc as { [k: string]: unknown })[step as string], rowEnv.root);
        const args = ((row as { args?: unknown[] }).args ?? (row as { cells?: unknown[] }).cells ?? []) as unknown[];
        if (c.index < args.length) {
          const cell = args[c.index] as { type: string } | null;
          if (cell === null) return `V:${j(c.path)}:${c.index}`;
          const t = cell.type;
          if (t === 'num') return `T:${j([...c.path, c.index])}:0`;
          if (t === 'sym') return `T:${j([...c.path, c.index])}:0`;
          if (t === 'glyph') return `N:${j([...c.path, c.index])}:`;
          if (t === 'sub') return `T:${j([...c.path, c.index])}:0:base`;
          if (t === 'unit') return `T:${j([...c.path, c.index, 'value'])}:0`;
          return `N:${j([...c.path, c.index])}:left`;
        }
        if (args.length > 0) {
          const last = args[args.length - 1] as { type: string } | null;
          if (last === null) return `V:${j(c.path)}:${c.index}`;
          const t = last.type;
          if (t === 'num' || t === 'sym') {
            const len = t === 'num' ? String((last as { value: number }).value).length : (last as { name: string }).name.length;
            return `T:${j([...c.path, args.length - 1])}:${len}`;
          }
          if (t === 'glyph') return `N:${j([...c.path, args.length - 1])}:`;
          if (t === 'sub') return `T:${j([...c.path, args.length - 1])}:${(last as { sub: string }).sub.length}:sub`;
          if (t === 'unit') return `T:${j([...c.path, args.length - 1])}:${(last as { unit: string }).unit.length}`;
          return `N:${j([...c.path, args.length - 1])}:right`;
        }
        return `R:${j(c.path)}:${c.index}`;
      }
    }
  };
  let rowEnv: Envelope;
  const battery: unknown[] = [
    MID_ROW({ type: 'frac', num: num(1), den: num(2) }),
    MID_ROW({ type: 'pow', base: sym('a'), exp: num(2) }),
    MID_ROW({ type: 'root', radicand: sym('a'), index: num(3) }),
    MID_ROW({ type: 'sub', base: 'b', sub: 'm' }),
    MID_ROW(fn('sin', [sym('a'), sym('b')])),
    expr(sym('abc'), glyph('+'), sym('de')),
    fn('f', [num(2), null, num(3)]), // gap row (v2: gaps live in fn args, never in expr cells)
    expr(num(123), sym('a'), num(456)), // v1 implicit multiply flattened (juxtaposition seams, storable)
    expr(num(5), sym('x'), num(3)), // V-16
    expr(num(1), num(2)), // V-17
    { type: 'frac', num: sym('q'), den: expr(sym('a'), glyph('+'), { type: 'frac', num: num(1), den: num(2) }) }, // M-13
    { type: 'frac', num: num(1), den: expr(glyph('('), sym('a'), glyph('+'), sym('b'), glyph(')')) }, // M-12
    expr(sym('x'), glyph('+'), { type: 'root', radicand: sym('a'), mroot: true }), // M-18
    expr(sym('a'), glyph('+'), { type: 'unit', value: num(50), unit: 'mm' }, glyph('+'), sym('b')), // I-19 mid-row
    expr(sym('x'), glyph('+'), { type: 'unit', value: num(50), unit: 'mm' }),
  ];
  for (const root of battery) {
    const env = rowEnv = envRoot(root);
    for (const dir of ['right', 'left'] as NavDir[]) {
      it(`full ${dir} walk: one press = one visible movement, no spot rests twice (${j(root).slice(0, 40)}…)`, () => {
        // walk to the walk's start (← from the initSession seed)
        let s2 = seed(root);
        for (let i = 0; i < 40; i += 1) {
          const target = resolveMove(env, s2.caret, 'left');
          if (target === null || j(target) === j(s2.caret)) break;
          s2 = { ...s2, caret: target };
        }
        const walk: string[] = [];
        let cur: Caret | null = s2.caret;
        for (let i = 0; i < 60 && cur !== null; i += 1) {
          expect(caretResolvesIn(env, cur)).toBe(true);
          const key = paintKey(cur);
          if (walk.length > 0 && walk[walk.length - 1] === key) {
            expect.fail(`paints in place at ${key}: ${j(cur)} (root ${j(root)})`);
          }
          if (walk.includes(key)) {
            expect.fail(`rests twice at ${key}: ${j(cur)} (root ${j(root)})`);
          }
          walk.push(key);
          const target = resolveMove(env, cur, dir);
          if (target === null || j(target) === j(cur)) break; // the N3 end / defined no-op
          cur = target;
        }
        expect(walk.length).toBeGreaterThan(0);
      });
    }
  }

  it('named pin: the T-11 twin is gone — ← out of a lone power\'s base start is the N3 no-op (never a second state left of a)', () => {
    const root = { type: 'pow', base: sym('ab'), exp: num(2) };
    expect(envMoved(root, tok(['base'], 0), 'left')).toBe(null); // N3 — NO second rest left of a; the op clamps the no-op (OA-visual-trumps, the T-11 twin)
    const fracRoot = { type: 'frac', num: num(1), den: num(2) };
    expect(envMoved(fracRoot, tok(['num'], 0), 'left')).toEqual(node([], 'left')); // the frac keeps its before-station (M-08)
  });

  it('named pin: the eliminated glyphBond/glyphSplice seams — BS results rest at colonial canonical states, never the twin seam', () => {
    // `ab+|c` → the glyph dies: the caret rests at the freed seam (row index 1)
    const d = decideBackspace(envRoot(expr(sym('ab'), glyph('+'), sym('c'))), seam([], 2));
    expect(d.kind).toBe('glyph');
    expect(d.caret).toEqual(seam([], 1));
    // `x + |y` — never produced: the seam twins y@0 and a → press from it would paint in place
    const env = envRoot(expr(sym('x'), glyph('+'), sym('y')));
    const twin = seam([], 2);
    expect(j(resolveMove(env, twin, 'right'))).not.toBe(j(twin));
  });
});

describe('2026-12-13 testlog cluster — the pow base flank stations (rec-mxlrx7w5-2 / rec-mxls8hvk-5), v2 geometry', () => {
  // v2: the v1 fenced group base is an expr whose parens are glyph cells:
  // (5*x) — cells `(` 0, 5 1, `*` 2, x 3, `)` 4
  const fencedPow = { type: 'pow', base: expr(glyph('('), num(5), glyph('*'), sym('x'), glyph(')')), exp: num(2) };
  const tokenPow = { type: 'pow', base: sym('x'), exp: num(2) };

  it('rec-mxlrx7w5-2: exiting a container pow base never rests at the base-slot flank — → rides through the `)` cell into the exponent, ← climbs out (N3 at a lone root)', () => {
    expect(envMoved(fencedPow, tok(['base', 3], 1), 'right')).toEqual(node(['base', 4])); // the `)` cell
    expect(envMoved(fencedPow, node(['base', 4]), 'right')).toEqual(tok(['exp'], 0)); // then the base→exp edge
    // ← from the base content start: rests on the `(` cell, then the lone
    // root's LEFT BORDER (a container base owns it — rec-mxlwd403-2); only a
    // bare-token base keeps the retired T-11 twin
    expect(envMoved(fencedPow, tok(['base', 1], 0), 'left')).toEqual(node(['base', 0]));
    expect(envMoved(fencedPow, node(['base', 0]), 'left')).toEqual(node([], 'left'));
  });

  it('a container-base pow mid-row: the exits walk the inner glyph cells, never a base-SLOT flank (retired)', () => {
    const root = MID_ROW(fencedPow);
    expect(envMoved(root, tok([2, 'base', 3], 0), 'left')).toEqual(node([2, 'base', 2])); // the inner `*` cell
    expect(envMoved(root, tok([2, 'base', 3], 1), 'right')).toEqual(node([2, 'base', 4])); // the `)` cell
    expect(envMoved(root, node([2, 'base', 4]), 'right')).toEqual(tok([2, 'exp'], 0)); // then the exponent
  });

  it('rec-mxls8hvk-5: `5+x²+10` — a token-base pow\'s left edge paints exactly at the + glyph cell: no extra flank station in between', () => {
    const root = expr(num(5), glyph('+'), tokenPow, glyph('+'), num(10));
    expect(envMoved(root, tok([2, 'base'], 0), 'left')).toEqual(node([1])); // the + glyph cell — was the flank twin
    expect(envMoved(root, tok([0], 1), 'right')).toEqual(node([1])); // same spot from the other side
  });

  it('control: a container-base pow mid-row still rests at the glyph-cell station on the way in', () => {
    const root = expr(num(5), glyph('+'), fencedPow, glyph('+'), num(10));
    expect(envMoved(root, tok([0], 1), 'right')).toEqual(node([1]));
    expect(envMoved(root, node([1]), 'right')).toEqual(node([2, 'base', 0])); // the `(` cell
  });
});

describe('2026-12-13 testlog cluster 2 — rec-mxlwd403-2: a lone pow with a CONTAINER base owns its left border station (only the bare-token base’s twin stays retired, T-11)', () => {
  const fencedPow = { type: 'pow', base: expr(glyph('('), num(5), glyph('*'), sym('x'), glyph(')')), exp: num(2) };
  const tokenPow = { type: 'pow', base: sym('x'), exp: num(2) };

  it('recording replay: tok [base,1] @1 ← → @0 ← → node [base,0] ← → node [] left ← → null (N3); → from the border dives back in', () => {
    expect(envMoved(fencedPow, tok(['base', 1], 1), 'left')).toEqual(tok(['base', 1], 0));
    expect(envMoved(fencedPow, tok(['base', 1], 0), 'left')).toEqual(node(['base', 0]));
    expect(envMoved(fencedPow, node(['base', 0]), 'left')).toEqual(node([], 'left'));
    expect(envMoved(fencedPow, node([], 'left'), 'left')).toBe(null); // N3 region start
    expect(envMoved(fencedPow, node([], 'left'), 'right')).toEqual(node(['base', 0]));
    expect(envMoved(fencedPow, node(['base', 0]), 'right')).toEqual(tok(['base', 1], 0));
  });

  it('controls: the bare-token base keeps the retired before-station (T-11); the right border and the mid-row glyph-cell station are unchanged', () => {
    expect(envMoved(tokenPow, tok(['base'], 0), 'left')).toBe(null); // T-11 stays
    expect(envMoved(fencedPow, tok(['exp'], 1), 'right')).toEqual(node([], 'right')); // right border stays
    const root = expr(num(5), glyph('+'), fencedPow, glyph('+'), num(10));
    expect(envMoved(root, tok([0], 1), 'right')).toEqual(node([1])); // mid-row glyph-cell station stays
  });

  it('typing at node [] left splices BEFORE the pow: `5` → [5, (5x)²] as plain adjacency', () => {
    const st = typeToken(seed(fencedPow, node([], 'left')), { t: 'leaf', node: { type: 'num', value: 5 } });
    expect(j(st.root)).toBe(
      j(expr(num(5), fencedPow)),
    );
    expect(st.caret).toEqual(tok([0], 1));
  });
});

describe('4b-1 — OA-index-horizontal: the mroot index joins the horizontal step-through', () => {
  it('the EMPTY mroot index is reachable by ←/→ AND ↑/↓ (the □ is real geography)', () => {
    const root = expr(sym('x'), glyph('+'), { type: 'root', radicand: sym('a'), mroot: true }, glyph('+'), sym('y'));
    expect(envMoved(root, tok([2, 'radicand'], 0), 'left')).toEqual(slot([2], 'index')); // ← into the □ index
    expect(envMoved(root, slot([2], 'index'), 'right')).toEqual(tok([2, 'radicand'], 0)); // → back into the radicand
    expect(envMoved(root, slot([2], 'index'), 'left')).toEqual(node([1])); // the + glyph cell (the root's left edge station)
    // mid-row the radicand end exits to the following glyph cell
    expect(envMoved(root, tok([2, 'radicand'], 1), 'right')).toEqual(node([3]));
    // a filled index participates the same way (OA-index-horizontal)
    const filled = expr(sym('x'), glyph('+'), { type: 'root', radicand: sym('a'), index: num(3) }, glyph('+'), sym('y'));
    expect(envMoved(filled, tok([2, 'radicand'], 0), 'left')).toEqual(tok([2, 'index'], 1));
  });
});

describe('4b-1 — I-19/20/21: the trapped-carets probes, pinned', () => {
  it('I-19: OA-unit-single-seam — the value/label boundary is ONE walk stop; the whole unit stays walkable', () => {
    const walk = (r: unknown, start: Caret, dir: NavDir): Caret | null => envMoved(r, start, dir);
    const bare = { type: 'unit', value: num(50), unit: 'mm' };
    // OA-unit-single-seam: the seam is the label's offset 0; ← from it steps to the value's last INTERIOR offset (the value's end stop merged into the seam — no double step)
    expect(walk(bare, tok([], 0), 'left')).toEqual(tok(['value'], 1));
    expect(walk(bare, tok(['value'], 1), 'right')).toEqual(tok([], 0)); // → crosses into the label at the seam
    expect(walk(bare, tok(['value'], 2), 'right')).toEqual(tok([], 1)); // the value end (the seam's twin) skips past the seam to label@1 — no press rests on the seam twice
    expect(walk(bare, tok([], 2), 'right')).toBe(null); // N3 at the right end
    expect(walk(bare, tok(['value'], 0), 'left')).toBe(null); // N3 at the left end
    const midRow = expr(sym('a'), glyph('+'), { type: 'unit', value: num(50), unit: 'mm' }, glyph('+'), sym('b'));
    expect(walk(midRow, tok([2], 0), 'left')).toEqual(tok([2, 'value'], 1)); // OA-unit-single-seam
    expect(walk(midRow, tok([2, 'value'], 2), 'left')).toEqual(tok([2, 'value'], 1));
    expect(walk(midRow, tok([2], 2), 'right')).toEqual(node([3])); // out of the unit to the + glyph cell
    // the settle transitions keep the label offset (the conversion never traps)
    let s = initSession();
    for (const t of ['5', '0', 'm', 'm']) s = typeToken(s, KEY(t));
    const settled = settleUnits(s);
    expect(settled.caret).toEqual(tok([0], 2)); // the settled unit cell is the expr's cell 0
    expect(caretResolvesIn(envOf(settled), settled.caret)).toBe(true);
  });

  it('I-20: after the root forward-grab every key moves (the square-root walk), and the mroot index is addressable', () => {
    // v2: the grab at an interior num offset SPLITS the number — 1|23 → [1, √(23)]
    const s = insertRoot(seed(num(123), tok([], 1)));
    expect(JSON.parse(j(s.root))).toEqual(
      expr(num(1), { type: 'root', radicand: expr(num(23)) }),
    );
    for (const dir of ['left', 'right'] as NavDir[]) {
      const target = resolveMove(envOf(s), s.caret, dir);
      expect(target === null || j(target) === j(s.caret)).toBe(false); // ← and → both leave the grabbed radicand
    }
    const m = insertRoot(seed(num(123), tok([], 1)), { mroot: true });
    expect(m.caret).toEqual({ kind: 'row', path: [1, 'radicand'], index: 0 });
    const up = resolveMove(envOf(m), m.caret, 'up'); // ↑ reaches the empty index slot
    expect(j(up)).toBe(j(slot([1], 'index')));
  });

  it('I-21: after a subscript insertion every direction is defined (movement, typing, and no trap)', () => {
    const bare = insertSubscript(seed(sym('x'), tok([], 1)));
    expect(bare.caret).toEqual(tok([], 0, 'sub'));
    expect(envMoved(symlessSub(), bare.caret, 'left')).toEqual(tok([], 1, 'base'));
    expect(envMoved(symlessSub(), { kind: 'token', path: [], index: 0, label: 'sub' }, 'right')).toBe(null); // N3 at the lone sub's right end
    expect(envRoot(symlessSub()).root).toBeTruthy();
    const mid = insertSubscript(seed(
      expr(sym('x'), glyph('+'), sym('y')),
      tok([0], 1),
    ));
    // mid-row after conversion: the empty script's → exits to the + glyph cell, then y
    const t = resolveMove(envOf(mid), mid.caret, 'right');
    expect(j(t)).toBe(j(node([1])));
    const t2 = resolveMove(envOf(mid), t!, 'right');
    expect(j(t2)).toBe(j(tok([2], 0)));
  });
});

const KEY = (ch: string): { t: 'leaf'; node: unknown } =>
  ch === '5' || ch === '0' ? { t: 'leaf', node: num(Number(ch)) } : { t: 'leaf', node: sym(ch) };

function symlessSub(): unknown {
  return { type: 'sub', base: 'x', sub: '' };
}

describe('4b-1 — M-04: D5 from the after-power station highlights THE POWER ONLY', () => {
  it('engine level: x + a^2 — the bare-root right row-end keeps the seam; the highlight targets the pow\'s cell', () => {
    const root = expr(sym('x'), glyph('+'), { type: 'pow', base: sym('a'), exp: num(2) });
    const d = decideBackspace(envRoot(root), seam([], 3));
    expect(d.kind).toBe('highlight');
    expect(d.target).toEqual([2]); // the pow cell — never the root over-element
    const confirm = decideBackspace(envRoot(root), seam([], 3), { highlighted: [2] });
    let st = seed(root, seam([], 3));
    for (const op of confirm.ops) st = applyOp(st, op as never);
    expect(j(st.root)).toBe(j(expr(sym('x'), glyph('+')))); // ONLY the pow dies (M-04) — the cell splices out
  });

  it('a bare pow at the root: the after-station highlights the power (the whole formula IS the power)', () => {
    const root = { type: 'pow', base: sym('a'), exp: num(2) };
    const d = decideBackspace(envRoot(root), node([], 'right'));
    expect(d.kind).toBe('highlight');
    expect(d.target).toEqual([]);
  });
});

describe('2026-12-14 testlog W51 flags seq 7/11/13/15 — case R-01 recording replay (the caret-station skips), v2 paths', () => {
  // R-01 as recorded at testlog seq 1: frac((−b + √(b²−4ac)), 2a) — v2: the
  // group flattens into ONE numerator expr whose parens are glyph cells;
  // the unary minus is a `-` glyph cell; the radicand is one flat expr.
  const radicand = expr(
    { type: 'pow', base: sym('b'), exp: num(2) },
    glyph('+'),
    glyph('-'),
    num(4),
    glyph('*'),
    sym('a'),
    glyph('*'),
    sym('c'),
  );
  const R01 = {
    type: 'frac',
    num: expr(
      glyph('('),
      glyph('-'),
      sym('b'),
      glyph('+'),
      { type: 'root', radicand },
      glyph(')'),
    ),
    den: expr(num(2), glyph('*'), sym('a')),
  };
  // numerator expr cells: `(` 0, `-` 1, b 2, `+` 3, root 4, `)` 5
  // radicand expr cells:  pow 0, `+` 1, `-` 2, 4 3, `*` 4, a 5, `*` 6, c 7

  it('seq 1-7: the ← walk radicand seam → exp@1 → exp@0 → base@1 → base@0; ← from base@0 skips the pow cell’s left flank and rests at the + glyph cell before the root', () => {
    const P = ['num', 4, 'radicand'];
    expect(envMoved(R01, seam([...P], 1), 'left')).toEqual(tok([...P, 0, 'exp'], 1));
    expect(envMoved(R01, tok([...P, 0, 'exp'], 1), 'left')).toEqual(tok([...P, 0, 'exp'], 0));
    expect(envMoved(R01, tok([...P, 0, 'exp'], 0), 'left')).toEqual(tok([...P, 0, 'base'], 1));
    expect(envMoved(R01, tok([...P, 0, 'base'], 1), 'left')).toEqual(tok([...P, 0, 'base'], 0));
    // flag seq 7 (was: a second station on base@0's pixel) — v2: the walk
    // continues out of the pow onto the `+` glyph cell before the root
    expect(envMoved(R01, tok([...P, 0, 'base'], 0), 'left')).toEqual(node(['num', 3]));
  });

  it('seq 10-11 (v2: expr cells are never null — the pending-null cell is gone): the fn-args gap analog — → out of an empty arg cell walks to the next arg, never into it', () => {
    const gaps = fn('f', [sym('a'), null, sym('b')]);
    expect(envMoved(gaps, seam([], 1), 'right')).toEqual(tok([2], 0));
    expect(envMoved(gaps, seam([], 1), 'left')).toEqual(tok([0], 1));
  });

  it('seq 12-15: entering the frac’s numerator slot from outside rests at the `(` glyph cell first — before the content; the after-`)` side mirrors', () => {
    // flag seq 13 (was: the before-`(` spot was skipped) — v2: the `(` cell IS that spot
    expect(envMoved(R01, node([], 'left'), 'right')).toEqual(node(['num', 0]));
    expect(envMoved(R01, node(['num', 0]), 'right')).toEqual(node(['num', 1]));
    expect(envMoved(R01, node(['num', 1]), 'right')).toEqual(tok(['num', 2], 0));
    // flag seq 15 (was: the after-`)` spot was skipped) — v2: the `)` cell IS that spot
    expect(envMoved(R01, node([], 'right'), 'left')).toEqual(node(['num', 5]));
    expect(envMoved(R01, node(['num', 5]), 'left')).toEqual(tok(['num', 4, 'radicand', 7], 1));
  });
});
