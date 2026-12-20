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

import { env, expr, glyph, num, pow, sym, tk } from '../demo/builders.js';
import { initSession, typeToken } from '../src/engine/index.js';
import { stations } from '../src/engine/stations.js';
import type { NodeJson } from '../src/ast/index.js';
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

/** The seed root, for the sanity check that both spellings really differ only
 *  in the base. */
const seedRoot = (seed: Seeded, spelling: keyof typeof SPELLINGS): unknown =>
  canonical(seed.root(SPELLINGS[spelling].base));

describe('a bare base types the same formula whichever spelling minted it', () => {
  for (const seed of SEEDS) {
    for (const offset of seed.offsets) {
      it(`${seed.name}, caret at offset ${offset}: every key`, () => {
        // the seeds must be the same formula but for the base's spelling —
        // otherwise the matrix would be comparing two different formulas
        expect(seedRoot(seed, 'row')).toEqual(seedRoot(seed, 'slot'));
        for (const key of KEYS) {
          expect(outcome(seed, 'row', offset, key.token), key.name).toEqual(outcome(seed, 'slot', offset, key.token));
        }
      });
    }
  }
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
