# Provider cleanup implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development. Check each step as it completes.

**Goal:** Return a grounded chat answer after tool exploration reaches its budget, and remove stale build/documentation scaffolding.

**Architecture:** Reuse `answerQuestion`'s existing tools-off fallback by returning an empty result when `explore` exhausts five tool rounds. Keep output formatting in mode-specific prompts.

**Tech stack:** TypeScript, Vitest, esbuild.

**Spec:** `/Users/irfamily/Documents/ComputerScience/Approjects/.popper/refutations/2026-11-12_fix-stale-chat-answers.json` (locked contract and real LIGHT refutation).

## Global constraints

- Five exploration requests, at most one final chat completion. Early terminal prose returns directly.
- Preserve every tool result in the final completion transcript.
- Preserve solve/explain JSON validation and hydration behavior.
- No dependency upgrades, API shape changes, editor or rollback changes.
- Work in the fresh clone on `cleanup/provider-chat`; leave changes uncommitted.
- Use `PATH=/opt/homebrew/opt/node/bin:$PATH` for Node/npm commands (system Node 21 is unsupported by existing development dependencies).
- Bridge output has zero additional mandatory tasks: all four LIGHT probes passed, with no blocking findings or residual probe categories. LIGHT's raw report was faithfully adapted to the bridge summary format; both records are retained outside this repository.

## Review focus

- Fifth structured tool response containing nonempty stale prose must trigger final synthesis.
- Terminal prose on round five must return directly.
- Empty/whitespace replies must retain the existing fallback.
- Capped text-emitted calls must preserve the complete transcript and bounded requests.
- Chat must not request JSON; solve/explain walkthroughs must retain JSON prompts and response format.

## Task 1: Provider cleanup and related maintenance

**Modify:** `src/openai-provider.ts`, `src/openai-provider.test.ts`, `esbuild.mjs`, `src/plan-source.ts`, `README.md`, `test-baseline.json`.

**Interfaces:** Keep all provider signatures and `ChatMessage` shapes unchanged. `explore` remains `Promise<string>`; empty means no terminal answer was obtained.

- [x] Add a regression with five structured calls containing stale prose, followed by final prose. Assert returned final answer, exactly six requests, all five tool results (including the last), and no tools/JSON response format on the final request.
- [x] Add a chat prompt regression that the shared JSON-only instruction is absent. Add parameterized solve/explain checks for JSON shape instructions and final `json_object` format.
- [x] Run the focused tests and capture expected failures before editing production code.
- [x] Remove the shared preamble's JSON-only sentence. Remove `lastContent`; return `msg.content` for terminal messages and `''` at exhaustion. Refresh the fallback comment to reflect exhausted exploration.
- [x] Add boundary guards: four tool calls then terminal fifth reply (five requests); empty and whitespace replies (one fallback); strengthen existing early-answer and capped text-tool tests with request counts and transcript assertions.
- [x] Remove `existsSync` and the obsolete conditional webview build guard; always build both existing entry points. Correct misleading SDK bundling and session-resume/provider comments. Replace README's nonexistent separate Anthropic key command with the actual provider/key command, and document `npm ci`/`npm run verify` and Node 22.13+.
- [x] Run `npm run verify`; the baseline ratchet should update the test count. Review `git diff --check` and the final diff.
- [x] Report red/green evidence, changed files and any limitations. Do not commit, push, or spawn further agents.
