import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { locateSnippet } from '../src/anchor';

/** Re-score focus anchors of finished runs with the current locateSnippet (no model calls). */
const ROOT = resolve(__dirname, '..');
const roots: Record<string, string> = { 'vscode-demo': resolve(ROOT, '../vscode-demo'), 'justintime-demo': resolve(ROOT, '../justintime-demo') };
for (const run of process.argv.slice(2)) {
  let total = 0, found = 0, nearModel = 0;
  const dir = join(ROOT, 'eval/runs', run);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const s of d.outline?.steps ?? []) {
      const fo = s.focus; if (!fo?.anchor) continue;
      total++;
      let text: string | undefined;
      try { text = readFileSync(resolve(roots[d.repo]!, fo.file), 'utf8'); } catch { text = undefined; }
      const loc = text ? locateSnippet(text, fo.anchor, fo.startLine) : undefined;
      if (loc) { found++; if (Math.abs(loc.startLine - fo.startLine) <= 3) nearModel++; }
    }
  }
  console.log(`${run}: anchors located ${found}/${total}; model line within 3 of real ${nearModel}/${found}`);
}
