import type { PlanProvider, RepoContext, SessionCtx, FileState } from './plan-source';
import type { WalkthroughOutline, OutlinePayload, OutlineStep, HydratedStep } from './types';
import { parseOutlinePayload, parseHydratedStep } from './schema';
import {
  OUTLINE_SYSTEM_APPEND,
  HYDRATE_SYSTEM_APPEND,
  EXPLAIN_SYSTEM_APPEND,
  CHAT_SYSTEM_APPEND,
  buildOutlinePrompt,
  buildExplainPrompt,
  buildHydratePrompt,
  buildChatPrompt,
} from './prompt-templates';

/**
 * A PlanProvider for any OpenAI-compatible /chat/completions endpoint
 * (OpenAI, Ollama's /v1, vLLM, LM Studio, custom gateways). Unlike the Claude
 * Agent SDK, these have no built-in codebase tools, so exploration is done via
 * a `read_files` tool loop: the model requests files, we serve their contents.
 *
 * Structured output uses response_format json_object + zod validation with one
 * retry (the most portable option across backends). `fetch` is injectable for
 * hermetic tests.
 */

export type FetchFn = typeof fetch;

export interface OpenAIProviderConfig {
  /** Base URL including the version segment, e.g. https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Human label for error messages (e.g. "OpenAI", "Ollama"). */
  label?: string;
  maxSteps?: number;
  /** Exploration rounds before tools-off synthesis (default 5). */
  maxToolRounds?: number;
  /** Characters of one file served per read before an explicit truncation marker (default 20,000). */
  maxFileChars?: number;
  /** Undefined keeps legacy zero; null leaves sampling to the endpoint. */
  temperature?: number | null;
  fetchFn?: FetchFn;
  /** Structured logger forwarded from the extension (timestamp/level/type). */
  log?: (level: 'error' | 'warn' | 'info', message: string, error?: unknown) => void;
}

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  reasoning?: string;
  reasoning_content?: string;
}

const READ_FILES_TOOL = {
  type: 'function',
  function: {
    name: 'read_files',
    description:
      'Read specific workspace-relative files. Long files are truncated with a marker; append a 1-based ' +
      'line range ("path/to/file.ts:400-600") to read a specific region, e.g. around a search_code hit.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative file paths, optionally suffixed with :start-end lines.' },
      },
      required: ['paths'],
    },
  },
};

const SEARCH_CODE_TOOL = {
  type: 'function',
  function: {
    name: 'search_code',
    description:
      'Search every workspace file for a keyword or JS regex and get ranked file:line results (declarations first). ' +
      'Use this to FIND relevant code before reading it (e.g. exception handling: search "except|raise|Error").',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'A keyword or JavaScript regex.' } },
      required: ['query'],
    },
  },
};

const TOOLS = [SEARCH_CODE_TOOL, READ_FILES_TOOL];

const TOOL_PREAMBLE =
  'You are working through a VS Code extension and CANNOT browse the repository directly. ' +
  'To FIND relevant code, call search_code with a keyword or regex (e.g. for exception handling, ' +
  'search "except|raise|Error"); then call read_files to read the matching files (add ":start-end" to read the ' +
  'lines around a hit in a long file). Request paths ' +
  'EXACTLY as they appear in the file list or search results — do not invent paths, and never ' +
  'describe code you have not actually read. Ground every statement in the file contents you fetched.';

const DEFAULT_MAX_TOOL_ROUNDS = 5;
const MAX_FILES_PER_CALL = 15;
const DEFAULT_MAX_FILE_CHARS = 20_000;
const DEFAULT_RANGE_LINES = 200;
const NOT_FOUND_LIST_LIMIT = 60;

