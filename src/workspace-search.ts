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
  /** Total regex time for one search before it falls back to plain text. */
  regexBudgetMs?: number;
}

/**
 * The query comes from the model, and a catastrophically backtracking regex
 * would block the extension host's only thread. Regex matching therefore runs
 * under a vm time limit (V8 interrupts a runaway regex there), one call per
 * batch of files, and the whole search has a time budget that grows with the
 * number of files. Past either limit the search reruns as plain text.
 */
const REGEX_BATCH_LIMIT_MS = 250;
const regexSearchBudgetMs = (files: number) => 2000 + files;

class RegexTimeout extends Error {}

const DECLARATION = /\b(?:class|interface|enum|function|type|namespace|struct|def|fn)\s+[\w$]+/;

/**
 * Per group of texts: the indices that match, and for each of those whether the
 * declaration in the (trimmed, 200-char) text also matches, for ranking.
 */
type GroupMatcher = (groups: string[][]) => { hits: number[]; decl: boolean[] }[];

const MATCH_SCRIPT = new vm.Script(`(() => {
  // Locals: context globals are slow to read inside the loop.
  const r = re, d = DECLARATION, gs = groups, out = [];
  for (const texts of gs) {
    const hits = [], decl = [];
    for (let i = 0; i < texts.length; i++) {
      if (!r.test(texts[i])) continue;
      hits.push(i);
      const m = d.exec(texts[i].trim().slice(0, 200));
      decl.push(m !== null && r.test(m[0]));
    }
    out.push({ hits, decl });
  }
  return out;
})()`);

function regexMatcher(re: RegExp, budgetMs: number): GroupMatcher {
  const context = vm.createContext({ re, DECLARATION, groups: [] as string[][] });
  let remaining = budgetMs;
  return (groups) => {
    if (remaining <= 0) throw new RegexTimeout();
    context.groups = groups;
    const started = performance.now();
    try {
      const timeout = Math.max(1, Math.ceil(Math.min(REGEX_BATCH_LIMIT_MS, remaining)));
      const out = MATCH_SCRIPT.runInContext(context, { timeout }) as { hits: number[]; decl: boolean[] }[];
      return out.map(({ hits, decl }) => ({ hits: Array.from(hits), decl: Array.from(decl) }));
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new RegexTimeout();
      throw error;
    } finally {
      remaining -= performance.now() - started;
      context.groups = [];
    }
  };
}

function literalMatcher(needle: string): GroupMatcher {
  return (groups) => groups.map((texts) => {
    const hits: number[] = [];
    const decl: boolean[] = [];
    for (let i = 0; i < texts.length; i++) {
      if (!texts[i]!.toLowerCase().includes(needle)) continue;
      hits.push(i);
      const m = DECLARATION.exec(texts[i]!.trim().slice(0, 200));
      decl.push(m !== null && m[0].toLowerCase().includes(needle));
    }
    return { hits, decl };
  });
}

interface Hit { rel: string; line: number; text: string; score: number; order: number }

const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__|testing|fixtures?|__mocks__)\/|\.(?:test|spec|integrationTest)\.[cm]?[jt]sx?$/i;
const MAX_PATH_HITS = 10;
const LOW_VALUE_PATH = /\.d\.ts$|\.(?:md|txt|json|ya?ml|snap|svg|html?|css)$/i;

/** declMatches: the line's declaration (DECLARATION) matches the query. */
function score(rel: string, text: string, declMatches: boolean): number {
  let s = 0;
  if (declMatches) s += 4;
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
  const match = re ? regexMatcher(re, opts.regexBudgetMs ?? regexSearchBudgetMs(files.length)) : literalMatcher(needle);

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
    const readable: { rel: string; lines: string[] }[] = [];
    batch.forEach((rel, b) => {
      const content = contents[b];
      if (content !== undefined) readable.push({ rel, lines: content.split('\n') });
    });
    try {
      // Group per file: [path, ...lines], so index i > 0 is line i.
      const matched = match(readable.map(({ rel, lines }) => [rel, ...lines]));
      readable.forEach(({ rel, lines }, f) => {
        const { hits: indices, decl } = matched[f]!;
        let inFile = 0;
        indices.forEach((i, k) => {
          if (i === 0) {
            // Models often search for a file name; report readable files whose path matches.
            if (pathHits < MAX_PATH_HITS) {
              pathHits++;
              hits.push({ rel, line: 0, text: '', score: 6 + (TEST_PATH.test(rel) ? -7 : 0) + (LOW_VALUE_PATH.test(rel) ? -2 : 0), order: order++ });
            }
            return;
          }
          total++;
          if (inFile++ < perFileLimit) {
            const text = lines[i - 1]!.trim().slice(0, 200);
            hits.push({ rel, line: i, text, score: score(rel, text, decl[k]!), order: order++ });
          }
        });
        if (inFile > 0) matchedFiles++;
      });
    } catch (error) {
      if (!(error instanceof RegexTimeout)) throw error;
      const literal = await searchWorkspace(files, read, query, { ...opts, literal: true });
      return `(regex too slow; searched for the plain text instead)\n${literal}`;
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
