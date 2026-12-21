//
// ONE bare base, TWO spellings — and no reader may care which one it reads.
//
// A power's base is a sealed ONE-operand slot, and it has two spellings of that
// same place: the token itself (`base: sym`, what hand-built JSON and hosts
// write) and a ONE-cell row (`base: expr([sym])`, what the `^` key mints). The
// inventory is supposed to answer "which place is this" for both — a bare base
// has no row of its own, its boundaries are the POWER's — but the row spelling
// used to be read as a row, so cell-adding keys spliced into the base and the
// pow-base contract swallowed the op. Silent no-ops, only from the keyboard.
//
// This is the parity pin: every key class at every offset of a bare base,
// against both spellings, must produce the SAME state up to the spelling itself
// (a solo base row folded to its token — `canonical` below). It is the test
// that would have caught the whole family.

import { describe, expect, it } from 'vitest';

import { env, expr, frac, glyph, num, pow, sub, sym, tk } from '../demo/builders.js';
import { initSession, resolveMove, typeToken } from '../src/engine/index.js';
import { stations } from '../src/engine/stations.js';
import type { Envelope, NodeJson } from '../src/ast/index.js';
import type { Caret, EditingState, Path, TypedToken } from '../src/engine/index.js';

/** A spellings table entry: the bare token either in the slot or as a one-cell
 *  row. `base` is the cell content the seed puts in the power's base. */
interface Seeded {
  readonly name: string;
  readonly root: (base: (token: NodeJson) => NodeJson) => NodeJson;
  /** The power's path in the seed (the base hangs under it). */
  readonly pow: Path;
  readonly token: NodeJson;
  /** The offsets of the base token to type at (0 = start, len = end). */
  readonly offsets: readonly number[];
}

const SEEDS: readonly Seeded[] = [
  {
    name: '`5+5²` a bare numeric base in a middle cell',
    root: (base) => expr(num(5), glyph('+'), pow(base(num(5)), num(2))),
    pow: [2],
    token: num(5),
    offsets: [0, 1],
  },
  {
    name: '`x²` a lone power at the root (no cell to expel into)',
    root: (base) => pow(base(sym('x')), num(2)),
    pow: [],
    token: sym('x'),
    offsets: [0, 1],
  },
  {
    name: '`5+xy²` a two-character name base',
    root: (base) => expr(num(5), glyph('+'), pow(base(sym('xy')), num(2))),
    pow: [2],
    token: sym('xy'),
    offsets: [0, 1, 2],
  },
];

const SPELLINGS = {
  /** `base: tok` — the slot spelling. */
  slot: { base: (token: NodeJson): NodeJson => token, path: (powPath: Path): Path => [...powPath, 'base'] },
  /** `base: expr([tok])` — the row spelling the `^` key mints. */
  row: { base: (token: NodeJson): NodeJson => expr(token), path: (powPath: Path): Path => [...powPath, 'base', 0] },
} as const;

/** Every key class the typing surface dispatches on. */
const KEYS: readonly { readonly name: string; readonly token: TypedToken }[] = [
  { name: 'letter a', token: { t: 'leaf', node: { type: 'sym', name: 'a' } } },
  { name: 'letter y', token: { t: 'leaf', node: { type: 'sym', name: 'y' } } },
  { name: 'digit 7', token: { t: 'leaf', node: { type: 'num', value: 7 } } },
  { name: 'dot', token: { t: 'dot' } },
  { name: 'space', token: { t: 'space' } },
  { name: '+', token: { t: 'operator', fn: 'add' } },
  { name: '*', token: { t: 'operator', fn: 'multiply' } },
  { name: '/', token: { t: 'divide' } },
  { name: '^', token: { t: 'pow' } },
  { name: '(', token: { t: 'groupOpen' } },
  { name: ')', token: { t: 'groupClose' } },
  { name: '=', token: { t: 'assign' } },
  { name: ',', token: { t: 'comma' } },
];

const at = (root: NodeJson, caret: Caret): EditingState => ({ ...initSession({ v: 2, root }), caret });

/**
 * A node tree with every solo base row folded to its token — the spelling the
 * other half of the matrix is written in. Deep, node-generic: a row cell and a
 * slot's content are visited the same way.
 */