/** Split an optional ":start-end" (or "#Lstart-Lend") line range off a requested path. */
export function parseReadRequest(requested: string): { path: string; start?: number; end?: number } {
  const m = /^(.+?)(?::|#L)(\d+)(?:-L?(\d+))?$/.exec(requested);
  if (!m) return { path: requested };
  const start = Math.max(1, Number(m[2]));
  const end = m[3] !== undefined ? Math.max(start, Number(m[3])) : start + DEFAULT_RANGE_LINES - 1;
  return { path: m[1]!, start, end };
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const slice = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
  return JSON.parse(slice);
}

const KNOWN_TOOL_NAMES = TOOLS.map((t) => t.function.name);

/**
 * Weak local models often emit a tool call as JSON *text* in `content`
 * (e.g. `{"name":"search_code","arguments":{"query":"x"}}`) instead of the
 * structured `tool_calls` array. Recognize that shape so we execute the tool
 * and ground the answer, rather than handing the raw JSON back to the user.
 */
export function detectTextToolCall(content: string): ToolCall | undefined {
  if (!content || !content.includes('{')) {
    return undefined;
  }
  let obj: unknown;
  try {
    obj = extractJson(content);
  } catch {
    return undefined;
  }
  if (!obj || typeof obj !== 'object') {
    return undefined;
  }
  const rec = obj as Record<string, unknown>;
  const name = typeof rec.name === 'string' ? rec.name : undefined;
  if (!name || !KNOWN_TOOL_NAMES.includes(name)) {
    return undefined;
  }
  const rawArgs = rec.arguments ?? rec.parameters ?? {};
  const args = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);
  return { id: `text-${name}`, type: 'function', function: { name, arguments: args } };
}

/** Map a possibly-approximate requested path to a real one from the repo map. */
export function resolvePath(requested: string, repoMap?: string[]): string | undefined {
  if (!repoMap || repoMap.length === 0) {
    return requested; // no map to check against; try as-is
  }
  if (repoMap.includes(requested)) {
    return requested;
  }
  const base = requested.split('/').pop() ?? requested;
  // Prefer a unique suffix match, else a unique basename match.
  const suffix = repoMap.filter((f) => f.endsWith(`/${requested}`) || f === requested);
  if (suffix.length === 1) {
    return suffix[0];
  }
  const byBase = repoMap.filter((f) => (f.split('/').pop() ?? f) === base);
  if (byBase.length === 1) {
    return byBase[0];
  }
  return undefined; // ambiguous or unknown — report as not found with the file list
}

export class OpenAICompatibleProvider implements PlanProvider {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly label: string;
  private readonly maxSteps: number;
  private readonly maxToolRounds: number;
  private readonly maxFileChars: number;
  private readonly temperature: number | null;
  private readonly fetchFn: FetchFn;
  private readonly log?: (level: 'error' | 'warn' | 'info', message: string, error?: unknown) => void;

  constructor(config: OpenAIProviderConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.label = config.label ?? 'OpenAI-compatible';
    this.maxSteps = config.maxSteps ?? 30;
    this.maxToolRounds = config.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
    this.maxFileChars = config.maxFileChars ?? DEFAULT_MAX_FILE_CHARS;
    const temperature = config.temperature;
    this.temperature = temperature === null ? null
      : typeof temperature === 'number' && Number.isFinite(temperature) && temperature >= 0 && temperature <= 2
        ? temperature : 0;
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
    this.log = config.log;
  }

  async produceOutline(problem: string, ctx: RepoContext): Promise<WalkthroughOutline> {
    const mode = ctx.mode ?? 'solve';
    const append = mode === 'explain' ? EXPLAIN_SYSTEM_APPEND : OUTLINE_SYSTEM_APPEND;
    const userPrompt =
      mode === 'explain'
        ? buildExplainPrompt(problem, this.maxSteps, ctx.repoMap)
        : buildOutlinePrompt(problem, this.maxSteps, ctx.repoMap);

    const messages: ChatMessage[] = [
      { role: 'system', content: `${TOOL_PREAMBLE}\n\n${append}` },
      { role: 'user', content: userPrompt },
    ];
    const terminal = await this.explore(messages, ctx);
    let payload: OutlinePayload;
    try {
      payload = parseOutlinePayload(extractJson(terminal));
    } catch {
      // Keep structured synthesis and its correction retry for unusable replies.
      payload = await this.completeJson(messages, ctx.signal, parseOutlinePayload);
    }
    // OpenAI-compatible endpoints don't expose a resumable session id.
    return { ...payload, sessionId: `openai-${this.model}`, mode };
  }

