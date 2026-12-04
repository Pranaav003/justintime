# Baseline failure diagnostics closeout

**Goal:** Preserve failed Vitest assertion/suite details in the baseline checker. The earlier unexplained 560/561 run remains unexplained; this fix only prevents future diagnostic loss.

**Scope:** `scripts/check-baseline.mjs`, isolated CLI regressions in `src/check-baseline.test.ts`, and the actual passing-count ratchet. No provider/default changes, installs, builds, live model calls, installed-artifact changes, commits, or publication.

**Spec and refutation:** Locked LIGHT contract `2026-11-13_fix-lost-truncated-baseline`; raw record under workspace `.popper/refutations/`. Four isolated probes passed. The logical probe reproduced long-diagnostic truncation. The real LIGHT record was explicitly normalized for the SuperPoppers bridge; raw probes, normalization and derived regression task are retained in `../justintime-validation-v2/worker-closeout/` relative to the repository root.

**Architecture:** Keep the exact `npx vitest run --reporter=json` shell invocation. Capture stdout/stderr, parse usable reporter output, print full available assertion/suite details, and reject unsuccessful processes before ratcheting. Keep the existing finite capture buffer and success/regression behavior. Use `spawnSync` with `shell: true`: unlike `execSync`, it retains stderr even for a successful process that emits malformed reporter output. The assumption probe independently checked this refinement against local Node internals. Failure branches return from a private entry routine with `process.exitCode = 1`, allowing piped diagnostics to drain before Node exits.

**Review focus:** Nonzero exit despite green-looking counts; suite-only failures; empty/malformed/unusable JSON; long diagnostic tails; unchanged baseline bytes on failure; Windows-compatible test fixture; performance metadata retained on growth.

## Task 1 — Inline test-first execution

- [x] Write actual-script fixture regressions with fake `npx`/`npx.cmd` in a disposable directory. Cover long/multiple failure messages and title fallback, suite errors with zero failed assertions, nonzero-green reports, empty/malformed/unusable JSON, capture overflow, held/growth/reduced ratchets, and exact invocation.
- [x] Observe RED against the original script, then implement only capture/parse/report changes and run the focused suite to GREEN. Initial RED: 8 failed / 5 passed. Independent review reproduced a second pipe-drain truncation path; 500 KB assertion and stderr regressions each failed before the exit handling fix. Final focused suite: 15 passed.
- [x] Run typecheck, complete unit suite and actual baseline command without rebuilding/reinstalling. `npm test`: 577 tests / 21 files pass; baseline ratchets to 577; performance targets unchanged.
- [x] Independently review the closeout delta and address the pipe-drain finding test-first. Verify incoming source and installed/VSIX byte preservation, record learning outcomes, and save `WORKER_HANDOFF.md`; exact receipts are retained in `../justintime-validation-v2/worker-closeout/`.

**Execution:** Existing dirty cleanup branch is the authorized workspace. Preserve all incoming changes; review against the worker's before snapshot rather than HEAD. No competing default workflow or new chat.

**Manager-approved final check:** Fresh independent review of the exitCode/return correction passed specification and code quality with no actionable findings. The reviewer independently preserved a complete 500 KB assertion plus 100 KB stderr from an unsuccessful hermetic child, with failure status and unchanged baseline bytes. Fresh typecheck and full suite passed (577 tests / 21 files); the actual baseline held at 577. Receipts: `worker-closeout/manager-approved/{independent-review.md,typecheck.log,full-tests.log,baseline.log}` under the sibling validation directory. No runtime implementation, provider defaults, installed artifact, dependency, UI, or publishing changes were made in this approval follow-up. The historical 560/561 cause remains unknown.
