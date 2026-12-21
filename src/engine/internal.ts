// Internal shared helpers for the engine modules — NOT re-exported by
// engine/index.ts (the public package surface stays byte-stable): one
// implementation of the primitives the engine modules would otherwise each
// grow a private copy of.

import type { Envelope, NodeJson } from '../ast/json.js';

import { nodeAt, rowArgs, type Path, type Ref, type SubLabel } from './caret.js';

import type { Position } from './ops.js';

// ——— node predicates ———

/** An fn renders its own close fence exactly when close !== false; every other
 *  node is closed by definition. */
export const containerClosed = (node: NodeJson): boolean =>
  (node as { close?: boolean }).close !== false;

/** The glyph a flat cell carries, null for anything that is not a glyph cell. */
export const glyphOf = (cell: NodeJson | null): string | null =>
  cell !== null && cell.type === 'glyph' ? (cell as { glyph: string }).glyph : null;

// ——— paths ———

/** Byte-level path equality. */
export const samePath = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((step, i) => step === b[i]);

// ——— positions ———

/** The insert-position a ref addresses (`cellAt`: `fill` a pending null
 *  cell, `row` splice at the index). */
export const refPosition = (ref: Ref, cellAt: 'fill' | 'row'): Position => {
  switch (ref.at) {
    case 'root':
      return { at: 'root' };
    case 'slot':
      return { at: 'slot', path: ref.path, slot: ref.slot };
    case 'cell':
      return cellAt === 'fill'
        ? { at: 'fill', path: ref.path, index: ref.index }
        : { at: 'row', path: ref.path, index: ref.index };
  }
};

/** The occupied-replace position a ref addresses. */
export const replacePosOfRef = (ref: Ref): Position => {
  switch (ref.at) {
    case 'root':
      return { at: 'replaceRoot' };
    case 'slot':
      return { at: 'replaceSlot', path: ref.path, slot: ref.slot };
    case 'cell':
      return { at: 'replaceCell', path: ref.path, index: ref.index };
  }
};

// ——— envelope working copies ———

/** Fresh JSON clone of an envelope (no structuredClone in the engine subpath). */
export const cloneEnvelope = (env: Envelope): Envelope => JSON.parse(JSON.stringify(env)) as Envelope;

/** A working copy of `env` with `ref`'s content replaced. */
export function withRefSet(env: Envelope, ref: Ref, node: NodeJson | null): Envelope {
  const after = cloneEnvelope(env);
  if (ref.at === 'root') after.root = node;
  else if (ref.at === 'slot') {
    const owner = nodeAt(after, ref.path) as NodeJson;
    (owner as unknown as Record<string, unknown>)[ref.slot] = node;
  } else {
    rowArgs(nodeAt(after, ref.path) as NodeJson)[ref.index] = node;
  }
  return after;
}

// ——— JSON furniture ———

export const symOf = (name: string): NodeJson => ({ type: 'sym', name }) as NodeJson;

export const unitOf = (unit: string): NodeJson => ({ type: 'unit', unit }) as NodeJson;

export const subOf = (base: string, sub: string): NodeJson => ({ type: 'sub', base, sub }) as NodeJson;

// ——— sub labels ———

/** A grown sub label must keep its contracted identifier shape (fromJSON
 *  rejects anything else; a shape-breaking glue is a silent no-op). */
export const SUB_BASE_SHAPE = /^\p{L}[\p{L}\p{N}]*$/u;

export const SUB_SUB_SHAPE = /^[\p{L}\p{N}]+$/u;

export const subLabelShapeOk = (label: SubLabel, grown: string): boolean =>
  label === 'base' ? SUB_BASE_SHAPE.test(grown) : SUB_SUB_SHAPE.test(grown);

/** A sub node with one label string replaced. */
export const subWithLabel = (node: NodeJson, label: SubLabel, text: string): NodeJson => {
  const labels = node as { base: string; sub: string };
  return label === 'base' ? subOf(text, labels.sub) : subOf(labels.base, text);
};