  async hydrateStep(step: OutlineStep, current: FileState, session: SessionCtx): Promise<HydratedStep> {
    const messages: ChatMessage[] = [
      { role: 'system', content: HYDRATE_SYSTEM_APPEND },
      { role: 'user', content: buildHydratePrompt(step, current) },
    ];
    const payload = await this.completeJson(messages, session.signal, (d) =>
      parseHydratedStep(d, { primaryFile: step.targetFiles[0], stepNumber: step.stepNumber }),
    );
    return { ...payload, hazards: [] };
  }

  async answerQuestion(question: string, contextText: string, ctx: RepoContext): Promise<string> {
    const messages: ChatMessage[] = [
      { role: 'system', content: `${TOOL_PREAMBLE}\n\n${CHAT_SYSTEM_APPEND}` },
      { role: 'user', content: buildChatPrompt(contextText, question) },
    ];
    // The final non-tool message from the explore loop IS the answer — no extra
    // call (which would drop tools and make the model emit "let me search…" prose).
    const answer = await this.explore(messages, ctx);
    // Exhausted exploration or an empty reply needs one tools-off completion.
    // The full tool transcript (including the last result) grounds this answer.
    if (!answer.trim() || detectTextToolCall(answer)) {
      const finalMsg = await this.chat(
        [
          ...messages,
          {
            role: 'user',
            content:
              'Now answer the question in plain prose based on what you found above. Do not call any tools or output JSON.',
          },
        ],
        { signal: ctx.signal },
      );
      return finalMsg.content.trim() || answer;
    }
    return answer;
  }

