# Full-file grounding implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development. Do only this assigned task, without recursive workflow or subagents.

**Goal:** Require full-file evidence before accepting an editor repository explanation.

**Architecture:** Strengthen the existing local evidence flag in `explore`: a search can unlock only when no read callback exists. File reads still unlock after successful awaited resolution. Corrective guidance requests the available required tool.

**Tech stack:** Existing TypeScript/Vitest provider.

**Spec:** `/Users/irfamily/Documents/ComputerScience/Approjects/.popper/refutations/2026-11-12_require-full-file-evidence.json`

**Bridge:** `/Users/irfamily/Documents/ComputerScience/Approjects/justintime-validation-evidence/jit-full-read-bridge-plan.json`; real light verdicts normalized explicitly to the bridge summary format. Four passing probes; no reported blockers. Implement task plus every probe test below.

## Global constraints

- Modify only `src/openai-provider.ts` and `src/openai-provider.test.ts`; no new dependencies/settings/protocols. Do not commit or push.
- Keep five exploration requests maximum, per-invocation evidence, native/text tool support, complete transcript at grounded cap, callback errors/abort, and successful empty-string reads.
- If `ctx.readFile` exists, positive search snippets cannot establish evidence. Require a successful nonundefined read.
- Search-only/no-callback clients preserve existing behavior. Corrective guidance requests `read_files` when read callback exists, otherwise `search_code`; do not tell search-only clients to use an unavailable read callback.

## Review focus

- Both callbacks, search hits then invented terminal prose: continue requiring tools; discard invented prose.
- Both callbacks, five valid searches without a read: reject before final synthesis.
- Both callbacks, search then empty-file read: allow success.
- Search-only clients: positive results still allow success; negative results remain gated.
- Native/text tools, outline/chat both use the shared rule; keep old cancellation/transcript regressions.

### Task 1: Require a read when reading is available

**Files:** Existing provider and provider test file only.

**Interfaces:** No public signature changes. Existing private `explore` gate remains responsible.

- [x] Write failing regression tests for outline/chat and native/text tool calls: positive search then terminal invented answer with both callbacks must not bypass actual reading. A later real read recovers; rejected answer is absent from transcript and corrective prompt names `read_files`.
- [x] Write a failure test for five valid searches with both callbacks; exactly five requests, no synthesis. Add search plus undefined read still blocked, search plus empty read allowed, and search-only corrective guidance names `search_code`. Reuse existing coverage where it proves the exact obligation.
- [x] Run focused tests with `PATH=/opt/homebrew/bin:$PATH npm test -- src/openai-provider.test.ts`; capture RED before code edits.
- [x] Add the smallest conditional to search evidence and conditional corrective text. Preserve all other behavior.
- [x] Run focused tests and full `PATH=/opt/homebrew/bin:$PATH npm run verify` to GREEN. Restore verify's automatic baseline ratchet afterward if outside the two-file delivery; parent owns integration metadata.
- [x] Review own delta against `/tmp/jit-provider-after-gate.ts` and `/tmp/jit-provider-test-after-gate.ts`. Report exact changes, red/green evidence, test names mapping every obligation, and concerns in `/tmp/jit-full-read-implementation-report.json`. No commits/push.
