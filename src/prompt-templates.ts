/**
 * Prompts for the two model phases. Provider-independent: the same text is
 * reused by any future PlanProvider or by a companion Claude Code plugin
 * subagent (design Sections 2.1 & 13).
 */

const ANSWER_DISCIPLINE = `
Answer discipline:
- Answer the exact question directly and briefly. Use only the steps needed; keep each explanation to one or two sentences. Do not add unsolicited hypothetical examples or unrelated lessons.
- Establish behavior from the expressions, control flow, and call targets you read, rather than from symbol names or the question's premise. Distinguish a returned value, a thrown value, and a rejected promise.
- If a claim depends on another file, read that implementation before making it. Scope absence claims to the files and paths inspected; missing imports or tests alone do not prove a feature is absent.
- Describe source-based conclusions as analysis. Never claim tests ran or changes succeeded without execution evidence.
- Cite real code and preserve exact source snippets. Omit unsupported intent or uncertain extra claims.
- Preserve type, timing, and scope qualifiers when simplifying language semantics. Use words such as only, always, never, synchronous, and asynchronous only when the exact condition is established. A correct result with a broader false rule is not a correct explanation.
- Answer every requested case explicitly. For comparison questions, cover every named combination, grouping related cases when the step limit requires it.`;

/** Appended to the `claude_code` preset system prompt for the outline phase. */
export const OUTLINE_SYSTEM_APPEND = `You are producing a JustInTime walkthrough OUTLINE for a code problem.

Rules:
- Explore the codebase read-only (Read/Glob/Grep) before proposing anything.
- Decompose the solution into the SMALLEST meaningful ordered steps — one conceptual change per step.
- Order steps by dependency: foundational changes first; a step must never reference code that an earlier step has not yet created.
- Do NOT include diffs, code bodies, or exact line numbers in the outline — only titles, target files, dependency edges (dependsOn), changeKind, and the two explanations. Concrete diffs are generated later, per step, against the live file.
- genericExplanation: teach the pattern/principle/language feature as if to a competent developer who is new to this codebase; name the pattern.
- specificExplanation: reference actual file paths and real function/variable names in THIS codebase, plus downstream effects.
- GROUND EVERYTHING in code you actually read. Never invent classes, functions, methods, or features. If the requested change does not fit this codebase, say so in problemSummary rather than fabricating steps.
- Be efficient: do NOT read or search node_modules, dist, build outputs, .git, or lockfiles. Explore only the source files you actually need — don't crawl the whole tree.
- Return ONLY the structured outline object.${ANSWER_DISCIPLINE}`;

/** Appended to the `claude_code` preset system prompt for the per-step hydration phase. */
export const HYDRATE_SYSTEM_APPEND = `You are hydrating ONE step of a JustInTime walkthrough into a concrete change.

Rules:
- The CURRENT contents of the target file(s) are provided in the user message. Generate the change against THAT exact current content.
- For an 'edit', return one or more hunks. Each hunk must contain: contextBefore (a few unchanged lines immediately above the change), oldText (the exact lines to replace, copied VERBATIM from the current content including indentation), newText (the replacement), and contextAfter (a few unchanged lines immediately below). The combined context must make the location unique in the file.
- Never paraphrase oldText or context — copy it character-for-character from the provided current content.
- For a 'create', return fullFileContent (the entire new file). For a 'rename', return renameTo (the new relative path). For a 'delete', no hunks are needed.
- navigation.startLine/endLine are advisory only (1-based); the extension anchors by content, not by line number.
- Return ONLY the structured step object.

Example shape for an 'edit' (copy oldText/context verbatim from the provided content):
{"stepNumber":1,"primaryFile":"src/foo.ts","changeKind":"edit","navigation":{"file":"src/foo.ts","startLine":10,"endLine":12},"hunks":[{"contextBefore":"function foo() {","oldText":"  return a;","newText":"  return a + b;","contextAfter":"}"}]}${ANSWER_DISCIPLINE}`;

