// Consolidated cleanup session (2026-11-10) — the banked live-check fix list,
// engine-level byte pins. One describe per owner ruling; every pin names its
// rule ID at the site. The DOM/overlay halves live in cleanup-oa-dom.test.ts.

import { describe, expect, it } from 'vitest';

import {
  applyOp,
  backspace,
  caretResolvesIn,
  decideBackspace,
  decideDelete,
  envelopeOf,
  forwardDelete,
  initSession,
  resolveMove,
  typeToken,
  type Caret,
  type EditingState,
  type Envelope,
  type NavDir,
} from '../src/engine/index.js';
import { applyVerticalKey, regionKey, type VerticalMemory } from '../src/editor/vertical-memory.js';

const j = (x: unknown): string => JSON.stringify(x);
const num = (value: number) => ({ type: 'num', value });
const sym = (name: string) => ({ type: 'sym', name });
const expr = (...cells: unknown[]) => ({ type: 'expr', cells });
const op = (o: string, ...args: unknown[]) => ({ type: 'op', op: o, args });
const frac = (n: unknown, d: unknown) => ({ type: 'frac', num: n, den: d });
const rowc = (path: (number | string)[], index: number): Caret => ({ kind: 'row', path: path as never, index });
const tok = (path: (number | string)[], index: number): Caret => ({ kind: 'token', path: path as never, index });
const node = (path: (number | string)[], side?: 'left' | 'right'): Caret =>
  ({ kind: 'node', path: path as never, ...(side !== undefined ? { side } : {}) });
const slot = (path: (number | string)[], s: string): Caret => ({ kind: 'slot', path: path as never, slot: s as never });
const envRoot = (root: unknown): Envelope => ({ v: 1, root: root as never });
const at = (root: unknown, caret: Caret): EditingState => ({ ...initSession({ v: 1, root: root as never }), caret });
const envMoved = (root: unknown, caret: Caret, dir: NavDir): Caret | null => resolveMove(envRoot(root), caret, dir);
const imp = (a: unknown, b: unknown) => ({ type: 'op', op: 'multiply', args: [a, b], implicit: true });

describe('cleanup — OA-del-glyph (ruled 2026-11-10; corrected reading after the owner’s fix round: Delete works RIGHTWARD, Backspace leftward)', () => {
  it('the owner’s stall case: |x+1/2 → DEL → |+1/2 → DEL → |1/2 — Del IN the pending cell removes the dangling glyph to its right', () => {
    let s = at(op('add', sym('x'), frac(num(1), num(2))), rowc([], 0));
    s = forwardDelete(s); // removes x → [null, frac], caret row([],0)
    expect(j(envelopeOf(s).root)).toBe(j(op('add', null, frac(num(1), num(2)))));
    expect(s.caret).toEqual(rowc([], 0));
    const d = decideDelete(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret);
    expect(d.kind).toBe('glyph'); // OA-del-glyph — no longer the parked no-op
    s = forwardDelete(s); // the + and its pending cell splice away → the frac unwraps
    expect(j(envelopeOf(s).root)).toBe(j(frac(num(1), num(2))));
    // re-pinned 2026-11-11 (OA-promote-border, log rec-mwcb8j6u-7): the caret
    // rests at the promoted fraction's LEFT border station — in front of it,
    // not inside the numerator (the old tok(['num'], 0) landing was the bug)
    expect(s.caret).toEqual(node([], 'left'));
  });

  it('the trailing pending cell (`x+|`) has nothing right of the caret → stays the named no-op (Del works rightward)', () => {
    expect(decideDelete(envRoot(op('add', sym('x'), null)), rowc([], 1)).kind).toBe('noop');
  });

  it('Del at a mid-row structure’s RIGHT flank (LEFT of the glyph ahead) removes THAT glyph — rightward', () => {
    const root = op('add', sym('x'), frac(num(1), num(2)), sym('y'));
    const d = decideDelete(envRoot(root), node([1], 'right'));
    expect(d.kind).toBe('glyph'); // OA-del-glyph
    const s = forwardDelete(at(root, node([1], 'right')));
    expect(j(envelopeOf(s).root)).toBe(j(op('add', sym('x'), imp(frac(num(1), num(2)), sym('y')))));
    // dogfood cluster 2026-11-11 re-pin (rec-mwcmhuyq-2, supersedes B-33 (2)'s
    // left-edge landing): the bond lands at the gap's RIGHT edge — y's offset 0
    expect(s.caret).toEqual(tok([1, 1], 0));
  });

  it('at a FILLED seam the glyph is LEFT of the caret — Del keeps the D1/D3 mirror (unchanged); row end / □ stay no-ops; Ctrl+Del keeps the whole-token mirror', () => {
    const d = decideDelete(envRoot(op('add', sym('x'), sym('yz'))), rowc([], 1));
    expect(d.kind).toBe('char'); // the right cell’s first char — NOT the glyph
    expect(decideDelete(envRoot(op('add', sym('x'), sym('y'))), rowc([], 2)).kind).toBe('noop');
    expect(decideDelete(envRoot(frac(null, num(2))), slot([], 'num')).kind).toBe('noop');
    const dc = decideDelete(envRoot(op('add', sym('x'), sym('yz'))), rowc([], 1), { ctrl: true });
    expect(dc.kind).toBe('token-death'); // Ctrl+Del: the whole right token
    const gl = forwardDelete(at(imp(sym('x'), sym('yz')), rowc([], 1)));
    expect(j(envelopeOf(gl).root)).toBe(j(imp(sym('x'), sym('z')))); // glyph-less seam: D1 first-char mirror
    expect(gl.caret).toEqual(rowc([], 1));
  });
});

