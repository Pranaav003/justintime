# JustInTime engineering notes

Internal notes for people working on the extension. The user-facing guide is the [README](../README.md).

## How a walkthrough runs

1. **Outline first.** Your selected provider analyzes your codebase read-only and returns a lightweight, dependency-ordered plan — shown immediately.
2. **Lazy hydration.** Just before each step, JustInTime asks the provider for that step's concrete diff *against the current file state*, anchored by surrounding context rather than fragile line numbers. Anchors are validated before applying, so line-number drift or an earlier step's edits do not silently retarget a change — the "just in time" in the name.
3. **Gated apply.** Each change is a gate: navigate → explain (twice) → diff → **Apply & Next** / **Skip** / **Pause**. Each file’s first preimage is durably snapshotted before applying, for an explicit **Revert All**.

## Providers: internals

OpenAI-compatible and Codex providers obtain source through VS Code read/search callbacks. Codex uses fresh read-only CLI completions with native commands and integrations disabled; the extension executes its file requests. Solve still waits for **Apply & Next**.

The Codex preset and blank-model fallback use the accepted **`gpt-6-sol` with medium reasoning**. Missing, empty, or whitespace-only Codex model settings use Sol; deliberate nonblank model overrides are preserved. Luna's medium-reasoning result of **24/25** did not meet the acceptance bar; Luna and the tested local models remain unaccepted. The overall default provider and other provider defaults are unchanged.

Switching from another provider to Codex CLI selects the Sol preset. Reselecting Codex preserves the effective model setting and its configuration scope. To explicitly pin the accepted model, add or update this entry in VS Code Settings (JSON), preserving your other settings:

```json
{
  "justintime.model": "gpt-6-sol"
}
```

A deliberate workspace model setting takes precedence over the user setting. To return to the accepted default while already using Codex, clear the effective model setting or set it to `gpt-6-sol`; reselecting Codex leaves that setting intact. The adapter fixes reasoning effort at medium; no separate reasoning setting or API key is needed for this path.

Tested Codex setup: macOS or Linux, Codex CLI `0.156.1`, signed in through ChatGPT. If discovery fails, set the machine-level `justintime.codexExecutable` to an absolute path; workspace overrides are ignored.

### Large-repo grounding

Providers without native file tools (OpenAI-compatible and Codex) used to see a 600-file sample of the workspace, and their code search covered only that sample. On the 21k-file VS Code repo this meant Codex covered about 6% of the key facts in blind-graded Explain answers. Listing and search now cover the whole workspace, and above 600 files the prompt shows a directory overview instead of a pretend-complete list. Codex rose to 65% key-fact recall on the same frozen questions (Claude: 94%). Full method and numbers: [2026-11-25 explain-accuracy report](superpowers/plans/2026-11-25-explain-accuracy.md).

### Solve anchors

Models often drop comment lines when they quote the context around a change. A hunk whose `oldText` occurs exactly once in the file now anchors on that text even when the quoted context skips lines (`src/anchor.ts`, commit `da9fd64`).

### Setup problems

`src/friendly-errors.ts` turns Claude failures a user can fix (CLI missing, signed out, out of usage) into a `SetupProblemError` with a plain message. `src/claude-locate.ts` finds `claude` on PATH and in the usual install folders; if it is missing, the provider is never built. The extension shows these with a **Choose Provider** button (and **Install Claude Code** when the CLI is missing). Classification uses the SDK's assistant `error` field and the result text (`is_error` results arrive with subtype `success`).

## Walkthrough panel

The panel follows VS Code's fonts and theme colors, including light, dark, and high-contrast themes. Numbered step buttons show progress and let you review prepared steps with the keyboard. Explanations, file locations, and the proposed change have separate sections; long code scrolls within its own region.

Follow-up questions have a labelled field and an explicit Send button. Drafts stay with their step when you review another step and return. Explain and review remain read-only; Solve requires **Apply & Next** for each change. A submitted action stays disabled until the next state arrives. If a step fails or conflicts, the panel shows the reason and directs you to start a new walkthrough rather than offering an unsupported retry.

The interface refresh uses [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) guidance adapted to a native VS Code panel.

