# Reuse grounded outline implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development; only assigned task, no recursive workflow or subagents.

**Goal:** Reuse a schema-valid grounded terminal outline instead of regenerating it and risking malformed replacement output.

**Architecture:** `produceOutline` captures `explore`'s terminal content outside the parsing catch. Existing `extractJson` and `parseOutlinePayload` validate it; only parse/schema failure falls through to the current `completeJson` retry path. Return metadata is unchanged.

**Tech stack:** Existing TypeScript/Zod/Vitest.

**Spec:** `/Users/irfamily/Documents/ComputerScience/Approjects/.popper/refutations/2026-11-12_reuse-valid-grounded-terminal.json`

**Bridge:** `/Users/irfamily/Documents/ComputerScience/Approjects/justintime-validation-evidence/jit-reuse-outline-bridge-plan.json`; real light verdicts normalized explicitly to summary format. Four passing probes, no blockers. Implement task plus all probe coverage below.

## Global constraints

- Modify only `src/openai-provider.ts` and `src/openai-provider.test.ts`. No dependencies/settings/protocols, commits or pushes.
- Await `explore` outside the parsing catch. Evidence/callback/network/cancellation failures must propagate, not trigger formatting fallbacks.
- Reuse only output accepted by the existing extractor and outline parser. Plain/fenced/prose-wrapped JSON follow current extraction rules.
- Preserve `completeJson` format and correction retry for malformed/prose/wrong-schema/null/whitespace terminal content or empty cap sentinel.
- Preserve mode/session metadata, five-round grounding gate, full final transcript at cap, and hydration/chat behavior.

## Review focus

- Schema-valid terminal results must not cause a third, potentially malformed answer.
- Syntactically valid JSON with wrong shape must still be rejected and synthesized.
- An empty cap sentinel needs final synthesis with all tool results.
- Valid-looking but ungrounded plans cannot bypass evidence enforcement.
- Callback, fetch, and cancellation errors are not parsing failures.

### Task 1: Reuse validated terminal outline

**Files:** Provider and provider test file only.

**Interfaces:** Existing `produceOutline(problem, ctx): Promise<WalkthroughOutline>`; existing parser/extractor; no helper API changes needed.

- [x] Add failing tests for grounded successful read → valid terminal outline, with no extra fetch or response_format call. Parameterize solve/explain and plain/fenced/prose-wrapped JSON; verify original content and mode/session metadata. Include a queued malformed next reply to reproduce the real portability failure.
- [x] Add/retain invalid terminal JSON, wrong schema, null, whitespace and prose fallback tests including formatted correction retry. Existing five-round grounded cap transcript, no-evidence valid-looking outline rejection, callback/fetch rejection and cancellation must stay covered; add missing behavioral tests if needed.
- [x] Run focused tests with `PATH=/opt/homebrew/bin:$PATH npm test -- src/openai-provider.test.ts` and capture RED before implementation.
- [x] Implement smallest local parse-first flow using a typed payload. Preserve formatted fallback unchanged and keep explore outside catch.
- [x] Run focused tests and full `PATH=/opt/homebrew/bin:$PATH npm run verify` to GREEN. Restore automatic baseline ratchet afterward; parent integrates final metadata.
- [x] Self-review against `/tmp/jit-provider-before-reuse.ts` and `/tmp/jit-provider-test-before-reuse.ts`. Report red/green commands/counts, exact delta, requirement→test mapping, concerns in `/tmp/jit-reuse-outline-implementation-report.json`. No commits/push.
