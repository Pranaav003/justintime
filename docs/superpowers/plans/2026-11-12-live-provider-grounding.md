# Live provider grounding implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development; do only the assigned task without recursively starting SuperPoppers.

**Goal:** Stop accepting repository answers from a model that never retrieved workspace evidence.

**Architecture:** Track evidence locally within `OpenAICompatibleProvider.explore`, using successful awaited read/search callback results. Retry ignored tools within the existing five-round budget, then fail clearly instead of synthesizing ungrounded output. Keep existing native/text tool behavior and grounded final synthesis.

**Tech stack:** TypeScript, Vitest, existing injectable fetch.

**Spec:** `/Users/irfamily/Documents/ComputerScience/Approjects/.popper/refutations/2026-11-12_prevent-openai-compatible-provider.json`

**Bridge:** `/Users/irfamily/Documents/ComputerScience/Approjects/justintime-validation-evidence/jit-grounding-bridge-plan.json`, derived from the real light verdict record using the documented bridge API. The light runtime's raw record was explicitly normalized to bridge-summary shape; it reported four passing probes and no design defects/gaps. Required probe tests below supplement the bridge's implementation task.

## Global constraints

- Change only `src/openai-provider.ts` and `src/openai-provider.test.ts` in this task. Do not commit the preexisting cleanup snapshot or push anything.
- No new dependencies, settings, protocols, or credentials.
- Keep `MAX_TOOL_ROUNDS = 5`; bounded corrective retries share that budget.
- Keep no-callback contexts compatible.
- Require successful actual evidence when either callback exists: nonundefined read (empty string counts) or nonblank search result excluding the editor's `(no matches for ...)` sentinel. Invalid arguments, unavailable callbacks, unknown tools, missing/ambiguous files, and failed callbacks never count.
- Discard ungrounded terminal prose instead of preserving invented code in the transcript. A successful fifth-round tool still reaches existing final synthesis with every tool result. Chat remains free text; outline uses JSON.
- Keep evidence local to each invocation, including concurrent calls. Propagate callback errors and cancellation; check the signal after awaited callbacks before accepting their evidence.

## Review focus

- False evidence from invalid tool inputs/results: parameterized failures must remain bounded.
- Empty source file is a valid successful read: success regression.
- Tool budget ends on successful fifth read: full transcript reaches final synthesis.
- Sequential/concurrent calls on one instance: no evidence leakage.
- Callback rejects or signal aborts while a callback resolves: error reaches caller without synthesis.

### Task 1: Implement bounded evidence gate

**Files:** Modify `src/openai-provider.ts`; test `src/openai-provider.test.ts`.

**Interfaces:** Preserve `produceOutline`, `answerQuestion`, and `RepoContext` signatures. `explore` remains private and returns terminal content or empty sentinel for grounded budget exhaustion; it rejects when an editor context remains ungrounded.

- [x] Write failing tests for both outline and chat that receive five ignored-tool replies with real callbacks; assert rejection, exactly five requests, no final JSON/synthesis request, and `required` until evidence.
- [x] Add a recovery test: ignored invented answer, then successful actual read, then completion; assert correct result and invented answer absent from later transcript.
- [x] Add false-evidence cases for missing/ambiguous read paths, malformed/null tool arguments, empty paths/query, unknown tool, unavailable callback, blank/no-match search. Assert bounded failure or later real-read recovery. Update three old permissive tests to assert recovery/failure without dropping their tool-result checks.
- [x] Add successful empty-file read, real search, native/text tools, fifth-round grounded synthesis, evidence reset/concurrent isolation, callback rejection/abort, and no-callback compatibility coverage. Retain existing stale-answer and chat/JSON regressions.
- [x] Run `PATH=/opt/homebrew/bin:$PATH npm test -- src/openai-provider.test.ts`, capture expected failing behavior before implementation.
- [x] Implement the smallest evidence gate in `explore`, preserving tool serving helpers where practical. Retry without admitting invented answer text. Provide a clear error telling the user the model did not read/search workspace code and to try a more capable tool-using model.
- [x] Run focused tests, then `PATH=/opt/homebrew/bin:$PATH npm run verify`; both must pass.
- [x] Self-review the delta against `/tmp/jit-provider-before.ts` and `/tmp/jit-provider-test-before.ts`. Write `/tmp/jit-grounding-implementation-report.json` with red/green commands/results, test names for every probe obligation, remaining concerns, and exact changed-file list. Do not commit or push.
