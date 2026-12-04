import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeAgentProvider } from '../src/claude-bridge';
import { makeClaudeQuery } from '../src/sdk-adapter';
import { applyHunks } from '../src/anchor';

/**
 * Real-Claude Solve hydration against a tab-indented file in vscode-demo
 * (read-only). Reports whether the returned hunks anchor. No files are written.
 */
async function main(): Promise<void> {
  const root = process.env.JIT_REPO || join(__dirname, '../../vscode-demo');
  const rel = process.env.JIT_FILE || 'src/vs/base/common/fuzzyScorer.ts';
  const content = readFileSync(join(root, rel), 'utf8');
  const provider = new ClaudeAgentProvider(makeClaudeQuery(), { maxSteps: 3 });
  const runs = Number(process.env.JIT_RUNS || 2);
  for (let r = 0; r < runs; r++) {
    const t0 = Date.now();
    const hydrated = await provider.hydrateStep(
      {
        stepNumber: 1,
        title: 'Give exact filename prefix matches a bigger boost in Quick Open',
        targetFiles: [rel],
        dependsOn: [],
        changeKind: 'edit',
        genericExplanation: 'Ranking boost.',
        specificExplanation: 'In scoreItemFuzzy, when the label match is a prefix match, raise its score so prefix matches rank above other label matches.',
      },
      { [rel]: content },
      { sessionId: 'repro', workspaceRoot: root },
    );
    const res = applyHunks(content, hydrated.hunks ?? []);
    console.log(`run ${r + 1}: ${((Date.now() - t0) / 1000).toFixed(0)}s hunks=${hydrated.hunks?.length ?? 0} apply=${JSON.stringify(res.status === 'ok' ? 'ok' : res)}`);
    for (const h of hydrated.hunks ?? []) {
      const show = (s: string) => JSON.stringify(s.split('\n').slice(0, 3));
      console.log('  before:', show(h.contextBefore), '\n  old:', show(h.oldText));
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