describe('fix round — B-33 (the consolidated cleanup session’s reported leftovers, owner-ruled 2026-11-10)', () => {
  it('B-33 (1): Del at the before-glyph token-end station (`x|+1/2`) removes the `+` — the cells bond into the implicit pair, the caret rests at the gap’s right edge', () => {
    const root = op('add', sym('x'), frac(num(1), num(2)));
    const d = decideDelete(envRoot(root), tok([0], 1));
    expect(d.kind).toBe('glyph'); // OA-del-glyph rightward — no longer the silent no-op
    const s = forwardDelete(at(root, tok([0], 1)));
    expect(j(envelopeOf(s).root)).toBe(j(imp(sym('x'), frac(num(1), num(2))))); // `x 1/2`
    // dogfood cluster 2026-11-11 re-pin (rec-mwcmhuyq-2, supersedes B-33 (2)):
    // the right edge of the new implicit gap — in front of the fraction
    expect(s.caret).toEqual(rowc([], 1));
    expect(s.log.length).toBe(1);
    expect(caretResolvesIn(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret)).toBe(true);
  });

  it('B-33 (1) is uniform across right-cell kinds and station encodings; the behind-glyph seam and the dangling-ahead case are unchanged', () => {
    // a token right cell bonds too: `x|+y` → `x y`
    let s = forwardDelete(at(op('add', sym('x'), sym('y')), tok([0], 1)));
    expect(j(envelopeOf(s).root)).toBe(j(imp(sym('x'), sym('y'))));
    expect(s.caret).toEqual(tok([1], 0)); // dogfood rec-mwcmhuyq-2: the gap's right edge (token right cell)
    // a node-on-token caret reads as the same right edge
    expect(decideDelete(envRoot(op('add', sym('x'), frac(num(1), num(2)))), node([0])).kind).toBe('glyph');
    // the behind-glyph row seam keeps the D1/D3 mirror (the glyph there is Backspace’s)
    expect(decideDelete(envRoot(op('add', sym('x'), sym('yz'))), rowc([], 1)).kind).toBe('char');
    // a dangling glyph ahead (pending cell) keeps the named no-op; the row end too
    expect(decideDelete(envRoot(op('add', sym('x'), null)), tok([0], 1)).kind).toBe('noop');
    expect(decideDelete(envRoot(op('add', sym('x'), sym('y'))), tok([1], 1)).kind).toBe('noop');
    // OA-seam-family (6) re-pin (2026-11-11): an implicit row's pair gap —
    // sym-sym is an ILLEGAL split (two edge stations, wide red gap) — Del at
    // the LEFT-edge station (x's right edge) deletes the GAP and merges
    // (`x`+`yz` → `xyz`, caret at the splice offset), superseding the D1
    // first-char mirror at the two-station juxtaposition seam.
    s = forwardDelete(at(imp(sym('x'), sym('yz')), tok([0], 1)));
    expect(j(envelopeOf(s).root)).toBe(j(sym('xyz')));
    expect(s.caret).toEqual(tok([], 1));
  });

  it('B-33 (2): BS at `x+|1/2` deletes the glyph and lands at the gap’s RIGHT edge — in front of the fraction, never into the numerator', () => {
    const root = op('add', sym('x'), frac(num(1), num(2)));
    const d = decideBackspace(envRoot(root), rowc([], 1));
    expect(d.kind).toBe('glyph');
    const s = backspace(at(root, rowc([], 1)));
    expect(j(envelopeOf(s).root)).toBe(j(imp(sym('x'), frac(num(1), num(2)))));
    // dogfood cluster 2026-11-11 re-pin (rec-mwcmhuyq-2, supersedes B-33 (2)'s
    // left-edge landing): the right edge of the gap — the row seam in front of
    // the fraction (container right cell)
    expect(s.caret).toEqual(rowc([], 1));
    // the landing is a normal nav walk stop (no twin): → from it enters the fraction’s numerator
    expect(resolveMove(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret, 'right')).toEqual(tok([1, 'num'], 0));
  });
});

