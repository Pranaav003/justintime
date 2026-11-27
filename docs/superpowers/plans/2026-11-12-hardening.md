# JustInTime hardening implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development. Tasks 1, 2 and 3 can proceed independently with the interfaces below; Task 4 integrates them. Leave all changes uncommitted.

**Goal:** Close outstanding filesystem, recovery, cancellation and dependency issues and update the existing project Page with verified outcomes.

**Architecture:** Shared workspace path validation protects actual editor access and recovery targets. A deterministic first-touch workspace journal remains available across walkthroughs and host reloads. One queue covers snapshot-plus-apply and explicit recovery, while terminal lifecycle guards suppress obsolete provider work.

**Tech stack:** TypeScript, Node filesystem/path/crypto, VS Code APIs, Vitest, esbuild.

**Spec:** `/Users/irfamily/Documents/ComputerScience/Approjects/.popper/refutations/2026-11-12_fix-justintime-outstanding-workspace.json` (locked contract). Refutation report is in the sibling `reports/` directory. Complete public probe requirements are in `../.popper/evaluations/2026-11-12_fix-justintime-outstanding-workspace/required-tests.json`.

## Global constraints

- Preserve the existing uncommitted provider cleanup and the 170-test baseline. Existing branch is `cleanup/provider-chat`.
- Run commands with `PATH=/opt/homebrew/opt/node/bin:$PATH` (Node 25.5); default Node 21 is unsupported.
- No new runtime dependencies, commits, pushes or automatic revert. No snapshots are deleted on panel close/replacement.
- Scope extension-managed access to the first workspace folder. Validate symlink state freshly at I/O boundaries; do not claim an OS sandbox against an external process racing the final check/use interval.
- Recovery is explicit and workspace-wide: earliest outstanding preimage until successful Revert All; partial failures retain failed entries. Legacy random-session artifacts remain untouched.
- Actual live provider access is unavailable: installed Claude reports signed out; neither provider key is configured. Record this concrete limitation.
- Test first, capture intended RED, then minimal implementation and GREEN. Do not mutate another worker's files or spawn subagents.

## Refutation tasks and coverage

The real bridge produces `reg-resolved-r0`: all nine resolved defects retain tests, and `cov-spec_compliance`: verify the required behavior in actual host integration. The spec probe returned an informational severity outside the tool vocabulary, so it was normalized as inconclusive; its actual checks remain available, and host tests close this recorded coverage gap.

| Finding | Required regression | Owner |
| --- | --- | --- |
| R1 premature in-memory snapshot publication | Failed index commit, retry, reload and revert retain original | Task 2 |
| R2 independent stores / snapshot-apply gap | Shared store and full mutation queue across replacements/revert | Tasks 2 and 4 |
| R3 dirty preimage loss | Unsaved editor original is restored in buffer and on disk | Tasks 2 and 4 |
| R4 ignored-abort outline resolution | Cancel then resolve yields no continuation | Task 4 |
| R5 mapping cancellation reset | Cancel before listFiles resolves invokes no provider | Task 4 |
| R6 revert-before-delayed-apply | Revert waits for already-entered mutation; no later edit | Task 4 |
| R7 path component and missing-parent errors | Prefix sibling/root/..name/dangling/missing ancestors | Task 1 |
| R8 cached authorization between awaits | Retarget symlink before mutation/save/recovery is rejected | Tasks 1, 2 and 4 |
| R9 storage versus workspace authorization | Owned journal outside workspace works; tampered snapshot path fails | Task 2 |

All probe requirements (P0T1 onward) must be mapped in the final worker reports to the named unit/host test or actual validation command. Consolidate duplicate sequences into meaningful tests.

## Task 1 Shared workspace paths and editor boundary

**Files:** new `src/workspace-paths.ts` and tests; modify `src/editor-bridge.ts`; optional focused editor-boundary tests. Own no orchestrator, rollback or extension files.

**Interfaces:** Export `WorkspacePaths` with `constructor(root: string)`, `readonly root: string`, `canonicalRoot(): Promise<string>`, `resolve(relativePath: string): Promise<string>`, `validateAbsolute(absolutePath: string): Promise<string>`. Return the validated lexical absolute path so editor document identities remain stable. Export `WorkspacePathError` and `isFileNotFound(error: unknown): boolean` if useful. Other workers depend on these exact names.

- [x] Write real-temp filesystem regressions for normal descendants, legal `..name`, sibling-prefix traversal, absolute/drive/UNC/root/NUL, internal/external/dangling symlinks, missing nested destination and a retarget between accesses. Capture RED before code.
- [x] Implement lexical membership followed by fresh canonical existing target/ancestor checks. Distinguish absent components from dangling links using lstat; propagate non-missing errors; pin and recheck canonical root identity.
- [x] Make EditorBridge path resolution asynchronous and shared-guard backed for read/navigation/all mutation kinds and both rename endpoints. Recheck before WorkspaceEdit/save after awaits. Reject unsafe paths visibly; catch only true missing files.
- [x] Scope bounded findFiles to RelativePattern of selected root, derive relative names from that root, filter unsafe targets, preserve existing exclusions and 600 cap. Do not leak other roots through repo maps/search.
- [x] Run focused tests and typecheck as possible; report any cross-task missing interface without modifying another worker's file.

## Task 2 Durable workspace recovery and filesystem adapter

**Files:** `src/rollback-store.ts`, tests, `src/vscode-snapshot-fs.ts`, focused adapter tests. Own no extension/orchestrator/editor files.

