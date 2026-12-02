# Integral — AGENTS.md

## What this is
**Integral** — a standalone, isomorphic WYSIWYG math editor package: direct AST manipulation, MathML Core rendering, math.js conversion, engineering features (units, constants, variable picker). Open source, MIT, will be published to npm once stable. Consumed by host applications as a package (pnpm `link:` to the sibling checkout pre-npm) — never vendored.

## Knowledge + session rules — pointer (UNCONDITIONAL)

All owner-agent session rules and the project knowledge live in Capacities — one carrier, available on every surface (VS Code, CLI, cloud sandbox, Work):

- Read **Workflow v2 — coding sessions (Capacities era)** — object `da126380-c559-4e67-9dc1-d421f6b3a87c`, space `83516909-438f-459d-af98-3f663dd3b6fc` — at session start, before Checkpoint 0, together with the Next-up task and its linked spec objects (entry point: the Project hub page in the same space).
- The Checkpoint-0 plan lists it under the consulted specs.
- If the read fails: stop and report. Never start an ungrounded session.

## Layout
```
src/ast/        # node classes, JSON envelope (versioned, additive-only), toMathNode fold, vocabulary
src/engine/     # editing engine: ops as values, pure reducer; caret + navigation + literal typing + deletion + undo/redo — runtime-agnostic, no DOM
src/editor/     # DOM layer: MathML rendering, caret overlay, click placement, keyboard wiring; caret movement lives in src/engine — NOT plain-text input
```

## Hard rules
1. **Never edit `AGENTS.md`.** If your work warrants a change to it, note it in the task outcome. **Exception: `RULES.md` (repo root) is yours** — the agent-owned live rule file; update it per the protocol in its header (behavior rulings land there with the implementing commit).
2. **Branching is tiered.** Single-session, complete work goes **directly on `develop`** (trunk: no feature branch, no PR — commit only after the local suite is green, push only on the owner's explicit go). Multi-session or risky work goes on `feature/<name>` branches off `develop`, merged back via one PR at completion. `main` is release-only; never commit to `main`.
3. **The AST JSON format and the vocabulary interface are versioned contracts — additive-only.** `fromJSON` must validate structural invariants.
4. **No plain-text input/REPL features here** — text parsing belongs to host applications; Integral is the live WYSIWYG editor only.
5. **No consuming-project references** in code, docs, commit messages, or rationale. Negative references count as references.
6. **Isomorphic**: no DOM APIs in `src/ast` — it must run in Node and the browser. DOM/MathML lives in the editor layer.
7. **Direct AST→mathjs fold** (`toMathNode()`), never strings — no `AST → string → math.parse` anywhere.
8. **Minimal code, maximal reuse.** Every added line of code is a potential future bug — before writing a new function/method, look for an existing pattern to reuse or extend; prefer simplifying and recycling over near-duplicates; delete code your change makes redundant.

## Working environment
- **Dev environment: WSL2, Ubuntu 26.04 LTS** — Node 22, pnpm, `gh` authenticated; one path language (POSIX), LF is the OS default.
- **The working tree is LF everywhere**: root `.gitattributes` pins `* text=auto eol=lf` and `core.autocrlf=false` is set repo-locally; `tests/line-endings.test.ts` fails the suite naming any tracked file with a CR byte. Never reintroduce CRLF.
- **Scratch files never leave the worktree** — transient files live at repo-relative paths inside the worktree, deleted after use; the tree is clean of transient files at session end. Repros of engine behavior run as temporary vitest files inside the worktree, deleted after use.

## CI
`.github/workflows/ci.yml`, PR-triggered plus a nightly scheduled run of `develop` (nothing runs on pushes or doc commits). Node 22; pnpm via the `packageManager` pin; `pnpm install --frozen-lockfile` → `pnpm test` → `pnpm build`. "Green" for trunk work is the local suite (`pnpm test` + `pnpm build`), agent-verified, gating the `develop` push; the nightly run verifies after the fact. For feature-branch work the local suite is the in-session gate; PRs get the real run — check it at PR time. A red run for environmental reasons is a workflow fix on the same branch. Host applications exercise Integral through their own CI in addition.