describe('cleanup — OA-closeparen-exit (ruled 2026-11-10): a retyped close paren landing is the group’s right flank INSIDE the enclosing structure', () => {
  const openGroup = (child: unknown) => ({ type: 'group', parens: 'always', close: false, child });

  it('the M-12/S-097 case: 1/(a+b| + `)` lands at node(["den"],"right") — never right of the whole fraction', () => {
    const root = { type: 'frac', num: num(1), den: openGroup(op('add', sym('a'), sym('b'))) };
    const s = typeToken(at(root, tok(['den', 'child', 1], 1)), { t: 'groupClose' });
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'frac', num: num(1), den: { type: 'group', parens: 'always', child: op('add', sym('a'), sym('b')) } }));
    expect(s.caret).toEqual(node(['den'], 'right')); // OA-closeparen-exit
  });

  it('mid-row: x + (a+b| + `)` lands at the group’s right flank node([1],"right")', () => {
    const root = op('add', sym('x'), openGroup(op('add', sym('a'), sym('b'))), sym('y'));
    const s = typeToken(at(root, tok([1, 'child', 1], 1)), { t: 'groupClose' });
    expect(s.caret).toEqual(node([1], 'right')); // OA-closeparen-exit
  });

  it('a bare root group lands at the lone-root after-station node([],"right") (unchanged)', () => {
    const root = openGroup(sym('a'));
    const s = typeToken(at(root, tok(['child'], 1)), { t: 'groupClose' });
    expect(s.caret).toEqual(node([], 'right'));
  });

  it('an fn close in a slot: 1/sin(a| + `)` lands inside the denominator at the fn’s right flank', () => {
    const root = {
      type: 'frac', num: num(1),
      den: { type: 'fn', name: 'sin', args: [sym('a')], close: false },
    };
    const s = typeToken(at(root, tok(['den', 0], 1)), { t: 'groupClose' });
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'frac', num: num(1), den: { type: 'fn', name: 'sin', args: [sym('a')] } }));
    expect(s.caret).toEqual(node(['den'], 'right')); // OA-closeparen-exit
  });
});

