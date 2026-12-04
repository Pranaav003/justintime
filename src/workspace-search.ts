/**
 * Provider-facing code search over the workspace's enumerated files. Pure: the
 * caller supplies the file list and a reader, so the editor bridge and headless
 * evals share exactly one implementation.
 *
 * Every supplied file is scanned (large repositories must not be reduced to a
 * prefix of the listing). Results are ranked so the definition a question is
 * about surfaces ahead of incidental uses and tests, with a per-file cap so a
 * single noisy file cannot crowd out the rest.
 */
import * as vm from 'node:vm';

export interface SearchOptions {
  /** Result lines returned to the model. */
  maxResults?: number;
  /** Lines kept per file. */
  perFileLimit?: number;
  /** Files read concurrently. */
  concurrency?: number;
  signal?: AbortSignal;
  /** Match the query as plain text even when it parses as a regex. */
  literal?: boolean;
}

/** Regex time allowed per file before the search falls back to plain text. */
const REGEX_FILE_BUDGET_MS = 250;

class RegexTimeout extends Error {}

const MATCH_SCRIPT = new vm.Script('(() => { const out = []; for (const t of texts) out.push(re.test(t)); return out; })()');

/** Match strings against a model-supplied regex with a time limit (V8 can interrupt a runaway regex under vm). */
function regexMatcher(re: RegExp): (texts: string[]) => boolean[] {
  const context = vm.createContext({ re, texts: [] as string[] });
  return (texts) => {
    context.texts = texts;
    try {
      return Array.from(MATCH_SCRIPT.runInContext(context, { timeout: REGEX_FILE_BUDGET_MS }) as boolean[]);
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new RegexTimeout();
      throw error;
    } finally {
      context.texts = [];
    }
  };
}

interface Hit { rel: string; line: number; text: string; score: number; order: number }

const DECLARATION = /\b(?:class|interface|enum|function|type|namespace|struct|def|fn)\s+[\w$]+/;
const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__|testing|fixtures?|__mocks__)\/|\.(?:test|spec|integrationTest)\.[cm]?[jt]sx?$/i;
const MAX_PATH_HITS = 10;
const LOW_VALUE_PATH = /\.d\.ts$|\.(?:md|txt|json|ya?ml|snap|svg|html?|css)$/i;

function score(rel: string, text: string, query: RegExp | string): number {
  let s = 0;
  const decl = DECLARATION.exec(text);
  if (decl && (typeof query === 'string' ? decl[0].toLowerCase().includes(query) : query.test(decl[0]))) s += 4;
  if (/^\s*export\b/.test(text)) s += 1;
  if (TEST_PATH.test(rel)) s -= 5;
  if (LOW_VALUE_PATH.test(rel)) s -= 2;
  return s;
}

export async function searchWorkspace(
  files: readonly string[],
  read: (rel: string) => Promise<string | undefined>,
  query: string,
  opts: SearchOptions = {},
): Promise<string> {
  const maxResults = opts.maxResults ?? 40;
  const perFileLimit = opts.perFileLimit ?? 3;
  const concurrency = Math.max(1, opts.concurrency ?? 32);
  const signal = opts.signal;
  signal?.throwIfAborted();
  let re: RegExp | undefined;
  if (!opts.literal) {
    try {
      re = new RegExp(query, 'i');
    } catch {
      re = undefined;
    }
  }
  const needle = query.toLowerCase();
  const matchRegex = re && regexMatcher(re);
  // The query comes from the model; a catastrophically backtracking pattern would
  // block the extension host's thread, so regex matching runs under a time limit.
  const matchAll = (texts: string[]): boolean[] =>
    matchRegex ? matchRegex(texts) : texts.map((t) => t.toLowerCase().includes(needle));

  const hits: Hit[] = [];
  let total = 0;
  let matchedFiles = 0;
  let order = 0;
  let pathHits = 0;
  for (let start = 0; start < files.length; start += concurrency) {
    signal?.throwIfAborted();
    const batch = files.slice(start, start + concurrency);
    const contents = await Promise.all(batch.map((rel) => read(rel)));
    signal?.throwIfAborted();
    for (let b = 0; b < batch.length; b++) {
      const rel = batch[b]!;
      const content = contents[b];
      if (content === undefined) continue;
      const lines = content.split('\n');
      let matched: boolean[];
      try {
        matched = matchAll([rel, ...lines]);
      } catch (error) {
        if (!(error instanceof RegexTimeout)) throw error;
        const literal = await searchWorkspace(files, read, query, { ...opts, literal: true });
        return `(regex too slow; searched for the plain text instead)\n${literal}`;
      }
      // Models often search for a file name; report readable files whose path matches.
      if (pathHits < MAX_PATH_HITS && matched[0]) {
        pathHits++;
        hits.push({ rel, line: 0, text: '', score: 6 + (TEST_PATH.test(rel) ? -7 : 0) + (LOW_VALUE_PATH.test(rel) ? -2 : 0), order: order++ });
      }
      let inFile = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!matched[i + 1]) continue;
        total++;
        if (inFile++ < perFileLimit) {
          const text = line.trim().slice(0, 200);
          hits.push({ rel, line: i + 1, text, score: score(rel, text, re ?? needle), order: order++ });
        }
      }
      if (inFile > 0) matchedFiles++;
    }
  }
  if (hits.length === 0) return `(no matches for "${query}")`;
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  const shown = hits.slice(0, maxResults);
  const out = shown.map((h) => (h.line === 0 ? `${h.rel}: (file path matches)` : `${h.rel}:${h.line}: ${h.text}`));
  if (total + pathHits > shown.length) {
    out.push(`(${total} matching lines in ${matchedFiles} files; showing ${shown.length}, ranked with declarations first. Narrow the query to see others.)`);
  }
  return out.join('\n');
}
