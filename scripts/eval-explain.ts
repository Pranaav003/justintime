import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { ClaudeAgentProvider } from '../src/claude-bridge';
import { CodexCliProvider } from '../src/codex-provider';
import { runCodexCompletion, type CodexCompletionRequest } from '../src/codex-cli';
import { makeClaudeQuery } from '../src/sdk-adapter';
import { locateSnippet } from '../src/anchor';
import type { PlanProvider, RepoContext } from '../src/plan-source';
import * as variantHooks from './eval-variants';

/**
 * Headless Explain-mode eval. Calls the provider layer directly (no VS Code UI)
 * with fs-backed callbacks that mirror EditorBridge: the same bounded repo map
 * (frozen from a realistic findFiles-style 600-file sample), full-text reads,
 * and the same searchCode algorithm (repo-map files only, 40 matches, /query/i).
 *
 * Usage (after `node esbuild-eval.mjs`):
 *   node dist-eval/eval.js --provider codex|claude --variant <name> --run <runName> [--ids V1,S2] [--concurrency 4]
 * Writes eval/runs/<runName>/<id>.json. Never writes into the evaluated repos.
 */

const ROOT = resolve(__dirname, '..');
const EVAL = join(ROOT, 'eval');
const REPOS: Record<string, { root: string; map: string }> = {
  'vscode-demo': { root: resolve(ROOT, '../vscode-demo'), map: join(EVAL, 'maps/vscode-demo.sample600.txt') },
  'justintime-demo': { root: resolve(ROOT, '../justintime-demo'), map: join(EVAL, 'maps/justintime-demo.all.txt') },
};

interface Question { id: string; repo: string; question: string }

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Mirrors EditorBridge.readFile: full text or undefined; rejects escapes. */
function makeReadFile(root: string, log?: TraceEvent[]) {
  const realRoot = realpathSync(root);
  return async (rel: string): Promise<string | undefined> => {
    const abs = resolve(root, rel);
    let content: string | undefined;
    try {
      if (!inside(root, abs) || !inside(realRoot, realpathSync(abs))) throw new Error('outside');
      content = readFileSync(abs, 'utf8');
    } catch {
      content = undefined;
    }
    log?.push({ t: Date.now(), kind: 'readFile', path: rel, found: content !== undefined, chars: content?.length });
    return content;
  };
}

/** Mirrors EditorBridge.searchCode exactly (searches only repo-map files). */
function makeSearchCode(listFiles: () => string[], readFile: (p: string) => Promise<string | undefined>, log: TraceEvent[]) {
  return async (query: string): Promise<string> => {
    let re: RegExp | undefined;
    try { re = new RegExp(query, 'i'); } catch { re = undefined; }
    const needle = query.toLowerCase();
    const matches = (line: string): boolean => (re ? re.test(line) : line.toLowerCase().includes(needle));
    const out: string[] = [];
    const MAX = 40;
    for (const rel of listFiles()) {
      if (out.length >= MAX) break;
      const content = await readFile(rel);
      if (content === undefined) continue;
      const lines = content.split('\n');
      for (let i = 0; i < lines.length && out.length < MAX; i++) {
        if (matches(lines[i]!)) out.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
      }
    }
    const result = out.length > 0 ? out.join('\n') : `(no matches for "${query}")`;
    log.push({ t: Date.now(), kind: 'searchCode', query, hits: out.length });
    return result;
  };
}

interface TraceEvent { t: number; kind: string; [k: string]: unknown }