describe('cleanup — OA-sinarg-merge (ruled 2026-11-10): the fn argument start and the painting row seam are ONE station (D7b extends)', () => {
  const SIN_AB = { type: 'fn', name: 'sin', args: [op('add', sym('a'), sym('b'))] };

  it('BS at the arg-content-start landing token [0,0] @0 acts exactly as the row seam row [] #0 (D7b head delete)', () => {
    const atSeam = decideBackspace(envRoot(SIN_AB), rowc([], 0), {});
    const atToken = decideBackspace(envRoot(SIN_AB), tok([0, 0], 0), {});
    expect(atSeam.kind).toBe('open-fence'); // D7b
    expect(atToken.kind).toBe('open-fence'); // OA-sinarg-merge — no silent no-op
    expect(j(atToken.ops)).toBe(j(atSeam.ops));
    expect(j(atToken.caret)).toBe(j(atSeam.caret));
    // and it applies: the head dies, content + `)` survive as the pair
    let s = at(SIN_AB, tok([0, 0], 0));
    for (const o of atToken.ops) s = applyOp(s, o as never);
    expect(j(envelopeOf(s).root)).toBe(
      j(imp(op('add', sym('a'), sym('b')), { type: 'fence', side: 'close' })),
    );
    expect(s.caret).toEqual(rowc([], 0)); // the payload’s outer seam (twin collapse)
  });

  it('the empty first argument keeps the □ reading (S-023 A) at both stations', () => {
    const empty = { type: 'fn', name: 'sin', args: [null] };
    expect(decideBackspace(envRoot(empty), rowc([], 0), {}).kind).toBe('container-death');
  });
});

describe('cleanup — OA-unit-single-seam (ruled live 2026-11-10): one seam at 50|mm; the typed key decides the channel', () => {
  const U = { type: 'unit', value: num(50), unit: 'mm' };

  it('the walk has ONE stop at the value/label boundary: |50 mm → 5|0 mm → 50|mm → 50 m|m → 50 mm|', () => {
    expect(envMoved(U, tok(['value'], 0), 'right')).toEqual(tok(['value'], 1));
    expect(envMoved(U, tok(['value'], 1), 'right')).toEqual(tok([], 0)); // OA-unit-single-seam: no value-end stop
    expect(envMoved(U, tok(['value'], 2), 'right')).toEqual(tok([], 1)); // the value end (seam twin) skips to label@1 — the seam never rests twice
    expect(envMoved(U, tok([], 0), 'right')).toEqual(tok([], 1));
    expect(envMoved(U, tok([], 1), 'right')).toEqual(tok([], 2));
    expect(envMoved(U, tok([], 2), 'right')).toBe(null);
    expect(envMoved(U, tok([], 0), 'left')).toEqual(tok(['value'], 1)); // ← back to the value’s last interior offset
    expect(envMoved(U, tok(['value'], 0), 'left')).toBe(null);
  });

  it('digit at the RIGHT edge glues into the LABEL (lands at the caret, amended 2026-12-14); digit/dot at the LEFT edge state goes to the VALUE channel; letter at the value end goes to the LABEL channel', () => {
    // `50 mm|` + 5 → 50·mm5 (mm5 is blocked as a unit → symbol pair), caret at the grown label's end
    let s = typeToken(at(U, tok([], 2)), { t: 'leaf', node: num(5) });
    expect(j(envelopeOf(s).root)).toBe(j(imp(num(50), sym('mm5'))));
    expect(s.caret).toEqual(tok([1], 3));
    // `50|mm` + 5 → the same (the seam is one station)
    s = typeToken(at(U, tok([], 0)), { t: 'leaf', node: num(5) });
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'unit', value: num(505), unit: 'mm' }));
    expect(s.caret).toEqual(tok(['value'], 3));
    // `50 mm|` + `.` → 50. mm
    s = typeToken(at(U, tok([], 2)), { t: 'dot' });
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'unit', value: { type: 'num', value: 50, dot: true }, unit: 'mm' }));
    expect(s.caret).toEqual(tok(['value'], 3));
    // a letter at the value’s end (click-placed `50| mm`) prepends to the label; unknown reverts (S-104)
    s = typeToken(at(U, tok(['value'], 2)), { t: 'leaf', node: sym('x') });
    expect(j(envelopeOf(s).root)).toBe(j(imp(num(50), sym('xmm'))));
    expect(s.caret).toEqual(tok([1], 1));
    // a still-known letter prepended at the seam stays attached (m + m → mm)
    const U1 = { type: 'unit', value: num(50), unit: 'm' };
    s = typeToken(at(U1, tok(['value'], 2)), { t: 'leaf', node: sym('m') });
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'unit', value: num(50), unit: 'mm' }));
    expect(s.caret).toEqual(tok([], 1));
  });

  it('BS/Del at the seam act on the adjacent characters (no jump to the row rules)', () => {
    // BS at `50|mm` peels the value’s last char → `5|0 mm`... caret at value len-1
    let s = at(U, tok([], 0));
    s = backspace(s);
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'unit', value: num(5), unit: 'mm' }));
    expect(s.caret).toEqual(tok(['value'], 1)); // `5|mm` — the value’s end after the peel
    // Del at `50| mm` (value end, click-placed) removes the label’s first char → 50 m
    s = forwardDelete(at(U, tok(['value'], 2)));
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'unit', value: num(50), unit: 'm' }));
    expect(s.caret).toEqual(tok(['value'], 2));
    // mid-row: BS at the seam no longer eats the row’s left glyph
    const mid = op('add', sym('a'), U, sym('b'));
    s = backspace(at(mid, tok([1], 0)));
    expect(j(envelopeOf(s).root)).toBe(j(op('add', sym('a'), { type: 'unit', value: num(5), unit: 'mm' }, sym('b'))));
    expect(s.caret).toEqual(tok([1, 'value'], 1)); // the value's end after the peel
  });
});

