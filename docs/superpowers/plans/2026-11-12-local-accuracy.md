# Local response accuracy implementation plan

**Closeout status:** Accepted with Codex CLI 0.156.1, the existing ChatGPT login, and GPT-6 Sol at medium reasoning. The original local-model/evidence-v1 steps below are retained as historical proposals; their final disposition is reconciled at the end of this plan.

> **For agentic workers:** Use superpowers:executing-plans for this bounded inline execution. Independent probes/review are separate agents.

**Goal:** Improve prompt discipline and select a local model that passes factual, runtime, and VS Code acceptance.
**Architecture:** One private shared string appended to four existing provider-independent templates; preserve schemas, boundaries and provider behavior.
**Tech Stack:** TypeScript, Vitest, actual Ollama via OpenAI-compatible provider, VS Code.
**Spec:** `/tmp/jit-prompt-improvement-proposal.json`, locked contract `2026-11-12_improve-justintime-local-response` and actual LIGHT report under workspace `.popper/refutations/`.

## Constraints

No oracle-specific facts, model routing or global default changes; preserve dirty cleanup snapshot. Structural checks cannot establish semantic correctness. OpenAI remains explicitly deferred.

## Review focus

- Number returns versus thrown values; errors anywhere in teaching fail.
- Promise rejection versus synchronous throw and await boundaries.
- False feature premises and injected cross-file dependencies.
- Exact anchors and current target-file-only hydration.
- JSON/read-only boundaries; no claimed unobserved execution.

## Task 1: Shared evidence discipline

- [x] Freeze runtime/source oracles before production changes; nine truth checks pass.
- [x] Observe RED: original Qwen9B missing-cache answer claims empty average returns0; evidence-v1 still wrongly restricts catch to Error objects. Independent audit records failures; reject model.
- [x] Run four isolated LIGHT probes, recheck old terminal-reuse regression, normalize real report and bridge with shared-evidence-discipline composite. No blocking source-level findings.
- [x] Correct harness to hydrate only targetFiles, matching orchestrator. Add companion-file solve acceptance as extra breadth.
- [ ] Append frozen evidence-v1 rule string to four templates only, in isolated snapshot worktree. Verify resulting system strings byte-for-byte equal to experimentally tested strings.
- [ ] Run twelve frozen semantic cases and eight additional natural paraphrase/type/dependency cases against selected model; independently audit every final field, check literal anchors, full-file reads, no workspace mutations and both proposed patches at runtime.
- [ ] Run unchanged full verification suite with inference idle, review exact source delta independently.
- [ ] Integrate only prompt file after snapshot comparison, package/install/reload extension and verify installed bundle equality.
- [ ] Actual VS Code Explain/chat and Solve/Apply/revert using selected model and disposable local codebase; execute actual saved-file assertions.
- [ ] Archive evidence, feed actual outcomes to Popper, mark complete only on empirical pass. No reliability guarantee beyond tested cases.

Ruling: evidence-v1 Gemma fails a teaching claim about await timing. Keep measured RED, add one bounded generic qualifier-preservation rule (constant-only refinement; SKIP additional pipeline after reassessment). No case answers included. Require failing async case and frozen breadth GREEN, independent final-review update. The original4isolated source-level probes never established semantic accuracy.

Ruling: actual VSCode evidence-v2 Explain is factually correct but omits awaited(synchronous throw) from the four requested combinations. Add one generic case-coverage instruction (constant-only refinement; SKIP extra formal cycle). Keep exact same userprompt as RED/GREEN comparison; final suite tests new native-v3 source, no earlier-variant results counted.

Ruling: qualify the existing ban as unsolicited hypothetical examples, preserving analysis of inputs explicitly supplied in a developer question. This is a mechanical one-word clarification (SKIP); no language facts/oracle answers inserted. Final acceptance uses only frozen final-source hashes.


## Final measured acceptance — GPT-6 Sol

Local Qwen/Gemma candidates failed material facts; bounded GPT-OSS20B did not finish. User authorized a small Codex run using existing login. Luna low19/22 and medium24/25 were rejected; GPT-6 Sol medium passed25/25 frozen cases and5/5 actualUI interactions. Root verify passed562tests/typecheck/baseline/build. ActualApply passed4runtimechecks; Revert restoredoriginal10JS exacthashes and9baselinechecks. Installed/root/VSIX bundle5598a9f4ac26e881012128126a803f2345597828ba8e8842173b1b9419793f57. Detailed durable evidence ../justintime-validation-v2/FINAL_REPORT.md and codex-provider-review/. API-key path remains explicitly deferred. Source changes local/uncommitted; originaldirtycleanup preserved.

## Closeout reconciliation

The durable evidence directory is the sibling checkout directory `../justintime-validation-v2/`, relative to the JustInTime repository root.

| Original unchecked proposal | Final disposition and evidence |
| --- | --- |
| Integrate frozen evidence-v1 templates | Superseded by the later generic prompt refinements and optional Codex integration. The accepted files are frozen in `codex-sol-source-profile.json`; the README closeout rechecked all seven recorded source hashes. |
| Run the original local-model semantic matrix | Completed through the final Codex acceptance path: `codex-sol-semantic-audit.json` records 25/25 reviewed cases, no partial/failing/pending cases. The tested local candidates and Luna remain unaccepted. |
| Full automated verification and independent review | Completed: `root-verify-picker-final.log` records 562 tests in 20 files, typecheck, baseline, and builds; `codex-provider-review/support-report.json` records refutation, test-first execution, and independent source review. |
| Integrate only the prompt file, package and install | The prompt-only restriction was superseded by the authorized optional Codex provider work. `final-consistency.json` records preserved incoming changes; `codex-final-installed-manifest.json` records root/VSIX/installed bundle equality. |
| Actual VS Code Explain/chat/Solve/Apply/Revert | Completed: `actual-ui-final-semantic-audit.json` records 5/5 interactions, four passing post-Apply assertions, restored original ten JavaScript sources, and nine passing original runtime tests. |
| Archive evidence and feed outcomes to Popper | Completed: `FINAL_REPORT.md` collects final evidence; `codex-provider-review/support-report.json` records ten learned outcomes, including the picker-window outcome. Pages/archive publication was completed separately by the manager. |

Test-matrix success does not guarantee all model responses. No fresh coverage percentage is established by the final 562-test verification log. One earlier 560/561 baseline sweep had a truncated failure; its cause remains unknown despite later passing checks and twelve passing diagnostic suites. OpenAI API-key testing remains explicitly deferred.

Manager decision: preserve the current provider defaults and accepted installed artifact in this closeout. The Codex preset and blank-model fallback still select Luna; other provider defaults are unchanged. The accepted and currently selected configuration is GPT-6 Sol with medium reasoning through the existing ChatGPT login. Keep or set `justintime.model` to `gpt-6-sol` after selecting the Codex preset; reselecting it resets the model to Luna. Luna's medium-reasoning 24/25 result did not meet the acceptance bar. No default-model code change is authorized in this closeout.