async function runOne(q: Question, providerName: string, variant: string, outDir: string): Promise<void> {
  const outFile = join(outDir, `${q.id}.json`);
  if (existsSync(outFile) && !process.argv.includes('--force')) {
    console.log(`skip ${q.id} (exists)`);
    return;
  }
  const repo = REPOS[q.repo];
  if (!repo) throw new Error(`unknown repo ${q.repo}`);
  const trace: TraceEvent[] = [];
  const completions: { prompt_chars: number; ms: number; response?: string; error?: string }[] = [];
  const fullMap = readFileSync(repo.map, 'utf8').split('\n').filter(Boolean);
  const v = variantHooks.configure(variant, { repo: q.repo, root: repo.root, map: fullMap, evalDir: EVAL });
  const readFile = makeReadFile(repo.root, trace);
  const searchCode = v.searchCode
    ? async (query: string) => {
      const result = await v.searchCode!(query);
      trace.push({ t: Date.now(), kind: 'searchCode', query, hits: result.startsWith('(no matches') ? 0 : result.split('\n').length });
      return result;
    }
    : makeSearchCode(() => v.searchFiles, makeReadFile(repo.root), trace);

  let provider: PlanProvider;
  if (providerName === 'codex') {
    const runner = async (req: CodexCompletionRequest): Promise<string> => {
      const t0 = Date.now();
      try {
        const res = await runCodexCompletion({ ...req, timeoutMs: 300_000 });
        completions.push({ prompt_chars: req.prompt.length, ms: Date.now() - t0, response: res });
        return res;
      } catch (e) {
        completions.push({ prompt_chars: req.prompt.length, ms: Date.now() - t0, error: String(e) });
        throw e;
      }
    };
    provider = new CodexCliProvider({
      model: 'gpt-6-sol', maxSteps: 30,
      executable: process.env.JIT_CODEX || '/Users/irfamily/.nvm/versions/node/v21.7.2/bin/codex',
      workspaceRoots: [repo.root], ...v.providerConfig,
    }, runner);
  } else {
    provider = new ClaudeAgentProvider(makeClaudeQuery(), {
      maxSteps: 30, model: process.env.JIT_CLAUDE_MODEL || undefined,
    });
  }

  const ctx: RepoContext = {
    workspaceRoot: repo.root, mode: 'explain', repoMap: v.promptMap,
    readFile, searchCode,
    onProgress: (text) => trace.push({ t: Date.now(), kind: 'progress', text }),
  };
  const t0 = Date.now();
  let outline: unknown;
  let error: string | undefined;
  try {
    outline = await provider.produceOutline(q.question, ctx);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const ms = Date.now() - t0;

  // Objective checks: focus file exists, anchor locates in it.
  const checks: unknown[] = [];
  const steps = (outline as { steps?: { stepNumber: number; focus?: { file: string; startLine: number; endLine: number; anchor?: string } }[] })?.steps ?? [];
  for (const s of steps) {
    const f = s.focus;
    if (!f) { checks.push({ step: s.stepNumber, focus: false }); continue; }
    let text: string | undefined;
    try { text = readFileSync(resolve(repo.root, f.file), 'utf8'); } catch { text = undefined; }
    const loc = text && f.anchor ? locateSnippet(text, f.anchor) : undefined;
    checks.push({ step: s.stepNumber, file: f.file, fileExists: text !== undefined, anchorFound: Boolean(loc), anchorLines: loc, modelLines: [f.startLine, f.endLine] });
  }
  const notFound = trace.filter((e) => e.kind === 'progress' && typeof e.text === 'string' && e.text.startsWith('Reading ')).length
    - trace.filter((e) => e.kind === 'readFile').length;
  writeFileSync(outFile, JSON.stringify({
    id: q.id, repo: q.repo, question: q.question, provider: providerName, variant, ms, error, outline, checks,
    readsRequestedNotServed: notFound, trace, completions,
  }, null, 2));
  console.log(`${q.id} ${error ? 'ERROR ' + error.slice(0, 120) : 'ok'} ${(ms / 1000).toFixed(0)}s steps=${steps.length}`);
}

async function main(): Promise<void> {
  const providerName = arg('provider', 'codex')!;
  const variant = arg('variant', 'baseline')!;
  const run = arg('run') ?? `${providerName}-${variant}`;
  const concurrency = Number(arg('concurrency', '4'));
  const qfile = arg('questions') ?? join(EVAL, 'questions/questions.json');
  const raw = readFileSync(qfile, 'utf8');
  console.log(`questions sha256 ${createHash('sha256').update(raw).digest('hex').slice(0, 16)}`);
  let questions = (JSON.parse(raw) as Question[]);
  const ids = arg('ids');
  if (ids) questions = questions.filter((q) => ids.split(',').includes(q.id));
  const repoFilter = arg('repo');
  if (repoFilter) questions = questions.filter((q) => q.repo === repoFilter);
  const outDir = join(EVAL, 'runs', run);
  mkdirSync(outDir, { recursive: true });
  const queue = [...questions];
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    for (let q = queue.shift(); q; q = queue.shift()) {
      try { await runOne(q, providerName, variant, outDir); }
      catch (e) { console.error(`${q.id} harness failure`, e); }
    }
  });
  await Promise.all(workers);
  console.log(`done: ${run}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