describe('cleanup — twin collapses (OA-visual-trumps): one producer per visual spot', () => {
  it('rowEndStation sees through an op-row border cell: V-16’s pair start is one spot (← at token [0,0] @0 clamps to a no-op)', () => {
    const v16 = { type: 'op', op: 'multiply', args: [imp(num(5), sym('x')), num(3)] };
    // was row([],0) — the twin seam; now the border resolves to the same
    // in-token state, so the press is the defined same-state no-op
    expect(j(envMoved(v16, tok([0, 0], 0), 'left'))).toBe(j(tok([0, 0], 0)));
    expect(j(envMoved(v16, tok([1], 1), 'right'))).toBe(j(tok([1], 1))); // the 3’s in-token end IS the row end
    // a text-first root row: the border seam collapses onto the in-token edge
    const ab = op('add', sym('ab'), sym('c'));
    expect(j(envMoved(ab, tok([1], 1), 'right'))).toBe(j(tok([1], 1)));
  });

  it('the open-fence/head-delete payload lands on the OUTER row seam (row [0] #0 vs row [] #0 collapsed)', () => {
    const root = op('add', sym('x'), { type: 'group', parens: 'always', child: sym('b') }, sym('y'));
    const d = decideDelete(envRoot(root), node([1], 'left')); // OA-fence-flank: removes the `(`
    expect(d.kind).toBe('open-fence');
    expect(d.caret).toEqual(rowc([], 1)); // the outer seam before the payload cell — not the pair’s inner row([1],0)
  });
});

