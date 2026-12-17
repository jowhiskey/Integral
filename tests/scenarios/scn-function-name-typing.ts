// The recorded flag: the last letter of a known function name was refused, so a
// function could never be typed out — only inserted from the suggestion band.
// A served function name is a legal typed symbol run; the `(` is what makes it
// a call.
import { EMPTY, env, expr, sym } from '../../demo/builders.js';
import type { Scenario } from '../scenario.js';

export const scenario: Scenario = {
  id: 'scn-function-name-typing',
  rules: ['T5'],
  note: '`s i n` types out as a symbol run (`sin`) — the name is not refused at its last letter.',
  seed: { envelope: env(null), caret: EMPTY },
  keys: ['s', 'i', 'n'],
  expect: { envelope: env(expr(sym('sin'))), caret: { kind: 'token', path: [0], index: 3 } },
  undoToSeed: true,
  origin: { bucket: 'bucket-6', session: 'ses-mxrglxes-0', flagSeq: 56 },
};
