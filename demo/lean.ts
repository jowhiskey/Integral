// Lean testing page mount — DEV-ONLY, not part of the published package.
//
// The Integral editor alone on a fresh empty document: the GUI-verification
// surface for live checks, bug triage and the firefox-mcp loop. The controller
// is self-contained (caret/classify/suggest styles, tabindex, keyboard + click
// wiring), so mounting it is the whole page — no case browser, no recorder, no
// testlog instrumentation. The demo browser (`/`) stays the dogfood surface.
import { EditorController } from '../src/editor/index.js';
import { DEMO_CONTEXTUAL, demoVocabulary } from './cases.js';

const container = document.getElementById('editor');
if (!container) throw new Error('lean page: #editor container missing');

new EditorController(container, {
  vocabulary: demoVocabulary(),
  contextual: DEMO_CONTEXTUAL,
});
container.focus(); // type straight away — no chrome to click first