**Interfaces:** Keep old RollbackStore constructor usable for existing tests. Add `static forWorkspace(storageFs: SnapshotFs, baseDir: string, workspaceRoot: string, targetFs?: SnapshotFs): Promise<RollbackStore>`; this validates root identity, derives a stable SHA-256 workspace ID, and loads before returning. Expose `runExclusive<T>(operation: () => Promise<T>): Promise<T>` for the ENTIRE snapshot(s)+apply transaction. `revertAll` enters the same queue itself; `snapshotBeforeApply` does not recursively acquire it. The extension will cache ONE store promise per workspace. `VscodeSnapshotFs()` is storage-only; `VscodeSnapshotFs(workspaceRoot)` is workspace-only with path guards and editor-aware read/restore/delete. Add atomic-write capability to SnapshotFs as needed, updating existing fake implementations.

- [x] First add failing tests for R1/R2/R9, fresh-instance recovery, repeated sessions/first preimage, partial retry, successful retirement/no-op repeat, new baseline after revert, malformed/null/tampered metadata, wrong root and snapshot path escape, I/O failure visibility and retained recovery data.
- [x] Store validated version/root/relative target paths and snapshot basenames, with unique immutable payload names. Publish index atomically before in-memory entries; failed persistence must not poison idempotence. Separate storage authorization from workspace target checks.
- [x] Keep failed recovery entries; durably retire successful entries before payload cleanup. Never silently reset a corrupt index. Surface restore/persist errors while retaining recoverable state.
- [x] Snapshot workspace targets through targetFs, whose reads prefer current editor text including unsaved content. Its writes/restores update open documents through WorkspaceEdit/save so a later save cannot resurrect generated content. Validate both disk targets and delete operations; suppress only true missing errors. Storage operations must never consult editor buffers.
- [x] Implement stable factory and shared queue. Keep legacy random-ID data untouched. Run focused tests; report red/green and exact public interfaces.

## Task 3 Dependencies and runnable isolated host harness

**Files:** `package.json`, `package-lock.json`, `vitest.config.ts` if migration requires it, `test/e2e/runTest.ts`. Own no host suite, README or application code.

- [x] Baseline audit has 30 advisories (11 moderate,15 high,4 critical); baseline npm test has 170 passing. Use that failing audit as RED for dependency cleanup.
- [x] Upgrade minimum necessary majors: paired Vitest/coverage 4.1.12 and vsce4.1.0 are verified available. Refresh compatible direct/transitive patches including DOMPurify and Zod. Run fresh audit; resolve remaining dependency paths without blanket force or incompatible overrides.
- [x] Verify typecheck, existing suite and coverage with updated toolchain; do not weaken tests or remove coverage to accommodate changes. Coordinate that other workers may be editing concurrently; only final integration runs baseline ratchet.
- [x] Fix macOS runner executable resolution: baseline downloaded VSCode1.146.0 contains Contents/MacOS/Code; test-electron3.0 incorrectly asks for Electron. Prefer supported tool update, otherwise a narrow verified fallback using runTests options.
- [x] Harness must use a disposable two-root workspace and isolated profile, and support two sequential host launches sharing that workspace/profile for fresh-host recovery. First suite phase receives `JIT_E2E_PHASE=prepare`, second `recover` (via extensionTestsEnv); the integration worker owns suite assertions. Ensure finally cleanup and failure diagnostics. Report actual workspace root fixture path and phase contract to Task 4.

## Task 4 Lifecycle, integration and final verification

**Files:** `src/orchestrator.ts`, tests, `src/extension.ts`, extension tests as needed, `test/e2e/suite/index.ts`, README, baseline count, final docs/Page. Depends on Tasks 1-3.

- [x] Add RED deferred-operation regressions for mapping/outline/hydrate/navigation/read/diff/chat/snapshot/apply and retained callbacks after cancel/dispose; hard timeout ignoring abort; double start and repeated silent disposal. Preserve legitimate state-machine interrupts.
- [x] Implement permanent cancelled/disposed fence, local operation controllers/timers, immediate abort and timer cleanup, guarded callbacks and checks after awaits before editor/UI/provider work. Dispose silently on close/replacement/deactivate; cancel emits its one idle message. Do not revive aborted controllers in withTimeout.
- [x] Queue entire snapshot(s)+apply via cached workspace store runExclusive, rechecking lifetime before queued work and mutation. Revert terminally invalidates active work and enters the same queue so entered editor mutations settle before restore. Keep snapshots for partial/late mutations.
- [x] Cache stable recovery promise per first workspace and load before writes. Both command/API Revert All work with no active panel or after a fresh host launch. Teardown invalidates pending provider factories; intentional replacement must not invalidate its own generation. Ignore stale factory errors while preserving old session on current-provider construction failure.
- [x] Host regressions: first-root-only enumeration; traversal/symlink rejection for reads/navigation/mutation/rename; dirty-buffer preimage restore; cancellation/teardown; apply twice to same file across walkthroughs; close-panel recovery; phase prepare leaves an edit, phase recover proves activation does not restore, then explicit command restores it with shared profile and no active panel.
- [x] Run npm run verify, npm run coverage, npm audit, npm run test:e2e, and git diff --check. Check actual exit codes and final test count. Keep evidence, run independent final code review and resolve concrete introduced issues test-first.
- [x] Update README and the existing JustInTime project Page with final behavior, exact checks/advisory count, workspace Revert All scope and missing live-provider prerequisite. Use a fresh Page read and guarded edits, then verify save.