  /** Run search_code / read_files tool rounds; returns the final non-tool assistant text. */
  private async explore(messages: ChatMessage[], ctx: RepoContext): Promise<string> {
    const requiresEvidence = Boolean(ctx.readFile || ctx.searchCode);
    let hasEvidence = false;
    // Keep evidence scoped to this invocation, and accept it only after an
    // actual workspace callback resolves without cancellation.
    const evidenceCtx: RepoContext = {
      ...ctx,
      readFile: ctx.readFile && (async (path) => {
        const content = await ctx.readFile!(path);
        ctx.signal?.throwIfAborted();
        if (content !== undefined) hasEvidence = true;
        return content;
      }),
      searchCode: ctx.searchCode && (async (query) => {
        const result = await ctx.searchCode!(query);
        ctx.signal?.throwIfAborted();
        if (!ctx.readFile && result.trim() && !result.trim().startsWith('(no matches for ')) hasEvidence = true;
        return result;
      }),
    };
    for (let round = 0; round < this.maxToolRounds; round++) {
      // Require tools until the model has obtained actual workspace evidence.
      const msg = await this.chat(messages, {
        tools: TOOLS,
        toolChoice: round === 0 || (requiresEvidence && !hasEvidence) ? 'required' : 'auto',
        signal: ctx.signal,
      });
      let toolCalls = msg.tool_calls;
      if (!toolCalls || toolCalls.length === 0) {
        // Fall back to a text-embedded tool call (weak-model shape) before giving up.
        const textCall = detectTextToolCall(msg.content);
        if (!textCall) {
          if (!requiresEvidence || hasEvidence) return msg.content;
          // Discard the ungrounded answer so invented code cannot pollute the
          // later grounded transcript. Corrective retries share the tool budget.
          messages.push({
            role: 'user',
            content: `Do not produce an answer or outline yet. You have not obtained the required workspace code evidence. Call ${ctx.readFile ? 'read_files' : 'search_code'} first to obtain actual code evidence.`,
          });
          continue;
        }
        toolCalls = [textCall];
      }
      const fromTextCall = toolCalls !== msg.tool_calls;
      // For a synthesized call, blank the content so the model doesn't re-see its own JSON.
      messages.push({
        role: 'assistant', content: fromTextCall ? '' : msg.content, tool_calls: toolCalls,
        // Some reasoning models require these fields to continue a tool turn.
        reasoning: msg.reasoning,
        reasoning_content: msg.reasoning_content,
      });
      for (const call of toolCalls) {
        let result: string;
        if (call.function.name === 'read_files') {
          result = await this.serveReadFiles(call.function.arguments, evidenceCtx);
        } else if (call.function.name === 'search_code') {
          result = await this.serveSearch(call.function.arguments, evidenceCtx);
        } else {
          result = `Unknown tool ${call.function.name}`;
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
    }
    if (requiresEvidence && !hasEvidence) {
      throw new Error(`${this.label} (${this.model}) did not obtain the required workspace code evidence. Try a more capable tool-using model.`);
    }
    return ''; // Grounded tool budget exhaustion still permits final synthesis.
  }

  private async serveSearch(argsJson: string, ctx: RepoContext): Promise<string> {
    let query = '';
    try {
      const parsed = JSON.parse(argsJson || '{}') as { query?: unknown };
      query = typeof parsed.query === 'string' ? parsed.query : '';
    } catch {
      return '(could not parse search_code arguments)';
    }
    if (!query.trim()) {
      return '(empty query)';
    }
    ctx.onProgress?.(`Searching for “${query}”`);
    return ctx.searchCode ? await ctx.searchCode(query) : '(search unavailable)';
  }

  private async serveReadFiles(argsJson: string, ctx: RepoContext): Promise<string> {
    let paths: string[] = [];
    try {
      const parsed = JSON.parse(argsJson || '{}') as { paths?: unknown };
      if (Array.isArray(parsed.paths)) {
        paths = parsed.paths.filter((p): p is string => typeof p === 'string' && Boolean(p.trim())).slice(0, MAX_FILES_PER_CALL);
      }
    } catch {
      return '(could not parse read_files arguments)';
    }
    const parts: string[] = [];
    for (const requested of paths) {
      const request = parseReadRequest(requested);
      const found = await this.readRequested(request.path, ctx);
      if (!found) {
        parts.push(`--- ${requested} --- (not found). ${this.notFoundHint(request.path, ctx.repoMap)}`);
      } else {
        parts.push(this.renderFile(found.label, found.path, found.content, request.start, request.end));
      }
    }
    return parts.join('\n\n') || '(no files requested)';
  }

  /**
   * Resolve and read one requested path. A full path is read directly first: the
   * repo map can be a bounded subset of a large workspace, so absence from it
   * does not mean absence from disk. A bare name prefers the map's unique match.
   */
  private async readRequested(requested: string, ctx: RepoContext): Promise<{ label: string; path: string; content: string } | undefined> {
    if (!ctx.readFile) return undefined;
    const mapped = resolvePath(requested, ctx.repoMap);
    const read = async (path: string): Promise<string | undefined> => {
      ctx.onProgress?.(`Reading ${path}`);
      return ctx.readFile!(path);
    };
    if (mapped === requested) {
      const content = await read(requested);
      return content === undefined ? undefined : { label: requested, path: requested, content };
    }
    if (requested.includes('/') || mapped === undefined) {
      let content: string | undefined;
      try {
        content = await read(requested);
      } catch (error) {
        // An unmapped path may be unsafe or unreadable; treat it as absent, never as fatal.
        if (ctx.signal?.aborted || isAbort(error)) throw error;
        content = undefined;
      }
      if (content !== undefined) return { label: requested, path: requested, content };
    }
    if (mapped !== undefined) {
      const content = await read(mapped);
      if (content !== undefined) return { label: `${mapped} (resolved from ${requested})`, path: mapped, content };
    }
    return undefined;
  }

  private notFoundHint(requested: string, repoMap?: string[]): string {
    if (repoMap && repoMap.length > 0 && repoMap.length <= NOT_FOUND_LIST_LIMIT) {
      return `Available files: ${repoMap.join(', ')}`;
    }
    const stem = (requested.split('/').pop() ?? requested).replace(/\.[^.]*$/, '').toLowerCase();
    const similar = stem && repoMap
      ? repoMap.filter((f) => (f.split('/').pop() ?? f).toLowerCase().includes(stem)).slice(0, 10)
      : [];
    return (similar.length > 0 ? `Similar paths: ${similar.join(', ')}. ` : '') +
      'Use search_code to find the exact path before reading.';
  }

  /** Serve a whole file, or a line range, never silently dropping content. */
  private renderFile(label: string, path: string, content: string, start?: number, end?: number): string {
    if (start === undefined && content.length <= this.maxFileChars) {
      return `--- ${label} ---\n${content}`;
    }
    const lines = content.split('\n');
    const first = Math.min(start ?? 1, lines.length);
    const last = Math.min(end ?? lines.length, lines.length);
    const served: string[] = [];
    let chars = 0;
    for (let i = first; i <= last; i++) {
      const line = lines[i - 1]!;
      if (served.length > 0 && chars + line.length + 1 > this.maxFileChars) break;
      served.push(line.length > this.maxFileChars ? line.slice(0, this.maxFileChars) : line);
      chars += line.length + 1;
    }
    const servedLast = first + served.length - 1;
    let text = `--- ${label} (lines ${first}-${servedLast} of ${lines.length}) ---\n${served.join('\n')}`;
    if (servedLast < last) {
      const span = Math.max(served.length, 1);
      text += `\n[truncated: showing lines ${first}-${servedLast} of ${lines.length} (${content.length} chars in file). ` +
        `To read further, call read_files with "${path}:${servedLast + 1}-${Math.min(servedLast + span, lines.length)}".]`;
    }
    return text;
  }

  /** One chat call; returns the assistant message content + any tool calls. */
  private async chat(
    messages: ChatMessage[],
    opts: { tools?: unknown[]; toolChoice?: 'auto' | 'required'; json?: boolean; signal?: AbortSignal },
    allowToolParseRetry = true,
  ): Promise<Pick<ChatMessage, 'content' | 'tool_calls' | 'reasoning' | 'reasoning_content'>> {
    opts.signal?.throwIfAborted();
    const body: Record<string, unknown> = { model: this.model, messages };
    if (this.temperature !== null) body.temperature = this.temperature;
    if (opts.tools) {
      body.tools = opts.tools;
      body.tool_choice = opts.toolChoice ?? 'auto';
    }
    if (opts.json) {
      body.response_format = { type: 'json_object' };
    }
    const resp = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      opts.signal?.throwIfAborted();
      if (allowToolParseRetry && opts.tools && resp.status === 500 && /\berror parsing tool call\b/.test(detail)) {
        // Retry only failed tool generation; never put untrusted server details in the prompt.
        messages.push({
          role: 'user',
          content: 'The previous tool call could not be parsed. Call a declared tool with valid JSON arguments matching its declared parameters.',
        });
        return this.chat(messages, opts, false);
      }
      throw new Error(`${this.label} API ${resp.status}: ${detail.slice(0, 300)}`);
    }
    const data = (await resp.json()) as { choices?: { message?: {
      content?: unknown; tool_calls?: ToolCall[]; reasoning?: unknown; reasoning_content?: unknown;
    } }[] };
    const m = data.choices?.[0]?.message ?? {};
    return {
      content: typeof m.content === 'string' ? m.content : '', tool_calls: m.tool_calls,
      reasoning: typeof m.reasoning === 'string' ? m.reasoning : undefined,
      reasoning_content: typeof m.reasoning_content === 'string' ? m.reasoning_content : undefined,
    };
  }

  /** Force a JSON object, validate with the given parser, retry once on failure. */
  private async completeJson<T>(
    messages: ChatMessage[],
    signal: AbortSignal | undefined,
    parser: (data: unknown) => T,
  ): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const msg = await this.chat(messages, { json: true, signal });
      try {
        return parser(extractJson(msg.content));
      } catch (e) {
        lastErr = e;
        if (attempt === 0) {
          messages.push({ role: 'assistant', content: msg.content });
          messages.push({
            role: 'user',
            content: `That response did not match the required schema (${e instanceof Error ? e.message : String(e)}). Return ONLY a valid JSON object that matches it — no prose, no code fences.`,
          });
        }
      }
    }
    // Route through the structured output channel (visible in JustInTime Output, not DevTools).
    // Fall back to console.error only when no logger is wired (unit tests without extension host).
    if (this.log) {
      this.log('error', `[JustInTime] ${this.label} structured-output failure`, lastErr);
    } else {
      // eslint-disable-next-line no-console
      console.error(`[JustInTime] ${this.label} structured-output failure:`, lastErr);
    }
    throw new Error(
      `${this.label} (${this.model}) didn't return a valid plan. Smaller local models often struggle with structured output — try Explain mode, or a more capable model.`,
    );
  }
}
