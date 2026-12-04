import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeAgentProvider } from '../src/claude-bridge';
import { makeClaudeQuery } from '../src/sdk-adapter';
import { applyHunks } from '../src/anchor';

/**
 * Real-Claude Solve hydration against files in vscode-demo (read-only). Reports
 * whether the returned hunks anchor. No workspace files are written.
 *
 *   JIT_CASES=scripts/hydrate-cases.json  cases file ([{file, title, task}]); default: one fuzzyScorer case
 *   JIT_RUNS=1                             runs per case
 *   JIT_ONLY=2,5                           1-based case numbers to run
 *   JIT_OUT=dist-smoke/hydrate-results.json raw results (hunks, status) for inspection
 */
interface Case { file: string; title: string; task: string }

const DEFAULT_CASE: Case = {
  file: 'src/vs/base/common/fuzzyScorer.ts',
  title: 'Give exact filename prefix matches a bigger boost in Quick Open',
  task: 'In scoreItemFuzzy, when the label match is a prefix match, raise its score so prefix matches rank above other label matches.',
};

async function main(): Promise<void> {
  const root = process.env.JIT_REPO || join(__dirname, '../../vscode-demo');
  const cases: Case[] = process.env.JIT_CASES ? JSON.parse(readFileSync(process.env.JIT_CASES, 'utf8')) : [DEFAULT_CASE];
  const only = process.env.JIT_ONLY?.split(',').map(Number);
  const runs = Number(process.env.JIT_RUNS || 1);
  const provider = new ClaudeAgentProvider(makeClaudeQuery(), { maxSteps: 3, claudeExecutable: process.env.JIT_CLAUDE || undefined });
  const results: unknown[] = [];
  let ok = 0, total = 0;
  for (const [i, c] of cases.entries()) {
    if (only && !only.includes(i + 1)) continue;
    const content = readFileSync(join(root, c.file), 'utf8');
    for (let r = 0; r < runs; r++) {
      const t0 = Date.now();
      let status: string;
      let hunks: unknown[] = [];
      try {
        const hydrated = await provider.hydrateStep(
          { stepNumber: 1, title: c.title, targetFiles: [c.file], dependsOn: [], changeKind: 'edit', genericExplanation: c.title, specificExplanation: c.task },
          { [c.file]: content },
          { sessionId: 'repro', workspaceRoot: root },
        );
        hunks = hydrated.hunks ?? [];
        if (hydrated.changeKind !== 'edit') status = `kind:${hydrated.changeKind}`;
        else if (hydrated.primaryFile !== c.file) status = `file:${hydrated.primaryFile}`;
        else {
          const res = applyHunks(content, hydrated.hunks ?? []);
          status = res.status === 'ok' ? (res.text === content ? 'noop' : 'ok') : `anchor:${res.reason}#${res.hunkIndex}`;
        }
      } catch (e) {
        status = `error:${e instanceof Error ? e.message.slice(0, 160) : String(e)}`;
      }
      total++;
      if (status === 'ok') ok++;
      console.log(`case ${i + 1} run ${r + 1} ${c.file}: ${status} hunks=${hunks.length} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      results.push({ case: i + 1, run: r + 1, file: c.file, status, hunks });
    }
  }
  console.log(`anchored ${ok}/${total}`);
  if (process.env.JIT_OUT) writeFileSync(process.env.JIT_OUT, JSON.stringify(results, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