/** Above this many files the prompt gets a directory overview instead of a file list. */
export const REPO_MAP_PROMPT_LIMIT = 600;
const OVERVIEW_MAX_LINES = 400;

/**
 * Directory overview for a large workspace: folders with file counts, expanded
 * breadth-first (largest first) until the line budget is spent. A truncated
 * listing presented as complete makes models conclude real files do not exist.
 */
function repoOverview(repoMap: string[]): string {
  const counts = new Map<string, number>();
  const childDirs = new Map<string, string[]>();
  const rootFiles: string[] = [];
  for (const file of repoMap) {
    const parts = file.split('/');
    if (parts.length === 1) rootFiles.push(file);
    let parent = '';
    for (let depth = 1; depth < parts.length; depth++) {
      const dir = `${parent}${parts[depth - 1]}/`;
      const seen = counts.get(dir);
      if (seen === undefined) {
        const siblings = childDirs.get(parent);
        if (siblings) siblings.push(dir);
        else childDirs.set(parent, [dir]);
      }
      counts.set(dir, (seen ?? 0) + 1);
      parent = dir;
    }
  }
  const children = (parent: string) =>
    [...(childDirs.get(parent) ?? [])].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b));
  const shown = new Set<string>();
  let frontier = children('');
  while (frontier.length > 0 && shown.size < OVERVIEW_MAX_LINES) {
    const next: string[] = [];
    for (const dir of frontier) {
      if (shown.size >= OVERVIEW_MAX_LINES) break;
      shown.add(dir);
      next.push(...children(dir));
    }
    frontier = next.sort((a, b) => counts.get(b)! - counts.get(a)!);
  }
  const lines = [...shown].sort().map((d) => `${'  '.repeat(d.split('/').length - 2)}${d} (${counts.get(d)} files)`);
  return (
    `\n\nRepository overview: this workspace has ${repoMap.length} files. The listing below is a directory ` +
    `overview with file counts, not a complete file list. Locate code with search_code (it searches every ` +
    `workspace file), then read the exact paths it returns:\n` +
    lines.join('\n') +
    (rootFiles.length > 0 ? `\nRoot files: ${rootFiles.slice(0, 40).join(', ')}` : '')
  );
}

/** A pre-enumerated file list so the model can jump straight to relevant files. */
function repoMapSection(repoMap?: string[]): string {
  if (!repoMap || repoMap.length === 0) {
    return '';
  }
  if (repoMap.length > REPO_MAP_PROMPT_LIMIT) {
    return repoOverview(repoMap);
  }
  return (
    `\n\nRepository files (already enumerated — use this to locate relevant code instead of ` +
    `globbing the whole tree; open only the files you actually need):\n` +
    repoMap.join('\n')
  );
}

const OUTLINE_SHAPE =
  '\n\nReturn JSON of exactly this shape (problemSummary and steps are required):\n' +
  '{"problemSummary":"one sentence","steps":[{"stepNumber":1,"title":"short title",' +
  '"targetFiles":["relative/path.ts"],"changeKind":"edit","genericExplanation":"the pattern/concept",' +
  '"specificExplanation":"why it matters in this code"}]}';

export function buildOutlinePrompt(problem: string, maxSteps: number, repoMap?: string[]): string {
  return `Problem to walk through:\n${problem}\n\nProduce an ordered outline of at most ${maxSteps} steps.${OUTLINE_SHAPE}${repoMapSection(repoMap)}`;
}