## Workspace recovery and cancellation

Editor operations, repository maps, provider read/search callbacks, and recovery targets use the **first workspace folder**. Paths are revalidated at I/O boundaries, including symlink targets; outside targets are rejected. These checks do not provide an operating-system sandbox against an external process racing the final filesystem check.

**Revert All is workspace-wide.** It restores the earliest outstanding preimage of each file across successive walkthroughs, even after the panel closes or VS Code restarts. Starting the extension never automatically restores files. Recovery uses the same serialized queue as snapshot-plus-apply, so an already-entered edit settles before recovery runs. Failed restores remain available for retry; successfully restored entries retire. Legacy session snapshot directories are left untouched.

Snapshots capture unsaved editor text when present. Revert restores that text into open documents and saves it to disk, preserving the user's pre-change text and preventing a later save from bringing generated text back.

Cancel permanently ends the current walkthrough. Closing/replacing its panel or deactivating the extension aborts pending provider work silently; late answers, progress, and retained read/search callbacks cannot continue the old walkthrough. An editor mutation already underway remains recoverable. Pause and review remain reversible within a live walkthrough.

## Development

Use Node.js 22.13+ within the 22.x line, or Node.js 24 or newer, for the development dependencies.

```bash
npm ci              # install locked dependencies
npm run verify      # typecheck, tests, baseline ratchet, and both bundles
npm test            # unit + integration (vitest)
npm run build       # esbuild -> dist/
npm run test:e2e     # two isolated VS Code hosts: walkthroughs then explicit recovery
npm run coverage    # V8 coverage under the paired Vitest toolchain
npm audit           # complete dependency advisory check
npm run smoke       # real-Claude provider check (needs ANTHROPIC_API_KEY)
```

The E2E runner copies the fixture into a disposable two-root workspace and uses an isolated profile. It launches a prepare host and a fresh recovery host with shared recovery storage, then removes temporary workspace/profile artifacts in `finally`. Tests cover first-root scope, traversal/symlink rejection, dirty buffers, cancellation, panel closure, repeated edits, and explicit recovery after restart. The runner uses the current `@vscode/test-electron` macOS `Code` executable resolver. A display and a downloadable VS Code build are required.

Development dependencies use paired Vitest/coverage 4.1.12. The narrow `minimatch` override is scoped to `@vscode/vsce`; it was checked against packaging glob cases and a dependency-inclusive VSIX build. Project `.npmrc` enables peer dependency resolution so `npm ci` includes the SDK's required peers.

Press **F5** ("Run JustInTime Extension") to try it in a dev Extension Host.

## Packaging and release

See [PUBLISHING.md](PUBLISHING.md). `.vscodeignore` keeps sources, tests, `docs/`, `eval/`, `scripts/` and the bundled Claude Agent SDK platform binaries out of the VSIX; JustInTime uses the user's installed `claude` instead.

## Validation history

At 1.0.0, `npm run verify` passes **669 tests across 25 files**, plus TypeScript checking, the baseline ratchet and both bundles. The older provider evidence below is kept for history.

The accepted provider run used **Codex CLI 0.156.1 with the existing ChatGPT login, GPT-6 Sol, and medium reasoning**. That `npm run verify` passed **562 automated tests across 20 test files**, TypeScript checking, the baseline check, and both bundles. Independent semantic audits passed **25/25 frozen accuracy cases** and **5/5 actual installed VS Code interactions**: Explain, promise-identity chat, numeric exception chat, Solve/Apply, and Revert.

Actual Apply changed only the proposed fixture file and passed all four runtime assertions. Revert restored all ten original JavaScript filenames and hashes, and all nine original runtime tests passed. The accepted root, VSIX, and installed extension bundles were byte-identical. The extension source remains local and uncommitted; the VSIX is installed locally and has not been published to the Marketplace. See the [acceptance record](superpowers/plans/2026-11-12-local-accuracy.md) for the final report and evidence locations.

These results cover the tested source and inputs; test-matrix success does not guarantee every model response. Local models and Luna remain unaccepted. OpenAI API-key testing is explicitly deferred; the accepted Codex path uses the existing ChatGPT login without an API key.