const canonical = (node: NodeJson | null): unknown => {
  if (node === null) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
    if (Array.isArray(value)) out[key] = value.map((cell) => (cell === null ? null : canonical(cell as NodeJson)));
    else if (value !== null && typeof value === 'object') out[key] = canonical(value as NodeJson);
    else out[key] = value;
  }
  if (out.type !== 'pow') return out;
  const base = out.base as { type?: unknown; cells?: unknown } | null;
  if (base === null || typeof base !== 'object' || base.type !== 'expr' || !Array.isArray(base.cells)) return out;
  if (base.cells.length !== 1 || base.cells[0] === null) return out;
  out.base = base.cells[0];
  return out;
};

/** A caret with the base-row spelling folded away: `[..., 'base', 0]` becomes
 *  `[..., 'base']` (the token's own path). */
const canonicalCaret = (caret: Caret): Caret => {
  const path: Path = [];
  caret.path.forEach((step, i) => {
    if (step === 0 && caret.path[i - 1] === 'base') return;
    path.push(step);
  });
  return { ...caret, path } as Caret;
};

/** One key at one offset of one seed: the observable outcome, spelling folded. */
const outcome = (
  seed: Seeded,
  spelling: keyof typeof SPELLINGS,
  offset: number,
  token: TypedToken,
): { readonly root: unknown; readonly caret: Caret } | { readonly threw: string } => {
  const spec = SPELLINGS[spelling];
  const root = seed.root(spec.base);
  const caret = tk(spec.path(seed.pow), offset);
  try {
    const next = typeToken(at(root, caret), token);
    return { root: canonical(next.root?.toJSON() ?? null), caret: canonicalCaret(next.caret) };
  } catch (e) {
    return { threw: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
};

/** One key at one caret of a ready envelope: the observable outcome, spelling
 *  folded (the same projection the matrix uses). */
const outcomeOf = (
  e: Envelope,
  caret: Caret,
  token: TypedToken,
): { readonly root: unknown; readonly caret: Caret } | { readonly threw: string } => {
  try {
    const next = typeToken({ ...initSession(e), caret }, token);
    return { root: canonical(next.root?.toJSON() ?? null), caret: canonicalCaret(next.caret) };
  } catch (err) {
    return { threw: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }
};

/** The seed root, for the sanity check that both spellings really differ only
 *  in the base. */
const seedRoot = (seed: Seeded, spelling: keyof typeof SPELLINGS): unknown =>
  canonical(seed.root(SPELLINGS[spelling].base));

describe('a bare base types the same formula whichever spelling minted it', () => {
  for (const seed of SEEDS) {
    for (const offset of seed.offsets) {
      it(`${seed.name}, caret at offset ${offset}: every key`, () => {
        // The seeds must DIFFER (the matrix would be comparing one fixture with
        // itself otherwise) and be the same formula but for the base's spelling.
        // The difference is checked on the RAW json: `canonical` folds exactly
        // the difference, so a canonicalised guard could never fail.
        expect(JSON.stringify(seed.root(SPELLINGS.row.base))).not.toBe(
          JSON.stringify(seed.root(SPELLINGS.slot.base)),
        );
        expect(seedRoot(seed, 'row')).toEqual(seedRoot(seed, 'slot'));
        for (const key of KEYS) {
          expect(outcome(seed, 'row', offset, key.token), key.name).toEqual(outcome(seed, 'slot', offset, key.token));
        }
      });
    }
  }
});

describe('a bare base holding a STRUCTURE is the same place in both spellings', () => {
  // The transparency is a fact of the inventory, not of the token: a one-cell
  // base row wrapping a fraction must expose the fraction's own places and no
  // junction of its own (a phantom flank between the base's content and the
  // exponent column let a cell-adding key splice INSIDE the sealed base).
  const FRAC_BASE: Seeded = {
    name: '`1/2|²` a fraction base at the root',
    root: (base) => pow(base(frac(num(1), num(2))), num(2)),
    pow: [],
    token: frac(num(1), num(2)),
    offsets: [],
  };

  it('both spellings expose one station set, and no key splices into the base', () => {
    const slotEnv = env(FRAC_BASE.root(SPELLINGS.slot.base));
    const rowEnv = env(FRAC_BASE.root(SPELLINGS.row.base));
    const inv = (e: typeof slotEnv) => stations(e).stations.map((s) => canonicalCaret(s.caret));
    expect(inv(rowEnv)).toEqual(inv(slotEnv));
    // the fraction's own stations are there (its bar edge included), and none
    // belongs to the row that wraps it
    // (a NODE caret on a cell is resolved by the enclosing row's junction rule,
    // not by the node's own edge — a spelling-of-the-caret question, not a place
    // question, so the probes are the content's own stations)
    for (const caret of [
      { kind: 'token', path: ['base', 'num'], index: 0 },
      { kind: 'token', path: ['base', 'num'], index: 1 },
      { kind: 'token', path: ['base', 'den'], index: 0 },
      { kind: 'token', path: ['base', 'den'], index: 1 },
    ] as Caret[]) {
      const slotSeat = stations(slotEnv).stationOf(caret);
      const rowCaret = { ...caret, path: caret.path.flatMap((step) => (step === 'base' ? [step, 0] : [step])) } as Caret;
      const rowSeat = stations(rowEnv).stationOf(rowCaret);
      expect(rowSeat === null, JSON.stringify(caret)).toBe(slotSeat === null);
      if (slotSeat === null || rowSeat === null) continue;
      expect(canonicalCaret(rowSeat.caret), JSON.stringify(caret)).toEqual(canonicalCaret(slotSeat.caret));
      expect(rowSeat.bounds, JSON.stringify(caret)).toEqual(slotSeat.bounds);
    }
    // a cell-adding key at the denominator's end stays OUT of the base: the key
    // acts at the base's own boundary, never inside the sealed slot
    const caret: Caret = { kind: 'token', path: ['base', 'den'], index: 1 };
    for (const token of [{ t: 'operator', fn: 'add' }, { t: 'leaf', node: { type: 'sym', name: 'a' } }] as TypedToken[]) {
      const slotOut = outcomeOf(slotEnv, caret, token);
      const rowOut = outcomeOf(rowEnv, { ...caret, path: ['base', 0, 'den'] } as Caret, token);
      // one outcome up to the spelling: the slot spelling has no row to splice
      // into, so equality IS "the key never lands inside the sealed base"
      expect(rowOut, JSON.stringify(token)).toEqual(slotOut);
      expect('threw' in rowOut, JSON.stringify(token)).toBe(false);
    }
  });
});

describe('every structural base keeps one station set across the spellings', () => {
  // The differential that caught the sub/unit asymmetry: a bare base may hold
  // any ONE operand, so the transparency has to hold for every structural cell,
  // not only for a token and a fraction. One list, both spellings, equal.
  const BASES: readonly { readonly name: string; readonly cell: NodeJson }[] = [
    { name: 'a fraction', cell: frac(num(1), num(2)) },
    { name: 'a subscript', cell: sub('x', '1') },
    { name: 'a power', cell: pow(sym('x'), num(2)) },
    { name: 'a radical', cell: { type: 'root', radicand: num(16) } as NodeJson },
    // A CALL base is NOT in this list: its args row defers to the enclosing row
    // through `junctionPlace`'s slot branch, which a row-spelled base reaches by
    // a different path, so the two spellings expose the same COUNT with the
    // flank at a different path (a nav nuance, named in the session state).
  ];
  for (const { name, cell } of BASES) {
    it(`${name} base: same stations, same paint, same bounds`, () => {
      const slotEnv = env(pow(cell, num(3)));
      const rowEnv = env(pow(expr(cell), num(3)));
      const dump = (e: typeof slotEnv) =>
        stations(e).stations.map((st) => ({ caret: canonicalCaret(st.caret), paint: st.paint, bounds: st.bounds ?? null }));
      expect(dump(rowEnv)).toEqual(dump(slotEnv));
    });
  }
});

describe('a typing rule is tested by typing: the mint comes from the key', () => {
  it('`5` `^` `2` mints a ONE-cell base row, and that base types like the bare token', () => {
    // No hand-built JSON anywhere: the seed IS what the keyboard produced. This
    // is the pin that would have caught the whole family without knowing which
    // spelling to build — the minted shape is asserted first, then the keys.
    const digit = (value: number): TypedToken => ({ t: 'leaf', node: { type: 'num', value } });
    const letter = (name: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name } });
    let s = initSession();
    for (const token of [digit(5), { t: 'pow' } as TypedToken, digit(2)]) s = typeToken(s, token);
    // the mint: the power grabbed the 5 into a ONE-cell base row — and the
    // exponent is minted as a one-cell row too (both slots hold exprs)
    expect(s.root?.toJSON()).toEqual(expr(pow(expr(num(5)), expr(num(2)))));
    // a letter at the base's end REPLACES the base and expels the old content
    // (`5·a²`), never the silent contract rejection the row spelling used to hit
    const atEnd = typeToken({ ...s, caret: tk([0, 'base', 0], 1) }, letter('a'));
    expect(atEnd.root?.toJSON()).toEqual(expr(num(5), pow(sym('a'), expr(num(2)))));
    // a digit JOINS the number it stands in (no second cell inside the base)
    const joined = typeToken({ ...s, caret: tk([0, 'base', 0], 1) }, digit(7));
    expect(joined.root?.toJSON()).toEqual(expr(pow(expr(num(57)), expr(num(2)))));
    // a letter at the base's START is the ROW's: a factor in front, the base kept
    const atStart = typeToken({ ...s, caret: tk([0, 'base', 0], 0) }, letter('a'));
    expect(atStart.root?.toJSON()).toEqual(expr(sym('a'), pow(expr(num(5)), expr(num(2)))));
  });
});

describe('the two spellings expose the same stations', () => {
  it("a solo base row owns no place of its own: its boundaries are the power's", () => {
    for (const seed of SEEDS) {
      const slotEnv = env(seed.root(SPELLINGS.slot.base));
      const rowEnv = env(seed.root(SPELLINGS.row.base));
      // every offset of the base token resolves to the same place in both
      // spellings — compared as the canonical caret the inventory answers with
      for (let offset = 0; offset <= tokenLength(seed.token); offset += 1) {
        const slotCaret = tk(SPELLINGS.slot.path(seed.pow), offset);
        const rowCaret = tk(SPELLINGS.row.path(seed.pow), offset);
        const seatedSlot = stations(slotEnv).stationOf(slotCaret);
        const seatedRow = stations(rowEnv).stationOf(rowCaret);
        expect(seatedRow === null, `${seed.name} @${offset}`).toBe(seatedSlot === null);
        if (seatedSlot === null || seatedRow === null) continue;
        expect(canonicalCaret(seatedRow.caret), `${seed.name} @${offset}`).toEqual(canonicalCaret(seatedSlot.caret));
        // the paint anchor is a fact of the place, not of the spelling
        expect(seatedRow.paint).toBe(seatedSlot.paint);
        expect(seatedRow.spot.kind).toBe(seatedSlot.spot.kind);
        // … and the row boundary it IS (or is not) is the same fact: a bare
        // base has no row of its own, so its start is the boundary in front of
        // the POWER and its end is no boundary at all
        expect(seatedRow.bounds, `${seed.name} @${offset} bounds`).toEqual(seatedSlot.bounds);
      }
    }
  });
});

const tokenLength = (token: NodeJson): number =>
  token.type === 'num' ? String(token.value).length : token.type === 'sym' ? token.name.length : 0;

// ——— A GLYPH at the base's end is the ROW's key (owner bug round) ———
//
// The ruled base rules name an OPERAND (becomes the base), an OPERATOR and
// `space` (the ROW's key, the base left BROKEN). A PAREN fell through both: at a
// bare token base it escaped to the row gap BEHIND the power (`x|²` + `)` put
// the paren after the whole `x²`) and at a structure base it spliced into the
// sealed base row (`(x/y)|²` + `)` wrote `base: expr([frac, )])` — the one shape
// the base rule forbids, and the reason a pair typed on the two flanks of one
// power never met. A paren is a row glyph like `+`: same rule, same seam.
//
// These pins TYPE the keys (never hand-build the state a key should mint), walk
// to the station by the ruled geography, and then assert the shape the ruling
// gives.

const digit = (value: number): TypedToken => ({ t: 'leaf', node: { type: 'num', value } });
const letter = (name: string): TypedToken => ({ t: 'leaf', node: { type: 'sym', name } });
const POW_KEY: TypedToken = { t: 'pow' };
const DIVIDE_KEY: TypedToken = { t: 'divide' };
const ADD_KEY: TypedToken = { t: 'operator', fn: 'add' };
const OPEN_KEY: TypedToken = { t: 'groupOpen' };
const CLOSE_KEY: TypedToken = { t: 'groupClose' };

/** A run of typed keys from the empty formula — the only way a state arrives. */
const typeAll = (keys: readonly TypedToken[]): EditingState =>
  keys.reduce((state, token) => typeToken(state, token), initSession());

/** A state's own JSON envelope (the walk's input; the state stays the record). */
const envelopeNow = (state: EditingState): Envelope => ({ v: 2, root: state.root?.toJSON() ?? null });

/** The base's END station by the ruled geography (N5: ← from exponent offset 0
 *  lands on the base end) — never a hand-written caret. */
const baseEndOf = (state: EditingState, powPath: Path): Caret => {
  const e = envelopeNow(state);
  const expStart = stations(e).firstAt([...powPath, 'exp']);
  expect(expStart, 'the exponent owns a first station').not.toBeNull();
  const back = resolveMove(e, (expStart as { caret: Caret }).caret, 'left');
  expect(back, 'the base end is one step left of the exponent start').not.toBeNull();
  return back as Caret;
};

describe('a GLYPH at the base end is the ROW key, never a sealed-base splice', () => {
  it('`x^2` + `)` at the base end: the base breaks and the paren stands AT the caret', () => {
    // The reported state: `x|²`, two lefts from the exponent end. The paren used
    // to appear BEHIND the whole power (`[pow, )]`, the caret at the document end).
    const s = typeAll([letter('x'), POW_KEY, digit(2)]);
    const after = typeToken({ ...s, caret: baseEndOf(s, [0]) }, CLOSE_KEY);
    expect(after.root?.toJSON()).toEqual(expr(sym('x'), glyph(')'), pow(expr(), expr(num(2)))));
    expect(after.caret).toEqual({ kind: 'row', path: [], index: 2 }); // the seam's left flank
    // the broken base is the PENDING OPERAND: the next operand fills it (with the
    // BARE token — the sealed base's own spelling), so the key after the paren
    // lands in the power's base and not in the row
    expect(typeToken(after, letter('y')).root?.toJSON()).toEqual(
      expr(sym('x'), glyph(')'), pow(sym('y'), expr(num(2)))),
    );
  });

  it('`x/y^2` + a paren at the base end: the same rule over a structure base', () => {
    // `x` `/` `y`, out to the right, `^`, `2`, then two lefts to the base end.
    // The paren used to land INSIDE the sealed base (`base: expr([frac, )])`),
    // which is what put a pair typed on the two flanks in two different layers.
    const typed = typeAll([letter('x'), DIVIDE_KEY, letter('y')]);
    const out = resolveMove(envelopeNow(typed), typed.caret, 'right') as Caret;
    const powed = typeToken(typeToken({ ...typed, caret: out }, POW_KEY), digit(2));
    const after = typeToken({ ...powed, caret: baseEndOf(powed, [0]) }, CLOSE_KEY);
    const cells = (after.root?.toJSON() as { cells: NodeJson[] }).cells;
    expect(cells.map((cell) => cell.type)).toEqual(['frac', 'glyph', 'pow']);
    expect(cells[1]).toEqual(glyph(')'));
    expect(cells[2]).toMatchObject({ type: 'pow', base: { type: 'expr', cells: [] } });
    expect(after.caret).toEqual({ kind: 'row', path: [], index: 2 });
  });

  it('every base kind, both spellings: the glyph stands in the row, the base is BROKEN', () => {
    // Only the bases whose CONTENT END is the sealed base's own end are listed: a
    // nested power or a subscript ends in a ROW of its own (an exponent, a
    // script), so the station there answers with that row's rule — a glyph typed
    // AT the caret, inside the row it stands in. Their geography is pinned by
    // their own suites.
    const BASES: readonly { readonly name: string; readonly cell: NodeJson }[] = [
      { name: 'a number', cell: num(5) },
      { name: 'a name', cell: sym('xy') },
      { name: 'a fraction', cell: frac(num(1), num(2)) },
    ];
    for (const { name, cell } of BASES) {
      for (const token of [CLOSE_KEY, OPEN_KEY, ADD_KEY]) {
        const outcomes = [SPELLINGS.slot.base, SPELLINGS.row.base].map((base) => {
          const start = initSession(env(expr(num(5), glyph('+'), pow(base(cell), num(2)))));
          const after = typeToken({ ...start, caret: baseEndOf(start, [2]) }, token);
          return { root: canonical(after.root?.toJSON() ?? null) as { cells: NodeJson[] }, caret: canonicalCaret(after.caret) };
        });
        // one answer up to the spelling: no key may read the two spellings apart
        expect(outcomes[1], `${name} / ${JSON.stringify(token)}`).toEqual(outcomes[0]);
        // … and it is the ROW answer: the last cell is the power with its base
        // BROKEN, so no typed glyph ever enters the sealed slot
        expect(outcomes[0].root.cells[outcomes[0].root.cells.length - 1], `${name} / ${JSON.stringify(token)}`).toMatchObject({
          type: 'pow',
          base: { type: 'expr', cells: [] },
        });
      }
    }
  });
});