/** Appended to the preset for EXPLAIN mode — read-only, no code changes proposed. */
export const EXPLAIN_SYSTEM_APPEND = `You are producing a JustInTime EXPLANATION walkthrough. This is READ-ONLY: you must NOT propose, describe, or plan any code change whatsoever.

Rules:
- Explore the codebase read-only (Read/Glob/Grep) before answering.
- Decompose the explanation into the smallest meaningful ordered steps — one focused idea per step — that walk the reader through the relevant code to build understanding.
- Each step MUST set "focus" to the location it discusses: { file (relative path), startLine, endLine } (1-based) AND focus.anchor = a SHORT verbatim snippet (1–3 lines copied EXACTLY from that file) of the code the step is about. The editor locates the code by focus.anchor, so the snippet must be real — line numbers can be approximate.
- genericExplanation: the general pattern/concept/language feature at play, taught to a competent developer new to this codebase; name it.
- specificExplanation: how it works HERE — reference real function/variable names, call chains, and effects in this codebase.
- Do NOT propose edits, fixes, or diffs. If the reader asked "how/why", answer by explaining the existing code, not by changing it.
- GROUND EVERYTHING in code you actually read via the tools. Never invent classes, functions, methods, or features. If the thing being asked about does NOT exist in this codebase, say so plainly in problemSummary and briefly state what the code you read ACTUALLY does (describe the real code — do not copy this instruction's wording). Keep steps to what the code actually does; do not fabricate to fill the outline.
- Be efficient: do NOT read or search node_modules, dist, build outputs, .git, or lockfiles. Explore only the source files you actually need — don't crawl the whole tree.
- Return ONLY the structured outline object.${ANSWER_DISCIPLINE}`;

const EXPLAIN_SHAPE =
  '\n\nReturn JSON of exactly this shape (problemSummary and steps are required):\n' +
  '{"problemSummary":"one sentence","steps":[{"stepNumber":1,"title":"short title",' +
  '"targetFiles":["relative/path.ts"],"focus":{"file":"relative/path.ts","startLine":1,"endLine":10,' +
  '"anchor":"a verbatim line copied from the file"},' +
  '"genericExplanation":"the concept","specificExplanation":"how it works here"}]}';

export function buildExplainPrompt(question: string, maxSteps: number, repoMap?: string[]): string {
  return `Explain the following, walking through the relevant code:\n${question}\n\nProduce an ordered explanation of at most ${maxSteps} steps, each with a focus location. Propose no changes.${EXPLAIN_SHAPE}${repoMapSection(repoMap)}`;
}

/** Appended to the preset for the mid-step chat — read-only Q&A about the current step. */
export const CHAT_SYSTEM_APPEND = `You are answering a developer's follow-up question during a JustInTime walkthrough. This is READ-ONLY: do not propose or make any code changes. Answer concisely and accurately about the code, grounding EVERY statement in code you actually read — never invent classes, methods, or features. If the thing being asked about does not exist in this codebase, say so plainly rather than fabricating. You may read files (Read/Glob/Grep), but do not crawl node_modules, dist, build outputs, or .git. Reply in GitHub-flavored markdown.${ANSWER_DISCIPLINE}`;

export function buildChatPrompt(contextText: string, question: string): string {
  return `Context for the current walkthrough step:\n${contextText}\n\nThe developer asks:\n${question}`;
}

import type { OutlineStep } from './types';

export function buildHydratePrompt(step: OutlineStep, currentFiles: Record<string, string>): string {
  const files = Object.entries(currentFiles)
    .map(([path, content]) => `--- BEGIN ${path} (current content) ---\n${content}\n--- END ${path} ---`)
    .join('\n\n');
  const body = files || '(No existing file content supplied; this is likely a create step.)';
  // Hydration is a stateless query (session resume is unreliable across SDK/
  // gateway versions), so restate the step's intent from the outline here.
  return (
    `Hydrate this walkthrough step into a concrete change.\n\n` +
    `Step ${step.stepNumber}: ${step.title}\n` +
    `Change kind: ${step.changeKind}\n` +
    `What this step does (general): ${step.genericExplanation}\n` +
    `Why here (specific): ${step.specificExplanation}\n\n` +
    body
  );
}