describe('cleanup — M-17 fix: the vmem nesting chain wins over the arrival region’s own store on descents', () => {
  const NEST = {
    type: 'frac', num: num(1),
    den: { type: 'group', parens: 'always', child: { type: 'op', op: 'add', args: [num(2), { type: 'frac', num: num(3), den: num(4) }] } },
  };
  const env = envRoot(NEST);
  const AT_PLUS = tok(['den', 'child', 0], 1);
  const AT_3 = tok(['den', 'child', 1, 'num'], 0);
  const NEST_NUM = regionKey({ parentPath: ['den', 'child', 1], slot: 'num' });

  it('the owner’s live sequence on ONE memory: scenario 1 first (big-den store), then into the nested 3 — ↑↓ still retraces to the 3', () => {
    let mem: VerticalMemory = new Map();
    // scenario 1: at the +, ↑↓ → back at the + (big-den’s own store)
    const up1 = applyVerticalKey(env, AT_PLUS, 'up', mem);
    const down1 = applyVerticalKey(env, up1.caret, 'down', up1.mem);
    expect(down1.fired).toBe(true);
    expect(j(down1.caret)).toBe(j(AT_PLUS));
    mem = down1.mem;
    // → → into the nested fraction’s numerator (at the 3), then ↑ (stores the nested num)
    const up2 = applyVerticalKey(env, AT_3, 'up', mem);
    expect(j(up2.mem.get(NEST_NUM))).toBe(j(AT_3));
    // ↓ from the big numerator: the CHAIN wins over the big-den’s own store (the +) — the M-17 live fix
    const down2 = applyVerticalKey(env, up2.caret, 'down', up2.mem);
    expect(down2.fired).toBe(true);
    expect(j(down2.caret)).toBe(j(AT_3)); // "the nested layer’s own memory doing its job" — now also live
  });

  it('the fresh-memory scenarios keep their pinned behavior (chain only when it resolves)', () => {
    let mem: VerticalMemory = new Map();
    const up = applyVerticalKey(env, AT_PLUS, 'up', mem);
    const down = applyVerticalKey(env, up.caret, 'down', up.mem);
    expect(j(down.caret)).toBe(j(AT_PLUS)); // no nested store yet → the own store fires
  });
});

describe('cleanup — the mroot □-index flag-drop (K-12/K-17)', () => {
  it('typing a digit fills the index and drops mroot; a structure key does the same; the flag survives only while the slot is empty', () => {
    const s = initSession({ v: 1, root: { type: 'root', radicand: num(5), mroot: true } as never });
    const d = typeToken(s, { t: 'leaf', node: num(3) });
    expect(j(envelopeOf(d).root)).toBe(j({ type: 'root', radicand: num(5), index: expr(num(3)) })); // typed slot content wraps in an expr
    expect(d.caret).toEqual(tok(['index', 0], 1));
    const s2 = initSession({ v: 1, root: { type: 'root', radicand: num(5), mroot: true } as never });
    const dv = typeToken(s2, { t: 'divide' });
    expect(j(envelopeOf(dv).root)).toBe(j({ type: 'root', radicand: num(5), index: { type: 'frac', num: null, den: null } }));
    expect(dv.caret).toEqual(slot(['index'], 'num'));
  });

  it('K-17 fix round: deleting the index content completely RESTORES the □ placeholder (and the caret); BS at the □ then deletes the whole root, leaving the radicand', () => {
    // fill the index, then peel its only char — the □ comes back, the caret stays in the slot
    let s = at({ type: 'root', radicand: num(5), index: num(3) }, tok(['index'], 1));
    s = backspace(s);
    expect(j(envelopeOf(s).root)).toBe(j({ type: 'root', radicand: num(5), mroot: true })); // placeholder restored (index null is emitted omitted under mroot — the pinned envelope shape)
    expect(s.caret).toEqual(slot([], 'index')); // the caret does not vanish
    expect(caretResolvesIn(envRoot(JSON.parse(j(envelopeOf(s).root))), s.caret)).toBe(true);
    // BS at the restored □ deletes the whole root, the radicand promotes (D6 unwrap — already worked)
    s = backspace(s);
    expect(j(envelopeOf(s).root)).toBe(j(num(5)));
  });
});
