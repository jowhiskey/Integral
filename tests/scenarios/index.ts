// The pinned scenarios. Explicit imports, one file per fixed bug — a new entry
// is one line here plus its own file, and the diff is reviewable on its own.
//
// Drafts live in `drafts/` and are NOT listed here: they assert the recorded
// pre-fix state (a tripwire) and run under their own command until they are
// frozen into a pinned scenario.
import type { Scenario } from '../scenario.js';
import { scenario as assignFromRow } from './scn-assign-from-row.js';
import { scenario as denSlotUnwrapPromotes } from './scn-den-slot-unwrap-promotes.js';
import { scenario as functionAfterCallGap } from './scn-function-after-call-gap.js';
import { scenario as functionCloseFencesAtCaret } from './scn-function-close-fences-at-caret.js';
import { scenario as functionCloseFencesCommas } from './scn-function-close-fences-commas.js';
import { scenario as functionCloseFencesSpan } from './scn-function-close-fences-span.js';
import { scenario as functionGlyphDeathCall } from './scn-function-glyph-death-call.js';
import { scenario as functionNameCompletion } from './scn-function-name-completion.js';
import { scenario as functionNameTyping } from './scn-function-name-typing.js';
import { scenario as functionOpenAdoptsClose } from './scn-function-open-adopts-close.js';
import { scenario as functionOpenContentRight } from './scn-function-open-content-right.js';
import { scenario as functionOpenEmpty } from './scn-function-open-empty.js';
import { scenario as functionOpenSeamBackspace } from './scn-function-open-seam-backspace.js';
import { scenario as functionOpenSeamWalk } from './scn-function-open-seam-walk.js';
import { scenario as functionRefenceClosedCall } from './scn-function-refence-closed-call.js';
import { scenario as functionRefenceClosedTail } from './scn-function-refence-closed-tail.js';
import { scenario as functionFenceSpanSplit } from './scn-function-fence-span-split.js';
import { scenario as functionRefenceAdoptsClose } from './scn-function-refence-adopts-close.js';
import { scenario as functionConvertHeadAuthored } from './scn-function-convert-head-authored.js';
import { scenario as functionRefenceNestedArg } from './scn-function-refence-nested-arg.js';
import { scenario as functionTypedArgument } from './scn-function-typed-argument.js';
import { scenario as functionUnfenceArgCell } from './scn-function-unfence-arg-cell.js';
import { scenario as functionCloseBareRoot } from './scn-function-close-bare-root.js';
import { scenario as functionOpenCommaSilent } from './scn-function-open-comma-silent.js';
import { scenario as functionUnfenceArgsSeam } from './scn-function-unfence-args-seam.js';
import { scenario as functionUnfenceRootClose } from './scn-function-unfence-root-close.js';
import { scenario as functionUnfenceAppendRefence } from './scn-function-unfence-append-refence.js';
import { scenario as functionUnfenceAdoptsClose } from './scn-function-unfence-adopts-close.js';
import { scenario as functionUnfenceBackspace } from './scn-function-unfence-backspace.js';
import { scenario as functionUnfenceCommas } from './scn-function-unfence-commas.js';
import { scenario as functionUnfenceCommasRefence } from './scn-function-unfence-commas-refence.js';
import { scenario as functionUnfenceDelete } from './scn-function-unfence-delete.js';
import { scenario as functionUnfenceEmpty } from './scn-function-unfence-empty.js';
import { scenario as functionUnfenceRefenceSpan } from './scn-function-unfence-refence-span.js';
import { scenario as functionUnfenceSlot } from './scn-function-unfence-slot.js';
import { scenario as glyphBeforeStructure } from './scn-glyph-before-structure.js';
import { scenario as glyphBorderExit } from './scn-glyph-border-exit.js';
import { scenario as glyphCrossSeam } from './scn-glyph-cross-seam.js';
import { scenario as numberSplitGap } from './scn-number-split-gap.js';
import { scenario as glyphCellDeleteBondsUnits } from './scn-glyph-cell-delete-bonds-units.js';
import { scenario as glyphCrossSubFlank } from './scn-glyph-cross-sub-flank.js';
import { scenario as glyphStationCloseParen } from './scn-glyph-station-close-paren.js';
import { scenario as powBaseInnerStation } from './scn-pow-base-inner-station.js';
import { scenario as powEndSingleStation } from './scn-pow-end-single-station.js';
import { scenario as structureKeyOperatorSeam } from './scn-structure-key-operator-seam.js';
import { scenario as rowValuedUnitLabelDeath } from './scn-row-valued-unit-label-death.js';
import { scenario as valuelessUnitNoValueSlot } from './scn-valueless-unit-no-value-slot.js';
import { scenario as trailingOperator } from './scn-trailing-operator.js';

export const SCENARIOS: readonly Scenario[] = [
  trailingOperator,
  numberSplitGap,
  assignFromRow,
  functionNameTyping,
  functionOpenEmpty,
  functionOpenContentRight,
  functionAfterCallGap,
  functionOpenAdoptsClose,
  functionOpenSeamWalk,
  functionOpenSeamBackspace,
  functionCloseFencesSpan,
  functionCloseFencesAtCaret,
  functionCloseFencesCommas,
  functionRefenceClosedCall,
  functionRefenceClosedTail,
  functionRefenceAdoptsClose,
  functionFenceSpanSplit,
  functionConvertHeadAuthored,
  functionRefenceNestedArg,
  functionNameCompletion,
  functionGlyphDeathCall,
  functionTypedArgument,
  functionUnfenceAppendRefence,
  functionUnfenceArgCell,
  functionCloseBareRoot,
  functionOpenCommaSilent,
  functionUnfenceArgsSeam,
  functionUnfenceRootClose,
  functionUnfenceAdoptsClose,
  functionUnfenceBackspace,
  functionUnfenceCommas,
  functionUnfenceCommasRefence,
  functionUnfenceDelete,
  functionUnfenceEmpty,
  functionUnfenceRefenceSpan,
  functionUnfenceSlot,
  glyphCrossSeam,
  glyphBeforeStructure,
  glyphBorderExit,
  structureKeyOperatorSeam,
  denSlotUnwrapPromotes,
  glyphStationCloseParen,
  glyphCrossSubFlank,
  powBaseInnerStation,
  powEndSingleStation,
  rowValuedUnitLabelDeath,
  valuelessUnitNoValueSlot,
  glyphCellDeleteBondsUnits,
];
